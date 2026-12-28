(function () {
  'use strict';
  const {codexDisplayText} = typeof module === 'object' && module.exports ? require('./conversation-state') : globalThis.ConversationState;
  const labels = {
    deadline_passed: ['已过预计期限','Past expected end','予定期限超過'],
    unconfirmed: ['待确认','Unconfirmed','未確認'],
    started: ['已启动','Started','起動済み'], timed_out: ['已超时','Timed out','タイムアウト'],
    running: ['执行中','Running','実行中'], completed: ['已完成','Completed','完了'],
    failed: ['失败','Failed','失敗'], cancelled: ['已停止','Stopped','停止済み'],
    unknown: ['结果待核对','Outcome unknown','結果未確認'], interrupted: ['已中断','Interrupted','中断'],
    returned: ['工具已返回','Tool returned','ツール応答あり'], receipt: ['后台启动回执，结果未知','Launch recorded, outcome unknown','起動記録あり・結果不明'],
    error: ['工具调用失败','Tool call failed','ツール呼び出し失敗'], pending: ['待处理','Pending','未着手'], in_progress: ['进行中','In progress','進行中'],
  };
  const text = value => typeof value === 'string' ? value.trim().slice(0, 180) : '';
  const planTools = new Set(['TaskCreate','TaskUpdate','update_plan','TodoWrite']);
  function planSteps(messages) {
    const tasks = new Map(); let todos = [];
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      for (const tool of message.tools || []) {
        const input = tool.input || {};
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
    return [...todos, ...tasks.values()];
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
  const taskTime = value => typeof value === 'number' ? value : Date.parse(value);
  function taskElapsed(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    const sec = Math.floor(ms / 1000);
    return sec >= 60 ? Math.floor(sec/60)+'m '+sec%60+'s' : sec+'s';
  }
  // Live managed turns and read-only transcript followers share the same
  // presentation. No timer or execution control belongs to a history row.
  function claudeWork(article, startedAt, tools, tr, awaitingTool=false) {
    if (!article.classList.contains('claude-working')) {
      article.classList.add('claude-working');
      article.querySelector('.chat-message-body')?.followClaude?.(true,awaitingTool);
    }
    if (Number.isFinite(startedAt)) {
      let clock=article.querySelector('.claude-elapsed');
      if (!clock) {
        clock=el('div'); clock.className='claude-elapsed';
        clock.setAttribute('aria-live','off');
        article.prepend(clock);
      }
      const sec=Math.max(0,Math.floor((Date.now()-startedAt)/1000));
      const h=Math.floor(sec/3600), m=Math.floor(sec/60)%60, s=sec%60;
      const duration=(hr,min,second)=>(h?h+hr:'')+(m || h?m+min:'')+s+second;
      const value=tr('已工作 '+duration(' 小时 ',' 分 ',' 秒'),'Working for '+duration('h ','m ','s'),'作業中 '+duration('時間 ','分 ','秒'));
      if (clock.textContent!==value) clock.textContent=value;
    }
    const trace=article.querySelector('.chat-tool-trace');
    if (!tools?.length || !trace?.count || trace.steps) return;
    let line=trace.count.querySelector('.claude-tool-line');
    if (!line) {
      line=el('span'); line.className='claude-tool-line';
      line.insertAdjacentHTML('afterbegin',icon('terminal'));
      line.append(el('span'),el('span'));
      trace.count.insertBefore(line,trace.count.lastChild);
    }
    // The history reader marks calls without a receipt as interrupted. Only
    // describe them as active while the matching native turn is in tool use.
    const current=tools.findLast(tool=>tool.state==='running' || (awaitingTool && tool.state==='interrupted'));
    const latest=current || tools.at(-1), n=tools.length;
    const bash=tools.every(tool=>tool.name==='Bash');
    const count=bash
      ? tr((current?'已启动 ':'已执行 ')+n+' 条命令',(current?'Started ':'Ran ')+n+(n===1?' command':' commands'),'コマンド '+n+' 件')
      : tr('已调用 '+n+' 次工具',n+(n===1?' tool call':' tool calls'),'ツール呼び出し '+n+' 回');
    // Never put a raw shell command, tool arguments or results in the summary.
    const description=text(latest.input?.description).replace(/\s+/g,' ') || latest.name || 'Tool';
    const caption=line.lastElementChild;
    if (caption.previousElementSibling.textContent!==count) caption.previousElementSibling.textContent=count;
    if (caption.textContent!==description) caption.textContent=caption.title=description;
  }
  function endClaudeWork(article) {
    if (!article?.classList.contains('claude-working')) return;
    article.classList.remove('claude-working');
    article.querySelector('.chat-message-body')?.followClaude?.(false);
    article.querySelector('.claude-elapsed')?.remove();
    article.querySelector('.claude-tool-line')?.remove();
  }

  function followClaude(box,view,observed,tr) {
    if (!box || view.engine!=='claude') return;
    const messages=view.messages || [], last=messages.at(-1);
    const prompt=last?.role==='user'?last:messages.at(-2);
    const signal=last?.claudeActivity, now=Date.now();
    const elapsed=now-Date.parse(signal?.at);
    // The proxy may go idle while a local tool runs. Bridge short gaps only
    // for a fresh turn signal, never revive an abandoned tool from old history.
    const fresh=elapsed>=0 && elapsed<12000;
    const run=view.run, active=run?.turns?.get(run.activeId);
    const attached=run?.nativeAttached && active && !active.finished && !active.article?.isConnected &&
      prompt?.relayMessageId===active.id && !run.terminalContinued;
    const external=!run && observed && !observed.hidden;
    const live=last && !view.partialHistory && !last.interrupted && !last.noResponse &&
      signal?.phase!=='finished' && (attached || external || (fresh && (!run || run.terminalContinued))) &&
      (last.role==='user' || last.role==='assistant' && (signal || !last.text && last.tools?.length));
    const previous=box.claudeFollower;
    const expanded=previous?.row.classList.contains('is-expanded-window');
    const row=live && (expanded ? previous.row : box.firstElementChild.querySelector(':scope > article.chat-message:last-of-type'));
    const start=Date.parse(signal?.startedAt || (prompt?.role==='user' ? prompt.timestamp : undefined));
    const keepOpen=row && row!==previous?.row && previous?.start===start && previous.article.querySelector('.chat-tool-trace[open]');
    if (previous && (!row || row!==previous.row || row.historyRecord!==last)) {
      endClaudeWork(previous.article);
      previous.article.removeAttribute('aria-busy');
      previous.activity.remove();
      if (previous.article!==previous.row) previous.article.remove();
      box.claudeFollower=null;
    }
    if (!row || row.historyRecord!==last) return;
    if (!box.claudeFollower) {
      const article=last.role==='assistant' ? row : el('div');
      if (article!==row) { article.className='claude-pending'; row.after(article); }
      const activity=el('div'), dots=el('span'), label=el('span');
      activity.className='chat-activity'; activity.setAttribute('role','status');
      dots.className='chat-activity-dots'; dots.setAttribute('aria-hidden','true');
      label.className='chat-progress-label';
      activity.append(dots,label);
      article.setAttribute('aria-busy','true');
      article.append(activity);
      box.claudeFollower={row,article,activity,label,start};
      if (keepOpen) {
        globalThis.ChatWindow?.show(row);
        const trace=article.querySelector('.chat-tool-trace');
        if (trace) {
          trace.open=true;
          for (const tool of keepOpen.querySelectorAll('.chat-tool[open]')) {
            const replacement=trace.tools.get(tool.dataset.toolId);
            if (replacement) replacement.open=true;
          }
        }
      }
    }
    const {article,label}=box.claudeFollower;
    const awaitingTool=signal?.phase==='tools' || (signal?.phase==='waiting' && last.tools?.some(t=>t.state==='interrupted'));
    claudeWork(article,start,last.tools,tr,awaitingTool);
    if (keepOpen) {
      const batches=new Set([...keepOpen.querySelectorAll('.claude-batch[open]')].map(g=>g.dataset.first));
      for (const group of article.querySelectorAll('.claude-batch')) {
        if (batches.has(group.dataset.first) || group.querySelector('.chat-tool[open]')) group.open=true;
      }
    }
    const phase=external && observed.dataset.activity==='waiting' ? observed.textContent
      : awaitingTool ? tr('正在执行工具','Running tools','ツールを実行中')
      : tr('思考中','Thinking','考え中');
    if (label.textContent!==phase) label.textContent=phase;
  }

  function tickTasks(box) {
    if (!box) return;
    const now = Date.now();
    for (const clock of box.querySelectorAll('.reply-activity[open] time[data-start], .codex-command time[data-start]')) {
      const next = taskElapsed(now - Number(clock.dataset.start));
      if (next !== clock.textContent) clock.textContent = next;
    }
  }
  // Deltas and Markdown paragraphs are not separate assistant messages.
  // Older streams still have tool boundaries even without a response marker.
  function appendClaudeText(answer,{text,claudeMessageStart}) {
    if (!text) return;
    const parts=answer.claudeMessages ||= [], before=answer.tools.length;
    if (!parts.length || claudeMessageStart || parts.at(-1).toolsBefore!==before) {
      const prefix=answer.text && text.startsWith('\n\n') ? 2 : 0;
      parts.push({start:answer.text.length+prefix,toolsBefore:before});
    }
    answer.text+=text;
  }
  function claudeReply(message,live) {
    const text=message.text || '', parts=message.claudeMessages;
    if (!parts?.length) return {reply:text,steps:message.claudeSteps || []};
    const steps=parts.map(({start,toolsBefore},i)=>({
      toolsBefore,text:parts[i+1]?text.slice(start,parts[i+1].start).trimEnd():text.slice(start),
    }));
    while (steps.length && !steps.at(-1).text.trim()) steps.pop();
    const pending=live && steps.at(-1)?.toolsBefore < message.tools?.length;
    return {reply:pending ? '' : steps.pop()?.text || '',steps};
  }

  // One disclosure per consecutive run of tools. Use only the origin host
  // for web requests, never the query, credentials, command or tool output.
  function labelClaudeBatch(group,tr,awaitingTool) {
    const tools=group.items.map(item=>item.tool);
    const active=tools.findLast(t=>t.state==='running' || (awaitingTool && t.state==='interrupted'));
    const failed=tools.filter(t=>t.state==='error').length;
    const latest=active || tools.at(-1);
    const category=t=>/^(WebFetch|WebSearch)$/i.test(t.name)?'web'
      : t.name==='Bash'?'shell':t.name?.startsWith('mcp__')?'integration':'other';
    const counts=new Map();
    for (const tool of tools) {
      const type=category(tool);
      counts.set(type,(counts.get(type)||0)+1);
    }
    const main=category(latest), web=main==='web', shell=main==='shell';
    const label=Array.from(counts,([type,count])=>{
      const running=active && main===type;
      if (type==='web') return tr(running?'正在进行 '+count+' 次网页搜索':'已搜索网页 '+count+' 次',
        (running?'Searching the web':'Web searches')+' · '+count,'ウェブ検索 '+count+' 回');
      if (type==='shell') return tr((running?'已启动 ':'已执行 ')+count+' 条命令',
        (running?'Started ':'Ran ')+count+(count===1?' command':' commands'),'コマンド '+count+' 件');
      if (type==='integration') return tr('已调用 '+count+' 次集成','Integration calls · '+count,'連携ツール '+count+' 回');
      return tr('已调用 '+count+' 次工具','Tool calls · '+count,'ツール呼び出し '+count+' 回');
    }).join(' · ');
    let description='';
    if (active && web) {
      try {
        const url=new URL(latest.input?.url);
        if (['http:','https:'].includes(url.protocol)) description=latest.name+' '+url.hostname;
      } catch { /* Searches have no URL. */ }
    } else if (!web && (active || counts.size===1)) {
      description=text(latest.input?.description).replace(/\s+/g,' ') || (main==='integration'?'':latest.name);
    }
    const mark=failed ? tr(failed+' 次失败',failed+' failed',failed+' 件失敗')
      : active ? '' : tools.every(t=>t.state==='done') ? '✓' : tr('未收到结果','No result','結果未受信');
    const summary=group.firstElementChild;
    const kind=web?'web':shell?'terminal':'plugins';
    if (group.kind!==kind) {
      group.kind=kind;
      summary.innerHTML=web
        ? '<svg class="svg-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/></svg>'
        : icon(kind);
      summary.append(el('span'),el('small'),el('span'));
    }
    summary.children[1].textContent=label;
    summary.children[2].textContent=description;
    summary.lastChild.textContent=mark;
    group.dataset.state=failed?'error':active?'running':'done';
  }
  function paintClaudeSteps(trace,steps,render,tr,live,awaitingTool=false) {
    if (!trace.steps) {
      trace.classList.add('claude-work');
      trace.steps=[];
      trace.log=el('div'); trace.log.className='claude-log';
      trace.count.replaceWith(el('summary'));
      trace.append(trace.log);
    }
    // Keep existing tool nodes and open groups intact across streamed updates.
    // The last answer can stream for many seconds while its preceding work
    // is immutable. Tool receipts update their own labels in paintChatTool.
    if (live && trace.live && trace.groupedTools===trace.tools.size &&
        trace.steps.length===steps.length && steps.every((step,i)=>trace.steps[i].source===step.text) &&
        !trace.parentElement.querySelector(':scope > .chat-reasoning')) return;
    trace.groupedTools=trace.tools.size;
    const tools=[...trace.tools.values()], rows=[];
    let cursor=0;
    function addTools(end) {
      if (end<=cursor) return;
      const items=tools.slice(cursor,end);
      cursor=end;
      if (!items.length) return;
      // Following a still-running transcript can split a group previously
      // rendered as one. A group belongs to its first tool only.
      let group=items[0].closest('.claude-batch');
      if (group?.items[0]!==items[0]) {
        group=el('details'); group.className='claude-batch';
        group.dataset.first=items[0].dataset.toolId;
        group.append(el('summary'));
      }
      group.items=items;
      for (const item of items) if (item.parentElement!==group) group.append(item);
      labelClaudeBatch(group,tr,awaitingTool);
      rows.push(group);
    }
    steps.forEach(({text,toolsBefore},i)=>{
      addTools(toolsBefore);
      const step=trace.steps[i] ||= el('div');
      step.className='claude-step';
      if (step.source!==text) { step.source=text; step.innerHTML=render(text); }
      rows.push(step);
    });
    addTools(tools.length);
    trace.steps.length=steps.length;
    let at=trace.log.firstChild;
    for(const row of rows) {
      if (row!==at) trace.log.insertBefore(row,at);
      else at=at.nextSibling;
    }
    while(at){const next=at.nextSibling;at.remove();at=next;}
    const reasoning=trace.parentElement.querySelector(':scope > .chat-reasoning');
    if (reasoning) trace.log.before(reasoning);
    if (live!==trace.live) {
      trace.open=live;
      trace.live=live; trace.toggleAttribute('data-live',live);
    }
  }

  // In legacy exec journals a tool or an item separator precedes new text.
  // Never split on blank lines inside a Markdown message or native delta.
  function appendCodexText(answer, {text, codexPhase}, native) {
    if (!text) return;
    const separator = answer.text && text.startsWith('\n\n') ? 2 : 0;
    const parts = answer.codexMessages ||= [];
    const prior = parts.at(-1);
    if (codexPhase || !prior || (!native && prior.phase === 'legacy' && (separator || prior.toolsBefore < answer.tools.length))) {
      parts.push({start:answer.text.length + separator, toolsBefore:answer.tools.length, phase:codexPhase || 'legacy'});
    }
    answer.text += text;
  }
  function codexReply(message, live) {
    const text = message.text || '', parts = message.codexMessages || [];
    const raw = text.slice(0,message.codexNoticeAt), notice = text.slice(raw.length);
    if (!parts.length || parts.at(-1).start >= raw.length) return {reply:codexDisplayText(raw,{live})+notice, steps:message.codexSteps || []};
    const steps = parts.map(({start,toolsBefore},i)=>{
      const next = parts[i+1];
      const visible = codexDisplayText(raw.slice(start,next?.start),{live:live && !next});
      return {toolsBefore,text:next ? visible.trimEnd() : visible};
    });
    // A citation-only item is not a new answer.
    while (steps.length && !steps.at(-1).text.trim()) steps.pop();
    if (!steps.length) return {reply:notice,steps};
    const last = parts[steps.length-1];
    const pending = live && (last.phase === 'commentary' ||
      (last.phase !== 'final_answer' && last.toolsBefore < message.tools?.length));
    return {reply:pending ? '' : steps.pop().text+notice, steps};
  }
  function revealStep(article,snippet,at) {
    const trace = article?.querySelector('.codex-work,.claude-work');
    if (!trace || !snippet) return;
    const record = article.querySelector('.chat-message-body').timing;
    const parts = record?.codexMessages || record?.claudeMessages;
    const step = parts && Number.isInteger(at)
      ? trace.steps[parts.findLastIndex(part=>part.start <= at)]
      : trace.steps.find(node=>node.source.replace(/\s+/g,' ').includes(snippet));
    if (step) { trace.open = true; return step; }
  }
  function shellTitle(tool,task) {
    const title = globalThis.ConversationState.replyTasks.commandTitle;
    const command = tool?.input?.command || tool?.input?.cmd;
    // The CLI formats a shell invocation as /bin/zsh -lc '…'. Feed the
    // inner command through the same restricted parser as background jobs.
    const wrapped = typeof command === 'string' && /^(?:\/[^\s]+\/)?(?:bash|zsh|sh)\s+-[il]*c\s+(['"])([\s\S]*)\1$/.exec(command);
    const source = wrapped ? wrapped[2] : command;
    const script = typeof source === 'string' ? source.replace(/^\s*umask\s+[0-7]{3,4}\s*(?:;|&&|\n)/,'') : '';
    return title(script) || title(task?.commandTitle) || title(task?.name);
  }
  // Keep shell setup, paths and arguments inside the individual disclosure.
  function commandLabel(tool, task, tr) {
    const description = text(tool?.input?.description);
    if (description) return description;
    const program = shellTitle(tool,task);
    if (program) return program;
    const session = /^shell:(\d+)$/.exec(task.id);
    return session ? 'Shell #'+session[1] : tr('命令','Command','コマンド');
  }
  const finishedCommands = new Set(['completed','failed','cancelled','timed_out','interrupted','error']);
  function commandReport(task,tool,tr) {
    const start = taskTime(task.startedAt);
    const duration = taskElapsed(task.durationMs ?? (taskTime(task.updatedAt)-start));
    const code = Number.isInteger(task.exitCode) && tr('退出码','Exit code','終了コード')+' '+task.exitCode;
    const when = taskTime(task.updatedAt || task.startedAt);
    const state = task.state === 'completed' ? 'done' : ['cancelled','interrupted'].includes(task.state) ? 'interrupted' : 'error';
    const status = tr(...labels[task.state]);
    const meta = [status,duration,code,task.model,Number.isFinite(when) && new Date(when).toLocaleTimeString()].filter(Boolean);
    return {
      key:task.activityKey || task.key || task.id, state, name:commandLabel(tool,task,tr),
      label:[status,duration].filter(Boolean).join(' · '),
      input:task.name || '',
      output:[meta.join(' · '),task.detail,task.id].filter(Boolean).join('\n'),
    };
  }
  function revealCommand(body,tool,task) {
    const trace = body.codexTrace();
    let detail = trace.tools.get(tool?.id);
    if (task) {
      const group = trace.querySelector('.reply-commands');
      if (!group) return;
      group.open = true;
      group.draw();
      detail = Array.from(group.lastElementChild.children).find(row=>row.dataset.key === task.key);
    }
    if (!detail) return;
    trace.open = true;
    detail.open = true;
    detail.populateForSearch?.();
    const heading = detail.firstElementChild;
    heading.focus({preventScroll:true});
    // Wait for the copy and expand controls to take their space above the input.
    requestAnimationFrame(()=>{
      if (!detail.isConnected || !detail.open || document.activeElement !== heading) return;
      const list = task ? detail.parentElement : trace.log;
      list.scrollTop += heading.getBoundingClientRect().top - list.getBoundingClientRect().top;
      (detail.offsetHeight <= list.clientHeight ? detail : heading).scrollIntoView({block:'nearest',inline:'nearest'});
    });
  }
  function codexCommands(body,view,tr) {
    const article = body.parentElement, run = view?.run;
    let list = article.querySelector('.codex-running');
    const live = run && !run.subscriptionClosed && !run.stopped && !run.ended && !run.reconnecting;
    const rows = [];
    if (live) {
      const background = article.querySelector('.reply-commands')?.activeCommands || [];
      if (article.matches('.is-streaming[aria-busy=true]')) {
        for (const tool of body.activeCommands?.values() || []) {
          if (!background.some(row=>row.tool === tool)) rows.push({tool});
        }
      }
      rows.push(...background);
    }
    if (!rows.length) { list?.remove(); return; }
    if (!list) {
      list = el('div'); list.className = 'codex-running'; list.setAttribute('role','status');
      body.after(list);
    }
    // Parallel commands often have identical titles. A completion must never
    // give the focused button to a different command.
    const remaining = new Set(rows.map(({tool,task})=>task || tool));
    const previous = new Map();
    for (const row of Array.from(list.children)) {
      if (remaining.has(row.commandRef)) previous.set(row.commandRef,row);
      else row.remove();
    }
    rows.forEach(({tool,task},i)=>{
      const command = task || tool;
      let row = previous.get(command);
      if (!row) {
        row = button('',()=>revealCommand(body,tool,task));
        row.commandRef = command; row.className = 'codex-command';
        const clock = el('time'); clock.setAttribute('aria-hidden','true');
        row.append(el('span'),el('small'),clock);
      }
      if (row !== list.children[i]) list.insertBefore(row,list.children[i] || null);
      const name = shellTitle(tool,task) || (task?.id?.startsWith('shell:') ? 'Shell #'+task.id.slice(6) : 'Shell');
      row.title = tr('查看命令详情','View command details','コマンドの詳細を表示');
      row.firstChild.textContent = name;
      row.children[1].textContent = task ? tr('后台执行中','In background','バックグラウンド実行中') : tr(...labels.running);
      const start = taskTime(task?.startedAt || tool?.startedAt), clock = row.lastChild;
      if (Number.isFinite(start)) clock.dataset.start = start; else delete clock.dataset.start;
      clock.textContent = taskElapsed(Math.max(0,Date.now()-start));
    });
  }
  function setupCodexLog(trace,tr) {
    const log = trace.log = el('div');
    log.className = 'codex-log'; trace.append(log);
    trace.addEventListener('toggle',()=>{
      if (trace.open && trace.closest('.is-streaming') && !log.contains(document.activeElement)) log.scrollTop = log.scrollHeight;
    });
    trace.labelGroups = () => {
      for (const group of log.querySelectorAll('.codex-command-group')) {
        const n = group.childElementCount-1;
        const failed = group.querySelectorAll('.chat-tool[data-state=error]').length;
        const unknown = group.querySelectorAll('.chat-tool[data-state=interrupted]').length;
        const summary = group.firstElementChild;
        summary.querySelector('span').textContent = tr(`已运行 ${n} 条命令`,`Ran ${n} commands`,`${n} 件のコマンドを実行`);
        summary.querySelector('small').textContent = [
          failed && tr(`${failed} 条失败`,`${failed} failed`,`${failed} 件失敗`),
          unknown && tr(`${unknown} 条未收到结果`,`${unknown} without results`,`${unknown} 件の結果未受信`),
        ].filter(Boolean).join(' · ');
        group.dataset.state = failed ? 'error' : unknown ? 'interrupted' : 'done';
      }
    };
  }
  // Group once after the final prose is in place. Move existing disclosures
  // so output remains lazy and the tool map keeps its original identities.
  function groupCommands(trace) {
    if (trace.grouped) return;
    trace.grouped = true;
    let run = [];
    function flush() {
      if (run.length >= 2) {
        const group = el('details'), summary = el('summary');
        group.className = 'codex-command-group';
        group.dataset.first = run[0].dataset.toolId;
        summary.innerHTML = icon('terminal');
        summary.append(el('span'),el('small'));
        run[0].before(group); group.append(summary,...run);
      }
      run = [];
    }
    for (const item of Array.from(trace.log.children)) {
      if (item.matches('.chat-tool[data-shell]:not(.chat-command-result)')) run.push(item);
      else flush();
    }
    flush();
    trace.labelGroups();
  }
  function replyTasks(body, message, view, tr) {
    const article = body.parentElement;
    if (!article || !view || message.role !== 'assistant') return;
    if (!message.tools?.length && !message.subtasks?.length) return;
    const agents = [], commands = [], monitors = [];
    // A returned shell session can be independent or attached to its tool.
    // Never infer a worker from a command name, outcome or running time.
    function collect(task,tool) {
      if (!task) return;
      if (task.kind === 'agent') agents.push({task,tool});
      else if (task.kind === 'background') commands.push({task,tool});
      else if (task.kind === 'monitor') monitors.push({task,tool});
    }
    for (const tool of message.tools || []) collect(tool.task || globalThis.ConversationState?.replyTasks?.fromTool(tool),tool);
    for (const task of message.subtasks || []) collect(task);
    const plan = message.tools?.find(t => t.state === 'done' && planTools.has(t.name));
    if (!agents.length && !commands.length && !monitors.length && !plan) return;
    if (!openPanels.has(view)) openPanels.set(view, new Set());
    const expanded = openPanels.get(view);
    const label = state => tr(...(Object.hasOwn(labels,state) ? labels[state] : labels.unknown));
    function remember(node, key) {
      node.open = expanded.has(key);
      node.ontoggle = () => {
        if (!node.isConnected) return;
        if (node.open) expanded.add(key); else expanded.delete(key);
      };
    }
    function section(cls, key, title) {
      let group = article.querySelector('.' + cls);
      if (!group) {
        group = el('details'); group.className = 'reply-work ' + cls;
        const summary = el('summary');
        summary.append(el('span'),el('small'));
        group.append(summary,el('div'));
        remember(group, cls + ':' + key);
        group.addEventListener('toggle', () => { if (group.open) group.draw(); });
        if (body.replyFooter && !body.codexTrace) body.replyFooter.before(group);
        else (body.codexTrace?.() || article).append(group);
      }
      group.firstElementChild.firstElementChild.textContent = title;
      return group;
    }
    if (plan) {
      // TaskUpdate can reference a previous reply. Never include later changes.
      const at = message.tools.some(t=>t.name === 'TaskUpdate' || t.name === 'TaskCreate') ? view.messages?.findIndex(m=>m.tools===message.tools) : -1;
      const steps = planSteps(at >= 0 ? view.messages.slice(0,at+1) : [message]);
      if (steps.length) {
        const panel = section('reply-plan',plan.id,tr('规划','Plan','計画'));
        panel.firstElementChild.lastElementChild.textContent = steps.filter(step=>step.state==='completed').length + '/' + steps.length;
        panel.dataset.state = steps.some(step=>step.state==='in_progress') ? 'running' : '';
        panel.draw = () => panel.lastElementChild.replaceChildren(...steps.map((step,i)=>{
          const row = el('div');
          if (step.state === 'in_progress') row.setAttribute('aria-current','step');
          row.append(el('span',step.state === 'completed' ? '✓' : String(i+1)), el('span',step.name), el('small',label(step.state)));
          return row;
        }));
        if (panel.open) panel.draw();
      } else article.querySelector('.reply-plan')?.remove();
    }
    if (monitors.length) {
      const panel = section('reply-monitors',monitors[0].task.key,tr('监控','Monitors','監視')+' '+monitors.length);
      panel.refresh = () => {
        const items = monitors.map(({task,tool})=>{
          const id = task.id || globalThis.ConversationState?.monitorReceipt(tool)?.id;
          const record = id && view.monitorRows?.find(row=>row.id === id);
          const expiresAt = record?.expiresAt || task.expiresAt;
          let state = task.state;
          if (['started','receipt','running','unknown'].includes(state)) {
            if (record && record.state !== 'recorded') state = record.state === 'stopped' ? 'cancelled' : record.state;
            state = monitorState({state,expiresAt});
          }
          return {id,state,expiresAt,name:record?.description || task.name,detail:task.detail};
        });
        summarize(panel,items.map(item=>item.state),label);
        panel.draw = () => panel.lastElementChild.replaceChildren(...items.map(item=>{
          const row = el('div'); row.dataset.state = item.state;
          const status = item.state === 'deadline_passed'
            ? tr('已过预计期限，结果未知','Past due, outcome unknown','予定期限超過・結果不明') : label(item.state);
          row.append(el('span',item.name),el('small',status));
          if (item.detail && item.detail !== item.name) row.append(el('small',item.detail));
          const due = item.expiresAt && tr('预计到期','Due','終了予定') + ' ' + new Date(item.expiresAt).toLocaleString(document.documentElement.lang || undefined);
          if (due || item.id) row.append(el('small',[due,item.id].filter(Boolean).join(' · ')));
          return row;
        }));
        if (panel.open) panel.draw();
      };
      panel.refresh();
    }
    if (commands.length) renderActivity(commands,'reply-commands',tr('后台命令','Background commands','バックグラウンドコマンド'));
    if (agents.length) renderActivity(agents,'reply-tasks',tr('子 Agent','Subagents','サブエージェント'));

    function renderActivity(rows,cls,title) {
      const shell = cls === 'reply-commands';
      // Only the current subscription can vouch for live progress. History
      // and launch receipts alone cannot distinguish a slow task from a lost result.
      const run = view.run, live = run && !run.subscriptionClosed && !run.stopped && !run.ended && !run.reconnecting;
      const original = run?.turns?.get(message.messageId)?.answer === message;
      let states = rows.map(({task}) => {
        const linked = original || run?.taskBodies?.has(task);
        if (linked) run.taskBodies?.set(task,body);
        if (task.state === 'running' && live && linked) return 'running';
        return ['started','receipt','running'].includes(task.state) ? 'unconfirmed' : task.state;
      });
      if (shell && body.recordCommand) {
        const previous = article.querySelector('.reply-commands');
        const opened = new Set(Array.from(previous?.querySelectorAll('details[open]') || [],row=>row.dataset.key));
        const pending = [], pendingStates = [];
        rows.forEach(({task,tool},i)=>{
          if (finishedCommands.has(states[i])) {
            // Only a structured launch association may update the original call.
            body.recordCommand(tool,commandReport(task,tool,tr),previous?.open && opened.has(task.key));
          } else {
            pending.push(rows[i]); pendingStates.push(states[i]);
          }
        });
        if (!pending.length) {
          previous?.remove();
          if (body.codexTrace) codexCommands(body,view,tr);
          return;
        }
        rows = pending; states = pendingStates;
      }
      const group = section(cls,rows[0].task.key,title+' '+rows.length);
      group.classList.add('reply-activity');
      const active = states.lastIndexOf('running');
      if (body.codexTrace) {
        if (shell) {
          group.activeCommands = rows.filter((_,i)=>states[i]==='running');
          codexCommands(body,view,tr);
        } else {
          // A subagent can still be working after the main answer arrives.
          const parent = active >= 0 ? article : body.codexTrace();
          if (group.parentElement !== parent) parent.append(group);
        }
      }
      const summary = group.firstElementChild;
      let preview = summary.querySelector('.reply-task-preview');
      if (!shell && active >= 0) {
        // Raw task.name may contain a full command or prompt. Only expose a
        // display name outside the disclosure.
        const names = rows.filter((_,i)=>states[i]==='running').reverse().map(({task,tool}) =>
          text(tool?.input?.description || tool?.input?.task_name || tool?.input?.name || (!tool && task.name)) || tool?.name || title);
        if (!preview) {
          preview = el('span'); preview.className = 'reply-task-preview';
          summary.insertBefore(preview,summary.lastElementChild);
        }
        preview.textContent = names.slice(0,2).join(' · ');
      } else preview?.remove();
      summarize(group,states,label);
      const list = group.lastElementChild;
      const draw = () => {
        if (!group.open) return;
        if (shell) {
          const keys = new Set(rows.map(({task})=>task.key));
          for (const item of Array.from(list.children)) if (!keys.has(item.dataset.key)) item.remove();
        }
        rows.forEach(({task,tool},i) => {
          let row = list.children[i];
          if (!row || row.dataset.key !== task.key) {
            const next = el('details'); next.dataset.key = task.key;
            const heading = el('summary');
            heading.append(el('span'),el('small'));
            heading.lastElementChild.append(el('time'),el('span'));
            next.append(heading,el('div'));
            remember(next,cls + ':item:' + task.key);
            if (row) row.replaceWith(next); else list.append(next);
            row = next;
          }
          row.dataset.state = states[i];
          const heading = row.firstElementChild;
          heading.firstElementChild.textContent = shell ? commandLabel(tool,task,tr) : task.name || title;
          const clock = heading.lastElementChild.firstElementChild;
          const start = taskTime(task.startedAt), liveClock = states[i] === 'running' && Number.isFinite(start);
          const finished = ['completed','failed','interrupted','cancelled','timed_out'].includes(states[i]);
          if (liveClock) clock.dataset.start = start;
          else delete clock.dataset.start;
          clock.textContent = liveClock ? taskElapsed(Date.now()-start)
            : finished ? taskElapsed(task.durationMs ?? (taskTime(task.updatedAt)-start)) : '';
          heading.lastElementChild.lastElementChild.textContent = states[i] === 'unconfirmed'
            ? tr('已启动，状态待确认','Started, status unconfirmed','起動済み・状態未確認') : label(states[i]);
          const info = row.lastElementChild;
          const kind = shell ? tr('后台命令','Background command','バックグラウンドコマンド')
            : tr('子 Agent','Subagent','サブエージェント');
          const timestamp = task.updatedAt || task.startedAt;
          const time = typeof timestamp === 'number' ? timestamp : Date.parse(timestamp);
          const count = task.toolCount && tr(`${task.toolCount} 次工具调用`,`${task.toolCount} tool calls`,`ツール ${task.toolCount} 回`);
          const code = Number.isInteger(task.exitCode) && tr('退出码','Exit code','終了コード') + ' ' + task.exitCode;
          const meta = [kind,tool?.input?.subagent_type,task.model,count,code,Number.isFinite(time) && new Date(time).toLocaleTimeString()].filter(Boolean);
          const output = Array.isArray(tool?.output) ? tool.output.find(b=>b?.type === 'text')?.text : tool?.output;
          const request = tool?.input?.prompt || tool?.input?.message || tool?.input?.content || tool?.input?.command || tool?.input?.cmd;
          const result = task.detail || (['completed','failed'].includes(states[i]) && output);
          const instruction = shell ? request || task.name : request !== task.name && request;
          const lines = [meta.join(' · '), instruction, result, task.id].filter(x=>typeof x === 'string' && x);
          const content = lines.map(line=>line.length > 1600 ? line.slice(0,1600)+'…' : line).join('\n');
          if (info.textContent !== content) info.textContent = content;
        });
        while (list.children.length > rows.length) list.lastElementChild.remove();
      };
      group.draw = draw;
      draw();
    }
  }
  function monitorState(row, now = Date.now()) {
    return row.state === 'started' && row.expiresAt && row.expiresAt <= now ? 'deadline_passed' : row.state;
  }
  function summarize(group,states,label) {
    const counts = new Map();
    for (const state of states) counts.set(state,(counts.get(state) || 0)+1);
    const live = group.classList.contains('reply-activity') && counts.has('running');
    const entries = [...counts];
    if (live) entries.sort(([a],[b])=>Number(b==='running')-Number(a==='running'));
    group.firstElementChild.lastElementChild.replaceChildren(...entries.map(([state,n]) => {
      const badge = el('span',(counts.size > 1 || live ? n + ' ' : '') + label(state));
      badge.dataset.state = state;
      return badge;
    }));
    group.dataset.state = live ? 'running' : ['failed','running','started','deadline_passed'].find(s=>counts.has(s)) || states[0];
  }
  function refresh(view, box) {
    if (!box || !view.monitorRows?.length) return;
    for (const panel of box.querySelectorAll('.reply-monitors')) panel.refresh();
    scheduleExpiry(box,view.monitorRows || [],()=>refresh(view,box));
  }
  function showContext(node,usage,tr) {
    const valid=n=>Number.isSafeInteger(n) && n>=0;
    const count=n=>n.toLocaleString('en-US');
    const {latest,total}=usage || {};
    const panel=el('div'); panel.className='session-usage-panel';
    function heading(label,value) {
      const row=el('div'); row.className='session-usage-heading';
      row.append(el('strong',label),el('span',value));
      panel.append(row);
    }
    if (valid(latest?.tokens)) {
      const capacity=latest.window;
      const hasWindow=valid(capacity) && capacity>0;
      const label=tr('最近一次上下文','Latest context','直近のコンテキスト');
      const amount=count(latest.tokens)+(hasWindow?' / '+count(capacity):'')+' tokens';
      const percent=hasWindow ? Number((latest.tokens/capacity*100).toFixed(1))+'%' : '';
      heading(label,[amount,percent].filter(Boolean).join(' · '));
      if (hasWindow) {
        const bar=el('progress');
        bar.max=capacity; bar.value=Math.min(latest.tokens,capacity);
        bar.setAttribute('aria-label',label); bar.setAttribute('aria-valuetext',amount);
        panel.append(bar);
      }
      const at=new Date(latest.at);
      const when=latest.at && Number.isFinite(at.getTime()) ? at.toLocaleString(document.documentElement.lang) : '';
      const note=[latest.model,when].filter(Boolean).join(' · ');
      if (note) panel.append(el('small',note));
    }
    if (valid(total?.tokens)) {
      const cost=total.estimateUsd;
      const price=Number.isFinite(cost) && cost>=0
        ? ' · '+tr('API 估算','API estimate','API 概算')+' '+(cost>0 && cost<.0001?'< $0.0001':'$'+cost.toFixed(cost<1?4:2)) : '';
      heading(tr('会话累计','Session total','会話の累計'),count(total.tokens)+' tokens'+price);
      const fields=[[total.input,tr('输入','Input','入力')],[total.cached,tr('其中缓存命中','of which cached','うちキャッシュ')],
        [total.output,tr('输出','Output','出力')],[total.reasoning,tr('其中推理','of which reasoning','うち推論')]];
      const note=el('small');
      for (const [n,label] of fields) if (valid(n)) note.append(el('span',label+' '+count(n)));
      if (note.childElementCount) panel.append(note);
    }
    if (!panel.childElementCount) return false;
    node.replaceChildren(panel);
    return true;
  }
  function contextUsage(actions, view, api, tr) {
    const context = el('div'); context.className = 'session-input-usage';
    context.setAttribute('role','status');
    const inspect = button(tr('上下文用量','Context usage','コンテキスト使用量'),async () => {
      const { sessionId, machineId, engine } = view;
      const valid = () => inspect.isConnected;
      inspect.disabled = true;
      context.textContent = tr('正在读取用量…','Loading usage…','使用量を取得中…');
      if (engine === 'codex') {
        try {
          const result=await api('GET','sessions/'+encodeURIComponent(sessionId)+'?view=usage');
          if (!valid()) return;
          if (result.id===sessionId && result.engine===engine && result.machineId===machineId &&
              showContext(context,result.contextUsage,tr)) {
            inspect.disabled=false;
            return;
          }
        } catch { /* Older execution nodes can still have matching captures. */ }
        if (!valid()) return;
      }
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
        } else if (engine==='codex') {
          lines.push(tr('此会话暂无可用的用量记录，请在下一次模型回复后重试。','No usage recorded for this session yet. Try again after the next model reply.','この会話の使用量はまだありません。次の応答後に再度お試しください。'));
        } else lines.push(tr('此机器暂无匹配的模型请求','No matching requests on this machine','このマシンに該当するリクエストはありません'));
        if (engine!=='codex') lines.push(tr('未提供当前窗口占用率或压缩阈值','Window utilization and compaction threshold unavailable','使用率・圧縮しきい値は不明です'));
      } catch { lines.push(tr('请求诊断暂不可读','Inspector unavailable','リクエスト情報を取得できません')); }
      finally { if (valid()) { inspect.disabled = false; context.textContent = lines.join('\n'); } }
    });
    inspect.className = 'btn';
    actions.append(inspect, context);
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
          if (!data || ConversationState.imageBytes(data) > ConversationState.imageLimits.single) throw new Error();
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
  function scheduleExpiry(box, rows, repaint) {
    clearTimeout(box.expiryTimer);
    const now = Date.now();
    const due = rows.reduce((next, row) => row.state === 'started' && row.expiresAt > now ? Math.min(next, row.expiresAt) : next, Infinity);
    if (Number.isFinite(due)) box.expiryTimer = setTimeout(() => {
      if (box.isConnected) repaint();
    }, Math.min(due - now, 2147483647));
  }
  const api = { replyTasks, tickTasks, claudeWork, endClaudeWork, followClaude, appendClaudeText, claudeReply, paintClaudeSteps, labelClaudeBatch, appendCodexText, codexReply, codexCommands, shellTitle, revealStep, setupCodexLog, groupCommands, monitorState, refresh, contextUsage, annotate, planSteps, planTools, captures, inputUsage };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.ChatInsights = api;
})();
