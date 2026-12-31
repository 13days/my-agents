const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { claudeHistoryInputs } = require('../engines/claude/transcript');
const { turnOutcome } = require('../conversation-state');

// Cross-machine exports still travel as one RPC value. Local copies only
// need to bound the largest individual JSON record.
const MAX_RAW_CLONE_BYTES = 32 * 1024 * 1024;
const MAX_RECORD_BYTES = 32 * 1024 * 1024;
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

function forkError(message = '无法精确定位已完成的回复，请刷新会话后重试', status = 409) {
  return Object.assign(new Error(message), { status });
}

// A panel reply can span multiple records (including tool calls). Require one
// unambiguous native endpoint, never approximate by date or clone the whole file.
async function replyBoundary(lines, engine, forkAt) {
  const { messageTimestamp } = require('../message-timing');
  const { codexRecord, codexAssistantText, codexUserText } = require('../engines/codex/sessions');
  const { noResponseMarker } = require('../engines/claude/result');
  if (!forkAt?.text?.trim()) throw forkError();
  const dropped = new Set(), seenTools = new Set();
  let i = 0;
  let match = -1, matchedChars = 0, end = -1, stamp, complete = false;
  function addText(text) {
    if (matchedChars < 0) return;
    const part = matchedChars ? '\n\n' + text : text;
    matchedChars = forkAt.text.startsWith(part, matchedChars) ? matchedChars + part.length : -1;
  }
  function finish() {
    if (complete && end >= 0 && stamp === forkAt.timestamp && matchedChars === forkAt.text.length) {
      if (match >= 0) throw forkError();
      match = end;
    }
    matchedChars = 0; end = -1; stamp = undefined; complete = false;
  }
  for await (const line of lines) {
    i++;
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { throw forkError(); }
    if (engine === 'claude') {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw forkError();
      const inputs = claudeHistoryInputs(row, dropped);
      if (!inputs) continue;
      if (inputs.length) finish();
      const content = row.message?.content;
      if (row.type !== 'assistant' || !Array.isArray(content) || noResponseMarker(row.message)) continue;
      let text = false, tool = false;
      for (const block of content) {
        if (block?.type === 'text' && block.text) {
          if (typeof block.text !== 'string') throw forkError();
          addText(block.text);
          text = true;
        } else if (block?.type === 'tool_use') {
          // A missing ID cannot establish that a later call is a replay.
          if (typeof block.id === 'string' && block.id) {
            if (seenTools.has(block.id)) continue;
            seenTools.add(block.id);
          }
          tool = true;
        }
      }
      if (!text && !tool) continue;
      complete = text && !tool && !row.isApiErrorMessage && row.message.stop_reason !== 'tool_use';
      stamp = messageTimestamp(row.timestamp) || stamp;
      end = i;
    } else {
      const record = codexRecord(row);
      if (!record) continue;
      const { kind, p, ts } = record;
      if (kind === 'event_msg' && p.type === 'task_complete' && end >= 0) {
        stamp = messageTimestamp(ts || p.timestamp) || stamp;
        end = i;
      }
      if (kind !== 'response_item') continue;
      if (p.type?.endsWith('_call')) complete = false;
      if (p.type !== 'message') continue;
      if (p.role === 'user' && (codexUserText(p.content) || p.content?.some(b => b.type === 'input_image'))) finish();
      if (p.role !== 'assistant') continue;
      const text = codexAssistantText(p.content);
      if (!text) continue;
      addText(text);
      stamp = messageTimestamp(ts || p.timestamp) || stamp;
      complete = p.phase !== 'commentary';
      end = i;
    }
  }
  finish();
  if (match < 0) throw forkError();
  return match;
}

