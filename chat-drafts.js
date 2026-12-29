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
    // A background UI swap must never evict a draft that only exists in this tab.
    function checkpoint() {
      for (const [id,raw] of memory) {
        try {
          const s = getStorage();
          s.setItem(key(id),raw);
          if (s.getItem(key(id)) !== raw) return false;
          memory.delete(id);
        } catch { return false; }
      }
      return true;
    }
    function recover(entries) {
      for (const [id, raw] of entries) {
        if (typeof id !== 'string' || typeof raw !== 'string' || getStorage().getItem(key(id))) continue;
        memory.set(id,raw);
        read(id); // Reapply the same validation and expiry as a normal draft.
      }
      checkpoint();
    }
    return { save, read, remove, version, checkpoint, pending:()=>new Map(memory), recover, volatile: id => memory.has(id) };
  }

  // Keep the native textarea (IME, selections and saved drafts). Image numbers
  // are scoped to this draft's attachment array and follow thumbnail order.
  const imageMarker = /\[(图片|Image|画像) #([1-9]\d?)\]/g;
  function imagePrompt(text,count) {
    return text.replace(imageMarker,(token,label,n)=>+n<=count ? '[Image #'+n+']' : token);
  }
  function imageReferences(input,view,rt) {
    const doc=input.ownerDocument;
    const mirror=doc.createElement('div');
    mirror.className='chat-image-marks';
    mirror.setAttribute('aria-hidden','true');
    input.before(mirror);
    const label=n=>'['+rt('图片','Image','画像')+' #'+n+']';
    const scroll=()=>{mirror.scrollTop=input.scrollTop;};
    input.addEventListener('scroll',scroll);
    let lastText,lastCount;
    function paint() {
      const count=view.attachments.length;
      if (lastCount===count && lastText===input.value) return;
      lastCount=count; lastText=input.value;
      mirror.replaceChildren();
      mirror.hidden=!count;
      if (!count) return;
      let at=0;
      for (const match of lastText.matchAll(imageMarker)) {
        if (+match[2]>count) continue;
        const mark=doc.createElement('mark');
        mark.textContent=match[0];
        mirror.append(lastText.slice(at,match.index),mark);
        at=match.index+match[0].length;
      }
      mirror.append(lastText.slice(at)+'\u200b');
      scroll();
    }
    function anchor() {
      return {text:input.value,start:input.selectionStart,end:input.selectionEnd};
    }
    function insert(numbers,position=anchor()) {
      if (!numbers.length) return;
      let {text,start,end}=position;
      // Encoding may finish after the user has typed more. Never overwrite
      // those edits or use the caret of a different conversation.
      const changed=text!==input.value;
      if (changed) {
        if (!input.value.startsWith(text.slice(0,start))) start=input.selectionStart;
        end=start;
      }
      const before=input.value.slice(0,start),after=input.value.slice(end);
      const refs=(/\S$/.test(before)?' ':'')+numbers.map(label).join(' ')+(/^\s/.test(after)?'':' ');
      input.setRangeText(refs,start,end,changed?'preserve':'end');
      input.dispatchEvent(new doc.defaultView.Event('input',{bubbles:true}));
    }
    function remove(number) {
      for (const m of [...input.value.matchAll(imageMarker)].reverse()) {
        const n=+m[2];
        if (n<number || n>view.attachments.length) continue;
        const end=m.index+m[0].length;
        if (n===number) input.setRangeText('',m.index,end+Number(input.value[end]===' '),'preserve');
        else input.setRangeText('['+m[1]+' #'+(n-1)+']',m.index,end,'preserve');
      }
    }
    input.addEventListener('beforeinput',event=>{
      if (!event.cancelable || event.isComposing || input.selectionStart!==input.selectionEnd ||
          !['deleteContentBackward','deleteContentForward'].includes(event.inputType)) return;
      const at=input.selectionStart-(event.inputType==='deleteContentBackward'?1:0);
      for (const m of input.value.matchAll(imageMarker)) {
        if (+m[2]>view.attachments.length || at<m.index || at>=m.index+m[0].length) continue;
        event.preventDefault();
        input.setRangeText('',m.index,m.index+m[0].length,'start');
        input.dispatchEvent(new doc.defaultView.Event('input',{bubbles:true}));
        break;
      }
    });
    return {label,paint,insert,remove,anchor};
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
    function checkpoint(allowBackup = false) {
      capture();
      if (disposed || !input) return true;
      if (cache.volatile(id)) return allowBackup || cache.checkpoint();
      // If storage was cleared behind our back, save the visible draft again.
      const saved = cache.read(id);
      if (content(snapshot) && (saved.text !== snapshot.text || saved.start !== snapshot.start || saved.end !== snapshot.end ||
          saved.direction !== snapshot.direction || saved.images.length !== snapshot.images.length ||
          saved.images.some((image,i)=>image.data !== snapshot.images[i].data || image.mimeType !== snapshot.images[i].mimeType))) {
        if (!cache.save(id,snapshot)) return allowBackup;
        version = cache.version(id);
      }
      return true;
    }
    return { mount, capture, sync, take, rekey, dispose, checkpoint };
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { store, bind, imagePrompt }; return; }
  if (root.frameElement?.matches('iframe.split-frame') && root.parent.ChatDrafts) {
    root.ChatDrafts = root.parent.ChatDrafts;
    return;
  }
  const cache = store(() => root.sessionStorage);
  // sessionStorage is smaller than the allowed image payload. Keep an overflow
  // record only for an actual refresh. The per-tab receipt never contains text.
  async function transfer(token, entries) {
    const db = await new Promise((resolve,reject)=>{
      const open = indexedDB.open('panel-refresh-drafts',1);
      open.onupgradeneeded = () => open.result.createObjectStore('pending').createIndex('expiry','until');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise((resolve,reject)=>{
        const tx = db.transaction('pending','readwrite'), store = tx.objectStore('pending');
        const expired = store.index('expiry').openKeyCursor(IDBKeyRange.upperBound(Date.now()));
        expired.onsuccess = () => {
          const cursor = expired.result;
          if (cursor) { store.delete(cursor.primaryKey); cursor.continue(); }
        };
        let read;
        if (entries) store.put({entries,until:Date.now()+600000},token);
        else { read = store.get(token); store.delete(token); }
        tx.oncomplete = () => resolve(read?.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }
  async function backup() {
    if (cache.checkpoint()) return null;
    const entries = cache.pending();
    const token = Array.from(crypto.getRandomValues(new Uint32Array(4)),n=>n.toString(16).padStart(8,'0')).join('');
    await transfer(token,entries);
    return {
      token, discard:()=>transfer(token).catch(()=>{}),
      current() {
        const current = cache.pending();
        return current.size === entries.size && [...entries].every(([id,raw])=>current.get(id)===raw);
      },
    };
  }
  async function recover() {
    let token;
    try {
      token = JSON.parse(sessionStorage.getItem('panel.refresh.v1'))?.overflow;
      if (!/^[a-f0-9]{32}$/.test(token)) return;
      const row = await transfer(token);
      if (row?.until > Date.now()) cache.recover(row.entries);
    } catch {
      if (token) console.warn('Unable to recover the previous temporary draft backup');
    }
  }
  root.ChatDrafts = { hasContent:id=>!!content(cache.read(id)), imageReferences, imagePrompt, ready:recover(), backup, bind: (...args) => bind(cache, ...args), remove: cache.remove, checkpoint:cache.checkpoint };
})(globalThis);
