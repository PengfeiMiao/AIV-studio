/**
 * Toonflow 媒体供应商适配器：ComfyUI 文生图（QWEN Image 2.1 Turbo）
 *
 * 实测工作流（ComfyUI 0.45.0）：
 *   UNETLoader(qwen_image_2.1_turbo_int8_convrot)
 *   CLIPLoader(qwen3vl_8b_int8_convrot, type=qwen_image)
 *   VAELoader(qwen_image_2.1_vae_bf16)
 *   EmptyImage（按输出比例生成中性底图，用于锁定 TextEncodeQwenImage21 的 latent 尺寸）
 *   TextEncodeQwenImage21 → KSampler → VAEDecode → SaveImage
 *
 * 说明：TextEncodeQwenImage21 在没有参考图时固定输出 resolution×resolution 的方形 latent；
 * 为了支持 16:9 / 9:16 等比例，这里传入一张纯中性色 EmptyImage 作为尺寸占位参考图。
 */

type MediaAsset = { mediaType: "image"; type: "binary"; data: Uint8Array; mimeType: string };

type ImageRequest = {
  model: string;
  prompt: string;
  images?: unknown[];
  mask?: unknown;
  n?: number;
  ratio?: string;
  size?: string;
  quality?: string;
  outputFormat?: string;
  other?: Record<string, unknown>;
};

type Context = {
  config: { baseUrl?: string };
  signal?: AbortSignal;
  tool: {
    fetch: typeof globalThis.fetch;
    errorMessage(value: unknown): string;
  };
};

export default {
  id: "comfyuiQwenT2I",
  label: "ComfyUI 文生图 (QWEN)",
  version: "1.0.0",
  readme: "连接本机或局域网 ComfyUI 0.45+，使用 QWEN Image 2.1 Turbo 文生图。\n\n**中文提示词**：直接写中文即可，QWEN 原生支持中文；不需要额外翻译节点。\n\n**默认档位**：默认 1024 约 1MP、8 步、CFG 1，单张约 10 秒；只有精修或明确要求时才提高步数或选 1280。\n\n**输出比例**：支持 16:9 / 9:16 / 1:1 / 4:3 / 3:4；实际输出约等于所选 1024/1280 的像素面积，按比例分配宽高。\n\n**负面提示词**：可选，默认空；QWEN 2.1 的负向提示词需要 CFG > 1 才参与引导，CFG=1 时保持空即可。\n\n**默认低档位**：不要主动拉高步数、CFG 或选最大尺寸。",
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
      id: "qwenImage21T2I",
      label: "QWEN 2.1 Turbo 文生图 (中文·约 1MP·步数可调)",
      type: "image",
      mode: ["text"],
      imageRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
      imageSizes: ["1024", "1280"],
      rules: [
        {
          type: "slider",
          field: "steps",
          title: "采样步数（默认 8；Turbo 4~8 步即可，调高更慢）",
          value: 8,
          props: { min: 4, max: 30, step: 1 },
        },
        {
          type: "slider",
          field: "cfg",
          title: "CFG（默认 1；>1 时负面提示词才生效，耗时约翻倍）",
          value: 1,
          props: { min: 1, max: 4, step: 0.1 },
        },
        {
          type: "input",
          field: "negativePrompt",
          title: "负面提示词（可选，仅 CFG > 1 时生效）",
          value: "",
          props: { type: "textarea", rows: 2 },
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
    if (request.model !== "qwenImage21T2I") throw new Error("未知模型：" + request.model);
    if (request.images?.length || request.mask) {
      throw new Error("当前模型为纯文生图，不支持参考图或蒙版");
    }
    if (request.n !== undefined && request.n !== 1) {
      throw new Error("单次仅生成 1 张，请调整数量为 1");
    }

    const cfg = clampFloat(request.other?.cfg, 1, 1, 4);
    const steps = clampInt(request.other?.steps, 8, 4, 30);
    const negative = cfg > 1 && typeof request.other?.negativePrompt === "string"
      ? request.other.negativePrompt.trim()
      : "";
    const resolution = clampInt(request.size, 1024, 768, 1536);
    const { width, height } = resolveSize(request.ratio, resolution);

    const signal = AbortSignal.any([
      AbortSignal.timeout(10 * 60_000),
      ...(this.signal ? [this.signal] : []),
    ]);

    const workflow = {
      "1": { class_type: "UNETLoader", inputs: {
        unet_name: "qwen_image_2.1_turbo_int8_convrot.safetensors", weight_dtype: "default",
      } },
      "2": { class_type: "CLIPLoader", inputs: {
        clip_name: "qwen3vl_8b_int8_convrot.safetensors", type: "qwen_image",
      } },
      "3": { class_type: "VAELoader", inputs: { vae_name: "qwen_image_2.1_vae_bf16.safetensors" } },
      "8": { class_type: "EmptyImage", inputs: {
        width, height, batch_size: 1, color: 8421504,
      } },
      "4": { class_type: "TextEncodeQwenImage21", inputs: {
        clip: ["2", 0],
        prompt: request.prompt.trim(),
        negative_prompt: negative,
        vae: ["3", 0],
        resolution,
        "images.image_1": ["8", 0],
      } },
      "5": { class_type: "KSampler", inputs: {
        model: ["1", 0],
        positive: ["4", 0],
        negative: ["4", 1],
        latent_image: ["4", 2],
        seed: Math.floor(Math.random() * 2 ** 31),
        steps,
        cfg,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1.0,
      } },
      "6": { class_type: "VAEDecode", inputs: { samples: ["5", 0], vae: ["3", 0] } },
      "7": { class_type: "SaveImage", inputs: {
        filename_prefix: "toonflow_qwen21_t2i", images: ["6", 0],
      } },
    };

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

    const entry = await waitForCompletion(this, baseUrl, promptId, signal);
    const outputs = (entry.outputs || {}) as Record<string, { images?: Array<Record<string, unknown>> }>;
    const images = outputs["7"]?.images ?? Object.values(outputs).flatMap(o => o?.images ?? []);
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
      assets.push({ mediaType: "image", type: "binary", data: buf, mimeType: "image/png" });
    }
    if (!assets.length) throw new Error("未能取回任何图片");

    signal.throwIfAborted();
    return assets;
  },
};

/** 比例 + 目标长边面积 → 占位参考图宽高（16 的倍数） */
function resolveSize(ratio?: string, resolution = 1024): { width: number; height: number } {
  const table: Record<string, { width: number; height: number }> = {
    "16:9": { width: resolution, height: round16(resolution * 9 / 16) },
    "9:16": { width: round16(resolution * 9 / 16), height: resolution },
    "1:1": { width: resolution, height: resolution },
    "4:3": { width: resolution, height: round16(resolution * 3 / 4) },
    "3:4": { width: round16(resolution * 3 / 4), height: resolution },
  };
  return table[ratio || "1:1"] || table["1:1"];
}

function round16(v: number): number {
  return Math.max(16, Math.round(v / 16) * 16);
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
      throw Object.assign(new Error("ComfyUI 执行失败：" + extractExecError(status)), {
        code: "MEDIA_TASK_FAILED",
      });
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
