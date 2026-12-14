const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const MAX_RAW_CLONE_BYTES = 32 * 1024 * 1024;
const CLAUDE_DROP_TYPES = new Set(['queue-operation', 'custom-title', 'agent-name', 'last-prompt']);

const encodeClaudeProject = cwd => String(cwd || '').replace(/[\/.]/g, '-');

function writeFileAtomic(destPath, content, mode = 0o600) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmp = `${destPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, content, { mode });
    fs.renameSync(tmp, destPath);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw error;
  }
}

function cloneClaudeTranscriptText(rawText, { sourceId = '', newId = crypto.randomUUID(), targetCwd = '' } = {}) {
  const text = typeof rawText === 'string' ? rawText : '';
  const lines = text.split('\n');
  const out = [];
  let droppedCount = 0;
  let sourceCwd = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    if (!obj || typeof obj !== 'object') continue;
    if (!sourceCwd && typeof obj.cwd === 'string' && obj.cwd) sourceCwd = obj.cwd;
    if (CLAUDE_DROP_TYPES.has(obj.type)) {
      droppedCount++;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(obj, 'sessionId')) {
      obj.sessionId = newId;
    }
    if (targetCwd && typeof obj.cwd === 'string' && obj.cwd) {
      obj.cwd = targetCwd;
    }
    out.push(JSON.stringify(obj));
  }
  if (!out.length) {
    throw Object.assign(new Error('源 Claude 会话记录为空或无法解析'), { status: 400 });
  }
  return {
    content: out.join('\n') + '\n',
    lineCount: out.length,
    droppedCount,
    sourceId,
    newId,
    sourceCwd,
    cwd: targetCwd || sourceCwd,
  };
}

function cloneClaudeTranscriptFile({ sourcePath, projectsDir, sourceId = '', newId = crypto.randomUUID(), targetCwd = '' } = {}) {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    throw Object.assign(new Error('未找到源 Claude 会话文件'), { status: 404 });
  }
  const stat = fs.statSync(sourcePath);
  if (stat.size > MAX_RAW_CLONE_BYTES) {
    throw Object.assign(new Error(`源会话文件过大（${Math.round(stat.size / (1024 * 1024))}MB），超过安全拷贝上限`), { status: 413 });
  }
  const raw = fs.readFileSync(sourcePath, 'utf8');
  const built = cloneClaudeTranscriptText(raw, { sourceId, newId, targetCwd });
  const destCwd = built.cwd;
  const useSameDir = !targetCwd || targetCwd === built.sourceCwd || !projectsDir;
  const destDir = useSameDir ? path.dirname(sourcePath) : path.join(projectsDir, encodeClaudeProject(destCwd));
  const destPath = path.join(destDir, `${newId}.jsonl`);
  writeFileAtomic(destPath, built.content, 0o600);
  return {
    ok: true,
    engine: 'claude',
    method: 'native-jsonl',
    native: true,
    sessionId: newId,
    sourceId,
    path: destPath,
    cwd: destCwd,
    lineCount: built.lineCount,
    droppedCount: built.droppedCount,
  };
}

function importClaudeTranscriptText({ rawText, projectsDir, sourceId = '', newId = crypto.randomUUID(), targetCwd = '' } = {}) {
  if (!projectsDir) throw Object.assign(new Error('缺少 Claude 会话存储目录'), { status: 500 });
  if (typeof rawText !== 'string' || !rawText.trim()) throw Object.assign(new Error('缺少源会话记录内容'), { status: 400 });
  if (Buffer.byteLength(rawText, 'utf8') > MAX_RAW_CLONE_BYTES) {
    throw Object.assign(new Error('源会话记录超过跨机拷贝上限（32MB）'), { status: 413 });
  }
  const built = cloneClaudeTranscriptText(rawText, { sourceId, newId, targetCwd });
  const destCwd = built.cwd;
  if (!destCwd) throw Object.assign(new Error('无法确定副本工作目录'), { status: 400 });
  const destDir = path.join(projectsDir, encodeClaudeProject(destCwd));
  const destPath = path.join(destDir, `${newId}.jsonl`);
  writeFileAtomic(destPath, built.content, 0o600);
  return {
    ok: true,
    engine: 'claude',
    method: 'native-jsonl',
    native: true,
    sessionId: newId,
    sourceId,
    path: destPath,
    cwd: destCwd,
    lineCount: built.lineCount,
    droppedCount: built.droppedCount,
  };
}

function cloneCodexRolloutText(rawText, { sourceId = '', newId = crypto.randomUUID(), targetCwd = '', now = new Date() } = {}) {
  const text = typeof rawText === 'string' ? rawText : '';
  const lines = text.split('\n');
  const out = [];
  const iso = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  let sourceCwd = '';
  let provider = '';
  let rewroteMeta = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    if (!obj || typeof obj !== 'object') continue;
    if (obj.type === 'session_meta' && obj.payload && typeof obj.payload === 'object') {
      if (!sourceCwd && typeof obj.payload.cwd === 'string') sourceCwd = obj.payload.cwd;
      if (!provider && typeof obj.payload.model_provider === 'string') provider = obj.payload.model_provider;
      obj.timestamp = iso;
      obj.payload = {
        ...obj.payload,
        id: newId,
        ...(Object.prototype.hasOwnProperty.call(obj.payload, 'session_id') ? { session_id: newId } : {}),
        forked_from_id: sourceId || obj.payload.id || undefined,
        timestamp: iso,
        ...(targetCwd ? { cwd: targetCwd } : {}),
      };
      rewroteMeta = true;
    } else if (!obj.payload && obj.id && 'instructions' in obj) {
      if (!sourceCwd && typeof obj.cwd === 'string') sourceCwd = obj.cwd;
      obj = { ...obj, id: newId, forked_from_id: sourceId || obj.id, timestamp: iso, ...(targetCwd ? { cwd: targetCwd } : {}) };
      rewroteMeta = true;
    } else if (obj.type === 'turn_context' && obj.payload && typeof obj.payload === 'object') {
      if (!sourceCwd && typeof obj.payload.cwd === 'string') sourceCwd = obj.payload.cwd;
      if (targetCwd && typeof obj.payload.cwd === 'string') obj.payload = { ...obj.payload, cwd: targetCwd };
    }
    out.push(JSON.stringify(obj));
  }
  if (!out.length || !rewroteMeta) {
    throw Object.assign(new Error('源 Codex 会话文件缺少有效的 session_meta 记录'), { status: 400 });
  }
  return {
    content: out.join('\n') + '\n',
    lineCount: out.length,
    sourceId,
    newId,
    sourceCwd,
    cwd: targetCwd || sourceCwd,
    provider,
  };
}

function codexRolloutPath(sessionsDir, newId, now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const pad = n => String(n).padStart(2, '0');
  const yyyy = String(d.getUTCFullYear());
  const mm = pad(d.getUTCMonth() + 1);
  const dd = pad(d.getUTCDate());
  const hh = pad(d.getUTCHours());
  const mi = pad(d.getUTCMinutes());
  const ss = pad(d.getUTCSeconds());
  return path.join(sessionsDir, yyyy, mm, dd, `rollout-${yyyy}-${mm}-${dd}T${hh}-${mi}-${ss}-${newId}.jsonl`);
}

function cloneCodexRolloutFile({ sourcePath, sessionsDir, sourceId = '', newId = crypto.randomUUID(), targetCwd = '', now = new Date() } = {}) {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    throw Object.assign(new Error('未找到源 Codex 会话文件'), { status: 404 });
  }
  const stat = fs.statSync(sourcePath);
  if (stat.size > MAX_RAW_CLONE_BYTES) {
    throw Object.assign(new Error(`源 Codex 会话文件过大（${Math.round(stat.size / (1024 * 1024))}MB），超过安全拷贝上限`), { status: 413 });
  }
  const raw = fs.readFileSync(sourcePath, 'utf8');
  const built = cloneCodexRolloutText(raw, { sourceId, newId, targetCwd, now });
  const destPath = codexRolloutPath(sessionsDir, newId, now);
  writeFileAtomic(destPath, built.content, 0o600);
  return {
    ok: true,
    engine: 'codex',
    method: 'native-codex-rollout',
    native: true,
    sessionId: newId,
    sourceId,
    path: destPath,
    cwd: built.cwd,
    modelProvider: built.provider,
    lineCount: built.lineCount,
  };
}

function forkCodexViaAppServer({ cli, env = process.env, sourceId, provider = '', config = [], cwd = '', timeoutMs = 12000, spawnImpl = spawn } = {}) {
  return new Promise((resolve, reject) => {
    if (!cli || !sourceId) return reject(new Error('缺少 Codex CLI 或源会话 ID'));
    const args = ['app-server'];
    const cfgItems = [...(Array.isArray(config) ? config : [])];
    if (provider && !cfgItems.some(item => /^model_provider\s*=/.test(item))) {
      cfgItems.push(`model_provider=${JSON.stringify(provider)}`);
    }
    for (const item of cfgItems) args.push('-c', item);

    let child;
    try {
      child = spawnImpl(cli, args, { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      return reject(error);
    }

    let settled = false;
    let buf = '';
    let stderr = '';
    const cleanup = () => {
      clearTimeout(timer);
      try { child.stdin?.end(); } catch {}
      try { child.kill('SIGTERM'); } catch {}
      const hard = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 1500);
      hard.unref?.();
    };
    const done = (err, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) reject(err);
      else resolve(value);
    };
    const send = msg => {
      try { child.stdin.write(JSON.stringify(msg) + '\n'); } catch {}
    };

    const timer = setTimeout(() => done(new Error('Codex app-server thread/fork 超时')), timeoutMs);
    timer.unref?.();

    child.on('error', err => done(err));
    child.on('exit', (code, signal) => {
      if (!settled) done(new Error(`Codex app-server 提前退出（code=${code}, signal=${signal || ''}）${stderr ? ': ' + stderr.trim().slice(-200) : ''}`));
    });
    child.stderr?.on('data', chunk => {
      stderr = (stderr + chunk.toString('utf8')).slice(-2000);
    });
    child.stdout?.on('data', chunk => {
      buf += chunk.toString('utf8');
      const parts = buf.split('\n');
      buf = parts.pop() || '';
      for (const line of parts) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let msg;
        try { msg = JSON.parse(trimmed); } catch { continue; }
        if (msg.id === 1) {
          if (msg.error) return done(new Error(msg.error.message || 'Codex app-server initialize 失败'));
          send({ jsonrpc: '2.0', method: 'initialized', params: {} });
          const params = { threadId: sourceId, ...(cwd ? { cwd } : {}) };
          send({ jsonrpc: '2.0', id: 2, method: 'thread/fork', params });
        } else if (msg.id === 2) {
          if (msg.error) return done(new Error(msg.error.message || 'Codex thread/fork 失败'));
          const thread = msg.result?.thread;
          const newId = thread?.id || thread?.sessionId;
          if (!newId) return done(new Error('Codex thread/fork 未返回新会话 ID'));
          const threadCwd = thread?.cwd || thread?.environments?.[0]?.cwd || cwd || '';
          return done(null, {
            ok: true,
            engine: 'codex',
            method: 'native-codex-fork',
            native: true,
            sessionId: newId,
            sourceId,
            cwd: threadCwd,
            modelProvider: thread?.modelProvider || provider || '',
          });
        }
      }
    });

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'my-agents', version: '1.0' }, capabilities: {} },
    });
  });
}

async function cloneCodexSession({ sourceId, sourcePath, sessionsDir, cli = '', env = process.env, provider = '', config = [], targetCwd = '', timeoutMs = 12000, spawnImpl = spawn } = {}) {
  if (cli) {
    try {
      return await forkCodexViaAppServer({ cli, env, sourceId, provider, config, cwd: targetCwd, timeoutMs, spawnImpl });
    } catch {
      // Fallback to direct rollout file clone when app-server is unavailable or unsupported.
    }
  }
  return cloneCodexRolloutFile({ sourcePath, sessionsDir, sourceId, targetCwd });
}

module.exports = {
  MAX_RAW_CLONE_BYTES,
  encodeClaudeProject,
  cloneClaudeTranscriptText,
  cloneClaudeTranscriptFile,
  importClaudeTranscriptText,
  cloneCodexRolloutText,
  cloneCodexRolloutFile,
  codexRolloutPath,
  forkCodexViaAppServer,
  cloneCodexSession,
};
