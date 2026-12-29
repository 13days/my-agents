const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createSessionDirectory, searchSessions } = require('../core/session-directory');
const { transcriptLabels } = require('../core/transcript-labels');
test('unchanged peer directories reuse their cached rows after a disconnect and still refresh on changes', async () => {
  const { directoryReply } = require('../core/session-directory');
  const rows = [{ id: 'running-task', native: true, running: true }, { id: 'copy', machineId: 'elsewhere' }];
  assert.equal(directoryReply(rows, 'peer'), rows, 'old callers still receive a plain array');
  let reachable = true, reply;
  const peer = { call: async (_, { since }) => {
    if (!reachable) throw Error('offline');
    return reply = directoryReply(rows, 'peer', since);
  } };
  const directory = createSessionDirectory({ selfId: () => 'self', local: () => [], peers: () => [{ id: 'peer', peer }] });
  const refresh = async () => (await directory.list({ refresh: true })).sessions[0];
  assert.equal((await refresh()).running, true);
  assert.equal(reply.items.length, 1);
  reachable = false;
  assert.equal((await refresh()).running, false);
  reachable = true;
  assert.equal((await refresh()).running, true);
  assert.ok(reply.unchanged && !reply.items);
  rows[0].running = false;
  assert.equal((await refresh()).running, false);
  assert.ok(reply.items);
  rows.length = 0;
  assert.equal(await refresh(), undefined);
});
test('live native sessions are aggregated from machines and outrank copied checkpoints', async () => {
  const directory = createSessionDirectory({ selfId: () => 'leader', local: () => [{ id: 'active', title: 'old checkpoint', machineId: 'mac', last: 999 }], peers: () => [{ id: 'mac', peer: { call: async method => { assert.equal(method, 'history.list'); return [{ id: 'active', native: true, title: 'project-plugin-recommendations', project: '/repo/.claude/worktrees/isolated-task', last: 10, running: true }]; } } }] });
  const { sessions } = await directory.list({ refresh: true });
  assert.equal(sessions.length, 1); assert.equal(sessions[0].title, 'project-plugin-recommendations'); assert.equal(sessions[0].machineId, 'mac');
  assert.equal(sessions[0].repository, '/repo'); assert.equal(sessions[0].workspaceLabel, 'isolated-task');
  assert.equal(directory.find('active').project, '/repo/.claude/worktrees/isolated-task');
});
test('passive history reads use cached ownership without rescanning all local transcripts', async () => {
  let scans = 0;
  const directory = createSessionDirectory({ selfId: () => 'self', local: () => { scans++; return [{ id: 'local', native: true, project: '/local' }]; }, peers: () => [{ id: 'remote', peer: { call: async () => [{ id: 'other', native: true, project: '/remote' }] } }] });
  await directory.list(); const before = scans;
  assert.equal(directory.findCached('local').project, '/local'); assert.equal(directory.findCached('other').project, '/remote');
  assert.equal(directory.findCached('missing'), undefined); assert.equal(scans, before);
});
test('name, machine, branch and recent question share case-insensitive multiword search', () => {
  const rows = [{ id: 'one', title: 'project-plugin-recommendations', machineId: 'mac', gitBranch: 'worktree-isolated-task', latestPrompt: '需要新建表吗', project: '/repo/mino_server', last: 10 }, { id: 'two', title: 'other', last: 20 }];
  for (const q of ['PROJECT-plugin', 'mac mino', 'isolated-task', '新建表']) assert.equal(searchSessions(rows, q)[0].id, 'one');
  assert.equal(searchSessions(rows)[0].id, 'two'); assert.equal(searchSessions([{ ...rows[0], running: true }, rows[1]])[0].id, 'one');
});
test('unavailable peers retain cached records without claiming they are running', async () => {
  let fail = false;
  const directory = createSessionDirectory({ selfId: () => 'self', local: () => [], peers: () => [{ id: 'mac', peer: { call: async () => { if (fail) throw Error('offline'); return [{ id: 'terminal', native: true, running: true }]; } } }] });
  await directory.list({ refresh: true }); fail = true;
  const result = await directory.list({ refresh: true });
  assert.deepEqual(result.unavailable, ['mac']); assert.equal(result.sessions[0].sourceUnavailable, true); assert.equal(result.sessions[0].running, false);
});
test('concurrent listing requests share refresh and do not recursively collect foreign checkpoints', async () => {
  let calls = 0;
  const directory = createSessionDirectory({ selfId: () => 'self', local: () => [], peers: () => [{ id: 'mac', peer: { call: async () => { calls++; await new Promise(r => setTimeout(r, 5)); return [{ id: 'foreign', machineId: 'elsewhere' }, { id: 'local', machineId: 'mac' }]; } } }] });
  const results = await Promise.all([directory.list({ refresh: true }), directory.list({ refresh: true })]);
  assert.equal(calls, 1); assert.deepEqual(results[0].sessions.map(s => s.id), ['local']);
});
test('native Claude session name, branch and working directory refresh after transcript changes', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-labels-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, JSON.stringify({ type: 'user', cwd: '/repo', gitBranch: 'main' })+'\n');
  assert.equal(transcriptLabels(file).gitBranch, 'main');
  fs.appendFileSync(file, JSON.stringify({ type: 'agent-name', agentName: 'project-plugin-recommendations' })+'\n'+JSON.stringify({ type: 'assistant', cwd: '/repo/.claude/worktrees/isolated-task', gitBranch: 'worktree-isolated-task' })+'\n');
  assert.deepEqual(transcriptLabels(file), { sessionName: 'project-plugin-recommendations', cwd: '/repo/.claude/worktrees/isolated-task', gitBranch: 'worktree-isolated-task' });
});


