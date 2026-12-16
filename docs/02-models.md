# 02 模型清单

完整机器可读清单：[`manifests/models.json`](../manifests/models.json)。
每个条目包含 `id / dest / mb / required / capabilities / source / fallback`。

```powershell
# 按 setup-selection.json 只下需要的
python .\scripts\fetch-models.py --comfy "D:\AI\ComfyUI" --selection .\setup-selection.json

# 只下某一个
python .\scripts\fetch-models.py --comfy "D:\AI\ComfyUI" --include ltx-dev-gguf,ltx-gemma

# 预演
python .\scripts\fetch-models.py --comfy "D:\AI\ComfyUI" --selection .\setup-selection.json --dry-run
```

## 文生图（约 22GB）

| 文件 | 目录 | 大小 | 作用 |
| --- | --- | --- | --- |
| `flux1-dev-fp8.safetensors` | checkpoints | 16.4GB | FLUX.1 dev 主模型 |
| `t5xxl_fp8_e4m3fn_scaled.safetensors` | text_encoders | 4.9GB | T5 文本编码器 |
| `clip_l.safetensors` | text_encoders | 235MB | CLIP-L |
| `ae.safetensors` | vae | 320MB | FLUX VAE |
| `nllb-200-distilled-600M/` | text_translation | 2.3GB | 中文→英文提示词翻译（Flux 工作流） |
| `opus-mt-zh-en/` | text_translation | 300MB | 翻译备用 |

## 图生图 / 编辑 / 扩图（追加约 35GB）

| 文件 | 目录 | 大小 | 作用 |
| --- | --- | --- | --- |
| `flux1-fill-dev-fp8.safetensors` | diffusion_models | 11.3GB | Fill 扩图/局部重绘 |
| `flux1-dev-kontext_fp8_scaled.safetensors` | diffusion_models | 11.3GB | Kontext 指令编辑/三视图 |
| `qwen-image-edit-2511-Q4_K_M.gguf` | diffusion_models | 12.2GB | QWEN 编辑 |
| `qwen_2.5_vl_7b_fp8_scaled.safetensors` | text_encoders | 8.9GB | QWEN 文本编码器 |
| `qwen_image_vae.safetensors` | vae | 242MB | QWEN VAE |
| `Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors` | loras | 810MB | QWEN 4 步加速 |
| `qwen_image_2.1_turbo_int8_convrot.safetensors` | diffusion_models | 6.8GB | QWEN 2.1 Turbo 文生图主模型 |
| `qwen3vl_8b_int8_convrot.safetensors` | text_encoders | 8.7GB | QWEN 2.1 文生图文本编码器 |
| `qwen_image_2.1_vae_bf16.safetensors` | vae | 630MB | QWEN 2.1 VAE |
| `flux-2-klein-4b.safetensors` | diffusion_models | 7.4GB | Flux2 换人 |
| `qwen_3_4b_fp4_flux2.safetensors` | text_encoders | 3.7GB | Flux2 文本编码器 |
| `flux2-vae.safetensors` | vae | 321MB | Flux2 VAE |
| `face_yolov8m.pt` | ultralytics/bbox | 50MB | 人脸检测 |
| `sam_vit_b_01ec64.pth` | sams | 358MB | SAM 分割 |

## 图生视频 / 音画同出（追加约 50GB）

### Wan 2.2

| 文件 | 目录 | 大小 | 作用 |
| --- | --- | --- | --- |
| `wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors` | diffusion_models | 13.6GB | 高噪阶段 |
| `wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors` | diffusion_models | 13.6GB | 低噪阶段 |
| `Wan22_HIGH_lightx2v_4step_rank64.safetensors` | loras | 602MB | 高噪 4 步 LoRA |
| `Wan22_LOW_lightx2v_4step_rank64.safetensors` | loras | 602MB | 低噪 4 步 LoRA |
| `umt5_xxl_fp8_e4m3fn_scaled.safetensors` | text_encoders | 6.4GB | Wan 文本编码器 |
| `wan_2.1_vae.safetensors` | vae | 242MB | Wan VAE |
| `Wan2.2-S2V-14B-Q4_K_M.gguf` | unet | 13.2GB | 声驱口型（可选） |
| `clip_vision_h.safetensors` | clip_vision | 1.2GB | S2V/参考（可选） |

### LTX-2.3

| 文件 | 目录 | 大小 | 作用 |
| --- | --- | --- | --- |
| `ltx-2.3-22b-dev-Q3_K_M.gguf` | unet | 10.3GB | LTX 主模型（16GB 推荐） |
| `gemma_3_12B_it_fp4_mixed.safetensors` | text_encoders | 9.0GB | Gemma 文本编码器 |
| `ltx-2.3-22b-dev_embeddings_connectors.safetensors` | text_encoders | 2.2GB | connectors |
| `ltx-2-3-22b-VAE.safetensors` | vae | 1.4GB | 视频 VAE |
| `ltx-2-3-22b-audio_vae.safetensors` | vae | 348MB | 音频 VAE |
| `ltx-2.3-22b-distilled-lora-1.1_fro90_ceil72_condsafe.safetensors` | loras | 631MB | 9 步蒸馏 LoRA |
| `ltx-2.3-22b-ic-lora-ingredients-0.9.safetensors` | loras | 1.2GB | 参考表（可选，gated） |
| `ltx-2.3-22b-ic-lora-union-control-ref0.5.safetensors` | loras | 624MB | IC-LoRA 姿态（可选，gated） |

## 可选：CosyVoice3

| 目录 | 大小 | 作用 |
| --- | --- | --- |
| `models/TTS/CosyVoice/Fun-CosyVoice3-0.5B` | 5.2GB | 本地 TTS，配合 TTS-Audio-Suite |

## 下载注意事项

- 国内建议 `set HF_ENDPOINT=https://hf-mirror.com`；脚本会自动走镜像。
- gated 模型（LTX IC-LoRA）需要 `HF_TOKEN`，或改用 ModelScope 同名仓库。
- 文件名带 `fallback` 的，仓库改名时按提示搜索同名文件；文件名比仓库路径更重要，ComfyUI 只认文件名。
- 模型目录可以整体迁移；迁移后在 Toonflow provider 配置里改对应模型名即可。
- 不要用 `git lfs` 把权重提交到本仓库。
