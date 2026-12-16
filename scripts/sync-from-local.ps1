param(
  [string]$ComfyDir = "D:\AI\ComfyUI",
  [string]$ToonflowDir = "D:\AI\toonflow-app",
  [string]$ApiDir = "D:\AI",
  [string]$SkillDir = "D:\AI\.opencode\skills\loop-toonflow",
  [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")),
  [switch]$Apply,
  [switch]$Prune,
  [switch]$Check
)

$ErrorActionPreference = "Stop"
$changed = 0
$missing = 0

function HashOf([string]$path) {
  if (-not (Test-Path $path)) { return "" }
  return (Get-FileHash $path -Algorithm SHA256).Hash
}

function SyncFile([string]$src, [string]$dst, [string]$label) {
  if (-not (Test-Path $src)) { Write-Host "[miss] $label"; $script:missing++; return }
  $same = (Test-Path $dst) -and ((HashOf $src) -eq (HashOf $dst))
  if ($same) { return }
  $state = if (Test-Path $dst) { "changed" } else { "new" }
  Write-Host "[$state] $label"
  $script:changed++
  if ($Apply) {
    New-Item -ItemType Directory -Force -Path (Split-Path $dst -Parent) | Out-Null
    Copy-Item $src $dst -Force
  }
}

function SyncDir([string]$src, [string]$dst, [string]$label) {
  if (-not (Test-Path $src)) { Write-Host "[miss] $label"; $script:missing++; return }
  $srcFiles = Get-ChildItem $src -Recurse -File | Where-Object { $_.FullName -notmatch '\\__pycache__\\|\\\.git\\' }
  $dstFiles = if (Test-Path $dst) { Get-ChildItem $dst -Recurse -File | Where-Object { $_.FullName -notmatch '\\__pycache__\\|\\\.git\\' } } else { @() }
  $dstMap = @{}
  foreach ($f in $dstFiles) { $dstMap[$f.FullName.Substring($dst.Length).TrimStart('\')] = $f.FullName }
  foreach ($f in $srcFiles) {
    $rel = $f.FullName.Substring($src.Length).TrimStart('\')
    $target = Join-Path $dst $rel
    if (-not $dstMap.ContainsKey($rel) -or (HashOf $f.FullName) -ne (HashOf $target)) {
      Write-Host "[changed] $label/$rel"
      $script:changed++
      if ($Apply) {
        New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
        Copy-Item $f.FullName $target -Force
      }
    }
    $dstMap.Remove($rel) | Out-Null
  }
  if ($Prune) {
    foreach ($rel in $dstMap.Keys) {
      Write-Host "[prune] $label/$rel"
      $script:changed++
      if ($Apply) { Remove-Item $dstMap[$rel] -Force }
    }
  }
}

# 1. ComfyUI 工作流
$wfSrc = Join-Path $ComfyDir "user\default\workflows"
$wfDst = Join-Path $RepoRoot "workflows\comfyui"
if (Test-Path $wfSrc) {
  New-Item -ItemType Directory -Force -Path $wfDst | Out-Null
  Get-ChildItem $wfSrc -File -Filter "*.json" |
    Where-Object { $_.Name -notin @(".index.json", "Z-Unsaved Workflow.json") } |
    ForEach-Object { SyncFile $_.FullName (Join-Path $wfDst $_.Name) "workflows/$($_.Name)" }
}

# 2. API 模板（只同步 manifests/api.json 列出的文件）
$apiDst = Join-Path $RepoRoot "workflows\api"
$apiManifest = Get-Content (Join-Path $RepoRoot "manifests\api.json") -Raw -Encoding UTF8 | ConvertFrom-Json
if (Test-Path $ApiDir) {
  New-Item -ItemType Directory -Force -Path $apiDst | Out-Null
  foreach ($name in $apiManifest.files) {
    SyncFile (Join-Path $ApiDir $name) (Join-Path $apiDst $name) "api/$name"
  }
}

# 3. Toonflow providers
$providerMap = @(
  @{ src = "data\providers\comfyuiFlux.ts"; dst = "toonflow\providers\comfyuiFlux.ts" },
  @{ src = "data\providers\comfyuiQwenT2I.ts"; dst = "toonflow\providers\comfyuiQwenT2I.ts" },
  @{ src = "data\providers\comfyuiFluxI2I.ts"; dst = "toonflow\providers\comfyuiFluxI2I.ts" },
  @{ src = "data\providers\comfyuiWan22.ts"; dst = "toonflow\providers\comfyuiWan22.ts" },
  @{ src = "data\providers\comfyuiLtx23.ts"; dst = "toonflow\providers\comfyuiLtx23.ts" }
)
foreach ($p in $providerMap) {
  SyncFile (Join-Path $ToonflowDir $p.src) (Join-Path $RepoRoot $p.dst) $p.dst
}

# 4. 宿主改动
$hostMap = @(
  @{ src = "packages\nodes\videoGenerationNode\src\index.vue"; dst = "toonflow\host-overrides\videoGenerationNode.index.vue" },
  @{ src = "packages\nodes\videoGenerationNode\src\components\generationSettings.vue"; dst = "toonflow\host-overrides\videoGenerationNode.generationSettings.vue" },
  @{ src = "packages\providerWeb\modelEditorDialog.vue"; dst = "toonflow\host-overrides\modelEditorDialog.vue" },
  @{ src = "apps\server\src\agent\runtime\prompt.ts"; dst = "toonflow\host-overrides\agent-runtime-prompt.ts" }
)
foreach ($p in $hostMap) {
  SyncFile (Join-Path $ToonflowDir $p.src) (Join-Path $RepoRoot $p.dst) $p.dst
}

# 5. 本地自定义节点
$nodeManifest = Get-Content (Join-Path $RepoRoot "manifests\custom-nodes.json") -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($node in $nodeManifest.nodes) {
  if (-not $node.local) { continue }
  $src = Join-Path $ComfyDir "custom_nodes\$($node.name)"
  $dst = Join-Path $RepoRoot $node.local
  SyncDir $src $dst "custom_nodes/$($node.name)"
}

# 6. Loop-Toonflow skill
if (Test-Path $SkillDir) {
  SyncDir $SkillDir (Join-Path $RepoRoot "skills\loop-toonflow") "skills/loop-toonflow"
}

Write-Host ""
if ($Apply) {
  Write-Host "已同步 $changed 项。请执行 git diff / git status，确认后提交。"
} else {
  Write-Host "dry-run：$changed 项需要同步，$missing 项来源缺失。加 -Apply 执行复制。"
}
if ($Check -and $changed -gt 0) { exit 1 }
exit 0
