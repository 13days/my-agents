// Folder membership is shared by the panel. Expansion belongs to this page instance.
function createSessionLibrary({ api, rt, icon, tags, changed, dragged, endDrag, notify, paintRow, activeId = null }) {
  let catalog = ConversationState.sessionFolderCatalog();
  const expanded = new Set(), userCollapsed = new Set(), limits = new Map(), batchSize = 80;
  let mode = localStorage.getItem('panel-session-grouping') === 'tags' ? 'tags' : 'list';
  const keys = item => tags.keys(item);
  function ensureDefaultOpen() {
    if (catalog.defaultFolderId) {
      const defKey = 'folder:' + catalog.defaultFolderId;
      if (!userCollapsed.has(defKey)) expanded.add(defKey);
    }
  }
  ensureDefaultOpen();
  function sync(next) {
    if (!next || next.revision < catalog.revision) return false;
    next = ConversationState.sessionFolderCatalog(next);
    if (next.revision === catalog.revision && JSON.stringify(next.locations) === JSON.stringify(catalog.locations) && JSON.stringify(next.folders) === JSON.stringify(catalog.folders)) {
      ensureDefaultOpen();
      return false;
    }
    catalog = next;
    ensureDefaultOpen();
    return true;
  }
  function location(item) {
    const assigned = keys(item).map(id=>catalog.locations[id]).filter(Boolean);
    return assigned.find(id=>id !== catalog.defaultFolderId) || assigned[0] || (catalog.revision < 0 && item.favoriteAt ? catalog.defaultFolderId : null);
  }
  function folderName(folder) {
    return folder.translations ? rt(folder.name,folder.translations.en,folder.translations.ja) : folder.name;
  }
  async function edit(input) {
    if (input.action === 'move' && input.id === catalog.defaultFolderId) input = {...input,id:''};
    const next = await api('POST','session-folders',input);
    if (sync(next)) changed(true);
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
    const modes = document.createElement('div');
    modes.className = 'library-modes'; modes.setAttribute('role','group');
    modes.setAttribute('aria-label',rt('对话分组','Group conversations','会話の分類'));
    for (const [value,label] of [['list',rt('列表','List','リスト')],['tags',rt('按标签','By tag','タグ別')]]) {
      const b = button(label); b.dataset.libraryMode = value;
      b.setAttribute('aria-pressed',String(value === mode));
      b.onclick = () => {
        if (mode === value) return;
        mode = value; localStorage.setItem('panel-session-grouping',mode);
        toolbar(host,true); changed(); host.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
      };
      modes.append(b);
    }
    const label = mode === 'list' ? rt('新建文件夹','New folder','フォルダーを作成') : rt('管理标签','Manage tags','タグを管理');
    const action = button(label, mode === 'list' ? 'folderPlus' : 'tag');
    const text = document.createElement('span'); text.textContent = label; action.append(text);
    action.className = 'library-tool'; action.dataset.libraryAction = mode;
    action.onclick = () => mode === 'list' ? folderDialog({}) : tags.open(null);
    host.replaceChildren(modes, action);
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
  function group({key,label,glyph,count,onOpen,onEdit,onDrop}) {
    const section = document.createElement('section'), header = document.createElement('div'), body = document.createElement('div');
    section.className = 'library-group'; section.dataset.groupKey = key; header.className = 'library-group-head'; body.className = 'library-group-body';
    const toggle = button(label); toggle.className = 'library-group-toggle';
    toggle.innerHTML = icon('disclosure') + icon(glyph);
    const title = document.createElement('span'), n = document.createElement('small');
    title.textContent = label; n.textContent = count; title.className = 'library-group-name'; toggle.append(title,n);
    header.append(toggle);
    if (onEdit) {
      const more = button(rt('编辑文件夹','Edit folder','フォルダーを編集')+' · '+label,'more');
      more.className = 'library-group-edit'; more.onclick = onEdit; header.append(more);
    }
    section.append(header,body);
    const draw = () => {
      const open = expanded.has(key);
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
    toggle.onclick = () => {
      if (expanded.has(key)) { expanded.delete(key); userCollapsed.add(key); }
      else { expanded.add(key); userCollapsed.delete(key); }
      draw();
    };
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
        const row = makeRow(item); body.append(row); paintRow(row.querySelector('[data-sid]'));
      }
      if (items.length <= limit) return;
      const more = button(rt('显示更多','Show more','さらに表示'));
      more.className = 'library-show-more';
      more.onclick = () => { more.remove(); limits.set(key,limit+batchSize); append(limit,limit+batchSize); };
      body.append(more);
    }
    append(0,limits.get(key) || batchSize);
  }
  function layout(items,fragment,makeRow,revealCurrent) {
    const buckets = new Map();
    const add = (id,item) => { if (!buckets.has(id)) buckets.set(id,[]); buckets.get(id).push(item); };
    if (mode === 'tags') {
      for (const item of items) {
        const labels = tags.forItem(item);
        if (!labels.length) add('',item);
        for (const tag of labels) add(tag.id,item);
      }
      for (const tag of [...tags.available(),{id:'',name:rt('未打标签','Untagged','タグなし')}]) {
        const rows = buckets.get(tag.id) || [];
        if (!rows.length) continue;
        const key = 'tag:'+tag.id;
        fragment.append(group({key,label:tag.name,glyph:'tag',count:rows.length,onOpen:body=>appendRows(body,rows,key,item=>makeRow(item,tag.id))}));
      }
      return [];
    }
    const ordinary = [];
    for (const item of items) {
      const id = location(item);
      if (id) add(id,item); else ordinary.push(item);
    }
    ensureDefaultOpen();
    const currentId = activeId?.() || '';
    for (const folder of catalog.folders) {
      const rows = buckets.get(folder.id) || [], key = 'folder:'+folder.id;
      if (currentId && (revealCurrent || !userCollapsed.has(key))) {
        const at = rows.findIndex(item => item.key === currentId || keys(item).includes(currentId));
        if (at >= 0) {
          userCollapsed.delete(key);
          expanded.add(key);
          if (at >= (limits.get(key) || batchSize)) limits.set(key, (Math.floor(at / batchSize) + 1) * batchSize);
        }
      }
      fragment.append(group({key,label:folderName(folder),glyph:'folder',count:rows.length,onEdit:folder.id === catalog.defaultFolderId ? null : ()=>folderDialog({folder}),
        onOpen:body=>appendRows(body,rows,key,makeRow),onDrop:item=>edit({action:'move',id:folder.id,sessions:keys(item)})}));
    }
    return ordinary;
  }
  return { sync, toolbar, layout, mode:()=>mode, choose:item=>folderDialog({item}) };
}

// Recent visits are scoped to this browser tab. Advance the cursor before starting
// a load so slower responses cannot swallow a newer click or rewrite its history.
function createSessionVisitHistory(host, {icon, rt, current, title, open}) {
  const visits = [];
  let cursor = -1;
  const controls = [...host.querySelectorAll('button')].map(button => {
    const back = button.dataset.libraryNav === 'back';
    const target = () => back ? (current() ? cursor - 1 : cursor) : cursor + 1;
    button.innerHTML = icon('arrow');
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
