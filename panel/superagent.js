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
        return {id:row.id,title:row.title,project:row.project,last:row.last,score,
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
  return {createIndex,createLiveSearch,destinations};
});

function createSuperagentDock({api,rt,finder,current,foreground,search,title,activate,ensureForm,results}) {
  const dock=document.querySelector('#superagent-dock'), trigger=document.querySelector('#superagent-open');
  const get=selector=>dock.querySelector(selector), input=()=>document.querySelector('#chat-prompt');
  const local=get('[data-sa-local]'), status=get('[data-sa-status]'), inbox=get('[data-sa-results]');
  const pick=get('[data-sa-pick]'), fresh=get('[data-sa-new]'), dismiss=get('[data-sa-close]');
  const labels={
    ai:()=>rt('AI 推荐','AI pick','AI 推奨'),manual:()=>rt('已锁定','Pinned','固定'),high:()=>rt('高匹配','Strong','高一致'),
    match:()=>rt('关键词','Match','キーワード'),related:()=>rt('相关','Related','関連'),
    recent:()=>rt('最近','Recent','最近'),
  };
  const name=row=>row.action==='new'?fresh.textContent:
    String(row.title||title(row.id)).replace(/<forwarded_messages>[\s\S]*/i,rt('转发消息','Forwarded messages','転送メッセージ')).slice(0,80);
  let origin, fixed, model, candidates=[], ranked=[], generation=0, timer, delay, request, switching, composing=false, sending=false;
  function cancel(){
    generation++; clearTimeout(timer);clearTimeout(delay);request?.abort();switching?.abort();
    request=switching=null;
  }
  function mount(){
    const form=document.querySelector('#chat-form');
    if(!form||dock.hidden)return;
    form.insertBefore(dock,form.querySelector('#chat-attachment-count'));
    if(!switching&&!sending){fixed=model=null;origin=current();changed();updateResults();}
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
    const rows=results(), signature=JSON.stringify(rows);
    if(inbox.dataset.key===signature)return;
    inbox.dataset.key=signature;
    inbox.replaceChildren(...rows.map(row=>chip(row,rt('有结果','Finished','終了'),false,()=>select(row))));
  }
  function target(){
    const first=candidates[0];
    return first?.confidence==='recent'?null:first;
  }
  function refresh(){
    if(dock.hidden||sending||!input())return;
    get('[data-sa-auto]').setAttribute('aria-pressed',String(!fixed));
    ranked=search(input().value,origin.id);
    candidates=SuperagentSearch.destinations(ranked,model,fixed);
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
    switching?.abort();
    const token=switching=new AbortController();
    status.textContent=rt('切换中…','Opening…','切替中…');
    try{
      await activate(row,token.signal);
      if(token.signal.aborted)return false;
      status.textContent='';
      updateResults();
      return (row.id||'')===foreground();
    }catch(error){
      if(!token.signal.aborted)status.textContent=error.message;
      return false;
    }finally{if(switching===token)switching=null;}
  }
  function select(row){
    if(sending||dock.hidden)return;
    cancel();fixed=row;model=null;status.textContent='';refresh();input()?.focus({preventScroll:true});
  }
  async function recommend(){
    const version=generation;
    request=new AbortController();
    try{
      const choice=await api('POST','superagent/route',{prompt:input().value.trim().slice(0,8000),foreground:origin.id,
        context:origin.context,shortlist:ranked.slice(0,16).map(h=>h.id)},{signal:request.signal});
      if(version!==generation||fixed||dock.hidden)return;
      if(!['existing','new'].includes(choice.action))return;
      if((target()?.id||'')!==(choice.id||'')){switching?.abort();switching=null;status.textContent='';}
      model=choice;refresh();
    }catch{/* Local suggestions remain usable when the model is offline. */}
  }
  function changed(){
    if(dock.hidden||!input())return;
    cancel();model=null;status.textContent='';refresh();
    if(!fixed&&!composing&&input().value.trim())timer=setTimeout(recommend,350);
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
    cancel();fixed=model=null;composing=false;dock.hidden=true;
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
  document.addEventListener('compositionstart',e=>{if(!dock.hidden&&e.target.id==='chat-prompt'){composing=true;cancel();}});
  document.addEventListener('compositionend',e=>{if(e.target.id==='chat-prompt'){composing=false;changed();}});
  document.addEventListener('input',e=>{if(e.target.id==='chat-prompt')changed();});
  document.addEventListener('keydown',e=>{
    if(!dock.hidden&&e.target.id==='chat-prompt'&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){
      e.preventDefault();e.stopPropagation();pick.click();
    }
  },true);
  dismiss.onclick=close;fresh.onclick=()=>select({action:'new'});
  pick.onclick=()=>finder.pick(id=>select(id?{action:'existing',id}:{action:'new'}));
  get('[data-sa-auto]').onclick=()=>{fixed=null;origin=current();changed();};
  return {close,refresh,mount,submit,updateResults};
}
