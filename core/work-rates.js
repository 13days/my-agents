const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { atomicWriteJson } = require('./safe-fs');

function createWorkRates(dir) {
  const root = path.join(dir, 'panel-work-rates');
  const invalid = message => Object.assign(new Error(message), { status: 400 });
  function save(input) {
    const model = input?.model;
    if (typeof model !== 'string' || !model.trim() || model.trim() !== model || /[\u0000-\u001f]/u.test(model) || Buffer.byteLength(model) > 160) throw invalid('请输入有效的模型名称');
    const file = path.join(root, createHash('sha256').update(model).digest('hex') + '.json');
    if (input.remove === true) fs.rmSync(file, { force: true });
    else {
      const { inputUsd, cachedUsd, outputUsd } = input;
      if (![inputUsd, cachedUsd, outputUsd].every(n => Number.isFinite(n) && n >= 0)) throw invalid('单价必须为非负美元金额');
      atomicWriteJson(file, { model, inputUsd, cachedUsd, outputUsd });
    }
    return { ok: true };
  }
  function read() {
    const rates = new Map();
    let names;
    try { names = fs.readdirSync(root); } catch (e) { if (e.code === 'ENOENT') return rates; throw e; }
    for (const name of names.filter(n => n.endsWith('.json'))) {
      try {
        const rate = JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
        rates.set(rate.model,rate);
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    return rates;
  }
  return { read, save };
}
module.exports = { createWorkRates };
