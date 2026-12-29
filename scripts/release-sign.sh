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
# 2. Reads the head of main of eve-cyno/desktop and compares the signing workflow and both pinned release keys there with this checkout,
#    byte for byte: what signs is the workflow of the public repository, not the one here. A difference stops it before the dispatch,
#    and so does another run of sign.yml that has not ended: one request at a time.
# 3. Dispatches sign.yml on main (always: the workflow signs nowhere else) with the file in base64, its version, its SHA-256 and a fresh
#    random request id, finds that run by its name (`sign <version> <first 16 of the SHA-256> <request id>`, never "the latest run"),
#    and checks on every poll that it is that run of .github/workflows/sign.yml on main, on the commit of step 2, started by
#    workflow_dispatch.
# 4. Prints one line to compare with the phone (the run's number as the phone shows it, `sign #<n>`, version, start of the SHA-256,
#    request, commit, link) and waits: the job that signs, named `sign <version> <first 16 of the SHA-256>`, starts only after a reviewer
#    approved it on GitHub. A rejection ends the run as a failure, and nothing is written. A run that succeeded counts only when GitHub's
#    record of its approvals holds one for the environment signing: the first answer that can be read decides, and is never asked for again.
# 5. Downloads the run's artifact (`signature`: one .minisig and nothing else) and verifies it with the app's own verifier (host/dist)
#    against the keys this checkout pins for that purpose (PRODUCT_KEYS, primary or standby), with exactly the trusted comment asked
#    for. What was downloaded is judged once, never downloaded again. Only then it writes <file>.minisig: through a temp file in the same folder, renamed without replacing anything.
# A run nobody waits for must not ask for an approval: when this script stops before the run ended (a timeout, an interrupt, a failed
# check), it asks GitHub to cancel the run. When it does not know the run (gh did not say whether the dispatch worked, or the run is not
# this request's), it names the run to reject. Killed outright or out of power it cannot: reject that request on the phone and start again.
# Fails closed: a step that fails stops it with a FAIL line and exit 1, and nothing is written; usage errors exit 2. It reads no secret
# (the secret release key is a secret of the environment signing of eve-cyno/desktop) and every gh call names eve-cyno/desktop (-R, or the API path). --test-key verifies with the
# committed TEST key of that purpose instead, which only the selftests' stub signs with (selftest-sign); a real run with it always fails.
# Waits: RELEASE_SIGN_FIND_SECONDS (120) for the run to appear, RELEASE_SIGN_NAME_SECONDS (60) for a run found by its URL to get its
# name (GitHub creates it named after the workflow, "sign", and sets the run-name a few seconds later), RELEASE_SIGN_WAIT_SECONDS
# (14400, 4 hours: the approval is a person's) for it to end, polling every RELEASE_SIGN_POLL_SECONDS (5); a
# failed read of the run is taken for a network fault and repeated until that deadline. A read of the approvals or a download that fails
# after the run ended is repeated too, 5 tries at most with the same pause. Needs gh (signed in), node and a built host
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
find_wait=${RELEASE_SIGN_FIND_SECONDS:-120} name_wait=${RELEASE_SIGN_NAME_SECONDS:-60} run_wait=${RELEASE_SIGN_WAIT_SECONDS:-14400}
poll=${RELEASE_SIGN_POLL_SECONDS:-5}
tries=5 # for the read of the approvals, and for the download
for t in gh node; do command -v "$t" >/dev/null || fail "missing tool: $t"; done

