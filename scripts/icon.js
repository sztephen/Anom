'use strict';
// Draws the app icon and writes assets/icon.icns.
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// # light, o dark, . empty
const FACE = ['..######..', '.########.', '##########', '##########', '#..####..#', '#..####..#', '.########.', '.#o####o#.', '..#oooo#..', '...####...'];
const draw = (rows) => {
  const c = document.createElement('canvas');
  c.width = c.height = 1024;
  const g = c.getContext('2d');
  g.fillStyle = '#26242d';
  g.beginPath();
  g.roundRect(100, 100, 824, 824, 185);
  g.fill();
  const s = 54;
  const o = 512 - s * 5;
  rows.forEach((row, y) => [...row].forEach((ch, x) => {
    if (ch === '.') return;
    g.fillStyle = ch === '#' ? '#c3b1ff' : '#a8629c';
    g.fillRect(o + x * s, o + y * s, s, s);
  }));
  return c.toDataURL('image/png').split(',')[1];
};
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'anom-icon-')));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const png = await win.webContents.executeJavaScript(`(${draw})(${JSON.stringify(FACE)})`);
  const set = path.join(app.getPath('userData'), 'icon.iconset');
  fs.mkdirSync(set);
  const big = path.join(app.getPath('userData'), 'icon.png');
  fs.writeFileSync(big, Buffer.from(png, 'base64'));
  for (const n of [16, 32, 128, 256, 512]) {
    for (const k of [1, 2]) execFileSync('sips', ['-z', `${n * k}`, `${n * k}`, big, '--out', path.join(set, `icon_${n}x${n}${k === 2 ? '@2x' : ''}.png`)], { stdio: 'ignore' });
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(__dirname, '..', 'assets', 'icon.icns')]);
  fs.rmSync(app.getPath('userData'), { recursive: true, force: true });
  app.exit(0);
});
