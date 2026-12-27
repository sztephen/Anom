'use strict';
const { app, BaseWindow, WebContentsView, ipcMain, Menu, clipboard, session, screen, systemPreferences } = require('electron');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { createScratch } = require('./scratch');
const { applySwitches } = require('./switches');

const scratch = createScratch();
app.setPath('userData', scratch.dir);
app.setPath('sessionData', scratch.dir);
app.setPath('crashDumps', path.join(scratch.dir, 'crashes'));
applySwitches(app);

const { Warp } = require('./warp');
const { PARTS, createPersona, createPlain } = require('./persona');
const { createIdentity, destroyIdentity, lockToProxy, wipeSession } = require('./identity');
const direct = require('./direct');
const { toUrl, isWebUrl, siteOf } = require('./address');

const TOOLBAR = 88;
const NOTICE = 48;
const PANEL = 296;
const UI_URL = `file://${encodeURI(path.join(__dirname, 'ui', 'index.html'))}`;

let win;
let ui;
let warp;
let probe;
let tabs = [];
let activeId = null;
let nextId = 1;
let panelOpen = false;
let fullscreenTab = null;
let online = false;
let startError = null;
let starting = null;
let wiped = 0;
let quitting = false;

const active = () => tabs.find((t) => t.id === activeId);
const find = (id) => tabs.find((t) => t.id === id);

// The strip under the toolbar: a camera question first, then a bot check.
function noticeOf(t) {
  if (t.asks.length) {
    const { kinds, origin } = t.asks[0];
    return { type: 'media', kinds, host: origin.replace(/^https?:\/\//, '') };
  }
  if (t.blockedDevice) return { type: 'system', kinds: t.blockedDevice };
  if (t.askDirect) return { type: 'ask-direct', host: siteOf(t.url) };
  if (t.directSite && !(t.challenged && !t.identity?.persona.plain)) return { type: 'direct', host: t.directSite };
  if (!t.challenged) return null;
  if (!t.identity?.persona.plain) return { type: 'check' };
  return t.stuck ? { type: 'stuck' } : null;
}

// ---- state sent to the toolbar --------------------------------------------
function snapshot() {
  return {
    activeId,
    panelOpen,
    online,
    error: startError,
    wiped,
    tabs: tabs.map((t) => {
      const wc = t.identity && !t.identity.wc.isDestroyed() ? t.identity.wc : null;
      const p = t.identity && t.identity.persona;
      return {
        id: t.id,
        url: t.url,
        title: t.title,
        phase: t.phase,
        failure: t.failure,
        loading: !!t.loading,
        canGoBack: !!wc && wc.navigationHistory.canGoBack(),
        canGoForward: !!wc && wc.navigationHistory.canGoForward(),
        exit: t.directSite ? null : warp.exit,
        direct: !!t.directSite,
        notice: noticeOf(t),
        site: siteOf(t.url),
        blocked: t.blocked,
        blocking: !t.allowAds.has(siteOf(t.url)),
        persona: p && (p.plain ? { id: p.id, seed: p.seed, hide: p.hide, plain: true } : {
          id: p.id,
          seed: p.seed,
          hide: p.hide,
          machine: p.label.machine,
          chip: p.label.chip,
          camera: p.media.camera,
          mic: p.media.mic,
          system: p.label.system,
          cores: p.cores,
          memory: p.memory,
          screen: `${p.screen.width} × ${p.screen.height}`,
          timezone: p.timezone.split('/').pop().replace(/_/g, ' '),
        }),
      };
    }),
  };
}

let pushTimer = null;
function push() {
  if (pushTimer || quitting) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (ui && !ui.webContents.isDestroyed()) ui.webContents.send('state', snapshot());
  }, 16);
}

