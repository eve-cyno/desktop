#!/usr/bin/env bash
# Signs the app's release manifest with the product release key through the signing workflow of eve-cyno/desktop
# (.github/workflows/sign.yml), from the release machine:
#   scripts/release-sign.sh <file> release "<trusted comment>" [--test-key]
# The plugin index is signed only in the publishing workflows of eve-cyno/plugins (environment index, behind a reviewer): purpose index
# is refused here before anything leaves (a usage error). Until 2026-11-20 it was a manual fallback through an index purpose of
# sign.yml, which is gone (docs/release-checklist.md, "The plugin index").
# 1. Checks the request before anything leaves this machine: the file is a regular file of 1 to 65536 bytes, and the inputs fit
#    GitHub's limit for a workflow_dispatch (65,535 characters: the file goes as base64, so about 49 KB of file at most); the trusted
#    comment has the form the app checks (`eve-cyno-desktop release stable <x.y.z>`), and the file is a release manifest the app's own
#    parser accepts, for that channel and version; <file>.minisig does not exist yet; and host/dist pins the same keys as
#    host/src/keys (a stale build would verify with old keys).
# 2. Dispatches sign.yml on main (always: the workflow signs nowhere else) with the file in base64 and a fresh random request id, finds
#    that run by its name (`sign <purpose> <request id>`, never "the latest run"), checks on every poll that it is that run of
#    .github/workflows/sign.yml on main started by workflow_dispatch, and waits for it to succeed.
# 3. Downloads the run's artifact (`signature`: one .minisig and nothing else) and verifies it with the app's own verifier (host/dist)
#    against the keys this checkout pins for that purpose (PRODUCT_KEYS, primary or standby), with exactly the trusted comment asked
#    for. Only then it writes <file>.minisig: through a temp file in the same folder, renamed without replacing anything.
# Fails closed: a step that fails stops it with a FAIL line and exit 1, and nothing is written; usage errors exit 2. It reads no secret
# (the secret release key is an Actions secret of eve-cyno/desktop) and every gh call names eve-cyno/desktop (-R, or the API path). --test-key verifies with the
# committed TEST key of that purpose instead, which only the selftests' stub signs with (selftest-sign); a real run with it always fails.
# Waits: RELEASE_SIGN_FIND_SECONDS (120) for the run to appear, RELEASE_SIGN_NAME_SECONDS (60) for a run found by its URL to get its
# name (GitHub creates it named after the workflow, "sign", and sets the run-name a few seconds later), RELEASE_SIGN_WAIT_SECONDS
# (1200) for it to end, polling every RELEASE_SIGN_POLL_SECONDS (5). Needs gh (signed in), node and a built host
# (npm --prefix host run build).
set -euo pipefail

repo=eve-cyno/desktop
here=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
root=$(dirname "$here")

usage() { echo "usage: scripts/release-sign.sh <file> release \"<trusted comment>\" [--test-key]" >&2; exit 2; }
fail() { echo "FAIL $*" >&2; exit 1; }

pos=() testkey=0
while [ $# -gt 0 ]; do
  case "$1" in
    --test-key) [ "$testkey" = 0 ] || usage; testkey=1; shift ;;
    --*) usage ;;
    *) pos+=("$1"); shift ;;
  esac
done
[ "${#pos[@]}" -eq 3 ] || usage
file=${pos[0]} purpose=${pos[1]} comment=${pos[2]}
case "$purpose" in
  release) ;;
  index) echo "release-sign.sh: the plugin index is signed only in eve-cyno/plugins (its publishing workflows, environment index); the signing workflow of eve-cyno/desktop signs the release manifest alone (docs/release-checklist.md, \"The plugin index\")" >&2; usage ;;
  *) usage ;;
