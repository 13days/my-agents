const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('yaml');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('issue forms parse and direct security reports to the private GitHub channel', () => {
  const form = name => yaml.parse(read('.github/ISSUE_TEMPLATE/' + name + '.yml'));
  const link = form('config').contact_links[0].url;
  assert.equal(link, require('../package.json').repository.url.replace(/\.git$/, '') + '/security/advisories/new');
  assert.ok(read('SECURITY.md').includes(link));
  assert.ok(form('bug').body[0].attributes.value.includes(link));
  for (const name of ['bug','feature']) {
    const fields = form(name).body.filter(field => field.type !== 'markdown');
    assert.ok(fields.some(field => field.validations?.required));
    assert.ok(fields.every(field => field.id && field.attributes.label));
    assert.equal(new Set(fields.map(field => field.id)).size, fields.length);
  }
});

test('contribution and compatibility guides agree with the protocols and the recorded binaries', () => {
  const { PROTOCOL } = require('../remote/catalog');
  const { ACP_PROTOCOL_VERSION } = require('../core/acp-server');
  const guide = read('CONTRIBUTING.md');
  assert.ok(guide.includes(PROTOCOL.name + '` ' + PROTOCOL.major + '.' + PROTOCOL.minor));
  assert.ok(guide.includes(ACP_PROTOCOL_VERSION));
  const matrix = read('docs/engine-compatibility.md');
  for (const fixture of Object.values(require('./fixtures/engines/loopback-2026-12.json'))) {
    assert.ok(matrix.includes(fixture.version), fixture.version);
  }
  for (const file of ['SECURITY.md','CONTRIBUTING.md','docs/threat-model.md','docs/engine-compatibility.md']) {
    for (const [,target] of read(file).matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      if (!target.startsWith('https://')) assert.ok(fs.existsSync(path.resolve(root,path.dirname(file),target)), file+' -> '+target);
    }
  }
});
