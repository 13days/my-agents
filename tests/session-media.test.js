const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { once } = require('node:events');
const { createReplyReader } = require('../core/session-replies');
const { createMediaReader, remoteMedia } = require('../core/session-media');
const { serveMedia } = require('../http/session-media');
const { links } = require('../conversation-state');
const { createPeer } = require('../node/rpc');
const { pairTransports } = require('../node/transports');
const { serveNode } = require('../node/agent');
const { allowed, match } = require('../remote/catalog');

const id = 'example-session';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reply-media-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, '视频 4K.mp4');
  const bytes = Buffer.alloc(1024 * 1024 + 37);
  bytes.write('ftypisom', 4);
  bytes.write('end', bytes.length - 3);
  fs.writeFileSync(file, bytes);
  const input = { id, path:file };
  const open = createMediaReader(async session => session === id ? [file] : []);
  return { dir, file, input, bytes, open };
}

test('local media uses owner credentials and only handles supported absolute paths', async () => {
  const op = match('GET', 'sessions/' + id + '/media');
  assert.equal(op.name, 'sessions.media');
  assert.equal(allowed(op,'owner'),true);
  for (const role of ['project','projects','read','manage']) assert.equal(allowed(op, role),false);
  const file = '/tmp/视频 4K.mp4';
  for (const target of [file, 'file://' + encodeURI(file), 'sandbox:' + file]) assert.equal(links.mediaPath(target), file);
  for (const target of ['/a/../f.jpg','/a/%2e%2E/f.jpg','/x/.private/a.png','/a/%00.png','//host/movie.mp4',
    'file://host/a.jpg','/a.svg','/x.html','/assets/test.png','https://example.org/a.jpg','../a.mp4']) {
    assert.equal(links.mediaPath(target), '');
  }
  const {route} = await require('../remote/cli').inputFor(op,[id,'--path',file]);
  assert.equal(new URL(route,'https://example.org').searchParams.get('path'),file);
});

