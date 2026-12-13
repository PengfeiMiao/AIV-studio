/**
 * Toonflow 媒体供应商适配器：本地 ComfyUI（Wan 2.2）
 *
 * 支持两种生成能力：
 *   - 图生视频（单图驱动，I2V + lightx2v LoRA，默认4步/cfg1.0）
 *   - 首尾帧视频（首帧+尾帧补间，Fun-InP + lightx2v LoRA，默认4步/cfg1.0）
 *
 * 工作流以 API 格式（节点 id 为键，含 class_type/inputs）内嵌。
 * 每次调用 JSON.parse(JSON.stringify(...)) 深拷贝，避免并发互相覆盖。
 *
 * 接口依据 ComfyUI 0.45.0 实测：
 *   POST /prompt          { prompt: <workflow>, client_id } -> { prompt_id }
 *   GET  /history/{id}    -> { [id]: { status: {...}, outputs: {...} } }
 *   POST /upload/image    multipart -> { name, subfolder, type }
 *   GET  /view            ?filename=&subfolder=&type= -> 二进制
 */

type Rule = { field: string; value: unknown; [key: string]: unknown };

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

type Context = {
  config: { baseUrl?: string; negativePrompt?: string };
  signal?: AbortSignal;
  tool: {
    fetch: typeof globalThis.fetch;
    errorMessage(value: unknown): string;
  };
};

