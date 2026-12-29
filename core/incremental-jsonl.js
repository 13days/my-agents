const fs = require('fs');

const HEAD_BYTES = 256;
const DEFAULT_MAX_LINE_BYTES = 32 * 1024 * 1024;

// Materialize a small standalone copy so V8 SlicedStrings cannot pin a large
// chunk or file buffer in large_object_space.
function detachString(value) {
  return typeof value === 'string' && value.length ? Buffer.from(value).toString('utf8') : value;
}

function prefixBytes(parts, len) {
  const out = Buffer.allocUnsafe(Math.min(len, HEAD_BYTES));
  let written = 0;
  for (const part of parts) {
    const copy = Math.min(part.length, out.length - written);
    part.copy(out, written, 0, copy);
    written += copy;
    if (written >= out.length) break;
  }
  return out;
}

// Stream UTF-8 lines in bounded byte chunks so multi-hundred-MB JSONL files
// never allocate a single giant string (or hit V8's ~512 MiB max string length).
// When `skip(headBuffer)` returns true, the rest of the line is discarded at the
// raw byte level without UTF-8 decoding or buffering multi-MB skipped lines.
function forEachLine(fp, consume, chunkSize = 256 * 1024, { skip, maxLineBytes = DEFAULT_MAX_LINE_BYTES } = {}) {
  let fd;
  try { fd = fs.openSync(fp, 'r'); } catch { return false; }
  try {
    const stat = fs.fstatSync(fd);
    const buffer = Buffer.allocUnsafe(Math.min(chunkSize, Math.max(stat.size, 1)));
    let offset = 0, parts = [], partLen = 0, skipping = false, checkedSkip = false;
    while (offset < stat.size) {
      const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, stat.size - offset), offset);
      if (!n) break;
      offset += n;
      let start = 0;
      while (start < n) {
        const nl = buffer.indexOf(10, start);
        const end = nl >= 0 && nl < n ? nl : -1;
        if (skipping) {
          if (end < 0) { start = n; break; }
          skipping = false; checkedSkip = false; start = end + 1;
          continue;
        }
        if (end >= 0) {
          if (!parts.length) {
            if (end > start && end - start <= maxLineBytes && (!skip || !skip(buffer.subarray(start, Math.min(end, start + HEAD_BYTES))))) {
              consume(buffer.toString('utf8', start, end));
            }
          } else {
            if (end > start) { parts.push(buffer.subarray(start, end)); partLen += end - start; }
            if (partLen > 0 && partLen <= maxLineBytes && (checkedSkip || !skip || !skip(prefixBytes(parts, partLen)))) {
              consume(Buffer.concat(parts, partLen).toString('utf8'));
            }
            parts = []; partLen = 0; checkedSkip = false;
          }
          start = end + 1;
        } else {
          const tail = Buffer.from(buffer.subarray(start, n));
          parts.push(tail); partLen += tail.length;
          if (partLen > maxLineBytes) { skipping = true; parts = []; partLen = 0; }
          else if (skip && !checkedSkip && partLen >= HEAD_BYTES) {
            if (skip(prefixBytes(parts, partLen))) { skipping = true; parts = []; partLen = 0; }
            else checkedSkip = true;
          }
          start = n;
        }
      }
    }
    if (!skipping && partLen > 0 && (checkedSkip || !skip || !skip(prefixBytes(parts, partLen)))) {
      consume(Buffer.concat(parts, partLen).toString('utf8'));
    }
    return true;
  } finally { fs.closeSync(fd); }
}

// A rewrite can reuse an inode and grow past the previous EOF between polls.
// Compare bounded samples of the old prefix before extending a live index.
function prefixSample(fd, end) {
  const n = Math.min(2048,end);
  const data = Buffer.allocUnsafe(n);
  const first = Math.min(n,1024);
  if (fs.readSync(fd,data,0,first,0) !== first ||
      (n > first && fs.readSync(fd,data,first,n-first,end-(n-first)) !== n-first)) return null;
  return data;
}

