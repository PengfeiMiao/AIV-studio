param(
  [string]$Selection = (Join-Path $PSScriptRoot "..\setup-selection.json"),
  [switch]$IncludeOptionalNodes,
  [switch]$SkipComfyUI
)

$ErrorActionPreference = "Stop"
if (-not (Test-Path $Selection)) { throw "缺少 $Selection；先让用户选择范围" }
$sel = Get-Content $Selection -Raw -Encoding UTF8 | ConvertFrom-Json
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$comfy = $sel.paths.comfyui
$toon = $sel.paths.toonflow

if ($sel.system.comfyui -and -not $SkipComfyUI) {
  & (Join-Path $PSScriptRoot "install-comfyui.ps1") -InstallDir $comfy
}

if ($sel.system.comfyui) {
  $nodeArgs = @{ ComfyDir = $comfy }
  if ($IncludeOptionalNodes) { $nodeArgs.IncludeOptional = $true }
  & (Join-Path $PSScriptRoot "install-custom-nodes.ps1") @nodeArgs

  $py = Join-Path $comfy ".venv\Scripts\python.exe"
  if (-not (Test-Path $py)) { $py = "python" }
  & $py (Join-Path $PSScriptRoot "fetch-models.py") --comfy $comfy --selection $Selection
  & (Join-Path $PSScriptRoot "install-workflows.ps1") -ComfyDir $comfy -Selection $Selection
  & (Join-Path $PSScriptRoot "start-comfyui.ps1") -ComfyDir $comfy
}

if ($sel.system.toonflow) {
  & (Join-Path $PSScriptRoot "install-toonflow.ps1") -ToonflowDir $toon
}

& (Join-Path $PSScriptRoot "verify.ps1") -Selection $Selection
