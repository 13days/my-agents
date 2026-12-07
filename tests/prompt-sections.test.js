const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'reports-ui.js'), 'utf8'), ctx);
const split = raw => structuredClone(ctx.splitPromptSections(raw));

test('prompt sections follow heading and envelope scopes in order', () => {
  const source = ['before', '<skills_instructions>', '## Skills', 'Intro', '### Skill roots', '- `r0`', '### Available skills', '- an example', '</skills_instructions>', 'after'].join('\r\n');
  const rows = split(source);
  assert.deepEqual(rows.map(r => r.path), [[], ['skills_instructions','Skills'], ['skills_instructions','Skills','Skill roots'], ['skills_instructions','Skills','Available skills'], []]);
  assert.deepEqual(rows.map(r => r.chunks[0].text), ['before','Intro','- `r0`','- an example','after']);
});

test('headings and tags inside fenced examples stay literal, including unclosed fences', () => {
  const source = ['# First', '````md', '# example', '<system-reminder>', '```', '</system-reminder>', '````', '## Second', '~~~', '# literal'].join('\n');
  assert.deepEqual(split(source), [
    {path:['First'], chunks:[{code:'# example\n<system-reminder>\n```\n</system-reminder>'}]},
    {path:['First','Second'], chunks:[{code:'# literal'}]},
  ]);
});
test('unmatched tags, plain lists and empty Markdown headings remain readable', () => {
  assert.deepEqual(split('## Empty\n## Next\n<example>\n- entry').map(r => [r.path,r.chunks]), [
    [['Empty'],[]], [['Next'],[{text:'<example>\n- entry'}]],
  ]);
});

test('multiword block names survive in the reader alongside ordinary XML attributes', () => {
  const rows = split('<permissions instructions>\nrules\n</permissions instructions>\n<tools type="list">\nitems\n</tools>');
  assert.deepEqual(rows.map(r => r.path), [['permissions instructions'], ['tools']]);
});
