// A stage owns its own cursor. Never add its messages to the live run.
(function (root) {
  function parents(id, rows) {
    const index = new Map(rows.map(row => [row.key, row]));
    const seen = new Set([id]), result = [];
    while ((id = index.get(id)?.previousSessionId) && !seen.has(id)) {
      seen.add(id);
      result.push(index.get(id) || { key:id });
    }
    return result;
  }
  function validPage(data, id, before) {
    return data?.id === id && Array.isArray(data.messages) && Number.isSafeInteger(data.historyBefore) &&
      data.historyBefore >= 0 && (!data.historyBefore || data.messages.length > 0) &&
      (before == null || data.historyBefore + data.messages.length === before);
  }
  // Preserve unchanged rows (including tool expansion, media and observers).
  // Only rows rendered from immutable history are reusable, never streamed turns.
  function prefix(transcript, previous, incoming) {
    const rows = transcript.querySelectorAll(':scope > article.chat-message');
    let n = 0;
    while (n < incoming.length && n < previous.length && rows[n]?.historyRecord === previous[n]) {
      if (previous[n] !== incoming[n] && JSON.stringify(previous[n]) !== JSON.stringify(incoming[n])) break;
      incoming[n] = previous[n];
      n++;
    }
    return n;
  }
  function beginStage(view, turn) {
    const start = view.messages.indexOf(turn.user);
    if (start < 0) return;
    const transcript = turn.box.firstElementChild;
    const articles = transcript.querySelectorAll(':scope > article.chat-message');
    for (const row of articles) {
      if (row === turn.userNode.parentElement) break;
      row.remove();
    }
    transcript.querySelector('#chat-older')?.remove();
    view.messages = view.messages.slice(start);
    view.historyBefore = 0; view.truncated = false; view.followRevision = view.revision = '';
    view.linkData = null;
  }
  function sync(box, view, rows, rt, paint, capture, restore) {
    if (!box || !view.sessionId) return;
    if (box.timeline?.id !== view.sessionId) {
      box.timeline?.cancel(); box.timeline?.node.remove(); delete box.timeline;
    }
    if (box.timeline) { box.timeline.refresh(); return; }
    const chain = parents(view.sessionId, rows);
    if (!chain.length) return;
    const node = document.createElement('section'), more = document.createElement('button');
    node.className = 'chat-stage-page'; more.type = 'button'; more.className = 'btn chat-older';
    let cursor = 0, before, request, revision, error = false;
    function refresh() {
      if (!node.isConnected) box.firstElementChild.prepend(node);
      more.hidden = cursor >= chain.length;
      const stage = chain[cursor];
      if (!stage) return;
      more.textContent = (error ? rt('读取失败，重试','Read failed · Retry','再試行') :
        rt('加载切换前的记录','Load prior history','切り替え前の履歴を表示')) + ' · ' + (stage.machineId || stage.key) + (before ? ' · ' + before : '');
    }
    function cancel() { request?.abort(); request = null; more.disabled = false; }
    more.onclick = async () => {
      if (request || !chain[cursor]) return;
      const stage = chain[cursor], task = request = new AbortController();
      more.disabled = true;
      try {
        const query = new URLSearchParams({ source:'transcript', limit:'30' });
        if (before != null) query.set('before', before);
        const response = await fetch('/api/sessions/' + encodeURIComponent(stage.key) + '/messages?' + query, { signal:task.signal });
        if (!response.ok) throw Error();
        const data = await response.json();
        if (request !== task || !node.isConnected || box.timeline?.id !== view.sessionId) return;
        if (!validPage(data, stage.key, before) || (before && revision !== !!data.checkpoint)) throw Error();
        const fragment = document.createDocumentFragment();
        for (const message of data.messages) paint(fragment, message.role, message.text, message, data.engine || stage.engine, 'stage', stage.key);
        if (!before) {
          const label = document.createElement('div'); label.className = 'chat-stage-label';
          const kind = data.checkpoint ? rt('检查点，非完整记录','Partial checkpoint','部分チェックポイント') : rt('只读历史','Read-only history','読み取り専用履歴');
          label.textContent = [data.machineId || stage.machineId, kind, data.messageCount ?? data.messages.length].filter(x => x != null).join(' · ');
          fragment.append(label);
        }
        const position = capture(box, 'prepend');
        more.after(fragment); error = false; revision = !!data.checkpoint;
        before = data.historyBefore || undefined;
        if (!before) cursor++;
        refresh(); restore(box, position);
      } catch { if (request === task) { error = true; refresh(); } }
      finally { if (request === task) cancel(); }
    };
    const label = document.createElement('div'); label.className = 'chat-stage-label';
    const mode = rows.find(row => row.key === view.sessionId)?.handoffContext;
    label.textContent = mode === 'native' ? rt('已导入原生副本，旧段可能重叠','Native copy · history may overlap','ネイティブコピー・履歴が重複する場合があります') :
      mode === 'checkpoint' ? rt('切换时只传递了检查点','Checkpoint handoff only','チェックポイントのみ引き継ぎ') :
      rt('旧记录仅供查阅，不代表模型已收到全部内容','Visible history is not necessarily model context','表示履歴とモデルのコンテキストは異なります');
    node.append(more, label); box.timeline = { id:view.sessionId, node, refresh, cancel, chain, paint }; refresh();
  }
  root.ChatTimeline = { parents, validPage, sync, prefix, beginStage };
})(typeof module === 'object' ? module.exports : globalThis);