// ---- layout ----------------------------------------------------------------
function layout() {
  if (!win || win.isDestroyed()) return;
  const { width, height } = win.getContentBounds();
  ui.setBounds({ x: 0, y: 0, width, height });
  for (const t of tabs) {
    if (!t.identity) continue;
    const { view } = t.identity;
    const visible = t.id === activeId && t.phase === 'page';
    if (fullscreenTab === t.id) {
      view.setBorderRadius(0);
      view.setBounds({ x: 0, y: 0, width, height });
    } else {
      // The page's own size is a fingerprint too, so each identity gets a
      // slightly different margin.
      const { seed } = t.identity.persona;
      const side = 6 + (seed % 9);
      const bottom = 6 + ((seed >> 5) % 13);
      const top = TOOLBAR + (noticeOf(t) ? NOTICE : 0);
      view.setBorderRadius(9);
      view.setBounds({
        x: side,
        y: top,
        width: Math.max(200, width - side * 2 - (panelOpen ? PANEL : 0)),
        height: Math.max(100, height - top - bottom),
      });
    }
    view.setVisible(visible);
  }
}

// ---- WARP --------------------------------------------------------------------
function ensureWarp() {
  if (online) return Promise.resolve();
  if (!starting) {
    startError = null;
    push();
    starting = (async () => {
      await warp.start(scratch.recovered);
      await lockToProxy(probe, warp.port);
      await warp.waitForExit(20000);
      online = true;
    })().catch((err) => {
      startError = { code: err.code || 'cli', message: err.message };
      throw err;
    }).finally(() => { starting = null; push(); });
  }
  return starting;
}

// ---- tabs --------------------------------------------------------------------
// Gives a tab a brand-new identity and destroys the old one. A newer request
// for the same tab makes an older one bow out.
async function renew(tab, url, { rotate = true } = {}) {
  const turn = ++tab.turn;
  const stale = () => tab.turn !== turn || !tabs.includes(tab) || quitting;
  const old = tab.identity;
  tab.identity = null;
  tab.url = url || '';
  tab.title = '';
  tab.failure = null;
  tab.loading = false;
  tab.phase = 'changing';
  tab.blocked = 0;
  tab.challenged = false;
  tab.checks = 0;
  tab.stuck = false;
  tab.blockedDevice = null;
  tab.askDirect = false;
  tab.retried = false;
  dropAsks(tab);
  if (tab.shownTo !== siteOf(tab.url)) { tab.shownTo = null; tab.shown = new Set(); }
  if (tab.directSite !== siteOf(tab.url)) tab.directSite = null;
  if (fullscreenTab === tab.id) fullscreenTab = null;
  if (old) {
    win.contentView.removeChildView(old.view);
    wiped++;
    if (old.route) old.route.release();
    await destroyIdentity(old);
  }
  push();

  let route = null;
  try {
    await ensureWarp();
    if (!rotate && !tab.directSite) await warp.settled(); // nothing loads mid-switch
    const exit = tab.directSite ? {} : rotate || !warp.exit ? await warp.rotate() : warp.exit;
    if (stale()) return;
    const { width, height } = win.getBounds();
    // With nothing left to hide, the page gets the engine untouched.
    const make = PARTS.every((k) => tab.shown.has(k)) ? createPlain : createPersona;
    const site = tab.directSite;
    if (site) route = await direct.acquire();
    if (stale()) { route?.release(); return; }
    // On the real address, the real clock is the one that fits.
    const timezone = site ? Intl.DateTimeFormat().resolvedOptions().timeZone : undefined;
    const persona = make({ chromeVersion: process.versions.chrome, exit, timezone, minScreen: [width, height], shown: tab.shown });
    const identity = await createIdentity(persona, route ? route.port : warp.port, {
      // Checked for every page load, whatever started it: this session can
      // only ever open the one site.
      mayOpen: (target) => {
        if (!site || siteOf(target) === site) return true;
        setImmediate(() => { if (!stale()) renew(tab, target, { rotate: false }); });
        return false;
      },
      blocking: () => !tab.allowAds.has(siteOf(tab.url)),
      onBlocked: () => { tab.blocked++; push(); },
      onChallenge: () => challenged(tab, turn),
      askMedia: (ask) => askMedia(tab, ask),
    });
    if (stale()) { route?.release(); await destroyIdentity(identity); return; }
    identity.route = route;
    tab.identity = identity;
    wire(tab, identity);
    win.contentView.addChildView(identity.view);
    tab.phase = 'ready';
    layout();
    if (tab.url) open(tab, tab.url);
  } catch (err) {
    route?.release();
    if (stale()) return;
    online = false;
    tab.phase = 'offline';
    startError = startError || { code: err.code || 'cli', message: err.message };
  }
  push();
}

