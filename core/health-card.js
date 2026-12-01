const LEVEL_META = {
  green: { label: '正常', template: 'green', dot: '🟢' },
  yellow: { label: '注意', template: 'orange', dot: '🟡' },
  red: { label: '告警', template: 'red', dot: '🔴' },
};

function fmtMb(mb) {
  if (mb == null || !Number.isFinite(mb)) return '未知';
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

function formatNodeLine(node) {
  const st = node.stability;
  if (!st) return `⚪ **${node.label || node.id}** · ${node.online ? '待同步状态' : '离线'}`;
  const meta = LEVEL_META[st.level] || LEVEL_META.green;
  const parts = [
    `磁盘余 ${fmtMb(st.disk?.freeMb)}`,
    `内存 ${fmtMb(st.memory?.rssMb)}`,
    `延迟 ${st.eventLoop?.p99Ms ?? 0}ms`,
  ];
  const flags = [];
  if (st.degradation?.capturesPaused) flags.push('已暂停抓包');
  if (st.degradation?.worktreesBlocked) flags.push('已暂停新建独立工作区');
  if (st.degradation?.heartflowPaused) flags.push('已暂停后台整理');
  if (st.dirtyWorktrees?.count) flags.push(`${st.dirtyWorktrees.count} 个未清理脏工作区(${fmtMb(st.dirtyWorktrees.totalMb)})`);
  const extra = [...(st.reasons || []), ...flags];
  return `${meta.dot} **${node.label || node.id}**（${meta.label}）· ${parts.join(' · ')}${extra.length ? `\n   └ ${extra.join('；')}` : ''}`;
}

function buildHealthCard(clusterView, { cleanResult = null } = {}) {
  const overall = LEVEL_META[clusterView?.overall] || LEVEL_META.green;
  const lines = (clusterView?.nodes || []).map(formatNodeLine);
  if (cleanResult) {
    lines.push(`\n🧹 **安全清理完成**：共释放 **${fmtMb((cleanResult.reclaimedBytes || 0) / (1024 * 1024))}**（未触碰任何活跃任务与含未提交改动的工作区）`);
  }
  lines.push('\n发送 `/health clean` 可立即执行一次安全清理（日志轮转、过期任务记录、过期图片与干净旧工作区）。');
  return {
    config: { wide_screen_mode: true },
    header: {
      template: overall.template,
      title: { tag: 'plain_text', content: `系统健康状态 · ${overall.label}` },
    },
    elements: [
      { tag: 'div', text: { tag: 'lark_md', content: lines.join('\n') || '暂无节点状态' } },
    ],
  };
}

function buildAlertCard({ fresh = [], recovered = [], stormMuted = false, suppressedCount = 0, clusterView = null } = {}) {
  const hasRed = fresh.some(item => item.level === 'red');
  const template = hasRed ? 'red' : fresh.length ? 'orange' : 'green';
  const title = stormMuted
    ? '集群健康告警已进入静默汇总模式'
    : fresh.length
      ? `集群健康${hasRed ? '告警' : '注意'}（${fresh.length} 台机器）`
      : '集群健康状态已恢复正常';

  const lines = [];
  if (fresh.length) {
    lines.push('**需要关注：**');
    for (const item of fresh) {
      const meta = LEVEL_META[item.level] || LEVEL_META.yellow;
      const actions = [];
      if (item.degradation?.capturesPaused) actions.push('已自动暂停抓包');
      if (item.degradation?.worktreesBlocked) actions.push('已暂停新建独立工作区');
      if (item.degradation?.heartflowPaused) actions.push('已暂停后台整理');
      lines.push(`${meta.dot} **${item.label || item.nodeId}**：${(item.reasons || []).join('；') || meta.label}${actions.length ? `（${actions.join('、')}）` : ''}`);
    }
  }
  if (recovered.length) {
    lines.push('**已恢复正常：**');
    for (const item of recovered) lines.push(`✅ **${item.label || item.nodeId}** 已恢复正常`);
  }
  if (stormMuted || suppressedCount > 0) {
    lines.push(`\nℹ️ 本小时已合并抑制 ${suppressedCount} 条重复告警，避免刷屏。`);
  }
  if (clusterView?.nodes?.length) {
    lines.push('\n发送 `/health` 查看全集群详情，或 `/health clean` 执行安全空间清理。');
  }
  return {
    config: { wide_screen_mode: true },
    header: { template, title: { tag: 'plain_text', content: title } },
    elements: [{ tag: 'div', text: { tag: 'lark_md', content: lines.join('\n') } }],
  };
}

module.exports = { buildHealthCard, buildAlertCard, formatNodeLine };
