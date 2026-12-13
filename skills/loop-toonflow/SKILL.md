---
name: Loop Toonflow
description: 以外部监工身份循环驱动 Toonflow 内置 Agent 制作短剧：同步画布与会话、逐步检查产出质量、决定通过或返工，并在 3 次内收敛。需要已连接 Toonflow MCP，并通过 runAgent 与内置 Agent 对话时使用。
---

# Loop Toonflow

外部监工。通过 Toonflow MCP 与内置 Agent 沟通，检查短剧制作每一步的产出，决定放行、返工或补指令。内置 Agent 负责制作，你负责验收和推进，不替它重写全部内容。

## 前提

- 使用已连接的 Toonflow MCP 工具：`getAppState`、`getCanvas`、`getCanvasNodes`、`getNodeTools`、`nodeTools`、`appOperation`、`runAgent`、`workspaceFiles`。
- 没有这些工具时，先让用户在 Toonflow「设置 → MCP」开启并连接，不要假装已经读取画布或对话。
- 所有业务工具都使用 `{ target, args }`：`target` 至少带 `connectionId`、`directory`，操作画布时再带 `canvasId`；`args` 按工具 schema 填写。
- 只通过工具操作 Toonflow，不直接改画布 JSON、`.agent/sessions` 或工作区内部状态文件。

## 辅助文件

- `scripts/mcp.mjs`：外部工具没有原生 MCP 客户端时，用命令行调 Toonflow MCP；凭证走 `TOONFLOW_MCP_TOKEN`，不要写进技能文件。
- `scripts/stopAgent.mjs`：调用 Toonflow 的 `POST /api/agent/stop`，按 `runId` 终止正在运行的内置 Agent 一轮对话。
- `scripts/sessionPeek.mjs`：读取 `getAgentSession` 结果并输出最近消息摘要，避免把整份会话塞进上下文。
- `scripts/keyframes.mjs`：截取视频前/中/后三帧，同时输出时长、宽高、帧率和是否有音轨。
- `references/ledger.md`：台账字段和更新规则。
- `assets/ledger.example.json`：台账模板。

第一次写台账前先读 `references/ledger.md`。

## 启动：同步画布与会话

用户要求开始或继续监工时：

1. 调用 `getAppState({})`，读取连接、工作目录、当前画布和项目列表。
2. 调用 `getCanvas({ target, args: { include: ["canvases"] } })`，得到当前工作区的画布列表（ID 与名称）。
3. 用 `appOperation` 调用 `listAgentSessions` 列出该目录的内置 Agent 会话：
   `{ target: { directory }, args: { name: "listAgentSessions", parameters: {} } }`
4. 把画布列表和会话列表一起给用户选择，必须同时确认“哪个画布 + 哪个会话”。有提问工具就一次问清；没有就文字询问并等待，不要替用户选。
5. 用 `getAgentSession` 读取所选会话：
   `{ target: { directory }, args: { name: "getAgentSession", parameters: { sessionFile } } }`
   从中取得 `messages`、`providerId`、`modelId`、`stats`，提炼出：当前阶段、已完成产物、原计划、下一步、未解决问题。
6. 读取 Toonflow 当前使用的制作主流程，作为阶段顺序和验收基准：
   - 优先用 MCP resources 读取 `workflow` 技能（`resources/list` → `resources/read`），或
   - 用 `appOperation` 的 `listSkills` / `listSkillFiles` / `readSkillFile` 读取。
   只按当前会话实际使用的流程版本执行；流程文档读不到时，以会话中的计划和画布节点为准，并说明缺项。
7. 在 `<workspace>/.loop-toonflow/ledger.json` 建立或读取台账：首次从 `assets/ledger.example.json` 复制并填入画布、会话和模型；已有台账直接续跑，用会话与画布核对实际进度。

确认后向用户复述一句：画布、会话、当前阶段、下一步。然后等待“开始/继续”。

## 提示词语言

- 发给 Toonflow 的图片、视频、音频提示词默认用中文；用户明确要求英文时除外。

## 循环模式

用户说“开始/继续”后进入循环。每一轮只推进一个步骤：

1. 读取最新状态：`getAgentSession` 的新消息 + `getCanvas` / `getCanvasNodes` 的目标节点、输出和生成状态 + `.loop-toonflow/ledger.json` 里的阶段和尝试次数。
2. 判断当前步骤是“待执行”“已完成待验收”“返工中”还是“已完成”。
3. 待执行时，用 `runAgent` 给内置 Agent 一个明确动作：
   ```json
   {
     "target": { "connectionId": "...", "directory": "...", "canvasId": "..." },
     "args": {
       "prompt": "本步要求……完成后停下并汇报产物位置、你的自检结论和下一步。",
       "providerId": "来自会话",
       "modelId": "来自会话",
       "sessionFile": "所选会话文件名"
     }
   }
   ```
   `providerId` / `modelId` 必须取自该会话；会话没有模型记录时，先读 `getSettings` 或问用户，不要猜。