function open(tab, url) {
  tab.url = url;
  tab.failure = null;
  tab.loading = true;
  tab.phase = 'page';
  layout();
  push();
  tab.identity.load(url).catch(() => { /* reported by did-fail-load */ });
}

function navigate(tab, input) {
  const url = toUrl(input);
  if (!tab || !url) return;
  tab.url = url;
  const from = tab.identity && isWebUrl(tab.identity.wc.getURL()) ? siteOf(tab.identity.wc.getURL()) : null;
  // A different site gets a different visitor, so the two can't compare notes.
  // While an identity is still being made, renew() opens tab.url itself.
  const bound = tab.directSite || tab.shownTo || from;
  if ((tab.identity || tab.phase === 'changing') && bound && bound !== siteOf(url)) renew(tab, url, { rotate: false });
  else if (tab.identity) open(tab, url);
  else if (tab.phase === 'offline') renew(tab, url);
  else push();
}

function explain(code) {
  if (/PROXY_CONNECTION|TUNNEL/.test(code)) return 'WARP dropped out, so Anom stopped the page from loading';
  if (/SOCKS|NAME_NOT|CONNECTION/.test(code)) return 'The site couldn’t be reached, or the address is wrong';
  if (/CERT|SSL/.test(code)) return 'The site’s security certificate isn’t valid';
  if (/TIMED_OUT/.test(code)) return 'The site took too long to answer';
  return `The site returned an error (${code})`;
}

// A check that comes back, or sits there, with the disguise already off is not
// going to pass, so say so.
function challenged(tab, turn) {
  tab.challenged = true;
  tab.checks++;
  tab.stuck = tab.checks > 1;
  layout();
  push();
  setTimeout(() => {
    if (tab.turn !== turn || !tab.challenged || quitting) return;
    tab.stuck = true;
    layout();
    push();
  }, 20000);
}

// Lets one site in one tab see the real address. Always confirmed first.
function askDirect(tab) {
  if (!tab || !siteOf(tab.url)) return;
  tab.askDirect = true;
  layout();
  push();
}

function setDirect(tab, on) {
  if (!tab || !siteOf(tab.url) || (on && !tab.askDirect)) return;
  tab.directSite = on ? siteOf(tab.url) : null;
  renew(tab, tab.url, { rotate: false });
}

// ---- camera and microphone -------------------------------------------------
function dropAsks(tab) {
  for (const ask of tab.asks.splice(0)) ask.resolve(false);
}

function askMedia(tab, { kinds, origin }) {
  return new Promise((resolve) => {
    tab.asks.push({ kinds, origin, resolve });
    if (fullscreenTab === tab.id) tab.identity.wc.executeJavaScript('document.exitFullscreen()').catch(() => {});
    layout();
    push();
  });
}

async function answerMedia(tab, yes) {
  const ask = tab && tab.asks.shift();
  if (!ask) return;
  layout();
  push();
  let ok = yes;
  if (yes) {
    for (const kind of ask.kinds) {
      // macOS has its own switch for each app, asked once.
      if (!await systemPreferences.askForMediaAccess(kind === 'video' ? 'camera' : 'microphone')) {
        ok = false;
        tab.blockedDevice = [kind];
      }
    }
  }
  ask.resolve(ok);
  layout();
  push();
}

function dismissNotice(tab) {
  if (!tab) return;
  if (tab.asks.length) { answerMedia(tab, false); return; }
  if (tab.askDirect) { tab.askDirect = false; layout(); push(); return; }
  tab.blockedDevice = null;
  tab.challenged = false;
  layout();
  push();
}

