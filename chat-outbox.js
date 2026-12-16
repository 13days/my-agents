// Browser only. No timers that dispatch messages, including on reload/reconnect.
(function (root) {
  'use strict';
  const prefix = 'panel.outbox.v1:';
  const lifetime = 24 * 3600 * 1000;
  const limit = 30;
  const empty = () => ({ text: '', images: [], start: 0, end: 0, direction: 'none' });
  const valid = d => d && typeof d.text === 'string' && Array.isArray(d.images) && d.images.length <= 4 &&
    d.images.every(i => i && /^image\/(png|jpeg|webp|gif)$/.test(i.mimeType) && typeof i.data === 'string' && i.data.length <= 6990508 && /^[A-Za-z0-9+/]+=*$/.test(i.data));
  const content = d => d.text.length || d.images.length;
  const blank = () => ({ draft: empty(), queue: [], pending: [] });

  function store(getStorage, clock = Date.now) {
    // Keep oversized drafts usable through DOM eviction without writing partial/stale copies.
    const memory = new Map();
    const key = id => prefix + JSON.stringify(id || null);
    function remove(id) {
      memory.delete(id);
      try { getStorage().removeItem(key(id)); } catch {}
    }
    function sweep() {
      const s = getStorage(), entries = [];
      for (let i = s.length - 1; i >= 0; i--) {
        const k = s.key(i);
        if (!k?.startsWith(prefix)) continue;
        const at = Number(s.getItem(k)?.slice(0, 13));
        if (!at || clock() - at >= lifetime) s.removeItem(k);
        else entries.push([k, at]);
      }
      entries.sort((a,b) => b[1] - a[1]).slice(limit).forEach(([k]) => s.removeItem(k));
    }
    try { sweep(); } catch {}
    function read(id) {
      let raw = memory.get(id);
      if (!raw) { try { raw = getStorage().getItem(key(id)); } catch {} }
      if (raw) try {
        const data = JSON.parse(raw.slice(14));
        if (clock() - Number(raw.slice(0,13)) < lifetime && valid(data.draft) &&
            Array.isArray(data.queue) && data.queue.every(valid) && Array.isArray(data.pending) && data.pending.every(valid)) {
          // A previous document may have issued the POST immediately before unload.
          for (const row of data.pending) row.state = 'unknown';
          return data;
        }
      } catch {}
      remove(id);
      return blank();
    }
    function save(id, { draft, queue, pending }) {
      if (!content(draft) && !queue.length && !pending.length) { remove(id); return true; }
      // No payload for replay: only keep a short identifier while awaiting acknowledgment.
      const receipts = pending.map(row => ({ id: row.id, text: row.text.slice(0, 90), images: [] }));
      const raw = clock() + ':' + JSON.stringify({ draft, queue, pending: receipts });
      try {
        const s = getStorage();
        const fresh = !s.getItem(key(id));
        s.setItem(key(id), raw);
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
    return { save, read, remove, volatile: id => memory.has(id) };
  }

  function merge(queue, n) {
    const a = queue[n], b = queue[n + 1];
    if (!a || !b || a.images.length + b.images.length > 4) return false;
    const text = [a.text, b.text].filter(Boolean).join('\n\n');
    queue.splice(n, 2, { ...empty(), text, images: a.images.concat(b.images), start: text.length, end: text.length });
    return true;
  }

  function settle(data, id, result) {
    const i = data.pending.findIndex(row => row.id === id);
    if (i < 0) return;
    const row = data.pending[i];
    if (result === 'unknown') { row.state = result; row.images = []; return; }
    data.pending.splice(i, 1);
    if (result === 'unsent') data.queue.unshift({ ...row, state: result });
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = { store, merge, settle }; return; }
  const cache = store(() => root.sessionStorage);
  const button = (label, action, title = label) => {
    const el = document.createElement('button');
    el.type = 'button'; el.className = 'btn'; el.textContent = label; el.title = title;
    el.setAttribute('aria-label', title); el.onclick = action;
    return el;
  };
  function mount(v) {
    const form = document.getElementById('chat-form'), input = form.querySelector('#chat-prompt');
    let key = v.sessionId;
    const data = v.outbox?.data || cache.read(key);
    const box = document.createElement('details'), summary = document.createElement('summary');
    box.className = 'chat-outbox';
    form.querySelector('#chat-attachments').before(box);
    let volatile = cache.volatile(key), savedSelection;
    const active = () => v.outbox === api && form.isConnected && chatView === v;
    function save() {
      const before = volatile;
      volatile = !cache.save(key, data);
      if (before !== volatile) paint();
    }
    function capture() {
      if (v.outbox !== api) return;
      data.draft = { text: input.value, images: v.attachments.slice(), start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection };
      savedSelection = [input.selectionStart, input.selectionEnd, input.selectionDirection].join();
      save();
    }
    function restore() {
      const d = data.draft;
      v.attachments = d.images.slice(); input.value = d.text;
      input.setSelectionRange(d.start, d.end, d.direction);
      savedSelection = [input.selectionStart, input.selectionEnd, input.selectionDirection].join();
      paintChatAttachments(v); syncChatDraftButtons(v);
    }
    function change() { save(); paint(); }
    function stage() {
      if (!active() || v.readingImages || (!input.value.trim() && !v.attachments.length)) return;
      capture(); data.queue.push(data.draft); data.draft = empty(); restore(); change(); box.open = true; input.focus();
    }
    function take(item, send) {
      if (!active() || v.readingImages || !data.queue.includes(item)) return;
      if (input.value || v.attachments.length) return toast(rt('请先暂存或清空输入框', 'Stage or clear your draft first', '先に下書きを退避してください'), false);
      if (item.images.length && !can(v.engine, 'images')) return toast(rt('当前引擎不支持图片', 'This engine does not support images', '画像非対応です'), false);
      data.queue.splice(data.queue.indexOf(item), 1); data.draft = item; restore(); change(); input.focus();
      if (send) form.requestSubmit();
    }
    function paint() {
      const q = data.queue, pending = data.pending;
      box.hidden = !volatile && !q.length && !pending.length;
      const warning = volatile ? rt('存储不足或受限，刷新可能丢失', 'Storage unavailable; reload may lose drafts', '保存不可・再読み込みで消失する可能性あり') : '';
      summary.textContent = [warning, q.length && rt(`本地待发 ${q.length} · 仅手动发送`, `Local queue ${q.length} · manual only`, `送信待ち ${q.length} · 手動のみ`),
        pending.some(x => x.state === 'unknown') ? rt('投递未知，请核对记录', 'Delivery unknown; check history', '送信不明・履歴を確認') : pending.length && rt('等待服务端确认', 'Awaiting server', 'サーバー確認待ち')].filter(Boolean).join(' · ');
      box.replaceChildren(summary);
      const list = document.createElement('ol'); box.append(list);
      for (const [n, item] of [...q, ...pending].entries()) {
        const li = document.createElement('li'), text = document.createElement('span');
        const local = n < q.length, unknown = item.state === 'unknown', retry = item.state === 'unsent';
        const label = retry ? rt('未投递', 'Not sent', '未送信') : local ? '' : unknown ? rt('投递未知', 'Unknown', '不明') : rt('确认中', 'Pending', '確認中');
        text.textContent = [label, item.text.slice(0, 240), item.images.length && `［${item.images.length} ${rt('图片','images','画像')}］`].filter(Boolean).join(' · ');
        li.append(text); list.append(li);
        if (local) {
          const move = delta => { q.splice(n, 1); q.splice(n + delta, 0, item); change(); };
          li.append(button(rt('编辑','Edit','編集'), () => take(item, false)), button(retry ? rt('重试','Retry','再試行') : rt('发送','Send','送信'), () => take(item, true)));
          if (n) li.append(button('↑', () => move(-1), rt('上移','Move up','上へ')));
          if (q[n+1]) li.append(button('↓', () => move(1), rt('下移','Move down','下へ')), button(rt('合并下一条','Merge next','次と結合'), () => {
            if (merge(q, n)) change(); else toast(rt('合并后超过 4 张图片','More than four images','画像は4枚まで'), false);
          }));
        }
        if (local || unknown) li.append(button(local ? rt('删除','Delete','削除') : rt('忽略','Dismiss','閉じる'), () => {
          const rows = local ? q : pending;
          if (rows.includes(item)) { rows.splice(rows.indexOf(item), 1); change(); }
        }));
      }
    }
    const api = v.outbox = {
      data, capture, paint,
      rekey(id) { if (key !== id) { cache.remove(key); key = id; save(); } },
      begin(turn) {
        data.draft = empty();
        data.pending.push({ ...empty(), id: turn.id, state: 'pending', text: turn.user.text, images: turn.user.images });
        change();
      },
      settle(id, result) { settle(data, id, result); change(); }
    };
    const stageBtn = button('≡+', stage, rt('暂存到本地队列（仅当前标签页，手动发送）','Stage locally (this tab, manual send only)','一時保存（このタブのみ、手動送信）'));
    stageBtn.classList.add('outbox-stage'); form.querySelector('#chat-attach').after(stageBtn);
    input.addEventListener('input', capture);
    for (const event of ['select','keyup','pointerup','blur','selectionchange']) input.addEventListener(event, () => {
      if (active() && savedSelection !== [input.selectionStart,input.selectionEnd,input.selectionDirection].join()) capture();
    });
    restore(); paint();
  }
  root.ChatOutbox = { mount, remove: cache.remove };
})(globalThis);
