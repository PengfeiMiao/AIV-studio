param(
  [string]$ToonflowDir = "D:\AI\toonflow-app",
  [string]$Repo = "https://github.com/HBAI-Ltd/Toonflow-app.git",
  [switch]$ApplyHostOverrides,
  [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")

if (-not (Get-Command bun -ErrorAction SilentlyContinue)) { throw "需要 Bun（推荐 1.4.3）：https://bun.sh" }
if (-not (Test-Path $ToonflowDir)) {
  git clone $Repo $ToonflowDir
}
Push-Location $ToonflowDir
try {
  bun install

  $providers = Join-Path $ToonflowDir "data\providers"
  New-Item -ItemType Directory -Force -Path $providers | Out-Null
  Copy-Item (Join-Path $repoRoot "toonflow\providers\*.ts") $providers -Force
  Write-Host "providers 已复制到 $providers"

  if ($ApplyHostOverrides) {
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $pair = @(
      @{ src = "toonflow\host-overrides\videoGenerationNode.index.vue"; dst = "packages\nodes\videoGenerationNode\src\index.vue" },
      @{ src = "toonflow\host-overrides\videoGenerationNode.generationSettings.vue"; dst = "packages\nodes\videoGenerationNode\src\components\generationSettings.vue" },
      @{ src = "toonflow\host-overrides\modelEditorDialog.vue"; dst = "packages\providerWeb\modelEditorDialog.vue" },
      @{ src = "toonflow\host-overrides\agent-runtime-prompt.ts"; dst = "apps\server\src\agent\runtime\prompt.ts" }
    )
    foreach ($p in $pair) {
      $dst = Join-Path $ToonflowDir $p.dst
      if (Test-Path $dst) { Copy-Item $dst "$dst.bak-$stamp" -Force }
      Copy-Item (Join-Path $repoRoot $p.src) $dst -Force
      Write-Host "宿主文件已覆盖：$($p.dst)（原文件备份 *.bak-$stamp）"
    }
    Write-Warning "宿主文件基于本项目实测版本，升级 Toonflow 后如有冲突，请按 toonflow/CHANGES.md 手动合并。"
  }

  if (-not $SkipBuild) {
    bun run build:nodes
    bun run --filter '@toonflow/web' build
    if ($ApplyHostOverrides) {
      bun run build:server
    }
  }
  Write-Host "Toonflow 安装完成：$ToonflowDir"
} finally {
  Pop-Location
}
