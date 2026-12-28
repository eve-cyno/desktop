// The Electron fuses of every package (R14): after-pack.cjs flips them on the real Electron binary, read-fuses.mjs reads them back.
// Names are @electron/fuses' FuseV1Options in camelCase. Every fuse not listed keeps Electron's default; `enableCookieEncryption` is named in
// KEEP_DEFAULT because R14 decides it: on Linux it would tie start-up to the keychain.
exports.R14 = {
  runAsNode: false,
  enableNodeOptionsEnvironmentVariable: false,
  enableNodeCliInspectArguments: false,
  grantFileProtocolExtraPrivileges: false,
  loadBrowserProcessSpecificV8Snapshot: false,
  onlyLoadAppFromAsar: true,
  enableEmbeddedAsarIntegrityValidation: true,
};
exports.KEEP_DEFAULT = ['enableCookieEncryption'];

// { [FuseV1Options.X]: bool } for flipFuses (@electron/fuses is an ES module: the caller imports it and passes the enum in).
exports.toWire = (FuseV1Options) => {
  const cfg = {};
  for (const [name, on] of Object.entries(exports.R14)) {
    const id = FuseV1Options[name[0].toUpperCase() + name.slice(1)];
    if (typeof id !== 'number') throw new Error(`unknown fuse ${name}`);
    cfg[id] = on;
  }
  return cfg;
};
