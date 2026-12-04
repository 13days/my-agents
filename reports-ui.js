function filterReportRequests(items, filters) {
  const term = (filters.search || '').toLowerCase().trim();
  return items.filter(item => {
    if (filters.engine && item.engine !== filters.engine) return false;
    if (filters.session && item.sessionId !== filters.session) return false;
    if (filters.purpose && (item.purpose || 'other') !== filters.purpose) return false;
    if (filters.status === 'failed' && Number(item.status) >= 200 && Number(item.status) < 400) return false;
    return !term || [item.model, item.upstreamName, item.sessionId, item.status, item.name, item.description]
      .some(value => String(value ?? '').toLowerCase().includes(term));
  });
}

function createReportsUI({ root, api, ui, esc, engineLabel, capturePurposeLabel, selectRoute, openSession, detail, clearSearch, usageDetails, share }) {
  let type, machine, inventory, controller, timer, data, view, filters, offset, detailId;
  const size = 30;
  const q = sel => root.querySelector(sel);
  const select = (name, label, choices, value) => `<label class="report-select"><span class="report-field-name">${esc(label)}</span><select data-field="${name}" aria-label="${esc(label)}">${choices.map(([id, text]) => `<option value="${esc(id)}"${String(value) === String(id) ? ' selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;
  const button = (action, label) => `<button type="button" class="btn" data-action="${action}">${esc(label)}</button>`;
  const empty = msg => `<p class="report-empty" role="status">${esc(msg)}</p>`;
  const loading = () => empty(ui('正在读取…', 'Loading…'));
  const supported = op => machine?.operations.includes(op);
  const metric = (label, value) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
  const count = n => Number(n || 0).toLocaleString();
  const defaults = () => ({ engine: '', project: '', days: 7, status: '', purpose: '', session: '', search: '' });
  const day = date => [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
  const time = date => date.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'});
  const path = (base, query = {}) => base + '?' + new URLSearchParams({ ...query, machineId: machine.id });
  function stop() {
    controller?.abort();
    clearTimeout(timer);
    clearSearch();
    view = null; data = null;
  }
  function reset() {
    controller?.abort(); clearTimeout(timer);
    clearSearch();
    controller = new AbortController();
    return controller.signal;
  }
  function header() {
    const titles = {
      stats: [ui('使用统计','Usage'), ui('查看引擎消耗了多少 Token，以及用量如何变化。','Track token consumption and usage trends by engine.')],
      voyage: [ui('工作回顾','Work history'), ui('按最后活动时间找回项目里的对话，继续上次的工作。','Find conversations by their last activity and pick up where you left off.')],
      inspector: [ui('请求诊断','Request diagnostics'), ui('查看经过这台电脑代理的请求，定位失败原因。','Inspect requests handled by this computer’s proxy and investigate failures.')],
    };
    const [title, description] = titles[type];
    const choices = inventory?.machines.map(m => [m.id, m.label + (!m.online ? ui(' · 离线',' · Offline') : '')]) || [];
    if (machine && !choices.some(([id]) => id === machine.id)) choices.push([machine.id, machine.id]);
    root.innerHTML = `<section class="report-page"><header class="report-head"><div><h1>${esc(title)}</h1><p>${esc(description)}</p></div>${choices.length ? select('machine', ui('电脑','Computer'),choices,machine?.id) : ''}</header><div class="report-controls"></div><div class="report-content">${loading()}</div></section>`;
    view = q('.report-content');
    const picker = q('[data-field="machine"]');
    if (picker) picker.onchange = () => {
      localStorage.setItem('panel-report-machine', picker.value);
      selectRoute(picker.value, null);
      open(type, picker.value);
    };
  }
  function problem(error, retry) {
    view.innerHTML = empty(error.message) + button('retry',ui('重新读取','Retry'));
    q('[data-action="retry"]').onclick = retry;
  }
  async function open(section, target, key = null) {
    type = section; inventory = machine = null; data = null; offset = 0; filters = defaults(); detailId = key;
    const signal = reset();
    header();
    try {
      const result = await api('GET','reports/machines',undefined,{signal});
      if (signal.aborted) return;
      inventory = result;
      const saved = localStorage.getItem('panel-report-machine');
      const id = target === 'local' ? result.selfId : target || (!key && result.machines.some(m => m.id === saved) && saved) || result.selfId;
      machine = result.machines.find(m => m.id === id) || {id,label:id,online:false,operations:[]};
      header(); selectRoute(id,detailId,'replace',machine.label);
      if (!machine.online) throw Error(ui('这台电脑未连接。可以重新读取，或切换到在线电脑。','This computer is disconnected. Retry or select an online computer.'));
      await load();
    } catch (error) { if (!signal.aborted) problem(error, () => open(section,target,key)); }
  }
  function engines() {
    return machine.operations.filter(op => op === 'stats' || op.endsWith('/stats')).map(op => op === 'stats' ? 'claude' : op.split('/')[0]);
  }
  function fields(html, onChange) {
    const bar = q('.report-controls');
    bar.innerHTML = html;
    bar.querySelectorAll('select').forEach(el => el.onchange = () => onChange(el.dataset.field, el.value));
  }
  async function load() {
    const signal = reset();
    data = null;
    view.innerHTML = loading();
    fields('',()=>{});
    try {
      if (type === 'stats') {
        const ids = engines();
        if (!ids.length) throw Error(ui('此节点未提供用量统计，请检查节点版本。','This node does not provide usage reports. Check its version.'));
        if (!ids.includes(filters.engine)) {
          const saved = localStorage.getItem('panel-stats-engine');
          filters.engine = ids.includes(saved) ? saved : ids[0];
        }
        fields(select('engine',ui('引擎','Engine'),ids.map(id => [id,engineLabel(id)]),filters.engine), (_,value) => {
          filters.engine = value; localStorage.setItem('panel-stats-engine',value); load();
        });
        const route = filters.engine === 'claude' ? 'stats' : filters.engine + '/stats';
        let result;
        try { result = await api('GET',path(route),undefined,{signal}); }
        catch(error) { if (error.status !== 404 || filters.engine !== 'claude') throw error; }
        if (signal.aborted) return;
        data = result;
        if (!data || !(data.totalSessions || data.sessions || data.totalMessages || data.daily?.length)) {
          view.innerHTML = empty(ui('这台电脑还没有该引擎的用量记录。','No usage records for this engine on this computer.'));
        } else showUsage(signal);
      } else if (type === 'voyage') {
        if (!supported('activity')) throw Error(ui('此节点未提供工作回顾，请更新节点。','Update this node to read its work history.'));
        const date = new Date(); date.setHours(0,0,0,0); date.setDate(date.getDate() - filters.days + 1);
        const result = await api('GET',path('reports/activity',{since:filters.days ? +date : 0,engine:filters.engine,project:filters.project,offset,limit:size}),undefined,{signal});
        if (signal.aborted) return;
        data = result; showActivity();
      } else {
        if (!supported('requests')) throw Error(ui('这台电脑未提供代理请求记录。请选择运行面板代理的电脑，并确认节点已更新。','Select a computer running an up-to-date panel proxy to inspect its requests.'));
        if (detailId) {
          const id = detailId;
          view.innerHTML = button('back',ui('← 请求列表','← Requests')) + loading(); bindBack();
          const record = await api('GET',path('inspector/'+encodeURIComponent(id)),undefined,{signal});
          if (signal.aborted) return;
          view.innerHTML = button('back',ui('← 请求列表','← Requests')) + '<section class="report-capture"></section>'; bindBack();
          detail(q('.report-capture'),record,inspect,session => { filters.session = session; inspect(null); });
        } else {
          const result = await api('GET',path('inspector'),undefined,{signal});
          if (signal.aborted) return;
          data = result; diagnosticControls(); showRequests(); poll(signal);
        }
      }
    } catch (error) {
      if (signal.aborted) return;
      problem(error, () => open(type,machine.id,detailId));
      if (type === 'inspector' && detailId) { view.insertAdjacentHTML('afterbegin',button('back',ui('← 请求列表','← Requests'))); bindBack(); }
    }
  }
  function inspect(id) {
    detailId = id == null ? null : String(id);
    selectRoute(machine.id,detailId); load();
  }
  function bindBack() { q('[data-action="back"]').onclick = () => inspect(null); }
  function showUsage(signal) {
    const isClaude = filters.engine === 'claude', totals = data.totals || {};
    const value = r => isClaude ? r.totalTokens || 0 : (r.input || 0) + (r.output || 0);
    const byDay = new Map((data.dailyTable || data.daily || []).map(r => [r.date || r.key,value(r)]));
    const today = isClaude && data.reportDate ? data.reportDate : new Date().toISOString().slice(0,10);
    const last = new Date(today + 'T12:00:00Z');
    const modelRows = isClaude ? Object.entries(data.modelUsage || {}).map(([key,r]) => [key,r.inputTokens+r.outputTokens+r.cacheReadInputTokens+r.cacheCreationInputTokens]) : (data.models || []).map(r => [r.key,value(r)]);
    modelRows.sort((a,b) => b[1]-a[1]);
    const span = select('days',ui('趋势周期','Trend range'),[[7,ui('近 7 天','Last 7 days')],[30,ui('近 30 天','Last 30 days')]],filters.days);
    const days = Array.from({length: Number(filters.days)},(_,i) => {
      const date = new Date(last); date.setUTCDate(date.getUTCDate()-filters.days+1+i);
      const key = date.toISOString().slice(0,10); return [key,byDay.get(key) || 0];
    });
    const peak = Math.max(1,...days.map(row => row[1]));
    const cost = isClaude ? (totals.costKnown ? '$'+Number(totals.cost || 0).toFixed(2) : ui('价格不全','Partial pricing')) : count(totals.cached);
    view.innerHTML = `<dl class="report-metrics">${metric(ui('累计会话','Total sessions'),count(data.totalSessions ?? data.sessions))}${metric(ui('累计 Token','Total tokens'),count(value(totals)))}${metric(isClaude ? ui('估算费用 · USD','Estimated cost · USD') : ui('缓存输入 Token','Cached input tokens'),cost)}</dl>
      <div class="report-charts"><section class="report-block"><div class="report-line"><h2>${esc(ui('每日 Token','Daily tokens'))}</h2>${span}</div><div class="report-bars" aria-label="${esc(ui('每日 Token 用量','Daily token usage'))}">${days.map(([date,n])=>`<span tabindex="0" aria-label="${date} · ${count(n)} Token" data-tip="${date} · ${count(n)}" style="--bar:${100*n/peak}%"></span>`).join('')}</div><div class="report-axis"><span>${days[0][0]}</span><span>${today}</span></div></section>
      <section class="report-block"><h2>${esc(ui('模型用量','Tokens by model'))}</h2>${modelRows.length ? `<ol class="report-models">${modelRows.slice(0,5).map(([name,n])=>`<li><span title="${esc(name)}">${esc(name)}</span><b>${count(n)}</b><i style="--bar:${100*n/(modelRows[0][1] || 1)}%"></i></li>`).join('')}</ol>` : empty(ui('暂无模型明细','No model breakdown'))}</section></div>
      <details class="report-fold"><summary>${esc(ui('查看统计明细','Usage breakdown'))}</summary><div data-usage-detail></div></details>
      ${isClaude && supported('live') ? `<details class="report-fold" data-live><summary>${esc(ui('今日用量与预算提醒','Today’s usage and budget alert'))}</summary><div data-live-body></div></details>` : ''}
      ${isClaude && supported('wrapped') ? button('share',ui('生成工作回顾卡片','Create a share card')) : ''}`;
    q('[data-field="days"]').onchange = e => { filters.days = Number(e.target.value); clearTimeout(timer); showUsage(signal); };
    const details = q('.report-fold');
    details.ontoggle = () => { if (details.open && !details.dataset.loaded) { usageDetails(q('[data-usage-detail]'),data,filters.engine); details.dataset.loaded = 'true'; } };
    const shareButton = q('[data-action="share"]');
    if (shareButton) shareButton.onclick = () => share(machine.id,signal);
    const live = q('[data-live]');
    if (live) {
      const body = q('[data-live-body]');
      live.ontoggle = () => {
        clearTimeout(timer); if (!live.open) return;
        body.innerHTML = `<p role="status"></p>${supported('budget') ? `<form class="report-budget"><label>${esc(ui('每日费用提醒（美元，0 为关闭）','Daily alert in USD (0 disables)'))}<input name="amount" type="number" min="0" step="any" required></label>${button('save',ui('保存','Save')).replace('type="button"','type="submit"')}</form>` : ''}`;
        const note = body.querySelector('[role="status"]'), form = body.querySelector('form');
        if (form) form.onsubmit = async event => {
          event.preventDefault(); const amount = form.elements.amount.valueAsNumber, submit = form.querySelector('button'); submit.disabled = true;
          try { await api('PUT',path('reports/budget'),{dailyBudget:amount},{signal}); note.textContent = ui('已保存预算提醒','Budget alert saved'); }
          catch(error) { if (!signal.aborted) note.textContent = error.message; }
          finally { submit.disabled = false; }
        };
        async function sample() {
          if (signal.aborted || !live.open || !note.isConnected) return;
          if (!document.hidden) try {
            const d = await api('GET',path('reports/live'),undefined,{signal});
            if (signal.aborted || !note.isConnected) return;
            note.textContent = ui('今日估算费用','Estimated today')+' $'+d.cost+' · '+ui('每小时','Hourly')+' $'+d.burnPerHour+' · '+ui('活跃会话','Active sessions')+' '+d.activeSessions;
            if (form && !form.dataset.loaded) { if (document.activeElement !== form.elements.amount) form.elements.amount.value = d.budget; form.dataset.loaded = '1'; }
          } catch(error) { if (!signal.aborted) note.textContent = error.message; }
          if (!signal.aborted && live.open && note.isConnected) timer = setTimeout(sample,10000);
        }
        sample();
      };
    }
  }
  function pager(total, move) {
    const host = q('.report-pager');
    if (!host) return;
    host.innerHTML = `<span>${total ? `${offset+1}–${Math.min(offset+size,total)} / ${total}` : '0'}</span>${total>size ? button('prev',ui('上一页','Previous')) + button('next',ui('下一页','Next')) : ''}`;
    for (const [action,step,disabled] of [['prev',-size,offset===0],['next',size,offset+size>=total]]) {
      const b=host.querySelector(`[data-action="${action}"]`); if (!b) continue;
      b.disabled=disabled; b.onclick=()=>{offset+=step; move();};
    }
  }
  function showActivity() {
    const all = ui('全部','All');
    const projects = [...new Set([filters.project,...data.projects].filter(Boolean))];
    const engineIds = [...new Set([filters.engine,...data.engines].filter(Boolean))];
    fields(select('days',ui('时间','Period'),[[7,ui('近 7 天','Last 7 days')],[30,ui('近 30 天','Last 30 days')],[0,all]],filters.days)
      + select('project',ui('项目','Project'),[['',all],...projects.map(p=>[p,p])],filters.project)
      + select('engine',ui('引擎','Engine'),[['',all],...engineIds.map(id=>[id,engineLabel(id)])],filters.engine), (field,value) => {
        filters[field] = field === 'days' ? Number(value) : value; offset=0; load();
      });
    const groups = new Map();
    for (const row of data.items) { const key = day(new Date(row.last)); if (!groups.has(key)) groups.set(key,[]); groups.get(key).push(row); }
    const rowHTML = row => {
      const project = row.project?.split(/[/\\]/).filter(Boolean).pop() || '';
      const content = `<time>${time(new Date(row.last))}</time><div><strong>${esc(row.title)}</strong><small title="${esc(row.project)}">${esc([project,engineLabel(row.engine),row.archived && ui('仅存历史索引','History index only')].filter(Boolean).join(' · '))}</small></div>`;
      return row.archived ? `<div class="report-row archived">${content}</div>` : `<a class="report-row" href="/sessions/${encodeURIComponent(row.id)}" data-session="${esc(row.id)}">${content}<span aria-hidden="true">↗</span></a>`;
    };
    view.innerHTML = (groups.size ? [...groups].map(([date,rows])=>`<section class="report-day"><h2>${date}</h2>${rows.map(rowHTML).join('')}</section>`).join('') : empty(ui('这个范围内没有对话。可以放宽时间或项目筛选。','No conversations in this range. Try another period or project.'))) + '<div class="report-pager"></div>';
    view.querySelectorAll('[data-session]').forEach(a => a.onclick = e => { if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; e.preventDefault(); openSession(a.dataset.session); });
    pager(data.total,load);
  }
  function diagnosticControls() {
    const ids = [...new Set(data.items.map(r => r.engine).concat(filters.engine).filter(Boolean))];
    const purposes = [...new Set(data.items.map(r=>r.purpose || 'other').concat(filters.purpose).filter(Boolean))];
    fields(select('status',ui('状态','Status'),[['',ui('全部请求','All requests')],['failed',ui('失败请求','Failed requests')]],filters.status)
      + select('engine',ui('引擎','Engine'),[['',ui('全部','All')],...ids.map(id=>[id,engineLabel(id)])],filters.engine)
      + select('purpose',ui('用途','Purpose'),[['',ui('全部','All')],...purposes.map(id=>[id,capturePurposeLabel(id)])],filters.purpose)
      + `<input type="search" data-search value="${esc(filters.search)}" placeholder="${esc(ui('搜索模型、代理或会话','Search model, proxy or session'))}" aria-label="${esc(ui('搜索请求','Search requests'))}">`
      + (filters.session ? button('reset-session',ui('清除会话筛选','Clear session filter')) : ''), (field,value)=>{filters[field]=value;offset=0;showRequests();});
    q('[data-search]').oninput = e => { filters.search=e.target.value;offset=0;showRequests(); };
    const resetButton=q('[data-action="reset-session"]');
    if (resetButton) resetButton.onclick=()=>{ filters.session='';offset=0;diagnosticControls();showRequests(); };
  }
  function showRequests() {
    const rows = filterReportRequests(data.items, filters);
    offset=Math.min(offset,Math.max(0,Math.floor((rows.length-1)/size)*size));
    const table = rows.slice(offset,offset+size).map(r=>{
      const ok = Number(r.status)>=200 && Number(r.status)<400;
      return `<a class="report-request" data-request="${esc(r.key)}" href="/inspector/${encodeURIComponent(r.key)}?${new URLSearchParams({machineId:machine.id})}">
        <span class="report-code ${ok?'ok':'failed'}">${esc(r.status || ui('失败','Failed'))}</span><div><strong>${esc(r.model || capturePurposeLabel(r.purpose))}</strong><small>${esc([engineLabel(r.engine),r.upstreamName,capturePurposeLabel(r.purpose,r.purposeInferred)].filter(Boolean).join(' · '))}</small></div>
        <span class="report-duration">${Number.isFinite(r.durationMs)?esc((r.durationMs/1000).toFixed(1)+' s'):'—'}</span><time>${esc(new Date(r.ts || r.startedAt).toLocaleString([], {month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}))}</time></a>`;
    }).join('');
    const storage = data.storage;
    view.innerHTML = (data.indexError || data.indexing ? empty(data.indexError || ui('正在索引历史请求…','Indexing older requests…')) : '')
      + (table ? `<div class="report-requests">${table}</div>` : empty(data.items.length ? ui('没有匹配的请求。','No matching requests.') : ui('这台电脑的代理还没有记录请求。经此代理执行一次模型调用后，记录会显示在这里。','No requests recorded yet. A model call through this proxy will appear here.')))
      + '<div class="report-pager"></div><p class="report-poll-note" role="status"></p>'
      + (storage ? `<details class="report-fold"><summary>${esc(ui('记录存储','Record storage'))}</summary><p>${esc(ui('近期记录','Recent records'))} · ${Math.ceil(storage.retainedBytes/1048576)} / ${Math.ceil(storage.maxBytes/1048576)} MiB</p>${storage.legacyBytes ? button('archive',ui('清理历史归档','Clear legacy archive')) : ''}</details>` : '');
    view.querySelectorAll('[data-request]').forEach(a=>a.onclick=e=>{if(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)return;e.preventDefault();inspect(a.dataset.request);});
    pager(rows.length,showRequests);
    const clear=q('[data-action="archive"]');
    if(clear) clear.onclick=async()=>{
      const signal=controller.signal;
      if(!confirm(ui('永久清理这台电脑的历史归档','Permanently clear the legacy archive on')+' · '+machine.label+'?'))return;
      clear.disabled=true;
      try {await api('DELETE',path('inspector/archive'),undefined,{signal}); if(!signal.aborted)load();}
      catch(e){if(!signal.aborted){q('.report-poll-note').textContent=e.message;clear.disabled=false;}}
    };
  }
  function poll(signal) {
    timer=setTimeout(async()=>{
      if(signal.aborted)return;
      if(!document.hidden) try {
        const result=await api('GET',path('inspector',{since:data.revision}),undefined,{signal});
        if(signal.aborted)return;
        if(!result.unchanged){
          const expanded=q('.report-fold')?.open;
          data=result; showRequests();
          if(expanded && q('.report-fold'))q('.report-fold').open=true;
          // Update select options without replacing the active search field.
          for(const field of ['engine','purpose']){
            const sel=q(`[data-field="${field}"]`), known=new Set([...sel.options].map(o=>o.value));
            for(const r of data.items){const id=r[field] || (field==='purpose'?'other':'');if(id && !known.has(id)){sel.add(new Option(field==='engine'?engineLabel(id):capturePurposeLabel(id),id));known.add(id);}}
          }
        }
        q('.report-poll-note').textContent='';
      } catch(e){if(!signal.aborted)q('.report-poll-note').textContent=e.message;}
      if(!signal.aborted)poll(signal);
    },5000);
  }
  return { open, stop, inspect };
}
