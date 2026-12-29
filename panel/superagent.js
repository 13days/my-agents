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
  return {createIndex,createLiveSearch};
});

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
