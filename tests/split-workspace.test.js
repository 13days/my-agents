const test = require('node:test');
const assert = require('node:assert/strict');
const { splitLeaves, replaceSplitLeaf, readSplitLayout } = require('../conversation-state');
const pair = (axis, first, second) => ({ axis, ratio: .5, first, second });

test('inserting below the right pane and closing its sibling preserves the left pane and saved proportions', () => {
  const split = pair('x', '', 'second');
  split.ratio = .64;
  const tree = replaceSplitLeaf(split, 'second', pair('y', 'second', 'third'));
  assert.deepEqual(readSplitLayout(JSON.stringify(tree)), tree);
  assert.deepEqual(splitLeaves(tree), ['', 'second', 'third']);
  assert.deepEqual(replaceSplitLeaf(tree, 'second', null), { axis: 'x', ratio: .64, first: '', second: 'third' });
  assert.equal(replaceSplitLeaf(tree, 'third', null), '');
});
test('restoring a damaged, duplicate or oversized layout falls back to a single conversation', () => {
  for (const data of [null,'bad','"other"',pair('x', '', ''),pair('z','','s'),{ ...pair('x','','s'), ratio:1 },
    pair('x',pair('y','','a'),pair('y','b',pair('x','c','d')))]) {
    assert.equal(readSplitLayout(typeof data === 'string' ? data : JSON.stringify(data)), '');
  }
});