// 把媒体输入转成字节 + mime（沙箱没有 FormData/File，需手工构造 multipart）
// ComfyUI 的 LoadAudio 按扩展名识别音频，扩展名必须正确，否则会被当成图片
function extFromMime(mime: string): string {
  const map: Record<string, string> = {
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/wave": "wav",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/flac": "flac",
    "audio/x-flac": "flac",
    "audio/mp4": "m4a",
    "audio/ogg": "ogg",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
  };
  const key = mime.split(";")[0].trim().toLowerCase();
  if (map[key]) return map[key];
  if (key.startsWith("audio/")) return "wav";
  return "png";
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

/** 手工构造 multipart/form-data 请求体 */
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

export default {
  id: "comfyuiWan22",
  label: "ComfyUI 图生视频 (Wan 2.2)",
  version: "2.0.1",
  readme: `# ComfyUI 图生视频（Wan 2.2）

连接本机或局域网 ComfyUI 0.45+，使用 Wan 2.2 + lightx2v 加速 LoRA 生成视频。默认 4 步；需要更稳可在节点上调高步数。

## 通用规则

- **中文提示词**：所有 ComfyUI 模型都支持中文提示词，直接写中文即可，Wan 2.2 使用多语言文本编码器，不经过翻译；中英混排也会原样送进模型。
- **只写正面内容**：正面提示词不要写“不要字幕/不要水印/无文字”这类否定句——模型会把否定词里的对象当成要画的东西，反而更容易画出字幕或乱码。供应商会自动剔除这类句子；需要排除的内容放到供应商配置的负面提示词里，或者只描述要出现的画面。
- **速度**：采样步数默认 4（lightx2v 本身就是 4 步 LoRA），可调到 4~14；步数越少越快，调高更稳。480p 比 720p 快很多。
- **分辨率**：480p = 832×480，720p = 1280×720。Wan 2.2 原生上限就是 1280×720，选 1080p 会回落到 720p。
- **时长**：图生视频 / 首尾帧可选 3 / 5 秒，默认 3 秒；声驱口型固定 77 帧（约 4.8 秒）。
- **帧率**：图生视频 / 首尾帧输出 32fps；声驱口型输出 16fps。
- **首帧适配**：默认 **自动匹配画幅**——像素总量按 480p / 720p 档位，宽高按首帧比例重算（例如 1280×648 在 480p 档约 896×448），不强制 16:9、不补边也不裁剪。需要固定输出尺寸时可选：边缘延展（不裁画面，补边）、裁剪填满（切掉多余边缘匹配比例）、拉伸填满（会变形）。
- **音轨**：图生视频 / 首尾帧默认不出声；在模型参数里打开「生成音频」时，用 **LTX-2.3 T2A** 把同一段提示词生成成一条「人声 + 环境声」音轨，再合进视频。首次运行要加载 LTX-2.3 22B（约 100 秒），之后热态约 7 秒。声驱口型仍然使用上传的音频。

## 模型

### 1. Wan2.2 图生视频

- 输入：1 张图 + 提示词。
- 从这张图出发向后生成一段连续动作。
- 分辨率：480p / 720p。时长：可选 3 / 5 秒，默认 3 秒。
- 采样步数：默认 4；需要更稳可调高到 6~14，越慢越稳。
- 音轨：模型参数里的「生成音频」默认关闭；打开后用 LTX-2.3 T2A 生成人声 + 环境声并合进视频；台词用双引号写，环境声单独一句。

### 2. Wan2.2 首尾帧

- 输入：2 张图 + 提示词。第 1 张是首帧、第 2 张是尾帧。
- 模型在两张图之间补间，首尾构图都会被锁定。
- 分辨率：480p / 720p。时长：可选 3 / 5 秒，默认 3 秒。
- 采样步数：默认 4；需要更稳可调高到 6~14，越慢越稳。
- 音轨：模型参数里的「生成音频」默认关闭；打开后用 LTX-2.3 T2A 生成人声 + 环境声并合进视频；台词用双引号写，环境声单独一句。

### 3. Wan2.2 声驱口型（S2V）

- 输入：1 张图 + 1 段音频 + 提示词。
- 口型由上传的音频驱动，**台词语言取决于音频本身**，与提示词无关；提示词只描述画面和动作。
- 分辨率：方形输出，480p = 512×512，720p = 640×640。
- 时长：固定 77 帧（约 4.8 秒），这是 Wan S2V 的训练窗口上限。
- 适合：已有配音、只需要对口型的镜头。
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
      field: "negativePrompt",
      title: "负面提示词",
      value: "色调艳丽，过曝，静态，细节模糊不清，字幕，风格，作品，画面，静止，整体发灰，最差质量，低质量，JPEG压缩残留，丑陋的，残缺的，多余的手指，画得不好的，糟糕的",
    },
  ] as const,
  models: [
    {
      "id": "wan22I2V",
      "label": "Wan2.2 图生视频 (LoRA·4步)",
      "type": "video",
      "mode": [
        "singleImage"
      ],
      "audio": false,
      "durationResolutionMap": [{ "duration": [3, 5], "resolution": ["480p", "720p"] }],
      "rules": [
        {
          "type": "slider",
          "field": "steps",
          "title": "采样步数（默认 4；调高更稳，但更慢）",
          "value": 4,
          "props": { "min": 4, "max": 14, "step": 1 }
        },
        {
          "type": "select",
          "field": "fitMode",
          "title": "首帧适配（比例不一致时）",
          "value": "auto",
          "options": [
            { "label": "自动匹配画幅（默认，按首帧比例重算输出尺寸）", "value": "auto" },
            { "label": "边缘延展（输出尺寸不变，补边不裁画面）", "value": "pad_edge" },
            { "label": "裁剪填满（输出尺寸不变，切掉多余边缘）", "value": "crop" },
            { "label": "拉伸填满（输出尺寸不变，会变形）", "value": "stretch" }
          ]
        },
        {
          "type": "switch",
          "field": "generateAudio",
          "title": "生成音频（LTX-2.3 T2A：人声 + 环境声）",
          "value": false
        }
      ]
    },
    {
      "id": "wan22FLF2V",
      "label": "Wan2.2 首尾帧 (LoRA·4步)",
      "type": "video",
      "mode": [
        "startEndRequired"
      ],
      "audio": false,
      "durationResolutionMap": [{ "duration": [3, 5], "resolution": ["480p", "720p"] }],
      "rules": [
        {
          "type": "slider",
          "field": "steps",
          "title": "采样步数（默认 4；调高更稳，但更慢）",
          "value": 4,
          "props": { "min": 4, "max": 14, "step": 1 }
        },
        {
          "type": "select",
          "field": "fitMode",
          "title": "首帧适配（比例不一致时）",
          "value": "auto",
          "options": [
            { "label": "自动匹配画幅（默认，按首帧比例重算输出尺寸）", "value": "auto" },
            { "label": "边缘延展（输出尺寸不变，补边不裁画面）", "value": "pad_edge" },
            { "label": "裁剪填满（输出尺寸不变，切掉多余边缘）", "value": "crop" },
            { "label": "拉伸填满（输出尺寸不变，会变形）", "value": "stretch" }
          ]
        },
        {
          "type": "switch",
          "field": "generateAudio",
          "title": "生成音频（LTX-2.3 T2A：人声 + 环境声）",
          "value": false
        }
      ]
    },
    {
      "id": "wan22S2V",
      "label": "Wan2.2 声驱口型 (S2V·LoRA·5秒)",
      "type": "video",
      "mode": [
        "singleImage"
      ],
      "audio": "optional"
    }
  ],
  async generateVideo(this: Context, request: VideoRequest): Promise<MediaAsset[]> {
    this.signal?.throwIfAborted();

    const baseUrl = (this.config.baseUrl || "").trim().replace(/\/+$/, "");
    if (!baseUrl) throw new Error("请填写 ComfyUI 地址");
    if (!URL.canParse(baseUrl)) throw new Error("ComfyUI 地址格式无效");
    if (!request.prompt?.trim()) throw new Error("提示词不能为空");
    const prompt = sanitizePositivePrompt(request.prompt);

    const isFLF = request.model === "wan22FLF2V";
    const isS2V = request.model === "wan22S2V";
    if (request.model !== "wan22I2V" && !isFLF && !isS2V) throw new Error("未知模型：" + request.model);
    const steps = clampSteps(request.other?.steps);
    const fitModeRaw = String(request.other?.fitMode ?? "auto");
    const fitMode = ["auto", "pad_edge", "crop", "stretch"].includes(fitModeRaw) ? fitModeRaw : "auto";

    // 模式校验
    if (isS2V) {
      if (!request.firstFrame && !request.images?.length) throw new Error("语音驱动口型需要提供一张参考图");
      if (!request.audios?.length) throw new Error("语音驱动口型需要提供配音音频");
    } else if (isFLF) {
      if (!request.firstFrame) throw new Error("首尾帧模型需要提供首帧");
      if (!request.lastFrame) throw new Error("首尾帧模型需要提供尾帧");
    } else {
      if (!request.firstFrame && !request.images?.length) throw new Error("图生视频需要提供一张参考图");
    }

    const signal = AbortSignal.any([AbortSignal.timeout(30 * 60_000), ...(this.signal ? [this.signal] : [])]);

    // 1) 上传素材（ComfyUI 的 /upload/image 接受任意文件类型，按扩展名区分）
    const uploadMedia = async (input: MediaInput, tag: string): Promise<string> => {
      const { bytes, mime, ext } = toBytes(input);
      const filename = `${tag}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const mp = buildMultipart(
        [{ name: "overwrite", value: "false" }, { name: "type", value: "input" }],
        { field: "image", filename, mime, bytes },
      );
      const res = await this.tool.fetch(`${baseUrl}/upload/image`, {
        method: "POST",
        headers: { "Content-Type": mp.contentType },
        body: mp.body as unknown as BodyInit,
        signal,
      });
      if (!res.ok) throw new Error(`上传素材失败，HTTP ${res.status}`);
      const data = (await res.json()) as { name?: string; subfolder?: string };
      if (!data?.name) throw new Error("上传素材未返回文件名");
      return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
    };

    const startImageName = await uploadMedia(
      isFLF ? request.firstFrame! : (request.firstFrame ?? request.images![0]),
      "start",
    );
    let endImageName: string | undefined;
    if (isFLF) endImageName = await uploadMedia(request.lastFrame!, "end");
    let audioName: string | undefined;
    if (isS2V) audioName = await uploadMedia(request.audios![0], "voice");

    // 2) 构造工作流（深拷贝模板）
    const workflow = isS2V
      ? buildS2VWorkflow()
      : isFLF
        ? buildFLFWorkflow()
        : buildI2VWorkflow();

    // 3) 注入参数
    const resolved = request.resolution || "720p";
    const target = resolutionToSize(resolved);
    let size = target;
    if (fitMode === "auto") {
      const first = isFLF ? request.firstFrame : (request.firstFrame ?? request.images?.[0]);
      if (first) {
        const dims = imageDimensions(toBytes(first).bytes);
        if (dims) size = matchImageAspect(dims, target.width, target.height);
      }
    }
    const seed = Math.floor(Math.random() * 2 ** 31);

    if (isS2V) {
      // S2V：固定 77 帧（4.8 秒 @16fps），Wan 的训练窗口上限
      // 分辨率对齐到 16 的倍数，S2V 为方形训练，默认 640
      const side = s2vSize(resolved);
      workflow["10"].inputs.image = startImageName;
      workflow["8"].inputs.audio = audioName!;
      workflow["5"].inputs.text = prompt;
      workflow["6"].inputs.text = this.config.negativePrompt || "";
      workflow["11"].inputs.width = side;
      workflow["11"].inputs.height = side;
      workflow["11"].inputs.length = 77;
      workflow["12"].inputs.seed = seed;
    } else {
      const durationSec = clampDuration(request.duration);
      const frames = durationToFrames(durationSec);

      if (isFLF) {
        workflow["1"].inputs.image = startImageName;
        workflow["2"].inputs.image = endImageName!;
        workflow["4"].inputs.text = prompt;
        workflow["5"].inputs.text = this.config.negativePrompt || "";
        workflow["11"].inputs.width = size.width;
        workflow["11"].inputs.height = size.height;
        workflow["11"].inputs.length = frames;
        const keep = fitMode === "auto" ? "stretch" : fitMode;
        workflow["43"] = { class_type: "ImageResizeKJv2", inputs: {
          image: ["1", 0], width: size.width, height: size.height, upscale_method: "lanczos",
          keep_proportion: keep, pad_color: "white", crop_position: "center",
          divisible_by: 16, device: "cpu" } };
        workflow["44"] = { class_type: "ImageResizeKJv2", inputs: {
          image: ["2", 0], width: size.width, height: size.height, upscale_method: "lanczos",
          keep_proportion: keep, pad_color: "white", crop_position: "center",
          divisible_by: 16, device: "cpu" } };
        workflow["11"].inputs.start_image = ["43", 0];
        workflow["11"].inputs.end_image = ["44", 0];
      } else {
        workflow["1"].inputs.image = startImageName;
        workflow["42"].inputs.width = size.width;
        workflow["42"].inputs.height = size.height;
        workflow["42"].inputs.keep_proportion = fitMode === "auto" ? "stretch" : fitMode;
        workflow["10"].inputs.text = prompt;
        workflow["11"].inputs.text = this.config.negativePrompt || "";
        workflow["15"].inputs.width = size.width;
        workflow["15"].inputs.height = size.height;
        workflow["15"].inputs.length = frames;
      }

      // 步数可调：lightx2v 是 4 步 LoRA；两段采样按一半切分
      const split = Math.max(1, Math.ceil(steps / 2));
      if (isFLF) {
        workflow["12"].inputs.steps = steps;
        workflow["12"].inputs.end_at_step = split;
        workflow["13"].inputs.steps = steps;
        workflow["13"].inputs.start_at_step = split;
        workflow["12"].inputs.noise_seed = seed;
        workflow["13"].inputs.noise_seed = 0;
      } else {
        workflow["20"].inputs.steps = steps;
        workflow["20"].inputs.end_at_step = split;
        workflow["21"].inputs.steps = steps;
        workflow["21"].inputs.start_at_step = split;
        workflow["20"].inputs.noise_seed = seed;
        workflow["21"].inputs.noise_seed = 0;
      }

      // 生成音频：同一段提示词喂给 LTX-2.3 T2A，音轨直接合进 VHS
      if (request.other?.generateAudio === true) {
        workflow[isFLF ? "15" : "24"].inputs.audio =
          attachT2AAudio(workflow, prompt, durationSec);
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

    // 6) 取回结果（可能多个，取最后生成的视频）
    let media: MediaAsset | undefined;
    for (const nodeOutput of Object.values(output.outputs || {}) as Array<Record<string, unknown>>) {
      const candidates: Array<Record<string, unknown>> = [];
      for (const key of ["gifs", "videos", "images"]) {
        const arr = nodeOutput[key];
        if (Array.isArray(arr)) candidates.push(...(arr as Array<Record<string, unknown>>));
      }
      for (const c of candidates) {
        if (!c?.filename) continue;
        const isVideo = /\.(mp4|webm|gif|mov)$/i.test(String(c.filename));
        if (!isVideo) continue;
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
};

/** 分辨率档位 -> 宽高（Wan 2.2 推荐 16 的倍数） */
function resolutionToSize(resolution: string): { width: number; height: number } {
  const map: Record<string, { width: number; height: number }> = {
    "480p": { width: 832, height: 480 },
    "720p": { width: 1280, height: 720 },
    "1080p": { width: 1280, height: 720 }, // Wan 2.2 原生上限，1080p 走同档
  };
  return map[resolution] || { width: 1280, height: 720 };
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

/** 自动匹配画幅：像素总量不变，按首帧比例重算宽高（取 16 的倍数） */
function matchImageAspect(
  source: { width: number; height: number },
  budgetWidth: number,
  budgetHeight: number,
): { width: number; height: number } {
  const budget = budgetWidth * budgetHeight;
  const ratio = source.width / source.height;
  const snap = (value: number) => Math.max(128, Math.round(value / 16) * 16);
  return { width: snap(Math.sqrt(budget * ratio)), height: snap(Math.sqrt(budget / ratio)) };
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

/** 时长：图生视频 / 首尾帧可选 3 / 5 秒，默认 3 秒（Wan 2.2 训练区间 3~5 秒） */
function clampDuration(duration?: number): number {
  if (!duration || !Number.isFinite(duration)) return 3;
  return Math.min(5, Math.max(3, duration));
}

/** 时长 -> 帧数（16fps 底帧，需为 4n+1） */
function durationToFrames(seconds: number): number {
  const raw = Math.round(seconds * 16);
  return Math.max(25, Math.round((raw - 1) / 4) * 4 + 1);
}

/** 采样步数：lightx2v 本身是 4 步 LoRA，默认 4 步；调高更稳但更慢 */
function clampSteps(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 4;
  return Math.min(14, Math.max(4, Math.round(n)));
}

/** S2V 是方形训练，选 16 的倍数边长；720p 档压到 640（S2V 原生），480p 压到 512 */
function s2vSize(resolution: string): number {
  const map: Record<string, number> = {
    "480p": 512,
    "720p": 640,
    "1080p": 640, // S2V 原生 640，再大会显著增加耗时
  };
  return map[resolution] || 640;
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
      const msg = extractExecError(status);
      throw Object.assign(new Error("ComfyUI 执行失败：" + msg), { code: "MEDIA_TASK_FAILED" });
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

/**
 * LTX-2.3 音频独有（T2A）：用同一段提示词生成人声 + 环境声，接到 VHS 的 audio 输入。
 *
 * 22B 模型热态下 5 秒音轨约 7 秒；冷启动（读权重）约 100 秒。
 * 提示词原样复用：台词用双引号写清楚，环境声单独一句，模型会在一条音轨里一起生成。
 */
function attachT2AAudio(workflow: Record<string, any>, prompt: string, seconds: number): [string, number] {
  const lora = "ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors";
  // 音频按 24fps、4n+1 帧对齐；5 秒 = 121 帧
  const frames = Math.max(25, Math.round((Math.round(seconds * 24) - 1) / 4) * 4 + 1);
  Object.assign(workflow, {
    "9001": { class_type: "DualCLIPLoader", inputs: {
      clip_name1: "gemma_3_12B_it_fp4_mixed.safetensors",
      clip_name2: "ltx-2.3-22b-dev_embeddings_connectors.safetensors", type: "ltxv" } },
    "9002": { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["9001", 0] } },
    "9003": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["9001", 0] } },
    "9004": { class_type: "UnetLoaderGGUF", inputs: { unet_name: "ltx-2.3-22b-dev-Q3_K_M.gguf" } },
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
  });
  return ["9019", 0];
}

/** I2V 工作流（默认4步 / cfg1.0 / lightx2v LoRA / 720p） */
function buildI2VWorkflow(): Record<string, any> {
  return {
    "1": { class_type: "LoadImage", inputs: { image: "placeholder.png" } },
    "42": { class_type: "ImageResizeKJv2", inputs: {
      image: ["1", 0], width: 1280, height: 720, upscale_method: "lanczos",
      keep_proportion: "pad_edge", pad_color: "white", crop_position: "center",
      divisible_by: 16, device: "cpu" } },
    "3": { class_type: "CLIPLoader", inputs: { clip_name: "umt5_xxl_fp8_e4m3fn_scaled.safetensors", type: "wan" } },
    "10": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["3", 0] } },
    "11": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["3", 0] } },
    "12": { class_type: "CLIPVisionLoader", inputs: { clip_name: "clip_vision_h.safetensors" } },
    "13": { class_type: "CLIPVisionEncode", inputs: { clip_vision: ["12", 0], image: ["42", 0], crop: "center" } },
    "14": { class_type: "VAELoader", inputs: { vae_name: "wan_2.1_vae.safetensors" } },
    "15": { class_type: "WanImageToVideo", inputs: {
      positive: ["10", 0], negative: ["11", 0], vae: ["14", 0],
      clip_vision_output: ["13", 0], start_image: ["42", 0],
      width: 1280, height: 720, length: 81, batch_size: 1 } },
    "16": { class_type: "UNETLoader", inputs: { unet_name: "wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors", weight_dtype: "default" } },
    "17": { class_type: "UNETLoader", inputs: { unet_name: "wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors", weight_dtype: "default" } },
    "18": { class_type: "ModelSamplingSD3", inputs: { model: ["16", 0], shift: 8.0 } },
    "19": { class_type: "ModelSamplingSD3", inputs: { model: ["17", 0], shift: 8.0 } },
    "40": { class_type: "LoraLoaderModelOnly", inputs: { lora_name: "Wan22_HIGH_lightx2v_4step_rank64.safetensors", strength_model: 1.0, model: ["18", 0] } },
    "41": { class_type: "LoraLoaderModelOnly", inputs: { lora_name: "Wan22_LOW_lightx2v_4step_rank64.safetensors", strength_model: 1.0, model: ["19", 0] } },
    "20": { class_type: "KSamplerAdvanced", inputs: {
      add_noise: "enable", noise_seed: 42, steps: 4, cfg: 1.0,
      sampler_name: "euler", scheduler: "simple", start_at_step: 0, end_at_step: 2,
      return_with_leftover_noise: "enable", model: ["40", 0],
      positive: ["15", 0], negative: ["15", 1], latent_image: ["15", 2] } },
    "21": { class_type: "KSamplerAdvanced", inputs: {
      add_noise: "disable", noise_seed: 0, steps: 4, cfg: 1.0,
      sampler_name: "euler", scheduler: "simple", start_at_step: 2, end_at_step: 10000,
      return_with_leftover_noise: "disable", model: ["41", 0],
      positive: ["15", 0], negative: ["15", 1], latent_image: ["20", 0] } },
    "22": { class_type: "VAEDecode", inputs: { samples: ["21", 0], vae: ["14", 0] } },
    "23": { class_type: "RIFE VFI", inputs: {
      ckpt_name: "rife49.pth", frames: ["22", 0], clear_cache_after_n_frames: 10,
      multiplier: 2, fast_mode: true, ensemble: false, scale_factor: 1.0,
      dtype: "float16", torch_compile: false, batch_size: 4 } },
    "24": { class_type: "VHS_VideoCombine", inputs: {
      frame_rate: 32, loop_count: 0, filename_prefix: "toonflow_i2v",
      format: "video/h264-mp4", pix_fmt: "yuv420p", crf: 19, save_metadata: true,
      pingpong: false, save_output: true, images: ["23", 0] } },
  };
}

