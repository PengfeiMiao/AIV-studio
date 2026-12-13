param(
  [string]$ComfyDir = "D:\AI\ComfyUI",
  [string]$ToonflowDir = "D:\AI\toonflow-app",
  [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot ".."))
)

$ErrorActionPreference = "Stop"
Write-Host "== 同步检查（不写文件） =="
& (Join-Path $PSScriptRoot "sync-from-local.ps1") -ComfyDir $ComfyDir -ToonflowDir $ToonflowDir -RepoRoot $RepoRoot -Check
$syncCode = $LASTEXITCODE

$py = Join-Path $ComfyDir ".venv\Scripts\python.exe"
if (-not (Test-Path $py)) { $py = "python" }
Write-Host "`n== 模型清单检查 =="
& $py (Join-Path $PSScriptRoot "scan-models.py") --comfy $ComfyDir
$modelCode = $LASTEXITCODE

Write-Host "`n== git 状态 =="
git -C $RepoRoot status --short

if ($syncCode -ne 0 -or $modelCode -ne 0) {
  Write-Host "`n有未同步项或必需模型缺失；见上。"
  exit 1
}
Write-Host "`n同步状态正常。"
