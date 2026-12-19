# 07 复现清单

## A. 选择范围（AI 必须先问）

- [ ] 系统：只装 ComfyUI / ComfyUI + Toonflow
- [ ] 能力：文生图 / 图生图 / 图生视频（可多选）
- [ ] 安装路径、显存、是否用 HF 镜像
- [ ] 生成 `setup-selection.json`

## B. 系统

- [ ] git / Python 3.12 / Bun 1.4.5
- [ ] ComfyUI 0.49.3（或兼容版本）+ `.venv`
- [ ] torch 2.11.0+cu130（或匹配 CUDA）
- [ ] 自定义节点（基础必装；可选按需）
- [ ] 启动参数 `--cache-ram 2 --disable-pinned-memory --use-ck-attention`
- [ ] `http://127.0.0.1:8188/system_stats` 返回 200

## C. 模型

- [ ] 文生图：flux1-dev-fp8、t5xxl、clip_l、ae
- [ ] 图生图：fill、kontext、qwen、flux2、face/sam
- [ ] 图生视频：wan high/low、umt5、vae、lightx2v、s2v
- [ ] LTX：gguf、gemma、connectors、video/audio vae、distilled lora、iclora
- [ ] 磁盘余量 ≥ 80GB（全能力建议 150GB）
- [ ] `fetch-models.py` 无失败项

## D. 工作流

- [ ] 选中能力的 UI JSON 已复制到 `user/default/workflows`
- [ ] 至少打开一个工作流，节点无红框缺失
- [ ] 文生图生成 1 张
- [ ] 图生图/扩图生成 1 张
- [ ] Wan 或 LTX 生成 1 条视频
- [ ] LTX 有音轨；Wan 默认无音轨、打开开关后有音轨

## E. Toonflow（如选）

- [ ] `bun install` 成功
- [ ] 4 个 provider 在 `data/providers/`
- [ ] 宿主改动已合并/覆盖并备份
- [ ] `bun run build:nodes` + web 构建成功
- [ ] 服务 3000 可访问
- [ ] 供应商刷新后能看到模型
- [ ] 视频节点模式显示「首帧 / 首尾帧 / 参考表」
- [ ] LTX 音频节点能选 T2A 模型

## F. Loop-Toonflow（可选）

- [ ] skill 复制到 `.opencode/skills/loop-toonflow`
- [ ] Toonflow MCP 已连接
- [ ] `getAppState` 能读到连接/目录/画布
- [ ] 选定画布 + 会话
- [ ] 台账 `.loop-toonflow/ledger.json` 建立
- [ ] 第一轮 runAgent 能返回并验收

## G. 收尾

- [ ] `verify.ps1` 全部通过
- [ ] 记录失败模型/替代方案
- [ ] 记录本机实际耗时
- [ ] 不把模型/密钥/生成结果提交 git
