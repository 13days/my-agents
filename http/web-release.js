// Materialize only browser inputs, never run server code or Git checkout hooks from a staged build.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { files, webChange } = require('./web-assets');

const fixed = new Set([...files, 'index.html', 'http/panel-access.html']);
const boundary = ['http/web-assets.js', 'http/web-worker.js', 'http/panel-themes.js',
  'conversation-state.js', 'feishu-help.js', 'core/build-info.js', 'core/pair-ui.js'];
const limit = 64 * 1024 * 1024;
function readGit(root, args, input) {
  return new Promise((resolve,reject) => {
    const child = execFile('git', ['--no-replace-objects',...args], {cwd:root, timeout:20000, maxBuffer:limit, encoding:'buffer'},
      (error, data) => error ? reject(Error('读取更新资源失败')) : resolve(data));
    child.stdin.on('error', reject);
    child.stdin.end(input);
  });
}
async function exportWeb(root, target, directory) {
  if (!/^[a-f0-9]{40}$/.test(target)) throw Error('无效的界面版本');
  const listing = await readGit(root,['ls-tree','-rz','--full-tree',target,'--',...fixed,'themes']);
  const entries = [];
  for (const line of listing.toString().split('\0')) {
    if (!line) continue;
    const [info,...rest] = line.split('\t'), name = rest.join('\t');
    if (!fixed.has(name) && !(name.startsWith('themes/') && webChange(name))) continue;
    const match = /^100644 blob ([a-f0-9]{40})$/.exec(info);
    if (!match || entries.length >= 2048) throw Error('界面资源不是普通文件或数量超限');
    entries.push({name, hash:match[1]});
  }
  const data = await readGit(root,['cat-file','--batch'],entries.map(e=>e.hash+'\n').join(''));
  let offset = 0;
  for (const {name,hash} of entries) {
    const end = data.indexOf(10,offset);
    const [id,type,length] = data.toString('ascii',offset,end).split(' ');
    const next = end + 1 + Number(length);
    if (end<0 || id!==hash || type!=='blob' || !/^\d+$/.test(length) || data[next]!==10) throw Error('界面资源不完整');
    const dest = path.join(directory,name);
    await fs.mkdir(path.dirname(dest),{recursive:true});
    await fs.writeFile(dest,data.subarray(end+1,next),{flag:'wx'});
    offset = next+1;
  }
}

async function withWebRelease(root, source, target, preparePackage, use) {
  const tmp = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ma-assets-'));
  try {
    let directory = tmp;
    if (source === 'git') await exportWeb(root,target,tmp);
    else {
      directory = await preparePackage(target,tmp);
      for (const file of boundary) {
        if (!(await fs.readFile(path.join(root,file))).equals(await fs.readFile(path.join(directory,file)))) return false;
      }
    }
    const html = await fs.readFile(path.join(directory,'index.html'),'utf8');
    if (!html.includes('<meta name="panel-api" content="1">') || !html.includes('<meta name="panel-assets" content="">')) return false;
    return await use(directory);
  } finally { await fs.rm(tmp,{recursive:true,force:true}); }
}
module.exports = { boundary, withWebRelease };
