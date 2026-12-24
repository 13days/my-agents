// No public listener, cookies, session store, account database or cluster token.
// A generation serves an immutable snapshot, including while git updates the tree.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { buildInfo } = require('../core/build-info');
const { files } = require('./web-assets');
const { pairApprovalHtml } = require('../core/pair-ui');
const staged = !!process.argv[2];
const root = staged ? process.argv[2] : path.resolve(__dirname, '..');
const digest = require('node:crypto').createHash('sha256');
const themes = require('./panel-themes').loadPanelThemes(path.join(root, 'themes'));
const pages = new Map();
function add(url, body, type) {
  pages.set(url, { body: Buffer.isBuffer(body) ? body : Buffer.from(body), type });
}
function read(file) {
  if (fs.realpathSync(file) !== file) throw Error('拒绝加载符号链接资源');
  return fs.readFileSync(file);
}
let index = themes.render(read(path.join(root, 'index.html')).toString());
if (!index.includes('id="panelThemes"') || !themes.themes.length) throw Error('面板资源不完整');

add('/access', read(path.join(root, 'http/panel-access.html')), 'text/html; charset=utf-8');
add('/themes', JSON.stringify({ themes: themes.themes }), 'application/json; charset=utf-8');
for (const name of files) {
  const type = name.endsWith('.png') ? 'image/png' : (name.endsWith('.css') ? 'text/css' : 'text/javascript') + '; charset=utf-8';
  add('/asset/' + name, read(path.join(root, name)), type);
}
for (const [url, asset] of themes.assets) add('/asset' + url, read(asset.file), asset.type);
// Check browser syntax in the candidate before signalling ready. No page code runs in Node.
if (staged || process.env.MY_AGENTS_WEB_CANDIDATE === '1') {
  const {Script} = require('node:vm');
  for (const [,attrs,body] of index.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/type=["'](?:application\/json|module)["']/.test(attrs)) continue;
    const src = /src=["'](\/[^"'?]+)/.exec(attrs)?.[1];
    if (src && !pages.has('/asset'+src)) throw Error('页面脚本未列入公开资源');
    new Script(src ? pages.get('/asset'+src).body.toString() : body, {filename:src || 'index.html'});
  }
}
// A content ID avoids a second reload when the daemon catches up with a staged page.
digest.update(index);
for (const url of [...pages.keys()].sort()) {
  const {body} = pages.get(url);
  digest.update(JSON.stringify([url,body.length])).update(body);
}
const assetId = digest.digest('hex').slice(0,32);
index = index.replace('<meta name="panel-assets" content="">', '<meta name="panel-assets" content="'+assetId+'">');
add('/page', index, 'text/html; charset=utf-8');
process.once('disconnect', () => process.exit(0));
process.once('message', ({ socketPath, secret, protocol, build }) => {
  if (protocol !== 1 || build?.protocolVersion !== buildInfo.protocolVersion || !secret) process.exit(1);
  // On fatal daemon exit there is no parent left to remove the private socket.
  if (process.platform !== 'win32') process.once('exit', () => {
    try { fs.unlinkSync(socketPath); } catch {}
    try { fs.rmdirSync(path.dirname(socketPath)); } catch {}
  });
  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer ' + secret) return res.writeHead(403).end();
    if (req.method === 'POST' && req.url === '/pair') {
      try {
        const chunks = []; let size = 0;
        for await (const chunk of req) {
          if ((size += chunk.length) > 2 * 1024 * 1024) return res.writeHead(413).end();
          chunks.push(chunk);
        }
        const html = pairApprovalHtml(JSON.parse(Buffer.concat(chunks).toString()));
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
      } catch { return res.writeHead(400).end(); }
    }
    const page = pages.get(req.url);
    if (!page) return res.writeHead(404, { 'Content-Type':'text/plain; charset=utf-8' }).end('Asset not found');
    res.writeHead(200, { 'Content-Type':page.type, 'Content-Length':page.body.length });
    res.end(page.body);
  });
  server.listen(socketPath, () => process.send({ protocol, pid:process.pid, build:buildInfo, assetId, staged, ready:true }));
});
