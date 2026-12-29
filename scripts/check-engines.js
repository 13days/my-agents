// Optional integration check. Run trusted, installed CLIs against a loopback
// responder with a disposable home. No model credentials or user prompts.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createLocalHost } = require('../hosts/local');
const { createClaudeEngine } = require('../engines/claude');
const { createCodexEngine } = require('../engines/codex');
const { createDeepseekEngine } = require('../engines/deepseek');
const { RELAY_TOKEN_ENV } = require('../engines/codex/proxy');

const engines = {
  claude: env => createClaudeEngine({env, routedConfigDir:env.CLAUDE_DIR, transcripts:{path:()=>null, messages:()=>[]}}),
  codex: env => createCodexEngine({env, sessions:{provider:()=>'panel'}}),
  deepseek: (env, dir) => createDeepseekEngine({env, dir}),
};
const model = 'claude-sonnet-4-5';
function reply(res, responses, text, invokeSkill = false, progress = '') {
  res.writeHead(200, {'content-type':'text/event-stream'});
  const send = (type, data = {}) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({type, ...data}) + '\n\n');
  const usage = {input_tokens:10, output_tokens:2};
  if (responses) {
    const response = {id:'resp_'+randomUUID(), object:'response', model:'gpt-5', status:'in_progress', output:[]};
    const item = {id:'msg_'+randomUUID(), type:'message', role:'assistant', status:'completed', content:[{type:'output_text', text, annotations:[]}]};
    send('response.created',{response});
    send('response.output_item.added',{output_index:0, item:{...item,status:'in_progress',content:[]}});
    send('response.output_text.delta',{output_index:0, item_id:item.id, content_index:0, delta:text});
    send('response.output_item.done',{output_index:0,item});
    send('response.completed',{response:{...response,status:'completed',output:[item],usage:{...usage,total_tokens:12}}});
  } else {
    send('message_start',{message:{id:'msg_'+randomUUID(),type:'message',role:'assistant',model,content:[],stop_reason:null,usage}});
    if (!invokeSkill || progress) {
      send('content_block_start',{index:0,content_block:{type:'text',text:''}});
      send('content_block_delta',{index:0,delta:{type:'text_delta',text:progress || text}});
      send('content_block_stop',{index:0});
    }
    if (invokeSkill) {
      const index = progress ? 1 : 0;
      send('content_block_start',{index,content_block:{type:'tool_use',id:'toolu_'+randomUUID(),name:'Skill',input:{}}});
      send('content_block_delta',{index,delta:{type:'input_json_delta',partial_json:JSON.stringify({skill:'profile-check'})}});
      send('content_block_stop',{index});
    }
    send('message_delta',{delta:{stop_reason:invokeSkill?'tool_use':'end_turn',stop_sequence:null},usage});
    send('message_stop');
  }
  res.end();
}

