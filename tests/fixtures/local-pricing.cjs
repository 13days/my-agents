// Load the pricing module in this test process with an isolated panel home.
// Restore the environment before any other module reads account settings.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pricing-home-'));
const prior = process.env.MY_AGENTS_HOME;
try {
  process.env.MY_AGENTS_HOME = dir;
  fs.writeFileSync(path.join(dir,'panel-pricing-aliases.json'),JSON.stringify({
    suffixes:['-lab','-example-lab'],
    aliases:{'sample-fast':'deepseek-flash','sample-long':'gpt-6.1-sol'},
  }));
  require('../../core/model-pricing');
} finally {
  if (prior === undefined) delete process.env.MY_AGENTS_HOME;
  else process.env.MY_AGENTS_HOME = prior;
  fs.rmSync(dir,{recursive:true,force:true});
}
