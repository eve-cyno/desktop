#!/usr/bin/env bash
# Marketplace screenshot generator. Opt-in, not a test.sh step.
#   scripts/market-shots.sh <plugin|all> [out-dir]     plugin: abyss | industry | intel | miningledger | miningoverlay | thera   out-dir default: PNGs in tmp/market-shots/<plugin>, WebP + manifest.json in plugins/<plugin>/market-shots
# Runs the real app with --test=market-shots on a private Xvfb (scripts/headless.sh) and a fresh temporary profile, against FAKE data only (tools/fake-eve gamelogs, the fake
# SSO and assets fakes): never a real character, token or the owner's profile. It builds the plugin first, captures NN-<slug>.png (an overlay window on a plain backdrop, never
# on game imagery), encodes each PNG with `magick <png> -strip -define webp:method=6 -quality 90 <webp>`, encodes it a second time and prints both sha256 (the same machine gives the same bytes),
# and writes manifest.json: [{path, caption, width, height, size, sha256}] with the WebP header's own sides and the file's size (at most 307200, the repo policy).
# With an explicit out-dir everything (PNG, WebP, manifest) goes there. For each WebP it prints whether its sha256 matches the committed file (git show HEAD:plugins/<plugin>/market-shots/<file>) or "new". The committed WebP files are the source of truth, not this script.
# Runs memory-capped (2G, no swap), 10 min limit per plugin.
set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PLUGINS="abyss industry intel miningledger miningoverlay thera"
SCRIPTED="abyss industry intel miningledger miningoverlay thera"
WHICH=${1:-}
[ -n "$WHICH" ] || { echo "usage: scripts/market-shots.sh <$(echo $PLUGINS | tr ' ' '|')|all> [out-dir]" >&2; exit 2; }
if [ "$WHICH" = all ]; then list=$PLUGINS; else
  case " $PLUGINS " in *" $WHICH "*) list=$WHICH ;; *) echo "market-shots: unknown plugin $WHICH" >&2; exit 2 ;; esac
fi
[ "$WHICH" = all ] && [ -n "${2:-}" ] && { echo "market-shots: an out-dir goes with one plugin" >&2; exit 2; }
command -v magick >/dev/null || { echo "market-shots: ImageMagick (magick) is not installed" >&2; exit 2; }
cd "$ROOT" || exit 2
[ -x cynod/bin/test/cynod ] || systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 600 env GOWORK=off go -C cynod build -tags testhooks -o bin/test/cynod ./cmd/cynod || exit 2

encode() { # encode <png> <webp>
  magick "$1" -strip -define webp:method=6 -quality 90 "$2"
}

