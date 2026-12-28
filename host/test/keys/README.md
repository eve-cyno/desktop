# Test keys (test only)

- `test-release.pub`/`.key` and `test-index.pub`/`.key` are two minisign-layout Ed25519 key pairs for the selftests, one per
  purpose, so a test build shows that a release key cannot verify an index and the reverse. The `.key` files are unencrypted
  (KDF fields zero) and committed on purpose. Nothing but the selftests reads them.
- A test build (`npm run build:test`) writes the two `.pub` lines into `dist/buildinfo.js` as `TEST_RELEASE_KEYS` and
  `TEST_INDEX_KEYS`. A product build writes both as `[]`, so no product package can pin these keys (`PK-no-test-keys`).
  Product keys live in `trustkeys.ts` (`PRODUCT_KEYS`, the lines of `host/src/keys/*.pub`).
- `tls.crt` and `tls.key` are a self-signed certificate for `127.0.0.1` and `localhost` (valid 100 years), used only by
  `selftest-fetch.ts` as the extra CA a test build honours (`testCa`).
- Never reuse any of these for a real release. The product's release and index keys were made once on 2026-10-22; their secret
  keys live only in GitHub Actions secrets and an encrypted backup (`docs/release-checklist.md`, "The signing keys"), never here.
