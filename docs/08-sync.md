# 08 后续调整如何同步到 AIV-studio

仓库不保存模型权重，但保存**工作流、provider、宿主改动、节点源码、清单、Skill**。
每次在本机调整后，跑一次同步脚本，让仓库与实机一致。

## 1. 日常一条命令

```powershell
pwsh .\scripts\sync-from-local.ps1 -Apply
```

默认来源：

- ComfyUI：`D:\AI\ComfyUI`
- Toonflow：`D:\AI\toonflow-app`
- API 模板：`D:\AI`
- Skill：`D:\AI\.opencode\skills\loop-toonflow`

同步内容：

| 来源 | 目标 |
| --- | --- |
| `ComfyUI/user/default/workflows/*.json` | `workflows/comfyui/` |
| `manifests/api.json` 列出的 API 文件 | `workflows/api/` |
| `toonflow/data/providers/*.ts` | `toonflow/providers/` |
| Toonflow 三个宿主文件 | `toonflow/host-overrides/` |
| `custom-nodes.json` 里 `local` 的节点 | `custom_nodes/` |
| Loop skill | `skills/loop-toonflow/` |

先 dry-run（默认不加 `-Apply`）看会改哪些：

```powershell
pwsh .\scripts\sync-from-local.ps1
```

## 2. 模型变化

模型权重不进仓库，只同步清单。

```powershell
& "D:\AI\ComfyUI\.venv\Scripts\python.exe" .\scripts\scan-models.py --comfy "D:\AI\ComfyUI"
```

它会：

- 检查 `models.json` 里 `required:true` 的文件是否存在；
- 列出 `models/` 下未登记的大文件；
- 加 `--write-detected` 生成 `manifests/models.detected.json` 作为草稿。

新增模型时在 `manifests/models.json` 加一条：

```json
{
  "id": "my-new-model",
  "file": "xxx.safetensors",
  "dest": "models/loras/xxx.safetensors",
  "mb": 1234,
  "required": false,
  "capabilities": ["image2video"],
  "role": "用途",
  "source": { "type": "hf", "repo": "owner/repo", "file": "path/xxx.safetensors" }
}
```

改名/换目录时只改 `dest` 和 provider 里的模型名，保持文件名一致。

## 3. 工作流变化

- 在 ComfyUI 里改/新建工作流并保存；
- 跑 `sync-from-local.ps1 -Apply`；
- 如果新增了能力对应的工作流，把它加进 `manifests/workflows.json` 的 `capabilities`，否则 `install-workflows.ps1` 不会自动复制；
- 新增 API 模板时，把文件名加进 `manifests/api.json`。

## 4. Provider / 宿主变化

- 改 `toonflow/data/providers/*.ts`：同步脚本会复制；
- 改 Toonflow 宿主文件：同步脚本会复制到 `host-overrides/`；
- **同时更新 `toonflow/CHANGES.md`**，写清改了哪个文件、为什么、对应版本；
- 宿主文件是整文件覆盖，升级 Toonflow 后要重新对比合并。

## 5. 节点变化

- 本地自研节点：直接改 `ComfyUI/custom_nodes/<name>`，同步脚本按 `custom-nodes.json` 的 `local` 复制；
- 新增本地节点：在 `custom-nodes.json` 加 `{ "name", "local": "custom_nodes/<name>", "required": ... }`；
- 新增远程节点：加 `{ "name", "repo", "commit", "required" }`，不要只在本机装。

## 6. 提交前检查

```powershell
pwsh .\scripts\check-sync.ps1
git -C D:\AI\AIV-studio status --short
```

`check-sync.ps1` 会：

- dry-run 同步检查（有差异返回 1）；
- 检查必需模型是否存在；
- 打印 git 状态。

然后：

```powershell
git -C D:\AI\AIV-studio add -A
git -C D:\AI\AIV-studio commit -m "sync: ..."
git -C D:\AI\AIV-studio push
```

## 7. 版本管理建议

- 每次较大环境变更打 tag：`git tag -a v2026.12 -m "LTX 8s + T2A"`；
- `manifests/models.json` 是环境契约，改动要在 commit message 写清；
- 不要提交 `setup-selection.json`（已在 `.gitignore`）；
- 不要提交模型、日志、生成结果、MCP Token。
