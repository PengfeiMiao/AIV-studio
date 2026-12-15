# 监工台账

每轮循环只推进一个步骤，并把结果写进当前工作区的：

```text
<workspace>/.loop-toonflow/ledger.json
```

首次启动时从 [assets/ledger.example.json](../assets/ledger.example.json) 复制；已有台账时先读取，续跑而不是重建。

## 字段

| 字段 | 说明 |
| --- | --- |
| `version` | 固定 `1` |
| `workspace` | 工作区绝对路径 |
| `canvas` | `{ id, name }`，用户选定的画布 |
| `session` | `{ file, providerId, modelId }`，Toonflow 内置 Agent 会话 |
| `workflow` | `{ skill, version }`，当前制作流程技能及版本（读不到就留空） |
| `assetMap` | 场景/道具资产映射：`{ "场01": { "scene": "溪湾（母版） → nodeId", "props": ["瓦罐 → nodeId"] } }`；生成和验收镜头前先核对 |
| `currentStage` | 当前正在验收或返工的阶段 |
| `status` | `running` / `paused` / `done` |
| `steps` | 按制作顺序排列的阶段记录 |
| `updatedAt` | 最近更新时间，ISO 8601 |

每个 `steps[]`：

| 字段 | 说明 |
| --- | --- |
| `stage` | 阶段名，和制作流程里的阶段一致 |
| `status` | `pending` / `checking` / `passed` / `failed` / `best-effort` |
| `verdict` | `合格` / `不合格`；未验收时留空 |
| `reason` | 一句判定原因 |
| `agentSelfCheck` | `problem`（它自己说有问题）/ `pass`（它说合格）/ `unknown`（没判断） |
| `artifact` | 本阶段最终采用的产物路径数组 |
| `intermediate` | 本轮多版本修改产生的中间节点：`{ nodeId, label, artifact }`，最终版确认后按 skill 清理 |
| `attempts` | 每次尝试：`{ n, nodeId, action, artifact, verdict, note, at }` |
| `best` | 3 次失败后的最佳版本：`{ n, artifact, note }` |
| `next` | 给内置 Agent 的下一步动作 |
| `updatedAt` | 本阶段更新时间 |

## 更新规则

1. 一个阶段一条记录，不重复建同名阶段。
2. 每次生成或返工都追加一条 `attempts`，不覆盖旧记录；记录实际生成节点 `nodeId`。
3. 通过后把 `status` 设为 `passed`，写入最终 `artifact` 和 `next`；把本轮中间版本节点记进 `intermediate`。
4. 返工 3 次仍不满意时，`status` 设为 `best-effort`，在 `best` 记录采用的那一版和取舍原因。
5. `artifact`、`best.artifact` 使用工作区相对路径，方便后续节点直接引用。
6. 最终版确认后，按 skill 的清理规则删除 `intermediate` 中不再被引用的节点，然后把 `intermediate` 清空。
7. 上下文丢失时，用 `getAgentSession`、画布最新输出和这份台账重建；以会话和画布的实际状态为准，台账用来保存尝试次数和取舍。
8. 只追加和更新，不删除历史阶段；用户明确要求清理时再处理。

## 示例

见 [assets/ledger.example.json](../assets/ledger.example.json)。示例只演示结构，实际阶段名、节点和路径以本次制作流程为准。
