# MSIX feasibility spike

Date: 2026-10-18. Machine: Windows 11 (10.0.26200), x64, PowerShell 5.1, node 22.13.0, go 1.27.0. Commit under test: 9caa5c7.

**Retired (2026-10-22).** The spike code is deleted: `cynod serve --probes` and `probe.go`, the `--test=msix-probe` mode, the `appx` target and block, and the `dist:msix*` scripts. This page stays as the record; the commands below no longer exist, and `git log` before this note holds the code.

## Verdict: MSIX not viable as an unsigned user channel

The package builds, but an unsigned package cannot be installed the way a user would install it, and no probe ran
inside MSIX. Fallback, unconditionally: the NSIS installer plus an unsigned build on Discord.

Decision 2026-10-18: NSIS installer + unsigned build distributed on Discord; MSIX revisited only with a code-signing certificate.

### Blockers

1. `0x80073D2B`: an unsigned package with executable content ("Executable activations") installs only from an
   elevated session, for all users. A normal user cannot install it.
2. Microsoft limits the unsigned route to testing: "Don't use this feature to distribute your app widely."
   (https://learn.microsoft.com/en-us/windows/msix/package/unsigned-package). Distribution needs a signed package with the
   OID removed, i.e. a paid code-signing certificate or a signing service such as Azure Trusted Signing.

The signed route would be a different task (it needs a decision on cost and publisher identity). It would also need the probes
re-run inside the installed package, which this spike did not do.

## Unsigned-package identity

`publisher` is `CN=Bythlak, OID.2.25.311729368913984317654407730594956997722=1`. Checked against current Microsoft docs
on 2026-10-18: https://learn.microsoft.com/en-us/windows/msix/package/unsigned-package (the page shows the same OID in
its `Identity` example; unsigned install is `Add-AppxPackage -Path <file> -AllowUnsigned`, Windows 11 and later, for
quick testing only, "do not use this to distribute your app widely"). The built manifest carries
`Identity Name="dev.evecyno.desktop"`, that publisher, `PublisherDisplayName` Bythlak, `runFullTrust`.

## Build

`npm run dist:msix` is the product package; the packaged-only `--test=msix-probe` exists only in a test build, so use `npm run dist:msix:test` (identity `dev.evecyno.desktop.test`, output `host\release-test\EVE-Cyno-test.appx`). The original run was `npm run dist:msix` (tsc, then `electron-builder --win appx`, with `CSC_IDENTITY_AUTO_DISCOVERY=false`) ran clean on
Windows in 38 s. electron-builder 26.15.3 (the version in `host/package-lock.json`) has no `msix` target, only `appx`; it runs
`makeappx pack` and produces the same package format, so the file is `release\EVE-Cyno.appx` (`Add-AppxPackage` takes both). **Package size: 171,430,892 bytes (163.5 MiB).** The log says "AppX is not signed" and
still invokes signtool; no certificate is configured.

## Install

| Attempt | Result |
|---|---|
| `Add-AppxPackage -AllowUnsigned` from an elevated SSH session | `0x80070005` access denied. The package log says `Failed to initialize PLM with error 0x80070005`: package deployment needs an interactive session, an SSH logon does not have one. |
| Same, as a one-shot task in the user's interactive session, not elevated | `0x80073D2B`: "an unsigned package cannot include Executable activations". This matches the docs: an unsigned package with executable content must be installed for all users, which needs administrator rights. |
| Same, as an elevated one-shot interactive task | Not run. The step creates a task with `RunLevel Highest`, i.e. a silent elevation, which the spike did not do. |

No Windows setting, policy, Defender, PATH or registry value was changed. Nothing was installed, so `Remove-AppxPackage`
had nothing to remove; `Get-AppxPackage dev.evecyno.desktop` is empty and `cmdkey /list` has no `eve-cyno-desktop-test`.

## Probe results

Inside MSIX: **not run** (package not installed). `dwmReal` never ran anywhere.

Unpackaged baseline (this tests no MSIX behaviour; it only shows the probe code runs) on the same machine (`electron host --test=msix-probe`, fake EVE with two pilots named `MsixProbe*`,
two consecutive runs, fresh profile), as a reference for what MSIX must reproduce:

```
PROBE cynodPing ok
PROBE keychain ok service eve-cyno-desktop-test
PROBE windowList ok total=12 fake=2 real=10      (counts only; titles are never printed)
PROBE hotkey ok Ctrl+Shift+F9 registered and released
PROBE dwmFake ok register + unregister
PROBE dwmReal skipped (no --real-eve)
PROBE gamelog ok 2 lines read through cynod
PROBE persist ok written; the next run verifies it        (run 1)
PROBE persist ok survived restart                         (run 2)
TEST_PASS
```

Not covered: `dwmReal` (DWM thumbnail of a real EVE window; `--real-eve`) was not run, because it is meant to be
evidence about MSIX. On Linux every Windows-only probe prints `PROBE <name> skipped (not windows)`.

