const { taskTitle, preferredTitle, manualTitleOf } = require('../conversation-state');
const { createHash } = require('node:crypto');
const visibleFrom = (row, id) => row.running || row.native === true || !row.machineId || row.machineId === id;
// Older controllers expect a bare array. New ones keep the last complete
// directory and only need the rows when their content actually changes.
function directoryReply(rows, id, since) {
  if (typeof since !== 'string') return rows;
  const items = rows.filter(row => visibleFrom(row, id));
  const revision = createHash('sha256').update(JSON.stringify(items)).digest('hex');
  return since === revision ? { revision, unchanged: true } : { revision, items };
}
const time = value => typeof value === 'number' ? value : Date.parse(value || '') || 0;
function searchSessions(rows, query = '') {
  const words = String(query).toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = !words.length ? rows.slice() : rows.filter(row => {
    const text = [row.id, row.title, row.sessionName, row.firstTitle, row.latestPrompt, row.project, row.repository, row.gitBranch, row.machineId, row.engine].filter(Boolean).join(' ').toLowerCase();
    return words.every(word => text.includes(word));
  });
  return matches.sort((a, b) => Number(!!b.running) - Number(!!a.running) || time(b.last) - time(a.last));
}
function byId(rows) {
  const index = new Map();
  for (const row of rows) {
    const matches = index.get(row.id);
    if (matches) matches.push(row);
    else index.set(row.id,[row]);
  }
  return index;
}
function normalize(row, source, native = false) {
  const project = row.cwd || row.project || '', split = project.split('/.claude/worktrees/');
  const prompt = preferredTitle(row.latestPrompt), firstTitle = preferredTitle(row.firstTitle);
  const fallback = /^(?:<image\b|\[Image #)/i.test(row.title || '') ? '图片对话' : '未命名对话';
  const chosen = row.titleSource === 'manual' || row.sessionName && row.title === row.sessionName ? row.title
    : taskTitle(firstTitle) || preferredTitle(row.title, prompt, firstTitle);
  const title = chosen || (row.title ? fallback : row.title);
  const titleNeedsHistory = !chosen && title === '未命名对话';
  return { ...row, title, firstTitle, latestPrompt: prompt, ...(titleNeedsHistory && { titleNeedsHistory }), machineId: native ? source : row.machineId || (row.node && row.node !== 'local' ? row.node : source), project,
    repository: row.worktree?.repository || row.repository || split[0] || project,
    workspaceLabel: split.length > 1 ? split[1].split('/')[0] : row.workspaceLabel || '', native: native || row.native === true };
}
function createSessionDirectory({ local, localList = local, selfId, peers, ttl = 3000, timeout = 8000, now = Date.now }) {
  let cache = [], unavailable = [], at = 0, pending;
  const remoteCache = new Map();
  let localCache = [];
  let localIndex = new Map(), peerIndex = new Map();
  function updateLocal(rows) {
    localCache = rows.map(row => normalize(row, selfId(), row.native));
    localIndex = byId(localCache);
  }
  function merge(localRows, remoteRows) {
    const all = new Map();
    for (const row of [...localRows, ...remoteRows]) {
      const previous = all.get(row.id);
      const preferRow = !previous || row.native && !previous.native || row.native === previous.native && time(row.last) > time(previous.last);
      let metadata = preferRow ? row : previous;
      if (previous) {
        const other = preferRow ? previous : row;
        const title = manualTitleOf(metadata, other);
        if (title || (!metadata.previousSessionId && other.previousSessionId)) {
          metadata = { ...metadata, ...title, previousSessionId:metadata.previousSessionId || other.previousSessionId };
        }
      }
      // The controller can be the only machine that sees the live turn, while the
      // executor owns the native transcript. Choose metadata and activity independently.
      const running = previous?.running || row.running;
      const upstreamWait = (row.running && row.upstreamWait) || (previous?.running && previous.upstreamWait);
      const stopTarget = (row.running && row.stopTarget) || (previous?.running && previous.stopTarget) || undefined;
      all.set(row.id, running ? { ...metadata, running:true, upstreamWait:upstreamWait || undefined, stopTarget } : metadata);
    }
    return all;
  }
  const snapshot = () => {
    updateLocal(local());
    return searchSessions([...merge(localCache,cache).values()]);
  };
  async function list({ refresh = false, query = '', cachedPeers = false } = {}) {
    if (!pending && (refresh || now() - at >= ttl || !at)) pending = (async () => {
      const connected = peers(), failed = [];
      await Promise.all(connected.map(async ({ id, peer }) => {
        try {
          const prior = remoteCache.get(id);
          const reply = await peer.call('history.list', { since: prior?.revision || '' }, { timeout });
          if (prior?.revision && reply?.unchanged === true && reply.revision === prior.revision) return;
          const rows = Array.isArray(reply) ? reply : reply?.items;
          if (!Array.isArray(rows)) throw new Error('会话目录无效');
          remoteCache.set(id, {
            revision: typeof reply.revision === 'string' ? reply.revision : '',
            rows: rows.filter(row => visibleFrom(row, id)).map(row => normalize(row, id, row.native)),
          });
        } catch { failed.push(id); }
      }));
      const ids = new Set(connected.map(peer => peer.id));
      for (const id of remoteCache.keys()) if (!ids.has(id)) failed.push(id);
      unavailable = [...new Set(failed)];
      cache = [...remoteCache].flatMap(([id, { rows }]) => {
        const offline = unavailable.includes(id);
        // A controller's foreign checkpoint was advertised solely for its live turn.
        return rows.filter(row => !offline || row.machineId === id).map(row => ({ ...row, sourceUnavailable: offline, running: !offline && row.running, stopTarget: !offline && row.running ? row.stopTarget : undefined, upstreamWait: !offline && row.running ? row.upstreamWait : undefined }));
      });
      peerIndex = byId(cache);
      at = now();
    })().finally(() => { pending = null; });
    const [rows] = await Promise.all([localList(), cachedPeers ? null : pending]);
    updateLocal(rows);
    return { sessions: searchSessions([...merge(localCache,cache).values()], query), unavailable };
  }
  async function peerRenamed(owner, id, title, titleUpdatedAt) {
    // An older history.list may already be in flight. Apply the acknowledged edit
    // after it lands, including the rows retained when the owner goes offline.
    await pending;
    const entry = remoteCache.get(owner);
    if (entry) entry.revision = '';
    for (const rows of [cache, entry?.rows || []]) {
      for (const row of rows) if (row.id === id && row.machineId === owner) Object.assign(row, { title, titleSource: 'manual', titleUpdatedAt });
    }
    at = 0;
  }
  // Ownership checks used by manager.busy must not call snapshot(): the local
  // listing itself asks manager.busy and would recurse.
  const findCached = id => merge(localIndex.get(id) || [],peerIndex.get(id) || []).get(id);
  return { list, snapshot, peerRenamed, find: id => snapshot().find(row => row.id === id), findCached,
    hasCachedNative: id => peerIndex.get(id)?.some(row => row.native) ?? false };
}
function liveSessionMetadata(meta, item) {
  return item?.native && !item.sourceUnavailable && meta.machineId === item.machineId && item.project ? { ...meta, project: item.project } : meta;
}
module.exports = { createSessionDirectory, searchSessions, liveSessionMetadata, directoryReply };
