param(
  [string]$Selection = (Join-Path $PSScriptRoot "..\setup-selection.json")
)

$ErrorActionPreference = "Continue"
if (-not (Test-Path $Selection)) { throw "缺少 $Selection" }
$sel = Get-Content $Selection -Raw -Encoding UTF8 | ConvertFrom-Json
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$models = (Get-Content (Join-Path $root "manifests\models.json") -Raw -Encoding UTF8 | ConvertFrom-Json).models
$nodes = (Get-Content (Join-Path $root "manifests\custom-nodes.json") -Raw -Encoding UTF8 | ConvertFrom-Json).nodes
$caps = @($sel.capabilities.PSObject.Properties | Where-Object { $_.Value } | ForEach-Object { $_.Name })
$ok = 0; $bad = 0
function Check($name, $cond, $detail = "") {
  if ($cond) { Write-Host "[ok]   $name"; $script:ok++ }
  else { Write-Host "[fail] $name $detail"; $script:bad++ }
}

Write-Host "能力范围：$($caps -join ', ')"
$comfy = $sel.paths.comfyui
Check "ComfyUI 目录" (Test-Path $comfy) $comfy
Check "ComfyUI venv" (Test-Path (Join-Path $comfy ".venv\Scripts\python.exe"))

foreach ($m in $models) {
  if (-not ($m.capabilities | Where-Object { $_ -in $caps })) { continue }
  if ($m.source.type -eq "auto") { continue }
  $p = Join-Path $comfy $m.dest
  Check "模型 $($m.id)" (Test-Path $p) $p
}

foreach ($n in $nodes) {
  if ($n.required -ne $true) { continue }
  Check "节点 $($n.name)" (Test-Path (Join-Path $comfy "custom_nodes\$($n.name)"))
}

if ($sel.system.toonflow) {
  $tf = $sel.paths.toonflow
  Check "Toonflow 目录" (Test-Path $tf) $tf
  foreach ($f in "comfyuiFlux.ts", "comfyuiQwenT2I.ts", "comfyuiFluxI2I.ts", "comfyuiWan22.ts", "comfyuiLtx23.ts") {
    Check "provider $f" (Test-Path (Join-Path $tf "data\providers\$f"))
  }
}

try {
  $r = Invoke-WebRequest -Uri "http://127.0.0.1:8188/system_stats" -TimeoutSec 3 -UseBasicParsing
  Check "ComfyUI 8188" ($r.StatusCode -eq 200)
} catch { Check "ComfyUI 8188" $false "未启动" }

if ($sel.system.toonflow) {
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:3000" -TimeoutSec 3 -UseBasicParsing
    Check "Toonflow 3000" ($r.StatusCode -in 200, 304)
  } catch { Check "Toonflow 3000" $false "未启动" }
}

Write-Host "`n通过 $ok 项，失败 $bad 项。"
if ($bad -gt 0) { exit 1 }
