'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const yaml = require('yaml');

const digest = parts => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const modelId = value => typeof value === 'string' && /^[\w.\/:\[\]-]{1,100}$/.test(value);

// Never load Harness plugins or evaluate tags (including !!js). A malformed
// replacement must remove the old entry rather than leave its grant active.
function yamlFile(file, privateFile = false) {
  let version, parsed;
  return () => {
    try {
      const s = fs.lstatSync(file);
      if (!s.isFile() || s.size > 1024 * 1024 || (s.mode & (privateFile ? 0o077 : 0o022)) ||
          process.getuid && s.uid !== process.getuid()) throw Error();
      const next = [s.dev, s.ino, s.size, s.ctimeMs, s.mtimeMs].join(':');
      if (version !== next) {
        const doc = yaml.parseDocument(fs.readFileSync(file, 'utf8'), { logLevel:'silent', schema:'core' });
        if (doc.errors.length) throw Error();
        parsed = doc.toJS({ maxAliasCount:0 });
        version = next;
      }
      return parsed;
    } catch { version = parsed = undefined; }
  };
}

function createHarnessConfig({ home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), env = process.env, port, panelPort }) {
  const patch = yamlFile(path.join(home, 'cordis.patch.yml'));
  const credentials = yamlFile(path.join(home, '.credentials.yaml'), true);
  const excluded = new Set([Number(port), Number(panelPort)]);
  let previous, rows = new Map();
  function providers() {
    const entries = patch();
    if (previous === entries) return rows;
    previous = entries;
    rows = new Map();
    if (!Array.isArray(entries)) return rows;
    const defaults = entries.find(item => item?.id === 'agent-default-model')?.config;
    for (const plugin of entries) {
      if (plugin?.id !== 'llm-pi-ai' || plugin.disabled) continue;
      for (const [key, item] of Object.entries(plugin.config?.providers || {})) {
        if (!key || key === 'my-agents' || item?.disabled || item?.enabled === false ||
            !['anthropic-messages','openai-responses','openai-completions'].includes(item?.api)) continue;
        const { apiKeyEnv: ref, baseURL, api } = item;
        if (typeof ref !== 'string' || !/^[a-zA-Z_][\w]{0,127}$/.test(ref) || ref === '__proto__' ||
            typeof baseURL !== 'string' || !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/[\w.-]+)*\/?$/i.test(baseURL) ||
            /\/\.{1,2}(?:\/|$)/.test(baseURL)) continue;
        let url;
        try { url = new URL(baseURL); } catch { continue; }
        if (excluded.has(Number(url.port || (url.protocol === 'https:' ? 443 : 80)))) continue;
        const models = Array.isArray(item.models) ? item.models.map(m => m?.id).filter(modelId) : [];
        if (!models.length) continue;
        const model = key === defaults?.provider && models.includes(defaults.model) ? defaults.model : models[0];
        const name = typeof item.displayName === 'string' && item.displayName.trim().slice(0,100) || 'Harness · ' + model;
        // Group the same provider across machines, but bind permission on each
        // machine to its own exact destination and credential reference.
        const id = 'harness-' + digest(['llm-pi-ai', key, api]).slice(0,24);
        const base = url.href.replace(/\/$/,'');
        rows.set(id,{id, name, model, api, ref, base, binding:digest([id,base,ref])});
      }
    }
    return rows;
  }
  function credential({ ref }) {
    const refs = credentials()?.refs;
    const value = (Object.hasOwn(env,ref) && env[ref]) || (refs && Object.hasOwn(refs,ref) && refs[ref]);
    return typeof value === 'string' && /^[!-~]{1,8192}$/.test(value) ? value : '';
  }
  return { providers, credential };
}
module.exports = { createHarnessConfig, modelId };