// Chooses what one site in one tab may see. `parts` is one name or "all".
function setHidden(tab, parts, on) {
  if (!tab || !isWebUrl(tab.url)) return;
  const list = parts === 'all' ? PARTS : PARTS.filter((k) => k === parts);
  if (!list.length) return;
  for (const k of list) if (on) tab.shown.delete(k); else tab.shown.add(k);
  tab.shownTo = tab.shown.size ? siteOf(tab.url) : null;
  renew(tab, tab.url, { rotate: false });
}

function setBlocking(tab, on) {
  const site = tab && siteOf(tab.url);
  if (!site) return;
  if (on) tab.allowAds.delete(site); else tab.allowAds.add(site);
  push();
  if (tab.identity && tab.phase === 'page') { tab.blocked = 0; tab.identity.wc.reload(); }
}

function wire(tab, { wc, session: ses }) {
  const guard = (e) => {
    if (!isWebUrl(e.url)) { e.preventDefault(); return; }
    // What one site was allowed to see stays with that site.
    const only = tab.directSite || tab.shownTo;
    if (only && e.isMainFrame && siteOf(e.url) !== only) {
      e.preventDefault();
      setImmediate(() => renew(tab, e.url, { rotate: false }));
    }
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.on('will-prevent-unload', (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url, disposition }) => {
    if (isWebUrl(url)) newTab(url, disposition !== 'background-tab');
    return { action: 'deny' };
  });
  const sync = () => {
    const url = wc.getURL();
    if (isWebUrl(url)) tab.url = url;
    push();
  };
  wc.once('did-navigate', () => wc.navigationHistory.clear()); // drop the internal blank page
  wc.on('did-navigate', () => { tab.retried = false; sync(); });
  wc.on('did-navigate-in-page', sync);
  wc.on('page-title-updated', (_e, title) => { tab.title = title; push(); });
  wc.on('did-start-navigation', (e) => {
    if (!e.isMainFrame || e.isSameDocument) return;
    tab.blocked = 0;
    tab.challenged = false;
    tab.blockedDevice = null;
    dropAsks(tab);
    layout();
  });
  wc.on('did-start-loading', () => { tab.loading = true; push(); });
  wc.on('did-stop-loading', () => { tab.loading = false; push(); });
  wc.on('did-fail-load', (_e, code, description, url, isMain) => {
    // -3: replaced by another navigation. -20: refused by mayOpen, which is
    // already opening it elsewhere.
    if (!isMain || code === -3 || code === -20) return;
    // Another tab's address change closes WARP's door for a moment. Wait for
    // it and try once more before giving up.
    if (code === -130 && !tab.directSite && !tab.retried) {
      tab.retried = true;
      const { turn } = tab;
      const again = () => { if (tab.turn === turn && !quitting && !wc.isDestroyed()) wc.loadURL(url).catch(() => {}); };
      warp.settled().then(() => warp.waitForExit(6000)).then(again, again);
      return;
    }
    tab.url = url || tab.url;
    tab.title = '';
    tab.loading = false;
    tab.failure = explain(description);
    tab.phase = 'failed';
    layout();
    push();
  });
  wc.on('render-process-gone', () => {
    if (tab.identity && tab.identity.wc === wc) {
      tab.failure = 'The page crashed';
      tab.phase = 'failed';
      layout();
      push();
    }
  });
  wc.on('enter-html-full-screen', () => { fullscreenTab = tab.id; layout(); });
  wc.on('leave-html-full-screen', () => { fullscreenTab = null; layout(); });
  wc.on('context-menu', (_e, p) => {
    const items = [];
    if (isWebUrl(p.linkURL)) {
      items.push(
        { label: 'Open Link in New Tab', click: () => newTab(p.linkURL, false) },
        { label: 'Copy Link', click: () => clipboard.writeText(p.linkURL) },
        { type: 'separator' },
      );
    }
    if (p.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' });
    else if (p.selectionText) items.push({ role: 'copy' });
    if (p.mediaType === 'image' && isWebUrl(p.srcURL)) {
      items.push({ label: 'Save Image…', click: () => wc.downloadURL(p.srcURL) });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  ses.on('will-download', (_e, item) => {
    item.setSaveDialogOptions({
      defaultPath: path.join(os.homedir(), 'Downloads', path.basename(item.getFilename())),
      message: 'This file stays on your Mac after Anom closes.',
    });
    item.once('done', (_ev, state) => {
      // Finder's "Where from" would otherwise record the site.
      if (state === 'completed') execFile('/usr/bin/xattr', ['-d', 'com.apple.metadata:kMDItemWhereFroms', item.getSavePath()], () => {});
    });
  });
}

function newTab(url, focus = true) {
  const tab = { id: nextId++, url: url || '', title: '', phase: 'changing', identity: null, failure: null, turn: 0,
    blocked: 0, allowAds: new Set(), shownTo: null, shown: new Set(), directSite: null, askDirect: false, challenged: false, checks: 0, stuck: false, blockedDevice: null, asks: [] };
  const at = tabs.findIndex((t) => t.id === activeId);
  tabs.splice(at < 0 ? tabs.length : at + 1, 0, tab);
  if (focus || activeId === null) select(tab.id);
  // Changing the address would cancel a human check another tab has passed or
  // is still working through.
  const busy = tabs.some((t) => t !== tab && (t.challenged || t.shownTo) && !t.directSite);
  renew(tab, url, { rotate: !busy });
  return tab;
}

function select(id) {
  const tab = find(id);
  if (!tab) return;
  activeId = id;
  layout();
  if (tab.phase === 'page') tab.identity.wc.focus();
  else focusAddress();
  push();
}

async function closeTab(id) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const [tab] = tabs.splice(i, 1);
  if (fullscreenTab === id) fullscreenTab = null;
  dropAsks(tab);
  if (tab.identity) {
    win.contentView.removeChildView(tab.identity.view);
    wiped++;
    tab.identity.route?.release();
    destroyIdentity(tab.identity);
  }
  if (!tabs.length) { activeId = null; newTab(); return; }
  if (activeId === id) select(tabs[Math.min(i, tabs.length - 1)].id);
  push();
}

function cycle(step) {
  const i = tabs.findIndex((t) => t.id === activeId);
  if (i >= 0) select(tabs[(i + step + tabs.length) % tabs.length].id);
}

function history(tab, direction) {
  if (!tab || !tab.identity) return;
  const h = tab.identity.wc.navigationHistory;
  if (direction < 0 ? !h.canGoBack() : !h.canGoForward()) return;
  tab.phase = 'page';
  tab.failure = null;
  layout();
  if (direction < 0) h.goBack(); else h.goForward();
}

function focusAddress() {
  if (ui.webContents.isDestroyed()) return;
  ui.webContents.focus();
  ui.webContents.send('focus-address');
}

const refresh = (tab) => tab && renew(tab, tab.url);

function togglePanel() {
  panelOpen = !panelOpen;
  layout();
  push();
}

function zoom(step) {
  const tab = active();
  if (tab && tab.identity) tab.identity.wc.setZoomLevel(step ? tab.identity.wc.getZoomLevel() + step : 0);
}

// ---- toolbar messages ------------------------------------------------------
const actions = {
  navigate: (input) => navigate(active(), String(input).slice(0, 8192)),
  refresh: () => refresh(active()),
  back: () => history(active(), -1),
  forward: () => history(active(), 1),
  newTab: () => { newTab(); },
  select: (id) => select(Number(id)),
  close: (id) => { closeTab(Number(id)); },
  panel: togglePanel,
  media: (yes) => { answerMedia(active(), yes === true); },
  askDirect: () => askDirect(active()),
  direct: (on) => setDirect(active(), on === true),
  dismiss: () => dismissNotice(active()),
  hide: (v) => setHidden(active(), String(v && v.part), !!v && v.on === true),
  blocking: (on) => setBlocking(active(), on === true),
  ready: push,
};
ipcMain.on('action', (e, name, arg) => {
  if (e.senderFrame !== ui.webContents.mainFrame || !e.senderFrame.url.startsWith(UI_URL)) return;
  if (Object.hasOwn(actions, name)) actions[name](arg);
});

function buildMenu() {
  const item = (label, accelerator, click, extra) => ({ label, accelerator, click, ...extra });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Anom', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'File', submenu: [
      item('New Tab', 'Cmd+T', () => newTab()),
      item('Open Address…', 'Cmd+L', focusAddress),
      item('Close Tab', 'Cmd+W', () => closeTab(activeId)),
    ] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [
      item('Refresh as Someone New', 'Cmd+R', () => refresh(active())),
      item('Show Disguise', 'Cmd+I', togglePanel),
      { type: 'separator' },
      item('Zoom In', 'Cmd+=', () => zoom(0.5)),
      item('Zoom Out', 'Cmd+-', () => zoom(-0.5)),
      item('Actual Size', 'Cmd+0', () => zoom(0)),
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ] },
    { label: 'History', submenu: [
      item('Back', 'Cmd+[', () => history(active(), -1)),
      item('Forward', 'Cmd+]', () => history(active(), 1)),
    ] },
    { label: 'Window', submenu: [
      { role: 'minimize' },
      item('Next Tab', 'Ctrl+Tab', () => cycle(1)),
      item('Previous Tab', 'Ctrl+Shift+Tab', () => cycle(-1)),
    ] },
  ]));
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const jitter = () => Math.floor(Math.random() * 60);
  win = new BaseWindow({
    width: Math.min(1240 + jitter(), area.width),
    height: Math.min(800 + jitter(), area.height),
    minWidth: 720,
    minHeight: 480,
    title: 'Anom',
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 14, y: 14 },
    backgroundColor: '#1b1a20',
  });
  ui = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'ui', 'preload.js'),
      partition: 'anom-ui',
      sandbox: true,
      contextIsolation: true,
      spellcheck: false,
    },
  });
  ui.setBackgroundColor('#1b1a20');
  ui.webContents.on('will-navigate', (e) => e.preventDefault());
  ui.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.contentView.addChildView(ui);
  win.on('resize', layout);
  win.on('closed', () => app.quit());
  ui.webContents.loadURL(UI_URL);
  layout();
}

