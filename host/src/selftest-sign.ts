// Node-only self-test of the signing path: node dist/selftest-sign.js
// 1. .github/workflows/sign.yml, read as text in its fixed layout (parsed here line by line; a line the parser does not place fails):
//    manual only, a read-only token, one run at a time, every action pinned by commit SHA, no xtrace, no expression inside a shell step,
//    one purpose (release: the plugin index is signed only in eve-cyno/plugins, and no index purpose, step or secret is left here), the
//    release secrets only in the env of the release signing step and only ever written to the key file or piped to minisign, the key
//    file shredded in an always() step, the signature verified against host/src/keys/<purpose>.pub before the upload, and only the
//    .minisig uploaded, for 1 day.
// 2. The workflow's shell steps run here under bash, as Actions runs them: the input check against good and bad comments and payloads,
//    and (with minisign installed) the signing, shredding and verifying steps with a throwaway encrypted key made in a temp dir.
// 3. scripts/release-sign.sh against a fail-closed stub gh: the happy paths write a verified .minisig; a failed run, a missing artifact,
//    a signature by another key and a payload over the limit each fail with a clear message and write nothing; purpose index is
//    refused before anything leaves.
// Nothing reaches the network or GitHub, and no real key is used: only throwaway keys and the committed TEST keys.
import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { blake2b512 } from './blake2b';
import { parsePublicKey, verifyMinisign } from './minisign';
import { RELEASE_URL_PREFIX, parseReleaseManifest } from './updater/manifest';
import { MARKET_URL_PREFIX, parseIndexHead } from './market/indexformat';
import { selftest } from './selfcheck';

