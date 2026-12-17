// HTML approval / cold-start landing page and Feishu Timi approval card
// for one-click external agent pairing (/pair/:code and /connect/:code).

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const literal = content => ({ tag: 'div', text: { tag: 'plain_text', content: String(content) } });

function pairApprovalCard({ info, owner, coordinator, verificationUrl = '', decision = '' }) {
  const { card, button, buttons } = require('../feishu-cards');
  const review = (act, role) => ({ action: 'agent_auth_review', userCode: info.userCode, owner, coordinator, decision: act, ...(role ? { role } : {}) });
  const headerText = decision === 'approve'
    ? '外部 Agent 接入 · 已批准'
    : decision === 'deny'
      ? '外部 Agent 接入 · 已拒绝'
      : '外部 Agent 申请接入';
  const template = decision === 'approve' ? 'green' : decision === 'deny' ? 'grey' : 'blue';
  const lines = [
    `申请方：${info.name}`,
    `核对码：${info.userCode}`,
    info.clientHost ? `来源主机：${info.clientHost}` : '',
    info.remoteAddress ? `来源 IP：${info.remoteAddress}` : '',
    !decision ? '核对码与对方给出的一致再点批准；10 分钟内有效。' : '',
  ].filter(Boolean);
  const elements = [literal(lines.join('\n'))];
  if (!decision) {
    const controls = [
      button('批准（只读）', review('approve', 'read'), 'primary'),
      button('批准（面板管理）', review('approve', 'manage')),
      button('拒绝', review('deny')),
    ];
    if (verificationUrl) {
      controls.push({ tag: 'button', text: { tag: 'plain_text', content: '网页细选权限' }, size: 'small', behaviors: [{ type: 'open_url', default_url: verificationUrl }] });
    }
    elements.push(buttons(controls));
  }
  return card(headerText, elements, { template });
}

