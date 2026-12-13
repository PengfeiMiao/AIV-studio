#!/usr/bin/env node
/**
 * 从视频中截取前/中/后三个关键帧，并输出可解析的 JSON。
 *
 * 用法：
 *   node scripts/keyframes.mjs <video> [--out <dir>] [--times 10,50,90] [--ffmpeg <path>] [--ffprobe <path>]
 *
 * 依赖本机 ffmpeg / ffprobe。截图位置按视频时长百分比计算，默认取 10% / 50% / 90%，
 * 并会避开 0 秒和最后一帧。存在多张时标签为 front / mid / back，否则为 t<pct>。
 */
import { mkdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { basename, dirname, extname, join, resolve } from "node:path";

function fail(message) {
  console.error(`keyframes: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = { times: "10,50,90" };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (item === "--out") args.out = argv[++i];
    else if (item === "--times") args.times = argv[++i];
    else if (item === "--ffmpeg") args.ffmpeg = argv[++i];
    else if (item === "--ffprobe") args.ffprobe = argv[++i];
    else if (item === "--help" || item === "-h") args.help = true;
    else if (item.startsWith("--")) fail(`未知参数 ${item}`);
    else rest.push(item);
  }
  return { args, input: rest[0] };
}

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true });
  if (result.error?.code === "ENOENT") {
    fail(`找不到 ${command}，请安装 ffmpeg 或用 --ffmpeg/--ffprobe 指定路径`);
  }
  if (result.status !== 0) {
    fail(`${command} 执行失败：${(result.stderr || result.stdout || result.error || "").trim()}`);
  }
  return result.stdout.trim();
}

function probe(ffprobe, input) {
  const format = JSON.parse(run(ffprobe, [
    "-v", "error", "-show_entries", "format=duration", "-of", "json", input,
  ]));
  const duration = Number(format?.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) fail("无法读取视频时长");

  const streams = JSON.parse(run(ffprobe, [
    "-v", "error", "-select_streams", "v:0",
    "-show_entries", "stream=width,height,r_frame_rate,avg_frame_rate",
    "-of", "json", input,
  ]));
  const video = streams?.streams?.[0] ?? {};

  const audio = run(ffprobe, [
    "-v", "error", "-select_streams", "a",
    "-show_entries", "stream=index", "-of", "csv=p=0", input,
  ]);

  return {
    duration,
    width: Number(video.width) || null,
    height: Number(video.height) || null,
    fps: video.avg_frame_rate || video.r_frame_rate || null,
    hasAudio: Boolean(audio),
  };
}

const { args, input } = parseArgs(process.argv.slice(2));
if (args.help || !input) {
  console.log("用法: node scripts/keyframes.mjs <video> [--out <dir>] [--times 10,50,90] [--ffmpeg <path>] [--ffprobe <path>]");
  process.exit(args.help ? 0 : 1);
}

const videoPath = resolve(input);
const metadata = probe(
  args.ffprobe || process.env.FFPROBE_PATH || "ffprobe",
  videoPath,
);

const parts = (args.times || "10,50,90")
  .split(",")
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isFinite(value) && value >= 0 && value <= 100);
if (!parts.length) fail("--times 需要 0–100 的逗号分隔数字");

const labels = parts.length === 3
  ? ["front", "mid", "back"]
  : parts.map((value) => `t${value}`);
const outputDir = resolve(
  args.out || join(dirname(videoPath), `${basename(videoPath, extname(videoPath))}.frames`),
);
await mkdir(outputDir, { recursive: true });

const ffmpeg = args.ffmpeg || process.env.FFMPEG_PATH || "ffmpeg";
const margin = Math.min(0.05, metadata.duration / 20);
const frames = [];
for (let i = 0; i < parts.length; i++) {
  const raw = (metadata.duration * parts[i]) / 100;
  const time = Math.min(metadata.duration - margin, Math.max(margin, raw));
  const output = join(outputDir, `${labels[i]}.png`);
  run(ffmpeg, [
    "-y", "-ss", time.toFixed(3), "-i", videoPath,
    "-frames:v", "1", "-q:v", "2", "-update", "1", output,
  ]);
  frames.push({ label: labels[i], percent: parts[i], time: Number(time.toFixed(3)), path: output });
}

console.log(JSON.stringify({
  video: videoPath,
  duration: metadata.duration,
  width: metadata.width,
  height: metadata.height,
  fps: metadata.fps,
  hasAudio: metadata.hasAudio,
  frames,
}, null, 2));
