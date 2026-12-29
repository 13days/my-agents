// Per-conversation actions. Only an explicit side question submits a new turn. Never replay the source transcript.
const ChatActions = (() => {
  const {codexDisplayText} = typeof module === 'object' && module.exports ? require('./conversation-state') : globalThis.ConversationState;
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
  // Keep literal code queries valid. Also accept words spanning inline Markdown
  // delimiters, mapping the first match back to the unmodified transcript.
  const markers = /\*\*|__|~~|`+/g;
  function pageHits(messages, before, query, limit = Infinity, engine) {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const literal = words.some(word => word.match(markers));
    const hits = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      const { role, text:source, timestamp } = messages[i];
      const text = engine === 'codex' && role === 'assistant' && source ? codexDisplayText(source,{mask:true}) : source;
      if (!['user','assistant'].includes(role) || !text?.trim()) continue;
      let at = 0;
      if (words.length) {
        const raw = text.toLowerCase();
        let plain;
        if (!words.every(word => raw.includes(word) || (role === 'assistant' && (plain ??= raw.replace(markers,'')).includes(word)))) continue;
        at = raw.indexOf(words[0]);
        if (at < 0) {
          at = plain.indexOf(words[0]);
          for (const marker of raw.matchAll(markers)) {
            if (marker.index > at) break;
            at += marker[0].length;
          }
        }
      }
      const start = Math.max(0, at - 12);
      const snippet = source.slice(start, at + 100);
      const visible = text.slice(start,at+100);
      const preview = role === 'assistant' && !literal ? visible.replace(markers,'') : visible;
      hits.push({role, index:before + i, timestamp, at, start, snippet, preview:preview.replace(/\s+/g,' ').trim() || visible});
      if (hits.length >= limit) break;
    }
    return hits;
  }
  // Search a snapshot of loaded messages and walk backwards without modifying
  // the transcript. Retain only excerpts and global indices for older pages.
  async function scan(view, query, page, publish, active) {
    let before = offset(view), messages = view.messages;
    while (active()) {
      publish(pageHits(messages, before, query, Infinity, view.engine), before);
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
      let checkpoint;
      const page = async before => {
        const data = await read(stage.key, before);
        checkpoint ??= !!data.checkpoint;
        if (!globalThis.ChatTimeline.validPage(data, stage.key, before) || !!data.checkpoint !== checkpoint) throw Error('stage');
        return data;
      };
      const latest = await page();
      await scan(latest, query, page, (hits,before) => publish(hits.map(hit => ({...hit, stage, checkpoint})),before), active);
    }
  }
  function locate(view, hit) {
    const message = view.messages[hit.index - offset(view)];
    return message?.role === hit.role && message.timestamp === hit.timestamp &&
      message.text?.startsWith(hit.snippet, hit.start) ? message : null;
  }
  function names(rt) {
    return {
      copy:rt('复制答复','Copy answer','回答をコピー'),
      copied:rt('已复制','Copied','コピーしました'),
      quote:rt('引用','Quote','引用'),
      fork:rt('从此分叉','Fork here','ここから分岐'),
      ask:rt('旁支提问','Ask on a branch','分岐して質問'),
      close:rt('关闭','Close','閉じる'),
      changed:rt('无法定位这条消息，请刷新后重试','Message not found. Refresh and retry.','メッセージが見つかりません。再読み込みしてください。'),
    };
  }
  function labelAction(button, names) {
    if (button.dataset.chatAction !== 'copy') {
      button.textContent = names[button.dataset.chatAction];
      return;
    }
    const copied = button.classList.contains('copied');
    button.title = copied ? names.copied : names.copy;
    button.setAttribute('aria-label',button.title);
    button.innerHTML = copied ? '✓' : icon('copy');
  }
  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  }
  function usage(article,message,rt) {
    const footer=article.querySelector('.ca-reply-actions'), data=message.codexUsage || message.claudeUsage;
    if (!footer || !data) return;
    const previous=footer.querySelector('.ca-usage');
    const {input,cached,output,reasoning,estimateUsd,model,tier}=data;
    const count=n=>n.toLocaleString('en-US');
    const hasTokens=Number.isSafeInteger(input) && Number.isSafeInteger(output);
    const parts=[];
    const name=model==='multiple' ? rt('多个模型','Multiple models','複数モデル') : model;
    if (name) parts.push(name);
    if (hasTokens) parts.push(count(input+output)+' tokens');
    if (!parts.length) return;
    if (Number.isFinite(estimateUsd)) {
      const price=estimateUsd>0 && estimateUsd<.0001 ? '< $0.0001' : '$'+estimateUsd.toFixed(estimateUsd<1?4:2);
      parts.push(rt('API 估算','API estimate','API 概算')+' '+price);
    }
    const info=el('details','','ca-usage');
    info.open=!!previous?.open;
    const title=el('summary');
    for (const part of parts) title.append(el('span',part));
    info.append(title);
    const lines=[];
    if (name) lines.push((data.reported ? rt('本轮模型','Reported model','使用モデル') : rt('本轮设置模型','Configured model','設定モデル'))+' '+name);
    if (hasTokens) {
      lines.push(rt('输入','Input','入力')+' '+count(input)+' · '+rt('其中缓存命中','of which cached','うちキャッシュ')+' '+count(cached??0)
        +(data.cacheWrite?' · '+rt('缓存写入','cache writes','キャッシュ書き込み')+' '+count(data.cacheWrite):''));
      lines.push(rt('输出','Output','出力')+' '+count(output)+(reasoning?' · '+rt('其中推理','of which reasoning','うち推論')+' '+count(reasoning):''));
    }
    if (Number.isFinite(estimateUsd)) {
      const mode=tier==='fast'?'Fast':'Standard';
      if (message.claudeUsage) lines.push(rt('按每次请求的模型和公开 API 单价估算，实际费用以账单为准。',
        'Estimated per request at published model API rates. Actual charges may differ.',
        'リクエストごとにモデルの公開 API 料金で概算しています。実際の請求額とは異なる場合があります。'));
      else lines.push(rt('按 '+mode+' 公开 API 单价逐次估算，仅供参考，实际费用以账单为准。',
        'Estimated per request at published '+mode+' API rates. Actual charges may differ.',
        mode+' の公開 API 料金に基づくリクエスト別の概算です。実際の請求額とは異なる場合があります。'));
    } else lines.push(hasTokens ? rt('缺少单价或计费信息，未估算费用。','Insufficient pricing data for an estimate.','料金情報が不足しているため概算できません。')
      : rt('本轮未记录用量。','No usage recorded for this turn.','このターンの使用量は記録されていません。'));
    info.append(el('div',lines.join('\n')));
    if (previous) previous.replaceWith(info); else footer.insertBefore(info,footer.querySelector('.ca-actions'));
  }
  function decorate(article, label, message, engine, rt) {
    if (!['user','assistant'].includes(message.role)) return;
    if (!message.text && !message.messageId) return;
    article.actionMessage = message;
    const actions = el('span', '', 'ca-actions'), copy = names(rt);
    const native = message.role === 'assistant' && ['claude','codex'].includes(engine);
    const footer = message.role === 'assistant' && article.querySelector('.ca-reply-actions');
    const keys = native ? ['quote','fork','ask'] : ['quote'];
    if (footer) keys.unshift('copy');
    for (const key of keys) {
      const button = el('button');
      button.dataset.chatAction = key;
      labelAction(button,copy);
      actions.append(button);
    }
    (footer || label).append(actions);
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
  function mount(box, view, { api, rt, toast, copyText, loadOlderChat, settleChatScroll, refreshSessionList, openSessionChat, current }) {
    const transcript = box.firstElementChild;
    const active = () => box.isConnected && current() === view;
    references(document.querySelector('#chat-prompt'), view, active);
    function refresh() {
      const copy = names(rt);
      for (const button of transcript.querySelectorAll('.ca-actions button')) labelAction(button,copy);
    }
    refresh();

    // Bind the workspace finder to the pane and stage that owned focus on open.
    function finder() {
      const id = view.sessionId;
      if (!active() || !id) return null;
      const valid = () => active() && view.sessionId === id;
      const endpoint = key => 'sessions/' + encodeURIComponent(key) + '/messages?';
      async function earlier(query, before, publish, signal) {
        const live = () => valid() && !signal.aborted;
        const read = path => api('GET', path, null, {signal});
        const page = async before => {
          const data = await read(endpoint(id) + 'before=' + before);
          if (data.id !== id || !!data.checkpoint !== !!view.partialHistory) throw Error('history');
          return data;
        };
        // The loaded tail is already visible. Only explicit chat searches walk the history.
        await scan({messages:[], historyBefore:before, engine:view.engine}, query, page, publish, live);
        await scanStages(box.timeline?.chain || [], query, (key,before) =>
          read(endpoint(key) + 'source=transcript&limit=30' + (before == null ? '' : '&before=' + before)), publish, live);
        if (!valid()) throw Error('changed');
      }
      async function jump(hit, signal, close) {
        const live = () => valid() && !signal.aborted;
        if (!live()) throw Error('changed');
        if (hit.stage) {
          const data = await api('GET', endpoint(hit.stage.key) + 'source=transcript&before=' + (hit.index+1) + '&limit=1', null, {signal});
          const message = locate(data, hit);
          if (!live() || !message || data.id !== hit.stage.key || !!data.checkpoint !== hit.checkpoint) throw Error('changed');
          close();
          const title = data.checkpoint ? rt('检查点','Checkpoint','チェックポイント') : rt('只读历史','Read-only history','読み取り専用履歴');
          const preview = modal([hit.stage.machineId || hit.stage.key, title].join(' · '), names(rt).close);
          const body = box.timeline.paint(preview, message.role, message.text, message, data.engine || hit.stage.engine, 'stage', data.id);
          globalThis.ChatInsights?.revealStep(body.parentElement,hit.snippet,hit.at);
          preview.showModal();
          return;
        }
        while (live() && offset(view) > hit.index) {
          const before = offset(view);
          await loadOlderChat(view);
          if (offset(view) >= before) break;
        }
        const message = locate(view, hit);
        const target = message && Array.from(transcript.querySelectorAll(rows)).find(row => row.actionMessage === message);
        if (!live() || !target) throw Error('changed');
        close(); settleChatScroll(box, false);
        globalThis.ChatWindow?.show(target);
        target.classList.add('search-hit');
        const step = globalThis.ChatInsights?.revealStep(target,hit.snippet,hit.at);
        (step || target).scrollIntoView({ block:'center' });
        setTimeout(() => target.classList.remove('search-hit'), 3000);
      }
      return {
        id, valid, earlier, jump,
        loaded: (query,limit) => valid() ? pageHits(view.messages, offset(view), query, limit, view.engine) : [],
        cursor: () => offset(view),
        hasStages: () => !!box.timeline?.chain.length,
        partial: () => !!view.partialHistory,
      };
    }
    // Keep a selection intact until the quote button has consumed it.
    box.addEventListener('mousedown', event => {
      if (event.target.closest('[data-chat-action=quote]')) event.preventDefault();
    });
    box.addEventListener('click', event => {
      const button = event.target.closest('.ca-actions button'), action = button?.dataset.chatAction;
      const article = event.target.closest('article.chat-message');
      if (!action || !active() || article?.parentElement !== transcript) return;
      const message = article.actionMessage, pos = view.messages.indexOf(message), copy = names(rt);
      if (pos < 0 || !message.text?.trim()) return toast(copy.changed, false);
      const body = article.querySelector('.chat-message-body');
      const original = message.handoffLength ? message.text.slice(message.handoffLength + 1) : body.replyText ?? message.text;
      if (action === 'copy') {
        if (!original || article.matches('[aria-busy=true],.is-streaming')) return;
        return copyText(original,button).then(()=>{
          clearTimeout(button.copyTimer);
          button.classList.add('copied'); labelAction(button,names(rt));
          button.copyTimer = setTimeout(()=>{
            button.classList.remove('copied'); labelAction(button,names(rt));
          },1500);
        },()=>toast(rt('复制失败，请选中答复手动复制','Copy failed. Select the answer and copy manually.','コピーに失敗しました。回答を選択してコピーしてください'),false));
      }
      if (action === 'quote') {
        const selection = getSelection();
        const selected = selection && !selection.isCollapsed && body.contains(selection.anchorNode) && body.contains(selection.focusNode);
        return insert(document.getElementById('chat-prompt'), quote(selected ? selection.toString() : original));
      }
      const source = view.sessionId, index = offset(view) + pos;
      if (!source || message.role !== 'assistant' || article.matches('[aria-busy="true"],.is-streaming')) return toast(copy.changed, false);
      const ask = action === 'ask', dialog = modal(copy[action], copy.close);
      const question = el('textarea'), submit = el('button', copy[action], 'btn primary'), footer = el('div','','session-dialog-footer');
      question.placeholder = rt('输入旁支问题','Your side question','分岐先での質問'); question.setAttribute('aria-label',question.placeholder);
      if (ask) submit.textContent = rt('创建分支并发送','Fork and send','分岐して送信');
      dialog.append(el('p',rt('复制到这条回复为止，共用工作目录。','Copy through this reply in the same working directory.','この回答までを同じ作業ディレクトリに複製します。')), el('blockquote', original.slice(0,220)));
      if (ask) { dialog.append(question); submit.disabled = true; question.oninput = () => { submit.disabled = !question.value.trim(); }; }
      footer.append(submit); dialog.append(footer); dialog.showModal(); (ask ? question : submit).focus();
      submit.onclick = async () => {
        if (submit.disabled) return;
        submit.disabled = true; question.readOnly = true;
        submit.textContent = rt('分叉中…','Forking…','分岐中…');
        const title = (ask ? question.value.trim() : `${copy.fork} · ${original}`).slice(0,80);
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
    return { refresh, finder };
  }
  function sendSideQuestion(view, id, input, text) {
    if (!view || view.sessionId !== id || !input?.form || input.value || view.attachments?.length || view.readingImages) return false;
    input.value = text;
    input.dispatchEvent(new Event('input', { bubbles:true }));
    input.form.requestSubmit();
    return true;
  }
  return { mount, decorate, usage, sendSideQuestion, quote, scan, locate, fork, insert, paths, scanStages };
})();
if (typeof module === 'object' && module.exports) module.exports = ChatActions;
else globalThis.ChatActions = ChatActions;
