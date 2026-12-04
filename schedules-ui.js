// Schedules and Tool Policy management pages for my-agents Web panel.
(function (root) {
  const CRON_PRESETS = [
    ['0 9 * * *', '每天 09:00', 'Daily 09:00'],
    ['0 9 * * 1-5', '工作日 09:00', 'Weekdays 09:00'],
    ['0 * * * *', '每小时整点', 'Hourly'],
    ['0 18 * * 5', '每周五 18:00', 'Fridays 18:00'],
    ['custom', '自定义 Cron…', 'Custom cron…'],
  ];

  async function renderSchedulesPage({ container, api, esc, rt, toast }) {
    container.innerHTML = `<section class="product-page"><header><h1>${esc(rt('定时任务', 'Schedules'))}</h1></header><p role="status">${esc(rt('正在加载…', 'Loading…'))}</p></section>`;
    let items = [], ws = {}, eng = {};
    async function load() {
      const [schedRes, wsRes, engRes] = await Promise.all([
        api('GET', 'schedules'),
        api('GET', 'workspaces').catch(() => ({})),
        api('GET', 'engines').catch(() => ({})),
      ]);
      items = schedRes.items || [];
      ws = wsRes || {};
      eng = engRes || {};
      paint();
    }

    function paint(historyMap = {}) {
      const machines = ws.machines || [];
      const projects = ws.config?.projects || [];
      const engines = eng.engines || [];
      const listHtml = items.length ? items.map(s => {
        const hist = historyMap[s.id];
        return `<article class="chart" data-sched="${esc(s.id)}" style="margin-bottom:12px;padding:14px 16px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
            <div>
              <strong>${s.enabled ? '🟢' : '⚪'} ${esc(s.name)}</strong>
              <span class="product-muted" style="margin-left:8px;font-size:12px"><code>${esc(s.cron)}</code> · ${esc(s.tz || 'Asia/Shanghai')}</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button type="button" class="btn" data-act="${s.enabled ? 'disable' : 'enable'}">${esc(s.enabled ? rt('停用', 'Disable') : rt('启用', 'Enable'))}</button>
              <button type="button" class="btn" data-act="run">${esc(rt('立即运行', 'Run now'))}</button>
              <button type="button" class="btn" data-act="history">${esc(rt('历史', 'History'))}</button>
              <button type="button" class="btn danger" data-act="remove">${esc(rt('删除', 'Delete'))}</button>
            </div>
          </div>
          <p style="margin:8px 0 4px;white-space:pre-wrap">${esc(s.prompt)}</p>
          <small class="product-muted">ID: <code>${esc(s.id)}</code> · ${esc(rt('最近状态', 'Last status'))}: ${esc(s.lastStatus || rt('未运行', 'Never run'))}${s.lastRunAt ? ' · ' + esc(new Date(s.lastRunAt).toLocaleString()) : ''}${s.accessGrants?.machineId ? ' · ' + esc(s.accessGrants.machineId) : ''}${s.accessGrants?.engine ? ' · ' + esc(s.accessGrants.engine) : ''}</small>
          ${hist ? `<pre style="margin-top:8px;max-height:180px;overflow:auto;font-size:12px">${esc(hist.length ? hist.map(h => `${h.timestamp} [${h.event}] ${h.status || ''} ${h.jobId || ''} ${h.error || ''}`.trim()).join('\n') : rt('暂无执行记录', 'No runs yet'))}</pre>` : ''}
        </article>`;
      }).join('') : `<p class="product-muted">${esc(rt('还没有定时任务。新建后默认处于停用状态，确认无误再启用。', 'No schedules yet. New schedules start disabled until explicitly enabled.'))}</p>`;

      container.innerHTML = `<section class="product-page">
        <header><h1>${esc(rt('定时任务', 'Schedules'))}</h1></header>
        <p class="product-muted">${esc(rt('由集群主节点按 Cron 定时触发后台任务，避免多台电脑重复执行。也可在飞书发送 /schedule 查看或新建。', 'Triggered once per schedule on the cluster leader. Also manageable in Feishu via /schedule.'))}</p>
        <form class="chart" data-sched-form style="padding:16px;margin-bottom:18px;display:grid;gap:10px">
          <h3 style="margin:0">${esc(rt('新建定时任务', 'New schedule'))}</h3>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px">
            <label>${esc(rt('任务名称', 'Name'))}<input name="name" required maxlength="80" placeholder="${esc(rt('例如：每日代码巡检', 'e.g. Daily repo check'))}" style="width:100%"></label>
            <label>${esc(rt('触发频率', 'Preset'))}<select name="preset" style="width:100%">${CRON_PRESETS.map(([v, zh, en]) => `<option value="${esc(v)}">${esc(rt(zh, en))}</option>`).join('')}</select></label>
            <label>${esc(rt('Cron（5 段）', 'Cron (5 fields)'))}<input name="cron" required value="0 9 * * *" style="width:100%"></label>
            <label>${esc(rt('时区', 'Timezone'))}<input name="tz" value="Asia/Shanghai" style="width:100%"></label>
          </div>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px">
            <label>${esc(rt('执行电脑', 'Machine'))}<select name="machineId" style="width:100%"><option value="">${esc(rt('默认电脑', 'Default'))}</option>${machines.map(m => `<option value="${esc(m.id)}">${esc(m.label || m.id)}</option>`).join('')}</select></label>
            <label>${esc(rt('项目', 'Project'))}<select name="workspaceId" style="width:100%"><option value="">${esc(rt('默认目录', 'Default'))}</option>${projects.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>
            <label>${esc(rt('引擎', 'Engine'))}<select name="engine" style="width:100%"><option value="">${esc(rt('默认引擎', 'Default'))}</option>${engines.map(e => `<option value="${esc(e.id)}">${esc(e.label || e.id)}</option>`).join('')}</select></label>
          </div>
          <label>${esc(rt('执行提示词', 'Prompt'))}<textarea name="prompt" rows="3" required placeholder="${esc(rt('要让 Agent 定期执行什么任务？', 'What should the agent run on this schedule?'))}" style="width:100%"></textarea></label>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
            <label style="display:flex;align-items:center;gap:6px"><input type="checkbox" name="enabled"><span>${esc(rt('创建后立即启用（默认停用）', 'Enable immediately (disabled by default)'))}</span></label>
            <button type="submit" class="btn primary">${esc(rt('创建定时任务', 'Create schedule'))}</button>
          </div>
        </form>
        <div data-sched-list>${listHtml}</div>
      </section>`;

      const form = container.querySelector('[data-sched-form]');
      form.elements.preset.onchange = () => {
        if (form.elements.preset.value !== 'custom') form.elements.cron.value = form.elements.preset.value;
        else form.elements.cron.focus();
      };
      form.onsubmit = async e => {
        e.preventDefault();
        try {
          const f = form.elements;
          await api('POST', 'schedules', {
            name: f.name.value.trim(),
            cron: f.cron.value.trim(),
            tz: f.tz.value.trim() || 'Asia/Shanghai',
            prompt: f.prompt.value.trim(),
            enabled: f.enabled.checked,
            accessGrants: {
              machineId: f.machineId.value || '',
              workspaceId: f.workspaceId.value || '',
              engine: f.engine.value || '',
            },
          });
          toast?.(rt('定时任务已创建', 'Schedule created'));
          await load();
        } catch (err) { toast?.(err.message, false); }
      };

      container.querySelector('[data-sched-list]').onclick = async e => {
        const btn = e.target.closest('[data-act]');
        const card = e.target.closest('[data-sched]');
        if (!btn || !card) return;
        const id = card.dataset.sched, act = btn.dataset.act;
        try {
          if (act === 'enable' || act === 'disable') {
            await api('POST', `schedules/${encodeURIComponent(id)}/${act}`);
            toast?.(act === 'enable' ? rt('已启用', 'Enabled') : rt('已停用', 'Disabled'));
            await load();
          } else if (act === 'run') {
            await api('POST', `schedules/${encodeURIComponent(id)}/run`);
            toast?.(rt('已触发执行', 'Triggered'));
            await load();
          } else if (act === 'history') {
            const res = await api('GET', `schedules/${encodeURIComponent(id)}/history?limit=20`);
            paint({ ...historyMap, [id]: res.items || [] });
          } else if (act === 'remove') {
            await api('DELETE', `schedules/${encodeURIComponent(id)}`);
            toast?.(rt('已删除', 'Deleted'));
            await load();
          }
        } catch (err) { toast?.(err.message, false); }
      };
    }

    try { await load(); }
    catch (err) { container.innerHTML = `<section class="product-page"><h1>${esc(rt('定时任务', 'Schedules'))}</h1><p role="alert">${esc(err.message)}</p></section>`; }
  }

  async function renderPolicyPage({ container, api, esc, rt, toast }) {
    container.innerHTML = `<section class="product-page"><header><h1>${esc(rt('安全策略', 'Tool Policy'))}</h1></header><p role="status">${esc(rt('正在加载…', 'Loading…'))}</p></section>`;
    try {
      const data = await api('GET', 'policy');
      const rules = data.rules || { allow: [], ask: [], deny: [] };
      container.innerHTML = `<section class="product-page">
        <header><h1>${esc(rt('安全策略', 'Tool Policy'))}</h1></header>
        <p class="product-muted">${esc(rt('在 Claude Code 调用工具前实时生效（并同步到集群全部电脑）。命中「禁止」直接拦截；命中「需确认」会在面板和飞书任务卡片弹出「允许 / 拒绝」审批按钮。每行一条 action(target) 规则，支持 command(...)、read_file(...)、write_file(...)、read_url(...)、mcp(...)。', 'Evaluated live before Claude Code tool calls and synced across the cluster. Deny blocks immediately; Ask prompts in the panel and Feishu cards. One action(target) rule per line.'))}</p>
        <form class="chart" data-policy-form style="padding:16px;display:grid;gap:12px">
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <button type="button" class="btn" data-preset="safe">${esc(rt('填入常用安全模板', 'Fill safe defaults'))}</button>
            <button type="button" class="btn" data-preset="clear">${esc(rt('清空全部规则', 'Clear all rules'))}</button>
            <span class="product-muted" style="font-size:12px">${data.active ? rt('状态：策略拦截已激活', 'Status: Active') : rt('状态：未配置规则（全部自动放行）', 'Status: Inactive (auto-approve)')}</span>
          </div>
          <label><strong>${esc(rt('禁止执行（Deny，最高优先级）', 'Deny (highest precedence)'))}</strong>
            <textarea name="deny" rows="4" placeholder="command(rm -rf)&#10;read_file(/etc/shadow)" style="width:100%;font-family:monospace">${esc((rules.deny || []).join('\n'))}</textarea></label>
          <label><strong>${esc(rt('需人工确认（Ask，弹出面板/飞书审批卡）', 'Ask (requires approval in panel or Feishu card)'))}</strong>
            <textarea name="ask" rows="4" placeholder="command(git push)&#10;command(git reset --hard)&#10;command(kubectl delete)" style="width:100%;font-family:monospace">${esc((rules.ask || []).join('\n'))}</textarea></label>
          <label><strong>${esc(rt('显式放行（Allow）', 'Allow'))}</strong>
            <textarea name="allow" rows="3" placeholder="command(git status)&#10;command(npm test)" style="width:100%;font-family:monospace">${esc((rules.allow || []).join('\n'))}</textarea></label>
          <div style="display:flex;justify-content:flex-end">
            <button type="submit" class="btn primary">${esc(rt('保存并同步集群', 'Save & sync cluster'))}</button>
          </div>
        </form>
      </section>`;

      const form = container.querySelector('[data-policy-form]');
      form.querySelector('[data-preset="safe"]').onclick = () => {
        form.elements.deny.value = ['command(rm -rf /)', 'command(rm -rf ~)'].join('\n');
        form.elements.ask.value = ['command(git push)', 'command(git reset --hard)', 'command(kubectl delete)', 'command(rm -rf)'].join('\n');
      };
      form.querySelector('[data-preset="clear"]').onclick = () => {
        form.elements.deny.value = '';
        form.elements.ask.value = '';
        form.elements.allow.value = '';
      };
      form.onsubmit = async e => {
        e.preventDefault();
        const lines = v => String(v || '').split('\n').map(s => s.trim()).filter(Boolean);
        try {
          await api('PUT', 'policy', {
            rules: {
              deny: lines(form.elements.deny.value),
              ask: lines(form.elements.ask.value),
              allow: lines(form.elements.allow.value),
            },
          });
          toast?.(rt('安全策略已保存，新发起的 Claude 会话将实时生效', 'Policy saved'));
          await renderPolicyPage({ container, api, esc, rt, toast });
        } catch (err) { toast?.(err.message, false); }
      };
    } catch (err) {
      container.innerHTML = `<section class="product-page"><h1>${esc(rt('安全策略', 'Tool Policy'))}</h1><p role="alert">${esc(err.message)}</p></section>`;
    }
  }

  root.MyAgentsSchedulesUI = { renderSchedulesPage, renderPolicyPage };
})(typeof globalThis === 'object' ? globalThis : this);
