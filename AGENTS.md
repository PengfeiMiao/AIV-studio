# AGENTS.md — 自动配置 AIV Studio

你是负责把这套 ComfyUI + Toonflow 环境配置到新电脑上的 Agent。
**第一步不是安装，而是问清范围。** 用户没回答前，不要创建 venv、不要下载模型、不要改 Toonflow。

## 0. 开始前必须问的两个问题

用提问工具（没有就文字提问并等待）：

1. **系统范围**：只安装 ComfyUI，还是 **ComfyUI + Toonflow**？
2. **能力范围**（可多选）：文生图 / 图生图 / 图生视频。
   - 文生图：FLUX 文生图；
   - 图生图：FLUX 图生图、扩图、Kontext、QWEN 编辑、Flux2 换人、三视图；
   - 图生视频：Wan 2.2 I2V/首尾帧/S2V、LTX 音画同出/A2V/IC-LoRA/T2A。

同时确认：

- ComfyUI 安装目录（默认 `D:\AI\ComfyUI`）；
- Toonflow 安装目录（默认 `D:\AI\toonflow-app`，仅当选择 Toonflow）；
- 是否有 NVIDIA 显卡、显存多少；没有 16GB 时提醒降档；
- 是否使用 HuggingFace 镜像（国内建议 `HF_ENDPOINT=https://hf-mirror.com`）。

## 1. 写选择文件

根据回答生成仓库根目录的 `setup-selection.json`：

```json
{
  "system": { "comfyui": true, "toonflow": true },
  "capabilities": {
    "text2image": true,
    "image2image": true,
    "image2video": true
  },
  "paths": {
    "comfyui": "D:\\AI\\ComfyUI",
    "toonflow": "D:\\AI\\toonflow-app"
  }
}
```

只把用户选中的能力设为 `true`。不要把示例文件直接当结果。

## 2. 安装顺序

在仓库根目录执行（PowerShell 7；没有 `pwsh` 用 `powershell`）：

```powershell
# 一键：按 setup-selection.json 安装系统 + 节点 + 模型 + 工作流 + Toonflow + 自检
pwsh .\scripts\bootstrap.ps1 -Selection .\setup-selection.json
```

也可以分步执行：

```powershell
# 1) ComfyUI 本体（已有可跳过）
pwsh .\scripts\install-comfyui.ps1 -InstallDir "<comfyui>"

# 2) 自定义节点（基础节点必装；-IncludeOptional 才装 TTS/ReActor 等）
pwsh .\scripts\install-custom-nodes.ps1 -ComfyDir "<comfyui>"

# 3) 模型（按 capabilities 过滤）
& "<comfyui>\.venv\Scripts\python.exe" .\scripts\fetch-models.py --comfy "<comfyui>" --selection .\setup-selection.json

# 4) 工作流
pwsh .\scripts\install-workflows.ps1 -ComfyDir "<comfyui>" -Selection .\setup-selection.json

# 5) 启动 ComfyUI
pwsh .\scripts\start-comfyui.ps1 -ComfyDir "<comfyui>"

# 6) Toonflow（仅 system.toonflow=true）
pwsh .\scripts\install-toonflow.ps1 -ToonflowDir "<toonflow>" -ApplyHostOverrides
```

说明：

- `install-toonflow.ps1 -ApplyHostOverrides` 会覆盖 3 个宿主文件并自动备份 `*.bak-时间戳`。如果用户的 Toonflow 版本与仓库不同，先只复制 providers，提示用户按 `toonflow/CHANGES.md` 手动合并。
- 图生视频会下载 Wan + LTX，体积大；先确认磁盘余量（至少 80GB，建议 150GB）。
- 模型下载失败时，按 `manifests/models.json` 的 `fallback` 重试；gated 模型（LTX IC-LoRA）需要 `HF_TOKEN` 或 ModelScope。
- 不要把模型权重提交进 git。

## 3. 自检

```powershell
pwsh .\scripts\verify.ps1 -Selection .\setup-selection.json
```

必须全部通过：

- ComfyUI 8188 可访问；
- 选中能力的模型文件存在；
- 基础自定义节点存在；
- 若选 Toonflow：4 个 provider 在 `data/providers/`，3000 端口可访问。

再做一个最小生成测试（不必等全部跑完，至少提交成功）：

- 文生图：用 `workflows/comfyui/文生图-FLUX 文生图 (720p／1080p·步数可调).json`（或 `文生图-QWEN 文生图 (中文·约 1MP·步数可调).json`）生成 1 张；
- 图生视频：用 LTX 5 秒或 Wan 3/5 秒生成 1 条；
- Toonflow：刷新供应商，确认节点模型列表出现 `<comfyui>` 的模型。

## 4. 汇报

最后向用户报告：

- 实际安装的系统范围、能力范围；
- ComfyUI / Toonflow 路径、端口；
- 下载失败的模型及替代方案；
- 自检结果和最小生成结果；
- 下一步入口（ComfyUI 页面 / Toonflow 页面 / Loop-Toonflow skill）。

## 5. 禁止

- 未回答范围前开始安装；
- 删除用户已有模型、工作流、项目或 workspace 数据；
- 把 API Key、MCP Token、代理凭据写进仓库或对话；
- 用 `--force` 覆盖用户未确认的 ComfyUI/Toonflow 文件；
- 把模型权重、生成结果、日志提交进 git。
