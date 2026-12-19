# 03 工作流说明

`workflows/comfyui/` 是可直接拖进 ComfyUI 的 UI 工作流，文件名与 Toonflow 端集成的模型名称一一对应；`workflows/api/` 是已验证可提交的 API 模板，Toonflow provider 按这些图结构生成。

> Windows 文件名不能包含半角 `/`，因此模型名里的 `/` 在工作流文件名中写成全角 `／`；其余名称与 Toonflow 模型名保持一致。

## 文生图

| 文件（对应 Toonflow 模型） | 输入 | 说明 |
| --- | --- | --- |
| `FLUX 文生图 (720p／1080p·步数可调).json` | 中文提示词 | FLUX.1 dev，中文经 PromptTranslatorZH 自动翻译；720p/1080p |
| `QWEN 文生图 (中文·约 1MP·步数可调).json` | 中文提示词 | QWEN Image 2.1 Turbo，原生中文；约 1MP，默认 8 步 / CFG 1 |

**角色多视角参考图**：不要用文生图直接生成多视角参考图（一次出多个视角容易崩坏、角色不一致）。先用文生图生成一张人物正面图，再用 `FLUX 人物多视角 (标准三视图／自定义单图).json`（Toonflow 中的「FLUX 人物多视角」）做图生图，生成多视角人物参考图。

## 图生图 / 编辑 / 扩图

| 文件（对应 Toonflow 模型） | 用途 | 关键点 |
| --- | --- | --- |
| `FLUX Kontext 编辑 (1~4 张参考·改构图).json` | 1 底图 + 1~4 参考 | 指令编辑、换装、换背景；参考图按顺序 |
| `FLUX 局部编辑 (笔刷蒙版·只改涂抹区).json` | 底图 + 蒙版 + 描述 | 只改涂抹区，蒙版外逐像素保留 |
| `FLUX 扩图 (Fill·定向扩边).json` | 底图 + 方向 + 比例 | Fill 只画新增区域；EdgeCleanup/EdgeTrim 先清暗边；SeamBlend 找平；`暗边宽度` 可手动 8/16/24 |
| `FLUX.2 人物替换 (Klein 4B·蒙版锁定).json` | 底图 + 人物参考 | FaceBoxMask 锁定目标脸，只重绘蒙版内 |
| `FLUX 人物多视角 (标准三视图／自定义单图).json` | 1 张角色图 | Kontext 两次编辑，拼 16:9 三视图 |
| `QWEN 图像编辑 (1~3 张参考).json` | 底图 + 中文指令 | QWEN Edit 2511，4 步 Lightning |

## 图生视频 / 音画同出

| 文件（对应 Toonflow 模型） | 用途 | 时长/帧率 | 备注 |
| --- | --- | --- | --- |
| `Wan2.2 图生视频 (LoRA·4步).json` | 首帧 + 动作提示 | 5 秒 / 32fps | lightx2v 4 步 LoRA，可按需调步数 |
| `Wan2.2 首尾帧 (LoRA·4步).json` | 首帧 + 尾帧 | 3 秒 / 32fps | 首尾锁定，中间补间 |
| `Wan2.2 声驱口型 (S2V·LoRA·5秒).json` | 图 + 音频 | 5 秒 / 32fps | 口型由音频驱动 |
| `LTX 音画同出 (首帧／首尾帧／多帧锁定·4~8秒).json` | 1~2 图 + 提示词 | 4/5/6/8 秒 / 24fps | 音画同出；首帧/首尾帧 |
| `LTX 多图参考表（场景+人物 · MSR v2 ／ Ingredients IC-LoRA）.json` | 场景图 + 人物全身图 | 4/5/6/8 秒 / 24fps | MSR v2 多主体参考（官方示例） |
| `LTX 音驱口型 (外部配音·5秒).json` | 图 + 音频 | 5 秒 / 24fps | 音频驱动口型 |
| `LTX 动作迁移（姿态+参考表 · IC-LoRA · 5秒）.json` | 2 图 + 1 视频 | 5 秒 / 24fps | 姿态/动作迁移 |
| `LTX 音频生成 (T2A·人声+环境声·3~30秒).json` | 提示词 | 3~30 秒 / 24fps | 人声 + 环境声，输出 FLAC 48kHz |

## Toonflow 模型与工作流一一对应

| Toonflow 模型 | ComfyUI UI 工作流 |
| --- | --- |
| FLUX 文生图 (720p/1080p·步数可调) | `FLUX 文生图 (720p／1080p·步数可调).json` |
| QWEN 文生图 (中文·约 1MP·步数可调) | `QWEN 文生图 (中文·约 1MP·步数可调).json` |
| QWEN 图像编辑 (1~3 张参考) | `QWEN 图像编辑 (1~3 张参考).json` |
| FLUX Kontext 编辑 (1~4 张参考·改构图) | `FLUX Kontext 编辑 (1~4 张参考·改构图).json` |
| FLUX 局部编辑 (笔刷蒙版·只改涂抹区) | `FLUX 局部编辑 (笔刷蒙版·只改涂抹区).json` |
| FLUX.2 人物替换 (Klein 4B·蒙版锁定) | `FLUX.2 人物替换 (Klein 4B·蒙版锁定).json` |
| FLUX 扩图 (Fill·定向扩边) | `FLUX 扩图 (Fill·定向扩边).json` |
| FLUX 人物多视角 (标准三视图/自定义单图) | `FLUX 人物多视角 (标准三视图／自定义单图).json` |
| Wan2.2 图生视频 (LoRA·4步) | `Wan2.2 图生视频 (LoRA·4步).json` |
| Wan2.2 首尾帧 (LoRA·4步) | `Wan2.2 首尾帧 (LoRA·4步).json` |
| Wan2.2 声驱口型 (S2V·LoRA·5秒) | `Wan2.2 声驱口型 (S2V·LoRA·5秒).json` |
| LTX 音画同出 (首帧/首尾帧/多帧锁定·4~8秒) | `LTX 音画同出 (首帧／首尾帧／多帧锁定·4~8秒).json` |
| LTX 多图参考表（场景+人物 · MSR v2 / Ingredients IC-LoRA） | `LTX 多图参考表（场景+人物 · MSR v2 ／ Ingredients IC-LoRA）.json` |
| LTX 音驱口型 (外部配音·5秒) | `LTX 音驱口型 (外部配音·5秒).json` |
| LTX 动作迁移（姿态+参考表 · IC-LoRA · 5秒） | `LTX 动作迁移（姿态+参考表 · IC-LoRA · 5秒）.json` |
| LTX 音频生成 (T2A·人声+环境声·3~30秒) | `LTX 音频生成 (T2A·人声+环境声·3~30秒).json` |

> 本地 ComfyUI 中不对应 Toonflow 模型的旧工作流已加 `-归档` 后缀并移出仓库：FLUX 图生图基线、FLUX 人物区域重绘、LTX IC-LoRA 参考视频驱动旧版、LTX 多帧参考旧实验版、Wan I2V 基线、Wan VACE 角色参考、Wan 文本生视频极速版/精调版。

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
