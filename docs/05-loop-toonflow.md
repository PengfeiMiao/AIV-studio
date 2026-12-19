# 05 Loop-Toonflow Skill

外部监工：通过 Toonflow MCP 与内置 Agent 对话，逐镜验收/返工/推进，不替它重写全部内容。

## 1. 安装

把 `skills/loop-toonflow/` 复制到 OpenCode/Claude 等 Agent 的技能目录，例如：

```text
D:\AI\.opencode\skills\loop-toonflow\
```

文件：

```text
loop-toonflow/
├─ SKILL.md
├─ scripts/mcp.mjs          # 命令行调 Toonflow MCP
├─ scripts/stopAgent.mjs    # POST /api/agent/stop
├─ scripts/sessionPeek.mjs  # 只读最近消息
├─ scripts/keyframes.mjs    # 截前/中/后三帧 + 时长/分辨率/音轨
├─ references/ledger.md
└─ assets/ledger.example.json
```

## 2. 前提

- Toonflow「设置 → MCP」开启并连接；
- 可用工具：`getAppState`、`getCanvas`、`getCanvasNodes`、`getNodeTools`、`nodeTools`、`appOperation`、`runAgent`、`workspaceFiles`；
- 所有业务工具参数为 `{ target, args }`，`target` 至少带 `connectionId`、`directory`，画布操作再带 `canvasId`；
- 只通过工具操作，不直接改画布 JSON / `.agent/sessions`。

## 2.5 提示词 Skill

给内置 Agent 下发生成/返工指令前，先按 `prompt-director` Skill 写提示词：按 FLUX / QWEN / LTX-2.3 / Wan 2.2 路由，负面提示词只填单独输入，没有负面输入就忽略。详见 `skills/prompt-director/`。

## 3. 启动流程

1. `getAppState` 读连接、目录、当前画布；
2. `getCanvas` 读画布列表；
3. `appOperation` 的 `listAgentSessions` 读会话列表；
4. 让用户选「画布 + 会话」，不要替选；
5. `getAgentSession` 读阶段、产物、计划、下一步；
6. 读当前制作流程（MCP resources 或 `listSkills/readSkillFile`）；
7. 在 `<workspace>/.loop-toonflow/ledger.json` 建台账；
8. 向用户复述画布、会话、阶段、下一步，等「开始/继续」。

## 4. 循环

每轮只推进一步：

1. 读会话新消息 + 画布节点/输出 + 台账；
2. 判断待执行/待验收/返工/完成；
3. 待执行：`runAgent` 给一个明确动作，要求汇报产物位置、自检和下一步；
4. 读回复与画布，先做输入来源核验（节点存在、入边 source 正确），再验收内容；
5. 合格给下一步；不合格给具体返工指令；最多 3 次，第 3 次选最佳版收尾。

注意：

- `runAgent` 会等本轮结束，不要并发；
- 发起后尽快读一次 `getAgentSession` 记 `runId`，供停止；
- 用户中途说停，按 `SKILL.md` 调 `stopAgent.mjs` 或 `POST /api/agent/stop`，确认 `running=false` 再报停止；
- 每轮产物用绝对路径 Markdown 链接返回。

## 5. 验收

- 文字：读完整正文；
- 图片：直接读生成图，核对主体/姿态/构图/参考一致性；
- 视频：跑 `node scripts/keyframes.mjs <mp4>`，看前/中/后三帧，确认时长、分辨率、帧率、是否有音轨；
- 不合格只写「不合格 + 一句原因 + 一条可执行修改点」。

## 6. 改视频经验

- 首帧效果差：先改提示词；
- 还差：换模型（LTX ↔ WAN）；
- 正面对口型：WAN 只出尾帧，再用 LTX 首尾帧；
- 特写需要换视角：必须首尾帧，或舍弃特写。

## 7. 安全

- 不删除用户资产/已批准节点；
- 中间版本删除前查 `getCanvasEdges`；
- 不把 MCP Token 写进技能文件或对话。
