// Browser only. No timers that dispatch messages, including on reload/reconnect.
(function (root) {
  'use strict';
  const { imageLimits, imageBytes, attachmentBytes } = root.ConversationState || require('./conversation-state');
  const prefix = 'panel.autodraft.v1:';
  const lifetime = 24 * 3600 * 1000;
  const limit = 30;
  const empty = () => ({ text: '', images: [], start: 0, end: 0, direction: 'none' });
  const valid = d => d && typeof d.text === 'string' && Array.isArray(d.images) && d.images.length <= imageLimits.count &&
    d.images.every(i => i && /^image\/(png|jpeg|webp|gif)$/.test(i.mimeType) && typeof i.data === 'string' && imageBytes(i.data) <= imageLimits.single && /^[A-Za-z0-9+/]+=*$/.test(i.data)) && attachmentBytes(d.images) <= imageLimits.total;
  const content = d => d.text.length || d.images.length;


  // Same-tab split frames reuse the parent cache. An identity token also
  // distinguishes deletion from a later save in the same millisecond.
  const revisions = new WeakMap();
  function store(getStorage, clock = Date.now) {
    // Keep oversized drafts usable through DOM eviction without writing partial/stale copies.
    const memory = new Map();
    let storage;
    try { storage = getStorage(); } catch {}
    const versions = revisions.get(storage) || new Map();
    if (storage) revisions.set(storage, versions);
    function changed(k) {
      versions.delete(k);
      versions.set(k, {});
      if (versions.size > limit * 4) versions.delete(versions.keys().next().value);
    }
    function version(id) {
      const k = key(id);
      if (!versions.has(k)) changed(k);
      return versions.get(k);
    }
    const key = id => prefix + JSON.stringify(id || null);
    function remove(id) {
      changed(key(id)); memory.delete(id);
      try { getStorage().removeItem(key(id)); } catch {}
    }
    function sweep() {
      const s = getStorage(), entries = [];
      for (let i = s.length - 1; i >= 0; i--) {
        const k = s.key(i);
        if (!k?.startsWith(prefix)) continue;
        const at = Number(s.getItem(k)?.slice(0, 13));
        if (!at || clock() - at >= lifetime) { changed(k); s.removeItem(k); }
        else entries.push([k, at]);
      }
      entries.sort((a,b) => b[1] - a[1]).slice(limit).forEach(([k]) => { changed(k); s.removeItem(k); });
    }
    try { sweep(); } catch {}
    function read(id) {
      let raw = memory.get(id);
      if (!raw) { try { raw = getStorage().getItem(key(id)); } catch {} }
      if (raw) try {
        const data = JSON.parse(raw.slice(14));
        if (clock() - Number(raw.slice(0,13)) < lifetime && valid(data)) return data;
      } catch {}
      if (raw) remove(id);
      return empty();
    }
    function save(id, draft) {
      if (!content(draft)) { remove(id); return true; }
      const raw = clock() + ':' + JSON.stringify(draft);
      try {
        const s = getStorage();
        const fresh = !s.getItem(key(id));
        s.setItem(key(id), raw); changed(key(id));
        if (fresh) sweep();
        memory.delete(id);
        return true;
      } catch {
        remove(id);
        memory.set(id, raw);
        while (memory.size > 8 || (memory.size > 1 && [...memory.values()].reduce((n, x) => n + x.length, 0) > 32e6)) memory.delete(memory.keys().next().value);
        return false;
      }
    }
    return { save, read, remove, version, volatile: id => memory.has(id) };
  }

  function bind(cache, view, refresh, warn) {
    let id = view.sessionId, input, timer, warned = false, revision = 0, disposed = false;
    let snapshot = cache.read(id), version = cache.version(id);
    function unchanged() {
      return input.value === snapshot.text && view.attachments.length === snapshot.images.length &&
        snapshot.images.every((x,i) => x === view.attachments[i]);
    }
    function sync() {
      if (disposed || version === cache.version(id) || (input && !unchanged())) return false;
      clearTimeout(timer);
      snapshot = cache.read(id); version = cache.version(id); revision++;
      if (input) { restore(); refresh(); }
      return true;
    }
    function capture() {
      clearTimeout(timer);
      if (disposed || !input) return;
      // Cursor movement and cached DOM eviction must not overwrite another view.
      if (sync()) return;
      if (snapshot.text === input.value && snapshot.start === input.selectionStart &&
          snapshot.end === input.selectionEnd && snapshot.direction === input.selectionDirection &&
          snapshot.images.length === view.attachments.length && snapshot.images.every((x,i) => x === view.attachments[i])) return;
      snapshot = { text: input.value, images: view.attachments.slice(), start: input.selectionStart,
        end: input.selectionEnd, direction: input.selectionDirection };
      if (cache.save(id, snapshot)) warned = false;
      else if (!warned) { warned = true; warn(); }
      version = cache.version(id);
    }
    function restore() {
      input.value = snapshot.text;
      view.attachments = snapshot.images.slice();
      input.setSelectionRange(snapshot.start, snapshot.end, snapshot.direction);
    }
    function mount(next) {
      if (input) capture();
      sync(); input = next;
      restore();
      function schedule(event) {
        if (input !== next || disposed) return;
        if (event.type === 'input') revision++;
        clearTimeout(timer);
        timer = setTimeout(capture, 200);
      }
      input.addEventListener('focus', () => { if (input === next) sync(); });
      input.addEventListener('input', schedule);
      input.addEventListener('select', schedule);
      input.addEventListener('keyup', schedule);
      input.addEventListener('pointerup', schedule);
    }
    function rekey(next) {
      if (disposed || id === next) return;
      capture();
      cache.remove(id);
      id = next;
      if (content(snapshot)) cache.save(id, snapshot);
      version = cache.version(id);
    }
    // A submission is never a replayable draft. Restore only into an untouched composer.
    function take() {
      capture();
      const sent = snapshot, token = ++revision;
      clearTimeout(timer);
      cache.remove(id);
      snapshot = empty(); version = cache.version(id);
      return () => {
        if (disposed || token !== revision || version !== cache.version(id) || input.value || view.attachments.length || view.readingImages) return;
        snapshot = sent;
        restore(); cache.save(id, sent); version = cache.version(id); refresh();
      };
    }
    function dispose() { disposed = true; clearTimeout(timer); cache.remove(id); }
    return { mount, capture, sync, take, rekey, dispose };
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { store, bind }; return; }
  if (root.frameElement?.matches('iframe.split-frame') && root.parent.ChatDrafts) {
    root.ChatDrafts = root.parent.ChatDrafts;
    return;
  }
  const cache = store(() => root.sessionStorage);
  root.ChatDrafts = { bind: (...args) => bind(cache, ...args), remove: cache.remove };
})(globalThis);
