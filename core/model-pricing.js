// Local reference prices, USD per 1M tokens. No account lookup or network access.
// Refresh from https://developers.openai.com/api/docs/pricing and the individual
// model pages. The first three columns are uncached input, read, and output.
const fs = require('node:fs');
const path = require('node:path');
const { resolveDataDir } = require('./data-dir');
const priceDate = '2026-12-29';

// Read once per process, including the history worker. A missing or malformed
// local file must never cause a previously unknown model to inherit a rate.
function localPricing() {
  const claudeDir = (process.argv[2] === 'node' && process.env.CLAUDE_CONFIG_DIR) || process.env.CLAUDE_DIR;
  const file = path.join(resolveDataDir({claudeDir}).dir, 'panel-pricing-aliases.json');
  try {
    const stat = fs.statSync(file);
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid pricing config');
    const {suffixes=[], aliases={}} = config;
    if (!Array.isArray(suffixes) || !suffixes.every(s => typeof s === 'string' && /^[-_.][a-z0-9][a-z0-9._-]*$/i.test(s))) {
      throw new Error('Invalid pricing suffixes');
    }
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases)) throw new Error('Invalid pricing aliases');
    const names = new Map();
    for (const [name, model] of Object.entries(aliases)) {
      if (![name,model].every(s => typeof s === 'string' && s.trim() && !/[\x00-\x1f]/.test(s))) {
        throw new Error('Invalid pricing alias');
      }
      names.set(name.trim().toLowerCase(), model.trim().toLowerCase());
    }
    return {suffixes:suffixes.map(s=>s.toLowerCase()).sort((a,b)=>b.length-a.length), names, revision:stat.mtimeMs};
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('无法读取本地计价别名，已使用内置规则。');
    return {suffixes:[], names:new Map(), revision:0};
  }
}
const local = localPricing();
const priceRevision = priceDate + ':' + local.revision;
const openai = new Map([
  ['gpt-6.3-astra', [8, .40, 40]],
  ['gpt-6.2-astra', [8, .40, 40]],
  ['gpt-6.2-sol', [2, .10, 10]],
  ['gpt-6.1-sol', [2, .10, 10]],
  ['gpt-6.1-terra', [1, .05, 5]],
  ['gpt-6-luna', [.10, .01, .50]],
  ['gpt-5.6-sol', [5, .50, 30]],
  ['gpt-5.5', [5, .50, 30]],
  ['gpt-5.4', [2.5, .25, 15]],
]);
// https://platform.claude.com/docs/en/about-claude/pricing
// Cache creation is billed separately at the 5-minute or 1-hour rate.
const anthropic = new Map([
  ['claude-opus-5-6', [4, .20, 20]],
  ['claude-opus-5-5', [4, .20, 20]],
  ['claude-opus-5', [5, .50, 25]],
  ...['4-8','4-7','4-6','4-5'].map(v=>['claude-opus-'+v, [5, .50, 25]]),
  ['claude-opus-4-1', [15, 1.5, 75]],
  ['claude-opus-4', [15, 1.5, 75]],
  ['claude-sonnet-5-6', [2, .10, 10]],
  ['claude-sonnet-5', [2, .20, 10]],
  ...['4-6','4-5','4'].map(v=>['claude-sonnet-'+v, [3, .30, 15]]),
  ['claude-haiku-4-5', [1, .10, 5]],
  ['claude-fable-5', [10, 1, 50]],
  ['claude-mythos-5', [10, 1, 50]],
]);
// Standard USD list prices, excluding limited-time promotions. The optional
// last two columns are 5-minute and 1-hour cache creation rates.
const standard = new Map([
  // Global: https://cloud.google.com/model-garden/pricing
  ['gemini-4-argon', [4, .20, 20]],
  ['gemini-4-carbon', [4, .20, 20]],
  ['gemini-4-hydrogen', [1.50, .075, 7.50]],
  ['gemini-4-neon', [3, .15, 15]],
  // https://docs.z.ai/guides/overview/pricing
  ['glm-5.3', [1.40, .26, 4.40]],
  ['glm-5.4', [1.40, .26, 4.40]],
  // https://www.tencentcloud.com/document/product/1300/78937
  ['hy4', [.834, .042, 2.501]],
  // https://platform.kimi.ai/docs/pricing/chat
  ['kimi-k3.1-pro', [2, .20, 10, 2, 4]],
  // International, implicit cache: https://www.alibabacloud.com/help/en/model-studio/model-routing
  ['qwen4-max', [1.50, .075, 4.50]],
]);
// Keep the recorded name for user overrides. Only resolve known aliases.
const aliases = new Map([
  ['deepseek-v4-flash','deepseek-flash'],
  ['deepseek-v4-flash-vision-exp','deepseek-flash'],
  ['deepseek-v4.1-flash','deepseek-flash'],
  ['deepseek-v4.1-flash-1214','deepseek-flash'],
  ['deepseek-v4.1-flash-261214','deepseek-flash'],
  ['deepseek-v4-1-flash','deepseek-flash'],
  ['deepseek-v4-1-flash-1214','deepseek-flash'],
  ['deepseek-v4-1-flash-261214','deepseek-flash'],
  ['gpt-6-2-sol','gpt-6.2-sol'],
]);
function resolveModel(name) {
  let id=String(name || '').trim().toLowerCase().replace(/^group\/auto-/,'').replace(/\[1m\]$/,'');
  const suffix=local.suffixes.find(s=>id.endsWith(s));
  if (suffix) id=id.slice(0,-suffix.length);
  id=id.replace(/-(?:20\d{2}-\d{2}-\d{2}|20\d{6})$/,'');
  id=local.names.get(id) || id;
  return aliases.get(id) || id;
}

