'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { toUrl, siteOf, cleanUrl } = require('../src/address');
const blocker = require('../src/blocker');
const { Warp, parseMode, parseTrace } = require('../src/warp');
const { createPersona, zoneFor } = require('../src/persona');
const { createScratch } = require('../src/scratch');

test('address bar', () => {
  assert.equal(toUrl('example.com'), 'https://example.com/');
  assert.equal(toUrl('example.com/a?b=c d'), 'https://duckduckgo.com/?q=example.com%2Fa%3Fb%3Dc%20d');
  assert.equal(toUrl('http://example.com'), 'http://example.com/');
  assert.equal(toUrl('what is 2.5'), 'https://duckduckgo.com/?q=what%20is%202.5');
  assert.equal(toUrl('  '), null);
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'chrome://gpu']) {
    assert.match(toUrl(bad), /^https:\/\/duckduckgo\.com\/\?q=/);
  }
});

test('warp output parsing', () => {
  assert.deepEqual(parseMode('(consumer overrides)\tMode: WarpProxy on port 41000\n'), { mode: 'proxy', port: 41000 });
  assert.deepEqual(parseMode('(default)\tMode: Warp\n'), { mode: 'warp', port: 40000 });
  assert.equal(parseTrace('ip=1.2.3.4\nwarp=on\n').ip, '1.2.3.4');
});

function fakeWarp(ips, failures = 0) {
  const w = new Warp({ fetchTrace: async () => `ip=${ips[Math.min(w.rotations, ips.length) - 1]}\nwarp=on\nloc=US\n`, onSaveState() {} });
  w.rotations = 0;
  w.run = async () => { if (failures-- > 0) throw new Error('api'); w.rotations++; };
  return w;
}

test('rotation repeats until the address changes', async () => {
  const w = fakeWarp(['a', 'a', 'a', 'b']);
  await w.rotate();
  const exit = await w.rotate();
  assert.equal(exit.ip, 'b');
  assert.equal(exit.changed, true);
});

test('rotation survives API errors and reports an unchanged address', async () => {
  const w = fakeWarp(['a'], 1);
  await w.rotate();
  assert.equal((await w.rotate()).changed, false);
});

test('simultaneous rotations are shared', async () => {
  const w = fakeWarp(['a', 'b', 'c', 'd', 'e', 'f']);
  await Promise.all([w.rotate(), w.rotate(), w.rotate(), w.rotate()]);
  assert.equal(w.rotations, 2);
});

test('personas are consistent and vary', () => {
  const seen = new Set();
  const cameras = new Set();
  for (let i = 0; i < 400; i++) {
    const p = createPersona({ chromeVersion: '150.0.7000.10', exit: { country: 'US', colo: 'LAX' }, minScreen: [1300, 860] });
    const family = p.label.machine.split(/ 1| 2/)[0];
    assert.equal(p.platform, 'MacIntel');
    assert.ok(p.gpuRenderer.includes(`${p.label.chip},`));
    assert.ok(p.screen.width >= 1300 && p.screen.height >= 860);
    assert.equal(p.timezone, 'America/Los_Angeles');
    assert.ok(p.media.camera && p.media.mic && p.media.speaker.startsWith(family), JSON.stringify(p.media));
    if (family !== 'Mac mini') assert.ok(p.media.mic.startsWith(family) && (p.media.camera.startsWith(family) || p.media.camera.startsWith('FaceTime')));
    assert.ok(!(p.label.chip.includes('M4') && p.label.system === 'macOS 14'));
    cameras.add(p.media.camera);
    seen.add([p.label.machine, p.label.system, p.label.chip, p.cores, p.memory, p.screen.width].join());
  }
  assert.ok(seen.size > 100, `only ${seen.size} distinct`);
  assert.ok(cameras.size >= 6, [...cameras].join());
});

test('a huge window still gets a believable screen', () => {
  const p = createPersona({ chromeVersion: '150.0.7000.10', minScreen: [3000, 1700] });
  assert.ok(p.screen.width >= 3000 && p.media.camera);
});

test('the clock follows the exit address', () => {
  assert.equal(zoneFor({ country: 'US', colo: 'ORD' }), 'America/Chicago');
  assert.equal(zoneFor({ country: 'US', colo: 'EWR' }), 'America/New_York');
  assert.equal(zoneFor({ country: 'DE', colo: 'LAX' }), 'Europe/Berlin');
  assert.equal(zoneFor({}), 'UTC');
});

