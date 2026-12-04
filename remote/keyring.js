// OS keyring storage for my-agents remote CLI tokens:
// - macOS: Keychain via `/usr/bin/security`
// - Linux: Secret Service via `secret-tool` (when available)
// - Fallback (or MY_AGENTS_KEYRING=file): 0o600 JSON profile file
const { execFileSync } = require('node:child_process');

const SERVICE = 'my-agents-remote';

function accountFor(profileName = '') {
  return `profile:${profileName || 'default'}`;
}

function createKeyring({ platform = process.platform, env = process.env, exec = execFileSync } = {}) {
  const forcedMode = String(env.MY_AGENTS_KEYRING || '').trim().toLowerCase();

  function mode() {
    if (forcedMode === 'file' || forcedMode === 'off' || forcedMode === '0') return 'file';
    // Never touch the real user keychain during isolated MY_AGENTS_CLIENT_DIR test runs unless explicitly requested.
    if (env.MY_AGENTS_CLIENT_DIR && forcedMode !== 'os') return 'file';
    if (platform === 'darwin') return 'keychain';
    if (platform === 'linux') {
      try {
        exec('secret-tool', ['--version'], { stdio: 'ignore', timeout: 2000 });
        return 'secret-tool';
      } catch {
        return 'file';
      }
    }
    return 'file';
  }

  function set(profileName, token) {
    const kind = mode();
    if (kind === 'file') return { storage: 'file' };
    const account = accountFor(profileName);
    try {
      if (kind === 'keychain') {
        exec('security', ['add-generic-password', '-U', '-s', SERVICE, '-a', account, '-w', token], { stdio: 'ignore', timeout: 5000 });
        return { storage: 'keyring', ref: `${SERVICE}/${account}` };
      }
      if (kind === 'secret-tool') {
        exec('secret-tool', ['store', '--label', `my-agents (${account})`, 'service', SERVICE, 'account', account], { input: token, stdio: ['pipe', 'ignore', 'ignore'], timeout: 5000 });
        return { storage: 'keyring', ref: `${SERVICE}/${account}` };
      }
    } catch {
      return { storage: 'file' };
    }
    return { storage: 'file' };
  }

  function get(profileName) {
    const kind = mode();
    if (kind === 'file') return '';
    const account = accountFor(profileName);
    try {
      if (kind === 'keychain') {
        return String(exec('security', ['find-generic-password', '-s', SERVICE, '-a', account, '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })).trim();
      }
      if (kind === 'secret-tool') {
        return String(exec('secret-tool', ['lookup', 'service', SERVICE, 'account', account], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 })).trim();
      }
    } catch {
      return '';
    }
    return '';
  }

  function remove(profileName) {
    const kind = mode();
    if (kind === 'file') return false;
    const account = accountFor(profileName);
    try {
      if (kind === 'keychain') {
        exec('security', ['delete-generic-password', '-s', SERVICE, '-a', account], { stdio: 'ignore', timeout: 5000 });
        return true;
      }
      if (kind === 'secret-tool') {
        exec('secret-tool', ['clear', 'service', SERVICE, 'account', account], { stdio: 'ignore', timeout: 5000 });
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  return { mode, set, get, remove, accountFor };
}

module.exports = { createKeyring, SERVICE, accountFor };
