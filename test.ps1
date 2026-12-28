# One-command local test runner for the desktop app on Windows (host/ + cynod/). No WSL, no CI.
#   powershell -NoProfile -ExecutionPolicy Bypass -File test.ps1          unit group
#   powershell -NoProfile -ExecutionPolicy Bypass -File test.ps1 -Gui     unit group + the GUI group (every GUI test mode; interactive session)
#   powershell -NoProfile -ExecutionPolicy Bypass -File test.ps1 -Only ui-views,ui-home,ui-hotkeys
#       only the named GUI steps (comma-separated names of the GUI group below; they run in the group's order), after npm-ci, the two cynod
#       builds and build-host; the rest of the unit group does not run (with or without -Gui). The isolation is the -Gui group's: a fresh test
#       profile tmp\electron-user-data, tmp\cynod-data, the test-run keychain service, the lock tmp\.test.lock. An unknown name stops before anything runs.
#   powershell -NoProfile -ExecutionPolicy Bypass -File test.ps1 -Packaged   unit group + the test package (dist:win:test): win-fuses, win-asar-integrity,
#       win-egress, win-stack-margin, win-updater-verify (--test=egress, stack-margin, updater run from release-test\win-unpacked), win-package-layout, win-map-packaged
# (-ExecutionPolicy Bypass is process-scoped: no machine policy change is needed.)
# Prints PASS / FAIL / KNOWN-FAIL / FIXED-KNOWN / SKIP per step and a SUMMARY line (same format as test.sh). A GUI step's own SKIP lines (a check
# that does not apply on Windows, with its reason) and INFO lines (a test needed a fallback, such as raising its window) are repeated as
# "info <step>: SKIP ..." and "info <step>: INFO ...". A plain step's SKIP lines and non-zero node:test skip count ("# skip N" or
# "<symbol> skipped N" from the spec reporter) are repeated the same way; its INFO lines are not.
# Exit 1: a step FAILed, or a known finding is fixed (strict xfail: remove its entry from $KnownRe).
# Exit 2: every step was skipped, -Only named an unknown step, or tmp, tmp\electron-user-data or tmp\cynod-data is a link (junction or
# symbolic link): nothing runs then.
# Per-step logs: tmp\test-logs\<step>.log. Per-step timing: a "TIME <step> <seconds>" line after each verdict, tmp\test-logs\timings.tsv (step, seconds, verdict), and SLOWEST (the 10 slowest steps, total wall time) before SUMMARY.
# Memory: no OS-level memory cap (Windows has no systemd-run; test.sh caps at 16G); a plain node step (selftests, build scripts) runs with --max-old-space-size=4096 (4 GiB heap), Electron, go and npm steps are uncapped.
# (No -Changed / cache here: test.sh --changed and go-build-windows's cache are Linux-runner features.)
# Windows results are recorded in docs/platform-notes.md; a step with no record there has not been verified on Windows.
param([switch]$Gui, [switch]$Packaged, [string[]]$Only = @())
$ErrorActionPreference = 'Continue'
Set-Location -LiteralPath $PSScriptRoot
$Root = $PSScriptRoot
# The GUI group in run order (step name = the host npm script test:<name>); multiclient and multiclient-plugin need the fake EVE and xdotool (Linux only).
# updater: on Windows only its in-Electron minisign part runs (the AppImage leg is Linux only).
# market: on Windows the in-Electron index client, the zip reader and the in-process install run (the product-start legs are Linux only).
# e2e-esi: the fake EVE SSO and ESI (tools\fake-sso) and both phases of --test=e2e-esi, then no-fake-tokens (E2eEsi below).
# process-model: without the fake EVE its thumbnail view is a slot view made without a window (never started, no capture).
# stack-margin: the at-cap manifest shapes against the main thread's and the validator worker's stack (dev build).
$GuiSteps = @('sandbox', 'egress', 'api-surface', 'services', 'multiclient', 'overlay-rect', 'process-model', 'stack-margin', 'tray', 'ui-shell', 'ui-views', 'ui-popout', 'ui-notify', 'ui-prompt', 'ui-permwin', 'ui-esiwrite',
  'ui-shots', 'characters-seam', 'ui-characters', 'ui-onboarding', 'ui-settings', 'ui-home', 'ui-hotkeys', 'ui-privacy', 'ui-plugins', 'ui-toastpos', 'ui-themes', 'ui-text-size', 'ui-market', 'ui-market-sources', 'miningledger-market', 'intel-market', 'miningoverlay-market', 'abyss-market', 'ui-updates',
  'updater', 'market', 'e2e-esi')