test('tracking IDs are removed and nothing else changes', () => {
  assert.equal(cleanUrl('https://a.com/x?utm_source=1&q=a%20b&fbclid=9&e=#h'), 'https://a.com/x?q=a%20b&e=#h');
  assert.equal(cleanUrl('https://a.com/?gclid=1'), 'https://a.com/');
  assert.equal(cleanUrl('https://a.com/?q=utm_source#utm_x=1'), 'https://a.com/?q=utm_source#utm_x=1');
  assert.equal(siteOf('https://www.shop.example.co.uk/a'), 'example.co.uk');
});

test('people sharing a host are separate sites', () => {
  assert.notEqual(siteOf('https://one.github.io'), siteOf('https://two.github.io'));
});

test('the real-address route refuses this Mac and the home network', async () => {
  const net = require('node:net');
  const direct = require('../src/direct');
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:192.168.0.1']) assert.ok(direct.isPrivate(ip), ip);
  for (const ip of ['1.1.1.1', '172.32.0.1', '2606:4700::1111']) assert.ok(!direct.isPrivate(ip), ip);

  let reached = 0;
  const local = net.createServer((c) => { reached++; c.destroy(); });
  await new Promise((r) => local.listen(0, '127.0.0.1', r));
  const a = await direct.acquire();
  const b = await direct.acquire();
  assert.equal(a.port, b.port);
  const ask = (host) => new Promise((resolve, reject) => {
    const s = net.connect(a.port, '127.0.0.1');
    const got = [];
    s.on('data', (d) => got.push(d));
    s.on('error', reject);
    s.on('close', () => resolve(Buffer.concat(got)[3]));
    const port = Buffer.alloc(2);
    port.writeUInt16BE(local.address().port);
    const all = Buffer.concat([Buffer.from([5, 1, 0]), Buffer.from([5, 1, 0, 3, host.length]), Buffer.from(host), port]);
    s.write(all.subarray(0, 6)); // split on purpose
    setTimeout(() => s.write(all.subarray(6)), 20);
  });
  assert.equal(await ask('127.0.0.1'), 2);
  assert.equal(await ask('localhost'), 4); // a name that points home
  assert.equal(reached, 0);
  a.release();
  a.release(); // twice must not close it for the other tab
  assert.equal(await ask('127.0.0.1'), 2);
  b.release();
  await assert.rejects(ask('127.0.0.1'));
  local.close();
});

test('ads and trackers are blocked, ordinary and human-check scripts are not', () => {
  const ask = (url, resourceType = 'script') => blocker.decide({ url, resourceType, sourceUrl: 'https://news.example.com' });
  assert.ok(ask('https://connect.facebook.net/en_US/fbevents.js').cancel);
  assert.match(ask('https://www.google-analytics.com/analytics.js').redirectURL, /^data:/);
  assert.ok(ask('https://securepubads.g.doubleclick.net/tag/js/gpt.js'));
  assert.equal(ask('https://news.example.com/app.js'), null);
  assert.equal(ask('https://challenges.cloudflare.com/turnstile/v0/api.js'), null);
  assert.equal(ask('https://doubleclick.net/', 'mainFrame'), null);
  assert.ok(blocker.scriptsFor('https://www.youtube.com/watch?v=1').includes('location.hostname === "www.youtube.com"'));
  new Function(blocker.scriptsFor('https://www.youtube.com/watch?v=1')); // must parse
  assert.ok(blocker.stylesFor('https://news.example.com/').length > 100);
});

test('a crashed run is swept up and its WARP settings recovered; live runs are kept', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anom-test-'));
  const dead = path.join(root, 'anom-run-99999999-abcdef');
  const live = path.join(root, `anom-run-${process.ppid}-abcdef`);
  const other = path.join(root, 'anom-run-notes');
  [dead, live, other].forEach((d) => fs.mkdirSync(d));
  fs.writeFileSync(path.join(dead, 'warp-original.json'), '{"mode":"doh","connected":true}');
  const s = createScratch(root);
  assert.deepEqual(s.recovered, { mode: 'doh', connected: true });
  assert.deepEqual([dead, live, other].map((d) => fs.existsSync(d)), [false, true, true]);
  fs.rmSync(root, { recursive: true });
});
