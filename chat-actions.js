// Per-conversation actions. Only an explicit side question submits a new turn. Never replay the source transcript.
const ChatActions = (() => {
  const rows = ':scope > article.chat-message';
  const offset = view => view.historyBefore || 0;
  function quote(text) {
    return String(text).replace(/\r\n?|[\u2028\u2029]/g, '\n').split('\n').map(line => '> ' + line).join('\n') + '\n\n';
  }
  function insert(input, text) {
    const at = input.selectionEnd;
    const before = at && input.value[at - 1] !== '\n' ? '\n' : '';
    input.setRangeText(before + text, at, at, 'end');
    input.dispatchEvent(new Event('input', { bubbles:true }));
    input.focus();
  }
  // Search a snapshot of loaded messages and walk backwards without modifying
  // the transcript. Retain only excerpts and global indices for older pages.
  async function scan(view, query, page, publish, active) {
    let before = offset(view), messages = view.messages;
    const needle = query.toLowerCase();
    while (active()) {
      const hits = [];
      for (let i = messages.length - 1; i >= 0; i--) {
        const { role, text, timestamp } = messages[i];
        if (!text || !['user','assistant'].includes(role)) continue;
        const at = text.toLowerCase().indexOf(needle);
        if (at < 0) continue;
        const start = Math.max(0, at - 40);
        hits.push({ role, index:before + i, timestamp, start, snippet:text.slice(start, at + 100) });
      }
      publish(hits, before);
      if (!before || !active()) return;
      const next = await page(before);
      if (!active()) return;
      if (!Number.isSafeInteger(next.historyBefore) || next.historyBefore < 0 || next.historyBefore >= before ||
          !Array.isArray(next.messages) || next.historyBefore + next.messages.length !== before) throw new Error('history');
      messages = next.messages; before = next.historyBefore;
    }
  }
  async function scanStages(chain, query, read, publish, active) {
    for (const stage of chain) {
      if (!active()) return;
      const page = async before => {
        const data = await read(stage.key, before);
        if (!globalThis.ChatTimeline.validPage(data, stage.key, before)) throw Error('stage');
        return data;
      };
      const latest = await page();
      await scan(latest, query, page, (hits,before) => publish(hits.map(hit => ({...hit, stage, checkpoint:!!latest.checkpoint})),before), active);
    }
  }
  function locate(view, hit) {
    const message = view.messages[hit.index - offset(view)];
    return message?.role === hit.role && message.timestamp === hit.timestamp &&
      message.text?.startsWith(hit.snippet, hit.start) ? message : null;
  }
  function names(rt) {
    return {
      find:rt('搜索本次对话','Search this chat','この会話を検索'),
      quote:rt('引用','Quote','引用'),
      fork:rt('从此分叉','Fork here','ここから分岐'),
      ask:rt('旁支提问','Ask on a branch','分岐して質問'),
      close:rt('关闭','Close','閉じる'),
      changed:rt('无法定位这条消息，请刷新后重试','Message not found. Refresh and retry.','メッセージが見つかりません。再読み込みしてください。'),
    };
  }
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  }
  function decorate(article, label, message, engine, rt) {
    if (!['user','assistant'].includes(message.role)) return;
    if (!message.text && !message.messageId) return;
    article.actionMessage = message;
    const actions = el('span', '', 'ca-actions'), copy = names(rt);
    const native = message.role === 'assistant' && ['claude','codex'].includes(engine);
    for (const key of native ? ['quote','fork','ask'] : ['quote']) {
      const button = el('button', copy[key]);
      button.dataset.chatAction = key;
      actions.append(button);
    }
    label.append(actions);
  }
  function modal(title, closeLabel) {
    const dialog = el('dialog', '', 'session-dialog ca-dialog');
    dialog.setAttribute('aria-label', title);
    const header = el('header'), close = el('button', closeLabel, 'btn');
    header.append(el('strong', title), close); dialog.append(header);
    close.onclick = () => dialog.close();
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    return dialog;
  }
  async function fork(api, sourceId, index, message, title) {
    const forkAt = { index, timestamp:message.timestamp };
    if (globalThis.crypto?.subtle) {
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(message.text));
      forkAt.digest = Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2,'0')).join('');
    }
    const result = await api('POST', `sessions/${encodeURIComponent(sourceId)}/fork`, { forkAt, title });
    if (!result?.native || !result.forked || result.started !== false || result.sourceId !== sourceId ||
        !result.sessionId || result.sessionId === sourceId) throw new Error('fork');
    return result.sessionId;
  }
  // Suggest paths already visible in tool inputs; never scan the host or read files.
  function paths(messages, query) {
    const seen = new Set();
    for (let i = messages.length - 1; i >= 0; i--) {
      for (const { input } of messages[i].tools || []) {
        const path = input?.file_path || input?.path || input?.directory;
        if (typeof path !== 'string' || !path || path.length > 1024 || /[\x00-\x1f"<>]/.test(path)) continue;
        if (path.toLowerCase().includes(query.toLowerCase())) seen.add(path);
        if (seen.size === 6) return [...seen];
      }
    }
    return [...seen];
  }
  function references(input, view, active) {
    const list = el('div', '', 'ca-paths'); input.before(list); list.hidden = true;
    const close = () => { list.hidden = true; list.replaceChildren(); };
    input.addEventListener('input', () => {
      close();
      if (!active() || view.switchMachine || input.selectionStart !== input.selectionEnd) return;
      const end = input.selectionStart, text = input.value;
      const match = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0,end));
      if (!match) return;
      for (const path of paths(view.messages, match[1])) {
        const button = el('button', path, 'btn'); button.title = path;
        button.onclick = () => {
          if (!active() || input.value !== text || view.switchMachine) return close();
          input.setRangeText((/\s/.test(path) ? '"' + path + '"' : path) + ' ', end - match[1].length, end, 'end');
          input.dispatchEvent(new Event('input', {bubbles:true})); input.focus();
        };
        list.append(button);
      }
      list.hidden = !list.childElementCount;
    });
    input.addEventListener('keydown', e => {
      if (list.hidden || e.isComposing) return;
      if (e.key === 'Escape') { e.stopPropagation(); close(); }
      if (e.key === 'ArrowDown') { e.preventDefault(); list.firstChild.focus(); }
    });
    list.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); input.focus(); } };
  }
  function mount(box, view, { api, rt, toast, loadOlderChat, settleChatScroll, refreshSessionList, openSessionChat, current }) {
    const transcript = box.firstElementChild;
    const active = () => box.isConnected && current() === view;
    references(document.querySelector('#chat-prompt'), view, active);
    const find = el('button', '', 'session-tool'); find.id = 'chat-find';
    find.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/></svg><span></span>';
    document.querySelector('#chat-toolbar .chat-top-actions')?.prepend(find);
    function refresh() {
      const copy = names(rt);
      find.title = find.lastElementChild.textContent = copy.find;
      find.setAttribute('aria-label', copy.find);
      for (const button of transcript.querySelectorAll('.ca-actions button')) button.textContent = copy[button.dataset.chatAction];
    }
    refresh();
    find.onclick = () => {
      const copy = names(rt), dialog = modal(copy.find, copy.close);
      const input = el('input'), list = el('div','','ca-results'), status = el('small');
      status.setAttribute('role','status'); input.type = 'search'; input.autocomplete = 'off';
      input.placeholder = rt('搜索全部提问和回复','Search all questions and replies','すべての質問と回答を検索');
      input.setAttribute('aria-label', input.placeholder);
      dialog.append(input, status, list); dialog.showModal(); input.focus();
      let controller, timer, jumping = false;
      function stop() { clearTimeout(timer); controller?.abort(); }
      dialog.addEventListener('close', stop);
      async function jump(hit) {
        if (jumping) return;
        jumping = true; stop(); input.disabled = true;
        status.textContent = rt('定位中…','Locating…','移動中…');
        if (hit.stage) {
          try {
            const data = await api('GET', `sessions/${encodeURIComponent(hit.stage.key)}/messages?source=transcript&before=${hit.index+1}&limit=1`);
            const message = locate(data, hit);
            if (!active() || !dialog.open) return;
            if (!message || data.id !== hit.stage.key || !!data.checkpoint !== hit.checkpoint) throw Error('changed');
            const preview = modal([hit.stage.machineId || hit.stage.key, data.checkpoint ? rt('检查点','Checkpoint','チェックポイント') : rt('只读历史','Read-only history','読み取り専用履歴')].join(' · '),copy.close);
            box.timeline.paint(preview, message.role, message.text, message, data.engine || hit.stage.engine, 'stage', data.id);
            preview.showModal();
          } catch { status.textContent = copy.changed; }
          finally { jumping = input.disabled = false; }
          return;
        }
        while (active() && dialog.open && offset(view) > hit.index) {
          const before = offset(view);
          await loadOlderChat(view);
          if (offset(view) >= before) break;
        }
        if (!dialog.open) return;
        const message = locate(view, hit);
        const target = message && Array.from(transcript.querySelectorAll(rows)).find(row => row.actionMessage === message);
        if (!active() || !target) {
          jumping = input.disabled = false; status.textContent = copy.changed; return;
        }
        dialog.close(); settleChatScroll(box, false);
        globalThis.ChatWindow?.show(target);
        target.classList.add('search-hit');
        target.scrollIntoView({ block:'center' });
        setTimeout(() => target.classList.remove('search-hit'), 3000);
      }
      function search() {
        stop(); list.replaceChildren(); status.textContent = '';
        const query = input.value.trim(); if (!query) return;
        controller = new AbortController(); const { signal } = controller;
        const valid = () => active() && dialog.open && !signal.aborted;
        const loading = rt('搜索中…','Searching…','検索中…'); status.textContent = loading;
        let count = 0;
        function publish(hits, before) {
          const fragment = document.createDocumentFragment();
          for (const hit of hits) {
            const button = el('button');
            button.append(el('b', (hit.role === 'user' ? rt('你','You','あなた') : rt('回复','Reply','回答')) + ` · ${hit.index + 1}` + (hit.stage ? ` · ${hit.stage.machineId || hit.stage.key}` : '')), el('span', hit.snippet));
            button.onclick = () => jump(hit); fragment.append(button);
          }
          count += hits.length; list.append(fragment);
          status.textContent = rt(`${count} 条匹配`,`${count} matches`,`${count} 件`) + (before ? ' · ' + loading : '');
        }
        timer = setTimeout(() => scan(view, query, before => api('GET', `sessions/${encodeURIComponent(view.sessionId)}/messages?before=${before}`, null, { signal }), publish, valid)
          .then(() => scanStages(box.timeline?.chain || [], query, (id,before) => api('GET', `sessions/${encodeURIComponent(id)}/messages?source=transcript&limit=30${before == null ? '' : '&before=' + before}`, null, {signal}), publish, valid))
          .catch(() => { if (valid()) status.textContent = rt('搜索未完成，请重试','Search incomplete. Try again.','検索が完了しませんでした。再試行してください。'); }), 180);
      }
      input.oninput = e => { if (!e.isComposing) search(); };
      input.oncompositionend = search;
      input.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) list.firstElementChild?.click(); };
    };
    // Keep a selection intact until the quote button has consumed it.
    box.addEventListener('mousedown', event => {
      if (event.target.closest('[data-chat-action=quote]')) event.preventDefault();
    });
    box.addEventListener('click', event => {
      const action = event.target.closest('.ca-actions button')?.dataset.chatAction;
      const article = event.target.closest('article.chat-message');
      if (!action || !active() || article?.parentElement !== transcript) return;
      const message = article.actionMessage, pos = view.messages.indexOf(message), copy = names(rt);
      if (pos < 0 || !message.text?.trim()) return toast(copy.changed, false);
      if (action === 'quote') {
        const selection = getSelection(), body = article.querySelector('.chat-message-body');
        const selected = selection && !selection.isCollapsed && body.contains(selection.anchorNode) && body.contains(selection.focusNode);
        const original = message.handoffLength ? message.text.slice(message.handoffLength + 1) : message.text;
        return insert(document.getElementById('chat-prompt'), quote(selected ? selection.toString() : original));
      }
      const source = view.sessionId, index = offset(view) + pos;
      if (!source || message.role !== 'assistant' || article.matches('[aria-busy="true"],.is-streaming')) return toast(copy.changed, false);
      const ask = action === 'ask', dialog = modal(copy[action], copy.close);
      const question = el('textarea'), submit = el('button', copy[action], 'btn primary'), footer = el('div','','session-dialog-footer');
      question.placeholder = rt('输入旁支问题','Your side question','分岐先での質問'); question.setAttribute('aria-label',question.placeholder);
      if (ask) submit.textContent = rt('创建分支并发送','Fork and send','分岐して送信');
      dialog.append(el('p',rt('复制到这条回复为止，共用工作目录。','Copy through this reply in the same working directory.','この回答までを同じ作業ディレクトリに複製します。')), el('blockquote', message.text.slice(0,220)));
      if (ask) { dialog.append(question); submit.disabled = true; question.oninput = () => { submit.disabled = !question.value.trim(); }; }
      footer.append(submit); dialog.append(footer); dialog.showModal(); (ask ? question : submit).focus();
      submit.onclick = async () => {
        if (submit.disabled) return;
        submit.disabled = true; question.readOnly = true;
        submit.textContent = rt('分叉中…','Forking…','分岐中…');
        const title = (ask ? question.value.trim() : `${copy.fork} · ${message.text}`).slice(0,80);
        let id;
        try {
          id = await fork(api, source, index, message, title);
        } catch {
          footer.replaceChildren(el('p',rt('未确认分叉成功，请检查原生记录和会话列表。','Fork not confirmed. Check the native history and session list.','分岐を確認できません。元の履歴と会話一覧を確認してください。'),'session-dialog-error'));
          return;
        }
        const navigate = active() && dialog.open && view.sessionId === source;
        dialog.close(); refreshSessionList().catch(() => {});
        if (!navigate) return;
        await openSessionChat(id);
        const input = document.getElementById('chat-prompt');
        if (ask && !sendSideQuestion(current(), id, input, question.value)) {
          toast(rt('分支已创建，问题未发送。请在新分支中核对。','Fork created. Question not sent. Check the new conversation.', '分岐を作成しました。質問は未送信です。'), false);
        }
      };
    });
    return { refresh };
  }
  function sendSideQuestion(view, id, input, text) {
    if (!view || view.sessionId !== id || !input?.form || input.value || view.attachments?.length || view.readingImages) return false;
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles:true }));
    input.form.requestSubmit();
    return true;
  }
  return { mount, decorate, sendSideQuestion, quote, scan, locate, fork, insert, paths, scanStages };
})();
if (typeof module === 'object' && module.exports) module.exports = ChatActions;
else globalThis.ChatActions = ChatActions;
