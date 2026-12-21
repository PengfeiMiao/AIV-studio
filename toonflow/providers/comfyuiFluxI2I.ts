/**
 * Toonflow 媒体供应商适配器：ComfyUI 图生图（FLUX.1 img2img）
 *
 * 工作流依据 D:\AI\flux-i2i-api.json（ComfyUI 0.45.0 实测）：
 *   LoadImage → VAEEncode → KSampler(denoise 控制改动幅度)
 *   提示词经 PromptTranslatorZH 自动翻译
 *
 * 核心参数 denoise：
 *   0.30~0.45  轻微改动（保持构图，改光影/色调/天气）
 *   0.55~0.70  中等改动（换背景、换服装）
 *   0.75~0.85  大幅改动（改姿态、改构图）
 *
 * 人物区域重绘：
 *   SAM3 按 maskPrompt 分割人物 → GrowMaskWithBlur → SetLatentNoiseMask
 *   → Flux 只重绘 mask 内 → ImageCompositeMasked 用原图合成 mask 外
 *   背景像素严格保留，只有 mask 内和边缘羽化区会变。
 *
 * 角色三视图（fluxTurnaround）：
 *   FLUX.1 Kontext dev 两次编辑（正面→侧面、正面→背面）→ 三栏拼接成 16:9。
 *   输入先统一缩放到 9:16（pad_edge 补边，不裁人）；开关 normalizefront 打开时
 *   先用 Kontext 把任意角度输入重绘成正面全身，再转侧面/背面。
 */

type Rule = { field: string; value: unknown; [key: string]: unknown };

type MediaInput =
  | { type: "url"; url: string; mimeType?: string; name?: string }
  | { type: "base64"; data: string; mimeType: string; name?: string }
  | { type: "binary"; data: Uint8Array; mimeType: string; name?: string };

type MediaAsset = MediaInput & { mediaType: "image" | "video" | "audio" };

type ImageRequest = {
  model: string;
  prompt: string;
  images?: MediaInput[];
  mask?: MediaInput;
  n?: number;
  ratio?: string;
  size?: string;
  quality?: string;
  outputFormat?: string;
  other?: Record<string, unknown>;
};

type Context = {
  config: {
    baseUrl?: string;
    denoise?: number;
    steps?: number;
    guidance?: number;
    maskPrompt?: string;
    maskThreshold?: number;
    maskExpand?: number;
    maskBlur?: number;
    inpaintDenoise?: number;
    sam3Model?: string;
    kontextModel?: string;
    kontextSteps?: number;
    kontextGuidance?: number;
    turnaroundNormalizeGuidance?: number;
    fillModel?: string;
    fillSteps?: number;
    fillGuidance?: number;
    flux2Model?: string;
    flux2TextEncoder?: string;
    flux2Vae?: string;
    flux2Steps?: number;
  };
  signal?: AbortSignal;
  tool: {
    fetch: typeof globalThis.fetch;
    errorMessage(value: unknown): string;
  };
};

