"""FaceBoxMask：按序号选一张人脸，用 SAM 生成精确蒙版。

配合 FLUX.2 / QWEN 的 SetLatentNoiseMask 使用，保证只重绘目标人物。
"""

import os

import numpy as np
import torch
from PIL import Image, ImageFilter

import folder_paths

try:
    from segment_anything import SamPredictor, sam_model_registry
except Exception as error:  # pragma: no cover
    SamPredictor = None
    sam_model_registry = None
    _SAM_IMPORT_ERROR = error

_SAM_CACHE = {}


def _list_models(folder, exts):
    try:
        names = folder_paths.get_filename_list(folder)
    except Exception:
        names = []
    # 统一成正斜杠，避免 Windows 反斜杠在 API 调用里转义出错
    return [n.replace("\\", "/") for n in names if os.path.splitext(n)[1].lower() in exts]


def _load_sam(name):
    if SamPredictor is None:
        raise RuntimeError(f"segment_anything 未安装：{_SAM_IMPORT_ERROR}")
    if name in _SAM_CACHE:
        return _SAM_CACHE[name]
    path = folder_paths.get_full_path("sams", name.replace("/", os.sep))
    if not path or not os.path.exists(path):
        raise RuntimeError(f"SAM 模型不存在：{name}")
    model = sam_model_registry["vit_b"](checkpoint=path)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model.to(device)
    _SAM_CACHE[name] = SamPredictor(model)
    return _SAM_CACHE[name]


class FaceBoxMask:
    @classmethod
    def INPUT_TYPES(cls):
        bbox_models = _list_models("ultralytics", {".pt"})
        sam_models = _list_models("sams", {".pth", ".pt"})
        return {
            "required": {
                "image": ("IMAGE",),
                "face_index": ("INT", {"default": 1, "min": 1, "max": 10, "step": 1,
                                       "tooltip": "从左到右第几张脸，1 = 最左边"}),
                "expand": ("INT", {"default": 12, "min": 0, "max": 128, "step": 1,
                                   "tooltip": "蒙版外扩像素，盖住发际线和下颌"}),
                "bbox_model": (bbox_models or ["bbox/face_yolov8m.pt"],),
                "sam_model": (sam_models or ["sam_vit_b_01ec64.pth"],),
            }
        }

    RETURN_TYPES = ("MASK",)
    RETURN_NAMES = ("mask",)
    FUNCTION = "run"
    CATEGORY = "mask"

    def run(self, image, face_index, expand, bbox_model, sam_model):
        from ultralytics import YOLO

        tensor = image[0] if image.dim() == 4 else image
        arr = (tensor.clamp(0, 1).cpu().numpy() * 255).astype(np.uint8)
        pil = Image.fromarray(arr)
        width, height = pil.size

        bbox_path = folder_paths.get_full_path("ultralytics", bbox_model.replace("/", os.sep))
        if not bbox_path:
            raise RuntimeError(f"人脸检测模型不存在：{bbox_model}")
        result = YOLO(bbox_path).predict(pil, conf=0.35, verbose=False)[0]
        boxes = result.boxes.xyxy.cpu().numpy() if result.boxes is not None else np.zeros((0, 4))
        if len(boxes) == 0:
            raise RuntimeError("没有检测到人脸，请换一张更清晰或更大的图")

        order = sorted(range(len(boxes)), key=lambda i: boxes[i][0])
        idx = min(max(face_index - 1, 0), len(order) - 1)
        box = boxes[order[idx]]

        predictor = _load_sam(sam_model)
        predictor.set_image(np.array(pil))
        masks, scores, _ = predictor.predict(box=box.astype(np.float32), multimask_output=True)
        mask = masks[int(np.argmax(scores))].astype(np.uint8) * 255
        mask_img = Image.fromarray(mask, mode="L")
        if expand > 0:
            mask_img = mask_img.filter(ImageFilter.MaxFilter(expand * 2 + 1))

        out = np.array(mask_img, dtype=np.float32) / 255.0
        return (torch.from_numpy(out)[None, ...],)


NODE_CLASS_MAPPINGS = {"FaceBoxMask": FaceBoxMask}
NODE_DISPLAY_NAME_MAPPINGS = {"FaceBoxMask": "Face Box Mask (SAM)"}
