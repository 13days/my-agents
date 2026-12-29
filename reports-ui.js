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
  const loading = () => empty(ui('正在读取…', 'Loading…', '読み込み中…'));
  const supported = op => machine?.operations.includes(op);
  const metric = (label, value) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;
  const count = n => Number(n || 0).toLocaleString(document.documentElement.lang);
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
      stats: [ui('工作报告','Work report', '作業レポート'), ui('按对话统计 Token 和 API 参考费用，实际扣费以服务商账单为准。','Token usage and API estimates by conversation. Actual charges may differ.', '会話別のトークン使用量と API 料金の概算です。実際の請求額とは異なります。')],
      inspector: [ui('请求诊断','Request diagnostics', 'リクエスト診断'), ui('查看经过这台电脑代理的请求，定位失败原因。','Inspect requests handled by this computer’s proxy and investigate failures.', 'このマシンのプロキシを経由したリクエストから失敗の原因を調べます。')],
    };
    const [title, description] = titles[type];
    const choices = inventory?.machines.map(m => [m.id, m.label + (!m.online ? ui(' · 离线',' · Offline', ' · オフライン') : '')]) || [];
    if (machine && !choices.some(([id]) => id === machine.id)) choices.push([machine.id, machine.id]);
    root.innerHTML = `<section class="report-page"><header class="report-head"><div><h1>${esc(title)}</h1><p>${esc(description)}</p></div>${choices.length ? select('machine', ui('电脑','Computer', 'マシン'),choices,machine?.id) : ''}</header><div class="report-controls"></div><div class="report-content">${loading()}</div></section>`;
    view = q('.report-content');
    const picker = q('[data-field="machine"]');
    if (picker) picker.onchange = () => {
      localStorage.setItem('panel-report-machine', picker.value);
      selectRoute(picker.value, null);
      open(type, picker.value);
    };
  }
  function problem(error, retry) {
    view.innerHTML = empty(error.message) + button('retry',ui('重新读取','Retry', '再読み込み'));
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
      if (!machine.online) throw Error(ui('这台电脑未连接。可以重新读取，或切换到在线电脑。','This computer is disconnected. Retry or select an online computer.', 'このマシンは未接続です。再読み込みするかオンラインのマシンを選んでください。'));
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
        if (!supported('work')) throw Error(ui('这台电脑尚未支持工作报告，请更新该节点。','Update this computer to see its work report.', 'このマシンは作業レポートに未対応です。ノードを更新してください。'));
        const { days, engine, project, sort } = filters;
        const result = await api('GET',path('reports/work',{days,engine,project,sort,offset,limit:size}),undefined,{signal});
        if (signal.aborted) return;
        data = result;
        showWork(signal);
      } else {
        if (!supported('requests')) throw Error(ui('这台电脑未提供代理请求记录。请选择运行面板代理的电脑，并确认节点已更新。','Select a computer running an up-to-date panel proxy to inspect its requests.', 'このマシンからプロキシの履歴を取得できません。パネルのプロキシを実行しているマシンを選び、ノードを更新してください。'));
        if (detailId) {
          const id = detailId;
          view.innerHTML = button('back',ui('← 请求列表','← Requests', '← リクエスト一覧')) + loading(); bindBack();
          const record = await api('GET',path('inspector/'+encodeURIComponent(id)),undefined,{signal});
          if (signal.aborted) return;
          view.innerHTML = button('back',ui('← 请求列表','← Requests', '← リクエスト一覧')) + '<section class="report-capture"></section>'; bindBack();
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
      if (type === 'inspector' && detailId) { view.insertAdjacentHTML('afterbegin',button('back',ui('← 请求列表','← Requests', '← リクエスト一覧'))); bindBack(); }
    }
  }
  function inspect(id) {
    detailId = id == null ? null : String(id);
    selectRoute(machine.id,detailId); load();
  }
  function bindBack() { q('[data-action="back"]').onclick = () => inspect(null); }
  const money = value => value>0 && value<.0001 ? '< $0.0001' : '$' + Number(value).toLocaleString('en-US', { minimumFractionDigits:2, maximumFractionDigits:value>0 && value<1 ? 4 : 2 });
  function changeWorkFilter(field,value) {
    filters[field] = field === 'days' ? Number(value) : value;
    offset = 0;
    load();
  }
  // Keep the original per-name bins for API clients and manual rate editing.
  // Only combine official Flash estimates with the same band and unit prices.
  function displayBins(bins) {
    const rows=[], flash=new Map();
    for (const bin of bins) {
      const r=bin.rate;
      if (r?.model!=='deepseek-flash' || !['peak','off-peak'].includes(r.band) || bin.costUsd==null) {
        rows.push(bin);
        continue;
      }
      const key=JSON.stringify([r.band,r.inputUsd,r.cachedUsd,r.outputUsd,r.write5mUsd,r.write1hUsd]);
      const group=flash.get(key);
      if (!group) {
        const row={...bin, aliases:[bin.model]};
        flash.set(key,row);
        rows.push(row);
      } else {
        group.aliases.push(bin.model);
        for (const field of ['input','cached','output','write5m','write1h','costUsd']) group[field]+=bin[field];
      }
    }
    return rows.sort((a,b)=>(b.costUsd ?? -1)-(a.costUsd ?? -1));
  }

  function feeDetails(bins) {
    const labels = {
      standard:ui('标准','Standard','標準'), fast:'Fast',
      'standard-long':ui('标准 · 长上下文','Standard · Long','標準 · 長文'),
      'fast-long':ui('Fast · 长上下文','Fast · Long','Fast · 長文'),
      manual:ui('手动单价','Custom rate','手動単価'),
      peak:ui('高峰','Peak','ピーク'), 'off-peak':ui('非高峰','Off-peak','オフピーク'),
    };
    const groups=displayBins(bins).map(b=>{
      const rate=b.rate;
      const name=b.aliases ? 'DeepSeek V4.1 Flash 1214' : rate?.model || b.model;
      const alias=name!==b.model ? '<small class="fee-alias">'+esc(b.aliases?.join(' · ') || b.model)+'</small>' : '';
      const band=labels[rate?.band] || ui('计价信息不足','Unpriced','料金情報なし');
      const cells=[];
      function field(key,label,unit) {
        const n=b[key];
        const value=unit==null ? '—' : '$'+unit.toLocaleString('en-US',{maximumFractionDigits:9});
        const part=unit==null ? '' : money(n*unit/1e6);
        cells.push('<div><dt>'+esc(label)+'</dt><dd>'+count(n)+'</dd><dd class="fee-rate">'+esc(value)+' / 1M</dd><dd>'+esc(part)+'</dd></div>');
      }
      field('input',ui('未缓存输入','Uncached input','通常入力'),rate?.inputUsd);
      field('cached',ui('缓存命中','Cache read','キャッシュ読込'),rate?.cachedUsd);
      if (b.write5m) field('write5m',rate?.write5mUsd!=null ? ui('缓存写入 5 分钟','Cache write 5m','キャッシュ書込 5分') : ui('缓存写入','Cache write','キャッシュ書込'),rate?.write5mUsd ?? rate?.inputUsd);
      if (b.write1h) field('write1h',ui('缓存写入 1 小时','Cache write 1h','キャッシュ書込 1時間'),rate?.write1hUsd ?? rate?.inputUsd);
      field('output',ui('输出（含推理）','Output incl. reasoning','出力（推論を含む）'),rate?.outputUsd);
      return '<section class="fee-group"><div class="fee-head"><strong>'+esc(name)+'</strong><span>'+esc(band)+'</span><b>'+
        (b.costUsd==null?'—':money(b.costUsd))+'</b></div>'+alias+'<dl>'+cells.join('')+'</dl></section>';
    });
    const intro=ui('每项依次为 Token 数、每百万 Token 单价和小计。GPT 单次输入超过 272,000 Token 时按长上下文价计算。各项独立舍入，合计按原值计算。',
      'Each group shows tokens, USD per million and the subtotal. Long GPT rates apply above 272,000 input tokens per request. Totals use unrounded amounts.',
      '各項目はトークン数、100 万トークン単価、小計の順です。GPT は入力が 272,000 トークンを超えると長文単価を適用します。合計は丸め前の金額で計算します。');
    const flashNote=bins.some(b=>b.rate?.model==='deepseek-flash' && ['peak','off-peak'].includes(b.rate.band))
      ? ui('DeepSeek Flash 按官方 API 时段计价。北京时间周一至周五 09:00–12:00、14:00–18:00 为高峰，中国法定节假日和其他时段半价。',
        'DeepSeek Flash uses official API rates. Peak hours are weekdays 09:00–12:00 and 14:00–18:00 Beijing time. Chinese public holidays and other hours are half price.',
        'DeepSeek Flash は公式 API 料金を適用します。北京時間の平日 09:00–12:00、14:00–18:00 がピークで、中国の祝日とその他の時間帯は半額です。')
      : '';
    return '<div class="fee-content"><small>'+esc(intro)+'</small>'+(flashNote?'<small>'+esc(flashNote)+'</small>':'')+groups.join('')+'</div>';
  }
  function priceOverview() {
    if (!data.breakdown?.length) return '';
    const label=ui('计价明细','Cost breakdown','料金内訳');
    const note=ui('内置 API 价目表','API price list','API 料金表')+' · '+(data.priceDate || '');
    const source=ui('内置单价随代码发布，手动单价保存在报告所选的电脑上。','Built-in rates ship with the code. Custom rates are saved on the selected computer.','内蔵料金はコードと一緒に配布され、手動料金は選択したマシンに保存されます。');
    return '<details class="work-prices"><summary>'+esc(label)+'<small title="'+esc(source)+'">'+esc(note)+'</small></summary>'+
      feeDetails(data.breakdown)+'</details>';
  }
  function workRow(row,index) {
    const project = row.project?.split(/[/\\]/).filter(Boolean).pop();
    const models = [...new Set((row.breakdown || []).map(bin=>bin.rate?.model || bin.model))];
    const meta = [project, engineLabel(row.engine), models.join(', '), new Date(row.last).toLocaleDateString(document.documentElement.lang,{month:'short',day:'numeric'}),
      row.archived && ui('仅存历史索引','History index only', '過去のインデックスのみ')].filter(Boolean).join(' · ');
    const cost = row.costUsd !== null ? money(row.costUsd) : row.pricing === 'unpriced' ? ui('无单价','Unpriced', '単価なし') : '—';
    const partial = row.pricing === 'partial' ? '<small>'+esc(ui('部分估价','Partial estimate', '一部のみ見積もり'))+'</small>' : '';
    const name='<strong>'+esc(row.title)+'</strong><small title="'+esc(meta)+'">'+esc(meta)+'</small>';
    const link=row.archived ? '<div class="work-name">'+name+'</div>' :
      '<a class="work-name" href="/sessions/'+encodeURIComponent(row.id)+'" data-session="'+esc(row.id)+'">'+name+'</a>';
    const label=ui('计价明细','Cost breakdown','料金内訳')+' · '+row.title+' · '+cost;
    const fee=row.breakdown?.length ? '<button type="button" class="work-cost" data-fee="'+index+'" aria-expanded="false" aria-controls="work-fee-'+index+'" aria-label="'+esc(label)+'">'+esc(cost)+partial+'</button>'
      : '<span class="work-cost">'+esc(cost)+partial+'</span>';
    return '<div class="work-row'+(row.archived?' archived':'')+'">'+link+'<span class="work-quantity">'+
      (row.tokens===null?esc(ui('无用量记录','No usage record','使用記録なし')):count(row.tokens))+'</span>'+fee+
      '<div id="work-fee-'+index+'" class="work-fee" hidden></div></div>';
  }
  function showWork(signal) {
    const all = ui('全部','All', 'すべて');
    fields(select('days',ui('时间','Period', '期間'),[[7,ui('近 7 天','Last 7 days', '直近 7 日間')],[30,ui('近 30 天','Last 30 days', '直近 30 日間')],[0,ui('全部时间','All time', '全期間')]],filters.days)
      + select('project',ui('项目','Project', 'プロジェクト'),[['',all],...[...new Set([filters.project,...data.projects].filter(Boolean))].map(p=>[p,p])],filters.project)
      + select('engine',ui('引擎','Engine', 'エンジン'),[['',all],...[...new Set([filters.engine,...data.engines].filter(Boolean))].map(id=>[id,engineLabel(id)])],filters.engine), changeWorkFilter);
    offset = data.offset;
    const { totals, daily, total } = data;
    const peak = Math.max(1,...daily.map(r => r.tokens));
    const chart = `<div class="work-trend"><div class="report-axis"><span>${esc(ui('每日 Token','Daily tokens', '日別トークン数'))}</span><span>${daily[0].day} — ${daily.at(-1).day} UTC</span></div><div class="report-bars">${daily.map(({day,tokens}) => `<span tabindex="0" aria-label="${day} · ${count(tokens)} Token" data-tip="${day} · ${count(tokens)}" style="--bar:${tokens*100/peak}%"></span>`).join('')}</div></div>`;
    const coverage = ui(`${total} 项中，${totals.meteredItems} 项有用量，${totals.pricedItems} 项完整估价`,`${totals.meteredItems} of ${total} items metered · ${totals.pricedItems} fully priced`, `全 ${total} 件のうち使用量の記録 ${totals.meteredItems} 件、費用を全額推定できるもの ${totals.pricedItems} 件`)
      + (totals.partialItems ? ui(`，${totals.partialItems} 项部分估价`,` · ${totals.partialItems} partially priced`, `、一部の費用を推定できるもの ${totals.partialItems} 件`) : '');
    const sorting = select('sort',ui('排序','Sort', '並べ替え'),[['recent',ui('最近活动','Recent activity', '最近の活動')],['cost',ui('费用最高','Highest cost', '費用が高い順')],['tokens',ui('用量最高','Most tokens', '使用量が多い順')]],filters.sort);
    view.innerHTML = `<section class="work-overview"><dl class="report-metrics">${metric(ui('工作项','Work items', '作業項目'),count(total))}${metric(ui('已记录 Token','Recorded tokens', '記録済みトークン'),totals.tokens === null ? '—' : count(totals.tokens))}${metric(ui('已知估算费用 · USD','Known estimate · USD', '推定できた費用 · USD'),totals.costUsd === null ? '—' : money(totals.costUsd))}</dl>
      ${totals.tokens !== null ? chart : ''}${priceOverview()}</section>
      <section class="work-list"><div class="report-line"><h2>${esc(ui('工作明细','Work items', '作業の詳細'))}</h2>${sorting}</div>
      ${total ? `<p class="work-coverage">${esc(coverage)}</p><div class="work-columns" aria-hidden="true"><span>${esc(ui('对话 / 项目','Conversation / Project', '会話 / プロジェクト'))}</span><span>Token</span><span>${esc(ui('估算费用','Est. USD', '推定費用'))}</span></div>${data.items.map(workRow).join('')}` : empty(ui('这个范围内没有工作记录。可以切换时间或项目。','No work items in this range. Try another period or project.', 'この範囲に作業履歴はありません。期間またはプロジェクトを変更してください。'))}
      <div class="report-pager"></div></section><div class="work-extras"></div>`;
    for (const toggle of view.querySelectorAll('[data-fee]')) {
      toggle.onclick=()=>{
        const panel=toggle.nextElementSibling;
        if (!panel.childElementCount) panel.innerHTML=feeDetails(data.items[Number(toggle.dataset.fee)].breakdown);
        panel.hidden=!panel.hidden;
        toggle.setAttribute('aria-expanded',String(!panel.hidden));
      };
    }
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
    fold.innerHTML = `<summary>${esc(ui('模型参考单价','Model reference prices', 'モデル別参考単価'))}</summary>
      <p>${esc(ui('按记录的模型名称设置每百万 Token 的美元单价。手动单价优先，适用于全部档位和历史记录，恢复默认后使用内置单价。','Custom USD rates per million tokens override all tiers for the recorded name, including historical usage. Reset to use built-in prices.', '記録されたモデル名ごとに 100 万トークン単位の米ドル料金を指定できます。手動単価は全区分と履歴に優先し、リセットすると内蔵単価に戻ります。'))}</p>
      <form class="work-rate-form"><label>${esc(ui('模型名称','Model name', 'モデル名'))}<input name="model" list="work-rate-models" required autocomplete="off"></label>
      <datalist id="work-rate-models">${names.map(m=>`<option value="${esc(m)}"></option>`).join('')}</datalist>
      ${numeric('inputUsd',ui('输入（含缓存写入）','Input (including cache writes)', '入力（キャッシュ書き込みを含む）'))}${numeric('cachedUsd',ui('缓存读取','Cache reads', 'キャッシュ読み取り'))}${numeric('outputUsd',ui('输出','Output', '出力'))}
      <div class="work-rate-actions"><button class="btn" type="submit">${esc(ui('保存并重算','Save and recalculate', '保存して再計算'))}</button>${button('remove-rate',ui('恢复默认','Restore default', '既定値に戻す'))}</div><p role="status"></p></form>`;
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
    host.innerHTML = engines().map(engine => `<details class="report-fold" data-detail-engine="${esc(engine)}"><summary>${esc(engineLabel(engine))} · ${esc(ui('整机用量明细','Machine-wide usage', 'マシン全体の使用量'))}</summary><div data-usage-detail></div></details>`).join('')
      + (supported('live') ? `<details class="report-fold" data-live><summary>${esc(ui('Claude Code · 今日用量与预算提醒','Claude Code · Today’s usage and budget alert', 'Claude Code · 今日の使用量と予算通知'))}</summary><div data-live-body></div></details>` : '')
      + (supported('wrapped') ? button('share',ui('生成整机回顾卡片','Create a machine recap card', 'マシン全体の振り返りカードを作成')) : '');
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
          else body.innerHTML = empty(ui('暂无用量记录','No usage records', '使用履歴なし'));
        } catch (error) {
          if (signal.aborted) return;
          delete fold.dataset.loaded;
          body.innerHTML = empty(error.status === 404 ? ui('暂无用量记录','No usage records', '使用履歴なし') : error.message);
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
        body.innerHTML = `<p role="status"></p>${supported('budget') ? `<form class="report-budget"><label>${esc(ui('每日费用提醒（美元，0 为关闭）','Daily alert in USD (0 disables)', '1 日の費用通知（米ドル、0 で無効）'))}<input name="amount" type="number" min="0" step="any" required></label>${button('save',ui('保存','Save', '保存')).replace('type="button"','type="submit"')}</form>` : ''}`;
        const note = body.querySelector('[role="status"]'), form = body.querySelector('form');
        if (form) form.onsubmit = async event => {
          event.preventDefault(); const amount = form.elements.amount.valueAsNumber, submit = form.querySelector('button'); submit.disabled = true;
          try { await api('PUT',path('reports/budget'),{dailyBudget:amount},{signal}); note.textContent = ui('已保存预算提醒','Budget alert saved', '予算通知を保存しました'); }
          catch(error) { if (!signal.aborted) note.textContent = error.message; }
          finally { submit.disabled = false; }
        };
        async function sample() {
          if (signal.aborted || !live.open || !note.isConnected) return;
          if (!document.hidden) try {
            const d = await api('GET',path('reports/live'),undefined,{signal});
            if (signal.aborted || !note.isConnected) return;
            note.textContent = ui('今日估算费用','Estimated today', '今日の推定費用')+' $'+d.cost+' · '+ui('每小时','Hourly', '時間別')+' $'+d.burnPerHour+' · '+ui('活跃会话','Active sessions', 'アクティブな会話')+' '+d.activeSessions;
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
    host.innerHTML = `<span>${total ? `${offset+1}–${Math.min(offset+size,total)} / ${total}` : '0'}</span>${total>size ? button('prev',ui('上一页','Previous', '前へ')) + button('next',ui('下一页','Next', '次へ')) : ''}`;
    for (const [action,step,disabled] of [['prev',-size,offset===0],['next',size,offset+size>=total]]) {
      const b=host.querySelector(`[data-action="${action}"]`); if (!b) continue;
      b.disabled=disabled; b.onclick=()=>{offset+=step; move();};
    }
  }
  function diagnosticControls() {
    const ids = [...new Set(data.items.map(r => r.engine).concat(filters.engine).filter(Boolean))];
    const purposes = [...new Set(data.items.map(r=>r.purpose || 'other').concat(filters.purpose).filter(Boolean))];
    fields(select('status',ui('状态','Status', '状態'),[['',ui('全部请求','All requests', '全リクエスト')],['failed',ui('失败请求','Failed requests', '失敗したリクエスト')]],filters.status)
      + select('engine',ui('引擎','Engine', 'エンジン'),[['',ui('全部','All', 'すべて')],...ids.map(id=>[id,engineLabel(id)])],filters.engine)
      + select('purpose',ui('用途','Purpose', '用途'),[['',ui('全部','All', 'すべて')],...purposes.map(id=>[id,capturePurposeLabel(id)])],filters.purpose)
      + `<input type="search" data-search value="${esc(filters.search)}" placeholder="${esc(ui('搜索模型、代理或会话','Search model, proxy or session', 'モデル、プロキシ、会話を検索'))}" aria-label="${esc(ui('搜索请求','Search requests', 'リクエストを検索'))}">`
      + (filters.session ? button('reset-session',ui('清除会话筛选','Clear session filter', '会話の絞り込みを解除')) : ''), (field,value)=>{filters[field]=value;offset=0;showRequests();});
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
        <span class="report-code ${ok?'ok':'failed'}">${esc(r.status || ui('失败','Failed', '失敗'))}</span><div><strong>${esc(r.model || capturePurposeLabel(r.purpose))}</strong><small>${esc([engineLabel(r.engine),r.upstreamName,capturePurposeLabel(r.purpose,r.purposeInferred)].filter(Boolean).join(' · '))}</small></div>
        <span class="report-duration">${Number.isFinite(r.durationMs)?esc((r.durationMs/1000).toFixed(1)+' s'):'—'}</span><time>${esc(new Date(r.ts || r.startedAt).toLocaleString([], {month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}))}</time></a>`;
    }).join('');
    const storage = data.storage;
    view.innerHTML = (data.indexError || data.indexing ? empty(data.indexError || ui('正在索引历史请求…','Indexing older requests…', '過去のリクエストを索引付け中…')) : '')
      + (table ? `<div class="report-requests">${table}</div>` : empty(data.items.length ? ui('没有匹配的请求。','No matching requests.', '一致するリクエストはありません。') : ui('这台电脑的代理还没有记录请求。经此代理执行一次模型调用后，记录会显示在这里。','No requests recorded yet. A model call through this proxy will appear here.', 'このマシンのプロキシにはまだ記録がありません。このプロキシ経由でモデルを呼び出すと表示されます。')))
      + '<div class="report-pager"></div><p class="report-poll-note" role="status"></p>'
      + (storage ? `<details class="report-fold"><summary>${esc(ui('记录存储','Record storage', '履歴の保存'))}</summary><p>${esc(ui('近期记录','Recent records', '最近の記録'))} · ${Math.ceil(storage.retainedBytes/1048576)} / ${Math.ceil(storage.maxBytes/1048576)} MiB</p>${storage.legacyBytes ? button('archive',ui('清理历史归档','Clear legacy archive', '過去のアーカイブを削除')) : ''}</details>` : '');
    view.querySelectorAll('[data-request]').forEach(a=>a.onclick=e=>{if(e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)return;e.preventDefault();inspect(a.dataset.request);});
    pager(rows.length,showRequests);
    const clear=q('[data-action="archive"]');
    if(clear) clear.onclick=async()=>{
      const signal=controller.signal;
      if(!confirm(ui('永久清理这台电脑的历史归档','Permanently clear the legacy archive on', 'このマシンの過去のアーカイブを完全に削除')+' · '+machine.label+'?'))return;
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

// Prompt text is archived data. Only standalone markup outside fenced examples
// defines section boundaries. Keep the original string for copy, search and raw view.
function splitPromptSections(source) {
  const lines = source.split(/\r\n|[\r\n]/);
  const tokens = [], tags = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      const body = [];
      const close = new RegExp('^ {0,3}' + fence[1][0] + '{' + fence[1].length + ',}[ \\t]*$');
      while (++i < lines.length && !close.test(lines[i])) body.push(lines[i]);
      tokens.push({ code: body.join('\n') });
      continue;
    }
    const tag = /^\s*<(\/?)([A-Za-z][\w:.-]*)(?:\s+[^<>]*)?>\s*$/.exec(line);
    const token = { line };
    if (tag && !/\/\s*>\s*$/.test(line)) {
      if (!tag[1]) tags.push({ name: tag[2], token });
      else if (tags.at(-1)?.name === tag[2]) {
        const name = line.trim().slice(2, -1).trim();
        if (name === tag[2] || tags.at(-1).token.line.trim() === '<' + name + '>') {
          tags.pop().token.open = name;
          token.close = true;
        }
      }
    }
    tokens.push(token);
  }
  const sections = [], path = [];
  let chunks = [], prose = [], freshHeading = false;
  function flushProse() {
    const value = prose.join('\n').replace(/^\n+|\n+$/g, '');
    if (value.trim()) chunks.push({ text: value });
    prose = [];
  }
  function finish(keepHeading = false) {
    flushProse();
    if (chunks.length || (keepHeading && freshHeading)) sections.push({ path: path.map(p => p.title), chunks });
    chunks = []; freshHeading = false;
  }
  for (const token of tokens) {
    if ('code' in token) { flushProse(); chunks.push(token); continue; }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/.exec(token.line);
    if (token.open) {
      finish();
      path.push({ title: token.open, tag: true });
    } else if (token.close) {
      finish(true);
      while (path.length && !path.pop().tag) { /* unwind headings inside this tag */ }
    } else if (heading) {
      const level = heading[1].length;
      finish(path.at(-1)?.level >= level);
      while (path.at(-1)?.level >= level) path.pop();
      path.push({ title: heading[2].replace(/\s+#+$/, ''), level });
      freshHeading = true;
    } else prose.push(token.line);
  }
  finish(true);
  return sections;
}

function createPromptView(source) {
  const element = document.createElement('div'); element.className = 'prompt-view';
  const toolbar = document.createElement('div'); toolbar.className = 'prompt-toolbar';
  const modes = document.createElement('div'); modes.className = 'prompt-modes'; modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', ui('提示词显示方式', 'Prompt display', 'プロンプトの表示方法'));
  const button = (text, parent) => {
    const node = document.createElement('button'); node.type = 'button'; node.textContent = text; parent.append(node); return node;
  };
  const read = button(ui('分块阅读', 'Sections', 'セクション'), modes);
  const raw = button(ui('原文', 'Original', '原文'), modes);
  toolbar.append(modes);
  const copy = button(ui('复制原文', 'Copy original', '原文をコピー'), toolbar);
  copy.onclick = async () => {
    try { await copyText(source, copy); toast(ui('已复制原文', 'Original copied', '原文をコピーしました')); }
    catch (err) { toast(err.message, false); }
  };
  const sections = document.createElement('div'); sections.className = 'prompt-sections';
  const original = document.createElement('div'); original.className = 'prompt-original';
  element.append(toolbar, sections, original);

  function body(chunks) {
    const content = document.createElement('div'); content.className = 'prompt-prose';
    for (const chunk of chunks) {
      if ('code' in chunk) {
        const pre = document.createElement('pre'), code = document.createElement('code');
        code.textContent = chunk.code; pre.append(code); content.append(pre);
      } else {
        const block = document.createElement('div'); block.innerHTML = md(chunk.text, ''); content.append(block);
      }
    }
    return content;
  }
  let rawText;
  function show(rawMode) {
    read.setAttribute('aria-pressed', String(!rawMode)); raw.setAttribute('aria-pressed', String(rawMode));
    sections.hidden = rawMode; original.hidden = !rawMode;
    if (rawMode) {
      if (!rawText) {
        rawText = document.createElement('pre'); rawText.className = 'trace-body'; rawText.textContent = source;
        addInlineExpansion(original, rawText); original.append(rawText);
      }
      return rawText;
    }
    if (sections.childElementCount) return;
    const parts = splitPromptSections(source);
    for (const [index, part] of parts.entries()) {
      const lines = part.chunks.reduce((n, c) => n + (c.text ?? c.code).split('\n').length, 0);
      if (!part.path.length && parts.length === 1 && lines <= 16) { sections.append(body(part.chunks)); continue; }
      const details = document.createElement('details'), summary = document.createElement('summary');
      const title = document.createElement('strong');
      title.textContent = part.path.at(-1) || ui('正文', 'Text', '本文');
      summary.append(title);
      if (part.path.length > 1) {
        const parent = document.createElement('small'); parent.textContent = part.path.slice(0, -1).join(' › '); summary.append(parent);
      }
      if (lines > 1) {
        const size = document.createElement('span'); size.className = 'prompt-line-count';
        size.textContent = ui(lines + ' 行', lines + ' lines', lines + ' 行'); summary.append(size);
      }
      details.append(summary); sections.append(details);
      const populate = () => { if (details.open && details.childElementCount === 1) details.append(body(part.chunks)); };
      details.addEventListener('toggle', populate);
      details.populateForSearch = populate;
      details.open = index === 0 && lines <= 16;
      populate();
    }
  }
  read.onclick = () => show(false); raw.onclick = () => show(true);
  show(false);
  return { element, showRaw: () => show(true) };
}
