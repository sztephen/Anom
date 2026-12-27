'use strict';
// Chromium insists on a profile folder. Anom gives it a temporary one that is
// deleted as soon as the app exits, and sweeps up after any crash.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PREFIX = 'anom-run-';
const STATE = 'warp-original.json';

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

function createScratch(root = os.tmpdir()) {
  let recovered = null;
  for (const name of fs.readdirSync(root)) {
    const m = /^anom-run-(\d+)-[A-Za-z0-9]{6}$/.exec(name);
    if (!m || alive(Number(m[1]))) continue;
    const dir = path.join(root, name);
    try { recovered = JSON.parse(fs.readFileSync(path.join(dir, STATE), 'utf8')); } catch { /* clean exit */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const dir = fs.mkdtempSync(path.join(root, `${PREFIX}${process.pid}-`));
  return {
    dir,
    recovered,
    saveWarp: (state) => fs.writeFileSync(path.join(dir, STATE), JSON.stringify(state)),
    // Chromium writes a few files while shutting down, so a small helper waits
    // for this process to end before deleting the folder.
    removeAfterExit(extra = []) {
      const script = 'pid=$1; shift; n=0; while kill -0 "$pid" 2>/dev/null && [ $n -lt 100 ]; do sleep 0.1; n=$((n+1)); done; sleep 0.3; rm -rf -- "$@"';
      spawn('/bin/sh', ['-c', script, 'anom-clean', String(process.pid), dir, ...extra], { detached: true, stdio: 'ignore' }).unref();
    },
  };
}

module.exports = { createScratch };