esac
for v in RELEASE_SIGN_FIND_SECONDS RELEASE_SIGN_NAME_SECONDS RELEASE_SIGN_WAIT_SECONDS RELEASE_SIGN_POLL_SECONDS; do
  [[ "${!v:-0}" =~ ^[0-9]{1,5}$ ]] || { echo "$v must be a number of seconds" >&2; exit 2; }
done
find_wait=${RELEASE_SIGN_FIND_SECONDS:-120} name_wait=${RELEASE_SIGN_NAME_SECONDS:-60} run_wait=${RELEASE_SIGN_WAIT_SECONDS:-1200}
poll=${RELEASE_SIGN_POLL_SECONDS:-5}
for t in gh node; do command -v "$t" >/dev/null || fail "missing tool: $t"; done

tmp=$(mktemp -d) part=
trap 'rm -rf "$tmp"; if [ -n "$part" ]; then rm -f "$part"; fi' EXIT

# The checks and the JSON work, with the app's own code (host/dist through scripts/release-lib.mjs). Subcommands:
#   check <file> <purpose> <comment> <test 0|1> <inputs.json out>  prints the request id; writes the dispatch inputs
#   pick <runs.json> <title>                                        prints the id of the one run with that name (none: nothing)
#   state <run.json> <title>                                        prints "<status> <conclusion> named" when the run (the API's run
#                                                                   object) is sign.yml's, on main, by workflow_dispatch, with that
#                                                                   name; "<status> none placeholder" while it is queued or running
#                                                                   under the workflow's own name, before GitHub sets the run-name
#   verify <file> <sig> <purpose> <comment> <test 0|1>              prints the key id that signed, when it verifies
js() {
  RELEASE_SIGN_ROOT=$root node --input-type=module -e '
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const root = process.env.RELEASE_SIGN_ROOT;
const { loadHost } = await import(pathToFileURL(path.join(root, "scripts", "release-lib.mjs")).href);
const { manifest: M, minisign: S, trustkeys: T } = loadHost();
const [cmd, ...a] = process.argv.slice(1);
const fail = (m, code = 1) => { console.error(`FAIL ${m}`); process.exit(code); };
const MAX = 65_536, DISPATCH_MAX = 65_535;
const COMMENT = /^eve-cyno-desktop release stable (0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const readSmall = (f, what) => {
  let st;
  try { st = fs.lstatSync(f); } catch { fail(`${what}: not found`); }
  if (!st.isFile()) fail(`${what}: not a regular file (a link or a folder)`);
  if (st.size < 1 || st.size > MAX) fail(`${what}: ${st.size} bytes; the signing workflow signs 1 to ${MAX} bytes (64 KiB)`);
  return fs.readFileSync(f);
};
const keysFor = (purpose, test) => test === "1"
  ? [S.parsePublicKey(fs.readFileSync(path.join(root, "host", "test", "keys", `test-${purpose}.pub`), "utf8"))]
  : T.trustedKeys(purpose, false);
if (cmd === "check") {
  const [file, purpose, comment, test, out] = a;
  const bytes = readSmall(file, path.basename(file));
  if (!COMMENT.test(comment)) fail(`the trusted comment is not one the app accepts for ${purpose} (eve-cyno-desktop release stable <x.y.z>)`);
  let m;
  try { m = M.parseReleaseManifest(bytes, M.RELEASE_URL_PREFIX); } catch (e) { fail(`${path.basename(file)} is not a release manifest the app accepts (${e?.message ?? "bad_manifest"})`); }
  if (comment !== M.releaseComment(m.channel, m.version)) fail(`the manifest is ${m.channel} ${m.version}: its trusted comment is "${M.releaseComment(m.channel, m.version)}"`);
  if (keysFor(purpose, test).length === 0) fail(`no ${purpose} key is pinned in this checkout (PRODUCT_KEYS in host/src/trustkeys.ts)`);
  if (test !== "1") {
    const src = [purpose, `${purpose}-standby`].map(n => { try { return fs.readFileSync(path.join(root, "host", "src", "keys", `${n}.pub`), "utf8").split(/\r?\n/)[1].trim(); } catch { return null; } });
    if (JSON.stringify(T.PRODUCT_KEYS?.[purpose] ?? null) !== JSON.stringify(src)) fail(`host/dist pins other ${purpose} keys than host/src/keys/${purpose}{,-standby}.pub: build the host again (npm --prefix host run build)`);
  }
  if (fs.existsSync(`${file}.minisig`)) fail(`${path.basename(file)}.minisig exists: remove it to sign again`);
  const request = crypto.randomBytes(12).toString("hex");
  const inputs = JSON.stringify({ purpose, payload: bytes.toString("base64"), comment, request });
  if (inputs.length > DISPATCH_MAX) fail(`the request is ${inputs.length} characters; a workflow_dispatch takes at most ${DISPATCH_MAX} (sign a smaller file)`);
  fs.writeFileSync(out, inputs, { mode: 0o600 });
  console.log(request);
} else if (cmd === "pick") {
  const [runs, title] = a;
  let list;
  try { list = JSON.parse(fs.readFileSync(runs, "utf8")); } catch { fail("gh run list printed no JSON"); }
  if (!Array.isArray(list)) fail("gh run list printed no list");
  const hits = list.filter(r => r && r.displayTitle === title && Number.isSafeInteger(r.databaseId) && r.databaseId > 0);
  if (hits.length > 1) fail(`${hits.length} runs are named "${title}"`);
  if (hits.length === 1) console.log(String(hits[0].databaseId));
} else if (cmd === "state") {
  const [run, title] = a;
  let r;
  try { r = JSON.parse(fs.readFileSync(run, "utf8")); } catch { fail("gh run view printed no JSON"); }
  if (!r || typeof r !== "object") fail("gh api printed no run");
  if (r.path !== ".github/workflows/sign.yml") fail(`the run is of ${r.path}, not .github/workflows/sign.yml`);
  if (r.head_branch !== "main") fail(`the run is on ${r.head_branch}, not main`);
  if (r.event !== "workflow_dispatch") fail(`the run was started by ${r.event}, not workflow_dispatch`);
  const status = String(r.status || "unknown").replace(/\s/g, "_");
  if (r.display_title === "sign" && ["queued", "in_progress", "requested", "waiting", "pending"].includes(status)) { console.log(`${status} none placeholder`); process.exit(0); }
  if (r.display_title !== title) fail(`the run is named "${r.display_title}", not "${title}"`);
  console.log(`${status} ${String(r.conclusion || "none").replace(/\s/g, "_")} named`);
} else if (cmd === "verify") {
  const [file, sig, purpose, comment, test] = a;
  const bytes = fs.readFileSync(file);
  const sigText = readSmall(sig, "the signature").toString("utf8");
  const keys = keysFor(purpose, test);
  const v = S.verifyMinisign(bytes, sigText, keys);
  const WHY = { unknown_key: `signed by a key that is not a pinned ${purpose} key here`, bad_signature: "the signature does not match the file",
    bad_trusted_comment: "the trusted comment was changed after signing", legacy_algorithm: "a legacy (not prehashed) signature", malformed: "not a minisign signature" };
  if (!v.ok) fail(`the signature from the run: ${WHY[v.reason] ?? v.reason}`);
  if (v.trusted !== comment) fail(`the signature from the run carries the trusted comment "${v.trusted}", not "${comment}"`);
  console.log(v.keyId);
} else fail(`unknown subcommand ${cmd}`, 2);
' "$@"
}

[ "$testkey" = 1 ] && echo "NOTE --test-key: the signature is verified with the committed TEST $purpose key only; no product build trusts it"
request=$(js check "$file" "$purpose" "$comment" "$testkey" "$tmp/inputs.json") || exit 1
title="sign $purpose $request"
name=$(basename "$file")
echo "DISPATCH sign.yml on main: $purpose, $name ($(wc -c < "$file") bytes), request $request"
if ! out=$(gh workflow run sign.yml -R "$repo" --ref main --json < "$tmp/inputs.json" 2>&1); then
  fail "gh workflow run sign.yml -R $repo --ref main did not start the run: $out"
fi

# The run: from the URL gh prints (newer gh), else the one run of sign.yml with this request's name; either way its name is checked.
id=$(grep -oE "github\.com/$repo/actions/runs/[0-9]+" <<<"$out" | head -n 1 | sed 's#.*/##' || true)
if [ -z "$id" ]; then
  deadline=$((SECONDS + find_wait))
  while :; do
    gh run list -R "$repo" --workflow sign.yml --event workflow_dispatch --limit 50 --json databaseId,displayTitle > "$tmp/runs.json" 2>/dev/null \
      || fail "gh run list -R $repo --workflow sign.yml failed"
    id=$(js pick "$tmp/runs.json" "$title") || exit 1
    [ -n "$id" ] && break
    [ "$SECONDS" -lt "$deadline" ] || fail "no run named \"$title\" appeared within ${find_wait}s (gh run list -R $repo --workflow sign.yml)"
    sleep "$poll"
  done
fi
echo "RUN $id (gh run view $id -R $repo)"

deadline=$((SECONDS + run_wait)) unnamed_since=
while :; do
  gh api "repos/$repo/actions/runs/$id" > "$tmp/run.json" 2>/dev/null || fail "gh api repos/$repo/actions/runs/$id failed"
  state=$(js state "$tmp/run.json" "$title") || fail "run $id is not the run this request started"
  read -r status conclusion named <<< "$state"
  if [ "$named" = placeholder ]; then
    # still under the workflow's own name ("sign"): GitHub sets the run-name a few seconds after it creates the run
    [ -n "$unnamed_since" ] || unnamed_since=$SECONDS
    [ $((SECONDS - unnamed_since)) -le "$name_wait" ] \
      || fail "run $id still has the workflow's own name \"sign\" after ${name_wait}s: it is not known to be this request's run"
    [ "$SECONDS" -lt "$deadline" ] || fail "the signing run $id did not end within ${run_wait}s (it is $status)"
    sleep "$poll"
    continue
  fi
  if [ "$status" = completed ]; then
    [ "$conclusion" = success ] || fail "the signing run $id ended: $conclusion (its log: gh run view $id -R $repo --log-failed)"
    break
  fi
  [ "$SECONDS" -lt "$deadline" ] || fail "the signing run $id did not end within ${run_wait}s (it is $status)"
  sleep "$poll"
done

mkdir "$tmp/artifact"
gh run download "$id" -R "$repo" -n signature -D "$tmp/artifact" >/dev/null 2>&1 \
  || fail "the signing run $id has no artifact \"signature\" to download (gh run download $id -R $repo -n signature)"
[ "$(cd "$tmp/artifact" && find . -mindepth 1 | LC_ALL=C sort | tr '\n' ' ')" = "./payload.minisig " ] \
  || fail "the artifact of run $id holds something other than one payload.minisig"
keyid=$(js verify "$file" "$tmp/artifact/payload.minisig" "$purpose" "$comment" "$testkey") || exit 1

# Into place without replacing anything: a temp file in the target folder, renamed with mv -n (an atomic no-replace rename).
part=$(mktemp "$(dirname "$file")/.$name.minisig.XXXXXX") || fail "cannot write in the folder of $name"
cp "$tmp/artifact/payload.minisig" "$part"
chmod 644 "$part"
mv -n "$part" "$file.minisig" 2>/dev/null || true
if [ -e "$part" ]; then rm -f "$part"; fail "$name.minisig appeared while the run went: it was left as it is, nothing written"; fi
part=
echo "SIGNED $name.minisig ($purpose key $keyid, run $id, trusted comment \"$comment\")"
