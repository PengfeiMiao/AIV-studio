/**
 * Toonflow 媒体供应商适配器：本地 ComfyUI（LTX-2.3）
 *
 * 对接工作流：LTX23-原生音画同出(大动作+口型·单图连跑)
 *
 * LTX-2.3 是原生音画同出（Joint AV）模型：音频和视频在同一个噪声潜变量里
 * 同步去噪，所以出片时人声/口型/动作天然对齐，不需要额外配音轨。
 *
 * 能力：
 *   - 单张起始图 + 提示词（台词写进双引号）→ 带音轨的视频
 *   - 640×640 / 121 帧 / 24fps ≈ 5 秒，实测 52~56 秒
 *
 * 关键设计：
 *   - 台词必须写在提示词的英文双引号里，模型靠它生成对应语音
 *   - 不要接 LTXVReferenceAudio（那是音色克隆，会毁掉口型）
 *   - generateAudio 开关控制是否把模型自生成音轨合进视频
 *
 * 接口依据 ComfyUI 0.45.0 实测：
 *   POST /prompt          { prompt: <workflow>, client_id } -> { prompt_id }
 *   GET  /history/{id}    -> { [id]: { status: {...}, outputs: {...} } }
 *   POST /upload/image    multipart -> { name, subfolder, type }
 *   GET  /view            ?filename=&subfolder=&type= -> 二进制
 */

type MediaInput =
  | { type: "url"; url: string; mimeType?: string; name?: string }
  | { type: "base64"; data: string; mimeType: string; name?: string }
  | { type: "binary"; data: Uint8Array; mimeType: string; name?: string };

type MediaAsset = MediaInput & { mediaType: "image" | "video" | "audio" };

type VideoRequest = {
  model: string;
  prompt: string;
  mode?: string;
  images?: MediaInput[];
  videos?: MediaInput[];
  audios?: MediaInput[];
  firstFrame?: MediaInput;
  lastFrame?: MediaInput;
  duration?: number;
  ratio?: string;
  resolution?: string;
  generateAudio?: boolean;
  watermark?: boolean;
  other?: Record<string, unknown>;
};

type AudioRequest = {
  model: string;
  prompt?: string;
  text?: string;
  other?: Record<string, unknown>;
};

type Context = {
  config: {
    baseUrl?: string;
    frameRate?: number;
  };
  signal?: AbortSignal;
  tool: {
    fetch: typeof globalThis.fetch;
    hash: (input: Uint8Array) => bigint;
    errorMessage(value: unknown): string;
  };
};

function extFromMime(mime: string): string {
  const map: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/quicktime": "mov",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/ogg": "ogg",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "audio/flac": "flac",
  };
  const key = mime.split(";")[0].trim().toLowerCase();
  return map[key] || "png";
}

function toBytes(input: MediaInput): { bytes: Uint8Array; mime: string; ext: string } {
  if (input.type === "binary") {
    const mime = input.mimeType || "application/octet-stream";
    return { bytes: input.data, mime, ext: extFromMime(mime) };
  }
  if (input.type === "base64") {
    const bin = atob(input.data);
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return { bytes, mime: input.mimeType, ext: extFromMime(input.mimeType) };
  }
  throw new Error("仅支持 base64 或二进制素材上传，请先由宿主下载");
}

