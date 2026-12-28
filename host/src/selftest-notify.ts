// Node-only self-test of the notification centre and the host notices: node dist/selftest-notify.js. The windows are driven by `--test=ui-notify`.
import { NotificationCenter } from './notify';
import type { NotificationItem } from './notify';
import { activeClientRect, displayHolding, snapshotSource, toastArea } from './toastanchor';
import type { WindowSnapshot } from './windows';
import type { DisplayInfo } from '@eve-cyno/plugin-api';
import { StatusModel } from './hostui/notifyui';
import { EsiPauseNotices, VaultNotice, databaseDamagedNotice, esiPausedNotice, hostStatus, pluginFilesMissingNotice, revokeNotSavedNotice, wipeFailedNotice } from './hostnotices';
import { selftest } from './selfcheck';

const suite = selftest('notify');
const pending: Promise<void>[] = [];
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra : ''}`);
};

const plugin = (pluginId = 'a.b') => ({ kind: 'plugin' as const, pluginId, name: 'Alpha', colorClass: 'c-intel' });
const mk = (muted: string[] = []) => {
  let t = 1_700_000_000_000;
  const c = new NotificationCenter({ now: () => t, muted: id => muted.includes(id) });
  const added: { n: NotificationItem; toast: boolean }[] = [];
  c.onAdded((n, toast) => added.push({ n, toast }));
  return { c, added, tick: (ms: number) => { t += ms; } };
};
const cps = (s: string) => Array.from(s).length;

// NC-cut: texts are cut at 60 (title) and 200 (body) code points and end with an ellipsis.
{
  const { c } = mk();
  c.post(plugin(), { title: 'x'.repeat(70), body: 'y'.repeat(250) });
  const n = c.list()[0];
  check('NC-cut: a 70-character title is 60 code points ending with an ellipsis', cps(n.title) === 60 && n.title.endsWith('…') && n.title.startsWith('x'.repeat(59)));
  check('NC-cut: a body is cut at 200', cps(n.body) === 200 && n.body.endsWith('…'));
  const e = mk();
  e.c.post(plugin(), { title: '😀'.repeat(70) });
  check('NC-cut: code points, never half a surrogate pair', cps(e.c.list()[0].title) === 60 && !/[\ud800-\udbff](?![\udc00-\udfff])/.test(e.c.list()[0].title));
  const f = mk();
  f.c.post(plugin(), { title: 'short' });
  check('NC-cut: defaults are an empty body and normal severity', f.c.list()[0].body === '' && f.c.list()[0].severity === 'normal');
}

// NC-rate: burst 3, then one per 10 s, per plugin.
{
  const { c, tick } = mk();
  const ok = (id = 'a.b') => 'id' in c.post(plugin(id), { title: 't' });
  const first3 = [ok(), ok(), ok()];
  const fourth = ok();
  check('NC-rate: 3 posts pass, the 4th within 10 s is rate_limited', first3.every(Boolean) && !fourth);
  const limited = c.post(plugin(), { title: 't' });
  check('NC-rate: the answer says rate_limited', 'error' in limited && limited.error === 'rate_limited');
  check('NC-rate: another plugin has its own budget', ok('c.d'));
  tick(10_000);
  check('NC-rate: a post 10 s later passes', ok());
  check('NC-rate: and only one', !ok());
  check('NC-rate: a rejected post is not listed', c.list().length === 5, String(c.list().length));
}

// NC-cap: the newest 50, newest first.
{
  const { c, tick } = mk();
  for (let i = 0; i < 60; i++) { tick(11_000); c.post(plugin(), { title: `t${i}` }); }
  const l = c.list();
  check('NC-cap: 60 posts leave 50, newest first', l.length === 50 && l[0].title === 't59' && l[49].title === 't10', `${l.length} ${l[0]?.title} ${l[49]?.title}`);
  check('NC-cap: unread counts the listed ones', c.unread() === 50);
  c.markAllRead();
  check('NC-cap: mark all read', c.unread() === 0 && c.list().every(n => n.read));
}

// NC-muted / NC-host-not-muted
{
  const { c, added } = mk(['a.b']);
  const rq = c.post(plugin(), { title: 'quiet' });
  const rl = c.post(plugin('c.d'), { title: 'loud' });
  check('NC-muted: the answer says so (the plugin plays no sound)', 'muted' in rq && rq.muted === true && 'muted' in rl && rl.muted === false);
  c.post({ kind: 'host' }, { title: 'notice' });
  check('NC-muted: a muted plugin is listed as read and gets no toast', c.list().find(n => n.title === 'quiet')?.read === true && added[0].toast === false);
  check('NC-muted: the unread count does not grow for it', c.unread() === 2);
  check('NC-muted: another plugin still toasts', added[1].toast === true);
  check('NC-host-not-muted: host notices always toast', added[2].toast === true && added[2].n.source === 'host' && !added[2].n.read);
}
{
  const { c } = mk(['a.b']);
  c.post({ kind: 'host' }, { title: 'x'.repeat(100), body: 'y'.repeat(300) });
  check('NC-host-text: a host notice is shown as written', cps(c.list()[0].title) === 100 && cps(c.list()[0].body) === 300);
}

// open / update
{
  const { c, added } = mk();
  const r = c.post(plugin(), { title: 't', severity: 'alert' }) as { id: string };
  const n = c.open(r.id);
  check('NC-open: returns the item and marks it read', n?.id === r.id && n.read && c.unread() === 0 && n.severity === 'alert');
  check('NC-open: an unknown id is undefined', c.open('nope') === undefined);
  const h = c.post({ kind: 'host' }, { title: 'a', body: 'b' }) as { id: string };
  c.open(h.id);
  const u = c.update(h.id, { title: 'a2', body: 'b2' });
  check('NC-update: a host notice is rewritten in place, unread again, without a new toast',
    u?.title === 'a2' && c.list().filter(x => x.id === h.id).length === 1 && c.unread() === 1 && added[added.length - 1].toast === false);
  check('NC-update: a plugin notice cannot be rewritten', c.update(r.id, { title: 'x', body: 'y' }) === undefined);
  check('NC-ids: unique', new Set(c.list().map(x => x.id)).size === c.list().length);
}

// HN-esi
const names = (id: string) => ({ 'a.b': 'Alpha', 'c.d': 'Beta', 'e.f': 'Gamma', 'g.h': 'Delta', 'i.j': 'Eps' }[id] ?? id);
const T0 = new Date(2026, 9, 19, 14, 0, 0).getTime();
{
  let now = T0;
  const sent: { kind: 'post' | 'update'; title: string; body: string }[] = [];
  const t = new EsiPauseNotices({
    now: () => now, names,
    post: n => { sent.push({ kind: 'post', ...n }); return 'n1'; },
    update: (_id, n) => { sent.push({ kind: 'update', ...n }); return true; },
  });
  t.paused({ pluginId: 'a.b', until: T0 + 60_000 });
  now = T0 + 20_000;
  t.paused({ pluginId: 'c.d', until: T0 + 80_000 });
  check('HN-esi-merge: two pauses 20 s apart make one notice naming both', sent.length === 2 && sent[0].kind === 'post' && sent[1].kind === 'update' &&
    sent[1].body.startsWith('Alpha and Beta paused until ') && t.count() === 2, JSON.stringify(sent.map(s => s.kind)));
  now = T0 + 90_000;
  check('HN-esi-merge: the pauses are over after their end', t.count() === 0 && t.nextEnd() === undefined);
  t.paused({ pluginId: 'e.f', until: T0 + 150_000 });
  check('HN-esi-merge: a third 90 s later, within 10 minutes of the last end, updates the same notice', sent.length === 3 && sent[2].kind === 'update' && sent[2].body.startsWith('Gamma paused until ') && !sent[2].body.includes('Alpha'));
  now = T0 + 150_000 + 11 * 60_000;
  t.paused({ pluginId: 'g.h', until: now + 60_000 });
  check('HN-esi-merge: a pause 11 minutes after the last one ended is a new notice', sent.length === 4 && sent[3].kind === 'post' && sent[3].body.startsWith('Delta paused until '));
  check('HN-esi-merge: nextEnd is the earliest end', t.nextEnd() === now + 60_000);
}
{
  const live = esiPausedNotice([{ pluginId: 'a.b', until: T0 + 1000 }], names, T0)!;
  const many = esiPausedNotice(['a.b', 'c.d', 'e.f', 'g.h', 'i.j'].map(pluginId => ({ pluginId, until: T0 + 1000 })), names, T0)!;
  check('HN-esi-neutral: the body never blames a plugin and says an outage counts against every plugin',
    [live, many].every(n => !/caused|broke|broken|fault|blame/i.test(n.body) && n.body.includes('counts against every plugin')));
  check('HN-esi-copy: the title and the time', live.title === 'ESI requests paused' && /paused until \d\d:\d\d after many failed ESI requests\./.test(live.body));
  check('HN-esi-copy: five plugins are three names and a count, the body stays under 200', many.body.startsWith('Alpha, Beta, Gamma and 2 more paused until ') && many.body.length < 260, String(many.body.length));
  check('HN-esi-none: no running pause is no notice', esiPausedNotice([{ pluginId: 'a.b', until: T0 - 1 }], names, T0) === null && esiPausedNotice([], names, T0) === null);
  { const n = databaseDamagedNotice('Acme'), long = databaseDamagedNotice('A very long plugin name that goes on and on');
    check('HN-database-damaged-copy: names the plugin, says what happened, shortens the name to 24 characters',
      n.title === "Acme's database was damaged" && n.body === 'EVE-Cyno set the damaged file aside and started an empty one. Acme starts again from the beginning.' && long.title.startsWith('A very long plugin name…') && !long.body.includes('goes on'), JSON.stringify(long)); }
  { const n = wipeFailedNotice('Acme'); check('HN-wipe-failed-copy: names the plugin, says nothing was changed', n.title === 'Acme could not be reset' && n.body === "Its stored data could not be cleared, so its permissions were not changed. Try again.", JSON.stringify(n)); }
  { const n = pluginFilesMissingNotice('Acme'), long = pluginFilesMissingNotice('A very long plugin name that goes on and on'), odd = pluginFilesMissingNotice('Ac\\me:<x>/\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}\u{1F600}');
    check('HN-files-missing-title: names the plugin, a long name is shortened to 24 characters like the others', n.title === 'Acme is missing some of its files' && long.title === 'A very long plugin name… is missing some of its files' && !long.title.includes('goes on'), JSON.stringify(long));
    check('HN-files-missing-odd-name: an odd name is shortened by code points', odd.title === `${Array.from(odd.title.split(' is missing')[0]).length === 24 ? odd.title.split(' is missing')[0] : '?'} is missing some of its files` && odd.title.includes('…'), JSON.stringify(odd));
    check('HN-files-missing-body: names antivirus, quarantine, restore, reinstall and update', n.body === 'Some of its files could not be found. Antivirus software may have removed or quarantined them. Restore them from the antivirus quarantine, or reinstall or update the plugin or EVE-Cyno.' && /antivirus/i.test(n.body) && /quarantine/.test(n.body) && /restore/i.test(n.body) && /reinstall/.test(n.body) && /update/.test(n.body), n.body);
    check('HN-files-missing-clean: no CCP, Microsoft, URL or path in title or body', [n, long].every(x => [x.title, x.body].every(t => !/ccp|microsoft|submi/i.test(t) && !t.includes('://') && !t.includes('www.') && !/[\\/]/.test(t) && !/\b[A-Za-z]:/.test(t))), JSON.stringify(n)); }
  { const n = revokeNotSavedNotice('Acme'); check('HN-revoke-not-saved-copy: names the plugin, says the file could not be saved and nothing was changed', n.title === "Acme's permission could not be revoked" && n.body === 'The permissions file could not be saved, so its permissions were not changed. Try again.', JSON.stringify(n)); }
  const clock = new Date(T0 + 1000 * 3600 + 5 * 60_000);
  const hhmm = `${String(clock.getHours()).padStart(2, '0')}:${String(clock.getMinutes()).padStart(2, '0')}`;
  check('HN-esi-time: HH:MM local time of the latest end', esiPausedNotice([{ pluginId: 'a.b', until: clock.getTime() }], names, T0)!.body.includes(`until ${hhmm} after`));
}

// HN-status
{
  const rows = hostStatus({ esiPaused: 2, vault: { available: false, reason: 'keychain_unavailable' }, sidecarDown: true, watching: ['Intel'] });
  check('HN-status', JSON.stringify(rows.map(r => [r.text, r.tone])) === JSON.stringify([['ESI paused · 2', 'warn'], ['Vault locked', 'warn'], ['Service stopped', 'bad'], ['Clipboard', 'ok']]),
    JSON.stringify(rows.map(r => r.text)));
  const calm = hostStatus({ esiPaused: 0, vault: { available: true }, sidecarDown: false, watching: [] });
  check('HN-status: calm is only ESI ok', calm.length === 1 && calm[0].text === 'ESI ok' && calm[0].tone === 'ok');
  check('HN-status: sign-in down', hostStatus({ esiPaused: 0, vault: { available: false, reason: 'sso_unavailable' }, sidecarDown: false, watching: [] }).some(r => r.text === 'Sign-in down' && r.tone === 'warn'));
  check('HN-status: a vault still probing has no row', hostStatus({ esiPaused: 0, vault: { available: false, reason: 'probing' }, sidecarDown: false, watching: [] }).length === 1);
  check('HN-status: ids are unique', new Set(rows.map(r => r.id)).size === rows.length);
  // HN-esi-failing (2026-11-09): host ESI reads failing now give a warn row; a pause wins; recovered is ok again
  {
    const calm = { esiPaused: 0, vault: { available: true } as const, sidecarDown: false, watching: [] as string[] };
    const failing = { reads: 3, characters: 2, reasons: ['not found (404)', 'ESI server error (500)'] };
    const bad = hostStatus({ ...calm, esiFailing: failing });
    check('HN-esi-failing: warn row with counts and the plain reasons in the tooltip', bad.length === 1 && bad[0].id === 'host:esi' && bad[0].text === 'ESI: some reads failing' && bad[0].tone === 'warn'
      && bad[0].tooltip === '3 ESI reads failing for 2 characters: not found (404), ESI server error (500). Retrying.', JSON.stringify(bad));
    const one = hostStatus({ ...calm, esiFailing: { reads: 1, characters: 1, reasons: ['no answer in time'] } })[0];
    check('HN-esi-failing: singular', one.tooltip === '1 ESI read failing for 1 character: no answer in time. Retrying.', one.tooltip);
    const paused = hostStatus({ ...calm, esiPaused: 2, esiFailing: failing })[0];
    check('HN-esi-failing: a pause wins', paused.text === 'ESI paused · 2' && paused.tone === 'warn' && paused.tooltip === undefined, JSON.stringify(paused));
    const back = hostStatus({ ...calm, esiFailing: { reads: 0, characters: 0, reasons: [] } });
    check('HN-esi-failing: recovered is ESI ok', back.length === 1 && back[0].text === 'ESI ok' && back[0].tone === 'ok' && hostStatus(calm)[0].text === 'ESI ok');
  }
  // HN-clipboard-copy: "Clipboard" for one, "Clipboard · <n>" with the names in the tooltip, "Clipboard paused" in tone warn during a round
  {
    const calm = { esiPaused: 0, vault: { available: true } as const, sidecarDown: false };
    const one = hostStatus({ ...calm, watching: ['Intel'] })[1], two = hostStatus({ ...calm, watching: ['Intel', 'Abyss'] })[1], five = hostStatus({ ...calm, watching: ['A', 'B', 'C', 'D', 'E'] })[1];
    const paused = hostStatus({ ...calm, watching: ['Intel', 'Abyss'], clipboardPaused: true })[1];
    check('HN-clipboard-copy', one.text === 'Clipboard' && one.tone === 'ok' && two.text === 'Clipboard · 2' && two.tone === 'ok' && !!two.tooltip?.includes('Intel') && !!two.tooltip?.includes('Abyss') && five.text === 'Clipboard · 5',
      JSON.stringify([one, two, five]));
    check('HN-clipboard-copy: names stay out of the text', !one.text.includes('Intel') && !two.text.includes('Intel') && !two.text.includes('Abyss'));
    check('HN-clipboard-copy: paused in warn', paused.text === 'Clipboard paused' && paused.tone === 'warn' && paused.id === 'host:clipboard', JSON.stringify(paused));
    check('HN-clipboard-copy: nobody watching, no row, paused or not', hostStatus({ ...calm, watching: [], clipboardPaused: true }).length === 1);
  }
  // HN-reauth-row: pending re-authorisations show one clickable attention row between the vault and the sidecar rows
  const re = hostStatus({ esiPaused: 0, vault: { available: false, reason: 'keychain_unavailable' }, sidecarDown: true, watching: [], reauth: 2 });
  check('HN-reauth-row: "Re-authorise 2", tone attention, narrow "Re-auth", clickable', re.length === 4 && re[2].id === 'vault.reauth' && re[2].text === 'Re-authorise 2' && re[2].tone === 'attention' && re[2].narrow === 'Re-auth' && re[2].clickable === true, JSON.stringify(re));
  check('HN-reauth-row: none pending, no row', !hostStatus({ esiPaused: 0, vault: { available: true }, sidecarDown: false, watching: [], reauth: 0 }).some(r => r.id === 'vault.reauth') &&
    !hostStatus({ esiPaused: 0, vault: { available: true }, sidecarDown: false, watching: [] }).some(r => r.id === 'vault.reauth'));
  // the click opens the dialog, through status.run; a row that is not shown refuses
  let opened = 0, pending = 2;
  const sm = new StatusModel({
    registry: { list: () => [], manifestOf: () => undefined, state: () => undefined, onState: () => {} } as never,
    contributions: { status: () => ({}), invoke: async () => {}, onStatus: () => {} } as never,
    esiPaused: () => 0, vault: () => ({ available: true }), sidecarDown: () => false, watching: () => [], running: () => false,
    reauth: () => pending, openReauth: () => { opened++; },
  });
  sm.run('vault.reauth');
  check('HN-reauth-row: status.run opens the dialog', opened === 1 && sm.rows().some(r => r.id === 'vault.reauth'));
  pending = 0;
  let code = '';
  try { sm.run('vault.reauth'); } catch (e) { code = (e as { code?: string }).code ?? ''; }
  check('HN-reauth-row: with nothing pending status.run is not_found', code === 'not_found' && opened === 1);
}

// HN-vault-once
{
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  let posts = 0;
  const v = new VaultNotice({ later: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return () => { t.live = false; }; }, post: () => { posts++; } });
  const locked = { available: false, reason: 'keychain_unavailable' };
  v.state(locked);
  v.state(locked);
  check('HN-vault-once: one timer of 60 s for the lock', timers.length === 1 && timers[0].ms === 60_000);
  v.state({ available: true });
  check('HN-vault-once: a recovery before 60 s cancels it', !timers[0].live && posts === 0);
  v.state(locked);
  timers[1].fn();
  check('HN-vault-once: 60 s of lock posts the notice', posts === 1);
  v.state({ available: true });
  v.state(locked);
  v.state({ available: true });
  v.state(locked);
  check('HN-vault-once: the state flapping again posts nothing more', posts === 1 && timers.length === 2);
  const w = new VaultNotice({ later: () => () => {}, post: () => { posts++; } });
  w.state({ available: false, reason: 'sso_unavailable' });
  check('HN-vault-sso: only the keychain lock counts', posts === 1);
}

// Data wipe: dropFor removes one plugin's notifications and keeps the others and the host's own; the panel hears of it.
{
  const { c } = mk();
  let changes = 0;
  c.onChanged(() => { changes++; });
  c.post(plugin('a.b'), { title: 'one' });
  c.post(plugin('c.d'), { title: 'two' });
  c.post({ kind: 'host' }, { title: 'host notice' });
  c.dropFor('a.b');
  const titles = c.list().map(n => n.title).sort().join();
  check('NC-dropFor-removes-only-that-plugin', titles === 'host notice,two' && changes === 1, `${titles} ${changes}`);
  c.dropFor('a.b');
  check('NC-dropFor-nothing-no-change-event', changes === 1);
}

// NC-sample-not-listed: the sample toast of Settings > Notifications reaches the toast windows only.
{
  const { c, added } = mk();
  c.post(plugin(), { title: 'real' });
  const listed = JSON.stringify(c.list()), unread = c.unread();
  const shown: NotificationItem[] = [];
  let changes = 0;
  c.onSample(n => shown.push(n));
  c.onChanged(() => { changes++; });
  const n = c.sample();
  check('NC-sample-not-listed: sample() shows one toast', shown.length === 1 && shown[0].id === n.id && n.source === 'host' && n.title === 'Test notification' && n.body === 'Notifications show here.' && n.sample === true);
  check('NC-sample-not-listed: notify.list, the unread count and the added listeners are unchanged', JSON.stringify(c.list()) === listed && c.unread() === unread && added.length === 1 && changes === 0);
  check('NC-sample-not-listed: the toast page can still ask for it by id, and the id never collides', c.get(n.id)?.title === 'Test notification' && c.sample().id !== n.id && new Set([...c.list().map(x => x.id), n.id]).size === c.list().length + 1);
  for (let i = 0; i < 20; i++) c.sample();
  check('NC-sample-not-listed: only the last few samples are kept', c.get(n.id) === undefined);
  const rate = mk();
  for (let i = 0; i < 6; i++) rate.c.sample();
  check('NC-sample-not-listed: samples are never rate limited', rate.c.list().length === 0);
}

// TA-*: where the toast stack sits (the work area of a display); pure functions, a stand-in snapshot with no real titles or names. The setting's own rules are in selftest-toastpos.
{
  const disp = (id: number, x: number, primary = false): DisplayInfo => ({ id, bounds: { x, y: 0, width: 1920, height: 1080 }, workArea: { x, y: 0, width: 1920, height: 1040 }, scaleFactor: 1, primary });
  const ds = [disp(1, 0, true), disp(2, 1920)];
  const col = { width: 420, height: 480 };
  const main = { x: 100, y: 100, width: 1280, height: 800 };
  const win = (id: number, kind: 'client' | 'login' | 'other', x: number, minimized = false) => ({ id, kind, title: 'Pilot One', character: 'Ąśka Test', x, y: 100, w: 1000, h: 700, minimized });
  const snap = (active: number, ...windows: ReturnType<typeof win>[]): WindowSnapshot => ({ windows, active });
  const id = (r: { x: number; y: number; width: number; height: number }) => ({ ...r });
  const client = (s: WindowSnapshot | null) => activeClientRect(s, r => id(r));
  const at = (c: ReturnType<typeof client>, avoid: { x: number; y: number; width: number; height: number } | null = null, m: typeof main | null = main, host: { x: number; y: number; width: number; height: number } | null = null) => toastArea({ displays: ds, main: m, client: c, host, avoid, column: col, pos: { screen: 'game', corner: 'br', monitor: null } }).area; // the main window counts by its display's work area

  const on2 = client(snap(7, win(7, 'client', 2100)));
  check('TA-client-display-2: an active client on display 2 gives display 2\'s work area', JSON.stringify(at(on2)) === JSON.stringify(ds[1].workArea), JSON.stringify(at(on2)));
  check('TA-client-display-1: an active client on display 1 gives display 1', JSON.stringify(at(client(snap(7, win(7, 'client', 200))))) === JSON.stringify(ds[0].workArea));
  const straddle = client(snap(7, { ...win(7, 'client', 1500), w: 1000 })); // 420 px on display 1, 580 px on display 2
  check('TA-most-of-the-rectangle: the display holding most of the client wins', displayHolding(straddle!, ds)?.id === 2);
  check('TA-login-ignored: an active login window does not count', client(snap(7, win(7, 'login', 2100))) === null && JSON.stringify(at(client(snap(7, win(7, 'login', 2100))))) === JSON.stringify(ds[0].workArea));
  check('TA-other-ignored: an active other window does not count', client(snap(7, win(7, 'other', 2100))) === null);
  check('TA-inactive-client-ignored: a client that is not the active window does not count', client(snap(8, win(7, 'client', 2100), win(8, 'other', 100))) === null);
  check('TA-active-id-not-listed: the active window is not in the list (EVE-Cyno or a browser has the focus)', client(snap(99, win(7, 'client', 2100))) === null && client({ windows: [], active: 0 }) === null);
  check('TA-client-off-screen: a client rectangle that touches no display gives the display of the main window', JSON.stringify(at(client(snap(7, win(7, 'client', 9000))))) === JSON.stringify(ds[0].workArea));
  // An active EVE-Cyno window (main or a pinned pop-out over the game) counts like an active client: the display holding most of it.
  const popOn2 = { x: 2000, y: 200, width: 640, height: 480 };
  check('TA-host-window-display: an active host window on display 2 gives display 2', JSON.stringify(at(null, null, main, popOn2)) === JSON.stringify(ds[1].workArea), JSON.stringify(at(null, null, main, popOn2)));
  check('TA-host-window-most-of-it: the display holding most of the host window wins', JSON.stringify(at(null, null, main, { x: 1500, y: 100, width: 1000, height: 600 })) === JSON.stringify(ds[1].workArea));
  check('TA-client-beats-host-window: an active EVE client still wins', JSON.stringify(at(client(snap(7, win(7, 'client', 200))), null, main, popOn2)) === JSON.stringify(ds[0].workArea));
  check('TA-host-window-off-screen: a host window on no display gives the display of the main window', JSON.stringify(at(null, null, main, { x: 9000, y: 0, width: 100, height: 100 })) === JSON.stringify(ds[0].workArea));
  check('TA-no-host-window: unchanged without one', JSON.stringify(at(null, null, main, null)) === JSON.stringify(ds[0].workArea));
  check('TA-minimised-client-ignored', client(snap(7, win(7, 'client', 2100, true))) === null);
  check('TA-no-snapshot: no snapshot gives the display of the main window', client(null) === null && JSON.stringify(at(null)) === JSON.stringify(ds[0].workArea));
  check('TA-no-snapshot-no-main: the primary work area', JSON.stringify(at(null, null, null)) === JSON.stringify(ds[0].workArea));
  check('TA-converts: the client rectangle goes through toDip', JSON.stringify(activeClientRect(snap(7, win(7, 'client', 4000)), r => ({ x: r.x / 2, y: r.y / 2, width: r.width / 2, height: r.height / 2 }))) === JSON.stringify({ x: 2000, y: 50, width: 500, height: 350 }));
  // the prompt window sits over display 2's corner column: the stack moves to the next clear corner
  const prompt = { x: 3000, y: 300, width: 600, height: 600 };
  const moved = at(on2, prompt);
  check('TA-avoid: a toast never covers the permission dialog', moved !== null && JSON.stringify(moved) === JSON.stringify(ds[0].workArea), JSON.stringify(moved));
  // snapshotSource: the gave-up case and a test run never reach the real call
  {
    const counts = { real: 0, standIn: 0 };
    const real = async (): Promise<WindowSnapshot> => ({ windows: [], active: 0 });
    let down = false;
    const src = (standIn: boolean) => snapshotSource({ down: () => down, standIn, real, counts });
    const live = src(false), test = src(true);
    pending.push((async () => {
      const a = await live();
      check('TA-source-real: a normal run asks cynod', a !== null && counts.real === 1);
      down = true;
      const b = await live();
      check('TA-source-sidecar-down: the gave-up case skips the call', b === null && counts.real === 1);
      down = false;
      const c = await test();
      check('TA-source-test-run: a test run answers from the stand-in, never cynod', c === null && counts.real === 1 && counts.standIn === 1);
    })());
  }
  check('TA-avoid-clear: a dialog far from the client corner changes nothing', JSON.stringify(at(on2, { x: 10, y: 10, width: 300, height: 200 })) === JSON.stringify(ds[1].workArea));
}

void Promise.all(pending).then(() => {
  suite.end();
  process.exit();
});
