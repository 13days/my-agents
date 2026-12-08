'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPairRendezvous, formatUserCode, generateKeyPair, sealPayload, openPayload } = require('../core/pair-rendezvous');
const { pairApprovalCard, pairApprovalHtml } = require('../core/pair-ui');

test('X25519 + AES-256-GCM envelope encrypts panel URLs and token end-to-end', () => {
  const kp = generateKeyPair();
  const secret = { urls: ['http://10.37.93.55:4321'], token: 'tok_secret_123', grant: { id: 'g1', role: 'read' } };
  const sealed = sealPayload(kp.publicKey, secret);
  assert.ok(!JSON.stringify(sealed).includes('10.37.93.55'));
  assert.ok(!JSON.stringify(sealed).includes('tok_secret_123'));
  assert.deepEqual(openPayload(kp.privateKey, sealed), secret);
  // Wrong private key fails authentication
  const other = generateKeyPair();
  assert.throws(() => openPayload(other.privateKey, sealed));
});

test('rendezvous device flow issues single-use approval and enforces rate limit & expiry', () => {
  let clock = 1000000;
  const r = createPairRendezvous({ ttlMs: 60000, maxPerIpPerMinute: 2, now: () => clock });
  const a = r.start({ name: '骄阳', clientHost: 'sandbox-1', role: 'manage', remoteAddress: '10.0.0.1' });
  assert.match(a.userCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(formatUserCode(a.userCode.replace('-', '').toLowerCase()), a.userCode);

  // inspect never exposes deviceCode
  const info = r.inspect(a.userCode);
  assert.equal(info.name, '骄阳');
  assert.equal(info.deviceCode, undefined);
  assert.equal(r.poll(a.deviceCode).status, 'pending');

  // approve delivers token once, then burns it
  r.approve(a.userCode, { token: 'tok_1', grant: { id: 'g1', role: 'read' }, endpoints: ['http://10.0.0.2:4321'] });
  const first = r.poll(a.deviceCode);
  assert.equal(first.status, 'approved');
  assert.equal(first.token, 'tok_1');
  assert.equal(r.poll(a.deviceCode).status, 'consumed');

  // deny flow
  const b = r.start({ name: 'Other', remoteAddress: '10.0.0.1' });
  r.deny(b.userCode);
  assert.equal(r.poll(b.deviceCode).status, 'denied');

  // rate limit on 3rd start within 60s from same IP
  assert.throws(() => r.start({ name: 'Spam', remoteAddress: '10.0.0.1' }), err => err.status === 429);

  // expiry
  clock += 65000;
  const c = r.start({ name: 'Fresh', remoteAddress: '10.0.0.1' });
  clock += 65000;
  assert.equal(r.inspect(c.userCode), null);
  assert.equal(r.poll(c.deviceCode).status, 'expired');
});

test('approval card and cold-start HTML page render user code, buttons, and up command', () => {
  const info = { userCode: 'ABCD-2345', name: '骄阳', clientHost: 'cloud-1', remoteAddress: '10.1.2.3', requestedRole: 'read', status: 'pending', expiresIn: 600 };
  const card = pairApprovalCard({ info, owner: 'ou_owner', coordinator: 'sgdev', verificationUrl: 'http://10.37.93.55:4321/pair/ABCD-2345' });
  const cardText = JSON.stringify(card);
  assert.match(cardText, /ABCD-2345/);
  assert.match(cardText, /agent_auth_review/);
  assert.match(cardText, /批准（只读）/);
  assert.match(cardText, /批准（面板管理）/);

  const html = pairApprovalHtml({ info, workspaces: [{ id: 'w1', name: 'my-agents' }], coldStart: true, relayOrigin: 'http://10.37.93.55:4321' });
  assert.match(html, /ABCD-2345/);
  assert.match(html, /npx -y @13days\/my-agents up --pair ABCD-2345 --relay http:\/\/10\.37\.93\.55:4321/);
  assert.match(html, /批准连接/);
});
