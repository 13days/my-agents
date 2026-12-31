const fs = require('node:fs');
const path = require('node:path');
const { publicRate, estimate } = require('../../core/model-pricing');
const { forEachLine, detachString } = require('../../core/incremental-jsonl');

function localDay(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const PARSE_VERSION = 5; // 解析结构变更时 +1，旧缓存自动重建
function parseTranscript(fp) {
  const out = { v: PARSE_VERSION, records: [], userMsgs: 0, userByDay: {}, hourCounts: {}, firstTs: null, toolUses: [] };
  // Stream in bounded chunks and detach retained timestamps so V8 SlicedStrings
  // cannot pin entire multi-MB transcript files inside _usageCache.
  forEachLine(fp, line => {
    const isAssistant = line.includes('"type":"assistant"');
    const isUser = !isAssistant && line.includes('"type":"user"');
    if (!isAssistant && !isUser) return;
    const tsm = line.match(/"timestamp":"([^"]+)"/);
    const ts = tsm ? tsm[1] : null;
    if (ts && (!out.firstTs || ts < out.firstTs)) out.firstTs = detachString(ts);
    if (ts) {
      const h = new Date(ts).getHours();
      out.hourCounts[h] = (out.hourCounts[h] || 0) + 1;
    }
    if (isUser) {
      out.userMsgs++;
      if (ts) { const d = localDay(ts); out.userByDay[d] = (out.userByDay[d] || 0) + 1; }
      return;
    }
    let d;
    try { d = JSON.parse(line); } catch { return; }
    const m = d.message;
    if (!m) return;
    // 工具调用 → 技能/智能体/工作流使用统计（tool_use.id 用于去重流式重复行）
    if (Array.isArray(m.content)) {
      for (const b of m.content) {
        if (!b || b.type !== 'tool_use' || !b.id || !b.input) continue;
        let kind = null, name = null;
        if (b.name === 'Skill') { kind = 'skills'; name = b.input.skill; }
        else if (b.name === 'Task' || b.name === 'Agent') { kind = 'agents'; name = b.input.subagent_type; }
        else if (b.name === 'Workflow') { kind = 'workflows'; name = b.input.name; }
        if (kind && typeof name === 'string' && name) out.toolUses.push({ id: b.id, kind, name });
      }
    }
    if (!m.usage || !m.model || m.model === '<synthetic>') return;
    const u = m.usage;
    // 缓存写分 5 分钟 / 1 小时两档（1 小时价格是 2 倍），算费用时要区分
    const c1 = (u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens) || 0;
    out.records.push({
      key: (m.id || '') + '|' + (d.requestId || ''), sessionId: d.sessionId,
      model: m.model, speed:u.speed,
      day: ts ? localDay(ts) : null,
      hour: ts ? new Date(ts).getHours() : null,
      ms: ts ? new Date(ts).getTime() : 0,
      in: u.input_tokens || 0, out: u.output_tokens || 0,
      cr: u.cache_read_input_tokens || 0, cc: u.cache_creation_input_tokens || 0, c1,
    });
  });
  // 流式响应同一条消息会写多行、output_tokens 逐行递增：同 key 只保留最终（各字段最大）值
  const byKey = new Map();
  const rest = [];
  for (const r of out.records) {
    if (r.key === '|') { rest.push(r); continue; }
    const prev = byKey.get(r.key);
    if (!prev) byKey.set(r.key, r);
    else {
      prev.in = Math.max(prev.in, r.in); prev.out = Math.max(prev.out, r.out);
      prev.cr = Math.max(prev.cr, r.cr); prev.cc = Math.max(prev.cc, r.cc);
      prev.c1 = Math.max(prev.c1, r.c1);
    }
  }
  out.records = [...byKey.values(), ...rest];
  return out;
}

// Claude's input, cache reads and cache writes are disjoint counters.
function costOf(model, v) {
  const c1=v.c1 || 0, cc=v.cc || 0, cr=v.cr || 0;
  const rate=publicRate(model,{input:v.in+cc+cr,tier:v.speed,at:v.ms});
  return estimate(rate,{input:v.in,cached:cr,output:v.out,write5m:cc-c1,write1h:c1});
}
const shortModel = m => m.replace(/^claude-/, '').replace(/-\d{8}$/, '');

