function createSuperagentDock({api,rt,finder,current,title,submit}) {
  const dock=document.querySelector('#superagent-dock'), trigger=document.querySelector('#superagent-open');
  const input=dock.querySelector('[data-sa-input]'), status=dock.querySelector('[data-sa-status]');
  const pick=dock.querySelector('[data-sa-pick]'), fresh=dock.querySelector('[data-sa-new]');
  const send=dock.querySelector('[data-sa-send]'), dismiss=dock.querySelector('[data-sa-close]');
  let generation=0, timer, controller, analysis, result, fixed, activeSend=null;
  const newName=()=>rt('新对话','New chat','新規会話');
  function invalidate() {
    generation++;clearTimeout(timer);controller?.abort();controller=null;analysis=null;result=null;
  }
  function render(choice) {
    if (!choice) return;
    const name=choice.action==='existing'?(choice.title||title(choice.id)):choice.action==='new'?newName():rt('请选择会话','Choose a chat','会話を選択');
    status.textContent=[name,choice.reason].filter(Boolean).join(' · ');
  }
  function pin(choice) {invalidate();fixed=choice;render(fixed);input.focus();}
  function choose(sendAfter=false) {
    // Invalidate an outstanding Enter before a manual picker takes focus.
    invalidate();
    const original=input.value;
    finder.pick(id=>{
      pin(id?{action:'existing',id}:{action:'new'});
      if (sendAfter && input.value===original && !dock.hidden) deliver();
    });
  }
  function recommend() {
    if (fixed || !input.value.trim()) return Promise.resolve(fixed);
    if (analysis) return analysis;
    clearTimeout(timer);
    const version=generation, view=current(), request=controller=new AbortController();
    status.textContent=rt('模型正在判断去向…','Finding the right chat…','モデルが送信先を判定中…');
    analysis=api('POST','superagent/route',{prompt:input.value.trim(),foreground:view.id,context:view.context},{signal:request.signal})
      .then(choice=>{
        if (version!==generation || dock.hidden) return null;
        if (current().id!==view.id) { invalidate(); status.textContent=rt('会话已切换，请重新判断','Chat changed. Recheck the destination.','会話が変わりました。再判定してください');return null; }
        result={...choice,foreground:view.id};render(result);return result;
      }).catch(()=>{
        if (version===generation) {analysis=null;status.textContent=rt('模型暂不可用，可手选会话或新建','Model unavailable. Choose a chat or start a new one.','モデルを利用できません。会話を選択または新規作成してください');}
        return null;
      });
    return analysis;
  }
  function changed(event) {
    invalidate();
    send.disabled=!input.value.trim();
    if (fixed) return render(fixed);
    status.textContent='';
    if (!dock.hidden && input.value.trim() && !event?.isComposing) timer=setTimeout(recommend,650);
  }
  async function deliver() {
    if (activeSend || !input.value.trim()) return;
    if (!fixed && result && result.foreground!==current().id) invalidate();
    const version=generation, text=input.value;
    const attempt={};activeSend=attempt;
    try {
      const choice=fixed || result || await recommend();
      if (version!==generation || !choice || dock.hidden) return;
      if (choice.action==='ask') {choose(true);return;}
      input.readOnly=true;
      const valid=()=>!dock.hidden && version===generation && input.value===text;
      let created=false;
      const delivery=submit(choice,text,valid,()=>{
        created=true;input.value='';fixed=null;changed();input.readOnly=false;activeSend=null;input.focus();
      });
      // sendChat can continue observing a long-lived run after local submission.
      await delivery.catch(error=>{if (!created && version===generation) status.textContent=error.message;});
    } finally {if (activeSend===attempt) { input.readOnly=false;activeSend=null; }}
  }
  function close(){invalidate();dock.hidden=true;document.body.classList.remove('superagent-active');trigger.setAttribute('aria-expanded','false');}
  trigger.onclick=()=>{
    if(!dock.hidden){close();return;}
    dock.hidden=false;document.body.classList.add('superagent-active');trigger.setAttribute('aria-expanded','true');
    document.body.dataset.libraryOpen='false';
    pick.textContent=rt('选择会话','Choose chat','会話を選択');fresh.textContent=newName();dismiss.setAttribute('aria-label',rt('关闭','Close','閉じる'));
    input.placeholder=rt('交给 Superagent…','Ask Superagent…','Superagent に依頼…');input.setAttribute('aria-label',input.placeholder);
    send.setAttribute('aria-label',rt('发送','Send','送信'));changed();input.focus();
  };
  input.oninput=changed;input.oncompositionend=changed;
  input.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229)return;
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();e.stopPropagation();choose();}
    if(e.key==='Enter'&&!e.shiftKey&&(!matchMedia('(pointer:coarse)').matches||e.ctrlKey||e.metaKey)){e.preventDefault();deliver();}
  };
  dismiss.onclick=close;fresh.onclick=()=>pin({action:'new'});pick.onclick=()=>choose();send.onclick=deliver;
  return {close};
}
