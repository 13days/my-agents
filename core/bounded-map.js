// Bounded LRU Map with optional per-entry TTL and total byte budget.
function createBoundedMap({ maxEntries = Infinity, ttlMs = 0, maxBytes = Infinity, sizeOf = null, onEvict = null, now = Date.now } = {}) {
  const map = new Map();
  let totalBytes = 0;

  function expired(entry, ts) {
    return ttlMs > 0 && ts - entry.at >= ttlMs;
  }
  function removeEntry(key, entry, reason) {
    map.delete(key);
    totalBytes = Math.max(0, totalBytes - entry.bytes);
    if (onEvict) { try { onEvict(key, entry.value, reason); } catch {} }
  }
  function prune(ts = now()) {
    let removed = 0;
    if (ttlMs > 0) {
      for (const [key, entry] of map) {
        if (expired(entry, ts)) { removeEntry(key, entry, 'expired'); removed++; }
      }
    }
    while (map.size > maxEntries || (maxBytes < Infinity && totalBytes > maxBytes && map.size > 0)) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      const entry = map.get(oldest);
      removeEntry(oldest, entry, 'evicted');
      removed++;
    }
    return removed;
  }
  function get(key) {
    const entry = map.get(key);
    if (!entry) return undefined;
    const ts = now();
    if (expired(entry, ts)) { removeEntry(key, entry, 'expired'); return undefined; }
    // Refresh LRU order on read.
    map.delete(key);
    map.set(key, entry);
    return entry.value;
  }
  function set(key, value) {
    const ts = now();
    const existing = map.get(key);
    if (existing) {
      map.delete(key);
      totalBytes = Math.max(0, totalBytes - existing.bytes);
    }
    const bytes = sizeOf ? Math.max(0, Number(sizeOf(value, key)) || 0) : 0;
    map.set(key, { value, at: ts, bytes });
    totalBytes += bytes;
    prune(ts);
    return api;
  }
  function has(key) {
    const entry = map.get(key);
    if (!entry) return false;
    if (expired(entry, now())) { removeEntry(key, entry, 'expired'); return false; }
    return true;
  }
  function del(key) {
    const entry = map.get(key);
    if (!entry) return false;
    removeEntry(key, entry, 'deleted');
    return true;
  }
  function clear() {
    if (onEvict) for (const [key, entry] of map) { try { onEvict(key, entry.value, 'cleared'); } catch {} }
    map.clear();
    totalBytes = 0;
  }
  function entries() {
    prune();
    return [...map.entries()].map(([k, e]) => [k, e.value]);
  }
  const api = {
    get, set, has, delete: del, clear, prune,
    get size() { return map.size; },
    get bytes() { return totalBytes; },
    keys: () => entries().map(([k]) => k),
    values: () => entries().map(([, v]) => v),
    entries,
    [Symbol.iterator]: () => entries()[Symbol.iterator](),
  };
  return api;
}

module.exports = { createBoundedMap };
