'use strict';

// The dialog reads the same session directory, transcripts and task records as the chat panel.
function createConversationSearch({
  api, rt, esc, icon, engineLabel, sessionTagView, conversations, state,
  renderList, switchType, openNewChat, matchesSessionEngine, resetEngineFilter,
  currentChat, cachedViews, openParent, navigate,
}) {
  const $ = selector => document.querySelector(selector);
  const monitorStatus = {
    recorded: ['active', '已收到启动回执', 'Launch recorded', '起動記録あり'],
    started: ['active', '已启动', 'Started', '起動済み'],
    deadline_passed: ['elapsed', '监控已过预计期限，结果未知', 'Monitor past due; outcome unknown', '監視期限経過・結果不明'],
    timed_out: ['elapsed', '监控超时', 'Monitor timed out', '監視タイムアウト'],
    stopped: ['cancelled', '已停止', 'Stopped', '停止済み'],
    failed: ['attention', '失败', 'Failed', '失敗'],
    completed: ['completed', '已完成', 'Completed', '完了'],
  };
  const dialog = document.createElement('dialog');
  dialog.className = 'conversation-finder';
  dialog.innerHTML = `<div class="finder-input"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/></svg><input type="search" role="combobox" aria-autocomplete="list" aria-controls="finder-list" aria-expanded="true" maxlength="512" autocomplete="off"><button type="button" data-close><span aria-hidden="true">Esc</span><span aria-hidden="true">×</span></button></div>
    <div class="finder-toolbar"><div data-tabs></div><button type="button" data-scope hidden></button><button type="button" data-manage-tags hidden></button></div>
    <div class="finder-tag-scope" data-tag-scope hidden></div><div class="finder-states" data-states hidden></div><div class="finder-results"><div id="finder-list" role="listbox"></div><p class="finder-note" role="status"></p></div>
    <footer><span data-key-help></span></footer>`;
  document.body.append(dialog);
  const get = selector => dialog.querySelector(selector), input = get('input'), list = get('[role=listbox]');
  const trigger = $('#conversation-search-open'), clear = $('#search-project-clear');
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  let sessions = [], tasks = [], workspaces = {}, project = null, tab = 'all', status = '', detail = null;
  let version = 0, timer, queryVersion = 0, search = {}, loadNotes = [], loading = false;
  let options = [], active = 0, limit = 40, taskTimer, taskNotes = [];
  const tr = (...copy) => rt(...copy);
  let chat, selectTarget;
  const chatLabel = () => tr('本次对话','This chat','この会話');
  const modes = () => [['all',tr('全部','All', 'すべて')], ...(chat ? [['current',chatLabel()]] : []),
    ['projects',tr('项目','Projects', 'プロジェクト')],['chats',tr('对话','Chats', '会話')],['tags',tr('标签','Tags', 'タグ')],['messages',tr('问答','Messages', '質問と回答')],['tasks',tr('任务','Tasks', 'タスク')]];
  const states = () => [['',tr('全部状态','All states', 'すべての状態')],['active',tr('进行中','Active', '進行中')],['attention',tr('需要处理','Needs attention', '要対応')],['completed',tr('已完成','Completed', '完了')],['cancelled',tr('已停止','Stopped', '停止済み')],['elapsed',tr('已到期','Deadline passed','期限経過')]];
  const stateGroup = s => ['running','executing','queued','preparing','preparing_workspace'].includes(s) ? 'active' : ['failed','unknown','blocked','interrupted'].includes(s) ? 'attention' : s;
  const stateLabel = s => states().find(([id]) => id === stateGroup(s))?.[1] || s || '';
  const monitorTitle = () => tr('会话监控', 'Session monitors', '会話モニター');
  const clean = value => conversations.titleText(String(value || '').replace(/!\[[^\]]*\]\([^)]*(?:\)|$)/g,' '));
  const basename = path => path.split(/[\\/]/).filter(Boolean).pop() || path;
  const machine = id => id && id !== 'local' ? id : workspaces.selfId || 'local';
  let indexCache = null, workspacesAt = 0, searchAbort = null;
  const hitCache = new Map(); // key -> { at, results, next, unavailable }
  const HIT_CACHE_TTL = 20000;
  function ensureIndex() {
    const tagRev = sessionTagView.revision?.() ?? sessionTagView.filterKey();
    if (indexCache && indexCache.sessions === sessions && indexCache.tasks === tasks && indexCache.workspaces === workspaces && indexCache.tagRev === tagRev) return indexCache;
    const byId = new Map(sessions.map(s => [s.key, s]));
    const groups = conversations.sessionGroups(sessions);
    const groupEntries = groups.map(group => {
      const stages = group.stages || [group];
      const tags = sessionTagView.forItem(group);
      const tagTokens = tags.map(t => '#' + t.name);
      const tagLower = tagTokens.join(' ').toLowerCase();
      const places = stages.map(where);
      const primaryPlace = where(group);
      const titleClean = group.titleSource === 'manual' ? group.name : clean(group.name) || '';
      const titleLower = titleClean.toLowerCase();
      const stageHaystacks = stages.map((s, idx) => ({
        stage: s,
        place: places[idx],
        titleLower: (s.name || '').toLowerCase(),
        haystack: [s.name, s.description, s.key, s.cwd, s.repository, s.engine, ...tagTokens].filter(Boolean).join(' ').toLowerCase(),
      }));
      return { group, stages, tags, tagTokens, tagLower, primaryPlace, titleClean, titleLower, stageHaystacks };
    });
    const taskEntries = tasks.map(t => {
      // A draft with an explicit empty requestedId has no session to open.
      const sid = t.sessionId || (t.requestedId ?? t.conversationId);
      const s = byId.get(sid);
      const cwd = t.jobMeta?.worktree?.repository || t.jobMeta?.cwd || t.cwd;
      // An excluded session root must not reappear under a job's temporary checkout.
      const place = s && sessionProjectRoot(s) ? where(s) : where({ cwd, node: t.jobMeta?.machineId || t.machineId || t.node, messageId:t.messageId, gitBranch:s?.gitBranch });
      const monitor = t.kind === 'monitor';
      const [group, ...labels] = monitor && Object.hasOwn(monitorStatus,t.state) ? monitorStatus[t.state] : [];
      const label = monitor && labels.length ? tr(...labels) : stateLabel(t.state);
      const haystack = [t.prompt, t.error, t.reason, t.sessionTitle, s?.name, place?.name, place?.path || cwd, t.engine, t.node, label,
        ...(monitor ? [t.id, sid, t.description, machineLabel(t.machineId), monitorTitle(), '盯盘 monitor'] : [])].filter(Boolean).join(' ').toLowerCase();
      return { task: t, sid, place, haystack, monitor, label, group: monitor ? group : stateGroup(t.state) };
    });
    indexCache = { sessions, tasks, workspaces, tagRev, byId, groups, groupEntries, taskEntries };
    return indexCache;
  }
  // Sidebar grouping and the finder use one machine/path lookup. Resolving a
  // folder must not build the full-text search index for chats or background jobs.
  const machineLabels = new Map(), registeredProjects = new Map();
  let removed = new Set();
  function machineLabel(id) {
    const node = machine(id);
    return machineLabels.get(node) || node;
  }
  function where(item) {
    const path = sessionProjectRoot(item);
    if (!path) return null;
    const node = machine(item.machineId || item.node);
    const key = node + '\0' + path, registered = registeredProjects.get(key);
    if (!registered && (removed.has(key) || isRepairWorktree(path, item))) return null;
    return {key:registered ? 'project:' + registered.id : JSON.stringify([node,path]), name:registered?.name || basename(path), path, node,
      removal: workspaces.config && (registered || {machineId:node,path})};
  }
  function updateWorkspaces(data) {
    if (data.config === workspaces.config && data.machines === workspaces.machines && data.selfId === workspaces.selfId) return;
    const signature = w => JSON.stringify([w.selfId,w.config?.projects,w.config?.removedDirectories,w.machines?.map(m=>[m.id,m.label])]);
    const changed = signature(workspaces) !== signature(data);
    workspaces = {...data};
    workspacesAt = Date.now();
    if (!changed) return;
    machineLabels.clear(); registeredProjects.clear();
    removed = removedProjectKeys(workspaces.config);
    for (const m of workspaces.machines || []) machineLabels.set(m.id,m.label || m.id);
    for (const p of workspaces.config?.projects || []) {
      for (const [id,path] of Object.entries(p.paths || {})) {
        if (path) registeredProjects.set(machine(id) + '\0' + launchProjectPath(path),p);
      }
    }
    if (project) {
      project = where({cwd:project.path,machineId:project.node});
      syncTrigger();
    }
    if (state.type==='sessions') renderList();
  }
  function inProject(p) { return !project || (p && (p.key === project.key || (p.node === project.node && p.path === project.path))); }
  function matchesProject(item) { return !project || inProject(where(item)); }
  function syncTrigger() {
    trigger.querySelector('span').textContent = rt('搜索对话','Search chats','会話を検索');
    trigger.title = rt('搜索对话、问答、标签和项目','Search chats, messages, tags and projects','会話・メッセージ・タグ・プロジェクトを検索');
    trigger.setAttribute('aria-label',trigger.title);
    trigger.querySelector('kbd').textContent = shortcut;
    const globalTrigger = $('#workspace-search');
    globalTrigger.querySelector('span').textContent = tr('搜索', 'Search', '検索');
    globalTrigger.setAttribute('aria-keyshortcuts','Meta+K Control+K');
    globalTrigger.setAttribute('aria-label', tr('搜索对话、项目和问答','Search chats, projects and messages', '会話、プロジェクト、質問と回答を検索'));
    globalTrigger.title = globalTrigger.getAttribute('aria-label') + ' · ' + shortcut;
    trigger.setAttribute('aria-keyshortcuts','Meta+K Control+K');
    clear.hidden = !project || state.type !== 'sessions';
    clear.textContent = project ? project.name + '  ×' : '';
    clear.title = tr('清除项目筛选','Clear project filter', 'プロジェクトの絞り込みを解除');
    clear.setAttribute('aria-label',clear.title + (project ? ' · ' + project.name : ''));
  }
  function scope(value) {
    project = value;
    syncTrigger();
    if (state.type === 'sessions') {
      if (value) resetEngineFilter();
      renderList();
    }
  }
  function draftLocation() {
    return project ? { cwd: project.path, machineId: project.node, workspaceId: project.key.startsWith('project:') ? project.key.slice(8) : '' } : null;
  }
  function buttons(host, pairs, current, select) {
    host.replaceChildren(...pairs.map(([id,label]) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = label;
      b.setAttribute('aria-pressed',String(current === id)); b.onclick = () => { select(id); input.focus(); }; return b;
    }));
  }
  function chrome() {
    input.placeholder=tab==='current' ? tr('搜索这段对话里的消息…','Search this chat…','この会話の質問と回答を検索…')
      : tr('搜索项目、对话、标签或问答…','Search projects, chats, tags or messages…', 'プロジェクト、会話、タグ、質問と回答を検索…');
    input.setAttribute('aria-label',input.placeholder);dialog.setAttribute('aria-label',tr('搜索工作空间','Search workspace', 'ワークスペースを検索'));
    get('[data-close]').setAttribute('aria-label',tr('关闭搜索','Close search', '検索を閉じる'));
    get('[data-key-help]').textContent=tr('↑ ↓ 选择　 ↵ 打开','↑ ↓ Select　 ↵ Open', '↑ ↓ で選択　↵ で開く');
    buttons(get('[data-tabs]'), modes(), tab, id => changeTab(id));
    const manage = get('[data-manage-tags]');
    manage.hidden = tab !== 'tags'; manage.textContent = tr('管理标签','Manage tags', 'タグを管理');
    const tagScope = get('[data-tag-scope]');
    const selected = sessionTagView.available().filter(tag => sessionTagView.selected(tag.id));
    tagScope.hidden = tab==='current' || !selected.length;
    tagScope.replaceChildren(...selected.map(tag => {
      const chip = document.createElement('button');
      chip.type = 'button'; chip.textContent = '#' + tag.name + ' ×';
      chip.setAttribute('aria-label', tr('移除筛选','Remove filter', '絞り込みを解除')+' · '+tag.name);
      chip.onclick = () => selectTag(tag, false);
      return chip;
    }));
    const filters = get('[data-states]'); filters.hidden = tab !== 'tasks';
    if (!filters.hidden) buttons(filters,states(),status,id => { status=id; limit=40; active=0; paint(); chrome(); });
    const chip = get('[data-scope]'); chip.hidden = tab==='current' || !project;
    chip.textContent = project ? project.name + '  ×' : '';
    chip.title = tr('搜索所有项目','Search all projects', 'すべてのプロジェクトを検索');
  }
  function changeTab(id) {
    tab=id; detail=null; limit=40; active=0; chrome(); query(); scheduleTaskRefresh(version);
  }
  function selectTag(tag, fromResult) {
    sessionTagView.toggle(tag.id);
    if (fromResult) input.value = '';
    changeTab(fromResult && tab !== 'tags' ? 'chats' : tab);
    input.focus();
  }
  function query() {
    clearTimeout(timer);
    searchAbort?.abort(); searchAbort = null;
    get('.finder-results').scrollTop = 0;
    const q = input.value.trim(), token = ++queryVersion;
    const wantMessages = !!q && (tab==='messages' || (tab==='all' && !q.startsWith('#')));
    // Live messages may not have reached the transcript index (or its cache) yet.
    if (tab==='current') {
      const before = chat.cursor();
      search = { q, before, local:chat.loaded(q, q ? Infinity : 10), pending:!!q && chat.valid() && !!(before || chat.hasStages()) };
      paint();
      if (search.pending) timer = setTimeout(() => readEarlier(token), 200);
      return;
    }
    const local = chat && wantMessages ? chat.loaded(q,4) : [];
    const cacheKey = q + '\0all';
    const cached = wantMessages ? hitCache.get(cacheKey) : null;
    if (cached && Date.now() - cached.at < HIT_CACHE_TTL) {
      search = { results: [...cached.results], q, local, next: cached.next, unavailable: cached.unavailable, pending: false, fetching: false };
      paint();
      return;
    }
    search = { results:[], q, local, pending: wantMessages };
    paint();
    if (search.pending) timer = setTimeout(() => fetchHits(token), q.length === 1 ? 350 : 200);
  }
  async function readEarlier(token) {
    if (!dialog.open || token !== queryVersion) return;
    const s = search, controller = searchAbort = new AbortController();
    const valid = () => dialog.open && token === queryVersion && !controller.signal.aborted;
    try {
      await chat.earlier(s.q, s.before, hits => {
        if (!hits.length || !valid()) return;
        const visible = s.local.length <= limit;
        s.local.push(...hits);
        if (visible) paint();
      }, controller.signal);
    } catch {
      s.incomplete = true;
    } finally {
      if (searchAbort === controller) searchAbort = null;
      if (valid()) { s.pending = false; paint(); }
    }
  }
  async function jumpLocal(hit) {
    if (search.jumping) return;
    clearTimeout(timer); searchAbort?.abort();
    const s = search, controller = searchAbort = new AbortController();
    s.jumping = true;
    get('.finder-note').textContent = tr('定位中…','Locating…','移動中…');
    try {
      await chat.jump(hit, controller.signal, close);
    } catch {
      if (dialog.open && !controller.signal.aborted) {
        s.jumping = s.pending = false;
        s.jumpError = tr('未能定位消息，请重新搜索','Message not found. Search again.','メッセージが見つかりません。再検索してください。');
        paint();
      }
    }
  }
  async function fetchHits(token) {
    if (!dialog.open || token !== queryVersion || search.fetching) return;
    const s = search; s.fetching=true; s.error='';
    const loadingMore = !!s.next;
    if (loadingMore) { s.pending = true; paint(); }
    searchAbort?.abort();
    const controller = searchAbort = new AbortController();
    const params = new URLSearchParams({q:s.q,engine:'all'});
    if (s.next) params.set('before',s.next);
    try {
      const page = await api('GET','search?' + params, undefined, { signal: controller.signal });
      if (dialog.open && token === queryVersion) {
        s.results.push(...page.results); s.next = page.next; s.unavailable = page.unavailable;
        const cacheKey = s.q + '\0all';
        hitCache.delete(cacheKey);
        hitCache.set(cacheKey, { at: Date.now(), results: [...s.results], next: s.next, unavailable: s.unavailable });
        while (hitCache.size > 30) hitCache.delete(hitCache.keys().next().value);
      }
    } catch (e) {
      if (e?.name !== 'AbortError' && e?.cause?.name !== 'AbortError') s.error = e.message;
    }
    finally {
      if (searchAbort === controller) searchAbort = null;
      s.fetching=false; s.pending=false;
      if (dialog.open && token === queryVersion) paint();
    }
  }
  function highlight(i, scroll = false) {
    const prev = active;
    active = Math.max(0, Math.min(i, options.length-1));
    const prevNode = get('#finder-option-' + prev);
    if (prevNode && prev !== active) prevNode.setAttribute('aria-selected', 'false');
    const nextNode = get('#finder-option-' + active);
    if (nextNode) nextNode.setAttribute('aria-selected', 'true');
    if (!options.length) { input.removeAttribute('aria-activedescendant'); return; }
    input.setAttribute('aria-activedescendant','finder-option-'+active);
    if (scroll) nextNode?.scrollIntoView({block:'nearest'});
  }
  async function go(id, hit) {
    if (selectTarget) { const pick=selectTarget; close(); pick(id); return; }
    close();
    if (state.type !== 'sessions') await switchType('sessions',false,id);
    if (state.type !== 'sessions') return;
    const item = sessions.find(row => row.key === id);
    if (item && !matchesSessionEngine(item)) { resetEngineFilter(); renderList(); }
    await navigate(id, hit);
  }
  function paint() {
    const idx = ensureIndex();
    const previous = options[active]?.key, q = input.value.trim().toLowerCase();
    const words=q.split(/\s+/).filter(Boolean);
    const matches = (...values) => { const hay=values.filter(Boolean).join(' ').toLowerCase(); return words.every(w=>hay.includes(w)); };
    const entries=[], markup=[], notes=tab==='current' ? [] : [...loadNotes], byId = idx.byId;
    const groups = idx.groups;
    const scopedEntries = sessionTagView.filterKey() ? idx.groupEntries.filter(entry => sessionTagView.matches(entry.group)) : idx.groupEntries;
    const scopedIds = scopedEntries === idx.groupEntries ? null : new Set(scopedEntries.flatMap(entry => entry.stages.map(stage => stage.key)));
    const inTags = id => !scopedIds || scopedIds.has(id);
    function excerpt(text) {
      const word = words[0], at = word ? text.toLowerCase().indexOf(word) : -1;
      if (at < 0) return esc(text);
      const end = at + word.length;
      return esc(text.slice(0,at)) + '<mark>' + esc(text.slice(at,end)) + '</mark>' + esc(text.slice(end));
    }
    function row(key,type,title,meta,run) {
      const i=entries.length; entries.push({key,run});
      const message = type === 'chat';
      markup.push(`<div id="finder-option-${i}" role="option" data-i="${i}" class="finder-option"><span class="finder-icon">${icon(type)}</span><span class="finder-copy"><strong${message ? ' class="finder-excerpt"' : ''}>${message ? excerpt(title) : esc(title)}</strong>${meta ? '<small>'+esc(meta)+'</small>':''}</span><span class="finder-enter" aria-hidden="true">↵</span></div>`);
    }
    function section(name,items,max,draw,mode) {
      if (!items.length) return;
      markup.push('<div class="finder-group" role="presentation">'+esc(name)+'</div>');
      items.slice(0,max).forEach(draw);
      if (items.length>max) row('more-'+mode+'-'+name,'arrow',tr('更多','More', 'その他')+' · '+name,'',()=>{
        if (tab==='all' || (mode==='current' && tab!=='current')) changeTab(mode);
        else { limit+=40; paint(); }
      });
    }
    const showLocal = chat?.valid() && (tab==='current' || (inTags(chat.id) && inProject(where(byId.get(chat.id) || {}))));
    const local = showLocal ? search.local : [];
    function drawMessage(hit) {
      const from = hit.role==='user' ? tr('你','You','あなた') : tr('回复','Reply','回答');
      const stage = hit.stage;
      const time = hit.timestamp && new Date(hit.timestamp);
      const when = time && Number.isFinite(time.getTime()) && time.toLocaleString(document.documentElement.lang,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      const meta = [from, when, stage && (stage.machineId || tr('切换前','Prior stage','切り替え前')), hit.checkpoint && tr('检查点','Checkpoint','チェックポイント')].filter(Boolean);
      row('local-'+(stage?.key || '')+'-'+hit.index,'chat',hit.preview,meta.join(' · '),()=>jumpLocal(hit));
    }
    if (tab==='current') {
      if (!chat.valid()) notes.push(tr('对话已切换，请重新打开搜索','Chat changed. Reopen search.','会話が変わりました。検索を開き直してください。'));
      else {
        section(q ? tr('匹配的问答','Matches','検索結果') : tr('最近问答','Recent messages','最近の質問と回答'),local,limit,drawMessage,'current');
        if (search.pending) notes.push(tr('正在搜索更早的消息…','Searching older messages…','以前のメッセージを検索中…'));
        if (search.incomplete) row('retry-current','arrow',tr('部分历史未能读取，点击重试','Some history is unavailable. Retry','一部の履歴を取得できません。再試行'),'',query);
        if (chat.partial()) notes.push(tr('仅有部分对话记录','Only partial history is available','一部の履歴のみ表示しています'));
        if (!q && !local.length) notes.push(tr('暂无问答','No messages yet','メッセージはまだありません'));
      }
    } else if (detail) {
      row('back','arrow',tr('返回任务结果','Back to tasks', 'タスクの結果に戻る'),'',()=>{detail=null;paint();input.focus();});
      markup.push('<div class="finder-detail"><strong>'+esc(clean(detail.prompt) || tr('执行任务','Task', 'タスクを実行'))+'</strong><p>'+esc(detail.error || detail.reason || stateLabel(detail.state))+'</p></div>');
    } else {
      const needProjects = tab==='projects' || (tab==='all' && !project && !q.startsWith('#'));
      if (needProjects) {
        const projects = new Map();
        const addProject = p => { if (p && !projects.has(p.key)) projects.set(p.key, p); };
        for (const entry of scopedEntries) for (const sh of entry.stageHaystacks) addProject(sh.place);
        for (const te of idx.taskEntries) if (inTags(te.sid)) addProject(te.place);
        for (const registered of scopedIds ? [] : workspaces.config?.projects || []) {
          const paths = Object.entries(registered.paths || {}).filter(([, path]) => path);
          const preferred = paths.find(([id]) => id === (workspaces.config.defaultMachine || workspaces.selfId)) || paths[0];
          if (preferred) addProject(where({ machineId: preferred[0], cwd: preferred[1] }));
        }
        const found = [...projects.values()].filter(p => matches(p.name, p.path, machineLabel(p.node)));
        section(tr('切换项目','Switch project', 'プロジェクトを切り替え'), found, tab==='all'?3:limit, p => row('p'+p.key,'folder',p.name,[machineLabel(p.node),p.path].join(' · '),()=>{
          scope(p); input.value=''; changeTab('chats'); input.focus();
        }), 'projects');
      }
      if (tab==='tags' || (tab==='all' && q)) {
        const counts = new Map();
        for (const entry of idx.groupEntries) if (entry.stageHaystacks.some(sh => inProject(sh.place))) {
          for (const tag of entry.tags) counts.set(tag.id, (counts.get(tag.id) || 0) + 1);
        }
        const found = sessionTagView.available().filter(tag => matches('#'+tag.name));
        section(tr('标签','Tags', 'タグ'), found, tab==='all'?3:limit, tag => {
          const count = counts.get(tag.id) || 0;
          const meta = (sessionTagView.selected(tag.id) ? tr('已选 · ','Selected · ', '選択済み · ') : '') + count + tr(' 个对话',' chats', ' 件の会話');
          row('tag-'+tag.id, 'tag', tag.name, meta, () => selectTag(tag,true));
        }, 'tags');
        if (tab==='tags' && !sessionTagView.available().length && !loading) notes.push(tr('还没有标签，可在「管理标签」中新建。','No tags yet. Choose Manage tags to create one.', 'タグはまだありません。「タグを管理」で作成できます。'));
      }
      if (tab==='all' || tab==='chats' || (tab==='tags' && scopedIds && !q)) {
        let matchedEntries = scopedEntries.filter(entry => entry.stageHaystacks.some(sh => inProject(sh.place) && words.every(w => sh.haystack.includes(w))));
        if (words.length) {
          const scoreOf = entry => {
            const t = entry.titleLower;
            if (t === q) return 120;
            if (t.startsWith(q)) return 100;
            if (words.every(w => t.includes(w))) return 60;
            if (t.includes(words[0])) return 30;
            if (entry.tagLower && words.every(w => entry.tagLower.includes(w))) return 15;
            return 0;
          };
          matchedEntries = matchedEntries.map((entry, pos) => ({ entry, pos, score: scoreOf(entry) }))
            .sort((a, b) => b.score - a.score || a.pos - b.pos)
            .map(item => item.entry);
        }
        section(scopedIds?tr('符合标签的对话','Matching chats', 'タグに一致する会話'):q?tr('对话','Chats', '会話'):tr('最近对话','Recent chats', '最近の会話'), matchedEntries, tab==='all'?5:limit, entry => {
          const s = entry.group;
          row('c'+s.key,'sessions',entry.titleClean||tr('图片对话','Image conversation', '画像を含む会話'),
            [entry.primaryPlace?.name,machineLabel(s.machineId),engineLabel(s.engine||'claude',true),...entry.tagTokens].filter(Boolean).join(' · '),()=>go(s.key));
        }, 'chats');
      }
      if ((project || selectTarget) && tab==='chats' && (!q || selectTarget)) row('new-project-chat','plus',tr('在此项目新建对话','New chat in this project', 'このプロジェクトで会話を開始'),project?.name || '',async ()=>{
        if (selectTarget) { const pick=selectTarget; close(); pick(null); return; }
        close();
        if (state.type!=='sessions') await switchType('sessions',false);
        if (state.type==='sessions') openNewChat();
      });
      if (tab==='messages' || tab==='all') {
        section(chatLabel(),local,3,drawMessage,'current');
        const hits=(search.results || []).filter(h=>inTags(h.session) && inProject(where(byId.get(h.session) || {cwd:h.project,machineId:h.machineId}))
          && !(h.session===chat?.id && local.some(m=>m.role===h.role && (m.timestamp || '')===(h.ts || '') && h.snippet.includes(m.snippet.replace(/\s+/g,' ')))));
        section(tr('问答内容','Messages', '質問と回答の内容'),hits,tab==='all'?4:limit,h=>row('h'+h.key,'chat',h.snippet,
          [h.role==='user'?tr('提问','Question', '質問'):tr('回答','Answer', '回答'),clean(byId.get(h.session)?.name)||basename(h.project||''),machineLabel(h.machineId)].filter(Boolean).join(' · '),()=>go(h.session,h)),'messages');
        if (search.next && !search.pending && hits.length <= (tab==='all'?4:limit)) row('more-hits','arrow',tr('继续查找问答','Load more messages', '質問と回答をさらに検索'),'',()=>fetchHits(queryVersion));
        if (search.pending) notes.push(tr('正在搜索问答…','Searching messages…', '質問と回答を検索中…'));
        if (search.error) row('retry','arrow',tr('重试问答搜索','Retry message search', '検索を再試行'),search.error,()=>fetchHits(queryVersion));
        if (search.unavailable?.length) notes.push(tr('未能搜索','Unavailable', '検索できませんでした')+' · '+search.unavailable.join('、'));
      }
      if (tab==='tasks' || (tab==='all' && q && !q.startsWith('#'))) {
        const found = idx.taskEntries.filter(te => inTags(te.sid) && inProject(te.place) && (tab!=='tasks'||!status||te.group===status) && words.every(w => te.haystack.includes(w)));
        notes.push(...taskNotes);
        section(monitorTitle(), found.filter(te => te.monitor), tab==='all'?3:limit, te => {
          const t = te.task, source = byId.get(te.sid);
          const when = t.state === 'started' || t.state === 'deadline_passed' || t.state === 'recorded'
            ? t.expiresAt && tr('预计到期', 'Due', '終了予定') + ' ' + new Date(t.expiresAt).toLocaleString(document.documentElement.lang)
            : t.updatedAt && new Date(t.updatedAt).toLocaleString(document.documentElement.lang);
          row('monitor-'+t.machineId+'-'+te.sid+'-'+t.id, 'inspector', t.description || tr('后台监控','Background monitor','バックグラウンドモニター'),
            [te.label, when, t.id, machineLabel(t.machineId), source?.name || te.sid].filter(Boolean).join(' · '), () => go(te.sid));
        }, 'tasks');
        section(tr('执行记录','Task history', '実行履歴'), found.filter(te => !te.monitor), tab==='all'?4:limit, te => {
          const t = te.task, p = te.place, id = t.sessionId || (byId.has(te.sid) ? te.sid : '');
          row('t'+t.id,'terminal',clean(t.prompt) || tr('执行任务','Task', 'タスクを実行'),
            [stateLabel(t.state),p?.name,t.error || t.reason || (t.createdAt && new Date(t.createdAt).toLocaleString(document.documentElement.lang))].filter(Boolean).join(' · '),
            ()=>{ if(id) return go(id,t.prompt ? {session:id,role:'user',snippet:t.prompt.replace(/\s+/g,' ').trim().slice(0,140),ts:new Date(t.createdAt || 0).toISOString(),messageId:t.messageId} : null); detail=t;paint(); });
        }, 'tasks');
      }
    }
    if (search.jumpError) notes.push(search.jumpError);
    if (loading && tab!=='current') notes.push(tr('正在读取记录…','Loading records…', '履歴を読み込み中…'));
    if (!entries.length && !search.pending && !notes.length) notes.unshift(tab==='messages'&&!q?tr('输入关键词搜索提问和回答','Type to search questions and answers', '質問と回答のキーワードを入力'):tr('没有匹配结果','No matches', '一致する結果はありません'));
    options=entries;list.innerHTML=markup.join('');
    if (!search.jumping) get('.finder-note').textContent=notes.join(' · ');
    const ix=options.findIndex(o=>o.key===previous);highlight(ix>=0?ix:0);
  }
  let taskSnapshot;
  const recentMonitorReads = new Map();
  let monitorSearchAbort;
  function applyTasks(v) {
    taskSnapshot = v;
    const monitors = [...(v.monitors || [])];
    if (!Array.isArray(v.monitors) || v.monitorsUnavailable?.length || v.unavailable?.length) {
      const known = new Set(monitors.map(row => JSON.stringify([row.sessionId,row.id])));
      for (const view of [...cachedViews(), ...recentMonitorReads.values()]) {
        for (const item of view.monitorRows || []) {
          const key = JSON.stringify([view.sessionId,item.id]);
          if (known.has(key)) continue;
          known.add(key);
          monitors.push({ ...item, sessionId:view.sessionId, machineId:view.monitorMachineId || view.machineId, engine:'claude' });
        }
      }
    }
    tasks = [...(v.items || []), ...monitors.map(t => ({ ...t, kind:'monitor' }))];
    if (!Array.isArray(v.monitors)) { taskNotes = [tr('面板更新期间，仅显示已读取的会话监控','Showing available session receipts while the panel updates','更新中は取得済みの会話モニターを表示します')]; return; }
    const missing = [...new Set([...(v.unavailable || []), ...(v.monitorsUnavailable || [])])];
    taskNotes = missing.length ? [tr('部分任务记录暂不可读','Some task records are unavailable','一部のタスク履歴を取得できません')+' · '+missing.join('、')] : [];
  }
  async function readLegacyMonitors(rev) {
    if (loading || !taskSnapshot || tab !== 'tasks' || !dialog.open || monitorSearchAbort) return;
    const missing = new Set(taskSnapshot.monitorsUnavailable || []);
    if (Array.isArray(taskSnapshot.monitors) && !missing.size) return;
    const controller = monitorSearchAbort = new AbortController();
    try {
      // While upgrading, the old panel can still serve the recent tool receipts of active chats.
      const active = sessions.filter(s => s.running && s.engine === 'claude' && (!missing.size || missing.has(s.machineId) || missing.has(machineLabel(s.machineId))));
      for (const session of active.slice(0,8)) {
        const cached = recentMonitorReads.get(session.key);
        if (cached && Date.now() - cached.at < 60000) continue;
        if (controller.signal.aborted || rev !== version || tab !== 'tasks') break;
        try {
          const page = await api('GET', 'sessions/'+encodeURIComponent(session.key)+'/messages?source=transcript&limit=12', null, {signal:controller.signal});
          if (controller.signal.aborted || rev !== version) break;
          const monitorRows = conversations.chatMonitors(cached?.monitorRows, page);
          recentMonitorReads.delete(session.key);
          recentMonitorReads.set(session.key, { sessionId:session.key, machineId:session.machineId, monitorRows, at:Date.now() });
          while (recentMonitorReads.size > 8) recentMonitorReads.delete(recentMonitorReads.keys().next().value);
          if (tab === 'tasks') { applyTasks(taskSnapshot); paint(); }
        } catch { /* Partial results stay visible, and a later refresh retries. */ }
      }
    } finally { if (monitorSearchAbort === controller) monitorSearchAbort = null; }
  }
  function scheduleTaskRefresh(rev) {
    clearTimeout(taskTimer);
    if (rev !== version || !dialog.open || tab !== 'tasks' || loading) return;
    readLegacyMonitors(rev);
    taskTimer = setTimeout(async () => {
      if (!document.hidden) {
        try {
          const v = await api('GET','tasks');
          if (rev === version && tab === 'tasks') { applyTasks(v); paint(); }
        } catch {
          if (rev === version && tab === 'tasks') { taskNotes = [tr('刷新失败，显示上次记录','Refresh failed. Showing previous records.','更新できないため前回の履歴を表示しています')]; paint(); }
        }
      }
      if (rev === version) scheduleTaskRefresh(rev);
    }, 15000);
  }
  async function open(mode='all') {
    if (dialog.open) { input.focus(); return; }
    chat = state.type==='sessions' ? currentChat() : null;
    const rev=++version; active=0; options=[]; status=''; detail=null; limit=40; tab=mode;
    loading=true; loadNotes=[]; input.value='';
    if (state.type==='sessions' && state.items.length) sessions=state.items;
    dialog.showModal(); chrome(); query(); input.focus();
    const reads=[
      ['sessions?cachedPeers=1','sessions',v=>{sessions=v.items;if(sessionTagView.sync(v.sessionTags)){if(state.type==='sessions')renderList();chrome();}}],
      ['tasks','tasks',applyTasks],
      ...(Date.now() - workspacesAt < 60000 && workspaces.machines ? [] : [['workspaces','workspaces',updateWorkspaces]]),
    ];
    await Promise.all(reads.map(async ([ep,key,apply])=>{
      try { const result=await api('GET',ep); if(rev===version) { apply(result); paint(); } }
      catch { if(rev===version) loadNotes.push(({sessions:tr('对话暂不可读','Chats unavailable', '会話を取得できません'),tasks:tr('任务暂不可读','Tasks unavailable', 'タスクを取得できません'),workspaces:tr('项目配置暂不可读','Projects unavailable', 'プロジェクトの設定を取得できません')})[key]); }
    }));
    if (dialog.open && rev===version) {loading=false;paint();scheduleTaskRefresh(rev);}
  }
  function close() { selectTarget=null; if(dialog.open) dialog.close(); }
  dialog.addEventListener('close',()=>{
    if (dialog.open) return;
    selectTarget=null;
    monitorSearchAbort?.abort(); monitorSearchAbort=null; ++version; ++queryVersion;
    clearTimeout(taskTimer); clearTimeout(timer); searchAbort?.abort(); searchAbort=null;
    chat=null; search={}; options=[]; list.replaceChildren();
  });
  dialog.addEventListener('keydown',e=>{
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (!e.isComposing && e.keyCode !== 229) { e.preventDefault(); close(); }
  });
  dialog.addEventListener('click',e=>{ if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();} });
  function onQueryInput(e) {
    if (e.isComposing || input.value.trim() === search.q) return;
    detail=null; active=0; options=[]; limit=40; query();
  }
  input.addEventListener('input', onQueryInput);
  input.addEventListener('compositionend', onQueryInput);
  input.onkeydown=e=>{
    if(e.isComposing || e.keyCode===229)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();highlight(active+(e.key==='ArrowDown'?1:-1),true);}
    if(e.key==='Enter' && options[active]){e.preventDefault();options[active].run();}
  };
  list.onclick=e=>{const item=e.target.closest('[data-i]');if(item)options[Number(item.dataset.i)]?.run();};
  get('[data-manage-tags]').onclick = () => sessionTagView.open(null, null, () => {
    chrome(); paint(); get('[data-manage-tags]').focus();
  }, () => conversations.sessionGroups(sessions));
  get('[data-close]').onclick=close;
  get('[data-scope]').onclick=()=>{scope(null);chrome();paint();input.focus();};
  clear.onclick=()=>{scope(null);trigger.focus();};
  const openFinder = () => openParent ? openParent() : open();
  trigger.onclick = openFinder;
  $('#workspace-search').onclick = openFinder;
  document.addEventListener('keydown',e=>{
    if (e.isComposing || e.altKey || e.shiftKey || !(e.metaKey||e.ctrlKey) || e.key.toLowerCase()!=='k') return;
    if (!dialog.open && (document.querySelector('dialog[open]') || $('#modal').style.display==='flex')) return;
    e.preventDefault();
    if (dialog.open) close(); else openFinder();
  });
  return {open,close,pick(callback){selectTarget=callback;return open('chats');},matchesProject,syncTrigger,draftLocation,where,machineLabel,updateWorkspaces,
    refreshMonitors() { if (dialog.open && taskSnapshot) { applyTasks(taskSnapshot); paint(); } }, refreshTags() { if (dialog.open) { chrome(); paint(); } }};
}
