# Toonflow 改动说明

基线：HBAI-Ltd/Toonflow-app v2.1.0（2026-12，Bun 1.4.5）。
`host-overrides/` 是完整替换文件，只适合 v2.1.0 直接复现；其他版本请按本文件手动合并。

## 0. data/providers/comfyuiFlux.ts（文生图 QWEN+FLUX）

- 供应商改名为「ComfyUI 文生图 (QWEN+FLUX)」，版本 `3.0.0`，同一供应商下提供两个纯文生图模型（均不支持参考图/蒙版）：
  - `fluxT2I`：FLUX.1 dev FP8 文生图（720p/1080p，默认 20 步，服务端自动翻译中文提示词）。
  - `qwenImage21T2I`：QWEN Image 2.1 Turbo 文生图（原生中文提示词，1024/1280 两档，默认 8 步、CFG 1，可选步数 4~30、CFG 1~4；负面提示词仅 CFG > 1 时生效）。工作流：`UNETLoader(qwen_image_2.1_turbo_int8_convrot)` + `CLIPLoader(qwen3vl_8b_int8_convrot, type=qwen_image)` + `VAELoader(qwen_image_2.1_vae_bf16)` + `EmptyImage` 中性底图锁定比例 + `TextEncodeQwenImage21` → `KSampler` → `VAEDecode` → `SaveImage`。
- readme 增加两种模型的提示词、默认低档位、负面提示词和比例/尺寸说明。
- readme 增加「角色多视角参考图」说明：不要用文生图直接一次生成多视角；先用文生图生成人物正面图，再用 FLUX 人物多视角工作流做图生图。

## 1. packages/nodes/videoGenerationNode/src/index.vue

- 模式匹配增加 `referenceSheet`：1~8 张图，无视频/音频。
- 模式标签/自动选择：
  - 1 张 → `singleImage`（首帧）
  - 2 张 → `startEndRequired`（首尾帧）
  - 3 张以上 → `referenceSheet`（参考表）
- 从固定音轨模型切到可选音频模型时，`generateAudio = true`；请求里用 `?? true`，避免 undefined。
- 这组改动让 LTX 的「首帧/首尾帧/参考表」扁平化生效。

## 2. packages/nodes/videoGenerationNode/src/components/generationSettings.vue

- 模式中文标签：`singleImage=首帧`、`startEndRequired=首尾帧`、`referenceSheet=多图参考表（场景+人物）`。
- 不再显示裸 `referenceSheet`。

## 3. packages/providers/ui/modelEditorDialog.vue（v2.1.0 路径；旧版为 packages/providerWeb/modelEditorDialog.vue）

- 视频模式选项增加 `{ value: "referenceSheet", label: "多图参考表（场景+人物）" }`。
- 图片模型的 `multiReference` 保持不变。

## 4. data/providers/comfyuiFluxI2I.ts

- 扩图新增「暗边宽度」：自动 / 8 / 16 / 24px；手动固定裁掉扩边侧 N 像素，并优先于自动。
- 扩图/图生图提示词清洗（否定句、字幕/水印词）。
- 自动裁边仍保留 8 倍数对齐，修复白边。
- **FLUX 角色三视图 → FLUX 人物多视角**（provider 版本 `2.7.6`）：
  - 视图模式：标准三视图（正面/左侧面/背面，兼容原三视图）/ 自定义单图。
  - 自定义单图只保留「环绕视角」：正面 / 左侧面 / 右侧面 / 背面；移除俯仰 45°。
  - 左侧面直接生成左向侧面；右侧面采用镜像输入 → 左向侧面生成 → 结果水平翻回，避免模型按原图偏向或光源方向固定出左侧面，并还原非对称服装/发饰的左右方向。
- QWEN 图像编辑新增可选「负面提示词」：默认空；快速档填写负面时自动把 CFG 提到 2.0，质量档用 2.5。
- **修复 FLUX 局部编辑（涂抹重画）蒙版区几乎无变化**：`buildLocalEditWorkflow` 去掉「把整张原图作为 `ReferenceLatent` 条件」这一步，让 KSampler 的 positive 直接使用 `FluxGuidance` 输出。原因：Flux Kontext 同时拿到原图参考 latent 时会把蒙版区域也按原图参考重建，几乎抵消 `SetLatentNoiseMask` 的蒙版重绘；实测去掉后蒙版内像素才发生明显重绘（蒙版内平均差异约 33，原流程仅约 2，接近 VAE 重建误差）。

