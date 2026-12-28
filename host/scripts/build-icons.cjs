// The app icon set: draws the brand SVGs of build/icon-src/ in an offscreen Electron window and writes build/icons/<n>x<n>.png
// (16-32 px from favicon-small.svg, the 64 px C gate cut, set on a dark rounded tile drawn here, the same tile the old 16 px beacon file
// carried; 48-512 px from app-icon.svg, the 512 px app tile, which draws its own tile) and renderer/tray.png (the 32 px icon).
// The PNGs are committed: run this only when the brand changes. No new dependency (Electron renders, Node writes).
//   npm --prefix host run icons          (node scripts/build-icons.cjs: writes)
//   npm --prefix host run icons:check    (node scripts/build-icons.cjs --check: renders and compares with the committed files, exit 1 when one differs)
// Plain Node starts the host's Electron on this file with --ozone-platform=headless (no display needed, no window reaches any screen) and a
// throwaway profile, waits at most 60 s, then removes the profile (Chromium writes it until it has exited). Software rendering at scale 1
// in sRGB, one page with every size, one capture: the same Electron gives the same bytes (measured: three runs, identical files).
// Each PNG carries two tEXt chunks right after IHDR: X-EVE-Cyno-Generated=true (the desktop integration removes only marked files,
// host/src/desktopentry.ts) and X-EVE-Cyno-Source=<svg>. Required from plain Node (selftest-packaging), it only exports the map.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SOURCES = { 16: 'favicon-small.svg', 24: 'favicon-small.svg', 32: 'favicon-small.svg', 48: 'app-icon.svg', 64: 'app-icon.svg', 128: 'app-icon.svg', 256: 'app-icon.svg', 512: 'app-icon.svg' };
const MARKER = ['X-EVE-Cyno-Generated', 'true'];
const SOURCE_KEY = 'X-EVE-Cyno-Source';
const HOST = path.resolve(__dirname, '..');
const GAP = 8; // transparent pixels between two icons on the page, so no edge bleeds into a neighbour's crop

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

// png with tEXt chunks (keyword, text) inserted right after IHDR, in the given order.
function withText(png, entries) {
  if (png.toString('latin1', 12, 16) !== 'IHDR') throw new Error('not a PNG');
  const at = 8 + 12 + png.readUInt32BE(8);
  const chunks = entries.map(([k, v]) => {
    const data = Buffer.from(`${k}\0${v}`, 'latin1'), head = Buffer.alloc(8), crc = Buffer.alloc(4);
    head.writeUInt32BE(data.length, 0); head.write('tEXt', 4, 'latin1');
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  });
  return Buffer.concat([png.subarray(0, at), ...chunks, png.subarray(at)]);
}

// The committed PNGs are the Linux raster (test.sh icons-current compares bytes there): any other platform would rewrite them differently.
function linuxOnly() {
  if (process.platform === 'linux') return;
  console.error('build-icons: Linux only (the committed PNGs are the Linux raster that icons-current checks); nothing was written');
  process.exit(2);
}

