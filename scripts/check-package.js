// Verify the actual published artifact, not the working tree.
const assert = require('node:assert/strict');
const { loadPanelThemes } = require('../http/panel-themes');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const net = require('node:net');
const { once } = require('node:events');
// Synchronous CLI probes can block this test past the isolated server's
// keep-alive timeout. Avoid reusing a stale socket across those probes.
const fetch = (url, options = {}) => globalThis.fetch(url, {
  ...options, headers: { ...options.headers, connection: 'close' },
});
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-package-'));
async function freePort() {
  const server = net.createServer(); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const port = server.address().port; await new Promise(resolve => server.close(resolve)); return port;
}
(async () => {
  let child, output = '';
  try {
    const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', temp], { encoding: 'utf8' }))[0];
    execFileSync('tar', ['-xzf', path.join(temp, packed.filename), '-C', temp]);
    const cwd = path.join(temp, 'package');
    for (const asset of ['core/proxy-process-worker.js', 'channels/im-worker.js', 'core/coordination-worker.js', 'http/web-worker.js', 'assets/my-agents.png', 'vendor/qr.js', 'vendor/smol-toml.cjs', 'chat-code.js', 'chat-code-worker.js',
      'vendor/highlight/highlight.min.js', 'vendor/highlight/LICENSE', 'scripts/ensure-node.sh',
      'docs/engine-compatibility.md', 'docs/threat-model.md', 'SECURITY.md', 'scripts/check-engines.js',
      'engines/claude/stats.js', 'remote/cli.js', 'remote/access-ui.js', 'skills/my-agents/SKILL.md', 'skills/my-agents/agents/openai.yaml', 'docs/remote-cli.md',
      'feishu-task-recovery.js', 'core/execution-read.js', 'wecom-ui.js', 'toolbox-ui.mjs', 'reports-ui.js', 'session-library.js',
      'chat-timeline.js', 'chat-timeline.css', 'chat-window.js', 'chat-window.css', 'chat-drafts.js', 'chat-actions.js', 'chat-actions.css', 'chat-insights.js', 'chat-insights.css',
      'core/session-folders.js', 'core/machine-reports.js', 'directory-browser.js', 'engines/deepseek/index.js', 'engines/deepseek/history.js']) {
      if (!fs.statSync(path.join(cwd, asset)).size) throw Error('Missing packaged asset: ' + asset);
    }
    execFileSync('npm', ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd, stdio: 'pipe', timeout: 180000 });
    const port = await freePort(), proxy = await freePort();
    const isolated = path.join(temp, 'home'); fs.mkdirSync(isolated);
    // Run the packed lifecycle script without installing IM binaries into the
    // developer's home or exercising third-party package lifecycle scripts.
    const bin = path.join(isolated, '.local', 'bin');
    fs.mkdirSync(bin, { recursive:true });
    const marker = path.join(isolated, 'probed');
    for (const tool of ['lark-cli','wecom-cli']) {
      fs.writeFileSync(path.join(bin,tool), '#!/bin/sh\n[ "$1" = "--version" ] || exit 1\necho "'+tool+'" >> "$HOME/probed"\n', {mode:0o755});
    }
    execFileSync('npm', ['run','postinstall'], {cwd,timeout:20000,env:{
      ...process.env, HOME:isolated, PATH:bin + path.delimiter + process.env.PATH, npm_config_offline:'true',
    }});
    assert.deepEqual(fs.readFileSync(marker,'utf8').trim().split('\n').sort(), ['lark-cli','wecom-cli']);
    const init = JSON.parse(execFileSync(process.execPath, ['server.js','acp'], {
      cwd, env:{...process.env, HOME:isolated}, timeout:10000, encoding:'utf8',
      input:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize'})+'\n',
    }));
    assert.equal(init.result.serverInfo.version, packed.version);
    assert.deepEqual(init.result.capabilities.modes, ['default']);
    child = spawn(process.execPath, ['server.js'], { cwd, env: { ...process.env,
      HOME: isolated, MY_AGENTS_HOME: path.join(isolated, 'panel'), CLAUDE_DIR: path.join(isolated, 'claude'),
      CODEX_HOME: path.join(isolated, 'codex'), AGENTS_HOME: path.join(isolated, 'agents'),
      PORT: String(port), PROXY_PORT: String(proxy), MY_AGENTS_NO_PROXY_SETUP: '1', MY_AGENTS_BIND: '127.0.0.1'
    }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', b => { output = (output + b).slice(-8000); });
    child.stderr.on('data', b => { output = (output + b).slice(-8000); });
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) throw Error('Packaged server exited: ' + output);
      const base = `http://127.0.0.1:${port}`;
      const ready = await fetch(base + '/api/health', { signal: AbortSignal.timeout(1000) })
        .then(r => r.ok ? r.json() : null).catch(() => null);
      if (ready?.ready) {
        const activity = await (await fetch(base + '/api/chat/status?cluster=1')).json();
        assert.deepEqual(activity.sources[0].executors, []);
        const read = async pathname => {
          const response = await fetch(base + pathname);
          if (!response.ok) throw Error(`Packaged panel returned ${response.status} for ${pathname}`);
          return response.json();
        };
        const clientEnv = { ...process.env, MY_AGENTS_PANEL_URL: base, MY_AGENTS_TOKEN: '', MY_AGENTS_CLIENT_DIR: path.join(temp, 'remote-client') };
        const validated = JSON.parse(execFileSync(process.execPath, ['server.js','skill','validate','skills/my-agents','--strict','--json'], {cwd, env:clientEnv, encoding:'utf8'}));
        if (!validated.valid || validated.errors.length || validated.warnings.length) throw Error('Packaged skill failed strict validation');
        const skillInstallDir = path.join(temp, 'installed-skills');
        execFileSync(process.execPath, ['server.js','skill','install','--dir',skillInstallDir], {cwd, env:clientEnv, encoding:'utf8'});
        if (fs.readFileSync(path.join(skillInstallDir, 'my-agents', 'SKILL.md'), 'utf8') !== fs.readFileSync(path.join(cwd, 'skills/my-agents/SKILL.md'), 'utf8')) {
          throw Error('Installed SKILL.md does not match packaged SKILL.md');
        }
        const swapped = JSON.parse(execFileSync(process.execPath, ['server.js','remote','panel','restart-component','--component','web','--generation',String(ready.components.web.generation)], { cwd, env:clientEnv, encoding:'utf8' }));
        assert.ok(swapped.ready && swapped.pid !== ready.components.web.pid && swapped.generation > ready.components.web.generation);
        assert.equal(ready.components.execution.pid,child.pid);
        const identity = JSON.parse(execFileSync(process.execPath, ['server.js','remote','whoami'], {cwd, env: clientEnv, encoding:'utf8'}));
        if (identity.protocol !== 1 || identity.panel !== base) throw Error('Packaged remote CLI could not connect to packaged panel');
        const work = JSON.parse(execFileSync(process.execPath, ['server.js','remote','reports','work','--days','7'], {cwd, env:clientEnv, encoding:'utf8'}));
        if (work.total !== 0 || work.totals.costUsd !== null) throw Error('Packaged CLI work report returned incorrect empty totals');
        const [engines, wecom, folders, initial, sessionTags] = await Promise.all([
          read('/api/engines'), read('/api/wecom'), read('/api/workspaces/directories?machineId=local&path=~'), read('/api/heartflow'), read('/api/session-tags'),
        ]);
        if (!engines.engines.some(engine => engine.id === 'deepseek') || !wecom.config || !Array.isArray(folders.directories)) {
          throw Error('Packaged engine, WeCom or directory browser unavailable');
        }
        const collaboration = await read('/api/collaboration/list');
        assert.deepEqual(collaboration.hosted, []);
        assert.deepEqual(collaboration.joined, []);
        assert.deepEqual(collaboration.relay, { configured:false, connected:false, origin:'' });
        assert.ok(!fs.existsSync(path.join(cwd, 'relay/server.js')), 'standalone relay is not part of the panel runtime');
        const favorites = await read('/api/session-folders');
        if (!favorites.folders?.some(f => f.id === favorites.defaultFolderId) || !favorites.locations) throw Error('Packaged session folders unavailable');
        if (!Array.isArray(sessionTags.tags) || sessionTags.automation?.enabled !== false) throw Error('Packaged session tags unavailable');
        for (const enabled of [true, false]) {
          const response = await fetch(base + '/api/session-tags', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({action:'configureTopics', enabled}) });
          if (!response.ok || (await response.json()).automation?.enabled !== enabled) throw Error('Packaged AI tag settings unavailable');
        }
        const reports = await read('/api/reports/machines');
        if (!reports.machines.find(m => m.id === reports.selfId)?.operations.includes('activity')) throw Error('Packaged machine reports unavailable');
        const page = await fetch(base + '/sessions/example');
        const html = await page.text();
        assert.ok(page.ok);
        assert.ok(html.includes('takeShareFragment()') && html.includes('#share/'), 'packaged panel accepts share links');
        for (const [file, marker] of [
          ['panel/conversation-search.js', 'function createConversationSearch('],
          ['panel/reply-notifications.js', 'function createReplyNotifications('],
          ['panel/split-workspace.js', 'function createSplitWorkspace('],
          ['panel/session-tags.js', 'function createSessionTagView('],
          ['panel/collaboration.js', 'function createCollaboration('],
          ['panel/collaboration.css', '.collaboration-dialog'],
        ]) {
          const attr = file.endsWith('.css') ? 'href' : 'src';
          assert.ok(html.includes(`${attr}="/${file}"`), file);
          const response = await fetch(base + '/' + file);
          assert.equal(response.status, 200);
          const body = await response.text();
          assert.equal(body, fs.readFileSync(path.join(cwd, file), 'utf8'));
          assert.ok(body.includes(marker), file);
          if (file.endsWith('conversation-search.js')) assert.ok(body.includes('data-manage-tags'));
        }
        const wallpaperScript = await fetch(base + '/panel-wallpaper.js');
        assert.ok(html.includes('id="wallpaperFile"') && html.includes('src="/panel-wallpaper.js"'));
        assert.match(html, /id="wallpaperTransparency" type="range" min="0" max="100"/);
        assert.equal(wallpaperScript.status, 200);
        assert.equal(await wallpaperScript.text(), fs.readFileSync(path.join(cwd, 'panel-wallpaper.js'), 'utf8'));
        const sourceThemes = loadPanelThemes(path.join(__dirname, '..', 'themes'), message => { throw Error(message); });
        assert.equal(sourceThemes.themes.filter(theme => theme.default).length, 1);
        const { themes } = JSON.parse(execFileSync(process.execPath, ['server.js','remote','panel','themes'], {cwd, env:clientEnv, encoding:'utf8'}));
        assert.deepEqual(themes, sourceThemes.themes);
        assert.deepEqual(JSON.parse(html.match(/id="panelThemes">([^<]+)<\/script>/)[1]), themes);
        for (const [url, asset] of sourceThemes.assets) {
          const response = await fetch(base + url);
          assert.ok(response.ok && response.headers.get('content-type') === asset.type, url);
          assert.deepEqual(Buffer.from(await response.arrayBuffer()), fs.readFileSync(asset.file), url);
        }
        const missingTheme = await fetch(base + '/themes/missing.css');
        if (missingTheme.status !== 404) throw Error('Missing themes must return 404');
        const missing = await fetch(base + '/missing-panel-script.js');
        if (missing.status !== 404 || missing.headers.get('content-type')?.includes('html')) throw Error('Missing scripts must not receive an HTML fallback');
        const runtime = await read('/api/im-runtime');
        if (typeof wecom.config.worktree !== 'boolean' || typeof runtime.nativeAutoAccept !== 'boolean') throw Error('Packaged IM settings unavailable');
        const unchanged = await read('/api/heartflow?revision=' + encodeURIComponent(initial.revision));
        if (!initial.revision || !unchanged.unchanged || unchanged.messages || !unchanged.runtime) throw Error('Assistant revision polling failed');
        console.log('Packaged panel serves the engines, WeCom, directory browser and incremental assistant status'); return;
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw Error('Packaged server failed health check: ' + output);
  } finally {
    if (child && child.exitCode === null) { const ended = once(child, 'exit'); child.kill('SIGTERM'); const force = setTimeout(() => child.kill('SIGKILL'), 3000); await ended; clearTimeout(force); }
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
