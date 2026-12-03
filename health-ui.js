// Resource readings from a single panel's stability snapshot.
(function () {
  function formatSpace(mb) {
    if (!Number.isFinite(mb)) return '—';
    return mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB';
  }

  globalThis.machineHealthMarkup = function machineHealthMarkup(node, online) {
    if (!node || !online) return '';
    const st = node.stability;
    if (!st) return '<small class="machine-health-note">' + esc(rt('运行指标同步中…', 'Waiting for metrics…')) + '</small>';

    const latency = st.eventLoop?.p99Ms;
    const metrics = [
      [rt('磁盘可用', 'Free disk'), formatSpace(st.disk?.freeMb)],
      [rt('面板内存', 'Panel memory'), formatSpace(st.memory?.rssMb)],
      [rt('事件循环延迟', 'Event loop lag'), Number.isFinite(latency) ? latency + ' ms' : '—'],
    ];
    const notices = [];
    if (st.level === 'red') notices.push(rt('需要处理', 'Attention needed'));
    if (st.level === 'yellow') notices.push(rt('资源偏紧', 'Under pressure'));
    if (st.degradation?.capturesPaused || st.degradation?.worktreesBlocked) notices.push(rt('已开启自动保护', 'Automatic protection active'));
    const count = st.dirtyWorktrees?.count;
    if (count) notices.push(rt(`${count} 个未清理工作区`, `${count} uncleaned workspaces`));

    return `<dl class="machine-metrics">${metrics.map(([name, value]) => `<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>${notices.length ? `<small class="machine-health-note ${st.level === 'red' ? 'is-danger' : 'is-warning'}">${esc(notices.join(' · '))}</small>` : ''}`;
  };
})();
