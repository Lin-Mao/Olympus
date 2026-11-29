// Draws assets/dmg/background.svg at normal and Retina size into background.tiff, off screen.
// Only needed after changing the SVG:  npx electron scripts/dmg-background.cjs
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

app.dock?.hide();
app.whenReady().then(async () => {
  const dir = path.join(__dirname, '..', 'assets', 'dmg');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'olympus-dmg-'));
  const win = new BrowserWindow({ show: false, width: 1320, height: 860, useContentSize: true, frame: false, webPreferences: { offscreen: { deviceScaleFactor: 1 } } });
  const svg = fs.readFileSync(path.join(dir, 'background.svg'), 'utf8');
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<style>body{margin:0;overflow:hidden}svg{display:block;width:1320px;height:860px}</style>${svg}`));
  await new Promise((r) => setTimeout(r, 400));
  const big = path.join(tmp, 'background@2x.png');
  const small = path.join(tmp, 'background.png');
  fs.writeFileSync(big, (await win.webContents.capturePage()).resize({ width: 1320, height: 860 }).toPNG());
  execFileSync('sips', ['-z', '430', '660', big, '--out', small], { stdio: 'ignore' });
  execFileSync('sips', ['-s', 'dpiWidth', '72', '-s', 'dpiHeight', '72', small], { stdio: 'ignore' });
  execFileSync('sips', ['-s', 'dpiWidth', '144', '-s', 'dpiHeight', '144', big], { stdio: 'ignore' });
  execFileSync('tiffutil', ['-cathidpicheck', small, big, '-out', path.join(dir, 'background.tiff')], { stdio: 'inherit' });
  fs.rmSync(tmp, { recursive: true });
  app.exit(0);
}).catch((err) => { console.error(err); app.exit(1); });
