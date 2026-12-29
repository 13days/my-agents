const { validModelId } = require('../../core/model-id');
// Experimental Antigravity CLI (`agy`) engine adapter built on core/engine-sdk.js.
// Uses `agy -p --output-format stream-json --input-format stream-json` for headless execution,
// maps init/step_update/result NDJSON events into my-agents events, and persists
// sessionId <-> conversation_id mappings on the executing machine.
const { toolModel } = require('../../core/tool-model');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawnSync } = require('node:child_process');
const { defineEngine } = require('../../core/engine-sdk');
const { createTurnQueue } = require('../../core/turn-queue');
const { deliveryMetadata } = require('../../conversation-state').links;

const UUID_RE = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function createAntigravityEngine({ dir, env = process.env } = {}) {
  const mappings = path.join(dir, 'agy-sessions');
  let cached = null, checked = 0;

  function detect() {
    if (Date.now() - checked < 30000) return cached;
    checked = Date.now();
    const dirs = [...(env.PATH || '').split(path.delimiter), path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), 'bin')];
    const candidates = env.AGY_CLI ? [env.AGY_CLI] : dirs.filter(Boolean).map(d => path.join(d, 'agy'));
    cached = null;
    for (const file of new Set(candidates)) {
      if (!fs.existsSync(file)) continue;
      const run = spawnSync(file, ['--version'], { env, encoding: 'utf8', timeout: 4000 });
      if (!run.status && run.stdout?.trim()) {
        cached = { path: file, version: run.stdout.trim().split(/\s+/).pop() };
        break;
      }
    }
    return cached;
  }

  function nativeId(id) {
    if (!UUID_RE.test(id)) return '';
    try { return fs.readFileSync(path.join(mappings, id), 'utf8').trim(); }
    catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
  }

  function saveNativeId(id, conversationId) {
    if (!conversationId || !/^[\w-]{6,120}$/.test(conversationId)) return;
    fs.mkdirSync(mappings, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(mappings, id), conversationId, { mode: 0o600 });
  }

  return defineEngine({
    id: 'antigravity',
    meta: {
      label: 'Antigravity CLI',
      short: 'AGY',
      aliases: ['agy', 'antigravity-cli'],
      emblem: '✦',
      cliEnv: 'AGY_CLI',
    },
    capabilities: {
      sessionId: 'assigned',
      steer: 'queue',
      streamingText: true,
      reasoning: true,
      permissions: 'none',
      accounts: false,
      images: false,
      usage: {},
    },
    detect,
    owns: id => !!nativeId(id),
    validModel: model => validModelId('antigravity', model),
    async open({ host, cwd, model, sessionId, resume, emit, onIdle, onClosed }) {
      if (!UUID_RE.test(sessionId)) throw Error('Antigravity CLI 会话 ID 无效');
      const cli = detect();
      if (!cli) throw Error('执行机器未找到可运行的 agy，请安装 Antigravity CLI 或设置 AGY_CLI。');
      let conversationId = nativeId(sessionId);
      if (resume && !conversationId) throw Error('未找到此会话的 Antigravity CLI 原始记录');

      const childEnv = { ...env, PWD: cwd };
      let child = null, closed = false, resolveReady, rejectReady;
      const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });

      function start({ id, payload }) {
        const args = ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json'];
        if (conversationId) args.push('--conversation-id', conversationId);
        if (model) args.push('--model', model);

        let lastTextStep;
        let finalResult = null, failure = '', stderr = '', sawText = false, readyResolved = false;
        const proc = child = host.spawn(cli.path, args, { cwd, env: childEnv });
        emit('turn', { id, messageId: id });
        proc.stderr.on('data', bytes => { stderr = (stderr + bytes.toString()).slice(-2000); });
        proc.on('error', error => { failure = error.message; });
        proc.stdin.on('error', () => {});
        const textPrompt = [payload.context, payload.prompt].filter(Boolean).join('\n\n');
        proc.stdin.end(JSON.stringify({ event: 'user', message: { content: textPrompt } }) + '\n');

        readline.createInterface({ input: proc.stdout }).on('line', line => {
          let ev;
          try { ev = JSON.parse(line); } catch { return; }
          if (closed || failure) return;
          const kind = ev.event || ev.type;
          if (kind === 'init') {
            if (ev.conversation_id && !conversationId) {
              try { saveNativeId(sessionId, ev.conversation_id); conversationId = ev.conversation_id; }
              catch (err) { failure = '无法保存 Antigravity 会话绑定：' + err.message; proc.kill(); return; }
            }
            readyResolved = true;
            resolveReady(sessionId);
            return;
          }
          if (kind === 'step_update') {
            const tool = ev.tool_info;
            const sub = ev.subagent_info;
            if (tool) {
              const callId = String(tool.id || `step-${ev.step_index || 0}`);
              if (ev.state === 'ACTIVE') emit('tool', { messageId: id, id: callId, name: tool.name || 'tool', input: tool.parameters || {}, ...toolModel(model, 'settings') });
              else if (ev.state === 'DONE') emit('tool_result', { messageId: id, id: callId, output: tool.output ?? tool.error ?? '', isError: !!tool.error });
            } else if (sub) {
              const subId = String(sub.id || sub.conversation_id || `sub-${ev.step_index || 0}`);
              if (ev.state === 'ACTIVE') emit('subtask_started', { messageId: id, taskId: subId, name: sub.name || 'subagent', kind: 'background', blocksParentCompletion: true });
              else if (ev.state === 'DONE') emit('subtask_finished', { messageId: id, taskId: subId, isError: !!sub.error });
            } else if (ev.step_type === 'thinking' && ev.text) {
              emit('reasoning', { messageId: id, id: `r-${ev.step_index || 0}`, text: ev.text });
            } else if (ev.text) {
              sawText = true;
              const boundary = ev.step_index != null && lastTextStep != null && ev.step_index !== lastTextStep;
              lastTextStep = ev.step_index;
              emit('text', { messageId: id, text: ev.text, ...(boundary && {workMessageStart:true}) });
            }
            return;
          }
          if (kind === 'result') {
            finalResult = ev;
            if (ev.conversation_id && !conversationId) {
              try { saveNativeId(sessionId, ev.conversation_id); conversationId = ev.conversation_id; } catch {}
            }
            if (!readyResolved) { readyResolved = true; resolveReady(sessionId); }
            return;
          }
          if (kind === 'error') {
            failure = ev.error || ev.message || 'Antigravity CLI 运行失败';
          }
        });

        proc.on('close', code => {
          child = null;
          if (closed) return;
          const status = String(finalResult?.status || '').toUpperCase();
          if (failure || code !== 0 || !finalResult || !['SUCCESS', 'COMPLETED'].includes(status)) {
            const errMsg = failure || finalResult?.error || stderr.trim().split('\n').pop() || `Antigravity CLI 退出 (${code})`;
            if (!readyResolved) rejectReady(Error(errMsg));
            emit('error', { messageId: id, error: errMsg });
          } else {
            const responseText = typeof finalResult.response === 'string' ? finalResult.response : '';
            if (!sawText && responseText) emit('text', { messageId: id, text: responseText });
            emit('done', {
              ...deliveryMetadata(responseText),
              messageId: id,
              ...(responseText ? { finalText: responseText } : {}),
              ...(finalResult.usage ? { usage: finalResult.usage } : {}),
              ...(finalResult.num_turns !== undefined ? { turns: finalResult.num_turns } : {}),
            });
          }
          queue.finish();
        });
      }

      const queue = createTurnQueue({ start, canInterrupt: () => false, onIdle: () => { emit('idle', {}); onIdle(); } });
      function close() {
        if (closed) return;
        closed = true;
        queue.stop();
        if (child) {
          const proc = child;
          proc.kill('SIGTERM');
          const kill = setTimeout(() => proc.kill('SIGKILL'), 2500);
          kill.unref();
          proc.once('close', () => clearTimeout(kill));
          emit('stopped', { messageId: queue.currentId });
        }
        rejectReady(Error('Antigravity CLI 已停止'));
        onClosed();
      }
      return {
        ready,
        routed: false,
        submit(id, input, _steer, accepted) {
          if (input.images?.length) throw Error('Antigravity CLI 无头模式暂仅支持文字输入');
          queue.submit(id, input, false, accepted);
        },
        close,
        stop: close,
        respondPermission() { throw Error('Antigravity CLI 无头模式不支持交互式授权'); },
        get currentId() { return queue.currentId; },
        get pendingCount() { return queue.pendingCount; },
        get busy() { return !!child || !!queue.pendingCount; },
      };
    },
  });
}

module.exports = { createAntigravityEngine };
