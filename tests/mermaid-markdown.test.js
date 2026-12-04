const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = html.slice(html.indexOf('function esc(s)'), html.indexOf('// ---------- 项目作用域 ----------'));
const ctx = vm.createContext({ ui:(_zh,en)=>en });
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
  assert.equal(md('```js\nconst a = "<b>";\n```'), '<pre><code>const a = &quot;&lt;b&gt;&quot;;</code></pre>');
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
