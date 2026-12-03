#!/usr/bin/env node
// Standalone read-only benchmark for transcript full-text search against local Claude + Codex data.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createTranscriptSearch } = require('../core/transcript-search');
const { createCodexSessions } = require('../engines/codex/sessions');

const claudeDir = process.env.CLAUDE_DIR || path.join(os.homedir(), '.claude');
const codex = createCodexSessions();

function claudeFiles() {
  const root = path.join(claudeDir, 'projects'), out = [];
  if (!fs.existsSync(root)) return out;
  for (const d of fs.readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const p = path.join(root, d.name);
    for (const f of fs.readdirSync(p, { withFileTypes: true })) {
      if (f.isFile() && f.name.endsWith('.jsonl')) out.push({ session: f.name.slice(0, -6), engine: 'claude', path: path.join(p, f.name) });
    }
  }
  return out;
}

const files = [...claudeFiles(), ...Array.from(codex.files(), ([session, fp]) => ({ session, engine: 'codex', path: fp }))];
const totalBytes = files.reduce((sum, f) => sum + (fs.statSync(f.path, { throwIfNoEntry: false })?.size || 0), 0);

const search = createTranscriptSearch({
  files: () => files,
  claudeUserText: c => typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => b?.type === 'text').map(b => b.text).join('\n') : '',
  metadata: () => ({}),
});

(async () => {
  const tCold = performance.now();
  const cold = await search({ q: 'my-agents' });
  const coldMs = +(performance.now() - tCold).toFixed(1);

  const queries = ['ppe_tag_wcp', 'claude', 'codex', 'memory', 'git', '不存在的随机关键词xyz999', 'test', 'feishu', 'search', 'proxy'];
  const warmTimes = [];
  for (const q of queries) {
    const t0 = performance.now();
    await search({ q });
    warmTimes.push(+(performance.now() - t0).toFixed(1));
  }
  warmTimes.sort((a, b) => a - b);
  const pct = p => warmTimes[Math.min(warmTimes.length - 1, Math.floor(warmTimes.length * p))];
  const m = process.memoryUsage();
  console.log(JSON.stringify({
    files: files.length,
    totalMiB: +(totalBytes / 1048576).toFixed(1),
    coldMs,
    coldHits: cold.length,
    warmP50Ms: pct(0.5),
    warmP95Ms: pct(0.95),
    warmMaxMs: warmTimes.at(-1),
    rssMiB: Math.round(m.rss / 1048576),
    heapUsedMiB: Math.round(m.heapUsed / 1048576),
  }, null, 2));
})();
