const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMachineReports, callReport } = require('../core/machine-reports');

test('an offline, older, or transcript-only node never falls back to local diagnostics', async () => {
  const nodes = new Map([['local', {}], ['old', { remote:true, info:{} }],
    ['executor', { remote:true, info:{ reports:['activity'] }, peer:{ call:async () => 'remote' } }]]);
  const reports = createMachineReports({
    registry:{ node:id => nodes.get(id) }, selfId:() => 'self',
    machines:() => ['self','old','executor','offline'].map(id => ({id,label:id})),
    handlers:{ requests:() => 'local' },
  });
  assert.equal(reports.inventory().machines.find(m => m.id === 'offline').online,false);
  assert.equal(await reports.run('executor','activity'),'remote');
  assert.equal(await reports.run('self','requests'),'local');
  for (const [id,status] of [['offline',503],['unknown',404],['old',409],['executor',409]]) {
    await assert.rejects(reports.run(id,'requests'),{status});
  }
  assert.throws(() => callReport({}, {operation:'toString'}), {status:409});
});
