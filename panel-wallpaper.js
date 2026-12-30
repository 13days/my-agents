// GIF and AVIF can contain a sequence. PNG and WebP signal animation in their container.
async function inspectWallpaper(blob) {
  const header = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
  const tag = (bytes, offset, length = 4) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return { type: 'image/jpeg' };
  if (['GIF87a', 'GIF89a'].includes(tag(header, 0, 6))) return { type: 'image/gif', preserve: true };
  if (tag(header, 0) === 'RIFF' && tag(header, 8) === 'WEBP') {
    return { type: 'image/webp', preserve: tag(header, 12) === 'VP8X' && !!(header[20] & 0x02) };
  }
  if (header[0] === 0x89 && tag(header, 1, 3) === 'PNG') {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    // APNG requires acTL before the first IDAT. Skip chunk payloads, which can contain any bytes.
    for (let pos = 8; pos + 12 <= bytes.length; pos += 12 + view.getUint32(pos)) {
      const chunk = tag(bytes, pos + 4);
      if (chunk === 'acTL') return { type: 'image/png', preserve: true };
      if (chunk === 'IDAT') break;
    }
    return { type: 'image/png' };
  }
  // Let the browser validate and play AVIF sequences without re-encoding their frames.
  if (tag(header, 4) === 'ftyp' && (blob.type === 'image/avif' || ['avif', 'avis'].includes(tag(header, 8)))) {
    return { type: 'image/avif', preserve: true };
  }
  return null;
}