4. `runAgent` 返回本轮回复和 `sessionFile`。再读会话与画布，先做输入来源核验，再按下面的规则验收内容。
5. 合格：给内置 Agent 下一步的具体指令；不合格：给具体返工指令。重复直到用户叫停或整部短剧完成。

注意事项：

- `runAgent` 会等待本轮结束，不要并发开两轮；会话仍在生成时先读取状态等待，不要打断。
- 发起 `runAgent` 后尽快读取一次 `getAgentSession`，记下 `runId`，供用户中途要求停止时使用；外部工具支持后台执行时优先后台跑，前台阻塞会收不到运行中的停止消息。
- 内置 Agent 的回复中出现提问、确认请求或需要用户选择时，原样转达给用户并等待，不替用户作答。
- 不扩大已确认范围：新增数量、换模型、加生成次数等超出批准范围的动作，先让用户确认。
- 每一步都写台账：阶段、产物、判定、尝试次数、最佳版本、下一步；字段和追加规则见 `references/ledger.md`。上下文丢失时用会话和画布重建，台账只负责保留尝试与取舍。
- 每轮产物（图片、视频、文本）出来后，必须把工作区相对路径转换成绝对路径，用 Markdown 文件链接返回给用户；例如 `[S01-19 视频](D:\AI\toonflow-app\data\workspaces\assets\...\video.mp4)`。不要只给节点 ID、工作区相对路径或“已生成”字样；多个产物逐条列出。

## 节点摆放

- 新增节点前，先用 `findCanvasNodes` 查同一序号前缀的相关节点（例如 `S01-17`），用 `getCanvasNodes` 读取它们的 `position`。
- 新节点放在同一组旁边：优先接在该组最右侧节点的右边，保持相同 `y` 或按行对齐，留出固定间距；不要压在其他节点上，也不要放到画布空白角落。
- 该序号组还没有节点（新镜头）时，先读取上一个序号组节点的 `position`，把新节点放在上一组节点行的**正下方附近**：与上一组左端大致对齐，纵向留出约一个节点高度加少量间距（通常 300–500px），不要放到远处空白角落；同一新镜头的首帧、视频等节点按行排在这一行。`addNode` 返回实际 `position` 后再核对，被网格吸附或避让时以返回值为后续摆放基准。

## 输入来源核验（每次生成后、验收内容前必做）

- 给内置 Agent 下指令时同时给节点名称和节点 ID（例如「S01-17 尾帧-改2」`1bb4f1b9-...`），要求它把该节点的输出接到新节点输入，并报告新节点 ID 和输入边来源。
- 新节点生成后，先用 `findCanvasNodes` 确认节点真的在画布上，再用 `getCanvasEdges` 读取入边，逐条核对 `source`。
- 图片节点：底图/参考的 `source` 必须是计划中的节点 ID。出现别的图（尤其是同前缀的「尾帧-改」而不是「尾帧-改2」）直接判不合格，先改线或重建，不要因为画面好看就通过。
- 视频节点：首帧和尾帧的 `source` 必须分别正确，并核对连接顺序；顺序无法从边判断时，用 `node:getConfig` 或节点的引用顺序确认。
- 节点不存在时，产出无效，不得采用；只相信 `getCanvasEdges` 的实际 `source`，不相信 Agent 的文字说明。

## 质量判定

先看内置 Agent 的自检，再做输入来源核验（节点存在、输入边 source 正确），最后才验收内容：

- 它自己指出产出的问题 → 直接判不合格，不再重复检查。
- 它说无法判断，或说合格并建议下一步 → 你必须独立验收。
- 它没有自检 → 你必须独立验收。

验收方式：

- 文字：读取完整正文（会话回复、文本节点或文档），对照本阶段模板、计划与已有设定。
- 图片：直接读取生成图（节点输出或工作区文件），对照提示词、参考图、角色/场景设定和构图要求。
- 视频：读取视频后截取**前段、中段、后段三个关键帧**逐一查看，同时确认时长、分辨率、帧率和是否有声音。
  优先运行：
  ```sh
  node scripts/keyframes.mjs "<视频路径>"
  ```
  脚本默认输出到 `<视频名>.frames/`，并在 stdout 给出 `duration`、`width`、`height`、`fps`、`hasAudio` 和 `front/mid/back` 三帧路径；再逐张读取三帧。ffmpeg 不在 PATH 时，用 Toonflow 数据目录下 `ffmpeg/<平台>/` 里的可执行文件，通过 `--ffmpeg`/`--ffprobe` 传入。没有 Node 时退回 ffprobe/ffmpeg 手动截取：
  ```sh
  ffprobe -v error -show_entries format=duration -of csv=p=0 input.mp4
  ffmpeg -y -ss <前段秒> -i input.mp4 -frames:v 1 frame_front.png
  ffmpeg -y -ss <中段秒> -i input.mp4 -frames:v 1 frame_mid.png
  ffmpeg -y -ss <后段秒> -i input.mp4 -frames:v 1 frame_back.png
  ```
  工作区文件超过 `workspaceFiles` 的 20 MB 限制时，用本机路径交给脚本或 ffmpeg，不要把整段视频塞进对话。

