# -*- coding: utf-8 -*-
"""BBoxCrop169：以检测框为中心，自动算出覆盖框(+padding)的指定比例窗口，
从原图直接裁切。窗口按比例扩张（不变形）、贴图像边缘时自动平移（不切黑边）。
画布比例因此锁死（如 16:9），主体占比与焦点自动确定。"""
import torch


class BBoxCrop169:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "bboxes": ("BOUNDING_BOX",),
                "padding": ("INT", {"default": 32, "min": 0, "max": 512, "step": 1,
                                     "tooltip": "检测框四周额外保留的像素"}),
                "aspect_ratio": ("FLOAT", {"default": 1.7778, "min": 0.5, "max": 4.0, "step": 0.0001,
                                            "tooltip": "输出窗口宽高比，16:9=1.7778，9:16=0.5625"}),
                "anchor": (["center", "bottom"], {"tooltip": "窗口锚点：center=对准检测框中心；bottom=底边贴图底（全身立绘防裁头脚）"}),
            },
        }

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "crop"
    CATEGORY = "image/transform"

    def crop(self, image, bboxes, padding, aspect_ratio, anchor="center"):
        total_frames = image.shape[0]
        img_h = image.shape[1]
        img_w = image.shape[2]

        if not isinstance(bboxes, list):
            bboxes = [[bboxes]]
        elif len(bboxes) == 0:
            return (image,)

        crops = []
        for frame_idx in range(total_frames):
            frame_bboxes = bboxes[min(frame_idx, len(bboxes) - 1)]
            if not frame_bboxes:
                # 无检测框：退回整图中心按比例裁
                x1, y1, x2, y2 = self._ratio_window(
                    img_w / 2, img_h / 2, img_w / 2, img_h / 2, aspect_ratio, img_w, img_h, padding, "center")
            else:
                x1 = min(int(b["x"]) for b in frame_bboxes) - padding
                y1 = min(int(b["y"]) for b in frame_bboxes) - padding
                x2 = max(int(b["x"] + b["width"]) for b in frame_bboxes) + padding
                y2 = max(int(b["y"] + b["height"]) for b in frame_bboxes) + padding
                cx = (x1 + x2) / 2
                cy = (y1 + y2) / 2
                x1, y1, x2, y2 = self._ratio_window(
                    cx, cy, (x2 - x1) / 2, (y2 - y1) / 2, aspect_ratio, img_w, img_h, 0, anchor)

            # 兜底：退化窗口回到整图比例裁
            if x2 <= x1 or y2 <= y1:
                x1, y1, x2, y2 = self._ratio_window(
                    img_w / 2, img_h / 2, img_w / 2, img_h / 2, aspect_ratio, img_w, img_h, 0, "center")

            x1, y1 = max(0, x1), max(0, y1)
            x2, y2 = min(img_w, x2), min(img_h, y2)
            crops.append(image[frame_idx, y1:y2, x1:x2, :])

        return (torch.stack(crops),)

    @staticmethod
    def _ratio_window(cx, cy, half_w, half_h, ratio, img_w, img_h, padding, anchor="center"):
        """以 (cx,cy) 为中心求 ratio 比例、覆盖 half_w/half_h(+padding) 的窗口，
        超出图像边界时平移而不是缩边（保证比例不变）。
        anchor: center=窗口中心对准框中心；bottom=窗口底边贴图像底边（全身立绘地面线）。"""
        half_w = half_w + padding
        half_h = half_h + padding
        # 扩张到目标比例：取长轴方向
        if half_w / max(half_h, 1e-6) < ratio:
            half_w = half_h * ratio
        else:
            half_h = half_w / ratio
        # 窗口超出图像：以图像为上限再回到比例（宁可少留边也不变形）
        if half_w * 2 > img_w:
            half_w = img_w / 2
            half_h = half_w / ratio
        if half_h * 2 > img_h:
            half_h = img_h / 2
            half_w = half_h * ratio
        # 按锚点放置窗口
        if anchor == "bottom":
            cy = img_h - half_h
            cx = min(max(cx, half_w), img_w - half_w)
        else:
            cx = min(max(cx, half_w), img_w - half_w)
            cy = min(max(cy, half_h), img_h - half_h)
        x1 = int(round(cx - half_w))
        y1 = int(round(cy - half_h))
        x2 = int(round(cx + half_w))
        y2 = int(round(cy + half_h))
        return x1, y1, x2, y2


NODE_CLASS_MAPPINGS = {"BBoxCrop169": BBoxCrop169}
NODE_DISPLAY_NAME_MAPPINGS = {"BBoxCrop169": "16:9 锁定裁切 (检测框中心)"}