## 5. data/providers/comfyuiWan22.ts

- Wan I2V/FLF：步数 4~14；时长 3/5 秒；首帧适配 auto/pad_edge/crop/stretch。
- 默认不出音频；模型参数里的「生成音频」开关控制 LTX T2A。
- T2A 与视频同一任务：音频 121/73 帧，接 VHS。
- 提示词清洗。

## 6. data/providers/comfyuiLtx23.ts

- 音画同出模式：首帧 / 首尾帧 / 参考表；参考表 1~8 图自动拼网格（ImageGrid）。
- 时长 4/5/6/8 秒；8 秒 193 帧。
- 独立音频模型 `ltx23T2A`（type=audio）：提示词/文本 → FLAC 48k 立体声；时长 **3~30 秒**（原 3~8 秒），30 秒按 721 帧量化，输出约 30.01 秒。
- 16GB 显存实测 30 秒 T2A：单次约 51 秒，生成后显存约 11.4GB 已用；生成期间不要并发其它大模型任务。
- 提示词清洗。
- IC-LoRA 去掉无效字符串 `multiReference`。
- 参考表模式开头裁剪修复（`1.3.1`）：内部多生成 40 帧，再裁掉模型开头的参考表过渡画面，成片时长与所选时长一致；实测「场景 + 2 人物」正常，3 人物可能丢角色，建议 2 人以内或改用 MSR v2。
- 多图参考统一迁移到 `ltx23MSR`（provider `1.5.0`）：
  - `ltx23JointAV` 音画同出移除 `referenceSheet` 模式，只保留首帧 / 首尾帧 / 多帧锁定；模型 label 同步去掉「参考表」。其 `referenceSheet` 请求会报错提示改用 `ltx23MSR`。
  - 模型 `ltx23MSR` 改名为「LTX-2.3 多图参考表 (场景+人物·MSR/Ingredients·576P/720P)」，统一承接 Ingredients IC-LoRA 参考表与 MSR v2 多主体参考。
  - 输入为「多图参考表（场景+人物）」模式下的 2~5 张图片：第 1 张场景/背景图，第 2~5 张人物全身图（1~4 个主体）。
  - 新增规则 `referenceEngine`：
    - `msr`（默认）：独立场景图 + 人物全身图，不拼图；用 `ltx-2.3-22b-distilled-1.1-Q3_K_M.gguf` + MSR V2 LoRA `LTX-2.3/LTX-2.3-Licon-MSR-V2.safetensors` + `ComfyUI-Licon-MSR`；默认 8 步，可选 4 步加速（叠加 `ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors` 与 4 步 sigma，速度约快 33%~40%，但脸部/纹理更软）；适合 1~4 人。
    - `ingredients`：第 1 张场景 + 后续人物自动按 `ImageGrid` 拼成一张 Ingredients 参考表，沿用 dev Q3 GGUF + 蒸馏 LoRA + `ltx-2.3-22b-ic-lora-ingredients-0.9.safetensors`；固定 8 步（忽略 4 步）、不使用脸部增强；速度快、适合 1~2 人，3 人以上容易丢角色。
  - 默认 576P（1024×576）；可选 720P（请求 1280×720，实际输出约 1280×704）；时长 4/5/6/8 秒，输出无音轨。
  - `steps` 默认 8、可选 4（4 步仅对 MSR 引擎生效）；`faceEnhance` 仅对 MSR 引擎生效：开启后工作流自动用 `FaceBoxMask` + `Bbox From Mask (mtb)` + `BBox Force Dimensions (mtb)` + `Crop (mtb)` 从每张人物全身图裁出 512×512 脸部/头肩区域，再用 `ResizeImagesByLongerEdge` + `ImageConcatMulti` 拼成「左全身 + 右脸部特写」主体参考图送入 `LiconMSR`；同时自动在正面提示词前追加布局说明，要求结合全身造型与脸部特写保持身份/脸型/发型/服装一致。
  - 宿主节点模式标签：`referenceSheet` 从「参考表」改为「多图参考表（场景+人物）」；模型编辑对话框同步改名（`host-overrides/videoGenerationNode.generationSettings.vue`、`host-overrides/modelEditorDialog.vue`）。修改后已重建 `build/nodes/videoGenerationNode.umd.js` 到 `data/nodes/` 并重新构建 web。
