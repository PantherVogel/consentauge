const dns = require('node:dns/promises');
const net = require('node:net');

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
]) blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96],
  ['fc00::', 7], ['fe80::', 10], ['2001:db8::', 32], ['2002::', 16], ['ff00::', 8]
]) blocked.addSubnet(address, prefix, 'ipv6');

function blockedAddress(address) {
  const family = net.isIP(address);
  if (family === 6 && address.toLowerCase().startsWith('::ffff:')) return true;
  return !family || blocked.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

async function assertPublicUrl(value, cache = new Map()) {
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('Nur öffentliche HTTP(S)-URLs sind im Cloud-Modus erlaubt.');
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if ((!net.isIP(host) && !host.includes('.')) || host.endsWith('.local') || host.endsWith('.localhost')) throw new Error(`Interner Host nicht erlaubt: ${host}.`);
  if (cache.has(host)) {
    if (!cache.get(host)) throw new Error(`Private Zieladresse nicht erlaubt: ${host}.`);
    return;
  }
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  const allowed = addresses.length > 0 && addresses.every(item => !blockedAddress(item.address));
  cache.set(host, allowed);
  if (!allowed) throw new Error(`Private Zieladresse nicht erlaubt: ${host}.`);
}

module.exports = { assertPublicUrl, blockedAddress };
