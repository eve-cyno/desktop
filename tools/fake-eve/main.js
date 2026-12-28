// Stand-in for EVE clients: X11 windows titled "EVE - <name>" with moving content, plus gamelog/chatlog writers.
const { app, BrowserWindow, ipcMain } = require('electron');
// Test-only: the runners point the profile at a throwaway directory so a run never touches the real ~/.config/fake-eve.
if (process.env.FAKE_EVE_USER_DATA) app.setPath('userData', process.env.FAKE_EVE_USER_DATA);
const fs = require('node:fs');
const path = require('node:path');

const arg = (n, d) => (process.argv.find(a => a.startsWith(`--${n}=`)) || `--${n}=${d}`).split('=').slice(1).join('=');
const pilots = arg('pilots', 'Pilot One,Ąśka Test').split(',');
const logsDir = arg('logs', '');
const intervalMs = Number(arg('interval', '1000'));
const fullscreen = process.argv.includes('--fullscreen');

const fileStamp = d => d.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '_'); // YYYYMMDD_HHMMSS
const eveTime = d => d.toISOString().slice(0, 19).replace(/-/g, '.').replace('T', ' '); // YYYY.MM.DD HH:MM:SS

ipcMain.on('click', (_e, name, n) => console.log(`CLICK ${name} ${n}`));

// --control=<file>: polled every 200 ms. Commands:
//   `restart <pilot>`: that window closes and, 600 ms later, a new one with the same title opens at the same spot (a client that was closed and
//   started again: a new X window, the same character).
//   `log <pilot> <body>`: appends `[ <EVE time now> ] <body>` to that pilot's Gamelog (needs --logs), so a test writes the exact game line it wants.
// Any other line is ignored with a message that carries no pilot name. The file is consumed (renamed away, read, deleted) so a command runs once.
const controlFile = arg('control', '');
const wins = new Map(); // pilot -> BrowserWindow
const restarting = new Set(); // pilots whose restart is armed: a second restart of one is ignored; the app stays up while the last window is closed

function openWindow(name, i) {
  const w = new BrowserWindow({
    width: 640, height: 400, x: 80 + i * 60, y: 80 + i * 60, title: `EVE - ${name}`,
    fullscreen, frame: !fullscreen,
    webPreferences: { contextIsolation: true, sandbox: false, preload: path.join(__dirname, 'preload.js') },
  });
  w.on('page-title-updated', e => e.preventDefault());
  w.on('focus', () => console.log(`FOCUS ${name}`));
  w.loadFile(path.join(__dirname, 'client.html'), { query: { name } });
  wins.set(name, w);
}

const gamelogs = new Map(); // pilot -> path of the Gamelog file this run wrote

function runLog(line) {
  // The pilot may hold spaces: the longest pilot name that `log <pilot> ` starts with wins.
  const pilot = pilots.filter(p => line.startsWith(`log ${p} `)).sort((a, b) => b.length - a.length)[0];
  if (pilot === undefined) { console.log('CONTROL ignored: no such pilot'); return; }
  const file = gamelogs.get(pilot);
  if (!file) { console.log('CONTROL ignored: no gamelog (start with --logs)'); return; }
  const body = line.slice(`log ${pilot} `.length);
  fs.appendFileSync(file, `[ ${eveTime(new Date())} ] ${body}\n`);
  console.log('CONTROL log');
}

function runControl(line) {
  if (line.startsWith('log ')) { runLog(line.replace(/\r$/, '')); return; }
  const m = /^restart (.+)$/.exec(line.trim());
  const i = m ? pilots.indexOf(m[1]) : -1;
  if (!m) { console.log('CONTROL ignored: unknown command'); return; }
  if (i < 0) { console.log('CONTROL ignored: no such pilot'); return; }
  if (restarting.has(m[1])) { console.log('CONTROL ignored: restart already armed'); return; }
  restarting.add(m[1]);
  const old = wins.get(m[1]);
  wins.delete(m[1]);
  if (old && !old.isDestroyed()) old.destroy();
  console.log('CONTROL restart');
  setTimeout(() => { restarting.delete(m[1]); openWindow(m[1], i); }, 600);
}

function pollControl() {
  const mine = `${controlFile}.${process.pid}.run`;
  try { fs.renameSync(controlFile, mine); } catch { return; } // no file: nothing to do
  let text = '';
  try { text = fs.readFileSync(mine, 'utf8'); } catch { /* unreadable: treated as empty */ }
  try { fs.rmSync(mine, { force: true }); } catch { /* best effort */ }
  for (const line of text.split(/\r?\n/)) if (line.trim()) runControl(line);
}

app.on('window-all-closed', () => { if (restarting.size === 0) app.quit(); });
app.whenReady().then(() => {
  pilots.forEach((name, i) => {
    openWindow(name, i);
    if (logsDir) startLogs(name, 90000001 + i);
  });
  if (controlFile) setInterval(pollControl, 200);
});

function startLogs(name, id) {
  const now = new Date();
  const g = path.join(logsDir, 'Gamelogs'); const c = path.join(logsDir, 'Chatlogs');
  fs.mkdirSync(g, { recursive: true }); fs.mkdirSync(c, { recursive: true });
  const gamelog = path.join(g, `${fileStamp(now)}_${id}.txt`);
  gamelogs.set(name, gamelog);
  // Header matches cynod/internal/gamelog/testdata/Gamelogs/* byte for byte: 60 dashes, LF line endings.
  const rule = '-'.repeat(60);
  fs.writeFileSync(gamelog,
    `${rule}\n` +
    '  Gamelog\n' +
    `  Listener: ${name}\n` +
    `  Session Started: ${eveTime(now)}\n` +
    `${rule}\n`);
  const chat = '\r\n\r\n        ---------------------------------------------------------------\r\n\r\n' +
    '          Channel ID:      local\r\n          Channel Name:    Local\r\n' +
    `          Listener:        ${name}\r\n          Session started: ${eveTime(now)}\r\n` +
    '        ---------------------------------------------------------------\r\n';
  fs.writeFileSync(path.join(c, `Local_${fileStamp(now)}_${id}.txt`),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(chat, 'utf16le')]));
  let n = 0;
  setInterval(() => {
    const t = new Date();
    fs.appendFileSync(gamelog, `[ ${eveTime(t)} ] (notify) fake line ${++n} ts=${t.getTime()}\n`);
  }, intervalMs);
}
