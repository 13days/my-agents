'use strict';
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const https = require('node:https');
const { attachRelay } = require('../../relay/server');

// Trust this temporary certificate only in the fixture clients, never disable TLS checks.
async function relayFixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-wss-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const cert = path.join(dir, 'cert.pem'), key = path.join(dir, 'key.pem'), config = path.join(dir, 'openssl.cnf');
  fs.writeFileSync(config, '[req]\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\n[ext]\nsubjectAltName=IP:127.0.0.1\n');
  execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',config,
    '-subj','/CN=localhost','-keyout',key,'-out',cert], { stdio:'ignore' });
  const ca = fs.readFileSync(cert);
  const server = https.createServer({ key:fs.readFileSync(key), cert:ca });
  const token = randomBytes(32).toString('hex');
  const relay = attachRelay(server, { token, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { relay.close(); server.close(); server.closeAllConnections(); });
  return { relay, dir, ca, cert, token, origin:`wss://127.0.0.1:${server.address().port}` };
}
module.exports = { relayFixture };
