# Usage: powershell -ExecutionPolicy Bypass -File mem.ps1 -Id <main pid>
# Private working set (MB) of the process and its descendants, from the WMI performance class
# Win32_PerfFormattedData_PerfProc_Process (IDProcess, WorkingSetPrivate): keyed by PID and independent of the
# Windows display language (perf counter paths are localized). Closest match to the Linux PSS numbers, not identical;
# NOT PrivateMemorySize64 (commit charge).
param([int]$Id)
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId
$ids = @($Id); $grew = $true
while ($grew) { $grew = $false; foreach ($p in $all) { if ($ids -contains $p.ParentProcessId -and -not ($ids -contains $p.ProcessId)) { $ids += $p.ProcessId; $grew = $true } } }
$bytes = 0; $n = 0
foreach ($p in (Get-CimInstance Win32_PerfFormattedData_PerfProc_Process)) {
  if ($ids -contains [int]$p.IDProcess) { $bytes += [double]$p.WorkingSetPrivate; $n++ }
}
"private_ws_mb={0:N0} processes={1}" -f ($bytes / 1MB), $n
