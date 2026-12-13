"""自动计算 LTX 多帧参考的关键帧索引。

用法：count 与 LTXVImgToVideoInplaceKJ 的 num_images 保持一致；
total_frames 与 EmptyLTXVLatentVideo.length 保持一致。
"""


class LTXMultiFrameIndices:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "count": ("INT", {"default": 2, "min": 2, "max": 8, "step": 1}),
                "total_frames": ("INT", {"default": 121, "min": 2, "max": 2000, "step": 1}),
            }
        }

    RETURN_TYPES = ("INT",) * 8
    RETURN_NAMES = tuple(f"index_{i}" for i in range(1, 9))
    FUNCTION = "run"
    CATEGORY = "LTX"

    def run(self, count, total_frames):
        count = max(2, min(8, int(count)))
        last = max(1, int(total_frames) - 1)
        values = [round(i * last / (count - 1)) for i in range(count)]
        values.extend([0] * (8 - count))
        return tuple(values)


NODE_CLASS_MAPPINGS = {"LTXMultiFrameIndices": LTXMultiFrameIndices}
NODE_DISPLAY_NAME_MAPPINGS = {"LTXMultiFrameIndices": "LTX 多帧自动索引"}
