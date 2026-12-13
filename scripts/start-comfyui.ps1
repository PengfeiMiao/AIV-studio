param(
  [string]$ComfyDir = "D:\AI\ComfyUI",
  [int]$Port = 8188,
  [string]$Python = ""
)

$ErrorActionPreference = "Stop"
if (-not $Python) { $Python = Join-Path $ComfyDir ".venv\Scripts\python.exe" }
if (-not (Test-Path $Python)) { throw "找不到 Python：$Python" }
$logs = Join-Path $ComfyDir "logs"
New-Item -ItemType Directory -Force -Path $logs | Out-Null
$out = Join-Path $logs "comfyui.log"
$err = Join-Path $logs "comfyui.err.log"

$ffargs = @(
  "main.py",
  "--windows-standalone-build",
  "--disable-auto-launch",
  "--cache-ram", "2",
  "--disable-pinned-memory",
  "--use-ck-attention",
  "--port", "$Port"
)

Start-Process -FilePath $Python -ArgumentList $ffargs -WorkingDirectory $ComfyDir `
  -RedirectStandardOutput $out -RedirectStandardError $err -WindowStyle Hidden
Write-Host "ComfyUI 启动中：http://127.0.0.1:$Port"
Write-Host "日志：$out / $err"

$deadline = (Get-Date).AddMinutes(3)
while ((Get-Date) -lt $deadline) {
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/system_stats" -TimeoutSec 3 -UseBasicParsing
    if ($r.StatusCode -eq 200) { Write-Host "ComfyUI 已就绪"; exit 0 }
  } catch { Start-Sleep -Seconds 3 }
}
Write-Warning "3 分钟内未就绪，请查看日志。"