// Plain Node: run the Electron part headless on a throwaway profile, pass its exit code on, remove the profile once it has exited. The
// session bus is blanked (as for the packaged test steps), so nothing reaches the desktop's tray, portal or notifications.
// --in-process-gpu: with the headless ozone platform on a machine with the NVIDIA driver (RTX 4080, 2026-11-18) the sandboxed GPU
// process fails and capturePage rejects with UnknownVizError; in the browser process the same software raster is drawn (the
// committed PNGs still match byte for byte). The page is the repo's own SVGs with JavaScript off.
function launch() {
  linuxOnly();
  const { spawn } = require('node:child_process');
  const electron = require('electron'); // the npm package's export in plain Node: the path of its binary
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-icons-'));
  const child = spawn(electron, ['--ozone-platform=headless', '--ozone-override-screen-size=2048,1024', '--in-process-gpu', __filename, '--profile', profile,
    ...process.argv.slice(2).filter(a => a === '--check')], { stdio: 'inherit', env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null/no-bus' } });
  const limit = setTimeout(() => { console.error('build-icons: no result within 60 s'); child.kill('SIGKILL'); }, 60000);
  const end = code => { clearTimeout(limit); fs.rmSync(profile, { recursive: true, force: true }); process.exit(code); };
  child.on('error', () => { console.error('build-icons: Electron did not start (npm --prefix host ci)'); end(1); });
  child.on('exit', (code, sig) => end(sig ? 1 : code ?? 1));
}

function main() {
  linuxOnly();
  const { app, BrowserWindow, nativeTheme } = require('electron');
  const check = process.argv.includes('--check');
  const done = code => { for (const w of BrowserWindow.getAllWindows()) w.destroy(); app.exit(code); };
  const fail = (code, line) => { console.error(line); done(code); };
  const at0 = process.argv.indexOf('--profile'), profile = at0 > 0 ? process.argv[at0 + 1] : '';
  if (app.commandLine.getSwitchValue('ozone-platform') !== 'headless' || !profile || !path.isAbsolute(profile)) {
    console.error('build-icons: start it with node: npm --prefix host run icons (or icons:check)');
    process.exit(2);
  }
  app.commandLine.appendSwitch('force-device-scale-factor', '1');
  app.commandLine.appendSwitch('force-color-profile', 'srgb');
  app.disableHardwareAcceleration();
  nativeTheme.themeSource = 'dark'; // favicon-small.svg carries a prefers-color-scheme rule: the default (dark) colours are the ones drawn
  app.setPath('userData', profile); // the launcher's throwaway profile: nothing lands in the user's config directory
  setTimeout(() => fail(3, 'build-icons: no result within 30 s'), 30000).unref();
  app.on('window-all-closed', () => {}); // the capture decides when to quit
  app.whenReady().then(async () => {
    const sizes = Object.keys(SOURCES).map(Number);
    const svg = name => fs.readFileSync(path.join(HOST, 'build/icon-src', name)).toString('base64');
    let x = 0;
    const at = {};
    const imgs = sizes.map(n => {
      at[n] = x;
      const src = `data:image/svg+xml;base64,${svg(SOURCES[n])}`;
      // 48-512 px: the app tile itself. 16-32 px: the mark (its tip reaches the right edge of its 64 box) at 80% on a rounded tile
      // #0b0f17 with a 1 px #1b2638 border and a 3/16 corner radius (the old 16 px file's tile), centred on the mark's own centre (x 34.5 of 64).
      if (SOURCES[n] !== 'favicon-small.svg') { const tag = `<img style="position:absolute;left:${x}px;top:0;width:${n}px;height:${n}px" src="${src}">`; x += n + GAP; return tag; }
      const m = n * 0.8, tag = `<div style="position:absolute;left:${x}px;top:0;width:${n}px;height:${n}px;box-sizing:border-box;background:#0b0f17;border:1px solid #1b2638;border-radius:${n * 3 / 16}px"><img style="position:absolute;left:${n / 2 - m * 34.5 / 64 - 1}px;top:${n / 2 - m / 2 - 1}px;width:${m}px;height:${m}px" src="${src}"></div>`;
      x += n + GAP; return tag;
    });
    const width = x, height = Math.max(...sizes);
    const win = new BrowserWindow({ show: false, width, height, useContentSize: true, frame: false, transparent: true, backgroundColor: '#00000000',
      webPreferences: { offscreen: true, sandbox: true, javascript: false } });
    win.setContentSize(width, height);
    const html = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}</style></head><body>${imgs.join('')}</body></html>`;
    await win.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'));
    // On a busy machine Chromium's compositor can refuse a capture (UnknownVizError): the raster is the same on the next try, so ask again.
    let page;
    for (let tries = 1; !page; tries++) {
      try { page = await win.webContents.capturePage(); } catch (e) {
        if (tries >= 20 || !e || e.message !== 'UnknownVizError') throw e;
        await new Promise(r => setTimeout(r, 250));
      }
    }
    const got = page.getSize();
    if (got.width !== width || got.height !== height) return fail(1, `build-icons: captured ${got.width}x${got.height}, want ${width}x${height}`);
    const out = [];
    for (const n of sizes) {
      const img = page.crop({ x: at[n], y: 0, width: n, height: n });
      const bgra = img.toBitmap(); // the painted icon: an opaque centre, a transparent corner
      const alpha = (px, py) => bgra[(py * n + px) * 4 + 3];
      if (alpha(n >> 1, n >> 1) !== 255 || alpha(0, 0) !== 0) return fail(1, `build-icons: ${n}x${n} was not painted (centre alpha ${alpha(n >> 1, n >> 1)}, corner ${alpha(0, 0)})`);
      out.push([`build/icons/${n}x${n}.png`, withText(img.toPNG(), [MARKER, [SOURCE_KEY, SOURCES[n]]])]);
    }
    out.push(['renderer/tray.png', out.find(([f]) => f === 'build/icons/32x32.png')[1]]);
    const differ = out.filter(([f, b]) => { try { return !fs.readFileSync(path.join(HOST, f)).equals(b); } catch { return true; } }).map(([f]) => f);
    if (check) {
      if (differ.length) return fail(1, `ICONS-STALE ${differ.join(' ')} (run npm --prefix host run icons)`);
      console.log(`ICONS-CURRENT ${out.length} files`);
      return done(0);
    }
    fs.mkdirSync(path.join(HOST, 'build/icons'), { recursive: true });
    for (const [f, b] of out) fs.writeFileSync(path.join(HOST, f), b);
    console.log(`ICONS-WRITTEN ${out.length} files, ${differ.length} changed`);
    done(0);
  }).catch(e => fail(1, `build-icons: ${(e && (e.code || e.message)) || 'error'}`));
}

module.exports = { SOURCES, SOURCE_KEY, MARKER, withText };
// Electron's main process runs the render (it loads this file through its default app, so require.main is not this module); plain Node
// run as a script launches it; required from plain Node (selftest-packaging) it only exports the map.
if (process.versions.electron && process.type === 'browser') main();
else if (require.main === module) launch();
