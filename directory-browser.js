// The authenticated panel lists folders on the selected execution host, including headless nodes.
function chooseMachineDirectory(machine, { initial, reset = false } = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'node-access-dialog directory-browser';
  dialog.setAttribute('aria-labelledby', 'directory-title');
  dialog.innerHTML = `<header><div><h2 id="directory-title">${esc(rt('选择文件夹', 'Choose a folder', 'フォルダーを選択'))}</h2><span>${esc(machine.label || machine.id)}</span></div><button type="button" class="btn" data-cancel>${esc(rt('取消', 'Cancel', 'キャンセル'))}</button></header>
    <form class="directory-location"><label><span>${esc(rt('当前位置', 'Location', '現在の場所'))}</span><input spellcheck="false" autocomplete="off" aria-label="${esc(rt('文件夹路径', 'Folder path', 'フォルダーのパス'))}"></label><button class="btn">${esc(rt('前往', 'Go', '移動'))}</button></form>
    <div class="directory-tools"><button type="button" class="btn" data-home>${esc(rt('主目录', 'Home', 'ホーム'))}</button><button type="button" class="btn" data-parent>${esc(rt('上一级', 'Up one level', '親フォルダー'))}</button><label><input type="checkbox"> ${esc(rt('显示隐藏目录', 'Show hidden folders', '隠しディレクトリを表示'))}</label></div>
    <div class="directory-entries"></div><p role="status" aria-live="polite"></p><footer>${reset ? `<button class="btn" data-reset>${esc(rt('恢复为用户主目录', 'Use home by default', 'ホームディレクトリに戻す'))}</button>` : ''}<button class="btn primary" data-choose>${esc(rt('选择此文件夹', 'Choose this folder', 'このフォルダーを選択'))}</button></footer>`;
  const get = selector => dialog.querySelector(selector);
  const location = get('.directory-location input'), entries = get('.directory-entries'), status = get('[role=status]');
  const choose = get('[data-choose]'), up = get('[data-parent]'), hidden = get('[type=checkbox]');
  let selected = null, page = null, revision = 0;
  async function browse(path, offset = 0) {
    const current = ++revision;
    page = null; choose.disabled = true; up.disabled = true; entries.inert = true;
    entries.setAttribute('aria-busy', 'true'); dialog.classList.add('is-loading');
    location.value = path; status.textContent = rt('正在读取目录…', 'Loading folders…', 'ディレクトリを読み込み中…');
    if (!offset) entries.replaceChildren();
    try {
      const query = new URLSearchParams({ machineId: machine.id, path, offset, hidden: hidden.checked ? '1' : '0' });
      const next = await api('GET', 'workspaces/directories?' + query);
      if (!dialog.open || current !== revision) return;
      if (typeof next.cwd !== 'string' || (!next.manual && !Array.isArray(next.directories))) throw new Error(rt('请更新面板后再浏览目录。', 'Update the panel to browse folders.', 'パネルを更新してからディレクトリを参照してください。'));
      page = next; location.value = page.cwd; entries.querySelector('[data-more]')?.remove();
      for (const folder of page.directories || []) {
        const button = document.createElement('button');
        button.type = 'button'; button.innerHTML = icon('folder'); button.append(document.createTextNode(folder.name));
        button.onclick = () => browse(folder.path);
        entries.append(button);
      }
      if (page.nextOffset != null) {
        const more = document.createElement('button'); more.type = 'button'; more.dataset.more = '';
        more.textContent = rt('显示更多文件夹', 'Show more folders', 'さらに表示'); more.onclick = () => browse(page.cwd, page.nextOffset); entries.append(more);
      }
      entries.inert = false; choose.disabled = false; up.disabled = !page.parent || page.parent === page.cwd;
      status.textContent = page.manual ? rt('已验证此路径。此执行器暂时无法列出子目录，可输入其他路径并点「前往」。', 'Path verified. To choose another folder, enter its path and select Go.', 'このパスを確認しました。実行サービスがサブディレクトリの一覧に対応していません。他のパスを入力して「移動」を押してください。') : entries.children.length ? '' : rt('此处没有可见的子文件夹。', 'No visible subfolders here.', '表示できるサブフォルダーはありません。');
    } catch (error) {
      if (current !== revision || !dialog.open) return;
      page = null; entries.replaceChildren(); status.textContent = error.message;
    } finally {
      if (current === revision) { entries.removeAttribute('aria-busy'); dialog.classList.remove('is-loading'); }
    }
  }
  get('form').onsubmit = event => { event.preventDefault(); browse(location.value.trim() || '~'); };
  location.oninput = () => { ++revision; page = null; choose.disabled = true; up.disabled = true; entries.inert = true; entries.replaceChildren(); entries.removeAttribute('aria-busy'); dialog.classList.remove('is-loading'); status.textContent = rt('点「前往」读取此路径。', 'Select Go to open this path.', '「移動」を押してこのパスを読み込んでください。'); };
  get('[data-home]').onclick = () => browse('~');
  up.onclick = () => { if (page) browse(page.parent); };
  hidden.onchange = () => browse(location.value || '~');
  get('[data-cancel]').onclick = () => dialog.close();
  if (reset) get('[data-reset]').onclick = () => { selected = ''; dialog.close(); };
  choose.onclick = () => { if (page) { selected = page.cwd; dialog.close(); } };
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => { ++revision; dialog.remove(); resolve(selected); }, { once: true });
    dialog.showModal(); browse(initial || machine.defaultDirectory || '~');
  });
}
