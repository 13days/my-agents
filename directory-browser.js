// The authenticated panel lists folders on the selected execution host, including headless nodes.
function chooseMachineDirectory(machine, { initial, reset = false } = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'node-access-dialog directory-browser';
  dialog.setAttribute('aria-labelledby', 'directory-title');
  dialog.innerHTML = `<header><div><h2 id="directory-title">${esc(rt('选择文件夹', 'Choose a folder', 'フォルダーを選択'))}</h2><span>${esc(machine.label || machine.id)}</span></div><button type="button" class="btn" data-cancel>${esc(rt('取消', 'Cancel', 'キャンセル'))}</button></header>
    <form class="directory-location"><label><span>${esc(rt('当前位置', 'Location', '現在の場所'))}</span><input spellcheck="false" autocomplete="off" aria-label="${esc(rt('文件夹路径', 'Folder path', 'フォルダーのパス'))}"></label><button class="btn">${esc(rt('前往', 'Go', '移動'))}</button></form>
    <div class="directory-tools"><button type="button" class="btn" data-home>${esc(rt('主目录', 'Home', 'ホーム'))}</button><button type="button" class="btn" data-parent>${esc(rt('上一级', 'Up one level', '親フォルダー'))}</button><label><input type="checkbox"> ${esc(rt('显示隐藏目录', 'Show hidden folders', '隠しディレクトリを表示'))}</label></div>
    <div class="directory-entries"></div><p role="status" aria-live="polite"></p><footer>${reset ? `<button class="btn" data-reset>${esc(rt('恢复为用户主目录', 'Use home by default', 'ホームディレクトリに戻す'))}</button>` : ''}<button class="btn primary" data-choose>${esc(rt('选择此文件夹', 'Choose this folder', 'このフォルダーを選択'))}</button></footer>`;
  const get = selector => dialog.querySelector(selector);
  const location = get('.directory-location input'), entries = get('.directory-entries'), status = get('[role=status]');
  const choose = get('[data-choose]'), up = get('[data-parent]'), hidden = get('[type=checkbox]');
  let selected = null, page = null, revision = 0;
  async function browse(path, offset = 0) {
    const current = ++revision;
    page = null; choose.disabled = true; up.disabled = true; entries.inert = true;
    entries.setAttribute('aria-busy', 'true'); dialog.classList.add('is-loading');
    location.value = path; status.textContent = rt('正在读取目录…', 'Loading folders…', 'ディレクトリを読み込み中…');
    if (!offset) entries.replaceChildren();
    try {
      const query = new URLSearchParams({ machineId: machine.id, path, offset, hidden: hidden.checked ? '1' : '0' });
      const next = await api('GET', 'workspaces/directories?' + query);
      if (!dialog.open || current !== revision) return;
      if (typeof next.cwd !== 'string' || (!next.manual && !Array.isArray(next.directories))) throw new Error(rt('请更新面板后再浏览目录。', 'Update the panel to browse folders.', 'パネルを更新してからディレクトリを参照してください。'));
      page = next; location.value = page.cwd; entries.querySelector('[data-more]')?.remove();
      for (const folder of page.directories || []) {
        const button = document.createElement('button');
        button.type = 'button'; button.innerHTML = icon('folder'); button.append(document.createTextNode(folder.name));
        button.onclick = () => browse(folder.path);
        entries.append(button);
      }
      if (page.nextOffset != null) {
        const more = document.createElement('button'); more.type = 'button'; more.dataset.more = '';
        more.textContent = rt('显示更多文件夹', 'Show more folders', 'さらに表示'); more.onclick = () => browse(page.cwd, page.nextOffset); entries.append(more);
      }
      entries.inert = false; choose.disabled = false; up.disabled = !page.parent || page.parent === page.cwd;
      status.textContent = page.manual ? rt('已验证此路径。此执行器暂时无法列出子目录，可输入其他路径并点「前往」。', 'Path verified. To choose another folder, enter its path and select Go.', 'このパスを確認しました。実行サービスがサブディレクトリの一覧に対応していません。他のパスを入力して「移動」を押してください。') : entries.children.length ? '' : rt('此处没有可见的子文件夹。', 'No visible subfolders here.', '表示できるサブフォルダーはありません。');
    } catch (error) {
      if (current !== revision || !dialog.open) return;
      page = null; entries.replaceChildren(); status.textContent = error.message;
    } finally {
      if (current === revision) { entries.removeAttribute('aria-busy'); dialog.classList.remove('is-loading'); }
    }
  }
  get('form').onsubmit = event => { event.preventDefault(); browse(location.value.trim() || '~'); };
  location.oninput = () => { ++revision; page = null; choose.disabled = true; up.disabled = true; entries.inert = true; entries.replaceChildren(); entries.removeAttribute('aria-busy'); dialog.classList.remove('is-loading'); status.textContent = rt('点「前往」读取此路径。', 'Select Go to open this path.', '「移動」を押してこのパスを読み込んでください。'); };
  get('[data-home]').onclick = () => browse('~');
  up.onclick = () => { if (page) browse(page.parent); };
  hidden.onchange = () => browse(location.value || '~');
  get('[data-cancel]').onclick = () => dialog.close();
  if (reset) get('[data-reset]').onclick = () => { selected = ''; dialog.close(); };
  choose.onclick = () => { if (page) { selected = page.cwd; dialog.close(); } };
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => { ++revision; dialog.remove(); resolve(selected); }, { once: true });
    dialog.showModal(); browse(initial || machine.defaultDirectory || '~');
  });
}