export default {
  id: "comfyuiFluxI2I",
  label: "ComfyUI 图生图 (QWEN+FLUX)",
  version: "2.7.6",
  readme: `# ComfyUI 图生图（QWEN + FLUX）

连接本机或局域网 ComfyUI 0.45+。QWEN 是默认编辑器；FLUX 只保留「改镜头」「局部重绘」「人物多视角」三件它更擅长的事。

## 通用规则

- **中文提示词**：QWEN 原生支持中文；Kontext / Fill 系列走 PromptTranslatorZH 节点自动翻译——**先调 MyMemory 在线接口，失败或额度耗尽再回退本地 NLLB 模型**，中英混排（英文描述 + 中文台词）原样跳过。
- **中英混排不翻译**：英文描述里夹中文台词（例如 she said, "你好?"）会原样保留。
- **默认低档位**：调用时先用最低够用的档位——QWEN 默认「快速 4 步 / 智能约 1MP」，不要主动升到质量 20 步、1536 长边或更高档；只有多条指令叠加、用户明确要求精修或高清时才升档。
- **负面提示词可选**：默认保持为空；只有确实需要排除某类内容时才填。QWEN 快速档填写负面时会自动把 CFG 提到 2.0，质量档按 2.5；不填不影响默认速度。Kontext / Fill 等其他模型仍按各自规则处理。
- **怎么选**：
  - 改动作（转头、抬手、抬头）、改表情、换服装、换道具、加人、换场景 → **QWEN**
  - 换机位、推近拉远、换景别、特写 → **Kontext**
  - 画面外没有内容（补被切掉的头顶、加宽画幅） → **扩图**
  - 把某个人换成参考图里的人（多人画面指定第几个） → **FLUX.2 人物替换**
  - 背景必须逐像素不变（合成、商品图、UI） → **局部编辑**
  - 一次出标准三视图或指定单角度（左/右侧、背面、45°俯仰） → **人物多视角**
- **局部重绘按钮**：图片节点的「局部重绘」会用你涂抹的区域生成蒙版。**只要请求带蒙版，一律按局部编辑执行**，与当前选中的模型无关。
- **为什么这样分工**：Kontext 是"图像到图像"的编辑模型，对构图/机位敏感、对人物动作迟钝；QWEN 靠 Qwen2.5-VL 解析语言，懂"谁在做什么"，但**不懂镜头语言**——你说"推近"，它理解成"画面里该有个更近的人"，实测基本不动。两者互补，不能互相替代。

## 模型

### 1. QWEN 图像编辑（1~3 张参考 · 默认）

- 用途：**按指令精确改一处，其余尽量不动**——改表情、改局部动作（抬头、转头、抬手）、换道具、换服装、加人、换场景。
- 底层模型：Qwen-Image-Edit（2025-11 版，文件名里的 2511 就是发布日期）。
- 输入：**第 1 张是底图**，第 2/3 张是素材（人物、服装、道具、场景、姿势骨架）。最多 3 张。
- 「速度档」：
  - 快速 4 步（约 20 秒）：挂 Lightning LoRA、cfg 1.0。适合单条指令。
  - 质量 20 步（约 100 秒）：原生权重、cfg 2.5。多条指令叠加或用户明确要求精修时才用这一档，4 步容易只执行最显眼的一条。
- 「负面提示词」：可选，默认空；填写后进入负分支，快速档会自动把 CFG 提到 2.0，质量档用 2.5。只写确实要排除的内容，不要写正向描述。
- 「输出比例」：跟随输入图（默认）/ 16:9 / 9:16 / 1:1 / 4:3 / 3:4。**可以不同于输入图**，和 Kontext 编辑一样按「比例 + 尺寸」单独算目标画布；改了比例，多出来的那块画布由模型补画。
- 「输出尺寸（长边）」：智能约 1MP（默认，推荐）/ 1024 / 1280 / 1536。选「智能」时面积固定约 1MP，按输出比例分配宽高；1280 / 1536 只在用户明确要求大图时使用。
- 实测能力：
  - 转头看向画面另一侧的人物：可以（4 步即可）
  - 加人 + 同时改视线：可以，但必须 20 步
  - 换手中道具、换外衣颜色：可以
  - 用第 2 张的服装替换：可以（会连参考图里的人一起搬进来，属正常）
- 局限：
  - **没有蒙版**：不能保证蒙版外像素不变，背景是重画而非复制。
  - **位置只能描述**，做不到像素级落位。
  - 4 步档会顺手简化头发、丢掉手里的小物件。
  - 参考超过 3 张时身份会互相污染。

### 2. FLUX Kontext 编辑（仅镜头调整·1~4 张参考）

- **只用它改镜头**：推近、拉远、换机位、换景别、全景改特写。实测"改成半身特写，只拍到腰部以上"能正确执行。
- **不要用它改动作**：它会严格保留底图人物的姿态，写"转头""抬手"基本无效——改动作请用 QWEN。
- 「指令强度」：默认 2.5，1~6。改镜头时 3.0 左右更听指令。
- 「输出比例」：跟随输入图 / 16:9 / 9:16 / 1:1 / 4:3 / 3:4，**可以和输入不同**。
- 「输出尺寸（长边）」：智能约 1MP（默认，Kontext 推荐）/ 1024 / 1344 / 1536；不要主动选 1344 或 1536。
- 接 2~4 张可以引用素材（人物/服装/道具/场景），但改动作仍不如 QWEN 稳。
- 耗时 27~35 秒，峰值显存约 15.6GB。

### 3. FLUX 局部编辑（笔刷蒙版）

- 用途：只改画面里的某一块，涂到哪里改哪里。
- 用法：图片节点点「局部重绘」→ 涂抹要改的区域 → 输入修改要求 → 确认。
- 「重绘强度」：默认 1.0，涂抹区内完全重画；只想微调（改颜色、加纹理）降到 0.6~0.8。
- 「蒙版外扩」默认 8px、「边缘羽化」默认 6px；物体边缘生硬时把羽化调到 10~16。
- 原理：Kontext 以原图作参考，采样只在蒙版内进行，解码后再用同一蒙版合成，**蒙版外像素与输入图逐像素一致**。
- **局限**：只能改涂抹区内部，换动作、转身做不到。

### 4. FLUX 扩图（Fill · 定向扩边）

- 用途：**画面外本来没有内容时，把画幅补出去**——补被切掉的头顶、给人物左右留空间、加宽场景。
- 底层：FLUX.1 Fill dev（专门的填充模型），只画新增区域，原图区域由 ImagePadForOutpaint 保留。
- 「扩边方向」：上 / 下 / 左 / 右 / 左上 / 左下 / 右上 / 右下 / 四边。想补头顶选「上」，想给左侧留白选「左」。
- 「扩边比例」：0.2~0.6，相对原图对应边长。默认 0.4（768 高的图向上扩约 304px）。实际补边量会取 **8 的倍数**——接缝必须落在 latent 格边界上，否则那一格会被半重绘，接缝处出现上百级的亮环/暗环（307 → 304 就是修这个）。
- **定向裁剪（默认开）**：扩哪一边，就从对边裁掉同样的比例，画幅比例不变——向上扩 40%，下边同时裁掉 40%，输出的宽高和原图一样。想真的把画幅变高就把它关掉，输出 = 原图 + 扩边（如果边缘暗边被自动裁掉，会少那几行）。「四边同时」不做裁剪。
- **边缘暗点清理**：补边前先扫描要扩的那条边，某像素比它往图内 6px 处暗一半以上就判为暗点，用内侧像素覆盖。不清理的话，Fill 会顺着黑边画出一条暗带，接缝非常明显。整体偏暗的画面（夜景、黑幕）不会被误改。
- **扩边前裁暗边（自动，最多 48px）**：源图边缘常自带一条暗线或一段暗角（导图、裁切、压缩都会留下）。**在补边之前**逐条扫描要扩的边：出现一层明显台阶、或边缘比内侧暗 5% 以上且 32px 内能恢复，就把这段裁掉。先裁再扩，模型看到的就是最终画幅，事后不用再动原图像素——这一点很关键，事后裁会把穿过接缝的轮廓（人物肩膀）整体错位。裁掉多少，定向裁剪就从对边少裁多少，最终尺寸和比例都不变。
- **手动暗边宽度**：自动检测只认 32px 内能恢复的窄暗带；如果边缘是几十像素的平滑暗角（亮度从几十慢慢升到内侧），可能判不出来。这时把「暗边宽度」设为 8 / 16 / 24px，补边前会从每条要扩的边固定裁掉相应像素再补边；0 = 自动检测。手动值优先，选中后不再跑自动裁边。
- **接缝找平**：出图后逐列比较接缝两侧（跳过头 32px）的亮度差，沿接缝方向做 101px 平滑，再乘以随距离衰减的权重补到扩出的区域——接缝处对齐，越往画面外补偿越小。衰减到另一头归零，不会把整块拉偏。
- **只对平坦区域柔化**：最后在接缝两侧做一次小半径柔化，摊掉残留的 1~2 级台阶。判断「平坦」用的是先模糊后求梯度——1px 的台阶会被忽略，人物轮廓这类真实边缘梯度大，权重接近 0，所以不会把轮廓糊掉。
- **输出像素超过 2MP 时会先把原图等比缩小**，再按同比例扩边，避免显存和耗时暴涨。
- 提示词只描述**新区域里有什么**，中文可以直接写（自动翻译），模板四要素：
  - 方向：Extend this photo upward.
  - 场景延续：Continue the stone steps and the overcast sky.
  - 光线一致：Same lighting and palette.
  - 人物位置：At the left the man's torso continues into shoulders, neck and head with a small black cap.
- **提示词能控制什么**：天空状态、树线、远山、水面、材质、光线、人物的位置和朝向。
- **不要写**：具体建筑名词（「亭子屋檐」「牌坊」会画出横跨画面的怪结构）、「台阶继续向上延伸」这类空间动词（会在天空里画悬浮结构）。
- 局限：
  - **没有参考图输入**，人物身份靠提示词描述，可能画成另一个人；要保证是同一个角色，扩图后用 **QWEN 编辑**接第 2 张参考图。
  - 扩边比例超过 0.6 后，新区域会变成大片空天空/空水面，细节开始漂移。
- 耗时：1.4MP 约 23~28 秒，2MP 约 30~33 秒（fp8 模型，单侧扩 0.4 实测）。

### 5. FLUX.2 人物替换（Klein 4B · 蒙版锁定）

- 用途：**把画面里指定的人换成参考图里的人**，保留姿势、位置、背景和其他人。
- 底层：FLUX.2 Klein 4B（蒸馏模型），多图参考编辑，采样 **6 步**。
- 输入：**第 1 张底图 + 第 2 张人物参考图**，必须正好 2 张。
- 「替换第几张脸」：按从左到右的顺序选，1 = 最左边。多人画面必须选对，否则会改错人。
- 「蒙版外扩」：默认 12px，只换五官（帽子、发型保留底图的）；**要连帽子/发型一起换就把外扩加到 55~90**，蒙版会覆盖整颗头。
- **提示词必须描述目标人物的特征**（帽子、胡子、脸型、服装），否则模型不会真正应用参考图——实测只写 "replace the person" 会原样输出。
- **支持中文提示词**：中文会先经 PromptTranslatorZH 自动翻成英文再送模型，纯英文原样通过。
- **步数别降到 4**：蒙版内采样时 4 步有一部分种子会出「脸被涂抹」的结果，6 步起稳定。
- 推荐模板：
  - 换整个人：Replace the man standing on the left in the first image with the man from the second image. Give him the black cap, the thick moustache, the weathered face and the dark blue robe from the second image. Keep the pose, position, lighting, background and the crouching woman unchanged.
  - 只换头：Replace the head of the standing man on the left with the head of the man in the second image. He wears the black cloth cap with the bent tail, has a thin moustache and looks to the right in profile. Keep his body, robe, pose, position, background and the crouching woman unchanged.（配外扩 60 左右）
- 实现：YOLO 人脸框 + SAM 分割出目标脸部蒙版 → SetLatentNoiseMask **采样只在蒙版内进行** → 解码后再用同一蒙版合成，蒙版外逐像素不变。
- 耗时：约 **11 秒**，峰值显存约 14GB。
- 局限：
  - 参考图正脸 > 3/4 脸 > 纯侧脸，侧脸身份还原会下降。
  - 人物太小时（脸小于 60px）先裁切放大再替换。

### 6. FLUX 人物多视角（标准三视图 / 自定义单图）

- 用途：一次生成标准三视图，或只生成 1 张指定角度的全身单图。
- 输入：统一缩放到 9:16（边缘补边、不裁人），**不需要写提示词**（但接口要求非空，随便填一个字即可）。
- **视图模式**：
  - **标准三视图**：正面 + 左侧面 + 背面，俯仰 0°，输出 1920×1080，兼容原三视图。
  - **自定义单图**：从「环绕视角」选一个角度，只生成这一张，输出单栏 608×1080。
- **环绕视角**：正面 / 左侧面 / 右侧面 / 背面，均为水平 0°视角。仅「自定义单图」模式生效。
- 左右侧面分开描述：左侧面 = 人物面向画面左边缘、鼻子指画面左。**右侧面**采用镜像输入：先把正面水平翻转，按“左向侧面”生成，再把结果水平翻回；双重翻转既得到右侧面，也还原服装/发饰的左右方向，避免模型被原图光向或人物偏侧带偏。
- 俯仰 45° 已移除：Kontext 对纯透视变化的稳定性不足，实测效果不好。
- 「先重绘正面全身」：默认关闭，直接把输入当正面用；打开后先用 Kontext 修正，代价是服装可能被重绘。
- 说明：QWEN 也能做单角度，但标准三视图成组仍用 FLUX 版本更省事。
`,
  rules: [
    {
      type: "input",
      field: "baseUrl",
      title: "ComfyUI 地址",
      value: "http://127.0.0.1:8188",
      validate: [{ required: true, message: "请填写 ComfyUI 服务地址" }],
    },
  ] as const,
  models: [
    {
      "id": "qwenEdit",
      "label": "QWEN 图像编辑 (1~3 张参考)",
      "type": "image",
      "rules": [
        {
          "type": "select",
          "field": "speed",
          "title": "速度档（多条指令叠加时用质量档）",
          "value": "fast",
          "options": [
            {
              "label": "快速 4 步（约 20 秒）",
              "value": "fast"
            },
            {
              "label": "质量 20 步（约 100 秒）",
              "value": "quality"
            }
          ]
        },
        {
          "type": "select",
          "field": "outputRatio",
          "title": "输出比例（可不同于输入）",
          "value": "source",
          "options": [
            {
              "label": "跟随输入图",
              "value": "source"
            },
            {
              "label": "16:9 横屏",
              "value": "16:9"
            },
            {
              "label": "9:16 竖屏",
              "value": "9:16"
            },
            {
              "label": "1:1 方形",
              "value": "1:1"
            },
            {
              "label": "4:3",
              "value": "4:3"
            },
            {
              "label": "3:4",
              "value": "3:4"
            }
          ]
        },
        {
          "type": "select",
          "field": "outputSize",
          "title": "输出尺寸（长边）",
          "value": "auto",
          "options": [
            {
              "label": "智能约 1MP（推荐）",
              "value": "auto"
            },
            {
              "label": "1024",
              "value": "1024"
            },
            {
              "label": "1280",
              "value": "1280"
            },
            {
              "label": "1536",
              "value": "1536"
            }
          ]
        },
        {
          "type": "input",
          "field": "negativePrompt",
          "title": "负面提示词（可选；快速档填写时会自动提高 CFG）",
          "value": "",
          "props": {
            "type": "textarea",
            "rows": 2
          }
        }
      ],
      "mode": [
        "singleImage",
        "multiReference"
      ]
    },
    {
      "id": "fluxKontextEdit",
      "label": "FLUX Kontext 编辑 (1~4 张参考·改构图)",
      "type": "image",
      "rules": [
        {
          "type": "slider",
          "field": "guidance",
          "title": "指令强度",
          "value": 2.5,
          "props": {
            "min": 1,
            "max": 6,
            "step": 0.1
          }
        },
        {
          "type": "select",
          "field": "referenceMethod",
          "title": "参考图组合方式（多张时生效）",
          "value": "offset",
          "options": [
            {
              "label": "并排铺开（offset·多主体推荐）",
              "value": "offset"
            },
            {
              "label": "按索引分开（index·省显存）",
              "value": "index"
            }
          ]
        },
        {
          "type": "select",
          "field": "outputRatio",
          "title": "输出比例（可不同于输入）",
          "value": "source",
          "options": [
            {
              "label": "跟随输入图",
              "value": "source"
            },
            {
              "label": "16:9 横屏",
              "value": "16:9"
            },
            {
              "label": "9:16 竖屏",
              "value": "9:16"
            },
            {
              "label": "1:1 方形",
              "value": "1:1"
            },
            {
              "label": "4:3",
              "value": "4:3"
            },
            {
              "label": "3:4",
              "value": "3:4"
            }
          ]
        },
        {
          "type": "select",
          "field": "outputSize",
          "title": "输出尺寸（长边）",
          "value": "kontext",
          "options": [
            {
              "label": "智能约 1MP（Kontext 推荐）",
              "value": "kontext"
            },
            {
              "label": "1024",
              "value": "1024"
            },
            {
              "label": "1344",
              "value": "1344"
            },
            {
              "label": "1536",
              "value": "1536"
            }
          ]
        }
      ],
      "mode": [
        "singleImage",
        "multiReference"
      ]
    },
    {
      "id": "fluxLocalEdit",
      "label": "FLUX 局部编辑 (笔刷蒙版·只改涂抹区)",
      "type": "image",
      "rules": [
        {
          "type": "slider",
          "field": "denoise",
          "title": "重绘强度（1.0 完全重画涂抹区）",
          "value": 1,
          "props": {
            "min": 0.5,
            "max": 1,
            "step": 0.05
          }
        },
        {
          "type": "slider",
          "field": "expand",
          "title": "蒙版外扩（像素）",
          "value": 8,
          "props": {
            "min": 0,
            "max": 64,
            "step": 1
          }
        },
        {
          "type": "slider",
          "field": "blur",
          "title": "边缘羽化（像素）",
          "value": 6,
          "props": {
            "min": 0,
            "max": 32,
            "step": 0.5
          }
        }
      ],
      "mode": [
        "singleImage"
      ]
    },
    {
      "id": "flux2Swap",
      "label": "FLUX.2 人物替换 (Klein 4B·蒙版锁定)",
      "type": "image",
      "rules": [
        {
          "type": "select",
          "field": "faceIndex",
          "title": "替换第几张脸（从左到右）",
          "value": "1",
          "options": [
            {
              "label": "第 1 张（最左）",
              "value": "1"
            },
            {
              "label": "第 2 张",
              "value": "2"
            },
            {
              "label": "第 3 张",
              "value": "3"
            },
            {
              "label": "第 4 张",
              "value": "4"
            }
          ]
        },
        {
          "type": "slider",
          "field": "maskExpand",
          "title": "蒙版外扩（12=只换脸，55~90=换整颗头含帽子）",
          "value": 12,
          "props": {
            "min": 0,
            "max": 128,
            "step": 1
          }
        }
      ],
      "mode": [
        "multiReference",
        [
          "imageReference:2"
        ]
      ]
    },
    {
      "id": "fluxOutpaint",
      "label": "FLUX 扩图 (Fill·定向扩边)",
      "type": "image",
      "rules": [
        {
          "type": "select",
          "field": "direction",
          "title": "扩边方向",
          "value": "top",
          "options": [
            {
              "label": "向上（补头顶/天空）",
              "value": "top"
            },
            {
              "label": "向下（补脚/地面）",
              "value": "bottom"
            },
            {
              "label": "向左（左侧留白）",
              "value": "left"
            },
            {
              "label": "向右（右侧留白）",
              "value": "right"
            },
            {
              "label": "左上",
              "value": "topLeft"
            },
            {
              "label": "左下",
              "value": "bottomLeft"
            },
            {
              "label": "右上",
              "value": "topRight"
            },
            {
              "label": "右下",
              "value": "bottomRight"
            },
            {
              "label": "四边同时",
              "value": "all"
            }
          ]
        },
        {
          "type": "slider",
          "field": "ratio",
          "title": "扩边比例（相对原图边长）",
          "value": 0.4,
          "props": {
            "min": 0.2,
            "max": 0.6,
            "step": 0.05
          }
        },
        {
          "type": "switch",
          "field": "keepRatio",
          "title": "定向裁剪（对边裁掉同样比例，保持画幅比例）",
          "value": true
        },
        {
          "type": "slider",
          "field": "seamTrim",
          "title": "接缝最大裁边（自动检测实际要裁几行，0 = 关闭）",
          "value": 48,
          "props": {
            "min": 0,
            "max": 64,
            "step": 1
          }
        },
        {
          "type": "select",
          "field": "darkEdge",
          "title": "暗边宽度（扩边前固定裁掉；0 = 自动检测）",
          "value": 0,
          "options": [
            {
              "label": "自动检测",
              "value": 0
            },
            {
              "label": "8px",
              "value": 8
            },
            {
              "label": "16px",
              "value": 16
            },
            {
              "label": "24px",
              "value": 24
            }
          ]
        }
      ],
      "mode": [
        "singleImage"
      ]
    },
    {
      "id": "fluxTurnaround",
      "label": "FLUX 人物多视角 (标准三视图/自定义单图)",
      "type": "image",
      "rules": [
        {
          "type": "switch",
          "field": "normalizeFront",
          "title": "先重绘正面全身（输入非正面/非竖图时打开）",
          "value": false
        },
        {
          "type": "select",
          "field": "viewMode",
          "title": "视图模式（兼容原三视图）",
          "value": "standard",
          "options": [
            { "label": "标准三视图（正面/左侧面/背面）", "value": "standard" },
            { "label": "自定义单图", "value": "customSingle" }
          ]
        },
        {
          "type": "select",
          "field": "orbitView",
          "title": "环绕视角（仅自定义单图模式生效）",
          "value": "front",
          "options": [
            { "label": "正面", "value": "front" },
            { "label": "左侧面", "value": "left" },
            { "label": "右侧面", "value": "right" },
            { "label": "背面", "value": "back" }
          ]
        }
      ],
      "mode": [
        "singleImage"
      ]
    }
  ],
  async generateImage(this: Context, request: ImageRequest): Promise<MediaAsset[]> {
    this.signal?.throwIfAborted();

    const baseUrl = (this.config.baseUrl || "").trim().replace(/\/+$/, "");
    if (!baseUrl) throw new Error("请填写 ComfyUI 地址");
    if (!URL.canParse(baseUrl)) throw new Error("ComfyUI 地址格式无效");

    const isTurnaround = request.model === "fluxTurnaround";
    const isKontextEdit = request.model === "fluxKontextEdit";
    const isLocalEdit = request.model === "fluxLocalEdit";
    const isQwenEdit = request.model === "qwenEdit";
    const isOutpaint = request.model === "fluxOutpaint";
    const isFlux2Swap = request.model === "flux2Swap";
    // 三视图的提示词由内置模板生成，允许留空
    if (!isTurnaround && !isQwenEdit && !request.prompt?.trim()) throw new Error("提示词不能为空");

    if (!isTurnaround && !isKontextEdit && !isLocalEdit && !isQwenEdit && !isOutpaint && !isFlux2Swap) {
      throw new Error("未知模型：" + request.model);
    }
    if (!request.images?.length) throw new Error("图生图必须提供一张参考图");
    // QWEN：第 1 张是底图，后面 1~2 张是参考（人物/服装/道具/场景/姿势）
    if (isQwenEdit && !request.mask && request.images.length > 3) {
      throw new Error("QWEN 编辑最多接收 3 张图（1 张底图 + 2 张参考）");
    }
    if (isTurnaround && request.images.length > 1 && !request.mask) throw new Error("该模型只接收 1 张输入图");
    if (isOutpaint && request.images.length > 1) throw new Error("扩图只接收 1 张输入图（要改人物请在扩图后用 QWEN 编辑）");
    if (isFlux2Swap && !request.mask) {
      if (request.images.length !== 2) throw new Error("人物替换需要 2 张图：第 1 张底图，第 2 张人物参考图");
    }
    // Kontext：第 1 张是底图，后续 1~3 张是任意参考（人物/服装/道具/场景）
    // 局部重绘时请求里还会带原图 + 标注图，这里的上限只在没有蒙版时生效
    if (isKontextEdit && !request.mask && request.images.length > 4) {
      throw new Error("Kontext 编辑最多接收 4 张图（1 张底图 + 3 张参考）");
    }

    const signal = AbortSignal.any([AbortSignal.timeout(10 * 60_000), ...(this.signal ? [this.signal] : [])]);

    // 上传参考图；target 为 null 时严格保持原图尺寸
    const image = await uploadImage(this, baseUrl, request.images[0], signal);
    const imageName = image.name;

    // 局部编辑：只要请求带笔刷蒙版就走这里，和当前选中的模型无关。
    // 宿主的「局部重绘」会隐藏模型下拉，父节点可能是任意模型，这里统一接管。
    if (request.mask) {
      const mask = await uploadImage(this, baseUrl, request.mask, signal);
      const workflow = buildLocalEditWorkflow({
        imageName,
        maskName: mask.name,
        prompt: hostedInpaintPrompt(request.prompt),
        kontextModel: (this.config.kontextModel || "flux1-dev-kontext_fp8_scaled.safetensors").trim(),
        steps: clampInt(this.config.kontextSteps, 20, 4, 50),
        guidance: clampFloat(this.config.kontextGuidance, 2.5, 1, 10),
        denoise: clampFloat(request.other?.denoise, 1, 0.5, 1),
        expand: clampInt(request.other?.expand, 8, 0, 64),
        blur: clampFloat(request.other?.blur, 6, 0, 32),
        inputWidth: image.width,
        inputHeight: image.height,
      });
      return fetchImage(this, baseUrl, workflow, "30", signal);
    }

    // QWEN 图像编辑：指令式编辑，第 1 张底图，后面 1~2 张任意参考
    if (isQwenEdit) {
      const imageNames = [imageName];
      for (const input of request.images.slice(1)) {
        imageNames.push((await uploadImage(this, baseUrl, input, signal)).name);
      }
      // 快速档 = Lightning 4 步 + cfg 1；质量档 = 原生 20 步 + cfg 2.5。
      // 负面提示词是可选参数：快速档填写负面时把 CFG 提到 2.0，否则 cfg=1 时负面分支不参与采样。
      const negativePrompt = typeof request.other?.negativePrompt === "string"
        ? request.other.negativePrompt.trim()
        : "";
      const fast = request.other?.speed !== "quality";
      const target = qwenTargetSize(
        image,
        typeof request.other?.outputRatio === "string" ? request.other.outputRatio : undefined,
        typeof request.other?.outputSize === "string" ? request.other.outputSize : undefined,
      );
      const workflow = buildQwenEditWorkflow({
        imageNames,
        prompt: request.prompt.trim(),
        negativePrompt,
        steps: fast ? 4 : 20,
        cfg: fast ? (negativePrompt ? 2.0 : 1) : 2.5,
        width: target.width,
        height: target.height,
      });
      return fetchImage(this, baseUrl, workflow, "13", signal);
    }

    // FLUX.2 人物替换：SAM 蒙版锁定目标脸，只在蒙版内重绘
    if (isFlux2Swap) {
      const refName = (await uploadImage(this, baseUrl, request.images[1], signal)).name;
      const workflow = buildFlux2SwapWorkflow({
        imageName,
        refName,
        prompt: request.prompt.trim(),
        faceIndex: clampInt(Number(request.other?.faceIndex), 1, 1, 4),
        maskExpand: clampInt(request.other?.maskExpand, 12, 0, 128),
        model: (this.config.flux2Model || "flux-2-klein-4b.safetensors").trim(),
        textEncoder: (this.config.flux2TextEncoder || "qwen_3_4b_fp4_flux2.safetensors").trim(),
        vae: (this.config.flux2Vae || "flux2-vae.safetensors").trim(),
        steps: clampInt(this.config.flux2Steps, 6, 2, 12),
      });
      return fetchImage(this, baseUrl, workflow, "24", signal);
    }

    // 扩图：FLUX Fill 在指定方向补画新区域，原图区域由 ImagePadForOutpaint 保留
    if (isOutpaint) {
      const workflow = buildOutpaintWorkflow({
        imageName,
        prompt: request.prompt.trim(),
        direction: typeof request.other?.direction === "string" ? request.other.direction : "top",
        ratio: clampFloat(request.other?.ratio, 0.4, 0.2, 0.6),
        keepRatio: request.other?.keepRatio !== false,
        seamTrim: clampInt(request.other?.seamTrim, 48, 0, 64),
        darkEdge: [0, 8, 16, 24].includes(Number(request.other?.darkEdge)) ? Number(request.other?.darkEdge) : 0,
        width: image.width,
        height: image.height,
        fillModel: (this.config.fillModel || "flux1-fill-dev-fp8.safetensors").trim(),
        steps: clampInt(this.config.fillSteps, 20, 8, 40),
        guidance: clampFloat(this.config.fillGuidance, 30, 10, 60),
      });
      return fetchImage(this, baseUrl, workflow, "13", signal);
    }

    // 三视图走独立的 Kontext 工作流，不参与标准尺寸/denoise 逻辑
    if (isTurnaround) {
      const normalizeFront = request.other?.normalizeFront === true;
      const orbitRaw = String(request.other?.orbitView ?? "front");
      const orbit = ["front", "left", "right", "back"].includes(orbitRaw) ? orbitRaw : "front";
      const singleMode = request.other?.viewMode === "customSingle" || request.other?.viewMode === "custom";
      const views = singleMode ? [orbit] : ["front", "left", "back"];
      const workflow = buildTurnaroundWorkflow({
        imageName,
        normalizeFront,
        views,
        kontextModel: (this.config.kontextModel || "flux1-dev-kontext_fp8_scaled.safetensors").trim(),
        steps: clampInt(this.config.kontextSteps, 20, 4, 50),
        guidance: clampFloat(this.config.kontextGuidance, 2.5, 1, 10),
        normalizeGuidance: clampFloat(this.config.turnaroundNormalizeGuidance, 2.5, 1, 10),
      });
      return fetchImage(this, baseUrl, workflow, "65", signal);
    }

    // Kontext 编辑：1 张时等于重构镜头；2~4 张时按提示词引用后续参考图里的素材
    if (isKontextEdit) {
      const refNames: string[] = [];
      for (const input of request.images.slice(1)) {
        refNames.push((await uploadImage(this, baseUrl, input, signal)).name);
      }
      const workflow = buildKontextEditWorkflow({
        imageName,
        refNames,
        prompt: request.prompt.trim(),
        kontextModel: (this.config.kontextModel || "flux1-dev-kontext_fp8_scaled.safetensors").trim(),
        steps: clampInt(this.config.kontextSteps, 20, 4, 50),
        guidance: clampFloat(request.other?.guidance, clampFloat(this.config.kontextGuidance, 2.5, 1, 10), 1, 10),
        referenceMethod: request.other?.referenceMethod === "index" ? "index" : "offset",
        inputWidth: image.width,
        inputHeight: image.height,
        ratio: typeof request.other?.outputRatio === "string" ? request.other.outputRatio : undefined,
        size: typeof request.other?.outputSize === "string" ? request.other.outputSize : undefined,
      });
      return fetchImage(this, baseUrl, workflow, "30", signal);
    }

    // 走到这里说明模型名合法但缺少对应分支
    throw new Error("未知模型：" + request.model);
  },
};

