const test = require('node:test');
const assert = require('node:assert/strict');
const { connectionHint } = require('../node/connection-hint');
const interfaces = { utun1: [{ address: '10.99.0.1', family: 'IPv4' }], lo0: [{ address: '127.0.0.1', family: 'IPv4', internal: true }], en0: [{ address: '192.168.1.20', family: 'IPv4' }] };
test('node hint fills this machine address, prioritizes LAN over tunnels and flags loopback listening', () => {
  const data = connectionHint({ port: 4321, bindHost: '127.0.0.1', interfaces });
  assert.match(data.hint, /ws:\/\/192\.168\.1\.20:4321/); assert.equal(data.loopback, true);
  assert.equal(data.lanOrigin, '');
  assert.equal(connectionHint({ port: 4321, bindHost: '0.0.0.0', interfaces }).lanOrigin, 'http://192.168.1.20:4321');
  assert.equal(connectionHint({ port: 4321, bindHost: '::', interfaces: { en0: [{ address: '2001:db8::5' }] } }).lanOrigin, 'http://[2001:db8::5]:4321');
  assert.equal(connectionHint({ port: 1234, bindHost: '0.0.0.0', interfaces }).loopback, false);
  assert.match(connectionHint({ port: 1234, bindHost: '2001:db8::1', interfaces }).hint, /ws:\/\/\[2001:db8::1\]:1234/);
  assert.match(connectionHint({ port: 4321, bindHost: '127.0.0.1', interfaces: {} }).hint, /127\.0\.0\.1/);
});

test('node command includes the install token so copying it requires no manual substitutions', () => {
  const token = 'ab'.repeat(32);
  const { hint } = connectionHint({ port: 4321, bindHost: '0.0.0.0', token, interfaces });
  assert.equal(hint, `my-agents node --hub ws://192.168.1.20:4321 --token ${token}`);
  assert.doesNotMatch(hint, /<panel-token>|<本机地址>/);
});

test('the install-and-connect command carries a quoted hub and token into node mode', () => {
  const data = connectionHint({port:4321,bindHost:'0.0.0.0',token:"a'b",interfaces});
  assert.ok(data.installHint.includes("MY_AGENTS_TOKEN='a'\\''b'"));
  assert.ok(data.installHint.endsWith("sh -s -- --connect 'ws://192.168.1.20:4321'"));
});
