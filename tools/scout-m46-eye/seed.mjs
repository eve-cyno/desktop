// Seeds a THROWAWAY test profile for the scout-m46 UI walk (scripts/owner-eye.sh scout-m46). It runs BEFORE the host starts and only writes files:
// it is how a marketplace install of a first-party plugin looks on disk, made from outside the host. The host has no test switch for this and the walk writes no record.
//   node tools/scout-m46-eye/seed.mjs <userData> <bundledRoot>
//   <bundledRoot>                    the built Map (dev.evecyno.map), the only built-in of the run
//   <userData>/plugins/installed     Thera 0.2.0 (copied, never linked: the strict scan refuses a file with another link) and the probe plugin
//   <userData>/market/installed.json the install record of Thera ONLY (version, device and inode of its folder, firstParty true); the probe has none, so it reads as a manual install
// Everything is made up: the digest is a placeholder, no network, no secret.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const [userData, bundled] = process.argv.slice(2);
if (!userData || !bundled) { console.error('usage: seed.mjs <userData> <bundledRoot>'); process.exit(2); }
const THERA = 'dev.evecyno.thera', MAP = 'dev.evecyno.map', PROBE = 'org.example.m46probe';

const copy = (from, to) => { fs.rmSync(to, { recursive: true, force: true }); fs.cpSync(from, to, { recursive: true }); };
const installed = path.join(userData, 'plugins', 'installed');
fs.mkdirSync(installed, { recursive: true });
fs.mkdirSync(bundled, { recursive: true });
copy(path.join(root, 'plugins', 'map', 'dist', MAP), path.join(bundled, MAP));
copy(path.join(root, 'plugins', 'thera', 'dist', THERA), path.join(installed, THERA));
copy(path.join(root, 'tools', 'scout-m46-eye', 'probe'), path.join(installed, PROBE));

const version = JSON.parse(fs.readFileSync(path.join(installed, THERA, 'plugin.json'), 'utf8')).version;
const st = fs.lstatSync(path.join(installed, THERA), { bigint: true });
const record = { [THERA]: { version, sha256: '0'.repeat(64), firstParty: true, dev: String(st.dev), ino: String(st.ino), at: new Date().toISOString().replace(/\.\d+Z$/, 'Z') } };
fs.mkdirSync(path.join(userData, 'market'), { recursive: true });
fs.writeFileSync(path.join(userData, 'market', 'installed.json'), JSON.stringify(record, null, 2));
console.log(`SEEDED thera ${version} (record), probe (no record), map (bundled)`);