/** 提交工作流并取回第一张图片 */
async function fetchImage(
  ctx: Context,
  baseUrl: string,
  workflow: Record<string, any>,
  outputId: string,
  signal: AbortSignal,
): Promise<MediaAsset[]> {
  const clientId = "toonflow_" + Math.random().toString(36).slice(2, 10);
  const submitRes = await ctx.tool.fetch(`${baseUrl}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: workflow, client_id: clientId }),
    signal,
  });
  if (!submitRes.ok) {
    const txt = await submitRes.text().catch(() => "");
    throw new Error(`ComfyUI 提交失败，HTTP ${submitRes.status}${txt ? "：" + txt.slice(0, 300) : ""}`);
  }
  const submitData = (await submitRes.json()) as { prompt_id?: string; node_errors?: Record<string, unknown> };
  if (submitData?.node_errors && Object.keys(submitData.node_errors).length > 0) {
    throw new Error("工作流校验失败：" + JSON.stringify(submitData.node_errors).slice(0, 500));
  }
  const promptId = submitData?.prompt_id;
  if (!promptId) throw new Error("ComfyUI 未返回任务 ID");

  const entry = await waitForCompletion(ctx, baseUrl, promptId, signal);

  const outputs = (entry.outputs || {}) as Record<string, { images?: Array<Record<string, unknown>> }>;
  const images = outputs[outputId]?.images ?? Object.values(outputs).flatMap(o => o?.images ?? []);
  if (!images.length) throw new Error("ComfyUI 未返回图片");

  const assets: MediaAsset[] = [];
  for (const img of images.slice(0, 1)) {
    if (!img?.filename) continue;
    const q = new URLSearchParams({
      filename: String(img.filename),
      subfolder: String(img.subfolder ?? ""),
      type: String(img.type ?? "output"),
    });
    const res = await ctx.tool.fetch(`${baseUrl}/view?${q.toString()}`, { signal });
    if (!res.ok) throw new Error(`取回图片失败，HTTP ${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    const name = String(img.filename).toLowerCase();
    const mime = name.endsWith(".webp") ? "image/webp"
      : name.endsWith(".jpg") || name.endsWith(".jpeg") ? "image/jpeg"
      : "image/png";
    assets.push({ mediaType: "image", type: "binary", data: buf, mimeType: mime });
  }
  if (!assets.length) throw new Error("未能取回任何图片");

  signal.throwIfAborted();
  return assets;
}

/** 上传参考图到 ComfyUI（手工构造 multipart，沙箱无 FormData） */
async function uploadImage(
  ctx: Context,
  baseUrl: string,
  input: MediaInput,
  signal: AbortSignal,
): Promise<{ name: string; width: number; height: number }> {
  let bytes: Uint8Array;
  let mime: string;
  if (input.type === "binary") {
    bytes = input.data;
    mime = input.mimeType || "image/png";
  } else if (input.type === "base64") {
    const bin = atob(input.data);
    bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    mime = input.mimeType || "image/png";
  } else {
    throw new Error("仅支持 base64 或二进制素材上传，请先由宿主下载");
  }
  const size = readImageSize(bytes);

  const ext = mime.includes("jpeg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
  const filename = `i2i_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;

  const boundary = "----toonflow" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const [name, value] of [["overwrite", "false"], ["type", "input"]] as Array<[string, string]>) {
    parts.push(enc.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    ));
  }
  parts.push(enc.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${filename}"\r\n` +
    `Content-Type: ${mime}\r\n\r\n`,
  ));
  parts.push(bytes);
  parts.push(enc.encode(`\r\n--${boundary}--\r\n`));

  const total = parts.reduce((n, p) => n + p.length, 0);
  const body = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { body.set(p, off); off += p.length; }

  const res = await ctx.tool.fetch(`${baseUrl}/upload/image`, {
    method: "POST",
    headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
    body,
    signal,
  });
  if (!res.ok) throw new Error(`上传参考图失败，HTTP ${res.status}`);
  const data = (await res.json()) as { name?: string; subfolder?: string };
  if (!data?.name) throw new Error("上传参考图未返回文件名");
  return { name: data.subfolder ? `${data.subfolder}/${data.name}` : data.name, ...size };
}

