# Read-only scan of EVE Gamelogs for the mining tracker's tuning set (test/fixtures/mining-2026-10.json).
# Prints, per session file with at least 20 yields, ONE line: "S " then space-separated "<seconds since the first line>:<code>" pairs.
# Codes: Y yield, C crit, S:HoldFull | S:AsteroidDepleted | S:TargetLost, J jump, U undock. It prints no character names, ore names,
# ids or file names, and writes nothing. Change the file-name filter (2026102[2-9]) to pick other dates.
# Run it without writing a file on the target: pass it as -EncodedCommand (UTF-16LE base64) over ssh, keep only lines starting "S ".
& {
$dir = (Join-Path $env:USERPROFILE 'Documents\EVE\logs\Gamelogs')
$files = Get-ChildItem -LiteralPath $dir -Filter '*.txt' | Where-Object { $_.Name -match '^2026102[2-9]_' } | Sort-Object Name
$tag = New-Object System.Text.RegularExpressions.Regex '<[^>]*>'
$ts = New-Object System.Text.RegularExpressions.Regex '^\[ (\d{4})\.(\d\d)\.(\d\d) (\d\d):(\d\d):(\d\d) \] \((\w+)\) (.*)$'
foreach ($f in $files) {
  $out = New-Object System.Collections.Generic.List[string]
  $first = $null; $ny = 0
  $sr = New-Object System.IO.StreamReader($f.FullName, [System.Text.Encoding]::UTF8)
  while ($null -ne ($line = $sr.ReadLine())) {
    $m = $ts.Match($line)
    if (-not $m.Success) { continue }
    $g = $m.Groups
    $sec = ([datetime]::new([int]$g[1].Value, [int]$g[2].Value, [int]$g[3].Value, [int]$g[4].Value, [int]$g[5].Value, [int]$g[6].Value)).Ticks / 10000000
    if ($null -eq $first) { $first = $sec }
    $cat = $g[7].Value
    $txt = $tag.Replace($g[8].Value, '').Trim()
    $code = $null
    if ($cat -eq 'mining') {
      if ($txt -match '^Critical mining success') { $code = 'C' }
      elseif ($txt -match '^You mined ') { $code = 'Y'; $ny++ }
    }
    if ($null -eq $code) {
      if ($txt -match 'hold is full') { $code = 'S:HoldFull' }
      elseif ($txt -match 'deactivates as it finds the resource it was harvesting a pale shadow' -or $txt -match 'asteroid is depleted') { $code = 'S:AsteroidDepleted' }
      elseif ($txt -match 'designated object is no longer present') { $code = 'S:TargetLost' }
      elseif ($txt -match '^(.+?) deactivates as the item it was targeted at is no longer present' -and $Matches[1] -match '(?i)\b(miner|mining|harvester|scoop)\b') { $code = 'S:TargetLost' }
      elseif ($txt -match '^Jumping from .+ to .+$') { $code = 'J' }
      elseif ($txt -match '^Undocking from .+ to .+ solar system') { $code = 'U' }
    }
    if ($null -ne $code) { $out.Add(('{0}:{1}' -f ($sec - $first), $code)) }
  }
  $sr.Dispose()
  if ($ny -ge 20) { 'S ' + ($out -join ' ') }
}
}
