// Local relevance feedback uses co-occurring terms in the user's own titles, tags and prompts.
(function(root, factory) {
  if (typeof module === 'object' && module.exports) module.exports=factory();
  else root.SuperagentSearch=factory();
})(globalThis, function() {
  const normalize=s=>String(s||'').normalize('NFKC').toLowerCase().trim();
  function words(s) {
    const terms=new Set();
    for (const [word] of normalize(s).matchAll(/[\p{Script=Han}]+|[\p{L}\p{N}]+/gu)) {
      if (!/^\p{Script=Han}/u.test(word) || word.length===1) terms.add(word);
      else for (let i=0;i<word.length-1;i++) terms.add(word.slice(i,i+2));
    }
    return terms;
  }
  function createIndex(rows) {
    const frequency=new Map();
    const docs=rows.map(row=>{
      const terms=new Map();
      for (const [value,weight] of [[row.title,4],[(row.tags||[]).join(' '),3],[row.project,2],[row.latest,1]]) {
        for (const t of words(value)) terms.set(t,(terms.get(t)||0)+weight);
      }
      for (const t of terms.keys()) frequency.set(t,(frequency.get(t)||0)+1);
      return {row,terms,title:normalize(row.title)};
    });
    const postings=new Map(), n=docs.length;
    for (const doc of docs) {
      let norm=0;
      for (const [t,tf] of doc.terms) {
        const w=Math.log1p(tf)*Math.log1p(n/frequency.get(t));
        doc.terms.set(t,w); norm+=w*w;
      }
      for (const [t,w] of doc.terms) {
        const unit=w/Math.sqrt(norm);
        doc.terms.set(t,unit);
        if (!postings.has(t)) postings.set(t,[]);
        postings.get(t).push([doc,unit]);
      }
    }
    return {search(text,foreground='') {
      const q=normalize(text).slice(0,1200), direct=new Map(), related=new Map(), expansion=new Map();
      for (const t of words(q)) for (const [doc,w] of postings.get(t)||[]) direct.set(doc,(direct.get(doc)||0)+w);
      for (const doc of docs) if (doc.title.length>=2 && q.includes(doc.title)) direct.set(doc,(direct.get(doc)||0)+4);
      const seeds=[...direct].sort((a,b)=>b[1]-a[1]).slice(0,3);
      for (const [doc,score] of seeds) for (const [term,w] of doc.terms) {
        if (frequency.get(term)>1) expansion.set(term,(expansion.get(term)||0)+w*score/seeds[0][1]);
      }
      for (const [t,weight] of [...expansion].sort((a,b)=>b[1]-a[1]).slice(0,24))
        for (const [doc,w] of postings.get(t)) related.set(doc,(related.get(doc)||0)+weight*w);
      const sorted=docs.map(doc=>{
        const match=direct.get(doc)||0, similarity=related.get(doc)||0;
        const source=match?'keyword':similarity>0.03?'related':doc.row.id===foreground?'current':'recent';
        return {...doc.row,source,score:match+(source==='related'||match?Math.min(0.75,similarity):0),confident:false};
      }).sort((a,b)=>b.score-a.score || Number(b.id===foreground)-Number(a.id===foreground) || b.last-a.last);
      const top=sorted[0];
      if (top && top.source==='keyword' && normalize(top.title).length>=2 && q.includes(normalize(top.title)) &&
          top.score-(sorted[1]?.score||0)>1) top.confident=true;
      return sorted;
    }};
  }
  // Paint recent and literal matches synchronously. Build the larger term vectors
  // in a worker so the first keystroke never pays the cost of indexing the library.
  function createLiveSearch(changed) {
    let worker, rows=[], version=0, serial=0, lastQuery, ready, localIndex;
    function request(text,foreground) {
      const key=JSON.stringify([text,foreground]);
      if (lastQuery!==key) {
        lastQuery=key;ready=null;serial++;
        worker?.postMessage({type:'search',version,serial,text,foreground});
      }
      if (ready) return ready;
      if (localIndex) return localIndex.search(text,foreground);
      const q=normalize(text), terms=[...words(q.slice(0,1200))].slice(0,64);
      return rows.map(row=>{
        const exact=row.normalTitle.length>=2 && q.includes(row.normalTitle);
        let score=exact?8:0;
        for(const t of terms) if(row.haystack.includes(t))score++;
        return {id:row.id,title:row.title,project:row.project,last:row.last,running:row.running,score,
          source:score?'keyword':row.id===foreground?'current':'recent',confident:exact};
      }).sort((a,b)=>b.score-a.score||Number(b.id===foreground)-Number(a.id===foreground)||b.last-a.last)
        .map((r,i,all)=>({...r,confident:i===0&&r.confident&&r.score-(all[1]?.score||0)>1}));
    }
    function fallback() {
      worker?.terminate();worker=null;
      const revision=version;
      setTimeout(()=>{if(version===revision){localIndex=createIndex(rows);changed();}},30);
    }
    function update(next) {
      version++;lastQuery=null;ready=null;localIndex=null;
      rows=next.map(row=>({...row,normalTitle:normalize(row.title),
        haystack:normalize([row.title,row.project,row.latest,...(row.tags||[])].join(' '))}));
      try {
        if(!worker){
          worker=new Worker('/panel/superagent.js');
          worker.onerror=fallback;
          worker.onmessage=({data})=>{
            if(data.version!==version||data.serial!==serial)return;
            ready=data.hits;changed();
          };
        }
        worker.postMessage({type:'index',version,rows:next});
      } catch {fallback();}
    }
    return {update,search:request};
  }
  if(typeof WorkerGlobalScope!=='undefined' && globalThis instanceof WorkerGlobalScope){
    let index,revision;
    globalThis.onmessage=({data})=>{
      if(data.type==='index'){index=createIndex(data.rows);revision=data.version;}
      else if(data.type==='search'&&index&&data.version===revision){
        const hits=index.search(data.text,data.foreground);
        const pool=new Set(hits.slice(0,24));
        for(const row of [...hits].sort((a,b)=>b.last-a.last).slice(0,6))pool.add(row);
        const current=hits.find(row=>row.id===data.foreground);if(current)pool.add(current);
        for(const source of ['recent','related']){
          const extra=hits.find(row=>row.source===source);
          if(extra)pool.add(extra);
        }
        globalThis.postMessage({version:revision,serial:data.serial,hits:[...pool]});
      }
    };
  }
  function destinations(hits,model,fixed){
    const result=new Map();
    function add(row,confidence){
      if(!row || row.action==='ask')return;
      const key=row.id||'';
      if(!result.has(key))result.set(key,{action:'existing',...row,confidence});
    }
    add(fixed,'manual');
    add(model,model?.id && hits[0]?.id===model.id && hits[0].source==='keyword'?'high':'ai');
    for(const row of hits){
      add(row,row.confident?'high':row.source==='keyword'?'match':row.source==='related'?'related':'recent');
      if(result.size>=4)break;
    }
    return [...result.values()];
  }
  function isFollowup(text){
    return /^(?:(?:现在|那|这个|那个|刚刚|刚才|这边|项目|任务)*(?:(?:改|写|搞|弄|做|修|编译|处理|优化|完成|跑|执行|更新|发布|部署|测试|验证)(?:好|完|完毕|成功)?(?:了没|了吗|没|了么|了嘛|了吗呀|怎么样)|怎么样了?|怎样了?|好了吗|有进展吗|继续|进度如何|什么情况|然后呢|再试试|再看看|还在吗)|any updates?|done yet|continue|how is it going)$/i.test(text.trim().replace(/[?？。！!…]+$/,''));
  }
  function routeChoices(hits,text,origin,model,fixed,settled){
    const current=hits.find(r=>r.id===origin);
    const cutoff=Date.now()-48*3600000;
    const recent=hits.filter(r=>r.last>cutoff).sort((a,b)=>Number(!!b.running)-Number(!!a.running)||b.last-a.last);
    const anchor=origin&&(!current?.last||current.last>cutoff)?{id:origin}:recent[0];
    const continuation=isFollowup(text)&&anchor;
    const top=settled || (continuation&&{...continuation,confidence:'context'}) || (hits[0]?.confident&&{...hits[0],confidence:'high'});
    const rows=destinations(hits,model,fixed||top);
    if(!fixed&&top)rows[0].confidence=top.confidence;
    return rows;
  }
  return {createIndex,createLiveSearch,destinations,routeChoices,isFollowup};
});

