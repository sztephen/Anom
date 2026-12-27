'use strict';
// Drives the real app through the real WARP client. Usage: electron test/live.js [screenshot folder] [browse|address]
// WARP is shared, so the two parts can't run at the same time.
const { app, BaseWindow, webContents } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
require('../src/main.js');

const shots = process.argv[2] && fs.existsSync(process.argv[2]) ? process.argv[2] : null;
const part = process.argv[3] || 'all';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ui;
const js = (code) => ui.executeJavaScript(code);
const current = () => js('({ t: state && state.tabs.find(x => x.id === state.activeId), n: state && state.tabs.length, h: document.getElementById("headline").textContent })');
async function until(test, what, ms = 25000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const s = await current().catch(() => null);
    if (s && s.t && test(s.t, s)) return s;
    await sleep(60);
  }
  throw new Error(`timed out: ${what} ${JSON.stringify(await current())}`);
}
const pageOf = (host) => webContents.getAllWebContents().filter((w) => w !== ui && w.getURL().includes(host)).pop();
async function shot(name, wc = ui) {
  if (!shots) return;
  // Capturing fails while the window is covered; that says nothing about the app.
  try { fs.writeFileSync(path.join(shots, `${name}.png`), (await wc.capturePage()).toPNG()); } catch (e) { console.log(`     no screenshot ${name}: ${e.message}`); }
}
let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${ok ? '' : JSON.stringify(detail)}`); };

async function main() {
  await app.whenReady();
  await sleep(300);
  ui = webContents.getAllWebContents()[0];
  await until((t) => t.phase !== 'x', 'first state');
  await shot('1-changing');
  const t0 = Date.now();
  let s = await until((t) => t.phase === 'ready', 'start');
  console.log(`     ready in ${Date.now() - t0} ms: "${s.h}"`);
  await sleep(150);
  await shot('2-start');

  const trace = 'https://www.cloudflare.com/cdn-cgi/trace';
  await js(`anom.send('navigate', ${JSON.stringify(trace)})`);
  await until((t) => t.phase === 'page' && t.loading === false, 'trace');
  const read = async () => Object.fromEntries((await pageOf('cloudflare.com').executeJavaScript('document.body.innerText')).trim().split('\n').map((l) => l.split(/=(.*)/s)));
  if (part !== 'address') await browse(read, trace);
  if (part !== 'browse') await address(trace);
}

async function browse(read, trace) {
  let s;
  check('Back never leads to an internal page', !(await current()).t.canGoBack);
  const seen = [];
  for (let i = 0; i < 4; i++) {
    const r = await read();
    s = await current();
    seen.push({ site: r.ip, exit: s.t.exit.ip, id: s.t.persona.id, dev: `${s.t.persona.machine}/${s.t.persona.chip}/${s.t.persona.system}`, warp: r.warp, uag: r.uag });
    if (i === 3) break;
    const old = s.t.persona.id;
    const at = Date.now();
    await js("anom.send('refresh')");
    await until((t) => t.persona && t.persona.id !== old && t.phase === 'page' && t.loading === false, 'refresh');
    console.log(`     refresh ${i + 1}: ${Date.now() - at} ms`);
  }
  seen.forEach((x) => console.log(`     ${x.exit}  ${x.dev}  warp=${x.warp}`));
  check('every load went through WARP', seen.every((x) => x.warp === 'on'), seen);
  check('exit address changed on every refresh', seen.every((x, i) => !i || x.exit !== seen[i - 1].exit), seen.map((x) => x.exit));
  check('address Cloudflare-hosted sites see changed on every refresh', seen.every((x, i) => !i || x.site !== seen[i - 1].site), seen.map((x) => x.site));
  check('identity changed on every refresh', new Set(seen.map((x) => x.id)).size === 4);
  check('site received the made-up user agent', seen.every((x) => /Chrome\/\d+\.0\.0\.0/.test(x.uag) && !/Electron/.test(x.uag)), seen[0].uag);

  // Leaving for another site by address bar: new identity, no waiting for WARP.
  const wasId = s.t.persona.id;
  const at = Date.now();
  await js("anom.send('navigate', 'example.com')");
  const moved = await until((t) => t.phase === 'page' && t.loading === false && /example/.test(t.url) && t.persona, 'example');
  check('typing another site’s address changes identity', moved.t.persona.id !== wasId);
  console.log(`     new site: ${Date.now() - at} ms`);

  // Undisguise one site, then leave it.
  await js("anom.send('panel'); anom.send('hide', { part: 'all', on: false })");
  const bare = await until((t) => t.phase === 'page' && t.loading === false && t.persona && t.persona.plain, 'undisguised');
  const cores = await pageOf('example.com').executeJavaScript('navigator.hardwareConcurrency');
  check('the switch shows the real device', cores === require('node:os').cpus().length, cores);
  await sleep(300);
  await shot('6-plain');
  pageOf('example.com').executeJavaScript("location.href = 'https://en.wikipedia.org/wiki/Main_Page'");
  const back = await until((t) => t.phase === 'page' && t.loading === false && /wikipedia/.test(t.url) && t.persona, 'left site');
  check('leaving that site restores the disguise', !back.t.persona.plain && back.t.persona.id !== bare.t.persona.id);

  // A site that answers with a bot-check header (an echo service, not a real check).
  const echo = 'https://postman-echo.com/response-headers?cf-mitigated=challenge';
  await js(`anom.send('navigate', ${JSON.stringify(echo)})`);
  await until((t) => t.notice && t.notice.type === 'check', 'check offer', 10000);
  await js("document.getElementById('notice-yes').click()");
  let e = await until((t) => t.persona && t.persona.plain && t.phase === 'page' && t.loading === false, 'undisguised check', 15000);
  check('no complaint while the check still has a chance', !e.t.notice, e.t.notice);
  const kept = e.t.exit.ip;
  await js("anom.send('newTab')");
  e = await until((t, st) => st.n === 2 && t.phase === 'ready', 'tab beside a check');
  check('a new tab leaves the address alone during a check', e.t.exit.ip === kept);
  await js("anom.send('close', state.activeId)");
  await until((t, st) => st.n === 1, 'close');
  pageOf('postman-echo').executeJavaScript('location.reload()').catch(() => {});
  await until((t) => t.notice && t.notice.type === 'stuck', 'stuck notice', 10000);
  await sleep(200);
  await shot('9-stuck');
  check('a check that comes back is reported', true);
  await js("anom.send('navigate', 'https://en.wikipedia.org/wiki/Main_Page')");
  await until((t) => t.phase === 'page' && t.loading === false && /wikipedia/.test(t.url) && t.persona && !t.persona.plain, 'back to wikipedia');

  // Camera question: real prompt strip, answered with Block.
  pageOf('wikipedia.org').executeJavaScript("window.cam = navigator.mediaDevices.getUserMedia({ video: true, audio: true }).then(() => 'yes', (e) => e.name); 0");
  await until((t) => t.notice && t.notice.type === 'media', 'camera question', 6000);
  await sleep(200);
  await shot('7-camera');
  await js("document.getElementById('notice-no').click()");
  check('Block refuses the camera', (await pageOf('wikipedia.org').executeJavaScript('window.cam')) === 'NotAllowedError');
  await until((t) => !t.notice, 'question closed', 4000);
  await js("anom.send('panel')");

  await js("anom.send('newTab')");
  await until((t, st) => st.n === 2 && t.phase === 'ready', 'new tab');
  await js("anom.send('navigate', 'en.wikipedia.org/wiki/Mask')");
  await until((t) => /wikipedia/.test(t.url) && t.loading === false && t.title, 'wikipedia');
  const wiki = pageOf('wikipedia.org');
  check('a normal HTTPS site renders', (await wiki.executeJavaScript('document.body.innerText.length')) > 5000);
  const pids = app.getAppMetrics().map((m) => m.pid).join(',');
  let sockets = '';
  try { sockets = execFileSync('/usr/sbin/lsof', ['-nP', '-i', '-a', '-p', pids], { encoding: 'utf8' }); } catch (e) { sockets = e.stdout || ''; }
  const outside = sockets.split('\n').slice(1).filter((l) => l && !/->127\.0\.0\.1:\d+/.test(l) && /->/.test(l));
  check('the app’s only connections are to the WARP proxy', /->127\.0\.0\.1:\d+/.test(sockets) && outside.length === 0, outside);
  await js("anom.send('panel')");
  await sleep(500);
  await shot('3-panel');
  await shot('4-page', wiki);
  await js("anom.send('navigate', 'https://www.cnn.com/')");
  const news = await until((t) => t.phase === 'page' && /cnn/.test(t.url) && t.blocked >= 5, 'news site', 20000);
  console.log(`     cnn.com: ${news.t.blocked} requests blocked`);
  await sleep(1500);
  await shot('8-news', pageOf('cnn.com'));
  await js("anom.send('navigate', 'https://no-such-host-anom.invalid/')");
  await until((t) => t.phase === 'failed', 'failure page');
  await sleep(150);
  await shot('5-failed');
  await js("anom.send('close', state.activeId)");
  await until((t, st) => st.n === 1, 'close');
  check('closing a tab returns to the other', BaseWindow.getAllWindows().length === 1);
}
async function address(trace) {
  await js("anom.send('panel')");
  // Real address: one site, one tab, only after confirming. Addresses are
  // compared but never printed.
  const traceOf = async (host) => Object.fromEntries((await pageOf(host).executeJavaScript('document.body.innerText')).trim().split('\n').map((l) => l.split(/=(.*)/s)));
  const loaded = (host, more = () => true) => (t) => t.phase === 'page' && t.loading === false && t.url.includes(host) && t.persona && more(t);
  await js(`anom.send('navigate', ${JSON.stringify(trace)})`);
  await until(loaded('cloudflare.com'), 'trace again');
  await js("anom.send('direct', true)");
  await sleep(300);
  check('the real address needs confirming first', !(await current()).t.direct);
  await js("document.getElementById('address-on').click()");
  await until((t) => t.notice && t.notice.type === 'ask-direct', 'confirmation');
  await sleep(200);
  await shot('10-ask');
  check('asking changes nothing yet', (await traceOf('cloudflare.com')).warp === 'on');
  await js("document.getElementById('notice-yes').click()");
  const real = await until(loaded('cloudflare.com', (t) => t.direct), 'direct page');
  const home = await traceOf('cloudflare.com');
  check('the confirmed site gets the real address', home.warp === 'off', home.warp);
  check('the warning strip stays up and the disguise stays on', real.t.notice.type === 'direct' && !real.t.persona.plain, real.t.notice);
  await sleep(200);
  await shot('11-direct');
  await js("anom.send('newTab')");
  await until((t, st) => st.n === 2 && t.phase === 'ready', 'tab beside a direct one');
  await js("anom.send('navigate', 'https://one.one.one.one/cdn-cgi/trace')");
  await until(loaded('one.one'), 'other tab');
  const beside = await traceOf('one.one.one.one');
  check('another tab still uses WARP meanwhile', beside.warp === 'on' && beside.ip !== home.ip, beside.warp);
  await js("anom.send('close', state.activeId)");
  await until((t, st) => st.n === 1 && t.direct, 'back to the direct tab');
  const leave = async (how, go) => {
    await go();
    await until(loaded('one.one', (t) => !t.direct), `leaving by ${how}`);
    const r = await traceOf('one.one.one.one');
    check(`leaving by ${how} goes back to WARP`, r.warp === 'on' && r.ip !== home.ip, r.warp);
  };
  const goDirect = async () => {
    await js(`anom.send('navigate', ${JSON.stringify(trace)})`);
    await until(loaded('cloudflare.com', (t) => !t.direct), 'trace');
    await js("anom.send('askDirect')");
    await until((t) => t.notice && t.notice.type === 'ask-direct', 'confirmation');
    await js("anom.send('direct', true)");
    await until(loaded('cloudflare.com', (t) => t.direct), 'direct');
  };
  const other = 'https://one.one.one.one/cdn-cgi/trace';
  await leave('a link', () => { pageOf('cloudflare.com').executeJavaScript(`location.href = '${other}'`).catch(() => {}); });
  await goDirect();
  await leave('the address bar', () => js(`anom.send('navigate', '${other}')`));
  await goDirect();
  await leave('typing during a switch', () => js(`anom.send('refresh'); anom.send('navigate', '${other}')`));
  await goDirect();
  await js("document.getElementById('notice-no').click()");
  await until(loaded('cloudflare.com', (t) => !t.direct), 'hidden again');
  check('Hide it again goes back to WARP', (await traceOf('cloudflare.com')).warp === 'on');
  // One switch in the real panel, off and on again.
  const look = () => pageOf('cloudflare.com').executeJavaScript('[navigator.hardwareConcurrency, screen.width].join()');
  const mine = [require('node:os').cpus().length, require('electron').screen.getPrimaryDisplay().size.width].join();
  await js("document.getElementById('device').click()");
  const open = await until(loaded('cloudflare.com', (t) => !t.persona.hide.device), 'device shown');
  check('the Device switch shows only the device', (await look()) === mine && open.t.persona.hide.clock && open.t.persona.hide.media && !open.t.direct, open.t.persona.hide);
  await sleep(250);
  await shot('12-device');
  await js("document.getElementById('device').click()");
  await until(loaded('cloudflare.com', (t) => t.persona.hide.device), 'device hidden');
  check('turning it back on hides the device again', (await look()) !== mine);

  // A page opened while another tab is changing the address must wait, not fail.
  await js("anom.send('newTab')");
  await until((t, st) => st.n === 2, 'second tab');
  const first = await js('state.tabs[0].id');
  await js(`anom.send('refresh'); anom.send('select', ${first}); anom.send('navigate', '${other}')`);
  await until(loaded('one.one', (t) => t.id === first), 'load during a rotation');
  check('a page opened mid-switch still loads', (await traceOf('one.one.one.one')).warp === 'on');
}
const deadline = setTimeout(() => { console.log('FAIL timed out'); app.quit(); }, 85000);
main().catch((e) => { failed++; console.log('FAIL', e.message); }).finally(() => {
  clearTimeout(deadline);
  console.log(failed ? `${failed} failed` : 'all passed');
  console.log(`profile ${app.getPath('userData')}`);
  app.quit();
});
