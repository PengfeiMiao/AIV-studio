param(
  [string]$InstallDir = "D:\AI\ComfyUI",
  [string]$ComfyCommit = "4d64a8bc072b81c9b47321789b4d83fb7348ae2a",
  [string]$Python = "py",
  [string[]]$PythonArgs = @("-3.12"),
  [string]$TorchIndex = "https://download.pytorch.org/whl/cu130"
)

$ErrorActionPreference = "Stop"
Write-Host "== 安装 ComfyUI 到 $InstallDir =="

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw "需要 git" }
if (-not (Test-Path $InstallDir)) {
  git clone https://github.com/comfyanonymous/ComfyUI.git $InstallDir
}
Push-Location $InstallDir
try {
  git fetch --all --tags
  git checkout $ComfyCommit
  if (-not (Test-Path ".venv")) {
    & $Python @PythonArgs -m venv .venv
  }
  $py = Join-Path $InstallDir ".venv\Scripts\python.exe"
  & $py -m pip install --upgrade pip
  & $py -m pip install torch torchvision torchaudio --index-url $TorchIndex
  & $py -m pip install -r requirements.txt
  & $py -m pip install huggingface_hub
  Write-Host "ComfyUI 依赖安装完成：$py"
} finally {
  Pop-Location
}
