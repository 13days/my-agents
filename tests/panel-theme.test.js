const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)[1];

test('appearance preferences restore the color scheme and load only the chosen skin', () => {
  const saved = 'glass';
  const dataset = {}, media = { matches: true }, attributes = new Map();
  const stylesheet = {
    getAttribute: name => attributes.get(name),
    hasAttribute: name => attributes.has(name),
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
  };
  const context = vm.createContext({
    window: { matchMedia: () => media },
    document: { documentElement: { dataset, style: {} }, getElementById: () => stylesheet },
    localStorage: { getItem: name => name === 'panel-theme' ? saved : null },
  });
  vm.runInContext(bootstrap, context);
  assert.deepEqual(dataset, { skin: 'glass', theme: 'dark' });
  assert.equal(attributes.get('href'), '/themes/glass.css');

  media.matches = false;
  context.applyTheme(saved);
  assert.deepEqual(dataset, { skin: 'glass', theme: 'light' });
  assert.equal(attributes.get('href'), '/themes/glass.css');

  media.matches = true;
  for (const [preference, skin, theme] of [
    ['paper', 'paper', 'light'], ['light', 'light', 'light'], ['dark', 'dark', 'dark'],
    ['retired', 'system', 'dark'], [null, 'system', 'dark'],
  ]) {
    context.applyTheme(preference);
    assert.deepEqual(dataset, { skin, theme });
    assert.equal(attributes.has('href'), false);
  }
});
