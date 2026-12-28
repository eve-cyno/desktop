// Rewritten in dist/ by scripts/write-buildinfo.mjs: true only in test builds (npm run build:test).
// Every test hook (--test= modes, test.report, evalIn, fixture plugins, test profile paths) is gated on it.
export const TEST_BUILD: boolean = false;
// The pinned test public keys per purpose (base64 lines of test/keys/test-release.pub and test-index.pub). write-buildinfo.mjs fills them
// in test builds only; a product build keeps both empty, so the product bundle never holds a test key. Two keys, so a test build
// shows that a release key cannot verify an index and the reverse.
export const TEST_RELEASE_KEYS: string[] = [];
export const TEST_INDEX_KEYS: string[] = [];