// Count selections independently of conversations. A folder picked before the
// first send should remain available even if its draft is discarded.
function launchProjectPath(value) {
  return typeof value === 'string' ? value.replace(/([^/])\/+$/, '$1') : '';
}
function sessionProjectRoot(item) {
  return launchProjectPath(item.repository || item.worktree?.repository || item.cwd);
}
function removedProjectKeys(config) {
  return new Set((config?.removedDirectories || []).map(row => row.machineId + '\0' + launchProjectPath(row.path)));
}
// See core/self-heal/fixer.js. Old transcripts may have only the directory.
// Outside the two standard data directories require a matching branch or message.
function isRepairWorktree(path, item) {
  const match = /(?:^|[\\/])(?:(\.my-agents|\.claude)[\\/])?selfheal[\\/]([a-f0-9]{8})[\\/]*$/.exec(path);
  if (!match) return false;
  const [, home, id] = match;
  return !!home || item.gitBranch === 'selfheal/' + id || item.messageId === 'selfheal-' + id;
}
function launchProjectHistory(selfId, choice) {
  const key = 'panel-chat-projects:' + selfId;
  let rows = [];
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(saved)) rows = saved.filter(row => typeof row?.path === 'string' && typeof row.machineId === 'string' && Number.isSafeInteger(row.count) && Number.isFinite(row.last));
  } catch {}
  if (choice) {
    const { machineId, path } = choice;
    const index = rows.findIndex(row => row.machineId === machineId && row.path === path);
    const count = index < 0 ? 0 : rows.splice(index, 1)[0].count;
    rows.unshift({ machineId, path, count: count + 1, last: Date.now() });
    try { localStorage.setItem(key, JSON.stringify(rows)); } catch {}
  }
  return rows;
}
function launchProjectRows(data, sessions, remembered, current) {
  const machines = new Map(data.machines.map(m => [m.id, m]));
  const removed = removedProjectKeys(data.config);
  const rows = new Map();
  function add(id, value, count = 0, last = 0, project) {
    const machineId = !id || id === 'local' ? data.selfId : id;
    const machine = machines.get(machineId), path = launchProjectPath(value);
    if (!machine || !path) return;
    const key = machineId + '\0' + path;
    if (!project && removed.has(key) && !rows.has(key)) return;
    const row = rows.get(key) || { machineId, machine, path, name:path.split(/[\\/]/).filter(Boolean).pop() || path, count:0, last:0 };
    if (project) { row.name = project.name; row.workspaceId = project.id; }
    row.count += count;
    row.last = Math.max(row.last, Number(last) || 0);
    rows.set(key, row);
  }
  for (const project of data.config.projects) {
    for (const [id, path] of Object.entries(project.paths)) add(id, path, 0, 0, project);
  }
  for (const s of sessions) {
    const path = sessionProjectRoot(s);
    if (!isRepairWorktree(path, s)) add(s.machineId || s.node, path, 1, s.last);
  }
  for (const row of remembered) add(row.machineId, row.path, row.count, row.last);
  add(current.machineId, current.cwd);
  return [...rows.values()].sort((a,b) => Number(b.machineId === current.machineId) - Number(a.machineId === current.machineId)
    || b.count - a.count || b.last - a.last || a.name.localeCompare(b.name));
}