- provider `1.6.0`（Ingredients 人脸修复 + 音画同出默认分辨率）：
  - `ltx23JointAV` 分辨率列表改为 `["1024x576", "832x480", "1280x720"]`，并把 `host-overrides/videoGenerationNode.index.vue` 的 `getResolutions` 改为保持供应商声明顺序；新建节点或切换模型时默认选中 1024x576（原逻辑按数值升序会落到 832x480）。
  - Ingredients 参考表不再用正方形 `ImageGrid` 拉伸，改为按输出画幅（1024×576 / 1280×704）用 `EmptyImage` + `ResizeAndPadImage` + `ImageCompositeMasked` 精确排版：第 1 格场景，其余每格左侧人物全身造型、右侧 `FaceBoxMask` 裁出的 512×512 脸部特写（1 人为 2×1，2~3 人为 2×2，4 人为 3×2，空白格为黑）。
  - 参考表通过 `RepeatImageBatch` 循环成与生成帧数等长的静态参考视频再送入 `LTXAddVideoICLoRAGuide`（`crop: center`），避免单帧参考占第 0 帧导致开头直接复制参考表；`buildIngredientsPrompt` 自动把提示词整理为官方 `### Reference Sheet Description` / `### Target Description` 两段并写明每格人物与脸部特写位置。
  - 重建 `build/nodes/videoGenerationNode.umd.js` 并复制到 `data/nodes/`，重新构建 web；Provider 1.6.0 已由 `/api/providers/media/list` 确认加载。
  - 实测 `provider-ingredients-face-v3-576p.mp4`（场景+3 人，576P，约 131 秒）：开头无参考表残留，三人脸型/五官/年龄与参考图明显更接近，场景与服装保持准确。
- provider `1.6.1`（模型改名与简介排序）：
  - `ltx23ICLoRA` 模型名改为「LTX 动作迁移（姿态+参考表 · IC-LoRA · 5秒）」。
  - `ltx23MSR` 模型名改为「LTX-2.3 多图参考表（场景+人物 · MSR v2 / Ingredients IC-LoRA）」。
  - readme 简介「模型」小节顺序调整为与模型列表一致：1 音画同出、2 多图参考表、3 音驱口型、4 动作迁移、5 音频生成。
- provider `1.6.2`（模型名称统一 LTX 前缀）：
  - 其余模型名称与简介中的模型名去掉「-2.3」：`LTX 音画同出`、`LTX 多图参考表`、`LTX 音驱口型`、`LTX 音频生成`；底层模型文件名与技术注释不变。

## 7. 构建

- 只改 providers：刷新供应商即可。
- 改宿主文件：`bun run build:nodes` + web 构建 + 重启。
- 旧节点若存 `ltx23MultiFrame` 或旧 `multiReference` 数组模式，需要重新选模型/模式。

## 8. skills/loop-toonflow

- 新增「成片连贯性（硬规则）」：
  - 长镜头拆分：下一子镜头首帧必须严格取上一镜最终版尾帧，并核对输入边 source。
  - 场景/道具资产关联：从分镜提示词 `【场景资产】`、`【道具资产】` 生成 `assetMap`，必须把全局资产节点接入并在验收时核对入边。
  - 音频分工：单镜只保留人物台词配音，不带环境音/BGM；统一在整片后期铺设连续环境声床、拟音和 BGM。

## 9. apps/server/src/agent/runtime/prompt.ts

- `defaultSystemPrompt` 新增「与外部监工协作（loop-toonflow）」全局规则：
  - 仅收到外部监工/loop-toonflow 指令时单步执行，完成即停，不自动推进下一镜或批量补生成。
  - 汇报包含节点名称/ID、实际输入边 source、产物路径、模型与参数、自检事实和待确认项；监工汇报允许包含技术 ID。
  - 按场分镜的 `【场景资产】`、`【道具资产】` 使用全局资产节点，缺失或匹配不唯一先询问。
  - 长镜头下一子镜头首帧取上一镜最终版尾帧；单镜视频默认只保留人物台词配音，不带环境音/BGM，无台词默认静音。
  - 不覆盖/删除已确认产物和用户手改节点；`.loop-toonflow` 台账由外部监工维护，Agent 不直接改。
  - 只读当前步骤相关的分镜、节点和会话，优先复用已确认节点与资产。
- 同步方式：完整替换文件为 `toonflow/host-overrides/agent-runtime-prompt.ts`；应用后需 `bun run build:server` 并重启 Toonflow 服务（`install-toonflow.ps1 -ApplyHostOverrides` 已包含）。
