// electron-builder afterPack.
// 1. Fuses: flipped on the real Electron binary of every package (product and test, Linux and Windows) with @electron/fuses,
//    before the Linux wrapper renames it. electron-builder's own `electronFuses` runs later and would find the wrapper script.
// 2. Linux: the packed executable is renamed to <name>.bin and replaced by a POSIX sh wrapper that starts it with --ozone-platform=x11
//    (XWayland on a Wayland desktop). Chromium chooses the Ozone backend before main.js runs, so only a command-line flag works.
//    An --ozone-platform given by the user wins.
const fs = require('node:fs');
const path = require('node:path');
const { toWire } = require('./fuse-config.cjs');

async function flip(exe) {
  const { flipFuses, FuseVersion, FuseV1Options } = await import('@electron/fuses');
  await flipFuses(exe, { version: FuseVersion.V1, ...toWire(FuseV1Options) });
}

exports.default = async function afterPack(context) {
  const platform = context.electronPlatformName;
  if (platform !== 'linux' && platform !== 'win32') return;
  if (platform === 'win32') {
    await flip(path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`));
    return;
  }
  const name = context.packager.executableName;
  const exe = path.join(context.appOutDir, name);
  await flip(exe);
  fs.renameSync(exe, `${exe}.bin`);
  const script = `#!/bin/sh
dir=$(dirname "$(readlink -f "$0")")
for a in "$@"; do
  case "$a" in
    --ozone-platform*) exec "$dir/${name}.bin" "$@" ;;
  esac
done
exec "$dir/${name}.bin" --ozone-platform=x11 "$@"
`;
  fs.writeFileSync(exe, script, { mode: 0o755 });
  fs.chmodSync(exe, 0o755);
};