async function check(name) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ma-engine-')));
  let turn = 0, received = false, history = false;
  const progressOnWire = [];
  const server = http.createServer((req,res) => {
    const endpoint = req.url.split('?')[0];
    if (req.method !== 'POST' || !/\/(messages|responses)$/.test(endpoint)) return res.writeHead(404).end();
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 4 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      if (!body.includes('check-turn-' + turn)) return res.writeHead(400).end();
      if (name === 'claude') {
        const system = JSON.stringify(JSON.parse(body).system || '');
        progressOnWire.push(/第一组工具|简短的进度消息/.test(system));
      }
      const invokeSkill = name === 'claude' && !received;
      received = true;
      history = body.includes('sample-reply-1');
      reply(res, endpoint.endsWith('/responses'), 'sample-reply-' + turn, invokeSkill,
        invokeSkill && turn === 2 ? 'sample-progress' : '');
    });
  });
  try {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const env = {
      PATH:process.env.PATH, HOME:dir, TMPDIR:dir, CODEX_HOME:path.join(dir,'.codex'),
      CLAUDE_CONFIG_DIR:path.join(dir,'.claude'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',
      DISABLE_AUTOUPDATER:'1', DISABLE_TELEMETRY:'1', NO_PROXY:'127.0.0.1,localhost',
    };
    // Resolve the installed version before switching HOME. Some launchers
    // use HOME to choose among multiple installations.
    const installed = engines[name](process.env, dir).detect();
    if (!installed) throw Error('CLI unavailable');
    env[{claude:'CLAUDE_CLI', codex:'CODEX_CLI', deepseek:'DSH_CLI'}[name]] = installed.path;
    fs.mkdirSync(env.CODEX_HOME);
    if (name === 'claude') {
      // Keep the skill outside the project and the service's login directory.
      env.CLAUDE_DIR = path.join(dir, 'native');
      env.CLAUDE_CONFIG_DIR = path.join(dir, 'login');
      const skill = path.join(env.CLAUDE_DIR, 'skills', 'profile-check');
      fs.mkdirSync(skill, {recursive:true});
      fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: profile-check\ndescription: Loopback check\n---\nReply OK.\n');
    }
    const engine = engines[name](env, dir);
    const cli = engine.detect();
    if (!cli) throw Error('CLI unavailable');
    const version = execFileSync(cli.path,['--version'],{cwd:dir,env,timeout:10000,encoding:'utf8',stdio:['ignore','pipe','pipe']}).match(/\d+\.\d+\.\d+(?:-[\w.-]+)?/)?.[0];
    assert.ok(version, 'missing CLI version');
    const routeEnv = name === 'codex'
      ? { MY_AGENTS_CODEX_BASE:base, [RELAY_TOKEN_ENV]:'fixture', NO_PROXY:env.NO_PROXY }
      : { ANTHROPIC_BASE_URL:base, ANTHROPIC_AUTH_TOKEN:'fixture', ANTHROPIC_MODEL:model, NO_PROXY:env.NO_PROXY };
    let sessionId = name === 'codex' ? undefined : randomUUID();
    for (turn = 1; turn <= 2; turn++) {
      received = history = false;
      progressOnWire.length = 0;
      let finish, timer;
      const idle = new Promise(resolve => { finish = resolve; });
      const events = [];
      const session = await engine.open({
        host:createLocalHost(),cwd:dir,sessionId,resume:turn===2,routeEnv,model:name==='codex'?'gpt-5':model,
        // An older client may still request progress when resuming.
        ...(name === 'claude' && turn === 2 && {progressUpdates:true}),
        emit:(event,data)=>events.push({event,data}), onIdle:finish, onClosed:finish,
      });
      try {
        session.submit('turn-'+turn,{prompt:'check-turn-'+turn},false,()=>{});
        const [id] = await Promise.race([
          Promise.all([session.ready,idle]),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('turn timed out')),30000);}),
        ]);
        if (sessionId) assert.equal(id,sessionId);
        sessionId = id;
        assert.ok(id && received, 'missing session or loopback request');
        if (turn === 2) assert.ok(history, 'resumed request omitted the first answer');
        if (name === 'claude') {
          console.log('Claude turn',turn,'progress instruction present per request:',progressOnWire);
          assert.ok(progressOnWire.length && !progressOnWire.some(Boolean),
            'panel added progress instructions to a native model request');
          assert.ok(events.some(e => e.event === 'tool_result' && !e.data.isError && String(e.data.output).includes('profile-check')),
            'CLI could not invoke the native profile skill');
        }
        assert.equal(events.filter(e=>e.event==='done' && !e.data.isError && !e.data.interrupted).length,1);
        assert.ok(!events.some(e=>e.event==='error'));
        const visible = events.filter(e=>e.event==='text').map(e=>e.data.text).join('');
        if (name === 'claude' && turn === 2) {
          const firstTool = events.findIndex(e=>e.event==='tool');
          const result = events.findIndex(e=>e.event==='tool_result');
          assert.ok(firstTool > 0 && result > firstTool);
          assert.equal(events.slice(0,firstTool).filter(e=>e.event==='text').map(e=>e.data.text).join(''),'sample-progress');
          assert.equal(events.slice(result+1).filter(e=>e.event==='text').map(e=>e.data.text).join(''),'sample-reply-2');
          assert.equal(visible,'sample-progresssample-reply-2');
        } else assert.equal(visible,'sample-reply-'+turn);
      } finally {
        clearTimeout(timer);
        session.close();
      }
    }
    console.log(name,version,'start, stream, resume with history OK');
  } finally {
    server.close();
    server.closeAllConnections();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
}

module.exports = { engines, model, reply };

if (require.main === module) (async () => {
  const names = process.argv.slice(2);
  for (const name of names.length ? names : Object.keys(engines)) {
    if (!Object.hasOwn(engines,name)) throw Error('Expected claude, codex or deepseek');
    try { await check(name); }
    catch (error) {
      // CLI stderr and assertion values may contain local configuration.
      console.error(name, 'failed', error.code || error.name, error.stack?.split('\n').find(line=>line.includes('at check ('))?.match(/check-engines.js:\d+/)?.[0] || '');
      process.exitCode = 1;
    }
  }
})();
