// Node-only self-test of the signing path: node dist/selftest-sign.js
// 1. .github/workflows/sign.yml, read as text in its fixed layout (parsed here line by line; a line the parser does not place fails):
//    manual only, a read-only token, one run at a time, every action pinned by commit SHA, no xtrace, no expression inside a shell step,
//    one purpose (release: the plugin index is signed only in eve-cyno/plugins, and no index purpose, step or secret is left here), two
//    jobs (check: no secret and no environment; sign: after it, in the environment `signing`, which waits for its reviewer), the
//    release secrets only in the env of the release signing step and only ever written to the key file or piped to minisign, the key
//    file shredded in an always() step, the signature verified against host/src/keys/<purpose>.pub before the upload, and only the
//    .minisig uploaded, for 1 day.
// 2. The workflow's shell steps run here under bash, as Actions runs them: the re-run and head-of-main guards (against a throwaway
//    repository), the input check against good and bad versions, hashes and payloads, the run summary, and (with minisign installed)
//    the signing, shredding and verifying steps with a throwaway encrypted key made in a temp dir.
// 3. scripts/release-sign.sh against a fail-closed stub gh: the happy paths write a verified .minisig; a failed run, a missing artifact,
//    a signature by another key and a payload over the limit each fail with a clear message and write nothing; purpose index is
//    refused before anything leaves. A read of the approvals or a download that fails is repeated a few times, an answer never.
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
type Job = { id: string; keys: Map<string, string>; steps: Step[] };
type Workflow = { top: Map<string, { value: string; body: string[] }>; jobs: Job[]; unplaced: string[] };
const NO_JOB: Job = { id: '', keys: new Map(), steps: [] };
const jobOf = (w: Workflow, id: string): Job => w.jobs.find(j => j.id === id) ?? NO_JOB;
const bodyOf = (w: Workflow, id: string, name: string): string => jobOf(w, id).steps.find(s => s.name === name)?.run ?? '';
function parseWorkflow(text: string): Workflow {
  const lines = text.split('\n').map(l => (/^\s*#/.test(l) ? '' : l)); // whole-line comments only (the `uses:` lines keep their version)
  const top = new Map<string, { value: string; body: string[] }>();
  let cur: { value: string; body: string[] } | null = null;
  for (const l of lines) {
    const m = /^([A-Za-z][\w-]*):(?: (.*))?$/.exec(l);
    if (m) { cur = { value: m[2] ?? '', body: [] }; top.set(m[1], cur); continue; }
    if (l.trim() && cur) cur.body.push(l);
  }
  const jobs: Job[] = [], unplaced: string[] = [];
  let st: Step | null = null, sub: 'env' | 'with' | 'run' | null = null;
  for (const l of top.get('jobs')?.body ?? []) {
    let m: RegExpExecArray | null;
    if ((m = /^ {2}([\w-]+):$/.exec(l))) { jobs.push({ id: m[1], keys: new Map(), steps: [] }); st = null; sub = null; continue; }
    const job = jobs[jobs.length - 1];
    if (job && (m = /^ {4}([\w-]+):(?: (.*))?$/.exec(l))) { job.keys.set(m[1], m[2] ?? ''); st = null; sub = null; continue; }
    if (job && (m = /^ {6}- name: (.+)$/.exec(l))) { st = { name: m[1], keys: new Map(), env: new Map(), with: new Map(), run: null }; job.steps.push(st); sub = null; continue; }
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
  return { top, jobs, unplaced };
}

function staticChecks(text: string, w: Workflow): void {
  const code = text.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
  const checkJob = jobOf(w, 'check'), signJob = jobOf(w, 'sign');
  const steps = w.jobs.flatMap(j => j.steps);
  const step = (name: string, job = signJob) => job.steps.find(s => s.name === name);
  const at = (name: string, job = signJob) => job.steps.findIndex(s => s.name === name);
  const names = w.jobs.map(j => j.steps.map(s => s.name));
  check('SW-layout', w.unplaced.length === 0 && J([...w.top.keys()]) === J(['name', 'run-name', 'on', 'permissions', 'concurrency', 'jobs'])
    && w.top.get('name')?.value === 'sign' && w.top.get('run-name')?.value === 'sign ${{ inputs.version }} ${{ inputs.sha16 }} ${{ inputs.request }}'
    && J(names) === J([
      ['Refuse a re-run', 'Check that the run is on the head of main', 'Check the ref and the signer', 'Check the inputs', 'Check the manifest and write the summary'],
      ['Refuse a re-run', 'Check the file again', 'Check out the pinned public keys', 'Install minisign (Ubuntu\'s package)',
        'Check that minisign is Ubuntu\'s', 'Sign with the release key', 'Shred the secret key file', 'Verify against the pinned public key',
        'Upload the signature (kept 1 day)']])
    && steps.every(s => [...s.keys.keys()].every(k => ['name', 'if', 'uses', 'with', 'env', 'run'].includes(k))), `${J(w.unplaced)} ${J(names)}`);
  // Manual only: workflow_dispatch is the one trigger, with these inputs; no other event anywhere in the file.
  const on = w.top.get('on')!;
  const triggers = on.body.filter(l => /^ {2}\S/.test(l)).map(l => l.trim());
  const inputs = on.body.filter(l => /^ {6}[\w-]+:$/.test(l)).map(l => l.trim().slice(0, -1));
  check('SW-dispatch-only', on.value === '' && J(triggers) === J(['workflow_dispatch:']) && J(inputs) === J(['purpose', 'payload', 'version', 'sha256', 'sha16', 'request'])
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
  // Two jobs. `check` has no environment, so a bad request fails before anybody is asked. `sign` runs only after it, in the environment
  // `signing`: GitHub starts that job, and gives it that environment's secrets, only after the reviewer approved. The exact key lists
  // leave no `if`, job env, permissions or container on either job.
  const minutes = (j: Job) => /^[1-9]\d?$/.test(j.keys.get('timeout-minutes') ?? '');
  check('SW-runner', J(w.jobs.map(j => j.id)) === J(['check', 'sign']) && w.jobs.every(j => j.keys.get('runs-on') === 'ubuntu-24.04' && minutes(j))
    && J([...checkJob.keys.keys()]) === J(['runs-on', 'timeout-minutes', 'steps']), J(w.jobs.map(j => [...j.keys])));
  check('SW-sign-waits-for-approval', J([...signJob.keys.keys()]) === J(['name', 'needs', 'runs-on', 'timeout-minutes', 'environment', 'steps'])
    && signJob.keys.get('needs') === 'check' && signJob.keys.get('environment') === 'signing' && (code.match(/\benvironment\b/g) ?? []).length === 1, J([...signJob.keys]));
  // GitHub Mobile shows the reviewer the names of the jobs, not the run-name: the job that asks carries the version and the start of the
  // hash, which `check` (it runs first) proved to be the payload's.
  check('SW-sign-job-name', signJob.keys.get('name') === 'sign ${{ inputs.version }} ${{ inputs.sha16 }}', signJob.keys.get('name') ?? 'no name');
  // `check` names no secret at all, in no step and no form.
  const checkText = J(checkJob.steps.map(s => [[...s.keys], [...s.env], [...s.with], s.run]));
  check('SW-check-has-no-secret', checkJob.steps.length > 0 && !/secrets|password|minisign|github\.token/i.test(checkText) && !/KEY/.test(checkText)); // jq's `.key` is none
  // A re-run keeps the inputs and the results of the first attempt: both jobs refuse it in their first step.
  check('SW-no-re-run', w.jobs.length === 2 && w.jobs.every(j => j.steps[0]?.name === 'Refuse a re-run' && !j.steps[0].keys.has('if') && /^\[ "\$\{GITHUB_RUN_ATTEMPT:-\}" = 1 \] \|\| \{ .*exit 1; \}\n$/.test(j.steps[0].run ?? '')));
  // Every action by its full commit SHA, the version in a comment; only checkout (without a persisted token) and upload-artifact.
  const uses = steps.filter(s => s.keys.has('uses')).map(s => s.keys.get('uses')!);
  check('SW-actions-pinned', uses.length === 2 && uses.every(u => /^actions\/(checkout|upload-artifact)@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(u))
    && (code.match(/uses:/g) ?? []).length === 2 && /^actions\/checkout@/.test(uses[0]) && /^actions\/upload-artifact@/.test(uses[1])
    && step('Check out the pinned public keys')?.with.get('persist-credentials') === 'false', J(uses));
  // No xtrace or verbose mode anywhere, no shell, default or step option that could add it, no step allowed to fail.
  check('SW-no-xtrace', !/set\s+-[a-z]*[xv]|set\s+-o\s+(xtrace|verbose)|bash\s+-[a-z]*x|BASH_XTRACEFD|SHELLOPTS|^\s*(shell|defaults|continue-on-error):/m.test(code));
  // Inputs and secrets reach a shell step only through its env: no ${{ }} inside any run block (script injection), no env dump.
  const runs = steps.map(s => s.run ?? '');
  check('SW-no-expression-in-run', steps.every(s => s.run !== null || s.keys.has('uses')) && runs.every(r => !r.includes('${{'))
    && runs.every(r => !/printenv|\benv\b|\/proc\/|declare -p|export -p|compgen|::add-mask::/.test(r)), runs.filter(r => r.includes('${{')).join(' / '));
  // The secrets: exactly the release pair, in the env of the release signing step, which runs only for that purpose.
  const secretRefs = code.match(/(?<![\w-])secrets\.\w+/g) ?? []; // any use of the secrets context (a file name such as ...-secrets.sh is none)
  const signStep = (p: 'release') => step(`Sign with the ${p} key`);
  const pairOk = (p: 'release') => {
    const s = signStep(p), P = p.toUpperCase();
    return !!s && s.keys.get('if') === `inputs.purpose == '${p}'` && J([...s.env.keys()]) === J(['KEY', 'PASSWORD', 'COMMENT'])
      && s.env.get('KEY') === `\${{ secrets.MINISIGN_${P}_KEY }}` && s.env.get('PASSWORD') === `\${{ secrets.MINISIGN_${P}_PASSWORD }}` && s.env.get('COMMENT') === COMMENT_EXPRESSION;
  };
  check('SW-secrets-per-purpose', J(secretRefs.sort()) === J(['secrets.MINISIGN_RELEASE_KEY', 'secrets.MINISIGN_RELEASE_PASSWORD'])
    && pairOk('release') && steps.filter(s => [...s.env.values()].some(v => v.includes('secrets.'))).length === 1 && !/github\.token|GITHUB_TOKEN|toJSON\(\s*secrets\s*\)/i.test(code), J(secretRefs));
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
  // The guard step of `check` lets only main and a login of the Actions variable RELEASE_SIGNERS through (no login in this repository).
  // No login may reach the run's log (public once the repository is): GitHub prints each step's env block, so the list is compared in
  // an expression and only its true/false is in the env; the step reads the ref and the login from the runner's GITHUB_REF and
  // GITHUB_TRIGGERING_ACTOR (no env block), and no line that prints names the login.
  const guard = step('Check the ref and the signer', checkJob);
  const vars = code.match(/(?<![\w-])vars\.\w+/g) ?? [];
  const guardRun = guard?.run ?? '';
  check('SW-guard-main-and-signers', at('Check the ref and the signer', checkJob) === 2 && !!guard && checkJob.steps.every(s => !s.keys.has('if')) && !guard?.keys.has('if')
    && J([...(guard?.env ?? [])]) === J([['SIGNER_LISTED', SIGNER_EXPRESSION]])
    && /^\[ "\$\{GITHUB_REF:-\}" = refs\/heads\/main \] \|\| fail /m.test(guardRun) && /^\[ "\$\{SIGNER_LISTED:-\}" = true \] \|\| fail /m.test(guardRun)
    && J(vars) === J(['vars.RELEASE_SIGNERS']) && !/github\.actor\b/.test(code) && (code.match(/triggering_actor/g) ?? []).length === 1, J([...(guard?.env ?? [])]));
  // what the step prints: the text of every echo and fail (none may expand a variable that holds or names the login)
  const printing = [...guardRun.matchAll(/\b(?:echo|fail|printf) "((?:[^"\\]|\\.)*)"/g)].map(m => m[1]);
  const envValues = steps.flatMap(st => [...st.env.values(), ...st.with.values()]);
  check('SW-guard-no-login-in-log', printing.length >= 4 && printing.every(t => !/\$\{?\w*(ACTOR|SIGNER)/.test(t)) && !/\b(set|env|printenv|declare)\b/.test(guardRun.replace(/^set -euo pipefail$/m, ''))
    && /^echo "signer ok on \$GITHUB_REF"$/m.test(guardRun) && /fail "the triggering actor is not in RELEASE_SIGNERS /.test(guardRun)
    && envValues.every(v => v === SIGNER_EXPRESSION || !/github\.(triggering_)?actor|vars\./.test(v)), printing.join(' / '));
  // The version: the form the app's trusted comment takes (RL-comment), which the sign job builds from it; any other purpose fails.
  const checkRun = step('Check the inputs', checkJob)?.run ?? '';
  check('SW-input-patterns', checkRun.includes("\npattern='^(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$'\n") && /\[\[ "\$VERSION" =~ \$pattern \]\] \|\| fail/.test(checkRun)
    && /^\[ "\$PURPOSE" = release \] \|\| fail "purpose must be release"$/m.test(checkRun) && at('Check the inputs', checkJob) === 3, checkRun);
  // The sign job hashes the file it is about to sign itself, before anything else touches it.
  const again = step('Check the file again');
  check('SW-sign-checks-the-file-again', at('Check the file again') === 1 && !again?.keys.has('if')
    && J([...(again?.env ?? [])]) === J([['PAYLOAD', '${{ inputs.payload }}'], ['SHA256', '${{ inputs.sha256 }}']]), J([...(again?.env ?? [])]));
  // The shred step: always(), right after the signing step, before the verify step and the upload.
  const shred = step('Shred the secret key file');
  check('SW-shred-always', shred?.keys.get('if') === 'always()' && /shred -u "\$RUNNER_TEMP\/sign\/key"/.test(shred.run ?? '') && /\[ ! -e "\$RUNNER_TEMP\/sign\/key" \]\n$/.test(shred.run ?? '')
    && at('Shred the secret key file') === at('Sign with the release key') + 1);
  // The verify step: against host/src/keys/<purpose>.pub of the checked-out ref, the trusted comment compared, before the upload.
  const ver = step('Verify against the pinned public key');
  check('SW-verify-before-upload', !!ver && !ver.keys.has('if') && J([...ver.env]) === J([['PURPOSE', '${{ inputs.purpose }}'], ['COMMENT', COMMENT_EXPRESSION]])
    && (ver.run ?? '').includes('pub="host/src/keys/$PURPOSE.pub"') && /minisign -V -Q -p "\$pub" -m "\$RUNNER_TEMP\/sign\/payload" -x "\$RUNNER_TEMP\/sign\/payload\.minisig"/.test(ver.run ?? '')
    && /\[ "\$trusted" = "\$COMMENT" \] \|\|/.test(ver.run ?? '') && at('Verify against the pinned public key') > at('Shred the secret key file')
    && at('Verify against the pinned public key') === signJob.steps.length - 2 && at('Check out the pinned public keys') < at('Sign with the release key'));
  // Only the signature leaves the run: one upload, the last step, the .minisig alone, kept 1 day, failing when it is not there.
  const up = signJob.steps[signJob.steps.length - 1];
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
// The trusted comment, built from the version the check job proved to be the manifest's.
const COMMENT_EXPRESSION = 'eve-cyno-desktop release stable ${{ inputs.version }}';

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
  const body = bodyOf(w, 'check', 'Check the ref and the signer');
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
  const body = bodyOf(w, 'sign', 'Check that minisign is Ubuntu\'s').split('/etc/apt/apt-mirrors.txt').join(mirrors);
  const bin = mk('origin-bin');
  fs.writeFileSync(path.join(bin, 'dpkg'), '#!/usr/bin/env bash\nif [ "$1" = -S ]; then echo "${STUB_OWNER:-minisign}: $2"; elif [ "$1" = --verify ]; then printf "%s" "${STUB_VERIFY:-}"; else exit 99; fi\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'dpkg-query'), '#!/usr/bin/env bash\n[ -n "${STUB_VERSION:-}" ] || exit 1\nprintf "%s" "$STUB_VERSION"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'apt-cache'), '#!/usr/bin/env bash\n[ "$*" = "policy minisign" ] || exit 99\nprintf "%s\\n" "$STUB_POLICY"\n', { mode: 0o755 });
  const policy = (src: string, ver = '0.11-1build2') => ['minisign:', `  Installed: ${ver}`, `  Candidate: ${ver}`, '  Version table:', ` *** ${ver} 500`, `        500 ${src} noble/universe amd64 Packages`, '        100 /var/lib/dpkg/status', '     0.10-1 500', '        500 http://ppa.launchpadcontent.net/someone/ppa/ubuntu noble/main amd64 Packages'].join('\n');
  const run = (env: Record<string, string>, list = 'http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\nhttps://security.ubuntu.com/ubuntu/\tpriority:3\n') => {
    fs.writeFileSync(mirrors, list);
    return bashStep(body, { PATH: `${bin}:/usr/bin:/bin`, STUB_VERSION: '0.11-1build2', STUB_POLICY: policy('http://azure.archive.ubuntu.com/ubuntu'), ...env }, dir);
  };
  const ok = [run({}), run({ STUB_POLICY: policy(`mirror+file:${mirrors}`) }), run({ STUB_POLICY: policy('https://security.ubuntu.com/ubuntu') }),
    // a hosted runner on AWS: Canonical's regional mirror, as the source itself and in the mirror list
    run({ STUB_POLICY: policy('http://us-east-1.ec2.archive.ubuntu.com/ubuntu') }), run({ STUB_POLICY: policy(`mirror+file:${mirrors}`) }, 'http://us-west-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:1\nhttps://archive.ubuntu.com/ubuntu/\tpriority:2\n')];
  check('SW-run-minisign-origin-accepts', ok.every(r => r.code === 0 && /^minisign 0\.11-1build2 \(minisign [0-9.]+\) from the Ubuntu archive: /m.test(r.out)), ok.map(r => `${r.code} ${r.out}`).join(' / '));
  const bad: [string, Ran, RegExp][] = [
    ['a PPA', run({ STUB_POLICY: policy('http://ppa.launchpadcontent.net/someone/ppa/ubuntu') }), /comes from http:\/\/ppa\.launchpadcontent\.net/],
    ['a look-alike host', run({ STUB_POLICY: policy('http://archive.ubuntu.com.example.net/ubuntu') }), /not the Ubuntu archive/],
    ['a look-alike of the AWS mirror', run({ STUB_POLICY: policy('http://us-east-1.ec2.archive.ubuntu.com.example.net/ubuntu') }), /not the Ubuntu archive/],
    ['an AWS mirror on another host', run({ STUB_POLICY: policy('http://us-east-1.ec2.archive.example.net/ubuntu') }), /not the Ubuntu archive/],
    ['an AWS name with a dot missing', run({ STUB_POLICY: policy('http://us-east-1.ec2xarchive.ubuntu.com/ubuntu') }), /not the Ubuntu archive/],
    ['an AWS name with two labels', run({ STUB_POLICY: policy('http://a.b.ec2.archive.ubuntu.com/ubuntu') }), /not the Ubuntu archive/],
    ['an AWS look-alike in the mirror list', run({ STUB_POLICY: policy(`mirror+file:${mirrors}`) }, 'http://us-east-1.ec2.archive.ubuntu.com.example.net/ubuntu/\n'), /mirror list names http:\/\/us-east-1\.ec2\.archive\.ubuntu\.com\.example\.net/],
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
const sha256 = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');
// A release manifest of that version, as release-assemble.mjs writes it.
const manifestOf = (version: string, extra: Record<string, unknown> = {}): Buffer => Buffer.from(JSON.stringify({ schema: 1, channel: 'stable', version, released: '2026-10-23T12:00:00Z', notes: 'selftest',
  files: { 'linux-x64': { url: `${RELEASE_URL_PREFIX}${version}/EVE-Cyno.AppImage`, sha256: 'ab'.repeat(32), size: 1234 } }, ...extra }, null, 2) + '\n');

// The guards both jobs start with, and the head of main read from a throwaway repository over file://.
function headRuns(w: Workflow): void {
  const attempts = ['check', 'sign'].map(id => {
    const body = bodyOf(w, id, 'Refuse a re-run');
    return [bashStep(body, { GITHUB_RUN_ATTEMPT: '1' }, mk('attempt')), ...['2', '', undefined].map(a => bashStep(body, { GITHUB_RUN_ATTEMPT: a }, mk('attempt')))];
  });
  check('SW-run-refuses-a-re-run', attempts.every(([first, ...again]) => first.code === 0 && again.every(r => r.code === 1 && /::error::this is attempt (2|\?) of the run; .*start a new run/.test(r.out))),
    attempts.flat().map(r => `${r.code} ${r.out}`).join(' / '));
  const origin = mk('origin-repos', 'eve-cyno', 'desktop.git');
  const git = (...a: string[]) => {
    const r = cp.spawnSync('git', ['-C', origin, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: mk('git-home') } });
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'one'); const old = git('rev-parse', 'HEAD');
  git('commit', '-q', '--allow-empty', '-m', 'two'); const head = git('rev-parse', 'HEAD');
  const body = bodyOf(w, 'check', 'Check that the run is on the head of main');
  const run = (o: { ref?: string; sha?: string; repo?: string } = {}) => bashStep(body, { GITHUB_REF: o.ref ?? 'refs/heads/main', GITHUB_SHA: o.sha ?? head,
    GITHUB_SERVER_URL: `file://${path.join(TMP, 'origin-repos')}`, GITHUB_REPOSITORY: o.repo ?? 'eve-cyno/desktop' }, mk('head'));
  const ok = run();
  check('SW-run-head-accepts', ok.code === 0 && ok.out === `commit ${head} is the head of main\n`, `${ok.code} ${ok.out}`);
  const bad: [string, Ran, RegExp][] = [
    ['an old head', run({ sha: old }), new RegExp(`::error::the run's commit ${old} is no longer the head of main \\(${head}\\)`)],
    ['another ref', run({ ref: 'refs/heads/other' }), /::error::this workflow runs only on main, not on refs\/heads\/other/],
    ['no commit', run({ sha: '' }), /::error::the run names no commit/],
    ['an unreadable repository', run({ repo: 'eve-cyno/none' }), /::error::the head of main could not be read/],
  ];
  const wrong = bad.filter(([, r, re]) => !(r.code === 1 && re.test(r.out)));
  check('SW-run-head-refuses', wrong.length === 0, wrong.map(([n, r]) => `${n}: ${r.code} ${r.out}`).join(' / '));
}

function inputCheckRuns(w: Workflow): void {
  const body = bodyOf(w, 'check', 'Check the inputs');
  type In = { purpose?: string; version?: string; sha?: string; sha16?: string; request?: string; payload?: string };
  const run = (data: Buffer, o: In = {}) => {
    const temp = mk(`runner-${crypto.randomBytes(4).toString('hex')}`);
    const sha = o.sha ?? sha256(data);
    const r = bashStep(body, { PURPOSE: o.purpose ?? 'release', VERSION: o.version ?? '0.1.0', PAYLOAD: o.payload ?? data.toString('base64'), SHA256: sha, SHA16: o.sha16 ?? sha.slice(0, 16),
      REQUEST: o.request ?? 'a1b2c3d4e5f60718293a4b5c', RUNNER_TEMP: temp }, temp);
    const f = path.join(temp, 'check', 'payload');
    return { ...r, payload: fs.existsSync(f) ? fs.readFileSync(f) : null, mode: fs.existsSync(path.join(temp, 'check')) ? fs.statSync(path.join(temp, 'check')).mode & 0o777 : -1 };
  };
  const data = crypto.randomBytes(1000), max = crypto.randomBytes(65_536), other = sha256(max);
  const good = [run(data), run(max, { version: '10.200.3000' })];
  check('SW-run-check-accepts', good.every(r => r.code === 0) && good[0].payload?.equals(data) === true && good[1].payload?.equals(max) === true && good[0].mode === 0o700
    && good[0].out.includes(`payload: 1000 bytes, sha256 ${sha256(data)}`), good.map(r => `${r.code} ${r.out}`).join(' / '));
  const VERSION = /::error::version must be x\.y\.z, as the app reads it$/m, SHA = /::error::sha256 must be 64 lower-case hex characters$/m;
  const bad: [string, ReturnType<typeof run>, RegExp][] = [
    ['leading zero', run(data, { version: '01.1.0' }), VERSION],
    ['pre-release', run(data, { version: '0.1.0-rc.1' }), VERSION],
    ['trailing space', run(data, { version: '0.1.0 ' }), VERSION],
    ['second line', run(data, { version: '0.1.0\n9.9.9' }), VERSION],
    ['no version', run(data, { version: '' }), VERSION],
    // the plugin index is signed only in eve-cyno/plugins: purpose index is refused like any other
    ['purpose index', run(data, { purpose: 'index' }), /::error::purpose must be release$/m],
    ['other purpose', run(data, { purpose: 'other' }), /::error::purpose must be release$/m],
    ['short request', run(data, { request: 'abc' }), /request must be/],
    ['request with a space', run(data, { request: 'a1b2c3d4e5f60718 $(id)' }), /request must be/],
    ['no hash', run(data, { sha: '' }), SHA],
    ['an upper-case hash', run(data, { sha: sha256(data).toUpperCase() }), SHA],
    ['the hash of another file', run(data, { sha: other }), new RegExp(`::error::the payload's SHA-256 is ${sha256(data)}, not ${other}`)],
    // the run's name shows sha16: another file's start there would make the approver compare the wrong thing
    ['another start of the hash', run(data, { sha16: other.slice(0, 16) }), /::error::sha16 is not the first 16 characters of sha256$/m],
    ['a short start of the hash', run(data, { sha16: sha256(data).slice(0, 8) }), /::error::sha16 is not the first 16 characters of sha256$/m],
    ['no start of the hash', run(data, { sha16: '' }), /::error::sha16 is not the first 16 characters of sha256$/m],
    ['not base64', run(data, { payload: '@@@@' }), /not base64/],
    ['base64 on two lines', run(data, { payload: `${data.toString('base64').slice(0, 76)}\n${data.toString('base64').slice(76)}` }), /not base64/],
    ['empty payload', run(data, { payload: '' }), /not base64/],
    ['over 64 KiB', run(crypto.randomBytes(65_537)), /65537 bytes; it must be 1 to 65536/],
  ];
  const wrong = bad.filter(([, r, re]) => !(r.code !== 0 && re.test(r.out)));
  check('SW-run-check-refuses', wrong.length === 0, wrong.map(([n, r]) => `${n}: ${r.code} ${r.out}`).join(' / '));
}

// The last step of `check`: the manifest must be of the version in the run's name, and the summary says what is about to be signed.
function summaryRuns(w: Workflow): void {
  if (cp.spawnSync('jq', ['--version']).status !== 0) { check('SW-run-summary', false, 'jq is not installed here (GitHub\'s runners have it)'); return; }
  const body = bodyOf(w, 'check', 'Check the manifest and write the summary');
  const sha = 'c'.repeat(64), commit = 'd'.repeat(40);
  const run = (payload: Buffer, version = '0.1.0') => {
    const temp = mk(`summary-${crypto.randomBytes(4).toString('hex')}`), out = path.join(temp, 'summary.md');
    mk(path.basename(temp), 'check');
    fs.writeFileSync(path.join(temp, 'check', 'payload'), payload);
    fs.writeFileSync(out, '');
    const r = bashStep(body, { VERSION: version, SHA256: sha, REQUEST: 'a1b2c3d4e5f60718', GITHUB_SHA: commit, GITHUB_STEP_SUMMARY: out, RUNNER_TEMP: temp }, temp);
    return { ...r, summary: fs.readFileSync(out, 'utf8') };
  };
  const ok = run(manifestOf('0.1.0'));
  check('SW-run-summary', ok.code === 0 && ['0.1.0', sha, 'a1b2c3d4e5f60718', commit, 'linux-x64', 'ab'.repeat(32), '1234 bytes'].every(t => ok.summary.includes(t)), `${ok.code} ${ok.out} ${ok.summary}`);
  const VER = /::error::the payload is not one manifest of version 0\.1\.0$/m, FILES = /::error::the manifest's files are not a platform, a SHA-256 and a size each$/m;
  const file = (o: Record<string, unknown>, key = 'linux-x64') => manifestOf('0.1.0', { files: { [key]: { url: 'x', sha256: 'ab'.repeat(32), size: 1, ...o } } });
  const bad: [string, ReturnType<typeof run>, RegExp][] = [
    ['another version', run(manifestOf('0.1.1')), VER],
    ['no JSON', run(Buffer.from('hello\n')), VER],
    ['no version', run(Buffer.from('{"files":{}}\n')), VER],
    ['two documents', run(Buffer.concat([manifestOf('0.1.1'), manifestOf('0.1.0')])), VER],
    ['no files', run(manifestOf('0.1.0', { files: {} })), FILES],
    ['a hash that is text', run(file({ sha256: '`[x](https://example.invalid)' })), FILES],
    ['a size that is text', run(file({ size: '1' })), FILES],
    ['a platform that is text', run(file({}, 'linux\n## approved')), FILES],
  ];
  const wrong = bad.filter(([, r, re]) => !(r.code === 1 && re.test(r.out) && r.summary === ''));
  check('SW-run-manifest-refuses', wrong.length === 0, wrong.map(([n, r]) => `${n}: ${r.code} ${r.out} ${r.summary}`).join(' / '));
}

// The first work of `sign`: the file it signs is hashed again there.
function fileAgainRuns(w: Workflow): void {
  const body = bodyOf(w, 'sign', 'Check the file again');
  const data = manifestOf('0.1.0');
  const run = (sha: string) => {
    const temp = mk(`again-${crypto.randomBytes(4).toString('hex')}`), f = path.join(temp, 'sign', 'payload');
    const r = bashStep(body, { PAYLOAD: data.toString('base64'), SHA256: sha, RUNNER_TEMP: temp }, temp);
    return { ...r, same: fs.existsSync(f) && fs.readFileSync(f).equals(data), mode: fs.existsSync(path.dirname(f)) ? fs.statSync(path.dirname(f)).mode & 0o777 : -1 };
  };
  const ok = run(sha256(data)), bad = run('e'.repeat(64));
  check('SW-run-file-again', ok.code === 0 && ok.same && ok.mode === 0o700 && bad.code === 1 && bad.out.includes(`::error::the payload's SHA-256 is ${sha256(data)}, not ${'e'.repeat(64)}`), `${ok.code} ${ok.out} / ${bad.code} ${bad.out}`);
}

// The signing, shredding and verifying steps with a throwaway encrypted key (minisign -G, passphrase on stdin) and a minisign wrapper
// that records every argv and what minisign -S reads on stdin.
function signStepRuns(w: Workflow): void {
  const real = cp.spawnSync('bash', ['-c', 'command -v minisign'], { encoding: 'utf8' }).stdout.trim();
  if (!real) { console.log('SKIP SW-run-sign-steps: minisign is not installed here (the static checks above still ran)'); return; }
  const body = (n: string) => bodyOf(w, 'sign', n);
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
  // A runner: the file check of this job made sign/ and the payload; the workspace holds the checkout's host/src/keys/release.pub.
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

const RUN_ID = 4242, RUN_NUMBER = 17, DECOY_ID = 9001, OPEN_ID = 3131;
const HEAD = '1a2b3c4d'.padEnd(40, '0'); // the head of the public repository's main, as the stub answers it
const SYNCED = ['.github/workflows/sign.yml', 'host/src/keys/release.pub', 'host/src/keys/release-standby.pub']; // must equal the checkout's
// The stub gh: answers only the calls release-sign.sh makes, each with -R eve-cyno/desktop; anything else exits 9x. Its run list shows a
// newer decoy run of another request first; asking it about any run but this request's (RUN_ID) fails. The run appears on the second
// list call and is in progress on the first API read of it, which gives the run's name, workflow path, branch, event and commit. Its name
// is the workflow's own run-name (STUB_RUN_NAME) filled in from the dispatched inputs, as GitHub does it. STUB_WAITING reads (or "always")
// answer "waiting" (for the approval) before the run ends; STUB_API_FAILS reads (or "always") fail first, then STUB_BAD_READS reads (or
// "always") answer something that is no run. STUB_PENDING reads answer "pending". The list before the dispatch holds completed runs, and
// one more run with the status STUB_OPEN; STUB_APPROVALS is the answer about the approvals. STUB_RUN_NUMBER is the run's number as JSON
// (empty: the run object has none). STUB_APPROVALS_FAILS reads of the approvals (or "always") fail first, with an approval in their
// output that must not count; then STUB_APPROVALS_BAD reads (or "always") answer no list. STUB_DOWNLOAD_FAILS downloads (or "always")
// fail first and leave a part of the artifact behind; a download into a folder that is not empty is refused.
const STUB = `#!/usr/bin/env bash
set -u
st=$STUB_STATE
printf '%s\\n' "$*" >> "$st/calls"
[[ " $* " == *" -R eve-cyno/desktop "* || "$1 $2" == "api repos/eve-cyno/desktop/"* ]] || { echo "stub: no eve-cyno/desktop" >&2; exit 97; }
title() { node -e 'const i = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.stdout.write(process.env.STUB_RUN_NAME.replace(/\\$\\{\\{ inputs\\.(\\w+) \\}\\}/g, (_, k) => i[k] ?? ""))' "$st/inputs.json"; }
count() { n=$(( $(cat "$st/$1" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$st/$1"; echo "$n"; }
among() { [ "$2" = always ] || [ "$(count "$1")" -le "$2" ]; } # among <counter> <n|always>: this call is one of the first n
case "$1 $2" in
  "workflow run")
    [ "$*" = "workflow run sign.yml -R eve-cyno/desktop --ref main --json" ] || { echo "stub: unexpected dispatch: $*" >&2; exit 96; }
    cat > "$st/inputs.json"
    [ -z "\${STUB_DISPATCH_FAIL:-}" ] || { echo "$STUB_DISPATCH_FAIL" >&2; exit 1; }
    if [ -n "\${STUB_PRINT_URL:-}" ]; then echo "https://github.com/eve-cyno/desktop/actions/runs/${RUN_ID}"; else echo "Created workflow_dispatch event for sign.yml at main"; fi ;;
  "run list")
    if [ "$*" = "run list -R eve-cyno/desktop --workflow sign.yml --limit 100 --json databaseId,displayTitle,status" ]; then
      [ ! -e "$st/inputs.json" ] || { echo "stub: the open runs are asked for after the dispatch" >&2; exit 95; }
      [ -z "\${STUB_OPEN_FAIL:-}" ] || { echo "HTTP 502" >&2; exit 1; }
      [ -z "\${STUB_OPEN_RAW:-}" ] || { echo "$STUB_OPEN_RAW"; exit 0; }
      past='{"databaseId":${DECOY_ID},"displayTitle":"sign 0.0.9 0123456789abcdef 0123456789abcdef01234567","status":"completed"}'
      if [ -n "\${STUB_OPEN:-}" ]; then echo "[$past,{\\"databaseId\\":${OPEN_ID},\\"displayTitle\\":\\"sign 0.1.0 fedcba9876543210 fedcba9876543210fedcba98\\",\\"status\\":\\"$STUB_OPEN\\"}]"; else echo "[$past]"; fi
      exit 0
    fi
    [ "$*" = "run list -R eve-cyno/desktop --workflow sign.yml --event workflow_dispatch --limit 50 --json databaseId,displayTitle" ] || exit 96
    n=$(count lists)
    decoy='{"databaseId":${DECOY_ID},"displayTitle":"sign 0.1.0 0123456789abcdef 0123456789abcdef01234567"}'
    mine="{\\"databaseId\\":${RUN_ID},\\"displayTitle\\":\\"$(title)\\"}"
    if [ -n "\${STUB_NO_RUN:-}" ] || [ "$n" -lt 2 ]; then echo "[$decoy]"
    elif [ -n "\${STUB_TWICE:-}" ]; then echo "[$decoy,$mine,$mine]"
    else echo "[$decoy,$mine]"; fi ;;
  "api repos/eve-cyno/desktop/actions/runs/${RUN_ID}")
    [ $# -eq 2 ] || exit 96
    f=\${STUB_API_FAILS:-0}
    if [ "$f" = always ] || [ "$(count reads)" -le "$f" ]; then echo "HTTP 502" >&2; exit 1; fi
    b=\${STUB_BAD_READS:-0}
    if [ "$b" != 0 ]; then
      k=$(count bad)
      if [ "$b" = always ] || [ "$k" -le "$b" ]; then
        case $((k % 5)) in 0) echo '<html>' ;; 1) ;; 2) echo null ;; 3) echo '{"message":"Server Error"}' ;; 4) echo '{"path":".github/workflows/sign.yml","status":"waiting"}' ;; esac
        exit 0
      fi
    fi
    if [ "$(cat "$st/pending" 2>/dev/null || echo 0)" -lt "\${STUB_PENDING:-0}" ]; then held=$(count pending); else held=; fi
    if [ -n "$held" ]; then n=1; else n=$(count views); fi
    title="\${STUB_VIEW_TITLE:-$(title)}"
    # GitHub creates the run under the workflow's own name and sets the run-name a little later: STUB_PLACEHOLDER_VIEWS reads (or
    # "always") answer "sign", queued; STUB_PLACEHOLDER_DONE answers "sign", completed.
    p=\${STUB_PLACEHOLDER_VIEWS:-0}
    if [ "$p" = always ] || { [ "$p" != always ] && [ "$n" -le "$p" ]; }; then title=sign; n=0; fi
    [ -z "\${STUB_PLACEHOLDER_DONE:-}" ] || { title=sign; n=9; }
    num=\${STUB_RUN_NUMBER-${RUN_NUMBER}}
    rest="\${num:+\\"run_number\\":$num,}\\"display_title\\":\\"$title\\",\\"name\\":\\"sign\\",\\"path\\":\\"\${STUB_PATH:-.github/workflows/sign.yml}\\",\\"head_branch\\":\\"\${STUB_BRANCH:-main}\\",\\"event\\":\\"\${STUB_EVENT:-workflow_dispatch}\\",\\"head_sha\\":\\"\${STUB_RUN_SHA:-${HEAD}}\\",\\"created_at\\":\\"\${STUB_CREATED_AT:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}\\",\\"id\\":${RUN_ID}"
    [ "$p" = always ] || [ "$n" = 0 ] || n=$((n - p))
    if [ -n "$held" ]; then echo "{\\"status\\":\\"pending\\",\\"conclusion\\":null,$rest}"
    elif [ "$n" = 0 ]; then echo "{\\"status\\":\\"queued\\",\\"conclusion\\":null,$rest}"
    elif [ "$n" -lt 2 ]; then echo "{\\"status\\":\\"in_progress\\",\\"conclusion\\":null,$rest}"
    elif [ "\${STUB_WAITING:-0}" = always ] || [ "$n" -lt $((2 + \${STUB_WAITING:-0})) ]; then echo "{\\"status\\":\\"waiting\\",\\"conclusion\\":null,$rest}"
    else echo "{\\"status\\":\\"completed\\",\\"conclusion\\":\\"\${STUB_CONCLUSION:-success}\\",$rest}"; fi ;;
  "api repos/eve-cyno/desktop/actions/runs/${RUN_ID}/approvals")
    [ $# -eq 2 ] || exit 96
    if among approvals-failed "\${STUB_APPROVALS_FAILS:-0}"; then echo "$STUB_APPROVALS"; echo "HTTP 502" >&2; exit 1; fi
    if among approvals-bad "\${STUB_APPROVALS_BAD:-0}"; then
      case $(( $(count approvals-shape) % 4 )) in 0) echo null ;; 1) echo '<html>' ;; 2) ;; 3) echo '{"message":"Server Error"}' ;; esac
      exit 0
    fi
    echo "$STUB_APPROVALS" ;;
  "api repos/eve-cyno/desktop/git/ref/heads/main")
    [ $# -eq 2 ] || exit 96
    [ -z "\${STUB_NO_HEAD:-}" ] || { echo "HTTP 404" >&2; exit 1; }
    echo "{\\"ref\\":\\"refs/heads/main\\",\\"object\\":{\\"sha\\":\\"\${STUB_HEAD:-${HEAD}}\\",\\"type\\":\\"commit\\"}}" ;;
  "api repos/eve-cyno/desktop/contents/"*"?ref=${HEAD}")
    [ "$3 $4" = "-H Accept: application/vnd.github.raw+json" ] && [ $# -eq 4 ] || exit 96
    f=\${2#api }; f=\${f#repos/eve-cyno/desktop/contents/}; f=\${f%%\\?*}
    [ "$f" != "\${STUB_MISSING:-}" ] || { echo "HTTP 404" >&2; exit 1; }
    cat "$STUB_ROOT/$f"
    [ "$f" != "\${STUB_DIFFERS:-}" ] || echo "# another line" ;;
  "run cancel")
    [ "$*" = "run cancel ${RUN_ID} -R eve-cyno/desktop" ] || exit 96
    [ -z "\${STUB_CANCEL_FAIL:-}" ] || { echo "HTTP 409" >&2; exit 1; } ;;
  "api "*) echo "stub: run $2 is not this request's run" >&2; exit 98 ;;
  "run download")
    [ "$3" = "${RUN_ID}" ] || { echo "stub: run $3 is not this request's run" >&2; exit 98; }
    [ "$4 $5 $6 $7 $8" = "-R eve-cyno/desktop -n signature -D" ] && [ $# -eq 9 ] || exit 96
    [ -d "$9" ] && [ -z "$(ls -A "$9")" ] || { echo "stub: the folder of the download is not empty" >&2; exit 96; }
    if among downloads-failed "\${STUB_DOWNLOAD_FAILS:-0}"; then echo part > "$9/part"; echo "HTTP 502" >&2; exit 1; fi
    cp "$STUB_SIG" "$9/payload.minisig"
    [ -z "\${STUB_RACE:-}" ] || echo "a signature written meanwhile" > "$STUB_RACE"
    [ -z "\${STUB_EXTRA_FILE:-}" ] || echo extra > "$9/notes.txt" ;;
  *) echo "stub: unexpected gh call: $*" >&2; exit 99 ;;
esac
`;

// What GitHub answers about a run's approvals: one object for each answer of a person.
const approval = (state: string, ...environments: string[]): string => J([{ state, comment: '', environments: environments.map(name => ({ id: 1, name })), user: { login: 'someone' } }]);
type SignRun = { code: number | null; out: string; err: string; calls: string[]; inputs: Record<string, string> | null; dir: string; sig: Buffer | null; left: string[] };
async function signScriptChecks(w: Workflow): Promise<void> {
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
  const go = (o: { dir?: string; name?: string; bytes?: Buffer; purpose?: string; comment?: string; sig?: string; args?: string[]; env?: Record<string, string>; pre?: (dir: string, file: string) => void; script?: string; signal?: NodeJS.Signals } = {}): SignRun => {
    const i = ++n, dir = o.dir ?? mk(`sign-${i}`), state = mk(`state-${i}`), file = path.join(dir, o.name ?? 'latest.json');
    fs.writeFileSync(file, o.bytes ?? manifest);
    const sigFile = path.join(state, 'stub.minisig');
    fs.writeFileSync(sigFile, o.sig ?? signRelease(o.bytes ?? manifest, o.comment ?? RCOMMENT));
    o.pre?.(dir, file);
    // With `signal`: that signal goes to the script alone after 3 s, its output still open.
    const kill = "const c = require('child_process').spawn(process.argv[2], process.argv.slice(3), { stdio: 'inherit' }); setTimeout(() => c.kill(process.argv[1]), 3000); c.on('exit', (code, sig) => { console.error('exit ' + (sig ?? code)); process.exit(code ?? 99); });";
    const script = o.script ?? SCRIPT;
    const r = cp.spawnSync(o.signal ? process.execPath : script, [...(o.signal ? ['-e', kill, o.signal, script] : []), path.relative(dir, file), o.purpose ?? 'release', o.comment ?? RCOMMENT, ...(o.args ?? ['--test-key'])], {
      cwd: dir, encoding: 'utf8', timeout: 120_000,
      env: { PATH, HOME: mk(`home-${i}`), TMPDIR: scratch, LANG: 'C.UTF-8', STUB_STATE: state, STUB_SIG: sigFile, STUB_ROOT: ROOT, STUB_RUN_NAME: w.top.get('run-name')?.value ?? '', STUB_APPROVALS: approval('approved', 'signing'), RELEASE_SIGN_POLL_SECONDS: '0', RELEASE_SIGN_FIND_SECONDS: '5', ...(o.env ?? {}) },
    });
    const read = (f: string) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
    let inputs: Record<string, string> | null = null;
    try { inputs = JSON.parse(read(path.join(state, 'inputs.json'))); } catch { /* no dispatch */ }
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '', calls: read(path.join(state, 'calls')).split('\n').filter(Boolean), inputs, dir,
      sig: fs.existsSync(`${file}.minisig`) ? fs.readFileSync(`${file}.minisig`) : null, left: fs.readdirSync(dir).sort() };
  };
  const named = (r: SignRun) => r.calls.length > 0 && r.calls.every(c => `${c} `.includes(' -R eve-cyno/desktop ') || c.startsWith('api repos/eve-cyno/desktop/'));
  const nothing = (r: SignRun, name = 'latest.json') => r.sig === null && J(r.left) === J([name]);
  const failWith = (r: SignRun, re: RegExp) => r.code === 1 && re.test(r.err) && !r.out.includes('SIGNED');

  // The happy path (release): the request it dispatched, the run it found by its name past a newer decoy, the waits, the verified file.
  const ok = go();
  const relKey = parsePublicKey(fs.readFileSync(path.join(TEST_KEYS, 'test-release.pub'), 'utf8'));
  const v = ok.sig ? verifyMinisign(manifest, ok.sig.toString('utf8'), [relKey]) : null;
  check('SG-happy-release', ok.code === 0 && v?.ok === true && v.trusted === RCOMMENT && J(ok.left) === J(['latest.json', 'latest.json.minisig'])
    && ok.out.includes(`SIGNED latest.json.minisig (release key ${relKey.keyId}, run ${RUN_ID}, trusted comment "${RCOMMENT}")`) && ok.out.includes('NOTE --test-key'), `${ok.code} ${ok.out} ${ok.err}`);
  // The inputs are exactly those the workflow declares (GitHub refuses any other set), and carry the file's own version and hash.
  const declared = (w.top.get('on')?.body ?? []).map(l => /^ {6}([\w-]+):$/.exec(l)?.[1]).filter((x): x is string => !!x);
  const sum = sha256(manifest);
  check('SG-dispatch-inputs', ok.inputs !== null && declared.length === 6 && J(Object.keys(ok.inputs).sort()) === J([...declared].sort()) && ok.inputs.purpose === 'release'
    && ok.inputs.version === VERSION && ok.inputs.sha256 === sum && ok.inputs.sha16 === sum.slice(0, 16) && Buffer.from(ok.inputs.payload, 'base64').equals(manifest) && /^[0-9a-f]{24}$/.test(ok.inputs.request), J(ok.inputs));
  // The calls in order: the dispatch on main; the list until its run shows (a newer decoy of another request is listed first and never
  // asked about: the stub fails any call for it); the run read through the API until it completes; the download.
  const list = 'run list -R eve-cyno/desktop --workflow sign.yml --event workflow_dispatch --limit 50 --json databaseId,displayTitle';
  const view = `api repos/eve-cyno/desktop/actions/runs/${RUN_ID}`, open = 'run list -R eve-cyno/desktop --workflow sign.yml --limit 100 --json databaseId,displayTitle,status';
  const sync = ['api repos/eve-cyno/desktop/git/ref/heads/main', ...SYNCED.map(f => `api repos/eve-cyno/desktop/contents/${f}?ref=${HEAD} -H Accept: application/vnd.github.raw+json`)];
  const dispatched = (r: SignRun) => r.calls.some(c => c.startsWith('workflow run')), cancels = (r: SignRun) => r.calls.filter(c => c === `run cancel ${RUN_ID} -R eve-cyno/desktop`).length;
  check('SG-finds-its-run', named(ok) && ok.calls.length === 12 && J(ok.calls.slice(0, 11)) === J([...sync, open, 'workflow run sign.yml -R eve-cyno/desktop --ref main --json', list, list, view, view, `${view}/approvals`])
    && ok.calls[11].startsWith(`run download ${RUN_ID} -R eve-cyno/desktop -n signature -D `) && ok.out.includes(`RUN ${RUN_ID} (gh run view ${RUN_ID} -R eve-cyno/desktop)`), J(ok.calls));
  // A newer gh prints the run's URL: that run is used (its name, workflow, branch and event still checked), with no list call.
  const url = go({ env: { STUB_PRINT_URL: '1' } });
  check('SG-happy-run-url', url.code === 0 && url.sig !== null && !url.calls.includes(list) && url.calls[5] === 'workflow run sign.yml -R eve-cyno/desktop --ref main --json'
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
    && failWith(doneUnnamed, /FAIL run \d+ is not the run this request started/) && /the run is named "sign", not "sign 0\.1\.0 [0-9a-f]{16} [0-9a-f]{24}"/.test(doneUnnamed.err) && nothing(doneUnnamed),
    `${never.err.trim()} (${neverMs} ms) / ${doneUnnamed.err.trim()}`);
  // The run must be sign.yml's, on main, started by workflow_dispatch (checked on every read of it, whichever way it was found).
  const offMain = go({ env: { STUB_BRANCH: 'wt/b5a' } }), byPush = go({ env: { STUB_EVENT: 'push' } }), otherFlow = go({ env: { STUB_PATH: '.github/workflows/other.yml' } });
  const offMainUrl = go({ env: { STUB_BRANCH: 'main-x', STUB_PRINT_URL: '1' } });
  check('SG-run-is-sign-on-main', failWith(offMain, /the run is on wt\/b5a, not main/) && nothing(offMain) && failWith(byPush, /the run was started by push, not workflow_dispatch/) && nothing(byPush)
    && failWith(otherFlow, /the run is of \.github\/workflows\/other\.yml, not \.github\/workflows\/sign\.yml/) && nothing(otherFlow)
    && failWith(offMainUrl, /the run is on main-x, not main/) && nothing(offMainUrl) && [offMain, byPush, otherFlow, offMainUrl].every(r => !r.calls.some(c => c.startsWith('run download'))),
    [offMain, byPush, otherFlow, offMainUrl].map(r => r.err.trim()).join(' / '));
  // A run left alone is not cancelled, so the script names the one this request started: its approval may still be asked for.
  const leftAlone = /WARN a run named "sign 0\.1\.0 [0-9a-f]{16} [0-9a-f]{24}" may still ask for the approval: reject it/;
  check('SG-left-alone-is-named', [offMain, byPush, otherFlow, offMainUrl, doneUnnamed].every(r => leftAlone.test(r.err) && cancels(r) === 0), [offMain, byPush, otherFlow, offMainUrl, doneUnnamed].map(r => r.err.trim()).join(' / '));
  const runFailed = go({ env: { STUB_CONCLUSION: 'failure' } });
  const noArt = go({ env: { STUB_DOWNLOAD_FAILS: 'always' } });
  const lost = go({ env: { STUB_NO_RUN: '1', RELEASE_SIGN_FIND_SECONDS: '0' } });
  // What signs is what is public: before the dispatch, sign.yml and both pinned keys on the public main equal this checkout's, byte for byte.
  const drift = SYNCED.map(f => go({ env: { STUB_DIFFERS: f } })), gone = go({ env: { STUB_MISSING: SYNCED[2] } }), noHead = go({ env: { STUB_NO_HEAD: '1' } }), badHead = go({ env: { STUB_HEAD: 'main' } });
  check('SG-public-main-is-this-checkout', drift.every((r, i) => failWith(r, /differs from this checkout/) && r.err.includes(SYNCED[i]) && !dispatched(r) && nothing(r))
    && [gone, noHead, badHead].every(r => failWith(r, /could not be read/) && !dispatched(r) && nothing(r)), [...drift, gone, noHead, badHead].map(r => r.err.trim()).join(' / '));
  // The approval: one line to compare with the phone, printed once and only when the run is known to be this request's; one line when the
  // run starts to wait; the signature after it.
  const approved = go({ env: { STUB_WAITING: '3' } });
  const lines = (r: SignRun, re: RegExp) => r.out.split('\n').filter(l => re.test(l));
  const approveLine = (r: SignRun) => `APPROVE ON THE PHONE   sign #${RUN_NUMBER}   version ${VERSION}   sha256 ${sum.slice(0, 8)} ${sum.slice(8, 16)} ...   request ${r.inputs?.request}   commit ${HEAD.slice(0, 8)}   https://github.com/eve-cyno/desktop/actions/runs/${RUN_ID}`;
  check('SG-approve-line', approved.code === 0 && approved.sig !== null && J(lines(approved, /^APPROVE/)) === J([approveLine(approved)]) && lines(approved, /^WAITING/).length === 1
    && approved.calls.filter(c => c === view).length === 5 && cancels(approved) === 0 && lines(approved, /^DISPATCH/)[0]?.includes(sum)
    && lines(offMain, /^APPROVE/).length === 0 && lines(never, /^APPROVE/).length === 0, `${approved.code} ${approved.out} ${approved.err}`);
  // The number is the one the phone shows ("sign #17"). A run object without a valid one is an answer that could not be read: read again
  // until the deadline, never approved under a wrong number.
  const numberOf = (json: string) => go({ env: { STUB_RUN_NUMBER: json, STUB_WAITING: '1' } }), numbered = [numberOf('1'), numberOf('9007199254740991')];
  const unnumbered = ['', 'null', '"17"', '0', '-1', '1.5', '9007199254740992', '[17]'].map(num => go({ env: { STUB_RUN_NUMBER: num, RELEASE_SIGN_WAIT_SECONDS: '1' } }));
  check('SG-run-number', numbered.every((r, i) => r.code === 0 && r.sig !== null && lines(r, /^APPROVE/).length === 1 && r.out.includes(`APPROVE ON THE PHONE   sign #${['1', '9007199254740991'][i]}   version `))
    && unnumbered.every(r => failWith(r, /FAIL the signing run 4242 did not end within 1s \(it could not be read: the last \d+ reads failed\)/) && nothing(r) && lines(r, /^APPROVE/).length === 0 && cancels(r) === 1),
    [...numbered, ...unnumbered].map(r => `${r.code} ${lines(r, /^APPROVE/).join()} ${r.err.trim()}`).join(' / '));
  const rejected = go({ env: { STUB_WAITING: '2', STUB_CONCLUSION: 'failure' } });
  check('SG-rejected', failWith(rejected, new RegExp(`FAIL the signing run ${RUN_ID} ended: failure`)) && /rejected/.test(rejected.err) && nothing(rejected) && cancels(rejected) === 0
    && !rejected.calls.some(c => c.startsWith('run download')), `${rejected.code} ${rejected.err}`);
  // The run is on the commit whose files were compared: main that moved in between fails, with no line to approve, and cancels the run.
  const moved = go({ env: { STUB_RUN_SHA: 'f'.repeat(40), STUB_WAITING: 'always' } });
  check('SG-run-on-the-compared-commit', failWith(moved, /is on commit f{40}, not 1a2b3c4d0{32}/) && nothing(moved) && lines(moved, /^APPROVE/).length === 0 && cancels(moved) === 1, `${moved.err}`);
  // A run nobody waits for must not ask for an approval: a timeout and an interrupt cancel it; a cancel that fails says what to do.
  // GitHub only accepts a cancel (202) and ends the run later: the line says what was asked for, never that the run has ended.
  const cancelAsked = /CANCEL REQUESTED for run 4242: .*reject it if the phone still asks \(https:\/\/github\.com\/eve-cyno\/desktop\/actions\/runs\/4242\)/;
  const timedOut = go({ env: { STUB_WAITING: 'always', RELEASE_SIGN_WAIT_SECONDS: '5' } }); // long enough to read "waiting" on a busy machine
  const stuck = go({ env: { STUB_WAITING: 'always', RELEASE_SIGN_WAIT_SECONDS: '0', STUB_CANCEL_FAIL: '1' } });
  check('SG-timeout-cancels', failWith(timedOut, new RegExp(`FAIL the signing run ${RUN_ID} did not end within 5s \\(it is waiting\\)`)) && nothing(timedOut) && cancels(timedOut) === 1 && cancelAsked.test(timedOut.err) && !/CANCELLED/.test(timedOut.err)
    && cancels(never) === 1 && failWith(stuck, /WARN run 4242 could not be cancelled: reject it/) && cancels(stuck) === 1 && [ok, runFailed, noArt].every(r => cancels(r) === 0)
    && [offMain, byPush, otherFlow].every(r => cancels(r) === 0), `${timedOut.err} / ${never.err} / ${stuck.err}`);
  const stopped = (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).map(signal => go({ signal, env: { STUB_WAITING: 'always', RELEASE_SIGN_POLL_SECONDS: '1' } }));
  check('SG-interrupt-cancels', J(stopped.map(r => r.code)) === J([130, 143, 129]) && stopped.every(r => cancels(r) === 1 && cancelAsked.test(r.err) && nothing(r) && lines(r, /^APPROVE/).length === 1), stopped.map(r => `${r.code} ${r.err}`).join(' / '));
  // The wait lasts hours, so an outage of minutes must not end it: failed reads, and answers that are no run, are read again until the
  // deadline, which is the only limit. Such an answer is never taken for another run (which would be left alone, neither cancelled nor named).
  const flaky = go({ env: { STUB_API_FAILS: '40' } }), dead = go({ env: { STUB_API_FAILS: 'always', RELEASE_SIGN_WAIT_SECONDS: '2' } });
  const garbled = go({ env: { STUB_BAD_READS: '20' } }), noRun = go({ env: { STUB_BAD_READS: 'always', RELEASE_SIGN_WAIT_SECONDS: '2' } });
  const unread = /FAIL the signing run 4242 did not end within 2s \(it could not be read: the last \d+ reads failed\)/;
  check('SG-read-failures', [flaky, garbled].every(r => r.code === 0 && r.sig !== null && r.err === '' && cancels(r) === 0)
    && [dead, noRun].every(r => failWith(r, unread) && nothing(r) && cancels(r) === 1 && cancelAsked.test(r.err)), [flaky, garbled, dead, noRun].map(r => `${r.code} ${r.err}`).join(' / '));
  // A signature counts only when a person approved it: GitHub's own record of the run says so for the environment signing, whether or not
  // a poll saw the run waiting. Without it (the environment has no reviewer, or the record cannot be read) nothing is downloaded.
  // An answer without an approval is final: it is read once. Only a read that failed, or answered no list, is repeated, 5 times at most.
  const unapproved = ['[]', approval('rejected', 'signing'), approval('approved', 'index'), approval('approved'), '[null]'].map(a => go({ env: { STUB_APPROVALS: a } }));
  const approvalReads = (r: SignRun) => r.calls.filter(c => c === `${view}/approvals`).length, downloads = (r: SignRun) => r.calls.filter(c => c.startsWith('run download')).length;
  const noRecord = go({ env: { STUB_APPROVALS_FAILS: 'always' } }), noList = go({ env: { STUB_APPROVALS_BAD: 'always' } }), waitedFor = go({ env: { STUB_APPROVALS: '[]', STUB_WAITING: '2' } });
  check('SG-approved-by-a-person', [...unapproved, waitedFor].every(r => failWith(r, /FAIL the signing run 4242 has no approval for the environment signing: nothing written/) && nothing(r) && approvalReads(r) === 1 && downloads(r) === 0)
    && [noRecord, noList].every(r => failWith(r, /FAIL the approvals of the signing run 4242 could not be read, 5 reads failed \(gh api [^)]*\): nothing written/) && nothing(r) && approvalReads(r) === 5 && downloads(r) === 0)
    && lines(ok, /^WAITING/).length === 0 && ok.code === 0, [...unapproved, noRecord, noList, waitedFor].map(r => `${r.code} ${approvalReads(r)} ${r.err.trim()}`).join(' / '));
  const lateRecord = go({ env: { STUB_APPROVALS_FAILS: '2' } }), lateList = go({ env: { STUB_APPROVALS_FAILS: '1', STUB_APPROVALS_BAD: '3' } });
  const lateRefusal = go({ env: { STUB_APPROVALS_FAILS: '2', STUB_APPROVALS: '[]' } }); // the first answer that is read decides
  check('SG-approvals-read-again', [lateRecord, lateList].every(r => r.code === 0 && r.sig !== null && r.err === '' && downloads(r) === 1) && approvalReads(lateRecord) === 3 && approvalReads(lateList) === 5
    && failWith(lateRefusal, /has no approval for the environment signing/) && nothing(lateRefusal) && approvalReads(lateRefusal) === 3 && downloads(lateRefusal) === 0,
    [lateRecord, lateList, lateRefusal].map(r => `${r.code} ${approvalReads(r)} ${r.err.trim()}`).join(' / '));
  // One request at a time: with a run that has not ended, the phone would ask twice and the two requests would be easy to mix up.
  const openRuns = ['queued', 'pending', 'waiting', 'requested', 'in_progress'].map(st => ({ st, r: go({ env: { STUB_OPEN: st } }) }));
  const openUnread = [go({ env: { STUB_OPEN_FAIL: '1' } }), go({ env: { STUB_OPEN_RAW: '<html>' } }), go({ env: { STUB_OPEN_RAW: '{}' } }), go({ env: { STUB_OPEN_RAW: '[{"databaseId":3131}]' } })];
  check('SG-one-request-at-a-time', openRuns.every(({ st, r }) => failWith(r, new RegExp(`FAIL another run of sign\\.yml has not ended \\(${st}\\): .*https://github\\.com/eve-cyno/desktop/actions/runs/${OPEN_ID}`)) && !dispatched(r) && nothing(r))
    && openUnread.every(r => failWith(r, /FAIL the runs of sign\.yml could not be read/) && !dispatched(r) && nothing(r)), [...openRuns.map(x => x.r), ...openUnread].map(r => r.err.trim()).join(' / '));
  const held = go({ env: { STUB_PENDING: '3' } });
  check('SG-pending-is-said', held.code === 0 && held.sig !== null && lines(held, /^PENDING run 4242: /).length === 1 && lines(ok, /^PENDING/).length === 0, `${held.code} ${held.out} ${held.err}`);
  // A dispatched run that was never found cannot be cancelled: the script names it, so that its request is rejected.
  check('SG-lost-run-is-named', /WARN a run named "sign 0\.1\.0 [0-9a-f]{16} [0-9a-f]{24}" may still ask for the approval: reject it/.test(lost.err), lost.err);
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
  const cancelled = go({ env: { STUB_CONCLUSION: 'cancelled' } });
  check('SG-run-failed', failWith(runFailed, new RegExp(`FAIL the signing run ${RUN_ID} ended: failure \\(its log: gh run view ${RUN_ID} -R eve-cyno/desktop --log-failed\\)`)) && nothing(runFailed)
    && !runFailed.calls.some(c => c.startsWith('run download')) && failWith(cancelled, /ended: cancelled/) && nothing(cancelled), `${runFailed.err} / ${cancelled.err}`);
  const extra = go({ env: { STUB_EXTRA_FILE: '1' } });
  // A failed download is repeated, 5 times at most, each time into an empty folder; what was downloaded is judged once.
  const lateArt = go({ env: { STUB_DOWNLOAD_FAILS: '2' } });
  check('SG-artifact-missing', failWith(noArt, new RegExp(`FAIL the artifact "signature" of the signing run ${RUN_ID} could not be downloaded, 5 downloads failed \\(gh run download [^)]*\\): nothing written`)) && nothing(noArt) && downloads(noArt) === 5
    && failWith(extra, /holds something other than one payload\.minisig/) && nothing(extra) && downloads(extra) === 1, `${downloads(noArt)} ${noArt.err} / ${downloads(extra)} ${extra.err}`);
  check('SG-download-again', lateArt.code === 0 && lateArt.sig !== null && lateArt.err === '' && downloads(lateArt) === 3 && approvalReads(lateArt) === 1, `${lateArt.code} ${downloads(lateArt)} ${lateArt.err}`);
  const otherKey = go({ sig: signIndex(manifest, RCOMMENT) });
  const otherComment = go({ sig: signRelease(manifest, 'eve-cyno-desktop release stable 0.1.1') });
  const flipped = (() => { const s = signRelease(manifest, RCOMMENT).split('\n'); const b = Buffer.from(s[1], 'base64'); b[20] ^= 1; s[1] = b.toString('base64'); return s.join('\n'); })();
  const tampered = go({ sig: flipped });
  const product = go({ args: [] }); // no --test-key: the pinned product keys, which never made a TEST-key signature
  check('SG-other-key', failWith(otherKey, /FAIL the signature from the run: signed by a key that is not a pinned release key here/) && nothing(otherKey)
    && failWith(product, /signed by a key that is not a pinned release key here/) && nothing(product) && !product.out.includes('NOTE --test-key'), `${otherKey.err} / ${product.err}`);
  check('SG-wrong-signature', failWith(otherComment, /carries the trusted comment "eve-cyno-desktop release stable 0\.1\.1", not "eve-cyno-desktop release stable 0\.1\.0"/) && nothing(otherComment)
    && failWith(tampered, /the signature does not match the file/) && nothing(tampered) && [otherKey, otherComment, tampered].every(r => downloads(r) === 1), `${otherComment.err} / ${tampered.err}`);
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
  const twice = go({ env: { STUB_TWICE: '1' } });
  const renamed = go({ env: { STUB_VIEW_TITLE: 'sign 0.1.0 0123456789abcdef ffffffffffffffffffffffff' } });
  const refused = go({ env: { STUB_DISPATCH_FAIL: 'could not create workflow dispatch event: HTTP 422: Unexpected inputs provided (https://api.github.com/x)' } });
  check('SG-run-not-found-or-ambiguous', failWith(lost, /FAIL no run named "sign 0\.1\.0 [0-9a-f]{16} [0-9a-f]{24}" appeared within 0s/) && nothing(lost)
    && failWith(twice, /FAIL 2 runs are named "sign 0\.1\.0 [0-9a-f]{16} [0-9a-f]{24}"/) && nothing(twice) && !twice.calls.some(c => c.startsWith('run view'))
    && failWith(renamed, new RegExp(`FAIL run ${RUN_ID} is not the run this request started`)) && nothing(renamed)
    && renamed.calls.filter(c => c === `api repos/eve-cyno/desktop/actions/runs/${RUN_ID}`).length === 1 // another name fails at once, even while running
    && failWith(refused, /FAIL gh workflow run sign\.yml -R eve-cyno\/desktop --ref main did not start the run: could not create workflow dispatch event: HTTP 422/) && nothing(refused) && refused.calls.length === 6,
    [lost, twice, renamed, refused].map(r => r.err.trim()).join(' / '));
  // A dispatch that gh reports as failed may have started the run all the same (the answer was lost): the script names it, except when
  // GitHub clearly refused the request.
  const unsure = ['HTTP 502: Bad Gateway (https://api.github.com/x)', 'HTTP 408: Request Timeout', 'Post "https://api.github.com/x": net/http: TLS handshake timeout', 'HTTP 500: after 499 ms, HTTP 422 upstream']
    .map(m => go({ env: { STUB_DISPATCH_FAIL: m } }));
  check('SG-unsure-dispatch-is-named', unsure.every(r => failWith(r, /FAIL gh workflow run sign\.yml .* did not report a started run: /) && leftAlone.test(r.err) && nothing(r)) && !/WARN/.test(refused.err),
    [...unsure, refused].map(r => r.err.trim()).join(' / '));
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
  mk('stale-root', '.github', 'workflows'); fs.copyFileSync(WORKFLOW, path.join(scratchRoot, '.github', 'workflows', 'sign.yml'));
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
  const all = [ok, url, runFailed, cancelled, noArt, extra, otherKey, otherComment, tampered, product, lost, twice, renamed, refused, offMain, byPush, otherFlow, offMainUrl, late, never, doneUnnamed, ...drift, gone, noHead, approved, rejected, moved, timedOut, stuck, ...stopped, flaky, dead, garbled, noRun, ...unapproved, noRecord, noList, waitedFor, ...numbered, ...unnumbered, lateRecord, lateList, lateRefusal, lateArt, ...openRuns.map(x => x.r), ...openUnread, held, ...unsure];
  const src = fs.readFileSync(SCRIPT, 'utf8').split('\n').filter(l => !/^\s*#/.test(l));
  // A gh call is `gh <command>` outside a quoted string (messages name commands too); each has -R "$repo" right after its subcommand.
  const unquoted = (l: string) => l.replace(/"(?:[^"\\]|\\.)*"/g, '""');
  const ghLines = src.filter(l => /(^|[\s(|&;!])gh (workflow|run|api|secret|release|repo|auth|pr|issue|gist|variable)\b/.test(unquoted(l)));
  check('SG-temp-cleaned', fs.readdirSync(scratch).length === 0, fs.readdirSync(scratch).join());
  check('SG-every-gh-call-names-the-repo', all.every(named) && ghLines.length === 9 && src.includes('repo=eve-cyno/desktop')
    && ghLines.every(l => (/\bgh (workflow run sign\.yml|run list|run (download|cancel) "") -R ""/.test(unquoted(l)) && l.includes('-R "$repo"')) || /\bgh api "repos\/\$repo\//.test(l)), ghLines.join(' / '));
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
    await group('SW-run-head', () => headRuns(w));
    await group('SW-run-guard', () => guardRuns(w));
    await group('SW-run-check', () => inputCheckRuns(w));
    await group('SW-run-summary', () => summaryRuns(w));
    await group('SW-run-file-again', () => fileAgainRuns(w));
    await group('SW-run-minisign-origin', () => originRuns(w));
    await group('SW-run-sign-steps', () => signStepRuns(w));
  }
  await group('SG', () => signScriptChecks(w));
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* best effort */ }
  suite.end();
  process.exit();
}
void main();
