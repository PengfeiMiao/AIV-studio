# Toonflow 改动说明

基线：HBAI-Ltd/Toonflow-app（实测 2026-12，Bun 1.4.3）。
`host-overrides/` 是完整替换文件，只适合同版本复现；其他版本请按本文件手动合并。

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

- 模式中文标签：`singleImage=首帧`、`startEndRequired=首尾帧`、`referenceSheet=参考表`。
- 不再显示裸 `referenceSheet`。

## 3. packages/providerWeb/modelEditorDialog.vue

- 视频模式选项增加 `{ value: "referenceSheet", label: "参考表" }`。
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
- 新增模型 `ltx23MSR`（provider `1.4.0`）：`LTX-2.3 MSR 场景+多人物 (Q3_K_M·4/8步·576P/720P)`：
  - 输入为「参考表」模式下的 2~5 张独立图片：第 1 张场景/背景图，第 2~5 张人物全身图（1~4 个主体），不拼图。
  - 固定 Q3_K_M 模型 `ltx-2.3-22b-distilled-1.1-Q3_K_M.gguf` + MSR V2 LoRA `LTX-2.3/LTX-2.3-Licon-MSR-V2.safetensors` + `ComfyUI-Licon-MSR`。
  - 默认 8 步；可选 4 步加速（叠加 `ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors` 与 4 步 sigma，速度约快 33%~40%，但脸部/纹理更软）。
  - 默认 576P（1024×576）；可选 720P（请求 1280×720，实际输出约 1280×704）；时长 4/5/6/8 秒，输出无音轨。
  - 新增 `faceEnhance` 开关：开启后工作流自动用 `FaceBoxMask` + `Bbox From Mask (mtb)` + `BBox Force Dimensions (mtb)` + `Crop (mtb)` 从每张人物全身图裁出 512×512 脸部/头肩区域，再用 `ResizeImagesByLongerEdge` + `ImageConcatMulti` 拼成「左全身 + 右脸部特写」主体参考图送入 `LiconMSR`；同时自动在正面提示词前追加布局说明，要求结合全身造型与脸部特写保持身份/脸型/发型/服装一致。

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
