param(
  [string]$ComfyDir = "D:\AI\ComfyUI",
  [string]$Selection = (Join-Path $PSScriptRoot "..\setup-selection.json"),
  [string]$Manifest = (Join-Path $PSScriptRoot "..\manifests\workflows.json")
)

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
if (-not (Test-Path $Selection)) { throw "缺少 $Selection；先让用户选择范围并生成 setup-selection.json" }
$sel = Get-Content $Selection -Raw -Encoding UTF8 | ConvertFrom-Json
$data = Get-Content $Manifest -Raw -Encoding UTF8 | ConvertFrom-Json
$target = Join-Path $ComfyDir "user\default\workflows"
New-Item -ItemType Directory -Force -Path $target | Out-Null

foreach ($cap in $data.capabilities.PSObject.Properties.Name) {
  if (-not $sel.capabilities.$cap) { continue }
  $entry = $data.capabilities.$cap
  foreach ($wf in $entry.workflows) {
    $src = Join-Path $repoRoot "workflows\comfyui\$wf"
    if (Test-Path $src) {
      Copy-Item $src $target -Force
      Write-Host "[workflow] $wf"
    } else {
      Write-Warning "缺少工作流：$src"
    }
  }
  Write-Host "[capability] $cap -> $($entry.workflows.Count) 个工作流"
}

Write-Host "完成。打开 ComfyUI 的 Workflows 列表即可看到。"