test('final reply Markdown targets are eligible, with no leakage into saved web links', async t => {
  const { file, dir } = fixture(t);
  const log = path.join(dir,'transcript');
  const read = createReplyReader(() => '', () => log);
  const message = (role, text, phase = 'final_answer') => ({type:'response_item',payload:{type:'message',role,phase,content:[{type:'output_text',text}]}});
  const rows = [
    {type:'session_meta',payload:{id}},
    message('user','[prompt](/a.mp4)'), message('assistant','[note](/b.png)','commentary'),
    message('assistant','`[example](/c.jpg)`\n```\n[example](/d.jpg)\n```\n[download]('+file+')\n![cover](/tmp/cover.png)'),
    {type:'session_meta',payload:{id:'another-session'}},
    message('assistant','[foreign](/e.mp4)'),
  ];
  fs.writeFileSync(log,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
  const result = await read(id);
  assert.deepEqual(result.media,[file,'/tmp/cover.png']);
  assert.deepEqual(result.items,[]);
  const claude = createReplyReader(() => log, () => '');
  const answer = {type:'assistant',sessionId:id,message:{content:[{type:'text',text:'[clip](file://'+encodeURI(file)+')'}]}};
  fs.writeFileSync(log, JSON.stringify(answer)+'\n');
  assert.deepEqual((await claude(id)).media,[]);
  fs.appendFileSync(log,JSON.stringify({type:'system',subtype:'turn_duration'})+'\n');
  assert.deepEqual((await claude(id)).media,[file]);
});

test('a path from another session, a symlink or a disguised text file is never served', async t => {
  const { file, input, open } = fixture(t);
  await assert.rejects(open({...input,id:'different-session'}), {status:404});
  await assert.rejects(open({...input,path:file+'.jpg'}), {status:404});
  fs.renameSync(file, file+'.orig');
  fs.symlinkSync(file+'.orig', file);
  await assert.rejects(open(input), {status:404});
  fs.unlinkSync(file);
  fs.writeFileSync(file,'<script>not a video</script>');
  await assert.rejects(open(input), {status:404});
});

for (const remote of [false,true]) test((remote ? 'remote' : 'local') + ' media supports seeking, downloads and valid UTF-8 filenames', async t => {
  const { file, input, bytes, open } = fixture(t);
  const [a,b] = pairTransports(), peer = createPeer(a);
  serveNode({peer:createPeer(b),host:{},engines:[],history:{media:open}});
  t.after(() => peer.close());
  const server = http.createServer(async (req,res) => {
    const source = remote ? await remoteMedia(peer,input) : await open(input);
    await serveMedia(req,res,source,file,req.url === '/download');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const url = 'http://127.0.0.1:'+server.address().port;
  const head = await fetch(url,{method:'HEAD'});
  assert.equal(head.headers.get('content-length'),String(bytes.length));
  assert.equal(head.headers.get('content-type'),'video/mp4');
  assert.equal(head.headers.get('accept-ranges'),'bytes');
  assert.match(head.headers.get('content-disposition'),/^inline/);
  for (const [range,start,end] of [['bytes=4-7',4,7],['bytes=-3',bytes.length-3,bytes.length-1],['bytes=1048575-',1048575,bytes.length-1]]) {
    const response = await fetch(url,{headers:{range}});
    assert.equal(response.status,206);
    assert.equal(response.headers.get('content-range'),`bytes ${start}-${end}/${bytes.length}`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes.subarray(start,end+1));
  }
  const bad = await fetch(url,{headers:{range:'bytes=3000000-'}});
  assert.equal(bad.status,416);
  assert.equal(bad.headers.get('content-range'),'bytes */'+bytes.length);
  const download = await fetch(url+'/download');
  assert.equal(download.headers.get('content-disposition'),"attachment; filename*=UTF-8''"+encodeURIComponent(path.basename(file)));
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);
  if (remote) {
    const source = await remoteMedia(peer,input);
    fs.appendFileSync(file,'changed');
    await assert.rejects(source.stream(0,10).next(), {status:404});
  }
});

test('relative reply files use the recorded turn directory, including remote reads, and cannot escape it', async t => {
  const { dir } = fixture(t);
  const cwd = path.join(dir,'work');
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(dir,'outside.md'),'outside');
  fs.symlinkSync(dir,path.join(cwd,'escape'));
  fs.symlinkSync(path.join(dir,'outside.md'),path.join(cwd,'alias.md'));
  assert.equal(links.replyFilePath('./artifacts/example/schema.sql'),'./artifacts/example/schema.sql');
  assert.equal(links.replyFilePath('../private.sql'),'');
  const files = new Map([['./制作 包.zip','PK\x03\x04zip'],['./分镜.html','<script>show()</script>'],
    ['./schema.sql','CREATE TABLE example (id INT);'],['./Query.SQL','SELECT 1;'],
    ['剧本.md','剧本'],['./脚本.json','{}'],['./逐镜.jsonl','{}\n{}'],['./手册.md','手册']]);
  for (const [name, content] of files) fs.writeFileSync(path.join(cwd,name),content);
  const text = [...files.keys(),'./escape/outside.md','./alias.md',path.join(dir,'outside.md')].map(name=>'[作品](<'+name+'>)').join('\n');
  const log = path.join(dir,'log');
  fs.writeFileSync(log,[
    {type:'session_meta',payload:{id,cwd:dir}},
    {type:'turn_context',payload:{cwd}},
    {type:'response_item',payload:{type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text}]}},
    {type:'turn_context',payload:{cwd:dir}},
  ].map(row=>JSON.stringify(row)).join('\n')+'\n');
  const read = createReplyReader(()=>'',()=>log);
  const open = createMediaReader(async id=>(await read(id)).media);
  const [a,b] = pairTransports(), peer = createPeer(a);
  serveNode({peer:createPeer(b),host:{},engines:[],history:{media:open}});
  t.after(()=>peer.close());
  const server = http.createServer(async (req,res)=>{
    const file = new URL(req.url,'http://localhost').searchParams.get('file');
    await serveMedia(req,res,await remoteMedia(peer,{id,path:file}),file,false);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections()});
  for (const [name,content] of files) {
    const response = await fetch('http://127.0.0.1:'+server.address().port+'/?file='+encodeURIComponent(name));
    assert.equal(await response.text(),content);
    if (name.endsWith('.zip')) assert.match(response.headers.get('content-disposition'), /^attachment/);
    else if (name.endsWith('.html')) {
      const policy = response.headers.get('content-security-policy');
      assert.match(policy,/sandbox allow-scripts; default-src 'none'/);
      assert.doesNotMatch(policy,/allow-same-origin/);
    } else assert.equal(response.headers.get('content-type'),'text/plain; charset=utf-8');
  }
  for (const target of ['./escape/outside.md','./alias.md',path.join(dir,'outside.md'),'./unknown.md'])
    await assert.rejects(open({id,path:target}),{status:404});
  for (const target of ['../outside.md','./%2e%2e/secret.json','./.credentials/private.json','//host/file.zip','https://site/report.html'])
    assert.equal(links.replyFilePath(target),'');
});

