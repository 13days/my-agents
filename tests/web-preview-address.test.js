const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const source = html.slice(html.indexOf('function previewUrl('), html.indexOf('function messageLinks('));
const previewUrl = vm.runInNewContext('(' + source + ')', { URL });

test('the preview address bar repairs repeated or incomplete HTTP prefixes', () => {
  for (const address of ['https://https/www.baidu.com/', 'https://https://www.baidu.com/', 'https:/www.baidu.com', 'https//www.baidu.com', 'www.baidu.com']) {
    assert.equal(previewUrl(address, true)?.href, 'https://www.baidu.com/', address);
  }
  assert.equal(previewUrl('https://http://localhost:8000/docs?q=https://example.com/#top', true)?.href,
    'http://localhost:8000/docs?q=https://example.com/#top');
});

test('preview address repairs preserve actual paths and the HTTP-only link rules', () => {
  for (const url of ['https://https/internal', 'https://example.org/https/www.baidu.com', 'http://[::1]:3000/']) {
    assert.equal(previewUrl(url, true)?.href, url);
  }
  for (const address of ['ftp://example.com', 'javascript:alert(1)', 'https://user:password@example.com/', 'https://']) {
    assert.equal(previewUrl(address, true), null);
  }
  assert.equal(previewUrl('www.baidu.com'), null);
  assert.equal(previewUrl('https://https/www.example.com/').href, 'https://https/www.example.com/');
});

test('the actual popup frame is centered over the zoomed conversation on a left-hand display', () => {
  const link = { click() { this.opened = true; } };
  const popup = {
    outerWidth: 700, outerHeight: 650, screenX: -1500, screenY: 100,
    moveTo(left, top) { this.screenX = left; this.screenY = top; },
    document: { createElement: () => link },
  };
  const parent = {
    screenX: -1500, screenY: 100, outerWidth: 1200, outerHeight: 850,
    innerWidth: 960, innerHeight: 600, open: () => popup,
  };
  const pane = { left: 300, top: 0, width: 660, height: 600 };
  const code = html.slice(html.indexOf('function openWebWindow('), html.indexOf('function closeWebAddress('));
  const open = vm.runInNewContext('(' + code + ')', {
    window: parent, screen: { availLeft: -1600, availTop: 0, availWidth: 1600, availHeight: 1050 },
    $: () => ({ getBoundingClientRect: () => pane }),
  });
  assert.equal(open(new URL('https://example.org/')), true);
  assert.ok(Math.abs(popup.screenX + popup.outerWidth / 2 - (-712.5)) <= 0.5);
  assert.equal(popup.screenY + popup.outerHeight / 2, 575);
  assert.equal(link.opened, true);
});