test('handoff follows the native worktree directory without changing recorded machine ownership', () => {
  const { liveSessionMetadata } = require('../core/session-directory');
  const meta = { machineId: 'mac', project: '/repo', engine: 'claude' };
  const item = { machineId: 'mac', project: '/repo/.claude/worktrees/task', native: true };
  assert.equal(liveSessionMetadata(meta, item).project, item.project);
  assert.equal(liveSessionMetadata(meta, { ...item, machineId: 'other' }), meta);
  assert.equal(liveSessionMetadata(meta, { ...item, sourceUnavailable: true }), meta);
});

test('legacy truncated image titles use the full native caption in the directory', () => {
  const marker = '<image name="[Image #1]" path="/private/local/file.png"></image>[Image #1]';
  const dir = createSessionDirectory({selfId:()=>'local',peers:()=>[],local:()=>[
    {id:'caption',title:marker.slice(0,40),latestPrompt:marker+' 请看这个问题'},
    {id:'image',title:marker.slice(0,40)},
    {id:'manual',title:'自己的名称',titleSource:'manual',latestPrompt:marker},
  ]});
  const rows = dir.snapshot();
  assert.equal(rows.find(r=>r.id==='caption').title,'请看这个问题');
  assert.equal(rows.find(r=>r.id==='image').title,'图片对话');
  assert.equal(rows.find(r=>r.id==='manual').title,'自己的名称');
  assert.doesNotMatch(JSON.stringify(rows),/private\/local/);
});

test('web listing can return local rows while a peer refresh is in flight', async () => {
  let finish;
  const dir = createSessionDirectory({
    selfId: () => 'local', local: () => { throw Error('synchronous scan'); },
    localList: async () => [{ id: 'local-row' }],
    peers: () => [{ id: 'remote', peer: { call: () => new Promise(resolve => { finish = resolve; }) } }],
  });
  const first = await dir.list({ cachedPeers: true });
  assert.deepEqual(first.sessions.map(row => row.id), ['local-row']);
  const refreshed = dir.list();
  finish([{ id: 'remote-row', native: true }]);
  assert.equal((await refreshed).sessions.length, 2);
  assert.equal(dir.findCached('remote-row').machineId, 'remote');
});

test('only explicit handoffs collapse into a conversation, keeping every stage and the current leaf', () => {
  const { sessionGroups } = require('../conversation-state');
  const base = { cwd: '/same', gitBranch: 'same', engine: 'claude', running: false };
  const old = { ...base, key: 'one', name: '原始问题', pinnedAt: 12, last: 200 };
  const middle = { ...base, key: 'two', previousSessionId: 'one', name: '继续', last: 100 };
  const head = { ...base, key: 'three', previousSessionId: 'two', name: '继续', running: true, last: 150 };
  const other = { ...base, key: 'four', name: '原始问题' };
  const grouped = sessionGroups([middle, other, head, old]);
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0].key, 'three');
  assert.equal(grouped[0].name, '原始问题');
  assert.equal(sessionGroups([{...head, name:'另一个问题'}, middle, old])[0].name, '原始问题');
  assert.equal(grouped[0].pinKey, 'one');
  assert.equal(grouped[0].pinnedAt, 12);
  assert.equal(grouped[0].stages.length, 3);
  assert.equal(grouped[1], other);
  assert.equal(sessionGroups([{ ...head, titleSource: 'manual' }, middle, old])[0].name, '继续');
});