function bindLaunchProjects(panel, v, data, sync) {
  const box = panel.querySelector('.launch-projects');
  const search = box.querySelector('input'), list = box.querySelector('.launch-project-list');
  const create = box.querySelector('#chat-create-project'), folder = box.querySelector('#chat-launch-folder');
  const active = () => chatView === v && !v.sessionId && box.isConnected && panel.projects === picker;
  const target = () => data.machines.find(m => m.id === v.machineId);
  let rows = [], limit = 40;
  function select(machineId, value, workspaceId) {
    if (!active()) return;
    const path = launchProjectPath(value);
    const changed = machineId !== v.machineId;
    v.machineId = machineId;
    v.cwd = path;
    v.workspaceId = workspaceId || data.config.projects.find(p => launchProjectPath(p.paths[machineId]) === path)?.id || '';
    launchProjectHistory(data.selfId, { machineId, path });
    sync();
    if (changed) loadChatModels();
    panel.closeDock();
    $('#chat-project').focus({preventScroll:true});
  }
  function render(keepPosition = false) {
    const scroll = keepPosition ? list.scrollTop : 0;
    const focused = keepPosition && list.contains(document.activeElement) ? document.activeElement.project : null;
    const query = search.value.trim().toLowerCase();
    const matches = rows.filter(row => !query || [row.name,row.path,row.machine.label,row.machineId].some(value => value?.toLowerCase().includes(query)));
    const content = document.createDocumentFragment();
    for (const row of matches.slice(0, limit)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.project = row;
      button.disabled = !row.machine.online;
      button.title = row.path;
      const selected = row.machineId === v.machineId && row.path === launchProjectPath(v.cwd);
      button.setAttribute('aria-pressed', String(selected));
      const machine = row.machine.label || row.machineId;
      button.innerHTML = icon('folder') + '<span><strong>' + esc(row.name) + '</strong><small dir="ltr">' + esc(row.path)
        + '</small></span><small>' + esc(machine + (button.disabled ? ' · ' + rt('离线','Offline','オフライン') : '')) + '</small><b aria-hidden="true">' + (selected ? '✓' : '') + '</b>';
      button.onclick = () => select(row.machineId, row.path, row.workspaceId);
      content.append(button);
    }
    if (!matches.length) content.append(rt('没有匹配的项目','No matching projects','該当するプロジェクトがありません'));
    if (matches.length > limit) {
      const more = document.createElement('button'); more.type = 'button';
      more.textContent = rt('显示更多项目','Show more projects','さらに表示');
      more.onclick = () => {
        const first = limit; limit += 40; render(true);
        list.children[first]?.focus({preventScroll:true});
      };
      content.append(more);
    }
    list.removeAttribute('data-i18n');
    list.replaceChildren(content); list.scrollTop = scroll;
    if (focused) [...list.children].find(el => el.project?.machineId === focused.machineId && el.project.path === focused.path)?.focus({preventScroll:true});
  }
  search.oninput = () => { limit = 40; render(); };
  search.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    const first = list.querySelector('button:enabled');
    if (event.key === 'Enter') { event.preventDefault(); first?.click(); }
    if (event.key === 'ArrowDown') { event.preventDefault(); first?.focus(); }
  };
  list.onkeydown = event => {
    if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const items = [...list.querySelectorAll('button:enabled')];
    const index = items.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1);
    (index < 0 ? search : items[index])?.focus();
  };
  folder.onclick = async () => {
    const machine = target();
    const cwd = await chooseMachineDirectory(machine, { initial:v.cwd });
    if (cwd && active() && target() === machine) select(machine.id, cwd);
  };
  create.onclick = () => {
    const machine = target();
    openMachineProject(machine, data.config.projects, '', async (input, entry) => {
      const saved = await api('PUT','workspaces',input);
      if (active() && target() === machine) {
        data.config = saved.config;
        const project = data.config.projects.find(p => p.id === entry.id);
        if (project?.paths[machine.id]) select(machine.id, project.paths[machine.id], project.id);
      }
      if (splitFrame) parent.applyWorkspaceUpdate(saved);
      else applyWorkspaceUpdate(saved);
    });
  };
  const picker = panel.projects = {
    refresh(reset = false) {
      if (!active()) return;
      create.disabled = folder.disabled = !target()?.online;
      if (panel.hidden || panel.dataset.picker !== 'project') return;
      if (reset) { search.value = ''; limit = 40; }
      const sessions = splitFrame ? parent.splitWorkspaceView.items() : state.items;
      rows = launchProjectRows(data, sessions, launchProjectHistory(data.selfId), v);
      render(!reset);
    }
  };
}
