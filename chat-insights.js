(function () {
  'use strict';
  const panels = new WeakMap(), live = new WeakMap();
  const labels = {
    deadline_passed: ['已过预计期限','Past expected end','予定期限超過'],
    started: ['已启动','Started','起動済み'], timed_out: ['已超时','Timed out','タイムアウト'],
    preparing: ['准备中','Preparing','準備中'], preparing_workspace: ['准备工作区','Preparing workspace','作業環境を準備中'],
    running: ['执行中','Running','実行中'], completed: ['已完成','Completed','完了'],
    failed: ['失败','Failed','失敗'], cancelled: ['已停止','Stopped','停止済み'],
    unknown: ['结果待核对','Outcome unknown','結果未確認'], interrupted: ['已中断','Interrupted','中断'],
    returned: ['工具已返回','Tool returned','ツール応答あり'], receipt: ['后台启动回执，结果未知','Launch recorded, outcome unknown','起動記録あり・結果不明'],
    error: ['工具调用失败','Tool call failed','ツール呼び出し失敗'], pending: ['待处理','Pending','未着手'], in_progress: ['进行中','In progress','進行中'],
  };
  const text = value => typeof value === 'string' ? value.trim().slice(0, 180) : '';
  function jobs(snapshot, id) {
    if (!id) return [];
    const rows = [...(snapshot.items || []), ...(snapshot.preparing || [])].filter(row => row.kind !== 'monitor');
    const matches = row => (row.sessionId || row.requestedId || row.conversationId) === id;
    const roots = new Set(rows.filter(matches).map(row => row.id).filter(Boolean));
    const seen = new Set();
    return rows.filter(row => {
      if (!matches(row) && !roots.has(row.parentRunId) && !roots.has(row.rootRunId)) return false;
      const key = row.messageId || row.id;
      if (key && seen.has(key)) return false;
      seen.add(key); return true;
    }).map(row => ({ child: !!row.parentRunId || row.kind === 'background', state: row.state,
      name: text(row.prompt) || row.id, detail: text(row.error || row.reason) }));
  }

  // A successful Agent tool call may only be a launch receipt. Never derive an
  // agent's outcome from its parent's result or from monitor expiry.
  function toolTasks(messages) {
    const agents = [], tasks = new Map(); let todos = [];
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      for (const tool of message.tools || []) {
        const input = tool.input || {};
        if (tool.task && tool.task.kind !== 'monitor') {
          agents.push({ child:true, name:tool.task.name, state:tool.task.state, detail:tool.task.detail });
        } else if (tool.name === 'Agent' || tool.name === 'Task') {
          const state = tool.state === 'done' ? (input.run_in_background === true ? 'receipt' : 'returned') : tool.state;
          agents.push({ child:true, name:text(input.description) || tool.name, state });
        }
        if (tool.state !== 'done') continue;
        if (tool.name === 'update_plan') {
          // Native Codex rollouts have plan/step; the streaming runner has items/text.
          const steps = input.plan || input.items;
          if (Array.isArray(steps)) todos = steps.map(step => ({
            name:text(step?.step || step?.text), state:step?.status || (step?.completed === true ? 'completed' : step?.completed === false ? 'pending' : 'unknown')
          })).filter(step => step.name);
        }
        if (tool.name === 'TodoWrite' && Array.isArray(input.todos)) {
          todos = input.todos.filter(t => text(t?.content)).map(t => ({ name:text(t.content), state:t.status }));
        }
        if (tool.name === 'TaskCreate') {
          const output = Array.isArray(tool.output) ? tool.output.find(b => b?.type === 'text')?.text : tool.output;
          const id = text(output).match(/^Task #(\d+) created successfully\b/i)?.[1];
          if (id) tasks.set(id, { name:`#${id} ${text(input.subject)}`, state:'pending' });
        }
        if (tool.name === 'TaskUpdate' && /^\d+$/.test(input.taskId)) {
          const id = String(input.taskId), old = tasks.get(id);
          if (input.status === 'deleted') tasks.delete(id);
          else tasks.set(id, { name:text(input.subject) ? `#${id} ${text(input.subject)}` : old?.name || `#${id}`, state:input.status || old?.state });
        }
      }
    }
    return [...todos, ...tasks.values(), ...agents];
  }

  function event(view, run, kind, data) {
    if (!['meta','subtask_started','subtask_finished','tool','tool_result','done','stopped','end','error'].includes(kind) && !(kind === 'status' && data.kind === 'background_task')) return;
    let current = live.get(view);
    if (!current || current.run !== run.taskState.subtasks) {
      current = { run:run.taskState.subtasks, children:new Map() }; live.set(view, current);
    }
    const id = data.taskId || data.id;
    if (id && (kind === 'subtask_started' || kind === 'subtask_finished')) {
      const name = text(data.name) || current.children.get(id)?.name || id;
      const state = kind === 'subtask_started' ? 'running' : data.isError ? 'failed' : 'completed';
      current.children.set(id, { child:true, name, state });
    }
    if (['stopped','error','end'].includes(kind)) {
      for (const row of current.children.values()) if (row.state === 'running') row.state = 'unknown';
    }
    // The stream updates tool records and adopts the real session id synchronously.
    queueMicrotask(() => panels.get(view)?.onEvent());
  }

  function captures(items, sessionId, engine) {
    const rows = items.filter(r => r.sessionId === sessionId && r.engine === engine && r.status >= 200 && r.status < 300)
      .sort((a,b) => Date.parse(b.startedAt || b.ts) - Date.parse(a.startedAt || a.ts));
    return { request:rows.find(r => r.purpose === 'model_request'), compact:rows.find(r => r.purpose === 'compaction') };
  }
  function inputUsage(record, sessionId) {
    if (!sessionId || (record.observation?.sessionId || record.sessionId) !== sessionId || record.incomplete) return null;
    const u = record.usage;
    if (!u) return null;
    // Inspector normalizes both engines to disjoint input/cache counters.
    const counts = [u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens];
    if (!counts.every(n => Number.isSafeInteger(n) && n >= 0)) return null;
    const total = counts.reduce((a,b) => a+b);
    return Number.isSafeInteger(total) && total > 0 ? total : null;
  }
  const el = (tag, label) => {
    const node = document.createElement(tag); if (label != null) node.textContent = label; return node;
  };
  function button(label, fn) {
    const node = el('button', label); node.type = 'button'; node.onclick = fn; return node;
  }
  // Keep the accordion local to a reply. The tool ID stays stable when its
  // launch receipt arrives, and when the transcript replaces a streamed turn.
  const openPanels = new WeakMap();
  function replyTasks(body, message, view, tr) {
    const article = body.parentElement;
    if (!article || !view || message.role !== 'assistant') return;
    const rows = [];
    for (const tool of message.tools || []) {
      const task = tool.task || globalThis.ConversationState?.replyTasks?.fromTool(tool);
      if (task) rows.push({ task, tool });
    }
    for (const task of message.subtasks || []) rows.push({ task });
    let group = article.querySelector(':scope > .reply-tasks');
    if (!rows.length) { group?.remove(); return; }
    if (!openPanels.has(view)) openPanels.set(view, new Set());
    const expanded = openPanels.get(view);
    function remember(node, key) {
      node.open = expanded.has(key);
      node.ontoggle = () => {
        if (!node.isConnected) return;
        if (node.open) expanded.add(key); else expanded.delete(key);
      };
    }
    if (!group) {
      group = el('details'); group.className = 'reply-tasks';
      const summary = el('summary');
      summary.append(el('span'),el('small'));
      group.append(summary,el('div'));
      remember(group, 'group:' + rows[0].task.key);
      article.append(group);
      const shortcut = article.querySelector(':scope > .chat-monitor-shortcut');
      if (shortcut) group.append(shortcut);
    }
    const counts = new Map();
    const states = rows.map(({task}) => {
      let state = task.state;
      if (task.kind === 'monitor' && task.id && ['started','receipt'].includes(state)) {
        const monitor = view.monitorRows?.find(row=>row.id === task.id);
        const status = monitor && monitorState(monitor);
        if (status && status !== 'recorded') state = status === 'stopped' ? 'cancelled' : status;
      }
      counts.set(state,(counts.get(state) || 0) + 1);
      return state;
    });
    const title = tr('子任务','Subtasks','サブタスク');
    const summary = group.firstElementChild;
    summary.firstElementChild.textContent = title + ' ' + rows.length;
    const label = state => tr(...(Object.hasOwn(labels,state) ? labels[state] : labels.unknown));
    summary.lastElementChild.replaceChildren(...[...counts].map(([state,n]) =>
      el('span', (counts.size > 1 ? n + ' ' : '') + label(state))));
    group.dataset.state = counts.has('running') ? 'running' : counts.has('failed') ? 'failed' : states[0];
    const list = summary.nextElementSibling;
    const draw = () => {
      if (!group.open) return;
      rows.forEach(({task,tool},i) => {
        let row = list.children[i];
        if (!row || row.dataset.key !== task.key) {
          const next = el('details'); next.dataset.key = task.key;
          const heading = el('summary');
          heading.append(el('span'),el('small'));
          next.append(heading,el('div'));
          remember(next,'task:' + task.key);
          if (row) row.replaceWith(next); else list.append(next);
          row = next;
        }
        row.dataset.state = states[i];
        const heading = row.firstElementChild;
        heading.firstElementChild.textContent = task.name || title;
        heading.lastElementChild.textContent = label(states[i]);
        const info = row.lastElementChild;
        const kind = task.kind === 'agent' ? tr('子 Agent','Agent','子エージェント')
          : task.kind === 'monitor' ? tr('监控','Monitor','監視') : tr('后台任务','Background task','バックグラウンドタスク');
        const timestamp = task.updatedAt || task.startedAt;
        const time = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
        const count = task.toolCount && tr(`${task.toolCount} 次工具调用`,`${task.toolCount} tool calls`,`ツール ${task.toolCount} 回`);
        const meta = [kind,tool?.input?.subagent_type,task.model,count,Number.isFinite(time) && new Date(time).toLocaleTimeString()].filter(Boolean);
        const output = Array.isArray(tool?.output) ? tool.output.find(b=>b?.type === 'text')?.text : tool?.output;
        const request = tool?.input?.prompt || tool?.input?.message || tool?.input?.content || tool?.input?.command || tool?.input?.cmd;
        const result = task.detail || (['completed','failed'].includes(states[i]) && output);
        const lines = [meta.join(' · '), request !== task.name && request, result, task.id].filter(x=>typeof x === 'string' && x);
        const content = lines.map(line=>line.length > 1600 ? line.slice(0,1600)+'…' : line).join('\n');
        if (info.textContent !== content) info.textContent = content;
      });
      while (list.children.length > rows.length) list.lastElementChild.remove();
    };
    if (!group.draw) group.addEventListener('toggle', () => group.draw());
    group.draw = draw;
    draw();
  }
  function monitorState(row, now = Date.now()) {
    return row.state === 'started' && row.expiresAt && row.expiresAt <= now ? 'deadline_passed' : row.state;
  }
  function mount(anchor, view, api, tr, monitorStatus) {
    const menu = el('section'), header = el('header'), body = el('div'), list = el('ol'), monitors = el('ol');
    menu.className = 'chat-insights';
    menu.popover = 'auto';
    menu.setAttribute('role','dialog');
    anchor.popoverTargetElement = menu;
    anchor.after(menu);
    anchor.hidden = false;
    const note = el('small'), context = el('p');
    context.setAttribute('role','status');
    const refresh = button('', load), inspect = button('', readUsage);
    const close = button('×', () => menu.hidePopover());
    const plan = el('ol'); plan.className = 'activity-plan';
    const sections = { plan, tasks:list, monitors, context };
    const choices = {};
    for (const name of Object.keys(sections)) {
      choices[name] = button('', () => select(name));
      header.append(choices[name]);
    }
    header.append(close);
    const controls = el('footer');
    controls.append(note, refresh, inspect);
    body.append(plan, list, monitors, context);
    menu.append(header, body, controls);
    let snapshot = [], owner = '', revision = 0, selected = 'plan', requestedMonitor = '';
    const key = () => JSON.stringify([view.sessionId,view.machineId,view.engine]);
    const opened = () => menu.matches(':popover-open');
    function select(name) {
      selected = name;
      body.scrollTop = 0;
      paint();
      if (name === 'tasks' && !refresh.disabled) load();
      if (name === 'context' && !inspect.disabled) readUsage();
    }
    function paintMonitors(rows) {
      monitors.replaceChildren();
      for (const row of rows) {
        const item = el('li'), state = monitorState(row);
        const label = Object.hasOwn(monitorStatus,state) ? tr(...monitorStatus[state].slice(1)) : tr('状态未知','Status unknown','状態不明');
        const tag = el('strong', label); tag.dataset.state = state;
        item.dataset.monitorId = row.id;
        item.tabIndex = -1;
        const due = row.expiresAt && ['started','deadline_passed'].includes(state)
          ? tr('预计到期','Due','終了予定') + ' ' + new Date(row.expiresAt).toLocaleString(document.documentElement.lang) : '';
        item.append(el('span',row.description || tr('后台监控','Background monitor','バックグラウンドモニター')),tag,
          el('small',[due,row.id].filter(Boolean).join(' · ')));
        monitors.append(item);
      }
      if (!rows.length) monitors.append(el('li',tr('此对话暂无监控','No monitors in this conversation','この会話に監視はありません')));
    }
    function updateIndicator() {
      const rows = view.monitorRows || [];
      const active = [...(live.get(view)?.children.values() || [])].some(c => c.state === 'running') || rows.some(r => monitorState(r) === 'started');
      const title = tr('会话动态','Activity','会話の状況');
      const label = anchor.querySelector('span');
      if (label.textContent !== title) label.textContent = title;
      anchor.title = title + (active ? tr(' · 进行中',' · Active',' · 実行中') : '');
      anchor.setAttribute('aria-label',anchor.title);
      anchor.classList.toggle('has-activity',active);
      menu.setAttribute('aria-label',title);
    }
    function paint() {
      if (owner !== key()) {
        owner = key(); revision++; snapshot = []; context.textContent = note.textContent = '';
        refresh.disabled = inspect.disabled = false;
      }
      updateIndicator();
      if (!opened()) return;
      const children = [...(live.get(view)?.children.values() || [])];
      const rows = view.monitorRows || [];

      close.setAttribute('aria-label',tr('关闭','Close','閉じる'));
      const records = toolTasks(view.messages);
      const steps = records.filter(row => !row.child);
      const agents = [...children, ...records.filter(row => row.child)];
      const running = agents.filter(row => row.state === 'running').length;
      const done = steps.filter(row => row.state === 'completed').length;
      choices.plan.textContent = tr('规划','Plan','計画') + (steps.length ? ` ${done}/${steps.length}` : '');
      choices.tasks.textContent = tr('子任务','Subtasks','サブタスク') + (running ? ` ${running}` : '');
      choices.monitors.textContent = tr('监控','Monitors','監視') + (rows.length ? ' ' + rows.length : '');
      choices.context.textContent = tr('上下文','Context','コンテキスト');
      for (const [name, section] of Object.entries(sections)) {
        choices[name].setAttribute('aria-pressed', String(name === selected));
        section.hidden = name !== selected;
      }
      refresh.textContent = inspect.textContent = tr('刷新','Refresh','更新');
      note.hidden = refresh.hidden = selected !== 'tasks';
      inspect.hidden = selected !== 'context';
      controls.hidden = selected === 'monitors' || selected === 'plan';
      if (selected === 'plan') {
        plan.replaceChildren();
        for (const [index, step] of steps.entries()) {
          const state = Object.hasOwn(labels, step.state) ? step.state : 'unknown';
          const item = el('li'), name = el('span',step.name);
          const marker = el('strong',state === 'completed' ? '✓' : String(index+1));
          marker.dataset.state = state;
          if (state === 'in_progress') item.setAttribute('aria-current','step');
          item.append(marker, name, el('small',tr(...labels[state]))); plan.append(item);
        }
        if (!steps.length) plan.append(el('li',tr('已加载的消息中没有规划步骤','No plan in loaded messages','読み込み済みの計画はありません')));
        return;
      }
      if (selected === 'monitors') return paintMonitors(rows);
      if (selected !== 'tasks') return;
      paintTasks(agents);
    }
    function paintTasks(children) {
      const rows = [...children, ...snapshot.filter(row => row.child)];
      list.replaceChildren();
      for (const row of rows) {
        const item = el('li'), state = Object.hasOwn(labels,row.state) ? row.state : 'unknown';
        const tag = el('strong', tr(...labels[state])); tag.dataset.state = state;
        item.append(tag, el('span', (row.child ? tr('子任务 · ','Subtask · ','子タスク · ') : '') + (row.name || choices.tasks.textContent)));
        if (row.detail) item.append(el('small', row.detail));
        list.append(item);
      }
      if (!rows.length) list.append(el('li',tr('暂无子任务','No subtasks','サブタスクはありません')));
    }
    async function load() {
      const token = revision;
      refresh.disabled = true; note.textContent = tr('读取中…','Loading…','読み込み中…');
      try {
        const result = await api('GET','tasks');
        if (token !== revision || owner !== key()) return;
        snapshot = jobs(result,view.sessionId);
        note.textContent = result.unavailable?.length ? tr('部分面板不可用','Some panels unavailable','一部のパネルを取得できません') : '';
      } catch {
        if (token === revision) note.textContent = tr('执行记录暂不可读，未更新','Run history unavailable; not refreshed','実行履歴を更新できません');
      } finally { if (token === revision) { refresh.disabled = false; paint(); } }
    }
    async function readUsage() {
      const token = revision, { sessionId, machineId, engine } = view;
      if (!sessionId || !machineId || view.draftId) { context.textContent = tr('会话位置尚未确认','Session location unknown','会話の場所が未確認です'); return; }
      const valid = () => token === revision && owner === key();
      inspect.disabled = true; context.textContent = tr('查询请求诊断…','Checking inspector…','リクエストを確認中…');
      const lines = [];
      try {
        const result = await api('GET','inspector?' + new URLSearchParams({ sessionId, machineId }));
        if (!valid()) return;
        const { request, compact } = captures(result.items,sessionId,engine);
        if (compact) lines.push(tr('疑似压缩/摘要请求','Possible compaction/summary request','圧縮・要約リクエストの可能性') + ' · ' + compact.ts);
        if (request) {
          const record = request.usage ? request : await api('GET','inspector/' + encodeURIComponent(request.key) + '?' + new URLSearchParams({ machineId }));
          const total = inputUsage(record,sessionId);
          if (total !== null) lines.push(tr('最近捕获的模型输入（含缓存）','Latest captured input incl. cache','直近の入力（キャッシュ含む）') + ` · ${total.toLocaleString()} tokens · ${request.ts}`);
          else lines.push(tr('最近请求没有完整输入计数','Incomplete input counts','入力数の記録が不完全です'));
        } else lines.push(tr('此机器暂无匹配的模型请求','No matching requests on this machine','このマシンに該当するリクエストはありません'));
        lines.push(tr('未提供当前窗口占用率或压缩阈值','Window utilization and compaction threshold unavailable','使用率・圧縮しきい値は不明です'));
      } catch { lines.push(tr('请求诊断暂不可读','Inspector unavailable','リクエスト情報を取得できません')); }
      finally { if (valid()) { inspect.disabled = false; context.textContent = lines.join('\n'); } }
    }
    function sync() {
      scheduleExpiry(anchor, view.monitorRows || [], sync);
      paint();
    }
    function focusMonitor() {
      select('monitors');
      const item = [...monitors.children].find(node => node.dataset.monitorId === requestedMonitor);
      requestedMonitor = '';
      if (item) {
        item.focus({ preventScroll:true });
        body.scrollTop = item.offsetTop;
      }
    }
    function position() {
      const rect = anchor.getBoundingClientRect();
      const space = document.documentElement.clientWidth;
      const toolbar = anchor.closest('#toolbar').getBoundingClientRect();
      menu.style.width = Math.max(0, toolbar.width - 16) + 'px';
      menu.style.top = (toolbar.bottom + 4) + 'px';
      menu.style.right = Math.max(8, Math.min(space - rect.right, space - toolbar.left - menu.offsetWidth - 8)) + 'px';
    }
    const observer = new ResizeObserver(position);
    menu.onbeforetoggle = event => {
      if (event.newState === 'closed') observer.disconnect();
    };
    menu.ontoggle = () => {
      if (!opened()) return;
      observer.observe(anchor.closest('#toolbar'));
      position();
      if (requestedMonitor) focusMonitor();
      else select(selected);
    };
    panels.set(view,{ sync, onEvent() {
      if (selected === 'tasks' || selected === 'plan' || !opened() || owner !== key()) paint();
      else updateIndicator();
    }, showMonitor(id) {
      requestedMonitor = id;
      if (opened()) focusMonitor();
      else menu.showPopover();
    } });
    sync();
  }

  function annotate(preview, image, tr, apply) {
    const label = tr('标注','Annotate','注釈');
    const edit = button(label, () => {
      const dialog = el('dialog'), canvas = el('canvas'), tools = el('div'), status = el('small');
      dialog.className = 'chat-annotation'; dialog.setAttribute('aria-label', label);
      status.setAttribute('role','status');
      const source = new Image(), ctx = canvas.getContext('2d'), strokes = [];
      let pointer = null;
      const undo = button(tr('撤销','Undo','元に戻す'), () => { strokes.pop(); draw(); });
      const cancel = button(tr('取消','Cancel','キャンセル'), () => dialog.close());
      const save = button(tr('应用到待发送图片','Apply to attachment','添付画像に適用'), () => {
        try {
          const url = canvas.toDataURL('image/png'), data = url.split(',')[1];
          if (!data || data.length > 4 * Math.ceil(5 * 1024 * 1024 / 3)) throw new Error();
          apply({ mimeType:'image/png', data }); dialog.close();
        } catch { status.textContent = tr('导出失败或超过 5 MB，原图未更改','Export failed or exceeds 5 MB; original kept','書き出し失敗または 5 MB 超。元画像を保持します'); }
      });
      undo.disabled = save.disabled = true;
      function draw() {
        ctx.clearRect(0,0,canvas.width,canvas.height); ctx.drawImage(source,0,0);
        ctx.lineCap = ctx.lineJoin = 'round'; ctx.strokeStyle = '#ef3038';
        ctx.lineWidth = Math.max(2,canvas.width / canvas.getBoundingClientRect().width * 3);
        for (const points of strokes) {
          ctx.beginPath(); ctx.moveTo(...points[0]);
          for (const point of points) ctx.lineTo(...point);
          ctx.stroke();
        }
        undo.disabled = save.disabled = !strokes.length;
      }
      function point(e) {
        const r = canvas.getBoundingClientRect();
        return [(e.clientX-r.left)*canvas.width/r.width, (e.clientY-r.top)*canvas.height/r.height];
      }
      canvas.onpointerdown = e => {
        if (pointer !== null || e.button !== 0) return;
        pointer = e.pointerId; canvas.setPointerCapture(pointer); strokes.push([point(e)]); draw();
      };
      canvas.onpointermove = e => { if (pointer === e.pointerId) { strokes.at(-1).push(point(e)); draw(); } };
      canvas.onlostpointercapture = () => { pointer = null; };
      source.onerror = () => { status.textContent = tr('无法打开图片','Cannot open image','画像を開けません'); };
      source.onload = () => {
        if (!dialog.open) return;
        if (!ctx || source.width * source.height > 16777216 || Math.max(source.width,source.height) > 8192) {
          status.textContent = tr('图片过大，无法标注','Image too large to annotate','画像が大きすぎます'); return;
        }
        canvas.width = source.width; canvas.height = source.height; canvas.hidden = false; draw();
      };
      canvas.hidden = true; tools.append(undo,cancel,save);
      dialog.append(el('strong',tr('拖动画线 · 应用后转为静态 PNG','Drag to draw · Applies as still PNG','ドラッグで描画・静止 PNG に変換')),canvas,status,tools);
      dialog.onclose = () => dialog.remove(); document.body.append(dialog); dialog.showModal();
      source.src = `data:${image.mimeType};base64,${image.data}`;
    });
    edit.className = 'chat-annotate'; preview.append(edit);
  }
  function scheduleExpiry(menu, rows, repaint) {
    clearTimeout(menu.expiryTimer);
    const now = Date.now();
    const due = rows.reduce((next, row) => row.state === 'started' && row.expiresAt > now ? Math.min(next, row.expiresAt) : next, Infinity);
    if (Number.isFinite(due)) menu.expiryTimer = setTimeout(() => {
      if (menu.isConnected) repaint();
    }, Math.min(due - now, 2147483647));
  }
  const api = { replyTasks, mount, monitorState, refresh:view => panels.get(view)?.sync(),
    showMonitor:(view,id) => panels.get(view)?.showMonitor(id), event, annotate, jobs, toolTasks, captures, inputUsage, scheduleExpiry };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.ChatInsights = api;
})();
