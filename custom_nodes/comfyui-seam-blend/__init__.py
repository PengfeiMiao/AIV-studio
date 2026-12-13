"""SeamBlend：扩图解码后的接缝找平。

扩图区域和原图区域在接缝两侧常有 1~3 个亮度的台阶，哪怕蒙版羽化了，
在天空这种平滑渐变上也看得出一条线。这里沿接缝方向逐列（或逐行）
把两侧各拟合一条直线，求出接缝处的"水平差 + 斜率差"，再乘上线性的
衰减权重重叠回扩出的区域：接缝处完全对齐，越远补偿越小，另一端归零。
"""

import numpy as np
import torch


class SeamBlend:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "left": ("INT", {"default": 0, "min": 0, "max": 8192, "step": 1}),
                "top": ("INT", {"default": 0, "min": 0, "max": 8192, "step": 1}),
                "right": ("INT", {"default": 0, "min": 0, "max": 8192, "step": 1}),
                "bottom": ("INT", {"default": 0, "min": 0, "max": 8192, "step": 1}),
                "band": ("INT", {"default": 8, "min": 2, "max": 64, "step": 1,
                                 "tooltip": "接缝两侧各取多少像素做拟合"}),
                "smooth": ("INT", {"default": 33, "min": 1, "max": 256, "step": 2,
                                   "tooltip": "沿接缝方向平滑，避免单列噪声拉出竖条"}),
                "blend": ("INT", {"default": 3, "min": 0, "max": 16, "step": 1,
                                  "tooltip": "接缝两侧各几像素做一次小半径柔化，抹掉 1~3 级的残留台阶"}),
                "feather": ("INT", {"default": 0, "min": 0, "max": 64, "step": 1,
                                    "tooltip": "补边时的羽化像素；取样找平会跳过这段被模型染色的区域"}),
                "trim_rows": ("INT", {"default": 0, "min": 0, "max": 64, "step": 1,
                                      "tooltip": "上下接缝最多裁几行（实际裁多少由检测决定）"}),
                "trim_cols": ("INT", {"default": 0, "min": 0, "max": 64, "step": 1,
                                      "tooltip": "左右接缝最多裁几列（实际裁多少由检测决定）"}),
            }
        }

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "run"
    CATEGORY = "image"
    DESCRIPTION = "消除扩图接缝：自动检测接缝处原图侧的暗边行数并裁掉，再做亮度/斜率找平。"

    def run(self, image, left, top, right, bottom, band, smooth, blend, feather, trim_rows, trim_cols):
        arr = image.clamp(0, 1).cpu().numpy().astype(np.float32)
        outputs = []
        for index in range(arr.shape[0]):
            frame = _trim(arr[index], left, top, right, bottom, trim_rows, trim_cols)
            frame, l2, t2, r2, b2 = frame
            _level(frame, l2, t2, r2, b2, band, smooth, feather)
            _soften(frame, l2, t2, r2, b2, blend)
            outputs.append(frame)
        return (torch.from_numpy(np.stack(outputs)),)


def _box(values, radius):
    """沿接缝方向做滑动平均，边缘复制填充。values: [N, 3]"""
    if radius <= 1 or len(values) < 3:
        return values
    half = radius // 2
    padded = np.pad(values, ((half, half), (0, 0)), mode="edge")
    kernel = np.ones(radius, dtype=np.float32) / radius
    return np.stack([np.convolve(padded[:, c], kernel, mode="valid") for c in range(values.shape[1])], axis=1)


def _robust_offset(diff, smooth):
    """逐列色差里，人物/物体穿过接缝的那几列会差出十几级，会把整条带拉出一道竖印。
    这里把偏离中位数太多的列判为\"内容不同\"，用邻居插值，再沿接缝方向平滑。"""
    values = np.asarray(diff, dtype=np.float32)
    level = values.mean(axis=1)
    median = float(np.median(level))
    valid = np.abs(level - median) < 8.0 / 255
    if not valid.any():
        return np.broadcast_to(values.mean(axis=0), values.shape).astype(np.float32)
    return _box(_interp_rows(values, valid), smooth)


def _interp_rows(values, valid):
    index = np.arange(len(values))
    return np.stack([np.interp(index, index[valid], values[valid, c]) for c in range(values.shape[1])], axis=1)


def _fit_line(values, distances):
    """沿距离轴拟合直线，返回距离 0 处的值 and 斜率。values: [k, N, 3]"""
    d = np.asarray(distances, dtype=np.float32)
    center = d - d.mean()
    denom = float((center ** 2).sum())
    mean = values.mean(axis=0)
    if denom <= 0:
        return mean, np.zeros_like(mean)
    slope = (values * center[:, None, None]).sum(axis=0) / denom
    return mean - slope * d.mean(), slope


def _trim(image, left, top, right, bottom, trim_rows, trim_cols):
    """只切生成侧紧贴接缝的 trim_rows / trim_cols 行（默认 2）：切掉 Fill 在边界留下的亮/暗线。
    原图侧的暗边已经在扩边前由 EdgeTrim 裁掉了，这里不动原图像素。"""
    height, width = image.shape[:2]
    keep_rows = np.ones(height, bool)
    keep_cols = np.ones(width, bool)

    if top and trim_rows:
        gen = min(trim_rows, top - 1)
        keep_rows[top - gen:top] = False
        top -= gen
    if bottom and trim_rows:
        gen = min(trim_rows, bottom - 1)
        keep_rows[height - bottom:height - bottom + gen] = False
        bottom -= gen
    if left and trim_cols:
        gen = min(trim_cols, left - 1)
        keep_cols[left - gen:left] = False
        left -= gen
    if right and trim_cols:
        gen = min(trim_cols, right - 1)
        keep_cols[width - right:width - right + gen] = False
        right -= gen
    return image[keep_rows][:, keep_cols], left, top, right, bottom


