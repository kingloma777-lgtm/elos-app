$ErrorActionPreference = "SilentlyContinue"
$exe = "C:\Program Files\ELOS\ELOS Accounting\ELOS Accounting.exe"
$dst = "D:\ELOS_AUDIT_DATA"
$src = "D:\ELOS_Data\elos.db"
$log = "D:\temo\AUDIT-WINDOWS-ISOLATED\logs\monitor-09.log"
$roots = @("D:\ELOS_Backups","$env:APPDATA\ELOS","$env:APPDATA\elos-accounting","$env:TEMP")

"=== BASELINE $(Get-Date -Format 'HH:mm:ss') ===" | Out-File $log -Encoding utf8
"prodhash_before=" + (Get-FileHash $src -Algorithm SHA256).Hash | Out-File $log -Append -Encoding utf8
"backupfiles_before=" + @(Get-ChildItem "D:\ELOS_Backups" -Recurse -File -Force).Count | Out-File $log -Append -Encoding utf8

$env:ELOS_DATA_PATH = $dst
$env:ELOS_UPDATE_MANIFEST_URL = "http://127.0.0.1:1/version.json"

$p = Start-Process -FilePath $exe -WorkingDirectory $dst -PassThru
"LAUNCH pid=" + $p.Id + " at " + (Get-Date -Format 'HH:mm:ss') | Out-File $log -Append -Encoding utf8

for ($i = 0; $i -lt 36; $i++) {
  Start-Sleep -Seconds 15
  $t = Get-Date -Format 'HH:mm:ss'
  $procs = Get-Process -Name "ELOS Accounting"
  $pids = @($procs.Id)
  "[" + $t + "] procs=" + $pids.Count + " pids=" + ($pids -join ",") | Out-File $log -Append -Encoding utf8
  if ($pids.Count -eq 0) { "[" + $t + "] PROCESS GONE" | Out-File $log -Append -Encoding utf8; break }
  $conns = Get-NetTCPConnection | Where-Object { $pids -contains $_.OwningProcess }
  if (@($conns).Count -eq 0) {
    "[" + $t + "] tcp=none" | Out-File $log -Append -Encoding utf8
  } else {
    $conns | Select-Object LocalAddress,LocalPort,RemoteAddress,RemotePort,State,OwningProcess | Format-Table -AutoSize | Out-String | Out-File $log -Append -Encoding utf8
  }
  "[" + $t + "] prodhash=" + (Get-FileHash $src -Algorithm SHA256).Hash | Out-File $log -Append -Encoding utf8
}

"=== FINAL $(Get-Date -Format 'HH:mm:ss') ===" | Out-File $log -Append -Encoding utf8
"prodhash_after=" + (Get-FileHash $src -Algorithm SHA256).Hash | Out-File $log -Append -Encoding utf8
$pi = Get-Item $src
"prodsize=" + $pi.Length + " prodmtime=" + $pi.LastWriteTime | Out-File $log -Append -Encoding utf8
"backupfiles_after=" + @(Get-ChildItem "D:\ELOS_Backups" -Recurse -File -Force).Count | Out-File $log -Append -Encoding utf8
"--- recent files outside audit folder ---" | Out-File $log -Append -Encoding utf8
foreach ($r in $roots) {
  Get-ChildItem $r -Recurse -File -Force | Where-Object { $_.LastWriteTime -gt (Get-Date).AddMinutes(-12) } |
    Select-Object FullName,Length,LastWriteTime | Format-Table -AutoSize | Out-String | Out-File $log -Append -Encoding utf8
}
"--- audit db files ---" | Out-File $log -Append -Encoding utf8
Get-ChildItem $dst -Force | Select-Object Mode,Length,LastWriteTime,Name | Format-Table -AutoSize | Out-String | Out-File $log -Append -Encoding utf8
"DONE" | Out-File $log -Append -Encoding utf8
