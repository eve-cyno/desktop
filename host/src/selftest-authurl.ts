// Node-only self-test of the SSO authorize URL check and the sidecar environment: node dist/selftest-authurl.js
import fs from 'node:fs';
import path from 'node:path';
import { checkAuthorizeUrl, CLIENT_ID, CALLBACK_PORT, openAuthorizeUrl, parseCallbackPort } from './authurl';
import { sidecarEnv } from './sidecarenv';
import { selftest } from './selfcheck';

const suite = selftest('authurl');
const check = (label: string, ok: boolean, detail = '') => { suite.count(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${detail ? ': ' + detail : ''}`); };
const refused = (u: string, id: string, opts?: { testBuild?: boolean; callbackPort?: number }): boolean => {
  try { checkAuthorizeUrl(u, id, opts); return false; } catch (e) { return (e as { code?: string }).code === 'internal'; }
};
const accepted = (u: string, id: string, opts?: { testBuild?: boolean; callbackPort?: number }): boolean => {
  try { checkAuthorizeUrl(u, id, opts); return true; } catch { return false; }
};

const build = (over: Record<string, string> = {}, base = 'https://login.eveonline.com/v2/oauth/authorize') => {
  const q = new URLSearchParams({ response_type: 'code', client_id: 'cid', redirect_uri: 'http://localhost:47811/callback', code_challenge_method: 'S256', code_challenge: 'x', state: 's', ...over });
  return `${base}?${q}`;
};

check('AU-ok', accepted(build(), 'cid'));
check('AU-host', refused(build({}, 'https://evil.example/v2/oauth/authorize/'), 'cid') && refused(build({}, 'https://login.eveonline.com.evil.example/a'), 'cid'));
check('AU-redirect', refused(build({ redirect_uri: 'http://localhost:1234/callback' }), 'cid') && refused(build({ redirect_uri: 'http://evil.example/callback' }), 'cid'));
check('AU-client', refused(build({ client_id: 'other' }), 'cid'));
check('AU-http', refused(build({}, 'http://login.eveonline.com/v2/oauth/authorize/'), 'cid'));
check('AU-method', refused(build({ code_challenge_method: 'plain' }), 'cid'));
check('AU-response-type', refused(build({ response_type: 'token' }), 'cid'));
check('AU-backslash', refused('https://login.eveonline.com\\@evil.example/v2/oauth/authorize/?' + build().split('?')[1], 'cid'));
check('AU-noncanonical', refused(build({}, 'https://LOGIN.eveonline.com/v2/oauth/authorize'), 'cid') && refused(build({}, 'https://login.eveonline.com:443/v2/oauth/authorize'), 'cid'));
check('AU-path', refused(build({}, 'https://login.eveonline.com/v2/../../account/logoff'), 'cid') && refused(build({}, 'https://login.eveonline.com/other'), 'cid'));
check('AU-garbage', refused('not a url', 'cid'));
check('AU-duplicate-param', refused(build() + '&client_id=other', 'cid'));
check('AU-port-product', refused(build({ redirect_uri: 'http://localhost:5000/callback' }), 'cid', { callbackPort: 5000 }));
check('AU-port-test', accepted(build({ redirect_uri: 'http://localhost:5000/callback' }), 'cid', { testBuild: true, callbackPort: 5000 }));

// The host constant mirrors cynod's; the Go file is the source.
const goFile = path.resolve(__dirname, '../../cynod/internal/config/config.go');
const m = /ClientID\s*=\s*"([0-9a-f]+)"/.exec(fs.readFileSync(goFile, 'utf8'));
check('AU-client-id-mirror', m !== null && m[1] === CLIENT_ID);

check('AU-port-parse', parseCallbackPort(undefined) === 47811 && parseCallbackPort('') === 47811 && parseCallbackPort('5000') === 5000 && parseCallbackPort('5000x') === 47811 &&
  parseCallbackPort('0') === 47811 && parseCallbackPort('65536') === 47811 && parseCallbackPort('65535') === 65535 && parseCallbackPort('-1') === 47811 && parseCallbackPort('1e3') === 47811 && parseCallbackPort(' 80') === 47811);
const gp = /CallbackPort\s*=\s*(\d+)/.exec(fs.readFileSync(path.resolve(__dirname, '../../cynod/internal/config/config.go'), 'utf8'));
check('AU-port-mirror', gp !== null && Number(gp[1]) === CALLBACK_PORT);

// openAuthorizeUrl: checks, then opens the canonical href only.
const auOpen = (async () => {
  const opened: string[] = [];
  const open = async (u: string) => { opened.push(u); };
  await openAuthorizeUrl(build(), { clientId: 'cid', port: 47811, open });
  const rej = await openAuthorizeUrl('https://login.eveonline.com\\@evil.example/v2/oauth/authorize?' + build().split('?')[1], { clientId: 'cid', port: 47811, open }).then(() => false, (e: { code?: string }) => e.code === 'internal');
  check('AU-open', opened.length === 1 && opened[0] === new URL(build()).href && rej);
})();

// Environment.
const e1 = sidecarEnv('linux', { SECRET_X: '1', PATH: '/bin', HOME: '/h', DBUS_SESSION_BUS_ADDRESS: 'unix:x', LC_ALL: 'C', XDG_RUNTIME_DIR: '/r', CYNOD_DATA_DIR: '/evil', EVECYNO_CLIENT_ID: 'c', EVE_LOGS_DIR: '/l', APPDATA: 'no', XAUTHORITY: '/xa', HTTPS_PROXY: 'p', https_proxy: 'p2', NO_PROXY: 'n', SSL_CERT_FILE: '/c', SSL_CERT_DIR: '/cd', OneDrive: 'no' }, { CYNOD_DATA_DIR: '/d' }, true);
check('C-env-explicit', e1.PATH === '/bin' && e1.HOME === '/h' && e1.DBUS_SESSION_BUS_ADDRESS === 'unix:x' && e1.LC_ALL === 'C' && e1.XDG_RUNTIME_DIR === '/r' &&
  e1.CYNOD_DATA_DIR === '/d' && e1.EVE_LOGS_DIR === '/l' && e1.EVECYNO_CLIENT_ID === 'c' && e1.XAUTHORITY === '/xa' && e1.HTTPS_PROXY === 'p' && e1.https_proxy === 'p2' && e1.NO_PROXY === 'n' && e1.SSL_CERT_FILE === '/c' && e1.SSL_CERT_DIR === '/cd' && !('OneDrive' in e1) && !('SECRET_X' in e1) && !('APPDATA' in e1), JSON.stringify(Object.keys(e1)));
const e2 = sidecarEnv('win32', { APPDATA: 'a', SystemRoot: 'C:\\Windows', SYSTEMROOT: undefined, HOME: 'h', Path: 'p', TEMP: 't', SECRET_X: '1', OneDrive: 'o', OneDriveConsumer: 'oc', HTTP_PROXY: 'hp', SSL_CERT_FILE: 'cf', XAUTHORITY: 'no', EVECYNO_CLIENT_ID: 'c' }, {}, true);
check('C-env-windows', e2.APPDATA === 'a' && e2.SystemRoot === 'C:\\Windows' && !('HOME' in e2) && e2.OneDrive === 'o' && e2.OneDriveConsumer === 'oc' && e2.HTTP_PROXY === 'hp' && e2.SSL_CERT_FILE === 'cf' && !('XAUTHORITY' in e2) && !('SECRET_X' in e2) && Object.values(e2).includes('p'), JSON.stringify(Object.keys(e2)));

const e3 = sidecarEnv('linux', { PATH: '/bin', EVECYNO_CLIENT_ID: 'c', EVECYNO_CALLBACK_PORT: '1' }, {}, false);
const T3 = { EVECYNO_TEST_SSO_METADATA_URL: 'http://127.0.0.1:1/sso', EVECYNO_TEST_ESI_BASE_URL: 'http://127.0.0.1:2/esi', EVECYNO_TEST_SECRETS_FILE: '/tmp/s.json' };
check('SE-test-only-vars: a product sidecarEnv drops the three testhooks variables and a test one keeps them',
  ['EVECYNO_TEST_SSO_METADATA_URL', 'EVECYNO_TEST_ESI_BASE_URL', 'EVECYNO_TEST_SECRETS_FILE'].every(k => !(k in sidecarEnv('linux', { PATH: '/bin', ...T3 }, {}, false)) && !(k in sidecarEnv('win32', { PATH: 'p', ...T3 }, {}, false))
    && sidecarEnv('linux', { PATH: '/bin', ...T3 }, {}, true)[k] === T3[k as keyof typeof T3] && sidecarEnv('win32', { PATH: 'p', ...T3 }, {}, true)[k] === T3[k as keyof typeof T3]));
check('SE-esi-cache-mb: CYNOD_ESI_CACHE_MB passes through in product and test builds, on both platforms',
  [true, false].every(tb => sidecarEnv('linux', { PATH: '/bin', CYNOD_ESI_CACHE_MB: '512' }, {}, tb).CYNOD_ESI_CACHE_MB === '512' && sidecarEnv('win32', { PATH: 'p', CYNOD_ESI_CACHE_MB: '512' }, {}, tb).CYNOD_ESI_CACHE_MB === '512'));
check('C-env-product-no-evecyno', e3.PATH === '/bin' && !('EVECYNO_CLIENT_ID' in e3) && !('EVECYNO_CALLBACK_PORT' in e3));

void auOpen.then(() => { suite.end(); process.exit(); });