// Each profile and history worker owns its own file cache. The caller handles
// panel configuration and notifications, keeping parsing independent of the OS.
function createClaudeStats({ home, readHistory }) {
  // 用量统计：与 ccusage 同源 —— 直接扫描 ~/.claude/projects/**/*.jsonl 的 assistant 消息 usage，
  // 按 message.id + requestId 全局去重；按文件 mtime 增量缓存，只重新解析有变化的文件。
  const _usageCache = new Map(); // filePath -> { mtimeMs, size, parsed }

  // 递归收集全部 .jsonl（会话目录下还有 subagent 子目录，ccusage 也会统计它们）
  const _transcriptFilesCache = new Map();
  // A just-created branch must be discoverable before the next directory
  // poll. Usage for existing files is still valid.
  function invalidateTranscriptFiles() { _transcriptFilesCache.clear(); }
  function transcriptFiles(maxDepth = 4) {
    const cached = _transcriptFilesCache.get(maxDepth);
    if (cached && Date.now() - cached.at < 2000) return cached.value;
    const projRoot = path.join(home, 'projects');
    const files = [];
    const sessionFiles = new Set(); // 仅顶层会话文件用于会话计数
    if (!fs.existsSync(projRoot)) return { files, sessionFiles };
    (function walk(dir, depth) {
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const fp = path.join(dir, e.name);
        if (e.isDirectory()) { if (depth < maxDepth) walk(fp, depth + 1); }
        else if (e.name.endsWith('.jsonl')) {
          files.push(fp);
          if (depth === 1) sessionFiles.add(fp);
        }
      }
    })(projRoot, 0);
    const value = { files, sessionFiles };
    _transcriptFilesCache.set(maxDepth, { at: Date.now(), value });
    return value;
  }

  // 带 mtime 缓存的单文件解析
  function parsedFor(fp) {
    let st;
    try { st = fs.statSync(fp); } catch { _usageCache.delete(fp); return null; }
    let entry = _usageCache.get(fp);
    if (!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size || entry.parsed.v !== PARSE_VERSION) {
      entry = { mtimeMs: st.mtimeMs, size: st.size, parsed: parseTranscript(fp) };
      _usageCache.set(fp, entry);
    }
    return entry.parsed;
  }
  function pruneUsageCache(files) {
    const live = new Set(files);
    for (const fp of _usageCache.keys()) if (!live.has(fp)) _usageCache.delete(fp);
  }

  // 使用次数统计：命令来自 history.jsonl（长期），技能/智能体/工作流来自 transcripts 的工具调用（约 30 天）
  function usageCounts() {
    const counts = { commands: {}, skills: {}, agents: {}, workflows: {} };
    for (const e of readHistory()) {
      const disp = e.display || '';
      if (!disp.startsWith('/') || disp.length < 2) continue;
      const name = disp.slice(1).split(/\s/)[0];
      if (!/^[\w:-]+$/.test(name)) continue;
      counts.commands[name] = (counts.commands[name] || 0) + 1;
    }
    const seen = new Set();
    for (const fp of transcriptFiles().files) {
      const p = parsedFor(fp);
      if (!p || !p.toolUses) continue;
      for (const tu of p.toolUses) {
        if (seen.has(tu.id)) continue; // 跨文件去重（resume 会复制历史）
        seen.add(tu.id);
        // 插件命名空间 plugin:skill 归到技能短名
        const short = tu.name.includes(':') ? tu.name.split(':').pop() : tu.name;
        counts[tu.kind][short] = (counts[tu.kind][short] || 0) + 1;
      }
    }
    return counts;
  }

  // Wrapped 分享卡片数据：按天数窗口聚合（days=0 表示全部）
  function wrappedStats(days) {
    const cutoff = days > 0 ? localDay(new Date(Date.now() - (days - 1) * 86400e3)) : '';
    const cutoffMs = days > 0 ? Date.now() - days * 86400e3 : 0;
    const seen = new Set();
    const models = {}, byDay = {}, hourCounts = {};
    let cost = 0, tokens = 0, msgs = 0, costKnown = true;
    for (const fp of transcriptFiles().files) {
      const p = parsedFor(fp);
      if (!p) continue;
      for (const [d, n] of Object.entries(p.userByDay)) {
        if (d >= cutoff) { byDay[d] = (byDay[d] || 0) + n; msgs += n; }
      }
      for (const r of p.records) {
        if (!r.day || r.day < cutoff) continue;
        if (r.key !== '|') { if (seen.has(r.key)) continue; seen.add(r.key); }
        msgs++;
        byDay[r.day] = (byDay[r.day] || 0) + 1;
        if (r.hour !== null) hourCounts[r.hour] = (hourCounts[r.hour] || 0) + 1;
        const t = models[r.model] ||= { tokens: 0 };
        const tk = r.in + r.out + r.cc + r.cr;
        t.tokens += tk; tokens += tk;
        const c = costOf(r.model, r);
        if (c === null) costKnown = false; else cost += c;
      }
    }
    // 命令 top3 与会话数（history 有时间戳，可精确按窗口过滤）
    const cmdCounts = {};
    const sessionIds = new Set();
    for (const e of readHistory()) {
      if ((e.timestamp || 0) < cutoffMs) continue;
      if (e.sessionId) sessionIds.add(e.sessionId);
      const disp = e.display || '';
      if (disp.startsWith('/') && disp.length > 1) {
        const name = disp.slice(1).split(/\s/)[0];
        if (/^[\w:-]+$/.test(name)) cmdCounts[name] = (cmdCounts[name] || 0) + 1;
      }
    }
    const activeDays = Object.keys(byDay).length;
    // 最长连续活跃天数
    const sorted = Object.keys(byDay).sort();
    let streak = 0, cur = 0, prev = null;
    for (const d of sorted) {
      cur = (prev && (new Date(d) - new Date(prev)) === 86400e3) ? cur + 1 : 1;
      if (cur > streak) streak = cur;
      prev = d;
    }
    const busiest = sorted.reduce((b, d) => (!b || byDay[d] > byDay[b] ? d : b), null);
    const peakHour = Object.entries(hourCounts).reduce((b, [h, n]) => (!b || n > b[1] ? [h, n] : b), null);
    const lateNight = [0, 1, 2, 3, 4, 5].reduce((s, h) => s + (hourCounts[h] || 0), 0);
    const topModel = Object.entries(models).sort((a, b) => b[1].tokens - a[1].tokens)[0];
    return {
      days, from: cutoff || sorted[0] || '', to: localDay(new Date()),
      cost: Math.round(cost * 100) / 100, costKnown, tokens, messages: msgs,
      sessions: sessionIds.size, activeDays, streak,
      busiestDay: busiest ? { date: busiest, messages: byDay[busiest] } : null,
      topCommands: Object.entries(cmdCounts).sort((a, b) => b[1] - a[1]).slice(0, 3),
      topModel: topModel ? { name: shortModel(topModel[0]), tokens: topModel[1].tokens } : null,
      peakHour: peakHour ? Number(peakHour[0]) : null,
      lateNightMessages: lateNight,
    };
  }

  function readStats() {
    const projRoot = path.join(home, 'projects');
    if (!fs.existsSync(projRoot)) return null;
    const { files, sessionFiles } = transcriptFiles();
    pruneUsageCache(files);
    const seen = new Set();
    const modelUsage = {}, byDay = {}, hourCounts = {}, dayModels = {};
    let totalMessages = 0, firstTs = null;
    for (const fp of files) {
      const p = parsedFor(fp);
      if (!p) continue;
      totalMessages += p.userMsgs;
      if (p.firstTs && (!firstTs || p.firstTs < firstTs)) firstTs = p.firstTs;
      for (const [h, n] of Object.entries(p.hourCounts)) hourCounts[h] = (hourCounts[h] || 0) + n;
      for (const [d, n] of Object.entries(p.userByDay)) {
        (byDay[d] ||= { messageCount: 0 }).messageCount += n;
      }
      for (const r of p.records) {
        if (r.key !== '|' && seen.has(r.key)) continue; // 全局去重（重试/续写产生的重复计费行）
        if (r.key !== '|') seen.add(r.key);
        totalMessages++;
        const t = modelUsage[r.model] ||= { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
        t.inputTokens += r.in; t.outputTokens += r.out; t.cacheReadInputTokens += r.cr; t.cacheCreationInputTokens += r.cc;
        if (r.day) {
          (byDay[r.day] ||= { messageCount: 0 }).messageCount++;
          const dm = (dayModels[r.day] ||= {});
          const v = dm[r.model] ||= { in: 0, out: 0, cc: 0, c1: 0, cr: 0, cost:0, costKnown:true };
          const cost=costOf(r.model,r);
          if (cost===null) v.costKnown=false; else v.cost+=cost;
          v.in += r.in; v.out += r.out; v.cc += r.cc; v.c1 += r.c1; v.cr += r.cr;
        }
      }
    }
    const dailyActivity = Object.entries(byDay)
      .map(([date, v]) => ({ date, messageCount: v.messageCount }))
      .sort((a, b) => a.date.localeCompare(b.date));
    // ccusage daily 风格的逐日明细表
    const totals = { input: 0, output: 0, cacheCreate: 0, cacheRead: 0, cost: 0, costKnown: true };
    const dailyTable = Object.entries(dayModels).sort((a, b) => a[0].localeCompare(b[0])).map(([date, models]) => {
      const row = { date, models: [], input: 0, output: 0, cacheCreate: 0, cacheRead: 0, cost: 0, costKnown: true };
      for (const [m, v] of Object.entries(models)) {
        row.models.push(shortModel(m));
        row.input += v.in; row.output += v.out; row.cacheCreate += v.cc; row.cacheRead += v.cr;
        if (!v.costKnown) row.costKnown=false;
        row.cost+=v.cost;
      }
      row.models.sort();
      row.totalTokens = row.input + row.output + row.cacheCreate + row.cacheRead;
      totals.input += row.input; totals.output += row.output;
      totals.cacheCreate += row.cacheCreate; totals.cacheRead += row.cacheRead;
      totals.cost += row.cost;
      if (!row.costKnown) totals.costKnown = false;
      return row;
    });
    totals.totalTokens = totals.input + totals.output + totals.cacheCreate + totals.cacheRead;
    return {
      reportDate: localDay(new Date()), totalSessions: sessionFiles.size, totalMessages,
      firstSessionDate: firstTs, dailyActivity,
      modelUsage, hourCounts, dailyTable, totals,
      usage: usageCounts(), source: 'transcripts',
    };
  }

  function liveUsage() {
    const today = localDay(new Date());
    const now = Date.now();
    const seen = new Set();
    let todayCost = 0, todayTokens = 0, todayMsgs = 0, burn10 = 0;
    let activeSessions = 0;
    const { files } = transcriptFiles();
    pruneUsageCache(files);
    for (const fp of files) {
      const p = parsedFor(fp);
      const entry = _usageCache.get(fp);
      if (!p) continue;
      if (entry && now - entry.mtimeMs < 2 * 60e3) activeSessions++;
      for (const r of p.records) {
        if (r.day !== today) continue;
        if (r.key !== '|') { if (seen.has(r.key)) continue; seen.add(r.key); }
        todayMsgs++;
        todayTokens += r.in + r.out + r.cc + r.cr;
        const c = costOf(r.model, r) || 0;
        todayCost += c;
        if (r.ms && now - r.ms < 10 * 60e3) burn10 += c;
      }
    }
    return {
      today, cost: Math.round(todayCost * 100) / 100, tokens: todayTokens, messages: todayMsgs,
      burnPerHour: Math.round(burn10 * 6 * 100) / 100, activeSessions, todayCost,
    };
  }

  return { transcriptFiles, invalidateTranscriptFiles, parsedFor, pruneUsageCache, usageCounts, wrappedStats, readStats, liveUsage };
}

module.exports = { createClaudeStats, costOf, localDay, shortModel };
