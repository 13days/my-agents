const test = require('node:test');
const assert = require('node:assert/strict');
const { store, bind } = require('../chat-drafts');
const image = { mimeType: 'image/png', data: 'YWJj' };
function setup() {
  let now = Date.now();
  const data = new Map();
  const storage = { get length() { return data.size; }, key: i => [...data.keys()][i],
    getItem: k => data.get(k), setItem: (k,v) => data.set(k,v), removeItem: k => data.delete(k) };
  const reload = () => store(() => storage, () => now);
  const cache = reload(), view = {sessionId:'a', attachments:[]};
  const input = new EventTarget();
  input.setSelectionRange = (selectionStart, selectionEnd, selectionDirection) => Object.assign(input, {selectionStart,selectionEnd,selectionDirection});
  const draft = bind(cache,view,()=>{},()=>{});
  draft.mount(input);
  input.value = '你好'; input.setSelectionRange(0,1,'backward'); view.attachments.push(image);
  return { draft, input, view, reload, storage, cache, expire() { now += 86400000; } };
}
test('drafts survive reload with images and selection, migrate by session and expire', () => {
  const {draft,reload,expire} = setup();
  draft.capture();
  assert.deepEqual(reload().read('a'), {text:'你好',images:[image],start:0,end:1,direction:'backward'});
  assert.equal(reload().read('b').text,'');
  draft.rekey('b'); assert.equal(reload().read('a').text,''); assert.equal(reload().read('b').text,'你好');
  expire(); assert.equal(reload().read('b').text,'');
});
test('submission clears storage, failed delivery restores only into untouched input', () => {
  const {draft,input,view,reload} = setup();
  const fail = draft.take(); input.value = ''; view.attachments = [];
  assert.equal(reload().read('a').text,'');
  fail(); assert.equal(input.value,'你好'); assert.deepEqual(view.attachments,[image]);
  assert.equal(reload().read('a').text,'你好');
  const late = draft.take(); view.attachments = []; input.value = 'other'; input.dispatchEvent(new Event('input'));
  late(); assert.equal(input.value,'other'); draft.dispose(); assert.equal(reload().read('a').text,'');
});
test('quota errors leave no stale draft and preserve current input in memory', () => {
  const {draft,input,storage,cache,reload} = setup(); draft.capture();
  storage.setItem = () => { throw Error('quota'); }; input.value='new'; draft.capture();
  assert.equal(cache.read('a').text,'new'); assert.equal(reload().read('a').text,'');
});

test('cached selection and late failure cannot replace a split composer or revive a sent draft', () => {
  const { draft, input, view, reload } = setup(); draft.capture();
  const other = reload(), otherView = {sessionId:'a',attachments:[]}, field = new EventTarget();
  field.setSelectionRange = (selectionStart, selectionEnd, selectionDirection) => Object.assign(field,{selectionStart,selectionEnd,selectionDirection});
  const split = bind(other, otherView, () => {}, () => {}); split.mount(field);
  field.value = 'split'; split.capture(); input.setSelectionRange(1,1,'none'); draft.capture();
  assert.equal(input.value,'split'); assert.equal(reload().read('a').text,'split');
  split.take(); field.value = ''; otherView.attachments = [];
  draft.sync(); assert.equal(input.value,''); assert.deepEqual(view.attachments,[]);
  input.value = 'mine'; const failed = draft.take(); input.value = '';
  field.value = 'newer'; split.capture(); failed();
  assert.equal(input.value,''); assert.equal(reload().read('a').text,'newer');
});

test('restoring a draft keeps all twenty images',()=>{
  const {draft,view,reload}=setup();
  view.attachments=Array(20).fill(image);
  draft.capture();
  assert.deepEqual(reload().read('a').images,view.attachments);
});
test('a live update checkpoints the last keystroke, refuses volatile drafts and retries after space returns',()=>{
  const {draft,input,storage,cache,reload}=setup();
  const set=storage.setItem;
  input.value='最后一笔';input.dispatchEvent(new Event('input'));
  assert.equal(draft.checkpoint(),true);
  assert.equal(reload().read('a').text,'最后一笔');
  storage.setItem=()=>{throw Error('quota')};
  input.value+='，还有附件';
  assert.equal(draft.checkpoint(),false);
  assert.equal(cache.checkpoint(),false);
  storage.setItem=set;
  assert.ok(cache.checkpoint());
  assert.equal(reload().read('a').text,input.value);
});
