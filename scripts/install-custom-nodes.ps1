param(
  [string]$ComfyDir = "D:\AI\ComfyUI",
  [string]$Manifest = (Join-Path $PSScriptRoot "..\manifests\custom-nodes.json"),
  [string]$Python = "",
  [switch]$IncludeOptional
)

$ErrorActionPreference = "Stop"
if (-not $Python) { $Python = Join-Path $ComfyDir ".venv\Scripts\python.exe" }
if (-not (Test-Path $Python)) { throw "找不到 ComfyUI venv Python：$Python" }

$data = Get-Content $Manifest -Raw -Encoding UTF8 | ConvertFrom-Json
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$targetRoot = Join-Path $ComfyDir "custom_nodes"
New-Item -ItemType Directory -Force -Path $targetRoot | Out-Null

foreach ($node in $data.nodes) {
  if ($node.name -in @("ComfyUI-Manager", "ComfyUI-GGUF", "ComfyUI-KJNodes", "ComfyUI-LTXVideo", "ComfyUI-VideoHelperSuite", "ComfyUI-Frame-Interpolation")) {
    # 基础节点始终装
  } elseif ($node.required -eq $false -and -not $IncludeOptional) {
    Write-Host "[skip optional] $($node.name)"; continue
  }

  $target = Join-Path $targetRoot $node.name
  if ($node.local) {
    $src = Join-Path $repoRoot $node.local
    if (-not (Test-Path $src)) { Write-Warning "本地节点缺失：$src"; continue }
    if (Test-Path $target) { Remove-Item $target -Recurse -Force }
    Copy-Item $src $target -Recurse -Force
    Get-ChildItem $target -Recurse -Directory -Filter "__pycache__" -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force
    Write-Host "[local] $($node.name)"
  } else {
    if (-not (Test-Path $target)) {
      git clone $node.repo $target
    }
    if ($node.commit) {
      git -C $target fetch --all --tags
      git -C $target checkout $node.commit
    }
    Write-Host "[git  ] $($node.name) $($node.commit)"
  }

  $req = Join-Path $target "requirements.txt"
  if (Test-Path $req) {
    & $Python -m pip install -r $req
  }
}

Write-Host "自定义节点处理完成。若首次安装，请重启 ComfyUI。"
