#!/usr/bin/env node
/**
 * 读取 getAgentSession 的 JSON 结果，输出适合放进上下文的摘要。
 *
 * 用法：
 *   node scripts/mcp.mjs call appOperation --request-file getSession.json > session.json
 *   node scripts/sessionPeek.mjs session.json [--last 12] [--chars 800]
 */
import { readFileSync } from "node:fs";

function parseArgs(argv) {
  const options = { last: 12, chars: 800, file: undefined };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--last") options.last = Number(argv[++i]);
    else if (argv[i] === "--chars") options.chars = Number(argv[++i]);
    else options.file = argv[i];
  }
  return options;
}

function unwrap(value) {
  if (value?.structuredContent?.result) return value.structuredContent.result;
  if (value?.result) return value.result;
  if (Array.isArray(value?.messages)) return value;
  if (Array.isArray(value?.content)) {
    const text = value.content.find((item) => item?.type === "text")?.text;
    if (text) return unwrap(JSON.parse(text));
  }
  return value;
}

const { file, last, chars } = parseArgs(process.argv.slice(2));
if (!file) {
  console.error("用法: node scripts/sessionPeek.mjs <getAgentSession.json> [--last 12] [--chars 800]");
  process.exit(1);
}

function readText(path) {
  const buffer = readFileSync(path);
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return buffer.toString("utf16le").replace(/^\uFEFF/, "");
  if (buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer);
    swapped.swap16();
    return swapped.toString("utf16le").replace(/^\uFEFF/, "");
  }
  return buffer.toString("utf8").replace(/^\uFEFF/, "");
}

const session = unwrap(JSON.parse(readText(file)));
const messages = Array.isArray(session?.messages) ? session.messages : [];
const truncate = (text, limit = chars) => {
  const value = String(text ?? "").replace(/\s+/g, " ").trim();
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
};

console.log(`# 会话`);
console.log(`- file: ${session.file ?? ""}`);
console.log(`- name: ${session.name ?? ""}`);
console.log(`- provider/model: ${session.providerId ?? "?"} / ${session.modelId ?? "?"}`);
if (session.stats) console.log(`- stats: ${JSON.stringify(session.stats)}`);
if (session.contextUsage) console.log(`- context: ${JSON.stringify(session.contextUsage)}`);
console.log(`- messages: ${messages.length}`);

const slice = messages.slice(-last);
console.log(`\n# 最近 ${slice.length} 条`);
for (const [offset, message] of slice.entries()) {
  const index = messages.length - slice.length + offset + 1;
  const tools = (message.parts ?? []).filter((part) => part.type === "tool").map((part) => part.tool?.name).filter(Boolean);
  const toolLine = tools.length ? ` tools=[${[...new Set(tools)].join(", ")}]` : "";
  const error = message.error ? ` error=${truncate(message.error, 200)}` : "";
  console.log(`\n[${index}] ${message.role}${toolLine}${error}`);
  const body = truncate(message.content, chars);
  if (body) console.log(body);
}
