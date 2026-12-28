// The rule for the release folder dist/<id>/ (build.mjs --release; host/src/selftest-packaging.ts PK-builtin-assets-release-folder checks the same rule on the
// folder and PK-builtin-assets-release-rule on this function). files: the folder's file paths, relative, with '/'.
// Returns the problems: files that must not ship, and any of the runtime files that is missing.
export const REQUIRED = ['plugin.json', 'main.html', 'style.css', 'pages/main.js', 'worker/worker.js'];

export function releaseProblems(files) {
  const unshipped = files.filter(f => /(^|\/)(test|design|fakes|node_modules|packages|build)\//.test(f) || /\.test\.js$/.test(f) || /\.(ts|map)$/.test(f) || /fake/i.test(f) || (/\.html$/.test(f) && f !== 'main.html'));
  return [...unshipped.map(f => `not shipped: ${f}`), ...REQUIRED.filter(f => !files.includes(f)).map(f => `missing: ${f}`)];
}
