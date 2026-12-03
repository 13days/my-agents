// Each execution node advertises metadata over hello and reads files through its own adapter.
function toolboxCapabilities({ project = [], global = [], managed = true, otherResources = [] }) {
  const toolbox = [...project, ...global];
  return { toolbox, toolboxProjectKinds: project, resources: managed ? [...toolbox, ...otherResources] : otherResources };
}

function describeTools({ id, meta, capabilities }, legacy = false) {
  const resources = capabilities.resources || [];
  const kinds = (capabilities.toolbox || (legacy ? resources : [])).filter(kind => kind !== 'config');
  // First-generation peers advertised their kinds but only plugins were global-only.
  const projectKinds = capabilities.toolboxProjectKinds ?? (legacy ? kinds.filter(kind => kind !== 'plugins') : []);
  return { id, label: meta.label, kinds, projectKinds: kinds.filter(kind => projectKinds.includes(kind)),
    manageable: kinds.filter(kind => resources.includes(kind)) };
}

function defaultToolEngine(engines, preferred) {
  return (engines.find(engine => engine.id === preferred && engine.kinds.length)
    || engines.find(engine => engine.kinds.length))?.id || '';
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

// Runs in the history worker. Treat the caller's kinds as a filter, never as authorization
// to read another kind. The same request and response shape works with older hubs.
function readToolbox(adapter, { scope, kinds, kind, key, lang }) {
  if (!adapter?.toolbox) fail(400, '这台电脑的引擎没有可读取的工具箱');
  const catalog = describeTools(adapter);
  const visible = (scope ? catalog.projectKinds : catalog.kinds).filter(type => !kinds || kinds.includes(type));
  if (kind && !visible.includes(kind)) fail(400, '此引擎或项目不提供该类工具');
  if (key) {
    if (!kind) fail(400, '请选择工具类型');
    const data = adapter.toolbox.get(kind, key, scope, lang);
    if (!data) fail(404, lang === 'en' ? 'Tool not found' : '工具不存在');
    return { status: 200, data };
  }
  const items = (kind ? [kind] : visible).flatMap(type =>
    adapter.toolbox.list(type, scope, lang).map(row => ({
      kind: type, key: row.key || row.name, name: row.name, description: row.description, origin: row.origin, source: row.source,
    })));
  return { status: 200, data: { kinds: visible, items } };
}

function createToolbox({ registry, machines, selfId, projects, readLocal }) {
  return async function queryToolbox(operation, params, lang) {
    const self = selfId(), allMachines = machines();
    const nodeFor = id => registry.node(id === self ? 'local' : id);
    const supportsToolbox = node => !!node && (!node.remote || node.info.toolbox === true);
    const engineCatalog = node => Array.from(node?.engines.values() || [], engine => describeTools(engine, node.remote));
    if (operation === 'machines') {
      const allProjects = projects();
      return { selfId: self, machines: allMachines.map(({ id, label }) => {
        const node = nodeFor(id), engines = engineCatalog(node);
        return { id, label, online: !!node, supported: supportsToolbox(node), engines,
          defaultEngine: defaultToolEngine(engines, registry.defaultId()),
          projects: allProjects.filter(p => p.paths[id]).map(({ id, name }) => ({ id, name })) };
      }) };
    }
    if (operation !== 'list' && operation !== 'get') fail(404, '工具箱接口不存在');
    const id = params.get('machineId') || self;
    if (!allMachines.some(machine => machine.id === id)) fail(404, '找不到这台电脑');
    const node = nodeFor(id);
    if (!node) fail(503, '这台电脑已离线，重新连接后再试');
    if (!supportsToolbox(node)) fail(409, '请更新这台电脑上的 my-agents 并重新连接，以查看工具箱');
    const engines = engineCatalog(node);
    const name = params.get('engine') || defaultToolEngine(engines, registry.defaultId());
    const engine = engines.find(engine => engine.id === name);
    if (!engine?.kinds.length) fail(400, '这台电脑没有所选引擎或该引擎没有可浏览的工具');
    const kind = params.get('kind') || '', key = params.get('key') || '', project = params.get('workspaceId');
    if (operation === 'get' ? !kind || !key : !!key) fail(400, '工具查询参数无效');
    const scope = project ? projects().find(p => p.id === project)?.paths[id] : '';
    if (project && !scope) fail(404, '此项目在这台电脑上没有配置目录');
    const kinds = scope ? engine.projectKinds : engine.kinds;
    if (kind && !kinds.includes(kind)) fail(400, '此引擎或项目不提供该类工具');
    const input = { engine: name, kinds, kind, key, scope, lang };
    const result = node.remote ? await node.peer.call('toolbox.read', input, { timeout: 30000 }) : await readLocal(input);
    if (result.status !== 200) fail(result.status, result.data.error);
    return { ...result.data, machineId: id, engine: name };
  };
}
module.exports = { createToolbox, readToolbox, toolboxCapabilities };