def _soften(image, left, top, right, bottom, radius):
    """接缝两侧各 radius 像素做一次柔化，把残留的 1~3 级台阶摊开。
    只在平坦区域生效：先用 5px 竖直均值把 1px 的台阶抹掉再算梯度，
    人物轮廓这类真实边缘梯度大，权重接近 0，不会被糊。"""
    if radius <= 0:
        return
    height, width = image.shape[:2]
    window = radius * 2 + 1
    for axis, seam in ((0, top), (0, height - bottom), (1, left), (1, width - right)):
        size = height if axis == 0 else width
        if seam <= 0 or seam >= size:
            continue
        lo = max(0, seam - radius - 2)
        hi = min(size, seam + radius + 2)
        data = image[lo:hi] if axis == 0 else image[:, lo:hi]
        pad = ((radius, radius), (0, 0), (0, 0)) if axis == 0 else ((0, 0), (radius, radius), (0, 0))
        padded = np.pad(data, pad, mode="edge")
        acc = np.zeros_like(data)
        for offset in range(window):
            acc += padded[offset:offset + data.shape[0]] if axis == 0 else padded[:, offset:offset + data.shape[1]]
        acc /= window

        # 平坦度权重：竖直方向做 5 行均值后求梯度，1px 台阶被忽略、真实轮廓保留
        smooth_data = data
        for _ in range(2):
            prev = np.pad(smooth_data, ((1, 1), (0, 0), (0, 0)) if axis == 0 else ((0, 0), (1, 1), (0, 0)), mode="edge")
            smooth_data = (prev[0:-2] + prev[1:-1] + prev[2:]) / 3.0 if axis == 0 \
                else (prev[:, 0:-2] + prev[:, 1:-1] + prev[:, 2:]) / 3.0
        grad = np.abs(np.diff(smooth_data, axis=axis, append=smooth_data.take([-1], axis=axis))).mean(axis=-1)
        weight = np.clip(1.0 - grad / 0.05, 0.0, 1.0)
        weight = weight[..., None] if axis == 0 else weight[..., None]

        if axis == 0:
            image[lo:hi] = data * (1 - weight) + acc * weight
        else:
            image[:, lo:hi] = data * (1 - weight) + acc * weight


def _level(image, left, top, right, bottom, band, smooth, feather):
    height, width = image.shape[:2]
    sides = (
        ("top", top, top),
        ("bottom", bottom, height - bottom),
        ("left", left, left),
        ("right", right, width - right),
    )
    for name, pad, seam in sides:
        if pad <= 0:
            continue
        # 接缝两侧 feather 像素已经被模型柔和地染过色，取样要跳过它们
        skip = min(feather, max(pad - 8, 0))
        depth = min(band, max(pad - skip, 2))
        near = -(skip + depth)
        far = -skip
        inner = (np.arange(near, far, dtype=np.float32), np.arange(-far, -near, dtype=np.float32))
        outer = (inner[1], inner[0])
        if name == "top":
            gen = image[seam + near:seam + far, :, :]
            org = image[seam - far:seam - near, :, :]
            gen_dist, org_dist = inner
            axis_dist = np.arange(0, seam, dtype=np.float32) - seam
        elif name == "bottom":
            gen = image[seam - far:seam - near, :, :]
            org = image[seam + near:seam + far, :, :]
            gen_dist, org_dist = outer
            axis_dist = np.arange(seam, height, dtype=np.float32) - seam
        elif name == "left":
            gen = image[:, seam + near:seam + far, :].transpose(1, 0, 2)
            org = image[:, seam - far:seam - near, :].transpose(1, 0, 2)
            gen_dist, org_dist = inner
            axis_dist = np.arange(0, seam, dtype=np.float32) - seam
        else:
            gen = image[:, seam - far:seam - near, :].transpose(1, 0, 2)
            org = image[:, seam + near:seam + far, :].transpose(1, 0, 2)
            gen_dist, org_dist = outer
            axis_dist = np.arange(seam, width, dtype=np.float32) - seam

        gen_value, _ = _fit_line(gen, gen_dist)
        org_value, _ = _fit_line(org, org_dist)
        offset = _box((org_value - gen_value).astype(np.float32), smooth)

        # 只补水平差：斜率补偿会在接缝外累积出十几级的亮/暗块（曾把人物肩后顶出一块白）
        weight = np.clip(1.0 - np.abs(axis_dist) / pad, 0.0, 1.0)
        correction = offset[None] * weight[:, None, None]

        if name == "top":
            image[0:seam, :, :] += correction
        elif name == "bottom":
            image[seam:height, :, :] += correction
        elif name == "left":
            image[:, 0:seam, :] += correction.transpose(1, 0, 2)
        else:
            image[:, seam:width, :] += correction.transpose(1, 0, 2)

    np.clip(image, 0.0, 1.0, out=image)


NODE_CLASS_MAPPINGS = {"SeamBlend": SeamBlend}
NODE_DISPLAY_NAME_MAPPINGS = {"SeamBlend": "扩图接缝找平 (Seam Blend)"}
