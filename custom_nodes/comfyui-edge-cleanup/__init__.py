"""EdgeCleanup：清理要向外扩展的那条边上的暗点。

扩图时这些暗点会被 FLUX Fill 沿边拉成一条暗带，接缝非常明显。这里只处理外侧几条像素：
某像素比它旁边（往图内 band 像素）的像素暗太多，就判定为暗点，用内侧像素覆盖。
整体偏暗的画面（夜景、黑幕）不会被动到，因为内侧同样是暗的。
"""

import logging

import numpy as np
import torch


class EdgeCleanup:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "edges": ("STRING", {"default": "top",
                                     "tooltip": "要检查的边，逗号分隔：top,bottom,left,right"}),
                "band": ("INT", {"default": 6, "min": 1, "max": 64, "step": 1,
                                 "tooltip": "检查/取样的像素宽度"}),
                "threshold": ("FLOAT", {"default": 0.55, "min": 0.1, "max": 0.95, "step": 0.05,
                                        "tooltip": "外侧亮度 / 内侧亮度 低于该值算暗点"}),
            }
        }

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "run"
    CATEGORY = "image"
    DESCRIPTION = "清除扩展边上的暗点（黑边、暗斑），避免扩图时被拉成暗带。"

    def run(self, image, edges, band, threshold):
        wanted = {name.strip().lower() for name in edges.split(",") if name.strip()}
        arr = image.clamp(0, 1).cpu().numpy().astype(np.float32)
        total = 0
        for index in range(arr.shape[0]):
            total += _clean(arr[index], wanted, band, threshold)
        if total:
            logging.getLogger("EdgeCleanup").info("cleaned %d dark pixels on edges: %s", total, edges)
        return (torch.from_numpy(arr),)


def _clean(image, wanted, band, threshold):
    height, width = image.shape[:2]
    lum = image[..., 0] * 0.299 + image[..., 1] * 0.587 + image[..., 2] * 0.114
    cleaned = 0

    for edge in ("top", "bottom", "left", "right"):
        if edge not in wanted:
            continue
        horizontal = edge in ("top", "bottom")
        size = height if horizontal else width
        limit = min(band, size // 4)
        for depth in range(limit):
            if edge in ("top", "left"):
                outer, inner = depth, min(depth + band, size - 1)
            else:
                outer, inner = size - 1 - depth, max(size - 1 - depth - band, 0)
            if outer == inner:
                break

            outer_lum = lum[outer] if horizontal else lum[:, outer]
            inner_lum = lum[inner] if horizontal else lum[:, inner]
            dark = (outer_lum / np.maximum(inner_lum, 0.02) < threshold) & (inner_lum > 0.08)
            if not dark.any():
                continue
            if horizontal:
                image[outer][dark] = image[inner][dark]
            else:
                image[:, outer][dark] = image[:, inner][dark]
            cleaned += int(dark.sum())
    return cleaned


def _edge_trim(profile, budget):
    """profile: 从边缘往里的一维亮度序列。返回该边应该裁掉几行/列。

    窄暗带（32px 内能恢复到 97%）才算暗边：既要明显更暗，又要是"贴边的一条"。
    """
    count = min(budget, len(profile) - 2)
    if count <= 0:
        return 0
    ref = float(profile[-1])
    steps = np.diff(profile)
    base = float(np.median(np.abs(steps[4:]))) if len(steps) > 8 else 0.0
    jump = max(1.5 / 255, base * 3.0)

    ladder = 0
    while ladder < count and profile[ladder + 1] > profile[ladder] and steps[ladder] > jump:
        ladder += 1

    dark = np.nonzero(profile[:count] < ref * 0.95)[0]
    band = int(dark[-1]) + 1 if len(dark) and profile[0] < ref * 0.95 and dark[-1] < 32 else 0

    # 平滑暗角/渐变黑边：内侧平台亮度的 98% 作为恢复点；只走单调上升的渐变
    plateau = float(np.median(profile[max(1, count // 2):count]))
    ramp = 0
    if plateau > 0.1 and profile[0] < plateau * 0.92:
        hits = np.nonzero(profile[1:count] >= plateau * 0.98)[0]
        if len(hits):
            end = int(hits[0]) + 1
            segment = np.diff(profile[:end + 1])
            if len(segment) and float((segment >= -0.01).mean()) > 0.85:
                ramp = end
    return max(ladder, band, ramp)


class EdgeTrim:
    """扩边前先裁掉边缘暗带：先裁再扩，模型看到的就是最终画幅，事后不用再切。"""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "edges": ("STRING", {"default": "top",
                                     "tooltip": "要检查的边，逗号分隔：top,bottom,left,right"}),
                "max_trim": ("INT", {"default": 32, "min": 0, "max": 64, "step": 1,
                                     "tooltip": "每条边最多裁几行/列"}),
            }
        }

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "run"
    CATEGORY = "image"
    DESCRIPTION = "扩边前裁掉边缘的暗带（黑边、暗角），避免扩图后接缝处多出一条暗线。"

    def run(self, image, edges, max_trim):
        wanted = {name.strip().lower() for name in edges.split(",") if name.strip()}
        arr = image.clamp(0, 1).cpu().numpy().astype(np.float32)
        outputs = []
        for index in range(arr.shape[0]):
            outputs.append(_trim_edges(arr[index], wanted, max_trim))
        return (torch.from_numpy(np.stack(outputs)),)


def _trim_edges(image, wanted, max_trim):
    if max_trim <= 0:
        return image
    height, width = image.shape[:2]
    keep_rows = np.ones(height, bool)
    keep_cols = np.ones(width, bool)
    lum = image[..., 0] * 0.299 + image[..., 1] * 0.587 + image[..., 2] * 0.114
    window = max(max_trim * 2, 64)

    # 必须按 8 的倍数裁：源图要留在 latent 格上，接缝才不会落在格子中间。
    # 裁出非 8 倍数的尺寸时，Flux Fill 会把补边的 0.5 灰底色混进扩图区，
    # 右/下边缘出现一条十几级、几十像素宽的发白雾带（实测裁 23 必现，裁 16 干净）。
    def aligned(count):
        return count - count % 8

    if "top" in wanted:
        span = min(height, window)
        count = aligned(_edge_trim(lum[:span].mean(axis=1), max_trim))
        keep_rows[:count] = False
    if "bottom" in wanted:
        span = min(height, window)
        count = aligned(_edge_trim(lum[height - span:][::-1].mean(axis=1), max_trim))
        keep_rows[height - count:] = False
    if "left" in wanted:
        span = min(width, window)
        count = aligned(_edge_trim(lum[:, :span].mean(axis=0), max_trim))
        keep_cols[:count] = False
    if "right" in wanted:
        span = min(width, window)
        count = aligned(_edge_trim(lum[:, width - span:][:, ::-1].mean(axis=0), max_trim))
        keep_cols[width - count:] = False
    return image[keep_rows][:, keep_cols]


NODE_CLASS_MAPPINGS = {"EdgeCleanup": EdgeCleanup, "EdgeTrim": EdgeTrim}
NODE_DISPLAY_NAME_MAPPINGS = {
    "EdgeCleanup": "边缘暗点清理 (Edge Cleanup)",
    "EdgeTrim": "扩边前裁暗边 (Edge Trim)",
}