// Wallpaper is a browser preference. Keep the image out of panel requests and session data.
function createPanelWallpaper(ui) {
  const root = document.documentElement;
  if (root.hasAttribute('data-split-pane')) {
    // Mirror the host's tint only. Neither its Blob URL nor its image belongs in this frame.
    if (typeof window !== 'undefined' && window.parent !== window) {
      const host = window.parent.document.documentElement;
      const sync = () => {
        root.toggleAttribute('data-wallpaper-pane', host.hasAttribute('data-wallpaper'));
        root.style.setProperty('--user-wallpaper-transparency', host.style.getPropertyValue('--user-wallpaper-transparency'));
      };
      const observer = new MutationObserver(sync);
      const start = () => {
        sync();
        observer.observe(host, { attributes:true, attributeFilter:['style','data-wallpaper'] });
      };
      start();
      window.addEventListener('pagehide', () => observer.disconnect());
      window.addEventListener('pageshow', start);
    }
    return null;
  }
  const input = document.getElementById('wallpaperFile');
  const choose = document.getElementById('wallpaperChoose');
  const reset = document.getElementById('wallpaperReset');
  const status = document.getElementById('wallpaperStatus');
  const slider = document.getElementById('wallpaperTransparency');
  if (!slider) return null; // An open tab may still be loading the previous panel markup.
  const percent = document.getElementById('wallpaperPercent');
  const preferenceKey = 'panel-wallpaper-transparency';
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const reducedTransparency = window.matchMedia('(prefers-reduced-transparency: reduce)');
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('panel-wallpaper') : null;
  let currentURL = '', busy = false, error = '', revision = 0;

  function setTransparency(value) {
    if (/^(?:100|[1-9]?[0-9])$/.test(value)) root.style.setProperty('--user-wallpaper-transparency', value + '%');
    else root.style.removeProperty('--user-wallpaper-transparency');
  }

  function restoreTransparency() {
    try { setTransparency(localStorage.getItem(preferenceKey)); } catch {}
  }

  function persistTransparency(value) {
    setTransparency(value);
    try {
      if (value === null) localStorage.removeItem(preferenceKey);
      else localStorage.setItem(preferenceKey, value);
    } catch {}
  }

  function showPercent() {
    percent.value = slider.value + '%';
    slider.setAttribute('aria-valuetext', percent.value);
  }

  function render() {
    document.getElementById('wallpaperLabel').textContent = ui('背景图', 'Wallpaper', '背景画像');
    document.getElementById('wallpaperAction').textContent = busy ? ui('处理中…', 'Saving…', '処理中…')
      : currentURL ? ui('更换', 'Change', '変更') : ui('上传图片', 'Upload image', '画像を追加');
    reset.textContent = ui('恢复默认', 'Reset', '既定に戻す');
    choose.disabled = reset.disabled = busy;
    const style = getComputedStyle(document.body);
    const hasImage = !!currentURL || !!style.getPropertyValue('--theme-wallpaper').trim();
    const hasPreference = !!root.style.getPropertyValue('--user-wallpaper-transparency');
    reset.hidden = !currentURL && !(hasImage && hasPreference);
    document.getElementById('wallpaperTransparencyRow').hidden = !hasImage;
    document.querySelector('label[for="wallpaperTransparency"]').textContent = ui('背景透明度', 'Transparency', '背景の透明度');
    slider.title = ui('0% 显示原图，100% 显示纯色', '0% shows the image, 100% shows the background color', '0% は元の画像、100% は背景色');
    slider.value = parseFloat(style.getPropertyValue('--wallpaper-transparency')) || 0;
    slider.disabled = reducedTransparency.matches;
    showPercent();
    const messages = {
      format: ui('请选择 GIF、PNG、WebP、AVIF 或 JPG 图片。', 'Choose a GIF, PNG, WebP, AVIF or JPG image.', 'GIF、PNG、WebP、AVIF、JPG 形式の画像を選んでください。'),
      size: ui('请选择 20 MB 以内的图片。', 'Choose an image up to 20 MB.', '20 MB 以下の画像を選んでください。'),
      decode: ui('无法读取这张图片，请换一张。', 'This image could not be opened. Try another.', '画像を読み込めません。別の画像をお試しください。'),
      storage: ui('无法保存，请检查浏览器存储空间和权限。', 'Could not save. Check browser storage and permissions.', '保存できません。ブラウザーの空き容量と権限を確認してください。'),
    };
    const hiddenBySystem = hasImage && reducedTransparency.matches;
    status.textContent = messages[error] || (hiddenBySystem ? ui('系统开启了「减少透明度」，当前显示纯色背景。',
      'Reduce Transparency is on, so the background is solid.',
      '「透明度を下げる」が有効なため、背景は単色で表示されます。') : '');
    status.classList.toggle('wallpaper-note', !!hiddenBySystem && !error);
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

  async function display(blob, read) {
    // The stored Blob is shared with older panels. Freeze motion only for the current display preference.
    if (blob && reducedMotion.matches && (await inspectWallpaper(blob))?.preserve) {
      blob = await prepareImage(blob, false);
    }
    if (read !== revision) return;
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
      if (read === revision) await display(blob, read);
    } catch { /* Browsers with storage disabled can still use all built-in themes. */ }
  }

  async function prepareImage(file, preserve) {
    const source = URL.createObjectURL(file);
    const img = new Image();
    let canvas;
    try {
      img.src = source;
      await img.decode();
      if (preserve) return file;
      canvas = document.createElement('canvas');
      const scale = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      return await new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(), 'image/webp', 0.84));
    } finally {
      URL.revokeObjectURL(source);
      if (canvas) canvas.width = canvas.height = 0;
    }
  }

  async function save(file) {
    if (busy) return;
    error = '';
    if (file && file.size > 20 * 1024 * 1024) error = 'size';
    if (error) { render(); return; }
    busy = true;
    render();
    let failure = 'decode';
    try {
      let blob = null;
      if (file) {
        const format = await inspectWallpaper(file);
        if (!format) { error = input.accept.split(',').includes(file.type) ? 'decode' : 'format'; return; }
        // Some file pickers supply image/apng or no MIME type. Use the raster container we actually read.
        blob = await prepareImage(file.slice(0, file.size, format.type), format.preserve);
      }
      failure = 'storage';
      await stored('readwrite', store => blob ? store.put(blob, 'wallpaper') : store.delete('wallpaper'));
      if (!file) persistTransparency(null);
      if (channel) channel.postMessage('changed');
      else {
        try { localStorage.setItem('panel-wallpaper-revision', String(Math.random())); } catch {}
      }
      failure = 'decode';
      await display(blob, ++revision);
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
  reset.onclick = () => {
    if (currentURL) return save(null);
    persistTransparency(null);
    render();
  };
  slider.oninput = () => {
    setTransparency(slider.value);
    showPercent();
    reset.hidden = false;
  };
  slider.onchange = () => persistTransparency(slider.value);
  restoreTransparency();
  document.getElementById('skinStyles').addEventListener('load', render);
  new MutationObserver(render).observe(root, { attributes:true, attributeFilter:['data-skin', 'data-theme'] });
  window.addEventListener('storage', event => {
    if (event.storageArea === localStorage && (event.key === preferenceKey || event.key === null)) {
      restoreTransparency();
      render();
    }
  });
  if (channel) channel.onmessage = refresh;
  else window.addEventListener('storage', e => { if (e.key === 'panel-wallpaper-revision') refresh(); });
  reducedMotion.addEventListener('change', refresh);
  reducedTransparency.addEventListener('change', render);
  window.addEventListener('pageshow', e => { if (e.persisted) { restoreTransparency(); render(); refresh(); } });
  document.getElementById('wallpaperRow').hidden = false;
  refresh();
  return { render };
}
