const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { atomicWriteJson, atomicWriteFile } = require('../core/safe-fs');

const { createClient, request, routeCacheFile, origin } = require('./client');
const { pairingRoutes, validateInput } = require('./catalog');
const { createKeyring } = require('./keyring');
const { validateSkillDir } = require('../core/resource-validator');

const help = `my-agents remote — use a running panel
  [--profile <name>]                              use a named client profile (default: remote.json)
  login [<url>] [--name <label>] [--role read|projects|project|manage] [--no-wait] [--complete <deviceCode>] [--relay <url>]
                                                   one-click link / Feishu card pairing (no copy-paste)
  connect <url> [--code-stdin | --token-stdin]     pair or sign in (secret is read on stdin)
  whoami | logout                                show active / preferred panel and backups, or forget this client
  catalog [group | --all] | describe <g.a>        discover the connected panel's commands (grouped by default)
  <group> <action> [id] [--field value ...]      invoke an operation (JSON output)
  api <method> <path>                            owner access to a native panel API
  wait <jobId> [--timeout 600]                    wait for a durable job; returns its final receipt
  jobs follow <jobId> [--format compact|jsonl|human] [--only phase,tool,permission,final] [--after 0] [--timeout 600]

Examples
  my-agents remote sessions find --tag 产品需求 --q 移动端 --cached-peers 1
  my-agents remote jobs submit --engine codex --workspace-id design --prompt "Run the tests"
  my-agents remote jobs follow JOB_ID --format compact
  my-agents remote jobs events JOB_ID --after 0 --format standard
  my-agents remote access pair --role project --workspace-id design --name release-helper

Use --workspace-id to select a project. New jobs run in the original directory by default.
Pass --worktree true to create an isolated Git worktree for a new job.
Use --data @file.json or --data - for JSON bodies; --query key=value for explicit query parameters.
GET flags become query parameters. Other flags become JSON fields (camelCase or kebab-case).
Set MY_AGENTS_PANEL_URL and MY_AGENTS_TOKEN through the caller's secret store for noninteractive use.
Run my-agents skill install codex|claude|both (or --dir <skills-directory>) to install the skill.
Run my-agents skill validate [path] [--strict] [--json] to validate a skill directory.`;
const emit = value => process.stdout.write(JSON.stringify(value,null,2)+'\n');
const baseDir = () => process.env.MY_AGENTS_CLIENT_DIR || path.join(os.homedir(),'.config','my-agents');
const isSSH = () => !!(process.env.SSH_CONNECTION || process.env.SSH_TTY || process.env.SSH_CLIENT);
function profileFile(name = process.env.MY_AGENTS_PROFILE || '') {
  if (!name) return path.join(baseDir(), 'remote.json');
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name)) throw Error('profile 名称只能包含字母、数字、短横线或下划线');
  return path.join(baseDir(), `remote-${name}.json`);
}
const profile = name => { try { return JSON.parse(fs.readFileSync(profileFile(name),'utf8')); } catch(e) { if(e.code==='ENOENT') return {}; throw e; } };
async function stdin() {
  let text='';
  for await (const chunk of process.stdin) text+=chunk;
  return text;
}
async function secret(address = '') {
  if (!process.stdin.isTTY) {
    const text = (await stdin()).trim();
    if (!text) {
      const err = Error('authentication required: 非交互模式下请通过 stdin 提供配对码/凭证，或设置 MY_AGENTS_TOKEN');
      err.exitCode = 2;
      throw err;
    }
    return text;
  }
  if (isSSH() && address) {
    process.stderr.write(`检测到 SSH 会话：请在本地浏览器打开 ${address}/im?channel=agents 生成外部 Agent 配对码后粘贴到此处。\n`);
  }
  process.stderr.write('配对码或凭证（隐藏输入）：');
  const output=new Writable({write(_chunk,_encoding,callback){callback();}});
  const readline=require('node:readline/promises').createInterface({input:process.stdin,output,terminal:true});
  try { return (await readline.question('')).trim(); }
  finally { readline.close();process.stderr.write('\n'); }
}
function skill(args) {
  const [op,...rest]=args;
  if(op==='path') { console.log(path.resolve(__dirname,'../skills/my-agents'));return; }
  if(op==='validate') {
    let targetDir = path.resolve(__dirname, '../skills/my-agents');
    let strict = false, asJson = false, workspaceRoot = '';
    for (let i = 0; i < rest.length; i++) {
      const arg = rest[i];
      if (arg === '--strict') strict = true;
      else if (arg === '--json') asJson = true;
      else if (arg === '--workspace') workspaceRoot = rest[++i] || '';
      else if (!arg.startsWith('-')) targetDir = path.resolve(arg);
      else throw Error('未知参数：' + arg);
    }
    const result = validateSkillDir(targetDir, { strict, workspaceRoot });
    if (asJson) emit(result);
    else {
      console.log(`${result.valid ? 'PASS' : 'FAIL'} ${result.path}`);
      for (const e of result.errors) console.error('  ERROR: ' + e);
      for (const w of result.warnings) console.error('  WARN:  ' + w);
    }
    if (!result.valid) process.exitCode = 1;
    return;
  }
  if(!op || ['help','--help','-h'].includes(op)) {console.log('my-agents skill path | install codex|claude|both | install --dir <skills-directory> | validate [path] [--strict] [--json]');return;}
  const [target,directory,...extra]=rest;
  if(op!=='install' || extra.length || (target==='--dir'?!directory:directory||!['codex','claude','both'].includes(target))) throw Error('运行 my-agents skill --help 查看用法');
  const locations={codex:path.join(process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),'skills'),claude:path.join(process.env.CLAUDE_CONFIG_DIR||path.join(os.homedir(),'.claude'),'skills')};
  const roots=target==='both'?Object.values(locations):[target==='--dir'?path.resolve(directory):locations[target]];
  const assets=['SKILL.md','agents/openai.yaml'];
  for(const root of roots) {
    const dest=path.join(root,'my-agents');
    const existing=path.join(dest,'SKILL.md');
    if(fs.existsSync(existing) && !fs.readFileSync(existing,'utf8').includes('<!-- my-agents remote client -->')) throw Error('已有同名自定义 skill：'+dest);
    for(const name of assets) atomicWriteFile(path.join(dest,name),fs.readFileSync(path.resolve(__dirname,'../skills/my-agents',name)));
  }
  emit({installed:roots.map(root=>path.join(root,'my-agents'))});
}
function safeSegment(value) {
  if(!value || value==='.' || value==='..' || /[\/\\\u0000]/.test(value)) throw Error('无效的路径参数');
  return encodeURIComponent(value);
}
const scalar = s => /^(true|false|null|-?\d+(\.\d+)?)$/.test(s) ? JSON.parse(s) : s;
async function inputFor(op,args) {
  const positional=[], fields=[], query=new URLSearchParams();let data;
  for(let i=0;i<args.length;i++) {
    const key=args[i];
    if(!key.startsWith('--')) { positional.push(key);continue; }
    const value=args[++i];
    if(value===undefined) throw Error('缺少参数值：'+key);
    if(key==='--data') {
      if(data!==undefined) throw Error('--data 只能使用一次');
      data=JSON.parse(value==='-'?await stdin():value.startsWith('@')?fs.readFileSync(value.slice(1),'utf8'):value);
    } else if(key==='--query') {
      const index=value.indexOf('=');if(index<1)throw Error('--query 使用 key=value');
      query.append(value.slice(0,index),value.slice(index+1));
    } else {
      const field=key.slice(2).replace(/-([a-z])/g,(_,c)=>c.toUpperCase());
      if(!/^[a-zA-Z][a-zA-Z0-9]*$/.test(field)||['constructor','prototype','__proto__'].includes(field)) throw Error('无效字段：'+key);
      fields.push([field,value]);
    }
  }
  const route=op.path.split('/').map(part=>part.startsWith(':')?safeSegment(positional.shift()):part).join('/');
  if(positional.length) throw Error('多余的位置参数：'+positional.join(' '));
  if(op.method==='GET') {
    if(data!==undefined)throw Error('GET 使用查询参数');
    for(const [k,v] of fields)query.append(k,v);
  } else {
    if(data===undefined)data={};
    if(!data||typeof data!=='object'||Array.isArray(data))throw Error('请求正文须为 JSON 对象');
    for(const [k,v] of fields) {
      const propType = op.inputSchema?.properties?.[k]?.type;
      if (propType === 'string') data[k] = v;
      else if (propType === 'integer' || propType === 'number') data[k] = Number(v);
      else if (propType === 'boolean') data[k] = v === 'true' || v === '1';
      else data[k]=['prompt','name','title','messageId','sessionId','model','id','workspaceId','machineId','token','code'].includes(k)?v:scalar(v);
    }
  }
  if(op.name==='jobs.submit' && !data.messageId){data.messageId=crypto.randomUUID();process.stderr.write('messageId='+data.messageId+'\n');}
  const check = validateInput(op, data, query);
  if (!check.valid) throw Error(check.error);
  return {route:route+(query.toString()?'?'+query:''),data};
}

