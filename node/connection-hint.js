const os = require('os');
const net = require('net');

// Use addresses on this machine, never the request Host header or a caller's IP.
function connectionHint({ port, bindHost, token, interfaces = os.networkInterfaces() }) {
  const addresses = Object.entries(interfaces).flatMap(([name, rows]) =>
    rows.filter(row => !row.internal && (net.isIPv4(row.address) || (bindHost === '::' && net.isIPv6(row.address) && !/^fe[89ab]/i.test(row.address))))
      .map(row => ({ name, address: row.address })));
  const rank = row => (net.isIPv6(row.address) ? 2 : 0) + Number(/^(utun|tun|tap|docker|veth|bridge)/.test(row.name));
  addresses.sort((a, b) => rank(a) - rank(b));
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(bindHost);
  const address = !loopback && !['0.0.0.0', '::'].includes(bindHost) ? bindHost : addresses[0]?.address || '127.0.0.1';
  const host = net.isIP(address) === 6 ? `[${address}]` : address;
  const hub = `ws://${host}:${port}`;
  const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";
  const installHint = `curl -fsSL https://raw.githubusercontent.com/13days/my-agents/main/install.sh | MY_AGENTS_TOKEN=${quote(token || '<panel-token>')} sh -s -- --connect ${quote(hub)}`;
  const lanOrigin = !loopback && !/^127\./.test(address) ? `http://${host}:${port}` : '';
  return { hint: `my-agents node --hub ${hub} --token ${token || '<panel-token>'}`, installHint, address, loopback, lanOrigin };
}
module.exports = { connectionHint };
