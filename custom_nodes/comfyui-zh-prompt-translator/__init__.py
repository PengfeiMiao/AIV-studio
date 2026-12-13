# -*- coding: utf-8 -*-
"""中文提示词自动翻译节点：检测中文 → MyMemory 在线翻译 → 失败回退本地 seq2seq 模型 → 仍失败则原样通过

中英混排的提示词（英文镜头描述 + 引号里的中文台词）会原样放行，不翻译。

模型目录：ComfyUI/models/text_translation/
  - nllb-200-distilled-600M（优先，质量更好，约 2.4GB）
  - opus-mt-zh-en（备选，约 300MB）
可用环境变量 TOONFLOW_ZH_EN_MODEL 指定其它目录。
CPU 推理，不占显存；首次使用时加载一次，之后常驻。
"""
import json
import logging
import os
import re
import threading
import time
import urllib.parse
import urllib.request

CJK_PATTERN = re.compile(r"[\u4e00-\u9fff]")
LATIN_PATTERN = re.compile(r"[A-Za-z]")
# 中英混排判定阈值：英文字母数 / (英文字母数 + 2 × 汉字数) ≥ 0.5
# 中文一个字的平均信息量约等于两个英文字母，用它把两种语言拉到同一量纲
MIXED_RATIO = 0.5
# 绕过系统/环境代理直连（MyMemory 国内可直连；Clash 系统代理可能拖慢或阻断）
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

_ROOT = os.path.dirname(os.path.abspath(__file__))
_MODEL_ROOT = os.path.abspath(os.path.join(_ROOT, "..", "..", "models", "text_translation"))
_CANDIDATES = [
    os.path.join(_MODEL_ROOT, "nllb-200-distilled-600M"),
    os.path.join(_MODEL_ROOT, "opus-mt-zh-en"),
]

_LOCAL = {"tokenizer": None, "model": None, "forced_bos": None, "dir": None, "failed": False}
_LOCAL_LOCK = threading.Lock()
_CACHE = {}
_CACHE_LIMIT = 256
# MyMemory 超额时会把这些提示塞进 translatedText，不能当译文用
_BAD_PREFIXES = ("MYMEMORY WARNING", "QUERY LENGTH LIMIT", "PLEASE SELECT TWO DISTINCT LANGUAGES")
_CHUNK = 450
# 小模型常把摄影术语译歪，这里做最小幅度的领域修正
_POST_EDIT = [
    (r"\bfilm-sensitive\b", "cinematic"),
    (r"\bphoto-level\b", "photorealistic"),
    (r"\b(?:silicon particles|particulate matter|film particles|particles of film)\b", "film grain"),
    (r"\bback to the lens\b", "with the back to the camera"),
    (r"\bwashing machine\b", "sink"),
    (r"\bnaked lips\b", "bare lips"),
    (r"\bnaked face\b", "bare face"),
]


def _log():
    return logging.getLogger("PromptTranslator")


def _mixed_ratio(text):
    """英文字母占「中英混排」的比重，用来判断这段提示词是不是已经是英文骨架。"""
    cjk = len(CJK_PATTERN.findall(text))
    latin = len(LATIN_PATTERN.findall(text))
    if not cjk:
        return 1.0
    return latin / (latin + 2 * cjk)


def _is_mixed(text):
    """中英混排的提示词原样放行。

    典型场景：作者已经用英文写好了镜头描述，只在引号里留中文台词
    （A-Heng said, "血?"），这时整段送进翻译模型会把台词译掉、还会把
    已有的英文改写一遍。只要英文占比够高就视为「已就绪」，不做任何处理。
    """
    return _mixed_ratio(text) >= MIXED_RATIO


def _has_weights(directory):
    try:
        for name in os.listdir(directory):
            if name.endswith((".bin", ".safetensors")) and os.path.getsize(os.path.join(directory, name)) > 50 * 1024 * 1024:
                return True
    except OSError:
        return False
    return False


def _resolve_model_dir():
    override = os.environ.get("TOONFLOW_ZH_EN_MODEL")
    if override and os.path.isdir(override) and _has_weights(override):
        return os.path.abspath(override)
    for directory in _CANDIDATES:
        if os.path.isdir(directory) and _has_weights(directory):
            return directory
    return None


