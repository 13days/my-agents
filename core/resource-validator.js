// Strict validator and workspace trust boundary for skills and plugins.
// Rejects absolute paths, `..` traversal, and symlinks pointing outside the workspace root.
const fs = require('node:fs');
const path = require('node:path');

const NAME_RE = /^[\w-][\w.-]*$/;

function isWithinWorkspace(workspaceRoot, targetPath) {
  if (!workspaceRoot || !targetPath) return false;
  let realRoot;
  try { realRoot = fs.realpathSync(workspaceRoot); } catch { return false; }
  const resolved = path.isAbsolute(targetPath) ? targetPath : path.resolve(realRoot, targetPath);
  const rel = path.relative(realRoot, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    if (resolved !== realRoot) return false;
  }
  // Check every existing path component for symlinks escaping workspaceRoot.
  let realTarget;
  try { realTarget = fs.realpathSync(resolved); } catch { return false; }
  const realRel = path.relative(realRoot, realTarget);
  return realTarget === realRoot || (!!realRel && !realRel.startsWith('..') && !path.isAbsolute(realRel));
}

function parseSimpleFrontmatter(content) {
  const match = String(content || '').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { hasFrontmatter: false, meta: {} };
  const meta = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return { hasFrontmatter: true, meta };
}

function scanSymlinkEscapes(rootDir, workspaceRoot, errors, depth = 0, seen = new Set()) {
  if (depth > 8) return;
  let real;
  try { real = fs.realpathSync(rootDir); } catch { return; }
  if (seen.has(real)) return;
  seen.add(real);
  let entries;
  try { entries = fs.readdirSync(rootDir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(rootDir, entry.name);
    if (entry.isSymbolicLink()) {
      if (!isWithinWorkspace(workspaceRoot, full)) {
        errors.push(`符号链接越界，指向工作区之外：${full}`);
      }
      continue;
    }
    if (entry.isDirectory()) scanSymlinkEscapes(full, workspaceRoot, errors, depth + 1, seen);
  }
}

function validateSkillDir(dir, { strict = false, workspaceRoot = '' } = {}) {
  const errors = [], warnings = [];
  const target = path.resolve(dir);
  const boundary = workspaceRoot ? path.resolve(workspaceRoot) : target;

  if (!fs.existsSync(target)) {
    return { valid: false, path: target, errors: [`目录不存在：${target}`], warnings };
  }
  if (workspaceRoot && !isWithinWorkspace(boundary, target)) {
    errors.push(`Skill 目录超出工作区信任边界：${target}`);
  }
  const baseName = path.basename(target);
  if (!NAME_RE.test(baseName) || baseName.includes('..')) {
    errors.push(`Skill 目录名称不合法：${baseName}`);
  }

  const skillFile = path.join(target, 'SKILL.md');
  if (!fs.existsSync(skillFile)) {
    errors.push('缺少必填文件 SKILL.md');
  } else {
    const lstat = fs.lstatSync(skillFile);
    if (lstat.isSymbolicLink() && !isWithinWorkspace(boundary, skillFile)) {
      errors.push('SKILL.md 为越界符号链接');
    } else {
      const content = fs.readFileSync(skillFile, 'utf8');
      if (!content.trim()) errors.push('SKILL.md 内容为空');
      const { hasFrontmatter, meta } = parseSimpleFrontmatter(content);
      if (!hasFrontmatter) {
        (strict ? errors : warnings).push('SKILL.md 缺少 YAML frontmatter (--- ... ---)');
      } else {
        if (!meta.name) (strict ? errors : warnings).push('SKILL.md frontmatter 缺少 name 字段');
        if (!meta.description) (strict ? errors : warnings).push('SKILL.md frontmatter 缺少 description 字段');
        if (meta.name && !NAME_RE.test(meta.name)) errors.push(`SKILL.md frontmatter name 不合法：${meta.name}`);
      }
    }
  }

  scanSymlinkEscapes(target, boundary, errors);
  return { valid: errors.length === 0, path: target, errors, warnings };
}

function validatePluginDir(dir, { strict = false, workspaceRoot = '' } = {}) {
  const errors = [], warnings = [];
  const target = path.resolve(dir);
  const boundary = workspaceRoot ? path.resolve(workspaceRoot) : target;
  if (!fs.existsSync(target)) {
    return { valid: false, path: target, errors: [`插件目录不存在：${target}`], warnings };
  }
  if (workspaceRoot && !isWithinWorkspace(boundary, target)) {
    errors.push(`插件目录超出工作区信任边界：${target}`);
  }
  const manifestPath = path.join(target, 'plugin.json');
  if (!fs.existsSync(manifestPath)) {
    (strict ? errors : warnings).push('缺少 plugin.json');
  } else {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) errors.push('plugin.json 必须为 JSON 对象');
      else {
        if (!manifest.name || typeof manifest.name !== 'string') errors.push('plugin.json 缺少 name');
        for (const field of ['skills', 'hooks', 'agents', 'rules']) {
          const val = manifest[field];
          if (typeof val === 'string') {
            if (path.isAbsolute(val) || val.includes('..') || !isWithinWorkspace(boundary, path.resolve(target, val))) {
              errors.push(`plugin.json.${field} 路径越界：${val}`);
            }
          }
        }
      }
    } catch (error) {
      errors.push(`plugin.json 解析失败：${error.message}`);
    }
  }
  scanSymlinkEscapes(target, boundary, errors);
  return { valid: errors.length === 0, path: target, errors, warnings };
}

module.exports = {
  isWithinWorkspace,
  parseSimpleFrontmatter,
  validateSkillDir,
  validatePluginDir,
};