// A managed CLI stays open briefly after a successful result. Only a positive
// idle state and a confirmed completion can release its last reply for a fork.
function settledForFork(run, sourceId) {
  const { job, session } = run;
  if (run.id !== sourceId || run.stopping || run.localStop || job.meta?.nativeAttached ||
      session?.nativeAttached || session?.busy !== false || session.currentId !== '' ||
      session.pendingCount !== 0 || job.openTurns?.()?.length !== 0 || job.canComplete?.() !== true) return false;
  const last = job.events?.findLast(e => ['input','turn','done','error','stopped'].includes(e.event));
  return last?.event === 'done' && !!last.data && !last.data.continued && !last.data.stopped &&
    !last.data.noResponse && !last.data.notStarted && !last.data.notDelivered && turnOutcome(last.data).state === 'completed';
}

function createSessionFork({ validLinkSession, sessionHistoryLocation, sessionMessages, sessionEngine,
  manager, cloneLocalSession, machineId, sessionStore, sessionDirectory, call }) {
  function validate(id, at) {
    if (!validLinkSession(id) || Object.hasOwn(Object.prototype, id) || !Number.isSafeInteger(at?.index) || at.index < 0 ||
        (at.timestamp != null && typeof at.timestamp !== 'string') || (at.digest != null && !/^[a-f0-9]{64}$/.test(at.digest))) {
      throw forkError('无效的会话或回复位置', 400);
    }
    if (sessionStore.read()[id]?.deleted) throw forkError('会话不存在', 404);
  }
  async function local({ sourceId, forkAt, title, workspaceId }) {
    validate(sourceId, forkAt);
    const page = sessionMessages(sourceId, { before: forkAt.index + 1, limit: 1 });
    const engine = sessionEngine?.(sourceId) || page?.engine || sessionStore.read()[sourceId]?.engine || 'claude';
    if (!['claude','codex'].includes(engine)) throw forkError('此引擎不支持原生分叉', 400);
    const reply = page?.messages?.[0];
    if (page?.historyBefore !== forkAt.index || reply?.role !== 'assistant' || reply.interrupted || !reply.text?.trim() ||
        (forkAt.timestamp && reply.timestamp !== forkAt.timestamp) ||
        (forkAt.digest && crypto.createHash('sha256').update(reply.text).digest('hex') !== forkAt.digest)) throw forkError();
    const run = manager?.current(sourceId);
    if (run && !run.stopped && !run.job.closed && page.messageCount === forkAt.index + 1 &&
        !settledForFork(run, sourceId)) throw forkError('尚未确认这条回复已完成，请等本轮工作结束后再分叉');
    const cloned = await cloneLocalSession({ sourceId, engine, title, workspaceId,
      forkAt: { text: reply.text, timestamp: reply.timestamp } });
    if (!cloned.forked || !cloned.native || !cloned.sessionId || cloned.sessionId === sourceId) throw forkError();
    const { sessionId, machineId, method, cwd } = cloned;
    return { ok:true, sessionId, machineId, sourceId, title, engine, method, cwd, native:true, forked:true, started:false };
  }
  async function execute(sourceId, input) {
    validate(sourceId, input?.forkAt);
    if (Object.keys(input).some(k => !['forkAt','title'].includes(k))) throw forkError('分叉不接受其他执行参数', 400);
    const { directoryItem, metadata, saved, owner } = await sessionHistoryLocation(sourceId);
    if (!manager && directoryItem?.running) throw forkError();
    const title = (String(input.title || '').trim() || `⑂ ${metadata?.title || directoryItem?.title || sourceId}`).slice(0,80);
    const { index, timestamp, digest } = input.forkAt;
    const payload = { sourceId, title, forkAt:{ index, timestamp, digest },
      workspaceId:metadata?.workspaceId || saved?.workspaceId || directoryItem?.workspaceId || '' };
    const remote = owner !== machineId() && owner !== 'local';
    // A separate RPC prevents old nodes from interpreting this as a full clone.
    const result = remote ? await call(owner, 'sessions.forkLocal', payload, { timeout:25000 }) : await local(payload);
    if (!result?.forked || !result.native || result.started !== false || result.sourceId !== sourceId ||
        !validLinkSession(result.sessionId) || result.sessionId === sourceId) throw forkError();
    if (remote) sessionStore.update(result.sessionId, { engine:result.engine, project:result.cwd || '', machineId:owner,
      title, titleSource:'manual', titleUpdatedAt:Date.now(), ...(payload.workspaceId && { workspaceId:payload.workspaceId }) });
    await sessionDirectory.list({ refresh:true }).catch(() => {});
    return result;
  }
  return { local, execute };
}

