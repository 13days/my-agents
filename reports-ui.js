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
  const defaults = () => ({ engine: '', project: '', days: 7, sort: 'recent', status: '', purpose: '', session: '', search: '' });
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
      stats: [ui('工作报告','Work report'), ui('按对话查看项目的工作记录、Token 消耗和估算费用。','Review conversations, token usage and estimated costs by project.')],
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
        if (!supported('work')) throw Error(ui('这台电脑尚未支持工作报告，请更新该节点。','Update this computer to see its work report.'));
        const { days, engine, project, sort } = filters;
        const result = await api('GET',path('reports/work',{days,engine,project,sort,offset,limit:size}),undefined,{signal});
        if (signal.aborted) return;
        data = result;
        showWork(signal);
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
      problem(error, () => load());
      if (type === 'inspector' && detailId) { view.insertAdjacentHTML('afterbegin',button('back',ui('← 请求列表','← Requests'))); bindBack(); }
    }
  }
  function inspect(id) {
    detailId = id == null ? null : String(id);
    selectRoute(machine.id,detailId); load();
  }
  function bindBack() { q('[data-action="back"]').onclick = () => inspect(null); }
  const money = value => '$' + Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: value > 0 && value < .01 ? 9 : 2 });
  function changeWorkFilter(field,value) {
    filters[field] = field === 'days' ? Number(value) : value;
    offset = 0;
    load();
  }
  function workRow(row) {
    const project = row.project?.split(/[/\\]/).filter(Boolean).pop();
    const meta = [project, engineLabel(row.engine), new Date(row.last).toLocaleDateString(undefined,{month:'short',day:'numeric'}),
      row.archived && ui('仅存历史索引','History index only')].filter(Boolean).join(' · ');
    const cost = row.costUsd !== null ? money(row.costUsd) : row.pricing === 'unpriced' ? ui('无单价','Unpriced') : '—';
    const partial = row.pricing === 'partial' ? '<small>'+esc(ui('部分估价','Partial estimate'))+'</small>' : '';
    const content = `<div class="work-name"><strong>${esc(row.title)}</strong><small title="${esc(row.project || '')}">${esc(meta)}</small></div>
      <span class="work-quantity">${row.tokens === null ? esc(ui('无用量记录','No usage record')) : count(row.tokens)}</span>
      <span class="work-cost">${esc(cost)}${partial}</span>`;
    return row.archived ? `<div class="work-row archived">${content}</div>` : `<a class="work-row" href="/sessions/${encodeURIComponent(row.id)}" data-session="${esc(row.id)}">${content}</a>`;
  }
  function showWork(signal) {
    const all = ui('全部','All');
    fields(select('days',ui('时间','Period'),[[7,ui('近 7 天','Last 7 days')],[30,ui('近 30 天','Last 30 days')],[0,ui('全部时间','All time')]],filters.days)
      + select('project',ui('项目','Project'),[['',all],...[...new Set([filters.project,...data.projects].filter(Boolean))].map(p=>[p,p])],filters.project)
      + select('engine',ui('引擎','Engine'),[['',all],...[...new Set([filters.engine,...data.engines].filter(Boolean))].map(id=>[id,engineLabel(id)])],filters.engine), changeWorkFilter);
    offset = data.offset;
    const { totals, daily, total } = data;
    const peak = Math.max(1,...daily.map(r => r.tokens));
    const chart = `<div class="work-trend"><div class="report-axis"><span>${esc(ui('每日 Token','Daily tokens'))}</span><span>${daily[0].day} — ${daily.at(-1).day} UTC</span></div><div class="report-bars">${daily.map(({day,tokens}) => `<span tabindex="0" aria-label="${day} · ${count(tokens)} Token" data-tip="${day} · ${count(tokens)}" style="--bar:${tokens*100/peak}%"></span>`).join('')}</div></div>`;
    const coverage = ui(`${total} 项中，${totals.meteredItems} 项有用量，${totals.pricedItems} 项完整估价`,`${totals.meteredItems} of ${total} items metered · ${totals.pricedItems} fully priced`)
      + (totals.partialItems ? ui(`，${totals.partialItems} 项部分估价`,` · ${totals.partialItems} partially priced`) : '');
    const sorting = select('sort',ui('排序','Sort'),[['recent',ui('最近活动','Recent activity')],['cost',ui('费用最高','Highest cost')],['tokens',ui('用量最高','Most tokens')]],filters.sort);
    view.innerHTML = `<section class="work-overview"><dl class="report-metrics">${metric(ui('工作项','Work items'),count(total))}${metric(ui('已记录 Token','Recorded tokens'),totals.tokens === null ? '—' : count(totals.tokens))}${metric(ui('已知估算费用 · USD','Known estimate · USD'),totals.costUsd === null ? '—' : money(totals.costUsd))}</dl>
      ${totals.tokens !== null ? chart : ''}</section>
      <section class="work-list"><div class="report-line"><h2>${esc(ui('工作明细','Work items'))}</h2>${sorting}</div>
      ${total ? `<p class="work-coverage">${esc(coverage)}</p><div class="work-columns" aria-hidden="true"><span>${esc(ui('对话 / 项目','Conversation / Project'))}</span><span>Token</span><span>${esc(ui('估算费用','Est. USD'))}</span></div>${data.items.map(workRow).join('')}` : empty(ui('这个范围内没有工作记录。可以切换时间或项目。','No work items in this range. Try another period or project.'))}
      <div class="report-pager"></div></section><div class="work-extras"></div>`;
    q('[data-field="sort"]').onchange = e => changeWorkFilter('sort',e.target.value);
    view.querySelectorAll('[data-session]').forEach(a => a.onclick = e => {
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      e.preventDefault(); openSession(a.dataset.session);
    });
    pager(total,load);
    engineExtras(signal);
  }
  function rateEditor(host, signal) {
    const fold = document.createElement('details');
    fold.className = 'report-fold';
    const rates = new Map(data.rates.map(r => [r.model,r]));
    const names = [...new Set([...data.models,...rates.keys()])].sort();
    const numeric = (key,label) => `<label>${esc(label)}<input name="${key}" type="number" min="0" step="any" required></label>`;
    fold.innerHTML = `<summary>${esc(ui('模型参考单价','Model reference prices'))}</summary>
      <p>${esc(ui('按这台电脑记录的模型名称估算，每百万 Token 以美元计。保存后重算历史工作项；订阅账单以服务商为准。','Prices apply to matching model names on this computer, in USD per million tokens. Saving recalculates work history. Subscription billing is separate.'))}</p>
      <form class="work-rate-form"><label>${esc(ui('模型名称','Model name'))}<input name="model" list="work-rate-models" required autocomplete="off"></label>
      <datalist id="work-rate-models">${names.map(m=>`<option value="${esc(m)}"></option>`).join('')}</datalist>
      ${numeric('inputUsd',ui('输入（含缓存写入）','Input (including cache writes)'))}${numeric('cachedUsd',ui('缓存读取','Cache reads'))}${numeric('outputUsd',ui('输出','Output'))}
      <div class="work-rate-actions"><button class="btn" type="submit">${esc(ui('保存并重算','Save and recalculate'))}</button>${button('remove-rate',ui('恢复默认','Restore default'))}</div><p role="status"></p></form>`;
    host.prepend(fold);
    const form = fold.querySelector('form'), fields = form.elements;
    const remove = form.querySelector('[data-action="remove-rate"]');
    function fill() {
      const rate = rates.get(fields.model.value);
      for (const key of ['inputUsd','cachedUsd','outputUsd']) fields[key].value = rate?.[key] ?? '';
      remove.disabled = !rate;
    }
    fields.model.oninput = fill;
    if (names.length === 1) fields.model.value = names[0];
    fill();
    async function save(removeRate) {
      const model = fields.model.value.trim();
      const body = removeRate ? { model, remove:true } : { model, inputUsd:fields.inputUsd.valueAsNumber,
        cachedUsd:fields.cachedUsd.valueAsNumber, outputUsd:fields.outputUsd.valueAsNumber };
      const submit = form.querySelector('[type=submit]');
      remove.disabled = submit.disabled = true;
      try {
        await api('PUT',path('reports/rate'),body,{signal});
        if (!signal.aborted) await load();
      } catch (error) {
        if (!signal.aborted) { form.querySelector('[role="status"]').textContent = error.message; submit.disabled = false; remove.disabled = !rates.has(model); }
      }
    }
    form.onsubmit = e => { e.preventDefault(); save(false); };
    remove.onclick = () => save(true);
  }
  function engineExtras(signal) {
    const host = q('.work-extras');
    host.innerHTML = engines().map(engine => `<details class="report-fold" data-detail-engine="${esc(engine)}"><summary>${esc(engineLabel(engine))} · ${esc(ui('整机用量明细','Machine-wide usage'))}</summary><div data-usage-detail></div></details>`).join('')
      + (supported('live') ? `<details class="report-fold" data-live><summary>${esc(ui('Claude Code · 今日用量与预算提醒','Claude Code · Today’s usage and budget alert'))}</summary><div data-live-body></div></details>` : '')
      + (supported('wrapped') ? button('share',ui('生成整机回顾卡片','Create a machine recap card')) : '');
    if (supported('rate')) rateEditor(host,signal);
    for (const fold of host.querySelectorAll('[data-detail-engine]')) {
      fold.ontoggle = async () => {
        if (!fold.open || fold.dataset.loaded) return;
        fold.dataset.loaded = 'pending';
        const body = fold.querySelector('[data-usage-detail]'), engine = fold.dataset.detailEngine;
        body.innerHTML = loading();
        try {
          const result = await api('GET',path(engine === 'claude' ? 'stats' : engine+'/stats'),undefined,{signal});
          if (signal.aborted) return;
          if (result) usageDetails(body,result,engine);
          else body.innerHTML = empty(ui('暂无用量记录','No usage records'));
        } catch (error) {
          if (signal.aborted) return;
          delete fold.dataset.loaded;
          body.innerHTML = empty(error.status === 404 ? ui('暂无用量记录','No usage records') : error.message);
        }
      };
    }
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