function matchesOnlyFilter(ev, onlySet) {
  if (!onlySet || !onlySet.size) return true;
  if (ev.event === 'init') return onlySet.has('phase');
  if (ev.event === 'result') return onlySet.has('final') || onlySet.has('phase');
  if (ev.event === 'step_update') {
    const t = ev.step?.type;
    if (t === 'tool') return onlySet.has('tool');
    if (t === 'permission') return onlySet.has('permission');
    if (t === 'status' || t === 'subagent' || t === 'reasoning') return onlySet.has('phase');
    if (t === 'message') return onlySet.has('message') || onlySet.has('final');
  }
  return false;
}

function formatFollowLine(ev, format) {
  if (format === 'jsonl') return JSON.stringify(ev);
  if (ev.event === 'init') return `[init] run=${ev.runId} engine=${ev.engine || '-'} machine=${ev.machineId || '-'}`;
  if (ev.event === 'result') return `[final:${ev.status}]${ev.error ? ' ' + ev.error : ev.response ? ' ' + String(ev.response).slice(0, 200) : ''}`;
  if (ev.event === 'step_update') {
    const s = ev.step || {};
    if (format === 'human') {
      if (s.type === 'tool') return `[tool:${ev.state}] ${s.name || ''}${s.isError ? ' (ERROR)' : ''}`;
      if (s.type === 'permission') return `[permission:${ev.state}] ${s.name || ''} ${s.summary || s.behavior || ''}`.trim();
      if (s.type === 'message' && s.delta) return s.delta;
      return `[${s.type || 'step'}:${ev.state}] ${s.summary || s.name || ''}`.trim();
    }
    if (s.type === 'tool') return `• tool ${ev.state}: ${s.name || 'tool'}${s.isError ? ' [err]' : ''}`;
    if (s.type === 'permission') return `• permission ${ev.state}: ${s.name || ''} ${s.behavior || ''}`.trim();
    if (s.type === 'subagent') return `• subagent ${ev.state}: ${s.name || ''} ${s.summary || ''}`.trim();
    if (s.type === 'message' && s.role === 'assistant') return null;
    return `• ${s.type || 'phase'}: ${s.summary || s.name || ev.state}`;
  }
  return null;
}

