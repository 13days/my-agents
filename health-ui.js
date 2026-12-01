// Lightweight cluster stability status renderer mounted into the Computers page.
// Bilingual (zh/en), user-facing wording only — no internal jargon.
(function () {
  function fmtSpace(mb) {
    if (mb == null || !Number.isFinite(mb)) return '—';
    return mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : Math.round(mb) + ' MB';
  }
  function levelText(level, zh) {
    if (level === 'red') return zh ? '需要处理' : 'Attention needed';
    if (level === 'yellow') return zh ? '资源偏紧' : 'Under pressure';
    return zh ? '运行正常' : 'Healthy';
  }
  globalThis.renderClusterHealth = function renderClusterHealth(container, clusterData) {
    if (!container || !clusterData) return;
    const nodes = Array.isArray(clusterData.nodeHealth) ? clusterData.nodeHealth : [];
    if (!nodes.length) return;
    const zh = typeof lang === 'undefined' || lang === 'zh';
    let box = container.querySelector('.cluster-health-strip');
    if (!box) {
      box = document.createElement('div');
      box.className = 'cluster-health-strip';
      container.prepend(box);
    }
    const items = nodes.map(node => {
      const st = node.stability;
      const level = st?.level || 'green';
      const tone = level === 'red' ? 'is-danger' : level === 'yellow' ? 'is-warn' : 'is-ok';
      const name = String(node.label || node.id || '');
      if (!st) {
        return `<div class="cluster-health-item"><span class="dot"></span><strong>${esc(name)}</strong><span>${esc(node.online ? (zh ? '同步中' : 'Syncing') : (zh ? '离线' : 'Offline'))}</span></div>`;
      }
      const metrics = [
        `${zh ? '磁盘余' : 'Disk free'} ${fmtSpace(st.disk?.freeMb)}`,
        `${zh ? '内存' : 'Memory'} ${fmtSpace(st.memory?.rssMb)}`,
        `${zh ? '响应' : 'Response'} ${st.eventLoop?.p99Ms ?? 0}ms`,
      ];
      const notes = [];
      if (st.degradation?.capturesPaused || st.degradation?.worktreesBlocked) notes.push(zh ? '已开启自动保护' : 'Automatic protection active');
      if (st.dirtyWorktrees?.count) notes.push(zh ? `${st.dirtyWorktrees.count} 个未清理工作区` : `${st.dirtyWorktrees.count} uncleaned workspaces`);
      return `<div class="cluster-health-item ${tone}"><strong>${esc(name)}</strong> · <span>${esc(levelText(level, zh))}</span> · <small>${esc(metrics.join(' · '))}${notes.length ? ' · ' + esc(notes.join('；')) : ''}</small></div>`;
    });
    box.innerHTML = items.join('');
  };
})();
