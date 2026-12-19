# AIV Studio：ComfyUI + Toonflow 可复现环境

一套在 **单张 16GB 显卡** 上跑通的本地 AI 短剧环境：
ComfyUI + FLUX / Wan 2.2 / LTX-2.3 + Toonflow 供应商适配 + Loop-Toonflow 监工 Skill。

> 目标：把仓库丢给一个 AI Agent，它先问你要装哪一层、要哪些能力，然后自动装系统、下模型、装节点、导工作流、接 Toonflow 并自检。

## 实测环境

| 项目 | 配置 |
| --- | --- |
| GPU | NVIDIA RTX 4070 Ti SUPER 16GB |
| RAM | 32GB |
| OS | Windows 11 |
| Python | 3.12.16（ComfyUI venv） |
| PyTorch | 2.11.0+cu130 |
| ComfyUI | 0.49.3，commit `a75193d`（2026-12-18） |
| Toonflow | v2.1.0（HBAI-Ltd/Toonflow-app）+ 本仓库 providers |
| Bun | 1.4.5 |

同配置可直接复现；显存更大（24GB+）可以开 720p 或更高分辨率，显存更小需要降档或换更小的量化。

## 能力范围

安装前先选范围，不需要一次全装：

| 能力 | 包含 | 大约模型体积 |
| --- | --- | --- |
| 文生图 | FLUX.1 dev fp8、T5/CLIP、VAE、文生图工作流 | ~22GB |
| 图生图 | FLUX Fill、Kontext、QWEN Edit、Flux2 Klein、局部重绘/扩图/换人/三视图 | +35GB |
| 图生视频 | Wan2.2 I2V/首尾帧/S2V、LTX-2.3 音画同出/A2V/IC-LoRA/T2A | +50GB |

下载脚本依赖 `huggingface_hub`：

```powershell
python -m pip install huggingface_hub
```

模型清单见 [`manifests/models.json`](manifests/models.json)，每个模型带 `capabilities`、目标路径、来源和 fallback。

## 5 分钟快速开始（人类手动）

```powershell
# 1. 选范围：复制示例并改成你要的 true/false
Copy-Item .\setup-selection.example.json .\setup-selection.json
notepad .\setup-selection.json

# 2. 安装 ComfyUI（如果已有可跳过）
pwsh .\scripts\install-comfyui.ps1 -InstallDir "D:\AI\ComfyUI"

# 3. 安装节点
pwsh .\scripts\install-custom-nodes.ps1 -ComfyDir "D:\AI\ComfyUI"

# 4. 下载选中能力的模型
& "D:\AI\ComfyUI\.venv\Scripts\python.exe" .\scripts\fetch-models.py --comfy "D:\AI\ComfyUI" --selection .\setup-selection.json

# 5. 导入工作流
pwsh .\scripts\install-workflows.ps1 -ComfyDir "D:\AI\ComfyUI" -Selection .\setup-selection.json

# 6. 启动
pwsh .\scripts\start-comfyui.ps1 -ComfyDir "D:\AI\ComfyUI"

# 7. 如选了 Toonflow
pwsh .\scripts\install-toonflow.ps1 -ToonflowDir "D:\AI\toonflow-app"

# 8. 自检
pwsh .\scripts\verify.ps1 -Selection .\setup-selection.json
```

## 丢给 AI 的用法

把仓库路径给 AI，并说：

> 按 `AGENTS.md` 帮我配置这套环境。

AI 必须先问你两个问题（见 `AGENTS.md`）：

1. **系统范围**：只装 ComfyUI，还是 ComfyUI + Toonflow？
2. **能力范围**：文生图 / 图生图 / 图生视频，可多选。

然后它会写入 `setup-selection.json`，只安装对应系统、模型和工作流，并在最后跑 `verify.ps1`。

## 后续调整

改完工作流、模型、provider 或宿主文件后：

```powershell
pwsh .\scripts\sync-from-local.ps1          # 先看差异
pwsh .\scripts\sync-from-local.ps1 -Apply   # 复制到仓库
& "D:\AI\ComfyUI\.venv\Scripts\python.exe" .\scripts\scan-models.py --comfy "D:\AI\ComfyUI"
pwsh .\scripts\check-sync.ps1               # 提交前检查
```

模型权重不进仓库，只改 `manifests/models.json`；本地同步说明见 `D:\AI\docs\aiv-studio-sync.md`（不随仓库发布）。

## 目录

```text
AIV-studio/
├─ AGENTS.md                  # AI 自动配置入口（先问范围）
├─ SETUP_AI.md                # 同上，给不读 AGENTS 的 AI
├─ setup-selection.example.json
├─ docs/                      # 00 硬件 ... 07 复现清单
├─ manifests/                 # 模型、节点、工作流清单
├─ scripts/                   # 安装/下载/启动/自检
├─ workflows/
│  ├─ comfyui/                # 可直接拖进 ComfyUI 的工作流 JSON
│  └─ api/                    # 已验证 API 模板
├─ custom_nodes/              # 本地自研/改过的节点源码
├─ toonflow/
│  ├─ providers/              # 4 个 ComfyUI 供应商
│  ├─ host-overrides/         # 改过的宿主文件（参考/可选覆盖）
│  └─ CHANGES.md
└─ skills/
   ├─ prompt-director/      # FLUX/QWEN/LTX/Wan 提示词路由 Skill
   └─ loop-toonflow/        # 外部监工 Skill
```

## 这套环境里有什么

- **FLUX**：文生图、图生图、Fill 扩图、Kontext 编辑、局部重绘、Flux2 换人、三视图。
- **Wan 2.2**：I2V、首尾帧、S2V 声驱口型；4 步 LoRA；可选 LTX T2A 自动配音。
- **LTX-2.3**：音画同出（首帧/首尾帧/参考表）、A2V、IC-LoRA、独立 T2A 音频；4~8 秒；提示词清洗。
- **Toonflow**：把以上能力注册成节点模型，统一提示词、时长、分辨率、首帧适配、音频开关。
- **Prompt Director**：统一提示词路由 Skill，按 FLUX / QWEN / LTX-2.3 / Wan 2.2 输出提示词和建议参数，含角色多视角规则与 Toonflow 清洗避坑。
- **Loop-Toonflow**：外部 Agent 通过 MCP 驱动 Toonflow 内置 Agent，逐镜验收/返工，最多 3 次收敛。

## 重要限制

- 仓库**不包含模型权重**，只包含下载清单和脚本。
- Toonflow 的宿主改动基于实测版本；升级后如冲突，按 `toonflow/CHANGES.md` 合并，不要盲目覆盖。
- 16GB 显存下：Flux 扩图约 30 秒；LTX 5 秒约 50~90 秒，8 秒约 90 秒；Wan 4 步视分辨率约 1~3 分钟；T2A 冷启动约 70~100 秒、热态约 7 秒。
- LTX 的音频/字幕是模型画进画面的，不能像字幕轨一样关闭；用提示词和负面提示词控制。

## 文档

- [00 实测硬件与性能](docs/00-testbed.md)
- [01 ComfyUI 安装](docs/01-comfyui.md)
- [02 模型清单](docs/02-models.md)
- [03 工作流说明](docs/03-workflows.md)
- [04 Toonflow 集成](docs/04-toonflow.md)
- [05 Loop-Toonflow](docs/05-loop-toonflow.md)
- [06 常见问题](docs/06-troubleshooting.md)
- [07 复现清单](docs/07-checklist.md)

## License

MIT。第三方模型、节点和 Toonflow 各自遵循其原始许可证。