async function followJob(client, args) {
  const id = args.shift();
  if (!id || id.startsWith('-')) throw Error('jobs follow <jobId> [--format compact|jsonl|human] [--only phase,tool,permission,final] [--after 0] [--timeout 600]');
  let format = 'compact', after = 0, timeout = 600, onlySet = null;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--format') format = args[++i] || 'compact';
    else if (flag === '--only') onlySet = new Set(String(args[++i] || '').split(',').map(s => s.trim()).filter(Boolean));
    else if (flag === '--after') after = Number(args[++i] || 0);
    else if (flag === '--timeout') timeout = Number(args[++i] || 600);
    else if (flag === '--until') { args[++i]; }
    else throw Error('未知参数：' + flag);
  }
  if (!['compact', 'jsonl', 'human'].includes(format)) throw Error('--format 仅支持 compact | jsonl | human');
  if (!Number.isSafeInteger(after) || after < 0) throw Error('--after 必须为非负整数');
  if (!Number.isFinite(timeout) || timeout <= 0) throw Error('--timeout 必须为正数');

  const deadline = Date.now() + timeout * 1000;
  let cursor = after, backoff = 400;
  const routeBase = 'agent-jobs/' + safeSegment(id) + '/events';
  while (true) {
    try {
      const page = await (await client.call(`${routeBase}?after=${cursor}&limit=200&format=standard`, 'GET', undefined, 'jobs.events')).json();
      backoff = 400;
      for (const ev of page.items || []) {
        if (!matchesOnlyFilter(ev, onlySet)) continue;
        const line = formatFollowLine(ev, format);
        if (line !== null) process.stdout.write(line + '\n');
      }
      if (Number.isSafeInteger(page.next) && page.next > cursor) cursor = page.next;
      if (['completed', 'failed', 'cancelled', 'unknown'].includes(page.state) && !page.more) {
        if (page.state !== 'completed') process.exitCode = 1;
        return;
      }
      if (Date.now() >= deadline) { process.exitCode = 2; return; }
      await new Promise(resolve => setTimeout(resolve, page.more ? 50 : Math.min(800, Math.max(1, deadline - Date.now()))));
    } catch (error) {
      if (error.status && error.status >= 400 && error.status < 500) throw error;
      if (Date.now() >= deadline) { process.exitCode = 2; return; }
      await new Promise(resolve => setTimeout(resolve, Math.min(backoff, Math.max(1, deadline - Date.now()))));
      backoff = Math.min(5000, backoff * 2);
    }
  }
}