// File clones and small, in-memory transfers must rewrite identical records.
function transcriptWriter(engine, { sourceId = '', newId = crypto.randomUUID(), targetCwd = '', now = new Date() }, emit) {
  const iso = new Date(now).toISOString();
  let sourceCwd = '', provider = '', lineCount = 0, droppedCount = 0, rewroteMeta = false;
  function append(line) {
    if (!line.trim()) return;
    let obj;
    try { obj = JSON.parse(line); } catch { throw forkError('会话记录不完整，无法安全复制，请刷新后重试'); }
    if (!obj || typeof obj !== 'object') throw forkError('会话记录格式无效，无法安全复制');
    if (engine === 'claude') {
      if (!sourceCwd && typeof obj.cwd === 'string' && obj.cwd) sourceCwd = obj.cwd;
      if (CLAUDE_DROP_TYPES.has(obj.type)) {
        droppedCount++;
        return;
      }
      if (Object.prototype.hasOwnProperty.call(obj, 'sessionId')) {
        obj.sessionId = newId;
      }
      if (targetCwd && typeof obj.cwd === 'string' && obj.cwd) {
        obj.cwd = targetCwd;
      }
    } else if (obj.type === 'session_meta' && obj.payload && typeof obj.payload === 'object') {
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
    lineCount++;
    return emit(JSON.stringify(obj) + '\n');
  }
  function finish() {
    if (engine === 'codex' && !rewroteMeta) throw forkError('源 Codex 会话文件缺少有效的 session_meta 记录', 400);
    if (!lineCount) throw forkError('源 Claude 会话记录为空或无法解析', 400);
    return { lineCount, sourceId, newId, sourceCwd, cwd:targetCwd || sourceCwd,
      ...(engine === 'claude' ? { droppedCount } : { provider }) };
  }
  return { append, finish };
}

function cloneText(engine, rawText, options) {
  const out = [];
  const writer = transcriptWriter(engine, options, line => out.push(line));
  for (const line of (typeof rawText === 'string' ? rawText : '').split('\n')) writer.append(line);
  return { ...writer.finish(), content:out.join('') };
}
const cloneClaudeTranscriptText = (text, options = {}) => cloneText('claude', text, options);
const cloneCodexRolloutText = (text, options = {}) => cloneText('codex', text, options);

// Pin both passes to one descriptor and a fixed byte range. Split bytes before
// decoding so a multi-byte character at a chunk boundary is never corrupted.
async function* transcriptLines(file, size) {
  let parts = [], length = 0;
  for (let pos = 0; pos < size;) {
    const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, size - pos));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, pos);
    if (!bytesRead) throw forkError('复制时源会话发生变化，请刷新后重试');
    pos += bytesRead;
    const chunk = buffer.subarray(0, bytesRead);
    let offset = 0;
    while (offset < bytesRead) {
      const nl = chunk.indexOf(10, offset);
      const part = buffer.subarray(offset, nl < 0 ? bytesRead : nl);
      length += part.length;
      if (length > MAX_RECORD_BYTES) throw forkError('单条会话记录超过 32 MB，无法安全复制', 413);
      parts.push(part);
      if (nl < 0) break;
      yield (parts.length === 1 ? part : Buffer.concat(parts, length)).toString('utf8');
      parts = []; length = 0; offset = nl + 1;
    }
  }
  if (length) yield Buffer.concat(parts, length).toString('utf8');
}

