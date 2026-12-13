#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""扫描 ComfyUI models，检查 manifests/models.json 是否与实际一致。

用法：
  python scripts/scan-models.py --comfy D:\\AI\\ComfyUI
  python scripts/scan-models.py --comfy D:\\AI\\ComfyUI --write-detected

退出码：manifest 里 required=true 的模型缺失时返回 1；未登记的新模型只提示。
"""
import argparse
import json
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--comfy", required=True)
    ap.add_argument("--manifest", default=str(Path(__file__).parent.parent / "manifests" / "models.json"))
    ap.add_argument("--min-mb", type=int, default=20)
    ap.add_argument("--write-detected", action="store_true", help="把未登记模型写到 manifests/models.detected.json")
    args = ap.parse_args()

    comfy = Path(args.comfy).resolve()
    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    tracked = {}
    missing = []
    for m in manifest["models"]:
        dest = comfy / m["dest"]
        tracked[str(dest).lower()] = m
        if m.get("source", {}).get("type") == "auto":
            continue
        exists = dest.is_dir() and any(dest.rglob("*")) or dest.is_file()
        if not exists:
            missing.append(m)
            flag = "REQUIRED" if m.get("required") else "optional"
            print(f"[missing:{flag}] {m['id']} -> {dest}")

    found = []
    models_root = comfy / "models"
    if models_root.exists():
        for p in models_root.rglob("*"):
            if not p.is_file():
                continue
            size_mb = p.stat().st_size / 1024 / 1024
            if size_mb < args.min_mb:
                continue
            rel = p.relative_to(comfy)
            found.append((str(rel), round(size_mb, 1)))

    untracked = [(rel, mb) for rel, mb in found if str(comfy / rel).lower() not in tracked]
    if untracked:
        print("\n未登记的大文件（可加到 manifests/models.json）：")
        for rel, mb in sorted(untracked):
            print(f"  {mb:9.1f} MB  {rel}")

    if args.write_detected:
        out = Path(args.manifest).parent / "models.detected.json"
        out.write_text(json.dumps({
            "note": "由 scan-models.py 生成，source 需要人工补充",
            "models": [{"id": Path(rel).stem, "file": Path(rel).name, "dest": rel, "mb": mb, "source": {"type": "manual"}} for rel, mb in sorted(untracked)]
        }, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\n已写入 {out}")

    required_missing = [m for m in missing if m.get("required")]
    print(f"\n登记 {len(tracked)} 个，缺失 {len(missing)} 个（required {len(required_missing)}），未登记大文件 {len(untracked)} 个。")
    return 1 if required_missing else 0


if __name__ == "__main__":
    raise SystemExit(main())