// ---- lifecycle ---------------------------------------------------------------
app.whenReady().then(() => {
  probe = session.fromPartition('anom-probe', { cache: false });
  warp = new Warp({
    onSaveState: scratch.saveWarp,
    fetchTrace: async (url) => {
      // A kept-alive connection could still show the previous address.
      await probe.closeAllConnections();
      const res = await probe.fetch(url, { cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(2500) });
      return res.text();
    },
  });
  buildMenu();
  createWindow();
  newTab();
});

app.on('window-all-closed', () => app.quit());
app.on('certificate-error', (_e, _wc, _url, _err, _cert, cb) => cb(false));

app.on('before-quit', (e) => {
  if (quitting) return;
  quitting = true;
  e.preventDefault();
  const id = app.isPackaged ? 'com.anom.browser' : null;
  const lib = path.join(os.homedir(), 'Library');
  // macOS itself records window positions and caches per app.
  const traces = id ? [
    path.join(lib, 'Preferences', `${id}.plist`),
    path.join(lib, 'Saved Application State', `${id}.savedState`),
    path.join(lib, 'Caches', id),
    path.join(lib, 'HTTPStorages', id),
  ] : [];
  const sessions = tabs.map((t) => t.identity).filter(Boolean);
  const cleanup = Promise.allSettled([
    ...sessions.map(destroyIdentity),
    probe && wipeSession(probe),
    warp && warp.restore(),
  ]);
  Promise.race([cleanup, new Promise((r) => setTimeout(r, 8000))]).finally(() => {
    scratch.removeAfterExit(traces);
    app.exit(0);
  });
});
