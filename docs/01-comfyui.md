# 01 ComfyUI 安装

## 1. 安装

```powershell
pwsh .\scripts\install-comfyui.ps1 -InstallDir "D:\AI\ComfyUI"
```

脚本做四件事：

1. `git clone https://github.com/comfyanonymous/ComfyUI.git`；
2. checkout 实测 commit（默认 `a75193d`，可在参数里改）；
3. 创建 `.venv`；
4. 安装 `torch==2.11.0+cu130` 和 `requirements.txt`。

没有 NVIDIA 显卡时，把 `-TorchIndex` 换成 CPU 版索引，并注意大部分视频模型不可用。

## 2. 自定义节点

```powershell
pwsh .\scripts\install-custom-nodes.ps1 -ComfyDir "D:\AI\ComfyUI"
```

基础节点（必装）：Manager、GGUF、KJNodes、LTXVideo、VideoHelperSuite、Frame-Interpolation。
本地自研节点会自动从仓库 `custom_nodes/` 复制：

- `comfyui-edge-cleanup`：扩图前清暗边，含平滑暗角检测；
- `comfyui-seam-blend`：扩图接缝找平；
- `comfyui-ltx-multiframe`：多关键帧实验（Toonflow 已内置同能力）；
- `comfyui-face-box-mask`：YOLO 人脸框 + SAM；
- `comfyui-zh-prompt-translator`：中文提示词翻译（需翻译模型）；
- `comfyui-bbox-crop169`：16:9 裁切实验。

可选节点（`-IncludeOptional`）：TTS-Audio-Suite（CosyVoice3）、ReActor、WanVideoWrapper、Comfyroll、rgthree、RES4LYF、controlnet_aux、custom-scripts、mtb、NVIDIA VFX。

节点清单与实测 commit 见 `manifests/custom-nodes.json`。

## 3. 启动参数

```powershell
pwsh .\scripts\start-comfyui.ps1 -ComfyDir "D:\AI\ComfyUI"
```

等价于：

```powershell
.venv\Scripts\python.exe main.py `
  --windows-standalone-build `
  --disable-auto-launch `
  --cache-ram 2 `
  --disable-pinned-memory `
  --use-ck-attention
```

- `--cache-ram 2`：限制 CPU 侧缓存，16GB 显存 + 32GB 内存更稳；
- `--disable-pinned-memory`：避免长时间运行后 pinned memory 涨满；
- `--use-ck-attention`：使用 Comfy Kitchen 注意力，实测更快/更省显存。

## 4. 目录约定

```text
ComfyUI/
├─ models/
│  ├─ checkpoints/          # flux1-dev-fp8
│  ├─ diffusion_models/     # flux fill/kontext, wan2.2 fp8, qwen gguf
│  ├─ unet/                 # LTX gguf, Wan S2V gguf
│  ├─ text_encoders/        # t5, clip_l, umt5, gemma, qwen
│  ├─ vae/                  # flux ae, wan vae, ltx video/audio vae
│  ├─ loras/                # lightx2v, ltx distilled/iclora
│  ├─ clip_vision/
│  ├─ ultralytics/bbox/     # face_yolov8m
│  ├─ sams/
│  ├─ TTS/CosyVoice/
│  └─ frame_interpolation/  # rife
├─ custom_nodes/
├─ user/default/workflows/  # 导入的工作流
└─ logs/
```

## 5. 验证

```powershell
Invoke-WebRequest http://127.0.0.1:8188/system_stats
```

返回 200 即启动成功。首次启动加载节点较多，可能需要 1~2 分钟。

## 6. 常见启动问题

- `ModuleNotFoundError: yaml`：用错了 Python，必须用 `ComfyUI\.venv\Scripts\python.exe`；
- 端口占用：`start-comfyui.ps1 -Port 8189`；
- 节点导入失败：看 `logs/comfyui.err.log`，多为依赖未装或节点版本不匹配；
- 显存不足：先降分辨率/时长，或关闭其他占显存程序。