/** 读取 PNG/JPEG/WebP 的宽高（JPEG 会按 EXIF 方向换算） */
function readImageSize(bytes: Uint8Array): { width: number; height: number } {
  const empty = { width: 0, height: 0 };
  if (bytes.length < 24) return empty;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }

  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    let orientation = 1;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      if (marker === 0xd9 || marker === 0xda) break;
      const length = (bytes[i + 2] << 8) | bytes[i + 3];
      if (marker === 0xe1 && length > 8) orientation = readJpegOrientation(bytes, i + 4) ?? orientation;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const width = (bytes[i + 7] << 8) | bytes[i + 8];
        const height = (bytes[i + 5] << 8) | bytes[i + 6];
        // ComfyUI 的 LoadImage 会按 EXIF 方向旋转，这里保持一致
        return orientation >= 5 ? { width: height, height: width } : { width, height };
      }
      i += 2 + length;
    }
    return empty;
  }

  // WebP
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === "VP8X") {
      return { width: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)), height: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) };
    }
    if (chunk === "VP8 ") {
      return { width: ((bytes[26] | (bytes[27] << 8)) & 0x3fff), height: ((bytes[28] | (bytes[29] << 8)) & 0x3fff) };
    }
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
  }
  return empty;
}

/** 读取 JPEG APP1 里的 EXIF Orientation；没有则返回 null */
function readJpegOrientation(bytes: Uint8Array, start: number): number | null {
  if (start + 14 > bytes.length) return null;
  if (bytes[start] !== 0x45 || bytes[start + 1] !== 0x78 || bytes[start + 2] !== 0x69
    || bytes[start + 3] !== 0x66 || bytes[start + 4] !== 0 || bytes[start + 5] !== 0) return null;
  const tiff = start + 6;
  const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  const big = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d;
  if (!little && !big) return null;
  const u16 = (offset: number) => little ? bytes[offset] | (bytes[offset + 1] << 8) : (bytes[offset] << 8) | bytes[offset + 1];
  const u32 = (offset: number) => little
    ? (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
    : ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
  if (u16(tiff + 2) !== 42) return null;
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > bytes.length) return null;
  const count = u16(ifd);
  for (let n = 0; n < count; n++) {
    const entry = ifd + 2 + n * 12;
    if (entry + 12 > bytes.length) return null;
    if (u16(entry) === 0x0112) return u16(entry + 8);
  }
  return null;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function clampFloat(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/** 三视图内置提示词 */
const turnaroundPrompts = {
  normalize:
    "Redraw this character as a full-body front view, standing straight and facing the camera, "
    + "arms relaxed, head to toe visible. Keep exactly the same face, hairstyle, hair color, "
    + "clothing design and clothing colors. Plain neutral studio background, photorealistic, no text.",
  side:
    "Rotate the character 90 degrees in place so they face the LEFT edge of the image; the nose points image-left. "
    + "Show the character's left side in full profile: the left ear, left shoulder and left arm face the camera, while the right side is hidden. "
    + "Keep the camera fixed in front and keep exactly the same face, hairstyle, clothing, body proportions and studio background. "
    + "Do not mirror the image, do not reverse the turn, do not change the lighting direction. Full body, photorealistic, no text.",
  right:
    "Rotate the character 90 degrees in place so they face the RIGHT edge of the image; the nose points image-right. "
    + "Show the character's right side in full profile: the right ear, right shoulder and right arm face the camera, while the left side is hidden. "
    + "Keep the camera fixed in front and keep exactly the same face, hairstyle, clothing, body proportions and studio background. "
    + "Do not mirror the image, do not reverse the turn, do not change the lighting direction. Full body, photorealistic, no text.",
  back:
    "Turn the character around to a full back view, facing away from the camera. Keep exactly the same "
    + "person, hairstyle, clothing, body proportions and background. Full body, photorealistic, no text.",
};

/** 自定义视图：基础朝向 + 俯仰角。键名同时用于模型参数和输出顺序。 */
const turnaroundViews: Record<string, { label: string; prompt: string }> = {
  front: {
    label: "正面",
    prompt: "Show the character in a full-body front view, facing the camera at eye level.",
  },
  left: {
    label: "左侧面",
    prompt: "Rotate the character to a full left side profile: the character faces the LEFT edge of the image, nose pointing image-left, left side facing the camera at eye level.",
  },
  right: {
    label: "右侧面",
    prompt: "Rotate the character to a full right side profile: the character faces the RIGHT edge of the image, nose pointing image-right, right side facing the camera at eye level.",
  },
  back: {
    label: "背面",
    prompt: "Show the character in a full back view, facing away from the camera at eye level.",
  },
  frontTop45: {
    label: "正面俯视45°",
    prompt: "Show the character in a full-body front view, with the camera at a 45-degree high angle looking down at the character.",
  },
  frontBottom45: {
    label: "正面仰视45°",
    prompt: "Show the character in a full-body front view, with the camera at a 45-degree low angle looking up at the character.",
  },
  leftTop45: {
    label: "左侧面俯视45°",
    prompt: "Show the character in a full left side profile view, with the camera at a 45-degree high angle looking down at the character.",
  },
  leftBottom45: {
    label: "左侧面仰视45°",
    prompt: "Show the character in a full left side profile view, with the camera at a 45-degree low angle looking up at the character.",
  },
  rightTop45: {
    label: "右侧面俯视45°",
    prompt: "Show the character in a full right side profile view, with the camera at a 45-degree high angle looking down at the character.",
  },
  rightBottom45: {
    label: "右侧面仰视45°",
    prompt: "Show the character in a full right side profile view, with the camera at a 45-degree low angle looking up at the character.",
  },
  backTop45: {
    label: "背面俯视45°",
    prompt: "Show the character in a full back view, with the camera at a 45-degree high angle looking down at the character.",
  },
  backBottom45: {
    label: "背面仰视45°",
    prompt: "Show the character in a full back view, with the camera at a 45-degree low angle looking up at the character.",
  },
};

const turnaroundViewSuffix =
  " Keep exactly the same face, hairstyle, hair color, clothing design, clothing colors, "
  + "body proportions and plain neutral studio background. Full body, photorealistic, no text.";

type OutpaintOptions = {
  imageName: string;
  prompt: string;
  direction: string;
  ratio: number;
  keepRatio: boolean;
  seamTrim: number;
  darkEdge: number;
  width: number;
  height: number;
  fillModel: string;
  steps: number;
  guidance: number;
};

/** 扩图输出上限：超过就把原图等比缩小再扩，避免显存和耗时暴涨 */
const OUTPAINT_MAX_MP = 2;

/** 扩边方向 → 哪几条边要往外扩（1 = 扩边比例） */
const outpaintSides: Record<string, Record<string, 1>> = {
  top: { top: 1 },
  bottom: { bottom: 1 },
  left: { left: 1 },
  right: { right: 1 },
  topLeft: { top: 1, left: 1 },
  topRight: { top: 1, right: 1 },
  bottomLeft: { bottom: 1, left: 1 },
  bottomRight: { bottom: 1, right: 1 },
  all: { top: 1, bottom: 1, left: 1, right: 1 },
};

/**
 * FLUX.1 Fill dev 定向扩图 API 工作流。
 *
 * 思路：ImagePadForOutpaint 负责补边并生成蒙版，Fill 只画蒙版内的新区域。
 * feathering 让蒙版向原图内羽化，接缝落在纹理上，不会出现硬边。
 */
function buildOutpaintWorkflow(options: OutpaintOptions): Record<string, any> {
  const align16 = (value: number) => Math.ceil(value / 16) * 16;

  const sides = outpaintSides[options.direction] ?? outpaintSides.top;
  const doublesX = Boolean(sides.left && sides.right);
  const doublesY = Boolean(sides.top && sides.bottom);
  // 手动暗边宽度优先：直接固定裁掉扩边侧的 N 像素；0 = 沿用自动检测
  const manualTrim = Math.max(0, options.darkEdge);
  // 裁边量也取 8 的倍数：否则裁完的源图不在 8 格上，画布对齐时会再把余量加回补边，破坏接缝对齐
  const trimRaw = manualTrim > 0 ? manualTrim : Math.max(0, options.seamTrim);
  const trim = trimRaw === 0 ? 0 : Math.max(8, Math.round(trimRaw / 8) * 8);

  // 名义扩边量（对齐到 8，接缝正好落在 latent 格边界上，否则那一格会被半重绘，
  // 在边界处留下 100 级以上的亮环/暗环）
  const align8 = (value: number) => Math.max(8, Math.round(value / 8) * 8);
  let padX = sides.left || sides.right ? align8(options.width * options.ratio) : 0;
  let padY = sides.top || sides.bottom ? align8(options.height * options.ratio) : 0;

  let fullWidth = Math.max(16, Math.floor(options.width / 16) * 16);
  let fullHeight = Math.max(16, Math.floor(options.height / 16) * 16);

  // 超过 2MP 时先缩小原图（按最终画布估算：单侧扩边有定向裁剪抵掉，四边同时要算上裁边补偿）
  const estimateW = fullWidth + (doublesX
    ? (padX + trim) * 2
    : (options.keepRatio ? 0 : padX + trim));
  const estimateH = fullHeight + (doublesY
    ? (padY + trim) * 2
    : (options.keepRatio ? 0 : padY + trim));
  const megapixels = (estimateW * estimateH) / 1e6;
  let scaled = false;
  if (megapixels > OUTPAINT_MAX_MP) {
    const factor = Math.sqrt(OUTPAINT_MAX_MP / megapixels);
    fullWidth = Math.max(256, Math.round((fullWidth * factor) / 16) * 16);
    fullHeight = Math.max(256, Math.round((fullHeight * factor) / 16) * 16);
    padX = Math.round(padX * factor);
    padY = Math.round(padY * factor);
    scaled = true;
  }

  let left = sides.left ? padX : 0;
  let right = sides.right ? padX : 0;
  let top = sides.top ? padY : 0;
  let bottom = sides.bottom ? padY : 0;

  // 目标尺寸：单侧扩边 + 定向裁剪 = 原图；四边同时 = 原图各边各加一份扩边
  // 关掉定向裁剪后单侧也要加上扩边，否则最后的回收 ImageCrop 会把刚画的区域裁回去
  const targetWidth = fullWidth + (doublesX ? padX * 2 : options.keepRatio ? 0 : padX);
  const targetHeight = fullHeight + (doublesY ? padY * 2 : options.keepRatio ? 0 : padY);

  // 定向裁剪：单侧扩边的轴裁掉对边同样的量，画幅比例不变；接缝裁边后对边少裁 trim，尺寸仍一致
  let cropLeft = 0;
  let cropRight = 0;
  let cropTop = 0;
  let cropBottom = 0;
  if (options.keepRatio) {
    if (left && !right) cropRight = Math.max(0, left - trim);
    else if (right && !left) cropLeft = Math.max(0, right - trim);
    if (top && !bottom) cropBottom = Math.max(0, top - trim);
    else if (bottom && !top) cropTop = Math.max(0, bottom - trim);
  }
  // 两侧都扩的轴（四边同时）没有对边可补，把裁边量加到两侧的扩边里，比例同样不变
  if (trim) {
    if (doublesX) { left += trim; right += trim; }
    if (doublesY) { top += trim; bottom += trim; }
  }

  // 画布总尺寸对齐 16：差额补到正在扩的那一侧；没扩边就补到裁剪侧
  const extraW = align16(fullWidth - cropLeft - cropRight + left + right)
    - (fullWidth - cropLeft - cropRight + left + right);
  if (extraW > 0) {
    if (left && right) { left += Math.floor(extraW / 2); right += extraW - Math.floor(extraW / 2); }
    else if (left) left += extraW;
    else if (right) right += extraW;
    else if (cropRight) cropRight += extraW;
    else if (cropLeft) cropLeft += extraW;
    else right += extraW;
  }
  const extraH = align16(fullHeight - cropTop - cropBottom + top + bottom)
    - (fullHeight - cropTop - cropBottom + top + bottom);
  if (extraH > 0) {
    if (top && bottom) { top += Math.floor(extraH / 2); bottom += extraH - Math.floor(extraH / 2); }
    else if (top) top += extraH;
    else if (bottom) bottom += extraH;
    else if (cropBottom) cropBottom += extraH;
    else if (cropTop) cropTop += extraH;
    else bottom += extraH;
  }

  const workWidth = Math.max(16, fullWidth - cropLeft - cropRight);
  const workHeight = Math.max(16, fullHeight - cropTop - cropBottom);

  // 接缝裁边：裁掉接缝处原图侧的几行/列，多出来的部分最后裁回去，最终尺寸和比例都不变
  const trimRows = (top || bottom) ? trim : 0;
  const trimCols = (left || right) ? trim : 0;
  const actualWidth = workWidth + left + right - trimCols;
  const actualHeight = workHeight + top + bottom - trimRows;
  // 四边同时扩：用原图比例反推宽度，抹掉取整带来的比例偏差（只裁不放大）
  const exactWidth = doublesX && doublesY
    ? Math.round(targetHeight * (options.width / options.height))
    : targetWidth;
  const finalWidth = Math.min(exactWidth, actualWidth);
  const finalHeight = Math.min(targetHeight, actualHeight);
  const edges = [
    top ? "top" : "",
    bottom ? "bottom" : "",
    left ? "left" : "",
    right ? "right" : "",
  ].filter(Boolean).join(",");

  const source: [string, number] = scaled ? ["5", 0] : ["4", 0];
  const hasCrop = (cropLeft || cropTop || cropRight || cropBottom) > 0;
  const cropped: [string, number] = hasCrop ? ["20", 0] : source;
  const workflow: Record<string, any> = {
    "1": { class_type: "UNETLoader", inputs: {
      unet_name: options.fillModel, weight_dtype: "default" } },
    "2": { class_type: "DualCLIPLoader", inputs: {
      clip_name1: "t5xxl_fp8_e4m3fn_scaled.safetensors",
      clip_name2: "clip_l.safetensors", type: "flux" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: "ae.safetensors" } },
    "4": { class_type: "LoadImage", inputs: { image: options.imageName } },
    "21": { class_type: "EdgeCleanup", inputs: {
      image: cropped, edges, band: 3, threshold: 0.35 } },
    "25": { class_type: "EdgeTrim", inputs: {
      image: ["21", 0], edges, max_trim: manualTrim > 0 ? 0 : Math.max(0, options.seamTrim - 2) } },
    "6": { class_type: "ImagePadForOutpaint", inputs: {
      image: ["25", 0], left, top, right, bottom, feathering: 0 } },
    "7": { class_type: "CLIPTextEncode", inputs: { text: ["14", 0], clip: ["2", 0] } },
    "8": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["2", 0] } },
    "9": { class_type: "InpaintModelConditioning", inputs: {
      positive: ["7", 0], negative: ["8", 0], vae: ["3", 0],
      pixels: ["6", 0], mask: ["6", 1], noise_mask: true } },
    "10": { class_type: "FluxGuidance", inputs: {
      guidance: options.guidance, conditioning: ["9", 0] } },
    "11": { class_type: "KSampler", inputs: {
      model: ["1", 0], positive: ["10", 0], negative: ["9", 1], latent_image: ["9", 2],
      seed: Math.floor(Math.random() * 2 ** 31), steps: options.steps, cfg: 1,
      sampler_name: "euler", scheduler: "simple", denoise: 1 } },
    "12": { class_type: "VAEDecode", inputs: { samples: ["11", 0], vae: ["3", 0] } },
    "22": { class_type: "SeamBlend", inputs: {
      image: ["12", 0], left, top, right, bottom,
      band: 32, smooth: 101, blend: 12, feather: 0, trim_rows: 0, trim_cols: 0 } },
    "13": { class_type: "SaveImage", inputs: { filename_prefix: "toonflow_outpaint", images: ["22", 0] } },
    "14": { class_type: "PromptTranslatorZH", inputs: { text: options.prompt } },
  };
  if (scaled) {
    workflow["5"] = { class_type: "ImageScale", inputs: {
      image: ["4", 0], upscale_method: "lanczos", width: fullWidth, height: fullHeight, crop: "disabled" } };
  }
  if (hasCrop) {
    workflow["20"] = { class_type: "ImageCrop", inputs: {
      image: source, width: workWidth, height: workHeight, x: cropLeft, y: cropTop } };
  }
  // 接缝裁边由节点按实际检测结果决定，裁完统一收回到目标尺寸
  workflow["23"] = { class_type: "ImageCrop", inputs: {
    image: ["22", 0], width: finalWidth, height: finalHeight, x: 0, y: 0 } };
  // 手动暗边宽度：在补边前从每条要扩的边固定裁掉 N 像素
  if (manualTrim > 0) {
    const cutLeft = sides.left ? manualTrim : 0;
    const cutRight = sides.right ? manualTrim : 0;
    const cutTop = sides.top ? manualTrim : 0;
    const cutBottom = sides.bottom ? manualTrim : 0;
    const cropWidth = workWidth - cutLeft - cutRight;
    const cropHeight = workHeight - cutTop - cutBottom;
    if (cropWidth >= 16 && cropHeight >= 16) {
      workflow["26"] = { class_type: "ImageCrop", inputs: {
        image: ["25", 0], width: cropWidth, height: cropHeight, x: cutLeft, y: cutTop } };
      workflow["6"].inputs.image = ["26", 0];
    }
  }
  workflow["13"].inputs.images = ["23", 0];
  return workflow;
}