通用合格线：内容与当前计划和提示词一致；角色、服装、道具、场景、时间连续；没有明显崩坏、穿模、肢体错误、乱码或额外主体；规格符合要求；能直接作为下一步的输入。

文字额外看：是否完整到可直接使用、是否遵守模板与篇幅、事实和设定是否自洽。
图片额外看：主体数量、姿态、视角、构图、比例、分辨率、参考角色一致性、手部与脸部。
视频额外看：三帧中的主体与动作是否连续、有无突变/融形/多肢、镜头运动是否符合、首帧是否衔接上一镜、台词口型是否对得上。

判定只给“合格 / 不合格”，并写一句原因和一条可执行修改点。

## 下一步

合格后，由你给出下一步的具体动作，而不是只说“继续”：

- 说清目标阶段、目标节点（ID 或名称）、要做什么、验收什么。
- 内置 Agent 不知道下一步时，用会话计划 + 画布最新产物 + 制作流程推断；只补一个明确的下一步，不一次列完整计划。
- 已有节点和已批准内容优先复用，不重做无关步骤。

## 返工

不合格时：

1. 内置 Agent 已给出修改建议 → 采用它的建议。
2. 没有建议 → 按上面的验收方式定位原因，给出修改建议。
3. 有多种方案 → 默认采用你推荐的方案（改动最小、保留已批准内容、风险最低）。

每次返工只改一个主要变量，并在指令里写清：目标节点、问题、改什么（提示词/模型/参数/参考图）、改完汇报什么。每次尝试都追加到台账的 `attempts`；最多尝试 3 次，第 3 次仍不满意时，从 3 次结果中选最接近计划、缺陷最少的一版作为最终产出，写进 `best`，说明取舍后进入下一步。

### 改图经验

- 第一版明显崩坏，或人物姿态、画面结构、视角大幅不符合预期：在原节点修改提示词、模型或参数后重新生成。
- 第一版整体没问题，只是细节需要修改：新建节点，基于第一版图片做微调（图生图/局部重绘），不要推倒重来。

### 改视频经验

- 基于首帧发现效果不佳：先改提示词。
- 改提示词后仍不好：尝试切换模型（LTX → WAN，前提是当前节点支持）。
- 人物有台词且正面需要对口型：WAN 只用来生成尾帧，再用 LTX 首尾帧模式重新生成视频。
- 首帧是特写，而视频需要切到其他视角或画面结构：必须用首尾帧；把特写和新视角分开生成，或舍弃特写、首帧改为全景。

## 多轮修改的收尾

- 同一张图或同一镜多轮修改时，每次新建的版本节点把 `nodeId` 记进台账的 `intermediate`；最终版本确认后（用户采用或验收通过），删除这一轮不再需要的中间版本节点。
- 保留：原始底图、最终采用版，以及被其他已批准产物或视频引用的节点。
- 删除前用 `getCanvasEdges` 检查中间节点是否还被引用；有引用就不删或先改线。只删本轮自己创建的中间版本，不删用户原始节点、资产节点或已批准输出。
- 用 `deleteNodes` 批量删除，核对回执的 `removedEdgeCount`；删除后更新台账，把 `intermediate` 清空并记下最终 `nodeId`。
- 中间节点上有用户手动改过、或无法确认归属时，先列出来问用户，不擅自删。

## 用户中途要求停止

用户在上一轮运行中发来“停止 / 先别跑 / 暂停”时：

1. 立刻停止推进，不再发新的 `runAgent`。
2. 读取当前会话 `getAgentSession`，记下 `running` 和 `runId`。
3. 这一轮是你用 `runAgent` 发起的：取消该次 MCP 调用（AbortSignal，或终止对应的后台进程）；MCP 取消会传到 Toonflow。
4. 这一轮是 Toonflow 页面或其他客户端发起的：调用 Toonflow 停止接口：
   `POST /api/agent/stop`
   `{ "directory": "<workspace>", "runIds": ["<runId>"] }`
   或运行：
   ```sh
   node scripts/stopAgent.mjs --directory "<workspace>" --run-id <runId>
   node scripts/stopAgent.mjs --directory "<workspace>" --session getAgentSession.json
   ```
   服务地址默认 `http://127.0.0.1:3000`，可用 `TOONFLOW_SERVER_URL` 覆盖；端口不是 3000 时从 Toonflow 页面地址取。
5. 停止后再次 `getAgentSession` 确认 `running=false`；确认前不要报告已停止。
6. `runId` 取不到、接口失败或页面已断开时如实说明，不要假装停止，也不要删会话或画布文件。
7. 前台调用无法同时接收停止消息时，说明停止要等当前调用返回；不要因此假称已经终止。

## 停止与汇报

- 用户说停止、整部短剧完成、或某步 3 次后按最佳版收尾时结束循环。
- 结束时给一份简短结果：已完成步骤、每步判定与尝试次数、最终采用版本、遗留问题、产物绝对路径链接。
- 只报告实际读取或验收过的内容；没看过的视频、没读全的文档如实说明。
