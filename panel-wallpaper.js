// Wallpaper is a browser preference. Keep the image out of panel requests and session data.
function createPanelWallpaper(ui) {
  const root = document.documentElement;
  const input = document.getElementById('wallpaperFile');
  const choose = document.getElementById('wallpaperChoose');
  const reset = document.getElementById('wallpaperReset');
  const status = document.getElementById('wallpaperStatus');
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('panel-wallpaper') : null;
  let currentURL = '', busy = false, error = '', revision = 0;

  function render() {
    document.getElementById('wallpaperLabel').textContent = ui('背景图', 'Wallpaper', '背景画像');
    document.getElementById('wallpaperAction').textContent = busy ? ui('处理中…', 'Saving…', '処理中…')
      : currentURL ? ui('更换', 'Change', '変更') : ui('上传图片', 'Upload image', '画像を追加');
    reset.textContent = ui('恢复默认', 'Reset', '既定に戻す');
    choose.disabled = reset.disabled = busy;
    reset.hidden = !currentURL;
    const messages = {
      format: ui('请选择 JPG、PNG、WebP 或 AVIF 图片。', 'Choose a JPG, PNG, WebP or AVIF image.', 'JPG、PNG、WebP、AVIF 形式の画像を選んでください。'),
      size: ui('请选择 20 MB 以内的图片。', 'Choose an image up to 20 MB.', '20 MB 以下の画像を選んでください。'),
      decode: ui('无法读取这张图片，请换一张。', 'This image could not be opened. Try another.', '画像を読み込めません。別の画像をお試しください。'),
      storage: ui('无法保存，请检查浏览器存储空间和权限。', 'Could not save. Check browser storage and permissions.', '保存できません。ブラウザーの空き容量と権限を確認してください。'),
    };
    status.textContent = messages[error] || '';
  }

  // Resolve writes only after the transaction commits, including quota errors on commit.
  async function stored(mode, operation) {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('panel-appearance', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('images');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('images', mode);
        const request = operation(tx.objectStore('images'));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error || request.error);
      });
    } finally {
      db.close();
    }
  }

  function display(blob) {
    const previous = currentURL;
    currentURL = blob ? URL.createObjectURL(blob) : '';
    root.toggleAttribute('data-wallpaper', !!currentURL);
    if (currentURL) root.style.setProperty('--user-wallpaper', 'url("' + currentURL + '")');
    else root.style.removeProperty('--user-wallpaper');
    if (previous) URL.revokeObjectURL(previous);
    render();
  }

  async function refresh() {
    const read = ++revision;
    try {
      const blob = await stored('readonly', store => store.get('wallpaper'));
      if (read === revision) display(blob);
    } catch { /* Browsers with storage disabled can still use all built-in themes. */ }
  }

  async function resize(file) {
    const source = URL.createObjectURL(file);
    const img = new Image();
    const canvas = document.createElement('canvas');
    try {
      img.src = source;
      await img.decode();
      const scale = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(), 'image/webp', 0.84));
    } finally {
      URL.revokeObjectURL(source);
      canvas.width = canvas.height = 0;
    }
  }

  async function save(file) {
    if (busy) return;
    error = '';
    if (file && !['image/jpeg','image/png','image/webp','image/avif'].includes(file.type)) error = 'format';
    else if (file && file.size > 20 * 1024 * 1024) error = 'size';
    if (error) { render(); return; }
    busy = true;
    render();
    let failure = 'decode';
    try {
      const blob = file ? await resize(file) : null;
      failure = 'storage';
      await stored('readwrite', store => blob ? store.put(blob, 'wallpaper') : store.delete('wallpaper'));
      ++revision;
      display(blob);
      if (channel) channel.postMessage('changed');
      else {
        try { localStorage.setItem('panel-wallpaper-revision', String(Math.random())); } catch {}
      }
    } catch {
      error = failure;
    } finally {
      busy = false;
      render();
    }
  }

  choose.onclick = () => input.click();
  input.onchange = () => {
    const file = input.files[0];
    input.value = '';
    if (file) save(file);
  };
  reset.onclick = () => save(null);
  if (channel) channel.onmessage = refresh;
  else window.addEventListener('storage', e => { if (e.key === 'panel-wallpaper-revision') refresh(); });
  window.addEventListener('pageshow', e => { if (e.persisted) refresh(); });
  document.getElementById('wallpaperRow').hidden = false;
  refresh();
  return { render };
}
