'use strict';

// Tags belong to a conversation, including its earlier execution stages.
function createSessionTagView({ api, rt, esc, icon, groups, changed }) {
  const trigger = document.querySelector('#conversation-search-open');
  const clear = document.querySelector('#session-tag-clear');
  let revision = -1, tags = [], bySession = new Map(), tagSignature = '', automation = {};
  const filters = new Set();
  const fold = text => text.normalize('NFKC').trim().toLowerCase();
  function keys(item) {
    return [...new Set([item.pinKey || item.previousSessionId || item.key, ...(item.stages || [item]).map(stage => stage.key)])];
  }
  function forItem(item) {
    const found = new Set();
    for (const key of keys(item)) for (const tag of bySession.get(key) || []) found.add(tag);
    return [...found];
  }
  function matches(item) {
    if (!filters.size) return true;
    const ids = new Set(forItem(item).map(tag => tag.id));
    return [...filters].every(id => ids.has(id));
  }
  function sync(snapshot) {
    if (!snapshot || snapshot.revision < revision) return false;
    const nextTags = (snapshot.tags || []).slice().sort((a,b) => Number(!!a.auto) - Number(!!b.auto) || a.name.localeCompare(b.name));
    const sig = JSON.stringify(nextTags.map(t => [t.id, t.name, !!t.auto, t.sessions.length, t.sessions[0] || '', t.sessions[t.sessions.length - 1] || '']));
    if (snapshot.revision === revision && sig === tagSignature) return false;
    revision = snapshot.revision;
    automation = snapshot.automation || {};
    tagSignature = sig;
    tags = nextTags;
    bySession = new Map();
    for (const tag of tags) for (const key of tag.sessions) {
      if (!bySession.has(key)) bySession.set(key, []);
      bySession.get(key).push(tag);
    }
    const ids = new Set(tags.map(tag => tag.id));
    for (const id of filters) if (!ids.has(id)) filters.delete(id);
    chrome();
    return true;
  }
  function chrome() {
    const names = tags.filter(tag => filters.has(tag.id)).map(tag => tag.name);
    clear.hidden = !names.length;
    clear.textContent = names.join(' + ') + '  ×';
    clear.title = rt('清除标签筛选', 'Clear tag filters', '絞り込みを解除');
    clear.setAttribute('aria-label', clear.title + ' ' + names.join('、'));
  }
  function clearFilters() { filters.clear(); chrome(); changed(); }
  clear.onclick = () => { clearFilters(); trigger.focus(); };
  function toggle(id) {
    if (filters.has(id)) filters.delete(id); else filters.add(id);
    chrome(); changed();
  }

  function tone(tag) { const n = parseInt(tag.id.slice(0,2),16); const idx = Number.isNaN(n) ? [...tag.id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) : n; return ['accent2','green','orange','muted'][idx % 4]; }
  function dot(tag) { return '<i aria-hidden="true" class="tag-dot" style="--tag-color:var(--'+tone(tag)+')"></i>'; }

  function open(item = null, permanentKey = null, onClose, rows = groups) {
    const dialog = document.createElement('dialog');
    dialog.className = 'session-dialog tag-dialog';
    dialog.setAttribute('aria-labelledby', 'session-tag-title');
    dialog.innerHTML = '<header><div><h3 id="session-tag-title"></h3><p class="tag-context"></p></div><button type="button" class="tag-close" data-close>×</button></header>' +
      '<div class="tag-query"><input type="search" maxlength="48" autocomplete="off"><button type="button" class="btn" data-create hidden></button></div>' +
      '<label class="tag-automation" data-topic-automation hidden><span><strong></strong><small></small></span><input type="checkbox" role="switch"></label>' +
      '<div class="tag-options"></div><p class="session-dialog-error" role="alert" hidden></p>' +
      '<footer><button type="button" class="tag-view-switch"></button><button type="button" class="btn primary" data-done></button></footer>';
    document.body.append(dialog);
    const el = s => dialog.querySelector(s), query = el('input'), options = el('.tag-options'), add = el('[data-create]');
    const base = item ? 'assign' : 'manage';
    let mode = base, editor = null, busy = false;
    function report(message) {
      const error = el('[role=alert]'); error.textContent = message; error.hidden = !message;
    }
    function focusQuery() { query.focus({ preventScroll: true }); }
    async function save(input, after) {
      if (busy) return;
      busy = true; report('');
      const focus = document.activeElement?.dataset.focus;
      dialog.setAttribute('aria-busy', 'true');
      dialog.inert = true;
      try {
        if (input.sessions?.length && permanentKey) {
          const key = await permanentKey();
          item = { ...item, key };
          input.sessions = keys(item);
          permanentKey = null;
        }
        sync(await api('POST', 'session-tags', input));
        changed();
        after?.();
      } catch (error) { report(error.message); }
      finally {
        busy = false; dialog.inert = false; dialog.removeAttribute('aria-busy');
        if (dialog.open) {
          paint();
          const target = focus && [...options.querySelectorAll('[data-focus]')].find(button => button.dataset.focus === focus);
          (target || options.querySelector('input[data-name]') || query).focus({ preventScroll:true });
        }
      }
    }
    const auto = el('[data-topic-automation]'), toggleAutomation = auto.querySelector('input');
    toggleAutomation.onchange = () => save({action:'configureTopics', enabled:toggleAutomation.checked});
    function paintAutomation() {
      auto.hidden = mode !== 'manage' || typeof automation.enabled !== 'boolean';
      toggleAutomation.checked = !!automation.enabled;
      auto.querySelector('strong').textContent = rt('AI 自动标签','AI topic tags','AI 自動タグ');
      const used = automation.used, limit = automation.dailyLimit;
      auto.querySelector('small').textContent = !automation.enabled
        ? rt('按你的提问整理新旧对话，优先复用已有标签。','Group new and past chats by your questions, reusing existing tags.','過去と新しい会話を質問から分類し、既存タグを優先します。')
        : (automation.lastError ? rt('模型暂未返回有效标签，将重试。','Waiting to retry the model. ','モデルの再試行を待っています。') : '') +
          rt(`已检查 ${automation.reviewed} 个对话 · 今日分析 ${used}/${limit}`,`Reviewed ${automation.reviewed} chats · Today ${used}/${limit}`,`確認済み ${automation.reviewed} 件 · 本日 ${used}/${limit}`);
    }
    function create() {
      const name = query.value.trim();
      if (!name || add.hidden) return;
      save({ action:'create', name, sessions:mode === 'assign' ? keys(item) : [] }, () => { query.value = ''; });
    }
    function edit(id, action) {
      editor = { id, action, value:tags.find(tag => tag.id === id).name };
      report(''); paint();
      const input = options.querySelector('[data-name]');
      if (input) { input.focus(); input.select(); } else options.querySelector('[data-cancel]').focus();
    }
    function finishEdit() {
      editor = null; report(''); paint(); focusQuery();
    }
    let paintedRevision;
    function paint() {
      paintedRevision = revision;
      const manage = mode === 'manage', assign = mode === 'assign';
      paintAutomation();
      el('h3').textContent = manage ? rt('管理标签','Manage tags','タグを管理') : rt('编辑会话标签','Edit conversation tags','会話のタグを編集');
      const context = el('.tag-context');
      context.textContent = manage ? '' : item.name;
      context.hidden = !context.textContent;
      query.placeholder = rt('查找或新建标签…','Find or create a tag…','検索または新規作成…');
      query.setAttribute('aria-label',query.placeholder);
      const search = fold(query.value);
      const found = tags.filter(t => fold(t.name).includes(search));
      add.hidden = !search || tags.some(t => fold(t.name) === search);
      add.textContent = rt('新建','Create','作成');
      const assigned = new Set(item ? forItem(item).map(t => t.id) : []);
      const counts = new Map();
      if (!assign) for (const group of rows()) for (const tag of forItem(group)) counts.set(tag.id, (counts.get(tag.id) || 0) + 1);
      options.replaceChildren();
      for (const tag of found) {
        const row = document.createElement('div'); row.className = 'tag-option';
        if (manage && editor?.id === tag.id) {
          const rename = editor.action === 'rename';
          row.classList.add('tag-edit-row');
          row.innerHTML = (rename ? '<input data-name maxlength="48" aria-label="'+esc(rt('标签名称','Tag name','タグ名'))+'">' :
            '<span>'+esc(rt('从所有会话移除「'+tag.name+'」？','Remove “'+tag.name+'” from all chats?','すべての会話から「'+tag.name+'」を削除しますか？'))+'</span>') +
            '<button type="button" class="btn" data-cancel>'+esc(rt('取消','Cancel','キャンセル'))+'</button><button type="button" class="btn '+(rename?'primary':'danger')+'" data-save>'+esc(rename?rt('保存','Save','保存'):rt('删除','Delete','削除'))+'</button>';
          const input = row.querySelector('input');
          if (input) {
            input.value = editor.value;
            input.oninput = () => { editor.value = input.value; };
            input.onkeydown = event => { if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) row.querySelector('[data-save]').click(); };
          }
          row.querySelector('[data-cancel]').onclick = finishEdit;
          row.querySelector('[data-save]').onclick = () => save({ action:editor.action, id:tag.id, name:editor.value }, () => { editor=null; });
        } else {
          const choice = document.createElement(manage ? 'div' : 'label'); choice.className = 'tag-choice';
          choice.innerHTML = (manage ? '' : '<input type="checkbox">') + dot(tag) + '<span>' + esc(tag.name) + '</span>';
          choice.title = tag.name; row.append(choice);
          if (!assign) {
            const n = document.createElement('small'); n.textContent = String(counts.get(tag.id) || 0); choice.append(n);
          }
          if (tag.auto) {
            const badge = document.createElement('small'); badge.className = 'route-muted'; badge.textContent = rt('自动 · 机器','Auto · machine','自動・マシン');
            if (!manage) { const box = choice.querySelector('input'); box.checked = assigned.has(tag.id); box.disabled = true; }
            row.append(badge);
          } else if (manage) {
            for (const [action, label] of [['rename',rt('改名','Rename','名前を変更')],['delete',rt('删除','Delete','削除')]]) {
              const b = document.createElement('button'); b.type='button'; b.className='tag-text-action'; b.textContent=label;
              b.setAttribute('aria-label', label+' · '+tag.name);
              b.onclick=()=>edit(tag.id,action); row.append(b);
            }
          } else {
            const box = choice.querySelector('input'); box.dataset.focus = tag.id;
            box.checked = assigned.has(tag.id);
            box.onchange = () => save({action:box.checked?'attach':'detach',id:tag.id,sessions:keys(item)});
          }
        }
        options.append(row);
      }
      if (!found.length) {
        const empty=document.createElement('p');empty.className='tag-empty';
        empty.textContent=search ? rt('没有匹配的标签','No matching tags','一致するタグはありません') : rt('输入名称即可新建，例如「产品需求」。','Enter a name to create a tag, such as Product requests.','名前を入力して新規作成します。');
        options.append(empty);
      }
      el('.tag-view-switch').hidden = !item;
      el('.tag-view-switch').textContent = manage ? rt('返回','Back','戻る') : rt('管理标签','Manage tags','タグを管理');
      el('[data-done]').textContent = rt('完成','Done','完了');
      el('[data-close]').setAttribute('aria-label',rt('关闭','Close','閉じる'));
    }
    query.oninput = () => { editor=null; report(''); paint(); };
    query.onkeydown = e => { if (e.key==='Enter' && !e.isComposing && e.keyCode!==229) { e.preventDefault(); create(); } };
    add.onclick = create;
    el('.tag-view-switch').onclick=()=>{ mode=mode==='manage'?base:'manage'; editor=null; query.value=''; report(''); paint(); focusQuery(); };
    el('[data-close]').onclick = el('[data-done]').onclick = () => dialog.close();
    dialog.oncancel = e => { if (busy) e.preventDefault(); };
    dialog.onclick = event => {
      if (busy || event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    };
    // The session list periodically receives fresh tag snapshots while this dialog is open.
    const statusTimer = setInterval(() => {
      if (mode === 'manage' && !busy && !editor && paintedRevision !== revision && !options.contains(document.activeElement)) paint();
    }, 3000);
    dialog.onclose = () => {
      clearInterval(statusTimer);
      dialog.remove();
      const origin = item && [...document.querySelectorAll('#list [data-sid]')].find(button => button.dataset.sid === item.key.toLowerCase());
      if (onClose) onClose(); else (origin || trigger).focus({preventScroll:true});
    };
    paint(); dialog.showModal(); focusQuery();
    api('GET','session-tags').then(snapshot => { if (dialog.open && sync(snapshot)) { changed(); paint(); } }).catch(error => { if (dialog.open) report(error.message); });
  }
  return { open, sync, chrome, matches, keys, forItem, toggle, available: () => tags, selected: id => filters.has(id), filterKey: () => [...filters].join(',') };
}
