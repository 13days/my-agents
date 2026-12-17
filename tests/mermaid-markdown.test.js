const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = html.slice(html.indexOf('function esc(s)'), html.indexOf('// ---------- 项目作用域 ----------'));
const ctx = vm.createContext({ ui:(_zh,en)=>en, lang:'zh', ConversationState:require('../conversation-state') });
vm.runInContext(html.slice(html.indexOf('const panelCopy ='), html.indexOf('const copyBindings =')), ctx);
vm.runInContext(source, ctx);
const md = text => { ctx.text = text; return vm.runInContext('md(text)', ctx); };

test('complete Mermaid fences become diagrams with escaped source', () => {
  const result = md('```mermaid\nflowchart TD\n A[<script>alert(1)</script>] --> B\n```');
  assert.match(result, /data-mermaid-pending/);
  assert.match(result, /mermaid-source/);
  assert.match(result, /View source/);
  assert.match(result, /&lt;script&gt;/);
  assert.doesNotMatch(result, /<script>/);
});

test('streaming fences wait for completion; ordinary code stays code', () => {
  assert.doesNotMatch(md('```mermaid\nflowchart TD\n A --> B'), /data-mermaid-pending/);
  assert.equal(md('```js\nconst a = "<b>";\n```'), '<pre data-language="js"><code>const a = &quot;&lt;b&gt;&quot;;</code></pre>');
  assert.match(md('before\n\n```MERMAID\nflowchart TD\n A-->B\n```\n\nafter'), /<p>after<\/p>/);
});

test('a remote file in an authorization reply renders a scannable QR for the same device URL', () => {
  ctx.URL = URL;
  ctx.location = {href:'http://panel.example/'};
  const QR = require('../vendor/qr');
  let generated = 0;
  ctx.QR = { svg(value,options) { generated++; return QR.svg(value,options); } };
  const verify = 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=fixture%2Fx%2By&user_code=TEST-ONLY';
  const image = '![飞书授权二维码](/tmp/example/device-qr.png)';
  const output = md('请扫码\n\n['+verify+']('+verify+')\n\n'+image);
  const encoded = output.match(/class="message-qr"[^>]+src="data:image\/svg\+xml;charset=utf-8,([^"]+)"/)[1];
  assert.equal(decodeURIComponent(encoded), QR.svg(verify,{size:240}));
  assert.doesNotMatch(output,/\/tmp\/|!<a/);
  assert.equal(md(verify+'\n\n'+image).includes('class="message-qr"'),true);
  assert.equal(generated,1);
  assert.doesNotMatch(md(image+'\n\n```text\n'+verify+'\n```'),/class="message-qr"/);
  assert.doesNotMatch(md(image+'\n\n'+verify+'\n\n'+verify.replace('TEST-ONLY','ANOTHER-TEST')),/class="message-qr"/);
  assert.doesNotMatch(md(image+'\n\n'+verify.replace('accounts.feishu.cn','accounts.feishu.cn.example.org')),/class="message-qr"/);
  assert.doesNotMatch(md('![另一张图](/elsewhere/pic.png)\n\n'+verify),/class="message-qr"/);
  assert.match(md('![码](data:image/png;base64,ZmFrZQ==)'),/<img class="message-image"/);
  assert.doesNotMatch(md('![图片](https://images.example.org/private.png)'),/<img/);
});

test('chat media links preserve the execution path and distinguish watching, downloading and cover images', () => {
  const input = '![封面](/tmp/封面.jpg)\n\n**[观看](/tmp/影片 1080P.mp4)** · [下载 4K](file:///tmp/影片%204K.mp4)';
  const out = ctx.md(input, 'session-abc');
  assert.match(out, /<img class="message-image"[^>]*src="\/api\/sessions\/session-abc\/media\?path=/);
  assert.ok(out.includes('path='+encodeURIComponent('/tmp/影片 1080P.mp4')+'&amp;lang=zh" title="/tmp/影片 1080P.mp4" target="_blank"'));
  assert.ok(out.includes('path='+encodeURIComponent('/tmp/影片 4K.mp4')+'&amp;download=1&amp;lang=zh" title="/tmp/影片 4K.mp4" download'));
  assert.doesNotMatch(out,/href="(?:file:|\/tmp\/)/);
  assert.doesNotMatch(ctx.md(input), /href=|src=/);
  assert.match(ctx.md('[观看](https://example.org/video.mp4)','session-abc'),/href="https:\/\/example.org\/video.mp4"/);
});

test('relative deliverables in Markdown tables open on the execution machine', () => {
  const files = ['./电影创作/作品.zip','./电影创作/分镜.html','./电影创作/剧本.md','./电影创作/脚本.json','./电影创作/逐镜.jsonl'];
  const result = ctx.md('| 文件 | 说明 |\n|---|---|\n'+files.map(file=>'| [作品]('+file+') | 说明 |').join('\n'),'session-abc');
  for (const file of files) assert.ok(result.includes('/api/sessions/session-abc/media?path='+encodeURIComponent(file)));
  assert.equal((result.match(/download=1/g)||[]).length,1);
  assert.doesNotMatch(result, /href="\.\//);
});

test('video links play during streaming without requesting unfinished images or intercepting downloads', () => {
  const out = ctx.md('![片段](/tmp/视频.mp4) [下载](/tmp/a.mov) ![图](/tmp/img.png)', '', '', 'live');
  assert.ok(out.includes('/api/sessions/live/media?path='+encodeURIComponent('/tmp/视频.mp4')));
  assert.equal(out.match(/class="message-video-link"/g).length,1);
  assert.match(out,/download=1/);
  assert.doesNotMatch(out, /<img|img\.png/);
});

test('code fences keep language, text and completion distinct from Markdown and Mermaid', () => {
  assert.equal(md('```Go title=demo.go\n  return false\n```'), '<pre data-language="go"><code>  return false</code></pre>');
  assert.match(md('intro\n  ~~~sql\nselect 1'), /<pre data-language="sql" data-incomplete>/);
  assert.match(md('````md\n```go\nx\n```\n````'), /<code>```go\nx\n```<\/code>/);
  assert.doesNotMatch(md('```x" onmouseover="run()\n<img>\n```'), /onmouseover|<img>/);
  assert.doesNotMatch(md('```mermaid\nflowchart TD\n```'), /data-language/);
});

test('padded Markdown file destinations use the authenticated session URL, including live video', () => {
  const file = '/tmp/定位 视频/成片 (1).mp4';
  for (const target of ['< '+file+' >','  < '+file+' >  ','  '+file+'  ','< file://'+encodeURI(file)+' >']) {
    const text = '**[点击观看完整视频（1 分 36 秒）]('+target+')**';
    for (const out of [ctx.md(text,'example'), ctx.md(text,'','','example')]) {
      assert.ok(out.includes('href="/api/sessions/example/media?path='+encodeURIComponent(file)+'&amp;'),out);
      assert.doesNotMatch(out,/href="\s*\/tmp/);
    }
  }
});
