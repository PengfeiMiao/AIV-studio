# Toonflow 改动说明

基线：HBAI-Ltd/Toonflow-app（实测 2026-12，Bun 1.4.3）。
`host-overrides/` 是完整替换文件，只适合同版本复现；其他版本请按本文件手动合并。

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
- 独立音频模型 `ltx23T2A`（type=audio）：提示词/文本 → FLAC 48k 立体声，5/8 秒。
- 提示词清洗。
- IC-LoRA 去掉无效字符串 `multiReference`。

## 7. 构建

- 只改 providers：刷新供应商即可。
- 改宿主文件：`bun run build:nodes` + web 构建 + 重启。
- 旧节点若存 `ltx23MultiFrame` 或旧 `multiReference` 数组模式，需要重新选模型/模式。
