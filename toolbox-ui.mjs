// The selected machine owns both the catalog and the reader. Only fetch a body when opened.
export function createToolbox() {
  let pick = {}, inventory = null, items = [], kinds = [], keyword = '', limit = 50;
  let revision = 0, detailRevision = 0;
  const page = () => document.querySelector('#render .toolbox');
  const current = () => inventory?.machines.find(m => m.id === pick.machineId);
  const currentEngine = () => current()?.engines.find(e => e.id === pick.engine);
  // An open browser can still be talking to the previous panel during a rolling upgrade.
  const defaultEngine = machine => machine?.defaultEngine ?? machine?.engines.find(e => e.kinds.length)?.id ?? '';
  const hasProjectTools = engine => !!(engine?.projectKinds ?? engine?.kinds)?.length;
  const text = (zh, en, ja) => ui(zh, en, ja);
  const titles = () => ({skills:text('技能','Skills','スキル'),commands:text('命令','Commands','コマンド'),agents:text('专属助手','Agents','エージェント'),plugins:text('扩展','Plugins','プラグイン'),workflows:text('工作流','Workflows','ワークフロー')});
  const option = (id, name, active) => `<option value="${esc(id)}" ${id===active?'selected':''}>${esc(name)}</option>`;
  function restore(params) {
    const prefs = new URLSearchParams(localStorage.getItem('panel-toolbox') || '');
    const query = params?.size ? params : prefs;
    pick = Object.fromEntries(['machineId','engine','workspaceId','kind','itemKind','key'].map(k => [k,query.get(k) || '']));
    keyword = ''; limit = 50;
  }
  function path() {
    const query = new URLSearchParams();
    for (const [key,value] of Object.entries(pick)) if (value) query.set(key,value);
    return '/toolbox' + (query.size ? '?' + query : '');
  }
  function remember(mode) {
    localStorage.setItem('panel-toolbox', new URLSearchParams(Object.entries(pick).filter(([k,v])=>v && k!=='key' && k!=='itemKind')).toString());
    writeRoute(mode);
  }
  function status(message, retry = false) {
    return `<div class="toolbox-notice" role="status"><p>${esc(message)}</p>${retry ? '<button class="btn" type="button" data-toolbox-retry>'+esc(text('重新读取','Retry','再読み込み'))+'</button>' : ''}</div>`;
  }
  function source(row) {
    if (row.source === 'builtin') return text('内置命令参考','Built-in reference','内蔵コマンド参考');
    if (row.source?.startsWith('plugin:')) return row.source.slice(7);
    if (row.kind === 'plugins' || row.origin === 'installed') return text('已安装','Installed','インストール済み');
    if (row.source === 'agents') return text('共享技能','Shared skill','共有スキル');
    return pick.workspaceId ? text('项目','Project','プロジェクト') : text('个人','Personal','個人');
  }
  function controls() {
    const host = page();
    const machine = current(), engine = currentEngine(), machines = inventory.machines;
    const machineOptions = machines.map(m=>option(m.id, m.label + (!m.online?' · '+text('离线','Offline','オフライン'):''),pick.machineId)).join('');
    const projects = hasProjectTools(engine) ? machine.projects : [];
    host.querySelector('.toolbox-selectors').innerHTML = `<label>${text('电脑','Computer','コンピューター')}<select data-tb-field="machineId">${machine?'':option(pick.machineId,text('找不到这台电脑','Unknown computer','不明なコンピューター'),pick.machineId)}${machineOptions}</select></label>
      ${machine?.engines.length?`<label>${text('引擎','Engine','エンジン')}<select data-tb-field="engine">${engine?'':option(pick.engine,text('此电脑没有该引擎','Unknown engine','不明なエンジン'),pick.engine)}${machine.engines.map(e=>option(e.id,e.label,pick.engine)).join('')}</select></label>`:''}
      ${machine?.online && (projects.length || pick.workspaceId)?`<label>${text('范围','Scope','範囲')}<select data-tb-field="workspaceId">${option('',text('全局工具','Global tools','グローバル'),pick.workspaceId)}${projects.map(p=>option(p.id,p.name,pick.workspaceId)).join('')}${pick.workspaceId&&!projects.some(p=>p.id===pick.workspaceId)?option(pick.workspaceId,text('未配置的项目','Unmapped project','未設定のプロジェクト'),pick.workspaceId):''}</select></label>`:''}`;
    const manager = host.querySelector('[data-tb-manage]');
    const kind = pick.itemKind || pick.kind || (engine?.kinds.includes('skills') ? 'skills' : engine?.kinds[0]);
    manager.hidden = !(machine && machine.id === inventory.selfId && !pick.workspaceId && engine?.manageable?.includes(kind));
    if (!manager.hidden) {
      manager.href = '/' + kind + (pick.key ? '/' + encodeURIComponent(pick.key) : '') + '?engine=' + encodeURIComponent(pick.engine);
      manager.textContent = text('管理本机','Manage local ','ローカルを管理 · ') + (titles()[kind] || kind) + ' ↗';
    }
  }
  function tabs() {
    const labels = titles(), counts = new Map();
    for (const row of items) counts.set(row.kind,(counts.get(row.kind)||0)+1);
    page().querySelector('.toolbox-types').innerHTML = ['',...kinds].map(k=>
      `<button type="button" data-tb-kind="${esc(k)}" aria-pressed="${k===pick.kind}">${esc(k ? labels[k] || k : text('全部','All','すべて'))}<small>${k ? counts.get(k)||0 : items.length}</small></button>`).join('');
  }
  function rows() {
    const labels=titles(), q=keyword.trim().toLowerCase();
    const matches=items.filter(r=>(!pick.kind || r.kind===pick.kind) && (!q || [r.name,r.description,labels[r.kind],source(r)].some(x=>x?.toLowerCase().includes(q))));
    const list=page().querySelector('.toolbox-list');
    list.innerHTML=matches.slice(0,limit).map(r=>`<button class="toolbox-row" type="button" data-tb-key="${esc(r.key)}" data-tb-type="${esc(r.kind)}"><span class="toolbox-glyph">${icon(r.kind)}</span><span class="toolbox-row-copy"><strong>${r.kind==='commands'?'/':''}${esc(r.name)}</strong>${r.description?`<span>${esc(r.description)}</span>`:''}</span><small>${esc(labels[r.kind] || r.kind)} · ${esc(source(r))}</small><span aria-hidden="true">›</span></button>`).join('') ||
      status(q ? text('没有匹配的工具，试试其他关键词。','No matches. Try another search.','検索結果はありません。') : text('这个范围内还没有此类工具。','No tools in this scope yet.','この範囲にはツールがありません。'));
    if(matches.length>limit) list.insertAdjacentHTML('beforeend',`<button type="button" class="btn toolbox-more" data-tb-more>${text('显示更多','Show more','さらに表示')} · ${limit} / ${matches.length}</button>`);
    page().querySelector('.toolbox-result').textContent = q ? text(`找到 ${matches.length} 项`,`${matches.length} matches`,`${matches.length} 件`) : '';
  }
  function closeReader(update = true) {
    ++detailRevision;
    const host=page(), dialog=host?.querySelector('dialog');
    dialog?.close();
    if(update) { pick.key='';pick.itemKind=''; remember('replace'); controls(); }
    if (dialog) dialog.querySelector('.toolbox-body').replaceChildren();
  }
  async function detail() {
    const host=page(), request=++detailRevision, {itemKind:kind,key}=pick;
    const dialog=host.querySelector('dialog'), body=dialog.querySelector('.toolbox-body');
    const row=items.find(r=>r.kind===kind&&r.key===key);
    dialog.querySelector('h2').textContent=row?.name || key;
    dialog.querySelector('header small').textContent=[current()?.label,currentEngine()?.label,titles()[kind]].filter(Boolean).join(' / ');
    body.innerHTML=status(text('正在读取内容…','Loading content…','読み込み中…'));
    if(!dialog.open) dialog.showModal();
    const params=new URLSearchParams({machineId:pick.machineId,engine:pick.engine,kind,key,workspaceId:pick.workspaceId});
    try {
      const data=await api('GET','toolbox/get?'+params);
      if(page()!==host || request!==detailRevision) return;
      dialog.querySelector('h2').textContent=data.name;
      body.innerHTML=(data.path&&!data.builtin?`<p class="toolbox-path"><code>${esc(data.path)}</code></p>`:'')+
        (data.lang==='js'?`<pre><code>${esc(data.content)}</code></pre>`:md(data.content || ''));
    } catch(e) { if(page()===host&&request===detailRevision)body.innerHTML=status(e.message,true); }
  }
  async function catalog() {
    const host=page(), seq=++revision, machine=current(), engine=currentEngine();
    const results=host.querySelector('.toolbox-catalog');
    controls();
    if(!machine?.online || !machine.supported || !engine?.kinds.length) {
      const msg=!machine?text('这台电脑已从面板移除。','This computer is no longer on the panel.', 'このマシンはパネルから削除されました。'):!machine.online?text('电脑已离线。重新连接后，可以在这里查看它的工具。','This computer is offline. Reconnect it to browse its tools.', 'マシンがオフラインです。再接続するとツールを確認できます。'):!machine.supported?text('请更新这台电脑上的 my-agents 并重新连接。','Update my-agents on this computer and reconnect.', 'このマシンの my-agents を更新して再接続してください。'):text('这个引擎尚未提供可浏览的工具目录。','This engine does not expose a browsable tool catalog.', 'このエンジンはツール一覧の参照に対応していません。');
      results.innerHTML=status(msg,!machine?.online||!machine.supported);return;
    }
    results.innerHTML=status(text('正在读取这台电脑的工具…','Reading tools from this computer…','ツールを読み込み中…'));
    try {
      const params=new URLSearchParams({machineId:pick.machineId,engine:pick.engine,workspaceId:pick.workspaceId || ''});
      const data=await api('GET','toolbox/list?'+params);
      if(seq!==revision||page()!==host)return;
      items=data.items; kinds=data.kinds;
      if(pick.kind&&!kinds.includes(pick.kind)){pick.kind='';pick.key='';remember('replace');}
      results.innerHTML=`<div class="toolbox-filters"><div class="toolbox-types" role="group" aria-label="${text('工具类型','Tool type','種類')}"></div><input type="search" class="toolbox-search" aria-label="${text('搜索工具','Search tools','ツールを検索')}" placeholder="${text('搜索名称或说明','Search names or descriptions','名前・説明を検索')}" value="${esc(keyword)}"></div><p class="toolbox-result" role="status"></p><div class="toolbox-list"></div>`;
      tabs(); rows(); if(pick.key&&pick.itemKind)await detail();
    } catch(e) { if(seq===revision&&page()===host)results.innerHTML=status(e.message,true); }
  }
  async function open() {
    const seq=++revision;
    $('#empty').style.display='none';$('#metabar').style.display='none';
    const root=$('#render');root.style.display='block';root.classList.add('wide');
    root.innerHTML=`<section class="toolbox"><header class="toolbox-head"><div><h1>${text('工具箱','Toolbox','ツールボックス')}</h1><p>${text('查看每台电脑上的 Agent 技能、命令和扩展。','Browse the skills, commands and extensions on each computer.','コンピューター別にスキル、コマンド、拡張を確認できます。')}</p></div><a class="toolbox-manage" data-tb-manage hidden></a></header><div class="toolbox-selectors"></div><div class="toolbox-catalog"></div><dialog class="toolbox-reader" aria-labelledby="toolbox-heading"><header><div><small></small><h2 id="toolbox-heading"></h2></div><button class="btn" type="button" data-tb-close autofocus aria-label="${text('关闭详情','Close details','閉じる')}">×</button></header><div class="toolbox-body"></div></dialog></section>`;
    const host=page();
    host.querySelector('.toolbox-catalog').innerHTML=status(text('正在读取电脑列表…','Loading computers…','読み込み中…'));
    host.onchange=e=>{
      const field=e.target.dataset.tbField;if(!field)return;
      pick[field]=e.target.value;pick.kind='';pick.key='';pick.itemKind='';keyword='';limit=50;
      if(field==='machineId'){pick.workspaceId='';if(!current()?.engines.some(x=>x.id===pick.engine && x.kinds.length))pick.engine=defaultEngine(current());}
      if(!hasProjectTools(currentEngine()))pick.workspaceId='';
      remember('push');catalog();
    };
    host.oninput=e=>{if(e.target.matches('.toolbox-search')){keyword=e.target.value;limit=50;rows();}};
    host.onclick=e=>{
      const manage=e.target.closest('[data-tb-manage]');
      if(manage && e.button===0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey){
        e.preventDefault();history.pushState({},'',manage.href);restoreRoute();return;
      }
      const button=e.target.closest('button');if(!button)return;
      if(button.hasAttribute('data-toolbox-retry'))return button.closest('dialog')?detail():open();
      if(button.hasAttribute('data-tb-close'))return closeReader();
      if(button.hasAttribute('data-tb-more')){limit+=50;rows();return;}
      if(button.hasAttribute('data-tb-kind')){
        pick.kind=button.dataset.tbKind;pick.key='';pick.itemKind='';limit=50;remember('push');tabs();rows();controls();
        host.querySelector('.toolbox-types [aria-pressed="true"]')?.focus({preventScroll:true});
      }
      if(button.hasAttribute('data-tb-key')){
        pick.itemKind=button.dataset.tbType;pick.key=button.dataset.tbKey;remember('replace');controls();detail();
      }
    };
    const dialog=host.querySelector('dialog');
    dialog.oncancel=e=>{e.preventDefault();closeReader();};
    dialog.onclick=e=>{if(e.target===dialog){const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>=r.right||e.clientY<r.top||e.clientY>=r.bottom)closeReader();}};
    try {
      const data=await api('GET','toolbox/machines');
      if(page()!==host || seq!==revision)return;
      inventory=data;
      if(!pick.machineId)pick.machineId=data.selfId;
      if(!pick.engine)pick.engine=defaultEngine(current());
      remember('replace'); await catalog();
    } catch(e){if(page()===host&&seq===revision)host.querySelector('.toolbox-catalog').innerHTML=status(e.message,true);}
  }
  restore();
  return {open,path,restore};
}
