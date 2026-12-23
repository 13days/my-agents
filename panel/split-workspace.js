'use strict';

function createSplitWorkspace(app) {
  const { splitLeaves, replaceSplitLeaf, readSplitLayout } = app.layout;
  const main = document.getElementById('main'), surface = document.getElementById('split-surface');
  const primary = document.getElementById('split-primary');
  const frames = new Map(), dividers = new Map(), boxes = new Map();
  const storageKey = 'panel-split-layout-v1', mime = 'application/x-my-agents-session';
  const paneGap = 1;
  const { tr } = app;
  let tree = '', active = '', dragging = null, resizing = false, picker = null;
  try { tree = readSplitLayout(sessionStorage.getItem(storageKey)); } catch {}
  const preview = document.createElement('div');
  preview.className = 'split-preview'; preview.hidden = true;
  const caption = document.createElement('span'); preview.append(caption); surface.append(preview);

  function save() {
    try {
      if (tree === '') sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, JSON.stringify(tree));
    } catch {}
  }
  const element = id => id === '' ? primary : frames.get(id);
  function markActive(id) {
    if (!element(id)) return;
    active = id;
    for (const [key, node] of [['', primary], ...frames]) node.toggleAttribute('data-pane-active', key === id);
    if (id) app.onView?.(id);
  }
  function focus(id) {
    markActive(id);
    const frame = frames.get(id);
    const doc = frame ? frame.contentDocument : document;
    (doc?.querySelector('#chat-prompt') || frame || document.getElementById('split-open')).focus({ preventScroll: true });
    if (surface.scrollHeight > main.clientHeight) element(id).scrollIntoView({ block: 'nearest' });
  }
  function coordinates(node, box) {
    Object.assign(node.style, { left: box.x + 'px', top: box.y + 'px', width: box.w + 'px', height: box.h + 'px' });
  }
  function clampRatio(branch, box, ratio) {
    const size = branch.axis === 'x' ? box.w : box.h;
    const min = Math.min(0.42, (branch.axis === 'x' ? 240 : 130) / Math.max(1, size));
    return Math.max(min, Math.min(1 - min, ratio));
  }
  function dividerFor(branch) {
    let bar = dividers.get(branch);
    if (bar) return bar;
    bar = document.createElement('div'); bar.className = 'split-divider'; bar.tabIndex = 0;
    const horizontal = branch.axis === 'x';
    let grabOffset = 0;
    bar.setAttribute('role', 'separator'); bar.setAttribute('aria-orientation', horizontal ? 'vertical' : 'horizontal');
    bar.setAttribute('aria-label', tr('调整分屏大小', 'Resize panes', 'ペインのサイズを変更'));
    bar.onpointerdown = event => {
      if (event.button !== 0) return;
      const bounds = bar.getBoundingClientRect();
      grabOffset = horizontal ? event.clientX - bounds.left : event.clientY - bounds.top;
      event.preventDefault(); bar.focus({ preventScroll:true }); bar.setPointerCapture(event.pointerId);
      resizing = true; surface.classList.add('split-resizing');
    };
    bar.onpointermove = event => {
      if (!bar.hasPointerCapture(event.pointerId)) return;
      const bounds = surface.getBoundingClientRect(), box = bar.splitBox;
      const offset = horizontal ? event.clientX - bounds.left - box.x : event.clientY - bounds.top - box.y;
      const ratio = (offset - grabOffset) / ((horizontal ? box.w : box.h) - paneGap);
      branch.ratio = clampRatio(branch, box, ratio); layout();
    };
    bar.onlostpointercapture = () => { resizing = false; surface.classList.remove('split-resizing'); save(); };
    bar.onkeydown = event => {
      const sign = (horizontal ? { ArrowLeft: -1, ArrowRight: 1 } : { ArrowUp: -1, ArrowDown: 1 })[event.key];
      if (sign) { event.preventDefault(); branch.ratio = clampRatio(branch, bar.splitBox, branch.ratio + sign * .05); layout(); save(); }
    };
    bar.ondblclick = () => { branch.ratio = .5; layout(); save(); };
    dividers.set(branch, bar); surface.append(bar); return bar;
  }
  function layout() {
    const split = app.visible() && typeof tree !== 'string';
    surface.classList.toggle('is-split', split);
    const width = main.clientWidth, height = main.clientHeight;
    const leaves = splitLeaves(tree), stacked = split && width < 640;
    const used = new Set();
    function place(id, box) {
      let node = element(id);
      if (!node) {
        node = document.createElement('iframe'); node.className = 'split-frame';
        node.dataset.session = id; node.title = app.item(id)?.name || tr('对话分屏', 'Conversation pane', '会話の分割表示');
        frames.set(id, node); node.src = '/sessions/' + encodeURIComponent(id);
        surface.append(node);
      }
      coordinates(node, box); boxes.set(id, box);
    }
    function divide(branch, box) {
      if (typeof branch === 'string') { place(branch, box); return; }
      const horizontal = branch.axis === 'x';
      const size = horizontal ? box.w : box.h, start = Math.round((size - paneGap) * clampRatio(branch, box, branch.ratio));
      const first = { ...box }, second = { ...box }, between = { ...box };
      if (horizontal) { first.w = start; second.x += start + paneGap; second.w -= start + paneGap; between.x += start; between.w = paneGap; }
      else { first.h = start; second.y += start + paneGap; second.h -= start + paneGap; between.y += start; between.h = paneGap; }
      const bar = dividerFor(branch);
      bar.splitBox = box; bar.setAttribute('aria-valuenow', Math.round(100 * start / size));
      used.add(branch); coordinates(bar, between);
      divide(branch.first, first); divide(branch.second, second);
    }
    boxes.clear();
    const total = stacked ? Math.max(height, leaves.length * 300) : height;
    surface.style.minHeight = stacked ? total + 'px' : '';
    if (split && stacked) {
      const step = (total + paneGap) / leaves.length;
      leaves.forEach((id, index) => {
        const y = Math.round(index * step);
        place(id, { x: 0, y, w: width, h: Math.round((index + 1) * step) - paneGap - y });
      });
    } else if (split) divide(tree, { x: 0, y: 0, w: width, h: height });
    else { primary.removeAttribute('style'); boxes.set('', { x: 0, y: 0, w: width, h: height }); }
    for (const [key, bar] of dividers) if (!used.has(key)) { bar.remove(); dividers.delete(key); }
    for (const [id, frame] of frames) if (!leaves.includes(id)) { frame.remove(); frames.delete(id); }
    markActive(leaves.includes(active) ? active : '');
  }
  function remove(id) {
    if (!id || !frames.has(id)) return;
    tree = replaceSplitLeaf(tree, id, null); layout(); save();
  }
  function insert(id, target, side) {
    if (!id || !app.visible()) return;
    if (id === app.primary()) { focus(''); return; }
    if (frames.has(id)) { focus(id); return; }
    if (splitLeaves(tree).length >= 4) { app.notify(tr('已打开四个窗口，关闭一个分屏即可添加会话。', 'Close a pane to add another conversation.', '4 ペインが開いています。追加するにはいずれかを閉じてください。')); return; }
    const before = side === 'left' || side === 'top';
    const branch = { axis: ['left','right'].includes(side) ? 'x' : 'y', ratio: .5, first: before ? id : target, second: before ? target : id };
    tree = replaceSplitLeaf(tree, target, branch);
    layout(); save(); focus(id);
  }
  function choose(frame) {
    const target = frame?.dataset.session || '';
    if (!app.visible() || (frame && frames.get(target) !== frame)) return;
    picker?.close();
    const dialog = document.createElement('dialog'); picker = dialog;
    dialog.className = 'split-picker';
    dialog.innerHTML = '<header><h3></h3><button type="button" data-close>×</button></header><input type="search" autocomplete="off"><div class="split-direction"></div><div class="split-results"></div>';
    const input = dialog.querySelector('input'), results = dialog.querySelector('.split-results');
    dialog.setAttribute('aria-label', tr('选择分屏会话', 'Choose a conversation', '分割する会話を選択'));
    dialog.querySelector('h3').textContent = tr('分屏查看', 'Split view', '分割表示');
    input.placeholder = input.ariaLabel = tr('搜索会话、项目或引擎', 'Search conversations, projects or engines', '会話、プロジェクト、エンジンを検索');
    const close = dialog.querySelector('[data-close]'); close.ariaLabel = tr('关闭', 'Close', '閉じる'); close.onclick = () => dialog.close();
    const box = boxes.get(target);
    let side = box && box.w < 620 && tree !== '' ? 'bottom' : 'right', limit = 50;
    for (const [id, label] of [['right',tr('向右分屏', 'Split right', '右に分割')], ['bottom',tr('向下分屏', 'Split below', '下に分割')]]) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'split-direction-' + id;
      b.textContent = label; b.setAttribute('aria-pressed', String(id === side));
      b.onclick = () => {
        side = id;
        for (const other of b.parentNode.children) other.setAttribute('aria-pressed', String(other === b));
      };
      dialog.querySelector('.split-direction').append(b);
    }
    function paint() {
      const query = input.value.trim().toLowerCase(), ids = splitLeaves(tree);
      const rows = app.items().filter(item => !query || [item.name,item.cwd,item.project,item.key,app.label(item.engine)].some(value => String(value || '').toLowerCase().includes(query)));
      results.replaceChildren();
      for (const row of rows.slice(0, limit)) {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'split-result';
        const title = document.createElement('span'), meta = document.createElement('small');
        title.textContent = row.name || row.key;
        const project = (row.cwd || row.project || '').split(/[\\/]/).filter(Boolean).pop();
        meta.textContent = [project,app.label(row.engine,true)].filter(Boolean).join(' · ');
        b.append(title, meta);
        const open = row.key === app.primary() || ids.includes(row.key);
        if (open) {
          const mark = document.createElement('i'); mark.textContent = tr('已打开', 'Open', '開いています'); b.append(mark);
        } else b.disabled = ids.length >= 4;
        b.onclick = () => { dialog.close(); insert(row.key, target, side); };
        results.append(b);
      }
      if (!rows.length || ids.length >= 4) {
        const note = document.createElement('p');
        note.textContent = ids.length >= 4 ? tr('已打开四窗，关闭一个分屏后可继续添加。','Four panes open. Close one to add another.', '4 ペインが開いています。追加するにはいずれかを閉じてください。') : tr('没有匹配的会话','No matching conversations', '一致する会話はありません');
        results.prepend(note);
      }
      if (rows.length > limit) {
        const more = document.createElement('button'); more.type = 'button'; more.textContent = tr('显示更多','Show more', 'さらに表示');
        more.onclick = () => { limit += 50; paint(); }; results.append(more);
      }
    }
    dialog.refresh = paint;
    let splitSearchTimer;
    input.oninput = e => { if (!e.isComposing) { limit = 50; clearTimeout(splitSearchTimer); splitSearchTimer = setTimeout(paint, 80); } };
    input.addEventListener('compositionend', () => { limit = 50; clearTimeout(splitSearchTimer); paint(); });
    input.onkeydown = event => {
      if (!event.isComposing && ['Enter','ArrowDown'].includes(event.key)) {
        event.preventDefault(); const first = results.querySelector('button:not(:disabled):not([hidden])');
        if (event.key === 'Enter') first?.click(); else first?.focus();
      }
    };
    dialog.onclose = () => { if (picker === dialog) picker = null; dialog.remove(); };
    dialog.onclick = event => {
      if (event.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
    };
    document.body.append(dialog); paint(); dialog.showModal(); input.focus();
  }

  const directions = { left:tr('放在左侧','Split left', '左側に配置'), right:tr('放在右侧','Split right', '右側に配置'), top:tr('放在上方','Split above', '上に配置'), bottom:tr('放在下方','Split below', '下に配置') };
  function destination(event) {
    if (!dragging || !app.visible() || !event.dataTransfer?.types.includes(mime)) return null;
    const rect = surface.getBoundingClientRect(), x = event.clientX - rect.left, y = event.clientY - rect.top;
    for (const [id, box] of boxes) {
      const dx = (x - box.x) / box.w, dy = (y - box.y) / box.h;
      if (dx < 0 || dx > 1 || dy < 0 || dy > 1) continue;
      const distances = { right: 1-dx, left: dx, bottom: 1-dy, top: dy };
      const side = Math.min(...Object.values(distances)) > .32 ? (tree && box.w < 620 ? 'bottom' : 'right') :
        Object.keys(distances).reduce((best, next) => distances[next] < distances[best] ? next : best, 'right');
      return { id, box, side };
    }
    return null;
  }
  function endDrag() { dragging = null; surface.classList.remove('split-dragging'); preview.hidden = true; }
  surface.addEventListener('dragover', event => {
    const dest = destination(event); if (!dest) { preview.hidden = true; return; }
    event.preventDefault(); event.dataTransfer.dropEffect = 'move';
    const { side } = dest, box = { ...dest.box };
    const open = dragging.key === app.primary() || frames.has(dragging.key), full = splitLeaves(tree).length >= 4;
    if (!open && !full) {
      if (side === 'right' || side === 'left') { box.w /= 2; if (side === 'right') box.x += box.w; }
      else { box.h /= 2; if (side === 'bottom') box.y += box.h; }
    }
    caption.textContent = open ? tr('定位已打开的会话','Focus open conversation', '開いている会話を表示') : full ? tr('已打开四个窗口','Four panes open', '4 ペインが開いています') : directions[side];
    coordinates(preview, box); preview.hidden = false;
  });
  surface.addEventListener('dragleave', event => { if (!surface.contains(event.relatedTarget)) preview.hidden = true; });
  surface.addEventListener('drop', event => {
    const dest = destination(event), id = dragging?.key; endDrag();
    if (dest && event.dataTransfer.getData(mime) === id) { event.preventDefault(); insert(id, dest.id, dest.side); }
  });
  document.addEventListener('drop', endDrag);
  // The shared search trigger lives in the primary toolbar even when another pane owns focus.
  const activatePrimary = event => { if (!event.target.closest('#workspace-search')) markActive(''); };
  primary.addEventListener('focusin', activatePrimary);
  primary.addEventListener('pointerdown', activatePrimary, true);
  new ResizeObserver(() => { if (!resizing) layout(); }).observe(main);
  layout();
  return {
    visible: app.visible, engines: app.engines, routes: app.routes, search: app.search, items:app.items,
    openIds: () => app.visible() ? [...frames.keys()] : [],
    activeChat: () => (active ? frames.get(active)?.contentDocument : document)?.querySelector('#chat-messages')?.chatActions?.finder?.(),
    item: frame => app.item(frame.dataset.session),
    multiple: () => app.visible() && typeof tree !== 'string',
    startDrag(row, event) { dragging = row; event.dataTransfer.setData(mime, row.key); surface.classList.add('split-dragging'); },
    endDrag, choose,
    activate(frame) { if (frames.get(frame.dataset.session) === frame) markActive(frame.dataset.session); },
    close(frame) { if (frames.get(frame.dataset.session) === frame) { remove(frame.dataset.session); focus(''); } },
    focusSession(id) { if (!frames.has(id)) return false; focus(id); return true; },
    primaryChanged(type, id) { if (type === 'sessions' && id && splitLeaves(tree).includes(id)) { tree = replaceSplitLeaf(tree, id, null); layout(); save(); } },
    sessionChanged(frame, id) {
      const previous = frame.dataset.session;
      if (frames.get(previous) !== frame || !id || previous === id) return;
      if (frames.has(id) || app.primary() === id) { remove(previous); return; }
      tree = replaceSplitLeaf(tree, previous, id); frames.delete(previous); frames.set(id, frame); frame.dataset.session = id;
      if (active === previous) active = id;
      app.onView?.(id);
      layout(); save();
    },
    sectionChanged() { if (!app.visible()) { endDrag(); picker?.close(); } layout(); },
    updateWorkspaces(data) {
      for (const frame of frames.values()) frame.contentWindow?.applyWorkspaceUpdate?.(data);
    },
    refresh() {
      for (const [id, frame] of frames) frame.contentWindow?.syncSplitConversation?.(app.item(id), app.routes());
      if (picker?.open && !picker.querySelector('.split-results').contains(document.activeElement)) picker.refresh();
    }
  };
}
