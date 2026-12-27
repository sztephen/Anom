'use strict';
// Loads a fingerprinting page as two identities at once, through a local
// stand-in for WARP's SOCKS proxy, and compares what the "site" learned.
const { app, BaseWindow } = require('electron');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { applySwitches } = require('../src/switches');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'anom-test-'));
app.setPath('userData', profile);
applySwitches(app);
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows'); // macOS pauses covered pages
app.commandLine.appendSwitch('use-fake-device-for-media-stream'); // test pattern instead of the real camera
const { createIdentity, destroyIdentity } = require('../src/identity');
const { PARTS, createPersona, createPlain } = require('../src/persona');

const probeCode = `
const seen = () => ({ ua: navigator.userAgent, platform: navigator.platform, cores: navigator.hardwareConcurrency,
  memory: navigator.deviceMemory, langs: navigator.languages.join(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  uad: navigator.userAgentData && navigator.userAgentData.platform, webdriver: !!navigator.webdriver });
const hash = async (d) => [...new Uint8Array(await crypto.subtle.digest('SHA-1', d))].map(b => b.toString(16).padStart(2,'0')).join('').slice(0, 12);
function glInfo(c) { const gl = c.getContext('webgl'); if (!gl) return null; const e = gl.getExtension('WEBGL_debug_renderer_info');
  return e && gl.getParameter(e.UNMASKED_RENDERER_WEBGL); }
function paint(c) { const g = c.getContext('2d'); g.fillStyle = '#f60'; g.fillRect(10, 5, 80, 30); g.fillStyle = '#069'; g.font = '18px Arial'; g.fillText('Anom fingerprint', 4, 30); return g; }`;
const workerCode = `${probeCode}
onmessage = async () => { const c = new OffscreenCanvas(200, 50); const d = paint(c).getImageData(0, 0, 200, 50).data;
  postMessage({ ...seen(), gl: glInfo(new OffscreenCanvas(8, 8)), canvas: await hash(d) }); };`;
