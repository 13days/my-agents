// Owner-facing pairing dialog. A secret is displayed only for the single issuance response.
window.openAgentAccess = async function ({ api, rt, machineId = 'auto' }) {
  const ROLES = [
    {
      id: 'read',
      title: rt('只读查看', 'Read only'),
      badge: rt('安全', 'Safe'),
      tone: 'safe',
      allow: rt('查看和搜索历史对话、产物、任务进度与用量统计', 'View & search chats, artifacts, live progress and usage'),
      deny: rt('不能发起或停止任务，不能修改任何配置', 'Cannot start/stop tasks or change settings'),
    },
    {
      id: 'project',
      title: rt('单项目协作', 'Single project'),
      badge: rt('推荐', 'Recommended'),
      tone: 'recommended',
      allow: rt('仅在所选项目内查对话、发任务、发补充消息并拿结果', 'Find chats, run tasks & follow-ups inside one project only'),
      deny: rt('隔离其他项目，不能改账号、机器人或集群设置', 'Cannot access other projects, accounts, bots or cluster'),
    },
    {
      id: 'manage',
      title: rt('面板管理', 'Panel manager'),
      badge: rt('高权限', 'Elevated'),
      tone: 'elevated',
      allow: rt('跨全部项目发起任务，管理机器人、模型、资源与集群', 'Run tasks across all projects and manage bots, models & cluster'),
      deny: rt('不能导出密钥、生成登录链接或撤销其他 Agent 授权', 'Cannot export secrets, issue login links or revoke grants'),
    },
  ];
  const roleMap = Object.fromEntries(ROLES.map(r => [r.id, r]));

  const dialog = document.createElement('dialog');
  dialog.className = 'session-dialog agent-access-dialog';
  dialog.setAttribute('aria-labelledby', 'agent-access-title');
  dialog.innerHTML = `
    <header class="agent-access-head">
      <div>
        <h3 id="agent-access-title"></h3>
        <p class="agent-access-sub"></p>
      </div>
      <button type="button" class="agent-access-close" data-close aria-label="">×</button>
    </header>
    <div class="agent-skill-note">
      <span data-skill-note></span>
      <div class="agent-copy-line"><code data-skill-cmd>npm install -g --ignore-scripts @13days/my-agents && my-agents skill install both</code><button type="button" class="btn" data-copy-skill></button></div>
    </div>
    <form class="agent-access-form">
      <label class="agent-access-field">
        <span data-label-name></span>
        <input name="name" maxlength="80" required autocomplete="off">
      </label>
      <div class="agent-access-field">
        <span data-label-role></span>
        <div class="agent-role-grid" role="radiogroup" data-roles></div>
      </div>
      <label class="agent-access-field agent-project-picker" data-project-wrap hidden>
        <span data-label-project></span>
        <select name="project"></select>
      </label>
      <div class="agent-access-actions">
        <button class="btn primary" type="submit"></button>
      </div>
    </form>
    <p class="agent-access-hint" data-host-hint></p>
    <p class="agent-access-status" data-status role="status"></p>
    <section class="agent-issued-card" data-issued hidden>
      <div class="agent-issued-row">
        <span data-issued-cmd-label></span>
        <div class="agent-copy-line"><code data-issued-cmd></code><button type="button" class="btn primary" data-copy-cmd></button></div>
      </div>
    </section>
    <section class="agent-grants-section" data-grants-section hidden>
      <h4 data-grants-title></h4>
      <div class="agent-grants-list" data-grants></div>
    </section>`;

  const get = sel => dialog.querySelector(sel);
  const form = get('form');
  const projectWrap = get('[data-project-wrap]');
  const project = form.elements.project;
  const submit = get('button[type=submit]');
  const status = get('[data-status]');
  const issued = get('[data-issued]');
  const grantsSection = get('[data-grants-section]');
  const list = get('[data-grants]');

  get('h3').textContent = rt('连接外部 Agent', 'Connect an external agent');
  get('.agent-access-sub').textContent = rt(
    '生成一次性配对码，让飞书 AI 员工、Codex 或其他 Agent 安全接入此面板。',
    'Issue a one-time pairing code so Feishu AI Employee, Codex or other agents can use this panel safely.'
  );
  get('[data-skill-note]').innerHTML = `<strong>${rt('前置要求：', 'Prerequisite: ')}</strong>${rt('外部 Agent 需先下载安装我们的 CLI 与 skill（也可直接将仓库地址发给对方安装）。', 'Install our CLI & skill on the calling agent first (or send the repo link to let it install).')}`;
  get('[data-copy-skill]').textContent = rt('复制安装命令', 'Copy install');
  get('[data-copy-skill]').onclick = () => copyText(get('[data-copy-skill]'), get('[data-skill-cmd]').textContent);
  get('[data-close]').setAttribute('aria-label', rt('关闭', 'Close'));
  get('[data-close]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove());
  dialog.addEventListener('click', e => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  });

  get('[data-label-name]').textContent = rt('Agent 名称', 'Agent name');
  form.elements.name.placeholder = rt('例如：feishu-bot、release-helper', 'e.g. feishu-bot, release-helper');
  get('[data-label-role]').textContent = rt('选择权限等级', 'Permission level');
  get('[data-label-project]').textContent = rt('授权项目', 'Authorized project');
  submit.textContent = rt('生成一次性配对码', 'Create pairing code');
  get('[data-issued-cmd-label]').textContent = rt('复制下方命令发给外部 Agent 或在调用方终端执行（10 分钟内有效，配对一次即失效）', 'Copy and run this one-time command on the caller (valid 10 min, single use)');
  get('[data-copy-cmd]').textContent = rt('一键复制配对命令', 'Copy command');
  get('[data-grants-title]').textContent = rt('已授权的外部 Agent', 'Authorized external agents');

  async function copyText(button, value) {
    const orig = button.textContent;
    try {
      await navigator.clipboard.writeText(value);
      button.textContent = rt('已复制', 'Copied');
      setTimeout(() => { if (button.isConnected) button.textContent = orig; }, 1600);
    } catch {
      status.textContent = rt('复制失败，请手动选中复制', 'Copy failed; please select and copy manually');
    }
  }
  get('[data-copy-cmd]').onclick = () => copyText(get('[data-copy-cmd]'), get('[data-issued-cmd]').textContent);

  let selectedRole = 'project';
  const roleGrid = get('[data-roles]');
  const roleCards = new Map();
  for (const r of ROLES) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'agent-role-card';
    card.setAttribute('role', 'radio');
    card.dataset.role = r.id;
    card.innerHTML = `<div class="agent-role-top"><strong></strong><span class="agent-role-badge is-${r.tone}"></span></div><div class="agent-role-desc"><span class="is-allow"></span><span class="is-deny"></span></div>`;
    card.querySelector('strong').textContent = r.title;
    card.querySelector('.agent-role-badge').textContent = r.badge;
    card.querySelector('.is-allow').textContent = '✓ ' + r.allow;
    card.querySelector('.is-deny').textContent = '✗ ' + r.deny;
    card.onclick = () => { selectedRole = r.id; setRole(); };
    roleGrid.append(card);
    roleCards.set(r.id, card);
  }

  let projectNames = new Map();
  function setRole() {
    for (const [id, card] of roleCards) {
      const active = id === selectedRole;
      card.classList.toggle('is-selected', active);
      card.setAttribute('aria-checked', String(active));
    }
    const needProject = selectedRole === 'project';
    projectWrap.hidden = !needProject;
    project.required = needProject;
    const missingProject = needProject && !project.options.length;
    status.textContent = missingProject ? rt('请先在「连接电脑」中添加至少一个项目文件夹，或先选择「只读查看」。', 'Add a project under Computers first, or choose Read only.') : '';
    submit.disabled = missingProject;
  }

  let panelAddress = location.origin, pollTimer = null;
  function stopPoll() { clearInterval(pollTimer); pollTimer = null; }
  function syncPoll(hasPending) {
    if (hasPending && !pollTimer && dialog.open) {
      pollTimer = setInterval(() => { refresh().catch(() => {}); }, 2000);
    } else if (!hasPending) {
      stopPoll();
    }
  }
  dialog.addEventListener('close', stopPoll);
  async function refresh() {
    const target = typeof machineId === 'function' ? machineId() : machineId;
    const query = target && target !== 'auto' ? '?machineId=' + encodeURIComponent(target) : '?machineId=auto';
    const { grants, lanOrigin, loopback, unavailable } = await api('GET', 'agent-access' + query);
    if (lanOrigin) panelAddress = lanOrigin;
    get('[data-host-hint]').textContent = unavailable
      ? rt('所选接收机器当前不可达，配对命令暂时使用其配置地址；请确认网络后再连接。', 'The selected receiver is unreachable; the command uses its configured address. Check connectivity first.')
      : loopback ? rt('所选面板仅监听本机，外部电脑需通过 SSH 隧道接入。', 'The selected panel listens on loopback only. External callers need an SSH tunnel.') : '';
    if (!issued.hidden && issued.dataset.id) {
      const matched = grants.find(g => g.id === issued.dataset.id);
      if (matched?.pairedAt) {
        issued.hidden = true;
        get('[data-issued-cmd]').textContent = '';
        status.classList.add('is-ok');
        status.textContent = rt(`「${matched.name}」已配对成功并连接。`, `"${matched.name}" paired and connected.`);
      }
    }
    list.replaceChildren();
    grantsSection.hidden = !grants.length;
    for (const row of grants) {
      const item = document.createElement('div');
      item.className = 'agent-grant-row';
      const info = document.createElement('div');
      info.className = 'agent-grant-info';
      const title = document.createElement('strong');
      title.textContent = row.name;
      const meta = document.createElement('small');
      const roleTitle = roleMap[row.role]?.title || row.role;
      const projLabel = row.workspaceId ? (projectNames.get(row.workspaceId) || row.workspaceId) : '';
      const stateLabel = row.pairedAt ? rt('已连接', 'Connected') : rt('待配对', 'Pending');
      meta.textContent = [roleTitle, projLabel, stateLabel].filter(Boolean).join(' · ');
      info.append(title, meta);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn danger';
      remove.textContent = rt('撤销', 'Revoke');
      remove.onclick = async () => {
        remove.disabled = true;
        try {
          await api('DELETE', 'agent-access/' + row.id);
          if (issued.dataset.id === row.id) { issued.hidden = true; get('[data-issued-cmd]').textContent = ''; }
          await refresh();
        } catch (e) { status.textContent = e.message; remove.disabled = false; }
      };
      item.append(info, remove);
      list.append(item);
    }
    syncPoll(grants.some(row => !row.pairedAt));
  }

  form.onsubmit = async e => {
    e.preventDefault();
    submit.disabled = true;
    status.classList.remove('is-ok');
    status.textContent = '';
    try {
      const row = await api('POST', 'agent-access/pair', { name: form.elements.name.value, role: selectedRole, workspaceId: selectedRole === 'project' ? project.value : '' });
      issued.hidden = false;
      issued.dataset.id = row.id;
      const cmd = `printf '%s\\n' '${row.code}' | my-agents remote connect ${panelAddress} --code-stdin`;
      get('[data-issued-cmd]').textContent = cmd;
      await refresh();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      setRole();
    }
  };

  document.body.append(dialog);
  dialog.showModal();
  submit.disabled = true;
  try {
    const [ws] = await Promise.all([api('GET', 'workspaces'), refresh()]);
    projectNames = new Map((ws.config?.projects || []).map(item => [item.id, item.name]));
    for (const item of ws.config?.projects || []) project.add(new Option(item.name, item.id));
    if (!project.options.length) selectedRole = 'read';
    setRole();
    await refresh();
  } catch (error) {
    status.textContent = error.message;
  }
};