/** 首尾帧工作流（默认4步 / cfg1.0 / lightx2v LoRA / 720p） */
function buildFLFWorkflow(): Record<string, any> {
  return {
    "1": { class_type: "LoadImage", inputs: { image: "placeholder_start.png" } },
    "2": { class_type: "LoadImage", inputs: { image: "placeholder_end.png" } },
    "3": { class_type: "CLIPLoader", inputs: { clip_name: "umt5_xxl_fp8_e4m3fn_scaled.safetensors", type: "wan", device: "default" } },
    "4": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["3", 0] } },
    "5": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["3", 0] } },
    "6": { class_type: "UNETLoader", inputs: { unet_name: "wan2.2_fun_inpaint_high_noise_14B_fp8_scaled.safetensors", weight_dtype: "default" } },
    "7": { class_type: "UNETLoader", inputs: { unet_name: "wan2.2_fun_inpaint_low_noise_14B_fp8_scaled.safetensors", weight_dtype: "default" } },
    "8": { class_type: "VAELoader", inputs: { vae_name: "wan_2.1_vae.safetensors" } },
    "9": { class_type: "ModelSamplingSD3", inputs: { shift: 8.0, model: ["6", 0] } },
    "10": { class_type: "ModelSamplingSD3", inputs: { shift: 8.0, model: ["7", 0] } },
    "40": { class_type: "LoraLoaderModelOnly", inputs: { lora_name: "Wan22_HIGH_lightx2v_4step_rank64.safetensors", strength_model: 1.0, model: ["9", 0] } },
    "41": { class_type: "LoraLoaderModelOnly", inputs: { lora_name: "Wan22_LOW_lightx2v_4step_rank64.safetensors", strength_model: 1.0, model: ["10", 0] } },
    "11": { class_type: "WanFunInpaintToVideo", inputs: {
      width: 1280, height: 720, length: 81, batch_size: 1,
      positive: ["4", 0], negative: ["5", 0], vae: ["8", 0],
      start_image: ["1", 0], end_image: ["2", 0] } },
    "12": { class_type: "KSamplerAdvanced", inputs: {
      add_noise: "enable", noise_seed: 8001, steps: 4, cfg: 1.0,
      sampler_name: "euler", scheduler: "simple", start_at_step: 0, end_at_step: 2,
      return_with_leftover_noise: "enable", model: ["40", 0],
      positive: ["11", 0], negative: ["11", 1], latent_image: ["11", 2] } },
    "13": { class_type: "KSamplerAdvanced", inputs: {
      add_noise: "disable", noise_seed: 0, steps: 4, cfg: 1.0,
      sampler_name: "euler", scheduler: "simple", start_at_step: 2, end_at_step: 10000,
      return_with_leftover_noise: "disable", model: ["41", 0],
      positive: ["11", 0], negative: ["11", 1], latent_image: ["12", 0] } },
    "14": { class_type: "VAEDecode", inputs: { samples: ["13", 0], vae: ["8", 0] } },
    "16": { class_type: "RIFE VFI", inputs: {
      ckpt_name: "rife49.pth", frames: ["14", 0], clear_cache_after_n_frames: 10,
      multiplier: 2, fast_mode: true, ensemble: false, scale_factor: 1.0,
      dtype: "float16", torch_compile: false, batch_size: 4 } },
    "15": { class_type: "VHS_VideoCombine", inputs: {
      frame_rate: 32, loop_count: 0, filename_prefix: "toonflow_flf2v",
      format: "video/h264-mp4", pix_fmt: "yuv420p", crf: 19, save_metadata: true,
      pingpong: false, save_output: true, images: ["16", 0] } },
  };
}

