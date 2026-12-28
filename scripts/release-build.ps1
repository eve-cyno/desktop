# Builds the Windows product artifact of a release (the assisted per-user NSIS installer):
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\release-build.ps1 <x.y.z>
# Run it on the release commit, the one scripts/release-build.sh's version commit made and `desktop-v<version>` tags. Like release-build.sh:
# 1. Refuses a working tree with any change or untracked file (git status --porcelain; ignored files such as .env do not count), and a
#    HEAD that the tag desktop-v<version> does not point at.
#    It also refuses bundled game data older than production's (scripts/game-data.mjs check desktop; asks data.eve-cyno.dev).
# 2. Runs scripts/set-version.mjs, which on the tagged commit changes nothing; a change of any file (the version files included) is
#    refused: the installer is built from exactly the tagged commit.
# 3. Builds the product sidecar (no testhooks tag; checked), installs the host's locked dependencies (npm ci) and runs `dist:win`, the
#    product package config. Never the test build: no build:test, no dist:win:test, no testhooks.
# 4. Prints the installer's size and SHA-256. Copy host\release\EVE-Cyno-<version>-setup.exe to the machine that runs release-assemble.mjs.
# It signs nothing and uploads nothing. Exit 1: refused or a step failed; 2: usage. Not run on Windows yet: the first release runs it.
param([Parameter(Position = 0)][string]$Version)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Join-Path $PSScriptRoot '..')

if ($Version -notmatch '^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$') {
  Write-Host 'usage: scripts\release-build.ps1 <x.y.z>   (a strict version, for example 0.1.0)'; exit 2
}
function Refuse([string]$Why) { Write-Host "REFUSED: $Why"; exit 1 }
function Run([string]$Exe, [string[]]$ArgList) {
  & $Exe @ArgList
  if ($LASTEXITCODE -ne 0) { Write-Host "FAILED: $Exe $($ArgList -join ' ') (exit $LASTEXITCODE)"; exit 1 }
}

$dirty = git status --porcelain --untracked-files=normal
if ($LASTEXITCODE -ne 0) { Refuse 'git status failed' }
if ($dirty) { Refuse "the working tree has changes or untracked files; build from a clean checkout of the release commit (move unknown files out of the tree, never commit a credential):`n$($dirty -join "`n")" }
$tags = @(git tag --points-at HEAD)
if ($LASTEXITCODE -ne 0) { Refuse 'git tag failed' }
if ($tags -notcontains "desktop-v$Version") { Refuse "HEAD is not tagged desktop-v${Version}: check out the release commit (git checkout desktop-v$Version)" }

# Before any change: the bundled game data is not older than production's (scripts/game-data.mjs; docs/release-checklist.md).
Run 'node' @('scripts/game-data.mjs', 'check', 'desktop')

Run 'node' @('scripts/set-version.mjs', $Version)
$changed = @(git status --porcelain --untracked-files=normal | ForEach-Object { $_.Substring(3) } | Sort-Object -CaseSensitive)
if ($changed.Count -gt 0) { Refuse "set-version changed files on the tagged commit ($($changed -join ' ')): the tag does not hold version $Version" }

$env:GOWORK = 'off'
foreach ($d in 'cynod\bin\product', 'host\release') { if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force } }
Run 'go' @('-C', 'cynod', 'build', '-trimpath', '-o', 'bin/product/cynod.exe', './cmd/cynod')
$info = (go version -m 'cynod/bin/product/cynod.exe') -join "`n"
if ($LASTEXITCODE -ne 0) { Refuse 'go version -m failed on the product sidecar' }
if ($info -match 'testhooks') { Refuse 'the product sidecar was built with the testhooks tag' }
if (Select-String -LiteralPath 'cynod\bin\product\cynod.exe' -Pattern 'EVECYNO_TEST_' -SimpleMatch -Quiet) { Refuse 'the product sidecar contains EVECYNO_TEST_ names' }

Run 'npm' @('--prefix', 'host', 'ci')
Run 'npm' @('--prefix', 'host', 'run', 'dist:win')
if (-not (Select-String -LiteralPath 'host\dist\buildinfo.js' -Pattern 'exports.TEST_BUILD = false;' -SimpleMatch -Quiet)) { Refuse 'host\dist is not a product build' }

$artifact = "host\release\EVE-Cyno-$Version-setup.exe"
if (-not (Test-Path -LiteralPath $artifact -PathType Leaf)) { Refuse "$artifact was not written" }
$size = (Get-Item -LiteralPath $artifact).Length
$sum = (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host "BUILT $artifact  $size bytes  sha256 $sum  (version $Version)"
Write-Host ''
Write-Host 'NEXT'
Write-Host "  copy $artifact to the release machine, then: node scripts/release-assemble.mjs $Version host/release/EVE-Cyno.AppImage <path to the installer>"
exit 0
