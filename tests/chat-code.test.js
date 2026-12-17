const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function highlighter() {
  let response;
  const self = { postMessage(msg) { response = msg; } };
  const ctx = vm.createContext({ self, importScripts(url) {
    assert.equal(url, '/vendor/highlight/highlight.min.js');
    vm.runInContext(read(url), ctx);
  } });
  vm.runInContext(read('chat-code-worker.js'), ctx);
  return (source, language) => {
    self.onmessage({data:{source, language}});
    return response;
  };
}
test('offline highlighting handles Go, inferred code, aliases and hostile strings', () => {
  const highlight = highlighter();
  const source = 'if matcher.MatchString(path) && !strings.Contains(path, "*") {\n    return "", true\n}';
  for (const language of ['go','golang','']) {
    const result = highlight(source,language);
    assert.equal(result.language,'go');
    assert.match(result.html, /hljs-keyword/);
    assert.match(result.html, /hljs-title function_/);
    assert.match(result.html, /hljs-string/);
    assert.match(result.html, /hljs-literal/);
    assert.ok(result.html.includes('\n    '));
  }
  assert.match(highlight('const msg = "<img onerror=alert(0)>";','js').html,/&lt;img/);
  assert.equal(highlight('plain','unknown-grammar').html, undefined);
  assert.equal(highlight('hello','').html, undefined);
});
test('no parsing of partial, plain or oversized blocks, and stale results never replace the source', () => {
  let worker, calls = 0;
  const ctx = vm.createContext({
    Worker:class { constructor(){ worker = this; } postMessage(){ calls++; } },
    setTimeout(){}, clearTimeout(){},
  });
  vm.runInContext(read('chat-code.js'), ctx);
  const code = { textContent:'x'.repeat(48001) };
  const node = { isConnected:true, dataset:{language:'js'}, querySelector:()=>code, hasAttribute:key=>key==='data-incomplete' };
  ctx.ChatCode.observe(node);
  node.hasAttribute = ()=>false;
  ctx.ChatCode.observe(node);
  code.textContent = 'let x = 1';
  node.dataset.language = 'text';
  ctx.ChatCode.observe(node);
  assert.equal(calls,0);
  node.dataset.language = 'js';
  ctx.ChatCode.observe(node);
  assert.equal(calls,1);
  code.textContent = 'let x = 10';
  worker.onmessage({data:{html:'outdated'}});
  assert.equal(code.innerHTML,undefined);
});
