# Toonflow 集成文件

## providers/

复制到：

```text
<toonflow>/data/providers/
```

四个文件：

- `comfyuiFlux.ts`（文生图 QWEN+FLUX：FLUX.1 与 QWEN Image 2.1 Turbo 两个模型；角色多视角参考图先用它出正面图，再用 `comfyuiFluxI2I.ts` 的「FLUX 人物多视角」图生图）
- `comfyuiFluxI2I.ts`
- `comfyuiWan22.ts`
- `comfyuiLtx23.ts`

只改这四个文件时，Toonflow 刷新供应商即可生效，不需要重打包。

## host-overrides/

仅用于**v2.1.0**快速复现：

- `videoGenerationNode.index.vue` → `packages/nodes/videoGenerationNode/src/index.vue`
- `videoGenerationNode.generationSettings.vue` → `packages/nodes/videoGenerationNode/src/components/generationSettings.vue`
- `modelEditorDialog.vue` → `packages/providers/ui/modelEditorDialog.vue`
- `agent-runtime-prompt.ts` → `apps/server/src/agent/runtime/prompt.ts`

覆盖前先备份：

```powershell
Copy-Item <dst> "$dst.bak" -Force
```

不同版本的 Toonflow 请按 `CHANGES.md` 手动合并，不要直接覆盖。

## 构建

```powershell
cd <toonflow>
bun install
bun run build:nodes
bun run --filter '@toonflow/web' build
# 重启服务
```

## 验证

1. 刷新供应商，能看到 4 个 ComfyUI 供应商；
2. 视频节点模式显示「首帧 / 首尾帧 / 参考表」；
3. 音频节点能选「LTX-2.3 音频生成 (T2A)」；
4. LTX 5 秒视频有音轨；Wan 默认无音轨。
