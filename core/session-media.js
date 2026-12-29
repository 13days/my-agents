const fs = require('node:fs');
const paths = require('node:path');
const { createHash } = require('node:crypto');
const { validId } = require('./session-links');
const { mediaType, absoluteMedia } = require('../conversation-state').links;

const { deliveryDirectory } = require('./session-delivery');

const CHUNK = 1024 * 1024;
const missing = () => Object.assign(Error('文件不存在，或未在本会话的助手消息中提供'), { status:404 });

function matchesHeader(type, bytes) {
  const tag = bytes.toString('latin1');
  switch (type) {
    case 'application/zip': return tag.startsWith('PK\x03\x04') || tag.startsWith('PK\x05\x06');
    case 'text/html; charset=utf-8':
    case 'text/plain; charset=utf-8': return !bytes.includes(0);
    case 'image/jpeg': return tag.startsWith('\xff\xd8\xff');
    case 'image/png': return tag.startsWith('\x89PNG\r\n\x1a\n');
    case 'image/gif': return /^GIF8[79]a/.test(tag);
    case 'image/webp': return tag.startsWith('RIFF') && tag.slice(8) === 'WEBP';
    case 'audio/wav': return tag.startsWith('RIFF') && tag.slice(8) === 'WAVE';
    case 'audio/ogg': return tag.startsWith('OggS');
    case 'audio/mpeg': return tag.startsWith('ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224);
    case 'video/webm': return tag.startsWith('\x1a\x45\xdf\xa3');
    case 'video/quicktime':
    case 'video/mp4':
    case 'audio/mp4': return tag.slice(4, 8) === 'ftyp';
    default: return false;
  }
}

// Only the execution machine checks its native reply records.
// The browser cannot select a machine or supply a directory to search.
function createMediaReader(readPaths) {
  return async function open({ id, path, offset }) {
    if (!validId(id) || Object.hasOwn(Object.prototype, id) || typeof path !== 'string' || !mediaType(path)) throw missing();
    const records = await readPaths(id, offset !== undefined);
    const entry = records.find(item => item === path || item.path === path);
    if (!entry) throw missing();
    let file;
    try {
      let target = path;
      if (typeof entry === 'object') {
        if (!paths.isAbsolute(entry.cwd)) throw missing();
        const root = await fs.promises.realpath(entry.cwd);
        let relative = paths.relative(entry.cwd, paths.resolve(entry.cwd, path));
        if (entry.sandbox && path.startsWith('/mnt/data/') && (relative === '..' || relative.startsWith('..' + paths.sep))) {
          relative = paths.join(deliveryDirectory(id), path.slice('/mnt/data/'.length));
        }
        if (!relative || paths.isAbsolute(relative) || relative.split(paths.sep).some(part => part.startsWith('.'))) throw missing();
        target = paths.join(root, relative);
        if (await fs.promises.realpath(paths.dirname(target)) !== paths.dirname(target)) throw missing();
      } else if (!absoluteMedia(path)) throw missing();
      file = await fs.promises.open(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size) throw missing();
      const header = Buffer.alloc(12);
      const { bytesRead } = await file.read(header, 0, header.length, 0);
      if (!matchesHeader(mediaType(path), header.subarray(0, bytesRead))) throw missing();
      const version = createHash('sha256').update([stat.dev,stat.ino,stat.size,stat.mtimeMs].join(':')).digest('hex');
      return { file, size:stat.size, version };
    } catch {
      await file?.close();
      throw missing();
    }
  };
}

// Stateless, bounded reads keep large videos off the RPC message queue and do
// not leave a file descriptor open on the executor if the browser disconnects.
async function mediaBlock(open, request) {
  const { file, size, version } = await open(request);
  try {
    const { offset, length } = request;
    if (offset === undefined) return { size, version };
    if (version !== request.version || !Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(length) || length < 1 || length > CHUNK || offset + length > size) throw missing();
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await file.read(buffer, 0, length, offset);
    if (!bytesRead) throw missing();
    return buffer.toString('base64', 0, bytesRead);
  } finally { await file.close(); }
}

async function remoteMedia(peer, input) {
  if (!peer) throw Object.assign(Error('执行机器未连接'), { status:503 });
  const call = request => peer.call('history.media', request);
  const { size, version } = await call(input);
  if (!Number.isSafeInteger(size) || size <= 0 || !/^[0-9a-f]{64}$/.test(version)) throw missing();
  async function* stream(start, end) {
    for (let offset = start; offset <= end;) {
      const length = Math.min(CHUNK, end - offset + 1);
      const data = await call({ ...input, offset, length, version });
      const block = Buffer.from(data, 'base64');
      if (!block.length || block.length > length) throw missing();
      offset += block.length;
      yield block;
    }
  }
  return { size, version, stream };
}

module.exports = { createMediaReader, mediaBlock, remoteMedia };