const page = `<!doctype html><title>probe</title><body><script>${probeCode}
const once = (t, f) => new Promise((r, j) => { t.addEventListener('message', (e) => r(e.data), { once: true }); f && f(); setTimeout(() => j(new Error('timeout')), 8000); });
const frame = (src) => { const f = document.createElement('iframe'); f.src = src; const p = once(window); document.body.append(f); return p; };
async function run() {
  const out = { main: seen() };
  window.stage = 'before';
  out.before = { cookie: document.cookie, local: localStorage.getItem('id'), dbs: (await indexedDB.databases()).length };
  document.cookie = 'id=1; max-age=99999'; localStorage.setItem('id', '1'); await new Promise(r => { indexedDB.open('x').onsuccess = r; });
  out.after = { cookie: document.cookie, local: localStorage.getItem('id') };
  out.screen = [screen.width, screen.height, screen.availHeight, screen.colorDepth].join();
  window.stage = 'canvas';
  const c = document.createElement('canvas'); c.width = 200; c.height = 50; const g = paint(c);
  out.canvasUrl = await hash(new TextEncoder().encode(c.toDataURL()));
  out.canvasStable = c.toDataURL() === c.toDataURL();
  out.canvas = await hash(g.getImageData(0, 0, 200, 50).data);
  const a = g.getImageData(0, 0, 200, 50).data, b = g.getImageData(13, 9, 40, 20).data; let same = true;
  for (let y = 0; y < 20; y++) for (let x = 0; x < 40 * 4; x++) if (a[((y + 9) * 200 + 13) * 4 + x] !== b[y * 160 + x]) same = false;
  out.canvasRegions = same;
  out.gl = glInfo(document.createElement('canvas'));
  window.stage = 'audio';
  const ac = new OfflineAudioContext(1, 5000, 44100); const o = ac.createOscillator(); o.type = 'triangle'; o.frequency.value = 10000;
  const k = ac.createDynamicsCompressor(); o.connect(k); k.connect(ac.destination); o.start(0);
  out.audio = (await ac.startRendering()).getChannelData(0).slice(4500, 5000).reduce((s, v) => s + Math.abs(v), 0);
  out.native = [HTMLCanvasElement.prototype.toDataURL, WebGLRenderingContext.prototype.getParameter, Function.prototype.toString,
    Object.getOwnPropertyDescriptor(Navigator.prototype, 'deviceMemory').get, MediaDevices.prototype.getUserMedia,
    Object.getOwnPropertyDescriptor(MediaDeviceInfo.prototype, 'label').get, SharedWorker].map(String).every(s => /^function [\\w ]*\\(\\) \\{ \\[native code\\] \\}$/.test(s));
  const why = async (f) => { try { const v = await f(); return v === null ? 'null' : 'worked'; } catch (e) { return e.name; } };
  out.refused = { sw: await why(() => navigator.serviceWorker.register('/worker.js')), shared: await why(() => new SharedWorker('/worker.js')),
    gpu: navigator.gpu ? await why(() => navigator.gpu.requestAdapter()) : 'absent' };
  const bat = await navigator.getBattery(); out.battery = [bat.charging, bat.level];
  out.ask = [(await navigator.permissions.query({ name: 'camera' })).state, (await navigator.permissions.query({ name: 'notifications' })).state, Notification.permission];
  window.stage = 'media';
  const names = async () => (await navigator.mediaDevices.enumerateDevices()).map(d => JSON.stringify(d));
  const m = out.media = { before: await names() };
  m.denied = await why(() => navigator.mediaDevices.getUserMedia({ audio: true }));
  const stream = await navigator.mediaDevices.getUserMedia({ video: true });
  m.after = await names();
  const list = await navigator.mediaDevices.enumerateDevices(); const cam = list.find(d => d.kind === 'videoinput');
  m.real = cam instanceof InputDeviceInfo && Object.keys(cam).length === 0; m.max = cam.getCapabilities().width.max;
  const t = stream.getVideoTracks()[0]; const set = t.getSettings();
  m.track = [t.label, t.clone().label, stream.clone().getVideoTracks()[0].label, new MediaStream([t]).getTracks()[0].label];
  m.ids = [set.deviceId, set.groupId, t.getCapabilities().deviceId].map(v => v === cam.deviceId || v === cam.groupId);
  m.byId = (await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: cam.deviceId } } })).getVideoTracks()[0].label;
  m.legacy = await new Promise((ok, no) => navigator.webkitGetUserMedia({ video: true }, s => ok(s.getTracks()[0].label), no));
  m.wrongId = await why(() => navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: 'nope' } } }));
  const v = document.createElement('video'); v.muted = true; v.srcObject = stream; await v.play(); m.live = v.videoWidth > 0;
  m.state = [(await navigator.permissions.query({ name: 'camera' })).state, (await navigator.permissions.query({ name: 'microphone' })).state];
  window.stage = 'worker';
  const w = new Worker('/worker.js'); out.worker = await once(w, () => w.postMessage(0));
  window.stage = 'blobWorker';
  const bw = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(workerCode)}]))); out.blobWorker = await once(bw, () => bw.postMessage(0));
  window.stage = 'sameFrame';
  out.sameFrame = await frame('/frame') ; window.stage = 'crossFrame'; out.crossFrame = await frame('http://frames.localhost/frame');
  window.stage = 'blank';
  const blank = document.createElement('iframe'); document.body.append(blank);
  out.blankFrame = { cores: blank.contentWindow.navigator.hardwareConcurrency, memory: blank.contentWindow.navigator.deviceMemory };
  window.stage = 'webrtc';
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }); const cand = [];
  pc.onicecandidate = (e) => e.candidate && cand.push(e.candidate.candidate); pc.createDataChannel('x'); await pc.setLocalDescription();
  await new Promise(r => setTimeout(r, 1200)); out.ice = cand;
  window.stage = 'geo';
  out.geo = await new Promise(r => navigator.geolocation.getCurrentPosition(() => r('granted'), (e) => r('denied ' + e.code)));
  window.stage = 'hints';
  out.hints = await navigator.userAgentData.getHighEntropyValues(['platformVersion', 'architecture', 'fullVersionList']);
  return out;
}
</script>`;
const framePage = `<script>${probeCode} parent.postMessage({ ...seen(), gl: glInfo(document.createElement('canvas')) }, '*');</script>`;