How the probes work: `cynodPing`, `keychain` and `gamelog` call sidecar methods `probe.ping`, `probe.keychain`,
`probe.gamelogRead`. The sidecar methods are fixed to the keychain service `eve-cyno-desktop-test` and the single log file
name `msix-probe.txt`, and the host API has no route to them. `persist` writes a cookie into the partition
`persist:plugin-dev.evecyno.msixprobe`; the next run reads and removes it. After the persist probe, an empty Chromium Cache skeleton may remain under the
plugin partition directory; no cookie or storage data remains.

## Test-runner check (same session)

`test.ps1 -Gui` in the clean checkout, run through an interactive one-shot task: `SUMMARY pass=15 known-fail=0
fixed-known=0 skip=1 fail=0` (the skip is `npm-ci`, `node_modules` present). `%APPDATA%\eve-cyno-desktop` did not exist
before and does not exist after. Environment finding: the first run failed three steps (`deps-clean`, `go-build-windows`,
`build-cynod`) with `error obtaining VCS status: exit status 128`, because the clone is owned by Administrators (created
over SSH) and git refuses it from the non-elevated interactive session ("dubious ownership"). The wrapper set
`GOFLAGS=-buildvcs=false` for that run; `test.ps1` was not touched. On a normal checkout owned by the user this does not occur.

## If a signed or elevated attempt is made later

1. Install from an elevated PowerShell in the user's interactive session (not over SSH; deployment needs the session):
   `Add-AppxPackage -Path host\release-test\EVE-Cyno-test.appx -AllowUnsigned`.
2. Launching needs no elevation (only the install does). The real route is an execution alias, so the app starts through
   a genuine package activation and its children (cynod.exe) stay inside the package. The built package has none yet.
   Add it with electron-builder's `appx.customExtensionsPath` (a relative path to an XML file; `AppxTarget.js`
   `getExtensions`, around line 343, reads it and appends the text inside the manifest's `<Extensions>` element).
   The manifest template declares `uap`, `desktop` and `rescap` but not `uap5`, so the snippet declares it on the element:

   ```xml
   <uap5:Extension xmlns:uap5="http://schemas.microsoft.com/appx/manifest/uap/windows10/5"
       Category="windows.appExecutionAlias" Executable="app\EVE-Cyno Test.exe" EntryPoint="Windows.FullTrustApplication">
     <uap5:AppExecutionAlias>
       <uap5:ExecutionAlias Alias="eve-cyno.exe" />
     </uap5:AppExecutionAlias>
   </uap5:Extension>
   ```

   Element names checked against https://learn.microsoft.com/en-us/uwp/schemas/appxpackage/uapmanifestschema/element-uap5-appexecutionalias
   (`uap5:AppExecutionAlias` takes `uap5:ExecutionAlias`; `desktop:ExecutionAlias` is the older `uap3` form).

   Then `"appx": { "customExtensionsPath": "msix-extensions.xml", "minVersion": "10.0.17134.0" }` in `host/electron-builder.config.cjs`
   (`uap5` needs 10.0.17134), rebuild with `npm run dist:msix:test`, reinstall and run `eve-cyno.exe --test=msix-probe` from PowerShell. This is left
   out of the config now: whether Windows accepts the locally declared namespace can only be checked by building and
   installing, which this spike could not do. Debug fallback only: `Invoke-CommandInDesktopPackage -PackageFamilyName $pfn
   -AppId dev.evecyno.desktop.test -Command <InstallLocation>\app\EVE-Cyno Test.exe -Args '--test=msix-probe' -PreventBreakaway`.
   Microsoft calls it a debugging tool whose token is "similar to, but not identical to" a real activation, and without
   `-PreventBreakaway` the children run outside the package (cynod.exe would escape it and the keychain and gamelog
   probes would test nothing), so a result from it is weaker evidence than the alias.
3. A packaged app has no console. Every `PROBE` and `TEST_` line is also appended to `<userData>\msix-probe.log`
   (a `--test=` run in a test build gets `testEnvDefaults`: `<tmpdir>\eve-cyno-desktop-test-<8 hex of sha256(app root)>\electron\msix-probe.log`,
   e.g. `%TEMP%\eve-cyno-desktop-test-1a2b3c4d\electron\msix-probe.log`; set `EVECYNO_TEST_USER_DATA` to choose another place. Earlier
   runs wrote to the package's virtualized `%APPDATA%\eve-cyno-desktop`). Run it twice
   (the second run checks persistence), once with `--real-eve` for the read-only DWM check; start the fake EVE first
   with pilots named `MsixProbe1,MsixProbe2`.
4. Uninstall: `Get-AppxPackage -AllUsers dev.evecyno.desktop.test | Remove-AppxPackage -AllUsers`, then confirm `cmdkey /list`
   has no `eve-cyno-desktop-test`.