def _load_local():
    """首次调用时加载本地模型；缺失或加载失败返回 None。"""
    if _LOCAL["model"] is not None:
        return _LOCAL
    if _LOCAL["failed"]:
        return None
    with _LOCAL_LOCK:
        if _LOCAL["model"] is not None:
            return _LOCAL
        directory = _resolve_model_dir()
        if not directory:
            _LOCAL["failed"] = True
            _log().warning("本地翻译模型不存在（%s），退回 MyMemory", _MODEL_ROOT)
            return None
        try:
            from transformers import AutoModelForSeq2SeqLM, AutoTokenizer
            tokenizer = AutoTokenizer.from_pretrained(directory, local_files_only=True)
            model = AutoModelForSeq2SeqLM.from_pretrained(directory, local_files_only=True).eval()
            forced_bos = None
            config_path = os.path.join(directory, "config.json")
            model_type = ""
            if os.path.isfile(config_path):
                with open(config_path, encoding="utf-8") as handle:
                    model_type = str(json.load(handle).get("model_type", ""))
            if model_type == "nllb" or hasattr(tokenizer, "src_lang"):
                tokenizer.src_lang = "zho_Hans"
                forced_bos = tokenizer.convert_tokens_to_ids("eng_Latn")
            _LOCAL.update(tokenizer=tokenizer, model=model, forced_bos=forced_bos, dir=directory)
            _log().info("本地翻译模型已加载：%s（%s）", directory, model_type or "marian")
            return _LOCAL
        except Exception as error:
            _LOCAL["failed"] = True
            _log().warning("本地翻译模型加载失败：%s，退回 MyMemory", error)
            return None


def _local_translate(text):
    results = _local_translate_batch([text])
    return results[0] if results else None


def _local_translate_batch(texts):
    loaded = _load_local()
    if not loaded:
        return None
    import torch
    tokenizer, model = loaded["tokenizer"], loaded["model"]
    batch = tokenizer(list(texts), return_tensors="pt", padding=True, truncation=True, max_length=512)
    # 贪心解码在小模型上会退化成"right-handed mouse"这类错误，beam 搜索明显更稳
    kwargs = {"max_new_tokens": 512, "num_beams": 4}
    if loaded["forced_bos"] is not None:
        kwargs["forced_bos_token_id"] = loaded["forced_bos"]
    with torch.no_grad():
        output = model.generate(**batch, **kwargs)
    decoded = tokenizer.batch_decode(output, skip_special_tokens=True)
    results = []
    for item in decoded:
        item = item.strip()
        for pattern, replacement in _POST_EDIT:
            item = re.sub(pattern, replacement, item, flags=re.IGNORECASE)
        results.append(item)
    return results


_MYMEMORY = {"disabled_until": 0.0, "last_error": ""}
# MyMemory 单次额度耗尽时会给 Retry-After=86400；拿不到就用这个默认冷却
_MYMEMORY_COOLDOWN = 1800
# MyMemory 的 q 上限是 500 字节，汉字 UTF-8 占 3 字节，150 字以内最安全
_MYMEMORY_CHUNK = 150


def _mymemory_available():
    return time.time() >= _MYMEMORY["disabled_until"]


def _mymemory_disable(seconds, reason):
    seconds = max(60, min(int(seconds or _MYMEMORY_COOLDOWN), 86400))
    _MYMEMORY["disabled_until"] = time.time() + seconds
    _MYMEMORY["last_error"] = reason
    _log().warning("MyMemory paused for %ss (%s); using local model meanwhile", seconds, reason)


