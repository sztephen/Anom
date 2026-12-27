'use strict';
// One identity = one throwaway in-memory session + one made-up device.
// Nothing is reused between identities.
const crypto = require('node:crypto');
const { session, WebContentsView } = require('electron');
const { maskSource } = require('./mask');
const { cleanUrl } = require('./address');
const blocker = require('./blocker');

const ALLOWED_PERMISSIONS = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write']);

function brandHeader(brands) {
  return brands.map((b) => `"${b.brand}";v="${b.version}"`).join(', ');
}

async function lockToProxy(ses, port) {
  // No "direct" fallback: if WARP drops, requests fail instead of leaking.
  // <-loopback> stops pages from probing servers on this Mac.
  await ses.setProxy({ mode: 'fixed_servers', proxyRules: `socks5://127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' });
}

// hooks: mayOpen(url) -> bool, blocking() -> bool, onBlocked(), onChallenge(), askMedia({ kinds, origin }) -> Promise<bool>
async function createSession(persona, port, hooks) {
  const ses = session.fromPartition(`anom-${crypto.randomUUID()}`, { cache: false });
  await lockToProxy(ses, port);
  // Chromium adds the q-values itself. Undisguised, scripts see one language.
  ses.setUserAgent(persona.userAgent, persona.plain ? 'en-US' : 'en-US,en');
  ses.setSpellCheckerEnabled(false);

  const originOf = (url) => { try { return new URL(url).origin; } catch { return ''; } };
  const granted = new Set();
  ses.setPermissionRequestHandler((_wc, permission, cb, details) => {
    if (permission !== 'media') { cb(ALLOWED_PERMISSIONS.has(permission)); return; }
    const kinds = details.mediaTypes || [];
    const origin = originOf(details.securityOrigin || details.requestingUrl);
    if (!kinds.length || !origin) { cb(false); return; }
    if (kinds.every((k) => granted.has(`${origin} ${k}`))) { cb(true); return; }
    hooks.askMedia({ kinds, origin }).then((ok) => {
      if (ok) for (const k of kinds) granted.add(`${origin} ${k}`);
      cb(ok);
    }, () => cb(false));
  });
  ses.setPermissionCheckHandler((_wc, permission, requesting, details) => (permission === 'media'
    ? granted.has(`${originOf(details.securityOrigin || requesting)} ${details.mediaType}`)
    : ALLOWED_PERMISSIONS.has(permission)));
  ses.setDevicePermissionHandler(() => false);

  ses.webRequest.onBeforeRequest((details, cb) => {
    const { url, resourceType, method } = details;
    if (resourceType === 'mainFrame') {
      if (!hooks.mayOpen(url)) { cb({ cancel: true }); return; }
      const clean = method === 'GET' ? cleanUrl(url) : url;
      cb(clean === url ? {} : { redirectURL: clean });
      return;
    }
    if (!hooks.blocking()) { cb({}); return; }
    let answer = null;
    try {
      const sourceUrl = details.initiatorOrigin && details.initiatorOrigin !== 'null' ? details.initiatorOrigin : details.referrer;
      answer = blocker.decide({ url, resourceType, sourceUrl });
    } catch { /* odd URL: let it through */ }
    if (answer) hooks.onBlocked();
    cb(answer || {});
  });
  ses.webRequest.onHeadersReceived((details, cb) => {
    if (details.resourceType === 'mainFrame') {
      const name = Object.keys(details.responseHeaders || {}).find((h) => h.toLowerCase() === 'cf-mitigated');
      if (name && /challenge/i.test(String(details.responseHeaders[name]))) hooks.onChallenge();
    }
    cb({});
  });
  if (persona.plain) return ses;

  // Workers and subframes can miss page-level overrides, so headers are also
  // rewritten here, the last stop before the network.
  const m = persona.metadata;
  const fixed = { 'user-agent': persona.userAgent, 'accept-language': persona.acceptLanguage };
  if (persona.hide.device) Object.assign(fixed, {
    'sec-ch-ua': brandHeader(m.brands),
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': `"${m.platform}"`,
    'sec-ch-ua-platform-version': `"${m.platformVersion}"`,
    'sec-ch-ua-arch': `"${m.architecture}"`,
    'sec-ch-ua-bitness': `"${m.bitness}"`,
    'sec-ch-ua-full-version-list': brandHeader(m.fullVersionList),
    'sec-ch-ua-full-version': `"${m.fullVersionList[0].version}"`,
    'sec-ch-ua-model': '""',
    'device-memory': String(persona.memory),
    'sec-ch-device-memory': String(persona.memory),
  });
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const headers = details.requestHeaders;
    for (const name of Object.keys(headers)) {
      const value = fixed[name.toLowerCase()];
      if (value !== undefined) headers[name] = value;
    }
    cb({ requestHeaders: headers });
  });
  return ses;
}

async function applyMask(wc, persona) {
  const dbg = wc.debugger;
  dbg.attach('1.3');
  const source = maskSource(persona);
  const send = (method, params, sid) => dbg.sendCommand(method, params, sid);
  const quiet = (...a) => send(...a).catch(() => {});

  const setup = (sid, type) => {
    const page = type === 'page' || type === 'iframe';
    const { hide } = persona;
    const jobs = [
      hide.device && quiet('Emulation.setUserAgentOverride', {
        userAgent: persona.userAgent,
        acceptLanguage: persona.acceptLanguage,
        platform: persona.platform,
        userAgentMetadata: persona.metadata,
      }, sid),
      quiet('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sid),
    ];
    if (page) {
      jobs.push(
        hide.clock && quiet('Emulation.setTimezoneOverride', { timezoneId: persona.timezone }, sid),
        quiet('Emulation.setLocaleOverride', { locale: persona.locale }, sid),
        hide.device && quiet('Emulation.setEmulatedMedia', {
          features: [
            { name: 'prefers-color-scheme', value: 'light' },
            { name: 'prefers-reduced-motion', value: 'no-preference' },
            { name: 'prefers-contrast', value: 'no-preference' },
          ],
        }, sid),
        quiet('Page.enable', {}, sid),
        quiet('Page.addScriptToEvaluateOnNewDocument', { source, runImmediately: true }, sid),
      );
    }
    if (type === 'page' && hide.device) {
      jobs.push(quiet('Emulation.setDeviceMetricsOverride', {
        width: 0, height: 0, deviceScaleFactor: 0, mobile: false,
        screenWidth: persona.screen.width, screenHeight: persona.screen.height,
      }, sid));
    }
    if (type === 'worker') jobs.push(quiet('Runtime.evaluate', { expression: source }, sid));
    return Promise.all(jobs);
  };

  dbg.on('message', async (_e, method, params) => {
    if (method !== 'Target.attachedToTarget') return;
    const sid = params.sessionId;
    await setup(sid, params.targetInfo.type);
    quiet('Runtime.runIfWaitingForDebugger', {}, sid);
  });
  await setup(undefined, 'page');
}

// Hides ad slots and runs the scripts that stop same-domain ads.
function wireBlocking(wc, persona, hooks) {
  let current = null;
  let ready = null;
  const prepare = (url) => {
    if (persona.plain || url === ready) return Promise.resolve();
    ready = url;
    const source = hooks.blocking() ? blocker.scriptsFor(url) : '';
    const old = current;
    current = null;
    const jobs = [];
    if (old) jobs.push(old.then((r) => r && wc.debugger.sendCommand('Page.removeScriptToEvaluateOnNewDocument', { identifier: r.identifier })));
    if (source) {
      current = wc.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source }).catch(() => null);
      jobs.push(current);
    }
    return Promise.allSettled(jobs);
  };
  const hide = (css) => { if (css && !wc.isDestroyed()) wc.insertCSS(css, { cssOrigin: 'user' }).catch(() => {}); };
  const hideSlots = async () => {
    const url = wc.getURL();
    if (!/^https?:/.test(url) || !hooks.blocking()) return;
    const dom = await wc.executeJavaScriptInIsolatedWorld(999, [{ code: `(() => {
      const classes = new Set(), ids = new Set(), hrefs = new Set();
      for (const el of document.querySelectorAll('[class],[id],a[href]')) {
        for (const c of el.classList) classes.add(c);
        if (el.id) ids.add(el.id);
        if (el.localName === 'a' && hrefs.size < 2000) hrefs.add(el.href);
      }
      return { classes: [...classes].slice(0, 5000), ids: [...ids].slice(0, 5000), hrefs: [...hrefs] };
    })()` }]).catch(() => null);
    if (dom && !wc.isDestroyed() && wc.getURL() === url) hide(blocker.stylesForDom(url, dom));
  };
  wc.on('did-start-navigation', (e) => { if (e.isMainFrame && !e.isSameDocument && /^https?:/.test(e.url)) prepare(e.url); });
  wc.on('will-redirect', (e) => { if (e.isMainFrame && /^https?:/.test(e.url)) prepare(e.url); });
  wc.on('did-navigate', (_e, url) => {
    if (!/^https?:/.test(url) || !hooks.blocking()) return;
    hide(blocker.stylesFor(url));
    if (persona.plain) {
      const source = blocker.scriptsFor(url);
      if (source) wc.executeJavaScript(`${source};0`).catch(() => {});
    }
  });
  wc.on('dom-ready', hideSlots);
  wc.on('did-stop-loading', () => { if (!wc.isDestroyed()) hideSlots(); });
  return prepare;
}

const NO_HOOKS = { mayOpen: () => true, blocking: () => true, onBlocked() {}, onChallenge() {}, askMedia: async () => false };

async function createIdentity(persona, port, given = {}) {
  const hooks = { ...NO_HOOKS, ...given };
  const ses = await createSession(persona, port, hooks);
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  const wc = view.webContents;
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  await wc.loadURL('about:blank');
  if (!persona.plain) await applyMask(wc, persona);
  const prepare = wireBlocking(wc, persona, hooks);
  const load = async (url) => { await prepare(cleanUrl(url)); return wc.loadURL(url); };
  return { persona, session: ses, view, wc, load };
}

async function destroyIdentity(identity) {
  if (!identity) return;
  const { session: ses, wc } = identity;
  if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false });
  await wipeSession(ses);
}

async function wipeSession(ses) {
  await Promise.allSettled([
    ses.closeAllConnections(),
    ses.clearStorageData(),
    ses.clearCache(),
    ses.clearAuthCache(),
    ses.clearHostResolverCache(),
    ses.clearCodeCaches({}),
  ]);
}

module.exports = { createIdentity, destroyIdentity, lockToProxy, wipeSession };
