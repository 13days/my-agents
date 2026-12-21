// Folder membership is shared by the panel. Only explicit open/close choices persist in this browser.
function createSessionLibrary({ api, rt, icon, tags, changed, dragged, endDrag, notify, paintRow, activeId = null,
  conversations, projectOf, machineName, engineName, matchesStage, anchorPanelMenu, saveWorkspaces, sharing }) {
  let catalog = ConversationState.sessionFolderCatalog();
  const expansionKey = 'panel-session-expansion';
  const preferences = new Map(), expanded = new Set(), limits = new Map(), batchSize = 80;
  let mode = 'list';
  try {
    if (localStorage.getItem('panel-session-grouping') === 'tags') mode = 'tags';
    const saved = JSON.parse(localStorage.getItem(expansionKey) || '{}');
    for (const [key, open] of Object.entries(saved)) {
      if ((key === 'projects' || key === 'shared' || /^(folder|tag|project):/.test(key)) && typeof open === 'boolean') preferences.set(key, open);
    }
  } catch { /* Storage can be unavailable or contain an invalid preference. */ }
  function saveExpansion() {
    try { localStorage.setItem(expansionKey, JSON.stringify(Object.fromEntries(preferences))); }
    catch { /* Keep the in-memory choice when browser storage is full. */ }
  }
  const keys = item => tags.keys(item);
  function isOpen(key) {
    return preferences.get(key) ?? (key === 'folder:' + catalog.defaultFolderId || expanded.has(key));
  }
  function toggleGroup(key, draw) {
    preferences.set(key, !isOpen(key));
    saveExpansion();
    draw();
  }
  function sync(next) {
    if (!next || next.revision < catalog.revision) return false;
    next = ConversationState.sessionFolderCatalog(next);
    if (next.revision === catalog.revision && JSON.stringify(next.locations) === JSON.stringify(catalog.locations) && JSON.stringify(next.folders) === JSON.stringify(catalog.folders)) {
      return false;
    }
    if (next.revision >= 0) {
      const current = new Set(next.folders.map(folder => 'folder:' + folder.id));
      let removed = false;
      for (const folder of catalog.folders) {
        const key = 'folder:' + folder.id;
        if (current.has(key)) continue;
        expanded.delete(key); limits.delete(key);
        if (preferences.delete(key)) removed = true;
      }
      if (removed) saveExpansion();
    }
    catalog = next;
    return true;
  }
  function location(item) {
    const assigned = keys(item).map(id=>catalog.locations[id]).filter(Boolean);
    return assigned.find(id=>id !== catalog.defaultFolderId) || assigned[0] || (catalog.revision < 0 && item.favoriteAt ? catalog.defaultFolderId : null);
  }
  function folderName(folder) {
    return folder.translations ? rt(folder.name,folder.translations.en,folder.translations.ja) : folder.name;
  }
  async function edit(input, reveal = false) {
    const target = input.id;
    if (input.action === 'move' && input.id === catalog.defaultFolderId) input = {...input,id:''};
    const next = await api('POST','session-folders',input);
    const updated = sync(next);
    if (reveal && catalog.folders.some(f=>f.id===target)) {
      preferences.set('folder:'+target,true); saveExpansion();
    }
    if (updated || reveal) changed(true);
  }
  function button(label, glyph) {
    const b = document.createElement('button');
    b.type = 'button'; b.title = label; b.setAttribute('aria-label',label);
    if (glyph) b.innerHTML = icon(glyph); else b.textContent = label;
    return b;
  }
  function toolbar(host, visible) {
    host.hidden = !visible;
    if (!visible) return;
    const modes = host.querySelector('.library-modes');
    modes.setAttribute('aria-label',rt('对话分组','Group conversations','会話の分類'));
    for (const b of modes.querySelectorAll('button')) {
      const value = b.dataset.libraryMode;
      b.textContent = value === 'list' ? rt('列表','List','リスト') : rt('按标签','By tag','タグ別');
      b.setAttribute('aria-pressed',String(value === mode));
      b.onclick = () => {
        if (mode === value) return;
        mode = value;
        try { localStorage.setItem('panel-session-grouping',mode); } catch { /* Page only. */ }
        toolbar(host,true); changed(); b.focus({preventScroll:true});
      };
    }
    const label = mode === 'list' ? rt('新建文件夹','New folder','フォルダーを作成') : rt('管理标签','Manage tags','タグを管理');
    const action = host.querySelector('.library-tool');
    action.dataset.libraryAction = mode;
    action.title = label; action.setAttribute('aria-label',label);
    action.innerHTML = icon(mode === 'list' ? 'folderPlus' : 'tag');
    const text = document.createElement('span'); text.textContent = label; action.append(text);
    action.onclick = () => mode === 'list' ? folderDialog({}) : tags.open(null);
  }
  function folderDialog({folder,item} = {}) {
    const d = document.createElement('dialog');
    d.className = 'session-dialog library-dialog';
    const form = document.createElement('form'), heading = document.createElement('h3');
    heading.id = 'session-folder-title';
    heading.textContent = item ? rt('移到文件夹','Move to folder','フォルダーに移動') : folder ? rt('编辑文件夹','Edit folder','フォルダーを編集') : rt('新建文件夹','New folder','フォルダーを作成');
    d.setAttribute('aria-labelledby',heading.id);
    form.append(heading);
    const name = document.createElement('input');
    name.name = 'name'; name.maxLength = 48; name.autocomplete = 'off'; name.value = folder ? folderName(folder) : '';
    const nameLabel = document.createElement('label');
    nameLabel.textContent = rt('文件夹名称','Folder name','フォルダー名'); nameLabel.append(name);
    let select;
    if (item) {
      const label = document.createElement('label');
      label.textContent = rt('目标文件夹','Destination folder','移動先');
      select = document.createElement('select'); select.name = 'folder';
      const current = location(item);
      for (const folder of catalog.folders) select.add(new Option(folderName(folder),folder.id));
      select.add(new Option(rt('＋ 新建文件夹','＋ New folder','＋ 新しいフォルダー'),'@new'));
      if (current) {
        select.add(new Option(rt('移出文件夹','Remove from folder','フォルダーから外す'),''));
        select.value = current;
      }
      label.append(select); form.append(label);
      const update = () => { nameLabel.hidden = select.value !== '@new'; name.required = !nameLabel.hidden; if (name.required) name.focus(); };
      select.onchange = update; update();
    } else name.required = true;
    form.append(nameLabel);
    const error = document.createElement('p'); error.className = 'session-dialog-error'; error.setAttribute('role','alert');
    const footer = document.createElement('div'); footer.className = 'session-dialog-footer';
    const cancel = button(rt('取消','Cancel','キャンセル')); cancel.className = 'btn'; cancel.onclick = () => d.close();
    const save = button(rt('保存','Save','保存')); save.type = 'submit'; save.className = 'btn primary';
    let deleting = false;
    if (folder) {
      const remove = button(rt('删除文件夹','Delete folder','フォルダーを削除')); remove.className = 'btn library-delete';
      remove.onclick = () => {
        deleting = true; name.required = false; nameLabel.hidden = true; remove.hidden = true;
        heading.textContent = remove.title;
        const note = document.createElement('p'); note.textContent = rt('里面的对话会回到列表。','Its conversations will return to the list.','会話は一覧に戻ります。');
        heading.after(note); save.textContent = remove.title; save.setAttribute('aria-label',remove.title); save.focus();
      };
      footer.append(remove);
    }
    footer.append(cancel,save); form.append(error,footer); d.append(form); document.body.append(d);
    d.onclose = () => d.remove();
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      const sessions = item ? keys(item) : [];
      const input = deleting ? {action:'delete',id:folder.id} : item && select.value !== '@new' ? {action:select.value ? 'move' : 'unfile',id:select.value,sessions}
        : {action:folder ? 'rename' : 'create',id:folder?.id,name:folder && name.value === folderName(folder) ? folder.name : name.value,sessions};
      save.disabled = true;
      try { await edit(input); d.close(); } catch (e) { if (d.open) error.textContent = e.message; }
      finally { save.disabled = false; }
    };
    d.showModal(); (select || name).focus();
  }
  function folderActions(folder) {
    const name = folderName(folder);
    const addLabel = rt('添加对话','Add conversation','会話を追加');
    const fixed = folder.id === catalog.defaultFolderId;
    const trigger = button((fixed ? addLabel : rt('文件夹操作','Folder actions','フォルダーの操作'))+' · '+name, fixed ? 'plus' : 'more');
    trigger.className = 'library-group-edit';
    if (fixed) {
      trigger.onclick = () => pickConversation(folder);
      return trigger;
    }
    return actionMenu(trigger,name,[
      [addLabel,()=>pickConversation(folder)],
      [rt('编辑文件夹','Edit folder','フォルダーを編集'),()=>folderDialog({folder})]
    ]);
  }
  function actionMenu(trigger,name,choices) {
    const menu = document.createElement('div');
    menu.className = 'session-menu-actions library-folder-menu';
    menu.popover = 'auto';
    trigger.popoverTargetElement = menu;
    menu.setAttribute('role','group');
    menu.setAttribute('aria-label',name);
    menu.onbeforetoggle = event => {
      if (event.newState !== 'open') return;
      const rect = anchorPanelMenu(menu,trigger);
      const above = rect.bottom > innerHeight / 2;
      menu.style.top = above ? 'auto' : rect.bottom + 4 + 'px';
      menu.style.bottom = above ? innerHeight - rect.top + 4 + 'px' : 'auto';
      menu.style.right = Math.max(8,innerWidth - rect.right) + 'px';
    };
    for (const [label,action,danger] of choices) {
      const choice = button(label);
      if (danger) choice.className = 'danger';
      choice.onclick = () => { menu.hidePopover(); trigger.focus({preventScroll:true}); action(); };
      menu.append(choice);
    }
    menu.firstElementChild.autofocus = true;
    const fragment = document.createDocumentFragment();
    fragment.append(trigger,menu);
    return fragment;
  }

  const deleteLabel = () => rt('删除项目','Delete project','プロジェクトを削除');
  function projectActions(project,label) {
    const trigger = button(rt('项目操作','Project actions','プロジェクトの操作')+' · '+label,'more');
    trigger.className = 'library-group-edit';
    return actionMenu(trigger,project.name,[
      [deleteLabel(),()=>removeProject(project.removal,project.name),true]
    ]);
  }
  function removeProject(target,name,{save = saveWorkspaces, unlink} = {}) {
    const d = document.createElement('dialog');
    d.className = 'session-dialog library-dialog project-removal';
    d.setAttribute('aria-labelledby','project-removal-title');
    d.setAttribute('aria-describedby','project-removal-note');
    d.innerHTML = '<h3 id="project-removal-title"></h3><ul></ul><p id="project-removal-note"></p><p class="session-dialog-error" role="alert"></p><div class="session-dialog-footer"></div>';
    d.querySelector('h3').textContent = unlink
      ? rt('移除「'+name+'」在此电脑的映射？','Unlink “'+name+'” on this computer?','このマシンで「'+name+'」の割り当てを解除しますか？')
      : rt('删除「'+name+'」？','Delete “'+name+'”?','「'+name+'」を削除しますか？');
    const paths = unlink ? {[unlink.id]:target.paths[unlink.id]} : target.paths || {[target.machineId]:target.path};
    for (const [machine,path] of Object.entries(paths)) {
      const row = document.createElement('li'), value = document.createElement('bdi');
      value.dir = 'ltr'; value.textContent = path;
      row.append(unlink?.label || machineName(machine),value);
      d.querySelector('ul').append(row);
    }
    const effect = target.id
      ? rt('将移除以上目录映射，外部 Agent 将无法再通过此项目访问。','These mappings will be removed. External agents will lose access through this project.','上記の割り当てを解除します。外部 Agent はこのプロジェクト経由でアクセスできなくなります。')
      : rt('此目录将从项目列表和推荐中移除。','This folder will no longer appear in projects or suggestions.','このフォルダーをプロジェクト一覧と候補から外します。');
    d.querySelector('p').textContent = unlink
      ? rt('仅解除此目录的关联。其他电脑的映射、文件和对话都会保留。','Only this folder is unlinked. Other mappings, files and chats are kept.','このフォルダーの割り当てのみ解除します。他のマシンの割り当て、ファイル、会話は保持されます。')
      : effect + rt('文件、对话和运行中的任务都会保留。可在「新对话」中重新添加。',
      ' Files, chats and running tasks are kept. Add the project again from New chat.',
      'ファイル、会話、実行中のタスクは保持されます。「新しい会話」から再追加できます。');
    const cancel = button(rt('取消','Cancel','キャンセル')), remove = button(unlink ? rt('移除映射','Unlink folder','割り当てを解除') : deleteLabel());
    cancel.className = 'btn'; cancel.onclick = () => d.close();
    remove.className = 'btn danger';
    d.oncancel = event => { if (remove.disabled) event.preventDefault(); };
    d.onclose = () => d.remove();
    remove.onclick = async () => {
      if (remove.disabled) return;
      const error = d.querySelector('[role=alert]');
      error.textContent = '';
      cancel.disabled = remove.disabled = true;
      try {
        if (unlink) await save();
        else {
          await save({removeProject:target});
          const key = 'project:' + (target.id || JSON.stringify([target.machineId,target.path]));
          limits.delete(key); preferences.delete(key); saveExpansion();
        }
        d.close();
        if (save === saveWorkspaces) {
          (document.querySelector('#list [data-group-key="projects"] > header button') || document.querySelector('#conversation-search-open'))?.focus({preventScroll:true});
        }
      } catch (e) {
        error.textContent = e.message;
        cancel.disabled = remove.disabled = false;
        cancel.focus();
      }
    };
    d.lastChild.append(cancel,remove); document.body.append(d); d.showModal(); cancel.focus();
  }

  function pickConversation(folder) {
    const d = document.createElement('dialog');
    d.className = 'session-dialog library-dialog library-picker';
    d.setAttribute('aria-labelledby','library-picker-title');
    d.innerHTML = '<form><h3 id="library-picker-title"></h3><input type="search" autocomplete="off"><div class="library-options"></div><p class="library-origin" aria-live="polite"></p><p class="session-dialog-error" role="alert"></p><div class="session-dialog-footer"></div></form>';
    const form = d.firstChild, search = form.querySelector('input'), list = form.querySelector('.library-options');
    const note = form.querySelector('.library-origin'), error = form.querySelector('[role=alert]');
    const name = folderName(folder);
    form.querySelector('h3').textContent = rt('添加对话到「'+name+'」','Add a conversation to “'+name+'”','「'+name+'」に会話を追加');
    search.placeholder = rt('搜索对话、项目、电脑或引擎','Search by chat, project, computer or engine','会話、プロジェクト、マシン、エンジンを検索');
    search.setAttribute('aria-label',search.placeholder);
    const cancel = button(rt('取消','Cancel','キャンセル')); cancel.className = 'btn'; cancel.onclick = () => d.close();
    const addLabel = rt('添加','Add','追加');
    const save = button(addLabel); save.className = 'btn primary'; save.type = 'submit';
    form.lastElementChild.append(cancel,save);
    const folders = new Map(catalog.folders.map(f=>[f.id,folderName(f)]));
    const fold = s => s.normalize('NFKC').toLowerCase();
    const candidates = [];
    for (const item of conversations()) {
      const from = location(item);
      if (from === folder.id) continue;
      const stages = item.stages || [item];
      const title = item.name || item.key;
      const sub = [projectOf(item)?.name, machineName(item.machineId), engineName(item.engine), folders.get(from)].filter(Boolean).join(' · ');
      const text = stages.flatMap(s=>[s.name,s.key,s.repository,s.cwd,s.machineId,s.engine,projectOf(s)?.name]);
      candidates.push({item,from,title,sub,words:fold([title,sub,...text].join(' '))});
    }
    let selected, saving = false;
    function select(row, choice) {
      selected = row;
      list.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed','false');
      choice?.setAttribute('aria-pressed','true');
      const from = folders.get(row?.from);
      note.textContent = from ? rt('将从「'+from+'」移入此文件夹。','This will move the chat from “'+from+'”.','「'+from+'」から移動します。') : '';
      save.textContent = from ? rt('移入','Move','移動') : addLabel;
      save.title = save.textContent; save.setAttribute('aria-label',save.textContent);
      save.disabled = !row;
      error.textContent = '';
    }
    function render() {
      select(null);
      const terms = fold(search.value).trim().split(/\s+/);
      const matches = candidates.filter(row=>terms.every(word=>row.words.includes(word)));
      list.replaceChildren();
      list.scrollTop = 0;
      if (!matches.length) {
        list.textContent = candidates.length ? rt('没有匹配的对话','No matching conversations','一致する会話がありません') :
          rt('暂无可添加的对话','No conversations to add','追加できる会話はありません');
        return;
      }
      appendRows(list,matches,null,row=>{
        const choice = button(row.title);
        choice.className = 'library-candidate';
        choice.removeAttribute('aria-label');
        choice.setAttribute('aria-pressed','false');
        const title = document.createElement('span'), sub = document.createElement('small');
        title.textContent = row.title; sub.textContent = row.sub;
        choice.replaceChildren(title,sub);
        choice.onclick = () => select(row,choice);
        return choice;
      });
    }
    list.onkeydown = e => {
      if (!['ArrowUp','ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling || search;
      next?.focus();
    };
    search.oninput = render;
    search.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); list.querySelector('button')?.focus(); }
      if (e.key === 'Enter') { e.preventDefault(); list.querySelector('button')?.click(); if (selected) save.focus(); }
    };
    form.onsubmit = async e => {
      e.preventDefault();
      if (!selected || saving) return;
      saving = true; form.inert = true;
      try {
        await edit({action:'move',id:folder.id,sessions:keys(selected.item)},true);
        d.close();
      } catch (err) { error.textContent = err.message; }
      finally { saving = false; form.inert = false; }
    };
    d.oncancel = e => { if (saving) e.preventDefault(); };
    d.onclose = () => d.remove();
    render(); document.body.append(d); d.showModal(); search.focus();
  }
  function group({key,label,glyph,count,onOpen,folder,project,onDrop}) {
    const section = document.createElement('section'), header = document.createElement('div'), body = document.createElement('div');
    section.className = 'library-group'; section.dataset.groupKey = key; header.className = 'library-group-head'; body.className = 'library-group-body';
    const toggle = button(label); toggle.className = 'library-group-toggle';
    toggle.innerHTML = icon('disclosure') + icon(glyph);
    const title = document.createElement('span'), n = document.createElement('small');
    title.textContent = label; n.textContent = count; title.className = 'library-group-name'; toggle.append(title,n);
    header.append(toggle);
    if (folder) header.append(folderActions(folder));
    if (project?.removal) header.append(projectActions(project,label));
    section.append(header,body);
    const draw = () => {
      const open = isOpen(key);
      toggle.setAttribute('aria-expanded',String(open)); body.hidden = !open;
      body.replaceChildren();
      if (open) {
        onOpen(body);
        if (!body.childElementCount) {
          const note = document.createElement('span'); note.className = 'library-empty';
          note.textContent = onDrop ? rt('将对话拖到这里','Drop a conversation here','会話をここにドラッグ') : rt('暂无对话','No conversations','会話はありません');
          body.append(note);
        }
      }
    };
    toggle.onclick = () => toggleGroup(key,draw);
    if (onDrop) {
      header.ondragover = e => {
        if (!dragged()) return;
        e.preventDefault(); e.dataTransfer.dropEffect = 'move'; header.classList.add('drop-target');
      };
      header.ondragleave = e => { if (!header.contains(e.relatedTarget)) header.classList.remove('drop-target'); };
      header.ondrop = e => {
        const item = dragged(); if (!item) return;
        e.preventDefault(); e.stopPropagation(); header.classList.remove('drop-target'); endDrag();
        onDrop(item).catch(error => notify(error.message));
      };
    }
    draw(); return section;
  }
  function appendRows(body,items,key,makeRow) {
    function append(start,limit) {
      for (const item of items.slice(start,limit)) {
        const row = makeRow(item); body.append(row);
        const session = row.classList.contains('session-row') && row.querySelector('[data-sid]');
        if (session) paintRow(session);
      }
      if (items.length <= limit) return;
      const more = button(rt('显示更多','Show more','さらに表示'));
      more.className = 'library-show-more';
      more.onclick = () => { more.remove(); if (key) limits.set(key,limit+batchSize); append(limit,limit+batchSize); };
      body.append(more);
    }
    append(0,limits.get(key) || batchSize);
  }
  function projectSection(items,makeRow) {
    // Project navigation is a second view of the same sessions, independent
    // of their manual folder. Do not build rows until a project is expanded.
    const key = 'projects';
    const section = document.createElement('section'), header = document.createElement('header'), body = document.createElement('div');
    section.dataset.groupKey = key;
    const toggle = button(rt('项目','Projects','プロジェクト'));
    toggle.className = 'library-section-title library-group-toggle';
    toggle.insertAdjacentHTML('beforeend',icon('disclosure'));
    header.append(toggle); section.append(header,body);
    function draw() {
      const open = isOpen(key);
      toggle.setAttribute('aria-expanded',String(open));
      body.replaceChildren(); body.hidden = !open;
      if (!open) return;
      const byProject = new Map(), names = new Map(), hosts = new Map();
      for (const item of items) {
        const seen = new Set();
        for (const stage of item.stages || [item]) {
          if (!matchesStage(stage)) continue;
          const place = projectOf(stage);
          if (!place || seen.has(place.key)) continue;
          seen.add(place.key);
          if (!byProject.has(place.key)) {
            byProject.set(place.key,{...place,rows:[],last:0});
            names.set(place.name,(names.get(place.name)||0)+1);
            const host = place.name+'\0'+place.node;
            hosts.set(host,(hosts.get(host)||0)+1);
          }
          const project = byProject.get(place.key);
          project.rows.push(item);
          project.last = Math.max(project.last,Number(item.last)||0);
        }
      }
      const entries = [...byProject.values()].sort((a,b)=>b.last-a.last);
      appendRows(body,entries,key,project=>{
        const id = project.key.startsWith('project:') ? project.key : 'project:'+project.key;
        let label = project.name;
        if (hosts.get(project.name+'\0'+project.node)>1) label = project.path;
        if (names.get(project.name)>1) label += ' · '+machineName(project.node);
        const section = group({key:id,label,glyph:'folder',count:project.rows.length,project,
          onOpen:host=>appendRows(host,project.rows,id,makeRow)});
        section.querySelector('.library-group-toggle').title = [project.name,machineName(project.node),project.path].join(' · ');
        return section;
      });
    }
    toggle.onclick = () => toggleGroup(key,draw);
    draw();
    return section;
  }
  function caption(label) {
    const heading = document.createElement('h3');
    heading.className = 'library-section-title'; heading.textContent = label;
    return heading;
  }
  // Guest grants are deliberately outside the editable folders, local session IDs and drag targets.
  function appendShared(fragment) {
    if (!sharing) return;
    const {rows,manage,pending,filtered} = sharing();
    if (!rows.length && filtered && !pending) return;
    const key = 'shared';
    if (rows.length) expanded.add(key);
    const section = group({key,label:rt('共享','Shared','共有'),glyph:'collaboration',count:rows.length,
      onOpen:body=>appendRows(body,rows,key,entry=>{
        const row = document.createElement('div'), open = button(entry.title);
        row.className = 'session-row';
        open.className = 'item shared-item';
        open.replaceChildren();
        const name = document.createElement('span'), tag = document.createElement('small');
        name.textContent = entry.title;
        tag.textContent = entry.label;
        open.setAttribute('aria-label',entry.title+' · '+entry.label);
        open.append(name,tag);
        if (entry.ownerId) open.dataset.sharedOwner = entry.ownerId;
        open.onclick = entry.open;
        if (entry.selected) {
          open.classList.add('active');
          open.setAttribute('aria-current','true');
        }
        row.append(open);
        return row;
      })});
    const more = button(rt('管理共享','Manage sharing','共有を管理'),'more');
    more.className = 'library-group-edit';
    more.setAttribute('aria-haspopup','dialog');
    more.onclick = manage;
    const toggle = section.querySelector('.library-group-toggle');
    if (!rows.length) {
      section.dataset.empty = 'true';
      toggle.removeAttribute('aria-expanded');
      toggle.setAttribute('aria-haspopup','dialog');
      toggle.onclick = manage;
      section.lastChild.hidden = true;
    }
    if (pending) {
      const label = rt(`${pending} 项分享请求待确认`,`${pending} shared chat requests to review`,`共同作業の確認待ち：${pending} 件`);
      const badge = document.createElement('span');
      badge.className = 'shared-pending';
      badge.dataset.pending = badge.textContent = String(pending);
      badge.title = label;
      more.setAttribute('aria-description',label);
      toggle.querySelector('.library-group-name').after(badge);
    }
    section.firstChild.append(more);
    fragment.append(section);
  }
  function layout(items,fragment,makeRow) {
    const buckets = new Map();
    const add = (id,item) => { if (!buckets.has(id)) buckets.set(id,[]); buckets.get(id).push(item); };
    if (mode === 'tags') {
      appendShared(fragment);
      for (const item of items) {
        const labels = tags.forItem(item);
        if (!labels.length) add('',item);
        for (const tag of labels) add(tag.id,item);
      }
      for (const tag of [...tags.available(),{id:'',name:rt('未打标签','Untagged','タグなし')}]) {
        const rows = buckets.get(tag.id) || [];
        if (!rows.length) continue;
        const key = 'tag:'+tag.id;
        fragment.append(group({key,label:tag.name,glyph:'tag',count:rows.length,onOpen:body=>appendRows(body,rows,key,makeRow)}));
      }
      return [];
    }
    const ordinary = [], pinned = [];
    for (const item of items) {
      const id = location(item);
      if (id) add(id,item); else if (item.pinnedAt) pinned.push(item); else ordinary.push(item);
    }
    const currentId = activeId?.() || '';
    for (const folder of catalog.folders) {
      const rows = buckets.get(folder.id) || [], key = 'folder:'+folder.id;
      if (currentId && preferences.get(key) !== false) {
        const at = rows.findIndex(item => item.key === currentId || keys(item).includes(currentId));
        if (at >= 0) {
          expanded.add(key);
          if (at >= (limits.get(key) || batchSize)) limits.set(key, (Math.floor(at / batchSize) + 1) * batchSize);
        }
      }
      fragment.append(group({key,label:folderName(folder),glyph:'folder',count:rows.length,folder,
        onOpen:body=>appendRows(body,rows,key,makeRow),onDrop:item=>edit({action:'move',id:folder.id,sessions:keys(item)})}));
    }
    appendShared(fragment);
    if (pinned.length) {
      const section = document.createElement('section');
      section.append(caption(rt('置顶','Pinned','固定済み')));
      appendRows(section,pinned,'pinned',makeRow);
      fragment.append(section);
    }
    const hasProjects = projectOf && items.some(item=>(item.stages || [item]).some(stage=>matchesStage(stage) && projectOf(stage)));
    if (hasProjects) fragment.append(projectSection(items,makeRow));
    if (ordinary.length && (items.length !== ordinary.length || hasProjects)) fragment.append(caption(rt('最近','Recent','最近')));
    return ordinary;
  }
  return { sync, toolbar, layout, removeProject, mode:()=>mode, choose:item=>folderDialog({item}) };
}

