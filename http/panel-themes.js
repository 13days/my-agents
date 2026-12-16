const fs = require('node:fs');
const path = require('node:path');

const catalogTag = '<script type="application/json" id="panelThemes">';

function loadPanelThemes(directory, warn = console.warn) {
  const entries = fs.readdirSync(directory, { withFileTypes: true });
  const files = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name));
  const folders = new Set(entries.filter(entry => entry.isDirectory()).map(entry => entry.name));
  const themes = [];
  const assets = new Map();
  for (const file of [...files].sort()) {
    if (!file.endsWith('.json')) continue;
    const id = path.basename(file, '.json');
    try {
      if (!/^[a-z][a-z0-9-]*$/.test(id)) throw Error('Invalid theme ID');
      const { label, scheme, preview, order = 100, palette = false, default: isDefault = false, baseOnly = false } =
        JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
      if (!['system', 'light', 'dark'].includes(scheme)) throw Error('Unknown color scheme');
      if (!Number.isFinite(order) || typeof isDefault !== 'boolean' || typeof baseOnly !== 'boolean' || typeof palette !== 'boolean') throw Error('Invalid theme options');
      const names = label && typeof label === 'object' && !Array.isArray(label) ? Object.values(label) : [];
      if (!names.length || names.some(name => typeof name !== 'string' || !name.trim())) throw Error('Expected localized theme names');
      const theme = { id, label, scheme, order };
      if (preview !== undefined) {
        if (Array.isArray(preview) && preview.length === 4 && preview.every(c => typeof c === 'string' && /^#[a-f0-9]{6}$/i.test(c))) {
          theme.preview = preview;
        } else warn('Ignoring invalid theme preview for ' + id);
      }
      if (palette) theme.palette = true;
      if (isDefault) theme.default = true;
      if (!baseOnly) {
        const css = id + '.css';
        if (!files.has(css)) throw Error('Missing ' + css);
        theme.stylesheet = '/themes/' + css;
        const images = folders.has(id) ? fs.readdirSync(path.join(directory, id), { withFileTypes: true }) : [];
        assets.set(theme.stylesheet, { file: path.join(directory, css), type: 'text/css; charset=utf-8' });
        for (const image of images) {
          if (!image.isFile() || !/^[a-z0-9][a-z0-9-]*\.webp$/.test(image.name)) continue;
          assets.set('/themes/' + id + '/' + image.name, { file: path.join(directory, id, image.name), type: 'image/webp' });
        }
      }
      themes.push(theme);
    } catch (error) {
      warn('Skipping panel theme ' + file + ': ' + error.message);
    }
  }
  themes.sort((a, b) => Number(!!b.default) - Number(!!a.default) || a.order - b.order || a.id.localeCompare(b.id, 'en'));
  for (const theme of themes.slice(1)) {
    if (theme.default) {
      warn('Ignoring duplicate default on panel theme ' + theme.id);
      delete theme.default;
    }
  }
  const json = JSON.stringify(themes).replace(/</g, '\\u003c');
  const tag = catalogTag + json + '</script>';
  return {
    themes, assets,
    render(html) {
      return html.replace(catalogTag + '[]</script>', () => tag);
    },
  };
}

module.exports = { loadPanelThemes };
