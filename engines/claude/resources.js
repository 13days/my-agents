const fs = require('node:fs');
const path = require('node:path');

// Claude uses the same layouts below its personal config directory and a project's .claude.
const layouts = {
  skills: { layout: 'nested' },
  commands: { layout: 'flat', ext: '.md' },
  agents: { layout: 'flat', ext: '.md' },
  workflows: { layout: 'flat', ext: '.js' },
};
const projectKinds = Object.keys(layouts);
function resourceTypes(base) {
  return Object.fromEntries(projectKinds.map(kind => [kind, { ...layouts[kind], dir: path.join(base, kind) }]));
}
function listFiles({ dir, layout, ext = '.md' }, describe) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const items = [];
  const nested = layout === 'nested';
  for (const entry of entries) {
    if (nested && !entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (!nested && (!entry.name.endsWith(ext) || entry.name.startsWith('.'))) continue;
    const name = nested ? entry.name : entry.name.slice(0, -ext.length);
    const file = nested ? path.join(dir, entry.name, 'SKILL.md') : path.join(dir, entry.name);
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile()) continue;
      const description = describe(fs.readFileSync(file, 'utf8'));
      items.push({ name, description, mtime: stat.mtimeMs, size: stat.size, origin: entry.isSymbolicLink() ? 'installed' : 'user' });
    } catch (error) {
      // A linked tool may have been uninstalled between readdir and readFile.
      if (!['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP'].includes(error.code)) throw error;
    }
  }
  return items.sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { projectKinds, resourceTypes, listFiles };
