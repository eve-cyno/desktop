# Fake EVE SSO and ESI

A stand-in for `login.eveonline.com` and `esi.evetech.net` for the end-to-end test `--test=e2e-esi`. One HTTP server
on `127.0.0.1`, Node built-ins only, no install.

```
node tools/fake-sso/server.mjs [--port=<n>]
```

`--port=0` (the default) takes a free port. The server prints `FAKE_SSO_READY <port>` once it listens and nothing else on a
good run: never a token, a code, a pilot's name or an id. SIGTERM or SIGINT stops it.

The test runners start it for the `e2e-esi` step (`test.sh` in the GUI group, `test.ps1 -Gui`) and point the test build of the
sidecar at it with the testhooks overrides:

| Variable | Value |
|---|---|
| `EVECYNO_TEST_SSO_METADATA_URL` | `http://127.0.0.1:<port>/.well-known/oauth-authorization-server` |
| `EVECYNO_TEST_ESI_BASE_URL` | `http://127.0.0.1:<port>` |
| `EVECYNO_TEST_SECRETS_FILE` | a file under the step's throwaway profile (no keychain) |
| `EVECYNO_CALLBACK_PORT` | a free loopback port for the sign-in callback |

## SSO

- `GET /.well-known/oauth-authorization-server`: the production `issuer` and `authorization_endpoint`
  (`https://login.eveonline.com/v2/oauth/authorize`), so the host's authorize-URL check stays strict, and this server's own
  `token_endpoint` and `jwks_uri`. The test's browser stub (`openExternal`) swaps this server's origin into the authorize URL.
- `GET /v2/oauth/authorize`: needs `response_type=code`, `client_id`, `redirect_uri` (`http://localhost:<port>/callback`), `state`,
  `code_challenge` and `code_challenge_method=S256`. It signs in the pilot that `next` names and answers 302 to the redirect URI
  with `code` and `state`.
- `POST /v2/oauth/token`: `authorization_code` (the code is good once; the PKCE verifier must hash to the challenge; the client id
  must match) and `refresh_token` (rotated: the token sent is spent, and a spent one answers `invalid_grant`; an optional `scope`
  narrows the access token). Access tokens are RS256 JWTs with `iss: login.eveonline.com`, `aud: [<client id>, "EVE Online"]`,
  `sub: CHARACTER:EVE:<id>`, `name`, `owner` and `scp` (the scopes the authorize request asked for), valid for 1199 s.
- `GET /oauth/jwks`: the signing key (`kid` `fake-sso-1`).

Refresh tokens and codes start with `FAKE-TOKEN-`. An access token carries it only inside its base64url payload (its `jti`), where
a plain scan cannot see it, but its header is fixed (`{"alg":"RS256","kid":"fake-sso-1","typ":"JWT"}`), so every access token starts
with `eyJhbGciOiJSUzI1NiIsImtpZCI6ImZha2Utc3NvLTEiLCJ0eXAiOiJKV1QifQ`. The `no-fake-tokens` step of the runners fails when any log
of the run holds either string.

## ESI

Paths are taken with or without the trailing slash (the `esi` package sends none); the statistics name them with it.

| Route | Scope | Body |
|---|---|---|
| `/status/` | none | `{"players":23456,"server_version":"3000000","start_time":"2026-10-01T11:00:00Z"}` |
| `/characters/{id}/location/` | `esi-location.read_location.v1` | `{"solar_system_id":30000142}` (90000101), `{"solar_system_id":30002187}` (90000102) |
| `/characters/{id}/online/` | `esi-location.read_online.v1` | `{"online":true,"last_login":"2026-10-20T18:00:00Z","last_logout":"2026-10-20T17:00:00Z","logins":42}` |
| `/characters/{id}/skills/` | `esi-skills.read_skills.v1` | `{"skills":[{skill_id,active_skill_level,trained_skill_level,skillpoints_in_skill}...],"total_sp":n,"unallocated_sp":0}` (the three Fit manager fixtures below) |
| `/characters/{id}/implants/` | `esi-clones.read_implants.v1` | `[]` (a list of implant type ids; Gamma Fixture: `[10209]`) |

A character route needs a Bearer token this server signed, not expired, whose `sub` names `{id}` and whose `scp` holds the
route's scope (401 or 403 otherwise). Every answer carries `Date`, `Expires` (`Date` + `expiresIn`), an `ETag` of the body and
`Cache-Control` (`private` on character routes); a request whose `If-None-Match` names the current ETag gets 304. Any other path
answers 404.

The pilots are fixtures, no real account: 90000101 (`Pilot One`) and 90000102 (`Ąśka Test`), the names the runners' `no-names`
step and `host/src/nameguard.ts` look for.

The Fit manager's GUI check (`host/src/testmode-fitmanager.ts`) signs three more invented pilots in: 90000201 `Alpha Fixture` (active level
below trained, as on an Alpha clone: Caldari Frigate trained V, active IV), 90000202 `Beta Fixture` (an expert system: Assault Frigates
trained 0, active I) and 90000203 `Gamma Fixture` (plain skills, but an active implant, 10209 Memory Augmentation - Improved, and two jump clones on
`/clones`: `FMR tank` with 27105, 10208 and 10221, and an unnamed one in a structure). All three hold every skill the check's Hawk needs; their `/skills`,
`/implants` and `/clones` routes answer 404 for any other pilot.

Nineteen plain pilots with the same skills and no implants, 90000204 `Pilot A` to 90000222 `Pilot S`, are for the Industry plugin's GUI walks
(`host/src/testmode-industry-world.ts`); their `/skills` and `/implants` routes answer like the three above, and `tools/industry-eye` puts 90000201-90000222
in one corporation. Test: `node --test tools/fake-sso/server.test.mjs`.

## Control

- `POST /__control` with a JSON object, each field optional:
  - `next`: the pilot the next authorize signs in (90000101, the default, or 90000102);
  - `expiresIn`: the `Expires` lifetime in seconds of the ESI answers from now on (default 60);
  - `delay`: `{path, ms}`, a list of them (at most 8), or `null`: an answer on that path waits `ms` milliseconds first. The path
    is named as `/__stats` names it (an ESI route gets its trailing slash added; an SSO path stays as it is). It replaces the delays
    of the last control; `null` clears them;
  - `fail`: `{path, status, times?}` or `null`: the next `times` answers (default: until cleared) of that ESI route (`/characters/...`) carry
    `status` (401, 403, 420, 429, 500 or 503) and the body `{"error":"forced failure"}` (a 429 also `Retry-After: 1`). One failure at a time; `null` clears it;
  - `move`: `{id, system}`: sets that pilot's `solar_system_id` (a system id from 30000000 to 32000000); the other pilot is unchanged.
  - `accessTtl`: the lifetime in seconds (1 to 1199) of the access tokens issued from now on (default 1199), so a refresh comes soon;
  - `revoke`: a list of pilot ids whose refresh tokens answer `invalid_grant` from now on (a sign-in revoked at EVE SSO: the character needs re-authorising); `[]` clears it;
- `GET /__stats`: per path seen (the SSO's too), `{requests, ok, notModified, ifNoneMatch, inFlightMax, closedEarly, failed}`. `failed` counts answers forced by `fail`; `ok` counts
  200 answers and `notModified` 304 answers (ESI routes), `ifNoneMatch` requests that carried the header, `inFlightMax` the most
  requests on the path at once, and `closedEarly` requests whose client went away before the answer was written (a cancelled
  request).