async function copyTranscript(engine, sourcePath, destPath, options, forkAt) {
  const source = await fs.promises.open(sourcePath, 'r');
  const tmp = destPath + '.' + crypto.randomUUID() + '.tmp';
  let output, created = false;
  try {
    if (path.resolve(destPath) === path.resolve(sourcePath)) throw forkError('副本不能覆盖源会话');
    const stat = await source.stat();
    if (!stat.isFile()) throw forkError('源会话不是普通文件', 400);
    const lines = () => transcriptLines(source, stat.size);
    const limit = forkAt === undefined ? Infinity : await replyBoundary(lines(), engine, forkAt);
    await fs.promises.mkdir(path.dirname(destPath), { recursive:true });
    output = await fs.promises.open(tmp, 'wx', 0o600);
    created = true;
    let batch = '';
    async function flush() {
      await output.writeFile(batch);
      batch = '';
    }
    const writer = transcriptWriter(engine, options, line => { batch += line; });
    let count = 0;
    for await (const line of lines()) {
      writer.append(line);
      if (batch.length >= 256 * 1024) await flush();
      if (++count === limit) break;
    }
    const built = writer.finish();
    if (batch) await flush();
    await output.close();
    output = null;
    const after = await fs.promises.stat(sourcePath);
    if (after.ino !== stat.ino || after.dev !== stat.dev || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw forkError('复制时源会话发生变化，请刷新后重试');
    await fs.promises.rename(tmp, destPath);
    created = false;
    return built;
  } finally {
    await output?.close().catch(() => {});
    if (created) await fs.promises.unlink(tmp).catch(() => {});
    await source.close();
  }
}

async function cloneClaudeTranscriptFile({ forkAt, sourcePath, projectsDir, sourceId = '', newId = crypto.randomUUID(), targetCwd = '' } = {}) {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    throw Object.assign(new Error('未找到源 Claude 会话文件'), { status: 404 });
  }
  const destDir = targetCwd && projectsDir ? path.join(projectsDir, encodeClaudeProject(targetCwd)) : path.dirname(sourcePath);
  const destPath = path.join(destDir, `${newId}.jsonl`);
  const built = await copyTranscript('claude', sourcePath, destPath, { sourceId, newId, targetCwd }, forkAt);
  return {
    ok: true,
    engine: 'claude',
    ...(forkAt !== undefined && { forked:true }),
    method: 'native-jsonl',
    native: true,
    sessionId: newId,
    sourceId,
    path: destPath,
    cwd: built.cwd,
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

async function cloneCodexRolloutFile({ forkAt, sourcePath, sessionsDir, sourceId = '', newId = crypto.randomUUID(), targetCwd = '', now = new Date() } = {}) {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    throw Object.assign(new Error('未找到源 Codex 会话文件'), { status: 404 });
  }
  const destPath = codexRolloutPath(sessionsDir, newId, now);
  const built = await copyTranscript('codex', sourcePath, destPath, { sourceId, newId, targetCwd, now }, forkAt);
  return {
    ok: true,
    engine: 'codex',
    ...(forkAt !== undefined && { forked:true }),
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

async function cloneCodexSession({ forkAt, sourceId, sourcePath, sessionsDir, cli = '', env = process.env, provider = '', config = [], targetCwd = '', timeoutMs = 12000, spawnImpl = spawn } = {}) {
  // thread/fork has no message boundary; do not create an extra full thread.
  if (cli && forkAt === undefined) {
    try {
      return await forkCodexViaAppServer({ cli, env, sourceId, provider, config, cwd: targetCwd, timeoutMs, spawnImpl });
    } catch {
      // Fallback to direct rollout file clone when app-server is unavailable or unsupported.
    }
  }
  return cloneCodexRolloutFile({ forkAt, sourcePath, sessionsDir, sourceId, targetCwd });
}

module.exports = {
  createSessionFork,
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