tmp=$(mktemp -d) part=
live=   # the id of this request's run while it has not ended
asked=  # the name of the dispatched run while its id is not known
on_exit() {
  set +e; trap '' INT TERM HUP PIPE # neither a second Ctrl-C nor a closed output stops the cancelling and the clean-up
  if [ -n "$live" ]; then
    # GitHub only accepts the cancel (202) and ends the run a little later.
    if gh run cancel "$live" -R "$repo" >/dev/null 2>&1; then echo "CANCEL REQUESTED for run $live: GitHub ends it shortly; reject it if the phone still asks (https://github.com/$repo/actions/runs/$live)" >&2
    else echo "WARN run $live could not be cancelled: reject it (https://github.com/$repo/actions/runs/$live)" >&2; fi
  elif [ -n "$asked" ]; then
    echo "WARN a run named \"$asked\" may still ask for the approval: reject it (https://github.com/$repo/actions/workflows/sign.yml)" >&2
  fi
  rm -rf "$tmp"
  if [ -n "$part" ]; then rm -f "$part"; fi
}
trap on_exit EXIT
# Named, because bash alone goes on after a SIGINT that the command it runs has survived.
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# The checks and the JSON work, with the app's own code (host/dist through scripts/release-lib.mjs). Subcommands:
#   check <file> <purpose> <comment> <test 0|1> <inputs.json out>  prints "<request id> <version> <sha256>"; writes the dispatch inputs
#   head <ref.json>                                                 prints the commit of the API's ref object
#   pick <runs.json> <title>                                        prints the id of the one run with that name (none: nothing)
#   open <runs.json>                                                prints "<id> <status>" of a run that has not ended (none: nothing)
#   approved <approvals.json> <environment>                         exits 0 when a person approved the run for that environment, 21 when
#                                                                   the answer is no list (it could not be read), else 1: no approval
#   state <run.json> <title>                                        prints "<status> <conclusion> named <commit> <run number>" when the run
#                                                                   (the API's run object) is sign.yml's, on main, by workflow_dispatch, with
#                                                                   that name; "<status> none placeholder none <run number>" while it is queued
#                                                                   or running under the workflow's own name, before GitHub sets the run-name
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
const OTHER_RUN = 20; // the exit code of "state" for a run that is not the asked one; every other failure is an answer that could not be read
const UNREAD = 21; // the exit code of "approved" for an answer that could not be read; every other failure is an answer without an approval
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
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const inputs = JSON.stringify({ purpose, payload: bytes.toString("base64"), version: m.version, sha256, sha16: sha256.slice(0, 16), request });
  if (inputs.length > DISPATCH_MAX) fail(`the request is ${inputs.length} characters; a workflow_dispatch takes at most ${DISPATCH_MAX} (sign a smaller file)`);
  fs.writeFileSync(out, inputs, { mode: 0o600 });
  console.log(`${request} ${m.version} ${sha256}`);
} else if (cmd === "head") {
  let sha;
  try { sha = JSON.parse(fs.readFileSync(a[0], "utf8")).object.sha; } catch { process.exit(1); }
  if (!/^[0-9a-f]{40}$/.test(String(sha))) process.exit(1);
  console.log(sha);
} else if (cmd === "pick") {
  const [runs, title] = a;
  let list;
  try { list = JSON.parse(fs.readFileSync(runs, "utf8")); } catch { fail("gh run list printed no JSON"); }
  if (!Array.isArray(list)) fail("gh run list printed no list");
  const hits = list.filter(r => r && r.displayTitle === title && Number.isSafeInteger(r.databaseId) && r.databaseId > 0);
  if (hits.length > 1) fail(`${hits.length} runs are named "${title}"`);
  if (hits.length === 1) console.log(String(hits[0].databaseId));
} else if (cmd === "open") {
  let list;
  try { list = JSON.parse(fs.readFileSync(a[0], "utf8")); } catch { fail("gh run list printed no JSON"); }
  if (!Array.isArray(list) || !list.every(r => r && Number.isSafeInteger(r.databaseId) && r.databaseId > 0 && typeof r.status === "string" && /^[a-z_]+$/.test(r.status))) fail("gh run list printed no list of runs");
  const hit = list.find(r => r.status !== "completed");
  if (hit) console.log(`${hit.databaseId} ${hit.status}`);
} else if (cmd === "approved") {
  let list;
  try { list = JSON.parse(fs.readFileSync(a[0], "utf8")); } catch { process.exit(UNREAD); }
  if (!Array.isArray(list)) process.exit(UNREAD);
  const yes = list.some(r => r && r.state === "approved" && Array.isArray(r.environments) && r.environments.some(e => e && e.name === a[1]));
  process.exit(yes ? 0 : 1);
} else if (cmd === "state") {
  const [run, title] = a;
  let r;
  try { r = JSON.parse(fs.readFileSync(run, "utf8")); } catch { fail("gh api printed no JSON"); }
  if (!r || !["path", "head_branch", "event", "status", "display_title", "head_sha"].every(k => typeof r[k] === "string") || !Number.isSafeInteger(r.run_number) || r.run_number < 1) fail("gh api printed no run");
  if (r.path !== ".github/workflows/sign.yml") fail(`the run is of ${r.path}, not .github/workflows/sign.yml`, OTHER_RUN);
  if (r.head_branch !== "main") fail(`the run is on ${r.head_branch}, not main`, OTHER_RUN);
  if (r.event !== "workflow_dispatch") fail(`the run was started by ${r.event}, not workflow_dispatch`, OTHER_RUN);
  const status = (r.status || "unknown").replace(/\s/g, "_");
  if (r.display_title === "sign" && ["queued", "in_progress", "requested", "waiting", "pending"].includes(status)) { console.log(`${status} none placeholder none ${r.run_number}`); process.exit(0); }
  if (r.display_title !== title) fail(`the run is named "${r.display_title}", not "${title}"`, OTHER_RUN);
  console.log(`${status} ${String(r.conclusion || "none").replace(/\s/g, "_")} named ${/^[0-9a-f]{40}$/.test(String(r.head_sha)) ? r.head_sha : "unknown"} ${r.run_number}`);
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
checked=$(js check "$file" "$purpose" "$comment" "$testkey" "$tmp/inputs.json") || exit 1
read -r request version sha256 <<< "$checked"
title="sign $version ${sha256:0:16} $request"
name=$(basename "$file")

gh api "repos/$repo/git/ref/heads/main" > "$tmp/ref.json" 2>/dev/null && head=$(js head "$tmp/ref.json") || fail "the head of main of $repo could not be read"
for f in .github/workflows/sign.yml host/src/keys/release.pub host/src/keys/release-standby.pub; do
  gh api "repos/$repo/contents/$f?ref=$head" -H "Accept: application/vnd.github.raw+json" > "$tmp/public" 2>/dev/null || fail "$f on main of $repo could not be read"
  cmp -s "$tmp/public" "$root/$f" || fail "$f on main of $repo (commit ${head:0:8}) differs from this checkout: bring both to the same commit first"
done

# One request at a time: two would ask the phone twice, and the second waits behind the first (the concurrency group of sign.yml).
gh run list -R "$repo" --workflow sign.yml --limit 100 --json databaseId,displayTitle,status > "$tmp/open.json" 2>/dev/null \
  && open=$(js open "$tmp/open.json" 2>/dev/null) || fail "the runs of sign.yml could not be read (gh run list -R $repo --workflow sign.yml)"
[ -z "$open" ] || fail "another run of sign.yml has not ended (${open#* }): approve, reject or cancel it, then start again: https://github.com/$repo/actions/runs/${open%% *}"

echo "DISPATCH sign.yml on main: $purpose, $name ($(wc -c < "$file") bytes, sha256 $sha256), request $request"
asked=$title
if ! out=$(gh workflow run sign.yml -R "$repo" --ref main --json < "$tmp/inputs.json" 2>&1); then
  # Only a clear refusal of GitHub (its first HTTP status is a 4xx; not 408, a timeout) says that no run started. After anything else, a
  # lost answer for one, the run may exist: its name stays in `asked` for the warning.
  if [[ "$out" =~ HTTP\ ([0-9]{3}) ]] && [[ "${BASH_REMATCH[1]}" == 4?? && "${BASH_REMATCH[1]}" != 408 ]]; then
    asked=
    fail "gh workflow run sign.yml -R $repo --ref main did not start the run: $out"
  fi
  fail "gh workflow run sign.yml -R $repo --ref main did not report a started run: $out"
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
live=$id asked=
echo "RUN $id (gh run view $id -R $repo)"

deadline=$((SECONDS + run_wait)) unnamed_since= misses=0 shown= waited= held= status=unread
while :; do
  code=0
  gh api "repos/$repo/actions/runs/$id" > "$tmp/run.json" 2>/dev/null && state=$(js state "$tmp/run.json" "$title" 2>"$tmp/why") || code=$?
  if [ "$code" = 20 ]; then
    live= asked=$title # not ours: left alone, and the one that is ours may still ask
    cat "$tmp/why" >&2
    fail "run $id is not the run this request started"
  elif [ "$code" != 0 ]; then
    misses=$((misses + 1)) # no answer, or one that is no run: read again until the deadline, an outage must not end a wait of hours
  else
    misses=0
    read -r status conclusion named commit number <<< "$state"
    if [ "$named" = placeholder ]; then
      # still under the workflow's own name ("sign"): GitHub sets the run-name a few seconds after it creates the run
      [ -n "$unnamed_since" ] || unnamed_since=$SECONDS
      [ $((SECONDS - unnamed_since)) -le "$name_wait" ] \
        || fail "run $id still has the workflow's own name \"sign\" after ${name_wait}s: it is not known to be this request's run"
    else
      if [ "$status" = completed ]; then live=; fi
      [ "$commit" = "$head" ] || fail "the signing run $id is on commit $commit, not $head: main of $repo moved, start again"
      if [ "$status" = completed ]; then
        [ "$conclusion" = success ] && break
        why="its log: gh run view $id -R $repo --log-failed"
        [ -z "$waited" ] || why="$why; it was waiting for the approval: the request was rejected, or a step failed after it"
        fail "the signing run $id ended: $conclusion ($why)"
      fi
      if [ -z "$shown" ]; then
        shown=1
        echo "APPROVE ON THE PHONE   sign #$number   version $version   sha256 ${sha256:0:8} ${sha256:8:8} ...   request $request   commit ${head:0:8}   https://github.com/$repo/actions/runs/$id"
      fi
      if [ "$status" = pending ] && [ -z "$held" ]; then
        held=1
        echo "PENDING run $id: GitHub holds it until another run of sign.yml ends (https://github.com/$repo/actions/workflows/sign.yml)"
      fi
      if [ "$status" = waiting ] && [ -z "$waited" ]; then
        waited=1
        echo "WAITING for the approval of run $id (reject it when the phone shows another number, version or SHA-256)"
      fi
    fi
  fi
  if [ "$SECONDS" -ge "$deadline" ]; then
    now="it is $status"
    [ "$misses" = 0 ] || now="it could not be read: the last $misses reads failed"
    fail "the signing run $id did not end within ${run_wait}s ($now)"
  fi
  sleep "$poll"
done

# A person approved it, by GitHub's own record of the run: an environment without a reviewer signs at once and asks nobody.
# Only a read that failed is repeated; the first answer that is a list decides.
misses=0
while :; do
  code=21
  if gh api "repos/$repo/actions/runs/$id/approvals" > "$tmp/approvals.json" 2>/dev/null; then
    code=0
    js approved "$tmp/approvals.json" signing || code=$?
  fi
  [ "$code" != 0 ] || break
  [ "$code" = 21 ] \
    || fail "the signing run $id has no approval for the environment signing: nothing written; check that the environment requires a reviewer before you sign again"
  misses=$((misses + 1))
  [ "$misses" -lt "$tries" ] \
    || fail "the approvals of the signing run $id could not be read, $misses reads failed (gh api repos/$repo/actions/runs/$id/approvals): nothing written"
  sleep "$poll"
done

# Only a failed download is repeated, each time into an empty folder; what it brought is judged once, below.
misses=0
while :; do
  rm -rf "$tmp/artifact"
  mkdir "$tmp/artifact"
  if gh run download "$id" -R "$repo" -n signature -D "$tmp/artifact" >/dev/null 2>&1; then break; fi
  misses=$((misses + 1))
  [ "$misses" -lt "$tries" ] \
    || fail "the artifact \"signature\" of the signing run $id could not be downloaded, $misses downloads failed (gh run download $id -R $repo -n signature): nothing written"
  sleep "$poll"
done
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
