const test = require('node:test');
const assert = require('node:assert/strict');
const { buildWorkReport } = require('../core/work-report');

test('work report scopes both sides of the ledger before paging and counts only dated usage within the UTC window', () => {
  const now = new Date('2026-06-08T02:00:00Z');
  const row = (id,project,last,engine='claude') => ({id,project,last:Date.parse(last),engine,title:id});
  const rows = [row('a','one','2026-06-08'), row('b','one','2026-06-07','codex'), row('c','one','2026-06-06'),
    row('d','one','2026-06-05'), row('other','two','2026-06-08'), row('old','one','2026-06-01')];
  const usage = {
    a:[['2026-06-01',1000,100],['2026-06-02',10,0],['2026-06-08',15,null]],
    b:[['2026-06-07',40,null]], c:[['2026-06-06',5,.5]], other:[['2026-06-08',50,1]],
  };
  const read = (row,start,add) => (usage[row.id] || []).forEach(values => add(...values));
  const params = {days:7,project:'one',sort:'cost',offset:0,limit:2};
  const first = buildWorkReport(rows,params,read,now);
  assert.equal(first.total,4);
  assert.deepEqual(first.totals,{tokens:70,costUsd:.5,meteredItems:3,pricedItems:1,partialItems:1});
  assert.deepEqual(first.items.map(r=>[r.id,r.pricing,r.costUsd]),[['c','priced',.5],['a','partial',0]]);
  assert.equal(first.daily.reduce((s,d)=>s+d.tokens,0),70);
  const second = buildWorkReport(rows,{...params,offset:2},read,now);
  assert.deepEqual(second.totals,first.totals);
  assert.deepEqual(second.items.map(r=>[r.id,r.pricing,r.tokens]),[['b','unpriced',40],['d','unmetered',null]]);
  const codex = buildWorkReport(rows,{...params,engine:'codex',sort:'tokens'},read,now);
  assert.equal(codex.totals.costUsd,null);
  assert.deepEqual(codex.items.map(r=>r.id),['b']);
  assert.equal(buildWorkReport(rows,{...params,days:0},read,now).totals.tokens,1070);
});