def _mymemory_translate(text):
    q = urllib.parse.quote(text)
    url = "https://api.mymemory.translated.net/get?q=%s&langpair=zh-CN|en" % q
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    last = None
    # 429 是额度耗尽，重试没有意义；其它网络错误再试一次
    for _attempt in range(2):
        try:
            with _OPENER.open(req, timeout=10) as r:
                data = json.loads(r.read().decode("utf-8"))
            t = (data.get("responseData") or {}).get("translatedText", "")
            t = (t or "").strip()
            if not t:
                last = RuntimeError("empty result")
            elif t.upper().startswith(_BAD_PREFIXES):
                last = RuntimeError("invalid result: %s" % t[:40])
            elif CJK_PATTERN.search(t):
                # 没有匹配记忆时会原样回吐中文，这种结果不能当译文用
                last = RuntimeError("result still contains CJK, treated as untranslated")
            else:
                return t
        except urllib.error.HTTPError as error:
            if error.code == 429:
                retry_after = error.headers.get("Retry-After") if error.headers else None
                _mymemory_disable(retry_after, "HTTP 429 quota exhausted")
                raise
            last = error
        except Exception as error:
            last = error
    raise last or RuntimeError("empty result")


def _split_chunks(text, limit=_CHUNK):
    if len(text) <= limit:
        return [text]
    chunks, current = [], ""
    for segment in re.split(r"(?<=[。！？；\n])", text):
        if current and len(current) + len(segment) > limit:
            chunks.append(current)
            current = segment
        else:
            current += segment
    if current:
        chunks.append(current)
    return chunks


def _segments(text):
    """整段翻译会丢句子，按句切开再批量译，完整度明显更好。"""
    if len(text) <= 40:
        return [text]
    parts = [s for s in re.split(r"(?<=[。！？；\n])", text) if s.strip()]
    merged = []
    for part in parts:
        if merged and len(merged[-1]) < 24:
            merged[-1] += part
        else:
            merged.append(part)
    return merged or [text]


def _translate_text(text):
    if text in _CACHE:
        return _CACHE[text]
    log = _log()
    result = ""
    # 1) 优先在线 MyMemory：短句和常见表达的质量明显好于 600M 小模型
    if _mymemory_available():
        try:
            result = " ".join(
                part
                for part in (_mymemory_translate(chunk) for chunk in _split_chunks(text, _MYMEMORY_CHUNK))
                if part
            ).strip()
            if result:
                log.info("MyMemory translated")
        except Exception as error:
            log.warning("MyMemory failed (%s); falling back to local model", error)
            result = ""
    else:
        log.info("MyMemory cooling down (%s); using local model", _MYMEMORY["last_error"] or "unknown")
    # 2) 本地模型兜底
    if not result:
        segments = _segments(text)
        translated = _local_translate_batch(segments)
        if translated:
            result = " ".join(part for part in translated if part).strip()
    if result:
        if len(_CACHE) >= _CACHE_LIMIT:
            _CACHE.clear()
        _CACHE[text] = result
    return result


class PromptTranslatorZH:
    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text": ("STRING", {
                    "multiline": True,
                    "default": "一只雪豹站在画面中央，面向镜头，雪山针叶林背景，金色阳光穿透树梢，野生动物摄影，超精细毛发质感",
                }),
            }
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("translated_text",)
    FUNCTION = "translate"
    CATEGORY = "prompt"
    DESCRIPTION = "检测到中文时自动翻译为英文：优先 MyMemory 在线翻译（短句质量好），失败或额度耗尽时回退本地 NLLB-200 / MarianMT（离线），仍失败原样通过；无中文原样通过；中英混排（英文描述 + 中文台词）原样通过、不翻译。"

    def translate(self, text):
        # 日志走 logging（写文件），绝不 print 到 stdout——
        # 后台管道损坏时 stdout 写入会抛 OSError 导致整个工作流中断
        log = _log()
        try:
            if not text or not CJK_PATTERN.search(text):
                return (text,)
            if _is_mixed(text):
                log.info(
                    "mixed zh/en prompt (latin ratio %.2f), treated as dialogue, skip translation: %s",
                    _mixed_ratio(text), text,
                )
                return (text,)
            t = _translate_text(text)
            if t:
                log.info("zh->en: %s", t)
                return (t,)
            log.warning("empty translation, using original text")
            return (text,)
        except Exception as e:
            log.warning("translation failed (%s), using original text", e)
            return (text,)


NODE_CLASS_MAPPINGS = {"PromptTranslatorZH": PromptTranslatorZH}
NODE_DISPLAY_NAME_MAPPINGS = {"PromptTranslatorZH": "中文提示词自动翻译 (→EN)"}
