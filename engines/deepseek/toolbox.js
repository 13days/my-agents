const { spawnSync } = require('node:child_process');
const { parseDocument, isSeq, isMap, isScalar } = require('yaml');

// Read only top-level plugin identities. Profile config and tagged expressions can contain secrets.
function profileTools(cli, key, lang, env) {
  if (!cli) throw Object.assign(new Error('这台电脑未检测到 dsh，安装 DeepSeek Harness 后可查看扩展。'), { status: 422 });
  const result = spawnSync(cli.path, ['headless','--dump-config'], { env, encoding:'utf8', timeout:10000, maxBuffer:2*1024*1024 });
  if (result.status !== 0) throw Object.assign(new Error('无法读取 DeepSeek Harness 的 headless 扩展目录，请检查执行机器上的 dsh 版本。'), {status:422});
  const doc = parseDocument(result.stdout, { schema:'failsafe', logLevel:'silent' });
  if (doc.errors.length || !isSeq(doc.contents)) throw Object.assign(new Error('无法识别此版本的 DeepSeek Harness 扩展目录。'), { status:422 });
  const items = [];
  for (const row of doc.contents.items) {
    if (!isMap(row)) continue;
    const id = row.get('id'), pkg = row.get('name'), flag = row.get('disabled', true);
    if (typeof id !== 'string' || !/^[\w./@-]{1,160}$/.test(id)) continue;
    const description = typeof pkg === 'string' && /^@?[\w.-]+(?:\/[\w.-]+)*$/.test(pkg) ? pkg : '';
    const disabled = isScalar(flag) && !flag.tag && flag.value === 'true';
    const conditional = !!flag && !disabled && (flag.tag || flag.value !== 'false');
    const status = disabled ? (lang === 'en'?'Disabled':'已停用') : conditional ? (lang === 'en'?'Conditional':'按条件加载') : '';
    const item = { kind:'plugins', name:id, key:id, source:'headless', origin:'installed', description:[description,status].filter(Boolean).join(' · ') };
    if (key === id) return { status:200, data:{ name:id, origin:'installed', meta:{}, content: [description,status,'DeepSeek Harness · headless'].filter(Boolean).join('\n\n') } };
    items.push(item);
  }
  if (key) return {status:404,data:{error:'扩展不存在'}};
  return {status:200,data:{kinds:['plugins'],items}};
}
module.exports = { profileTools };