function createSuperagentDock({api,rt,finder,current,foreground,search,title,activate,ensureForm,results}) {
  const dock=document.querySelector('#superagent-dock'), trigger=document.querySelector('#superagent-open');
  const get=selector=>dock.querySelector(selector), input=()=>document.querySelector('#chat-prompt');
  const local=get('[data-sa-local]'), status=get('[data-sa-status]'), inbox=get('[data-sa-results]');
  const pick=get('[data-sa-pick]'), fresh=get('[data-sa-new]'), dismiss=get('[data-sa-close]');
  const labels={
    context:()=>rt('接着聊','Follow-up','続き'),ai:()=>rt('AI 推荐','AI pick','AI 推奨'),manual:()=>rt('已锁定','Pinned','固定'),high:()=>rt('高匹配','Strong','高一致'),
    match:()=>rt('关键词','Match','キーワード'),related:()=>rt('相关','Related','関連'),
    recent:()=>rt('最近','Recent','最近'),
  };
  const name=row=>row.action==='new'?fresh.textContent:
    String(row.title||title(row.id)).replace(/<forwarded_messages>[\s\S]*/i,rt('转发消息','Forwarded messages','転送メッセージ')).slice(0,80);
  let settled, origin, fixed, model, candidates=[], ranked=[], generation=0, timer, delay, request, switching, composing=false, sending=false;
  const ghost=document.createElement('button');
  ghost.type='button';ghost.className='sa-next';ghost.hidden=true;
  const phrase=document.createElement('span'), key=document.createElement('kbd');
  key.textContent='Tab';ghost.append(phrase,key);
  let hintKey='', hintTimer, hintRequest, dismissed='', previousHint;
  function resetHint(){
    clearTimeout(hintTimer);hintRequest?.abort();hintRequest=null;hintKey='';
    ghost.hidden=true;
  }
  function nextMessage(){
    const box=input();
    if(dock.hidden||!box||box.value||switching||sending||composing||document.hidden){resetHint();return;}
    const view=current(), last=view.context.at(-1);
    if(!view.id||view.busy||last?.role!=='assistant'){resetHint();return;}
    const fingerprint=JSON.stringify([view.id,view.context]);
    if(fingerprint===hintKey||dismissed===fingerprint)return;
    resetHint();hintKey=fingerprint;
    const show=text=>{
      if(!text||hintKey!==fingerprint||box!==input()||box.value||current().busy||foreground()!==view.id)return;
      previousHint={fingerprint,text};phrase.textContent=text;ghost.title=text;ghost.hidden=false;
    };
    if(previousHint?.fingerprint===fingerprint){show(previousHint.text);return;}
    // Keep a relevant, non-authorizing fallback when the model is unreachable.
    const fallback=()=>{
      if(/失败|未完成|报错|错误|failed|error/i.test(last.text))show(rt('具体卡在哪里，下一步怎么排查？','What went wrong and how can we diagnose it?','原因と調査方法を教えてください'));
      else if(/测试|验证|修复|更新|完成|实现|fixed|implemented|tested/i.test(last.text))show(rt('怎么验证这次改动？','How can I verify the changes?','変更を確認する方法は？'));
    };
    hintTimer=setTimeout(async()=>{
      if(document.hidden||box!==input()||box.value||current().busy){resetHint();return;}
      const controller=hintRequest=new AbortController();
      try{
        const result=await api('POST','superagent/route',{mode:'suggest',context:view.context},{signal:controller.signal});
        if(controller.signal.aborted)return;
        if(typeof result.suggestion==='string')show(result.suggestion.trim().slice(0,120));
        else fallback();
      }catch{if(!controller.signal.aborted)fallback();}
    },650);
  }
  function accept(){
    const box=input();
    if(ghost.hidden||!box||box.value||composing)return;
    const view=current();
    if(view.busy||hintKey!==JSON.stringify([view.id,view.context])){resetHint();return;}
    box.value=phrase.textContent;box.focus({preventScroll:true});box.setSelectionRange(box.value.length,box.value.length);
    select({action:'existing',id:view.id});
    box.dispatchEvent(new Event('input',{bubbles:true}));
  }
  ghost.onclick=accept;
  function cancel(){
    generation++; clearTimeout(timer);clearTimeout(delay);request?.abort();switching?.abort();
    request=switching=null;
  }
  function mount(){
    const form=document.querySelector('#chat-form');
    if(!form||dock.hidden)return;
    resetHint();form.querySelector('.composer-line').append(ghost);
    form.insertBefore(dock,form.querySelector('#chat-attachment-count'));
    if(!switching&&!sending){settled=fixed=model=null;origin=current();changed();updateResults();}
  }
  function chip(row,label,selected,click){
    const button=document.createElement('button'), text=document.createElement('span'), hint=document.createElement('small');
    button.type='button';button.className='sa-chip';button.setAttribute('aria-pressed',String(selected));
    text.textContent=name(row);hint.textContent=label;
    button.append(text,hint);button.title=[row.project,text.textContent].filter(Boolean).join(' / ');
    button.onclick=click;return button;
  }
  function updateResults(){
    if(dock.hidden)return;
    nextMessage();
    const rows=results(), signature=JSON.stringify(rows);
    if(inbox.dataset.key===signature)return;
    inbox.dataset.key=signature;
    inbox.replaceChildren(...rows.map(row=>chip(row,rt('有结果','Finished','終了'),false,()=>select(row))));
  }
  function target(){
    const first=candidates[0];
    return ['high','manual','ai','context'].includes(first?.confidence)?first:null;
  }
  function refresh(){
    if(dock.hidden||sending||!input())return;
    get('[data-sa-auto]').setAttribute('aria-pressed',String(!fixed));
    ranked=search(input().value,origin.id);
    candidates=SuperagentSearch.routeChoices(ranked,input().value,origin.id,model,fixed,settled);
    const selected=target(), signature=JSON.stringify(candidates.map(r=>[r.id,name(r),r.confidence]));
    if(local.dataset.key!==signature){
      local.dataset.key=signature;
      local.replaceChildren(...candidates.map(row=>chip(row,labels[row.confidence](),selected===row,()=>select(row))));
      local.scrollLeft=0;
    }
    clearTimeout(delay);
    if(selected && (selected.id||'')!==foreground()&&!composing&&!switching)
      delay=setTimeout(()=>follow(selected),fixed?0:250);
  }
  async function follow(row){
    if((row.id||'')===foreground())return true;
    resetHint();switching?.abort();
    const token=switching=new AbortController();
    status.textContent=rt('切换中…','Opening…','切替中…');
    try{
      await activate(row,token.signal);
      if(token.signal.aborted)return false;
      if(!fixed&&input()?.value.trim()&&(row.id||'')===foreground())settled={...row,prefix:input().value.trim()};
      status.textContent='';
      updateResults();
      return (row.id||'')===foreground();
    }catch(error){
      if(!token.signal.aborted)status.textContent=error.message;
      return false;
    }finally{if(switching===token){switching=null;nextMessage();}}
  }
  function select(row){
    if(sending||dock.hidden)return;
    cancel();settled=null;fixed=row;model=null;status.textContent='';refresh();input()?.focus({preventScroll:true});
  }
  async function recommend(){
    const version=generation;
    if(origin.id===foreground())origin=current();
    request=new AbortController();
    try{
      const choice=await api('POST','superagent/route',{prompt:input().value.trim().slice(0,8000),foreground:origin.id,
        context:origin.context,shortlist:ranked.slice(0,16).map(h=>h.id)},{signal:request.signal});
      if(version!==generation||fixed||dock.hidden)return;
      if(!['existing','new'].includes(choice.action))return;
      if(switching||settled)return;
      model=choice;refresh();
      if(target()?.confidence==='ai'&&(choice.id||'')===foreground())settled={...target(),prefix:input().value.trim()};
    }catch{/* Local suggestions remain usable when the model is offline. */}
  }
  function changed(){
    if(dock.hidden||!input())return;
    const text=input().value.trim();
    if(!text||!text.startsWith(settled?.prefix||''))settled=null;
    if(!text)origin=current();

    cancel();model=null;status.textContent='';refresh();
    nextMessage();
    if(!fixed&&!settled&&!composing&&input().value.trim()&&target()?.confidence!=='context')timer=setTimeout(recommend,350);
  }
  async function submit(mode,send){
    if(dock.hidden)return send(mode);
    if(sending||composing)return;
    const row=target(), draft=input().value;
    if(!row&&draft.trim()&&ranked.length){
      status.textContent=rt('请选择会话或新建','Choose a chat or start a new one','会話を選択または新規作成してください');
      return;
    }
    cancel();sending=true;
    const version=generation;
    let accepted=false;
    try{
      if(row&&!await follow(row))return;
      const valid=()=>!dock.hidden&&generation===version&&input()?.value===draft;
      if(valid())await send(mode,()=>{
        accepted=true;sending=false;
        queueMicrotask(()=>{if(!dock.hidden&&version===generation){fixed=model=null;origin=current();changed();}});
      },valid);
    }finally{
      if(!accepted){sending=false;if(version!==generation)refresh();}
    }
  }
  function close(){
    cancel();resetHint();fixed=model=null;composing=false;dock.hidden=true;
    document.body.classList.remove('superagent-active');trigger.setAttribute('aria-expanded','false');
  }
  trigger.onclick=()=>{
    if(!dock.hidden){close();return;}
    ensureForm();
    dock.hidden=false;document.body.classList.add('superagent-active');trigger.setAttribute('aria-expanded','true');
    document.body.dataset.libraryOpen='false';
    get('[data-sa-auto]').textContent=rt('自动','Auto','自動');
    pick.textContent=rt('选会话','Choose chat','会話を選択');fresh.textContent=rt('新对话','New chat','新規会話');
    dismiss.setAttribute('aria-label',rt('关闭','Close','閉じる'));
    mount();updateResults();input()?.focus({preventScroll:true});
  };
  // An explicit edit to a chat's execution settings binds the draft to that chat.
  document.addEventListener('pointerdown',e=>{
    if(!dock.hidden&&!fixed&&!sending&&e.target.closest('.composer-picker, #chat-settings-panel')){
      cancel();model=null;status.textContent='';
      fixed=foreground()?{action:'existing',id:foreground()}:{action:'new'};
      refresh();
    }
  },true);
  document.addEventListener('compositionstart',e=>{if(!dock.hidden&&e.target.id==='chat-prompt'){composing=true;resetHint();cancel();}});
  document.addEventListener('compositionend',e=>{if(e.target.id==='chat-prompt'){composing=false;changed();}});
  document.addEventListener('input',e=>{if(e.target.id==='chat-prompt')changed();});
  document.addEventListener('keydown',e=>{
    if(!ghost.hidden&&e.target.id==='chat-prompt'&&!e.isComposing&&!composing&&e.keyCode!==229&&!e.shiftKey&&!e.ctrlKey&&!e.metaKey&&!e.altKey){
      if(e.key==='Tab'){e.preventDefault();e.stopPropagation();accept();return;}
      if(e.key==='Escape'){e.preventDefault();dismissed=hintKey;resetHint();return;}
    }
    if(!dock.hidden&&e.target.id==='chat-prompt'&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
      e.preventDefault();e.stopPropagation();pick.click();
    }
  },true);
  document.addEventListener('visibilitychange',nextMessage);
  dismiss.onclick=close;fresh.onclick=()=>select({action:'new'});
  pick.onclick=()=>finder.pick(id=>select(id?{action:'existing',id}:{action:'new'}));
  get('[data-sa-auto]').onclick=()=>{settled=fixed=null;origin=current();changed();};
  return {close,refresh,mount,submit,updateResults};
}