test('Codex progress authorizes only the main assistant’s linked videos without archiving commentary', async t => {
  const {dir, file, input, bytes} = fixture(t);
  const log = path.join(dir,'transcript');
  const read = createReplyReader(() => '', () => log);
  const message = (text, extra = {}) => ({type:'response_item', payload:{type:'message', role:'assistant', phase:'commentary', content:[{type:'output_text', text}], ...extra}});
  const rows = [
    {type:'session_meta',payload:{id,cwd:dir}},
    message('[clip]('+file+') ![clip](./sample.webm) [web](https://example.org) [doc](./private.txt)'),
    message('[tool](/tool.mp4)', {recipient:'functions.exec'}),
    message('[user](/user.mp4)', {role:'user'}),
    message('[analysis](/analysis.mp4)', {phase:'analysis'}),
    message('`[sample](/code.mp4)`\n```\n[code](/example.mp4)\n```'),
    {type:'session_meta',payload:{id,source:{subagent:{}}}},
    message('[nested](/nested.mp4)'),
  ];
  fs.writeFileSync(log,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
  const result = await read(id);
  assert.deepEqual(result.media,[file,{path:'./sample.webm',cwd:dir}]);
  assert.deepEqual(result.items,[]);
  const open = createMediaReader(async id=>(await read(id)).media);
  const source = await open(input);
  await source.file.close();
  assert.equal(source.size,bytes.length);
});

test('padded file links authorize the exact original video without allowing traversal', async t => {
  const { file, dir } = fixture(t);
  const log = path.join(dir,'transcript');
  const text = '**[观看](< '+file+' >)** [bad](< /tmp/../secret.mp4 >)';
  const rows = [{type:'session_meta',payload:{id}},
    {type:'response_item',payload:{type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text}]}}];
  fs.writeFileSync(log,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  const read = createReplyReader(()=>'',()=>log);
  assert.deepEqual((await read(id)).media,[file]);
});

test('sandbox document links resolve only to the session’s workspace delivery directory', async t => {
  const { dir } = fixture(t);
  const log = path.join(dir, 'transcript');
  const deliveries = path.join(dir,'artifacts',id);
  fs.mkdirSync(deliveries, {recursive:true});
  fs.writeFileSync(path.join(deliveries,'report.md'), 'delivered');
  fs.writeFileSync(path.join(deliveries,'bare.md'), 'not a sandbox link');
  fs.symlinkSync(path.join(deliveries,'report.md'), path.join(deliveries,'alias.md'));
  const text = '[report](sandbox:/mnt/data/report.md) [bare](/mnt/data/bare.md) [alias](sandbox:/mnt/data/alias.md)';
  fs.writeFileSync(log,JSON.stringify({type:'assistant',sessionId:id,cwd:dir,message:{stop_reason:'end_turn',content:[{type:'text',text}]}})+'\n');
  const read = createReplyReader(()=>log,()=>null);
  const open = createMediaReader(async session=>(await read(session)).media);
  const target = '/mnt/data/report.md';
  const result = await open({id,path:target});
  try { assert.equal(await result.file.readFile('utf8'), 'delivered'); }
  finally { await result.file.close(); }
  for (const file of ['bare.md','alias.md','absent.md'])
    await assert.rejects(open({id,path:'/mnt/data/'+file}), {status:404});
  await assert.rejects(open({id:'another-session',path:target}), {status:404});
});