one() { # one <plugin> <out>
  local p=$1 OUT=$2 PNGS=${3:-$2} TMP rc
  case " $SCRIPTED " in *" $p "*) ;; *) echo "market-shots: $p has no scripted shots yet (Task 5.2)" >&2; return 2 ;; esac
  TMP=$(mktemp -d /tmp/evecyno-market-shots-XXXXXX)
  mkdir -p "$OUT" "$PNGS" "$TMP/electron" "$TMP/cynod" "$TMP/fake-eve" "$TMP/evelogs" "$TMP/png"
  rm -f "$PNGS"/*.png "$PNGS"/shots.json "$OUT"/*.webp "$OUT"/manifest.json
  systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 node "plugins/$p/scripts/build.mjs" >"$TMP/build.log" 2>&1 \
    || { echo "market-shots: plugins/$p build failed" >&2; tail -5 "$TMP/build.log" >&2; rm -rf "$TMP"; return 2; }
  if [ "$p" = intel ] || [ "$p" = thera ]; then
    systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 timeout 300 node plugins/map/scripts/build.mjs >>"$TMP/build.log" 2>&1 \
      || { echo "market-shots: plugins/map build failed" >&2; tail -5 "$TMP/build.log" >&2; rm -rf "$TMP"; return 2; }
  fi
  # the fake pilots P01-P03 (ids 90000001-3) and their game logs; the vault index lists it so that the lines reach the plugin
  printf '[{"id":90000001,"name":"P01","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:00Z","refreshedAt":"2026-01-01T00:00:00Z"},{"id":90000002,"name":"P02","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:00Z","refreshedAt":"2026-01-01T00:00:00Z"},{"id":90000003,"name":"P03","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:00Z","refreshedAt":"2026-01-01T00:00:00Z"}]\n' >"$TMP/cynod/characters.json"
  if [ "$p" = industry ]; then
    # the Industry plugin needs the heavy fakes of the UI walk (scripts/owner-eye.sh): reuse it (it builds the engine, the plugin and the test build itself),
    # then crop four dark 1280x800 pictures so that no scrollbar, empty strip or half-cut row stays in them
    local walk="tmp/market-shots-walk-$$"
    EVECYNO_EYE_SHOT=1 EVECYNO_EYE_PARTS=materials,wizard,step0plan scripts/owner-eye.sh industry "$walk" >"$TMP/walk.log" 2>&1
    local W="host/$walk"
    # the walk may end non-zero on its own index check; what counts is that the pictures exist
    # the plan picture is the priced Avatar plan of the step0plan part, from the Pace row to the folded lane groups; the table picture is the same page at its Build or buy table (I-BOB-01-plan is shot while prices still load; I-M1-pay-total has the Split open over the page)
    # the walk numbers its pictures in run order, which moves when states are added: find each by its state name
    local what plan table mats st
    for st in I-NEW-02-what I-S0-01-avatar-30d-build I-S0-01-avatar-30d-table I-STK-05-materials; do
      set -- "$W"/[0-9]*-"$st"-dark.png
      [ -f "$1" ] || { echo "market-shots: the walk made no $st-dark.png" >&2; tail -5 "$TMP/walk.log" >&2; rm -rf "$TMP" "$W"; return 1; }
      case $st in I-NEW-02-what) what=$1 ;; I-S0-01-avatar-30d-build) plan=$1 ;; I-S0-01-avatar-30d-table) table=$1 ;; *) mats=$1 ;; esac
    done
    magick "$what" -crop 1272x560+0+0 +repage "$TMP/png/01-what.png" &&
    magick "$plan" -crop 1272x558+0+14 +repage "$TMP/png/02-plan.png" &&
    magick "$table" -crop 1272x605+0+14 +repage "$TMP/png/03-build-or-buy.png" &&
    magick "$mats" -crop 1260x673+0+0 +repage "$TMP/png/04-materials.png" || { rm -rf "$TMP" "$W"; return 1; }
    [ -z "${EVECYNO_SHOT_RAW:-}" ] || cp "$what" "$plan" "$table" "$mats" "$EVECYNO_SHOT_RAW"/ # whole pictures, to set the crops
    rm -rf "$W"
    cat >"$TMP/png/shots.json" <<'JSON'
[
 {"file":"01-what.png","caption":"Start a project by naming what you want to build, or paste a list.","backdrop":false},
 {"file":"02-plan.png","caption":"See the whole plan on one time lane, and change the pace or the longest job.","backdrop":false},
 {"file":"03-build-or-buy.png","caption":"Build or buy each group or item: the hint says what the switch saves and how it moves the finish.","backdrop":false},
 {"file":"04-materials.png","caption":"See everything still to buy, priced from your market, and copy it as a multibuy.","backdrop":false}
]
JSON
    rc=0
  elif [ "$p" = thera ]; then
    # the Thera plugin needs the fakes of its UI walk in scripts/owner-eye.sh (fake SSO pilot, fake Data API, shipped Map): reuse it, then crop the dark and light 1280x800 pictures to their rows
    local walk="tmp/market-shots-walk-$$"
    scripts/owner-eye.sh thera "$walk" >"$TMP/walk.log" 2>&1
    local W="host/$walk"
    for f in 16-T-10-location-granted-dark.png 05-T-03-eol-dark.png 07-T-04-wh-exit-dark.png 16-T-10-location-granted-light.png; do
      [ -f "$W/$f" ] || { echo "market-shots: the walk made no $f" >&2; tail -5 "$TMP/walk.log" >&2; rm -rf "$TMP" "$W"; return 1; }
    done
    magick "$W/16-T-10-location-granted-dark.png" -crop 1280x384+0+0 +repage "$TMP/png/01-jumps.png" &&
    magick "$W/05-T-03-eol-dark.png" -crop 1280x384+0+0 +repage "$TMP/png/02-end-of-life.png" &&
    magick "$W/07-T-04-wh-exit-dark.png" -crop 1280x416+0+0 +repage "$TMP/png/03-wormhole-exits.png" &&
    magick "$W/16-T-10-location-granted-light.png" -crop 1280x384+0+0 +repage "$TMP/png/04-light.png" || { rm -rf "$TMP" "$W"; return 1; }
    rm -rf "$W"
    cat >"$TMP/png/shots.json" <<'JSON'
[
 {"file":"01-jumps.png","caption":"Every open Thera and Turnur connection, with the jumps from your own system.","backdrop":false},
 {"file":"02-end-of-life.png","caption":"Connections with under four hours left are marked, so you can skip the ones about to close.","backdrop":false},
 {"file":"03-wormhole-exits.png","caption":"Exits into wormhole space show their class; filter by hub, space and ship size.","backdrop":false},
 {"file":"04-light.png","caption":"Follows your theme, light or dark.","backdrop":false}
]
JSON
    rc=0
  else
    GOWORK=off EVECYNO_SHOTS_PLUGIN=$p EVECYNO_SHOTS_OUT=$TMP/png EVECYNO_SHOTS_CONTROL=$TMP/control EVECYNO_SHOTS_PILOTS=P01,P02,P03 EVE_LOGS_DIR=$TMP/evelogs \
      CYNOD_DATA_DIR=$TMP/cynod CYNOD_KEYCHAIN_SERVICE=eve-cyno-desktop-test-run EVECYNO_TEST_USER_DATA=$TMP/electron EVECYNO_SHOTS_ROOT=$ROOT EVECYNO_SHOTS_TMP=$TMP \
      systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 \
      scripts/headless.sh timeout 600 bash -c '
        (cd "$EVECYNO_SHOTS_ROOT/tools/fake-eve" && FAKE_EVE_USER_DATA=$EVECYNO_SHOTS_TMP/fake-eve exec "$EVECYNO_SHOTS_ROOT/host/node_modules/.bin/electron" . --ozone-platform=x11 \
          --pilots=P01,P02,P03 --logs="$EVECYNO_SHOTS_TMP/evelogs" --interval=317 --control="$EVECYNO_SHOTS_TMP/control") >"$EVECYNO_SHOTS_TMP/fake-eve.log" 2>&1 &
        fake=$!
        for i in $(seq 60); do [ "$(ls "$EVECYNO_SHOTS_TMP"/evelogs/Gamelogs/*.txt 2>/dev/null | wc -l)" -ge 3 ] && break; kill -0 $fake 2>/dev/null || break; sleep 1; done
        [ "$(ls "$EVECYNO_SHOTS_TMP"/evelogs/Gamelogs/*.txt 2>/dev/null | wc -l)" -ge 3 ] || { echo "market-shots: the fake EVE wrote no Gamelog" >&2; kill -TERM $fake 2>/dev/null; exit 2; }
        npm --prefix "$EVECYNO_SHOTS_ROOT/host" run test:market-shots; rc=$?
        kill -TERM $fake 2>/dev/null; wait $fake 2>/dev/null; exit $rc'
    rc=$?
  fi
  [ $rc -eq 0 ] && [ -f "$TMP/png/shots.json" ] || { echo "market-shots: the capture run failed (exit $rc)" >&2; rm -rf "$TMP"; return 1; }
  # PNG (overlay windows on a plain backdrop) -> WebP, twice
  local n f w h bw bh
  for n in $(node -e 'for (const s of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))) console.log(s.file + (s.backdrop ? ":b" : ":p"))' "$TMP/png/shots.json"); do
    f=${n%%:*}
    if [ "${n##*:}" = b ]; then
      read -r w h < <(magick identify -format '%w %h\n' "$TMP/png/$f")
      bw=$(( w + 120 < 640 ? 640 : w + 120 )); bh=$(( h + 120 < 400 ? 400 : h + 120 ))
      magick "$TMP/png/$f" -background '#14171c' -gravity center -extent "${bw}x${bh}" -alpha remove -alpha off "$PNGS/$f" || { rm -rf "$TMP"; return 1; }
    else cp "$TMP/png/$f" "$PNGS/$f"; fi
    encode "$PNGS/$f" "$OUT/${f%.png}.webp" || { echo "market-shots: encode failed for $f" >&2; rm -rf "$TMP"; return 1; }
    encode "$PNGS/$f" "$TMP/again.webp" || { rm -rf "$TMP"; return 1; }
    echo "encode ${f%.png}.webp sha256 $(sha256sum "$OUT/${f%.png}.webp" | cut -d' ' -f1)"
    echo "again  ${f%.png}.webp sha256 $(sha256sum "$TMP/again.webp" | cut -d' ' -f1)"
    local rel=${OUT#"$ROOT"/} now old
    now=$(sha256sum "$OUT/${f%.png}.webp" | cut -d' ' -f1)
    if old=$(git -C "$ROOT" show "HEAD:$rel/${f%.png}.webp" 2>/dev/null | sha256sum | cut -d' ' -f1) && git -C "$ROOT" cat-file -e "HEAD:$rel/${f%.png}.webp" 2>/dev/null; then
      [ "$old" = "$now" ] && echo "committed ${f%.png}.webp: sha256 matches" || echo "committed ${f%.png}.webp: sha256 DIFFERS ($old)"
    else echo "committed ${f%.png}.webp: new"; fi
  done
  cp "$TMP/png/shots.json" "$PNGS/shots.json"
  # manifest.json: the WebP's own header sides (VP8, VP8L or VP8X), its size and sha256; every file at most 307200 bytes (repo policy), sides 320-2560, at most 4194304 pixels, caption 1-120
  node - "$OUT" "$PNGS/shots.json" <<'JS' || { rm -rf "$TMP"; return 1; }
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const out = process.argv[2], shotsFile = process.argv[3];
function sides(b) {
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') throw new Error('not a WebP');
  const k = b.toString('latin1', 12, 16);
  if (k === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (k === 'VP8L') { const v = b.readUInt32LE(21); return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1]; }
  if (k === 'VP8X') return [b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1];
  throw new Error('unknown WebP chunk ' + k);
}
const shots = JSON.parse(fs.readFileSync(shotsFile, 'utf8')), manifest = [];
for (const s of shots) {
  const name = s.file.replace(/\.png$/, '.webp'), b = fs.readFileSync(path.join(out, name)), [width, height] = sides(b);
  const bad = [];
  if (!/^[a-z0-9][a-z0-9-]{0,60}\.webp$/.test(name)) bad.push('name');
  if (b.length > 307200) bad.push('size ' + b.length);
  if (width < 320 || width > 2560 || height < 320 || height > 2560 || width * height > 4194304) bad.push(`sides ${width}x${height}`);
  if (s.caption.length < 1 || s.caption.length > 120) bad.push('caption');
  if (bad.length) throw new Error(name + ': ' + bad.join(', '));
  manifest.push({ path: name, caption: s.caption, width, height, size: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex') });
}
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify(manifest, null, 2));
JS
  rm -rf "$TMP"
}

rc=0
for p in $list; do
  if [ -n "${2:-}" ]; then one "$p" "$2" "$2" || rc=1
  else one "$p" "$ROOT/plugins/$p/market-shots" "$ROOT/tmp/market-shots/$p" || rc=1; fi
done
exit $rc
