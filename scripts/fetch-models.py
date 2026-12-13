#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按 manifests/models.json 下载 ComfyUI 模型。

用法：
  python scripts/fetch-models.py --comfy D:\\AI\\ComfyUI
  python scripts/fetch-models.py --comfy D:\\AI\\ComfyUI --include ltx-dev-gguf,ltx-gemma
  python scripts/fetch-models.py --comfy D:\\AI\\ComfyUI --only-required

镜像：
  set HF_ENDPOINT=https://hf-mirror.com
  set HF_TOKEN=...        # gated 模型（LTX IC-LoRA）需要
"""
import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path


def human(n: int) -> str:
    return f"{n / 1024 / 1024:.1f} MB"


def download_url(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        done = 0
        while True:
            chunk = r.read(8 * 1024 * 1024)
            if not chunk:
                break
            f.write(chunk)
            done += len(chunk)
            if total:
                print(f"\r  {dest.name}: {done * 100 / total:5.1f}%", end="", flush=True)
    tmp.replace(dest)
    print(f"\r  {dest.name}: {human(dest.stat().st_size)}      ")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--comfy", required=True, help="ComfyUI 根目录")
    ap.add_argument("--manifest", default=str(Path(__file__).parent.parent / "manifests" / "models.json"))
    ap.add_argument("--only-required", action="store_true", help="只下载 required=true")
    ap.add_argument("--include", default="", help="逗号分隔的 id，只下载这些")
    ap.add_argument("--selection", default="", help="setup-selection.json 路径；按 capabilities 过滤")
    ap.add_argument("--capabilities", default="", help="逗号分隔：text2image,image2image,image2video")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    wanted = {x.strip() for x in args.include.split(",") if x.strip()}
    caps = {x.strip() for x in args.capabilities.split(",") if x.strip()}
    if args.selection:
        sel = json.loads(Path(args.selection).read_text(encoding="utf-8"))
        caps = {k for k, v in sel.get("capabilities", {}).items() if v}
        if not sel.get("system", {}).get("comfyui", True):
            print("selection 里 system.comfyui=false，跳过 ComfyUI 模型下载。")
            return 0
    if caps:
        print("能力范围：" + ", ".join(sorted(caps)))
    comfy = Path(args.comfy).resolve()
    missing, skipped = [], []

    for item in manifest["models"]:
        if wanted and item["id"] not in wanted:
            continue
        if caps and not (set(item.get("capabilities", [])) & caps):
            continue
        if args.only_required and not item.get("required"):
            continue
        dest = comfy / item["dest"]
        expected = int(item.get("mb", 0)) * 1024 * 1024
        actual = 0
        if dest.is_dir():
            actual = sum(p.stat().st_size for p in dest.rglob("*") if p.is_file())
        elif dest.exists():
            actual = dest.stat().st_size
        if actual and (expected == 0 or actual >= expected * 0.9):
            skipped.append(item["id"])
            print(f"[skip] {item['id']} -> {dest}")
            continue
        if item.get("source", {}).get("type") == "auto":
            print(f"[auto] {item['id']} {item['source'].get('note', '')}")
            continue
        print(f"[get ] {item['id']} -> {dest}")
        if args.dry_run:
            missing.append(item["id"])
            continue
        try:
            src = item["source"]
            if src["type"] == "url":
                download_url(src["url"], dest)
            elif src["type"] == "hf":
                from huggingface_hub import hf_hub_download
                import shutil
                dest.parent.mkdir(parents=True, exist_ok=True)
                downloaded = Path(hf_hub_download(
                    repo_id=src["repo"], filename=src["file"],
                    local_dir=str(dest.parent),
                    local_dir_use_symlinks=False,
                    token=os.environ.get("HF_TOKEN") or None,
                ))
                if downloaded.resolve() != dest.resolve():
                    shutil.copy2(downloaded, dest)
            elif src["type"] == "snapshot":
                from huggingface_hub import snapshot_download
                dest.mkdir(parents=True, exist_ok=True)
                snapshot_download(
                    repo_id=src["repo"], local_dir=str(dest),
                    allow_patterns=src.get("allow"),
                    token=os.environ.get("HF_TOKEN") or None,
                )
            elif src["type"] == "auto":
                print(f"  [auto] {src.get('note', '')}")
            else:
                raise ValueError(f"未知 source.type: {src['type']}")
        except Exception as exc:
            missing.append(item["id"])
            print(f"  [fail] {item['id']}: {exc}")
            if item.get("fallback"):
                print(f"  [hint] {item['fallback']}")

    print("\n完成。")
    if skipped:
        print("已存在：" + ", ".join(skipped))
    if missing:
        print("失败/未下载：" + ", ".join(missing))
        print("可重跑本脚本续传；gated 模型请设置 HF_TOKEN 或改用 ModelScope。")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
