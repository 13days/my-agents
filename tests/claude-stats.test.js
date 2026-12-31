require('./fixtures/local-pricing.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createClaudeStats } = require('../engines/claude/stats');

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-stats-'));
  t.after(() => fs.rmSync(home, {recursive:true, force:true}));
  const root = path.join(home, 'projects', 'repo');
  fs.mkdirSync(root, {recursive:true});
  const file = path.join(root,'session.jsonl');
  const stats = createClaudeStats({home, readHistory: () => [{sessionId:'session', display:'/review', timestamp:Date.now()}]});
  return {file, root, stats};
}
function row(output, model='claude-sonnet-4') {
  return JSON.stringify({type:'assistant', timestamp:new Date().toISOString(), requestId:'r', message:{
    id:'a', model, usage:{input_tokens:100, output_tokens:output, cache_read_input_tokens:20, cache_creation_input_tokens:40,
      cache_creation:{ephemeral_1h_input_tokens:10}},
    content:[{type:'tool_use', id:'tool', name:'Skill', input:{skill:'pkg:build'}}],
  }}) + '\n';
}

test('invalidating Claude file lists after a clone refreshes both depths without discarding parsed usage', t => {
  const {root,file,stats}=fixture(t);
  fs.writeFileSync(file,row(4));
  const parsed=stats.parsedFor(file);
  assert.equal(stats.transcriptFiles(1).files.length,1);
  assert.equal(stats.transcriptFiles().files.length,1);
  fs.copyFileSync(file,path.join(root,'branch.jsonl'));
  stats.invalidateTranscriptFiles();
  assert.equal(stats.transcriptFiles(1).files.length,2);
  assert.equal(stats.transcriptFiles().files.length,2);
  assert.equal(stats.parsedFor(file),parsed);
});

test('live usage sees recently written files on cold start and after edits', t => {
  const {file, stats} = fixture(t);
  fs.writeFileSync(file, row(4));
  assert.equal(stats.liveUsage().activeSessions, 1);
  const old = new Date(Date.now() - 600000);
  fs.utimesSync(file, old, old);
  assert.equal(stats.liveUsage().activeSessions, 0);
  fs.appendFileSync(file, row(7));
  assert.equal(stats.liveUsage().activeSessions, 1);
  fs.unlinkSync(file);
  assert.equal(stats.liveUsage().activeSessions, 0);
});

test('Claude reports share streaming deduplication, nested tool counts and cost estimates', t => {
  const {root, file, stats} = fixture(t);
  fs.writeFileSync(file, row(4) + row(10));
  fs.mkdirSync(path.join(root,'subagents'));
  fs.writeFileSync(path.join(root,'subagents','copy.jsonl'), row(10));
  const report = stats.readStats();
  assert.equal(report.totalSessions, 1);
  assert.equal(report.totalMessages, 1);
  assert.equal(report.totals.totalTokens, 170);
  assert.equal(report.totals.cost, (100*3 + 10*15 + 20*0.3 + 30*3.75 + 10*6)/1e6);
  assert.deepEqual(report.usage.skills, { build:1 });
  assert.deepEqual(report.usage.commands, { review:1 });
  assert.equal(stats.wrappedStats(0).tokens, 170);
  assert.equal(stats.liveUsage().tokens, 170);
  assert.equal(stats.transcriptFiles(1).files.length, 1);
  assert.equal(stats.transcriptFiles().files.length, 2);
});

test('independent caches tolerate partial writes and leave unknown costs marked', t => {
  const a = fixture(t), b = fixture(t);
  fs.writeFileSync(a.file, row(20, 'unpriced') + '{"type":"assistant"');
  assert.equal(a.stats.readStats().totals.costKnown, false);
  assert.equal(a.stats.wrappedStats(0).costKnown, false);
  assert.equal(b.stats.readStats().totals.totalTokens, 0);
  fs.writeFileSync(a.file, row(1));
  assert.equal(a.stats.readStats().totals.totalTokens, 161);
});

test('machine daily costs apply gateway aliases and request bands before grouping', t=>{
  const {file,stats}=fixture(t);
  const line=(id,n,model)=>JSON.stringify({type:'assistant',timestamp:'2026-12-24T02:00:00Z',requestId:id,message:{
    id,model,usage:{input_tokens:n,cache_read_input_tokens:100,output_tokens:50}}})+'\n';
  fs.writeFileSync(file,line('a',200000,'sample-long[1m]')+line('b',200000,'sample-long[1m]')+
    line('c',100,'group/auto-gemini-4-neon')+line('d',100,'sample-fast[1m]'));
  const report=stats.readStats();
  const usd=(2*(200000*2+100*.1+50*10)+100*3+100*.15+50*15+100*.3+100*.006+50*1.2)/1e6;
  assert.equal(report.totals.costKnown,true);
  assert.ok(Math.abs(report.totals.cost-usd)<1e-10);
});