const requests = [];
const adPage = `<!doctype html><title>ads</title><div id="ok">story</div><div class="ad-slot" id="slot">ad</div>
<script src="https://www.google-analytics.com/analytics.js"></script><script src="https://connect.facebook.net/en_US/fbevents.js"></script>
<script>const f = document.createElement('iframe'); f.src = 'https://tracker.test/third'; document.cookie = 'first=1; Secure; SameSite=None';
window.third = new Promise(r => addEventListener('message', e => r(e.data), { once: true })); document.body.append(f);</script>`;
const thirdPage = `<script>document.cookie = 'js3=1; Secure; SameSite=None'; fetch('/echo').then(r => r.text()).then(sent => parent.postMessage({ js: document.cookie, sent }, '*'));</script>`;
const answer = (req, res) => {
  requests.push({ url: req.url, h: req.headers });
  res.setHeader('Set-Cookie', 'server=1; Max-Age=99999');
  res.setHeader('Cache-Control', 'max-age=99999');
  res.setHeader('Accept-CH', 'Sec-CH-UA-Platform-Version, Device-Memory, Sec-CH-UA-Full-Version-List');
  if (req.url === '/worker.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(workerCode); }
  res.setHeader('Content-Type', 'text/html');
  if (req.url === '/third') { res.setHeader('Set-Cookie', 'http3=1; Secure; SameSite=None'); return res.end(thirdPage); }
  if (req.url === '/echo') { res.removeHeader('Set-Cookie'); return res.end(req.headers.cookie || ''); }
  if (req.url.startsWith('/ads')) return res.end(adPage);
  if (req.url === '/check') { res.statusCode = 403; res.setHeader('cf-mitigated', 'challenge'); return res.end('checking'); }
  return res.end(req.url === '/frame' ? framePage : page);
};
const site = http.createServer(answer);
const pem = path.join(profile, 'k.pem');
execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=test', '-keyout', pem, '-out', `${pem}.crt`], { stdio: 'ignore' });
const secure = https.createServer({ key: fs.readFileSync(pem), cert: fs.readFileSync(`${pem}.crt`) }, (req, res) => { req.url = req.url || '/'; return answer(req, res); });

const names = [];
const socks = net.createServer((s) => {
  s.on('error', () => {});
  s.once('data', () => {
    s.write(Buffer.from([5, 0]));
    s.once('data', (d) => {
      const host = d[3] === 3 ? d.subarray(5, 5 + d[4]).toString() : `raw-${d[3]}`;
      names.push(host);
      const target = d.readUInt16BE(d.length - 2) === 443 ? secure : site;
      const up = net.connect(target.address().port, '127.0.0.1', () => {
        s.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        s.pipe(up).pipe(s);
      });
      up.on('error', () => s.destroy());
      s.on('close', () => up.destroy());
    });
  });
});

let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : `\n       ${JSON.stringify(detail)}`}`);
};
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', r));

async function main() {
  await Promise.all([listen(site), listen(secure), listen(socks), app.whenReady()]);
  const port = socks.address().port;
  const win = new BaseWindow({ width: 1000, height: 700, show: false });
  win.showInactive(); // hidden pages never get an answer to a location request
  const persona = (country, not) => {
    for (;;) {
      const p = createPersona({ chromeVersion: process.versions.chrome, exit: { country }, minScreen: [1000, 700] });
      if (!not || (p.label.chip !== not.label.chip && p.media.camera !== not.media.camera)) return p;
    }
  };
  const askMedia = async ({ kinds }) => !kinds.includes('audio');
  const visit = async (p) => {
    const id = await createIdentity(p, port, { askMedia });
    win.contentView.addChildView(id.view);
    id.view.setBounds({ x: 0, y: 0, width: 900, height: 600 });
    await id.wc.loadURL('http://localhost/');
    const seen = await id.wc.executeJavaScript("Promise.race([run(), new Promise((_, j) => setTimeout(() => j(new Error('stuck at ' + window.stage)), 12000))])");
    return { id, seen, p };
  };
  const [a, b] = await (async () => { const p = persona('JP'); return Promise.all([visit(p), visit(persona('DE', p))]); })();

  for (const [name, v] of [['first', a], ['second', b]]) {
    const { seen: s, p } = v;
    const same = (x) => x.ua === p.userAgent && x.platform === p.platform && x.cores === p.cores && x.memory === p.memory
      && x.zone === p.timezone && x.langs === 'en-US,en' && x.uad === p.metadata.platform && !x.webdriver;
    for (const scope of ['main', 'worker', 'blobWorker', 'sameFrame', 'crossFrame']) {
      check(`${name}: ${scope} sees only the made-up device`, same(s[scope]), s[scope]);
      if (scope !== 'main') check(`${name}: ${scope} graphics chip masked`, s[scope].gl === p.gpuRenderer, s[scope].gl);
    }
    check(`${name}: page graphics chip masked`, s.gl === p.gpuRenderer, s.gl);
    check(`${name}: blank frame masked`, s.blankFrame.cores === p.cores && s.blankFrame.memory === p.memory, s.blankFrame);
    check(`${name}: screen masked`, s.screen === [p.screen.width, p.screen.height, p.screen.availHeight, p.screen.colorDepth].join(), s.screen);
    check(`${name}: canvas is stable and regions agree`, s.canvasStable && s.canvasRegions, [s.canvasStable, s.canvasRegions]);
    check(`${name}: worker and page canvas agree`, s.canvas === s.worker.canvas, [s.canvas, s.worker.canvas]);
    check(`${name}: patched functions look native`, s.native);
    check(`${name}: background workers and WebGPU answer but give nothing`, s.refused.sw === 'SecurityError' && s.refused.shared === 'SecurityError' && ['null', 'absent'].includes(s.refused.gpu), s.refused);
    check(`${name}: battery masked`, s.battery.join() === 'true,1', s.battery);
    check(`${name}: permissions look untouched`, s.ask.join() === 'prompt,prompt,default', s.ask);
    const m = s.media;
    const all = JSON.stringify(m);
    check(`${name}: no real device name or fake-device leak`, !/fake/i.test(all), m);
    check(`${name}: names hidden before permission`, m.before.length === 3 && m.before.every((d) => /"deviceId":""/.test(d) && /"label":""/.test(d)), m.before);
    check(`${name}: refused microphone stays refused and unnamed`, m.denied === 'NotAllowedError' && !all.includes(p.media.mic), m.denied);
    check(`${name}: allowed camera shows the made-up name`, m.after.some((d) => d.includes(p.media.camera)) && m.after.length === 3, m.after);
    check(`${name}: every route to the track name is masked`, [...m.track, m.byId, m.legacy].every((l) => l === p.media.camera), [m.track, m.byId, m.legacy]);
    check(`${name}: device IDs agree everywhere`, m.ids.every(Boolean) && m.real && m.max === 1920, [m.ids, m.real, m.max]);
    check(`${name}: unknown device is refused as usual`, m.wrongId === 'OverconstrainedError', m.wrongId);
    check(`${name}: camera picture works`, m.live);
    check(`${name}: permission state follows the answer`, m.state.join() === 'granted,prompt', m.state);
    check(`${name}: storage started empty`, !s.before.cookie.includes('id=') && s.before.local === null && s.before.dbs === 0, s.before);
    check(`${name}: storage works within the identity`, s.after.cookie.includes('id=1') && s.after.local === '1', s.after);
    check(`${name}: WebRTC reveals no address`, s.ice.length === 0, s.ice);
    check(`${name}: location denied`, s.geo === 'denied 1', s.geo);
    check(`${name}: client hints match`, s.hints.platformVersion === p.metadata.platformVersion && s.hints.architecture === p.metadata.architecture, s.hints);
  }
  const x = a.seen;
  const y = b.seen;
  check('canvas fingerprint differs between identities', x.canvas !== y.canvas && x.canvasUrl !== y.canvasUrl);
  check('audio fingerprint differs between identities', x.audio !== y.audio, [x.audio, y.audio]);

  check('camera and its ID differ between identities', x.media.after.every((d) => !y.media.after.includes(d) || /"label":""/.test(d)));

  const uas = [a.p.userAgent, b.p.userAgent];
  check('every request carried a made-up user agent', requests.every((r) => uas.includes(r.h['user-agent'])),
    requests.filter((r) => !uas.includes(r.h['user-agent'])).map((r) => [r.url, r.h['user-agent']]));
  check('platform header always matches the user agent', requests.every((r) => {
    const ch = r.h['sec-ch-ua-platform'];
    return !ch || ch === '"macOS"';
  }));
  check('no header mentions Electron or Anom', !/electron|anom\b/i.test(JSON.stringify(requests.map((r) => r.h))));
  check('names were resolved by the proxy, not this Mac', names.length > 0 && names.every((n) => n.endsWith('localhost')), names);

  // Ads, trackers, third-party cookies, tracking links.
  let blocked = 0;
  let challenged = 0;
  const adsAt = requests.length;
  const c = await createIdentity(persona('US'), port, { onBlocked: () => blocked++, onChallenge: () => challenged++ });
  c.session.setCertificateVerifyProc((_r, cb) => cb(0));
  win.contentView.addChildView(c.view);
  c.view.setBounds({ x: 0, y: 0, width: 900, height: 600 });
  await c.load('https://news.test/ads?utm_source=x&id=7&fbclid=1');
  const third = await c.wc.executeJavaScript('window.third');
  await new Promise((r) => setTimeout(r, 400));
  const ad = await c.wc.executeJavaScript("({ slot: getComputedStyle(slot).display, story: getComputedStyle(ok).display, url: location.href, first: document.cookie })");
  check('tracker scripts never leave the browser', blocked >= 2 && !names.some((n) => /google|facebook/.test(n)), [blocked, names.slice(-6)]);
  check('ad slots are hidden, content is not', ad.slot === 'none' && ad.story === 'block', ad);
  check('tracking IDs are stripped from links', ad.url === 'https://news.test/ads?id=7' && !JSON.stringify(requests.slice(adsAt).map((r) => r.url)).includes('fbclid'), ad.url);
  check('third-party cookies are blocked, first-party ones work', !third.js && !third.sent && /first=1/.test(ad.first), [third, ad.first]);
  await c.wc.loadURL('https://news.test/check').catch(() => {});
  check('a bot check is noticed', challenged === 1, challenged);

  // Undisguised on request: real device, still through the proxy, still empty.
  const bare = await createIdentity(createPlain({ chromeVersion: process.versions.chrome }), port);
  await bare.load('http://localhost/frame');
  const honest = await bare.wc.executeJavaScript(`(async () => ({ ...seen(), gl: glInfo(document.createElement("canvas")), cookie: document.cookie, langs: navigator.languages.join(),
    worker: await new Promise((r) => { const w = new Worker(URL.createObjectURL(new Blob(['postMessage(navigator.userAgent)']))); w.onmessage = (e) => r(e.data); }) }))()`);
  check('undisguised identity shows the real device without naming Electron', honest.cores === os.cpus().length && !/Electron/.test(honest.ua) && honest.platform === 'MacIntel', honest);
  const sentLang = requests.filter((r) => r.url === '/frame').pop().h['accept-language'];
  check('undisguised page, workers and headers agree', honest.worker === honest.ua && sentLang === honest.langs, [honest.worker, sentLang, honest.langs]);
  await Promise.all([destroyIdentity(c), destroyIdentity(bare)]);

  // Each switch alone: exactly that thing becomes real, the rest stays hidden.
  const look = async (p) => {
    const id = await createIdentity(p, port, { askMedia: async () => true });
    win.contentView.addChildView(id.view);
    id.view.setBounds({ x: 0, y: 0, width: 900, height: 600 });
    await id.load('http://localhost/frame');
    const seen = await id.wc.executeJavaScript(`Promise.race([(async () => {
      const c = document.createElement('canvas'); c.width = 200; c.height = 50;
      const os = await navigator.userAgentData.getHighEntropyValues(['platformVersion']);
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      const w = new Worker('/worker.js'); const worker = await new Promise((r) => { w.onmessage = (e) => r(e.data); w.postMessage(0); });
      return { device: [navigator.hardwareConcurrency, glInfo(document.createElement('canvas')), screen.width + 'x' + screen.height, os.platformVersion, worker.cores, worker.gl].join('|'),
        clock: [Intl.DateTimeFormat().resolvedOptions().timeZone, worker.zone].join('|'),
        media: [stream.getTracks()[0].label, (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'videoinput').label].join('|'),
        traces: [await hash(paint(c).getImageData(0, 0, 200, 50).data), worker.canvas].join('|') };
    })(), new Promise((_, j) => setTimeout(() => j(new Error('look stuck')), 9000))])`);
    const header = requests.filter((r) => r.url === '/worker.js').pop().h;
    await destroyIdentity(id);
    return { ...seen, header };
  };
  const truth = await look(createPlain({ chromeVersion: process.versions.chrome }));
  const made = (shown) => createPersona({ chromeVersion: process.versions.chrome, exit: { country: 'JP' }, minScreen: [1000, 700], shown: new Set(shown) });
  for (const part of ['none', ...PARTS]) {
    const got = await look(made(part === 'none' ? [] : [part]));
    const open = PARTS.filter((k) => got[k] === truth[k]);
    // No mixtures either: every reading of a hidden thing must differ.
    const mixed = PARTS.filter((k) => k !== part && got[k].split('|').some((v, i) => v === truth[k].split('|')[i] && !(k === 'device')));
    check(`switch "${part}" shows ${part === 'none' ? 'nothing' : 'only itself'}`, open.join() === (part === 'none' ? '' : part) && !mixed.length, [open, mixed, got, truth]);
  }

  // Same device twice: only the wipe separates them.
  const beforeWipe = requests.length;
  await destroyIdentity(a.id);
  const again = await visit(a.p);
  check('nothing survives a refresh', !again.seen.before.cookie.includes('id=') && again.seen.before.local === null && again.seen.before.dbs === 0, again.seen.before);
  const first = requests.slice(beforeWipe).find((r) => r.url === '/');
  check('refresh refetches without cookies or cache headers', first && !first.h.cookie && !first.h['if-none-match'] && !first.h['if-modified-since'], first);

  // Proxy gone: requests must fail, not go direct.
  const count = requests.length;
  socks.close();
  const dead = await createIdentity(b.p, 1);
  const err = await dead.wc.loadURL(`http://localhost:${site.address().port}/leak`).then(() => 'loaded', (e) => e.code);
  check('with the proxy down, pages fail instead of going direct', err === 'ERR_PROXY_CONNECTION_FAILED' && requests.length === count, err);

  await Promise.all([destroyIdentity(again.id), destroyIdentity(b.id), destroyIdentity(dead)]);
  const files = fs.readdirSync(profile, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));
  const leaks = files.filter((f) => { try { return /frames\.localhost|max-age=99999|probe<\/title>/.test(fs.readFileSync(f, 'latin1')); } catch { return false; } });
  check('no page data was written to disk', leaks.length === 0, leaks);
}

const deadline = setTimeout(() => { console.log('FAIL timed out'); app.exit(1); }, 30000);
main().catch((e) => { failed++; console.log('FAIL', e); }).finally(() => {
  clearTimeout(deadline);
  fs.rmSync(profile, { recursive: true, force: true });
  console.log(failed ? `${failed} failed` : 'all passed');
  app.exit(failed ? 1 : 0);
});
