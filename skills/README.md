# Skills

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
