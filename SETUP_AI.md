# SETUP_AI.md

如果你是 AI Agent，请直接读 [`AGENTS.md`](AGENTS.md) 并严格执行。

最少必须做到：

1. 先问用户：**只装 ComfyUI，还是 ComfyUI + Toonflow**；
2. 再问：**文生图 / 图生图 / 图生视频** 选哪些（可多选）；
3. 写入 `setup-selection.json`；
4. 只安装对应系统、模型和工作流；
5. 跑 `scripts/verify.ps1` 并做一次最小生成测试；
6. 汇报失败项和替代方案。

不要跳过范围询问，不要把模型权重放进仓库。