// Recent visits are scoped to this browser tab. Advance the cursor before starting
// a load so slower responses cannot swallow a newer click or rewrite its history.
function createSessionVisitHistory(host, {icon, rt, current, title, open}) {
  const visits = [];
  let cursor = -1;
  const controls = [...host.querySelectorAll('button')].map(button => {
    const back = button.dataset.libraryNav === 'back';
    const target = () => back ? (current() ? cursor - 1 : cursor) : cursor + 1;
    button.innerHTML = icon('disclosure');
    button.onclick = () => {
      const index = target();
      if (!visits[index]) return;
      cursor = index;
      open(visits[index]);
    };
    return {button, back, target};
  });
  function sync() {
    host.setAttribute('aria-label', rt('对话访问历史','Conversation history','会話の閲覧履歴'));
    for (const {button, back, target} of controls) {
      const id = visits[target()], name = id && title(id);
      const label = back
        ? (name ? rt(`返回「${name}」`,`Back to “${name}”`,`「${name}」に戻る`) : rt('返回上一个对话','Back to previous chat','前の会話に戻る'))
        : (name ? rt(`前往「${name}」`,`Forward to “${name}”`,`「${name}」に進む`) : rt('前进到下一个对话','Forward to next chat','次の会話に進む'));
      button.title = label;
      button.setAttribute('aria-label', label);
      // Keep keyboard focus on the arrow when it reaches the end of the history.
      button.setAttribute('aria-disabled', String(!id));
      button.tabIndex = id ? 0 : -1;
    }
  }
  return {
    sync,
    record(id) {
      if (!id || id === visits[cursor]) return;
      visits.splice(cursor + 1, Infinity, id);
      if (visits.length > 50) visits.shift();
      cursor = visits.length - 1;
    },
    updateId(previous, id) {
      for (let i = 0; i < visits.length;) {
        if (visits[i] === previous) visits[i] = id;
        if (visits[i] && visits[i] !== visits[i - 1]) { i++; continue; }
        visits.splice(i, 1);
        if (i <= cursor) cursor--;
      }
      sync();
    },
  };
}

