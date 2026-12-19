const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const panel = read('index.html');
const assistant = read('heartflow-ui.js');
const context = vm.createContext({ document: {} });
const evaluate = source => vm.runInContext(source, context);
evaluate("let lang = 'zh';" + panel.slice(panel.indexOf('function ui('), panel.indexOf('// ---------- engine registry')));
evaluate(panel.slice(panel.indexOf('const panelCopy ='), panel.indexOf('function applyLang()')));
evaluate(assistant);

test('all declared panel bindings and assistant messages cover the three panel languages', () => {
  const { panelCopy, hfCopy } = evaluate('({ panelCopy, hfCopy })');
  for (const [, key] of panel.matchAll(/data-i18n(?:-aria-label|-placeholder|-title)?="([\w]+)"/g)) {
    assert.ok(Object.hasOwn(panelCopy, key), key);
  }
  for (const [key, copy] of Object.entries(panelCopy)) {
    assert.equal(copy.length, 3, key);
    assert.ok(copy.every(value => typeof value === 'string' && value.trim()), key);
  }
  const placeholders = value => (value.match(/\{\d+\}/g) || []).sort();
  for (const [zh, copy] of Object.entries(hfCopy)) {
    assert.equal(copy.length, 2, zh);
    for (const value of copy) {
      assert.ok(value.trim(), zh);
      assert.deepEqual(placeholders(value), placeholders(zh), zh);
    }
  }
  for (const [, key] of assistant.matchAll(/hfText\('([^']+)'/g)) assert.ok(Object.hasOwn(hfCopy, key), key);
});

test('inline panel copy includes Japanese when Chinese and English literals are supplied', () => {
  const uiFiles = ['index.html', ...fs.readdirSync(path.join(__dirname, '..', 'panel')).map(file => 'panel/' + file), 'directory-browser.js', 'feishu-help.js', 'session-library.js', 'remote/access-ui.js',
    ...fs.readdirSync(path.join(__dirname, '..')).filter(file => /-ui\.(?:js|mjs)$/.test(file))];
  const quoted = String.raw`(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")`;
  const pair = new RegExp(String.raw`\b(?:ui|rt|tr|copy|text|t)\(\s*(${quoted})\s*,\s*${quoted}\s*\)`, 'gu');
  for (const file of uiFiles) {
    for (const [call, source] of read(file).matchAll(pair)) {
      assert.ok(!/\p{Script=Han}/u.test(source), file + ' is missing Japanese in ' + call);
    }
  }
});

test('a mounted control relabels in place without touching content, values or sibling controls', () => {
  const attributes = { 'data-i18n-placeholder': 'continuePrompt', 'data-i18n-title': 'keyboard' };
  const input = { value:'产物 ↔ 成果物', selectionStart:2, getAttribute:k=>attributes[k], setAttribute:(k,v)=>{attributes[k]=v;} };
  const artifact = { textContent:'产物', getAttribute:k=>k==='data-i18n' ? 'artifacts' : null };
  context.root = { querySelectorAll: () => [input, artifact] };
  evaluate("lang = 'en'; applyPanelCopy(root)");
  assert.equal(artifact.textContent, 'Artifacts');
  assert.equal(attributes.placeholder, 'Continue this conversation…');
  evaluate("lang = 'ja'; applyPanelCopy(root)");
  assert.equal(artifact.textContent, '成果物');
  assert.match(attributes.title, /改行/);
  assert.equal(input.value, '产物 ↔ 成果物');
  assert.equal(input.selectionStart, 2);
});

test('lazy assistant labels follow the current language and leave interpolated source text intact', () => {
  for (const [language, expected] of [['zh','待确认'], ['en','Awaiting review'], ['ja','確認待ち']]) {
    context.language = language;
    assert.equal(evaluate("lang = language; hfLabel('pending')"), expected);
    assert.ok(evaluate("hfText('判断依据 · {0} 条引用', 6)").includes('6'));
    assert.ok(evaluate("hfText('依据：{0}', '産物 $& {0}')").endsWith('産物 $& {0}'));
  }
});

test('a language change refreshes a running conversation without reopening it or sending a request', async () => {
  const calls = [];
  const box = {};
  const ctx = vm.createContext({
    LANGS:[{code:'zh'},{code:'en'},{code:'ja'}], lang:'zh', state:{type:'sessions'}, chatView:{run:{}},
    localStorage:{setItem:(...args)=>calls.push(args)}, $:()=>box,
    captureChatPosition:()=>({top:124}), applyLang(){}, renderList(){},
    refreshChatLanguage:(view, position)=>calls.push([view.run, position.top]),
  });
  vm.runInContext(panel.slice(panel.indexOf('async function setLang('), panel.indexOf("$('#langSel').onchange")), ctx);
  await ctx.setLang('en');
  await ctx.setLang('ja', false);
  assert.deepEqual(calls, [['panel-lang','en'], [ctx.chatView.run,124], [ctx.chatView.run,124]]);
});

test('cross-device access errors use the saved or browser language and clear the key from the URL', async () => {
  const script = read('http/panel-access.html').match(/<script>([\s\S]+?)<\/script>/)[1];
  for (const [saved, browser, code, match] of [['ja','en',401,/期限切れ/], [null,'en-US',401,/expired/], ['zh-CN','ja',403,/拒绝/]]) {
    const status = {}, history = [];
    const ctx = {document:{documentElement:{},querySelector:()=>status},location:{hash:'#fixture',pathname:'/panel-access'},
      navigator:{language:browser},localStorage:{getItem:()=>saved},history:{replaceState:(...args)=>history.push(args)},
      fetch:async()=>({ok:false,status:code})};
    await vm.runInNewContext(script,ctx);
    assert.match(status.textContent, match);
    assert.deepEqual(history, [[null,'','/panel-access']]);
  }
});
