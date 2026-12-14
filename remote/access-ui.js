// Owner-facing pairing and grant management. The issuing view holds the one-time command until it closes.
window.openAgentAccess = async function ({ api, rt, machineId = 'auto', focusGrantId, onClose, container, signal }) {
  const existing = document.querySelector('.agent-access-dialog[open]');
  if (existing) { existing.focus(); return; }

  const allProjects = rt('所有项目', 'All projects', 'すべてのプロジェクト');
  const roles = {
    read: [rt('只读查看', 'Read only', '閲覧専用'), rt('可搜索对话、查看产物与进度。', 'Search conversations and view artifacts and progress.', '会話を検索し、成果物と進捗を確認できます。')],
    project: [rt('项目协作', 'Project access', 'プロジェクトでの共同作業'), rt('在授权项目中查看对话、派发任务和续聊。', 'Read conversations, run tasks and continue sessions in authorized projects.', '許可されたプロジェクトで会話の閲覧・継続、タスクの実行ができます。')],
    manage: [rt('面板管理', 'Manage panel', 'パネル管理'), rt('可跨项目执行任务，并管理机器、账号和聊天软件连接。', 'Run tasks across projects and manage machines, accounts and chat connections.', '複数のプロジェクトでタスクを実行し、マシン、アカウント、チャット接続を管理できます。')],
  };
  const install = 'npm install -g --ignore-scripts @13days/my-agents && my-agents skill install both';
  const dialog = document.createElement(container ? 'section' : 'dialog');
  dialog.className = container ? 'agent-access-page' : 'session-dialog agent-access-dialog';
  const isOpen = () => container ? dialog.isConnected && !signal.aborted : dialog.open;
  dialog.setAttribute('aria-labelledby', 'agent-access-title');
  dialog.innerHTML = `<header class="agent-access-head"><span class="agent-access-symbol">${icon('agents')}</span>
    <h3 id="agent-access-title">${esc(rt('外部 Agent', 'External agents', '外部 Agent'))}</h3>
    ${container ? '' : `<button type="button" class="btn agent-access-close" data-close aria-label="${esc(rt('关闭', 'Close', '閉じる'))}">×</button>`}</header>
    <div class="agent-switch" role="group" aria-label="${esc(rt('授权管理', 'Access management', '認可管理'))}">
      <button type="button" data-view="list" disabled>${esc(rt('授权列表', 'Authorizations', '認可一覧'))} <span data-count></span></button>
      <button type="button" data-view="new" disabled>${esc(rt('新增连接', 'New connection', '接続を追加'))}</button>
    </div>
    <p data-notice role="status"></p>
    <div data-pane="list" hidden><div class="agent-grants-list" data-grants></div></div>
    <div data-pane="new" hidden>
      <form class="agent-access-form"><fieldset data-fields>
        <div class="agent-fields"><label>${esc(rt('Agent 名称','Agent name', 'Agent 名'))}<input class="agent-input" type="text" name="name" placeholder="${esc(rt('例如：代码审查助手','e.g. Code reviewer', '例：コードレビューアシスタント'))}" maxlength="80" required autocomplete="off"></label>
          <label data-target-field hidden>${esc(rt('接入电脑','Receiving computer', '接続先マシン'))}<select name="target"></select></label></div>
        <fieldset class="agent-permissions"><legend>${esc(rt('访问权限','Permissions', 'アクセス権'))}</legend>
          <div class="agent-permission-options">${Object.entries(roles).map(([role, [name]]) => `<label><input type="radio" name="role" value="${role}"><span>${esc(name)}</span></label>`).join('')}</div>
          <p data-role-help></p></fieldset>
        <label data-project-wrap hidden>${esc(rt('授权项目','Authorized project', '認可するプロジェクト'))}<select name="project"></select></label>
        <details class="agent-advanced"><summary>${esc(rt('高级限制（有效期与范围，可选）', 'Advanced limits (expiry & scope, optional)', '詳細な制限（有効期限と範囲、任意）'))}</summary>
          <div class="agent-advanced-fields">
            <div class="agent-fields">
              <label>${esc(rt('凭证有效期', 'Token expiry', '認証情報の有効期間'))}<select name="ttl">
                <option value="">${esc(rt('永久有效（手动撤销）', 'No expiry', '無期限（手動で取り消し）'))}</option>
                <option value="86400">${esc(rt('24 小时', '24 hours', '24 時間'))}</option>
                <option value="604800">${esc(rt('7 天', '7 days', '7 日間'))}</option>
                <option value="2592000">${esc(rt('30 天', '30 days', '30 日間'))}</option>
              </select></label>
              <label>${esc(rt('最大并发任务数', 'Max concurrent jobs', '同時実行タスクの上限'))}<input class="agent-input" name="maxJobs" type="number" min="1" max="20" placeholder="${esc(rt('不限', 'Unlimited', '無制限'))}"></label>
            </div>
            <fieldset data-adv-machines hidden><legend>${esc(rt('限定执行电脑（不勾表示不限）', 'Allowed machines (empty = all)', '実行マシンを限定（未選択で制限なし）'))}</legend><div class="agent-checks" data-adv-machine-boxes></div></fieldset>
            <fieldset data-adv-engines hidden><legend>${esc(rt('限定可用引擎（不勾表示不限）', 'Allowed engines (empty = all)', '利用可能なエンジンを限定（未選択で制限なし）'))}</legend><div class="agent-checks" data-adv-engine-boxes></div></fieldset>
            <div class="agent-checks">
              <label><input type="checkbox" name="canReadTranscript" checked><span>${esc(rt('允许读历史对话', 'Read transcripts', '過去の会話の読み取りを許可'))}</span></label>
              <label><input type="checkbox" name="canReadToolOutput" checked><span>${esc(rt('允许读工具输出', 'Read tool outputs', 'ツール出力の読み取りを許可'))}</span></label>
              <label><input type="checkbox" name="canSendIM" checked><span>${esc(rt('允许发 IM 消息', 'Send IM', 'IM メッセージの送信を許可'))}</span></label>
            </div>
          </div>
        </details>
        <footer><button type="submit" class="btn primary" data-issue>${esc(rt('生成配对命令','Create pairing command', 'ペアリングコマンドを生成'))}</button></footer>
      </fieldset></form>
      <section class="agent-pair-result" data-issued hidden><strong data-issued-name></strong><p data-issued-help></p>
        <code tabindex="0" data-command></code><div class="agent-result-actions"><button class="btn primary" data-copy="pair">${esc(rt('复制配对命令','Copy pairing command', 'ペアリングコマンドをコピー'))}</button><button class="btn" data-another>${esc(rt('继续新增','Add another', '続けて追加'))}</button></div>
      </section>
      <div class="agent-install"><span>${esc(rt('首次在外部 Agent 安装 CLI 和 skill','Install the CLI and skill on a new client', '外部 Agent に CLI と skill を初めてインストール'))}</span><button class="btn" data-copy="install">${esc(rt('复制安装命令','Copy install command', 'インストールコマンドをコピー'))}</button><code data-install-code tabindex="0" hidden></code></div>
    </div>
    <button type="button" class="btn" data-retry hidden>${esc(rt('重试','Retry', '再試行'))}</button>`;
  const get = key => dialog.querySelector(key);
  const form = get('form'), fields = form.elements, list = get('[data-grants]');
  const projects = new Map(), machines = new Map();
  let grants = [], issued = null, view = null, changed = false, revoking = '', confirming = '';
  let timer, revision = 0, listKey = '', loading = true;
  const abort = new AbortController();
  function notice(message = '', error = false) {
    get('[data-notice]').textContent = message;
    get('[data-notice]').classList.toggle('is-error', error);
  }
  function selectView(next) {
    view = next;
    for (const button of dialog.querySelectorAll('[data-view]')) button.setAttribute('aria-pressed', String(button.dataset.view === view));
    for (const pane of dialog.querySelectorAll('[data-pane]')) pane.hidden = pane.dataset.pane !== view;
  }
  function showIssued(row) {
    issued = row;
    form.hidden = !!row;
    get('[data-issued]').hidden = !row;
    get('[data-view="new"]').textContent = row ? rt('配对命令','Pairing command', 'ペアリングコマンド') : rt('新增连接','New connection', '接続を追加');
    get('[data-command]').textContent = row?.command || '';
    get('[data-issued-name]').textContent = row ? rt(`等待「${row.name}」配对`, `Waiting for ${row.name} to pair`, `「${row.name}」のペアリング待ち`) : '';
    get('[data-issued-help]').textContent = row ? rt(`在外部 Agent 的终端执行，可接入「${row.target}」。命令 10 分钟内有效，可使用一次。`, `Run this on the client to connect to ${row.target}. The command works once within ten minutes.`, `外部 Agent の端末で実行すると「${row.target}」に接続できます。コマンドは 10 分以内に一度だけ使用できます。`) : '';
  }
  function paintRole() {
    const role = fields.role.value;
    get('[data-role-help]').textContent = role === 'project' && !fields.project.value
      ? rt('可在所有已配置项目中查看对话、派发任务和续聊，也包括以后添加的项目。', 'Read conversations, run tasks and continue sessions in all configured projects, including projects added later.', '今後追加するものを含め、設定済みの全プロジェクトで会話の閲覧・継続とタスクの実行ができます。')
      : roles[role][1];
    get('[data-project-wrap]').hidden = role !== 'project';
  }
  function paintList() {
    get('[data-count]').textContent = String(grants.length);
    const key = JSON.stringify([grants, confirming, revoking]);
    if (key === listKey) return;
    listKey = key;
    list.innerHTML = grants.length ? grants.map(row => {
      const locations = (row.machineIds || []).map(id => machines.get(id) || id).join('、');
      const limits = [
        row.tokenExpiresAt ? rt('有效至 ', 'Expires ', '有効期限：') + new Date(row.tokenExpiresAt).toLocaleDateString() : '',
        row.allowedMachines?.length ? rt('限电脑:', 'Machines:', 'マシンの制限：') + row.allowedMachines.map(id => machines.get(id) || id).join('/') : '',
        row.allowedEngines?.length ? rt('限引擎:', 'Engines:', 'エンジンの制限：') + row.allowedEngines.join('/') : '',
        row.maxConcurrentJobs ? rt(`并发≤${row.maxConcurrentJobs}`, `Max ${row.maxConcurrentJobs} jobs`, `同時実行 ≤ ${row.maxConcurrentJobs}`) : '',
        row.canReadToolOutput === false ? rt('隐藏工具输出', 'No tool output', 'ツール出力を非表示') : '',
      ].filter(Boolean);
      const all = row.role === 'projects';
      const meta = [roles[all ? 'project' : row.role]?.[0], all ? allProjects : projects.get(row.workspaceId) || row.workspaceId, locations ? rt('曾接入 ','Previously used ', '過去の接続先：') + locations : (row.pairedAt ? rt('接入电脑待确认', 'Receiving computer unconfirmed', '接続マシンを確認中') : ''), ...limits].filter(Boolean).join(' · ');
      return `<div class="agent-grant-row" data-grant="${esc(row.id)}" tabindex="-1">
        <div class="agent-grant-info"><strong>${esc(row.name)}</strong><small>${esc(meta)}</small></div>
        <span class="agent-grant-state ${row.pairedAt ? 'is-paired' : ''}">${esc(row.pairedAt ? rt('已接入','Paired', '接続済み') : rt('待配对','Pending', 'ペアリング待ち'))}</span>
        ${confirming === row.id ? `<div class="agent-revoke-actions"><button class="btn" data-cancel-revoke ${revoking ? 'disabled' : ''}>${esc(rt('取消','Cancel', 'キャンセル'))}</button><button class="btn danger" data-confirm-revoke ${revoking ? 'disabled' : ''}>${esc(rt('确认撤销','Confirm revoke', '取り消しを確定'))}</button></div>` : `<button class="agent-revoke" data-revoke>${esc(rt('撤销','Revoke', '取り消す'))}</button>`}</div>`;
    }).join('') : `<p class="agent-empty">${esc(rt('还没有授权记录。','No authorizations yet.', '認可記録はまだありません。'))}</p>`;
  }
  async function refresh() {
    clearTimeout(timer);
    const turn = ++revision;
    try {
      const data = await api('GET', 'agent-access?machineId=local&fresh=1', null, { signal: abort.signal });
      if (turn !== revision || !isOpen()) return;
      if (view && JSON.stringify(grants) !== JSON.stringify(data.grants)) changed = true;
      grants = data.grants;
      if (!get('[data-retry]').hidden) notice();
      if (issued) {
        const row = grants.find(g => g.id === issued.id);
        if (!row || row.pairedAt || issued.expiresAt <= Date.now()) {
          const name = issued.name;
          showIssued(null);
          changed = true;
          selectView('list');
          notice(row?.pairedAt ? rt(`「${name}」已接入。`, `${name} is now paired.`, `「${name}」を接続しました。`) : rt('配对命令已失效，可重新生成。','The pairing command has expired or was revoked.', 'ペアリングコマンドが失効しました。再生成できます。'));
        }
      }
      if (!view) selectView(grants.length ? 'list' : 'new');
      get('[data-retry]').hidden = true;
      paintList();
    } catch (error) {
      if (turn !== revision || abort.signal.aborted) return;
      notice(error.message, true); get('[data-retry]').hidden = false;
    } finally {
      if (turn === revision && isOpen() && (issued || grants.some(g => !g.pairedAt))) timer = setTimeout(refresh, 2000);
    }
  }
  dialog.querySelectorAll('[data-view]').forEach(button => button.onclick = () => {
    if (loading) return;
    selectView(button.dataset.view); confirming = ''; paintList();
    if (get('[data-retry]').hidden) notice();
    if (view === 'new' && !issued) fields.name.focus();
  });
  dialog.querySelectorAll('[name=role]').forEach(radio => radio.onchange = paintRole);
  fields.project.onchange = paintRole;
  list.onclick = async e => {
    const row = e.target.closest('[data-grant]'); if (!row || revoking) return;
    if (e.target.closest('[data-revoke]')) { confirming = row.dataset.grant; paintList(); list.querySelector('[data-confirm-revoke]').focus(); return; }
    if (e.target.closest('[data-cancel-revoke]')) { confirming = ''; paintList(); list.querySelector(`[data-grant="${CSS.escape(row.dataset.grant)}"] [data-revoke]`)?.focus(); return; }
    if (!e.target.closest('[data-confirm-revoke]')) return;
    revoking = row.dataset.grant; ++revision; clearTimeout(timer); paintList();
    try {
      await api('DELETE', 'agent-access/' + encodeURIComponent(revoking)); changed = true;
      if (issued?.id === revoking) showIssued(null);
      if (!isOpen()) { onClose?.(); return; }
      notice(rt('授权已撤销。','Authorization revoked.', '認可を取り消しました。'));
      grants = grants.filter(g => g.id !== revoking);
    } catch (error) { if (isOpen()) notice(error.message, true); }
    finally { confirming = revoking = ''; if (isOpen()) { paintList(); await refresh(); } }
  };

  get('[data-another]').onclick = () => { showIssued(null); notice(); fields.name.focus(); };
  for (const button of dialog.querySelectorAll('[data-copy]')) button.onclick = async () => {
    const pair = button.dataset.copy === 'pair';
    const code = get(pair ? '[data-command]' : '[data-install-code]');
    if (pair && issued && issued.expiresAt <= Date.now()) {
      showIssued(null);
      notice(rt('配对命令已过期，请重新生成。','The pairing command expired. Create a new one.', 'ペアリングコマンドの期限が切れました。再生成してください。'));
      fields.name.focus();
      return;
    }
    const value = pair ? issued?.command : install;
    if (!value) return;
    try {
      await copyText(value, button);
      notice(pair ? rt('已复制配对命令。','Pairing command copied.', 'ペアリングコマンドをコピーしました。') : rt('已复制安装命令。','Install command copied.', 'インストールコマンドをコピーしました。'));
    } catch {
      code.hidden = false; code.textContent = value; code.focus();
      const range = document.createRange(); range.selectNodeContents(code);
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      notice(rt('已选中命令，可手动复制。','Command selected for manual copying.', 'コマンドを選択しました。手動でコピーできます。'));
    }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    if (get('[data-fields]').disabled || !form.reportValidity()) return;
    const name = fields.name.value.trim();
    if (!name) {
      notice(rt('请填写 Agent 名称。','Enter an agent name.', 'Agent 名を入力してください。'), true);
      fields.name.focus();
      return;
    }
    const role = fields.role.value, target = fields.target.value || 'auto';
    get('[data-fields]').disabled = true;
    get('[data-issue]').textContent = rt('正在生成…', 'Creating…', '生成中…');
    notice();
    try {
      const info = await api('GET','agent-access?machineId=' + encodeURIComponent(target), null, { signal: abort.signal });
      if (!isOpen()) return;
      if (info.unavailable || (target !== 'auto' && !info.lanOrigin)) throw Error(rt('接入电脑暂时离线，请重新选择或稍后重试。','The selected computer is unavailable. Choose another or retry.', '接続マシンがオフラインです。別のマシンを選ぶか、後で再試行してください。'));
      const url = new URL(info.lanOrigin || location.origin);
      if (!['https:', 'http:'].includes(url.protocol)) throw Error(rt('面板地址无效。','Invalid panel address.', '無効なパネルアドレスです。'));
      const address = url.origin.replace(/'/g, "'\\''");
      const workspaceId = role === 'project' && fields.project.value;
      const payload = { name, role: role === 'project' && !workspaceId ? 'projects' : role };
      if (workspaceId) payload.workspaceId = workspaceId;
      if (fields.ttl?.value) payload.tokenTtlSeconds = Number(fields.ttl.value);
      if (fields.maxJobs?.value) payload.maxConcurrentJobs = Number(fields.maxJobs.value);
      const checkedMachines = [...dialog.querySelectorAll('[data-adv-machine]:checked')].map(el => el.value);
      if (checkedMachines.length) payload.allowedMachines = checkedMachines;
      const checkedEngines = [...dialog.querySelectorAll('[data-adv-engine]:checked')].map(el => el.value);
      if (checkedEngines.length) payload.allowedEngines = checkedEngines;
      if (fields.canReadTranscript && !fields.canReadTranscript.checked) payload.canReadTranscript = false;
      if (fields.canReadToolOutput && !fields.canReadToolOutput.checked) payload.canReadToolOutput = false;
      if (fields.canSendIM && !fields.canSendIM.checked) payload.canSendIM = false;
      const row = await api('POST','agent-access/pair', payload);
      changed = true;
      if (!isOpen()) { onClose?.(); return; }
      showIssued({ id:row.id, name, expiresAt:row.expiresAt, target:machines.get(info.machineId) || url.host,
        command:`printf '%s\\n' '${row.code}' | my-agents remote connect '${address}' --code-stdin` });
      form.reset();
      paintRole();
      if (view === 'new') get('[data-copy="pair"]').focus();
      if (info.loopback) notice(rt('面板仅监听本机，跨设备连接需使用 SSH 隧道。','This panel listens on loopback. Use an SSH tunnel from another device.', 'パネルはローカル接続のみ許可しています。別の端末から接続するには SSH トンネルを使用してください。'));
      await refresh();
    } catch (error) { if (isOpen()) notice(error.message,true); }
    finally {
      get('[data-fields]').disabled = false;
      get('[data-issue]').textContent = rt('生成配对命令','Create pairing command', 'ペアリングコマンドを生成');
    }
  };

  function dispose() {
    ++revision; abort.abort(); clearTimeout(timer); dialog.remove();
    if (changed) onClose?.();
  }
  if (container) {
    if (signal.aborted) return;
    signal.addEventListener('abort', dispose, {once:true});
    container.append(dialog);
  } else {
    get('[data-close]').onclick = () => dialog.close();
    dialog.onclick = e => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
    };
    dialog.addEventListener('close', dispose, {once:true});
    document.body.append(dialog); dialog.showModal();
  }
  async function load() {
    get('[data-retry]').hidden = true; notice(rt('正在读取授权…','Loading authorizations…', '認可を読み込み中…'));
    try {
      const getData = path => api('GET', path, null, { signal:abort.signal });
      const [ws, cluster, eng] = await Promise.all([getData('workspaces'), getData('cluster').catch(() => ({})), getData('engines').catch(() => ({}))]);
      if (!isOpen()) return;
      for (const m of cluster.members || []) machines.set(m.id, m.label || m.id);
      for (const m of ws.machines || []) machines.set(m.id, m.label || m.id);
      for (const p of ws.config?.projects || []) projects.set(p.id,p.name);
      const advMachines = [...machines.entries()];
      if (advMachines.length) {
        get('[data-adv-machines]').hidden = false;
        get('[data-adv-machine-boxes]').innerHTML = advMachines.map(([id, label]) => `<label><input type="checkbox" data-adv-machine value="${esc(id)}"><span>${esc(label)}</span></label>`).join('');
      }
      const advEngines = (eng.engines || []);
      if (advEngines.length) {
        get('[data-adv-engines]').hidden = false;
        get('[data-adv-engine-boxes]').innerHTML = advEngines.map(e => `<label><input type="checkbox" data-adv-engine value="${esc(e.id)}"><span>${esc(e.label || e.id)}</span></label>`).join('');
      }
      const targets = (cluster.members || []).filter(m => !m.witness);
      const receiver = machines.get(cluster.leader);
      const autoTarget = receiver ? rt(`跟随接收电脑（${receiver}）`, `Follow receiver (${receiver})`, `受信マシンに従う（${receiver}）`) : rt('跟随聊天接收电脑','Follow chat receiver', 'チャットの受信マシンに従う');
      fields.target.replaceChildren(new Option(autoTarget, 'auto'));
      for (const m of targets) {
        const offline = !m.online && m.id !== cluster.nodeId;
        const opt = new Option((m.label || m.id) + (offline ? rt(' · 离线', ' · Offline', ' · オフライン') : ''), m.id);
        opt.disabled = offline;
        fields.target.add(opt);
      }
      const preferred = typeof machineId === 'function' ? machineId() : machineId;
      const preferredTarget = Array.from(fields.target.options).find(opt => opt.value === preferred && !opt.disabled);
      if (preferredTarget) preferredTarget.defaultSelected = true;
      get('[data-target-field]').hidden = targets.length < 2;
      fields.project.replaceChildren(new Option(allProjects, '', true, true), ...Array.from(projects, ([id,name]) => new Option(name,id)));
      form.querySelector('[name="role"][value="project"]').defaultChecked = true;
      fields.role.value = 'project';
      paintRole(); loading = false; notice(); await refresh();
      if (!isOpen()) return;
      for (const button of dialog.querySelectorAll('[data-view]')) button.disabled = false;
      if (focusGrantId) list.querySelector(`[data-grant="${CSS.escape(focusGrantId)}"]`)?.focus();
    } catch (error) { if (isOpen()) { notice(error.message,true); get('[data-retry]').hidden = false; } }
  }
  get('[data-retry]').onclick = () => loading ? load() : refresh();
  await load();
};
