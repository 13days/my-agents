'use strict';

// One controller in the top-level panel. Split panes pass a snapshot of the invite target,
// never a chat connection. Only the local owner API sees codes and talks to other panels.
function createCollaboration({ api, tr, session, currentSession, sessionRows, newId, notify, copy, initialShare, takeShareFragment }) {
  const nav = document.getElementById('collaboration-open');
  const dialog = node('dialog', 'collaboration-dialog');
  dialog.setAttribute('aria-labelledby', 'collaboration-title');
  document.body.append(dialog);
  const title = () => tr('分享', 'Share', '共有');
  const inviteTitle = () => tr('邀请他人', 'Invite someone', '相手を招待');
  const linkLabel = () => tr('分享链接', 'Share link', '共有リンク');
  const badLink = () => tr('分享链接无效，请重新打开完整链接。', 'Invalid share link. Open the complete link again.', '共有リンクが無効です。完全なリンクを開き直してください。');
  function unavailable(reason) {
    if (reason === 'draft') return tr('首条消息送达后，就可以分享这条会话。','Share this chat once the first message is delivered.','最初のメッセージが届くと共有できます。');
    if (reason === 'switch') return tr('正在切换执行机器，请在切换完成后再分享。','Wait for the computer switch to finish before sharing.','実行先の切り替えが完了してから共有してください。');
    if (reason === 'terminal') return tr('这条会话由终端控制。请选择面板托管的会话。','This chat runs in a terminal. Choose a panel-managed chat.','この会話はターミナルが管理しています。パネルで管理中の会話を選んでください。');
    if (reason === 'empty') return tr('还没有可分享的会话。','No chats to share yet.','共有できる会話がありません。');
    return tr('未找到这条会话，请重新选择。','Chat not found. Choose another chat.','会話が見つかりません。選び直してください。');
  }
  const hostOffline = label => tr(`「${label}」暂时无法连接，请确认执行机在线且已更新。`,`Cannot reach ${label}. Check that it is online and up to date.`,`「${label}」に接続できません。接続と更新状況を確認してください。`);
  const onHost = machineId => machineId ? {machineId} : {};
  const sameInvite = (a,b) => a?.id === b.id && a?.machineId === b.machineId;
  const unknown = () => tr('提交结果未知，请核对记录，不要重复提交。', 'Delivery unknown. Check the history; do not resend.', '送信結果は不明です。履歴を確認し、再送しないでください。');
  const roleName = role => role === 'write' ? tr('协作', 'Collaborate', '共同編集') : tr('只读', 'Read only', '閲覧のみ');
  const relayName = () => tr('自定义中继', 'Custom relay', 'カスタム中継');
  const relayNotice = () => tr('中继可见连接元数据。', 'The relay can see connection metadata.', '中継サーバーには接続メタデータが見えます。');
  const isRelayOrigin = value => typeof value === 'string' && /^wss:\/\/[a-z0-9.-]{1,253}(?::[1-9]\d{0,4})?\/?$/i.test(value) && URL.canParse(value);
  const invalid = () => new Error(tr('分享数据不可用', 'Sharing data unavailable', '共有データが利用できません'));
  const isCode = value => typeof value === 'string' && value.length <= 1024 && /^ma-collab-v1\.[\w-]+$/.test(value);
  const isLink = value => typeof value === 'string' && value.length <= 1100 && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/#share\/ma-collab-v1\.[\w-]+$/.test(value) && URL.canParse(value);
  const validCheck = value => typeof value === 'string' && /^[0-9A-F]{8}$/.test(value);
  const stateName = state => ({
    invited:tr('等待对方加入', 'Awaiting guest', '参加待ち'),
    pending:tr('待核对', 'Verify code', '照合待ち'),
    active:tr('已加入', 'Active', '参加中'),
    revoked:tr('已撤销或过期', 'Revoked or expired', '取り消し済み・期限切れ'),
  })[state];
  const requestName = state => ({
    pending:tr('待主人确认', 'Awaiting owner review', 'オーナーの確認待ち'),
    sending:tr('正在交给原 AI', 'Sending to the original AI', '元の AI に送信中'),
    accepted:tr('已交给原 AI', 'Sent to the original AI', '元の AI に送信済み'),
    rejected:tr('已拒绝', 'Rejected', '拒否済み'),
    unknown:unknown(),
  })[state];
  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function group(cls, ...children) {
    const el = node('div', cls);
    el.append(...children);
    return el;
  }
  function glyph(type) {
    const el = node('span','collab-icon');
    el.innerHTML = icon(type); // Only static panel icons. Guest data always uses textContent.
    return el;
  }
  function closeButton() {
    const label = tr('关闭', 'Close', '閉じる');
    const el = node('button', 'collab-nav');
    Object.assign(el, {type:'button', title:label, ariaLabel:label, onclick:dismiss});
    return el;
  }
  function disclosure(cls, symbol, label) {
    const details = node('details',cls);
    const summary = node('summary'), state = node('span','collab-note');
    summary.append(glyph(symbol), node('span','',label), state, glyph('chevron'));
    const section = node('section');
    details.append(summary,section);
    return {details,section,state};
  }
  function button(label, action, style = '') {
    const el = node('button', 'btn ' + style, label);
    el.type = 'button';
    el.onclick = action;
    return el;
  }
  function field(parent, label, maxLength, tag = 'input', compact = false) {
    const wrap = node('label', 'collab-field', compact ? null : label), input = node(tag);
    if (compact) input.ariaLabel = label;
    input.maxLength = maxLength;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.required = true;
    wrap.append(input);
    parent.append(wrap);
    return input;
  }
  function options(name, label, items) {
    const choices = node('fieldset', 'collab-options');
    choices.append(node('legend','',label));
    for (const [value, text, symbol, hint] of items) {
      const wrap = node('label'), radio = node('input');
      Object.assign(radio, {type:'radio',name,value,ariaLabel:text,checked:value === items[0][0]});
      wrap.append(glyph(symbol), node('span','',text), radio);
      if (hint) {
        const description = node('span','collab-note',hint);
        description.id = name+'-'+value;
        radio.setAttribute('aria-describedby', description.id);
        wrap.append(description);
      }
      choices.append(wrap);
    }
    return choices;
  }
  function note(text) { return node('p', 'collab-note', text); }
  function expiry(time) {
    if (!time) return '';
    return tr('到期：', 'Expires: ', '有効期限：') + new Date(time).toLocaleString(document.documentElement.lang);
  }
  function checkLine(check) {
    return group('collab-row collab-check', tr('核对码', 'Check code', '照合コード'), node('strong', '', check));
  }
  function explainCheck() {
    return note(tr('请通过可信渠道核对双方的 8 位短码。10 分钟内确认，加入后有效 7 天。',
      'Compare all 8 characters over a trusted channel within 10 minutes. Access lasts 7 days after approval.',
      '信頼できる手段で 10 分以内に双方の 8 桁を照合してください。承認後 7 日間有効です。'));
  }

  // A view owns its DOM, drafts and outstanding reads. Changing views invalidates even a
  // late success. A POST is never replayed, including when its response is lost.
  let view, timer, reading, hasShares = false, pending = 0, offline = !navigator.onLine;
  function cancelRead() {
    clearTimeout(timer);
    reading?.abort();
    reading = null;
  }
  function clearView() {
    cancelRead();
    cancelChatRead(view?.expanded);
    view = null;
    dialog.replaceChildren();
  }
  function current(v) { return view === v && dialog.open; }
  function schedule(delay) {
    clearTimeout(timer);
    if (offline || document.hidden || view?.writing) return;
    timer = setTimeout(refresh, delay ?? (view ? 2000 : hasShares ? 5000 : 60000));
  }
  function badge(hosted) {
    hasShares = !!hosted.length;
    const count = hosted.reduce((total, m) => total + Number(m.state === 'pending') + (m.requests || []).filter(r => r.state === 'pending').length, 0);
    const label = tr(`${count} 项分享请求待确认`, `${count} shared chat requests to review`, `共同作業の確認待ち：${count} 件`);
    if (!dialog.open && count > pending) notify(label);
    pending = count;
    for (const el of [nav, document.getElementById('mobile-nav-open')]) {
      if (count) el.dataset.pending = count;
      else delete el.dataset.pending;
    }
    nav.title = count ? title() + ' · ' + label : title();
    nav.ariaLabel = nav.title;
  }
  function showError(v, message) {
    v.review?.close();
    v.relayConfirm?.close();
    v.signature = null;
    v.error.textContent = message;
    collapse(v);
    if (v.members && !offline) {
      // Discard stale approvals and peer content, keep unrelated local form inputs.
      v.members.replaceChildren();
      v.joined.replaceChildren();
      v.rows.clear();
      if (v.invite) v.resetInvite();
      v.content.inert = true;
      return;
    }
    v.content.replaceChildren();
    v.invite = v.members = v.joined = v.updateRelay = v.resetInvite = null;
    v.scroll.scrollTop = 0;
  }
  async function refresh() {
    cancelRead();
    const v = view;
    if (offline || document.hidden || v?.writing) return;
    const controller = reading = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const data = await api('GET', 'collaboration/list', null, {signal:controller.signal});
      if (reading !== controller || (v && !current(v))) return;
      if (!data || data.error) throw new Error(data?.error || invalid().message);
      if (!Array.isArray(data.hosted) || !Array.isArray(data.joined)) throw invalid();
      badge(data.hosted);
      if (v) {
        v.error.textContent = '';
        paintDirectory(v, data);
        if (v.expanded) readChat(v, v.expanded);
      }
    } catch (error) {
      if (reading !== controller) return;
      if (v && current(v)) showError(v, controller.signal.aborted ? tr('连接超时', 'Connection timed out', '接続がタイムアウトしました') : error.message);
    } finally {
      clearTimeout(timeout);
      if (reading === controller) { reading = null; schedule(); }
    }
  }
  async function post(v, action, body, done, failed) {
    if (!current(v) || v.writing || offline) return;
    cancelRead();
    v.writing = action;
    v.status.textContent = tr('处理中…', 'Working…', '処理中…');
    cancelChatRead(v.expanded);
    // Leave the guest editor writable without changing the disabled state of unrelated actions.
    const locked = action === 'send' ? [...v.content.querySelectorAll('button:enabled')] : [];
    if (action === 'send') locked.forEach(b => { b.disabled = true; });
    else v.content.inert = true;
    const unlock = () => {
      v.writing = null;
      v.content.inert = false;
      locked.forEach(b => { b.disabled = false; });
    };
    try {
      const result = await api('POST', 'collaboration/' + action, body, {signal:AbortSignal.timeout(20000)});
      if (!current(v)) return;
      if (!result || result.error || result.ok === false) throw new Error(result?.error || invalid().message);
      v.status.textContent = '';
      unlock();
      if (['revoke','approve','decide'].includes(action)) {
        v.signature = null;
        v.review?.close();
        v.members.replaceChildren();
        if (action === 'revoke' && sameInvite(v.invite,body)) v.resetInvite();
      }
      done?.(result);
      if (current(v) && !v.writing) refresh();
    } catch (error) {
      if (!current(v)) return;
      unlock();
      const uncertain = error.delivery !== 'not_sent' && !['inspect','relay-test'].includes(action) && (error.delivery === 'unknown' || !error.status || error.status >= 500);
      const message = uncertain ? unknown() : error.message;
      if (failed) {
        v.status.textContent = '';
        failed(message);
      } else {
        v.status.textContent = message;
        showError(v, '');
      }
      refresh();
    }
  }
  function show({ target, share } = {}) {
    clearView();
    const heading = node('h2', '', title());
    heading.id = 'collaboration-title';
    const header = node('header');
    header.append(glyph('collaboration'), heading, closeButton());
    const status = node('p', 'collab-status'), error = node('p', 'collab-error');
    status.role = 'status';
    error.role = 'alert';
    const content = node('div', 'collab-content');
    const scroll = group('collab-scroll', content);
    const v = view = {target, share, status, error, content, scroll};
    dialog.append(header, status, error, scroll);
    if (!dialog.open) dialog.showModal();
    header.querySelector('button').focus({preventScroll:true});
    content.append(note(tr('正在读取…', 'Loading…', '読み込み中…')));
    if (offline) return disconnect();
    refresh();
  }
  function disconnect() {
    offline = true;
    cancelRead();
    if (!view) return;
    const {target, writing, status, error, content, scroll} = view;
    showError(view, tr('连接已断开', 'Offline', '接続が切れました'));
    // A fresh context invalidates pending responses and drops single-use credentials.
    view = {target, status, error, content, scroll};
    content.inert = false;
    if (writing) status.textContent = writing === 'inspect' ? '' : unknown();
  }

  function ownerPanelLink(member,id) {
    // Use only the configured member origin. Never forward login or invite credentials.
    if (member?.online !== true || member.witness || member.onlyRuns || !/^[\w-]{1,100}$/.test(id)) return '';
    if (typeof member.url !== 'string' || !URL.canParse(member.url)) return '';
    const url = new URL(member.url);
    if (!['https:','http:'].includes(url.protocol) || url.href !== url.origin + '/' || url.origin === location.origin ||
        (location.protocol === 'https:' && url.protocol !== 'https:') ||
        /^(?:127\.|0\.0\.0\.0$|localhost\.?$|\[::1?\]$|\[::ffff:7f)/i.test(url.hostname)) return '';
    return url.origin + '/#collaboration/' + encodeURIComponent(id);
  }
  function remoteInvite(target,workspaces,cluster) {
    const member = workspaces.selfId && cluster?.nodeId === workspaces.selfId && cluster.members?.find(item => item.id === target.machineId);
    const computer = workspaces.machines?.find(item => item.id === target.machineId);
    const label = computer?.label || member?.label || target.machineId;
    const href = ownerPanelLink(member,target.sessionId);
    const message = member?.online === false || (!member && computer?.panelOnline === false) ?
      tr(`「${label}」已离线，请等它上线后再分享。`,`${label} is offline. Share when it reconnects.`,`「${label}」はオフラインです。再接続後に共有してください。`) :
      tr(`会话在「${label}」上运行，请登录该面板生成分享链接。`,`This chat runs on ${label}. Sign in to its panel to create a share link.`,`「${label}」で実行中です。そのパネルにログインして共有リンクを作成してください。`);
    const row = group('collab-member',group('collab-person',node('h4','',target.title),note(message)));
    if (href) {
      const link = node('a','btn collab-owner-link',tr(`打开 ${label} 面板`,`Open ${label} panel`,`${label} のパネルを開く`));
      Object.assign(link,{href,target:'_blank',rel:'noopener noreferrer',title:new URL(href).origin});
      link.prepend(glyph('machine'));
      row.append(link);
    }
    return row;
  }
  // Each area owns its controls. Directory polling, validation and link expiry must
  // never replace an unrelated name, link or relay credential that is being edited.
  function mountDirectory(v) {
    const invite = node('section','collab-invite');
    const picker = node('select'), heading = node('h3','',inviteTitle());
    const choose = tr('选择会话', 'Choose a chat', '会話を選択');
    picker.ariaLabel = choose;
    picker.compactValue = option => option?.value ? tr('更换会话','Change chat','会話を変更') : choose;
    picker.disabled = true;
    picker.append(new Option(choose,''));
    const lifetime = tr('单次链接 · 10 分钟有效','Single use · 10 minutes','1 回限り · 10 分間有効');
    const timing = note(lifetime);
    const bar = group('collab-heading',group('collab-info',heading,timing),picker);
    const form = group('collab-form');
    invite.append(bar,form);
    const connection = inviteConnection(v);
    const join = joinForm(v);
    v.members = group('collab-directory');
    v.joined = group('collab-directory');
    v.rows = new Map();
    v.content.replaceChildren(invite,join,connection.element,v.members,v.joined);
    const get = path => api('GET',path,null,{signal:AbortSignal.timeout(6000)});
    let workspace;
    const workspaces = () => workspace ||= get('workspaces');
    const isLocal = (id,self) => !id || id === 'local' || id === self;
    const rows = sessionRows();
    const directory = rows?.length && (!v.target || v.target.title) ? Promise.resolve(rows) : get('sessions').then(data => data.items);
    const targets = new Map();
    async function populate() {
      try {
        const items = await directory;
        if (!current(v)) return;
        const self = items.some(row => !isLocal(row.machineId)) ? (await workspaces()).selfId : null;
        if (!current(v)) return;
        for (const row of items) {
          if (!row.key || (!isLocal(row.machineId,self) && !v.hosts.has(row.machineId))) continue;
          const candidate = session(row.key,row);
          if (candidate && !candidate.unavailable) targets.set(row.key,candidate);
        }
        const options = [new Option(choose,'')];
        for (const item of targets.values()) {
          const label = v.hosts.get(item.machineId)?.label;
          options.push(new Option(label ? item.title + ' · ' + label : item.title,item.sessionId));
        }
        picker.replaceChildren(...options);
        picker.value = targets.has(v.target?.sessionId) ? v.target.sessionId : '';
        picker.disabled = !targets.size;
        if (!targets.size && !v.target) form.replaceChildren(note(unavailable('empty')));
      } catch (error) {
        if (current(v) && !v.target) form.replaceChildren(note(error.message));
      }
    }
    function displayForm() {
      v.invite = null;
      timing.hidden = false;
      form.replaceChildren(inviteForm(v,connection,connection.hide));
    }
    v.resetInvite = displayForm;
    async function select(target) {
      v.resumeCheck = null;
      if (v.invite) {
        v.invite = null;
        v.signature = null;
        refresh();
      }
      v.target = target;
      form.replaceChildren();
      timing.textContent = lifetime;
      timing.hidden = !!target;
      connection.hide();
      if (!target) return connection.useHost();
      const loading = note(tr('正在检查会话…','Checking chat…','会話を確認中…'));
      form.append(loading);
      const selected = () => current(v) && loading.isConnected;
      try {
        const id = target.sessionId;
        // Resolve an IM selector against the local directory, never another pane.
        if (!target.title) {
          const row = (await directory).find(item => item.key === id);
          if (!selected()) return;
          if (!row) return form.replaceChildren(note(unavailable()));
          Object.assign(target,session(id,row));
        }
        if (!target.title || target.unavailable) return form.replaceChildren(note(unavailable(target.unavailable)));
        if (v.hosts.has(target.machineId)) {
          connection.useHost(target.machineId);
          timing.textContent = (v.hosts.get(target.machineId).label || target.machineId) + ' · ' + lifetime;
          if (v.hosts.get(target.machineId).unavailable) {
            loading.remove();
            v.resumeCheck = () => select(target);
            return;
          }
        } else {
          connection.useHost();
        }
        if (!v.hostId && !isLocal(target.machineId)) {
          const spaces = await workspaces();
          if (!selected()) return;
          if (target.machineId !== spaces.selfId) {
            const cluster = await get('cluster').catch(() => null);
            if (selected()) form.replaceChildren(remoteInvite(target,spaces,cluster));
            return;
          }
        }
        const mode = await get('sessions/' + encodeURIComponent(id) + '/model-state?view=control');
        if (!selected()) return;
        if (!mode || mode.error) throw new Error(mode?.error || unavailable());
        if (mode.mode === 'terminal') return form.replaceChildren(note(unavailable('terminal')));
        displayForm();
      } catch (error) {
        if (selected()) form.replaceChildren(node('p','collab-note has-error',error.message));
      }
    }
    picker.onchange = () => select(targets.get(picker.value));
    populate();
    select(v.target);
  }
  function networkSettings(v) {
    const {details,section:body,state:summary} = disclosure('collab-network','config',tr('连接设置', 'Connection settings', '接続設定'));
    const section = node('section','collab-relay'), state = node('span','collab-relay-state');
    body.append(section);
    summary.append(state);
    section.append(note(relayName() + ' · ' + relayNotice() + ' ' + tr('连接成功后才会保存。', 'Settings are saved only after a successful connection test.', '接続を確認してから保存します。')));
    const address = field(section,tr('中继地址', 'Relay address', '中継アドレス'), 270);
    Object.assign(address,{type:'url',placeholder:'wss://relay.example.com'});
    const saved = note('');
    section.append(saved);
    const token = field(section,tr('接入凭据', 'Access token', '接続トークン'),128);
    Object.assign(token,{type:'password',autocomplete:'new-password',pattern:'[A-Za-z0-9_\\-]{32,128}'});
    section.append(note(tr('32–128 位字母、数字、下划线或短横线。保存或更换地址须填写新凭据。',
      'Use 32–128 letters, digits, underscores or hyphens. Enter a new token to save or change the address.',
      '半角英数字、_、- で 32～128 文字。保存やアドレス変更には新しいトークンが必要です。')));
    const result = note('');
    result.role = 'status';
    function feedback(text, error = false) {
      result.textContent = text;
      result.classList.toggle('has-error',error);
    }
    function failed(message) {
      feedback(token.value ? message.replaceAll(token.value,'…') : message,true);
    }
    function submit(test) {
      const origin = address.value.trim();
      address.setCustomValidity(isRelayOrigin(origin) ? '' : tr('请填写 wss://域名或 IPv4，可带端口，不带路径。',
        'Use wss:// with a domain or IPv4 address, optional port and no path.', 'wss:// にドメインまたは IPv4 と任意のポートを指定してください。パスは不要です。'));
      if (!address.reportValidity()) return;
      token.required = !test || origin !== v.relay.origin;
      if (!token.reportValidity()) return;
      const body = {origin};
      if (token.value) body.token = token.value;
      feedback('');
      post(v, test ? 'relay-test' : 'relay-save', body, data => {
        if (!data.ok) throw invalid();
        if (test) {
          if (!Number.isFinite(data.latencyMs)) throw invalid();
          feedback(tr('测试成功', 'Test passed', '接続テスト成功') + ` · ${data.latencyMs} ms`);
        } else {
          token.value = '';
          dirty = false;
          feedback(tr('已保存', 'Saved', '保存しました'));
        }
      },failed);
    }
    const disable = button(tr('停用中继', 'Disable relay', '中継を無効化'), () => {
      const {origin,invalid} = v.relay;
      const box = group('collab-disable-confirm');
      const close = () => {
        box.remove();
        disable.hidden = false;
        v.relayConfirm = null;
      };
      const cancel = button(tr('取消','Cancel','キャンセル'), () => { close(); disable.focus(); });
      const accept = button(tr('确认停用','Confirm disable','無効化を確認'), () => {
        if (!box.isConnected || !v.relayConfirm?.valid()) return;
        close();
        post(v, 'relay-disable', {confirm:true}, data => {
          if (!data.ok) throw invalid();
          feedback(tr('已停用中继', 'Relay disabled', '中継を無効にしました'));
        },failed);
      }, 'danger');
      box.append(note(tr('停用中继并撤销本机发出的全部中继分享？直连分享和已加入的会话不受影响。',
        'Disable this relay and revoke all relay shares issued by this panel? Direct shares and joined chats are unaffected.',
        '中継を無効にして、このパネルからの中継共有をすべて取り消しますか？直接共有と参加済みの会話には影響しません。')),
        node('bdi','',origin),group('collab-actions',cancel,accept));
      v.relayConfirm = {close, valid:() => v.relay?.origin === origin && v.relay.invalid === invalid};
      disable.hidden = true;
      section.append(box);
      cancel.focus();
    },'danger');
    section.append(group('collab-row',button(tr('测试连接', 'Test connection', '接続テスト'), () => submit(true)),
      button(tr('保存', 'Save', '保存'), () => submit(false),'primary'),disable),result);
    details.addEventListener('toggle', () => { if (!details.open) v.relayConfirm?.close(); });
    let dirty = false;
    function update(hasTarget,viaRelay) {
      if (v.relayConfirm && !v.relayConfirm.valid()) v.relayConfirm.close();
      section.hidden = state.hidden = !!v.hostId || !v.relay;
      if (section.hidden) return;
      const {origin,connected,invalid} = v.relay;
      state.textContent = invalid ? tr('配置无效，请停用后重新设置', 'Invalid settings. Disable and configure again.', '設定が無効です。無効化して再設定してください。') :
        !origin ? tr('中继未配置', 'Not configured', '中継未設定') : connected ? tr('中继已连接', 'Connected', '中継接続中') : tr('中继未连接', 'Not connected', '中継未接続');
      state.classList.toggle('has-error',invalid || (!!origin && !connected));
      state.hidden = !invalid && hasTarget && (!origin || viaRelay);
      disable.hidden = !!v.relayConfirm || (!origin && !invalid);
      // A credential-only draft is bound to the address the user saw, even if another tab saves a different relay.
      if (!dirty && !token.value && address.value !== origin) address.value = origin;
      saved.hidden = !origin || address.value === origin;
      if (saved.hidden) saved.replaceChildren();
      else saved.replaceChildren(tr('已保存：', 'Saved: ', '保存済み：'),node('bdi','',origin));
      token.placeholder = origin && address.value === origin ? tr('留空可测试已存凭据', 'Leave blank to test the saved token', '空欄で保存済みのトークンをテスト') : '';
    }
    address.oninput = () => {
      v.relayConfirm?.close();
      dirty = true;
      token.value = '';
      feedback('');
      v.updateRelay();
    };
    token.oninput = () => feedback('');
    return {details,body,summary,update};
  }
  function inviteConnection(v) {
    const network = networkSettings(v);
    const {details,body,summary} = network;
    const section = node('section','collab-connection'), state = node('span','collab-path');
    body.prepend(section);
    summary.prepend(state);
    const directName = tr('IP 直连', 'Direct IP', 'IP 直接接続');
    const modes = options('collab-mode',tr('连接方式', 'Connection', '接続方法'),
      [['direct',directName,'machine'],['relay',relayName(),'proxy']]);
    const direct = node('section'), relay = note('');
    const address = field(direct, tr('直连地址', 'Direct address', '接続先'), 32);
    address.value = v.local.origin || '';
    address.placeholder = 'http://IPv4:port';
    const port = field(section, tr('对方的本机面板端口', 'Guest’s local panel port', '相手のローカルパネルのポート'), 5);
    Object.assign(port, {inputMode:'numeric',pattern:'[1-9][0-9]{0,4}',value:'4321'});
    section.prepend(modes,direct);
    section.append(note(tr('对方使用其他端口时才需要修改。仅影响链接打开的本机面板。',
      'Change only if the guest opens their local panel on a different port.', '相手のローカルパネルを別のポートで開く場合のみ変更してください。')));
    const trust = note(tr('仅限可信私网或 VPN 直连。面板不会自动开放端口。',
      'Use a trusted private network or VPN. No ports are opened automatically.',
      '信頼できるプライベートネットワークまたは VPN のみ。ポートは自動で開きません。'));
    const notice = group('collab-trust',trust,relay);
    const element = group('collab-route',details,notice);
    const relayRadio = modes.querySelector('[value="relay"]');
    let selectedOrigin = '';
    function summarize() {
      const host = selectedOrigin || address.value.trim();
      const extra = port.value === '4321' ? '' : ' · ' + tr('对方端口 ', 'Guest port ', '相手のポート ') + port.value;
      state.replaceChildren(selectedOrigin ? relayName() : directName, host ? ' · ' : '',node('bdi','',host),extra);
    }
    summarize();
    const addresses = new Map();
    address.oninput = () => { addresses.set(v.hostId,address.value); summarize(); };
    port.oninput = () => { port.setCustomValidity(''); summarize(); };
    modes.onchange = () => {
      selectedOrigin = relayRadio.checked ? v.relay.origin : '';
      summarize();
      v.updateRelay();
    };
    let generate;
    v.updateRelay = () => {
      const host = v.hostId ? v.hosts.get(v.hostId) : v.local;
      v.error.textContent = !host || host.unavailable ? hostOffline(host?.label || v.hostId) : '';
      v.relay = host?.relay;
      element.hidden = !generate && (!!v.hostId || !v.relay);
      section.hidden = state.hidden = notice.hidden = !generate;
      network.update(!!generate,!!selectedOrigin);
      if (!generate) return;
      if (!host || host.unavailable) {
        element.hidden = true;
        generate.disabled = true;
        return;
      }
      const currentOrigin = v.relay?.origin;
      modes.hidden = !currentOrigin && !selectedOrigin;
      relayRadio.parentElement.hidden = !currentOrigin;
      direct.hidden = trust.hidden = !!selectedOrigin;
      relay.hidden = !selectedOrigin;
      const changed = selectedOrigin && (!relayRadio.checked || selectedOrigin !== currentOrigin);
      generate.disabled = !!selectedOrigin && (changed || !v.relay.connected);
      relay.classList.toggle('has-error',generate.disabled);
      // Never silently switch an outstanding invitation to another relay or to direct IP.
      if (changed) {
        relayRadio.checked = false;
        relay.textContent = tr('中继设置已变化，请重新选择连接方式。', 'Relay settings changed. Choose a connection again.', '中継設定が変更されました。接続方法を選び直してください。');
      } else if (selectedOrigin) {
        relay.textContent = v.relay.connected ? relayNotice() : tr('中继未连接', 'Relay not connected', '中継は未接続です');
      }
    };
    function read() {
      if (!selectedOrigin && !address.value.trim()) {
        details.open = true;
        address.value = '';
        address.reportValidity();
        return;
      }
      const guestPort = Number(port.value);
      if (!port.checkValidity() || guestPort > 65535) {
        details.open = true;
        port.focus();
        port.setCustomValidity(tr('端口应为 1–65535。', 'Use a port from 1 to 65535.', 'ポートは 1～65535 です。'));
        port.reportValidity();
        return;
      }
      const route = selectedOrigin ? {mode:'relay',origin:selectedOrigin} : {origin:address.value.trim()};
      if (guestPort !== 4321) route.guestPort = guestPort;
      return route;
    }
    return {
      read, element,
      useHost(machineId) {
        if (machineId !== v.hostId) {
          v.relayConfirm?.close();
          v.hostId = machineId;
          modes.querySelector('[value="direct"]').checked = true;
          selectedOrigin = '';
        }
        const host = machineId ? v.hosts.get(machineId) : v.local;
        address.value = addresses.get(machineId) ?? host?.origin ?? '';
        summarize();
        v.updateRelay();
      },
      bind(button) {
        generate = button;
        if (!address.value && !selectedOrigin) details.open = true;
        v.updateRelay();
      },
      hide() { generate = null; v.updateRelay(); },
    };
  }
  function inviteForm(v, connection, onCreated) {
    const section = node('section','collab-editor');
    const name = field(section, tr('共享标题', 'Shared title', '共有タイトル'), 100, 'input', true);
    name.parentElement.append(glyph('chat'));
    name.value = v.target.title.slice(0,100);
    name.placeholder = name.ariaLabel;
    const choices = options('collab-role', tr('分享权限', 'Guest access', '共有権限'), [
      ['view',roleName('view'),'chat',tr('只能查看对话', 'Can only read the chat', '会話の閲覧のみ')],
      ['write',roleName('write'),'collaboration',tr('发言须经你逐条确认', 'You approve each message', '発言ごとに承認が必要')],
    ]);
    const privacy = group('collab-privacy',glyph('details'),note(tr(
      '对方可见最近对话正文和后续正文。AI 仍可能引用更早的上下文，请先检查敏感信息。',
      'Guests see recent and future messages. AI may refer to earlier context. Check for sensitive information first.',
      '最近および今後の本文が共有され、AI は以前の内容も参照できます。機密情報を確認してください。')));
    const approval = node('span','',tr('协作消息须经你逐条确认。','You must approve each guest message.','発言ごとに承認が必要です。'));
    approval.hidden = true;
    choices.onchange = () => { approval.hidden = !choices.querySelector('[value="write"]').checked; };
    privacy.lastChild.append(' ',approval);
    const generate = button(tr('生成分享链接', 'Create share link', '共有リンクを作成'), () => {
      if (!name.reportValidity()) return;
      const route = connection.read();
      if (!route) return;
      const role = choices.querySelector('input:checked').value;
      const host = onHost(v.hostId);
      post(v, 'invite', {...host,sessionId:v.target.sessionId,title:name.value.trim(),role,...route}, result => {
        if (!isLink(result.link) || result.link !== `http://127.0.0.1:${route.guestPort || 4321}/#share/${result.code}` || !result.id) throw invalid();
        onCreated();
        section.className = 'collab-receipt';
        section.replaceChildren(group('collab-row',node('h3', '', name.value),node('span','collab-badge',roleName(role))));
        const output = field(section, linkLabel(), 1100, 'textarea');
        output.readOnly = true;
        output.value = result.link;
        const copyLink = button(tr('复制分享链接', 'Copy share link', '共有リンクをコピー'), async () => {
          try {
            await copy(output.value, output);
            if (output.isConnected) v.status.textContent = tr('已复制分享链接', 'Share link copied', '共有リンクをコピーしました');
          } catch {
            if (!output.isConnected) return;
            output.focus(); output.select();
            v.status.textContent = tr('请手动复制选中的分享链接', 'Copy the selected link manually', '選択した共有リンクを手動でコピーしてください');
          }
        }, 'primary');
        copyLink.prepend(glyph('link'));
        section.append(note(tr('仅限一次，请私发给对方。链接会在对方的电脑上打开本机 my-agents 面板。',
          'Send privately. Open this single-use link on the guest’s computer running my-agents to reach their own panel.',
          '個別に送信してください。1 回限りのリンクを相手の my-agents が起動中のパソコンで開きます。')),
          group('collab-actions',note(expiry(result.expiresAt)),revokeButton(v,{...host,id:result.id}),copyLink));
        v.invite = {...host,id:result.id,expiresAt:result.expiresAt};
        v.scroll.scrollTop = 0;
        copyLink.focus({preventScroll:true});
      });
    }, 'primary');
    generate.prepend(glyph('link'));
    connection.bind(generate);
    section.append(choices,generate,privacy);
    return section;
  }
  function inspectShare(v, code, ready) {
    post(v, 'inspect', {code}, ({origin,mode}) => {
      const viaRelay = mode === 'relay';
      if (viaRelay ? !isRelayOrigin(origin) : !origin || (mode && mode !== 'direct') || !/^https?:\/\//i.test(origin)) throw invalid();
      const notice = viaRelay ? relayNotice() + ' ' + tr('确认通过以下中继加入并提交名字？',
        'Join via this relay and share your name?', '次の中継サーバー経由で参加し、名前を送信しますか？') :
        tr('仅连接可信私网或 VPN。确认直连以下地址并提交名字？',
          'Use only a trusted private network or VPN. Connect to this address and share your name?',
          '信頼できるプライベートネットワークまたは VPN のみ。次の接続先に名前を送信しますか？');
      const submit = name => {
        const body = {code,name};
        if (viaRelay) body.relayOrigin = origin;
        post(v, 'join', body, ({id,check}) => {
          if (!id || !validCheck(check)) throw invalid();
          // The local directory owns this new row. Expand it only after it appears there.
          v.justJoined = {id,check};
        });
      };
      ready({origin,notice,submit});
    });
  }
  function readGuestName(input) {
    // Match the server's nickname rules before submitting a one-use invitation.
    const name = input.value.trim();
    if (!name) input.value = '';
    if (/[\[\]\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(name)) {
      input.setCustomValidity(tr('名字不能包含方括号、换行或控制字符。',
        'Remove square brackets, line breaks and control characters from your name.', '名前に角括弧、改行、制御文字は使えません。'));
    }
    return input.reportValidity() ? name : '';
  }
  function destination(origin,notice) {
    return group('collab-preview',note(notice),group('collab-destination',glyph('link'),node('bdi','',origin)));
  }
  const confirmJoin = () => tr('确认加入', 'Confirm and join', '参加を確認');
  function joinForm(v) {
    const section = node('section','collab-join');
    section.append(node('h3','',tr('通过链接加入','Join by link','リンクで参加')));
    const input = field(section,tr('收到的分享链接','Received share link','受け取った共有リンク'),1100,'input',true);
    input.placeholder = tr('粘贴完整分享链接', 'Paste the full share link', '共有リンク全体を貼り付け');
    input.parentElement.append(glyph('link'));
    const name = field(section,tr('你的名字', 'Your name', '名前'),24,'input',true);
    name.placeholder = name.ariaLabel;
    const preview = group('collab-confirm');
    function reset() {
      preview.replaceChildren();
      input.parentElement.hidden = join.hidden = false;
      name.parentElement.classList.remove('collab-wide');
    }
    input.oninput = reset;
    function inspect(code, fromLink) {
      const nickname = fromLink ? null : readGuestName(name);
      if (!fromLink && !nickname) return;
      inspectShare(v, code, ({origin,notice,submit}) => {
        // A direct link stays in this callback only, never in the input or browser storage.
        const same = () => fromLink || (input.value.trim() === code && name.value.trim() === nickname);
        if (!same()) return;
        if (fromLink) {
          input.parentElement.hidden = true;
          name.parentElement.classList.add('collab-wide');
        }
        const cancel = button(tr('取消','Cancel','キャンセル'), () => { reset(); input.focus(); });
        const confirm = button(confirmJoin(), () => {
          if (!confirm.isConnected || !same()) return reset();
          const guest = readGuestName(name);
          if (!guest) return;
          reset();
          input.value = '';
          submit(guest);
        }, 'primary');
        join.hidden = true;
        preview.append(destination(origin,notice),group('collab-actions',cancel,confirm));
        if (fromLink) preview.scrollIntoView({block:'nearest'});
        else cancel.focus();
      });
    }
    name.oninput = () => {
      name.setCustomValidity('');
      if (!input.parentElement.hidden) reset();
    };
    const join = button(tr('加入', 'Join', '参加'), () => {
      const code = input.value.trim();
      if (!isLink(code) && !isCode(code)) {
        v.status.textContent = badLink();
        input.focus(); return;
      }
      inspect(code,false);
    });
    section.append(join,preview);
    if (v.share !== undefined) {
      const code = v.share;
      v.share = undefined;
      if (isCode(code)) {
        name.value = tr('访客', 'Guest', 'ゲスト');
        inspect(code,true);
      }
      else v.status.textContent = badLink();
    }
    return section;
  }
  function relayStatus(relay) {
    return relay && {origin:relay.configured && isRelayOrigin(relay.origin) ? relay.origin : '',
      connected:relay.connected === true, invalid:relay.invalid === true};
  }
  function paintDirectory(v, {origin,hosted,joined,relay,hosts=[]}) {
    v.content.inert = false;
    v.local = {origin,relay:relayStatus(relay)};
    v.hosts = new Map(hosts.map(h => [h.machineId,{...h,relay:relayStatus(h.relay)}]));
    const missing = hosts.filter(h=>h.unavailable).map(h=>h.label || h.machineId);
    const owner = v.invite?.machineId && v.hosts.get(v.invite.machineId);
    const reachable = !v.invite?.machineId || (owner && !owner.unavailable);
    if (v.invite && (v.invite.expiresAt <= Date.now() ||
        (reachable && !hosted.some(m => sameInvite(v.invite,m) && m.state === 'invited')))) {
      v.resetInvite();
      v.signature = null;
      v.status.textContent = tr('分享链接已使用或失效', 'Share link used or expired', '共有リンクは使用済みまたは期限切れです');
    }
    if (!v.members) mountDirectory(v);
    if (v.resumeCheck && v.hosts.has(v.hostId) && !v.hosts.get(v.hostId).unavailable) v.resumeCheck();
    v.updateRelay();
    syncJoined(v,joined);
    const signature = JSON.stringify([hosted,missing]);
    if (v.signature === signature) return;
    v.signature = signature;
    const list = v.members;
    const focused = v.review?.row.contains(document.activeElement) && document.activeElement;
    list.replaceChildren();
    // The link receipt already includes its own revoke action until the guest joins.
    const visible = v.invite ? hosted.filter(m => !sameInvite(v.invite,m)) : hosted;
    if (visible.length) {
      list.append(node('h3', '', tr('我分享的会话', 'Shared by me', '自分が共有中')));
      for (const m of visible) list.append(memberCard(v, m));
    }
    if (missing.length) {
      const labels = missing.join(', ');
      list.append(note(tr(`未能读取分享记录 · ${labels}`,`Sharing history unavailable · ${labels}`,`共有履歴を取得できません · ${labels}`)));
    }
    if (v.review && !v.review.row.isConnected) v.review.close();
    else if (focused) focused.focus({preventScroll:true});
  }
  function syncJoined(v,joined) {
    const ids = new Set(joined.map(peer => peer.id));
    for (const [id,row] of v.rows) {
      if (ids.has(id)) continue;
      if (v.expanded?.row === row) collapse(v);
      row.card.remove();
      v.rows.delete(id);
    }
    if (!joined.length) {
      v.joined.replaceChildren();
      return;
    }
    if (!v.joined.childElementCount) v.joined.append(node('h3','',tr('我加入的会话','Joined chats','参加した会話')));
    for (const peer of joined) {
      let row = v.rows.get(peer.id);
      if (!row) {
        const card = node('article'), name = node('h4'), meta = note('');
        const toggle = button('', () => {
          if (v.expanded?.row === row) collapse(v);
          else expand(v,row);
        });
        toggle.classList.add('collab-toggle');
        card.append(group('collab-member',group('collab-person',name,meta),toggle));
        row = {card,name,meta,toggle};
        v.rows.set(peer.id,row);
        v.joined.append(card);
      }
      row.peer = peer;
      if (v.expanded?.row !== row) labelRow(row,false);
      if (v.justJoined?.id === peer.id) {
        const {check} = v.justJoined;
        v.justJoined = null;
        expand(v,row,check);
        row.card.scrollIntoView({block:'nearest'});
      }
    }
  }
  function labelRow(row,open,data = row.lastRead || row.peer) {
    const {peer,name,meta,toggle} = row;
    const text = data.state === 'revoked' ? stateName(data.state) : data.title || peer.title || peer.name;
    if (name.textContent !== text) name.textContent = text;
    const details = [peer.origin,roleName(data.role || peer.role),data.state !== 'revoked' && stateName(data.state),
      data.busy && tr('AI 正在运行', 'AI is working', 'AI が実行中')].filter(Boolean).join(' · ');
    if (meta.textContent !== details) meta.textContent = details;
    if (toggle.ariaExpanded !== String(open)) {
      toggle.ariaExpanded = String(open);
      if (open) toggle.setAttribute('aria-controls','collab-expanded');
      else toggle.removeAttribute('aria-controls');
      toggle.replaceChildren(open ? tr('收起','Collapse','閉じる') : tr('展开','Expand','展開'), glyph('chevron'));
    }
  }
  function cancelChatRead(chat) {
    if (!chat?.read) return;
    chat.read.abort();
    chat.read = null;
  }
  function collapse(v) {
    const chat = v.expanded;
    if (!chat) return;
    v.expanded = null;
    cancelChatRead(chat);
    chat.element.remove();
    labelRow(chat.row,false);
  }
  function expand(v,row,check) {
    collapse(v);
    const content = node('section','collab-detail'), status = note('');
    status.role = 'status';
    const leave = leaveButton(v,row.peer.id);
    const element = group('collab-expanded',status,content,leave);
    element.id = 'collab-expanded';
    const chat = v.expanded = {row,element,content,status,check,leave};
    row.card.append(element);
    labelRow(row,true);
    const state = row.lastRead?.state || row.peer.state;
    if (state === 'pending' || row.peer.state === 'revoked') paintChat(v,chat,row.peer);
    else content.append(note(tr('正在读取…', 'Loading…', '読み込み中…')));
    readChat(v,chat);
  }
  // Only the expanded row reads a peer. A slow peer cannot block directory or approval updates.
  async function readChat(v,chat) {
    if (chat.read || chat.revoked || v.writing || offline || document.hidden) return;
    const controller = chat.read = new AbortController();
    const timeout = setTimeout(() => controller.abort(),12000);
    const valid = () => current(v) && v.expanded === chat && chat.read === controller;
    try {
      const id = chat.row.peer.id;
      const data = await api('GET','collaboration/read?id='+encodeURIComponent(id),null,{signal:controller.signal});
      if (!valid() || controller.signal.aborted) return;
      if (!data || data.error || (data.id && data.id !== id)) throw new Error(data?.error || invalid().message);
      paintChat(v,chat,data);
    } catch(error) {
      if (!valid()) return;
      chat.signature = chat.composer = null;
      chat.element.append(chat.leave);
      chat.content.replaceChildren(node('p','collab-note has-error',controller.signal.aborted ?
        tr('连接超时','Connection timed out','接続がタイムアウトしました') : error.message));
    } finally {
      clearTimeout(timeout);
      if (chat.read === controller) chat.read = null;
    }
  }
  function revokeButton(v, {id,machineId,state}) {
    return button(state === 'pending' ? tr('拒绝加入', 'Decline', '参加を拒否') : tr('撤销', 'Revoke', '取り消す'),
      () => post(v,'revoke',{...onHost(machineId),id}), 'danger');
  }
  function memberCard(v, m) {
    const card = node('article'), actions = group('collab-row');
    const member = group('collab-member',group('collab-person',node('h4', '', m.title),
      note([m.name, v.hosts.get(m.machineId)?.label, m.mode === 'relay' && relayName(), roleName(m.role), stateName(m.state), expiry(m.expiresAt)].filter(Boolean).join(' · '))));
    card.append(member);
    if (m.state === 'pending' && validCheck(m.check)) {
      card.append(checkLine(m.check), explainCheck());
      actions.append(button(tr('已核对，同意加入', 'Codes match, approve', '照合して参加を承認'), () => post(v,'approve',{...onHost(m.machineId),id:m.id,check:m.check}), 'primary'));
    }
    actions.append(revokeButton(v,m));
    if (m.state === 'pending') card.append(actions);
    else member.append(actions);
    if (m.state !== 'active' || m.role !== 'write') return card;
    for (const request of m.requests || []) {
      if (v.review?.matches(m,request)) {
        card.append(v.review.row);
        continue;
      }
      const row = group('collab-request', note(requestName(request.state)), node('pre','',request.text));
      if (request.state === 'pending' && validCheck(m.check)) {
        row.append(group('collab-row',
          button(tr('审核消息', 'Review message', '内容を確認'), () => review(v,m,request,row), 'primary'),
          button(tr('拒绝', 'Reject', '拒否'), () => post(v,'decide',{...onHost(m.machineId),id:m.id,requestId:request.id,accept:false}))));
      }
      card.append(row);
    }
    return card;
  }
  function review(v, member, request, row) {
    v.review?.close();
    const previous = [...row.childNodes];
    const close = focus => {
      if (v.review !== reviewState) return;
      v.review = null;
      row.replaceChildren(...previous);
      if (focus) row.querySelector('button')?.focus();
    };
    const matches = (m,r) => sameInvite(member,m) && m.name === member.name && m.check === member.check &&
      r.id === request.id && r.state === 'pending' && r.text === request.text;
    const reviewState = v.review = {close,row,matches};
    const box = node('section','collaboration-review');
    const cancel = button(tr('取消', 'Cancel', 'キャンセル'), () => close(true));
    const confirm = button(tr('确认交给原 AI', 'Send to the original AI', '元の AI に送信'), () => {
      if (!box.isConnected || v.review !== reviewState) return;
      close();
      post(v, 'decide', {...onHost(member.machineId),id:member.id,requestId:request.id,accept:true});
    },'primary');
    box.append(note(tr('以下完整内容将使用你的原会话工具权限和用量。确认前请逐字检查。',
      'This exact input will use your original chat’s tool permissions and quota. Check every line before sending.',
      '以下の全文を元の会話のツール権限と利用枠で送信します。送信前に内容を確認してください。')),
      node('pre','',`[协作者 ${member.name} · ${member.check}]\n${request.text}`),
      group('collab-actions',cancel,confirm));
    row.replaceChildren(box);
    cancel.focus({preventScroll:true});
    box.scrollIntoView({block:'nearest'});
  }

  function composer(v,chat) {
    const box = node('section','collab-compose');
    const input = field(box,tr('协作消息', 'Guest message', '共同作業のメッセージ'),4000,'textarea');
    const submit = () => {
      const text = input.value.trim();
      if (!text || !input.isConnected || !current(v) || v.expanded !== chat || v.writing) return;
      const messageId = newId();
      input.value = '';
      post(v,'send',{id:chat.row.peer.id,text,messageId}, result => {
        if (!result.ok) throw invalid();
        chat.sentId = messageId;
        chat.status.textContent = requestName('pending');
        input.focus({preventScroll:true});
      }, message => { chat.status.textContent = message; });
    };
    input.onkeydown = e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && !e.repeat) { e.preventDefault(); submit(); }
    };
    box.append(note(tr('最多 4000 字。主人逐条确认后才会交给原 AI。', 'Up to 4,000 characters. Only the owner can forward each message to the original AI.', '最大 4000 文字。オーナーが個別に確認してから元の AI に送信します。')),
      group('collab-actions',chat.leave,button(tr('提交给主人', 'Submit for review', '確認を依頼'), submit, 'primary')));
    return box;
  }
  function leaveButton(v,id) {
    return button(tr('离开', 'Leave', '退出'), () => post(v,'leave',{id}, result => {
      collapse(v);
      v.rows.get(id)?.card.remove();
      v.rows.delete(id);
      if (result.notified === false) v.status.textContent = tr('已在本机离开，未能通知主人。', 'Left locally. The owner could not be notified.', 'この端末で退出しました。オーナーに通知できませんでした。');
    }), 'danger');
  }
  function paintChat(v, chat, data) {
    const {state,role,messages,requests} = data;
    const active = state === 'active';
    if (active && (!Array.isArray(messages) || !Array.isArray(requests))) throw invalid();
    if (!active && !['pending','revoked'].includes(state)) throw invalid();
    const signature = JSON.stringify(data);
    if (chat.signature === signature) return;
    chat.signature = signature;
    // The local directory may still report "active" after the host revoked access.
    // Keep only the last read's label, never the thread, when the row collapses.
    chat.row.lastRead = {state,role,title:data.title};
    labelRow(chat.row,true,data);
    if (!active) {
      chat.composer = null;
      chat.element.append(chat.leave);
      chat.status.textContent = '';
      chat.content.replaceChildren();
      if (state === 'pending') {
        const check = data.check || chat.check || chat.row.peer.check;
        if (validCheck(check)) chat.content.append(checkLine(check));
        chat.content.append(explainCheck());
      } else chat.revoked = true;
      return;
    }
    if (chat.sentId && requests.some(r => r.id === chat.sentId)) {
      chat.sentId = null;
      chat.status.textContent = '';
    }
    const thread = node('section','collab-thread');
    for (const message of messages) {
      if (!['user','assistant'].includes(message.role) || typeof message.text !== 'string') continue;
      thread.append(group('collab-message '+message.role, note(message.role === 'user' ? tr('用户', 'User', 'ユーザー') : 'AI'), node('pre','',message.text)));
    }
    if (!messages.length) thread.append(note(tr('暂无对话正文', 'No conversation text yet', '会話はまだありません')));
    if (requests.length) thread.append(node('h3','',tr('我提交的消息', 'My submissions', '自分の送信内容')));
    for (const request of requests) thread.append(group('collab-request',note(requestName(request.state)), node('pre','',request.text)));
    // Never move the sheet or replace an editor during IME composition.
    if (chat.composer && role === 'write') {
      chat.content.firstChild.replaceWith(thread);
    } else {
      chat.content.replaceChildren(thread);
      chat.composer = role === 'write' ? composer(v,chat) : null;
      if (chat.composer) chat.content.append(chat.composer);
      else chat.element.append(chat.leave);
    }
  }

  nav.onclick = () => show({target:currentSession()});
  dialog.onkeydown = event => event.stopPropagation();
  function dismiss() {
    dialog.close();
    clearView();
    schedule();
  }
  dialog.oncancel = event => {
    event.preventDefault();
    if (view?.review) view.review.close(true);
    else if (view?.relayConfirm) view.relayConfirm.close();
    else dismiss();
  };
  dialog.onclose = () => { if (!dialog.open && view) dismiss(); };
  window.addEventListener('offline', disconnect);
  window.addEventListener('online', () => {
    offline = false;
    refresh();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return refresh();
    cancelRead();
    cancelChatRead(view?.expanded);
  });
  window.addEventListener('pagehide', () => { dialog.close(); clearView(); });
  function fromHash() {
    const share = takeShareFragment();
    if (share !== undefined) {
      show({share});
      return true;
    }
    const match = /^#collaboration(?:\/([\w-]{1,100}))?$/.exec(location.hash);
    if (!match) return false;
    history.replaceState(history.state, '', location.pathname + location.search);
    const id = match[1];
    show({target:id && (session(id) || {sessionId:id})});
    return true;
  }
  window.addEventListener('hashchange', fromHash);
  if (initialShare !== undefined) show({share:initialShare});
  else if (!fromHash()) refresh();
  initialShare = undefined;
  return { open:target => show({target}) };
}
