# Skills

## prompt-director

AIV Studio 提示词路由 Skill：按 FLUX / QWEN / LTX-2.3 / Wan 2.2 选择规则，输出可直接粘贴到 Toonflow 节点的提示词和建议参数。

```text
skills/prompt-director/
├─ SKILL.md
└─ references/
   ├─ flux.md
   ├─ qwen-edit-2511.md
   ├─ ltx-2.3.md
   ├─ wan-2.2.md
   └─ comfyui-pitfalls.md
```

复制到 Agent 技能目录即可，例如：

```text
D:\AI\.opencode\skills\prompt-director\
```

不需要额外脚本或依赖；使用方式：让 Agent “按 prompt-director 写提示词”。`loop-toonflow` 在给 Toonflow 内置 Agent 下发生成指令时会引用它。

## loop-toonflow

外部监工 Skill。把 `loop-toonflow/` 复制到 Agent 的技能目录，例如：

```text
D:\AI\.opencode\skills\loop-toonflow\
```

需要 Toonflow MCP 已连接；使用方式见 `docs/05-loop-toonflow.md`。

脚本依赖：

- Node.js（跑 `scripts/*.mjs`）
- ffmpeg/ffprobe（`keyframes.mjs`，也可用 Toonflow 数据目录里的 ffmpeg）
- 环境变量 `TOONFLOW_MCP_TOKEN`（MCP 客户端需要时）
- 可选 `TOONFLOW_SERVER_URL`（默认 `http://127.0.0.1:3000`）
