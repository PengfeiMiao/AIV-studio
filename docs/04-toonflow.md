# 04 Toonflow 集成

## 1. 安装

```powershell
pwsh .\scripts\install-toonflow.ps1 -ToonflowDir "D:\AI\toonflow-app"
```

脚本会：

1. clone `https://github.com/HBAI-Ltd/Toonflow-app.git`（已有则跳过）；
2. `bun install`；
3. 把 `toonflow/providers/*.ts` 复制到 `data/providers/`；
4. 可选 `-ApplyHostOverrides`：覆盖 3 个宿主文件并备份；
5. `bun run build:nodes` 和 web 构建。

要求 Bun 1.4.3；Node 不参与运行。

## 2. Providers

放置：

```text
<toonflow>/data/providers/
├─ comfyuiFlux.ts          # 文生图 QWEN+FLUX
├─ comfyuiFluxI2I.ts       # 图生图 / 编辑 / 扩图 / 人物多视角
├─ comfyuiWan22.ts
└─ comfyuiLtx23.ts
```

职责：

- `comfyuiFlux.ts`：文生图 QWEN+FLUX，含两个模型：
  - `fluxT2I`：FLUX.1 文生图（720p/1080p，默认 20 步）。
  - `qwenImage21T2I`：QWEN Image 2.1 Turbo 文生图（原生中文提示词，1024/1280 两档，默认 8 步、CFG 1，支持 16:9 / 9:16 / 1:1 / 4:3 / 3:4；可选负面提示词仅 CFG > 1 时生效）。
  - 均为纯文生图，不支持参考图/蒙版。**不要用文生图直接生成角色多视角参考图**；先用文生图生成一张人物正面图，再用 `comfyuiFluxI2I.ts` 的「FLUX 人物多视角」工作流做图生图，生成多视角人物参考图。
- `comfyuiFluxI2I.ts`：图生图、Fill 扩图、Kontext、局部重绘、Flux2 换人、QWEN 编辑；提示词清洗；扩图暗边手动宽度；人物多视角（标准三视图/自定义单图）。
- `comfyuiWan22.ts`：I2V、首尾帧、S2V；4 步；3/5 秒；首帧适配 auto/pad_edge/crop/stretch；LTX T2A 音频开关；提示词清洗。
- `comfyuiLtx23.ts`：音画同出「LTX 音画同出」（首帧/首尾帧/多帧锁定，分辨率默认 1024x576）、多图参考表「LTX 多图参考表（场景+人物 · MSR v2 / Ingredients IC-LoRA）」（统一 `referenceSheet` 模式：`referenceEngine=msr` 走 MSR v2 独立图，第 1 张场景图 + 第 2~5 张人物全身图，4/8 步，576P/720P，可选自动脸部增强；`referenceEngine=ingredients` 走 Ingredients IC-LoRA，按输出画幅自动拼参考表并为每个角色内置「左全身 + 右脸部特写」面板、自动整理官方两段式提示词，固定 8 步，更快但多人易丢角色）、音驱口型「LTX 音驱口型」、动作迁移「LTX 动作迁移（姿态+参考表 · IC-LoRA · 5秒）」、音频生成「LTX 音频生成」；4~8 秒；提示词清洗。

统一配置项：

- ComfyUI 地址（默认 `http://127.0.0.1:8188`）；
- 各模型文件名（与 `models/` 实际文件一致）；
- 负面提示词（Wan）；
- 帧率（LTX）。

## 3. 刷新与构建

- **只改 provider 数据**：Toonflow 里刷新供应商/模型列表即可，不需要重打包。
- **改了宿主节点**（`videoGenerationNode`、`generationSettings`、`modelEditorDialog`）：需要 `bun run build:nodes` + web 构建，并重启服务。
- 当前运行方式若是 `bun build/server/index.js`，改完要重启该进程；开发模式 `bun run dev` 会自动热更新。

```powershell
cd D:\AI\toonflow-app
bun run build:nodes
bun run --filter '@toonflow/web' build
# 重启当前服务（按你的启动方式）
```

## 4. 宿主改动（参考）

完整文件在 `toonflow/host-overrides/`，改动说明见 `toonflow/CHANGES.md`。核心是：

- 视频节点模式：首帧 / 首尾帧 / 参考表；`referenceSheet` 按图片数量匹配；
- LTX/Wan 的提示词清洗：剔除否定句和字幕/水印词；
- Wan 的「生成音频」模型级开关（默认关）；
- LTX 从 Wan 切回时恢复「生成音频」默认开；
- 时长/分辨率/首帧适配选项。

**不要直接覆盖不同版本的 Toonflow 文件**：先用 `git diff`/对比工具合并；脚本 `-ApplyHostOverrides` 只适合同版本复现。

## 5. 模型配置

在 Toonflow 供应商设置里填 ComfyUI 地址，并按实际文件名填：

- Flux：`flux1-dev-fp8.safetensors`、`flux1-fill-dev-fp8.safetensors`、`flux1-dev-kontext_fp8_scaled.safetensors`、`flux-2-klein-4b.safetensors`；
- QWEN 文生图（`comfyuiFlux.ts` 的 `qwenImage21T2I` 模型）：`qwen_image_2.1_turbo_int8_convrot.safetensors`、`qwen3vl_8b_int8_convrot.safetensors`、`qwen_image_2.1_vae_bf16.safetensors`；
- Wan：high/low、`umt5_xxl...`、`wan_2.1_vae`、`Wan22_HIGH/LOW_lightx2v...`、S2V GGUF；
- LTX：`ltx-2.3-22b-dev-Q3_K_M.gguf`、`ltx-2.3-22b-distilled-1.1-Q3_K_M.gguf`、gemma、connectors、视频/音频 VAE、distilled LoRA、IC-LoRA、`LTX-2.3/LTX-2.3-Licon-MSR-V2.safetensors`（MSR v2 多主体参考）和 `ComfyUI-Licon-MSR` 插件；脸部检测（MSR 脸部增强与 Ingredients 参考表角色脸部特写）还需要 `face_yolov8m.pt`、`sam_vit_b_01ec64.pth`、`comfyui-face-box-mask` 与 `comfy-mtb`。

模型名不一致时只改配置，不要改代码。

## 6. 验证

1. Toonflow 里能看到 4 个 ComfyUI 供应商；
2. 视频节点能选到 Wan/LTX 模型；
3. 音频节点能选到 `LTX-2.3 音频生成 (T2A)`；
4. 生成一条 LTX 5 秒，确认有音轨；
5. 生成一条 Wan 3 秒，确认默认无音轨；打开「生成音频」后有声。

## 7. 和 ComfyUI 的边界

- Toonflow 只提交 API 图，不依赖 ComfyUI 界面里保存的工作流；
- 但 provider 里的节点 ID/参数必须与 API 图一致；改 ComfyUI 图后同步改 provider；
- ComfyUI 重启会清空模型驻留，Toonflow 下一次生成会重新加载。