type Flux2SwapOptions = {
  imageName: string;
  refName: string;
  prompt: string;
  faceIndex: number;
  maskExpand: number;
  model: string;
  textEncoder: string;
  vae: string;
  steps: number;
};

/**
 * FLUX.2 Klein 人物替换 API 工作流。
 *
 * 与官方模板的差别：用 FaceBoxMask（YOLO 人脸框 + SAM 分割）生成目标人物蒙版，
 * 再用 SetLatentNoiseMask 把采样限制在蒙版内，保证画面里其他人逐像素不变。
 * 提示词经 PromptTranslatorZH 自动翻译（中文进、英文出，英文原样通过）。
 */
function buildFlux2SwapWorkflow(options: Flux2SwapOptions): Record<string, any> {
  return {
    "1": { class_type: "LoadImage", inputs: { image: options.imageName } },
    "2": { class_type: "LoadImage", inputs: { image: options.refName } },
    "3": { class_type: "ImageScaleToTotalPixels", inputs: {
      image: ["1", 0], upscale_method: "lanczos", megapixels: 1, resolution_steps: 64 } },
    "4": { class_type: "ImageScaleToTotalPixels", inputs: {
      image: ["2", 0], upscale_method: "lanczos", megapixels: 1, resolution_steps: 64 } },
    "5": { class_type: "VAEEncode", inputs: { pixels: ["3", 0], vae: ["15", 0] } },
    "6": { class_type: "VAEEncode", inputs: { pixels: ["4", 0], vae: ["15", 0] } },
    "7": { class_type: "FaceBoxMask", inputs: {
      image: ["3", 0], face_index: options.faceIndex, expand: options.maskExpand,
      bbox_model: "bbox/face_yolov8m.pt", sam_model: "sam_vit_b_01ec64.pth" } },
    "8": { class_type: "SetLatentNoiseMask", inputs: { samples: ["5", 0], mask: ["7", 0] } },
    "9": { class_type: "CLIPTextEncode", inputs: { text: ["24", 0], clip: ["14", 0] } },
    "10": { class_type: "ReferenceLatent", inputs: { conditioning: ["9", 0], latent: ["5", 0] } },
    "11": { class_type: "ReferenceLatent", inputs: { conditioning: ["10", 0], latent: ["6", 0] } },
    "12": { class_type: "ConditioningZeroOut", inputs: { conditioning: ["9", 0] } },    "13": { class_type: "UNETLoader", inputs: {
      unet_name: options.model, weight_dtype: "default" } },
    "14": { class_type: "CLIPLoader", inputs: {
      clip_name: options.textEncoder, type: "flux2" } },
    "15": { class_type: "VAELoader", inputs: { vae_name: options.vae } },
    "16": { class_type: "CFGGuider", inputs: {
      model: ["13", 0], positive: ["11", 0], negative: ["12", 0], cfg: 1 } },
    "17": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler" } },
    "18": { class_type: "Flux2Scheduler", inputs: {
      steps: options.steps, width: 1024, height: 1024 } },
    "19": { class_type: "RandomNoise", inputs: { noise_seed: Math.floor(Math.random() * 2 ** 31) } },
    "20": { class_type: "SamplerCustomAdvanced", inputs: {
      noise: ["19", 0], guider: ["16", 0], sampler: ["17", 0],
      sigmas: ["18", 0], latent_image: ["8", 0] } },
    "21": { class_type: "VAEDecode", inputs: { samples: ["20", 0], vae: ["15", 0] } },
    "22": { class_type: "ImageCompositeMasked", inputs: {
      destination: ["3", 0], source: ["21", 0], x: 0, y: 0,
      resize_source: true, mask: ["7", 0] } },
    "23": { class_type: "SaveImage", inputs: { filename_prefix: "toonflow_flux2_swap", images: ["22", 0] } },
    "24": { class_type: "PromptTranslatorZH", inputs: { text: options.prompt } },
  };
}

