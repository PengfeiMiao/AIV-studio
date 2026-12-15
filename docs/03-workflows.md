# 03 工作流说明

`workflows/comfyui/` 是可直接拖进 ComfyUI 的 UI 工作流；`workflows/api/` 是已验证可提交的 API 模板，Toonflow provider 按这些图结构生成。

## 文生图

| 文件 | 输入 | 说明 |
| --- | --- | --- |
| `FLUX文生图(中文翻译·720p-1080p).json` | 中文提示词 | FLUX.1 dev，中文经 PromptTranslatorZH 自动翻译；720p/1080p |

**角色多视角参考图**：不要用文生图直接生成多视角参考图（一次出多个视角容易崩坏、角色不一致）。先用文生图生成一张人物正面图，再用 `FLUX图生图-角色三视图(正面转侧面背面).json`（Toonflow 中的「FLUX 人物多视角」）做图生图，生成多视角人物参考图。

## 图生图 / 编辑 / 扩图

| 文件 | 用途 | 关键点 |
| --- | --- | --- |
| `FLUX图生图基线(底图+中文改画描述).json` | 底图 + 中文描述 | 保持构图，改光影/背景/服装；denoise 控制幅度 |
| `FLUX图生图·扩图(Fill定向扩边).json` | 底图 + 方向 + 比例 | Fill 只画新增区域；EdgeCleanup/EdgeTrim 先清暗边；SeamBlend 找平；`暗边宽度` 可手动 8/16/24 |
| `FLUX图生图·Kontext编辑(1~4张参考).json` | 1 底图 + 1~4 参考 | 指令编辑、换装、换背景；参考图按顺序 |
| `FLUX图生图·局部编辑(笔刷蒙版).json` | 底图 + 蒙版 + 描述 | 只改涂抹区，蒙版外逐像素保留 |
| `FLUX图生图-人物替换(Klein4B·底图+参考图).json` | 底图 + 人物参考 | FaceBoxMask 锁定目标脸，只重绘蒙版内 |
| `FLUX图生图-角色三视图(正面转侧面背面).json` | 1 张角色图 | Kontext 两次编辑，拼 16:9 三视图 |
| `QWEN图生图·编辑(4步·LoRA可关).json` | 底图 + 中文指令 | QWEN Edit 2511，4 步 Lightning |

## 图生视频

| 文件 | 用途 | 时长/帧率 | 备注 |
| --- | --- | --- | --- |
| `Wan22-FP8图生视频·I2V基线(5秒·14步·32fps).json` | 首帧 + 动作提示 | 5 秒 / 32fps | 4 步 LoRA，可按需调步数 |
| `Wan22-FP8首尾帧·LoRA版(3秒·14步·32fps).json` | 首帧 + 尾帧 | 3 秒 / 32fps | 首尾锁定，中间补间 |
| `Wan22-S2V声驱口型(4步LoRA·5秒·32fps).json` | 图 + 音频 | 5 秒 / 32fps | 口型由音频驱动 |
| `LTX23-原生音画同出(5秒·9步·24fps).json` | 1~2 图 + 提示词 | 4/5/6/8 秒 / 24fps | 音画同出；首帧/首尾帧/参考表 |
| `LTX23-A2V音驱口型(5秒·9步·24fps).json` | 图 + 音频 | 5 秒 / 24fps | 音频驱动口型 |
| `LTX23-ICLoRA姿态控制(参考视频+参考表·5秒).json` | 2 图 + 1 视频 | 5 秒 / 24fps | 姿态/动作迁移 |

> `LTX23-多帧参考音画同出` 是旧实验工作流；Toonflow 里已合并为「音画同出」的参考表/首尾模式，不再单独暴露。

## Toonflow 模型与工作流对应

| Toonflow 模型 | 主要工作流 |
| --- | --- |
| FLUX 文生图 | FLUX 文生图 |
| FLUX 图生图 / 扩图 / Kontext / 局部 / 换人 / 三视图 | 对应 FLUX 图生图 JSON |
| FLUX.2 人物替换 | Klein4B |
| QWEN 编辑 | QWEN 图生图 |
| Wan2.2 图生视频 / 首尾帧 / S2V | Wan JSON |
| LTX 音画同出 | LTX 原生音画同出 |
| LTX 音驱口型 | LTX A2V |
| LTX IC-LoRA | LTX IC-LoRA |
| LTX 音频生成（T2A） | 由 provider 内联构建 T2A 图，无单独 UI JSON |

## 参数经验

- **扩图**：比例 0.4 起步；接缝必须落在 8 的倍数上；暗边先用自动检测，失败再手动 8/16/24。
- **LTX**：5 秒 121 帧、8 秒 193 帧；提示词别写否定句；首帧强度 0.7，大动作 0.5~0.6。
- **Wan**：4 步是默认；480p 比 720p 快很多；首帧适配默认自动匹配画幅。
- **IC-LoRA**：参考视频建议 5 秒、24fps；显存开销大，分辨率只支持 704×384 / 768×448。

## 从 UI 工作流转 API

`workflows/api/` 已包含常用模板。若要自己导出：

1. ComfyUI 界面右上角「Save (API Format)」；
2. 或参考仓库 `scripts` 里的 `ui-to-api` 思路，把 widgets_values 映射成 inputs；
3. 节点 ID 必须与 provider 代码里的引用一致，改图后同步改 provider。