function pairApprovalHtml({ info, workspaces = [], coldStart = false, relayOrigin = '' }) {
  if (!info) {
    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>配对链接已失效 · my-agents</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0f1115;color:#e6e8ee;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px}main{max-width:460px;width:100%;background:#171a21;border:1px solid #2a303d;border-radius:16px;padding:28px}h1{margin:0 0 10px;font-size:20px}p{color:#9aa4b2;line-height:1.6;margin:0}</style></head>
<body><main><h1>配对链接无效或已过期</h1><p>这个一次性授权链接已超过 10 分钟或已被处理。请让外部 Agent 重新生成一条连接链接。</p></main></body></html>`;
  }
  const cmd = `npx -y @13days/my-agents up --pair ${info.userCode}${relayOrigin ? ` --relay ${relayOrigin}` : ''}`;
  const projectOptions = workspaces.map(w => `<option value="${esc(w.id)}">${esc(w.name || w.id)}</option>`).join('');
  const statusNote = info.status === 'approved' ? '该连接请求已批准，可以关闭此页面。' : info.status === 'denied' ? '该连接请求已拒绝。' : '';
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>批准外部 Agent 接入 · my-agents</title>
<style>
*{box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#0f1115;color:#e6e8ee;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:20px}
main{max-width:540px;width:100%;background:#171a21;border:1px solid #2a303d;border-radius:16px;padding:28px;box-shadow:0 20px 50px rgba(0,0,0,.4)}
h1{margin:0 0 6px;font-size:20px}
.sub{color:#9aa4b2;font-size:14px;margin:0 0 18px;line-height:1.5}
.code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:28px;letter-spacing:.14em;text-align:center;background:#0f131a;border:1px solid #2f3747;border-radius:12px;padding:14px;margin:14px 0 18px;color:#7cc4ff}
.meta{font-size:13px;color:#aeb7c4;display:grid;gap:6px;margin-bottom:18px}
.box{background:#12161e;border:1px solid #262d3b;border-radius:12px;padding:16px;margin-top:16px}
.box h2{margin:0 0 8px;font-size:15px}
label{display:block;font-size:13px;color:#aeb7c4;margin:10px 0 4px}
select{width:100%;padding:9px 10px;border-radius:8px;border:1px solid #303849;background:#0f131a;color:#e6e8ee;font-size:14px}
.row{display:flex;gap:10px;margin-top:16px;flex-wrap:wrap}
button{cursor:pointer;border:1px solid #353f52;background:#222836;color:#e6e8ee;padding:10px 16px;border-radius:9px;font-size:14px;font-weight:500}
button.primary{background:#2f6feb;border-color:#2f6feb;color:#fff}
button.danger{background:#2d1a1f;border-color:#69303b;color:#ff8f9b}
button:disabled{opacity:.5;cursor:not-allowed}
pre{margin:8px 0 0;padding:10px 12px;background:#0b0e14;border:1px solid #262d3b;border-radius:8px;overflow:auto;font-size:12.5px;color:#cde4ff;white-space:pre-wrap;word-break:break-all}
.status{margin-top:14px;font-size:14px;min-height:20px}
.ok{color:#5ad48f}.err{color:#ff8f9b}
</style></head>
<body><main>
  <h1>${esc(info.name)} 请求连接 my-agents</h1>
  <p class="sub">请确认下方的核对码与外部 Agent 发出的一致。确认后无需复制粘贴，对方会自动完成连接。</p>
  <div class="code">${esc(info.userCode)}</div>
  <div class="meta">
    ${info.clientHost ? `<div>来源主机：<strong>${esc(info.clientHost)}</strong></div>` : ''}
    ${info.remoteAddress ? `<div>来源地址：<strong>${esc(info.remoteAddress)}</strong></div>` : ''}
    <div>有效期：约 ${Math.max(1, Math.ceil((info.expiresIn || 600) / 60))} 分钟</div>
  </div>
  ${statusNote ? `<p class="status ok">${esc(statusNote)}</p>` : `
  ${coldStart ? `<section class="box">
    <h2>还没有安装 my-agents？（新电脑一键接入）</h2>
    <p class="sub" style="margin-bottom:8px">在你自己的电脑终端里运行这一行，会自动安装、启动面板并完成配对，不需要手动找 IP 或复制配对码：</p>
    <pre id="cmd">${esc(cmd)}</pre>
    <div class="row"><button type="button" class="primary" id="copy">复制这一行命令</button></div>
  </section>` : ''}
  <section class="box">
    <h2>${coldStart ? '已经在这台面板上登录了？直接点批准' : '选择授权范围并批准'}</h2>
    <label for="role">授权级别</label>
    <select id="role">
      <option value="read"${info.requestedRole === 'read' ? ' selected' : ''}>只读（查看任务与会话历史）</option>
      <option value="projects"${info.requestedRole === 'projects' ? ' selected' : ''}>所有项目协作（可在已配置项目中发任务和续聊）</option>
      ${workspaces.length ? `<option value="project"${info.requestedRole === 'project' ? ' selected' : ''}>单项目协作（仅限指定项目发任务）</option>` : ''}
      <option value="manage"${info.requestedRole === 'manage' ? ' selected' : ''}>面板管理（发任务、切路由、查报告等）</option>
    </select>
    <div id="ws-wrap" style="display:none">
      <label for="ws">允许的项目</label>
      <select id="ws">${projectOptions}</select>
    </div>
    <div class="row">
      <button type="button" class="primary" id="approve">批准连接</button>
      <button type="button" class="danger" id="deny">拒绝</button>
    </div>
    <div id="status" class="status" role="status"></div>
  </section>`}
</main>
<script>
const code = ${JSON.stringify(info.userCode)};
const copyBtn = document.getElementById('copy');
if (copyBtn) copyBtn.onclick = async () => {
  try { await navigator.clipboard.writeText(document.getElementById('cmd').textContent); copyBtn.textContent = '已复制，粘贴到终端回车即可'; }
  catch { copyBtn.textContent = '请手动选中上方命令复制'; }
};
const roleEl = document.getElementById('role'), wsWrap = document.getElementById('ws-wrap'), wsEl = document.getElementById('ws');
if (roleEl && wsWrap) {
  const sync = () => { wsWrap.style.display = roleEl.value === 'project' ? 'block' : 'none'; };
  roleEl.onchange = sync; sync();
}
async function submit(decision) {
  const status = document.getElementById('status');
  const approve = document.getElementById('approve'), deny = document.getElementById('deny');
  approve.disabled = deny.disabled = true;
  status.className = 'status'; status.textContent = '处理中…';
  try {
    const res = await fetch('/api/agent-auth/' + decision, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userCode: code, role: roleEl?.value || 'read', workspaceId: roleEl?.value === 'project' ? (wsEl?.value || '') : '' }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    status.className = 'status ok';
    status.textContent = decision === 'approve' ? '已批准！外部 Agent 正在自动完成连接，你可以关闭这个页面。' : '已拒绝本次连接请求。';
  } catch (e) {
    approve.disabled = deny.disabled = false;
    status.className = 'status err';
    status.textContent = e.message || '操作失败';
  }
}
document.getElementById('approve')?.addEventListener('click', () => submit('approve'));
document.getElementById('deny')?.addEventListener('click', () => submit('deny'));
</script></body></html>`;
}

module.exports = { pairApprovalCard, pairApprovalHtml };
