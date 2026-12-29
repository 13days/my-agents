function createSuperagentDock({api,rt,finder,current,foreground,search,title,submit}) {
  const dock=document.querySelector('#superagent-dock'), trigger=document.querySelector('#superagent-open');
  const get=selector=>dock.querySelector(selector);
  const input=get('[data-sa-input]'), status=get('[data-sa-status]'), local=get('[data-sa-local]'), ai=get('[data-sa-model]');
  const pick=get('[data-sa-pick]'), fresh=get('[data-sa-new]'), send=get('[data-sa-send]'), dismiss=get('[data-sa-close]');
  let generation=0, timer, controller, model, fixed, selecting=false, activeSend=null, ranked=[], painted='';
  const newName=()=>rt('新对话','New chat','新規会話');
  const name=choice=>choice.action==='new'?newName():(choice.title || title(choice.id));
  const labels={
    keyword:()=>rt('关键词','Match','キーワード'),related:()=>rt('话题相关','Related','関連'),
    current:()=>rt('当前','Current','現在'),recent:()=>rt('最近','Recent','最近'),
  };
  function invalidate(){
    generation++; clearTimeout(timer);controller?.abort();controller=null;
  }
  function select(choice){
    const sendNow=selecting;
    invalidate();selecting=false;fixed=choice;model=null;ai.replaceChildren();
    status.textContent=rt('已选','Selected','選択済み')+' · '+name(choice);
    if (sendNow) deliver();else input.focus();
  }
  function chip(choice,label){
    const button=document.createElement('button'), source=document.createElement('small');
    button.type='button';button.className='btn sa-chip';source.textContent=label;
    button.append(source,document.createTextNode(name(choice)));button.title=[choice.project,name(choice)].filter(Boolean).join(' / ');
    button.onclick=()=>select(choice);return button;
  }
  function refresh(){
    if(dock.hidden||selecting||activeSend)return;
    ranked=search(input.value,foreground());
    const shown=ranked.slice(0,2);
    for(const candidate of [ranked.find(h=>h.source==='related'),ranked.find(h=>h.source==='recent')]){
      if(candidate&&!shown.includes(candidate))shown.push(candidate);
    }
    if(shown.length<3)for(const h of ranked.slice(0,3))if(!shown.includes(h))shown.push(h);
    const signature=JSON.stringify(shown.map(h=>[h.id,h.title,h.project,h.source]));
    if(signature===painted)return;
    painted=signature;
    local.replaceChildren(...shown.map(h=>chip({...h,action:'existing'},labels[h.source]())));
    if(!shown.length)local.append(chip({action:'new'},rt('去向','Destination','送信先')));
  }
  function choose(){
    invalidate();
    const draft=input.value, shouldSend=selecting;
    finder.pick(id=>{
      if(dock.hidden||draft!==input.value)return;
      selecting=shouldSend;select(id?{action:'existing',id}:{action:'new'});
    });
  }
  async function recommend(){
    if(controller || !input.value.trim() || fixed)return;
    clearTimeout(timer);
    const version=generation, view=current(), request=controller=new AbortController();
    try{
      const choice=await api('POST','superagent/route',{prompt:input.value.trim(),foreground:view.id,
        context:view.context,shortlist:ranked.slice(0,16).map(h=>h.id)},{signal:request.signal});
      if(version!==generation||fixed||dock.hidden||foreground()!==view.id)return;
      model={...choice,foreground:view.id};
      if(choice.action!=='ask')ai.replaceChildren(chip(choice,'AI'));
      if(!selecting)status.textContent=choice.reason||'';
    }catch{
      if(version===generation)status.textContent=rt('AI 暂不可用，可直接选择上方会话','AI unavailable. Choose a suggestion above.','AI は利用できません。上の候補から選べます');
    }
  }
  function changed(event){
    invalidate();model=null;selecting=false;ai.replaceChildren();refresh();
    send.disabled=!input.value.trim();
    status.textContent=fixed?rt('已选','Selected','選択済み')+' · '+name(fixed):'';
    if(!fixed&&!dock.hidden&&input.value.trim()&&!event?.isComposing)timer=setTimeout(recommend,350);
  }
  async function deliver(){
    if(activeSend||!input.value.trim()||dock.hidden)return;
    const top=ranked[0], resolved=model?.foreground===foreground()?model:null;
    const choice=fixed || resolved || (top?.confident?{...top,action:'existing'}:null);
    if(!choice||choice.action==='ask'){
      selecting=true;status.textContent=rt('选一个去向，即可发送','Choose a destination to send','送信先を選ぶと送信します');
      if(!resolved)recommend();
      return;
    }
    invalidate();
    const version=generation,text=input.value,attempt={};activeSend=attempt;input.readOnly=true;
    try{
      await submit(choice,text,()=>!dock.hidden&&version===generation&&input.value===text,()=>{
        activeSend=null;input.readOnly=false;input.value='';fixed=null;changed();input.focus();
      });
    }catch(error){if(version===generation)status.textContent=error.message;}
    finally{if(activeSend===attempt){input.readOnly=false;activeSend=null;}}
  }
  function close(){invalidate();selecting=false;fixed=null;dock.hidden=true;document.body.classList.remove('superagent-active');trigger.setAttribute('aria-expanded','false');}
  trigger.onclick=()=>{
    if(!dock.hidden){close();return;}
    dock.hidden=false;document.body.classList.add('superagent-active');trigger.setAttribute('aria-expanded','true');
    document.body.dataset.libraryOpen='false';
    pick.textContent=rt('选择会话','Choose chat','会話を選択');fresh.textContent=newName();dismiss.setAttribute('aria-label',rt('关闭','Close','閉じる'));
    input.placeholder=rt('交给 Superagent…','Ask Superagent…','Superagent に依頼…');input.setAttribute('aria-label',input.placeholder);
    send.setAttribute('aria-label',rt('发送','Send','送信'));changed();input.focus();
  };
  input.oninput=changed;input.addEventListener('compositionend',changed);
  input.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229)return;
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();e.stopPropagation();choose();}
    if(e.key==='Enter'&&!e.shiftKey&&(!matchMedia('(pointer:coarse)').matches||e.ctrlKey||e.metaKey)){e.preventDefault();deliver();}
  };
  dismiss.onclick=close;fresh.onclick=()=>select({action:'new'});pick.onclick=choose;send.onclick=deliver;
  return {close,refresh};
}