const suite = selftest('sign');
const check = (label: string, ok: boolean, extra = '') => {
  suite.count(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra ? ': ' + extra.replace(/\r?\n/g, ' | ').slice(0, 700) : ''}`);
};
const WIN = process.platform === 'win32';
const ROOT = path.resolve(__dirname, '..', '..');
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'sign.yml');
const SCRIPT = path.join(ROOT, 'scripts', 'release-sign.sh');
const TEST_KEYS = path.join(ROOT, 'host', 'test', 'keys');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'evecyno-sign-'));
const mk = (...p: string[]) => { const d = path.join(TMP, ...p); fs.mkdirSync(d, { recursive: true }); return d; };

// ---- the workflow, parsed -------------------------------------------------------------------------------------------------------------
type Step = { name: string; keys: Map<string, string>; env: Map<string, string>; with: Map<string, string>; run: string | null };
type Workflow = { top: Map<string, { value: string; body: string[] }>; job: Map<string, string>; jobIds: string[]; steps: Step[]; unplaced: string[] };
function parseWorkflow(text: string): Workflow {
  const lines = text.split('\n').map(l => (/^\s*#/.test(l) ? '' : l)); // whole-line comments only (the `uses:` lines keep their version)
  const top = new Map<string, { value: string; body: string[] }>();
  let cur: { value: string; body: string[] } | null = null;
  for (const l of lines) {
    const m = /^([A-Za-z][\w-]*):(?: (.*))?$/.exec(l);
    if (m) { cur = { value: m[2] ?? '', body: [] }; top.set(m[1], cur); continue; }
    if (l.trim() && cur) cur.body.push(l);
  }
  const job = new Map<string, string>(), jobIds: string[] = [], steps: Step[] = [], unplaced: string[] = [];
  let st: Step | null = null, sub: 'env' | 'with' | 'run' | null = null;
  for (const l of top.get('jobs')?.body ?? []) {
    let m: RegExpExecArray | null;
    if ((m = /^ {2}([\w-]+):$/.exec(l))) { jobIds.push(m[1]); st = null; sub = null; continue; }
    if ((m = /^ {4}([\w-]+):(?: (.*))?$/.exec(l))) { job.set(m[1], m[2] ?? ''); st = null; sub = null; continue; }
    if ((m = /^ {6}- name: (.+)$/.exec(l))) { st = { name: m[1], keys: new Map(), env: new Map(), with: new Map(), run: null }; steps.push(st); sub = null; continue; }
    if (st && (m = /^ {8}([\w-]+):(?: (.*))?$/.exec(l))) {
      const k = m[1], v = m[2] ?? '';
      st.keys.set(k, v);
      sub = k === 'env' || k === 'with' ? k : k === 'run' && v === '|' ? 'run' : null;
      if (k === 'run') st.run = v === '|' ? '' : v;
      continue;
    }
    if (st && sub === 'run' && l.startsWith(' '.repeat(10))) { st.run += l.slice(10) + '\n'; continue; }
    if (st && (sub === 'env' || sub === 'with') && (m = /^ {10}([\w-]+): (.*)$/.exec(l))) { st[sub].set(m[1], m[2]); continue; }
    unplaced.push(l);
  }
  return { top, job, jobIds, steps, unplaced };
}

function staticChecks(text: string, w: Workflow): void {
  const code = text.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
  const step = (name: string) => w.steps.find(s => s.name === name);
  const at = (name: string) => w.steps.findIndex(s => s.name === name);
  const names = w.steps.map(s => s.name);
  check('SW-layout', w.unplaced.length === 0 && J([...w.top.keys()]) === J(['name', 'run-name', 'on', 'permissions', 'concurrency', 'jobs'])
    && w.top.get('name')?.value === 'sign' && w.top.get('run-name')?.value === 'sign ${{ inputs.purpose }} ${{ inputs.request }}'
    && J(names) === J(['Check the ref and the signer', 'Check the inputs', 'Check out the pinned public keys', 'Install minisign (Ubuntu\'s package)',
      'Check that minisign is Ubuntu\'s', 'Sign with the release key', 'Shred the secret key file', 'Verify against the pinned public key',
      'Upload the signature (kept 1 day)'])
    && w.steps.every(s => [...s.keys.keys()].every(k => ['name', 'if', 'uses', 'with', 'env', 'run'].includes(k))), `${J(w.unplaced)} ${J(names)}`);
  // Manual only: workflow_dispatch is the one trigger, with the four inputs; no other event anywhere in the file.
  const on = w.top.get('on')!;
  const triggers = on.body.filter(l => /^ {2}\S/.test(l)).map(l => l.trim());
  const inputs = on.body.filter(l => /^ {6}[\w-]+:$/.test(l)).map(l => l.trim().slice(0, -1));
  check('SW-dispatch-only', on.value === '' && J(triggers) === J(['workflow_dispatch:']) && J(inputs) === J(['purpose', 'payload', 'comment', 'request'])
    && !/\b(push|pull_request|pull_request_target|schedule|workflow_run|workflow_call|repository_dispatch|issue_comment|release|merge_group)\s*:/.test(code), J(triggers));
  // One purpose, release: the plugin index is signed only in eve-cyno/plugins (its environment index, behind a reviewer), so no index
  // purpose, step, pattern or secret is left in this file (re-created index secrets here would otherwise sign any head sent to it).
  const purposeAt = on.body.indexOf('      purpose:');
  const purposeEnd = on.body.findIndex((l, i) => i > purposeAt && /^ {6}[\w-]+:$/.test(l));
  const purposeBody = purposeAt < 0 ? [] : on.body.slice(purposeAt + 1, purposeEnd < 0 ? undefined : purposeEnd).map(l => l.trim());
  const options = purposeBody.slice(purposeBody.indexOf('options:') + 1).filter(l => l.startsWith('- '));
  check('SW-purpose-release-only', purposeAt >= 0 && purposeBody.includes('type: choice') && purposeBody.includes('required: true') && J(options) === J(['- release'])
    && purposeBody[purposeBody.length - 1] === '- release' && !/index/i.test(code), `${J(purposeBody)} ${code.split('\n').filter(l => /index/i.test(l)).join(' / ')}`);
  // A read-only token, declared once at the top: no job widens it, nothing writes, no secret is inherited.
  check('SW-permissions-read-only', w.top.get('permissions')?.value === '' && J(w.top.get('permissions')!.body) === J(['  contents: read'])
    && (code.match(/^\s*permissions:/gm) ?? []).length === 1 && !/:\s*write\b|write-all|secrets:\s*inherit/.test(code));
  check('SW-one-run-at-a-time', J(w.top.get('concurrency')?.body) === J(['  group: sign', '  cancel-in-progress: false']));
  check('SW-runner', J(w.jobIds) === J(['sign']) && J([...w.job.keys()]) === J(['runs-on', 'timeout-minutes', 'steps']) && w.job.get('runs-on') === 'ubuntu-24.04'
    && /^[1-9]\d?$/.test(w.job.get('timeout-minutes') ?? '') && (code.match(/runs-on:/g) ?? []).length === 1, J([...w.job]));
  // Every action by its full commit SHA, the version in a comment; only checkout (without a persisted token) and upload-artifact.
  const uses = w.steps.filter(s => s.keys.has('uses')).map(s => s.keys.get('uses')!);
  check('SW-actions-pinned', uses.length === 2 && uses.every(u => /^actions\/(checkout|upload-artifact)@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(u))
    && (code.match(/uses:/g) ?? []).length === 2 && /^actions\/checkout@/.test(uses[0]) && /^actions\/upload-artifact@/.test(uses[1])
    && step('Check out the pinned public keys')?.with.get('persist-credentials') === 'false', J(uses));
  // No xtrace or verbose mode anywhere, no shell, default or step option that could add it, no step allowed to fail.
  check('SW-no-xtrace', !/set\s+-[a-z]*[xv]|set\s+-o\s+(xtrace|verbose)|bash\s+-[a-z]*x|BASH_XTRACEFD|SHELLOPTS|^\s*(shell|defaults|continue-on-error):/m.test(code));
  // Inputs and secrets reach a shell step only through its env: no ${{ }} inside any run block (script injection), no env dump.
  const runs = w.steps.map(s => s.run ?? '');
  check('SW-no-expression-in-run', w.steps.every(s => s.run !== null || s.keys.has('uses')) && runs.every(r => !r.includes('${{'))
    && runs.every(r => !/printenv|\benv\b|\/proc\/|declare -p|export -p|compgen|::add-mask::/.test(r)), runs.filter(r => r.includes('${{')).join(' / '));
  // The secrets: exactly the release pair, in the env of the release signing step, which runs only for that purpose.
  const secretRefs = code.match(/(?<![\w-])secrets\.\w+/g) ?? []; // any use of the secrets context (a file name such as ...-secrets.sh is none)
  const signStep = (p: 'release') => step(`Sign with the ${p} key`);
  const pairOk = (p: 'release') => {
    const s = signStep(p), P = p.toUpperCase();
    return !!s && s.keys.get('if') === `inputs.purpose == '${p}'` && J([...s.env.keys()]) === J(['KEY', 'PASSWORD', 'COMMENT'])
      && s.env.get('KEY') === `\${{ secrets.MINISIGN_${P}_KEY }}` && s.env.get('PASSWORD') === `\${{ secrets.MINISIGN_${P}_PASSWORD }}` && s.env.get('COMMENT') === '${{ inputs.comment }}';
  };
  check('SW-secrets-per-purpose', J(secretRefs.sort()) === J(['secrets.MINISIGN_RELEASE_KEY', 'secrets.MINISIGN_RELEASE_PASSWORD'])
    && pairOk('release') && w.steps.filter(s => [...s.env.values()].some(v => v.includes('secrets.'))).length === 1 && !/github\.token|GITHUB_TOKEN|toJSON\(\s*secrets\s*\)/i.test(code), J(secretRefs));
  // The signing steps, line for line: no core dump, umask 077, the "set?" test, the key file written by printf (a bash builtin, so never an
  // argv) and KEY unset at once, the passphrase moved into a shell variable that is not exported and PASSWORD unset, then piped from printf
  // into minisign's stdin, then unset. minisign so inherits neither in its environment. The key file is under $RUNNER_TEMP.
  const SIGN_BODY = [
    /^set -euo pipefail$/, /^ulimit -c 0$/, /^umask 077$/, /^\[ -n "\$KEY" \] && \[ -n "\$PASSWORD" \] \|\| \{ echo "::error::[^"$]*"; exit 1; \}$/,
    /^printf '%s\\n' "\$KEY" > "\$RUNNER_TEMP\/sign\/key"$/, /^unset KEY$/, /^pass=\$PASSWORD$/, /^unset PASSWORD$/,
    /^printf '%s\\n' "\$pass" \| minisign -S -s "\$RUNNER_TEMP\/sign\/key" -m "\$RUNNER_TEMP\/sign\/payload" -x "\$RUNNER_TEMP\/sign\/payload\.minisig" -c "[^"$]*" -t "\$COMMENT" > \/dev\/null$/,
    /^unset pass$/,
  ];
  const signBodyOk = (p: 'release') => {
    const lines = (signStep(p)?.run ?? '').split('\n').filter(Boolean);
    return lines.length === SIGN_BODY.length && lines.every((l, i) => SIGN_BODY[i].test(l));
  };
  check('SW-key-file-and-stdin', signBodyOk('release')
    && runs.filter(r => /\b(KEY|PASSWORD)\b/.test(r)).length === 1, (signStep('release')?.run ?? '').split('\n').filter((l, i) => l && !SIGN_BODY[i]?.test(l)).join(' / '));
  // The first step lets only main and a login of the Actions variable RELEASE_SIGNERS through (no login in this repository).
  // No login may reach the run's log (public once the repository is): GitHub prints each step's env block, so the list is compared in
  // an expression and only its true/false is in the env; the step reads the ref and the login from the runner's GITHUB_REF and
  // GITHUB_TRIGGERING_ACTOR (no env block), and no line that prints names the login.
  const guard = step('Check the ref and the signer');
  const vars = code.match(/(?<![\w-])vars\.\w+/g) ?? [];
  const guardRun = guard?.run ?? '';
  check('SW-guard-main-and-signers', at('Check the ref and the signer') === 0 && !guard?.keys.has('if')
    && J([...(guard?.env ?? [])]) === J([['SIGNER_LISTED', SIGNER_EXPRESSION]])
    && /^\[ "\$\{GITHUB_REF:-\}" = refs\/heads\/main \] \|\| fail /m.test(guardRun) && /^\[ "\$\{SIGNER_LISTED:-\}" = true \] \|\| fail /m.test(guardRun)
    && J(vars) === J(['vars.RELEASE_SIGNERS']) && !/github\.actor\b/.test(code) && (code.match(/triggering_actor/g) ?? []).length === 1, J([...(guard?.env ?? [])]));
  // what the step prints: the text of every echo and fail (none may expand a variable that holds or names the login)
  const printing = [...guardRun.matchAll(/\b(?:echo|fail|printf) "((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
  const envValues = w.steps.flatMap(st => [...st.env.values(), ...st.with.values()]);
  check('SW-guard-no-login-in-log', printing.length >= 4 && printing.every(t => !/\$\{?\w*(ACTOR|SIGNER)/.test(t)) && !/\b(set|env|printenv|declare)\b/.test(guardRun.replace(/^set -euo pipefail$/m, ''))
    && /^echo "signer ok on \$GITHUB_REF"$/m.test(guardRun) && /fail "the triggering actor is not in RELEASE_SIGNERS /.test(guardRun)
    && envValues.every(v => v === SIGNER_EXPRESSION || !/github\.(triggering_)?actor|vars\./.test(v)), printing.join(' / '));
  // The pattern of the trusted comment: the form the app checks (RL-comment); any other purpose fails.
  const checkRun = step('Check the inputs')?.run ?? '';
  const caseLines = checkRun.split('\n').slice(checkRun.split('\n').indexOf('case "$PURPOSE" in'), checkRun.split('\n').indexOf('esac') + 1);
  check('SW-comment-patterns', J(caseLines) === J(['case "$PURPOSE" in',
    "  release) pattern='^eve-cyno-desktop release stable (0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$' ;;",
    '  *) fail "purpose must be release" ;;', 'esac'])
    && /\[\[ "\$COMMENT" =~ \$pattern \]\] \|\| fail/.test(checkRun) && at('Check the inputs') === 1, caseLines.join(' / '));
  // The shred step: always(), right after the signing step, before the verify step and the upload.
  const shred = step('Shred the secret key file');
  check('SW-shred-always', shred?.keys.get('if') === 'always()' && /shred -u "\$RUNNER_TEMP\/sign\/key"/.test(shred.run ?? '') && /\[ ! -e "\$RUNNER_TEMP\/sign\/key" \]\n$/.test(shred.run ?? '')
    && at('Shred the secret key file') === at('Sign with the release key') + 1);
  // The verify step: against host/src/keys/<purpose>.pub of the checked-out ref, the trusted comment compared, before the upload.
  const ver = step('Verify against the pinned public key');
  check('SW-verify-before-upload', !!ver && !ver.keys.has('if') && J([...ver.env]) === J([['PURPOSE', '${{ inputs.purpose }}'], ['COMMENT', '${{ inputs.comment }}']])
    && (ver.run ?? '').includes('pub="host/src/keys/$PURPOSE.pub"') && /minisign -V -Q -p "\$pub" -m "\$RUNNER_TEMP\/sign\/payload" -x "\$RUNNER_TEMP\/sign\/payload\.minisig"/.test(ver.run ?? '')
    && /\[ "\$trusted" = "\$COMMENT" \] \|\|/.test(ver.run ?? '') && at('Verify against the pinned public key') > at('Shred the secret key file')
    && at('Verify against the pinned public key') === w.steps.length - 2 && at('Check out the pinned public keys') < at('Sign with the release key'));
  // Only the signature leaves the run: one upload, the last step, the .minisig alone, kept 1 day, failing when it is not there.
  const up = w.steps[w.steps.length - 1];
  check('SW-upload-signature-only', up?.keys.has('uses') === true && /^actions\/upload-artifact@/.test(up.keys.get('uses')!) && !up.keys.has('if')
    && J([...up.with]) === J([['name', 'signature'], ['path', '${{ runner.temp }}/sign/payload.minisig'], ['if-no-files-found', 'error'], ['retention-days', '1']])
    && !/\b(curl|wget|scp|rsync|nc|gh)\b/.test(runs.join('\n')), J([...(up?.with ?? [])]));
  // minisign from Ubuntu's archive, checked right after the install and before any step that uses it.
  const origin = step('Check that minisign is Ubuntu\'s')?.run ?? '';
  check('SW-minisign-from-ubuntu', /sudo apt-get install -y -qq --no-install-recommends minisign > \/dev\/null\n/.test(step('Install minisign (Ubuntu\'s package)')?.run ?? '')
    && at('Check that minisign is Ubuntu\'s') === at('Install minisign (Ubuntu\'s package)') + 1 && at('Check that minisign is Ubuntu\'s') < at('Sign with the release key')
    && /dpkg -S \/usr\/bin\/minisign/.test(origin) && /dpkg --verify minisign/.test(origin) && /apt-cache policy minisign/.test(origin) && /minisign -v/.test(origin)
    && !/pip |npm |go install|\| *(ba)?sh/.test(runs.join('\n')));
}
const J = JSON.stringify;

// ---- the shell steps, run under bash as Actions runs them (bash --noprofile --norc -e <file>) --------------------------------------------
// The soft core-dump limit is raised to the hard one first, so a step's own `ulimit -c 0` is what keeps it at 0 (when the hard limit
// is 0 already, that part proves nothing and the static check stands alone).
type Ran = { code: number | null; out: string };
function bashStep(body: string, env: Record<string, string | undefined>, cwd: string): Ran {
  const f = path.join(TMP, `step-${crypto.randomBytes(4).toString('hex')}.sh`);
  fs.writeFileSync(f, body);
  const full: Record<string, string> = {};
  for (const [k, v] of Object.entries({ PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: mk('step-home'), ...env })) if (v !== undefined) full[k] = v;
  const r = cp.spawnSync('bash', ['-c', 'ulimit -S -c "$(ulimit -H -c)" 2>/dev/null; exec bash --noprofile --norc -e "$0"', f], { cwd, env: full, encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

// The guard step, as the runner gives it the ref and the login (GITHUB_REF, GITHUB_TRIGGERING_ACTOR) and the expression's answer for
// the variable's list (SIGNER_LISTED, computed here by the same rule: GitHub's contains() on ',<list>,' and ',<login>,', ignoring case).
// No output of it, let through or refused, names the login.
function guardRuns(w: Workflow): void {
  const body = w.steps.find(s => s.name === 'Check the ref and the signer')?.run ?? '';
  const g = (REF: string, ACTOR: string, SIGNERS: string | undefined) => {
    const r = bashStep(body, { GITHUB_REF: REF, GITHUB_TRIGGERING_ACTOR: ACTOR, SIGNER_LISTED: String(signerListed(SIGNERS, ACTOR)) }, mk('guard'));
    return { ...r, leaks: ACTOR.length > 2 && r.out.toLowerCase().includes(ACTOR.trim().toLowerCase()) };
  };
  const main = 'refs/heads/main';
  const pass = [g(main, 'signer-one', 'signer-one'), g(main, 'signer-one', 'Signer-Two,signer-one'), g(main, 'SIGNER-ONE', 'signer-one'), g(main, 'signer-two', 'signer-one,signer-two')];
  check('SW-run-guard-lets-a-signer-on-main', pass.every(r => r.code === 0 && r.out === 'signer ok on refs/heads/main\n' && !r.leaks), pass.map(r => `${r.code} ${r.out}`).join(' / '));
  const refused: [string, Ran & { leaks: boolean }, RegExp][] = [
    ['empty list', g(main, 'signer-one', ''), /::error::the triggering actor is not in RELEASE_SIGNERS /],
    ['no variable', g(main, 'signer-one', undefined), /the triggering actor is not in RELEASE_SIGNERS/],
    ['only commas', g(main, 'signer-one', ',,'), /the triggering actor is not in RELEASE_SIGNERS/],
    ['spaces in the list', g(main, 'signer-one', 'signer-two, signer-one'), /the triggering actor is not in RELEASE_SIGNERS/],
    ['another login', g(main, 'signer-three', 'signer-one,signer-two'), /the triggering actor is not in RELEASE_SIGNERS/],
    ['a longer login', g(main, 'signer-one', 'signer-onex'), /the triggering actor is not in RELEASE_SIGNERS/],
    ['a prefix', g(main, 'signer-on', 'signer-one'), /the triggering actor is not in RELEASE_SIGNERS/],
    ['a wildcard', g(main, 'signer-one', '*'), /the triggering actor is not in RELEASE_SIGNERS/],
    ['no answer', { ...bashStep(body, { GITHUB_REF: main, GITHUB_TRIGGERING_ACTOR: 'signer-one' }, mk('guard')), leaks: false }, /the triggering actor is not in RELEASE_SIGNERS/],
    ['another branch', g('refs/heads/wt/b5a', 'signer-one', 'signer-one'), /signs only on main, not on refs\/heads\/wt\/b5a/],
    ['a tag named main', g('refs/tags/main', 'signer-one', 'signer-one'), /signs only on main/],
    ['main-x', g('refs/heads/main-x', 'signer-one', 'signer-one'), /signs only on main/],
    ['no actor', g(main, '', 'signer-one'), /an account that cannot sign/],
    ['an actor with a comma', g(main, 'signer-one,x', 'signer-one,x'), /an account that cannot sign/],
    ['an actor with a space', g(main, 'signer-one ', 'signer-one'), /an account that cannot sign/],
    ['a bot', g(main, 'github-actions[bot]', 'github-actions[bot]'), /an account that cannot sign/],
  ];
  const wrong = refused.filter(([, r, re]) => !(r.code === 1 && re.test(r.out) && !r.leaks));
  check('SW-run-guard-refuses', wrong.length === 0, wrong.map(([n, r]) => `${n}: ${r.code} ${r.leaks ? '(names the login) ' : ''}${r.out}`).join(' / '));
}
// The guard's expression, and the same rule in TypeScript for the runs above (GitHub's contains() ignores case).
const SIGNER_EXPRESSION = "${{ contains(format(',{0},', vars.RELEASE_SIGNERS), format(',{0},', github.triggering_actor)) }}";
const signerListed = (signers: string | undefined, actor: string): boolean => `,${signers ?? ''},`.toLowerCase().includes(`,${actor},`.toLowerCase());

// The origin check of minisign, with stub dpkg, dpkg-query and apt-cache (and the real /usr/bin/minisign for its path and version).
function originRuns(w: Workflow): void {
  if (!fs.existsSync('/usr/bin/minisign')) { console.log('SKIP SW-run-minisign-origin: no /usr/bin/minisign here (the static check above still ran)'); return; }
  const dir = mk('origin'), mirrors = path.join(dir, 'apt-mirrors.txt');
  const body = (w.steps.find(s => s.name === 'Check that minisign is Ubuntu\'s')?.run ?? '').split('/etc/apt/apt-mirrors.txt').join(mirrors);
  const bin = mk('origin-bin');
  fs.writeFileSync(path.join(bin, 'dpkg'), '#!/usr/bin/env bash\nif [ "$1" = -S ]; then echo "${STUB_OWNER:-minisign}: $2"; elif [ "$1" = --verify ]; then printf "%s" "${STUB_VERIFY:-}"; else exit 99; fi\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'dpkg-query'), '#!/usr/bin/env bash\n[ -n "${STUB_VERSION:-}" ] || exit 1\nprintf "%s" "$STUB_VERSION"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'apt-cache'), '#!/usr/bin/env bash\n[ "$*" = "policy minisign" ] || exit 99\nprintf "%s\\n" "$STUB_POLICY"\n', { mode: 0o755 });
  const policy = (src: string, ver = '0.11-1build2') => ['minisign:', `  Installed: ${ver}`, `  Candidate: ${ver}`, '  Version table:', ` *** ${ver} 500`, `        500 ${src} noble/universe amd64 Packages`, '        100 /var/lib/dpkg/status', '     0.10-1 500', '        500 http://ppa.launchpadcontent.net/someone/ppa/ubuntu noble/main amd64 Packages'].join('\n');
  const run = (env: Record<string, string>, list = 'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\nhttps://security.ubuntu.com/ubuntu/\tpriority:3\n') => {
    fs.writeFileSync(mirrors, list);
    return bashStep(body, { PATH: `${bin}:/usr/bin:/bin`, STUB_VERSION: '0.11-1build2', STUB_POLICY: policy('http://azure.archive.ubuntu.com/ubuntu'), ...env }, dir);
  };
  const ok = [run({}), run({ STUB_POLICY: policy(`mirror+file:${mirrors}`) }), run({ STUB_POLICY: policy('https://security.ubuntu.com/ubuntu') })];
  check('SW-run-minisign-origin-accepts', ok.every(r => r.code === 0 && /^minisign 0\.11-1build2 \(minisign [0-9.]+\) from the Ubuntu archive: /m.test(r.out)), ok.map(r => `${r.code} ${r.out}`).join(' / '));
  const bad: [string, Ran, RegExp][] = [
    ['a PPA', run({ STUB_POLICY: policy('http://ppa.launchpadcontent.net/someone/ppa/ubuntu') }), /comes from http:\/\/ppa\.launchpadcontent\.net/],
    ['a look-alike host', run({ STUB_POLICY: policy('http://archive.ubuntu.com.example.net/ubuntu') }), /not the Ubuntu archive/],
    ['a look-alike path', run({ STUB_POLICY: policy('http://mirror.example.net/archive.ubuntu.com/ubuntu') }), /comes from http:\/\/mirror\.example\.net\/archive/],
    ['plain http elsewhere', run({ STUB_POLICY: policy('http://archive.ubuntu.com/ubuntu-evil') }), /not the Ubuntu archive/],
    ['a bad mirror list', run({ STUB_POLICY: policy(`mirror+file:${mirrors}`) }, 'http://azure.archive.ubuntu.com/ubuntu/\nhttp://mirror.example.net/ubuntu/\n'), /mirror list names http:\/\/mirror\.example\.net\/ubuntu\//],
    ['an empty mirror list', run({ STUB_POLICY: policy(`mirror+file:${mirrors}`) }, '# nothing\n'), /mirror list is empty/],
    ['another mirror list', run({ STUB_POLICY: policy('mirror+file:/tmp/mine.txt') }), /comes from mirror\+file:\/tmp\/mine\.txt/],
    ['changed files', run({ STUB_VERIFY: '??5?????? /usr/bin/minisign' }), /files of the minisign package were changed/],
    ['another owner', run({ STUB_OWNER: 'evil' }), /is not from the minisign package/],
    ['not installed', run({ STUB_VERSION: '' }), /minisign package is not installed/],
    ['no source for that version', run({ STUB_VERSION: '0.12-1' }), /apt names no source for minisign 0\.12-1/],
  ];
  const wrong = bad.filter(([, r, re]) => !(r.code === 1 && re.test(r.out)));
  check('SW-run-minisign-origin-refuses', wrong.length === 0, wrong.map(([n, r]) => `${n}: ${r.code} ${r.out}`).join(' / '));
}

// No other workflow can reach the signing secrets or start from an untrusted event, and none dumps or inherits secrets.
function repoWorkflowChecks(): void {
  const dir = path.join(ROOT, '.github', 'workflows');
  const files = fs.readdirSync(dir).sort();
  const bad: string[] = [];
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
    if (/\b(pull_request_target|workflow_run|issue_comment)\b/.test(text)) bad.push(`${f}: an untrusted trigger`);
    if (/toJSON\(\s*secrets\s*\)|secrets\s*:\s*inherit/i.test(text)) bad.push(`${f}: dumps or inherits secrets`);
    if (f !== 'sign.yml' && /secrets\s*\.\s*MINISIGN_|secrets\s*\[\s*['"]MINISIGN_/.test(text)) bad.push(`${f}: names a MINISIGN_ secret`);
  }
  check('SW-repo-workflows', files.includes('sign.yml') && files.every(f => /\.ya?ml$/.test(f)) && bad.length === 0, `${files.join(',')} ${bad.join('; ')}`);
  // The index secret pair lives only in the environment index of eve-cyno/plugins (the secrets of this repository were deleted on
  // 2026-11-20): no file under .github/ or scripts/ names MINISIGN_INDEX_ (comments included), and a doc names it only on a line that
  // says where it lives (eve-cyno/plugins) or that labels it history (retired, deleted).
  const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : e.isFile() ? [path.join(d, e.name)] : []));
  const named: string[] = [];
  for (const f of [...walk(path.join(ROOT, '.github')), ...walk(path.join(ROOT, 'scripts')), ...walk(path.join(ROOT, 'docs')), path.join(ROOT, 'README.md')]) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    const doc = /\.md$/.test(rel) && !rel.startsWith('.github/');
    fs.readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
      if (/MINISIGN_INDEX_/.test(l) && (!doc || !/eve-cyno\/plugins|\b(retired|deleted)\b/.test(l))) named.push(`${rel}:${i + 1}`);
    });
  }
  check('SW-no-index-secret-here', named.length === 0, named.join(' '));
}
function inputCheckRuns(w: Workflow): void {
  const body = w.steps.find(s => s.name === 'Check the inputs')?.run ?? '';
  const run = (purpose: string, comment: string, payload: Buffer | string, request = 'a1b2c3d4e5f60718293a4b5c') => {
    const temp = mk(`runner-${crypto.randomBytes(4).toString('hex')}`);
    const r = bashStep(body, { PURPOSE: purpose, COMMENT: comment, PAYLOAD: typeof payload === 'string' ? payload : payload.toString('base64'), REQUEST: request, RUNNER_TEMP: temp }, temp);
    const f = path.join(temp, 'sign', 'payload');
    return { ...r, payload: fs.existsSync(f) ? fs.readFileSync(f) : null, mode: fs.existsSync(path.join(temp, 'sign')) ? fs.statSync(path.join(temp, 'sign')).mode & 0o777 : -1 };
  };
  const data = crypto.randomBytes(1000), max = crypto.randomBytes(65_536);
  const good = [run('release', 'eve-cyno-desktop release stable 0.1.0', data), run('release', 'eve-cyno-desktop release stable 10.200.3000', max)];
  check('SW-run-check-accepts', good.every(r => r.code === 0) && good[0].payload?.equals(data) === true && good[1].payload?.equals(max) === true && good[0].mode === 0o700
    && good[0].out.includes(`payload: 1000 bytes, sha256 ${crypto.createHash('sha256').update(data).digest('hex')}`), good.map(r => `${r.code} ${r.out}`).join(' / '));
  const bad: [string, ReturnType<typeof run>, RegExp][] = [
    ['beta channel', run('release', 'eve-cyno-desktop release beta 0.1.0', data), /trusted comment is not one/],
    ['leading zero', run('release', 'eve-cyno-desktop release stable 01.1.0', data), /trusted comment is not one/],
    ['pre-release', run('release', 'eve-cyno-desktop release stable 0.1.0-rc.1', data), /trusted comment is not one/],
    ['trailing space', run('release', 'eve-cyno-desktop release stable 0.1.0 ', data), /trusted comment is not one/],
    ['second line', run('release', 'eve-cyno-desktop release stable 0.1.0\neve-cyno-desktop release stable 9.9.9', data), /trusted comment is not one/],
    ['index comment for release', run('release', 'eve-cyno-index v1 2026-10-23T12:00:00Z', data), /trusted comment is not one/],
    // the plugin index is signed only in eve-cyno/plugins: purpose index is refused like any other, with its own comment form or not
    ['purpose index', run('index', 'eve-cyno-index v1 2026-10-23T12:00:00Z', data), /::error::purpose must be release$/m],
    ['purpose index, release comment', run('index', 'eve-cyno-desktop release stable 0.1.0', data), /::error::purpose must be release$/m],
    ['other purpose', run('other', 'eve-cyno-desktop release stable 0.1.0', data), /::error::purpose must be release$/m],
    ['short request', run('release', 'eve-cyno-desktop release stable 0.1.0', data, 'abc'), /request must be/],
    ['request with a space', run('release', 'eve-cyno-desktop release stable 0.1.0', data, 'a1b2c3d4e5f60718 $(id)'), /request must be/],
    ['not base64', run('release', 'eve-cyno-desktop release stable 0.1.0', '@@@@'), /not base64/],
    ['base64 on two lines', run('release', 'eve-cyno-desktop release stable 0.1.0', `${data.toString('base64').slice(0, 76)}\n${data.toString('base64').slice(76)}`), /not base64/],
    ['empty payload', run('release', 'eve-cyno-desktop release stable 0.1.0', ''), /not base64/],
    ['over 64 KiB', run('release', 'eve-cyno-desktop release stable 0.1.0', crypto.randomBytes(65_537)), /65537 bytes; it must be 1 to 65536/],
  ];
  const wrong = bad.filter(([, r, re]) => !(r.code !== 0 && re.test(r.out)));
  check('SW-run-check-refuses', wrong.length === 0, wrong.map(([n, r]) => `${n}: ${r.code} ${r.out}`).join(' / '));
}

// The signing, shredding and verifying steps with a throwaway encrypted key (minisign -G, passphrase on stdin) and a minisign wrapper
// that records every argv and what minisign -S reads on stdin.
function signStepRuns(w: Workflow): void {
  const real = cp.spawnSync('bash', ['-c', 'command -v minisign'], { encoding: 'utf8' }).stdout.trim();
  if (!real) { console.log('SKIP SW-run-sign-steps: minisign is not installed here (the static checks above still ran)'); return; }
  const body = (n: string) => w.steps.find(s => s.name === n)?.run ?? '';
  const keys = mk('throwaway');
  // minisign 2.0 generates SLH-DSA keys by default and takes -E for Ed25519, the key type the release and the workflow use; older ones have no -E.
  const help = cp.spawnSync(real, ['-h'], { encoding: 'utf8' });
  const ed = /(^|\s)-E\s/.test(`${help.stdout}${help.stderr}`) ? ['-E'] : [];
  const make = (name: string, pass: string) => {
    const r = cp.spawnSync(real, ['-G', ...ed, '-p', path.join(keys, `${name}.pub`), '-s', path.join(keys, `${name}.key`)], { input: `${pass}\n${pass}\n`, encoding: 'utf8' });
    return r.status === 0;
  };
  const PASS = `pw-${crypto.randomBytes(18).toString('base64')}`;
  if (!make('k', PASS) || !make('other', 'other-pass')) { check('SW-run-sign-steps: throwaway keys', false, 'minisign -G failed'); return; }
  const KEY = fs.readFileSync(path.join(keys, 'k.key'), 'utf8');
  const wrapBin = mk('wrap-bin'), log = path.join(TMP, 'ms');
  fs.writeFileSync(path.join(wrapBin, 'minisign'), `#!/usr/bin/env bash
printf '%s\\n' "$@" >> "${log}.argv"
if [ "$1" = -S ]; then printf 'KEY=%s PASSWORD=%s pass=%s core=%s\\n' "\${KEY-unset}" "\${PASSWORD-unset}" "\${pass-unset}" "$(ulimit -c)" >> "${log}.env"; fi
if [ "$1" = -S ]; then tee -a "${log}.stdin" | "${real}" "$@"; else exec "${real}" "$@"; fi
`, { mode: 0o755 });
  const PATH = `${wrapBin}:${process.env.PATH ?? '/usr/bin:/bin'}`;
  const COMMENT = 'eve-cyno-desktop release stable 0.1.0';
  // A runner: the input check made sign/ and the payload; the workspace holds the checkout's host/src/keys/release.pub.
  const runner = (pub: 'k' | 'other' | null) => {
    const temp = mk(`run-${crypto.randomBytes(4).toString('hex')}`), ws = mk(`ws-${crypto.randomBytes(4).toString('hex')}`);
    fs.mkdirSync(path.join(temp, 'sign'), { mode: 0o700 });
    fs.writeFileSync(path.join(temp, 'sign', 'payload'), '{"schema":1}\n');
    if (pub) { fs.mkdirSync(path.join(ws, 'host', 'src', 'keys'), { recursive: true }); fs.copyFileSync(path.join(keys, `${pub}.pub`), path.join(ws, 'host', 'src', 'keys', 'release.pub')); }
    return { temp, ws, key: path.join(temp, 'sign', 'key'), sig: path.join(temp, 'sign', 'payload.minisig') };
  };
  for (const f of ['argv', 'stdin', 'env']) fs.rmSync(`${log}.${f}`, { force: true });
  const r = runner('k');
  const signed = bashStep(body('Sign with the release key'), { PATH, KEY, PASSWORD: PASS, COMMENT, RUNNER_TEMP: r.temp }, r.ws);
  const keyMode = fs.existsSync(r.key) ? fs.statSync(r.key).mode & 0o777 : -1;
  const keyKept = fs.existsSync(r.key) && fs.readFileSync(r.key, 'utf8') === `${KEY}\n`;
  const argv = fs.existsSync(`${log}.argv`) ? fs.readFileSync(`${log}.argv`, 'utf8') : '';
  const stdin = fs.existsSync(`${log}.stdin`) ? fs.readFileSync(`${log}.stdin`, 'utf8') : '';
  const keyLine = KEY.split('\n')[1];
  check('SW-run-sign', signed.code === 0 && fs.existsSync(r.sig) && keyMode === 0o600 && keyKept, `${signed.code} ${signed.out} mode ${keyMode.toString(8)}`);
  check('SW-run-secrets-not-in-argv-or-output', stdin === `${PASS}\n` && !argv.includes(PASS) && !argv.includes(keyLine) && argv.includes(`-t\n${COMMENT}\n`)
    && !signed.out.includes(PASS) && !signed.out.includes(keyLine), `stdin ok ${stdin === `${PASS}\n`}`);
  // minisign inherits neither secret in its environment (KEY and PASSWORD unset, the passphrase in a shell variable that is not
  // exported), and it runs with core dumps off.
  const envSeen = fs.existsSync(`${log}.env`) ? fs.readFileSync(`${log}.env`, 'utf8') : '';
  check('SW-run-secrets-not-in-minisign-env', envSeen === 'KEY=unset PASSWORD=unset pass=unset core=0\n', envSeen.includes(PASS) || envSeen.includes(keyLine) ? 'a secret reached minisign' : envSeen);
  const shredded = bashStep(body('Shred the secret key file'), { PATH, RUNNER_TEMP: r.temp }, r.ws);
  check('SW-run-shred', shredded.code === 0 && !fs.existsSync(r.key) && fs.existsSync(r.sig), `${shredded.code} ${shredded.out}`);
  const verified = bashStep(body('Verify against the pinned public key'), { PATH, PURPOSE: 'release', COMMENT, RUNNER_TEMP: r.temp }, r.ws);
  const kid = fs.readFileSync(path.join(keys, 'k.pub'), 'utf8').split('\n')[0].split(' ').pop();
  check('SW-run-verify', verified.code === 0 && verified.out.includes(`verified against host/src/keys/release.pub, key id ${kid}`), `${verified.code} ${verified.out}`);
  // A signature the pinned key does not make, a comment other than the one asked for and a ref without the key each fail the run.
  const other = runner('other'); fs.copyFileSync(r.sig, other.sig);
  const vOther = bashStep(body('Verify against the pinned public key'), { PATH, PURPOSE: 'release', COMMENT, RUNNER_TEMP: other.temp }, other.ws);
  const vComment = bashStep(body('Verify against the pinned public key'), { PATH, PURPOSE: 'release', COMMENT: 'eve-cyno-desktop release stable 0.1.1', RUNNER_TEMP: r.temp }, r.ws);
  const none = runner(null); fs.copyFileSync(r.sig, none.sig);
  const vNone = bashStep(body('Verify against the pinned public key'), { PATH, PURPOSE: 'release', COMMENT, RUNNER_TEMP: none.temp }, none.ws);
  check('SW-run-verify-refuses', vOther.code === 1 && /does not verify against host\/src\/keys\/release\.pub/.test(vOther.out)
    && vComment.code === 1 && /trusted comment is not the one asked for/.test(vComment.out) && vNone.code === 1 && /is not in this ref/.test(vNone.out),
    `${vOther.code} ${vOther.out} / ${vComment.code} ${vComment.out} / ${vNone.code} ${vNone.out}`);
  // A wrong passphrase fails the step, and the shred step still removes the key file; a missing secret writes no key file at all.
  const wp = runner('k');
  const sWrong = bashStep(body('Sign with the release key'), { PATH, KEY, PASSWORD: 'not-the-passphrase', COMMENT, RUNNER_TEMP: wp.temp }, wp.ws);
  const wrote = fs.existsSync(wp.key);
  const sh2 = bashStep(body('Shred the secret key file'), { PATH, RUNNER_TEMP: wp.temp }, wp.ws);
  const ns = runner('k');
  const sNone = bashStep(body('Sign with the release key'), { PATH, KEY: '', PASSWORD: '', COMMENT, RUNNER_TEMP: ns.temp }, ns.ws);
  check('SW-run-sign-fails-closed', sWrong.code !== 0 && !fs.existsSync(wp.sig) && wrote && sh2.code === 0 && !fs.existsSync(wp.key)
    && sNone.code === 1 && /a secret of this key is not set/.test(sNone.out) && !fs.existsSync(ns.key), `${sWrong.code} ${sWrong.out} / ${sNone.code} ${sNone.out}`);
}

// ---- scripts/release-sign.sh with a stub gh -------------------------------------------------------------------------------------------
function testSigner(name: 'test-release' | 'test-index') {
  const body = Buffer.from(fs.readFileSync(path.join(TEST_KEYS, `${name}.key`), 'utf8').split(/\r?\n/)[1], 'base64');
  const id = body.subarray(54, 62), seed = body.subarray(62, 94), pub = body.subarray(94, 126);
  const priv = crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: seed.toString('base64url'), x: pub.toString('base64url') }, format: 'jwk' });
  return (data: Buffer, trusted: string): string => {
    const sig = crypto.sign(null, blake2b512(data), priv), global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trusted)]), priv);
    return ['untrusted comment: signature from the selftest stub (TEST key)', Buffer.concat([Buffer.from('ED'), id, sig]).toString('base64'), `trusted comment: ${trusted}`, global.toString('base64'), ''].join('\n');
  };
}

const RUN_ID = 4242, DECOY_ID = 9001;
// The stub gh: answers only the calls release-sign.sh makes, each with -R eve-cyno/desktop; anything else exits 9x. Its run list shows a
// newer decoy run of another request first; asking it about any run but this request's (RUN_ID) fails. The run appears on the second
// list call and is in progress on the first API read of it, which gives the run's name, workflow path, branch and event.
const STUB = `#!/usr/bin/env bash
set -u
st=$STUB_STATE
printf '%s\\n' "$*" >> "$st/calls"
[[ " $* " == *" -R eve-cyno/desktop "* || "$1 $2" == "api repos/eve-cyno/desktop/"* ]] || { echo "stub: no eve-cyno/desktop" >&2; exit 97; }
field() { node -e 'process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]]))' "$st/inputs.json" "$1"; }
count() { n=$(( $(cat "$st/$1" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$st/$1"; echo "$n"; }
case "$1 $2" in
  "workflow run")
    [ "$*" = "workflow run sign.yml -R eve-cyno/desktop --ref main --json" ] || { echo "stub: unexpected dispatch: $*" >&2; exit 96; }
    cat > "$st/inputs.json"
    [ -z "\${STUB_DISPATCH_FAIL:-}" ] || { echo "HTTP 422: Unexpected inputs provided" >&2; exit 1; }
    if [ -n "\${STUB_PRINT_URL:-}" ]; then echo "https://github.com/eve-cyno/desktop/actions/runs/${RUN_ID}"; else echo "Created workflow_dispatch event for sign.yml at main"; fi ;;
  "run list")
    [ "$*" = "run list -R eve-cyno/desktop --workflow sign.yml --event workflow_dispatch --limit 50 --json databaseId,displayTitle" ] || exit 96
    n=$(count lists)
    decoy='{"databaseId":${DECOY_ID},"displayTitle":"sign release 0123456789abcdef01234567"}'
    mine="{\\"databaseId\\":${RUN_ID},\\"displayTitle\\":\\"sign $(field purpose) $(field request)\\"}"
    if [ -n "\${STUB_NO_RUN:-}" ] || [ "$n" -lt 2 ]; then echo "[$decoy]"
    elif [ -n "\${STUB_TWICE:-}" ]; then echo "[$decoy,$mine,$mine]"
    else echo "[$decoy,$mine]"; fi ;;
  "api repos/eve-cyno/desktop/actions/runs/${RUN_ID}")
    [ $# -eq 2 ] || exit 96
    n=$(count views)
    title="\${STUB_VIEW_TITLE:-sign $(field purpose) $(field request)}"
    # GitHub creates the run under the workflow's own name and sets the run-name a little later: STUB_PLACEHOLDER_VIEWS reads (or
    # "always") answer "sign", queued; STUB_PLACEHOLDER_DONE answers "sign", completed.
    p=\${STUB_PLACEHOLDER_VIEWS:-0}
    if [ "$p" = always ] || { [ "$p" != always ] && [ "$n" -le "$p" ]; }; then title=sign; n=0; fi
    [ -z "\${STUB_PLACEHOLDER_DONE:-}" ] || { title=sign; n=9; }
    rest="\\"display_title\\":\\"$title\\",\\"name\\":\\"sign\\",\\"path\\":\\"\${STUB_PATH:-.github/workflows/sign.yml}\\",\\"head_branch\\":\\"\${STUB_BRANCH:-main}\\",\\"event\\":\\"\${STUB_EVENT:-workflow_dispatch}\\",\\"created_at\\":\\"\${STUB_CREATED_AT:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}\\",\\"id\\":${RUN_ID}"
    [ "$p" = always ] || [ "$n" = 0 ] || n=$((n - p))
    if [ "$n" = 0 ]; then echo "{\\"status\\":\\"queued\\",\\"conclusion\\":null,$rest}"
    elif [ "$n" -lt 2 ]; then echo "{\\"status\\":\\"in_progress\\",\\"conclusion\\":null,$rest}"
    else echo "{\\"status\\":\\"completed\\",\\"conclusion\\":\\"\${STUB_CONCLUSION:-success}\\",$rest}"; fi ;;
  "api "*) echo "stub: run $2 is not this request's run" >&2; exit 98 ;;
  "run download")
    [ "$3" = "${RUN_ID}" ] || { echo "stub: run $3 is not this request's run" >&2; exit 98; }
    [ "$4 $5 $6 $7 $8" = "-R eve-cyno/desktop -n signature -D" ] && [ $# -eq 9 ] || exit 96
    [ -z "\${STUB_NO_ARTIFACT:-}" ] || { echo "no valid artifacts found to download" >&2; exit 1; }
    cp "$STUB_SIG" "$9/payload.minisig"
    [ -z "\${STUB_RACE:-}" ] || echo "a signature written meanwhile" > "$STUB_RACE"
    [ -z "\${STUB_EXTRA_FILE:-}" ] || echo extra > "$9/notes.txt" ;;
  *) echo "stub: unexpected gh call: $*" >&2; exit 99 ;;
esac
`;

type SignRun = { code: number | null; out: string; err: string; calls: string[]; inputs: Record<string, string> | null; dir: string; sig: Buffer | null; left: string[] };
async function signScriptChecks(): Promise<void> {
  if (WIN) { console.log('INFO release-sign.sh is a bash script: its checks run on Linux'); return; }
  const stubBin = mk('stub-bin');
  fs.writeFileSync(path.join(stubBin, 'gh'), STUB, { mode: 0o755 });
  for (const t of ['curl', 'wget', 'ssh']) fs.writeFileSync(path.join(stubBin, t), `#!/usr/bin/env bash\necho "${t} must not be called" >&2\nexit 98\n`, { mode: 0o755 });
  const PATH = `${stubBin}:${path.dirname(process.execPath)}:/usr/bin:/bin`;
  // Fail-closed: gh must resolve to the stub, or nothing below runs.
  const which = cp.spawnSync('bash', ['-c', 'command -v gh'], { env: { PATH }, encoding: 'utf8' }).stdout.trim();
  if (which !== path.join(stubBin, 'gh')) { check('SG-stub-gh-resolves', false, which); return; }
  const signRelease = testSigner('test-release'), signIndex = testSigner('test-index');
  const DAY = 86_400_000;
  const stampAt = (ms: number) => new Date(Math.floor((Date.now() + ms) / 1000) * 1000).toISOString().replace('.000Z', 'Z');
  const plus = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString().replace('.000Z', 'Z');
  const IG = stampAt(0); // a fresh index head: refused for its purpose alone, never for its age
  const VERSION = '0.1.0', RCOMMENT = `eve-cyno-desktop release stable ${VERSION}`, ICOMMENT = `eve-cyno-index v1 ${IG}`;
  const manifest = Buffer.from(JSON.stringify({ schema: 1, channel: 'stable', version: VERSION, released: '2026-10-23T12:00:00Z', notes: 'selftest',
    files: { 'linux-x64': { url: `${RELEASE_URL_PREFIX}${VERSION}/EVE-Cyno.AppImage`, sha256: 'ab'.repeat(32), size: 1234 } } }, null, 2) + '\n');
  parseReleaseManifest(manifest); // the fixture itself is one the app accepts
  let n = 0;
  const scratch = mk('script-tmp'); // the script's mktemp folder lands here: it must be gone after every run
  // `dir`: run in that existing folder (default: a new one).
  const go = (o: { dir?: string; name?: string; bytes?: Buffer; purpose?: string; comment?: string; sig?: string; args?: string[]; env?: Record<string, string>; pre?: (dir: string, file: string) => void; script?: string } = {}): SignRun => {
    const i = ++n, dir = o.dir ?? mk(`sign-${i}`), state = mk(`state-${i}`), file = path.join(dir, o.name ?? 'latest.json');
    fs.writeFileSync(file, o.bytes ?? manifest);
    const sigFile = path.join(state, 'stub.minisig');
    fs.writeFileSync(sigFile, o.sig ?? signRelease(o.bytes ?? manifest, o.comment ?? RCOMMENT));
    o.pre?.(dir, file);
    const r = cp.spawnSync(o.script ?? SCRIPT, [path.relative(dir, file), o.purpose ?? 'release', o.comment ?? RCOMMENT, ...(o.args ?? ['--test-key'])], {
      cwd: dir, encoding: 'utf8', timeout: 120_000,
      env: { PATH, HOME: mk(`home-${i}`), TMPDIR: scratch, LANG: 'C.UTF-8', STUB_STATE: state, STUB_SIG: sigFile, RELEASE_SIGN_POLL_SECONDS: '0', RELEASE_SIGN_FIND_SECONDS: '5', ...(o.env ?? {}) },
    });
    const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
    let inputs: Record<string, string> | null = null;
    try { inputs = JSON.parse(read(path.join(state, 'inputs.json'))); } catch { /* no dispatch */ }
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '', calls: read(path.join(state, 'calls')).split('\n').filter(Boolean), inputs, dir,
      sig: fs.existsSync(`${file}.minisig`) ? fs.readFileSync(`${file}.minisig`) : null, left: fs.readdirSync(dir).sort() };
  };
  const named = (r: SignRun) => r.calls.length > 0 && r.calls.every(c => c.includes(' -R eve-cyno/desktop ') || c.startsWith(`api repos/eve-cyno/desktop/actions/runs/${RUN_ID}`));
  const nothing = (r: SignRun, name = 'latest.json') => r.sig === null && J(r.left) === J([name]);
  const failWith = (r: SignRun, re: RegExp) => r.code === 1 && re.test(r.err) && !r.out.includes('SIGNED');

  // The happy path (release): the request it dispatched, the run it found by its name past a newer decoy, the waits, the verified file.
  const ok = go();
  const relKey = parsePublicKey(fs.readFileSync(path.join(TEST_KEYS, 'test-release.pub'), 'utf8'));
  const v = ok.sig ? verifyMinisign(manifest, ok.sig.toString('utf8'), [relKey]) : null;
  check('SG-happy-release', ok.code === 0 && v?.ok === true && v.trusted === RCOMMENT && J(ok.left) === J(['latest.json', 'latest.json.minisig'])
    && ok.out.includes(`SIGNED latest.json.minisig (release key ${relKey.keyId}, run ${RUN_ID}, trusted comment "${RCOMMENT}")`) && ok.out.includes('NOTE --test-key'), `${ok.code} ${ok.out} ${ok.err}`);
  check('SG-dispatch-inputs', ok.inputs !== null && J(Object.keys(ok.inputs).sort()) === J(['comment', 'payload', 'purpose', 'request']) && ok.inputs.purpose === 'release'
    && ok.inputs.comment === RCOMMENT && Buffer.from(ok.inputs.payload, 'base64').equals(manifest) && /^[0-9a-f]{24}$/.test(ok.inputs.request), J(ok.inputs));
  // The calls in order: the dispatch on main; the list until its run shows (a newer decoy of another request is listed first and never
  // asked about: the stub fails any call for it); the run read through the API until it completes; the download.
  const list = 'run list -R eve-cyno/desktop --workflow sign.yml --event workflow_dispatch --limit 50 --json databaseId,displayTitle';
  const view = `api repos/eve-cyno/desktop/actions/runs/${RUN_ID}`;
  check('SG-finds-its-run', named(ok) && ok.calls.length === 6 && J(ok.calls.slice(0, 5)) === J(['workflow run sign.yml -R eve-cyno/desktop --ref main --json', list, list, view, view])
    && ok.calls[5].startsWith(`run download ${RUN_ID} -R eve-cyno/desktop -n signature -D `) && ok.out.includes(`RUN ${RUN_ID} (gh run view ${RUN_ID} -R eve-cyno/desktop)`), J(ok.calls));
  // A newer gh prints the run's URL: that run is used (its name, workflow, branch and event still checked), with no list call.
  const url = go({ env: { STUB_PRINT_URL: '1' } });
  check('SG-happy-run-url', url.code === 0 && url.sig !== null && !url.calls.some(c => c.startsWith('run list')) && url.calls[0] === 'workflow run sign.yml -R eve-cyno/desktop --ref main --json'
    && url.calls.filter(c => c === view).length === 2 && named(url), `${url.code} ${url.err} ${J(url.calls)}`);
  // GitHub names a fresh run after the workflow ("sign") and sets its run-name seconds later: the script waits for the name (bounded),
  // and fails on a run that keeps the workflow's name past RELEASE_SIGN_NAME_SECONDS, or ends under it.
  const late = go({ env: { STUB_PRINT_URL: '1', STUB_PLACEHOLDER_VIEWS: '2' } });
  check('SG-run-name-set-late', late.code === 0 && late.sig !== null && late.calls.filter(c => c === view).length === 4 && named(late), `${late.code} ${late.err} ${J(late.calls)}`);
  const t0 = Date.now();
  const never = go({ env: { STUB_PRINT_URL: '1', STUB_PLACEHOLDER_VIEWS: 'always', RELEASE_SIGN_NAME_SECONDS: '1', RELEASE_SIGN_WAIT_SECONDS: '6' } });
  const neverMs = Date.now() - t0;
  const doneUnnamed = go({ env: { STUB_PRINT_URL: '1', STUB_PLACEHOLDER_DONE: '1', RELEASE_SIGN_NAME_SECONDS: '2', RELEASE_SIGN_WAIT_SECONDS: '6' } });
  check('SG-run-name-never-set', failWith(never, new RegExp(`FAIL run ${RUN_ID} still has the workflow's own name "sign" after 1s: it is not known to be this request's run`)) && nothing(never)
    && neverMs < 6000 && !never.calls.some(c => c.startsWith('run download'))
    && failWith(doneUnnamed, /FAIL run \d+ is not the run this request started/) && /the run is named "sign", not "sign release [0-9a-f]{24}"/.test(doneUnnamed.err) && nothing(doneUnnamed),
    `${never.err.trim()} (${neverMs} ms) / ${doneUnnamed.err.trim()}`);
  // The run must be sign.yml's, on main, started by workflow_dispatch (checked on every read of it, whichever way it was found).
  const offMain = go({ env: { STUB_BRANCH: 'wt/b5a' } }), byPush = go({ env: { STUB_EVENT: 'push' } }), otherFlow = go({ env: { STUB_PATH: '.github/workflows/other.yml' } });
  const offMainUrl = go({ env: { STUB_BRANCH: 'main-x', STUB_PRINT_URL: '1' } });
  check('SG-run-is-sign-on-main', failWith(offMain, /the run is on wt\/b5a, not main/) && nothing(offMain) && failWith(byPush, /the run was started by push, not workflow_dispatch/) && nothing(byPush)
    && failWith(otherFlow, /the run is of \.github\/workflows\/other\.yml, not \.github\/workflows\/sign\.yml/) && nothing(otherFlow)
    && failWith(offMainUrl, /the run is on main-x, not main/) && nothing(offMainUrl) && [offMain, byPush, otherFlow, offMainUrl].every(r => !r.calls.some(c => c.startsWith('run download'))),
    [offMain, byPush, otherFlow, offMainUrl].map(r => r.err.trim()).join(' / '));
  // Purpose index: the plugin index is signed only in eve-cyno/plugins (its publishing workflows, environment index), and sign.yml has
  // no index purpose since 2026-11-20. release-sign.sh refuses it before anything leaves (exit 2, no gh call, nothing written), for a
  // head the app's own parser accepts with the comment of its `generated`, with or without --test-key, whatever its folder holds.
  const catSha = crypto.createHash('sha256').update('catalog').digest('hex');
  const idxBytes = Buffer.from(JSON.stringify({ schema: 1, generated: IG, expires: plus(IG, 60 * DAY),
    catalog: { url: `${MARKET_URL_PREFIX}catalog/${catSha}.json`, sha256: catSha, size: 7 } }, null, 2) + '\n');
  let isHead = true;
  try { parseIndexHead(idxBytes); } catch { isHead = false; } // the fixture itself is one the app accepts
  const ix = (o: { args?: string[]; marker?: string } = {}) => go({ name: 'index.json', bytes: idxBytes, purpose: 'index', comment: ICOMMENT, sig: signIndex(idxBytes, ICOMMENT),
    args: o.args, pre: o.marker ? d => fs.writeFileSync(path.join(d, o.marker!), 'marker\n') : undefined });
  const ixRefused = [ix(), ix({ args: [] }), ix({ marker: 'TEST-KEY-ONLY.txt' }), ix({ args: [], marker: 'CUSTOM-KEY-ONLY.txt' })];
  check('SG-index-refused', isHead && ixRefused.every(r => r.code === 2 && r.calls.length === 0 && r.inputs === null && !r.out.includes('DISPATCH') && r.sig === null
      && r.err.includes('release-sign.sh: the plugin index is signed only in eve-cyno/plugins (its publishing workflows, environment index); the signing workflow of eve-cyno/desktop signs the release manifest alone')
      && /usage: scripts\/release-sign\.sh <file> release "<trusted comment>" \[--test-key\]/.test(r.err))
    && J(ixRefused[0].left) === J(['index.json']) && J(ixRefused[2].left) === J(['TEST-KEY-ONLY.txt', 'index.json']),
    ixRefused.map(r => `${r.code} ${r.calls.length} ${r.err.trim()}`).join(' / '));

  // Each failure: a FAIL line naming it, exit 1, nothing written.
  const runFailed = go({ env: { STUB_CONCLUSION: 'failure' } });
  const cancelled = go({ env: { STUB_CONCLUSION: 'cancelled' } });
  check('SG-run-failed', failWith(runFailed, new RegExp(`FAIL the signing run ${RUN_ID} ended: failure \\(its log: gh run view ${RUN_ID} -R eve-cyno/desktop --log-failed\\)`)) && nothing(runFailed)
    && !runFailed.calls.some(c => c.startsWith('run download')) && failWith(cancelled, /ended: cancelled/) && nothing(cancelled), `${runFailed.err} / ${cancelled.err}`);
  const noArt = go({ env: { STUB_NO_ARTIFACT: '1' } });
  const extra = go({ env: { STUB_EXTRA_FILE: '1' } });
  check('SG-artifact-missing', failWith(noArt, new RegExp(`FAIL the signing run ${RUN_ID} has no artifact "signature"`)) && nothing(noArt)
    && failWith(extra, /holds something other than one payload\.minisig/) && nothing(extra), `${noArt.err} / ${extra.err}`);
  const otherKey = go({ sig: signIndex(manifest, RCOMMENT) });
  const otherComment = go({ sig: signRelease(manifest, 'eve-cyno-desktop release stable 0.1.1') });
  const flipped = (() => { const s = signRelease(manifest, RCOMMENT).split('\n'); const b = Buffer.from(s[1], 'base64'); b[20] ^= 1; s[1] = b.toString('base64'); return s.join('\n'); })();
  const tampered = go({ sig: flipped });
  const product = go({ args: [] }); // no --test-key: the pinned product keys, which never made a TEST-key signature
  check('SG-other-key', failWith(otherKey, /FAIL the signature from the run: signed by a key that is not a pinned release key here/) && nothing(otherKey)
    && failWith(product, /signed by a key that is not a pinned release key here/) && nothing(product) && !product.out.includes('NOTE --test-key'), `${otherKey.err} / ${product.err}`);
  check('SG-wrong-signature', failWith(otherComment, /carries the trusted comment "eve-cyno-desktop release stable 0\.1\.1", not "eve-cyno-desktop release stable 0\.1\.0"/) && nothing(otherComment)
    && failWith(tampered, /the signature does not match the file/) && nothing(tampered), `${otherComment.err} / ${tampered.err}`);
  // Too large: over 64 KiB, or inputs over GitHub's 65,535 characters; refused before any gh call. The wide one is a release manifest the
  // app accepts (an unknown top-level key pads it), so it passes every other check and only the dispatch limit stops it.
  const big = go({ bytes: crypto.randomBytes(65_537) });
  const padded = Buffer.from(JSON.stringify({ ...JSON.parse(manifest.toString('utf8')), pad: 'x'.repeat(60_000) }));
  parseReleaseManifest(padded);
  const wide = go({ bytes: padded });
  check('SG-too-large', failWith(big, /FAIL latest\.json: 65537 bytes; the signing workflow signs 1 to 65536 bytes \(64 KiB\)/) && big.calls.length === 0 && nothing(big)
    && failWith(wide, /FAIL the request is \d+ characters; a workflow_dispatch takes at most 65535/) && wide.calls.length === 0 && nothing(wide), `${big.err} / ${wide.err}`);
  // Other refusals before any gh call: a comment for another version, a file that is no manifest, an index comment for a release, an
  // existing signature, a link; usage errors exit 2.
  const otherVersion = go({ comment: 'eve-cyno-desktop release stable 0.1.1' });
  const notManifest = go({ bytes: Buffer.from('{"hello":1}\n') });
  const crossed = go({ comment: ICOMMENT });
  const exists = go({ pre: (_d, f) => fs.writeFileSync(`${f}.minisig`, 'old') });
  const link = go({ pre: (d, f) => { fs.renameSync(f, path.join(d, 'real.json')); fs.symlinkSync('real.json', f); } });
  check('SG-refused-before-dispatch', [otherVersion, notManifest, crossed, exists, link].every(r => r.code === 1 && r.calls.length === 0 && !r.out.includes('DISPATCH'))
    && /the manifest is stable 0\.1\.0: its trusted comment is "eve-cyno-desktop release stable 0\.1\.0"/.test(otherVersion.err) && /not a release manifest the app accepts/.test(notManifest.err)
    && crossed.err.includes('FAIL the trusted comment is not one the app accepts for release (eve-cyno-desktop release stable <x.y.z>)') && /latest\.json\.minisig exists: remove it to sign again/.test(exists.err) && /not a regular file/.test(link.err),
    [otherVersion, notManifest, crossed, exists, link].map(r => r.err.trim()).join(' / '));
  const usages = [go({ purpose: 'other' }), go({ args: ['--test-key', '--ref', 'main'] }), go({ args: ['--test-key', '--test-key'] }), go({ args: ['--nope'] })];
  check('SG-usage', usages.every(r => r.code === 2 && r.calls.length === 0 && /usage: scripts\/release-sign\.sh/.test(r.err)), usages.map(r => `${r.code} ${r.err}`).join(' / '));
  // The run that is not found, a run of the same name twice, a view of another run's name, and a dispatch gh refused.
  const lost = go({ env: { STUB_NO_RUN: '1', RELEASE_SIGN_FIND_SECONDS: '0' } });
  const twice = go({ env: { STUB_TWICE: '1' } });
  const renamed = go({ env: { STUB_VIEW_TITLE: 'sign release ffffffffffffffffffffffff' } });
  const refused = go({ env: { STUB_DISPATCH_FAIL: '1' } });
  check('SG-run-not-found-or-ambiguous', failWith(lost, /FAIL no run named "sign release [0-9a-f]{24}" appeared within 0s/) && nothing(lost)
    && failWith(twice, /FAIL 2 runs are named "sign release [0-9a-f]{24}"/) && nothing(twice) && !twice.calls.some(c => c.startsWith('run view'))
    && failWith(renamed, new RegExp(`FAIL run ${RUN_ID} is not the run this request started`)) && nothing(renamed)
    && renamed.calls.filter(c => c === `api repos/eve-cyno/desktop/actions/runs/${RUN_ID}`).length === 1 // another name fails at once, even while running
    && failWith(refused, /FAIL gh workflow run sign\.yml -R eve-cyno\/desktop --ref main did not start the run: HTTP 422/) && nothing(refused) && refused.calls.length === 1,
    [lost, twice, renamed, refused].map(r => r.err.trim()).join(' / '));
  // The signature lands through a temp file in the target folder and a no-replace rename: one written meanwhile is left as it is.
  const raceEnv: Record<string, string> = {};
  const raced = go({ env: raceEnv, pre: (_d, f) => { raceEnv.STUB_RACE = `${f}.minisig`; } });
  check('SG-no-replace-rename', failWith(raced, /FAIL latest\.json\.minisig appeared while the run went: it was left as it is, nothing written/)
    && raced.sig?.toString('utf8') === 'a signature written meanwhile\n' && J(raced.left) === J(['latest.json', 'latest.json.minisig'])
    && J(ok.left) === J(['latest.json', 'latest.json.minisig']) && (fs.statSync(path.join(ok.dir, 'latest.json.minisig')).mode & 0o777) === 0o644, `${raced.err} ${J(raced.left)}`);
  // A host/dist that pins other keys than host/src/keys (a stale build) is refused before anything leaves, in a scratch copy of the
  // scripts whose host/src/keys holds the index key as release.pub (host/dist linked in).
  const scratchRoot = mk('stale-root');
  mk('stale-root', 'scripts'); mk('stale-root', 'host', 'src', 'keys');
  for (const f of ['release-sign.sh', 'release-lib.mjs']) fs.copyFileSync(path.join(ROOT, 'scripts', f), path.join(scratchRoot, 'scripts', f));
  fs.chmodSync(path.join(scratchRoot, 'scripts', 'release-sign.sh'), 0o755);
  fs.symlinkSync(path.join(ROOT, 'host', 'dist'), path.join(scratchRoot, 'host', 'dist'));
  for (const f of ['release-standby.pub', 'index.pub', 'index-standby.pub']) fs.copyFileSync(path.join(ROOT, 'host', 'src', 'keys', f), path.join(scratchRoot, 'host', 'src', 'keys', f));
  fs.copyFileSync(path.join(ROOT, 'host', 'src', 'keys', 'index.pub'), path.join(scratchRoot, 'host', 'src', 'keys', 'release.pub'));
  const stale = go({ args: [], script: path.join(scratchRoot, 'scripts', 'release-sign.sh') });
  fs.copyFileSync(path.join(ROOT, 'host', 'src', 'keys', 'release.pub'), path.join(scratchRoot, 'host', 'src', 'keys', 'release.pub'));
  const fresh = go({ args: [], script: path.join(scratchRoot, 'scripts', 'release-sign.sh') }); // the same keys again: it goes on (and fails later, on the TEST-key signature)
  check('SG-dist-keys-match-src', failWith(stale, /FAIL host\/dist pins other release keys than host\/src\/keys\/release\{,-standby\}\.pub: build the host again/) && stale.calls.length === 0 && nothing(stale)
    && fresh.calls.length > 0 && /not a pinned release key here/.test(fresh.err), `${stale.err} / ${fresh.err}`);
  // Every gh call of every run named the repository, and the script's own text names it on every gh line.
  const all = [ok, url, runFailed, cancelled, noArt, extra, otherKey, otherComment, tampered, product, lost, twice, renamed, refused, offMain, byPush, otherFlow, offMainUrl, late, never, doneUnnamed];
  const src = fs.readFileSync(SCRIPT, 'utf8').split('\n').filter(l => !/^\s*#/.test(l));
  // A gh call is `gh <command>` outside a quoted string (messages name commands too); each has -R "$repo" right after its subcommand.
  const unquoted = (l: string) => l.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  const ghLines = src.filter(l => /(^|[\s(|&;!])gh (workflow|run|api|secret|release|repo|auth|pr|issue|gist|variable)\b/.test(unquoted(l)));
  check('SG-temp-cleaned', fs.readdirSync(scratch).length === 0, fs.readdirSync(scratch).join());
  check('SG-every-gh-call-names-the-repo', all.every(named) && ghLines.length === 4 && src.includes('repo=eve-cyno/desktop')
    && ghLines.every(l => (/\bgh (workflow run sign\.yml|run list|run download "") -R ""/.test(unquoted(l)) && l.includes('-R "$repo"')) || l.includes('gh api "repos/$repo/actions/runs/$id"')), ghLines.join(' / '));
}

async function main(): Promise<void> {
  const group = async (name: string, f: () => void | Promise<void>) => { try { await f(); } catch (e) { check(name, false, `threw ${String((e as Error)?.stack ?? e)}`); } };
  let text = '';
  try { text = fs.readFileSync(WORKFLOW, 'utf8'); } catch { /* checked below */ }
  check('SW-exists', text.length > 0, '.github/workflows/sign.yml');
  const w = parseWorkflow(text);
  await group('SW-static', () => staticChecks(text, w));
  await group('SW-repo-workflows', repoWorkflowChecks);
  if (WIN) console.log('INFO the workflow\'s shell steps run under bash: run on Linux');
  else {
    await group('SW-run-guard', () => guardRuns(w));
    await group('SW-run-check', () => inputCheckRuns(w));
    await group('SW-run-minisign-origin', () => originRuns(w));
    await group('SW-run-sign-steps', () => signStepRuns(w));
  }
  await group('SG', signScriptChecks);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* best effort */ }
  suite.end();
  process.exit();
}
void main();
