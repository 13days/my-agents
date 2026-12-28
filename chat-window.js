// Only immutable history opts in. Keep article identity, timing, action buttons
// and input navigation intact; never move a live turn through this path.
(() => {
  const records = new WeakMap();
  const selector = '.chat-window-cold, .chat-window-hot';
  let active;

  function enabled(messages, previous = 0) {
    if (typeof IntersectionObserver !== 'function' || !globalThis.CSS?.supports('contain-intrinsic-block-size', 'auto 150px')) return false;
    if (!document.querySelector('link[href="/chat-window.css"]')?.sheet) return false;
    try { if (localStorage.getItem('chatWindow') === 'off') return false; } catch { /* private browsing */ }
    return previous + messages.length >= 48 || messages.some(m => m.text?.length > 12000 || m.tools?.length > 24);
  }

  function defer(body, paint) {
    const row = body.parentElement, message = body.timing;
    if (message.tools?.some(tool => tool.state === 'running')) return false;
    records.set(row, { body, paint, mounted: false });
    row.classList.add('chat-window-cold');
    // Keep plain text available to accessibility and browser menu search.
    body.textContent = body.replyText ?? message.text ?? '';
    return true;
  }

  function show(row) {
    const record = records.get(row);
    if (!record || record.mounted) return;
    record.mounted = true;
    row.classList.replace('chat-window-cold', 'chat-window-hot');
    record.paint();
  }

  function release(row, height) {
    const record = records.get(row);
    // Only discard nodes created by the history renderer, not adjacent controls.
    record.body.textContent = record.body.replyText ?? record.body.timing.text ?? '';
    for (const node of row.querySelectorAll(':scope > :is(.chat-image-gallery,.chat-tool-trace,.chat-reasoning,.reply-work)')) node.remove();
    row.style.containIntrinsicBlockSize = `auto ${height}px`;
    row.classList.replace('chat-window-hot', 'chat-window-cold');
    record.mounted = false;
  }

  // Switching containment can suppress browser anchoring. Keep the first
  // visible item stable, using the residual delta after native compensation.
  function anchorAt(box) {
    const edge = box.getBoundingClientRect().top;
    const rows = box.firstElementChild.children;
    let low = 0, high = rows.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (rows[mid].getBoundingClientRect().bottom <= edge) low = mid + 1;
      else high = mid;
    }
    const row = rows[low];
    if (!row) return;
    const top = row.getBoundingClientRect().top;
    return () => {
      const delta = row.getBoundingClientRect().top - top;
      if (Math.abs(delta) >= 0.5) box.scrollTop += delta;
    };
  }

  function update(entries, observer) {
    if (active?.observer !== observer) return;
    const { box } = active;
    if (!box.isConnected) return disconnect(box);
    const entering = [], leaving = [];
    const selection = document.getSelection();
    // IO already batches geometry. Don't alternate forced layout and DOM writes.
    for (const { target: row, isIntersecting, boundingClientRect } of entries) {
      if (row.parentElement !== box.firstElementChild) continue;
      if (isIntersecting) {
        if (!records.get(row)?.mounted) entering.push(row);
        continue;
      }
      if (!records.get(row)?.mounted || row.matches(':focus-within,.search-hit,.is-streaming,.is-expanded-window') ||
          row.querySelector('details[open],.mermaid-block') || document.querySelector('.expanded-dialog[open]') ||
          (!selection?.isCollapsed && selection?.containsNode(row, true))) continue;
      const css = getComputedStyle(row);
      const height = boundingClientRect.height - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)
        - parseFloat(css.borderTopWidth) - parseFloat(css.borderBottomWidth);
      if (height > 0) leaving.push([row, height]);
    }
    const restore = entering.length && !box.followingTail ? anchorAt(box) : null;
    for (const [row, height] of leaving) release(row, height);
    for (const row of entering) show(row);
    restore?.();
  }

  function disconnect(box) {
    if (active && active.box === box) {
      active.observer.disconnect();
      active = null;
    }
  }

  function sync(box, position) {
    if (active && active.box !== box) disconnect(active.box);
    const transcript = box.firstElementChild;
    const rows = transcript.querySelectorAll(selector);
    if (box.chatFullSearch) { rows.forEach(show); return; }
    if (!rows.length) return disconnect(box);
    if (!active) {
      const observer = new IntersectionObserver(update, { root: box, rootMargin: '1200px 0px' });
      active = { observer, box, rows: new Set() };
    }
    const expanded = new Set(position?.expanded?.map(item => item.first));
    const keys = new Set(position?.expanded?.filter(item => !item.first && item.key).map(item=>item.key));
    for (const row of active.rows) {
      if (row.parentElement === transcript) continue;
      active.observer.unobserve(row);
      active.rows.delete(row);
    }
    for (const row of rows) {
      if (active.rows.has(row)) continue;
      active.rows.add(row);
      active.observer.observe(row);
      const first = records.get(row).body.timing.tools?.[0]?.id;
      if (first && expanded.has(String(first)) || keys.has(row.dataset?.messageKey)) show(row);
    }
    // Paint the tail before the first scroll measurement. Re-entry is a no-op.
    if (!position || position.follow) {
      for (let i = rows.length - 1; i >= Math.max(0, rows.length - 6); --i) show(rows[i]);
    }
  }

  function find(root) {
    // Browser Find provides no reliable close event. Keep the snapshot whole
    // until it is replaced so next/previous matches remain stable.
    if (active && root.contains(active.box)) {
      active.box.chatFullSearch = true;
      disconnect(active.box);
    }
    root.querySelectorAll('.chat-window-cold').forEach(show);
  }

  // Share a read across the expanded tools and images of one row. Failures
  // are retryable on the next user action. No payload is saved to disk.
  const details = new WeakMap(), waiting = [];
  // Browser Find opens every disclosure. Hand a free slot directly to the
  // next row, even when the previous read failed.
  let available = 3;
  async function readDetail(api, path) {
    if (available) available--;
    else await new Promise(resolve => waiting.push(resolve));
    try { return await api('GET', path); }
    finally {
      if (waiting.length) waiting.shift()();
      else available++;
    }
  }
  async function detail(api, session, message) {
    const { before, key } = message.detailRef;
    if (!session || !Number.isSafeInteger(before) || before < 1 || !key) throw Error('history');
    const prior = details.get(message);
    if (prior?.session === session) return prior.read;
    const read = readDetail(api, 'sessions/' + encodeURIComponent(session) +
      '/messages?source=transcript&view=chat-detail&before=' + before + '&limit=1').then(page => {
      const row = page.messages?.[0];
      if (page.id !== session || page.liveReplay || page.checkpoint || page.historyBefore !== before-1 ||
          page.messages?.length !== 1 || row?.role !== message.role ||
          row.detailRef?.before !== before || row.detailRef.key !== key) throw Error('history changed');
      return row;
    });
    details.set(message, {session,read});
    try { return await read; }
    catch (error) {
      if (details.get(message)?.read === read) details.delete(message);
      throw error;
    }
  }

  globalThis.ChatWindow = { enabled, defer, sync, disconnect, show, find, detail };
})();