test('a third panel combines controller activity with the execution machine’s transcript', async () => {
  let working = true, reachable = true, waiting = true;
  const native = { id: 'continued', machineId: 'executor', native: true, title: 'native title', project: '/project', last: 1, running: false };
  const controller = () => {
    if (!reachable) throw Error('offline');
    return [{ id: native.id, machineId: 'executor', title: 'checkpoint', last: 9, running: working, stopTarget:{jobId:'job',messageId:'turn'}, ...(waiting ? { upstreamWait: { httpStatus: 502 } } : {}) }];
  };
  for (const reverse of [false, true]) {
    working = reachable = waiting = true;
    const peers = [{ id: 'executor', peer: { call: async () => [native] } }, { id: 'controller', peer: { call: controller } }];
    const directory = createSessionDirectory({ selfId: () => 'viewer', local: () => [], peers: () => reverse ? peers.slice().reverse() : peers });
    const row = async () => {
      const { sessions } = await directory.list({ refresh: true });
      assert.equal(sessions.length, 1);
      assert.equal(sessions[0].title, native.title);
      assert.equal(sessions[0].machineId, 'executor');
      return sessions[0];
    };
    assert.equal((await row()).running, true);
    assert.deepEqual((await row()).stopTarget,{jobId:'job',messageId:'turn'});
    assert.deepEqual((await row()).upstreamWait, { httpStatus: 502 });
    waiting = false;
    assert.equal((await row()).upstreamWait, undefined);
    waiting = true;
    reachable = false;
    assert.equal((await row()).running, false);
    assert.equal((await row()).stopTarget, undefined);
    assert.equal((await row()).upstreamWait, undefined);
    reachable = true;
    assert.equal((await row()).running, true);
    working = false;
    assert.equal((await row()).running, false);
  }
});

test('a grouped row keeps the current leaf and reflects turns on earlier stages', () => {
  const { sessionGroups } = require('../conversation-state');
  const stages = [{ key: 'before', name: 'first', running: true }, { key: 'after', previousSessionId: 'before', name: 'current', running: false }];
  assert.equal(sessionGroups(stages)[0].key, 'after');
  assert.equal(sessionGroups(stages)[0].running, true);
  stages[0].running = false;
  assert.equal(sessionGroups(stages)[0].running, false);
});


test('a handoff keeps the explicit name across stages without sharing execution settings or renaming history', () => {
  const { sessionGroups } = require('../conversation-state');
  const root = {key:'root', name:'企业问答', titleSource:'manual', last:1, machineId:'dev', pinnedAt:1};
  const leaf = {key:'leaf', previousSessionId:'root', name:'继续查日志', titleSource:'auto', last:2, machineId:'mac', engine:'codex', cwd:'/new'};
  const [group] = sessionGroups([leaf,root]);
  assert.equal(group.name,root.name);
  assert.equal(group.titleSource,'manual');
  assert.equal(group.machineId,'mac');
  assert.equal(group.engine,'codex');
  assert.equal(group.cwd,'/new');
  assert.equal(group.pinnedAt,1);
  assert.equal(group.stages[0].name,'继续查日志');
  const renamed = {...leaf,titleSource:'manual',titleUpdatedAt:10};
  assert.equal(sessionGroups([root,renamed])[0].name,renamed.name);
  assert.equal(sessionGroups([{...root,titleUpdatedAt:11},renamed])[0].name,root.name);
});

test('a native transcript and a controller checkpoint contribute execution and naming independently', async () => {
  const row = {id:'continued', machineId:'linux', title:'项目讨论',titleSource:'manual',titleUpdatedAt:7,previousSessionId:'previous',project:'/old'};
  const dir = createSessionDirectory({selfId:()=>'mac',local:()=>[row],peers:()=>[{id:'linux',peer:{call:async()=>[{id:row.id,native:true,title:'automatic',titleSource:'auto',project:'/native'}]}}]});
  const [merged] = (await dir.list()).sessions;
  assert.equal(merged.title,row.title); assert.equal(merged.titleUpdatedAt,7); assert.equal(merged.project,'/native'); assert.equal(merged.previousSessionId,'previous');
});

test('empty search skips unrelated text and keeps input order intact; cache lookup tracks replacements',async()=>{
  const rows = [{id:'a',last:1,get latestPrompt(){throw Error('unexpected text scan')}},{id:'b',last:2}];
  assert.deepEqual(searchSessions(rows).map(r=>r.id),['b','a']);
  assert.equal(rows[0].id,'a');
  let source = [{id:'a',title:'first',machineId:'local',native:true}];
  const directory = createSessionDirectory({local:()=>source,peers:()=>[],selfId:()=> 'local'});
  await directory.list();
  assert.equal(directory.findCached('a').title,'first');
  source = [{id:'b',title:'new',machineId:'local',native:true}];
  await directory.list();
  assert.equal(directory.findCached('a'),undefined);
  assert.equal(directory.findCached('b').title,'new');
});
