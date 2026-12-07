// Reports run on the owner of the data. A standalone executor has transcripts but no panel capture store.
function historyReports(worker, codexStats, workRates) {
  return {
    stats: () => worker.read('stats'), 'codex/stats': () => codexStats.read(),
    wrapped: ({ days }) => worker.read('wrapped', days), voyage: () => worker.read('voyage'),
    live: ({ lang }) => worker.read('live', lang),
    work: query => worker.read('work', query, { cache: false }), rate: input => workRates.save(input),
    activity: query => worker.read('activity', query),
  };
}

function callReport(handlers, { operation, input = {} }) {
  if (!handlers || !Object.hasOwn(handlers, operation)) throw Object.assign(new Error('此电脑不提供这项报告'), { status: 409 });
  return handlers[operation](input);
}

function createMachineReports({ registry, machines, selfId, handlers }) {
  const nodeFor = id => registry.node(id === selfId() || id === 'local' ? 'local' : id);
  const operations = node => !node ? [] : node.remote ? node.info.reports || [] : Object.keys(handlers);
  return {
    inventory() {
      return { selfId: selfId(), machines: machines().map(({ id, label }) => {
        const node = nodeFor(id);
        return { id, label, online: !!node, operations: operations(node) };
      }) };
    },
    async run(machineId, operation, input = {}, { timeout = 60000 } = {}) {
      const id = machineId || selfId();
      const node = nodeFor(id);
      if (!node) {
        if (machines().some(m => m.id === id)) throw Object.assign(new Error('这台电脑已离线'), { status: 503 });
        throw Object.assign(new Error('找不到这台电脑'), { status: 404 });
      }
      if (!operations(node).includes(operation)) throw Object.assign(new Error('这台电脑未提供此项数据。请检查节点版本与运行方式。'), { status: 409 });
      const request = { operation, input };
      return node.remote ? node.peer.call('reports.run', request, { timeout }) : callReport(handlers, request);
    },
  };
}
module.exports = { historyReports, callReport, createMachineReports };