/** S2V 语音驱动口型工作流（4步 LoRA / cfg1.0 / 77帧 / 640 方形）
 *
 * 严格对照官方模板 video_wan2_2_14B_s2v.json 的「4 步极速路径」：
 *   UnetLoaderGGUF -> LoraLoaderModelOnly(lightx2v 4steps) -> ModelSamplingSD3(shift=8)
 *   AudioEncoderLoader(wav2vec2_large_english) + LoadAudio -> AudioEncoderEncode
 *   CLIPLoader(umt5) -> 正/负提示词
 *   WanSoundImageToVideo <- 上列全部 + ref_image
 *   KSampler(steps=4, cfg=1.0, uni_pc, simple)
 *   VAEDecode -> ImageFromBatch -> VHS_VideoCombine(带音频)
 *
 * 节点 id 与 D:\AI\wan22-s2v-api.json 保持一致，便于两边同步。
 * 注意：LoadAudio 用纯文件名（不带 input/ 前缀），这是原生节点的路径语义。
 */
function buildS2VWorkflow(): Record<string, any> {
  return {
    "1": { class_type: "UnetLoaderGGUF", inputs: { unet_name: "Wan2.2-S2V-14B-Q4_K_M.gguf" } },
    "17": { class_type: "LoraLoaderModelOnly", inputs: {
      model: ["1", 0],
      lora_name: "wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors",
      strength_model: 1.0 } },
    "2": { class_type: "ModelSamplingSD3", inputs: { model: ["17", 0], shift: 8 } },
    "3": { class_type: "CLIPLoader", inputs: {
      clip_name: "umt5_xxl_fp8_e4m3fn_scaled.safetensors", type: "wan", device: "default" } },
    "4": { class_type: "VAELoader", inputs: { vae_name: "wan_2.1_vae.safetensors" } },
    "5": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["3", 0] } },
    "6": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["3", 0] } },
    "7": { class_type: "AudioEncoderLoader", inputs: {
      audio_encoder_name: "wav2vec2_large_english_fp16.safetensors" } },
    "8": { class_type: "LoadAudio", inputs: { audio: "placeholder.wav" } },
    "9": { class_type: "AudioEncoderEncode", inputs: {
      audio_encoder: ["7", 0], audio: ["8", 0] } },
    "10": { class_type: "LoadImage", inputs: { image: "placeholder.png" } },
    "11": { class_type: "WanSoundImageToVideo", inputs: {
      positive: ["5", 0], negative: ["6", 0], vae: ["4", 0],
      audio_encoder_output: ["9", 0], ref_image: ["10", 0],
      width: 640, height: 640, length: 77, batch_size: 1 } },
    "12": { class_type: "KSampler", inputs: {
      model: ["2", 0], positive: ["11", 0], negative: ["11", 1],
      latent_image: ["11", 2], steps: 4, cfg: 1.0,
      sampler_name: "uni_pc", scheduler: "simple", denoise: 1.0, seed: 42 } },
    "13": { class_type: "VAEDecode", inputs: { samples: ["12", 0], vae: ["4", 0] } },
    "14": { class_type: "ImageFromBatch", inputs: {
      image: ["13", 0], batch_index: 0, length: 4096 } },
    "15": { class_type: "VHS_VideoCombine", inputs: {
      images: ["14", 0], audio: ["8", 0],
      frame_rate: 16, loop_count: 0, filename_prefix: "toonflow_s2v",
      format: "video/h264-mp4", pix_fmt: "yuv420p", crf: 19, save_metadata: true,
      trim_to_audio: false, pingpong: false, save_output: true } },
  };
}