async function main(args) {
  if(args[0]==='skill'){args.shift();return skill(args);}
  args.shift(); // 'remote'
  let profileName = process.env.MY_AGENTS_PROFILE || '';
  if (args[0] === '--profile') { args.shift(); profileName = args.shift() || ''; if (!profileName) throw Error('缺少 --profile 名称'); }
  const keyring = createKeyring();
  const command=args.shift();
  if(!command || ['help','--help','-h'].includes(command)){console.log(help);return;}
  const file = profileFile(profileName);
  if(command==='logout'){
    const saved=profile(profileName);
    const savedToken = saved.tokenStorage === 'keyring' ? keyring.get(profileName) : saved.token;
    if(savedToken && saved.base)fs.rmSync(routeCacheFile(file,saved.base,savedToken),{force:true});
    keyring.remove(profileName);
    fs.rmSync(file,{force:true});
    emit({forgotten:true,...(profileName&&{profile:profileName})});
    return;
  }
  if(command==='login'){
    const { generateKeyPair, openPayload } = require('../core/pair-rendezvous');
    let address = '', name = '', role = 'read', noWait = false, complete = '', relay = process.env.MY_AGENTS_PAIR_RELAY || '';
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--name') name = args[++i] || '';
      else if (a === '--role') role = args[++i] || 'read';
      else if (a === '--no-wait') noWait = true;
      else if (a === '--complete') complete = args[++i] || '';
      else if (a === '--relay') relay = args[++i] || '';
      else if (!a.startsWith('-') && !address) address = a;
      else throw Error('未知参数：' + a);
    }
    const coldStart = !address;
    const targetUrl = address ? origin(address) : (relay ? origin(relay) : '');
    if (!targetUrl) throw Error('请提供面板地址（remote login <面板地址>）或配对服务地址（--relay <地址> / MY_AGENTS_PAIR_RELAY）');
    const keyFile = dc => path.join(path.dirname(file), `pair-key-${crypto.createHash('sha256').update(dc).digest('hex').slice(0, 16)}.json`);
    const saveCredentials = async (panelBase, token, endpoints, grant) => {
      const candidates = [...new Set([panelBase, ...(endpoints || [])].filter(Boolean))];
      let chosen = candidates[0] || panelBase;
      for (const candidate of candidates) {
        try { const probe = createClient({ file, primary: candidate, token, initial: candidates }); await probe.select(); chosen = candidate; break; } catch {}
      }
      const client = createClient({ file, primary: chosen, token, initial: candidates });
      const info = grant?.id && grant.role ? grant : await client.select();
      const stored = keyring.set(profileName, token);
      if (stored.storage === 'keyring') atomicWriteJson(file, { base: chosen, tokenStorage: 'keyring', tokenRef: stored.ref }, { fsync: true });
      else atomicWriteJson(file, { base: chosen, tokenStorage: 'file', token }, { fsync: true });
      emit({ connected: chosen, panel: client.active, endpoints: client.origins, role: info.role, workspaceId: info.workspaceId, tokenStorage: stored.storage, ...(profileName && { profile: profileName }) });
    };
    const finishApproved = async (dc, polled) => {
      let token = polled.token, grant = polled.grant, endpoints = polled.endpoints || [], panelUrl = polled.panelUrl || targetUrl;
      if (polled.sealed) {
        let savedKey;
        try { savedKey = JSON.parse(fs.readFileSync(keyFile(dc), 'utf8')); } catch { throw Error('找不到本次冷启动配对的本地私钥，请重新发起 remote login'); }
        const opened = openPayload(savedKey.privateKey, polled.sealed);
        token = opened.token; grant = opened.grant; endpoints = opened.urls || []; panelUrl = endpoints[0] || '';
        fs.rmSync(keyFile(dc), { force: true });
      }
      if (!token || !panelUrl) throw Error('配对响应缺少连接地址或凭据');
      await saveCredentials(panelUrl, token, endpoints, grant);
    };
    if (complete) {
      const polled = await (await request(targetUrl, '', 'agent-auth/poll', 'POST', { deviceCode: complete })).json();
      if (polled.status === 'pending') { emit({ status: 'pending', userCode: polled.userCode, expiresIn: polled.expiresIn, deviceCode: complete }); return; }
      if (polled.status === 'approved') { await finishApproved(complete, polled); return; }
      fs.rmSync(keyFile(complete), { force: true });
      throw Error(polled.status === 'denied' ? '用户已拒绝本次连接请求' : '配对码已过期或已被使用，请重新发起 remote login');
    }
    let keyPair = null;
    if (coldStart) keyPair = generateKeyPair();
    const started = await (await request(targetUrl, '', 'agent-auth/start', 'POST', {
      name: name || '外部 Agent', clientHost: os.hostname(), role,
      ...(keyPair ? { publicKey: keyPair.publicKey, coldStart: true } : {}),
    })).json();
    if (keyPair) atomicWriteJson(keyFile(started.deviceCode), { privateKey: keyPair.privateKey, createdAt: Date.now() }, { mode: 0o600, dirMode: 0o700 });
    const link = coldStart ? started.connectUrl : started.verificationUrl;
    if (noWait) {
      emit({ status: 'pending', userCode: started.userCode, verificationUrl: link, deviceCode: started.deviceCode, expiresIn: started.expiresIn, mode: coldStart ? 'cold-start' : 'direct' });
      return;
    }
    process.stderr.write(`请点击链接确认授权（或直接在飞书 Timi 卡片点批准）：\n  ${link}\n核对码：${started.userCode}\n等待确认中…\n`);
    const deadline = Date.now() + (started.expiresIn || 600) * 1000;
    const waitMs = Math.max(1000, (started.interval || 2) * 1000);
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, waitMs));
      const polled = await (await request(targetUrl, '', 'agent-auth/poll', 'POST', { deviceCode: started.deviceCode })).json();
      if (polled.status === 'pending') continue;
      if (polled.status === 'approved') { await finishApproved(started.deviceCode, polled); return; }
      fs.rmSync(keyFile(started.deviceCode), { force: true });
      throw Error(polled.status === 'denied' ? '用户已拒绝本次连接请求' : '配对码已过期或已被使用');
    }
    fs.rmSync(keyFile(started.deviceCode), { force: true });
    throw Error('等待确认超时，请重新发起 remote login');
  }
  if(command==='connect'){
    const [address,mode,...extra]=args;
    if(!address || extra.length || (mode&&!['--token-stdin','--code-stdin'].includes(mode)))throw Error('使用 connect <面板根地址> [--code-stdin | --token-stdin]');
    const base=origin(address), value=await secret(base);
    if(!value)throw Error('未提供配对码或凭证');
    const redeemed = mode === '--token-stdin' ? { token:value } : await (await request(base,'',pairingRoutes.redeem,'POST',{code:value})).json();
    const client = createClient({file,primary:base,token:redeemed.token,initial:redeemed.endpoints});
    // Redeeming a single-use code already authenticated the new grant. Persist it even if
    // the receiving panel goes offline immediately after sending that response.
    const info = redeemed.grant?.id && redeemed.grant.role && redeemed.token ? redeemed.grant : await client.select();
    const stored = keyring.set(profileName, redeemed.token);
    if (stored.storage === 'keyring') atomicWriteJson(file, { base, tokenStorage: 'keyring', tokenRef: stored.ref }, { fsync: true });
    else atomicWriteJson(file, { base, tokenStorage: 'file', token: redeemed.token }, { fsync: true });
    emit({connected:base,panel:client.active,endpoints:client.origins,role:info.role,workspaceId:info.workspaceId,tokenStorage:stored.storage,...(profileName&&{profile:profileName})});return;
  }
  const config=profile(profileName);
  const base=origin(process.env.MY_AGENTS_PANEL_URL||config.base||('http://127.0.0.1:'+(process.env.PORT||4321)));
  const storedToken = base === config.base
    ? (config.tokenStorage === 'keyring' ? keyring.get(profileName) : (config.token || ''))
    : '';
  const token=process.env.MY_AGENTS_TOKEN || storedToken;
  const client=createClient({file,primary:base,token});
  const info=await client.select();
  if(command==='whoami'){emit({panel:client.active,preferredPanel:base,endpoints:client.origins,role:info.role,workspaceId:info.workspaceId,...(info.projects && {projects:info.projects}),protocol:info.version,protocolDetail:info.protocol||null,tokenStorage:process.env.MY_AGENTS_TOKEN?'env':(config.tokenStorage||'file'),...(profileName&&{profile:profileName})});return;}
  if(command==='catalog'){
    const target = args[0];
    if (target === '--all') { emit(info.operations); return; }
    if (target) { emit(info.operations.filter(op => op.name.startsWith(target + '.'))); return; }
    const grouped = new Map();
    for (const op of info.operations) {
      const g = op.name.split('.')[0];
      if (!grouped.has(g)) grouped.set(g, { group: g, count: 0, operations: [] });
      const entry = grouped.get(g);
      entry.count++;
      entry.operations.push(op.name);
    }
    emit({ total: info.operations.length, hint: 'Run `my-agents remote catalog <group>` for details, or `--all` for full list.', groups: [...grouped.values()] });
    return;
  }
  if(command==='describe'){const op=info.operations.find(op=>op.name===args.join('.'));if(!op)throw Error('未知或未授权的操作');emit(op);return;}
  if(command==='follow' || (command==='jobs' && args[0]==='follow')) {
    if (!info.operations.some(op => op.name === 'jobs.events')) throw Error('当前连接无法读取任务事件');
    if (command === 'jobs') args.shift();
    return followJob(client, args);
  }
  if(command==='wait'){
    if(!info.operations.some(op=>op.name==='jobs.show'))throw Error('当前连接无法读取任务');
    const [id,flag,seconds,...extra]=args, timeout=Number(seconds??600);
    if(extra.length || (flag && (flag!=='--timeout'||seconds===undefined)) || !Number.isFinite(timeout)||timeout<=0)throw Error('wait <jobId> [--timeout 秒]');
    const route='agent-jobs/'+safeSegment(id), deadline=Date.now()+timeout*1000;
    while(true){
      const row=await (await client.call(route,'GET',undefined,'jobs.show')).json();
      if(['completed','failed','cancelled','unknown'].includes(row.state)){emit(row);if(row.state!=='completed')process.exitCode=1;return;}
      if(Date.now()>=deadline){emit(row);process.exitCode=2;return;}
      await new Promise(resolve=>setTimeout(resolve,Math.min(1500,Math.max(1,deadline-Date.now()))));
    }
  }
  if(command==='api'){
    if(info.role!=='owner')throw Error('原始面板 API 仅供面板所有者使用；请通过 catalog 选择已授权操作');
    const method=(args.shift()||'').toUpperCase(), raw=args.shift()||'';
    if(!['GET','POST','PUT','PATCH','DELETE'].includes(method) || !raw || raw.split('/').some(segment=>!segment||segment==='.'||segment==='..'||!/^[-\w.!:@]+$/u.test(segment))) throw Error('使用 remote api METHOD 相对路径 [--query key=value] [--data -]');
    const {route,data}=await inputFor({path:raw,method},args);
    return output(await client.call(route,method,data));
  }
  const name=command.includes('.')?command:command+'.'+(args.shift()||'');
  const op=info.operations.find(item=>item.name===name);if(!op)throw Error('未知或未授权的操作：'+name+'。运行 remote catalog 查看当前面板能力');
  const {route,data}=await inputFor(op,args);
  const response=await client.call(route,op.method,data,op.name);
  return output(response);
}
async function output(response) {
  if(response.headers.get('content-type')?.includes('application/json'))emit(await response.json());
  else if(response.body)await pipeline(Readable.fromWeb(response.body),process.stdout);
}
module.exports={main,inputFor,followJob};
