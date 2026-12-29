const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), vm = require('node:vm');

test('history pages preserve all long text, cover every message, and reuse unchanged transcripts', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-history-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'session.jsonl'), rows = [];
  for (let i = 0; i < 100; i++) {
    rows.push({ type: 'user', message: { content: 'question-' + i } });
    rows.push({ type: 'assistant', message: { content: [{ type: 'text', text: i === 85 ? '长回复'.repeat(20000) : 'answer-' + i }] } });
  }
  rows.splice(42, 0, { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } });
  for (const [id, model] of [['a','model-a'],['b','model-b'],['unknown','<synthetic>']]) {
    rows[rows.length - 1].message.content.push({type:'tool_use', id, name:'Read', input:{}});
    rows[rows.length - 1].message.model = model;
    rows.push({type:'assistant',message:{content:[]}});
  }
  fs.writeFileSync(file, rows.map(JSON.stringify).join('\n') + '\n');
  let reads = 0;
  const offsets = [];
  const source = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const { forEachLine,updateJsonLines } = require('../core/incremental-jsonl');
  const context = vm.createContext({ ChatTasks:require('../conversation-state').replyTasks, ...require('../core/claude-monitors'), ...require('../message-timing'), ...require('../core/tool-model'), ...require('../engines/claude/result'), ...require('../engines/claude/turn-usage'), updateJsonLines: (...args) => { reads++; offsets.push(args[1]?.offset || 0); return updateJsonLines(...args); }, forEachLine: (...args) => { reads++; return forEachLine(...args); }, codexSessions: { list: () => [], pathFor: () => '', messages: () => null }, isCodexPath: () => false, isCodexSession: () => false, fs, path,
    priceRevision: require('../core/model-pricing').priceRevision,
    retainHistory: require('../core/incremental-jsonl').retainHistory,
    readHistory: () => [], transcriptPathFor: () => file, transcriptHead: () => ({ cwd: dir }),
    transcriptUserText: text => text, claudeRelayMessage: require('../core/claude-relay-message').claudeRelayMessage, CLAUDE_DIR: dir,
  });
  vm.runInContext(source.slice(source.indexOf('const sessionMessageCache ='), source.indexOf('function listSessions()')), context);
  assert.equal(typeof context.skipHistoryBlob,'function');
  const head = row => Buffer.from(JSON.stringify(row)).subarray(0,256);
  const blob = {type:'api-request-blob',data:'x'.repeat(1000)};
  assert.ok(context.skipHistoryBlob(head(blob)));
  assert.ok(!context.skipHistoryBlob(head({type:'user',message:blob})));
  assert.ok(!context.skipHistoryBlob(head({type:'api-request',data:blob})));
  assert.ok(!context.skipHistoryBlob(head({type:'attachment',attachment:blob})));
  assert.equal(context.sessionMessages('session-id', {limit:0}).messages[41].text, 'answer-20');
  const latest = context.sessionMessages('session-id');
  assert.equal(latest.messages.length, 80);
  assert.equal(latest.historyBefore, 120);
  assert.equal(latest.messages.find(m => m.text.startsWith('长回复')).text.length, 60000);
  const middle = context.sessionMessages('session-id', { before: latest.historyBefore });
  const first = context.sessionMessages('session-id', { before: middle.historyBefore });
  const complete = [...first.messages, ...middle.messages, ...latest.messages];
  assert.equal(complete.length, 200);
  assert.equal(first.truncated, false);
  assert.equal(complete[0].text, 'question-0');
  assert.equal(complete.at(-1).text, 'answer-99');
  assert.deepEqual(Array.from(complete.at(-1).tools, t=>[t.id,t.model,t.modelSource]), [['a','model-a','response'],['b','model-b','response'],['unknown',undefined,undefined]]);
  const page = context.sessionHistoryPage('session-id', {before:1,limit:1});
  assert.deepEqual(Array.from(page.messages, m=>m.text), ['question-0']);
  assert.equal(context.sessionHistoryPage('session-id',{since:page.revision}).unchanged,true);
  const stat=fs.statSync(file);
  assert.ok(context.sessionHistoryPage('session-id',{since:stat.mtimeMs+':'+stat.size}).messages,
    'A pre-pricing revision must reload estimates even when the transcript did not change');
  const compact = context.sessionHistoryPage('session-id', {inputsOnly:true, limit:80});
  assert.equal(compact.historyBefore,120);
  assert.equal(compact.messages.length,80);
  assert.equal(compact.messages[0].text,'question-60');
  assert.ok(!JSON.stringify(compact).includes('长回复'));
  assert.equal(reads, 1);
  fs.appendFileSync(file, JSON.stringify({ type: 'user', message: { content: 'new question' } }) + '\n');
  assert.equal(context.sessionMessages('session-id').messages.at(-1).text, 'new question');
  assert.equal(reads, 2);
  assert.deepEqual(offsets,[0,stat.size], 'append should resume at the last byte');
  const add = obj => fs.appendFileSync(file, JSON.stringify(obj)+'\n');
  const turn = {type:'assistant',message:{id:'c',model:'sample',usage:{input_tokens:12,output_tokens:1},content:[{type:'text',text:'first'}]}};
  add(turn);
  const read = () => context.sessionMessages('session-id',{limit:1}).messages[0];
  assert.equal(read().claudeUsage.output,1);
  turn.message.content = [{type:'text',text:'last'}];
  turn.message.usage.output_tokens = 8;
  add(turn);
  assert.equal(read().claudeUsage.output,8);
  assert.equal(read().text,'first\n\nlast');
  fs.writeFileSync(file, JSON.stringify({type:'user',message:{content:'fresh'}}));
  assert.equal(read().text,'fresh');
  fs.writeFileSync(file, JSON.stringify({type:'user', message:{content:'replaced with a longer prompt'}})+'\n');
  assert.equal(read().text,'replaced with a longer prompt');
  fs.writeFileSync(file, JSON.stringify({type:'user', message:{content:'replacement ending with a newline'}})+'\n');
  assert.equal(read().text,'replacement ending with a newline');
  const initial = read();
  fs.appendFileSync(file,JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'after'}]}})+'\n');
  assert.equal(read().text,'after');
  assert.equal(initial.text,'replacement ending with a newline');
});

test('remote history pages and conditional reads execute on the transcript owner',async t=>{
 const {serveNode}=require('../node/agent'), handlers=new Map(), requests=[];
 const peer={handle:(name,fn)=>handlers.set(name,fn),on:()=>{},onClose:()=>{}};
 serveNode({peer,host:{platform:'test',homeDir:()=>'/tmp'},engines:[],id:'remote',history:{list:()=>[],messages:(id,options)=>{requests.push({id,...options});return {revision:'owner'};}}});
 assert.equal((await handlers.get('history.messages')({id:'a',before:1,limit:1,since:'rev'})).revision,'owner');
 assert.deepEqual(requests,[{id:'a',before:1,limit:1,since:'rev'}]);
});