/** 手工构造 multipart/form-data（沙箱没有 FormData） */
function buildMultipart(
  fields: Array<{ name: string; value: string }>,
  file: { field: string; filename: string; mime: string; bytes: Uint8Array },
): { body: Uint8Array; contentType: string } {
  const boundary = "----toonflow" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];

  for (const f of fields) {
    parts.push(enc.encode(
      `--${boundary}\r\nContent-Disposition: form-data; name="${f.name}"\r\n\r\n${f.value}\r\n`,
    ));
  }
  parts.push(enc.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\n` +
    `Content-Type: ${file.mime}\r\n\r\n`,
  ));
  parts.push(file.bytes);
  parts.push(enc.encode(`\r\n--${boundary}--\r\n`));

  const total = parts.reduce((n, p) => n + p.length, 0);
  const body = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { body.set(p, off); off += p.length; }

  return { body, contentType: `multipart/form-data; boundary=${boundary}` };
}

async function contentHash(ctx: Context, bytes: Uint8Array): Promise<string> {
  // 供应商沙箱没有全局 crypto，用宿主注入的 Bun.hash 做内容指纹
  return String(ctx.tool.hash(bytes)).slice(0, 16).padStart(16, "0");
}

async function uploadFile(
  ctx: Context,
  baseUrl: string,
  signal: AbortSignal,
  input: MediaInput,
  tag: string,
): Promise<string> {
  const { bytes, mime, ext } = toBytes(input);
  const filename = `ltx_${tag}_${await contentHash(ctx, bytes)}.${ext}`;
  const mp = buildMultipart(
    [{ name: "overwrite", value: "true" }, { name: "type", value: "input" }],
    { field: "image", filename, mime, bytes },
  );
  const res = await ctx.tool.fetch(`${baseUrl}/upload/image`, {
    method: "POST",
    headers: { "Content-Type": mp.contentType },
    body: mp.body as unknown as BodyInit,
    signal,
  });
  if (!res.ok) throw new Error(`上传素材失败，HTTP ${res.status}`);
  const data = (await res.json()) as { name?: string; subfolder?: string };
  if (!data?.name) throw new Error("上传素材未返回文件名");
  return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
}


/** 参考表模式模型开头会残留约 1~1.5 秒参考表过渡画面，多生成并裁掉的帧数 */
const SHEET_PREROLL_FRAMES = 40;

const MSR_MODEL_FILE = "ltx-2.3-22b-distilled-1.1-Q3_K_M.gguf";
const MSR_LORA_FILE = "LTX-2.3\\LTX-2.3-Licon-MSR-V2.safetensors";
const MSR_ACCEL_LORA_FILE = "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors";
const MSR_SIGMAS_8 = "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0";
const MSR_SIGMAS_4 = "1.0, 0.909375, 0.725, 0.421875, 0.0";
const MSR_NEGATIVE = "subtitles, watermark, worst quality, blurry, jittery, distorted, inconsistent appearance";
const MSR_FACE_ENHANCE_PROMPT = "参考图说明：以下每张人物参考图左侧为人物全身造型，右侧为同一个人物的脸部特写；生成时请结合全身造型与脸部特写保持人物身份、脸型、发型和服装一致。";

export default {
  id: "comfyuiLtx23",
  label: "ComfyUI 音画同出 (LTX-2.3)",
  version: "1.6.0",
  readme: `# ComfyUI 音画同出（LTX-2.3）

连接本机或局域网 ComfyUI 0.45+，使用 LTX-2.3 原生音画同出（Joint AV）生成带人声与口型的视频。音频与视频在同一个噪声潜变量里同步去噪，动作幅度大时口型仍然对齐。

## 通用规则

- **中文提示词**：所有 ComfyUI 模型都支持中文提示词。LTX 使用多语言文本编码器，直接写中文即可；Flux 系列会在服务端自动翻译成英文，但中英混排（英文描述 + 中文台词）会原样保留、不翻译。
- **只写正面内容**：正面提示词不要写“不要字幕/不要水印/无文字”这类否定句——模型会把否定词里的对象当成要画的东西，反而更容易画出字幕或乱码。供应商会自动剔除这类句子；需要排除的内容放到「负面提示词」（CFG>1 时生效），或者只描述要出现的画面。
- **台词语言**：只要模型自己生成人声，人物台词就必须**直接用角色要说的语言**写进提示词。中文角色写中文台词，日语角色写日语台词，英文角色写英文台词。不要写“用中文说”“请用日语”这类指令——模型按台词本身的语种发音，不会跟随界面语言。
- **台词格式**：台词放在英文双引号 "..." 内，例如：她抬起头说："你终于回来了。"
- **CFG 与负面提示词**：CFG 默认 1（9 步蒸馏配方按 1 训练，采样时跳过无条件分支），节点里可以在 1~4 之间动态调整。**负面提示词只在 CFG > 1 时生效**；CFG=1 时负面文本按空处理，写了也不会参与采样。CFG > 1 每步要跑正负两次模型，耗时约翻倍，蒸馏 LoRA 还可能出现过度锐化、动作变僵，建议只小步试（1.05~1.3）；需要强负面约束请用非蒸馏 + 高 CFG 的流程。也不要在正面提示词里写「不要出现 XX」——模型不解析否定，反而会把 XX 当成内容画出来。
- **首帧强度**：默认 0.7，越低人物动作幅度越大（也越容易漂背景、服装和身份）；需要大转身、抬手、起身这类动作时降到 0.5~0.6。首帧朝向本身仍是硬约束——从右侧脸直接反转 150°，单图很难成功，最好先预转首帧或分段接力。
- **时长**：音画同出可选 4、5、6、8 秒（8 秒 = 193 帧，耗时和显存最高）；音驱 4、5、6 秒；IC-LoRA 固定 5 秒。
- **帧率**：默认 24fps，可在供应商设置里修改。
- **音轨**：视频模型都有音轨开关，关闭后只输出画面。
- **参考图适配**（音画同出 / 音驱口型）：图片画幅和所选分辨率不一致时，按「参考图适配」处理，默认**自动匹配画幅**——输出尺寸按图片比例重算，像素总量仍等于所选档位（例如选 1024×576 配竖图 3:4，实际输出 576×1024），不裁不拉伸。其他选项：等比缩放+补边（输出仍是所选尺寸，两侧用边缘像素延展）、拉伸填满、裁剪填满（旧行为，会切掉一部分画面）。

## 模型

### 1. LTX-2.3 音画同出（首帧 / 首尾帧 / 多帧锁定 · 4~8 秒）

- 生成模式三选一：
  - **首帧**：1 张图，作为第 0 帧，强度 0.7。
  - **首尾帧**：2 张图，第 1 张首帧（强度 0.7）、第 2 张尾帧（强度 0.85），中间由模型补。适合「从 A 姿势变到 B 姿势」的镜头。
  - **多帧锁定**：2~8 张图按时间顺序锁定在整段视频里（详见下文）。
- 分辨率：832×480 / 1024×576（默认）/ 1280×720。
- 时长：4 / 5 / 6 / 8 秒。8 秒 = 193 帧，显存和耗时大约是 5 秒的 1.6 倍；16GB 显卡建议用 1024×576，或先跑 5 秒确认动作再上 8 秒。
- 台词：模型自己生成人声，台词要用角色实际说的语言写（中文角色写中文）。
- 首帧强度：只在首帧 / 首尾帧模式生效；需要大幅动作时降到 0.5~0.6。
- **多帧锁定**：2~8 张图按时间顺序锁定在整段视频里，第 1 张是首帧（0 帧）、最后 1 张是尾帧（末帧），中间关键帧按数量自动均分到时间轴；首帧 0.7、中间 0.8、尾帧 0.85 强度。多帧锁定是真正的逐帧时间约束。2 张时效果等同首尾帧，3 张以上可以钉住中间姿势、转身或动作节点。参考图适配默认“自动裁剪填满”，输入图比例与输出画幅不一致时不会出现左右黑边；需要保留整张图时再选“等比缩放 + 补边”。
- CFG 默认 1；负面提示词只在 CFG > 1 时生效。别在正面写「不要字幕」这类否定，否则容易在画面底部画出字幕。
- 适合：单人镜头、带对白的表演、动作幅度较大的镜头。多图参考统一使用下方「多图参考表（场景+人物）」模型。
- **大幅度动作增强（Wan 预览 → 截尾帧 → LTX 收口）**：单图很难让 LTX 从首帧直接反转大动作。可以先用 Wan 2.2 图生视频（4 步 / 480p / 3 秒）按同一段动作提示词生成预览，在视频节点上「截取尾帧」，再用「首尾帧」模式把首帧和尾帧放进去。LTX 只负责在两端之间插值并生成人声与环境声，方向、幅度由尾帧钉死，比纯提示词稳定。尾帧分辨率偏低时 LTX 会放大，画面会略软；尾帧没转到位就先调 Wan 的提示词或时长。

### 2. LTX-2.3 音驱口型（外部配音 · 5 秒）

- 输入：1 张图 + 1 段音频（图片任意分辨率，画幅不一致时不会裁切）。
- 口型由上传的配音驱动，台词语言由配音决定，与提示词无关。
- CFG 默认 1；负面提示词只在 CFG > 1 时生效。
- 分辨率：1024×576（默认）/ 1280×720。
- 适合：已经有配音、只需要对口型的镜头。

### 3. LTX-2.3 IC-LoRA 姿态 + 参考表（5 秒）

- 输入：2 张参考图 + 1 段参考视频。
- 参考视频放在第 1 段视频，建议 5 秒、24fps。
- 「身份来源」：
  - 参考表 + 首帧（同角色，推荐）：第 1 张图是参考表，第 2 张图是首帧，两者先拼成一张 guide 再做动作迁移。
  - 只参考表：只使用第 1 张参考表。
- 分辨率：704×384 / 768×448。IC-LoRA 显存开销大，不建议再往上加。
- 台词：模型自己生成人声，台词要用角色实际说的语言写。
- CFG 默认 1；负面提示词只在 CFG > 1 时生效。
- 提示词建议两段式：
  - ### Reference Sheet Description
  - ### Target Description

### 4. LTX-2.3 音频生成（T2A · 3–30 秒）

- 输入：提示词或文本，不需要图片。
- 用途：单独生成一条「人声 + 环境声」音轨；台词和环境声在同一条轨里一起生成。
- 提示词直接送入 T2A，不再自动加「台词：」包装；需要台词时在提示词里用双引号写清楚，环境声单独一句。例如：中年女声普通话说：“你这丫头，对着水吐口气，水就软了。” 声音：溪水缓慢流动，水波轻响，环境安静，纯自然环境声。
- 时长：3–30 秒，可按 0.1 秒指定；实际输出按 4 帧量化（与 Wan2.2 的 T2A 一致），接近 N + 1/24 秒（例如 6 秒 → 6.0417 秒，30 秒 → 30.0417 秒）；输出 FLAC 48kHz 立体声。
- 30 秒属于长音频：本机 16GB 显存可以跑，但冷启动慢、显存余量小；建议先跑 8 秒确认，再上 30 秒，生成期间不要同时开其他大模型任务。
- 正面提示词只写要出现的声音，不要写“没有人声、不要配乐”这类否定句——供应商会清洗，而且否定词对模型无效；需要排除的内容放到负面提示词（CFG > 1 时生效）。
- 速度：冷启动约 70~100 秒（加载 22B + 音频 VAE），热态约 7 秒。

### 5. LTX-2.3 多图参考表（场景 + 人物 · MSR v2 / Ingredients IC-LoRA · 4/8 步 · 576P/720P）

- 输入：使用「多图参考表（场景+人物）」模式连接 2~5 张图片：**第 1 张 = 场景/背景图，第 2~5 张 = 人物全身图（1~4 个人物）**。提示词里用「图1 / 图2 / 图3 / 背景」分别描述。
- 「参考算法」二选一：
  - **MSR v2（默认，推荐）**：多张图作为独立主体输入，不拼图；1~4 人物可用，3 人稳定性明显好于 Ingredients。采样步数默认 8 步，可选 4 步加速（约快 33%~40%，但脸部/纹理更软，适合预览）。
  - **Ingredients IC-LoRA**：自动把第 1 张场景图 + 后续人物图拼成与输出画幅一致的参考表（不再需要手动裁切或拼图）；每个角色格左侧为全身造型与服装，右侧自动裁出该角色的正面脸部特写，并按官方两段式（Reference Sheet Description / Target Description）整理提示词，解决此前只靠全身小图导致人脸跑偏的问题；速度快，适合 1~2 人；3 人以上容易丢角色；固定 8 步，忽略「4 步」选项。
- 依赖：
  - MSR v2：ltx-2.3-22b-distilled-1.1-Q3_K_M.gguf、MSR V2 LoRA「LTX-2.3/LTX-2.3-Licon-MSR-V2.safetensors」、ComfyUI-Licon-MSR 插件；4 步加速还会加载「ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors」。
  - Ingredients：ltx-2.3-22b-dev-Q3_K_M.gguf、蒸馏 LoRA 与「ltx-2.3-22b-ic-lora-ingredients-0.9.safetensors」；参考表模式内部会多生成 40 帧并裁掉模型开头的参考表过渡画面，成片时长与所选时长一致。
  - 脸部检测（MSR 脸部增强与 Ingredients 参考表）：FaceBoxMask 节点、face_yolov8m.pt、sam_vit_b_01ec64.pth、comfy-mtb；检测不到人脸时会报错，请更换清晰的正面人物全身图。
- 分辨率：默认 **576P（1024×576）**；可选 **720P（1280×720 请求，实际输出约 1280×704）**。
- 时长：4 / 5 / 6 / 8 秒；当前输出为无音轨视频。
- **人物脸部增强**（仅 MSR 引擎）：默认关闭；开启后工作流会自动从每张人物全身图检测人脸、裁出脸部/头肩特写，并把「左侧全身 + 右侧脸部特写」并排成一张主体参考图再送入 LiconMSR；同时自动在正面提示词前追加说明，告诉模型左侧是全身、右侧是脸部特写。Ingredients 参考表本身已内置每个角色的脸部特写，无需再开此开关。
- 提示词：默认中文；写清图1/图2/... 的服装、发型、道具和作用；建议中景/近景构图，3 人以上同框时避免过远全身景，否则最终画面中的脸部像素仍不足。Ingredients 会自动把提示词整理为「### Reference Sheet Description（参考表说明）」与「### Target Description（目标视频）」两段，并说明每个格子的角色与脸部特写位置。
`,
  rules: [
    {
      type: "input",
      field: "baseUrl",
      title: "ComfyUI 地址",
      value: "http://127.0.0.1:8188",
      validate: [{ required: true, message: "请填写 ComfyUI 服务地址" }],
    },
    {
      type: "input",
      field: "frameRate",
      title: "帧率（默认 24）",
      value: "24",
      validate: [{ required: true, message: "请填写帧率，推荐 24" }],
    },
  ] as const,
  models: [
    {
      id: "ltx23JointAV",
      label: "LTX-2.3 音画同出 (首帧/首尾帧/多帧锁定·4~8秒)",
      type: "video",
      mode: ["singleImage", "startEndRequired", "multiFrame"],
      audio: "optional",
      durationResolutionMap: [{ duration: [4, 5, 6, 8], resolution: ["1024x576", "832x480", "1280x720"] }],
      rules: [
        {
          type: "slider",
          field: "cfg",
          title: "CFG（1 = 蒸馏默认；>1 才启用负面提示词，耗时约翻倍）",
          value: 1,
          props: { min: 1, max: 4, step: 0.1 },
        },
        {
          type: "input",
          field: "negativePrompt",
          title: "负面提示词（仅 CFG > 1 时生效）",
          value: "",
          props: { type: "textarea", rows: 2 },
        },
        {
          type: "slider",
          field: "firstFrameStrength",
          title: "首帧强度（越低动作越大，0.7 = 默认）",
          value: 0.7,
          props: { min: 0.3, max: 0.9, step: 0.05 },
        },
        {
          type: "select",
          field: "fitMode",
          title: "参考图适配（画幅不一致时）",
          value: "auto",
          options: [
            { label: "自动匹配画幅（推荐）", value: "auto" },
            { label: "等比缩放 + 补边", value: "pad" },
            { label: "拉伸填满", value: "stretch" },
            { label: "裁剪填满（旧行为）", value: "crop" },
          ],
        },
      ],
    },
    {
      id: "ltx23MSR",
      label: "LTX-2.3 多图参考表 (场景+人物·MSR/Ingredients·576P/720P)",
      type: "video",
      mode: ["referenceSheet"],
      audio: false,
      durationResolutionMap: [{ duration: [4, 5, 6, 8], resolution: ["576P", "720P"] }],
      rules: [
        {
          type: "select",
          field: "referenceEngine",
          title: "参考算法（MSR v2 更适合多人；Ingredients 参考表内置每个角色的脸部特写，速度更快）",
          value: "msr",
          options: [
            { label: "MSR v2（场景+人物独立图·1~4人·推荐）", value: "msr" },
            { label: "Ingredients IC-LoRA（自动拼参考表·含脸部特写·更快·适合1~2人）", value: "ingredients" },
          ],
        },
        {
          type: "select",
          field: "steps",
          title: "采样步数（MSR 默认 8 步；4 步更快但脸部细节会变软；Ingredients 固定 8 步）",
          value: "8",
          options: [
            { label: "8 步（默认·质量优先）", value: "8" },
            { label: "4 步加速（MSR 引擎·更快·细节较软）", value: "4" },
          ],
        },
        {
          type: "switch",
          field: "faceEnhance",
          title: "人物脸部增强（仅 MSR 引擎生效：自动从全身图裁脸部特写并与全身图并排输入；Ingredients 参考表默认自带每个角色的脸部特写）",
          value: false,
        },
      ],
    },
    {
      id: "ltx23A2V",
      label: "LTX-2.3 音驱口型 (外部配音·5秒)",
      type: "video",
      mode: ["singleImage"],
      audio: "optional",
      durationResolutionMap: [{ duration: [4, 5, 6], resolution: ["1024x576", "1280x720"] }],
      rules: [
        {
          type: "slider",
          field: "cfg",
          title: "CFG（1 = 蒸馏默认；>1 才启用负面提示词，耗时约翻倍）",
          value: 1,
          props: { min: 1, max: 4, step: 0.1 },
        },
        {
          type: "input",
          field: "negativePrompt",
          title: "负面提示词（仅 CFG > 1 时生效）",
          value: "",
          props: { type: "textarea", rows: 2 },
        },
        {
          type: "slider",
          field: "firstFrameStrength",
          title: "首帧强度（越低动作越大，0.7 = 默认；只作用于第 1 张图）",
          value: 0.7,
          props: { min: 0.3, max: 0.9, step: 0.05 },
        },
        {
          type: "select",
          field: "fitMode",
          title: "参考图适配（画幅不一致时）",
          value: "auto",
          options: [
            { label: "自动匹配画幅（推荐）", value: "auto" },
            { label: "等比缩放 + 补边", value: "pad" },
            { label: "拉伸填满", value: "stretch" },
            { label: "裁剪填满（旧行为）", value: "crop" },
          ],
        },
      ],
    },
    {
      id: "ltx23ICLoRA",
      label: "LTX-2.3 IC-LoRA 姿态+参考表 (5秒)",
      type: "video",
      mode: [["imageReference:2", "videoReference:1"]],
      audio: "optional",
      durationResolutionMap: [{ duration: [5], resolution: ["704x384", "768x448"] }],
      rules: [
        {
          type: "slider",
          field: "cfg",
          title: "CFG（1 = 蒸馏默认；>1 才启用负面提示词，耗时约翻倍）",
          value: 1,
          props: { min: 1, max: 4, step: 0.1 },
        },
        {
          type: "input",
          field: "negativePrompt",
          title: "负面提示词（仅 CFG > 1 时生效）",
          value: "",
          props: { type: "textarea", rows: 2 },
        },
        {
          type: "select",
          field: "identitySource",
          title: "身份来源",
          value: "composite",
          options: [
            { label: "参考表 + 首帧（同角色，推荐）", value: "composite" },
            { label: "只参考表", value: "sheet" },
          ],
        },
      ],
    },
    {
      id: "ltx23T2A",
      label: "LTX-2.3 音频生成 (T2A·人声+环境声·3~30秒)",
      type: "audio",
      rules: [
        {
          type: "slider",
          field: "duration",
          title: "时长（秒，3–30；实际输出按 4 帧量化）",
          value: 5,
          props: { min: 3, max: 30, step: 0.1 },
        },
      ],
    },
  ],
  async generateVideo(this: Context, request: VideoRequest): Promise<MediaAsset[]> {
    this.signal?.throwIfAborted();

    const baseUrl = (this.config.baseUrl || "").trim().replace(/\/+$/, "");
    if (!baseUrl) throw new Error("请填写 ComfyUI 地址");
    if (!URL.canParse(baseUrl)) throw new Error("ComfyUI 地址格式无效");
    if (!request.prompt?.trim()) throw new Error("提示词不能为空");
    let prompt = sanitizePositivePrompt(request.prompt);
    if (request.model !== "ltx23JointAV" && request.model !== "ltx23A2V"
      && request.model !== "ltx23ICLoRA" && request.model !== "ltx23MSR") {
      throw new Error("未知模型：" + request.model);
    }

    const isA2V = request.model === "ltx23A2V";
    const isICLoRA = request.model === "ltx23ICLoRA";
    const isJointAV = request.model === "ltx23JointAV";
    const isMSR = request.model === "ltx23MSR";
    const msrEngine = isMSR && request.other?.referenceEngine === "ingredients" ? "ingredients" : "msr";
    // 多图参考表（场景+人物）：MSR v2 走独立主体槽位，Ingredients IC-LoRA 走自动拼参考表
    const isSheet = isMSR && msrEngine === "ingredients";
    const msrSteps: 4 | 8 = Number(request.other?.steps) === 4 ? 4 : 8;
    const msrFaceEnhance = isMSR && !isSheet && (
      request.other?.faceEnhance === true
      || request.other?.faceEnhance === "true"
      || request.other?.faceEnhance === 1
      || request.other?.faceEnhance === "1"
    );
    if (isMSR && msrFaceEnhance) prompt = `${MSR_FACE_ENHANCE_PROMPT}\n${prompt}`;
    // 生成模式：singleImage=首帧、startEndRequired=首尾帧、referenceSheet=多图参考表（场景+人物）、
    // multiFrame=多帧锁定（2~8 张图按时间轴锁定，不是参考表）
    const isMultiFrame = isJointAV && request.mode === "multiFrame";
    const multiFrameImages: MediaInput[] = isMultiFrame
      ? (request.images?.length ? request.images : [request.firstFrame, request.lastFrame].filter(Boolean) as MediaInput[])
      : [];
    const sheetImages: MediaInput[] = isSheet
      ? (request.images?.length ? request.images : [request.firstFrame, request.lastFrame].filter(Boolean) as MediaInput[])
      : [];
    const msrImages: MediaInput[] = isMSR ? (request.images ?? []) : [];
    if (isSheet) prompt = buildIngredientsPrompt(prompt, sheetImages.length - 1);
    const identitySource = String(request.other?.identitySource ?? "composite");
    const cfg = clampCfg(request.other?.cfg);
    // CFG=1 时采样跳过无条件分支，负面提示词按空处理，避免“写了却没生效”的误解
    const negativeText = cfg > 1 && typeof request.other?.negativePrompt === "string"
      ? request.other.negativePrompt.trim()
      : "";
    const firstFrameStrength = clampFirstFrameStrength(request.other?.firstFrameStrength);
    const icloraImages = request.images ?? [];
    const icloraVideos = request.videos ?? [];
    const icloraSheet = icloraImages[0];
    const icloraFirst = icloraImages[1] ?? request.firstFrame;

    const refImage = isICLoRA || isSheet || isMultiFrame || isMSR ? undefined : request.firstFrame ?? request.images?.[0];
    if (!isICLoRA && !isSheet && !isMultiFrame && !isMSR && !refImage) throw new Error("LTX-2.3 需要提供一张起始图（首帧）");

    if (isMSR) {
      if (request.mode !== "referenceSheet") {
        throw new Error("MSR 模型只支持参考表模式：第 1 张为场景/背景图，第 2~5 张为人物全身图");
      }
      if (msrImages.length < 2 || msrImages.length > 5) {
        throw new Error("多图参考表需要 2~5 张参考图：第 1 张场景图 + 1~4 张人物全身图");
      }
      if (request.videos?.length) throw new Error("MSR 模型只接收图片，不接收参考视频");
      if (request.audios?.length) throw new Error("MSR 模型当前不接收外部音频，输出为无音轨视频");
      if (request.duration !== undefined && (request.duration < 4 || request.duration > 8)) {
        throw new Error("MSR 模型支持 4~8 秒");
      }
      if (request.resolution && !["576P", "576p", "1024x576", "720P", "720p", "1280x720"].includes(String(request.resolution))) {
        throw new Error("MSR 模型支持 576P / 720P");
      }
    } else if (isICLoRA) {
      if (identitySource !== "composite" && identitySource !== "sheet") {
        throw new Error("IC-LoRA 身份来源无效，请选择“参考表 + 首帧”或“只参考表”");
      }
      if (identitySource === "composite") {
        if (!icloraSheet || !icloraFirst) throw new Error("组合模式需要 2 张图：第 1 张参考表，第 2 张首帧（同一角色）");
        if (icloraImages.length > 2) throw new Error("IC-LoRA 组合模式最多接收 2 张图");
      } else {
        if (!icloraSheet) throw new Error("参考表模式需要第 1 张图作为参考表");
        if (icloraImages.length > 1 || request.firstFrame) throw new Error("参考表模式只接收 1 张图；要组合首帧请切换身份来源");
      }
      if (icloraVideos.length !== 1) throw new Error("IC-LoRA 需要且只支持 1 段参考视频（动作来源）");
      if (request.audios?.length) throw new Error("IC-LoRA 不支持外部配音，音轨由模型生成");
      if (request.lastFrame) throw new Error("IC-LoRA 不支持尾帧输入");
      if (request.duration !== undefined && Math.abs(request.duration - 5) > 0.01) throw new Error("IC-LoRA 当前只支持 5 秒");
      if (request.resolution && !["704x384", "768x448"].includes(request.resolution)) throw new Error("IC-LoRA 当前只支持 704×384 或 768×448");
    } else if (isMultiFrame) {
      if (multiFrameImages.length < 2 || multiFrameImages.length > 8) {
        throw new Error("多帧锁定需要 2~8 张关键帧图片");
      }
      if (request.videos?.length) throw new Error("多帧锁定只接收图片，不接收参考视频");
      if (request.audios?.length) throw new Error("多帧锁定不支持外部配音，音轨由模型生成");
      if (request.duration !== undefined && (request.duration < 4 || request.duration > 8)) {
        throw new Error("多帧锁定支持 4~8 秒");
      }
      if (request.resolution && !["832x480", "1024x576", "1280x720", "720p"].includes(request.resolution)) {
        throw new Error("多帧锁定支持 832×480 / 1024×576 / 1280×720");
      }
    } else if (isSheet) {
      if (sheetImages.length < 1 || sheetImages.length > 8) throw new Error("参考表模式需要 1~8 张参考图");
      if (request.videos?.length) throw new Error("参考表模式只接收图片，不接收参考视频");
      if (request.audios?.length) throw new Error("参考表模式不支持外部配音，音轨由模型生成");
      if (request.duration !== undefined && (request.duration < 4 || request.duration > 8)) throw new Error("参考表模式支持 4~8 秒");
      if (request.resolution && !["832x480", "1024x576", "1280x720", "720p"].includes(request.resolution)) throw new Error("参考表模式支持 832×480 / 1024×576 / 1280×720");
    } else {
      if (isJointAV && request.mode === "referenceSheet") {
        throw new Error("音画同出的参考表模式已迁移到模型 LTX-2.3 多图参考表（场景+人物）(ltx23MSR)");
      }
      if (isA2V && !request.audios?.length) {
        throw new Error("音驱口型需要提供配音音频");
      }
    }

    const signal = AbortSignal.any([
      AbortSignal.timeout(30 * 60_000),
      ...(this.signal ? [this.signal] : []),
    ]);

    // 1) 上传输入素材（ComfyUI 的 /upload/image 接受任意类型，按扩展名识别）
    const uploadImage = (input: MediaInput, tag = "start") =>
      uploadFile(this, baseUrl, signal, input, tag);

    let imageName: string | undefined;
    let lastFrameName: string | undefined;
    let audioName: string | undefined;
    let refSheetName: string | undefined;
    let refVideoName: string | undefined;
    let firstFrameName: string | undefined;
    const sheetNames: string[] = [];
    const multiFrameNames: string[] = [];
    const msrNames: string[] = [];

    if (isMSR && !isSheet) {
      for (let i = 0; i < msrImages.length; i++) {
        msrNames.push(await uploadImage(msrImages[i]!, i === 0 ? "msr_bg" : `msr_sub${i}`));
      }
    } else if (isMultiFrame) {
      for (let i = 0; i < multiFrameImages.length; i++) {
        multiFrameNames.push(await uploadImage(multiFrameImages[i]!, `key${i}`));
      }
    } else if (isSheet) {
      for (let i = 0; i < sheetImages.length; i++) {
        sheetNames.push(await uploadImage(sheetImages[i]!, `sheet${i + 1}`));
      }
    } else if (isICLoRA) {
      if (identitySource === "composite") {
        refSheetName = await uploadFile(this, baseUrl, signal, icloraSheet!, "refsheet");
        firstFrameName = await uploadFile(this, baseUrl, signal, icloraFirst!, "first");
      } else {
        const sourceName = await uploadFile(this, baseUrl, signal, icloraSheet!, "refsheet");
        refSheetName = sourceName;
        firstFrameName = sourceName;
      }
      refVideoName = await uploadFile(this, baseUrl, signal, icloraVideos[0]!, "refvideo");
    } else {
      imageName = await uploadImage(refImage!, "start");
      if (request.lastFrame) lastFrameName = await uploadImage(request.lastFrame, "end");
      if (isA2V) audioName = await uploadFile(this, baseUrl, signal, request.audios![0]!, "voice");
    }

    // 2) 构造工作流（深拷贝，避免并发互相覆盖）
    const fps = clampFrameRate(this.config.frameRate);
    const target = resolutionToVideoSize(request.resolution, request.duration);
    let { width, height } = target;
    const { length } = target;

    // 参考图适配：默认按图片比例重算输出尺寸，避免画幅不一致时把画面裁掉
    const fitMode = String(request.other?.fitMode ?? "auto");
    // 参考表是拼图、多帧锁定是时间轴关键帧、MSR 是独立主体参考，输出画幅都沿用所选分辨率
    const fitSource = isSheet || isMultiFrame || isMSR ? undefined : refImage;
    if (!isICLoRA && fitMode === "auto" && fitSource && fitSource.type !== "url") {
      const dims = imageDimensions(toBytes(fitSource).bytes);
      if (dims) ({ width, height } = matchImageAspect(dims, target.width, target.height));
    }

    const workflow = JSON.parse(JSON.stringify(
      isMSR && !isSheet ? buildMSRWorkflow(width, height, length, msrNames[0]!, msrNames.slice(1), msrSteps, msrFaceEnhance)
        : isICLoRA ? buildICLoRAWorkflow()
        : isMultiFrame ? buildMultiFrameWorkflow(
          multiFrameNames,
          buildKeyframeIndices(multiFrameNames.length, length),
          length,
          width,
          height,
          // 多帧锁定默认裁剪填满：输入关键帧与输出画幅不一致时不再补黑边。
          // 需要保留整张图时，用户仍可在「参考图适配」里显式选择“等比缩放 + 补边”。
          fitMode === "auto" ? "crop" : fitMode,
        )
        : isSheet ? buildJointAVSheetWorkflow(width, height, length + SHEET_PREROLL_FRAMES)
        : isA2V ? buildA2VWorkflow()
        : buildJointAVWorkflow(),
    )) as Record<string, any>;

    // 3) 注入参数
    const seed = Math.floor(Math.random() * 2 ** 31);

    if (isMSR && !isSheet) {
      workflow["2"].inputs.text = prompt;
      workflow["3"].inputs.text = MSR_NEGATIVE;
      workflow["15"].inputs.frame_rate = fps;
      workflow["16"].inputs.noise_seed = seed;
      workflow["24"].inputs.frame_rate = fps;
    } else if (isICLoRA) {
      const small = request.resolution === "704x384";
      const icWidth = small ? 704 : 768;
      const icHeight = small ? 384 : 448;
      workflow["3059"].inputs.width = icWidth;
      workflow["3059"].inputs.height = icHeight;
      workflow["5028"].inputs["resize_type.width"] = icWidth;
      workflow["5028"].inputs["resize_type.height"] = icHeight;
      workflow["5035"].inputs.width = icWidth;
      workflow["5035"].inputs.height = icHeight;
      workflow["5001"].inputs.file = refVideoName!;          // 参考视频
      workflow["1002"].inputs.image = refSheetName!;         // 参考表
      workflow["2004"].inputs.image = firstFrameName!;       // 首帧（组合模式用）
      workflow["5019"].inputs.value = true;                  // 参考表模式
      if (identitySource === "composite") {
        workflow["5080"] = {
          class_type: "ImagePrepForICLora",
          inputs: {
            reference_image: ["1002", 0],
            latent_image: ["2004", 0],
            output_width: icWidth,
            output_height: icHeight,
            border_width: 8,
          },
        };
        workflow["1004"].inputs.image = ["5080", 0];
      }
      workflow["2483"].inputs.text = prompt;         // 正面提示词
      workflow["2612"].inputs.text = negativeText;
      workflow["4828"].inputs.cfg = cfg;
      workflow["4832"].inputs.noise_seed = seed;
      workflow["4852"].inputs.filename_prefix = "toonflow_ltx23_iclora";
    } else if (isMultiFrame) {
      workflow["2"].inputs.text = prompt;
      workflow["3"].inputs.text = negativeText;
      workflow["19"].inputs.cfg = cfg;
      workflow["15"].inputs.frame_rate = fps;
      workflow["16"].inputs.noise_seed = seed;
      workflow["24"].inputs.frame_rate = fps;
    } else if (isSheet) {
      workflow["2"].inputs.text = prompt;
      workflow["3"].inputs.text = negativeText;
      workflow["19"].inputs.cfg = cfg;
      workflow["15"].inputs.frame_rate = fps;
      workflow["16"].inputs.noise_seed = seed;
      workflow["24"].inputs.frame_rate = fps;
      // Ingredients：按输出画幅排版 —— 第 1 格场景 + 每个角色「左全身、右脸部特写」
      const sheetRef = buildIngredientsSheet(workflow, width, height, length + SHEET_PREROLL_FRAMES, sheetNames);
      workflow["1004"].inputs.image = sheetRef;
      delete workflow["1002"];
    } else if (isA2V) {
      // A2V：音频驱动，画面围绕给定音轨生成
      workflow["10"].inputs.audio = audioName!;              // LoadAudio
      workflow["11"].inputs.duration = length / fps;         // TrimAudioDuration
      workflow["15"].inputs.image = imageName;               // LoadImage
      workflow["16"] = resizeImageNode(fitMode, ["15", 0], width, height);
      workflow["17"].inputs.width = width;                   // EmptyLTXVLatentVideo
      workflow["17"].inputs.height = height;
      workflow["17"].inputs.length = length;
      workflow["7"].inputs.text = prompt;            // 正面提示词
      workflow["8"].inputs.text = negativeText;
      workflow["23"].inputs.cfg = cfg;
      workflow["18"].inputs["num_images.strength_1"] = firstFrameStrength;
      workflow["9"].inputs.frame_rate = fps;                 // LTXVConditioning
      workflow["20"].inputs.noise_seed = seed;               // RandomNoise
      workflow["27"].inputs.frame_rate = fps;                // VHS_VideoCombine
    } else {
      workflow["9"].inputs.image = imageName;                // LoadImage
      workflow["10"] = resizeImageNode(fitMode, ["9", 0], width, height);
      workflow["11"].inputs.width = width;                   // EmptyLTXVLatentVideo
      workflow["11"].inputs.height = height;
      workflow["11"].inputs.length = length;
      workflow["13"].inputs.frames_number = length;          // LTXVEmptyLatentAudio
      workflow["13"].inputs.frame_rate = fps;
      workflow["2"].inputs.text = prompt;            // 正面提示词
      workflow["3"].inputs.text = negativeText;              // 负面提示词（仅 CFG > 1 生效）
      workflow["19"].inputs.cfg = cfg;
      workflow["12"].inputs["num_images.strength_1"] = firstFrameStrength;
      workflow["15"].inputs.frame_rate = fps;                // LTXVConditioning
      workflow["16"].inputs.noise_seed = seed;               // RandomNoise
      workflow["24"].inputs.frame_rate = fps;                // VHS_VideoCombine
      // 尾帧：第 2 张图钉在最后一帧，首尾都能对上
      if (lastFrameName) {
        workflow["30"] = { class_type: "LoadImage", inputs: { image: lastFrameName } };
        workflow["31"] = resizeImageNode(fitMode, ["30", 0], width, height);
        workflow["12"].inputs["num_images"] = "2";
        workflow["12"].inputs["num_images.strength_2"] = 0.85;
        workflow["12"].inputs["num_images.image_2"] = ["31", 0];
        workflow["12"].inputs["num_images.index_2"] = length - 1;
      }
    }

    // generateAudio === false 时不合成音轨（只出画面）
    if (request.generateAudio === false) {
      if (isICLoRA) {
        delete workflow["4849"].inputs.audio;
      } else {
        const outId = isA2V ? "27" : "24";
        delete workflow[outId].inputs.audio;
      }
    }

    // 4) 提交
    const clientId = "toonflow_" + Math.random().toString(36).slice(2, 10);
    const submitRes = await this.tool.fetch(`${baseUrl}/prompt`, {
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
    // ComfyUI 正常时也返回 node_errors: {}，只有非空才是真错误
    if (submitData?.node_errors && Object.keys(submitData.node_errors).length > 0) {
      throw new Error("工作流校验失败：" + JSON.stringify(submitData.node_errors).slice(0, 500));
    }
    const promptId = submitData?.prompt_id;
    if (!promptId) throw new Error("ComfyUI 未返回任务 ID");

    // 5) 轮询
    const output = await waitForCompletion(this, baseUrl, promptId, signal);

    // 6) 取回视频（取最后一个候选）
    let media: MediaAsset | undefined;
    for (const nodeOutput of Object.values(output.outputs || {}) as Array<Record<string, unknown>>) {
      const candidates: Array<Record<string, unknown>> = [];
      for (const key of ["gifs", "videos", "images"]) {
        const arr = nodeOutput[key];
        if (Array.isArray(arr)) candidates.push(...(arr as Array<Record<string, unknown>>));
      }
      for (const c of candidates) {
        if (!c?.filename) continue;
        if (!/\.(mp4|webm|gif|mov)$/i.test(String(c.filename))) continue;
        const q = new URLSearchParams({
          filename: String(c.filename),
          subfolder: String(c.subfolder ?? ""),
          type: String(c.type ?? "output"),
        });
        const res = await this.tool.fetch(`${baseUrl}/view?${q.toString()}`, { signal });
        if (!res.ok) throw new Error(`取回结果失败，HTTP ${res.status}`);
        const buf = new Uint8Array(await res.arrayBuffer());
        const mime = /\.webm$/i.test(String(c.filename)) ? "video/webm"
          : /\.gif$/i.test(String(c.filename)) ? "image/gif"
          : "video/mp4";
        media = { mediaType: "video", type: "binary", data: buf, mimeType: mime };
        break;
      }
      if (media) break;
    }
    if (!media) throw new Error("ComfyUI 未返回视频文件");

    signal.throwIfAborted();
    return [media];
  },

  async generateAudio(this: Context, request: AudioRequest): Promise<MediaAsset[]> {
    this.signal?.throwIfAborted();
    const baseUrl = (this.config.baseUrl || "").trim().replace(/\/+$/, "");
    if (!baseUrl) throw new Error("请填写 ComfyUI 地址");
    if (!URL.canParse(baseUrl)) throw new Error("ComfyUI 地址格式无效");
    const promptText = request.prompt?.trim() ?? "";
    const inputText = request.text?.trim() ?? "";
    // Toonflow 音频节点会把提示词映射到 text；T2A 直接使用，不再自动包“台词：”，
    // 否则任何环境声描述都会被模型当成台词朗读。需要台词时在提示词里自行用引号写。
    const raw = [promptText, inputText].filter(Boolean).join("\n");
    if (!raw) throw new Error("音频提示词不能为空");
    const prompt = sanitizePositivePrompt(raw);
    const seconds = clampSeconds(request.other?.duration, 5, 3, 30);
    // 对齐 Wan2.2 的 T2A：24fps、4n+1 帧
    const frames = Math.max(25, Math.round((Math.round(seconds * 24) - 1) / 4) * 4 + 1);
    const workflow = buildT2AAudioWorkflow(prompt, frames);

    const signal = AbortSignal.any([
      AbortSignal.timeout(30 * 60_000),
      ...(this.signal ? [this.signal] : []),
    ]);

    const clientId = "toonflow_" + Math.random().toString(36).slice(2, 10);
    const submitRes = await this.tool.fetch(`${baseUrl}/prompt`, {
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

    const output = await waitForCompletion(this, baseUrl, promptId, signal);
    let media: MediaAsset | undefined;
    for (const nodeOutput of Object.values(output.outputs || {}) as Array<Record<string, unknown>>) {
      const candidates: Array<Record<string, unknown>> = [];
      for (const key of ["audio", "audios"]) {
        const arr = nodeOutput[key];
        if (Array.isArray(arr)) candidates.push(...(arr as Array<Record<string, unknown>>));
      }
      for (const c of candidates) {
        if (!c?.filename) continue;
        const name = String(c.filename);
        if (!/\.(flac|wav|mp3|ogg|m4a|aac)$/i.test(name)) continue;
        const q = new URLSearchParams({
          filename: name,
          subfolder: String(c.subfolder ?? ""),
          type: String(c.type ?? "output"),
        });
        const res = await this.tool.fetch(`${baseUrl}/view?${q.toString()}`, { signal });
        if (!res.ok) throw new Error(`取回音频失败，HTTP ${res.status}`);
        const buf = new Uint8Array(await res.arrayBuffer());
        const mime = /\.wav$/i.test(name) ? "audio/wav"
          : /\.mp3$/i.test(name) ? "audio/mpeg"
          : /\.ogg$/i.test(name) ? "audio/ogg"
          : /\.m4a$/i.test(name) ? "audio/mp4"
          : /\.aac$/i.test(name) ? "audio/aac"
          : "audio/flac";
        media = { mediaType: "audio", type: "binary", data: buf, mimeType: mime };
        break;
      }
      if (media) break;
    }
    if (!media) throw new Error("ComfyUI 未返回音频文件");
    signal.throwIfAborted();
    return [media];
  },
};

/** 帧率限制到 24（LTX-2.3 蒸馏配方按 24fps 训练） */
function clampFrameRate(value?: string | number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 24;
  return Math.min(30, Math.max(16, Math.round(n)));
}

/** CFG：1 为蒸馏默认，允许动态调到 1~4；>1 时每步跑正负两次模型，耗时约翻倍 */
function clampCfg(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.min(4, Math.max(1, Math.round(n * 100) / 100));
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** T2A 时长：允许 3~30 秒之间按 0.1 秒指定，帧数随后按 4 帧网格量化 */
function clampSeconds(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n * 10) / 10));
}

/** LTX-2.3 音频独有（T2A）：提示词 → 一条人声/环境声音轨 */
function buildT2AAudioWorkflow(prompt: string, frames: number): Record<string, any> {
  const lora = "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors";
  return {
    "9001": { class_type: "DualCLIPLoader", inputs: {
      clip_name1: "gemma_3_12B_it_fp4_mixed.safetensors",
      clip_name2: "ltx-2.3-22b-dev_embeddings_connectors.safetensors", type: "ltxv" } },
    "9002": { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["9001", 0] } },
    "9003": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["9001", 0] } },
    "9004": { class_type: "UnetLoaderGGUF", inputs: { unet_name: "ltx-2.3-22b-dev-Q3_K_M.gguf" } },
    // 对齐 Wan2.2 的 attachT2AAudio：两次 advanced LoRA（视频 + 音频分支）。
    "9005": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["9004", 0], lora_name: lora, strength_model: 0.75,
      video: 1.0, video_to_audio: 0.0, audio: 0.0, audio_to_video: 0.0, other: 1.0 } },
    "9006": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["9005", 0], lora_name: lora, strength_model: 1.0,
      video: 0.0, video_to_audio: 1.0, audio: 1.0, audio_to_video: 1.0, other: 1.0 } },
    "9007": { class_type: "LTXVAudioOnlyModel", inputs: { model: ["9006", 0] } },
    "9008": { class_type: "LTXVAudioVAELoader", inputs: {
      ckpt_name: "ltx-2-3-22b-audio_vae.safetensors" } },
    "9009": { class_type: "LTXVEmptyLatentAudio", inputs: {
      frames_number: frames, frame_rate: 24, batch_size: 1, audio_vae: ["9008", 0] } },
    "9010": { class_type: "LTXVAudioOnlyEmptyVideoLatent", inputs: {} },
    "9011": { class_type: "LTXVConcatAVLatent", inputs: {
      video_latent: ["9010", 0], audio_latent: ["9009", 0] } },
    "9012": { class_type: "LTXVConditioning", inputs: {
      positive: ["9002", 0], negative: ["9003", 0], frame_rate: 24 } },
    "9013": { class_type: "RandomNoise", inputs: { noise_seed: Math.floor(Math.random() * 2 ** 31) } },
    "9014": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler_ancestral" } },
    "9015": { class_type: "ManualSigmas", inputs: {
      sigmas: "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0" } },
    "9016": { class_type: "CFGGuider", inputs: {
      model: ["9007", 0], positive: ["9012", 0], negative: ["9012", 1], cfg: 1.0 } },
    "9017": { class_type: "SamplerCustomAdvanced", inputs: {
      noise: ["9013", 0], guider: ["9016", 0], sampler: ["9014", 0],
      sigmas: ["9015", 0], latent_image: ["9011", 0] } },
    "9018": { class_type: "LTXVSeparateAVLatent", inputs: { av_latent: ["9017", 0] } },
    "9019": { class_type: "LTXVAudioVAEDecode", inputs: {
      samples: ["9018", 1], audio_vae: ["9008", 0] } },
    "9020": { class_type: "SaveAudio", inputs: {
      audio: ["9019", 0], filename_prefix: "toonflow_ltx23_t2a" } },
  };
}

/** 正面提示词里不能出现否定句：模型会把“不要字幕”当成“字幕”来画 */
function sanitizePositivePrompt(prompt: string): string {
  const negative = /(不要|不能|禁止|避免|切勿|不得|无需|无须|别让|别再|没有|不出现|不写|不加|去掉|移除|删除|\bno\b|\bwithout\b|\bavoid\b|\bnever\b|\bdon't\b|\bdo not\b)/i;
  const banned = /(字幕|水印|文字|标题|logo|subtitle|caption|watermark)/i;
  // 引号里的台词不参与拆分，避免把台词里的逗号、句号改掉
  const quoted: string[] = [];
  const shielded = prompt.replace(/[“"]([^”"]*)[”"]/g, (match) => {
    quoted.push(match);
    return `\u0001${quoted.length - 1}\u0001`;
  });
  let result = "";
  for (const [, body, delimiter] of shielded.matchAll(/([^，,。；;！!？?\n]+)([，,。；;！!？?\n]*)/g)) {
    if (!negative.test(body ?? "") && !banned.test(body ?? "")) result += `${body ?? ""}${delimiter ?? ""}`;
  }
  result = result.replace(/\u0001(\d+)\u0001/g, (_, index) => quoted[Number(index)] ?? "").trim().replace(/[，,；;]+$/, "");
  if (!result) throw new Error("正面提示词不能只写否定内容（如“不要字幕”），请描述要出现的画面");
  return result;
}

/** 首帧强度：越低人物动作幅度越大，也越容易漂背景/服装；0.7 为工作流默认 */
function clampFirstFrameStrength(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0.7;
  return Math.min(0.95, Math.max(0.1, Math.round(n * 100) / 100));
}

/** 多帧关键帧索引：首帧 0、尾帧 totalFrames-1，中间按数量自动均分 */
function buildKeyframeIndices(count: number, totalFrames: number): number[] {
  const last = Math.max(1, totalFrames - 1);
  if (count <= 2) return [0, last];
  return Array.from({ length: count }, (_, i) => Math.round((i * last) / (count - 1)));
}

/** 读图片宽高（PNG / JPEG / WebP / GIF），读不出来返回 null */
function imageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (start: number) => String.fromCharCode(bytes[start]!, bytes[start + 1]!,
    bytes[start + 2]!, bytes[start + 3]!);

  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes.length > 10 && ascii(0) === "GIF8") {
    return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (bytes.length > 30 && ascii(0) === "RIFF" && ascii(8) === "WEBP") {
    const chunk = ascii(12);
    if (chunk === "VP8X") {
      return {
        width: 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)),
        height: 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)),
      };
    }
    if (chunk === "VP8 ") {
      return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
    }
    if (chunk === "VP8L") {
      const bits = view.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i++; continue; }
      const marker = bytes[i + 1]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const isSof = marker >= 0xc0 && marker <= 0xcf
        && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isSof) {
        return {
          width: (bytes[i + 7]! << 8) | bytes[i + 8]!,
          height: (bytes[i + 5]! << 8) | bytes[i + 6]!,
        };
      }
      i += 2 + ((bytes[i + 2]! << 8) | bytes[i + 3]!);
    }
  }
  return null;
}

/** 按参考图比例重算输出尺寸：像素总量取所选档位，宽高对齐 32 */
function matchImageAspect(
  source: { width: number; height: number },
  budgetWidth: number,
  budgetHeight: number,
): { width: number; height: number } {
  const budget = budgetWidth * budgetHeight;
  const ratio = source.width / source.height;
  const snap = (value: number) => Math.max(128, Math.round(value / 32) * 32);
  return { width: snap(Math.sqrt(budget * ratio)), height: snap(Math.sqrt(budget / ratio)) };
}

/**
 * 参考图适配节点。
 * auto = 输出尺寸已按参考图比例算好，直接等比缩放到目标尺寸；
 * pad  = 等比缩放后补边（边缘像素延展，不裁剪不拉伸）；
 * stretch = 拉伸填满；crop = 裁剪填满（旧行为）。
 */
function resizeImageNode(
  mode: string,
  image: [string, number],
  width: number,
  height: number,
): Record<string, any> {
  if (mode === "crop") {
    return { class_type: "ResizeImageMaskNode", inputs: {
      input: image, resize_type: "scale dimensions",
      "resize_type.width": width, "resize_type.height": height,
      "resize_type.crop": "center", scale_method: "lanczos",
    } };
  }
  return { class_type: "ImageResizeKJv2", inputs: {
    image, width, height, upscale_method: "lanczos",
    keep_proportion: mode === "pad" ? "pad_edge" : "stretch",
    pad_color: "0, 0, 0", crop_position: "center", divisible_by: 32,
  } };
}

/** 裁出人物脸部/头肩特写（YOLO/SAM 检测，512×512）；返回原图与脸部裁剪节点引用 */
function addFaceCrop(
  workflow: Record<string, any>,
  name: string,
  base: number,
): { load: [string, number]; face: [string, number] } {
  const loadId = String(base);
  const maskId = String(base + 1);
  const bboxId = String(base + 2);
  const forceId = String(base + 3);
  const cropId = String(base + 4);
  workflow[loadId] = { class_type: "LoadImage", inputs: { image: name } };
  workflow[maskId] = { class_type: "FaceBoxMask", inputs: {
    image: [loadId, 0],
    face_index: 1,
    expand: 12,
    bbox_model: "bbox/face_yolov8m.pt",
    sam_model: "sam_vit_b_01ec64.pth",
  } };
  workflow[bboxId] = { class_type: "Bbox From Mask (mtb)", inputs: { mask: [maskId, 0], invert: false } };
  workflow[forceId] = { class_type: "BBox Force Dimensions (mtb)", inputs: {
    bbox: [bboxId, 0],
    width: 512,
    height: 512,
    constrain_to_image: true,
    image: [loadId, 0],
  } };
  workflow[cropId] = { class_type: "Crop (mtb)", inputs: { image: [loadId, 0], bbox: [forceId, 0] } };
  return { load: [loadId, 0], face: [cropId, 0] };
}

function ingredientsLayout(charCount: number): { cols: number; rows: number } {
  return charCount === 1
    ? { cols: 2, rows: 1 }
    : charCount <= 3
      ? { cols: 2, rows: 2 }
      : { cols: 3, rows: 2 };
}

/** Ingredients 参考表：按输出画幅（无拉伸）排版，第 1 格场景 + 每个角色「左全身、右脸部特写」 */
function buildIngredientsSheet(
  workflow: Record<string, any>,
  width: number,
  height: number,
  totalFrames: number,
  imageNames: string[],
): [string, number] {
  const charCount = imageNames.length - 1;
  const { cols, rows } = ingredientsLayout(charCount);
  const canvasW = Math.max(64, Math.floor(width / 32) * 32);
  const canvasH = Math.max(64, Math.floor(height / 32) * 32);
  const padding = 4;
  const cellW = Math.floor((canvasW - padding * (cols - 1)) / cols);
  const cellH = Math.floor((canvasH - padding * (rows - 1)) / rows);

  workflow["2000"] = { class_type: "EmptyImage", inputs: {
    width: canvasW, height: canvasH, batch_size: 1, color: 0,
  } };
  let dest: [string, number] = ["2000", 0];
  let compositeIndex = 0;
  const addPanel = (source: [string, number], x: number, y: number) => {
    const id = String(3000 + compositeIndex++);
    workflow[id] = { class_type: "ImageCompositeMasked", inputs: {
      destination: dest, source, x, y, resize_source: false,
    } };
    dest = [id, 0];
  };

  // 第 1 格：场景/背景
  workflow["2100"] = { class_type: "LoadImage", inputs: { image: imageNames[0] } };
  workflow["2101"] = { class_type: "ResizeAndPadImage", inputs: {
    image: ["2100", 0], target_width: cellW, target_height: cellH,
    padding_color: "black", interpolation: "lanczos",
  } };
  addPanel(["2101", 0], 0, 0);

  // 后续格子：每个角色左侧全身造型 + 右侧脸部特写，按先行后列排列
  for (let i = 0; i < charCount; i++) {
    const base = 2300 + i * 30;
    const { load, face } = addFaceCrop(workflow, imageNames[i + 1]!, base);
    const bodyW = Math.max(64, Math.round(Math.min(cellW * 0.44, cellH * 0.62)));
    const gutter = Math.max(4, Math.round(cellW * 0.012));
    const rightW = cellW - bodyW - gutter;
    const faceSize = Math.max(64, Math.min(rightW, cellH - gutter * 2));
    const bodyResizeId = String(base + 5);
    const faceResizeId = String(base + 6);
    workflow[bodyResizeId] = { class_type: "ResizeAndPadImage", inputs: {
      image: load, target_width: bodyW, target_height: cellH,
      padding_color: "black", interpolation: "lanczos",
    } };
    workflow[faceResizeId] = { class_type: "ResizeAndPadImage", inputs: {
      image: face, target_width: faceSize, target_height: faceSize,
      padding_color: "black", interpolation: "lanczos",
    } };
    const cellIndex = i + 1;
    const cellX = (cellIndex % cols) * (cellW + padding);
    const cellY = Math.floor(cellIndex / cols) * (cellH + padding);
    addPanel([bodyResizeId, 0], cellX, cellY);
    addPanel([faceResizeId, 0],
      cellX + bodyW + gutter + Math.max(0, Math.floor((rightW - faceSize) / 2)),
      cellY + Math.max(0, Math.floor((cellH - faceSize) / 2)));
  }
  // 官方 Ingredients 要求把单张参考表循环成与视频等长的静态参考视频，避免只占第 0 帧导致开头直接复制参考表
  workflow["4000"] = { class_type: "RepeatImageBatch", inputs: {
    image: dest, amount: totalFrames,
  } };
  return ["4000", 0];
}

function buildIngredientsSheetDescription(charCount: number): string {
  const { cols, rows } = ingredientsLayout(charCount);
  const totalCells = cols * rows;
  const lines = [`多图参考表布局（${cols}列×${rows}行，按先行后列从左到右，黑色格子为空白）：`];
  for (let cell = 0; cell < totalCells; cell++) {
    const row = Math.floor(cell / cols) + 1;
    const col = (cell % cols) + 1;
    const pos = `第${row}行第${col}列（第${cell + 1}格）`;
    if (cell === 0) {
      lines.push(`- ${pos}：背景/场景图。`);
    } else if (cell <= charCount) {
      lines.push(`- ${pos}：图${cell}人物——左侧为人物全身造型与服装，右侧为同一个人的正面脸部特写；生成时请严格按右侧特写保持脸型、五官、发型与年龄一致。`);
    } else {
      lines.push(`- ${pos}：空白黑色格。`);
    }
  }
  return lines.join("\n");
}

/** Ingredients 提示词按官方两段式整理：Reference Sheet Description + Target Description */
function buildIngredientsPrompt(rawPrompt: string, charCount: number): string {
  const layout = buildIngredientsSheetDescription(charCount);
  const text = rawPrompt.trim();
  const targetMatch = /(?:^|\n)\s*(?:#{1,3}\s*)?(?:视频内容|生成视频|目标视频|目标描述|Target Description)\s*[：:]?\s*\n?/i.exec(text);
  let refText = "";
  let targetText = text;
  if (targetMatch) {
    refText = text.slice(0, targetMatch.index).trim();
    targetText = text.slice(targetMatch.index + targetMatch[0].length).trim() || text;
  } else if (/^(?:#{1,3}\s*)?(?:参考图说明|参考表说明|Reference Sheet Description)/i.test(text)) {
    const split = text.search(/\n\s*\n/);
    if (split >= 0) {
      refText = text.slice(0, split).trim();
      targetText = text.slice(split).trim();
    } else {
      refText = text;
      targetText = text;
    }
  }
  refText = refText.replace(/^(?:#{1,3}\s*)?(?:参考图说明|参考表说明|Reference Sheet Description)\s*[：:]?\s*/i, "").trim();
  const parts = ["### Reference Sheet Description", layout];
  if (refText) parts.push(refText);
  parts.push("", "### Target Description", targetText);
  return parts.join("\n").trim();
}

/** 分辨率 + 时长 -> 宽高帧数（LTX-2.3 需要 32 的倍数，帧数 8n+1） */
/** LTX-2.3 MSR v2 多主体参考：background + 1~4 个主体，上半身/全身图均可 */
function buildMSRWorkflow(
  width: number,
  height: number,
  totalFrames: number,
  backgroundName: string,
  subjectNames: string[],
  steps: 4 | 8,
  faceEnhance: boolean,
): Record<string, any> {
  const workflow: Record<string, any> = {
    "1": { class_type: "DualCLIPLoader", inputs: {
      clip_name1: "gemma_3_12B_it_fp4_mixed.safetensors",
      clip_name2: "ltx-2.3-22b-dev_embeddings_connectors.safetensors",
      type: "ltxv",
    } },
    "2": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 0] } },
    "3": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 0] } },
    "4": { class_type: "UnetLoaderGGUF", inputs: { unet_name: MSR_MODEL_FILE } },
    "7": { class_type: "VAELoader", inputs: { vae_name: "ltx-2-3-22b-VAE.safetensors" } },
    "8": { class_type: "LTXVAudioVAELoader", inputs: { ckpt_name: "ltx-2-3-22b-audio_vae.safetensors" } },
    "11": { class_type: "EmptyLTXVLatentVideo", inputs: { width, height, length: totalFrames, batch_size: 1 } },
    "13": { class_type: "LTXVEmptyLatentAudio", inputs: {
      frames_number: totalFrames, frame_rate: 24, batch_size: 1, audio_vae: ["8", 0],
    } },
    "15": { class_type: "LTXVConditioning", inputs: { positive: ["2", 0], negative: ["3", 0], frame_rate: 24 } },
    "1004": { class_type: "LTXAddVideoICLoRAGuide", inputs: {
      positive: ["15", 0],
      negative: ["15", 1],
      vae: ["7", 0],
      latent: ["11", 0],
      image: ["190", 0],
      frame_idx: 0,
      strength: 1.0,
      latent_downscale_factor: ["1001", 1],
      crop: "center",
      use_tiled_encode: false,
      tile_size: 256,
      tile_overlap: 64,
    } },
    "14": { class_type: "LTXVConcatAVLatent", inputs: { video_latent: ["1004", 2], audio_latent: ["13", 0] } },
    "40": { class_type: "LTX2_NAG", inputs: {
      model: ["1001", 0],
      nag_scale: 11,
      nag_alpha: 0.25,
      nag_tau: 2.5,
      nag_cond_video: ["1004", 1],
      nag_cond_audio: ["1004", 1],
      inplace: true,
    } },
    "19": { class_type: "CFGGuider", inputs: {
      model: ["40", 0], positive: ["1004", 0], negative: ["1004", 1], cfg: 1.0,
    } },
    "16": { class_type: "RandomNoise", inputs: { noise_seed: 42 } },
    "17": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler_ancestral_cfg_pp" } },
    "18": { class_type: "ManualSigmas", inputs: { sigmas: steps === 4 ? MSR_SIGMAS_4 : MSR_SIGMAS_8 } },
    "20": { class_type: "SamplerCustomAdvanced", inputs: {
      noise: ["16", 0],
      guider: ["19", 0],
      sampler: ["17", 0],
      sigmas: ["18", 0],
      latent_image: ["14", 0],
    } },
    "21": { class_type: "LTXVSeparateAVLatent", inputs: { av_latent: ["20", 0] } },
    "5013": { class_type: "LTXVCropGuides", inputs: {
      positive: ["1004", 0], negative: ["1004", 1], latent: ["21", 0],
    } },
    "22": { class_type: "VAEDecode", inputs: { samples: ["5013", 2], vae: ["7", 0] } },
    "24": { class_type: "VHS_VideoCombine", inputs: {
      images: ["22", 0],
      frame_rate: 24,
      loop_count: 0,
      filename_prefix: "toonflow_ltx23_msr",
      format: "video/h264-mp4",
      pix_fmt: "yuv420p",
      crf: 17,
      save_metadata: true,
      pingpong: false,
      save_output: true,
    } },
    "1001": { class_type: "LTXICLoRALoaderModelOnly", inputs: {
      model: [steps === 4 ? "6" : "4", 0],
      lora_name: MSR_LORA_FILE,
      strength_model: 1.0,
    } },
    "201": { class_type: "LoadImage", inputs: { image: backgroundName } },
  };

  // 4 步加速档叠加蒸馏加速 LoRA（视频/音频两段权重分开加载）
  if (steps === 4) {
    workflow["5"] = { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["4", 0],
      lora_name: MSR_ACCEL_LORA_FILE,
      strength_model: 0.75,
      video: 1.0, video_to_audio: 0.0, audio: 0.0, audio_to_video: 0.0, other: 1.0,
    } };
    workflow["6"] = { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["5", 0],
      lora_name: MSR_ACCEL_LORA_FILE,
      strength_model: 1.0,
      video: 0.0, video_to_audio: 1.0, audio: 1.0, audio_to_video: 1.0, other: 1.0,
    } };
  }

  const liconInputs: Record<string, any> = {
    width,
    height,
    frame_count: "65",
    background: ["201", 0],
  };
  for (let i = 0; i < subjectNames.length; i++) {
    const base = 300 + i * 20;
    if (!faceEnhance) {
      workflow[String(base)] = { class_type: "LoadImage", inputs: { image: subjectNames[i] } };
      liconInputs[String(i + 1)] = [String(base), 0];
      continue;
    }
    // 自动检测人脸 → 裁出脸部/头肩特写 → 与全身图左右并排成一张主体参考图
    const { load, face } = addFaceCrop(workflow, subjectNames[i]!, base);
    const fullResizeId = String(base + 5);
    const faceResizeId = String(base + 6);
    const concatId = String(base + 7);
    workflow[fullResizeId] = { class_type: "ResizeImagesByLongerEdge", inputs: {
      images: load, longer_edge: 960,
    } };
    workflow[faceResizeId] = { class_type: "ResizeImagesByLongerEdge", inputs: {
      images: face, longer_edge: 960,
    } };
    workflow[concatId] = { class_type: "ImageConcatMulti", inputs: {
      inputcount: 2,
      image_1: [fullResizeId, 0],
      image_2: [faceResizeId, 0],
      direction: "right",
      match_image_size: false,
    } };
    liconInputs[String(i + 1)] = [concatId, 0];
  }
  workflow["190"] = { class_type: "LiconMSR", inputs: liconInputs };
  return workflow;
}

function resolutionToVideoSize(resolution?: string,
  duration?: number,
): { width: number; height: number; length: number } {
  // 显式 WxH 优先；兼容旧标签，但标签现在对应真实尺寸
  const explicit = resolution ? /^(\d+)x(\d+)$/i.exec(resolution.trim()) : null;
  const map: Record<string, { width: number; height: number }> = {
    "480p": { width: 832, height: 480 },
    "576p": { width: 1024, height: 576 },
    "720p": { width: 1280, height: 720 },
    "1080p": { width: 1536, height: 864 },
  };
  const size = explicit
    ? { width: Number(explicit[1]), height: Number(explicit[2]) }
    : map[(resolution || "").trim().toLowerCase()] || { width: 1024, height: 576 };

  // 121 帧 @24fps ≈ 5 秒，是实测最稳的配置；按需缩到 97 / 81
  const sec = Number.isFinite(duration) && duration! > 0 ? duration! : 5;
  const raw = Math.round(sec * 24);
  const length = Math.max(41, Math.round((raw - 1) / 8) * 8 + 1);

  return { ...size, length };
}

/** 轮询 /history 直到完成 */
async function waitForCompletion(
  ctx: Context,
  baseUrl: string,
  promptId: string,
  signal: AbortSignal,
): Promise<{ outputs?: Record<string, unknown> }> {
  const deadline = Date.now() + 30 * 60_000;
  let interval = 1500;
  while (Date.now() < deadline) {
    if (signal.aborted) throw new Error("生成已取消");
    await new Promise(r => setTimeout(r, interval));
    interval = Math.min(5000, interval + 500);

    const res = await ctx.tool.fetch(`${baseUrl}/history/${promptId}`, { signal });
    if (!res.ok) continue;
    const hist = (await res.json()) as Record<string, any>;
    const entry = hist?.[promptId];
    if (!entry) continue;

    const status = entry.status;
    if (status?.status_str === "error") {
      throw Object.assign(new Error("ComfyUI 执行失败：" + extractExecError(status)), {
        code: "MEDIA_TASK_FAILED",
      });
    }
    if (status?.completed || status?.status_str === "success") {
      return entry;
    }
  }
  throw new Error("等待 ComfyUI 生成超时（30 分钟）");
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

/** LTX-2.3 音画同出工作流（640 基线 / 9步蒸馏 / CFG=1.0 / 24fps）
 *
 * 节点 id 与 D:\AI\ltx23-single-api.json 保持一致，便于两边同步。
 * 对应侧边栏模板：LTX23-原生音画同出(大动作+口型·单图连跑)
 *
 * 音频由模型自己生成：LTXVEmptyLatentAudio 给空音频潜变量，
 * 与视频潜变量合流后在同一噪声里同步去噪，所以人声与口型天然对齐。
 */
function buildJointAVWorkflow(): Record<string, any> {
  return {
    // ---- 文本编码 ----
    "1": { class_type: "DualCLIPLoader", inputs: {
      clip_name1: "gemma_3_12B_it_fp4_mixed.safetensors",
      clip_name2: "ltx-2.3-22b-dev_embeddings_connectors.safetensors",
      type: "ltxv",
    } },
    "2": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 0] } },
    "3": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 0] } },

    // ---- 主模型 + 双路 LoRA ----
    "4": { class_type: "UnetLoaderGGUF", inputs: {
      unet_name: "ltx-2.3-22b-dev-Q3_K_M.gguf",
    } },
    "5": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["4", 0],
      lora_name: "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors",
      strength_model: 0.75,
      video: 1.0, video_to_audio: 0.0, audio: 0.0, audio_to_video: 0.0, other: 1.0,
    } },
    "6": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["5", 0],
      lora_name: "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors",
      strength_model: 1.0,
      video: 0.0, video_to_audio: 1.0, audio: 1.0, audio_to_video: 1.0, other: 1.0,
    } },

    // ---- VAE ----
    "7": { class_type: "VAELoader", inputs: { vae_name: "ltx-2-3-22b-VAE.safetensors" } },
    "8": { class_type: "LTXVAudioVAELoader", inputs: {
      ckpt_name: "ltx-2-3-22b-audio_vae.safetensors",
    } },

    // ---- 起始图 ----
    "9": { class_type: "LoadImage", inputs: { image: "placeholder.png" } },
    "10": { class_type: "ResizeImageMaskNode", inputs: {
      input: ["9", 0],
      resize_type: "scale dimensions",
      "resize_type.width": 640,
      "resize_type.height": 640,
      "resize_type.crop": "center",
      scale_method: "lanczos",
    } },

    // ---- 潜变量 ----
    "11": { class_type: "EmptyLTXVLatentVideo", inputs: {
      width: 640, height: 640, length: 121, batch_size: 1,
    } },
    "12": { class_type: "LTXVImgToVideoInplaceKJ", inputs: {
      vae: ["7", 0], latent: ["11", 0],
      num_images: "1",
      "num_images.strength_1": 0.7,
      "num_images.image_1": ["10", 0],
      "num_images.index_1": 0,
    } },
    "13": { class_type: "LTXVEmptyLatentAudio", inputs: {
      frames_number: 121, frame_rate: 24, batch_size: 1, audio_vae: ["8", 0],
    } },
    "14": { class_type: "LTXVConcatAVLatent", inputs: {
      video_latent: ["12", 0], audio_latent: ["13", 0],
    } },

    // ---- 条件与采样 ----
    "15": { class_type: "LTXVConditioning", inputs: {
      positive: ["2", 0], negative: ["3", 0], frame_rate: 24,
    } },
    "16": { class_type: "RandomNoise", inputs: { noise_seed: 42 } },
    "17": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler_ancestral" } },
    "18": { class_type: "ManualSigmas", inputs: {
      sigmas: "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0",
    } },
    "19": { class_type: "CFGGuider", inputs: {
      model: ["6", 0], positive: ["15", 0], negative: ["15", 1], cfg: 1.0,
    } },
    "20": { class_type: "SamplerCustomAdvanced", inputs: {
      noise: ["16", 0], guider: ["19", 0], sampler: ["17", 0],
      sigmas: ["18", 0], latent_image: ["14", 0],
    } },

    // ---- 解码与输出 ----
    "21": { class_type: "LTXVSeparateAVLatent", inputs: { av_latent: ["20", 0] } },
    "22": { class_type: "VAEDecode", inputs: { samples: ["21", 0], vae: ["7", 0] } },
    "23": { class_type: "LTXVAudioVAEDecode", inputs: {
      samples: ["21", 1], audio_vae: ["8", 0],
    } },
    "24": { class_type: "VHS_VideoCombine", inputs: {
      images: ["22", 0],
      audio: ["23", 0],
      frame_rate: 24,
      loop_count: 0,
      filename_prefix: "toonflow_ltx23",
      format: "video/h264-mp4",
      pix_fmt: "yuv420p",
      crf: 17,
      save_metadata: true,
      pingpong: false,
      save_output: true,
    } },
  };
}

/** LTX-2.3 原生音画同出：参考表模式（无首帧注入）
 *
 * 与 buildJointAVWorkflow 的区别：
 *   - 模型链多接一层 ingredients IC-LoRA（1001）
 *   - 参考表 1002 → guide 1004，替换首帧注入
 *   - 5013 裁掉 guide 帧；5070/5071 再裁掉参考表占用的前 9 帧
 *
 * 开关关闭时仍走 buildJointAVWorkflow，两种模式互斥。
 */
function buildJointAVSheetWorkflow(width = 1024, height = 576, totalFrames = 121): Record<string, any> {
  return {
    // ---- 文本编码 ----
    "1": { class_type: "DualCLIPLoader", inputs: {
      clip_name1: "gemma_3_12B_it_fp4_mixed.safetensors",
      clip_name2: "ltx-2.3-22b-dev_embeddings_connectors.safetensors",
      type: "ltxv",
    } },
    "2": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 0] } },
    "3": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 0] } },

    // ---- 主模型 + 双路 LoRA ----
    "4": { class_type: "UnetLoaderGGUF", inputs: {
      unet_name: "ltx-2.3-22b-dev-Q3_K_M.gguf",
    } },
    "5": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["4", 0],
      lora_name: "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors",
      strength_model: 0.75,
      video: 1.0, video_to_audio: 0.0, audio: 0.0, audio_to_video: 0.0, other: 1.0,
    } },
    "6": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["5", 0],
      lora_name: "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors",
      strength_model: 1.0,
      video: 0.0, video_to_audio: 1.0, audio: 1.0, audio_to_video: 1.0, other: 1.0,
    } },
    "1001": { class_type: "LTXICLoRALoaderModelOnly", inputs: {
      model: ["6", 0],
      lora_name: "ltx-2.3-22b-ic-lora-ingredients-0.9.safetensors",
      strength_model: 1.0,
    } },

    // ---- VAE ----
    "7": { class_type: "VAELoader", inputs: { vae_name: "ltx-2-3-22b-VAE.safetensors" } },
    "8": { class_type: "LTXVAudioVAELoader", inputs: {
      ckpt_name: "ltx-2-3-22b-audio_vae.safetensors",
    } },

    // ---- 参考表 ----
    // 单张参考表作为 guide 注入；模型开头约 1~1.5 秒会残留参考表过渡画面，
    // 因此上游按 raw 帧数生成，解码后再裁掉 SHEET_PREROLL_FRAMES 帧。
    "1002": { class_type: "LoadImage", inputs: { image: "placeholder_refsheet.png" } },
    "1004": { class_type: "LTXAddVideoICLoRAGuide", inputs: {
      positive: ["15", 0],
      negative: ["15", 1],
      vae: ["7", 0],
      latent: ["11", 0],
      image: ["1002", 0],
      frame_idx: 0,
      strength: 1.0,
      latent_downscale_factor: 1.0,
      crop: "center",
      use_tiled_encode: false,
      tile_size: 256,
      tile_overlap: 64,
    } },

    // ---- 潜变量 ----
    "11": { class_type: "EmptyLTXVLatentVideo", inputs: {
      width, height, length: totalFrames, batch_size: 1,
    } },
    "13": { class_type: "LTXVEmptyLatentAudio", inputs: {
      frames_number: totalFrames, frame_rate: 24, batch_size: 1, audio_vae: ["8", 0],
    } },
    "14": { class_type: "LTXVConcatAVLatent", inputs: {
      video_latent: ["1004", 2], audio_latent: ["13", 0],
    } },

    // ---- 条件与采样 ----
    "15": { class_type: "LTXVConditioning", inputs: {
      positive: ["2", 0], negative: ["3", 0], frame_rate: 24,
    } },
    "16": { class_type: "RandomNoise", inputs: { noise_seed: 42 } },
    "17": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler_ancestral" } },
    "18": { class_type: "ManualSigmas", inputs: {
      sigmas: "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0",
    } },
    "19": { class_type: "CFGGuider", inputs: {
      model: ["1001", 0], positive: ["1004", 0], negative: ["1004", 1], cfg: 1.0,
    } },
    "20": { class_type: "SamplerCustomAdvanced", inputs: {
      noise: ["16", 0], guider: ["19", 0], sampler: ["17", 0],
      sigmas: ["18", 0], latent_image: ["14", 0],
    } },

    // ---- 解码与输出 ----
    "21": { class_type: "LTXVSeparateAVLatent", inputs: { av_latent: ["20", 0] } },
    "5013": { class_type: "LTXVCropGuides", inputs: {
      positive: ["1004", 0], negative: ["1004", 1], latent: ["21", 0],
    } },
    "22": { class_type: "VAEDecode", inputs: { samples: ["5013", 2], vae: ["7", 0] } },
    "23": { class_type: "LTXVAudioVAEDecode", inputs: {
      samples: ["21", 1], audio_vae: ["8", 0],
    } },
    "5070": { class_type: "ImageFromBatch", inputs: {
      image: ["22", 0], batch_index: SHEET_PREROLL_FRAMES, length: Math.max(1, totalFrames - SHEET_PREROLL_FRAMES),
    } },
    "5071": { class_type: "TrimAudioDuration", inputs: {
      audio: ["23", 0],
      start_index: SHEET_PREROLL_FRAMES / 24,
      duration: Math.max(1, totalFrames - SHEET_PREROLL_FRAMES) / 24,
    } },
    "24": { class_type: "VHS_VideoCombine", inputs: {
      images: ["5070", 0],
      audio: ["5071", 0],
      frame_rate: 24,
      loop_count: 0,
      filename_prefix: "toonflow_ltx23_joint_sheet",
      format: "video/h264-mp4",
      pix_fmt: "yuv420p",
      crf: 17,
      save_metadata: true,
      pingpong: false,
      save_output: true,
    } },
  };
}

/** LTX-2.3 IC-LoRA 姿态 + 参考表工作流（768×448 / 121 帧 / 24fps）
 *
 * 节点 id 与侧边栏模板 LTX23-ICLoRA姿态控制(参考视频+参考表·5秒) 对应。
 * 参考视频走 DWPose 骨架，参考表走 ingredients IC-LoRA 锁身份。
 * 5019=true 时跳过首帧注入，身份只由参考表提供；false 时用第 2 张图作为首帧。
 */
function buildICLoRAWorkflow(): Record<string, any> {
  return {
    "1001": { class_type: "LTXICLoRALoaderModelOnly", inputs: {
      "model": ["5011", 0],
      "lora_name": "ltx-2.3-22b-ic-lora-ingredients-0.9.safetensors",
      "strength_model": 1
    } },
    "1002": { class_type: "LoadImage", inputs: {
      "image": "placeholder_refsheet.png"
    } },
    "1004": { class_type: "LTXAddVideoICLoRAGuide", inputs: {
      "positive": ["5012", 0],
      "negative": ["5012", 1],
      "vae": ["9005", 0],
      "latent": ["5012", 2],
      "image": ["1002", 0],
      "frame_idx": 0,
      "strength": 1,
      "latent_downscale_factor": 1,
      "crop": "disabled",
      "use_tiled_encode": false,
      "tile_size": 256,
      "tile_overlap": 64
    } },
    "1241": { class_type: "LTXVConditioning", inputs: {
      "positive": ["2483", 0],
      "negative": ["2612", 0],
      "frame_rate": 24
    } },
    "2004": { class_type: "LoadImage", inputs: {
      "image": "placeholder_first.png"
    } },
    "2483": { class_type: "CLIPTextEncode", inputs: {
      "clip": ["9004", 0],
      "text": ""
    } },
    "2612": { class_type: "CLIPTextEncode", inputs: {
      "clip": ["9004", 0],
      "text": ""
    } },
    "3059": { class_type: "EmptyLTXVLatentVideo", inputs: {
      "width": 768,
      "height": 448,
      "length": 121,
      "batch_size": 1
    } },
    "3159": { class_type: "LTXVImgToVideoConditionOnly", inputs: {
      "vae": ["9005", 0],
      "image": ["5035", 0],
      "latent": ["3059", 0],
      "bypass": ["5019", 0],
      "strength": 1
    } },
    "3980": { class_type: "LTXVEmptyLatentAudio", inputs: {
      "audio_vae": ["9006", 0],
      "frames_number": 121,
      "frame_rate": 24,
      "batch_size": 1
    } },
    "4010": { class_type: "LTXVAudioVAELoader", inputs: {
      "ckpt_name": "ltx-2-3-22b-audio_vae.safetensors"
    } },
    "4528": { class_type: "LTXVConcatAVLatent", inputs: {
      "video_latent": ["1004", 2],
      "audio_latent": ["3980", 0]
    } },
    "4828": { class_type: "CFGGuider", inputs: {
      "model": ["1001", 0],
      "positive": ["1004", 0],
      "negative": ["1004", 1],
      "cfg": 1
    } },
    "4829": { class_type: "SamplerCustomAdvanced", inputs: {
      "noise": ["4832", 0],
      "guider": ["4828", 0],
      "sampler": ["4831", 0],
      "sigmas": ["5025", 0],
      "latent_image": ["4528", 0]
    } },
    "4831": { class_type: "KSamplerSelect", inputs: {
      "sampler_name": "euler_ancestral_cfg_pp"
    } },
    "4832": { class_type: "RandomNoise", inputs: {
      "noise_seed": 42
    } },
    "4845": { class_type: "LTXVSeparateAVLatent", inputs: {
      "av_latent": ["4829", 0]
    } },
    "4848": { class_type: "LTXVAudioVAEDecode", inputs: {
      "samples": ["4845", 1],
      "audio_vae": ["4010", 0]
    } },
    "4849": { class_type: "CreateVideo", inputs: {
      "images": ["5070", 0],
      "audio": ["5071", 0],
      "fps": 24
    } },
    "4852": { class_type: "SaveVideo", inputs: {
      "video": ["4849", 0],
      "filename_prefix": "toonflow_ltx23_iclora",
      "format": "auto"
    } },
    "4991": { class_type: "DWPreprocessor", inputs: {
      "image": ["5026", 0],
      "detect_hand": "disable",
      "detect_body": "enable",
      "detect_face": "disable",
      "resolution": 512,
      "bbox_detector": "yolox_l.onnx",
      "pose_estimator": "dw-ll_ucoco_384.onnx",
      "scale_stick_for_xinsr_cn": "disable"
    } },
    "5000": { class_type: "GetVideoComponents", inputs: {
      "video": ["5001", 0]
    } },
    "5001": { class_type: "LoadVideo", inputs: {
      "file": "placeholder.mp4"
    } },
    "5011": { class_type: "LTXICLoRALoaderModelOnly", inputs: {
      "model": ["9003", 0],
      "lora_name": "ltx-2.3-22b-ic-lora-union-control-ref0.5.safetensors",
      "strength_model": 1
    } },
    "5012": { class_type: "LTXAddVideoICLoRAGuide", inputs: {
      "positive": ["1241", 0],
      "negative": ["1241", 1],
      "vae": ["9005", 0],
      "latent": ["3159", 0],
      "image": ["5028", 0],
      "latent_downscale_factor": 2,
      "frame_idx": 0,
      "strength": 1,
      "crop": "disabled",
      "use_tiled_encode": false,
      "tile_size": 256,
      "tile_overlap": 64
    } },
    "5013": { class_type: "LTXVCropGuides", inputs: {
      "positive": ["1004", 0],
      "negative": ["1004", 1],
      "latent": ["4845", 0]
    } },
    "5019": { class_type: "PrimitiveBoolean", inputs: {
      "value": true
    } },
    "5025": { class_type: "ManualSigmas", inputs: {
      "sigmas": "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0"
    } },
    "5026": { class_type: "ResizeImageMaskNode", inputs: {
      "input": ["5000", 0],
      "resize_type": "scale shorter dimension",
      "resize_type.shorter_size": 384,
      "scale_method": "lanczos"
    } },
    "5028": { class_type: "ResizeImageMaskNode", inputs: {
      "input": ["4991", 0],
      "resize_type": "scale dimensions",
      "resize_type.width": 768,
      "resize_type.height": 448,
      "resize_type.crop": "center",
      "scale_method": "lanczos"
    } },
    "5035": { class_type: "ImageResizeKJv2", inputs: {
      "image": ["2004", 0],
      "width": 768,
      "height": 448,
      "upscale_method": "lanczos",
      "keep_proportion": "pad",
      "pad_color": "128, 128, 128",
      "crop_position": "center",
      "divisible_by": 64,
      "device": "cpu"
    } },
    "5065": { class_type: "LTXVTiledVAEDecode", inputs: {
      "vae": ["9005", 0],
      "latents": ["5013", 2],
      "horizontal_tiles": 2,
      "vertical_tiles": 2,
      "overlap": 6,
      "last_frame_fix": false,
      "working_device": "auto",
      "working_dtype": "auto"
    } },
    "5070": { class_type: "ImageFromBatch", inputs: {
      "image": ["5065", 0],
      "batch_index": 9,
      "length": 112
    } },
    "5071": { class_type: "TrimAudioDuration", inputs: {
      "audio": ["4848", 0],
      "start_index": 0.375,
      "duration": 4.666666666666667
    } },
    "9001": { class_type: "UnetLoaderGGUF", inputs: {
      "unet_name": "ltx-2.3-22b-dev-Q3_K_M.gguf"
    } },
    "9002": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      "model": ["9001", 0],
      "lora_name": "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors",
      "strength_model": 0.75,
      "video": 1,
      "video_to_audio": 0,
      "audio": 0,
      "audio_to_video": 0,
      "other": 1
    } },
    "9003": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      "model": ["9002", 0],
      "lora_name": "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors",
      "strength_model": 1,
      "video": 0,
      "video_to_audio": 1,
      "audio": 1,
      "audio_to_video": 1,
      "other": 1
    } },
    "9004": { class_type: "DualCLIPLoader", inputs: {
      "clip_name1": "gemma_3_12B_it_fp4_mixed.safetensors",
      "clip_name2": "ltx-2.3-22b-dev_embeddings_connectors.safetensors",
      "type": "ltxv"
    } },
    "9005": { class_type: "VAELoader", inputs: {
      "vae_name": "ltx-2-3-22b-VAE.safetensors"
    } },
    "9006": { class_type: "LTXVAudioVAELoader", inputs: {
      "ckpt_name": "ltx-2-3-22b-audio_vae.safetensors"
    } },
  };
}

/** LTX-2.3 音驱口型工作流（A2V / 外部配音 / 704 基线 / 9步蒸馏 / CFG=1.0）
 *
 * 节点 id 与 D:\AI\ltx23-a2v-api.json 保持一致，便于两边同步。
 * 对应侧边栏模板：LTX23-音驱口型A2V(dev+蒸馏LoRA·16G验证)
 *
 * 核心：音频经 LTXVAudioVAEEncode 编成潜变量，再用 SolidMask(0) + SetLatentNoiseMask
 * 把它的噪声冻结，模型才会围绕给定音轨生成画面（而不是自己编一段语音）。
 * 输出音轨用原始 WAV（VHS 接 TrimAudioDuration），不是 VAE 解码的音频。
 *
 * 注意：不要接 LTXVReferenceAudio（那是 ID-LoRA 音色克隆，会毁掉口型）。
 */
function buildA2VWorkflow(): Record<string, any> {
  return {
    // ---- 模型 ----
    "1": { class_type: "UnetLoaderGGUF", inputs: {
      unet_name: "ltx-2.3-22b-dev-Q3_K_M.gguf",
    } },
    "2": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["1", 0],
      lora_name: "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors",
      strength_model: 0.75,
      video: 1.0, video_to_audio: 0.0, audio: 0.0, audio_to_video: 0.0, other: 1.0,
    } },
    "3": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["2", 0],
      lora_name: "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors",
      strength_model: 1.0,
      video: 0.0, video_to_audio: 1.0, audio: 1.0, audio_to_video: 1.0, other: 1.0,
    } },
    "4": { class_type: "VAELoader", inputs: { vae_name: "ltx-2-3-22b-VAE.safetensors" } },
    "5": { class_type: "LTXVAudioVAELoader", inputs: {
      ckpt_name: "ltx-2-3-22b-audio_vae.safetensors",
    } },
    "6": { class_type: "DualCLIPLoader", inputs: {
      clip_name1: "gemma_3_12B_it_fp4_mixed.safetensors",
      clip_name2: "ltx-2.3-22b-dev_embeddings_connectors.safetensors",
      type: "ltxv",
    } },

    // ---- 提示词 ----
    "7": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["6", 0] } },
    "8": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["6", 0] } },
    "9": { class_type: "LTXVConditioning", inputs: {
      positive: ["7", 0], negative: ["8", 0], frame_rate: 24,
    } },

    // ---- 音频驱动（冻结噪声掩码）----
    "10": { class_type: "LoadAudio", inputs: { audio: "placeholder.wav" } },
    "11": { class_type: "TrimAudioDuration", inputs: {
      audio: ["10", 0], start_index: 0, duration: 5,
    } },
    "12": { class_type: "LTXVAudioVAEEncode", inputs: {
      audio: ["11", 0], audio_vae: ["5", 0],
    } },
    "13": { class_type: "SolidMask", inputs: { value: 0, width: 1024, height: 1024 } },
    "14": { class_type: "SetLatentNoiseMask", inputs: {
      samples: ["12", 0], mask: ["13", 0],
    } },

    // ---- 视频首帧 ----
    "15": { class_type: "LoadImage", inputs: { image: "placeholder.png" } },
    "16": { class_type: "ResizeImageMaskNode", inputs: {
      input: ["15", 0],
      resize_type: "scale dimensions",
      "resize_type.width": 704,
      "resize_type.height": 704,
      "resize_type.crop": "center",
      scale_method: "lanczos",
    } },
    "17": { class_type: "EmptyLTXVLatentVideo", inputs: {
      width: 704, height: 704, length: 121, batch_size: 1,
    } },
    "18": { class_type: "LTXVImgToVideoInplaceKJ", inputs: {
      vae: ["4", 0], latent: ["17", 0],
      num_images: "1",
      "num_images.strength_1": 0.7,
      "num_images.image_1": ["16", 0],
      "num_images.index_1": 0,
    } },
    "19": { class_type: "LTXVConcatAVLatent", inputs: {
      video_latent: ["18", 0], audio_latent: ["14", 0],
    } },

    // ---- 采样 ----
    "20": { class_type: "RandomNoise", inputs: { noise_seed: 42 } },
    "21": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler_ancestral" } },
    "22": { class_type: "ManualSigmas", inputs: {
      sigmas: "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0",
    } },
    "23": { class_type: "CFGGuider", inputs: {
      model: ["3", 0], positive: ["9", 0], negative: ["9", 1], cfg: 1.0,
    } },
    "24": { class_type: "SamplerCustomAdvanced", inputs: {
      noise: ["20", 0], guider: ["23", 0], sampler: ["21", 0],
      sigmas: ["22", 0], latent_image: ["19", 0],
    } },

    // ---- 解码与输出（音轨用原始 WAV）----
    "25": { class_type: "LTXVSeparateAVLatent", inputs: { av_latent: ["24", 0] } },
    "26": { class_type: "VAEDecode", inputs: { samples: ["25", 0], vae: ["4", 0] } },
    "27": { class_type: "VHS_VideoCombine", inputs: {
      images: ["26", 0],
      audio: ["11", 0],
      frame_rate: 24,
      loop_count: 0,
      filename_prefix: "toonflow_ltx23_a2v",
      format: "video/h264-mp4",
      pix_fmt: "yuv420p",
      crf: 17,
      save_metadata: true,
      trim_to_audio: false,
      pingpong: false,
      save_output: true,
    } },
  };
}

/** LTX-2.3 多关键帧参考工作流（2~8 个关键帧 / 首尾帧兼容）
 *
 * 第 1 张图 = 首帧；最后一张 = 尾帧；中间按 indices 放在对应像素帧号。
 * indices 由 generateVideo 里的多帧时间窗计算；2 张时就是 0 / length-1。
 */
function buildMultiFrameWorkflow(
  imageNames: string[],
  indices: number[],
  totalFrames: number,
  width: number,
  height: number,
  fitMode = "auto",
): Record<string, any> {
  const n = imageNames.length;
  const workflow: Record<string, any> = {
    // ---- 文本编码 ----
    "1": { class_type: "DualCLIPLoader", inputs: {
      clip_name1: "gemma_3_12B_it_fp4_mixed.safetensors",
      clip_name2: "ltx-2.3-22b-dev_embeddings_connectors.safetensors",
      type: "ltxv",
    } },
    "2": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 0] } },
    "3": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["1", 0] } },

    // ---- 主模型 + 双路 LoRA ----
    "4": { class_type: "UnetLoaderGGUF", inputs: {
      unet_name: "ltx-2.3-22b-dev-Q3_K_M.gguf",
    } },
    "5": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["4", 0],
      lora_name: "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors",
      strength_model: 0.75,
      video: 1.0, video_to_audio: 0.0, audio: 0.0, audio_to_video: 0.0, other: 1.0,
    } },
    "6": { class_type: "LTX2LoraLoaderAdvanced", inputs: {
      model: ["5", 0],
      lora_name: "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors",
      strength_model: 1.0,
      video: 0.0, video_to_audio: 1.0, audio: 1.0, audio_to_video: 1.0, other: 1.0,
    } },

    // ---- VAE ----
    "7": { class_type: "VAELoader", inputs: { vae_name: "ltx-2-3-22b-VAE.safetensors" } },
    "8": { class_type: "LTXVAudioVAELoader", inputs: {
      ckpt_name: "ltx-2-3-22b-audio_vae.safetensors",
    } },

    // ---- 潜变量 ----
    "11": { class_type: "EmptyLTXVLatentVideo", inputs: {
      width, height, length: totalFrames, batch_size: 1,
    } },
    "12": { class_type: "LTXVImgToVideoInplaceKJ", inputs: {
      vae: ["7", 0], latent: ["11", 0], num_images: String(n),
    } },
    "13": { class_type: "LTXVEmptyLatentAudio", inputs: {
      frames_number: totalFrames, frame_rate: 24, batch_size: 1, audio_vae: ["8", 0],
    } },
    "14": { class_type: "LTXVConcatAVLatent", inputs: {
      video_latent: ["12", 0], audio_latent: ["13", 0],
    } },

    // ---- 条件与采样 ----
    "15": { class_type: "LTXVConditioning", inputs: {
      positive: ["2", 0], negative: ["3", 0], frame_rate: 24,
    } },
    "16": { class_type: "RandomNoise", inputs: { noise_seed: 42 } },
    "17": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler_ancestral" } },
    "18": { class_type: "ManualSigmas", inputs: {
      sigmas: "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0",
    } },
    "19": { class_type: "CFGGuider", inputs: {
      model: ["6", 0], positive: ["15", 0], negative: ["15", 1], cfg: 1.0,
    } },
    "20": { class_type: "SamplerCustomAdvanced", inputs: {
      noise: ["16", 0], guider: ["19", 0], sampler: ["17", 0],
      sigmas: ["18", 0], latent_image: ["14", 0],
    } },

    // ---- 解码与输出 ----
    "21": { class_type: "LTXVSeparateAVLatent", inputs: { av_latent: ["20", 0] } },
    "22": { class_type: "VAEDecode", inputs: { samples: ["21", 0], vae: ["7", 0] } },
    "23": { class_type: "LTXVAudioVAEDecode", inputs: {
      samples: ["21", 1], audio_vae: ["8", 0],
    } },
    "24": { class_type: "VHS_VideoCombine", inputs: {
      images: ["22", 0],
      audio: ["23", 0],
      frame_rate: 24,
      loop_count: 0,
      filename_prefix: "toonflow_ltx23_multiframe",
      format: "video/h264-mp4",
      pix_fmt: "yuv420p",
      crf: 17,
      save_metadata: true,
      pingpong: false,
      save_output: true,
    } },
  };

  for (let i = 0; i < n; i++) {
    const loadId = String(100 + i);
    const resizeId = String(200 + i);
    workflow[loadId] = { class_type: "LoadImage", inputs: { image: imageNames[i] } };
    workflow[resizeId] = resizeImageNode(fitMode, [loadId, 0], width, height);
    workflow["12"].inputs[`num_images.strength_${i + 1}`] = i === 0 ? 0.7 : i === n - 1 ? 0.85 : 0.8;
    workflow["12"].inputs[`num_images.image_${i + 1}`] = [resizeId, 0];
    workflow["12"].inputs[`num_images.index_${i + 1}`] = indices[i];
  }

  return workflow;
}
