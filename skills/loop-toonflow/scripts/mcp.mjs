#!/usr/bin/env node
/**
 * 在外部工具没有原生 MCP 客户端时，用命令行调用 Toonflow MCP。
 *
 * 环境变量：
 *   TOONFLOW_MCP_URL      默认 http://127.0.0.1:10588/mcp
 *   TOONFLOW_MCP_TOKEN    访问凭证（必填，或改用 --runtime）
 *   TOONFLOW_MCP_RUNTIME  data/mcpRuntime<port>.json 路径，读取 url/token
 *   TOONFLOW_APP_DIR      Toonflow 仓库目录，默认 D:\AI\toonflow-app
 *
 * 用法：
 *   node scripts/mcp.mjs tools
 *   node scripts/mcp.mjs call getAppState
 *   node scripts/mcp.mjs call getCanvas --request-file request.json
 *   node scripts/mcp.mjs resources
 *   node scripts/mcp.mjs read "toonflow://skills/..."
 *
 * request.json 的结构就是工具的完整参数：
 *   { "target": { "connectionId": "...", "directory": "..." }, "args": { "include": ["canvases"] } }
 * 也可以不用文件，直接传 --args '{"include":["canvases"]}' 和 --target '{...}'。
 */
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { join } from "node:path";

function parseArgs(argv) {
  const options = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (item === "--url") options.url = argv[++i];
    else if (item === "--runtime") options.runtime = argv[++i];
    else if (item === "--request-file") options.requestFile = argv[++i];
    else if (item === "--args") options.args = argv[++i];
    else if (item === "--target") options.target = argv[++i];
    else if (item === "--timeout") options.timeout = Number(argv[++i]);
    else if (item === "--output") options.output = argv[++i];
    else if (item === "--help" || item === "-h") options.help = true;
    else positional.push(item);
  }
  return { options, positional };
}

function parseJson(value, label) {
  if (value === undefined) return undefined;
  if (value === "-") value = readFileSync(0, "utf8");
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${label} 不是合法 JSON`);
  }
}

async function main() {
  const { options, positional } = parseArgs(process.argv.slice(2));
  if (options.help || !positional.length) {
    console.log("用法: node scripts/mcp.mjs <tools|resources|call|read> [参数] [--runtime 文件] [--request-file JSON] [--url 地址] [--args JSON] [--target JSON] [--output 文件]");
    return;
  }
  const emit = (value) => {
    const text = JSON.stringify(value, null, 2);
    if (options.output) writeFileSync(options.output, text, "utf8");
    else console.log(text);
  };

  let endpoint = options.url || process.env.TOONFLOW_MCP_URL || "http://127.0.0.1:10588/mcp";
  let token = process.env.TOONFLOW_MCP_TOKEN;
  const runtimeFile = options.runtime || process.env.TOONFLOW_MCP_RUNTIME;
  if (runtimeFile) {
    const info = JSON.parse(await readFile(runtimeFile, "utf8"));
    if (info.url) endpoint = info.url;
    if (info.token) token = info.token;
  }
  if (!token) throw new Error("缺少访问凭证：设置 TOONFLOW_MCP_TOKEN 或传 --runtime");

  const appDir = process.env.TOONFLOW_APP_DIR || "D:\\AI\\toonflow-app";
  let sdk;
  try {
    const require = createRequire(join(appDir, "packages", "mcp", "package.json"));
    sdk = await import(pathToFileURL(require.resolve("@modelcontextprotocol/client")).href);
  } catch (error) {
    throw new Error(`无法从 ${appDir} 加载 MCP SDK：${error instanceof Error ? error.message : String(error)}`);
  }

  const transport = new sdk.StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new sdk.Client({ name: "loop-toonflow", version: "0.1.0" });

  try {
    await client.connect(transport);
    const command = positional[0];

    if (command === "tools") {
      const result = await client.listTools();
      emit(result.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })));
    } else if (command === "resources") {
      const result = await client.listResources();
      emit(result.resources);
    } else if (command === "read") {
      const uri = positional[1];
      if (!uri) throw new Error("read 需要资源 URI");
      const result = await client.readResource({ uri });
      emit(result);
    } else if (command === "call") {
      const name = positional[1];
      if (!name) throw new Error("call 需要工具名");
      let request;
      if (options.requestFile) {
        request = JSON.parse(await readFile(options.requestFile, "utf8"));
      } else {
        const args = parseJson(options.args, "--args") ?? {};
        const target = parseJson(options.target, "--target");
        request = target ? { target, args } : args;
      }
      const result = await client.callTool(
        { name, arguments: request },
        { timeout: options.timeout ?? 30 * 60_000 },
      );
      emit(result);
    } else {
      throw new Error(`未知命令 ${command}`);
    }
  } finally {
    await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
}

main().catch((error) => {
  console.error(`mcp: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