# miningledger-market (as test.sh): the Mining Ledger installed, updated and uninstalled through the Marketplace pages (a plugin build first).
# miningoverlay-market (as test.sh): the Mining Overlay installed and uninstalled through the Marketplace pages (a plugin build first).
# abyss-market (as test.sh): the Abyss Overlay installed and uninstalled through the Marketplace pages (a plugin build first).
# intel-market (as test.sh): Intel installed, updated and uninstalled through the Marketplace pages (the Map and Intel builds first).
# files (API 1.1.0): files.saveText / openText with scripted dialogs (no OS dialog opens).
$GuiSteps += 'files'
# store (API 1.12.0): the plugin database end to end in the real utility process (--test=store): the reply port, a main killed during a statement, the process environment (the environment by a probe process, a main killed by taskkill); verified on Windows 2026-11-04.
$GuiSteps += 'store'
# gamelog (API 1.2.0): game events end to end against its own fake EVE with a control file (FakeEveStep below).
$GuiSteps += 'gamelog'
# multiclient-plugin: the bundled multiclient plugin's overlay page against the fake EVE (Linux only, skipped below).
$GuiSteps += 'multiclient-plugin'
# multiclient-e2e10: ten fake clients with a restart control file against the real plugin (Linux only, skipped below).
$GuiSteps += 'multiclient-e2e10'
# map-plugin: the bundled map plugin driven by a consumer fixture; needs the plugin build (node plugins/map/scripts/build.mjs, run before it below).
$GuiSteps += 'map-plugin'
# ai (API 1.4.0): the ai namespace against a fake provider on 127.0.0.1 (no network, no keychain); passed on Windows 2026-10-30; later additions have not run there.
$GuiSteps += 'ai'
# ai-vault (AI-T-real-vault): the real cynod with a secrets file (no OS keychain): a key saved through the Settings > AI handler reaches the fake provider, and removing the provider deletes it; not yet run on Windows.
$GuiSteps += 'ai-vault'
# aichat-plugin: the bundled AI chat plugin's page against a fake provider and a fake Product A on 127.0.0.1 (no network, no keychain); needs node plugins\aichat\scripts\build.mjs first (below); passed on Windows 2026-10-30; the 18 checks added since (host.crash, a 200-row IndexedDB, non-ASCII text, the Anthropic and OpenAI rounds and more) have not run on Windows yet.
# The claude-cli checks that need the fake claude (a sh shim: Linux and macOS only) skip on Windows with a visible SKIPPED line: the CC-* process checks, CCS-* turn checks, HA-claude-cli signed-out, SET-claude-cli-test-ok/-signed-out, AC-claude-cli-chat/-slow-data-api/-quit. Those that need no fake run here (CC-path-checks, CC-argv, CC-env-whitelist, CCS settings/policy checks, AC-claude-cli-by-name/-no-gesture). The real claude.exe is covered by the opt-in probe `npm --prefix host run livetest:claudecli` (no model call; `-- --turn` costs one plan turn). The .cmd refusal and the taskkill path of a real turn stay untested.
$GuiSteps += 'aichat-plugin'
# intel-plugin: the Intel plugin's page (its own built folder, not shipped in the package) in the real host with the real map plugin; needs the map and Intel plugin builds first (below).
$GuiSteps += 'intel-plugin'
# miningledger-plugin: the Mining Ledger plugin (its own built folder, not shipped in the package) against synthetic Gamelogs from its own fake EVE with a control file (FakeEveStep below).
$GuiSteps += 'miningledger-plugin'
# miningoverlay-plugin: the Mining Overlay plugin (its own built folder, not shipped in the package) against synthetic Gamelogs from its own fake EVE with a control file (FakeEveStep below).
$GuiSteps += 'miningoverlay-plugin'
# abyss-plugin: the Abyss Overlay plugin (its own built folder, not shipped in the package); Linux only (fake EVE and an xdotool chord), so the Windows run skips it.
$GuiSteps += 'abyss-plugin'
# wasm-csp: the `wasm: true` CSP token in the real host (--test=wasm-csp); reads packages\dogma-wasm\build\dist from dogma-wasm-build above.
$GuiSteps += 'wasm-csp'
# type-icons: images.typeIcon through a loopback image fake in the real host (--test=type-icons); the plugin session's requests stay in eve-plugin://<id>/.
$GuiSteps += 'type-icons'
# fit (API 1.14.0): the real `cynod engine` behind eveCyno.fit (--test=fit); measured on Windows 2026-11-09 (docs/platform-notes.md, Fit engine). The process checks in testmode-fit.ts are Linux /proc only; on Windows they SKIP until they have a Win32 version.
$GuiSteps += 'fit'
# fitmanager (as test.sh's fitmanager_check): the SHIPPED Fit manager in the real host with the real `cynod engine`, and three invented pilots signed in through the fake EVE SSO and ESI (FitManagerStep below); needs the plugin build first.
$GuiSteps += 'fitmanager'
# assets-hubs (as test.sh's assets_hubs_check): the SHIPPED Assets plugin in the real host against the fake SSO, the fake assets ESI and the hub route of a fake data API; AssetsHubsStep below.
$GuiSteps += 'assets-hubs'
# -Only a,b (with -File one string) or -Only a, b (from a PowerShell prompt, an array): split on commas and spaces.
$OnlySteps = @($Only | ForEach-Object { "$_" -split '[,\s]+' } | Where-Object { $_ })
$unknown = @($OnlySteps | Where-Object { $GuiSteps -notcontains $_ })
if ($unknown.Count -gt 0) { Write-Host "test.ps1: -Only takes GUI step names; unknown: $($unknown -join ', '). Known: $($GuiSteps -join ', ')"; exit 2 }
$OnlyMode = $OnlySteps.Count -gt 0
# The GUI group deletes $Root\tmp\electron-user-data and the steps write the test profile and the sidecar data under tmp: $Root must be this
# repository, and neither tmp nor those two folders may be a link (a junction or a symbolic link). Windows PowerShell 5.1's
# Remove-Item -Recurse follows a junction into its target, and the writes would land in the target too.
function Test-ReparsePoint([string]$Path) {
  $it = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
  return [bool]($it -and ($it.Attributes -band [IO.FileAttributes]::ReparsePoint))
}
$TestDirs = @('tmp', 'tmp\electron-user-data', 'tmp\cynod-data', 'tmp\e2e-esi', 'tmp\fitmanager')
$linked = @()
if (-not [string]::IsNullOrEmpty($Root)) { $linked = @($TestDirs | Where-Object { Test-ReparsePoint (Join-Path $Root $_) }) }
if ([string]::IsNullOrEmpty($Root) -or -not (Test-Path -LiteralPath (Join-Path $Root 'host\package.json'))) { Write-Host 'refusing to run: test.ps1 is not at the repository root'; exit 2 }
if ($linked.Count -gt 0) { Write-Host "refusing to run: $($linked -join ', ') is a link (junction or symbolic link); remove the link (rmdir), never its target"; exit 2 }
# One run at a time: the steps rewrite host\dist and the -Gui group deletes the Electron profile. The handle lives until the run ends
# (the try/finally below disposes it, so a dot-sourced or reused session does not keep the lock).
New-Item -ItemType Directory -Force -Path (Join-Path $Root 'tmp') | Out-Null
try { $LockHandle = [IO.File]::Open((Join-Path $Root 'tmp\.test.lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
catch { Write-Host "test.ps1: another run holds tmp\.test.lock"; exit 2 }
$script:ExitCode = 1
$RunStart = Get-Date   # no-fake-tokens reads only logs written after this
try {
$Logs = Join-Path $Root 'tmp\test-logs'
$Limit = 300        # seconds per test step
$BuildLimit = 900   # seconds per build step
$GoLimit = 900      # also the limit of selftest-release; seconds per go test step: the cynod tests do not finish in 300 s on a Windows PC (go-test timed out in 2 of 3 gate runs, go-test-hooks in 3 of 3)
$env:EVECYNO_DEV_RESULTS_DIR = Join-Path $Root 'tmp\test-results'   # dev-only override: test runs never write into the tree
$env:GOWORK = 'off'                                                  # the sidecar is a standalone module
$env:CYNOD_DATA_DIR = Join-Path $Root 'tmp\cynod-data'              # sidecar data: not %APPDATA%
$env:CYNOD_KEYCHAIN_SERVICE = 'eve-cyno-desktop-test-run'          # never the product's, nor the test profile's (sign-ins made by hand)
$env:EVECYNO_TEST_USER_DATA = Join-Path $Root 'tmp\electron-user-data'   # Electron profile + SingletonLock: not %APPDATA%\eve-cyno-desktop
New-Item -ItemType Directory -Force -Path $Logs, $env:EVECYNO_DEV_RESULTS_DIR, $env:CYNOD_DATA_DIR, $env:EVECYNO_TEST_USER_DATA | Out-Null

# ---- known findings (expected failures, strict) -------------------------------------------------------------------
# step -> regex that a single TEST_FAIL finding must match to count as known. Findings in a TEST_FAIL line are joined
# by " | "; a step is KNOWN-FAIL only when every finding is known and the app exited 1; any other finding is a FAIL.
# When a step with an entry here PASSes, the finding is fixed: FIXED-KNOWN, exit 1, until the entry is removed.
$KnownRe = @{}

$script:nPass = 0; $script:nFail = 0; $script:nKnown = 0; $script:nFixed = 0; $script:nSkip = 0
# A step's time is what passed since the previous verdict (its own run plus any setup between them).
$script:Clock = [Diagnostics.Stopwatch]::StartNew(); $script:LastMs = 0; $script:Timings = @()
$TimingsFile = Join-Path $Logs 'timings.tsv'; try { [IO.File]::WriteAllText($TimingsFile, '') } catch { Write-Host "warning: $TimingsFile not reset: $($_.Exception.Message)" } # a locked file must not stop the run
function Write-Time($step, $verdict) {
  $now = $script:Clock.ElapsedMilliseconds; $sec = ($now - $script:LastMs) / 1000.0; $script:LastMs = $now
  $secText = $sec.ToString('0.000', [Globalization.CultureInfo]::InvariantCulture)
  Write-Host "TIME $step $secText"
  try { Add-Content -LiteralPath $TimingsFile -Value "$step`t$secText`t$verdict" -Encoding ASCII -ErrorAction Stop } catch { if (-not $script:TimingsWarned) { $script:TimingsWarned = $true; Write-Host "warning: timings.tsv not written: $($_.Exception.Message)" } }
  $script:Timings += [pscustomobject]@{ Step = $step; Sec = $sec; Verdict = $verdict }
}
function Write-Pass($step) { Write-Host "PASS $step"; $script:nPass++; Write-Time $step 'PASS' }
function Write-Fail($step, $why) { if ($why) { Write-Host "FAIL ${step}: $why" } else { Write-Host "FAIL $step" }; $script:nFail++; Write-Time $step 'FAIL' }
function Write-Skip($step, $why) { Write-Host "SKIP ${step}: $why"; $script:nSkip++; Write-Time $step 'SKIP' }

function Get-LogTail($log) {
  if (-not (Test-Path -LiteralPath $log)) { return '' }
  $t = (Get-Content -LiteralPath $log -Tail 3) -join ' '
  if ($t.Length -gt 400) { $t = $t.Substring(0, 400) }
  return $t
}

# Invoke-Step <limit> <log> <exe> <args...>: runs the command with a time limit, output to the log, returns the exit
# code (124 on timeout; the whole process tree is killed). The command is resolved through PATH (npm.cmd, go.exe).
function Invoke-Step([int]$LimitSec, [string]$Log, [string]$Exe, [string[]]$ArgList) {
  $err = "$Log.err"
  Remove-Item -LiteralPath $Log, $err -ErrorAction SilentlyContinue   # a launch failure never appends to an old log
  $cmd = Get-Command $Exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $cmd) { Set-Content -LiteralPath $Log -Value "command not found: $Exe"; return 127 }
  if ($Exe -eq 'node') { $ArgList = @('--max-old-space-size=4096') + $ArgList }   # the only memory limit test.ps1 has; never for Electron
  $quoted = ($ArgList | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $sp = @{ FilePath = $cmd.Source; PassThru = $true; NoNewWindow = $true; RedirectStandardOutput = $Log; RedirectStandardError = $err }
  if ($quoted) { $sp.ArgumentList = $quoted }
  $p = $null
  # Own throwaway secrets file per step (as test.sh): no step reaches the Windows Credential Manager or another step's file. A file the caller set wins.
  $ownSecrets = -not $env:EVECYNO_TEST_SECRETS_FILE
  if ($ownSecrets) {
    $sd = Join-Path $Logs 'test-secrets'; New-Item -ItemType Directory -Force -Path $sd | Out-Null
    $sf = Join-Path $sd ((Split-Path -Leaf $Log) + '.json'); Remove-Item -LiteralPath $sf -ErrorAction SilentlyContinue
    $env:EVECYNO_TEST_SECRETS_FILE = $sf
  }
  try { $p = Start-Process @sp } catch { $p = $null; Add-Content -LiteralPath $Log -Value "launch failed: $($_.Exception.Message)" }
  finally { if ($ownSecrets) { Remove-Item Env:\EVECYNO_TEST_SECRETS_FILE -ErrorAction SilentlyContinue } }
  if (-not $p) { Add-Content -LiteralPath $Log -Value "launch failed: $Exe"; return 127 }
  $null = $p.Handle   # keep the handle so ExitCode is readable after exit
  if (-not $p.WaitForExit($LimitSec * 1000)) {
    & taskkill.exe /F /T /PID $p.Id 2>&1 | Out-Null
    $p.WaitForExit()
    if (Test-Path -LiteralPath $err) { Get-Content -LiteralPath $err | Add-Content -LiteralPath $Log; Remove-Item -LiteralPath $err }
    return 124
  }
  $code = $p.ExitCode
  if ($null -eq $code) { Add-Content -LiteralPath $Log -Value "launch failed: no exit code for $Exe"; $code = 127 }
  if (Test-Path -LiteralPath $err) { Get-Content -LiteralPath $err | Add-Content -LiteralPath $Log; Remove-Item -LiteralPath $err }
  return $code
}

# Step <name> <limit> <exe> <args...>: plain command step, PASS on exit 0; returns $true on PASS. A selftest- step also needs exactly one end line
# of its own name (as test.sh, scripts/test-steps.sh): a promise that never settles drains the event loop and the script exits 0.
function Step([string]$Name, [int]$LimitSec, [string]$Exe, [string[]]$ArgList) {
  $log = Join-Path $Logs "$Name.log"
  $rc = Invoke-Step $LimitSec $log $Exe $ArgList
  foreach ($l in @(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | Where-Object { $_ -cmatch '^SKIP ' -or $_ -cmatch '^(# skip|\S+ skipped) [1-9]' })) { Write-Host "  info ${Name}: $l" }
  if ($rc -eq 0 -and $Name -cmatch '^selftest-') {
    $re = '^SELFTEST OK ' + [regex]::Escape($Name.Substring(9)) + ' ([1-9][0-9]* checks|0 checks: .+)$'
    $marks = @(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | Where-Object { $_ -cmatch $re })
    if ($marks.Count -ne 1) { Write-Fail $Name "no end marker; last lines: $(Get-LogTail $log)"; return $false }
  }
  if ($rc -eq 0) { Write-Pass $Name; return $true }
  $failLines = (@(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | Where-Object { $_ -cmatch '^FAIL' } | Select-Object -First 5 | ForEach-Object { if ($_.Length -gt 300) { $_.Substring(0, 300) } else { $_ } }) -join ' ')
  if ($failLines) { $failLines += ' ' }   # name the failing checks: a selftest prints them before its closing summary
  $why = if ($rc -eq 124) { "timed out after $LimitSec s (exit 124)" } else { "exit $rc" }
  Write-Fail $Name "$why; ${failLines}last lines: $(Get-LogTail $log)"
  return $false
}

# TestStep <name> <exe> <args...>: an app test mode that prints TEST_PASS / TEST_FAIL <reason> / TEST_PARTIAL <list>.
function TestStep([string]$Name, [string]$Exe, [string[]]$ArgList, [int]$LimitSec = 0) {
  if ($LimitSec -le 0) { $LimitSec = $Limit }
  $log = Join-Path $Logs "$Name.log"
  $rc = Invoke-Step $LimitSec $log $Exe $ArgList
  Write-TestVerdict $Name $log $rc $LimitSec
}

# Get-WholeSkip <lines> <name>: the first "SKIP <name>: <why>" line of a log, or $null. A mode that ran nothing and said so prints it with TEST_PASS
# and exit 0; the verdict is SKIP then, as in test.sh (scripts/test-steps.sh), never PASS.
function Get-WholeSkip($lines, [string]$Name) {
  $re = '^SKIP ' + [regex]::Escape($Name) + ': '
  return @($lines | Where-Object { $_ -cmatch $re }) | Select-Object -First 1
}

# Write-TestVerdict <name> <log> <exit code> [limit]: a timeout (124) is named with the limit when it is given; the verdict of a test mode's log (TestStep's; E2eEsi judges its two phases' log with it).
function Write-TestVerdict([string]$Name, [string]$log, [int]$rc, [int]$LimitSec = 0) {
  $lines = @(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue)
  foreach ($l in ($lines | Where-Object { $_ -match '^TEST_PARTIAL' -or $_ -cmatch '^(SKIP|INFO) ' })) { Write-Host "  info ${Name}: $l" }
  $fails = @($lines | Where-Object { $_ -match '^TEST_FAIL' })
  $hasPass = [bool]($lines | Where-Object { $_ -match '^TEST_PASS' })
  $hasFail = $fails.Count -gt 0
  $to = if ($rc -eq 124) { if ($LimitSec -gt 0) { " (timed out after $LimitSec s)" } else { ' (timeout)' } } else { '' }
  if ($hasPass -and -not $hasFail -and $rc -eq 0) {
    if ($KnownRe.ContainsKey($Name)) {
      Write-Host "FIXED-KNOWN ${Name}: its known finding no longer fails - remove its entry from `$KnownRe in test.ps1"; $script:nFixed++; Write-Time $Name 'FIXED-KNOWN'
    } else {
      $skipLine = Get-WholeSkip $lines $Name
      if ($skipLine) { Write-Skip $Name ($skipLine -replace ('^SKIP ' + [regex]::Escape($Name) + ': '), '') } else { Write-Pass $Name }
    }
    return
  }
  if (-not $hasFail) {
    if ($hasPass) { Write-Fail $Name "TEST_PASS but exit $rc$to" }
    else { Write-Fail $Name "exit $rc$to, no TEST_PASS/TEST_FAIL; last lines: $(Get-LogTail $log)" }
    return
  }
  $findings = @($fails | ForEach-Object { ($_ -replace '^TEST_FAIL\s*', '').Trim() -split ' \| ' } | Where-Object { $_ })
  $reason = $findings -join ' | '
  $re = if ($KnownRe.ContainsKey($Name)) { $KnownRe[$Name] } else { $null }
  $unknown = 0; $known = 0
  foreach ($f in $findings) { if ($re -and $f -match $re) { $known++ } else { $unknown++ } }
  if ($unknown -eq 0 -and $known -gt 0 -and $rc -eq 1) {
    Write-Host "KNOWN-FAIL ${Name}: $reason"; $script:nKnown++; Write-Time $Name 'KNOWN-FAIL'
  } else {
    $x = if ($rc -ne 1) { " (exit $rc)" } else { '' }
    $r = if ($reason) { $reason } else { '(empty TEST_FAIL)' }
    Write-Fail $Name "$r$x"
  }
}

# ---- unit group ---------------------------------------------------------------------------------------------------
# npm-ci: `npm ci` installs exactly the lockfile (never a registry fetch-and-run). It runs on a clean checkout and whenever
# host\package-lock.json changed since the last successful ci: that ci leaves the lockfile's sha256 in a stamp.
$lockStamp = Join-Path $Root 'host\node_modules\.evecyno-lock.sha256'
# Get-FileHash is built into PowerShell 4+; the hash is empty only when the lockfile cannot be read, and then ci runs and
# no stamp is written (as in test.sh).
$lockHash = "$((Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $Root 'host\package-lock.json')).Hash)".ToLowerInvariant()
$stamped = if (Test-Path -LiteralPath $lockStamp) { "$(Get-Content -LiteralPath $lockStamp -Raw)".Trim() } else { '' }
if ($lockHash -and $stamped -eq $lockHash) { Write-Skip 'npm-ci' 'host/node_modules matches package-lock.json' }
elseif ((Step 'npm-ci' $BuildLimit 'npm' @('--prefix', 'host', 'ci')) -and $lockHash) { Set-Content -LiteralPath $lockStamp -Value $lockHash -NoNewline }
# electron-binary: Electron's npm package has no install script; the first require('electron') downloads dist\ (index.js, getElectronPath). npm ci leaves it
# out, so it is loaded once here (as test.sh); when dist\ is already there this does nothing. The steps that call host\node_modules\electron\dist\electron.exe
# directly (selftest-store, selftest-storedelete, plugin-fitmanager, the fake EVE of FakeEveStep) skip when it fails.
$electronOk = Step 'electron-binary' $BuildLimit 'node' @('-e', "require('./host/node_modules/electron')")

if (-not $OnlyMode) {   # -Only: npm-ci and the three builds below run, the rest of the unit group does not
# licenses: scripts/check-licenses.sh needs a POSIX shell; use Git for Windows' bash (never the WSL launcher).
$gitBash = @("$env:ProgramFiles\Git\bin\bash.exe", "${env:ProgramFiles(x86)}\Git\bin\bash.exe") |
  Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if ($gitBash) { $null = Step 'licenses' $Limit $gitBash @('scripts/check-licenses.sh') }
else { Write-Skip 'licenses' 'Git for Windows bash not found' }

# deps-clean: the sidecar must not depend on the private monorepo's modules (their Go paths contain /EVE-Cyno/ for the old monorepo or github.com/eve-cyno/web/ for the web repo); same rule as scripts/check-deps.sh.
function DepsClean {
  $log = Join-Path $Logs 'deps-clean.log'
  $rc = Invoke-Step $Limit $log 'go' @('-C', 'cynod', 'list', '-deps', './...')
  if ($rc -ne 0) { Write-Fail 'deps-clean' "go list exit ${rc}: $(Get-LogTail $log)"; return }
  $n = @(Get-Content -LiteralPath $log | Where-Object { $_ -cmatch '/EVE-Cyno/|github\.com/eve-cyno/web/' }).Count
  if ($n -eq 0) { Write-Pass 'deps-clean' } else { Write-Fail 'deps-clean' "$n private-repo imports" }
}
DepsClean

$null = Step 'go-vet' $Limit 'go' @('-C', 'cynod', 'vet', './...')
# -race needs cgo (a C compiler); without gcc the step runs plain `go test`.
$race = @()
if (Get-Command gcc -ErrorAction SilentlyContinue) { $race = @('-race') } else { Write-Host '  info go-test: -race skipped (no gcc)' }
$null = Step 'go-test' $GoLimit 'go' (@('-C', 'cynod', 'test') + $race + @('./...'))
$null = Step 'go-test-hooks' $GoLimit 'go' (@('-C', 'cynod', 'test') + $race + @('-tags', 'testhooks', './...'))
# The all-implant sweeps check every 8th implant under -race; this step runs them over every implant, without -race.
$env:ENGINE_FULL_SWEEP = '1'
$null = Step 'go-engine-sweep' $GoLimit 'go' @('-C', 'cynod', 'test', '-count=1', '-run', 'TestImplantBonus', './internal/engine')
Remove-Item Env:ENGINE_FULL_SWEEP -ErrorAction SilentlyContinue
$null = Step 'go-vet-hooks' $Limit 'go' @('-C', 'cynod', 'vet', '-tags', 'testhooks', './...')
$null = Step 'go-build-windows' $BuildLimit 'go' @('-C', 'cynod', 'build', './...')   # native on Windows: GOOS=windows GOARCH=amd64
$null = Step 'shared-sync' $Limit 'node' @('host/scripts/sync-shared.mjs', '--check')
# The local compiler only: `npm exec -- tsc` would fetch the unrelated registry package tsc when host\node_modules is missing.
# plugin-api-pack: builds packages/plugin-api (the host's types come from its dist, so it runs before the host tsc steps).
$null = Step 'plugin-api-pack' $BuildLimit 'node' @('scripts/check-plugin-api-pack.mjs')
$null = Step 'tsc' $BuildLimit (Join-Path $Root 'host\node_modules\.bin\tsc.cmd') @('-p', 'host', '--noEmit')
$null = Step 'tsc-renderer' $BuildLimit (Join-Path $Root 'host\node_modules\.bin\tsc.cmd') @('-p', 'host/tsconfig.renderer.json', '--noEmit')
}

$built = $true
# Two sidecars: the product has no test seams; the test one (-tags testhooks) is what every host test and GUI mode starts.
if (-not (Step 'build-cynod-product' $BuildLimit 'go' @('-C', 'cynod', 'build', '-o', 'bin/product/cynod.exe', './cmd/cynod'))) { $built = $false }
if (-not (Step 'build-cynod-test' $BuildLimit 'go' @('-C', 'cynod', 'build', '-tags', 'testhooks', '-o', 'bin/test/cynod.exe', './cmd/cynod'))) { $built = $false }
if (-not (Step 'build-host' $BuildLimit 'npm' @('--prefix', 'host', 'run', 'build:test'))) { $built = $false }
if (-not $OnlyMode) {
# cynod-product-no-hooks: the product binary has no testhooks tag and none of the test strings (scripts/check-cynod-product.sh, Git for Windows' bash).
if ($built -and $gitBash) { $null = Step 'cynod-product-no-hooks' $Limit $gitBash @('scripts/check-cynod-product.sh') }
elseif ($built) { Write-Skip 'cynod-product-no-hooks' 'Git for Windows bash not found' }
else { Write-Skip 'cynod-product-no-hooks' 'build failed' }
# store-core-build: the plugin database's guard, engine and fake (packages/store-core) build before the selftests. The node:test suite runs once, inside
# selftest-store (ST-package-suite-on-shipped-runtime, Electron as Node, below): system Node 22 has no setAuthorizer and an older SQLite (Windows run 2026-11-04: 66 of 67 failed there).
$null = Step 'store-core-build' $BuildLimit 'node' @('packages/store-core/scripts/build.mjs')
# plugin-assets-build: as test.sh, before the selftests and with --release. The build/ output the plugin-assets tests read is the same with or without it; --release also refreshes plugins\assets\dist (the folder
# selftest-packaging PK-builtin-assets-release-folder checks and electron-builder ships), checks it and writes the zip, so selftest-packaging never reads a stale one (it requires it when this build ran).
$assetsBuilt = Step 'plugin-assets-build' $BuildLimit 'node' @('plugins/assets/scripts/build.mjs', '--release')
# selftest-cynod spawns .sh fixtures, which Windows cannot run: there its supervisor checks print SKIP (not PASS) and the step passes on the rest.
foreach ($t in 'mcgen', 'cynod', 'hostapi', 'esiquery', 'manifest', 'hotkeys', 'egress', 'paths', 'buildinfo', 'grants', 'namespaces', 'chat', 'windows', 'overlays', 'thumbnails', 'storage', 'exitflush', 'contributions', 'services', 'preload', 'loader', 'popouts', 'desktopentry', 'tray', 'authurl', 'vault', 'clipboard', 'hostui', 'parity', 'windowstate', 'present', 'views', 'prefs', 'palette', 'notify', 'prompts', 'presence', 'characters', 'themes', 'textsize-control', 'homefit', 'toastpos', 'privacy', 'uninstall', 'settingsform', 'minisign', 'fetch', 'packaging', 'logfile', 'hardening', 'updater', 'release', 'sign', 'freeze', 'testhelpers', 'market-index', 'market-client', 'market-sources', 'market-shots', 'zip', 'names', 'hostui-market', 'install', 'revoke', 'plugin-updates', 'devplugin', 'files', 'filesstream', 'multiclient-manifest', 'gamelog', 'universe-pack', 'types-pack', 'datapacks', 'map-manifest', 'portraits', 'typeicons', 'map-themes', 'miningledger-manifest', 'intel-ext', 'ai-providers', 'ai', 'dataapi', 'datasets', 'hostui-ai', 'store', 'storehost', 'storedelete', 'fitengine', 'fitmethods', 'fitproc', 'bundled-grants', 'esiwrite', 'hostguard') {
  # selftest-store runs on the shipped runtime (Electron as Node): the app's SQLite is newer than the system Node's, and the test pins the shipped one.
  if ($built -and -not $electronOk -and ($t -eq 'store' -or $t -eq 'storedelete')) { Write-Skip "selftest-$t" 'electron binary missing' }
  elseif ($built -and ($t -eq 'store' -or $t -eq 'storedelete')) {
    $env:ELECTRON_RUN_AS_NODE = '1'
    try { $null = Step "selftest-$t" $Limit (Join-Path $Root 'host\node_modules\electron\dist\electron.exe') @("host/dist/selftest-$t.js") } finally { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
  }
  elseif ($built -and $t -eq 'packaging' -and $assetsBuilt) {
    $env:EVECYNO_REQUIRE_ASSETS_DIST = '1'
    try { $null = Step "selftest-$t" $Limit 'node' @("host/dist/selftest-$t.js") } finally { Remove-Item Env:EVECYNO_REQUIRE_ASSETS_DIST -ErrorAction SilentlyContinue }
  }
  elseif ($built -and $t -eq 'release') { $null = Step "selftest-$t" $GoLimit 'node' @("host/dist/selftest-$t.js") }   # about 145 node children: 23 s on Linux, over 300 s on a Windows PC (exit 124)
  elseif ($built) { $null = Step "selftest-$t" $Limit 'node' @("host/dist/selftest-$t.js") }
  else { Write-Skip "selftest-$t" 'build failed' }
}
if ($env:EVECYNO_LOAD_TESTS -eq '1') {   # opt-in: loads the whole machine; run it after changes to validator.ts, contributions.ts or selftest-contributions.ts
  if ($built) { $null = Step 'loadtest-contributions' $Limit 'node' @('host/dist/loadtest-contributions.js') } else { Write-Skip 'loadtest-contributions' 'build failed' }
}
# universe-pack-current: the committed pack (host/data/sde.universe) matches its manifest.
$null = Step 'universe-pack-current' $Limit 'node' @('host/scripts/build-universe-pack.mjs', '--check')
# types-pack-current: the committed pack (host/data/sde.types) matches its manifest.
$null = Step 'types-pack-current' $Limit 'node' @('host/scripts/build-types-pack.mjs', '--check')
# intel-ships-current: the committed ship table (plugins/intel/static/ships.json) is well formed.
$null = Step 'intel-ships-current' $Limit 'node' @('plugins/intel/scripts/build-ships.mjs', '--check')
# plugin-multiclient: the bundled plugin's sources (plugins/multiclient) build with the host's TypeScript; its node:test tests run on the build.
if (Step 'plugin-multiclient-build' $BuildLimit 'node' @('plugins/multiclient/scripts/build.mjs')) { $null = Step 'plugin-multiclient' $Limit 'node' @('--test', 'plugins/multiclient/build/test/*.test.js') } else { Write-Skip 'plugin-multiclient' 'build failed' }
# plugin-map: the bundled map plugin's sources (plugins/map) build with the host's TypeScript; its node:test tests run on the build (and on the bundled universe pack).
if (Step 'plugin-map-build' $BuildLimit 'node' @('plugins/map/scripts/build.mjs')) { $null = Step 'plugin-map' $Limit 'node' @('--test', 'plugins/map/build/test/*.test.js') } else { Write-Skip 'plugin-map' 'build failed' }
# plugin-miningledger: the Mining Ledger plugin's sources (plugins/miningledger) build with the host's TypeScript; its node:test tests run on the build.
if (Step 'plugin-miningledger-build' $BuildLimit 'node' @('plugins/miningledger/scripts/build.mjs')) { $null = Step 'plugin-miningledger' $Limit 'node' @('--test', 'plugins/miningledger/build/test/*.test.js') } else { Write-Skip 'plugin-miningledger' 'build failed' }
# plugin-miningoverlay: the Mining Overlay plugin's sources (plugins/miningoverlay) build with the host's TypeScript; its node:test tests run on the build.
if (Step 'plugin-miningoverlay-build' $BuildLimit 'node' @('plugins/miningoverlay/scripts/build.mjs')) { $null = Step 'plugin-miningoverlay' $Limit 'node' @('--test', 'plugins/miningoverlay/build/test/*.test.js') } else { Write-Skip 'plugin-miningoverlay' 'build failed' }
# plugin-abyss: the Abyss Overlay plugin's sources (plugins/abyss) build with the host's TypeScript; its node:test tests run on the build.
if (Step 'plugin-abyss-build' $BuildLimit 'node' @('plugins/abyss/scripts/build.mjs')) { $null = Step 'plugin-abyss' $Limit 'node' @('--test', 'plugins/abyss/build/test/*.test.js') } else { Write-Skip 'plugin-abyss' 'build failed' }
# plugin-fitmanager: the Fit manager plugin's sources (plugins/fitmanager) build with the host's TypeScript into plugins/fitmanager/build (the tests read their fixtures from the plugin root, so no --out); both compiled test globs run on the build.
# The build needs no SQLite, so it stays on system node. The tests run on the shipped runtime (Electron as Node, as selftest-store): the store fake needs node:sqlite setAuthorizer, which system Node 22 lacks (Windows run 2026-11-05: 111 of 1599 failed there).
if (-not (Step 'plugin-fitmanager-build' $BuildLimit 'node' @('plugins/fitmanager/scripts/build.mjs'))) { Write-Skip 'plugin-fitmanager' 'build failed' }
elseif (-not $electronOk) { Write-Skip 'plugin-fitmanager' 'electron binary missing' }
else {
  $env:ELECTRON_RUN_AS_NODE = '1'
  try { $null = Step 'plugin-fitmanager' $Limit (Join-Path $Root 'host\node_modules\electron\dist\electron.exe') @('--test', '--test-concurrency=4', 'plugins/fitmanager/build/test/*.test.js', 'plugins/fitmanager/build/test/gui/*.test.js') } finally { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
}
# plugin-assets: the Assets plugin's tests (plugins/assets/scripts/test.mjs, built above) run on the shipped runtime (Electron as Node), like plugin-fitmanager: its store fake needs node:sqlite setAuthorizer, which system Node 22 lacks.
if (-not $assetsBuilt) { Write-Skip 'plugin-assets' 'build failed' }
elseif (-not $electronOk) { Write-Skip 'plugin-assets' 'electron binary missing' }
else {
  $env:ELECTRON_RUN_AS_NODE = '1'
  try { $null = Step 'plugin-assets' $Limit (Join-Path $Root 'host\node_modules\electron\dist\electron.exe') @('plugins/assets/scripts/test.mjs') } finally { Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue }
}
# plugin-aichat: the AI Chat plugin's sources (plugins/aichat) build with the host's TypeScript; its node:test tests run on the build.
if (Step 'plugin-aichat-build' $BuildLimit 'node' @('plugins/aichat/scripts/build.mjs')) { $null = Step 'plugin-aichat' $Limit 'node' @('--test', 'plugins/aichat/build/test/*.test.js') } else { Write-Skip 'plugin-aichat' 'build failed' }
# plugin-intel: the Intel plugin's sources (plugins/intel) build with the host's TypeScript; its node:test tests run on the build (and on the bundled universe pack).
if (Step 'plugin-intel-build' $BuildLimit 'node' @('plugins/intel/scripts/build.mjs')) { $null = Step 'plugin-intel' $Limit 'node' @('--test', 'plugins/intel/build/test/*.test.js') } else { Write-Skip 'plugin-intel' 'build failed' }
# gamelog-state: the pure state-machine package (packages/gamelog-state) builds with the host's TypeScript; its node:test tests run on the build.
if (Step 'gamelog-state-build' $BuildLimit 'node' @('packages/gamelog-state/scripts/build.mjs')) { $null = Step 'gamelog-state' $Limit 'node' @('--test', 'packages/gamelog-state/build/test/*.test.js') } else { Write-Skip 'gamelog-state' 'build failed' }
# dogma-wasm (as test.sh): the engine compiled to js/wasm and its client package. dogma-wasm-build; dogma-wasm (the package's unit tests); dogma-wasm-oracle (the product cynod.exe built above against the WASM, 1200 s).
# dogma-wasm-gojs is Linux only (go_js_wasm_exec is a shell script): a visible SKIP here; the oracle itself runs on Windows.
if (Step 'dogma-wasm-build' $BuildLimit 'node' @('packages/dogma-wasm/scripts/build.mjs')) {
  $null = Step 'dogma-wasm' $Limit 'node' @('packages/dogma-wasm/scripts/test.mjs')
  if ($built) { $null = Step 'dogma-wasm-oracle' 1200 'node' @('--test', 'packages/dogma-wasm/test/oracle.test.mjs') } else { Write-Skip 'dogma-wasm-oracle' 'build failed' }
} else { Write-Skip 'dogma-wasm' 'build failed'; Write-Skip 'dogma-wasm-oracle' 'build failed' }
Write-Skip 'dogma-wasm-gojs' 'Linux only: go_js_wasm_exec is a shell script'
# industry-wasm / plugin-industry: the build needs the eve-cyno-data checkout and its SDE SQLite and a reproducible Go build; no Windows equivalent yet, a visible SKIP.
foreach ($s in 'industry-wasm-build', 'industry-wasm', 'plugin-industry-build', 'plugin-industry') { Write-Skip $s 'Linux only: no Windows equivalent yet' }
}

# E2eEsi (as test.sh's e2e-esi and no-fake-tokens): the fake EVE SSO and ESI (tools\fake-sso\server.mjs on 127.0.0.1, its stdout in
# tmp\test-logs\fake-sso.log) and both phases of --test=e2e-esi on one profile and one sidecar data dir under tmp\e2e-esi, with the three
# testhooks overrides and EVECYNO_CALLBACK_PORT (a free loopback port) set for these two runs only. The fake's tree is killed afterwards.
# no-fake-tokens then fails when a log written since the run started holds FAKE-TOKEN- (the fake's refresh tokens and codes) or the
# base64url segment of the fake's fixed JWT header (its access tokens): the step logs, the fake's, and the app log files of the GUI
# profile and of the e2e profile (which take cynod's stderr too).
# FitManagerStep (as test.sh's fitmanager_check): the e2e environment of E2eEsi (the fake SSO and ESI, stdout in tmp\test-logs\fake-sso-fitmanager.log; the three testhooks
# overrides, EVECYNO_CALLBACK_PORT, a throwaway profile and cynod data dir under tmp\fitmanager) around one run of test:fitmanager. Set for this step only; the fake's tree is killed afterwards.
function FitManagerStep {
  $name = 'fitmanager'
  $d = Join-Path $Root 'tmp\fitmanager'
  $log = Join-Path $Logs "$name.log"
  $fakeLog = Join-Path $Logs 'fake-sso-fitmanager.log'
  $keys = 'EVECYNO_TEST_SSO_METADATA_URL', 'EVECYNO_TEST_ESI_BASE_URL', 'EVECYNO_TEST_SECRETS_FILE', 'EVECYNO_CALLBACK_PORT', 'EVECYNO_TEST_USER_DATA', 'CYNOD_DATA_DIR'
  $saved = @{}
  foreach ($k in $keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
  $fake = $null
  try {
    $why = $null
    $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (Test-ReparsePoint $d) { $why = 'tmp\fitmanager is a link' }
    elseif (-not $node) { $why = 'node not found' }
    else {
      Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
      New-Item -ItemType Directory -Force -Path (Join-Path $d 'electron'), (Join-Path $d 'cynod') | Out-Null
      Remove-Item -LiteralPath $log, $fakeLog, "$fakeLog.err" -ErrorAction SilentlyContinue
      $fake = Start-Process -FilePath $node.Source -ArgumentList ('"' + (Join-Path $Root 'tools\fake-sso\server.mjs') + '"') -PassThru -NoNewWindow -RedirectStandardOutput $fakeLog -RedirectStandardError "$fakeLog.err"
      $port = $null
      for ($i = 0; $i -lt 100 -and -not $port; $i++) {
        try { $m = Select-String -LiteralPath $fakeLog -Pattern '^FAKE_SSO_READY (\d+)$' -ErrorAction Stop | Select-Object -First 1; if ($m) { $port = $m.Matches[0].Groups[1].Value } } catch { }
        if (-not $port) { if ($fake.HasExited) { break }; Start-Sleep -Milliseconds 100 }
      }
      if (-not $port) { $why = 'no FAKE_SSO_READY within 10 s (tmp\test-logs\fake-sso-fitmanager.log)' }
    }
    if ($why) { Write-Fail $name $why }
    else {
      $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
      $listener.Start(); $cb = ([Net.IPEndPoint]$listener.LocalEndpoint).Port; $listener.Stop()
      $env:EVECYNO_TEST_SSO_METADATA_URL = "http://127.0.0.1:$port/.well-known/oauth-authorization-server"
      $env:EVECYNO_TEST_ESI_BASE_URL = "http://127.0.0.1:$port"
      $env:EVECYNO_TEST_SECRETS_FILE = Join-Path $d 'secrets.json'
      $env:EVECYNO_CALLBACK_PORT = "$cb"
      $env:EVECYNO_TEST_USER_DATA = Join-Path $d 'electron'
      $env:CYNOD_DATA_DIR = Join-Path $d 'cynod'
      # Longer than the other steps: test.sh gives it 960 s; it takes about 380 s on Linux.
      $fmLimit = 960
      $rc = Invoke-Step $fmLimit $log 'npm' @('--prefix', 'host', 'run', 'test:fitmanager')
      Write-TestVerdict $name $log $rc $fmLimit
    }
  } catch {
    Write-Fail $name "setup failed: $($_.Exception.GetType().Name)"
  } finally {
    if ($fake -and -not $fake.HasExited) { & taskkill.exe /F /T /PID $fake.Id 2>&1 | Out-Null }
    if ($fake) { $null = $fake.WaitForExit(2000) }
    if (Test-Path -LiteralPath "$fakeLog.err") { Get-Content -LiteralPath "$fakeLog.err" | Add-Content -LiteralPath $fakeLog; Remove-Item -LiteralPath "$fakeLog.err" -ErrorAction SilentlyContinue }
    foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
  }
}

# AssetsHubsStep (as test.sh's assets_hubs_check): the fake SSO and the fake assets ESI (stdout in tmp\test-logs\assets-hubs-sso.log and assets-hubs-esi.log; the three testhooks overrides,
# EVECYNO_CALLBACK_PORT, a throwaway profile and cynod data dir under tmp\assets-hubs) around one run of test:assets-hubs. Set for this step only; both fakes' trees are killed afterwards.
function AssetsHubsStep {
  $name = 'assets-hubs'
  $d = Join-Path $Root 'tmp\assets-hubs'
  $log = Join-Path $Logs "$name.log"
  $keys = 'EVECYNO_TEST_SSO_METADATA_URL', 'EVECYNO_TEST_ESI_BASE_URL', 'EVECYNO_TEST_SECRETS_FILE', 'EVECYNO_CALLBACK_PORT', 'EVECYNO_TEST_USER_DATA', 'CYNOD_DATA_DIR'
  $saved = @{}
  foreach ($k in $keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
  $procs = @()
  try {
    $why = $null
    $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (Test-ReparsePoint $d) { $why = 'tmp\assets-hubs is a link' }
    elseif (-not $node) { $why = 'node not found' }
    else {
      Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
      New-Item -ItemType Directory -Force -Path (Join-Path $d 'electron'), (Join-Path $d 'cynod') | Out-Null
      $ports = @{}
      foreach ($f in @(@('sso', 'tools\fake-sso\server.mjs'), @('esi', 'tools\fake-assets-esi\server.mjs'))) {
        $fl = Join-Path $Logs "assets-hubs-$($f[0]).log"
        Remove-Item -LiteralPath $fl, "$fl.err" -ErrorAction SilentlyContinue
        $p = Start-Process -FilePath $node.Source -ArgumentList ('"' + (Join-Path $Root $f[1]) + '"') -PassThru -NoNewWindow -RedirectStandardOutput $fl -RedirectStandardError "$fl.err"
        $procs += $p
        $port = $null
        for ($i = 0; $i -lt 100 -and -not $port; $i++) {
          try { $m = Select-String -LiteralPath $fl -Pattern '^[A-Z_]*READY (\d+)$' -ErrorAction Stop | Select-Object -First 1; if ($m) { $port = $m.Matches[0].Groups[1].Value } } catch { }
          if (-not $port) { if ($p.HasExited) { break }; Start-Sleep -Milliseconds 100 }
        }
        if (-not $port) { $why = "the fake $($f[0]) did not start within 10 s (tmp\test-logs\assets-hubs-$($f[0]).log)"; break }
        $ports[$f[0]] = $port
      }
    }
    if ($why) { Write-Fail $name $why }
    else {
      $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
      $listener.Start(); $cb = ([Net.IPEndPoint]$listener.LocalEndpoint).Port; $listener.Stop()
      $env:EVECYNO_TEST_SSO_METADATA_URL = "http://127.0.0.1:$($ports['sso'])/.well-known/oauth-authorization-server"
      $env:EVECYNO_TEST_ESI_BASE_URL = "http://127.0.0.1:$($ports['esi'])"
      $env:EVECYNO_TEST_SECRETS_FILE = Join-Path $d 'secrets.json'
      $env:EVECYNO_CALLBACK_PORT = "$cb"
      $env:EVECYNO_TEST_USER_DATA = Join-Path $d 'electron'
      $env:CYNOD_DATA_DIR = Join-Path $d 'cynod'
      $rc = Invoke-Step $Limit $log 'npm' @('--prefix', 'host', 'run', 'test:assets-hubs')
      Write-TestVerdict $name $log $rc $Limit
    }
  } catch {
    Write-Fail $name "setup failed: $($_.Exception.GetType().Name)"
  } finally {
    foreach ($p in $procs) { if ($p -and -not $p.HasExited) { & taskkill.exe /F /T /PID $p.Id 2>&1 | Out-Null }; if ($p) { $null = $p.WaitForExit(2000) } }
    foreach ($n in 'sso', 'esi') { $fl = Join-Path $Logs "assets-hubs-$n.log"; if (Test-Path -LiteralPath "$fl.err") { Get-Content -LiteralPath "$fl.err" | Add-Content -LiteralPath $fl; Remove-Item -LiteralPath "$fl.err" -ErrorAction SilentlyContinue } }
    foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
  }
}

# FakeEveStep: a step against a fake EVE of its own (tools/fake-eve with --logs and --control, as test.sh): the fake gets its own profile, the step its own app
# profile and cynod data dir, the step starts when every pilot has a Gamelog, and the fake and all it started end with the step. $Pilots is comma separated.
# $Characters, if any, is the vault index the step needs. $NoNames: strings that must not reach the step log; only the verdict is printed, never a name.
function FakeEveStep([string]$Name, [string]$Pilots, [string]$Folder, [string]$ControlVar, [string]$PilotVar, [int]$StepLimit, [string]$Characters, [string[]]$NoNames) {
  if (-not $electronOk) { Write-Skip $Name 'electron binary missing'; return }   # the fake EVE runs on host\node_modules\electron\dist\electron.exe
  $d = Join-Path $Root "tmp\$Folder"
  $log = Join-Path $Logs "$Name.log"
  $fakeLog = Join-Path $Logs "$Name-fake-eve.log"
  $evelogs = Join-Path $d 'evelogs'
  $control = Join-Path $d 'control'
  $want = @($Pilots -split ',').Count
  $values = @{
    FAKE_EVE_USER_DATA = (Join-Path $d 'fake-eve'); EVE_LOGS_DIR = $evelogs; CYNOD_DATA_DIR = (Join-Path $d 'cynod-data')
    EVECYNO_TEST_USER_DATA = (Join-Path $d 'electron-mode'); $ControlVar = $control; $PilotVar = $Pilots
  }
  $saved = @{}
  foreach ($k in $values.Keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
  $fake = $null
  try {
    if (Test-ReparsePoint $d) { Write-Fail $Name "tmp\$Folder is a link"; return }
    Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $values.FAKE_EVE_USER_DATA, $evelogs, $values.CYNOD_DATA_DIR, $values.EVECYNO_TEST_USER_DATA | Out-Null
    if ($Characters) { Set-Content -LiteralPath (Join-Path $values.CYNOD_DATA_DIR 'characters.json') -Value $Characters -Encoding ascii }
    foreach ($k in $values.Keys) { [Environment]::SetEnvironmentVariable($k, $values[$k]) }
    Remove-Item -LiteralPath $fakeLog, "$fakeLog.err" -ErrorAction SilentlyContinue
    $fakeArgs = ". --pilots=$Pilots `"--logs=$evelogs`" --interval=317 `"--control=$control`""
    $fake = Start-Process -FilePath (Join-Path $Root 'host\node_modules\electron\dist\electron.exe') -ArgumentList $fakeArgs -WorkingDirectory (Join-Path $Root 'tools\fake-eve') -PassThru -NoNewWindow -RedirectStandardOutput $fakeLog -RedirectStandardError "$fakeLog.err"
    $null = $fake.Handle
    $have = 0
    for ($i = 0; $i -lt 600 -and $have -lt $want; $i++) {
      $have = @(Get-ChildItem -Path (Join-Path $evelogs 'Gamelogs\*.txt') -ErrorAction SilentlyContinue).Count
      if ($have -lt $want) { if ($fake.HasExited) { break }; Start-Sleep -Milliseconds 100 }
    }
    if ($have -lt $want) { Write-Fail $Name "the fake EVE wrote $have of $want Gamelogs (tmp\test-logs\$Name-fake-eve.log)"; return }
    $rc = Invoke-Step $StepLimit $log 'npm' @('--prefix', 'host', 'run', "test:$Name")
    if ($NoNames.Count -gt 0) {
      if (-not (Test-Path -LiteralPath $log)) { Add-Content -LiteralPath $log -Value "TEST_FAIL ${Name}: the name scan could not read the step log" }
      elseif (Select-String -LiteralPath $log -SimpleMatch -Pattern $NoNames -Quiet) { Add-Content -LiteralPath $log -Value "TEST_FAIL ${Name}: a fake name is in the step log" }
    }
    Write-TestVerdict $Name $log $rc $StepLimit
  } finally {
    if ($fake -and -not $fake.HasExited) { & taskkill.exe /F /T /PID $fake.Id 2>&1 | Out-Null }
    foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
  }
}

function E2eEsi {
  $name = 'e2e-esi'
  $d = Join-Path $Root 'tmp\e2e-esi'
  $log = Join-Path $Logs "$name.log"
  $fakeLog = Join-Path $Logs 'fake-sso.log'
  $keys = 'EVECYNO_TEST_SSO_METADATA_URL', 'EVECYNO_TEST_ESI_BASE_URL', 'EVECYNO_TEST_SECRETS_FILE', 'EVECYNO_CALLBACK_PORT', 'EVECYNO_TEST_USER_DATA', 'CYNOD_DATA_DIR'
  $saved = @{}
  foreach ($k in $keys) { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
  $fake = $null
  try {
    $why = $null
    $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (Test-ReparsePoint $d) { $why = 'tmp\e2e-esi is a link' }
    elseif (-not $node) { $why = 'node not found' }
    else {
      Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
      New-Item -ItemType Directory -Force -Path (Join-Path $d 'electron'), (Join-Path $d 'cynod') | Out-Null
      Remove-Item -LiteralPath $log, $fakeLog, "$fakeLog.err" -ErrorAction SilentlyContinue
      $fake = Start-Process -FilePath $node.Source -ArgumentList ('"' + (Join-Path $Root 'tools\fake-sso\server.mjs') + '"') -PassThru -NoNewWindow -RedirectStandardOutput $fakeLog -RedirectStandardError "$fakeLog.err"
      $port = $null
      for ($i = 0; $i -lt 100 -and -not $port; $i++) {
        try { $m = Select-String -LiteralPath $fakeLog -Pattern '^FAKE_SSO_READY (\d+)$' -ErrorAction Stop | Select-Object -First 1; if ($m) { $port = $m.Matches[0].Groups[1].Value } } catch { }
        if (-not $port) { if ($fake.HasExited) { break }; Start-Sleep -Milliseconds 100 }
      }
      if (-not $port) { $why = 'no FAKE_SSO_READY within 10 s (tmp\test-logs\fake-sso.log)' }
    }
    if ($why) { Write-Fail $name $why }
    else {
      $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
      $listener.Start(); $cb = ([Net.IPEndPoint]$listener.LocalEndpoint).Port; $listener.Stop()
      $env:EVECYNO_TEST_SSO_METADATA_URL = "http://127.0.0.1:$port/.well-known/oauth-authorization-server"
      $env:EVECYNO_TEST_ESI_BASE_URL = "http://127.0.0.1:$port"
      $env:EVECYNO_TEST_SECRETS_FILE = Join-Path $d 'secrets.json'
      $env:EVECYNO_CALLBACK_PORT = "$cb"
      $env:EVECYNO_TEST_USER_DATA = Join-Path $d 'electron'
      $env:CYNOD_DATA_DIR = Join-Path $d 'cynod'
      $rc = Invoke-Step $Limit $log 'npm' @('--prefix', 'host', 'run', 'test:e2e-esi', '--', '--phase=first')
      if ($rc -eq 0) {
        $second = Join-Path $Logs "$name-restart.log"
        $rc = Invoke-Step $Limit $second 'npm' @('--prefix', 'host', 'run', 'test:e2e-esi', '--', '--phase=restart')
        Get-Content -LiteralPath $second -ErrorAction SilentlyContinue | Add-Content -LiteralPath $log
        Remove-Item -LiteralPath $second -ErrorAction SilentlyContinue
      } else { Add-Content -LiteralPath $log -Value 'INFO the restart phase did not run: the first phase failed' }
      Write-TestVerdict $name $log $rc $Limit
    }
  } catch {
    Write-Fail $name "setup failed: $($_.Exception.GetType().Name)"
  } finally {
    if ($fake -and -not $fake.HasExited) { & taskkill.exe /F /T /PID $fake.Id 2>&1 | Out-Null }
    if ($fake) { $null = $fake.WaitForExit(2000) }   # its redirected streams are closed before the .err file is read
    if (Test-Path -LiteralPath "$fakeLog.err") { Get-Content -LiteralPath "$fakeLog.err" | Add-Content -LiteralPath $fakeLog; Remove-Item -LiteralPath "$fakeLog.err" -ErrorAction SilentlyContinue }
    foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
  }
  # no-fake-tokens: a scan of nothing proves nothing, so the e2e profile's log and the fake's log must exist and be from this run.
  $fresh = { param($p) (Test-Path -LiteralPath $p) -and (Get-Item -LiteralPath $p).Length -gt 0 -and (Get-Item -LiteralPath $p).LastWriteTime -ge $RunStart }
  if (-not (& $fresh (Join-Path $d 'electron\logs\eve-cyno.log')) -or -not (& $fresh $fakeLog)) {
    Write-Fail 'no-fake-tokens' "nothing to scan: the e2e profile's log or tmp\test-logs\fake-sso.log is missing or older than this run"
    return
  }
  $fakeJwt = 'eyJhbGciOiJSUzI1NiIsImtpZCI6ImZha2Utc3NvLTEiLCJ0eXAiOiJKV1QifQ'   # base64url of {"alg":"RS256","kid":"fake-sso-1","typ":"JWT"}
  $files = @(Get-ChildItem -LiteralPath $Logs -Filter '*.log' -File -ErrorAction SilentlyContinue) +
    @(foreach ($dir in @(Join-Path $Root 'tmp\electron-user-data\logs') + @(Get-ChildItem -LiteralPath (Join-Path $Root 'tmp') -Directory -ErrorAction SilentlyContinue | ForEach-Object { Join-Path $_.FullName 'electron\logs' })) { Get-ChildItem -LiteralPath $dir -Filter 'eve-cyno.log*' -File -ErrorAction SilentlyContinue })
  $hits = @($files | Where-Object { $_.LastWriteTime -ge $RunStart -and (Select-String -LiteralPath $_.FullName -SimpleMatch -Pattern 'FAKE-TOKEN-', $fakeJwt -Quiet) } |
    ForEach-Object { $_.FullName.Substring($Root.Length).TrimStart('\') })
  if ($hits.Count -eq 0) { Write-Pass 'no-fake-tokens' } else { Write-Fail 'no-fake-tokens' "a fake SSO token or code is in: $($hits -join ' ')" }
}

# ---- GUI group (the GUI test modes; the current interactive session is the display) -------------------------------
if ($Gui -or $OnlyMode) {
  # Fresh Electron profile every GUI run (persist: partitions and caches must not carry over). Only this exact path under
  # $Root\tmp is deleted, and only when $Root is non-empty. (This runner does not start the fake EVE.)
  if ([string]::IsNullOrWhiteSpace($Root)) { throw 'empty Root' }
  # Never the real profile: every GUI step runs on the test profile and sidecar data dir under $Root\tmp (set above).
  $tmpRoot = (Join-Path $Root 'tmp') + '\'
  if (-not "$env:EVECYNO_TEST_USER_DATA".StartsWith($tmpRoot, [StringComparison]::OrdinalIgnoreCase) -or -not "$env:CYNOD_DATA_DIR".StartsWith($tmpRoot, [StringComparison]::OrdinalIgnoreCase) -or $env:CYNOD_KEYCHAIN_SERVICE -ne 'eve-cyno-desktop-test-run') { throw 'the test profile is not under tmp' }
  if (@($TestDirs | Where-Object { Test-ReparsePoint (Join-Path $Root $_) }).Count -gt 0) { throw 'a test folder under tmp became a link' }   # again, just before the delete
  Remove-Item -LiteralPath (Join-Path $Root 'tmp\electron-user-data') -Recurse -Force -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $env:EVECYNO_TEST_USER_DATA | Out-Null
  # Network preflight (the sandbox plugin's allowedHost positive control): a host-side request to the allowed host before the GUI group.
  # Any HTTP answer means up; a connection error or no answer within 5 s means down (allowedHost then reports SKIP, never PASS).
  $env:EVECYNO_TEST_NET = 'down'
  try { Invoke-WebRequest -Uri 'https://data.eve-cyno.dev/v1/health' -UseBasicParsing -TimeoutSec 5 | Out-Null; $env:EVECYNO_TEST_NET = 'up' }
  catch { if ($_.Exception.Response) { $env:EVECYNO_TEST_NET = 'up' } }
  Write-Host "  info network: $env:EVECYNO_TEST_NET (https://data.eve-cyno.dev/v1/health)"
  foreach ($name in $GuiSteps) {
    if ($OnlyMode -and $OnlySteps -notcontains $name) { continue }
    if ($name -eq 'multiclient') { Write-Skip 'multiclient' 'Linux only (fake EVE + xdotool)'; continue }
    if ($name -eq 'multiclient-plugin') { Write-Skip 'multiclient-plugin' 'Linux only (fake EVE + xdotool)'; continue }
    if ($name -eq 'multiclient-e2e10') { Write-Skip 'multiclient-e2e10' 'Linux only (fake EVE + xdotool)'; continue }
    if ($name -eq 'map-plugin') { if ($built -and (Step 'map-plugin-build' $BuildLimit 'node' @('plugins/map/scripts/build.mjs'))) { TestStep $name 'npm' @('--prefix', 'host', 'run', "test:$name") 480; TestStep 'map-persist' 'npm' @('--prefix', 'host', 'run', 'test:map-persist') } else { Write-Skip $name 'build or plugin build failed' }; continue }
    if ($name -eq 'miningledger-market') {
      if (-not $built) { Write-Skip $name 'build failed' }
      elseif (Step 'miningledger-market-build' $BuildLimit 'node' @('plugins/miningledger/scripts/build.mjs')) {
        $d = Join-Path $Root 'tmp\miningledger-market'
        $saved = @{}
        foreach ($k in 'EVECYNO_TEST_USER_DATA', 'EVE_LOGS_DIR', 'CYNOD_DATA_DIR') { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
        try {
          if (Test-ReparsePoint $d) { Write-Fail $name 'tmp\miningledger-market is a link' }
          else {
            Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
            New-Item -ItemType Directory -Force -Path (Join-Path $d 'electron'), (Join-Path $d 'evelogs'), (Join-Path $d 'cynod-data') | Out-Null
            $env:EVECYNO_TEST_USER_DATA = Join-Path $d 'electron'; $env:EVE_LOGS_DIR = Join-Path $d 'evelogs'; $env:CYNOD_DATA_DIR = Join-Path $d 'cynod-data'
            TestStep $name 'npm' @('--prefix', 'host', 'run', "test:$name") 480   # 480 s: the mode's own timer is 420 s
          }
        } catch { Write-Fail $name "could not set up the profile: $($_.Exception.Message)" }
        finally { foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) } }
      }
      else { Write-Skip $name 'plugin build failed' }
      continue
    }
    if ($name -eq 'miningoverlay-market') {
      if (-not $built) { Write-Skip $name 'build failed' }
      elseif (Step 'miningoverlay-market-build' $BuildLimit 'node' @('plugins/miningoverlay/scripts/build.mjs')) {
        $d = Join-Path $Root 'tmp\miningoverlay-market'
        $saved = @{}
        foreach ($k in 'EVECYNO_TEST_USER_DATA', 'EVE_LOGS_DIR', 'CYNOD_DATA_DIR') { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
        try {
          if (Test-ReparsePoint $d) { Write-Fail $name 'tmp\miningoverlay-market is a link' }
          else {
            Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
            New-Item -ItemType Directory -Force -Path (Join-Path $d 'electron'), (Join-Path $d 'evelogs'), (Join-Path $d 'cynod-data') | Out-Null
            $env:EVECYNO_TEST_USER_DATA = Join-Path $d 'electron'; $env:EVE_LOGS_DIR = Join-Path $d 'evelogs'; $env:CYNOD_DATA_DIR = Join-Path $d 'cynod-data'
            TestStep $name 'npm' @('--prefix', 'host', 'run', "test:$name") 480   # 480 s: the mode's own timer is 420 s
          }
        } catch { Write-Fail $name "could not set up the profile: $($_.Exception.Message)" }
        finally { foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) } }
      }
      else { Write-Skip $name 'plugin build failed' }
      continue
    }
    if ($name -eq 'abyss-market') {
      if (-not $built) { Write-Skip $name 'build failed' }
      elseif (Step 'abyss-market-build' $BuildLimit 'node' @('plugins/abyss/scripts/build.mjs')) {
        $d = Join-Path $Root 'tmp\abyss-market'
        $saved = @{}
        foreach ($k in 'EVECYNO_TEST_USER_DATA', 'EVE_LOGS_DIR', 'CYNOD_DATA_DIR') { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
        try {
          if (Test-ReparsePoint $d) { Write-Fail $name 'tmp\abyss-market is a link' }
          else {
            Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
            New-Item -ItemType Directory -Force -Path (Join-Path $d 'electron'), (Join-Path $d 'evelogs'), (Join-Path $d 'cynod-data') | Out-Null
            $env:EVECYNO_TEST_USER_DATA = Join-Path $d 'electron'; $env:EVE_LOGS_DIR = Join-Path $d 'evelogs'; $env:CYNOD_DATA_DIR = Join-Path $d 'cynod-data'
            TestStep $name 'npm' @('--prefix', 'host', 'run', "test:$name") 480   # 480 s: the mode's own timer is 420 s
          }
        } catch { Write-Fail $name "could not set up the profile: $($_.Exception.Message)" }
        finally { foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) } }
      }
      else { Write-Skip $name 'plugin build failed' }
      continue
    }
    if ($name -eq 'intel-market') {
      if (-not $built) { Write-Skip $name 'build failed' }
      elseif ((Step 'intel-market-build-map' $BuildLimit 'node' @('plugins/map/scripts/build.mjs')) -and (Step 'intel-market-build' $BuildLimit 'node' @('plugins/intel/scripts/build.mjs'))) {
        $d = Join-Path $Root 'tmp\intel-market'
        $saved = @{}
        foreach ($k in 'EVECYNO_TEST_USER_DATA', 'EVE_LOGS_DIR', 'CYNOD_DATA_DIR') { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
        try {
          if (Test-ReparsePoint $d) { Write-Fail $name 'tmp\intel-market is a link' }
          else {
            Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
            New-Item -ItemType Directory -Force -Path (Join-Path $d 'electron'), (Join-Path $d 'evelogs'), (Join-Path $d 'cynod-data') | Out-Null
            $env:EVECYNO_TEST_USER_DATA = Join-Path $d 'electron'; $env:EVE_LOGS_DIR = Join-Path $d 'evelogs'; $env:CYNOD_DATA_DIR = Join-Path $d 'cynod-data'
            TestStep $name 'npm' @('--prefix', 'host', 'run', "test:$name") 480   # 480 s: the mode's own timer is 420 s
          }
        } catch { Write-Fail $name "could not set up the profile: $($_.Exception.Message)" }
        finally { foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) } }
      }
      else { Write-Skip $name 'plugin build failed' }
      continue
    }
    if ($name -eq 'miningledger-plugin') {
      if (-not $built) { Write-Skip $name 'build failed' }
      elseif (Step 'miningledger-plugin-build' $BuildLimit 'node' @('plugins/miningledger/scripts/build.mjs')) {
        $chars = '[{"id":90000001,"name":"P01","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:00Z","refreshedAt":"2026-01-01T00:00:00Z"},{"id":90000002,"name":"P02","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:01Z","refreshedAt":"2026-01-01T00:00:01Z"}]'
        FakeEveStep $name 'P01,P02' 'miningledger' 'EVECYNO_ML_CONTROL' 'EVECYNO_ML_PILOTS' 600 $chars @()
      }
      else { Write-Skip $name 'plugin build failed' }
      continue
    }
    if ($name -eq 'miningoverlay-plugin') {
      if (-not $built) { Write-Skip $name 'build failed' }
      elseif (Step 'miningoverlay-plugin-build' $BuildLimit 'node' @('plugins/miningoverlay/scripts/build.mjs')) {
        $chars = '[{"id":90000001,"name":"P01","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:00Z","refreshedAt":"2026-01-01T00:00:00Z"},{"id":90000002,"name":"P02","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:01Z","refreshedAt":"2026-01-01T00:00:01Z"},{"id":90000003,"name":"P03","ownerHash":"test","scopes":[],"addedAt":"2026-01-01T00:00:02Z","refreshedAt":"2026-01-01T00:00:02Z"}]'
        FakeEveStep $name 'P01,P02,P03' 'miningoverlay' 'EVECYNO_MO_CONTROL' 'EVECYNO_MO_PILOTS' 600 $chars @()
      }
      else { Write-Skip $name 'plugin build failed' }
      continue
    }
    if ($name -eq 'abyss-plugin') { Write-Skip 'abyss-plugin' 'Linux only (fake EVE + xdotool chord)'; continue }
    if ($name -eq 'wasm-csp') {
      if (-not $built) { Write-Skip $name 'build failed' }
      elseif ((Test-Path -LiteralPath 'packages/dogma-wasm/build/dist/dogma.wasm') -or (Step 'wasm-csp-dogma-wasm-build' $BuildLimit 'node' @('packages/dogma-wasm/scripts/build.mjs'))) { TestStep $name 'npm' @('--prefix', 'host', 'run', "test:$name") }
      else { Write-Skip $name 'dogma-wasm-build failed' }
      continue
    }
    if ($name -eq 'gamelog') {
      if ($built) { FakeEveStep $name 'P01' 'gamelog' 'EVECYNO_GLT_CONTROL' 'EVECYNO_GLT_PILOT' $Limit '' @('P01', 'Test Pirate') } else { Write-Skip $name 'build failed' }
      continue
    }
    if ($name -eq 'e2e-esi') {
      if ($built) { E2eEsi } else { Write-Skip 'e2e-esi' 'build failed'; Write-Skip 'no-fake-tokens' 'build failed' }
      continue
    }
    if ($name -eq 'assets-hubs') {
      if (-not $built) { Write-Skip $name 'build failed' } else { AssetsHubsStep }
      continue
    }
    if ($name -eq 'fitmanager') {
      if (-not $built) { Write-Skip $name 'build failed' }
      elseif (Step 'fitmanager-build' $BuildLimit 'node' @('plugins/fitmanager/scripts/build.mjs')) { FitManagerStep }
      else { Write-Skip $name 'plugin build failed' }
      continue
    }
    if ($name -eq 'intel-plugin') {
      if (-not $built) { Write-Skip $name 'build failed' }
      elseif ((Step 'intel-plugin-build-map' $BuildLimit 'node' @('plugins/map/scripts/build.mjs')) -and (Step 'intel-plugin-build' $BuildLimit 'node' @('plugins/intel/scripts/build.mjs'))) { TestStep $name 'npm' @('--prefix', 'host', 'run', "test:$name") }
      else { Write-Skip $name 'plugin build failed' }
      continue
    }
    if ($name -eq 'aichat-plugin') {
      if (-not $built) { Write-Skip $name 'build failed' }
      elseif (Step 'aichat-plugin-build' $BuildLimit 'node' @('plugins/aichat/scripts/build.mjs')) { TestStep $name 'npm' @('--prefix', 'host', 'run', "test:$name") }
      else { Write-Skip $name 'plugin build failed' }
      continue
    }
    if ($built) { TestStep $name 'npm' @('--prefix', 'host', 'run', "test:$name") } else { Write-Skip $name 'build failed' }
  }
}

# ---- packaged group (-Packaged): the Windows test package, release-test\win-unpacked ------------------------------------------
# win-fuses: the packaged exe holds every fuse value (scripts/read-fuses.mjs --expect, as test.sh's appimage-fuses).
# win-asar-integrity: a copy of win-unpacked whose app.asar header has one hex digit of a file hash flipped (the JSON stays valid, so
# only the embedded integrity check can notice) exits non-zero within 10 s and opens no window. Own throwaway profile, sidecar data dir
# and secrets file; the process tree it started is killed when it outlives the limit.
# The integrity failure is a crash (LOG(FATAL)). With Windows Error Reporting on, WerFault.exe -p <pid> can hold the crashed process past
# the 10 s: a process still alive at the limit that a WerFault names counts as crashed in time (that WerFault and the tree are then killed),
# and the no-window check still applies. ELECTRON_ENABLE_LOGGING puts Chromium's FATAL line into the step log; the result says whether it
# is there ("Integrity check failed"), as information only.
function Get-WerHolders([int]$ProcessId) {
  @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'WerFault.exe' OR Name = 'WerFaultSecure.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match "(?:^|\s)-p\s+$ProcessId(?:\s|$)" })
}
function WinAsarIntegrity([string]$Unpacked, [string]$ExeName) {
  $name = 'win-asar-integrity'
  $work = Join-Path $Root 'tmp\asar-tamper'
  $log = Join-Path $Logs "$name.log"
  $saved = @{}
  foreach ($k in 'EVECYNO_TEST_USER_DATA', 'CYNOD_DATA_DIR', 'EVECYNO_TEST_SECRETS_FILE', 'ELECTRON_ENABLE_LOGGING') { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
  $p = $null
  try {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    Copy-Item -LiteralPath $Unpacked -Destination $work -Recurse -ErrorAction Stop
    $asar = Join-Path $work 'resources\app.asar'
    $bytes = [IO.File]::ReadAllBytes($asar)
    # asar layout: uint32 4, uint32 header pickle size, uint32 payload size, uint32 JSON length, then the JSON header (one byte per char in ASCII).
    $len = [BitConverter]::ToUInt32($bytes, 12)
    $at = [Text.Encoding]::ASCII.GetString($bytes, 16, $len).IndexOf('"hash":"')
    if ($at -lt 0) { Write-Fail $name 'no "hash" in the app.asar header (packaged without integrity?)'; return }
    $pos = 16 + $at + 8
    $bytes[$pos] = $bytes[$pos] -bxor 1
    [IO.File]::WriteAllBytes($asar, $bytes)
    $env:EVECYNO_TEST_USER_DATA = Join-Path $work 'profile\electron'
    $env:CYNOD_DATA_DIR = Join-Path $work 'profile\cynod'
    $env:EVECYNO_TEST_SECRETS_FILE = Join-Path $work 'profile\secrets.json'
    $env:ELECTRON_ENABLE_LOGGING = '1'
    Remove-Item -LiteralPath $log, "$log.err" -ErrorAction SilentlyContinue
    $p = Start-Process -FilePath (Join-Path $work $ExeName) -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
    $null = $p.Handle   # keep the handle so ExitCode is readable after exit
    $window = $false
    $deadline = (Get-Date).AddSeconds(10)
    while (-not $p.HasExited -and (Get-Date) -lt $deadline) {
      try { $p.Refresh(); if ($p.MainWindowHandle -ne [IntPtr]::Zero) { $window = $true } } catch { }   # it may exit between the test and the read
      Start-Sleep -Milliseconds 200
    }
    $held = $false
    if (-not $p.HasExited) {
      $wer = Get-WerHolders $p.Id
      $held = $wer.Count -gt 0
      foreach ($w in $wer) { Stop-Process -Id $w.ProcessId -Force -ErrorAction SilentlyContinue }   # only a WerFault that names our crashed process
      & taskkill.exe /F /T /PID $p.Id 2>&1 | Out-Null
      $p.WaitForExit(5000) | Out-Null
      if (-not $held) { Write-Fail $name "the tampered package still runs after 10 s$(if ($window) { ' and opened a window' })"; return }
    }
    $fatal = if (Select-String -LiteralPath $log, "$log.err" -SimpleMatch -Pattern 'Integrity check failed' -Quiet -ErrorAction SilentlyContinue) { 'the log has the integrity line' } else { 'no integrity line in the log' }
    if ($window) { Write-Fail $name "a window opened before it $(if ($held) { 'crashed' } else { "exited (exit $($p.ExitCode))" }); $fatal"; return }
    if ($held) { Write-Host "  info ${name}: crashed within 10 s, held by Windows Error Reporting (both killed); $fatal"; Write-Pass $name; return }
    if ($p.ExitCode -eq 0) { Write-Fail $name "exit 0: the flipped byte went unnoticed; $fatal"; return }
    Write-Host "  info ${name}: exit $($p.ExitCode); $fatal"
    Write-Pass $name
  } catch {
    Write-Fail $name "setup failed: $($_.Exception.GetType().Name)"
  } finally {
    if ($p) {
      foreach ($w in (Get-WerHolders $p.Id)) { Stop-Process -Id $w.ProcessId -Force -ErrorAction SilentlyContinue }   # no crash dialog left behind
      if (-not $p.HasExited) { & taskkill.exe /F /T /PID $p.Id 2>&1 | Out-Null }
    }
    foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
    if (Test-Path -LiteralPath "$log.err") { Get-Content -LiteralPath "$log.err" | Add-Content -LiteralPath $log; Remove-Item -LiteralPath "$log.err" -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  }
}

# Get-PackageLayoutProblem <app-resources> <fixtures dir>: '' when the test package is laid out as test.sh's layout_check wants, else the reason. plugins\ holds the five
# built-in plugins only, each with its plugin.json; the Fit manager carries no development-only file; Assets has main.html and worker\worker.js and no test\ or design\ folder; the sde.universe and sde.types data packs are there;
# test-plugins\ holds one folder with a plugin.json per fixture in host\test\fixtures\plugins.
function Get-PackageLayoutProblem([string]$Res, [string]$Fixtures) {
  $builtins = @('dev.evecyno.aichat', 'dev.evecyno.assets', 'dev.evecyno.fitmanager', 'dev.evecyno.map', 'dev.evecyno.multiclient')
  $have = @(Get-ChildItem -LiteralPath (Join-Path $Res 'plugins') -Force -ErrorAction SilentlyContinue | ForEach-Object { $_.Name } | Sort-Object)
  if (($have -join ' ') -ne ($builtins -join ' ') -or ($builtins | Where-Object { -not (Test-Path -LiteralPath (Join-Path $Res "plugins\$_\plugin.json")) })) {
    return "app-resources\plugins holds '$($have -join ' ')', want only the built-ins $($builtins -join ', '), each with its plugin.json"
  }
  $fm = Join-Path $Res 'plugins\dev.evecyno.fitmanager'
  if ((Test-Path -LiteralPath (Join-Path $fm 'engine\fake.js')) -or (Test-Path -LiteralPath (Join-Path $fm 'store\idb.js')) -or (Test-Path -LiteralPath (Join-Path $fm 'packages'))) {
    return 'the Fit manager folder holds a development-only file (engine\fake.js, store\idb.js or packages\): the package must carry the --release variant'
  }
  $as = Join-Path $Res 'plugins\dev.evecyno.assets'
  if (-not (Test-Path -LiteralPath (Join-Path $as 'main.html')) -or -not (Test-Path -LiteralPath (Join-Path $as 'worker\worker.js')) -or (Test-Path -LiteralPath (Join-Path $as 'test')) -or (Test-Path -LiteralPath (Join-Path $as 'design'))) {
    return 'the Assets folder lacks main.html or worker\worker.js, or holds test\ or design\: the package must carry the --release variant'
  }
  foreach ($pack in @(@('sde.universe', 'universe.json'), @('sde.types', 'types.json'))) {
    foreach ($f in @('manifest.json', $pack[1])) {
      $item = Get-Item -LiteralPath (Join-Path $Res "data\$($pack[0])\$f") -ErrorAction SilentlyContinue
      if (-not $item -or $item.Length -eq 0) { return "app-resources\data\$($pack[0]) lacks manifest.json or $($pack[1]): the package would start without that data pack" }
    }
  }
  $n = @(Get-ChildItem -LiteralPath (Join-Path $Res 'test-plugins') -Directory -ErrorAction SilentlyContinue | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'plugin.json') }).Count
  $want = @(Get-ChildItem -LiteralPath $Fixtures -Directory -ErrorAction SilentlyContinue | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'plugin.json') }).Count
  if ($n -eq 0 -or $n -ne $want) { return "app-resources\test-plugins holds $n fixtures, want $want" }
  return ''
}

# WinMode <step> <mode> <exe>: the packaged test exe runs --test=<mode> under a throwaway profile (tmp\packaged-<mode>: Electron profile, sidecar data,
# secrets file) and must print TEST_PASS and exit 0. The verdict is read from the profile's own results directory (<userData>\results, which a
# packaged build uses: EVECYNO_DEV_RESULTS_DIR is unset for the run). win-egress needs b-egress.json there; win-stack-margin prints a STACK_MARGIN
# line per thread (main, worker), the Windows main thread having less stack than Linux's; win-updater-verify needs 'PASS UP-electron-verify'
# (the fake release server and the test keys ship in the test package; the AppImage leg is Linux only).
function WinMode([string]$Name, [string]$Mode, [string]$Exe) {
  $work = Join-Path $Root "tmp\packaged-$Mode"
  $log = Join-Path $Logs "$Name.log"
  $saved = @{}
  foreach ($k in 'EVECYNO_TEST_USER_DATA', 'CYNOD_DATA_DIR', 'EVECYNO_TEST_SECRETS_FILE', 'EVECYNO_DEV_RESULTS_DIR') { $saved[$k] = [Environment]::GetEnvironmentVariable($k) }
  try {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    $env:EVECYNO_TEST_USER_DATA = Join-Path $work 'electron'
    $env:CYNOD_DATA_DIR = Join-Path $work 'cynod'
    $env:EVECYNO_TEST_SECRETS_FILE = Join-Path $work 'secrets.json'
    Remove-Item Env:\EVECYNO_DEV_RESULTS_DIR -ErrorAction SilentlyContinue
    $rc = Invoke-Step $Limit $log $Exe @("--test=$Mode")
    $lines = @(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue)
    $why = ''
    if ($rc -ne 0 -or -not ($lines | Where-Object { $_ -match '^TEST_PASS' }) -or ($lines | Where-Object { $_ -match '^TEST_FAIL' })) {
      $why = "--test=${Mode}: want exit 0 and TEST_PASS, got exit $rc$(if ($rc -eq 124) { ' (timed out after ' + $Limit + ' s)' }); $(($lines | Where-Object { $_ -match '^TEST_FAIL' } | Select-Object -First 3) -join ' | ') last lines: $(Get-LogTail $log)"
    } elseif ($Mode -eq 'egress' -and -not (Test-Path -LiteralPath (Join-Path $env:EVECYNO_TEST_USER_DATA 'results\b-egress.json'))) {
      $why = 'no results\b-egress.json in the profile: the packaged run did not write its results into its own profile'
    } elseif ($Mode -eq 'stack-margin' -and (@('main', 'worker') | Where-Object { $t = $_; -not ($lines | Where-Object { $_ -match "^STACK_MARGIN thread=$t " }) })) {
      $why = 'no STACK_MARGIN line for the main or the worker thread'
    } elseif ($Mode -eq 'updater' -and -not ($lines | Where-Object { $_ -cmatch '^PASS UP-electron-verify' })) {
      $why = "no 'PASS UP-electron-verify' line (a 'SKIP updater' line means test\fake-release is not in the package)"
    }
    foreach ($l in ($lines | Where-Object { $_ -match '^TEST_PARTIAL' -or $_ -cmatch '^(SKIP|INFO|STACK_MARGIN) ' })) { Write-Host "  info ${Name}: $l" }
    $skipLine = Get-WholeSkip $lines $Mode
    if ($why) { Write-Fail $Name $why }
    elseif ($skipLine) { Write-Skip $Name ($skipLine -replace ('^SKIP ' + [regex]::Escape($Mode) + ': '), '') }
    else { Write-Pass $Name }
  } catch {
    Write-Fail $Name "setup failed: $($_.Exception.GetType().Name)"
  } finally {
    foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
  }
}

if ($Packaged) {
  $unpacked = Join-Path $Root 'host\release-test\win-unpacked'
  $exeName = 'EVE-Cyno Test.exe'   # productName of electron-builder.test.cjs
  if ($built -and (Step 'dist-win' $BuildLimit 'npm' @('--prefix', 'host', 'run', 'dist:win:test'))) {
    if (Test-Path -LiteralPath (Join-Path $unpacked $exeName)) {
      $null = Step 'win-fuses' $Limit 'node' @('host/scripts/read-fuses.mjs', (Join-Path $unpacked $exeName), '--expect')
      WinAsarIntegrity $unpacked $exeName
      WinMode 'win-egress' 'egress' (Join-Path $unpacked $exeName)
      WinMode 'win-stack-margin' 'stack-margin' (Join-Path $unpacked $exeName)
      WinMode 'win-updater-verify' 'updater' (Join-Path $unpacked $exeName)
      # The data packs and the built-in plugins ship in resources\app-resources; --test=map-packaged opens the map plugin from there and checks ready, 5485 systems, ink and a ring.
      $layoutWhy = Get-PackageLayoutProblem (Join-Path $unpacked 'resources\app-resources') (Join-Path $Root 'host\test\fixtures\plugins')
      if ($layoutWhy) { Write-Fail 'win-package-layout' $layoutWhy } else { Write-Pass 'win-package-layout' }
      WinMode 'win-map-packaged' 'map-packaged' (Join-Path $unpacked $exeName)
    } else {
      $found = (@(Get-ChildItem -LiteralPath $unpacked -Filter '*.exe' -ErrorAction SilentlyContinue | ForEach-Object { $_.Name }) -join ', ')
      Write-Fail 'win-fuses' "no '$exeName' in win-unpacked (found: $found)"; Write-Skip 'win-asar-integrity' 'no packaged exe'
      foreach ($n in 'win-egress', 'win-stack-margin', 'win-updater-verify', 'win-package-layout', 'win-map-packaged') { Write-Skip $n 'no packaged exe' }
    }
  } else {
    Write-Skip 'win-fuses' 'build or dist-win failed'; Write-Skip 'win-asar-integrity' 'build or dist-win failed'
    foreach ($n in 'win-egress', 'win-stack-margin', 'win-updater-verify', 'win-package-layout', 'win-map-packaged') { Write-Skip $n 'build or dist-win failed' }
  }
}

Write-Host "SLOWEST (total wall time $([math]::Floor($script:Clock.ElapsedMilliseconds / 1000.0)) s)"
$script:Timings | Sort-Object Sec -Descending | Select-Object -First 10 | ForEach-Object { Write-Host ('  {0} s  {1,-34} {2}' -f $_.Sec.ToString('0.0', [Globalization.CultureInfo]::InvariantCulture).PadLeft(9), $_.Step, $_.Verdict) }
Write-Host "SUMMARY pass=$($script:nPass) known-fail=$($script:nKnown) fixed-known=$($script:nFixed) skip=$($script:nSkip) flaky=0 fail=$($script:nFail)"

$script:ExitCode = if (($script:nPass + $script:nKnown + $script:nFixed + $script:nFail) -eq 0 -and $script:nSkip -gt 0) { 2 } elseif ($script:nFail -eq 0 -and $script:nFixed -eq 0) { 0 } else { 1 }
} finally {
  $LockHandle.Dispose()
}
exit $script:ExitCode
