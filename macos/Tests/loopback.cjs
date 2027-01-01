// Interrupt a live stream after the first chunk. Only a GET receipt and a
// cursor-bound GET can recover it. No panel, account, or model is used.
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

async function run() {
  const writes = [];
  const renames = [];
  let shortcutSteers = 0;
  let earlier = 0, refreshed = 0;
  let visits = 0;
  let replyVisits = 0;
  let activityStep = 0, backgroundWrites=0;
  let imageReads = 0, staleList = false, warmList = false;
  const warmReads = [];
  const followups = new Map();
  const controls = [];
  let gap, gapMessage, gapReads=0, gapWrites=0;
  let forks = 0, sideSends = 0, branchReads = 0;
  const timestamp='2026-01-02T03:04:05.100Z', text='过程\n\n结论';
  let receipts = 0, reads = 0;
  const meta = { machineId:'local', sessionId:'sample-session', jobId:'sample-job' };
  const server = http.createServer(async (req,res) => {
    const url = new URL(req.url,'http://localhost');
    const json = data => res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(data));
    if (url.pathname === '/api/chat/keys-left/input') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      assert.equal(body.mode,'steer');
      assert.equal(body.prompt,'add');
      assert.equal(++shortcutSteers,1);
      return json({ok:true,messageId:body.messageId,jobId:body.jobId});
    }
    if (url.pathname.startsWith('/api/sessions/keys-')) {
      const id = url.pathname.split('/')[3];
      if (req.method === 'PATCH') {
        let body = '';
        for await (const chunk of req) body += chunk;
        renames.push([id,JSON.parse(body).title]);
        return json({ok:true,title:JSON.parse(body).title,titleUpdatedAt:400});
      }
      assert.equal(req.method,'GET');
      return json({id,historyBefore:0,messages:[{role:'assistant',text:'Reply'}]});
    }
    if (url.pathname.startsWith('/api/chat/composer-') && req.method === 'POST') {
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw);
      assert.equal(body.jobId,'running');
      assert.equal(body.prompt,'add');
      assert.equal(body.mode,url.pathname.endsWith('claude/input') ? 'insert' : 'steer');
      return json({ok:true,messageId:body.messageId});
    }
    if (url.pathname.startsWith('/api/chat/action/')) {
      let raw = '';
      for await (const part of req) raw += part;
      const body = JSON.parse(raw)
      assert.equal(body.jobId,'job');
      const method = url.pathname.split('/').pop()
      if (method === 'steer-queued') {
        assert.deepEqual(Object.keys(body).sort(),['activeMessageId','jobId','messageId'])
        assert.equal(body.activeMessageId,'active')
        assert.equal(body.messageId,'pending')
        controls.push('promote')
        return json({ok:true,...body})
      }
      if (method === 'stop') {
        assert.equal(body.messageId,'active')
        controls.push('stop')
        return json({stopped:true})
      }
      assert.equal(method,'input')
      if (body.prompt === 'reject') {
        controls.push('reject')
        return res.writeHead(409,{'Content-Type':'application/json'}).end(JSON.stringify({delivery:'not_sent',error:'closed'}))
      }
      if (body.prompt === 'lost') {
        controls.push('lost')
        followups.set('lost',body.messageId)
        return res.destroy()
      }
      assert.equal(body.mode,'steer')
      assert.equal(body.prompt,'now')
      controls.push('steer')
      return json({ok:true,messageId:body.messageId})
    }
    if (url.pathname === '/api/chat/receipt' && url.searchParams.get('sessionId') === 'action') {
      assert.equal(url.searchParams.get('messageId'),followups.get('lost'))
      controls.push('verify')
      return json({sessionId:'action',jobId:'job',messageId:followups.get('lost'),delivery:'accepted'})
    }
    if (/^\/api\/chat\/stream-(claude|codex)\/input$/.test(url.pathname)) {
      const engine = url.pathname.split('/')[3].slice(7);
      let raw = '';
      for await (const part of req) raw += part;
      const input = JSON.parse(raw);
      assert.equal(req.method,'POST');
      assert.equal(input.jobId,'job');
      assert.equal(input.prompt,'follow');
      assert.equal(input.mode,engine === 'claude' ? 'insert':'queue');
      assert.equal(followups.has(engine),false);
      followups.set(engine,input.messageId);
      return json({ok:true,messageId:input.messageId});
    }
    if (url.pathname.startsWith('/api/next-')) return json({id:followups.get(url.pathname.slice(10))});
    if (url.pathname === '/api/test-warm') {
      warmList = true;
      return json({});
    }
    if (url.pathname === '/api/chat/status') {
      assert.equal(url.searchParams.get('cluster'),'1');
      const running = ++activityStep < 4 ? ['watch'] : [];
      return json({running,sources:[{id:'executor',running,...(activityStep===2 && {backgroundOnly:['watch']})}]});
    }
    if (activityStep && url.pathname === '/api/sessions') {
      const foreground = activityStep === 1 || activityStep === 3;
      return json({items:[{key:'watch',machineId:'executor',running:activityStep<4,
        ...(foreground && {stopTarget:{jobId:'current',messageId:'input-'+activityStep}})}]});
    }
    if (url.pathname === '/api/sessions' && warmList) {
      warmList = false;
      return json({items:['first','next','extra','remote'].map((key,i)=>({
        key,name:key,running:true,pinnedAt:10-i,machineId:key==='remote'?'other':'local'
      }))});
    }
    if (/^\/api\/sessions\/(first|next|extra|remote)\/messages$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3];
      assert.equal(req.method,'GET');
      if (url.searchParams.has('since')) return json({unchanged:true});
      warmReads.push(id);
      return setTimeout(()=>json({id,historyBefore:0,revision:'v1',messages:[{role:'user',text:id}]}),200);
    }
    if (url.pathname === '/api/sessions/quick' && req.method === 'PATCH') {
      let body = '';
      for await (const chunk of req) body += chunk;
      assert.equal(JSON.parse(body).title,'新标题');
      staleList = true;
      return json({ok:true,title:'新标题',titleSource:'manual',titleUpdatedAt:200});
    }
    if (url.pathname === '/api/sessions' && staleList) {
      staleList = false;
      return json({items:[{key:'quick',name:'旧标题',titleUpdatedAt:100,pinnedAt:9,running:true}]});
    }
    if (url.pathname === '/api/sessions/quick/messages') {
      if (url.searchParams.has('since')) {
        assert.equal(url.searchParams.get('since'),'first');
        return setTimeout(()=>json({id:'quick',historyBefore:0,revision:'next',messages:[{role:'user',text:'changed'}]}),250);
      }
      return json({id:'quick',historyBefore:0,revision:'first',messages:[{role:'user',text:'cached'}]});
    }
    if (url.pathname === '/api/sessions/illustrated/messages') {
      assert.equal(req.method,'GET');
      assert.equal(url.searchParams.get('view'),'chat-detail');
      assert.equal(url.searchParams.get('before'),'1');
      assert.equal(url.searchParams.get('limit'),'1');
      imageReads++;
      return json({id:'illustrated',historyBefore:0,revision:'img',messages:[{role:'user',text:'[Image #1]\n说明',
        detailRef:{key:'asset',before:1},images:[{mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}]}]});
    }
    const send = (event, data, seq) => {
      if (seq) res.write('id: sample-job:' + seq + '\n');
      res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
    };
    if (url.pathname === '/api/chat/gap/input') {
      let raw = ''; for await (const part of req) raw+=part;
      const body=JSON.parse(raw);
      assert.equal(body.mode,'queue');
      assert.equal(++gapWrites,1);
      gapMessage=body.messageId;
      gap();
      return json({messageId:gapMessage});
    }
    if (url.pathname === '/api/chat/receipt' && url.searchParams.get('sessionId')==='gap') {
      assert.equal(url.searchParams.get('messageId'),gapMessage);
      return json({...meta,sessionId:'gap',delivery:'accepted',messageId:gapMessage});
    }
    if (url.pathname === '/api/chat/gap/events') {
      assert.equal(++gapReads,1);
      assert.equal(url.searchParams.get('after'),'sample-job:3');
      res.writeHead(200,{'content-type':'text/event-stream'});
      send('meta',{...meta,sessionId:'gap'});
      send('turn',{messageId:gapMessage},4);
      send('text',{messageId:gapMessage,text:'resumed'},5);
      send('done',{messageId:gapMessage},6);
      return res.end();
    }
    if (url.pathname === '/api/sessions/gap/messages') return json({id:'gap',historyBefore:0,messages:[]});
    if (req.method === 'GET' && /^\/api\/sessions\/(source-01|branch-0\d)\/messages$/.test(url.pathname)) {
      if (url.pathname.includes('branch-01') && branchReads++ === 0) {
        return json({id:'branch-01',engine:'claude',historyBefore:0,messageCount:0,messages:[]});
      }
      return json({id:url.pathname.split('/')[3],engine:'claude',historyBefore:80,messageCount:82,
        messages:[{role:'user',text:'test'},{role:'assistant',timestamp,text}]});
    }
    if (url.pathname === '/api/sessions/source-01/fork') {
      assert.equal(req.method,'POST');
      let body = '';
      for await (const b of req) body += b;
      const f=JSON.parse(body);
      assert.deepEqual(Object.keys(f).sort(),['forkAt','title']);
      assert.deepEqual(f.forkAt,{index:81,timestamp,digest:require('node:crypto').createHash('sha256').update(text).digest('hex')});
      const n=++forks;
      await new Promise(resolve=>setTimeout(resolve,50));
      return json({native:true,forked:true,...(n===3?{}:{started:false}),sourceId:'source-01',engine:'claude',
        sessionId:'branch-0'+n,cwd:'/test',machineId:'local',title:f.title});
    }
    if (req.method === 'POST') {
      assert.equal(url.pathname, '/api/chat');
      let body = '';
      for await (const b of req) body += b;
      const {messageId,sessionId,prompt} = JSON.parse(body);
      if (sessionId === 'watch-only') {
        const data=JSON.parse(body);
        assert.equal(++backgroundWrites,1);
        assert.equal(data.joinRunning,true);
        assert.equal(data.jobId,meta.jobId);
        assert.equal(data.machineId,'executor');
        assert.equal(data.mode,'insert');
        assert.equal(data.prompt,'another question');
        for(const field of ['model','accountId','effort','activeMessageId']) assert.equal(data[field],undefined);
        res.writeHead(200,{'content-type':'text/event-stream'});
        send('meta',{...meta,sessionId,machineId:'executor'});
        send('text',{messageId,text:'received'},1);
        send('done',{messageId},2);
        return res.end();
      }
      if (prompt === 'startup rejected') {
        assert.ok(!followups.has('startup rejected'));
        followups.set('startup rejected',messageId);
        return res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({delivery:'unknown'}));
      }
      if (prompt === 'test gap') {
        res.writeHead(200,{'content-type':'text/event-stream'});
        send('meta',{...meta,sessionId:'gap'});
        send('text',{messageId,text:'initial'},1);
        gap=()=>{
          send('input',{id:gapMessage,activeMessageId:messageId},2);
          send('done',{messageId},3);
          res.end();
        };
        return;
      }
      if (sessionId) {
        assert.equal(sessionId,'branch-02');
        assert.equal(prompt,'只发给旁支');
        sideSends++;
        res.writeHead(200,{'content-type':'text/event-stream'});
        send('meta',{...meta,sessionId});
        send('done',{messageId,result:'完成'},1);
        return res.end();
      }
      writes.push(messageId);
      res.writeHead(200,{'content-type':'text/event-stream'});
      send('meta',meta);
      send('text',{messageId,text:'part one'},1);
      return res.end();
    }
    assert.equal(req.method,'GET');
    switch (url.pathname) {
    case '/api/sessions/export/messages':
    case '/api/sessions/changing/messages': {
      const id=url.pathname.split('/')[3];
      assert.equal(url.searchParams.get('view'),'chat');
      if (url.searchParams.has('before')) {
        assert.equal(url.searchParams.get('before'),'1');
        return json({id,historyBefore:0,revision:id==='changing'?'new':'v',messages:[
          {role:'user',text:'first',images:[{deferred:true}]}]});
      }
      return json({id,historyBefore:1,revision:'v',messages:[{role:'assistant',text:'work\n\nresult',
        claudeMessages:[{start:0,toolsBefore:0},{start:6,toolsBefore:1}],tools:[{name:'Read',output:'hidden'}]}]});
    }
    case '/api/sessions/find/messages':
      assert.equal(url.searchParams.get('view'),'chat');
      assert.equal(url.searchParams.get('before'),'2');
      return json({id:'find',historyBefore:0,messages:[{role:'user',text:'build 成功'},{role:'assistant',text:'旧 build 已成功'}]});
    case '/api/sessions/earlier-question/messages': {
      if (url.searchParams.get('view') === 'inputs') return json({historyBefore:0,inputs:[{index:1,text:''}]});
      const before = url.searchParams.get('before');
      const messages = Array.from({length:6},(_,i)=>({role:'assistant',text:'step '+i+'\n'+'more\n'.repeat(9)}));
      if (before) {
        assert.equal(url.searchParams.get('limit'),'14');
        messages.unshift({role:'assistant',text:'previous reply'}, {role:'user',text:'',
          images:[{mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='}]});
      }
      return json({id:'earlier-question',historyBefore:before ? 0 : 2,revision:'multi',messages});
    }
    case '/api/sessions/short-reply/messages':
      return json({id:'short-reply',historyBefore:0,revision:'short',messages:[
        {role:'user',text:'a long question\n'.repeat(42)}, {role:'assistant',text:'short answer'}]});
    case '/api/sessions/completed/messages': {
      if (url.searchParams.get('view') === 'inputs') return json({historyBefore:0,inputs:[]});
      const n = ++replyVisits;
      const messages = [{role:'user',text:'earlier'}, {role:'assistant',text:'previous answer'}];
      if (n > 1) messages.push({role:'user',text:'new question'}, {role:'assistant',text:'new line\n'.repeat(78)});
      return setTimeout(()=>json({id:'completed',historyBefore:0,revision:'answer-'+messages.length,messages}),50);
    }
    case '/api/sessions/reader-two/messages':
    case '/api/sessions/reader/messages': {
      if (url.searchParams.get('view') === 'inputs') return json({historyBefore:0,inputs:[]});
      const id = url.pathname.split('/')[3];
      const end = Number(url.searchParams.get('before')) || (id==='reader-two' || ++visits > 1 ? 106 : 86);
      const n = Number(url.searchParams.get('limit'));
      assert.ok(n <= 24,'Restoring a position should not fetch all intervening messages');
      return json({id,historyBefore:end-n,revision:'rev-'+end,messageCount:106,messages:Array.from({length:n},(_,i)=>{
        const pos = i+end-n;
        return {role:pos%2?'assistant':'user',text:('entry '+pos+'\n').repeat(pos===83 ? 58 : 18),timestamp};
      })});
    }
    case '/api/chat/observe/events':
      assert.equal(url.searchParams.get('jobId'),meta.jobId);
      assert.equal(url.searchParams.get('machineId'),'local');
      res.writeHead(200,{'content-type':'text/event-stream'});
      send('meta',{...meta,sessionId:'observe'});
      send('reasoning',{messageId:'other',id:'stale',text:'旧任务'},1);
      send('reasoning',{messageId:'watch',id:'s1',text:'第一步'},2);
      send('tool',{messageId:'watch',id:'tool',partial:true},3);
      send('tool',{messageId:'watch',id:'tool'},4);
      send('reasoning',{messageId:'watch',id:'s2',text:'第二'},5);
      send('replay_end',{});
      send('reasoning',{messageId:'watch',id:'s2',text:'第二步'},6);
      send('text',{messageId:'watch',text:'继续'},7);
      send('text',{messageId:'other',text:'过期消息'},8);
      send('text',{messageId:'watch',text:'检查。'},9);
      send('permission',{messageId:'watch',id:'ignored'},10);
      send('done',{messageId:'watch'},11);
      return res.end();
    case '/api/sessions/auto-history/messages':
      if (url.searchParams.get('view') === 'inputs') return json({historyBefore:0,inputs:[]});
      if (!url.searchParams.has('before')) {
        refreshed++;
        assert.equal(url.searchParams.get('limit'),'18');
        return json({id:'auto-history',historyBefore:0,messages:Array.from({length:18},(_,i)=>({
          role:i%2?'assistant':'user',text:'updated '+i
        }))});
      }
      assert.equal(url.searchParams.get('before'),'12');
      assert.equal(url.searchParams.get('limit'),'12');
      earlier++;
      return setTimeout(()=>json({id:'auto-history',historyBefore:0,messages:Array.from({length:12},(_,i)=>({
        role:i%2?'assistant':'user',text:'earlier '+i
      }))}),120);
    case '/api/sessions/watch-only/messages': return json({id:'watch-only',messages:[],historyBefore:0});
    case '/api/sessions/sample-session/messages': return json({id:'sample-session',messages:[],historyBefore:0});
    case '/api/sessions/repeated-cursor/messages':
      return json({historyBefore:20,inputs:[]});
    case '/api/sessions/outline/messages':
      if (url.searchParams.get('view') === 'inputs') {
        const before = url.searchParams.get('before');
        assert.equal(url.searchParams.get('limit'),'160');
        if (!before) return json({historyBefore:160,inputs:[{index:160,text:''},{index:164,text:'继续'}]});
        assert.equal(before,'160');
        return json({historyBefore:0,inputs:[{index:0,text:'开始'},{index:2,text:'继续'}]});
      }
      assert.equal(url.searchParams.get('view'),'chat');
      assert.equal(url.searchParams.get('before'),'12');
      assert.equal(url.searchParams.get('replyProxies'),'1');
      return json({id:'outline',historyBefore:0,messages:[{role:'user',text:'开始'},
        {role:'assistant',text:'回复',proxyName:'Demo Two',claudeUsage:{model:'sample',reported:true}},{role:'user',text:'继续'}]});
    case '/api/health': return json({ready:true});
    case '/api/chat/receipt':
      if (url.searchParams.get('messageId') === followups.get('startup rejected')) {
        return json({messageId:followups.get('startup rejected'),delivery:'not_sent',machineId:url.searchParams.get('machineId'),jobId:'failed-job'});
      }
      assert.equal(url.searchParams.get('messageId'),writes[0]);
      receipts++;
      return json({...meta,delivery:'accepted',messageId:writes[0]});
    case '/api/chat/sample-session/events':
      assert.equal(url.searchParams.get('after'),'sample-job:1');
      assert.equal(url.searchParams.get('machineId'),'local');
      assert.equal(url.searchParams.get('jobId'),meta.jobId);
      reads++;
      res.writeHead(200,{'content-type':'text/event-stream'});
      send('meta',meta);
      send('text',{messageId:writes[0],text:' plus two'},2);
      send('done',{messageId:writes[0],timestamp:'2026-01-02T03:04:05.123Z',
        claudeUsage:{model:'sample',reported:true,input:80,cached:60,output:10,estimateUsd:1.234}},3);
      return res.end();
    default: return json({});
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    if (process.argv.includes('--shortcuts')) {
      const child = spawn('.build/window-checks',[String(server.address().port),'--shortcuts'],{stdio:'inherit',timeout:20000});
      const [status] = await once(child,'exit');
      assert.equal(status,0);
      assert.deepEqual(renames,[['keys-right','新的标题']]);
      assert.equal(shortcutSteers,1);
      assert.equal(writes.length,0);
      return;
    }
    if (process.argv.includes('--window')) {
      const child = spawn('.build/window-checks',[String(server.address().port)],{stdio:'inherit',timeout:40000});
      const [status] = await once(child,'exit');
      assert.equal(status,0);
      assert.equal(earlier,1);
      assert.equal(refreshed,1);
      assert.equal(imageReads,1);
      assert.equal(backgroundWrites,1);
      return;
    }
    const child = spawn('.build/client-checks',[String(server.address().port)],{stdio:'inherit',timeout:20000});
    const [status] = await once(child,'exit');
    assert.equal(status,0);
    assert.equal(writes.length,1);
    assert.equal(receipts,1);
    assert.equal(reads,1);
    assert.equal(forks,4);
    assert.equal(branchReads,2);
    assert.equal(sideSends,1);
    assert.equal(gapWrites,1);
    assert.equal(backgroundWrites,1);
    assert.equal(gapReads,1);
    assert.deepEqual(warmReads.sort(),['first','next']);
    assert.deepEqual(controls,['promote','steer','reject','lost','verify','stop']);
    console.log('Verified fork boundary, duplicate click, side destination, invalid receipt and navigation');
    console.log('Reconnect verified with one POST and two recovery GETs');
  } finally {
    server.close();
    server.closeAllConnections();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
