const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccountTransport } = require('../core/account-transport');

const purpose = 'exchange.request';
function peers(options) {
  const a = createAccountTransport('test');
  const b = createAccountTransport('test', options);
  return { a, b };
}

test('one delivery per authenticated credential packet, including legacy senders', () => {
  const { a, b } = peers();
  const box = a.seal({ generation: 1 }, b.publicKey);
  assert.throws(() => b.open({ ...box, body: 'AAAA' }, a.publicKey));
  assert.deepEqual(b.open(box, a.publicKey), { generation: 1 });
  assert.throws(() => b.open(box, a.publicKey), /重复/);
  assert.deepEqual(b.open(a.seal({ generation: 1 }, b.publicKey), a.publicKey), { generation: 1 });
});

test('v2 accepts opaque values once and binds each operation and destination', () => {
  const { a, b } = peers();
  for (const data of [null, false, ['x'], {value:1, ts:0, nonce:'field'}]) {
    const packet = a.packet(data, b.identity(), purpose);
    assert.equal(packet.credentialVersion, 2);
    assert.throws(() => b.receive(packet, 'renew.request'));
    assert.throws(() => a.receive({ ...packet, publicKey:b.publicKey }, purpose));
    assert.throws(() => b.receive({ ...packet, credentialVersion:undefined }, purpose));
    assert.deepEqual(b.receive(packet, purpose, a.identity()), data);
    assert.throws(() => b.receive(packet, purpose), /重复/);
  }
});

test('v2 rejects expired or future deliveries even on first receipt', () => {
  let offset = 0;
  const { a, b } = peers({ now: () => Date.now() + offset });
  for (offset of [-61000, 61000]) {
    assert.throws(() => b.receive(a.packet({}, b.identity(), purpose), purpose), /时效/);
  }
});

test('bounded receipt store never drops a live entry to make space', () => {
  let now = 1000000;
  const a = createAccountTransport('test', { now: () => now });
  const b = createAccountTransport('test', { now: () => now, maxReceipts: 1 });
  const send = () => a.packet({}, b.identity(), purpose);
  const first = send();
  b.receive(first, purpose);
  assert.throws(() => b.receive(send(), purpose), /容量/);
  assert.throws(() => b.receive(first, purpose), /重复/);
  now += 121000;
  assert.deepEqual(b.receive(send(), purpose), {});
  assert.throws(() => b.receive(first, purpose), /时效/);
});

test('rolling upgrades preserve v1 JSON in both directions, negotiated replies require the expected peer and version', () => {
  const { a, b } = peers();
  const legacy = {publicKey:b.publicKey};
  const packet = a.packet({ok:true}, legacy, purpose);
  assert.equal(packet.credentialVersion, undefined);
  assert.deepEqual(b.open(packet.sealed, a.publicKey), {ok:true});
  const oldReply = { ...legacy, sealed:b.seal([1], a.publicKey) };
  assert.throws(() => a.receive(oldReply, 'exchange.reply', b.identity()));
  assert.deepEqual(a.receive(oldReply, 'exchange.reply', legacy), [1]);
  const other = createAccountTransport('test');
  assert.throws(() => a.receive(other.packet([], a.identity(), 'exchange.reply'), 'exchange.reply', b.identity()));
});
