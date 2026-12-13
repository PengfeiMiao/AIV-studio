#!/usr/bin/env node
/**
 * 停止 Toonflow 内置 Agent 正在运行的一轮对话。
 *
 * 环境变量：
 *   TOONFLOW_SERVER_URL  Toonflow 主服务地址，默认 http://127.0.0.1:3000
 *
 * 用法：
 *   node scripts/stopAgent.mjs --directory "<workspace>" --run-id <uuid>
 *   node scripts/stopAgent.mjs --directory "<workspace>" --session getAgentSession.json
 *
 * --session 指向 scripts/mcp.mjs 保存的 getAgentSession 结果，自动读取 running/runId。
 */
import { readFileSync } from "node:fs";

function parseArgs(argv) {
  const options = { runIds: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--directory") options.directory = argv[++i];
    else if (argv[i] === "--run-id") options.runIds.push(...String(argv[++i]).split(",").filter(Boolean));
    else if (argv[i] === "--session") options.session = argv[++i];
    else if (argv[i] === "--server") options.server = argv[++i];
    else if (argv[i] === "--help" || argv[i] === "-h") options.help = true;
  }
  return options;
}

function unwrap(value) {
  if (value?.structuredContent?.result) return value.structuredContent.result;
  if (value?.result) return value.result;
  if (Array.isArray(value?.content)) {
    const text = value.content.find((item) => item?.type === "text")?.text;
    if (text) return unwrap(JSON.parse(text));
  }
  return value;
}

const options = parseArgs(process.argv.slice(2));
if (options.help || !options.directory) {
  console.log("用法: node scripts/stopAgent.mjs --directory <workspace> (--run-id <uuid> | --session <getAgentSession.json>) [--server http://127.0.0.1:3000]");
  process.exit(options.help ? 0 : 1);
}
if (options.session) {
  const session = unwrap(JSON.parse(readFileSync(options.session, "utf8")));
  if (session?.runId) options.runIds.push(session.runId);
  if (session?.running === false) {
    console.log(JSON.stringify({ stopped: false, message: "会话当前没有运行中的任务" }));
    process.exit(0);
  }
}
options.runIds = [...new Set(options.runIds)];
if (!options.runIds.length) {
  console.error("stopAgent: 没有可用的 runId；请传 --run-id 或包含 runId 的 getAgentSession 结果");
  process.exit(1);
}

const server = (options.server || process.env.TOONFLOW_SERVER_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const response = await fetch(`${server}/api/agent/stop`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-toonflow-workspace": "1",
    Origin: server,
    Referer: `${server}/`,
  },
  body: JSON.stringify({ directory: options.directory, runIds: options.runIds }),
});
const text = await response.text();
if (!response.ok) {
  console.error(`stopAgent: HTTP ${response.status} ${text.slice(0, 500)}`);
  process.exit(1);
}
console.log(text);