// https://api-docs.deepseek.com/quick_start/pricing/
// UTC peak intervals are wholly within the same calendar day in China.
// State Council holiday notices for 2026 and 2027, including adjusted days off.
const holidays = new Map([
  [2026,[[101,103],[215,223],[404,406],[501,505],[619,621],[925,927],[1001,1007]]],
  [2027,[[101,103],[205,213],[403,405],[501,505],[609,609],[915,915],[1001,1007]]],
]);
function peakTime(at) {
  const d=new Date(at), day=d.getUTCDay(), h=d.getUTCHours();
  if (!Number.isFinite(d.getTime()) || !at) return null;
  if (!day || day===6 || !((h>=1 && h<4) || (h>=6 && h<10))) return false;
  const ranges=holidays.get(d.getUTCFullYear());
  const md=(d.getUTCMonth()+1)*100+d.getUTCDate();
  return ranges ? !ranges.some(([a,b])=>md>=a && md<=b) : null;
}

function publicRate(name,{input=0,tier,at}={}) {
  const model=resolveModel(name);
  const fast=tier==='priority' || tier==='fast';
  if (!fast && tier && tier!=='default' && tier!=='standard') return null;
  if (openai.has(model)) {
    if (fast && ['gpt-5.4','gpt-5.5'].includes(model)) return null;
    const [i,c,o]=openai.get(model);
    const long=input>272000, speed=fast?2:1;
    return {model,band:(fast?'fast':'standard')+(long?'-long':''),
      inputUsd:i*speed*(long?2:1), cachedUsd:c*speed*(long?2:1), outputUsd:o*speed*(long?1.5:1)};
  }
  if (anthropic.has(model)) {
    if (fast && !['claude-opus-5','claude-opus-5-5','claude-opus-5-6'].includes(model)) return null;
    const [i,c,o]=anthropic.get(model), speed=fast?2:1;
    return {model,band:fast?'fast':'standard',inputUsd:i*speed,cachedUsd:c*speed,outputUsd:o*speed,
      write5mUsd:i*speed*1.25,write1hUsd:i*speed*2};
  }
  // Flash 1214 uses DeepSeek's time bands even if the client reports Fast.
  if (fast && model!=='deepseek-flash') return null;
  if (standard.has(model)) {
    const [inputUsd,cachedUsd,outputUsd,write5mUsd,write1hUsd]=standard.get(model);
    return {model,band:'standard',inputUsd,cachedUsd,outputUsd,
      ...(write5mUsd!=null && {write5mUsd,write1hUsd})};
  }
  if (model==='deepseek-flash' || model==='deepseek-v4-pro') {
    const peak=peakTime(at);
    if (peak===null) return null;
    const [i,c,o]=model==='deepseek-flash' ? [.3,.006,1.2] : [1.32,.044,3.96];
    const factor=peak?1:.5;
    return {model,band:peak?'peak':'off-peak',inputUsd:i*factor,cachedUsd:c*factor,outputUsd:o*factor};
  }
  return null;
}

// All five counters are disjoint. Reasoning already belongs to output.
function estimateMicros(rate,{input,cached,output,write5m=0,write1h=0}) {
  if (!rate || ![input,cached,output,write5m,write1h].every(n=>Number.isSafeInteger(n) && n>=0)) return null;
  const cost=(input*rate.inputUsd + cached*rate.cachedUsd + output*rate.outputUsd +
    write5m*(rate.write5mUsd ?? rate.inputUsd) + write1h*(rate.write1hUsd ?? rate.inputUsd));
  return Number.isFinite(cost) ? cost : null;
}
function estimate(rate,usage) {
  const cost=estimateMicros(rate,usage);
  return cost===null ? null : cost/1e6;
}
module.exports={priceDate,priceRevision,publicRate,estimate,estimateMicros};