// The rail follows rendered user articles. Older pages keep only text and offsets
// until a jump actually needs the corresponding conversation history.
function createInputNavigator(box, view, { api, rt, loadOlderChat, settleChatScroll }) {
  const transcript = box.firstElementChild;
  const nav = document.createElement('nav');
  nav.className = 'input-navigator';
  nav.innerHTML = `<button type="button" class="input-rail" aria-expanded="false"></button>
    <section hidden><label><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg>
    <input type="search" autocomplete="off" spellcheck="false"><small></small></label>
    <div class="input-results"></div><footer role="status" hidden></footer></section>`;
  box.after(nav);
  const rail = nav.firstElementChild, panel = nav.lastElementChild;
  const search = panel.querySelector('input'), count = panel.querySelector('small');
  const list = panel.querySelector('.input-results'), status = panel.querySelector('footer');
  let older = [], loaded = [], matches = [], before, sessionId, current = -1, cursor = -1;
  let enterTimer, leaveTimer, frame, request, compact, pinned = false, jumping = false;

  function track() {
    frame = 0;
    if (!box.isConnected || !loaded.length) return;
    const line = box.getBoundingClientRect().top + box.clientHeight * .32;
    let lo = 0, hi = loaded.length;
    if (box.scrollHeight - box.clientHeight - box.scrollTop <= 2) lo = hi;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (loaded[mid].node.getBoundingClientRect().top <= line) lo = mid + 1;
      else hi = mid;
    }
    const active = loaded[Math.max(0, lo - 1)].index;
    if (active === current) return;
    current = active;
    paintRail(Math.max(0, lo - 1));
    if (!panel.hidden && !search.value) select(matches.findIndex(item => item.index === active));
  }
  function paintRail(position = Math.max(0, loaded.findIndex(item => item.index === current))) {
    const ticks = Math.min(26, Math.max(1, loaded.length + older.length));
    if (rail.childElementCount !== ticks) rail.innerHTML = '<i></i>'.repeat(ticks);
    const n = older.length + position;
    const tick = Math.round(n * (rail.childElementCount - 1) / Math.max(1, older.length + loaded.length - 1));
    rail.querySelector('.active')?.classList.remove('active');
    rail.children[tick]?.classList.add('active');
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(track); }
  function refresh() {
    const title = rt('我的消息','My messages','自分のメッセージ');
    rail.setAttribute('aria-label', title);
    nav.setAttribute('aria-label', title);
    search.placeholder = rt('筛选你的消息','Filter your messages','自分のメッセージを検索');
    search.setAttribute('aria-label', search.placeholder);
    const start = view.historyBefore || 0;
    if (sessionId !== view.sessionId) {
      request?.abort(); request = null; older = []; before = start; sessionId = view.sessionId;
    }
    before = Math.min(before ?? start, start);
    older = older.filter(row => row.index < start);
    const nodes = transcript.querySelectorAll(':scope > article.chat-message');
    loaded = ConversationState.inputIndex(Array.from(nodes, node => node.classList.contains('user')
      ? node.querySelector('.chat-message-body')?.timing || {} : {}), start);
    for (const row of loaded) row.node = nodes[row.index - start];
    nav.hidden = !loaded.length && !start;
    current = -1; paintRail(); schedule();
    if (!panel.hidden && !jumping) render();
  }
  function select(i) {
    const old = list.children[cursor];
    old?.removeAttribute('aria-current');
    cursor = i;
    const row = list.children[i];
    if (!row) return;
    row.setAttribute('aria-current', 'true');
    const top = row.offsetTop, bottom = top + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }
  function notice(text) { status.textContent = text; status.hidden = !text; }
  function render(prepend = null) {
    const query = search.value.trim().toLowerCase(), rows = prepend || [...older, ...loaded];
    const fragment = document.createDocumentFragment(), added = [];
    // Keep existing buttons alive during a pointer click, and preserve the
    // visible row even if the user has scrolled away from the active turn.
    const anchor = prepend && list.firstElementChild;
    const top = anchor && anchor.offsetTop - list.scrollTop;
    rows.forEach((row, i) => {
      const text = row.text || rt('[图片]', '[Image]', '[画像]');
      if (!text.toLowerCase().includes(query)) return;
      const button = document.createElement('button');
      button.type = 'button'; button.inputRow = row;
      const number = document.createElement('small'), label = document.createElement('span'), time = document.createElement('time');
      number.textContent = i + 1;
      label.textContent = text.slice(0, 200); button.title = text.slice(0, 500);
      const at = new Date(row.timestamp);
      if (row.timestamp && Number.isFinite(at.getTime())) {
        time.textContent = at.toTimeString().slice(0, 5);
        time.title = at.toLocaleString();
      }
      button.append(number, label, time); fragment.append(button); added.push(row);
    });
    if (anchor) {
      if (prepend.length) {
        for (const button of list.children) {
          const number = button.firstElementChild;
          number.textContent = Number(number.textContent) + prepend.length;
        }
      }
      list.prepend(fragment);
      matches = added.concat(matches);
      cursor += added.length;
    } else {
      list.replaceChildren(fragment);
      matches = added;
    }
    const total = older.length + loaded.length;
    count.textContent = query ? matches.length + ' / ' + total : total;
    notice(request ? rt('正在读取更早的消息…','Loading earlier messages…','以前のメッセージを読み込み中…') :
      matches.length ? '' : rt('没有匹配的消息','No matching messages','一致するメッセージはありません'));
    if (anchor) list.scrollTop = anchor.offsetTop - top;
    else {
      const active = matches.findIndex(item => item.index === current);
      select(active >= 0 ? active : matches.length - 1);
    }
  }
  async function history() {
    if (!before || request || !sessionId) return;
    const controller = request = new AbortController();
    render([]);
    try {
      while (before && box.isConnected && request === controller) {
        const end = before;
        // Mixed-version panels may include large image attachments. Keep
        // those pages small and wait for one response before fetching the next.
        const limit = compact ? 160 : 20;
        const data = await api('GET', 'sessions/' + encodeURIComponent(sessionId) + '/messages?view=inputs&limit=' + limit + '&before=' + end, null, {signal:controller.signal});
        if (request !== controller || !box.isConnected) return;
        if (!Number.isInteger(data.historyBefore) || data.historyBefore < 0 || data.historyBefore >= end) throw Error();
        // Rolling upgrades may still return ordinary transcript pages.
        compact = Array.isArray(data.inputs);
        const page = data.inputs || ConversationState.inputIndex(data.messages, data.historyBefore);
        const batch = page.filter(row => row.index < before);
        older = batch.concat(older);
        before = Math.min(before, data.historyBefore);
        if (!before) request = null;
        paintRail();
        render(batch);
        if (before) await new Promise(resolve => setTimeout(resolve, 32));
      }
    } catch {
      if (request !== controller) return;
      request = null; render([]);
      notice(rt('部分历史未加载，重新打开可重试','Some history is missing. Reopen to retry.','一部の履歴を取得できません。再度開いてください。'));
    } finally {
      if (request === controller) request = null;
    }
  }
  function close() {
    clearTimeout(enterTimer); clearTimeout(leaveTimer);
    request?.abort(); request = null; pinned = false; jumping = false;
    panel.hidden = true; rail.setAttribute('aria-expanded','false');
    search.value = ''; list.replaceChildren(); matches = [];
  }
  function open(focus) {
    if (!box.isConnected) return;
    clearTimeout(leaveTimer);
    if (panel.hidden) {
      panel.hidden = false; rail.setAttribute('aria-expanded','true');
      track(); render(); history();
    }
    if (focus) { pinned = true; search.focus({preventScroll:true}); }
  }
  async function jump(row) {
    if (!row || jumping) return;
    pinned = jumping = true;
    request?.abort(); request = null;
    while (jumping && box.isConnected && view.historyBefore > row.index) {
      notice(rt('正在定位消息…','Locating message…','メッセージを検索中…'));
      const start = view.historyBefore;
      await loadOlderChat(view);
      if (view.historyBefore === start) break;
    }
    if (!jumping || !box.isConnected) return;
    refresh();
    const target = loaded.find(item => item.index === row.index && item.text === row.text)?.node;
    if (!target) {
      jumping = false;
      notice(rt('记录已变化，请重新选择','History changed. Select again.','履歴が変更されました。再選択してください。'));
      return;
    }
    close();
    settleChatScroll(box, false);
    // Offscreen articles use estimated heights. Keep the chosen input in
    // place while adjacent rows unpack, yielding immediately to user scrolling.
    const events = new AbortController();
    function align() {
      if (!target.isConnected) return stop();
      const delta = target.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight * .16;
      if (Math.abs(delta) > 1) box.scrollTop += delta;
    }
    const observer = new ResizeObserver(align);
    function stop() { observer.disconnect(); events.abort(); }
    for (const type of ['wheel','pointerdown','touchstart','keydown']) box.parentElement.addEventListener(type, stop, {signal:events.signal, passive:true});
    observer.observe(transcript);
    align();
    setTimeout(stop, 800);
    target.classList.add('search-hit');
    setTimeout(() => target.classList.remove('search-hit'), 1800);
  }
  rail.onpointerenter = e => { if (e.pointerType === 'mouse') enterTimer = setTimeout(() => open(false), 110); };
  rail.onclick = () => pinned ? close() : open(true);
  nav.onpointerleave = () => {
    clearTimeout(enterTimer);
    if (!pinned) leaveTimer = setTimeout(close, 220);
  };
  nav.onpointerenter = () => clearTimeout(leaveTimer);
  search.onfocus = () => { pinned = true; history(); };
  search.oninput = () => render();
  nav.onkeydown = e => {
    if (e.isComposing || panel.hidden) return;
    if (e.key === 'Escape') { close(); rail.focus({preventScroll:true}); }
    else if (e.target === search && e.key === 'Enter') jump(matches[cursor]);
    else if (e.target === search && ['ArrowUp','ArrowDown'].includes(e.key)) select(Math.max(0, Math.min(matches.length - 1, cursor + (e.key === 'ArrowUp' ? -1 : 1))));
    else return;
    e.preventDefault(); e.stopPropagation();
  };
  list.onclick = e => jump(e.target.closest('button')?.inputRow);
  box.closest('.chat-shell').addEventListener('pointerdown', e => { if (!panel.hidden && !nav.contains(e.target)) close(); });
  box.addEventListener('scroll', schedule, {passive:true});
  new MutationObserver(refresh).observe(transcript, {childList:true});
  refresh();
  return {close, refresh};
}