/** 三视图固定尺寸：输入 9:16，单栏 608×1080，两条 48px 白缝 → 1920×1080 */
const turnaroundSize = {
  inputWidth: 720,
  inputHeight: 1280,
  columnWidth: 608,
  columnHeight: 1080,
  gap: 48,
};

type TurnaroundOptions = {
  imageName: string;
  normalizeFront: boolean;
  views: string[];
  kontextModel: string;
  steps: number;
  guidance: number;
  normalizeGuidance: number;
};

/**
 * FLUX.1 Kontext 角色三视图 API 工作流。
 *
 * 输入先缩放到 9:16（pad_edge 用边缘像素补边，不裁人），
 * 再用两遍 Kontext 分别生成侧面和背面，最后三栏横向拼接成 16:9。
 * 开关关闭时归一化分支完全不提交，避免白跑一次采样。
 */
function buildTurnaroundWorkflow(options: TurnaroundOptions): Record<string, any> {
  const { imageName, normalizeFront, views, kontextModel, steps, guidance, normalizeGuidance } = options;
  const { inputWidth, inputHeight, columnWidth, columnHeight, gap } = turnaroundSize;

  const workflow: Record<string, any> = {
    // ---- 输入：固定 9:16，pad_edge 补边不裁剪 ----
    "1": { class_type: "LoadImage", inputs: { image: imageName } },
    "40": { class_type: "ImageResizeKJv2", inputs: {
      image: ["1", 0], width: inputWidth, height: inputHeight, upscale_method: "lanczos",
      keep_proportion: "pad_edge", pad_color: "128, 128, 128", crop_position: "center",
      divisible_by: 8, device: "cpu",
    } },
    "6": { class_type: "GetImageSize", inputs: { image: ["40", 0] } },

    // ---- Kontext 模型 ----
    "3": { class_type: "UNETLoader", inputs: { unet_name: kontextModel, weight_dtype: "default" } },
    "2": { class_type: "DualCLIPLoader", inputs: {
      clip_name1: "t5xxl_fp8_e4m3fn_scaled.safetensors", clip_name2: "clip_l.safetensors", type: "flux",
    } },
    "4": { class_type: "VAELoader", inputs: { vae_name: "ae.safetensors" } },
    "8": { class_type: "ModelSamplingFlux", inputs: {
      model: ["3", 0], max_shift: 1.15, base_shift: 0.5, width: ["6", 0], height: ["6", 1],
    } },
    "9": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler" } },
  };

  // 正面前提：开关关闭时直接编码缩放后的输入
  let frontImage: [string, number] = ["40", 0];

  if (normalizeFront) {
    workflow["51"] = { class_type: "VAEEncode", inputs: { pixels: ["40", 0], vae: ["4", 0] } };
    workflow["52"] = { class_type: "CLIPTextEncode", inputs: { text: turnaroundPrompts.normalize, clip: ["2", 0] } };
    workflow["53"] = { class_type: "FluxGuidance", inputs: { guidance: normalizeGuidance, conditioning: ["52", 0] } };
    workflow["54"] = { class_type: "ReferenceLatent", inputs: { conditioning: ["53", 0], latent: ["51", 0] } };
    workflow["55"] = { class_type: "EmptySD3LatentImage", inputs: {
      width: ["6", 0], height: ["6", 1], batch_size: 1,
    } };
    workflow["56"] = { class_type: "RandomNoise", inputs: { noise_seed: Math.floor(Math.random() * 2 ** 31) } };
    workflow["57"] = { class_type: "BasicScheduler", inputs: {
      scheduler: "simple", steps, denoise: 1.0, model: ["8", 0],
    } };
    workflow["58"] = { class_type: "BasicGuider", inputs: { model: ["8", 0], conditioning: ["54", 0] } };
    workflow["59"] = { class_type: "SamplerCustomAdvanced", inputs: {
      noise: ["56", 0], guider: ["58", 0], sampler: ["9", 0], sigmas: ["57", 0], latent_image: ["55", 0],
    } };
    workflow["60"] = { class_type: "VAEDecode", inputs: { samples: ["59", 0], vae: ["4", 0] } };
    frontImage = ["60", 0];
  }

  workflow["7"] = { class_type: "VAEEncode", inputs: { pixels: frontImage, vae: ["4", 0] } };
  // 右侧面：先把正面水平镜像，按“左向侧面”生成，再把结果翻回。
  // 双重翻转会还原服装/发饰的左右方向，同时避免模型被原图光向或人物偏侧带偏。
  workflow["45"] = { class_type: "ImageFlip", inputs: {
    image: frontImage, flip_method: "y-axis: horizontally",
  } };
  workflow["46"] = { class_type: "VAEEncode", inputs: { pixels: ["45", 0], vae: ["4", 0] } };

  // 侧面 / 背面共用同一份参考 latent；右侧面可传入镜像后的参考 latent。
  const addView = (base: number, prompt: string, latentId = "7") => {
    workflow[String(base)] = { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["2", 0] } };
    workflow[String(base + 1)] = { class_type: "FluxGuidance", inputs: { guidance, conditioning: [String(base), 0] } };
    workflow[String(base + 2)] = { class_type: "ReferenceLatent", inputs: { conditioning: [String(base + 1), 0], latent: [latentId, 0] } };
    workflow[String(base + 3)] = { class_type: "EmptySD3LatentImage", inputs: {
      width: ["6", 0], height: ["6", 1], batch_size: 1,
    } };
    workflow[String(base + 4)] = { class_type: "RandomNoise", inputs: { noise_seed: Math.floor(Math.random() * 2 ** 31) } };
    workflow[String(base + 5)] = { class_type: "BasicScheduler", inputs: {
      scheduler: "simple", steps, denoise: 1.0, model: ["8", 0],
    } };
    workflow[String(base + 6)] = { class_type: "BasicGuider", inputs: { model: ["8", 0], conditioning: [String(base + 2), 0] } };
    workflow[String(base + 7)] = { class_type: "SamplerCustomAdvanced", inputs: {
      noise: [String(base + 4), 0], guider: [String(base + 6), 0], sampler: ["9", 0],
      sigmas: [String(base + 5), 0], latent_image: [String(base + 3), 0],
    } };
    workflow[String(base + 8)] = { class_type: "VAEDecode", inputs: { samples: [String(base + 7), 0], vae: ["4", 0] } };
    return [String(base + 8), 0] as [string, number];
  };

  // 按所选角度生成；front 直接复用正面底图，其余角度各自跑一次 Kontext。
  const viewImages: Array<{ view: string; image: [string, number] }> = [];
  let generated = 0;
  for (const view of views) {
    if (view === "front") {
      viewImages.push({ view, image: frontImage });
      continue;
    }
    const base = 10 + generated * 10;
    generated++;
    if (view === "right") {
      const mirrored = addView(base, turnaroundPrompts.side, "46");
      const flipId = String(base + 9);
      workflow[flipId] = { class_type: "ImageFlip", inputs: {
        image: mirrored, flip_method: "y-axis: horizontally",
      } };
      viewImages.push({ view, image: [flipId, 0] });
      continue;
    }
    const prompt = view === "left" ? turnaroundPrompts.side
      : view === "back" ? turnaroundPrompts.back
      : `${turnaroundViews[view].prompt}${turnaroundViewSuffix}`;
    viewImages.push({ view, image: addView(base, prompt) });
  }

  // 统一栏高后横向拼接；自定义 1~3 栏时输出宽度随之变化，标准三栏仍是 1920×1080。
  const addColumn = (id: string, image: [string, number]) => {
    workflow[id] = { class_type: "ImageResizeKJv2", inputs: {
      image, width: columnWidth, height: columnHeight, upscale_method: "lanczos",
      keep_proportion: "resize", pad_color: "128, 128, 128", crop_position: "center",
      divisible_by: 8, device: "cpu",
    } };
    return [id, 0] as [string, number];
  };

  const columns = viewImages.map((item, index) => addColumn(String(70 + index), item.image));
  let stitched: [string, number] = columns[0]!;
  for (let i = 1; i < columns.length; i++) {
    const id = String(80 + i);
    workflow[id] = { class_type: "ImageStitch", inputs: {
      image1: stitched, image2: columns[i]!, direction: "right",
      match_image_size: false, spacing_width: gap, spacing_color: "white",
    } };
    stitched = [id, 0];
  }
  workflow["65"] = { class_type: "SaveImage", inputs: {
    filename_prefix: "toonflow_turnaround", images: stitched,
  } };

  return workflow;
}

