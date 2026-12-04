// Owner-facing pairing and grant management. Only the issuing dialog holds the one-time command.
window.openAgentAccess = async function ({ api, rt, machineId = 'auto', focusGrantId, onClose }) {
  const existing = document.querySelector('.agent-access-dialog[open]');
  if (existing) { existing.focus(); return; }

  const roles = {
    read: [rt('只读查看', 'Read only'), rt('可搜索对话、查看产物与进度。', 'Search conversations and view artifacts and progress.')],
    project: [rt('单项目协作', 'One project'), rt('只在所选项目中读对话、发任务和取回结果。', 'Read conversations, run tasks and retrieve results within the selected project.')],
    manage: [rt('面板管理', 'Manage panel'), rt('可跨项目执行任务，并管理机器、账号和聊天软件连接。', 'Run tasks across projects and manage machines, accounts and chat connections.')],
  };
  const install = 'npm install -g --ignore-scripts @13days/my-agents && my-agents skill install both';
  const dialog = document.createElement('dialog');
  dialog.className = 'session-dialog agent-access-dialog';
  dialog.setAttribute('aria-labelledby', 'agent-access-title');
  dialog.innerHTML = `<header class="agent-access-head"><span class="agent-access-symbol">${icon('agents')}</span>
    <h3 id="agent-access-title">${esc(rt('外部 Agent', 'External agents'))}</h3>
    <button type="button" class="btn agent-access-close" data-close aria-label="${esc(rt('关闭', 'Close'))}">×</button></header>
    <div class="agent-switch" role="group" aria-label="${esc(rt('授权管理', 'Access management'))}">
      <button type="button" data-view="list" disabled>${esc(rt('授权列表', 'Authorizations'))} <span data-count></span></button>
      <button type="button" data-view="new" disabled>${esc(rt('新增连接', 'New connection'))}</button>
    </div>
    <p data-notice role="status"></p>
    <div data-pane="list" hidden><div class="agent-grants-list" data-grants></div></div>
    <div data-pane="new" hidden>
      <form class="agent-access-form"><fieldset data-fields>
        <div class="agent-fields"><label>${esc(rt('Agent 名称','Agent name'))}<input name="name" placeholder="${esc(rt('例如：代码审查助手','e.g. Code reviewer'))}" maxlength="80" required autocomplete="off"></label>
          <label data-target-field hidden>${esc(rt('接入电脑','Receiving computer'))}<select name="target"></select></label></div>
        <fieldset class="agent-permissions"><legend>${esc(rt('访问权限','Permissions'))}</legend>
          <div class="agent-permission-options">${Object.entries(roles).map(([role, [name]]) => `<label><input type="radio" name="role" value="${role}"><span>${esc(name)}</span></label>`).join('')}</div>
          <p data-role-help></p></fieldset>
        <label data-project-wrap hidden>${esc(rt('授权项目','Authorized project'))}<select name="project"></select></label>
        <details class="agent-advanced" style="margin-top:8px"><summary style="cursor:pointer;font-size:13px">${esc(rt('高级限制（有效期与范围，可选）', 'Advanced limits (expiry & scope, optional)'))}</summary>
          <div style="display:grid;gap:8px;padding-top:8px">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
              <label>${esc(rt('凭证有效期', 'Token expiry'))}<select name="ttl">
                <option value="">${esc(rt('永久有效（手动撤销）', 'No expiry'))}</option>
                <option value="86400">${esc(rt('24 小时', '24 hours'))}</option>
                <option value="604800">${esc(rt('7 天', '7 days'))}</option>
                <option value="2592000">${esc(rt('30 天', '30 days'))}</option>
              </select></label>
              <label>${esc(rt('最大并发任务数', 'Max concurrent jobs'))}<input name="maxJobs" type="number" min="1" max="20" placeholder="${esc(rt('不限', 'Unlimited'))}"></label>
            </div>
            <div data-adv-machines hidden><small>${esc(rt('限定执行电脑（不勾表示不限）', 'Allowed machines (empty = all)'))}</small><div data-adv-machine-boxes style="display:flex;gap:10px;flex-wrap:wrap;margin-top:4px"></div></div>
            <div data-adv-engines hidden><small>${esc(rt('限定可用引擎（不勾表示不限）', 'Allowed engines (empty = all)'))}</small><div data-adv-engine-boxes style="display:flex;gap:10px;flex-wrap:wrap;margin-top:4px"></div></div>
            <div style="display:flex;gap:12px;flex-wrap:wrap;font-size:12px">
              <label style="display:flex;align-items:center;gap:4px"><input type="checkbox" name="canReadTranscript" checked><span>${esc(rt('允许读历史对话', 'Read transcripts'))}</span></label>
              <label style="display:flex;align-items:center;gap:4px"><input type="checkbox" name="canReadToolOutput" checked><span>${esc(rt('允许读工具输出', 'Read tool outputs'))}</span></label>
              <label style="display:flex;align-items:center;gap:4px"><input type="checkbox" name="canSendIM" checked><span>${esc(rt('允许发 IM 消息', 'Send IM'))}</span></label>
            </div>
          </div>
        </details>
        <footer><button type="submit" class="btn primary" data-issue>${esc(rt('生成配对命令','Create pairing command'))}</button></footer>
      </fieldset></form>
      <section class="agent-pair-result" data-issued hidden><strong data-issued-name></strong><p data-issued-help></p>
        <code tabindex="0" data-command></code><div class="agent-result-actions"><button class="btn primary" data-copy="pair">${esc(rt('复制配对命令','Copy pairing command'))}</button><button class="btn" data-another>${esc(rt('继续新增','Add another'))}</button></div>
      </section>
      <div class="agent-install"><span>${esc(rt('首次在外部 Agent 安装 CLI 和 skill','Install the CLI and skill on a new client'))}</span><button class="btn" data-copy="install">${esc(rt('复制安装命令','Copy install command'))}</button><code data-install-code tabindex="0" hidden></code></div>
    </div>
    <button type="button" class="btn" data-retry hidden>${esc(rt('重试','Retry'))}</button>`;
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
    get('[data-view="new"]').textContent = row ? rt('配对命令','Pairing command') : rt('新增连接','New connection');
    get('[data-command]').textContent = row?.command || '';
    get('[data-issued-name]').textContent = row ? rt(`等待「${row.name}」配对`, `Waiting for ${row.name} to pair`) : '';
    get('[data-issued-help]').textContent = row ? rt(`在外部 Agent 的终端执行，可接入「${row.target}」。命令 10 分钟内有效，可使用一次。`, `Run this on the client to connect to ${row.target}. The command works once within ten minutes.`) : '';
  }
  function paintRole() {
    const role = fields.role.value;
    get('[data-role-help]').textContent = roles[role][1];
    get('[data-project-wrap]').hidden = role !== 'project';
    fields.project.required = role === 'project';
  }
  function paintList() {
    get('[data-count]').textContent = String(grants.length);
    const key = JSON.stringify([grants, confirming, revoking]);
    if (key === listKey) return;
    listKey = key;
    list.innerHTML = grants.length ? grants.map(row => {
      const locations = (row.machineIds || []).map(id => machines.get(id) || id).join('、');
      const limits = [
        row.tokenExpiresAt ? rt('有效至 ', 'Expires ') + new Date(row.tokenExpiresAt).toLocaleDateString() : '',
        row.allowedMachines?.length ? rt('限电脑:', 'Machines:') + row.allowedMachines.map(id => machines.get(id) || id).join('/') : '',
        row.allowedEngines?.length ? rt('限引擎:', 'Engines:') + row.allowedEngines.join('/') : '',
        row.maxConcurrentJobs ? rt(`并发≤${row.maxConcurrentJobs}`, `Max ${row.maxConcurrentJobs} jobs`) : '',
        row.canReadToolOutput === false ? rt('隐藏工具输出', 'No tool output') : '',
      ].filter(Boolean);
      const meta = [roles[row.role]?.[0], projects.get(row.workspaceId) || row.workspaceId, locations ? rt('曾接入 ','Previously used ') + locations : (row.pairedAt ? rt('接入电脑待确认', 'Receiving computer unconfirmed') : ''), ...limits].filter(Boolean).join(' · ');
      return `<div class="agent-grant-row" data-grant="${esc(row.id)}" tabindex="-1">
        <div class="agent-grant-info"><strong>${esc(row.name)}</strong><small>${esc(meta)}</small></div>
        <span class="agent-grant-state ${row.pairedAt ? 'is-paired' : ''}">${esc(row.pairedAt ? rt('已接入','Paired') : rt('待配对','Pending'))}</span>
        ${confirming === row.id ? `<div class="agent-revoke-actions"><button class="btn" data-cancel-revoke ${revoking ? 'disabled' : ''}>${esc(rt('取消','Cancel'))}</button><button class="btn danger" data-confirm-revoke ${revoking ? 'disabled' : ''}>${esc(rt('确认撤销','Confirm revoke'))}</button></div>` : `<button class="agent-revoke" data-revoke>${esc(rt('撤销','Revoke'))}</button>`}</div>`;
    }).join('') : `<p class="agent-empty">${esc(rt('还没有授权记录。','No authorizations yet.'))}</p>`;
  }
  async function refresh() {
    clearTimeout(timer);
    const turn = ++revision;
    try {
      const data = await api('GET', 'agent-access?machineId=local&fresh=1', null, { signal: abort.signal });
      if (turn !== revision || !dialog.open) return;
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
          notice(row?.pairedAt ? rt(`「${name}」已接入。`, `${name} is now paired.`) : rt('配对命令已失效，可重新生成。','The pairing command has expired or was revoked.'));
        }
      }
      if (!view) selectView(grants.length ? 'list' : 'new');
      get('[data-retry]').hidden = true;
      paintList();
    } catch (error) {
      if (turn !== revision || abort.signal.aborted) return;
      notice(error.message, true); get('[data-retry]').hidden = false;
    } finally {
      if (turn === revision && dialog.open && (issued || grants.some(g => !g.pairedAt))) timer = setTimeout(refresh, 2000);
    }
  }
  dialog.querySelectorAll('[data-view]').forEach(button => button.onclick = () => {
    if (loading) return;
    selectView(button.dataset.view); confirming = ''; paintList();
    if (get('[data-retry]').hidden) notice();
    if (view === 'new' && !issued) fields.name.focus();
  });
  dialog.querySelectorAll('[name=role]').forEach(radio => radio.onchange = paintRole);
  list.onclick = async e => {
    const row = e.target.closest('[data-grant]'); if (!row || revoking) return;
    if (e.target.closest('[data-revoke]')) { confirming = row.dataset.grant; paintList(); list.querySelector('[data-confirm-revoke]').focus(); return; }
    if (e.target.closest('[data-cancel-revoke]')) { confirming = ''; paintList(); list.querySelector(`[data-grant="${CSS.escape(row.dataset.grant)}"] [data-revoke]`)?.focus(); return; }
    if (!e.target.closest('[data-confirm-revoke]')) return;
    revoking = row.dataset.grant; ++revision; clearTimeout(timer); paintList();
    try {
      await api('DELETE', 'agent-access/' + encodeURIComponent(revoking)); changed = true;
      if (issued?.id === revoking) showIssued(null);
      if (!dialog.open) { onClose?.(); return; }
      notice(rt('授权已撤销。','Authorization revoked.'));
      grants = grants.filter(g => g.id !== revoking);
    } catch (error) { if (dialog.open) notice(error.message, true); }
    finally { confirming = revoking = ''; if (dialog.open) { paintList(); await refresh(); } }
  };

  get('[data-another]').onclick = () => { showIssued(null); fields.name.value = ''; notice(); fields.name.focus(); };
  for (const button of dialog.querySelectorAll('[data-copy]')) button.onclick = async () => {
    const pair = button.dataset.copy === 'pair';
    const code = get(pair ? '[data-command]' : '[data-install-code]');
    if (pair && issued && issued.expiresAt <= Date.now()) {
      showIssued(null);
      notice(rt('配对命令已过期，请重新生成。','The pairing command expired. Create a new one.'));
      fields.name.focus();
      return;
    }
    const value = pair ? issued?.command : install;
    if (!value) return;
    try {
      await copyText(value, button);
      notice(pair ? rt('已复制配对命令。','Pairing command copied.') : rt('已复制安装命令。','Install command copied.'));
    } catch {
      code.hidden = false; code.textContent = value; code.focus();
      const range = document.createRange(); range.selectNodeContents(code);
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      notice(rt('已选中命令，可手动复制。','Command selected for manual copying.'));
    }
  };
  form.onsubmit = async e => {
    e.preventDefault();
    if (get('[data-fields]').disabled || !form.reportValidity()) return;
    const name = fields.name.value.trim();
    if (!name) {
      notice(rt('请填写 Agent 名称。','Enter an agent name.'), true);
      fields.name.focus();
      return;
    }
    const role = fields.role.value, target = fields.target.value || 'auto';
    get('[data-fields]').disabled = true;
    get('[data-issue]').textContent = rt('正在生成…', 'Creating…');
    notice();
    try {
      const info = await api('GET','agent-access?machineId=' + encodeURIComponent(target), null, { signal: abort.signal });
      if (!dialog.open) return;
      if (info.unavailable || (target !== 'auto' && !info.lanOrigin)) throw Error(rt('接入电脑暂时离线，请重新选择或稍后重试。','The selected computer is unavailable. Choose another or retry.'));
      const url = new URL(info.lanOrigin || location.origin);
      if (!['https:', 'http:'].includes(url.protocol)) throw Error(rt('面板地址无效。','Invalid panel address.'));
      const address = url.origin.replace(/'/g, "'\\''");
      const payload = { name, role, workspaceId: role === 'project' ? fields.project.value : '' };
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
      if (!dialog.open) { onClose?.(); return; }
      showIssued({ id:row.id, name, expiresAt:row.expiresAt, target:machines.get(info.machineId) || url.host,
        command:`printf '%s\\n' '${row.code}' | my-agents remote connect '${address}' --code-stdin` });
      if (view === 'new') get('[data-copy="pair"]').focus();
      if (info.loopback) notice(rt('面板仅监听本机，跨设备连接需使用 SSH 隧道。','This panel listens on loopback. Use an SSH tunnel from another device.'));
      await refresh();
    } catch (error) { if (dialog.open) notice(error.message,true); }
    finally {
      get('[data-fields]').disabled = false;
      get('[data-issue]').textContent = rt('生成配对命令','Create pairing command');
    }
  };

  get('[data-close]').onclick = () => dialog.close();
  dialog.onclick = e => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  };
  dialog.addEventListener('close', () => { ++revision; abort.abort(); clearTimeout(timer); dialog.remove(); if (changed) onClose?.(); });
  document.body.append(dialog); dialog.showModal();
  async function load() {
    get('[data-retry]').hidden = true; notice(rt('正在读取授权…','Loading authorizations…'));
    try {
      const getData = path => api('GET', path, null, { signal:abort.signal });
      const [ws, cluster, eng] = await Promise.all([getData('workspaces').catch(() => ({})), getData('cluster').catch(() => ({})), getData('engines').catch(() => ({}))]);
      if (!dialog.open) return;
      for (const m of cluster.members || []) machines.set(m.id, m.label || m.id);
      for (const m of ws.machines || []) machines.set(m.id, m.label || m.id);
      for (const p of ws.config?.projects || []) projects.set(p.id,p.name);
      const advMachines = [...machines.entries()];
      if (advMachines.length) {
        get('[data-adv-machines]').hidden = false;
        get('[data-adv-machine-boxes]').innerHTML = advMachines.map(([id, label]) => `<label style="display:flex;align-items:center;gap:4px;font-size:12px"><input type="checkbox" data-adv-machine value="${esc(id)}"><span>${esc(label)}</span></label>`).join('');
      }
      const advEngines = (eng.engines || []);
      if (advEngines.length) {
        get('[data-adv-engines]').hidden = false;
        get('[data-adv-engine-boxes]').innerHTML = advEngines.map(e => `<label style="display:flex;align-items:center;gap:4px;font-size:12px"><input type="checkbox" data-adv-engine value="${esc(e.id)}"><span>${esc(e.label || e.id)}</span></label>`).join('');
      }
      const targets = (cluster.members || []).filter(m => !m.witness);
      const receiver = machines.get(cluster.leader);
      const autoTarget = receiver ? rt(`跟随接收电脑（${receiver}）`, `Follow receiver (${receiver})`) : rt('跟随聊天接收电脑','Follow chat receiver');
      fields.target.replaceChildren(new Option(autoTarget, 'auto'));
      for (const m of targets) {
        const offline = !m.online && m.id !== cluster.nodeId;
        const opt = new Option((m.label || m.id) + (offline ? rt(' · 离线', ' · Offline') : ''), m.id);
        opt.disabled = offline;
        fields.target.add(opt);
      }
      const preferred = typeof machineId === 'function' ? machineId() : machineId;
      if (targets.some(m => m.id === preferred && (m.online || m.id === cluster.nodeId))) fields.target.value = preferred;
      get('[data-target-field]').hidden = targets.length < 2;
      fields.project.replaceChildren(...Array.from(projects, ([id,name]) => new Option(name,id)));
      form.querySelector('[value="project"]').disabled = !projects.size;
      fields.role.value = projects.size ? 'project' : 'read';
      paintRole(); loading = false; notice(); await refresh();
      if (!dialog.open) return;
      for (const button of dialog.querySelectorAll('[data-view]')) button.disabled = false;
      if (focusGrantId) list.querySelector(`[data-grant="${CSS.escape(focusGrantId)}"]`)?.focus();
    } catch (error) { if (dialog.open) { notice(error.message,true); get('[data-retry]').hidden = false; } }
  }
  get('[data-retry]').onclick = () => loading ? load() : refresh();
  await load();
};
