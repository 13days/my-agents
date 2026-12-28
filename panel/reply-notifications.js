// Preferences and delivery are scoped to this browser and panel origin.
// The executor supplies a short-lived receipt, never the prompt or reply.
function createReplyNotifications({ api, tr, viewing, onChatPage, openDetail, engineLabel }) {
  const preference = 'panel-reply-notifications-v1';
  const historyKey = 'panel-reply-notices-seen-v1';
  const modes = ['off', 'background', 'all'];
  const read = (key, fallback) => {
    try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
  };
  const write = (key, value) => {
    try { localStorage.setItem(key,value); } catch { /* Current tab only. */ }
  };
  const savedMode = () => {
    const stored=read(preference,'off');
    return modes.includes(stored) ? stored : 'off';
  };
  let mode = savedMode();
  let since = Date.now(), timer, requesting = false, pending = false;
  const seen = new Set();
  const openNotices = new Set();
  const permission = () => window.isSecureContext && typeof window.Notification === 'function'
    ? Notification.permission : 'unavailable';
  const focused = () => !document.hidden && document.hasFocus();

  function paint() {
    const root = document.querySelector('#reply-notifications');
    if (!root) return;
    for (const button of root.querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed',String(button.dataset.mode === mode));
      button.disabled = requesting;
    }
    root.querySelector('[data-test-notice]').disabled = requesting || mode === 'off';
    const status = permission();
    root.querySelector('[role=status]').textContent = requesting
      ? tr('请在浏览器中允许通知。','Allow notifications in your browser.','ブラウザで通知を許可してください。')
      : mode === 'off'
      ? tr('开启后，点击通知可查看对应会话详情。','Click a notification to open the session details.','通知をクリックすると会話の詳細を開きます。')
      : status === 'granted'
      ? tr('已允许系统通知。点击通知查看会话详情。','System notifications allowed. Click one to open session details.','システム通知を許可済みです。クリックすると会話の詳細を開きます。')
      : status === 'denied'
      ? tr('浏览器已阻止系统通知，暂用页面右上角提醒。可在网站设置中允许通知。','Notifications blocked. Using in-page alerts. Allow notifications in site settings.','ブラウザで通知がブロックされています。ページ右上に表示します。サイト設定で許可できます。')
      : status === 'unavailable'
      ? tr('当前环境仅支持页面右上角提醒。系统通知需使用支持通知的浏览器，通过本机地址或 HTTPS 打开。','Using in-page alerts. System notifications require a supported browser on localhost or HTTPS.','ページ右上に表示します。システム通知には対応ブラウザと localhost または HTTPS が必要です。')
      : tr('尚未允许系统通知，暂用页面右上角提醒。再次选择通知方式可申请权限。','Using in-page alerts. Select a mode again to request permission.','ページ右上に表示します。通知方法を再選択して権限をリクエストできます。');
  }

  function card(title, body, activate) {
    let region = document.querySelector('.reply-notice-stack');
    if (!region) {
      region = document.createElement('div');
      region.className = 'reply-notice-stack';
      region.setAttribute('aria-live','polite');
      document.body.append(region);
    }
    const row = document.createElement('div'), button = document.createElement('button'), close = document.createElement('button');
    row.className = 'reply-notice';
    const heading = document.createElement('strong'), description = document.createElement('span');
    heading.textContent = title; description.textContent = body;
    button.type = close.type = 'button';
    button.dataset.openReply = '';
    button.append(heading,description);
    close.textContent = '×'; close.setAttribute('aria-label',tr('关闭通知','Dismiss notification','通知を閉じる'));
    close.onclick = () => row.remove();
    button.onclick = () => { row.remove(); activate(); };
    row.append(button,close);
    region.prepend(row);
    while (region.children.length > 3) region.lastElementChild.remove();
    const dismiss = () => setTimeout(()=>{
      if (row.isConnected && !document.hidden && !row.matches(':hover,:focus-within')) row.remove();
    },12000);
    if (document.hidden) document.addEventListener('visibilitychange',dismiss,{once:true});
    else dismiss();
  }

  function show(reply) {
    const title = reply ? engineLabel(reply.engine)+' · '+tr('回复已完成','Reply complete','返信が完了しました')
      : tr('my-agents 测试通知','my-agents test notification','my-agents テスト通知');
    const body = reply ? tr('点击查看会话详情','Click to view session details','クリックして会話の詳細を表示')
      : tr('通知已就绪。','Notifications are ready.','通知を利用できます。');
    const activate = () => { window.focus(); if (reply) openDetail(reply.sessionId); };
    if (permission()==='granted') {
      try {
        const notice = new Notification(title,{body,tag:'my-agents-'+(reply?.id || 'test'),icon:'/assets/my-agents.png'});
        openNotices.add(notice);
        if (openNotices.size>32) openNotices.delete(openNotices.values().next().value);
        notice.onclose = () => openNotices.delete(notice);
        notice.onclick = () => { notice.close(); activate(); };
        notice.onerror = () => { openNotices.delete(notice); if (mode!=='off') card(title,body,activate); };
        return;
      } catch { /* Some browsers expose the API without desktop support. */ }
    }
    card(title,body,activate);
  }

  function mount(root) {
    root.innerHTML = '<div class="notice-copy"><strong id="notice-label"></strong><p></p><span role="status"></span></div>'+
      '<div class="notice-controls"><div role="group" aria-labelledby="notice-label"></div><button type="button" class="btn" data-test-notice></button></div>';
    root.querySelector('strong').textContent = tr('回复完成通知','Reply notifications','返信完了の通知');
    root.querySelector('p').textContent = tr('仅在此浏览器生效，需保持面板打开。选择「仅后台」时，正在查看的对话不提醒。','Keep this panel open in this browser. Background only skips the chat you are viewing.','このブラウザでパネルを開いている間のみ有効です。バックグラウンドのみの場合、表示中の会話は通知しません。');
    const labels = [tr('关闭','Off','オフ'),tr('仅后台','Background only','バックグラウンドのみ'),tr('每次完成','Every reply','毎回')];
    modes.forEach((value,index)=>{
      const button=document.createElement('button');
      button.type='button';button.dataset.mode=value;button.textContent=labels[index];
      button.onclick=async()=>{
        if(value!=='off' && permission()==='default') {
          requesting=true;paint();
          try { await Notification.requestPermission(); } catch {} finally { requesting=false; }
        }
        write(preference,value);
        setMode(value);
      };
      root.querySelector('[role=group]').append(button);
    });
    const test=root.querySelector('[data-test-notice]');
    test.textContent=tr('发送测试通知','Send test','テスト通知');
    test.onclick=()=>show();
    paint();
  }

  function claim(reply) {
    if (mode==='off') return;
    let ids;
    try { ids=JSON.parse(read(historyKey,'[]')); } catch {}
    if (!Array.isArray(ids)) ids=[];
    if (ids.includes(reply.id)) return;
    write(historyKey,JSON.stringify([...ids.slice(-127),reply.id]));
    if (mode==='background' && focused() && viewing(reply.sessionId)) return;
    show(reply);
  }
  // Let a focused tab decide whether a background-only alert is needed.
  // A short handoff also keeps fallback cards on the visible panel.
  let channel;
  try { channel=new BroadcastChannel(preference); } catch {}
  if (channel) channel.onmessage=event=>{
    if (focused() && Array.isArray(event.data)) observe([{replies:event.data}],Date.now(),true);
  };
  async function observe(sources,sampledAt,forwarded=false) {
    if (mode==='off' || !Array.isArray(sources)) return;
    const fresh=[];
    for (const source of sources) {
      if (source.unavailable || !Array.isArray(source.replies)) continue;
      for (const r of source.replies) {
        if (!r || typeof r.id!=='string' || !/^[\w-]{1,100}$/.test(r.id) || typeof r.sessionId!=='string' ||
          !/^[\w-]{1,100}$/.test(r.sessionId) || typeof r.engine!=='string' ||
          !Number.isFinite(r.ageMs) || r.ageMs<0 || r.ageMs>120000 || sampledAt-r.ageMs<since || seen.has(r.id)) continue;
        seen.add(r.id);fresh.push(r);
      }
    }
    if (!fresh.length) return;
    while (seen.size>256) seen.delete(seen.values().next().value);
    if (!forwarded && channel && !focused()) {
      channel.postMessage(fresh);
      await new Promise(resolve=>setTimeout(resolve,180));
    }
    const deliver=()=>{ for (const r of fresh) claim(r); };
    if (navigator.locks) await navigator.locks.request(preference,deliver);
    else deliver();
  }

  // The normal sidebar poll pauses in hidden tabs and outside the chat page.
  // Never drive notifications from a spinner or a running -> idle transition.
  async function check() {
    if (mode==='off' || pending) return;
    const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),4500);
    const at=Date.now();
    pending=true;
    try {
      const {sources}=await api('GET','chat/status?cluster=1',null,{signal:controller.signal});
      await observe(sources,at);
    } catch {} finally { clearTimeout(timeout); pending=false; }
  }
  function schedule() {
    clearTimeout(timer);
    if (mode==='off') return;
    timer=setTimeout(()=>{
      if (document.hidden || !onChatPage()) check();
      schedule();
    },5000);
  }
  function setMode(next) {
    if (mode!==next) since=Date.now();
    mode=next;
    if (mode==='off') {
      document.querySelector('.reply-notice-stack')?.remove();
      for (const notice of openNotices) notice.close();
      openNotices.clear();
    }
    paint();schedule();
  }
  window.addEventListener('storage',e=>{
    if(e.key===preference || e.key===null) setMode(savedMode());
  });
  window.addEventListener('focus',paint);
  schedule();
  return {mount,observe,check};
}