type KontextEditOptions = {
  imageName: string;
  refNames: string[];
  prompt: string;
  kontextModel: string;
  steps: number;
  guidance: number;
  referenceMethod: string;
  inputWidth: number;
  inputHeight: number;
  ratio?: string;
  size?: string;
};

/** 按「比例 + 长边」算 Kontext 目标尺寸；"kontext" 表示约 1MP */
function kontextTargetSize(
  ratio: string | undefined,
  size: string | undefined,
  inputWidth: number,
  inputHeight: number,
): { width: number; height: number } | null {
  const wanted = (ratio || "source").trim();
  const aspect = wanted === "source"
    ? (inputWidth > 0 && inputHeight > 0 ? inputWidth / inputHeight : 1)
    : parseAspect(wanted);
  if (!Number.isFinite(aspect) || aspect <= 0) return null;

  const sizeValue = (size || "kontext").trim();
  // 跟随输入图 + 智能尺寸：交给 FluxKontextImageScale，输出保持官方推荐分辨率
  if (wanted === "source" && sizeValue === "kontext") return null;
  let width: number;
  let height: number;
  if (sizeValue === "kontext") {
    // 约 1MP：面积固定，按比例分配宽高
    width = Math.sqrt(1_000_000 * aspect);
    height = width / aspect;
  } else {
    const longEdge = Number(sizeValue);
    if (!Number.isFinite(longEdge) || longEdge < 256) return null;
    if (aspect >= 1) {
      width = longEdge;
      height = longEdge / aspect;
    } else {
      height = longEdge;
      width = longEdge * aspect;
    }
  }
  return { width: round16(width), height: round16(height) };
}

function parseAspect(value: string): number {
  const match = /^([1-9]\d{0,3}):([1-9]\d{0,3})$/.exec(value);
  return match ? Number(match[1]) / Number(match[2]) : Number.NaN;
}

/** 对齐到 16 的倍数 */
function round16(value: number): number {
  return Math.max(256, Math.round(value / 16) * 16);
}

/**
 * FLUX.1 Kontext 指令改图：按提示词改构图/机位/景别，而不是在原构图上重绘。
 * 参考图由 FluxKontextImageScale 缩到官方推荐分辨率，目标潜变量按「输出比例 + 尺寸」单独计算，
 * 因此输出比例可以与输入图不同。
 */
function buildKontextEditWorkflow(options: KontextEditOptions): Record<string, any> {
  const { imageName, refNames, prompt, kontextModel, steps, guidance, referenceMethod } = options;
  const target = kontextTargetSize(options.ratio, options.size, options.inputWidth, options.inputHeight);
  // 没选比例/尺寸时沿用推荐分辨率，输出与输入同比例
  const width = target ? target.width : (["3", 0] as [string, number]);
  const height = target ? target.height : (["3", 1] as [string, number]);

  const workflow: Record<string, any> = {
    "1": { class_type: "LoadImage", inputs: { image: imageName } },
    "2": { class_type: "FluxKontextImageScale", inputs: { image: ["1", 0] } },
    "3": { class_type: "GetImageSize", inputs: { image: ["2", 0] } },
    "4": { class_type: "UNETLoader", inputs: { unet_name: kontextModel, weight_dtype: "default" } },
    "5": { class_type: "ModelSamplingFlux", inputs: {
      model: ["4", 0], max_shift: 1.15, base_shift: 0.5, width, height,
    } },
    "6": { class_type: "DualCLIPLoader", inputs: {
      clip_name1: "t5xxl_fp8_e4m3fn_scaled.safetensors", clip_name2: "clip_l.safetensors", type: "flux",
    } },
    "7": { class_type: "VAELoader", inputs: { vae_name: "ae.safetensors" } },
    "8": { class_type: "VAEEncode", inputs: { pixels: ["2", 0], vae: ["7", 0] } },
    "9": { class_type: "CLIPTextEncode", inputs: { text: ["91", 0], clip: ["6", 0] } },
    "91": { class_type: "PromptTranslatorZH", inputs: { text: prompt } },
    "10": { class_type: "FluxGuidance", inputs: { guidance, conditioning: ["9", 0] } },
    "17": { class_type: "FluxKontextMultiReferenceLatentMethod", inputs: {
      conditioning: ["10", 0], reference_latents_method: referenceMethod,
    } },
    "11": { class_type: "ReferenceLatent", inputs: { conditioning: ["17", 0], latent: ["8", 0] } },
    "12": { class_type: "EmptySD3LatentImage", inputs: { width, height, batch_size: 1 } },
    "13": { class_type: "RandomNoise", inputs: { noise_seed: Math.floor(Math.random() * 2 ** 31) } },
    "14": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler" } },
    "15": { class_type: "BasicScheduler", inputs: {
      scheduler: "simple", steps, denoise: 1.0, model: ["5", 0],
    } },
    "30": { class_type: "SaveImage", inputs: { filename_prefix: "toonflow_kontext_edit", images: ["21", 0] } },
    "21": { class_type: "VAEDecode", inputs: { samples: ["20", 0], vae: ["7", 0] } },
  };

  // 附加参考（服装 / 道具 / 场景 / 人物）：压到约 0.35MP 后编码，逐个串联到参考列表
  let conditioning: [string, number] = ["11", 0];
  refNames.forEach((name, index) => {
    const base = 100 + index * 10;
    const id = (offset: number) => String(base + offset);
    workflow[id(0)] = { class_type: "LoadImage", inputs: { image: name } };
    workflow[id(1)] = { class_type: "ImageScaleToTotalPixels", inputs: {
      image: [id(0), 0], upscale_method: "lanczos",
      megapixels: multirefRefMegapixels, resolution_steps: 16,
    } };
    workflow[id(2)] = { class_type: "VAEEncode", inputs: { pixels: [id(1), 0], vae: ["7", 0] } };
    workflow[id(3)] = { class_type: "ReferenceLatent", inputs: { conditioning, latent: [id(2), 0] } };
    conditioning = [id(3), 0];
  });

  workflow["16"] = { class_type: "BasicGuider", inputs: { model: ["5", 0], conditioning } };
  workflow["20"] = { class_type: "SamplerCustomAdvanced", inputs: {
    noise: ["13", 0], guider: ["16", 0], sampler: ["14", 0], sigmas: ["15", 0], latent_image: ["12", 0],
  } };

  return workflow;
}