// Each reader retains parsed state, not raw rollout records. Re-read only the
// appended bytes; preserve an incomplete UTF-8/JSON line until the next append.
function updateJsonLines(fp, cached, initialize, consume, { skip, acceptLine, maxLineBytes = DEFAULT_MAX_LINE_BYTES, maxReadBytes = Infinity, completeLinesOnly = false, verifyAppend = false } = {}) {
  let fd;
  try { fd = fs.openSync(fp, 'r'); } catch { return null; }
  try {
    const stat = fs.fstatSync(fd);
    if (verifyAppend && cached?.offset && stat.size > cached.offset &&
        !prefixSample(fd,cached.offset)?.equals(cached.sample || Buffer.alloc(0))) cached = null;
    let extendedEof = false;
    if (cached?.eof && stat.size > cached.offset) {
      const first = Buffer.allocUnsafe(1); fs.readSync(fd, first, 0, 1, cached.offset); extendedEof = first[0] !== 10;
    }
    if (!cached || extendedEof || cached.ino !== stat.ino || cached.dev !== stat.dev || stat.size < cached.offset ||
        (stat.size === cached.offset && (stat.mtimeMs !== cached.mtime || (verifyAppend && stat.ctimeMs !== cached.ctime)))) {
      cached = { ...initialize(), ino: stat.ino, dev: stat.dev, offset: 0, mtime: stat.mtimeMs, pending: Buffer.alloc(0), skipping: false };
    }
    const consumeLine = (line, complete = true) => {
      if (complete && acceptLine && !acceptLine(line)) return true;
      let row; try { row = JSON.parse(line); } catch { return false; }
      if (!row || typeof row !== 'object') return true;
      consume(cached, row);
      return true;
    };
    const until = Math.min(stat.size, cached.offset + maxReadBytes);
    const remaining = until - cached.offset;
    if (remaining > 0) {
      cached.eof = false;
      const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, remaining));
      let parts = cached.pending.length ? [cached.pending] : [];
      let partLen = cached.pending.length;
      let skipping = !!cached.skipping;
      let checkedSkip = false;
      while (cached.offset < until) {
        const n = fs.readSync(fd, buffer, 0, Math.min(buffer.length, until - cached.offset), cached.offset);
        if (!n) break;
        cached.offset += n;
        let start = 0;
        while (start < n) {
          const nl = buffer.indexOf(10, start);
          const end = nl >= 0 && nl < n ? nl : -1;
          if (skipping) {
            if (end < 0) { start = n; break; }
            skipping = false; checkedSkip = false; start = end + 1;
            continue;
          }
          if (end >= 0) {
            if (!parts.length) {
              if (end > start && end - start <= maxLineBytes && (!skip || !skip(buffer.subarray(start, Math.min(end, start + HEAD_BYTES))))) {
                consumeLine(buffer.toString('utf8', start, end));
              }
            } else {
              if (end > start) { parts.push(buffer.subarray(start, end)); partLen += end - start; }
              if (partLen > 0 && partLen <= maxLineBytes && (checkedSkip || !skip || !skip(prefixBytes(parts, partLen)))) {
                consumeLine(Buffer.concat(parts, partLen).toString('utf8'));
              }
              parts = []; partLen = 0; checkedSkip = false;
            }
            start = end + 1;
          } else {
            const tail = Buffer.from(buffer.subarray(start, n));
            parts.push(tail); partLen += tail.length;
            if (partLen > maxLineBytes) { skipping = true; parts = []; partLen = 0; }
            else if (skip && !checkedSkip && partLen >= HEAD_BYTES) {
              if (skip(prefixBytes(parts, partLen))) { skipping = true; parts = []; partLen = 0; }
              else checkedSkip = true;
            }
            start = n;
          }
        }
      }
      cached.skipping = skipping;
      cached.pending = !skipping && partLen > 0 ? Buffer.concat(parts, partLen) : Buffer.alloc(0);
    }
    // Historical exports may omit the final newline. Consume a complete JSON
    // record once, but rebuild if a later write extends that same line.
    if (!completeLinesOnly && until === stat.size && !cached.skipping && cached.pending.length) {
      if (skip && skip(cached.pending.subarray(0, Math.min(cached.pending.length, HEAD_BYTES)))) {
        cached.pending = Buffer.alloc(0); cached.eof = true;
      } else if (consumeLine(cached.pending.toString('utf8'), false)) {
        cached.pending = Buffer.alloc(0); cached.eof = true;
      }
    }
    cached.mtime = stat.mtimeMs;
    cached.ctime = stat.ctimeMs;
    if (verifyAppend && remaining > 0) cached.sample = prefixSample(fd,cached.offset);
    return cached;
  } finally { fs.closeSync(fd); }
}

// Use bytes consumed as a conservative working-set proxy, not a heap estimate.
// Keep a single oversized open session so appends don't reparse it every poll.
function retainHistory(cache, file, entry) {
  cache.delete(file);
  cache.set(file,entry);
  let bytes = 0;
  for (const value of cache.values()) bytes += value.offset;
  while (cache.size > 1 && (cache.size > 8 || bytes > 96 * 1024 * 1024)) {
    const [key,oldest] = cache.entries().next().value;
    cache.delete(key);
    bytes -= oldest.offset;
  }
}
module.exports = { updateJsonLines, forEachLine, detachString, retainHistory, newestJsonRows };

// Find Claude prompts from the end without doubling the entire suffix. Track
// offsets across chunk boundaries; only materialize candidate records.
function* newestJsonRows(fd,size) {
  const chunk=Buffer.allocUnsafe(Math.min(size,65536));
  let end=size, pos=size;
  while (pos>0) {
    const n=Math.min(pos,chunk.length);
    pos-=n;
    if (fs.readSync(fd,chunk,0,n,pos)!==n) throw Error('Transcript changed during read');
    let cursor=n;
    while (cursor>0) {
      const lf=chunk.lastIndexOf(10,cursor-1);
      if (lf<0 && pos>0) break;
      const from=lf+1, start=pos+from, length=end-start;
      end=start-1;
      cursor=lf;
      if (length<=0) continue;
      const head=chunk.toString('latin1',from,Math.min(n,from+64));
      if (/^\{"type":"(?:assistant|api-request(?:-blob|-shape)?|call-started|cost-state)",/.test(head)) continue;
      let bytes;
      if (from+length<=n) bytes=chunk.subarray(from,from+length);
      else {
        bytes=Buffer.allocUnsafe(length);
        if (fs.readSync(fd,bytes,0,length,start)!==length) throw Error('Transcript changed during read');
      }
      let row;
      try { row=JSON.parse(bytes.toString('utf8')); } catch { continue; }
      if (row && typeof row==='object') yield row;
    }
    // A newline at byte zero leaves no preceding line in this block.
  }
}
