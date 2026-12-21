'use strict';

// One controller in the top-level panel. Split panes pass a snapshot of the invite target,
// never a chat connection. Only the local owner API sees codes and talks to other panels.
function createCollaboration({ api, tr, session, currentSession, sessionRows, newId, notify, copy,
  openGuest, leaveGuest, openOwner, renderShared, directoryChanged, toolbar, anchorPanelMenu, initialShare, takeShareFragment }) {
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
  const directWarning = () => tr('加入后可直接向 AI 发指令，使用你的工具权限和模型额度。仅限可信成员。',
    'Guests can instruct AI directly using your tools and quota. Only allow people you trust.',
    '参加者はあなたのツール権限と利用枠で AI に直接指示できます。信頼できる相手だけに許可してください。');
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
    const date = new Date(time);
    const today = date.toDateString() === new Date().toDateString();
    const format = today ? {} : {month:'short',day:'numeric'};
    return tr('到期 ', 'Expires ', '期限 ') + date.toLocaleString(document.documentElement.lang,{...format,hour:'2-digit',minute:'2-digit'});
  }
  const checkLabel = () => tr('身份核对码','Identity check code','本人確認コード');
  function checkLine(check,canCopy = false) {
    const code = node('strong');
    code.append(node('span','',check.slice(0,4)),node('span','',check.slice(4)));
    const line = group('collab-check',code);
    line.setAttribute('role','group');
    line.ariaLabel = checkLabel();
    if (!canCopy) return line;
    const label = tr('复制核对码','Copy code','コードをコピー');
    const copyCode = button(label,async () => {
      try {
        await copy(check,copyCode);
        if (!line.isConnected) return;
        copyCode.textContent = tr('已复制','Copied','コピー済み');
      } catch {
        if (!line.isConnected) return;
        getSelection()?.selectAllChildren(code);
        copyCode.textContent = tr('请手动复制','Copy manually','手動でコピー');
      }
    },'primary');
    copyCode.ariaLabel = label;
    copyCode.setAttribute('aria-live','polite');
    copyCode.prepend(glyph('copy'));
    line.append(copyCode);
    return line;
  }
  function checkDeadline(until,expiresAt) {
    // A pending directory entry carries the maximum membership lifetime. Only
    // the peer read returns the actual approval deadline, at most 10 minutes away.
    const hasDeadline = Number.isSafeInteger(expiresAt) && expiresAt > 0 && expiresAt <= Date.now()+600000;
    const time = hasDeadline ? new Date(expiresAt) : null;
    if (time) until.dateTime = time.toISOString();
    until.textContent = time ? expiry(expiresAt) : tr('申请后 10 分钟内有效','Valid for 10 minutes after applying','申請から 10 分間有効');
  }
  function waiting(check,leave,expiresAt) {
    const intro = node('h2','',tr('等待邀请人确认','Waiting for approval','招待者の承認待ち'));
    const help = note(tr('把下面的核对码私发给邀请人，确认申请人是你。','Send this code privately to the person who invited you so they can verify it’s you.',
      'このコードを招待者に個別に伝えて本人確認をしてください。'));
    const until = node('time');
    checkDeadline(until,expiresAt);
    const footer = note('');
    footer.append(until,' · ',tr('通过后自动打开对话','The chat opens on approval','承認後に会話が開きます'));
    return group('shared-wait',group('shared-symbol',glyph('verified')),intro,help,checkLine(check,true),footer,leave);
  }

  // A view owns its DOM, drafts and outstanding reads. Changing views invalidates even a
  // late success. A POST is never replayed, including when its response is lost.
  let view, timer, reading, hasShares = false, hasDirectory = false, pending = 0, offline = !navigator.onLine;
  function cancelRead() {
    clearTimeout(timer);
    reading?.abort();
    reading = null;
  }
  function clearView() {
    cancelRead();
    view = null;
    dialog.replaceChildren();
  }
  function current(v) { return view === v && dialog.open; }
  function schedule(delay) {
    clearTimeout(timer);
    if (offline || document.hidden || view?.writing) return;
    const frequent = hasShares || (reader && !reader.state);
    timer = setTimeout(refresh, delay ?? (view ? 2000 : frequent ? 5000 : 60000));
  }
  function badge(hosted) {
    hasShares = !!hosted.length;
    const count = hosted.reduce((total, m) => total + Number(m.state === 'pending') + (m.requests || []).filter(r => r.state === 'pending').length, 0);
    const label = tr(`${count} 项分享请求待确认`, `${count} shared chat requests to review`, `共同作業の確認待ち：${count} 件`);
    if (!dialog.open && hasDirectory && count > pending) notify(label);
    hasDirectory = true;
    pending = count;
    const listToggle = document.getElementById('libraryToggle');
    if (count) listToggle.dataset.pending = count;
    else delete listToggle.dataset.pending;
  }
  function showError(v, message) {
    v.review?.close();
    v.relayConfirm?.close();
    v.signature = null;
    v.error.textContent = message;
    if (v.incoming && !offline) return;
    if (v.members && !offline) {
      // Discard stale approvals and peer content, keep unrelated local form inputs.
      v.queue.replaceChildren();
      v.members.replaceChildren();
      v.joined.replaceChildren();
      v.joinedSignature = null;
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
      syncLibrary(data);
      if (v) {
        v.error.textContent = '';
        paintDirectory(v, data);
      }
    } catch (error) {
      if (reading !== controller) return;
      const message = controller.signal.aborted ? tr('连接超时', 'Connection timed out', '接続がタイムアウトしました') : error.message;
      if (v && current(v)) showError(v, message);
      reader?.directoryError(message);
    } finally {
      clearTimeout(timeout);
      if (reading === controller) { reading = null; schedule(); }
    }
  }
  async function submitAction(action,body) {
    const result = await api('POST','collaboration/'+action,body,{signal:AbortSignal.timeout(20000)});
    if (!result || result.error || result.ok === false) throw new Error(result?.error || invalid().message);
    return result;
  }
  function writeError(action,error) {
    const uncertain = error.delivery !== 'not_sent' && !['inspect','relay-test'].includes(action) &&
      (error.delivery === 'unknown' || !error.status || error.status >= 500);
    return uncertain ? unknown() : error.message;
  }
  async function post(v, action, body, done, failed) {
    if (!current(v) || v.writing || offline) return;
    cancelRead();
    v.writing = action;
    v.status.textContent = tr('处理中…', 'Working…', '処理中…');
    v.content.inert = true;
    const unlock = () => {
      v.writing = null;
      v.content.inert = false;
    };
    try {
      const result = await submitAction(action,body);
      if (!current(v)) return;
      v.status.textContent = '';
      unlock();
      if (['revoke','approve','delivery','decide'].includes(action)) {
        v.signature = null;
        v.review?.close();
        v.queue.replaceChildren();
        v.members.replaceChildren();
        if (action === 'revoke' && sameInvite(v.invite,body)) v.resetInvite();
      }
      done?.(result);
      if (current(v) && !v.writing) refresh();
    } catch (error) {
      if (!current(v)) return;
      unlock();
      const message = writeError(action,error);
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
  function show({ target, share, fromLibrary } = {}) {
    clearView();
    const incoming = share !== undefined;
    const heading = node('h2', '', incoming ? tr('加入共享对话','Join a shared chat','共有の会話に参加') : title());
    heading.id = 'collaboration-title';
    const header = node('header');
    header.append(glyph('collaboration'), heading, closeButton());
    const status = node('p', 'collab-status'), error = node('p', 'collab-error');
    status.role = 'status';
    error.role = 'alert';
    const content = node('div', 'collab-content');
    const scroll = group('collab-scroll', content);
    const v = view = {target, share, incoming, fromLibrary, status, error, content, scroll};
    content.classList.toggle('collab-incoming',incoming);
    dialog.append(header, status, error, scroll);
    if (!dialog.open) dialog.showModal();
    header.querySelector('button').focus({preventScroll:true});
    content.append(note(tr('正在读取…', 'Loading…', '読み込み中…')));
    if (offline) return disconnect();
    if (incoming) {
      content.replaceChildren(joinForm(v));
      return;
    }
    refresh();
  }
  function disconnect() {
    offline = true;
    reader?.offline();
    cancelRead();
    if (!view) return;
    const {target, writing, status, error, content, scroll} = view;
    showError(view, tr('连接已断开', 'Offline', '接続が切れました'));
    // A fresh context invalidates pending responses and drops single-use credentials.
    content.classList.remove('collab-incoming');
    dialog.querySelector('h2').textContent = title();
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
    v.queue = group('collab-directory collab-queue');
    v.content.replaceChildren(v.queue,invite,connection.element,join,v.members,v.joined);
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
      ['write',roleName('write'),'collaboration',directWarning()],
    ]);
    const privacy = group('collab-privacy',glyph('details'),note(tr(
      '对方可见最近对话正文和后续正文。AI 仍可能引用更早的上下文，请先检查敏感信息。',
      'Guests see recent and future messages. AI may refer to earlier context. Check for sensitive information first.',
      '最近および今後の本文が共有され、AI は以前の内容も参照できます。機密情報を確認してください。')));
    const approval = node('span','',directWarning());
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
        output.parentElement.hidden = true;
        const copyLink = button(tr('复制分享链接', 'Copy share link', '共有リンクをコピー'), async () => {
          try {
            await copy(result.link, copyLink);
            if (output.isConnected) v.status.textContent = tr('已复制分享链接', 'Share link copied', '共有リンクをコピーしました');
          } catch {
            if (!output.isConnected) return;
            output.value = result.link;
            output.parentElement.hidden = false;
            output.focus(); output.select();
            v.status.textContent = tr('请手动复制选中的分享链接', 'Copy the selected link manually', '選択した共有リンクを手動でコピーしてください');
          }
        }, 'primary');
        copyLink.prepend(glyph('copy'));
        section.append(note(tr('请把链接私发给对方。对方在自己的 my-agents 打开后，你会在这里收到加入申请。',
          'Send privately. Open this single-use link on the guest’s computer running my-agents to reach their own panel.',
          '個別に送信してください。1 回限りのリンクを相手の my-agents が起動中のパソコンで開きます。')),
          group('collab-actions',note(expiry(result.expiresAt)),revokeButton(v,{...host,id:result.id}),copyLink));
        v.invite = {...host,id:result.id,expiresAt:result.expiresAt};
        copyLink.scrollIntoView({block:'nearest'});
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
        tr('将向以下地址提交你的名字。请确认它来自可信私网或 VPN。',
          'Use only a trusted private network or VPN. Connect to this address and share your name?',
          '信頼できるプライベートネットワークまたは VPN のみ。次の接続先に名前を送信しますか？');
      const submit = name => {
        const body = {code,name};
        if (viaRelay) body.relayOrigin = origin;
        post(v, 'join', body, ({id,check}) => {
          if (!id || !validCheck(check)) throw invalid();
          // Open only after the new grant appears in the local directory.
          v.justJoined = id;
          if (v.incoming) {
            v.content.replaceChildren();
            v.status.textContent = tr('申请已提交，正在打开共享对话…','Request sent. Opening shared chat…','申請を送信しました。共有の会話を開いています…');
          }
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
    if (!v.incoming) section.append(node('h3','',tr('通过链接加入','Join by link','リンクで参加')));
    else section.append(note(tr('确认邀请来源后提交申请。对方核对身份后，你就能看到对话。', 'Check the source before applying. The chat opens after the inviter verifies your identity.', '招待元を確認して参加を申請します。招待者が本人確認を済ませると会話が開きます。')));
    const input = field(section,tr('收到的分享链接','Received share link','受け取った共有リンク'),1100,'input',true);
    input.placeholder = tr('粘贴完整分享链接', 'Paste the full share link', '共有リンク全体を貼り付け');
    input.parentElement.append(glyph('link'));
    const name = field(section,tr('你的名字', 'Your name', '名前'),24,'input',!v.incoming);
    name.placeholder = name.ariaLabel;
    const preview = group('collab-confirm');
    function reset() {
      preview.replaceChildren();
      input.parentElement.hidden = join.hidden = false;
      name.parentElement.classList.remove('collab-wide');
    }
    input.oninput = () => { reset(); v.status.textContent = ''; };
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
        v.status.textContent = validCheck(code.replace(/[ -]/g,'').toUpperCase()) ?
          tr('核对码不能用来加入。请粘贴邀请人发来的完整链接。','A check code cannot be used to join. Paste the full invitation link.', '確認コードでは参加できません。招待リンク全体を貼り付けてください。') : badLink();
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
  function paintDirectory(v, {origin,hosted,relay,hosts=[]}) {
    v.content.inert = false;
    if (v.justJoined && guests.some(p=>p.id===v.justJoined)) {
      const id = v.justJoined;
      dismiss();
      openGuest(id);
      return;
    }
    if (v.incoming) return;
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
    syncJoined(v,guests);
    if (!current(v)) return;
    const signature = JSON.stringify([hosted,missing]);
    if (v.signature === signature) return;
    v.signature = signature;
    const {members:list,queue} = v;
    const focused = v.review?.row.contains(document.activeElement) && document.activeElement;
    list.replaceChildren();
    queue.replaceChildren();
    // The link receipt already includes its own revoke action until the guest joins.
    const visible = v.invite ? hosted.filter(m => !sameInvite(v.invite,m)) : hosted;
    for (const m of visible) {
      const needsReview = m.state === 'pending' || m.requests?.some(r=>r.state === 'pending');
      const section = needsReview ? queue : list;
      if (!section.childElementCount) section.append(node('h3','',needsReview ?
        tr('待你确认','Needs your review','要確認') : tr('我分享的会话','Shared by me','自分が共有中')));
      section.append(memberCard(v,m));
    }
    if (missing.length) {
      const labels = missing.join(', ');
      list.append(note(tr(`未能读取分享记录 · ${labels}`,`Sharing history unavailable · ${labels}`,`共有履歴を取得できません · ${labels}`)));
    }
    if (v.review && !v.review.row.isConnected) v.review.close();
    else if (focused) focused.focus({preventScroll:true});
  }
  // Keep only local directory metadata for navigation. Guest text lives exclusively
  // in the currently selected pane, never in the local history, search or draft cache.
  let guests = [], owned = [], librarySignature, reader;
  const sharedLabel = () => tr('共享','Shared','共有');
  const guestTitle = peer => peer.title || tr('等待核对','Awaiting verification','照合待ち');
  function syncLibrary({joined,hosted}) {
    const unique = new Map();
    for (const {sessionId,title} of hosted) {
      if (sessionId && !unique.has(sessionId)) unique.set(sessionId,{sessionId,title});
    }
    owned = [...unique.values()];
    // Directory reads can lag behind a live grant. Preserve its last known label
    // until removed, but always require a fresh read before showing any messages.
    const previous = new Map(guests.map(p=>[p.id,p]));
    guests = joined.map(row=>{
      const seen = previous.get(row.id);
      return seen?.state === 'revoked' || (seen?.state === 'active' && row.state === 'pending') ? seen : row;
    });
    updateLibrary();
    if (reader) {
      const peer = guests.find(p=>p.id===reader.id);
      if (!peer) reader.revoke();
      else reader.connect(peer);
    }
  }
  function updateGuest(id,state,title,role) {
    const row = guests.find(p=>p.id === id);
    if (!row) return;
    row.state = state;
    if (title) row.title = title;
    if (role) row.role = role;
    updateLibrary();
  }
  function updateLibrary() {
    const signature = JSON.stringify([owned,guests,pending]);
    if (signature === librarySignature) return;
    librarySignature = signature;
    directoryChanged();
  }
  function library(keyword,active) {
    const rows = guests.map(peer=>{
      const selected = peer.id === reader?.id;
      const label = peer.state === 'active' ? roleName(peer.role) : stateName(peer.state);
      return {title:guestTitle(peer),label,selected,open:()=>openGuest(peer.id)};
    });
    for (const item of owned) rows.push({
      ownerId:item.sessionId,title:item.title || item.sessionId,label:tr('我分享的','Sent','自分が共有'),selected:item.sessionId === active,
      open:()=>openOwner(item.sessionId),
    });
    const terms = keyword.trim().toLowerCase().split(/\s+/);
    return {pending,filtered:!!keyword.trim(),rows:rows.filter(row=>terms.every(t=>(row.title+' '+row.label).toLowerCase().includes(t))),
      manage:()=>show({target:currentSession(),fromLibrary:true})};
  }
  function syncJoined(v,joined) {
    const signature = JSON.stringify(joined);
    if (v.joinedSignature !== signature) {
      v.joinedSignature = signature;
      v.joined.replaceChildren();
      if (joined.length) v.joined.append(node('h3','',tr('我加入的会话','Joined chats','参加した会話')));
      for (const peer of joined) {
        const open = button(tr('打开对话','Open chat','会話を開く'),()=>{
          dismiss();
          openGuest(peer.id);
        },'collab-toggle');
        const info = group('collab-person',node('h4','',guestTitle(peer)),
          note([peer.state === 'active' ? roleName(peer.role) : stateName(peer.state),peer.origin].filter(Boolean).join(' · ')));
        const card = node('article','collab-member');
        card.append(info,open);
        v.joined.append(card);
      }
    }
  }
  function revokeButton(v, {id,machineId,state}) {
    return button(state === 'pending' ? tr('拒绝加入', 'Decline', '参加を拒否') : tr('撤销', 'Revoke', '取り消す'),
      () => post(v,'revoke',{...onHost(machineId),id}), 'danger');
  }
  function memberCard(v, m) {
    const card = node('article','collab-entry'), actions = group('collab-row');
    const meta = [v.hosts.get(m.machineId)?.label, m.mode === 'relay' && relayName(),roleName(m.role),stateName(m.state),expiry(m.expiresAt)];
    const heading = node('h4');
    if (m.name) heading.append(node('bdi','',m.name),node('span','collab-separator',' / '));
    heading.append(node('bdi','',m.title));
    const person = group('collab-person',heading,note(meta.filter(Boolean).join(' · ')));
    const member = group('collab-member',person);
    card.append(member);
    if (m.state === 'pending' && validCheck(m.check)) {
      const prompt = note(tr('请对照对方私发的核对码。8 位全部一致才同意，授权有效期为 7 天。',
        'Compare the code sent privately by the guest. Approve only if all 8 characters match. Access lasts 7 days.',
        '相手から個別に届いた確認コードと 8 桁すべて一致する場合のみ承認してください。有効期間は 7 日です。'));
      card.append(prompt);
      if (m.role === 'write') card.append(note(directWarning()));
      actions.append(checkLine(m.check));
      actions.append(button(tr('已核对，同意加入', 'Codes match, approve', '照合して参加を承認'), () => post(v,'approve',{...onHost(m.machineId),id:m.id,check:m.check,...(m.role === 'write' ? {directSend:true} : {})}), 'primary'));
    }
    if (m.state === 'pending') {
      actions.classList.add('collab-decision');
      actions.insertBefore(revokeButton(v,m),actions.querySelector('.primary'));
      card.append(actions);
    } else {
      actions.append(revokeButton(v,m));
      member.append(actions);
    }
    if (m.state !== 'active' || m.role !== 'write') return card;
    if (validCheck(m.check)) {
      const direct = m.directSend === true;
      const label = direct ? tr('改为逐条确认','Review each message','個別承認に変更') : tr('允许直发','Allow direct sending','直接送信を許可');
      person.lastChild.append(' · ',direct ? tr('直接发送','Direct','直接送信') : tr('逐条确认','Review required','個別承認'));
      const change = () => post(v,'delivery',{...onHost(m.machineId),id:m.id,check:m.check,directSend:!direct});
      const toggle = button(label, () => {
        if (direct) return change();
        const cancel = button(tr('取消','Cancel','キャンセル'),()=>{details.remove();toggle.hidden=false;toggle.focus();});
        const details = group('collab-request',note(directWarning()),group('collab-row',cancel,
          button(tr('确认开启直发','Enable direct sending','直接送信を有効にする'),change,'primary')));
        toggle.hidden=true;
        member.after(details);
        cancel.focus();
      });
      actions.prepend(toggle);
    }
    for (const request of m.requests || []) {
      if (v.review?.matches(m,request)) {
        card.append(v.review.row);
        continue;
      }
      const preview = node('pre','',request.text);
      const row = group('collab-request',note(requestName(request.state)),preview);
      if (request.state === 'pending' && validCheck(m.check)) {
        preview.className = 'collab-excerpt';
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

  function closeReader() {
    reader?.destroy();
    reader = null;
  }
  function mountReader(id,root,setTitle) {
    closeReader();
    const status = node('div','shared-status');
    const leave = button(tr('离开','Leave','退出'),()=>write('leave',{id}),'shared-leave');
    const access = button('',null,'shared-access');
    const mode = node('span','shared-mode'), explanation = note(''), until = note('');
    const permissions = group('shared-permissions',explanation,until);
    permissions.popover = 'auto';
    access.append(glyph('collaboration'),mode,glyph('chevron'));
    access.popoverTargetElement = permissions;
    permissions.onbeforetoggle = event => {
      if (event.newState !== 'open') return;
      const rect = anchorPanelMenu(permissions,access);
      permissions.style.setProperty('--shared-anchor',rect.right+'px');
      permissions.style.top = rect.bottom+6+'px';
    };
    const scroll = group('chat-messages shared-scroll');
    const shell = group('chat-shell shared-chat',scroll,status);
    function removeAccess() {
      access.remove();
      permissions.remove();
    }
    function showAccess(role,expiresAt) {
      mode.textContent = roleName(role);
      access.title = access.ariaLabel = sharedLabel()+' · '+mode.textContent;
      explanation.textContent = chat.directSend ?
        tr('消息直接交给原会话的 AI，无需逐条确认。','Messages go straight to the original AI without review.','メッセージは承認なしで元の AI に直接届きます。') : role === 'write' ?
        tr('你可以提交消息，分享人逐条确认后交给 AI。','The owner reviews each message before sending it to AI.','メッセージは共有者の承認後に AI に届きます。') :
        tr('你可以阅读最近及后续对话，无法发言。','You can read recent and new messages, but cannot post.','最近と今後の会話を閲覧できます。発言はできません。');
      until.textContent = expiry(expiresAt);
      if (!access.isConnected) {
        leave.textContent = tr('离开共享','Leave shared chat','共有から退出');
        permissions.append(leave);
        toolbar.replaceChildren(access,permissions);
      }
    }
    status.role = 'status';
    scroll.tabIndex = 0;
    scroll.ariaLabel = sharedLabel();
    leave.disabled = true;
    root.replaceChildren(shell);
    scroll.append(note(tr('正在读取…','Loading…','読み込み中…')));
    const chat = reader = {id,stop,connect,revoke,localize,
      destroy() { stop(); removeAccess(); shell.remove(); },
      directoryError(message) { if (!peer) fail(message); },
    };
    const current = () => reader === chat && shell.isConnected;
    let peer, read, tick, writing, signature, composer, sent, follow = true;
    scroll.onscroll = () => { follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 48; };
    function stop() {
      clearTimeout(tick);
      read?.abort();
      read = null;
    }
    function clear() {
      signature = null;
      composer?.remove();
      composer = null;
      removeAccess();
      scroll.replaceChildren();
    }
    function revoke() {
      if (!current() || chat.state === 'revoked') return;
      stop();
      clear();
      status.textContent = '';
      chat.state = 'revoked';
      unavailableReader(stateName('revoked'));
      updateGuest(id,'revoked');
    }
    function unavailableReader(message) {
      leave.textContent = tr('离开','Leave','退出');
      const panel = group('shared-wait',group('shared-symbol',glyph('link')),node('h2','',message));
      if (peer) panel.append(leave);
      scroll.replaceChildren(panel);
    }
    function fail(message) {
      if (!current() || chat.state === 'revoked') return;
      clear();
      unavailableReader(message);
    }
    function connect(row) {
      if (!current() || chat.state === 'revoked') return;
      peer = row;
      leave.disabled = !!writing;
      if (!chat.state) {
        setTitle(guestTitle(row));
        if (row.state === 'pending') paint(row);
        poll();
      }
    }
    async function poll() {
      if (!current() || read || !peer || writing || offline || document.hidden || chat.state === 'revoked') return;
      clearTimeout(tick);
      const controller = read = new AbortController();
      const timeout = setTimeout(()=>controller.abort(),12000);
      try {
        const data = await api('GET','collaboration/read?id='+encodeURIComponent(id),null,{signal:controller.signal});
        if (!current() || read !== controller) return;
        if (controller.signal.aborted || !data || data.error || (data.id && data.id !== id)) throw invalid();
        paint(data);
      } catch (error) {
        if (read === controller) fail(controller.signal.aborted ?
          tr('连接超时','Connection timed out','接続がタイムアウトしました') : error.message);
      } finally {
        clearTimeout(timeout);
        if (read === controller) {
          read = null;
          if (current() && !document.hidden && !offline && chat.state !== 'revoked') tick = setTimeout(poll,2000);
        }
      }
    }
    chat.resume = poll;
    chat.offline = () => { stop(); fail(tr('连接已断开','Offline','接続が切れました')); };
    async function write(action,body) {
      if (!current() || writing || offline || (action==='send' && !composer)) return;
      stop();
      writing = true;
      leave.disabled = true;
      const submit = composer?.querySelector('button');
      if (submit) submit.disabled = true;
      status.textContent = tr('处理中…','Working…','処理中…');
      try {
        const result = await submitAction(action,body);
        if (!current()) return;
        if (action === 'leave') {
          guests = guests.filter(p=>p.id!==id);
          leaveGuest();
          if (result.notified === false) notify(tr('已在本机离开，未能通知主人。','Left locally. The owner could not be notified.','ローカルで退出しました。オーナーには通知できませんでした。'));
          refresh();
          return;
        }
        if (chat.state === 'revoked') return;
        sent = body.messageId;
        status.textContent = requestName(result.state || (chat.directSend ? 'sending' : 'pending'));
      } catch (error) {
        if (current() && (action==='leave' || chat.state!=='revoked')) status.textContent = writeError(action,error);
      } finally {
        writing = false;
        leave.disabled = false;
        if (submit) submit.disabled = false;
        if (current()) poll();
      }
    }
    function localize() {
      scroll.ariaLabel = sharedLabel();
      leave.textContent = tr('离开共享','Leave shared chat','共有から退出');
      if (composer) localizeEditor(composer);
      setTitle(chat.title || sharedLabel());
      if (chat.state === 'revoked') unavailableReader(stateName('revoked'));
      else if (signature) paint(JSON.parse(signature),true);
    }
    function localizeEditor(box) {
      const input = box.querySelector('textarea');
      input.ariaLabel = tr('协作消息','Guest message','共同作業のメッセージ');
      input.placeholder = chat.directSend ? tr('直接发送给 AI','Message AI directly','AI に直接送信') : tr('写下消息，分享人确认后交给 AI','The owner reviews each message before forwarding it to AI','オーナーの承認後に AI へ送信します');
      box.querySelector('button').textContent = chat.directSend ? tr('发送','Send','送信') : tr('提交给主人','Submit for review','確認を依頼');
    }
    function compose() {
      const box = node('section','collab-compose');
      const input = field(box,'',4000,'textarea',true);
      input.rows = 1;
      input.oninput = () => {
        input.style.height = 'auto';
        input.style.height = input.scrollHeight+'px';
      };
      const submit = () => {
        const text = input.value.trim();
        if (!text || writing || offline || !current() || !input.isConnected) return;
        input.value = '';
        input.style.height = '';
        write('send',{id,text,messageId:newId()});
        input.focus({preventScroll:true});
      };
      input.onkeydown = e => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing && !e.repeat) { e.preventDefault(); submit(); }
      };
      box.append(button('',submit,'primary'));
      localizeEditor(box);
      shell.append(box);
      return box;
    }
    function paint(data,force = false) {
      const {state,role,messages,requests} = data;
      if (state === 'revoked') return revoke();
      if (state !== 'pending' && (state !== 'active' || !['view','write'].includes(role) ||
          !Array.isArray(messages) || !Array.isArray(requests))) throw invalid();
      const next = JSON.stringify(data);
      if (!force && signature === next) return;
      chat.state = state;
      chat.title = data.title || guestTitle(peer);
      setTitle(chat.title);
      updateGuest(id,state,data.title,role);
      if (state === 'pending') {
        const check = data.check || peer.check;
        if (!validCheck(check)) throw invalid();
        const previous = scroll.querySelector('.shared-wait .collab-check strong');
        if (!force && previous?.textContent === check) {
          checkDeadline(scroll.querySelector('time'),data.expiresAt);
          signature = next;
          return;
        }
        clear();
        leave.textContent = tr('取消申请','Cancel request','申請を取り消す');
        scroll.append(waiting(check,leave,data.expiresAt));
      } else {
        chat.directSend = role === 'write' && data.directSend === true;
        showAccess(role,data.expiresAt);
        if (sent && requests.some(r=>r.id===sent)) { sent = null; status.textContent = ''; }
        const thread = group('chat-transcript collab-thread');
        for (const message of messages) {
          if (!['user','assistant'].includes(message.role) || typeof message.text !== 'string') continue;
          const body = node('div','chat-message-body');
          if (message.role === 'assistant') body.innerHTML = renderShared(message.text);
          else body.textContent = message.text;
          const label = message.role === 'user' ? tr('用户','User','ユーザー') : 'AI';
          thread.append(group('chat-message collab-message '+message.role,node('div','chat-message-label',label),body));
        }
        if (data.busy) thread.append(node('span','shared-busy',tr('AI 正在运行','AI is working','AI が実行中')));
        if (!messages.length && !data.busy) thread.append(note(tr('暂无对话正文','No conversation text yet','会話はまだありません')));
        const visible = chat.directSend ? requests.filter(r=>r.state !== 'accepted') : requests;
        if (visible.length) thread.append(node('h3','',tr('我提交的消息','My submissions','自分の送信内容')));
        for (const request of visible) thread.append(group('collab-request',note(requestName(request.state)),node('div','shared-text',request.text)));
        const atEnd = !signature || follow;
        scroll.replaceChildren(thread);
        if (role === 'write') {
          if (!composer) composer = compose();
          else localizeEditor(composer);
        }
        else { composer?.remove(); composer = null; }
        if (atEnd) requestAnimationFrame(()=>{ if(current() && thread.isConnected) scroll.scrollTop=scroll.scrollHeight; });
      }
      signature = next;
    }
    const row = guests.find(p=>p.id===id);
    if (row) connect(row);
    if (offline) chat.offline();
    else if (!row) refresh();
  }
  dialog.onkeydown = event => event.stopPropagation();
  function dismiss() {
    // Directory updates can replace the original trigger while the dialog is open.
    const restore = view?.fromLibrary;
    dialog.close();
    if (restore) document.querySelector('#list [data-group-key="shared"] .library-group-edit')?.focus({preventScroll:true});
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
    reader?.resume();
    refresh();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { reader?.resume(); return refresh(); }
    cancelRead();
    reader?.stop();
  });
  window.addEventListener('pagehide', () => { dialog.close(); clearView(); closeReader(); });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    if (history.state?.sharedChat) openGuest(history.state.sharedChat,true);
    refresh();
  });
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
  return { open:target => show({target}), library, selected:()=>reader?.id, localize:()=>reader?.localize(), mountReader, closeReader };
}
