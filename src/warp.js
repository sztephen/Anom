'use strict';
// Drives the installed Cloudflare WARP client in local-proxy mode and rotates
// the exit address. Anom never talks to the network except through this proxy.
const { execFile } = require('node:child_process');
const fs = require('node:fs');

const CLI_PATHS = [
  '/usr/local/bin/warp-cli',
  '/opt/homebrew/bin/warp-cli',
  '/Applications/Cloudflare WARP.app/Contents/Resources/warp-cli',
];
const TRACE_URL = 'https://1.1.1.1/cdn-cgi/trace';
const MAX_TRIES = 4;

// How `warp-cli settings` prints a mode -> what `warp-cli mode` accepts.
const MODE_ARGS = {
  Warp: 'warp',
  DnsOverHttps: 'doh',
  WarpWithDnsOverHttps: 'warp+doh',
  DnsOverTls: 'dot',
  WarpWithDnsOverTls: 'warp+dot',
  WarpProxy: 'proxy',
  TunnelOnly: 'tunnel_only',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class WarpError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function parseMode(settings) {
  const m = /Mode:\s*(\w+)(?: on port (\d+))?/.exec(settings);
  return { mode: (m && MODE_ARGS[m[1]]) || null, port: m && m[2] ? Number(m[2]) : 40000 };
}

function parseTrace(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  return out;
}

class Warp {
  // fetchTrace(url) must go through the proxy; onSaveState persists the
  // user's original WARP settings so a crash can still be undone.
  constructor({ fetchTrace, onSaveState }) {
    this.fetchTrace = fetchTrace;
    this.onSaveState = onSaveState;
    this.cli = CLI_PATHS.find((p) => fs.existsSync(p)) || null;
    this.port = 40000;
    this.exit = null;
    this.original = null;
    this.running = null;
    this.queued = null;
  }

  run(...args) {
    return new Promise((resolve, reject) => {
      execFile(this.cli, args, { timeout: 15000 }, (err, stdout, stderr) => {
        if (err) reject(new WarpError('cli', (stderr || stdout || err.message).trim()));
        else resolve(stdout);
      });
    });
  }

  async start(previousOriginal) {
    if (!this.cli) throw new WarpError('missing', 'Cloudflare WARP isn’t installed.');
    try {
      await this.run('registration', 'show');
    } catch {
      throw new WarpError('unregistered', 'Open the Cloudflare WARP app once and accept its terms.');
    }
    if (!this.original) {
      const [settings, status] = await Promise.all([this.run('settings'), this.run('status')]);
      this.original = previousOriginal || {
        mode: parseMode(settings).mode || 'warp',
        connected: /:\s*Connect(ed|ing)/.test(status),
      };
      this.onSaveState(this.original);
    }
    await this.run('mode', 'proxy');
    this.port = parseMode(await this.run('settings')).port;
    await this.run('connect');
  }

  async waitForExit(ms = 12000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      try {
        const t = parseTrace(await this.fetchTrace(TRACE_URL));
        if (t.warp === 'on' || t.warp === 'plus') return { ip: t.ip, country: t.loc, colo: t.colo };
      } catch { /* tunnel still coming up */ }
      await sleep(120);
    }
    throw new WarpError('offline', 'WARP didn’t connect.');
  }

  // Concurrent callers share one follow-up rotation, so opening five tabs at
  // once doesn't rotate five times, yet nobody gets an address from before
  // they asked.
  rotate() {
    if (!this.running) {
      this.running = this._rotate().finally(() => { this.running = null; });
      return this.running;
    }
    if (!this.queued) {
      this.queued = this.running.catch(() => {}).then(() => {
        this.queued = null;
        return this.rotate();
      });
    }
    return this.queued;
  }

  async _rotate() {
    const before = this.exit && this.exit.ip;
    let exit = null;
    for (let i = 0; i < MAX_TRIES; i++) {
      try {
        await this.run('tunnel', 'rotate-keys');
      } catch {
        await sleep(400); // the WARP API refuses the odd request; try again
        continue;
      }
      exit = await this.waitForExit();
      if (exit.ip !== before) break;
    }
    if (!exit) exit = await this.waitForExit();
    this.exit = { ...exit, changed: exit.ip !== before };
    return this.exit;
  }

  // Resolves once no rotation is running or waiting to run.
  async settled() {
    while (this.running || this.queued) await (this.queued || this.running).catch(() => {});
  }

  async restore() {
    if (!this.cli || !this.original) return;
    const { mode, connected } = this.original;
    this.original = null;
    try {
      if (!connected) await this.run('disconnect');
      await this.run('mode', mode);
      if (connected) await this.run('connect');
      else await this.run('disconnect');
    } catch { /* leave WARP as it is rather than block quitting */ }
  }
}

module.exports = { Warp, WarpError, parseMode, parseTrace };