/** 附加参考图压到的总像素（百万）：实测 0.35 足够认人，3 张参考耗时从 56.4s 降到 35.3s */
const multirefRefMegapixels = 0.35;

/* ------------------------------ QWEN 图像编辑 ------------------------------ */

const qwenEditModel = "qwen-image-edit-2511-Q4_K_M.gguf";
const qwenEditTextEncoder = "qwen_2.5_vl_7b_fp8_scaled.safetensors";
const qwenEditVae = "qwen_image_vae.safetensors";
const qwenEditLightningLora = "Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors";

/** QWEN 的目标尺寸：默认按输入比例铺到约 1MP（模型训练分辨率），也可指定输出比例或长边 */
function qwenTargetSize(
  image: { width: number; height: number },
  ratio?: string,
  size?: string,
): { width: number; height: number } {
  const sourceAspect = image.width / Math.max(1, image.height);
  const wanted = (ratio || "source").trim();
  const parsed = wanted === "source" ? sourceAspect : parseAspect(wanted);
  const aspect = Number.isFinite(parsed) && parsed > 0 ? parsed : sourceAspect;
  const longEdge = size === "1024" ? 1024 : size === "1280" ? 1280 : size === "1536" ? 1536 : 0;
  let width: number;
  let height: number;
  if (longEdge) {
    if (aspect >= 1) {
      width = longEdge;
      height = longEdge / aspect;
    } else {
      width = longEdge * aspect;
      height = longEdge;
    }
  } else {
    const area = 1024 * 1024;
    width = Math.sqrt(area * aspect);
    height = width / aspect;
  }
  return {
    width: Math.max(256, Math.round(width / 16) * 16),
    height: Math.max(256, Math.round(height / 16) * 16),
  };
}

type QwenEditOptions = {
  imageNames: string[];
  prompt: string;
  negativePrompt?: string;
  steps: number;
  cfg: number;
  width: number;
  height: number;
};

/**
 * QWEN-Image-Edit-2511 工作流。
 *
 * 结构：UNETLoaderGGUF → [Lightning LoRA] → ModelSamplingAuraFlow(shift 3.0)
 *       LoadImage×N → TextEncodeQwenImageEditPlus(image1..N) → KSampler → VAEDecode
 *
 * image1 是被编辑的底图，image2/3 是参考（人物/服装/道具/场景/姿势）。
 * 4 步档挂 Lightning LoRA、cfg 1.0；20 步档直连主模型、cfg 2.5。
 */
function buildQwenEditWorkflow(options: QwenEditOptions): Record<string, any> {
  const { imageNames, prompt, negativePrompt = "", steps, cfg, width, height } = options;
  const useLora = steps <= 4;
  const workflow: Record<string, any> = {
    "1": { class_type: "UnetLoaderGGUF", inputs: { unet_name: qwenEditModel } },
    "2": { class_type: "ModelSamplingAuraFlow", inputs: {
      model: useLora ? ["12", 0] : ["1", 0], shift: 3.0 } },
    "3": { class_type: "CLIPLoader", inputs: { clip_name: qwenEditTextEncoder, type: "qwen_image" } },
    "4": { class_type: "VAELoader", inputs: { vae_name: qwenEditVae } },
    "5": { class_type: "EmptySD3LatentImage", inputs: { width, height, batch_size: 1 } },
    "6": { class_type: "TextEncodeQwenImageEditPlus", inputs: {
      clip: ["3", 0], vae: ["4", 0], prompt } },
    "7": { class_type: "TextEncodeQwenImageEditPlus", inputs: {
      clip: ["3", 0], vae: ["4", 0], prompt: negativePrompt } },
    "8": { class_type: "KSampler", inputs: {
      model: ["2", 0], positive: ["6", 0], negative: ["7", 0], latent_image: ["5", 0],
      seed: Math.floor(Math.random() * 2 ** 31), steps, cfg,
      sampler_name: "euler", scheduler: "simple", denoise: 1.0 } },
    "9": { class_type: "VAEDecode", inputs: { samples: ["8", 0], vae: ["4", 0] } },
    "13": { class_type: "SaveImage", inputs: { filename_prefix: "toonflow_qwen_edit", images: ["9", 0] } },
  };

  if (useLora) {
    workflow["12"] = { class_type: "LoraLoaderModelOnly", inputs: {
      model: ["1", 0], lora_name: qwenEditLightningLora, strength_model: 1.0 } };
  }

  imageNames.slice(0, 3).forEach((name, index) => {
    // 用 20 起编号，避开 12（Lightning LoRA 占用）
    const id = String(20 + index);
    workflow[id] = { class_type: "LoadImage", inputs: { image: name } };
    workflow["6"].inputs["image" + (index + 1)] = [id, 0];
    workflow["7"].inputs["image" + (index + 1)] = [id, 0];
  });

  return workflow;
}

type LocalEditOptions = {
  imageName: string;
  maskName: string;
  prompt: string;
  kontextModel: string;
  steps: number;
  guidance: number;
  denoise: number;
  expand: number;
  blur: number;
  inputWidth: number;
  inputHeight: number;
};

/** 宿主局部重绘会把固定说明拼在提示词前面，这里只取「重绘要求」之后的部分 */
function hostedInpaintPrompt(prompt: string): string {
  const marker = "重绘要求：";
  const index = prompt.indexOf(marker);
  return index >= 0 ? prompt.slice(index + marker.length).trim() : prompt.trim();
}

/**
 * 局部编辑：笔刷蒙版内重绘，蒙版外原样保留。
 *
 * 蒙版由宿主涂抹生成（透明底 + 彩色笔迹），取 alpha 通道；
 * 采样用 SetLatentNoiseMask 限制在蒙版内，解码后再用同一蒙版合成一次，
 * 保证蒙版外的像素与输入图逐像素一致。
 */
function buildLocalEditWorkflow(options: LocalEditOptions): Record<string, any> {
  const { imageName, maskName, prompt, kontextModel, steps, guidance, denoise, expand, blur } = options;

  return {
    "1": { class_type: "LoadImage", inputs: { image: imageName } },
    "2": { class_type: "GetImageSize", inputs: { image: ["1", 0] } },
    "3": { class_type: "UNETLoader", inputs: { unet_name: kontextModel, weight_dtype: "default" } },
    "4": { class_type: "DualCLIPLoader", inputs: {
      clip_name1: "t5xxl_fp8_e4m3fn_scaled.safetensors", clip_name2: "clip_l.safetensors", type: "flux",
    } },
    "5": { class_type: "VAELoader", inputs: { vae_name: "ae.safetensors" } },
    "6": { class_type: "VAEEncode", inputs: { pixels: ["1", 0], vae: ["5", 0] } },
    "7": { class_type: "LoadImageMask", inputs: { image: maskName, channel: "alpha" } },
    // LoadImageMask 读 alpha 后返回的是 1-alpha，这里翻转回来，让涂抹区变成 1
    "8": { class_type: "GrowMaskWithBlur", inputs: {
      mask: ["7", 0], expand, incremental_expandrate: 0.0, tapered_corners: true, flip_input: true,
      blur_radius: blur, lerp_alpha: 1.0, decay_factor: 1.0, fill_holes: true,
    } },
    "9": { class_type: "PromptTranslatorZH", inputs: { text: prompt } },
    "10": { class_type: "CLIPTextEncode", inputs: { text: ["9", 0], clip: ["4", 0] } },
    "11": { class_type: "FluxGuidance", inputs: { guidance, conditioning: ["10", 0] } },
    // 局部位图重绘不能再把整张原图作为 ReferenceLatent 条件：Flux Kontext 会直接参考原图（包括蒙版区域），
    // 导致 SetLatentNoiseMask 的蒙版重绘被原图参考抵消，实测蒙版内几乎无变化。去掉后蒙版区才会真正重绘。
    "13": { class_type: "SetLatentNoiseMask", inputs: { samples: ["6", 0], mask: ["8", 0] } },
    "14": { class_type: "ModelSamplingFlux", inputs: {
      model: ["3", 0], max_shift: 1.15, base_shift: 0.5, width: ["2", 0], height: ["2", 1],
    } },
    "15": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["4", 0] } },
    "16": { class_type: "KSampler", inputs: {
      seed: Math.floor(Math.random() * 2 ** 31),
      steps,
      cfg: 1.0,
      sampler_name: "euler",
      scheduler: "simple",
      denoise,
      model: ["14", 0],
      positive: ["11", 0],
      negative: ["15", 0],
      latent_image: ["13", 0],
    } },
    "17": { class_type: "VAEDecode", inputs: { samples: ["16", 0], vae: ["5", 0] } },
    "18": { class_type: "ImageCompositeMasked", inputs: {
      destination: ["1", 0], source: ["17", 0], x: 0, y: 0, resize_source: true, mask: ["8", 0],
    } },
    "30": { class_type: "SaveImage", inputs: { filename_prefix: "toonflow_local_edit", images: ["18", 0] } },
  };
}

async function waitForCompletion(
  ctx: Context,
  baseUrl: string,
  promptId: string,
  signal: AbortSignal,
): Promise<{ outputs?: Record<string, unknown> }> {
  const deadline = Date.now() + 10 * 60_000;
  let interval = 1000;
  while (Date.now() < deadline) {
    if (signal.aborted) throw new Error("生成已取消");
    await new Promise(r => setTimeout(r, interval));
    interval = Math.min(4000, interval + 400);

    const res = await ctx.tool.fetch(`${baseUrl}/history/${promptId}`, { signal });
    if (!res.ok) continue;
    const hist = (await res.json()) as Record<string, any>;
    const entry = hist?.[promptId];
    if (!entry) continue;

    const status = entry.status;
    if (status?.status_str === "error") {
      throw Object.assign(new Error("ComfyUI 执行失败：" + extractExecError(status)), { code: "MEDIA_TASK_FAILED" });
    }
    if (status?.completed || status?.status_str === "success") return entry;
  }
  throw new Error("等待 ComfyUI 出图超时（10 分钟）");
}

function extractExecError(status: any): string {
  const messages = status?.messages;
  if (!Array.isArray(messages)) return "未知错误";
  for (const m of messages) {
    if (Array.isArray(m) && m[0] === "execution_error" && m[1]) {
      const info = m[1];
      return `${info.node_type ?? ""} ${info.exception_type ?? ""}: ${info.exception_message ?? ""}`.trim();
    }
  }
  return "未知错误";
}