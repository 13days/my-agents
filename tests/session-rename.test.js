const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');

// Minimal DOM stand-in: enough for editSession to build, mount and submit its dialog.
function element(tag) {
  const node = { tag, children: [], hidden: false, disabled: false, value: '', textContent: '', className: '', listeners: {},
    set innerHTML(html) {
      this.form = element('form'); this.form.onsubmit = null;
      this.paragraph = element('p'); this.input = element('input');
      this.cancel = element('button'); this.save = element('button'); this.error = element('p');
    },
    querySelector(selector) {
      return { form: this.form, p: this.paragraph, input: this.input, 'button[type="button"]': this.cancel, 'button[type="submit"]': this.save, '.session-dialog-error': this.error }[selector];
    },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    append(child) { this.children.push(child); child.parent = this; },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); },
    showModal() { this.open = true; }, close() { this.open = false; }, select() {},
  };
  return node;
}

test('rename opens a mounted dialog and saves the new title through the session API', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const start = source.indexOf('function editSession('), end = source.indexOf('function showEmpty(', start);
  const calls = [], body = element('body');
  const item = { key: '01a21bd2-fe5c-7a62-879d-4de9d0ed7655', name: '旧名称' };
  const context = vm.createContext({
    document: { body, createElement: element, querySelector: () => ({ textContent: '' }) },
    chatView: {}, state: { type: 'sessions', items: [item], current: null }, chatPageCache: new Map(), sessionNavigation: null,
    localStorage: { removeItem() {} }, ConversationState: { sessionGroups: rows => rows },
    rt: zh => zh, esc: s => s, toast() {}, renderList() {}, showEmpty() {}, $: () => ({ firstChild: {} }),
    api: async (method, url, data) => { calls.push({ method, url, data }); return { ok: true, title: data.title }; },
  });
  vm.runInContext(source.slice(start, end), context);
  context.editSession(item, 'rename');
  const dialog = body.children[0];
  assert.ok(dialog, 'dialog must be mounted into the page');
  assert.equal(dialog.open, true);
  dialog.input.value = '新名称';
  await dialog.form.onsubmit({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [{ method: 'PATCH', url: 'sessions/01a21bd2-fe5c-7a62-879d-4de9d0ed7655', data: { title: '新名称' } }]);
  assert.equal(item.name, '新名称');
  assert.equal(body.children.length, 0, 'dialog is removed after saving');
});
