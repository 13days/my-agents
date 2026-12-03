// Owner-facing pairing. A secret is displayed only for the single issuance response.
window.openAgentAccess = async function ({ api, rt }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'session-dialog agent-access-dialog';
  dialog.setAttribute('aria-labelledby','agent-access-title');
  dialog.innerHTML = '<header><h3 id="agent-access-title"></h3><button type="button" data-close>×</button></header><form><label><span></span><input name="name" maxlength="80" required></label><label><span></span><select name="role"></select></label><label hidden><span></span><select name="project"></select></label><button class="btn" type="submit"></button></form><p data-host-hint></p><p data-status role="status"></p><section data-issued hidden><code></code><label><span></span><input readonly></label></section><section data-grants></section>';
  const get = sel => dialog.querySelector(sel), form = get('form');
  const label = (name,zh,en) => {form.elements[name].previousElementSibling.textContent=rt(zh,en);};
  get('h3').textContent=rt('连接外部 Agent','Connect an agent');
  get('[data-close]').ariaLabel=rt('关闭','Close');
  get('[data-close]').onclick=()=>dialog.close();
  dialog.addEventListener('close',()=>dialog.remove());
  label('name','Agent 名称','Agent name');label('role','授权范围','Access');label('project','项目','Project');
  form.elements.name.placeholder='release-helper';
  const roles={read:rt('只读对话与统计','Read chats and usage'),project:rt('指定项目的对话与执行','Run tasks in one project'),manage:rt('管理面板与执行任务','Manage the panel and run tasks')};
  for (const [id,text] of Object.entries(roles)) form.elements.role.add(new Option(text,id));
  const submit=get('button[type=submit]');
  submit.textContent=rt('生成配对码','Create pairing code');
  const status=get('[data-status]'), issued=get('[data-issued]');
  issued.querySelector('span').textContent=rt('配对码 · 10 分钟内可用一次','Pairing code · single use within 10 minutes');
  const project=form.elements.project;
  const setRole=()=>{
    project.parentElement.hidden=form.elements.role.value!=='project';
    project.required=!project.parentElement.hidden;
    status.textContent=project.required&&!project.options.length?rt('请先在连接电脑中添加项目。','Add a project under Computers first.'):'';
    submit.disabled=project.required&&!project.options.length;
  };
  form.elements.role.onchange=setRole;
  const list=get('[data-grants]');
  async function refresh(){
    const {grants,lanOrigin,loopback}=await api('GET','agent-access');
    if (['localhost','127.0.0.1','[::1]'].includes(location.hostname) && lanOrigin) panelAddress=lanOrigin;
    if (loopback) get('[data-host-hint]').textContent=rt('当前面板仅监听本机。外部电脑通过 SSH 隧道接入。','This panel listens on loopback. Use an SSH tunnel from the client.');
    list.replaceChildren();
    for(const row of grants){
      const line=document.createElement('div'), name=document.createElement('span'), remove=document.createElement('button');
      name.textContent=[row.name,roles[row.role],row.workspaceId,row.pairedAt?rt('已连接','Paired'):rt('待配对','Pending')].filter(Boolean).join(' · ');
      remove.className='btn'; remove.textContent=rt('撤销','Revoke');
      remove.onclick=async()=>{remove.disabled=true;try{await api('DELETE','agent-access/'+row.id);if(issued.dataset.id===row.id){issued.hidden=true;issued.querySelector('input').value='';}await refresh();}catch(e){status.textContent=e.message;remove.disabled=false;}};
      line.append(name,remove);list.append(line);
    }
  }
  form.onsubmit=async e=>{
    e.preventDefault();submit.disabled=true;status.textContent='';
    try{
      const row=await api('POST','agent-access/pair',{name:form.elements.name.value,role:form.elements.role.value,workspaceId:project.value});
      issued.hidden=false;issued.dataset.id=row.id;
      issued.querySelector('code').textContent='my-agents remote connect '+panelAddress;
      const value=issued.querySelector('input');value.value=row.code;value.focus();value.select();
      await refresh();
    }catch(error){status.textContent=error.message;}finally{submit.disabled=false;}
  };
  let panelAddress=location.origin;
  document.body.append(dialog);dialog.showModal();submit.disabled=true;
  try{
    const [ws]=await Promise.all([api('GET','workspaces'),refresh()]);
    for(const item of ws.config.projects)project.add(new Option(item.name,item.id));
    setRole();
  }catch(error){status.textContent=error.message;}
};
