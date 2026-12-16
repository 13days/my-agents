const { pipeline } = require('node:stream/promises');
const { basename } = require('node:path');
const { mediaType } = require('../conversation-state').links;

function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end && start < size ? { start, end } : null;
}

async function serveMedia(req, res, source, path, download) {
  const { file, size, version, stream } = source;
  try {
    if (res.destroyed) return;
    const etag = '"' + version + '"';
    const range = req.headers.range && (!req.headers['if-range'] || req.headers['if-range'] === etag);
    const span = range ? byteRange(req.headers.range, size) : { start:0, end:size - 1 };
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    if (!span) {
      res.writeHead(416, { 'Content-Range':'bytes */' + size });
      return res.end();
    }
    const { start, end } = span;
    const type = mediaType(path);
    if (type === 'application/zip') download = true;
    if (type.startsWith('text/html')) {
      // Interactive standalone reports run in an opaque origin with no access
      // to panel credentials, external resources or network APIs.
      res.setHeader('Content-Security-Policy', "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    }
    const name = encodeURIComponent(basename(path)).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16));
    res.writeHead(range ? 206 : 200, {
      'Content-Type':type, 'Content-Length':end - start + 1, ETag:etag,
      'Content-Disposition':(download ? 'attachment' : 'inline') + "; filename*=UTF-8''" + name,
      'X-Content-Type-Options':'nosniff', 'Cross-Origin-Resource-Policy':'same-origin',
      'Referrer-Policy':'no-referrer',
      ...(range ? { 'Content-Range':`bytes ${start}-${end}/${size}` } : {}),
    });
    if (req.method === 'HEAD') return res.end();
    await pipeline(file ? file.createReadStream({ start, end, autoClose:false }) : stream(start, end), res);
  } catch (error) {
    if (!res.headersSent) throw error;
    if (!res.destroyed) res.destroy();
  } finally { await file?.close(); }
}

module.exports = { serveMedia, byteRange };
