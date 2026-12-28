const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { run, linuxUnit, macPlist } = require('../node/service-cli');

test('Linux service installer writes a persistent cluster panel unit and starts it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-service-')), calls = [];
  try {
    const exec = (command, args) => { calls.push([command, args]); return { status: 0, stdout: 'ok', stderr: '' }; };
    const result = run(['install', '--bind', '0.0.0.0', '--port', '4321', '--proxy-port', '4322'], { platform: 'linux', home, exec, serverPath: '/opt/my-agents/server.js', out: { log() {} } });
    const unit = fs.readFileSync(result.unitFile, 'utf8');
    assert.match(unit, /ExecStart="[^"]+" "\/opt\/my-agents\/server\.js"/);
    assert.match(unit, /Environment="MY_AGENTS_BIND=0\.0\.0\.0"/);
    assert.match(unit, /Environment="PORT=4321"/);
    assert.match(unit, /Environment="PROXY_PORT=4322"/);
    assert.match(unit, /Restart=always/);
    assert.deepEqual(calls.map(call => call[1]), [['--user', 'daemon-reload'], ['--user', 'enable', '--now', 'my-agents-panel.service']]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('service installs preserve a separate Claude login only for opted-in panels', () => {
  const env = { MY_AGENTS_CLAUDE_NATIVE_CONFIG: '1', CLAUDE_CONFIG_DIR: '/login', CLAUDE_CODE_OAUTH_TOKEN: 'not-for-install' };
  for (const build of [linuxUnit, macPlist]) {
    const spec = { env, dataDir: '/data', claudeDir: '/native' };
    const panel = build(spec);
    assert.ok(panel.includes('MY_AGENTS_CLAUDE_NATIVE_CONFIG'));
    assert.ok(panel.includes('CLAUDE_CONFIG_DIR') && panel.includes('/login'));
    assert.doesNotMatch(panel, /not-for-install/);
    assert.doesNotMatch(build({ ...spec, mode: 'node' }), /CLAUDE_CONFIG_DIR|MY_AGENTS_CLAUDE_NATIVE_CONFIG/);
    assert.doesNotMatch(build({ ...spec, env: { CLAUDE_CONFIG_DIR: '/shell' } }), /CLAUDE_CONFIG_DIR/);
  }
});

test('systemd unit escapes paths and percent specifiers', () => {
  const unit = linuxUnit({ serverPath: '/tmp/A B/100%/server.js', nodePath: '/usr/bin/node', workDir: '/tmp/A B', dataDir: '/tmp/data', claudeDir: '/tmp/claude', bind: '127.0.0.1', port: '4321', proxyPort: '4322', env: { PATH: '/usr/bin' } });
  assert.match(unit, /WorkingDirectory=\/tmp\/A\\x20B/);
  assert.match(unit, /100%%\/server\.js/);
});

test('no-systemd fallback forwards explicit bind/port/proxyPort/claudeDir/home args and overrides env', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-fallback-explicit-'));
  try {
    const customHome = path.join(home, 'custom-data');
    const customClaude = path.join(home, 'custom-claude');
    const launched = [];
    const result = run(
      ['install', '--bind', '0.0.0.0', '--port', '5321', '--proxy-port', '5322', '--home', customHome, '--claude-dir', customClaude],
      {
        platform: 'linux',
        home,
        serverPath: '/opt/my-agents/server.js',
        out: { log() {} },
        env: {
          MY_AGENTS_BIND: '10.0.0.1',
          PORT: '9999',
          PROXY_PORT: '9998',
          CLAUDE_DIR: '/env/claude',
          MY_AGENTS_HOME: '/env/data',
          CUSTOM_FLAG: 'keep-me',
        },
        exec: () => ({ status: 1, stdout: '', stderr: 'Failed to connect to bus' }),
        launch: (cmd, args, opts) => {
          launched.push({ cmd, args, opts });
          return { pid: 51515, unref() {} };
        },
      },
    );
    assert.equal(result.fallback, true);
    assert.equal(result.pid, 51515);
    assert.equal(launched.length, 1);
    assert.deepEqual(launched[0].args, ['/opt/my-agents/server.js']);
    assert.equal(launched[0].opts.env.MY_AGENTS_BIND, '0.0.0.0');
    assert.equal(launched[0].opts.env.PORT, '5321');
    assert.equal(launched[0].opts.env.PROXY_PORT, '5322');
    assert.equal(launched[0].opts.env.MY_AGENTS_HOME, path.resolve(customHome));
    assert.equal(launched[0].opts.env.CLAUDE_DIR, path.resolve(customClaude));
    assert.equal(launched[0].opts.env.MY_AGENTS_NO_PROXY_SETUP, '1');
    assert.equal(launched[0].opts.env.MY_AGENTS_BACKGROUND_SERVICE, '1');
    assert.equal(launched[0].opts.env.CUSTOM_FLAG, 'keep-me');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('service run respects injected env defaults and keeps 127.0.0.1 as default bind', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-env-defaults-'));
  try {
    const envDataDir = path.join(home, 'env-data');
    const envClaudeDir = path.join(home, 'env-claude');
    const injectedEnv = {
      MY_AGENTS_BIND: '192.168.1.20',
      PORT: '6100',
      PROXY_PORT: '6101',
      CLAUDE_DIR: envClaudeDir,
      MY_AGENTS_HOME: envDataDir,
      PATH: '/usr/local/bin:/usr/bin',
    };

    // Linux systemd uses injected env defaults when CLI flags are omitted
    const systemdResult = run(['install'], {
      platform: 'linux',
      home,
      env: injectedEnv,
      exec: () => ({ status: 0, stdout: 'ok', stderr: '' }),
      serverPath: '/opt/my-agents/server.js',
      out: { log() {} },
    });
    const unit = fs.readFileSync(systemdResult.unitFile, 'utf8');
    assert.equal(systemdResult.dataDir, path.resolve(envDataDir));
    assert.match(unit, /Environment="MY_AGENTS_BIND=192\.168\.1\.20"/);
    assert.match(unit, /Environment="PORT=6100"/);
    assert.match(unit, /Environment="PROXY_PORT=6101"/);
    assert.ok(unit.includes(`Environment="MY_AGENTS_HOME=${path.resolve(envDataDir)}"`));
    assert.ok(unit.includes(`Environment="CLAUDE_DIR=${path.resolve(envClaudeDir)}"`));

    // No-systemd fallback also respects injected env defaults
    let fallbackEnv = null;
    run(['install'], {
      platform: 'linux',
      home,
      env: injectedEnv,
      exec: () => ({ status: 1, stdout: '', stderr: 'System has not been booted with systemd' }),
      launch: (_cmd, _args, opts) => {
        fallbackEnv = opts.env;
        return { pid: 62626, unref() {} };
      },
      serverPath: '/opt/my-agents/server.js',
      out: { log() {} },
    });
    assert.equal(fallbackEnv.MY_AGENTS_BIND, '192.168.1.20');
    assert.equal(fallbackEnv.PORT, '6100');
    assert.equal(fallbackEnv.PROXY_PORT, '6101');
    assert.equal(fallbackEnv.MY_AGENTS_HOME, path.resolve(envDataDir));
    assert.equal(fallbackEnv.CLAUDE_DIR, path.resolve(envClaudeDir));

    // Empty env falls back to loopback 127.0.0.1 and default ports/dirs
    const defaultResult = run(['install'], {
      platform: 'linux',
      home,
      env: {},
      exec: () => ({ status: 0, stdout: 'ok', stderr: '' }),
      serverPath: '/opt/my-agents/server.js',
      out: { log() {} },
    });
    const defaultUnit = fs.readFileSync(defaultResult.unitFile, 'utf8');
    assert.match(defaultUnit, /Environment="MY_AGENTS_BIND=127\.0\.0\.1"/);
    assert.match(defaultUnit, /Environment="PORT=4321"/);
    assert.match(defaultUnit, /Environment="PROXY_PORT=4322"/);
    assert.ok(defaultUnit.includes(`Environment="CLAUDE_DIR=${path.join(home, '.claude')}"`));
    assert.ok(defaultUnit.includes(`Environment="MY_AGENTS_HOME=${path.join(home, '.claude')}"`));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('macOS plist preserves bind and env defaults or explicit overrides', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'my-agents-mac-plist-'));
  try {
    const envDataDir = path.join(home, 'mac-env-data');
    const envClaudeDir = path.join(home, 'mac-env-claude');
    const okExec = () => ({ status: 0, stdout: 'ok', stderr: '' });

    // Respects injected env defaults and forwards extra CLI env vars
    const envRes = run(['install'], {
      platform: 'darwin',
      home,
      env: {
        MY_AGENTS_BIND: '0.0.0.0',
        PORT: '7321',
        PROXY_PORT: '7322',
        MY_AGENTS_HOME: envDataDir,
        CLAUDE_DIR: envClaudeDir,
        CLAUDE_CLI: '/opt/bin/claude',
        PATH: '/opt/bin:/usr/bin',
      },
      exec: okExec,
      serverPath: '/opt/my-agents/server.js',
      out: { log() {} },
    });
    const envPlist = fs.readFileSync(envRes.plistFile, 'utf8');
    assert.ok(envPlist.includes('<key>MY_AGENTS_BIND</key><string>0.0.0.0</string>'));
    assert.ok(envPlist.includes('<key>PORT</key><string>7321</string>'));
    assert.ok(envPlist.includes('<key>PROXY_PORT</key><string>7322</string>'));
    assert.ok(envPlist.includes(`<key>MY_AGENTS_HOME</key><string>${path.resolve(envDataDir)}</string>`));
    assert.ok(envPlist.includes(`<key>CLAUDE_DIR</key><string>${path.resolve(envClaudeDir)}</string>`));
    assert.ok(envPlist.includes('<key>CLAUDE_CLI</key><string>/opt/bin/claude</string>'));
    assert.ok(envPlist.includes('<key>PATH</key><string>/opt/bin:/usr/bin</string>'));

    // Empty env defaults to 127.0.0.1
    const defaultRes = run(['install'], {
      platform: 'darwin',
      home,
      env: {},
      exec: okExec,
      serverPath: '/opt/my-agents/server.js',
      out: { log() {} },
    });
    const defaultPlist = fs.readFileSync(defaultRes.plistFile, 'utf8');
    assert.ok(defaultPlist.includes('<key>MY_AGENTS_BIND</key><string>127.0.0.1</string>'));
    assert.ok(defaultPlist.includes('<key>PORT</key><string>4321</string>'));
    assert.ok(defaultPlist.includes('<key>PROXY_PORT</key><string>4322</string>'));

    // Explicit CLI flags override injected env on macOS
    const overrideRes = run(['install', '--bind', '10.1.2.3', '--port', '8432', '--proxy-port', '8433'], {
      platform: 'darwin',
      home,
      env: { MY_AGENTS_BIND: '0.0.0.0', PORT: '9000', PROXY_PORT: '9001', CODEX_CLI: '/opt/bin/codex', PATH: '/opt/bin' },
      exec: okExec,
      serverPath: '/opt/my-agents/server.js',
      out: { log() {} },
    });
    const overridePlist = fs.readFileSync(overrideRes.plistFile, 'utf8');
    assert.ok(overridePlist.includes('<key>MY_AGENTS_BIND</key><string>10.1.2.3</string>'));
    assert.ok(overridePlist.includes('<key>PORT</key><string>8432</string>'));
    assert.ok(overridePlist.includes('<key>PROXY_PORT</key><string>8433</string>'));
    assert.ok(overridePlist.includes('<key>CODEX_CLI</key><string>/opt/bin/codex</string>'));

    const directPlist = macPlist({
      label: 'io.my-agents.gateway',
      serverPath: '/opt/my-agents/server.js',
      nodePath: '/usr/local/bin/node',
      workDir: '/opt/my-agents',
      dataDir: '/tmp/data',
      claudeDir: '/tmp/claude',
      bind: '127.0.0.1',
      port: 4321,
      proxyPort: 4322,
      env: { AGENTS_HOME: '/tmp/agents', PATH: '/opt/bin' },
    });
    assert.ok(directPlist.includes('<key>MY_AGENTS_BIND</key><string>127.0.0.1</string>'));
    assert.ok(directPlist.includes('<key>AGENTS_HOME</key><string>/tmp/agents</string>'));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
