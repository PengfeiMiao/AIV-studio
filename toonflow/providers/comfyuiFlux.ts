/**
 * Toonflow 媒体供应商适配器：ComfyUI 文生图（FLUX.1 dev FP8）
 *
 * 工作流依据 D:\AI\flux-t2i-api.json（ComfyUI 0.45.0 实测）：
 *   PromptTranslatorZH  → 中文提示词自动翻译
 *   CheckpointLoaderSimple(flux1-dev-fp8) → CLIPTextEncode → FluxGuidance(3.5)
 *   EmptySD3LatentImage → KSampler(20步/euler/simple) → VAEDecode → SaveImage
 *
 * 接口：POST /prompt → GET /history/{id} → GET /view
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
  config: { baseUrl?: string; guidance?: number };
  signal?: AbortSignal;
  tool: {
    fetch: typeof globalThis.fetch;
    errorMessage(value: unknown): string;
  };
};

export default {
  id: "comfyuiFlux",
  label: "ComfyUI 文生图 (FLUX.1)",
  version: "2.0.2",
  readme: "连接本机或局域网 ComfyUI 0.45+，使用 FLUX.1 dev FP8 文生图。\n\n**中文提示词**：所有 ComfyUI 模型都支持中文提示词，这里直接写中文即可，服务端会自动翻译成英文再送模型（优先在线翻译，失败时回退本地模型）。\n\n**中英混排**：英文描述里夹中文台词（例如 she said, \"血?\"）会原样保留、不翻译——混排视为你已经在用目标语言写提示词。\n\n**默认低档位**：调用时默认用 720p 与 20 步；步数在节点内调整，不要主动调高步数或选 1080p，只有用户明确要求高清、印刷或大尺寸输出时才升到 1080p，不要一上来就用最高档。\n\n**不写负面提示词**：不要添加任何负面提示词，节点的「负面提示词」保持为空；不想要的内容改用正向描述，或直接不写。\n\n**角色多视角参考图**：不要用文生图直接生成角色多视角参考图，一次出多个视角容易崩坏且角色不一致。应先用文生图生成一张人物正面图，再用「FLUX 人物多视角」工作流做图生图，生成多视角人物参考图。\n\n分辨率可选 720p / 1080p，比例可选 16:9、9:16、1:1、4:3、3:4：720p 的 16:9 为 1280×720，1080p 的 16:9 为 1920×1080。",
  rules: [
    {
      type: "input",
      field: "baseUrl",
      title: "ComfyUI 地址",
      value: "http://127.0.0.1:8188",
      validate: [{ required: true, message: "请填写 ComfyUI 服务地址" }],
    },
    {
      type: "inputNumber",
      field: "guidance",
      title: "FLUX 引导强度",
      value: 3.5,
      props: { min: 1, max: 10, step: 0.1 },
    },
  ] as const,
  models: [
    {
      id: "fluxT2I",
      label: "FLUX.1 文生图 (720p/1080p·步数可调)",
      type: "image",
      mode: ["text"],
      imageRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
      imageSizes: ["720p", "1080p"],
      rules: [
        {
          type: "slider",
          field: "steps",
          title: "采样步数（默认 20；调高更细，但更慢）",
          value: 20,
          props: { min: 4, max: 50, step: 1 },
        },
      ],
    },
  ],
  async generateImage(this: Context, request: ImageRequest): Promise<MediaAsset[]> {
    this.signal?.throwIfAborted();

    const baseUrl = (this.config.baseUrl || "").trim().replace(/\/+$/, "");
    if (!baseUrl) throw new Error("请填写 ComfyUI 地址");
    if (!URL.canParse(baseUrl)) throw new Error("ComfyUI 地址格式无效");
    if (!request.prompt?.trim()) throw new Error("提示词不能为空");
    if (request.model !== "fluxT2I") throw new Error("未知模型：" + request.model);

    // 文生图不支持参考图/蒙版
    if (request.images?.length || request.mask) {
      throw new Error("当前模型为纯文生图，不支持参考图或蒙版");
    }
    if (request.n !== undefined && request.n !== 1) {
      throw new Error("单次仅生成 1 张，请调整数量为 1");
    }

    const size = resolveSize(request.ratio, request.size);
    const steps = clampInt(request.other?.steps, 20, 4, 50);
    const guidance = clampFloat(this.config.guidance, 3.5, 1, 10);

    const signal = AbortSignal.any([AbortSignal.timeout(10 * 60_000), ...(this.signal ? [this.signal] : [])]);

    const workflow = {
      "1": { class_type: "PromptTranslatorZH", inputs: { text: request.prompt } },
      "2": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "flux1-dev-fp8.safetensors" } },
      "3": { class_type: "CLIPTextEncode", inputs: { text: ["1", 0], clip: ["2", 1] } },
      "4": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["2", 1] } },
      "5": { class_type: "FluxGuidance", inputs: { guidance, conditioning: ["3", 0] } },
      "6": { class_type: "EmptySD3LatentImage", inputs: { width: size.width, height: size.height, batch_size: 1 } },
      "7": { class_type: "KSampler", inputs: {
        seed: Math.floor(Math.random() * 2 ** 31),
        steps,
        cfg: 1.0,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1.0,
        model: ["2", 0],
        positive: ["5", 0],
        negative: ["4", 0],
        latent_image: ["6", 0],
      } },
      "8": { class_type: "VAEDecode", inputs: { samples: ["7", 0], vae: ["2", 2] } },
      "9": { class_type: "SaveImage", inputs: { filename_prefix: "toonflow_t2i", images: ["8", 0] } },
    };

    // 提交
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

    // 轮询
    const entry = await waitForCompletion(this, baseUrl, promptId, signal);

    // 取回（SaveImage 输出在 outputs["9"].images）
    const outputs = (entry.outputs || {}) as Record<string, { images?: Array<Record<string, unknown>> }>;
    const images = outputs["9"]?.images ?? Object.values(outputs).flatMap(o => o?.images ?? []);
    if (!images.length) throw new Error("ComfyUI 未返回图片");

    const assets: MediaAsset[] = [];
    for (const img of images.slice(0, 1)) {
      if (!img?.filename) continue;
      const q = new URLSearchParams({
        filename: String(img.filename),
        subfolder: String(img.subfolder ?? ""),
        type: String(img.type ?? "output"),
      });
      const res = await this.tool.fetch(`${baseUrl}/view?${q.toString()}`, { signal });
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
  },
};

/** 比例 + 尺寸 -> 宽高（8 的倍数，720p / 1080p 基准） */
function resolveSize(ratio?: string, size?: string): { width: number; height: number } {
  const base = (size || "720p").toLowerCase() === "1080p" ? 1080 : 720;
  const table: Record<string, { width: number; height: number }> = {
    "16:9": { width: round8(base * 16 / 9), height: round8(base) },
    "9:16": { width: round8(base), height: round8(base * 16 / 9) },
    "1:1": { width: round8(base * 4 / 3), height: round8(base * 4 / 3) },
    "4:3": { width: round8(base * 4 / 3), height: round8(base) },
    "3:4": { width: round8(base), height: round8(base * 4 / 3) },
  };
  return table[ratio || "16:9"] || table["16:9"];
}

/** 对齐到 8 的倍数（Flux / SD3 latent 下采样为 8） */
function round8(v: number): number {
  return Math.max(8, Math.round(v / 8) * 8);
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

/** 轮询 /history 直到完成 */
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