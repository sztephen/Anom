'use strict';
// The only way out of Anom that isn't WARP: a small local proxy that exists
// only while a tab has been told to use the real address. Everything else in
// the browser keeps having no direct route and no local DNS.
const net = require('node:net');
const dns = require('node:dns');

const PRIVATE = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) PRIVATE.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) PRIVATE.addSubnet(ip, bits, 'ipv6');

function isPrivate(ip) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPrivate(mapped[1]);
  return PRIVATE.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4');
}

// Pages must not reach this Mac or the home network through the proxy, even
// by pointing a public name at a private address.
function safeLookup(host, options, cb) {
  dns.lookup(host, { ...options, all: true }, (err, list) => {
    if (err) { cb(err); return; }
    const ok = list.filter((a) => !isPrivate(a.address));
    if (!ok.length) cb(new Error('private address'));
    else if (options.all) cb(null, ok);
    else cb(null, ok[0].address, ok[0].family);
  });
}

function parseTarget(b) {
  if (b.length < 5) return null;
  const type = b[3];
  const size = type === 1 ? 4 : type === 4 ? 16 : type === 3 ? 1 + b[4] : 0;
  if (!size || b[0] !== 5 || b[1] !== 1) return { bad: true };
  if (b.length < 4 + size + 2) return null;
  const raw = b.subarray(4, 4 + size);
  let host;
  if (type === 3) host = raw.subarray(1).toString('latin1');
  else if (type === 1) host = [...raw].join('.');
  else host = raw.toString('hex').match(/.{4}/g).join(':');
  return { host, port: b.readUInt16BE(4 + size) };
}

const REPLY = (code) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);

function serve(client) {
  let buffer = Buffer.alloc(0);
  let greeted = false;
  client.on('error', () => client.destroy());
  client.setNoDelay(true);
  const read = (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (!greeted) {
      if (buffer.length < 2 || buffer.length < 2 + buffer[1]) return;
      buffer = buffer.subarray(2 + buffer[1]);
      greeted = true;
      client.write(Buffer.from([5, 0]));
    }
    const target = parseTarget(buffer);
    if (!target) return;
    client.off('data', read);
    client.pause();
    if (target.bad || (net.isIP(target.host) && isPrivate(target.host))) { client.end(REPLY(2)); return; }
    let open = false;
    const remote = net.connect({ host: target.host, port: target.port, lookup: safeLookup, noDelay: true });
    remote.once('connect', () => {
      open = true;
      client.write(REPLY(0));
      client.pipe(remote).pipe(client);
    });
    remote.on('error', () => { if (open) client.destroy(); else client.end(REPLY(4)); });
    client.on('close', () => remote.destroy());
    remote.on('close', () => { if (open) client.destroy(); });
  };
  client.on('data', read);
}

let server = null;
let users = 0;
const clients = new Set();

// Returns { port, release }. The last release closes the proxy and every
// connection through it.
async function acquire() {
  users++;
  if (!server) {
    const s = net.createServer((c) => { clients.add(c); c.on('close', () => clients.delete(c)); serve(c); });
    server = new Promise((resolve, reject) => { s.once('error', reject); s.listen(0, '127.0.0.1', () => resolve(s)); });
  }
  const mine = server;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (--users) return;
    server = null;
    mine.then((s) => s.close(), () => {});
    for (const c of clients) c.destroy();
  };
  try {
    return { port: (await mine).address().port, release };
  } catch (err) {
    release();
    throw err;
  }
}

module.exports = { acquire, isPrivate };
