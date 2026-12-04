// Folder membership is shared by the panel. Expansion belongs to this page instance.
function createSessionLibrary({ api, rt, icon, tags, changed, dragged, endDrag, notify, paintRow }) {
  let catalog = { revision:-1, folders:[], marks:{}, locations:{} };
  const expanded = new Set(), limits = new Map(), batchSize = 80;
  let mode = localStorage.getItem('panel-session-grouping') === 'tags' ? 'tags' : 'list';
  const keys = item => tags.keys(item);
  function sync(next) {
    if (!next || next.revision < catalog.revision) return false;
    // Old nodes may still update a timestamp without incrementing the catalog revision.
    if (next.revision === catalog.revision && JSON.stringify(next.marks) === JSON.stringify(catalog.marks)) return false;
    catalog = next;
    return true;
  }
  function location(item) {
    const key = keys(item).find(id => Object.hasOwn(catalog.locations,id));
    return key ? catalog.locations[key] : null;
  }
  function isFavorite(item) {
    return catalog.revision < 0 ? !!item.favoriteAt : keys(item).some(id => Object.hasOwn(catalog.marks,id));
  }
  async function edit(input) {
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
    host.replaceChildren(modes,action);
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
    name.name = 'name'; name.maxLength = 48; name.autocomplete = 'off'; name.value = folder?.name || '';
    const nameLabel = document.createElement('label');
    nameLabel.textContent = rt('文件夹名称','Folder name','フォルダー名'); nameLabel.append(name);
    let select;
    if (item) {
      const label = document.createElement('label');
      label.textContent = rt('目标文件夹','Destination folder','移動先');
      select = document.createElement('select'); select.name = 'folder';
      const current = location(item);
      for (const folder of catalog.folders) select.add(new Option(folder.name,folder.id));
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
        const note = document.createElement('p'); note.textContent = rt('对话和收藏标记都会保留。','Your conversations and favorites will be kept.','会話とお気に入りは保持されます。');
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
        : {action:folder ? 'rename' : 'create',id:folder?.id,name:name.value,sessions};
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
    toggle.onclick = () => { if (expanded.has(key)) expanded.delete(key); else expanded.add(key); draw(); };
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
  function layout(items,fragment,makeRow) {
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
    const favorites = [], ordinary = [];
    for (const item of items) {
      const folderId = location(item), favorite = isFavorite(item);
      if (favorite) favorites.push(item);
      if (folderId) add(folderId,item);
      if (!favorite && !folderId) ordinary.push(item);
    }
    fragment.append(group({key:'favorites',label:rt('收藏','Favorites','お気に入り'),glyph:'bookmark',count:favorites.length,
      onOpen:body=>appendRows(body,favorites,'favorites',makeRow),onDrop:item=>edit({action:'favorite',sessions:keys(item)})}));
    for (const folder of catalog.folders) {
      const rows = buckets.get(folder.id) || [], key = 'folder:'+folder.id;
      fragment.append(group({key,label:folder.name,glyph:'folder',count:rows.length,onEdit:()=>folderDialog({folder}),
        onOpen:body=>appendRows(body,rows,key,makeRow),onDrop:item=>edit({action:'move',id:folder.id,sessions:keys(item)})}));
    }
    return ordinary;
  }
  return { sync, toolbar, layout, isFavorite, mode:()=>mode, choose:item=>folderDialog({item}),
    setFavorite:(item,enabled)=>edit({action:enabled ? 'favorite' : 'remove',sessions:keys(item)}).catch(e=>notify(e.message)) };
}
