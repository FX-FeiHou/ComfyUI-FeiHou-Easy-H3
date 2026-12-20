# SPDX-License-Identifier: Apache-2.0
"""Remake 替换模式: the conditioning the Viggle Remake swap LoRA was trained on.

Written after Viggle's ComfyUI nodes (Apache-2.0, huggingface.co/Viggle/Viggle-Remake);
nothing here imports them.  Compared with Easy H3's own reference mode:

* the source video is presented text-only: a ``<Video 1>:`` label with one
  ``<N seconds>`` stamp per 2 fps block, then ``<Picture N>:`` per image, then
  the prompt, each tokenized on its own (no vision tokens);
* the source video block carries no audio; its soundtrack (or silence) is the
  clean target audio, held with noise_mask 0 for the whole denoise;
* the source is encoded on the output canvas (pixel-aligned with the result),
  pictures at the output's short edge;
* sampling uses the swap schedule (6 steps), keyframes are dropped once
  sigma falls below 0.9;
* a continued segment opens with the previous frames held clean (prefix)
  instead of a keyframe guide.
"""

from __future__ import annotations

import hashlib
import logging
from collections import OrderedDict

import torch

import comfy.audio
import comfy.nested_tensor
import comfy.patcher_extension
import comfy.utils

FPS = 24
# Viggle's swap schedule (ManualSigmas of their remake_swap workflow).
SWAP_SIGMAS = (1.0, 0.990476, 0.965243, 0.923077, 0.8, 0.631579, 0.0)
KEYFRAME_UNTIL = 0.9
# The H3 video VAE encodes 17-frame groups into 5 latent frames.
PREFIX_GROUP = 17
WRAPPER_KEY = "feihou_easy_h3_remake_keyframe_until"


def swap_sigmas() -> torch.Tensor:
    return torch.tensor(SWAP_SIGMAS, dtype=torch.float32)


def lanczos(image: torch.Tensor, width: int, height: int) -> torch.Tensor:
    return comfy.utils.common_upscale(image[..., :3].movedim(-1, 1), width, height, "lanczos", "disabled").movedim(1, -1)


def cover(frames: torch.Tensor, width: int, height: int, chunk: int = 16) -> torch.Tensor:
    """Scale to cover ``width`` x ``height`` and centre-crop (frames in chunks)."""
    h, w = int(frames.shape[1]), int(frames.shape[2])
    if (h, w) == (height, width):
        return frames[..., :3]
    scale = max(width / w, height / h)
    sw, sh = max(width, round(w * scale)), max(height, round(h * scale))
    left, top = (sw - width) // 2, (sh - height) // 2
    parts = [lanczos(frames[i:i + chunk], sw, sh)[:, top:top + height, left:left + width]
             for i in range(0, int(frames.shape[0]), chunk)]
    return torch.cat(parts)


def picture_size(height: int, width: int, short_edge: int) -> tuple[int, int]:
    """A picture at the output's short edge, both sides rounded to 32 (no area cap)."""
    th = max(32, round(height * short_edge / min(height, width) / 32) * 32)
    tw = max(32, round(width * short_edge / min(height, width) / 32) * 32)
    return tw, th


def stamps(frames: int) -> list[float]:
    """The conditioner's 2 fps block labels of a clip: every 12th frame, merged in pairs, mean time of each pair."""
    idx, cursor = [], 0.0
    while round(cursor) < frames:
        if not idx or round(cursor) > idx[-1]:
            idx.append(round(cursor))
        cursor += FPS / 2
    t = [i / 2 for i in range(len(idx))]
    t += t[-1:] * (len(t) % 2)
    return [(t[i] + t[i + 1]) / 2 for i in range(0, len(t), 2)]


def label_segments(frames: int, pictures: int, prompt: str) -> tuple[str, ...]:
    return ("<Video 1>: ", *("<%.1f seconds>" % s for s in stamps(frames)),
            *("<Picture %d>: " % (i + 1) for i in range(pictures)), str(prompt))


def tokenize(clip, segments) -> dict:
    """Each segment tokenized on its own, concatenated (one batch)."""
    merged: dict = {}
    for segment in segments:
        for key, batches in clip.tokenize(segment).items():
            merged.setdefault(key, [[]])[0].extend(batches[0])
    return merged


def held_audio_latent(audio_vae, audio, latent: dict, frames: int) -> dict:
    """``latent`` with the soundtrack (silence when None) as clean target audio, noise_mask 0."""
    video, empty_audio = latent["samples"].unbind()
    audio_t = int(empty_audio.shape[-1])
    rate = int(getattr(audio_vae, "audio_sample_rate", 32000))
    n = round((frames + 1) / FPS * rate)
    wav = torch.zeros(2, n)
    if isinstance(audio, dict) and isinstance(audio.get("waveform"), torch.Tensor):
        wav, sr = audio["waveform"][0].float().cpu(), int(audio["sample_rate"])
        wav = wav.repeat(2, 1) if wav.shape[0] == 1 else wav[:2]
        wav = wav[:, :round(frames / FPS * sr)]
        if sr != rate:
            wav = comfy.audio.resample(wav, sr, rate)
    wav = torch.nn.functional.pad(wav, (0, max(0, n - wav.shape[1])))[:, :n]
    # Whole 800-sample latent frames: VAE.encode would centre-crop instead and shift the track.
    wav = torch.nn.functional.pad(wav, (0, -n % 800))
    held = audio_vae.encode(wav[None].movedim(1, -1))[..., :audio_t]
    if held.shape[-1] < audio_t:
        held = torch.nn.functional.pad(held, (0, audio_t - held.shape[-1]))
    held = held.to(empty_audio)
    output = dict(latent)
    output["samples"] = comfy.nested_tensor.NestedTensor((video, held))
    output["noise_mask"] = comfy.nested_tensor.NestedTensor((torch.ones_like(video), torch.zeros_like(held)))
    return output


def prefix_frames(skip: int) -> int:
    """Frames of a continued segment's head that can be held clean (whole 17-frame groups)."""
    return int(skip) // PREFIX_GROUP * PREFIX_GROUP


def apply_prefix(video_vae, latent: dict, prefix: torch.Tensor) -> dict:
    """The previous frames open this render, held clean (noise_mask 0) like the soundtrack."""
    k = int(prefix.shape[0])
    video, audio = latent["samples"].unbind()
    n = k // PREFIX_GROUP * 5
    if k % PREFIX_GROUP or not 0 < n < video.shape[2]:
        raise ValueError(f"Remake prefix needs a multiple of 17 frames shorter than the render, got {k}")
    mask = latent.get("noise_mask")
    if mask is not None:
        vmask, amask = mask.unbind()
    else:
        vmask, amask = torch.ones_like(video), torch.ones_like(audio)
    # The VAE encodes 17-frame groups and drops the last 3 latents: pad to 17m + 5, keep the first 5m.
    clean = video_vae.encode(torch.cat([prefix[..., :3], prefix[-1:, ..., :3].repeat(5, 1, 1, 1)]))[:, :, :n]
    video, vmask = video.clone(), vmask.clone()
    video[:, :, :n] = clean.to(video)
    vmask[:, :, :n] = 0
    output = dict(latent)
    output["samples"] = comfy.nested_tensor.NestedTensor((video, audio))
    output["noise_mask"] = comfy.nested_tensor.NestedTensor((vmask, amask))
    return output


# 原片脸部模糊 (H3 动作迁移预处理): the source face is blurred before <Video 1> is
# encoded, so the swap takes the look from the pictures while head, eye and
# mouth movement still show.  Strength = face width / Gaussian sigma (smaller =
# stronger).  自动 picks a strength per frame from how big the face is: a far,
# small face is barely blurred, a close-up gets the strongest level.
# 推理设备 (H3 动作迁移预处理): where the ONNX sessions of the face engine (SCRFD detection,
# ArcFace recognition) run.  自动 = GPU when this onnxruntime has CUDA, else CPU; a GPU that
# cannot start falls back to CPU.  The YOLO detectors, the depth model and video decoding
# are not affected.
DEVICE_AUTO, DEVICE_GPU, DEVICE_CPU = "自动", "GPU", "CPU"
DEVICE_CHOICES = [DEVICE_AUTO, DEVICE_GPU, DEVICE_CPU]
_DEVICE = [DEVICE_AUTO]


def cuda_available() -> bool:
    """True when this onnxruntime install can open CUDA sessions at all."""
    try:
        import onnxruntime as ort

        return "CUDAExecutionProvider" in ort.get_available_providers()
    except Exception:
        return False


def effective_device() -> str:
    """"cuda" / "cpu" for the current choice — 自动 and GPU both need a CUDA provider."""
    return "cuda" if _DEVICE[0] != DEVICE_CPU and cuda_available() else "cpu"


def _ctx_id() -> int:
    """insightface's ctx_id: 0 is the first CUDA device, -1 is CPU."""
    return 0 if effective_device() == "cuda" else -1


def ort_providers() -> list:
    """onnxruntime providers for the current choice (CPU kept last as the fallback)."""
    import onnxruntime as ort

    available = ort.get_available_providers()
    wanted = (("CUDAExecutionProvider", "CPUExecutionProvider") if effective_device() == "cuda"
              else ("CPUExecutionProvider",))
    return [p for p in wanted if p in available] or list(available)


def set_device(name) -> str:
    """Remember the 推理设备 for the next runs; returns "cuda"/"cpu", what will really be used.

    A change drops the cached ONNX sessions, which were built for the other device."""
    choice = str(name or DEVICE_AUTO).strip()
    if choice not in DEVICE_CHOICES:
        choice = DEVICE_AUTO
    if choice != _DEVICE[0]:
        _DEVICE[0] = choice
        _SCRFD.clear()
        _RECOGNIZER.clear()
    return effective_device()


FACE_BLUR_OFF = "关"
FACE_BLUR_AUTO = "自动"
LEVEL_DIVISORS = {1: 40.0, 2: 26.0, 3: 18.0, 4: 13.0, 5: 9.0, 6: 4.0}
FACE_BLUR_CHOICES = [FACE_BLUR_OFF, FACE_BLUR_AUTO, "1档", "2档", "3档", "4档", "5档", "6档"]
# 自动: face box height / frame height at which each level is reached (linear in between).
AUTO_RATIOS = ((0.04, 0.0), (0.07, 1.0), (0.10, 2.0), (0.14, 3.0), (0.18, 4.0), (0.22, 5.0))
# insightface's own face detector (SCRFD, from the buffalo_l pack that the person
# matching below already uses).  Measured 2026-11-24 on a 704x1264 vertical clip:
# face_yolov8m.pt returned no box at all in 3/8 sampled frames and a 695x1050
# full-body box in the other 5 (mask = 75% of the frame); at imgsz=1920 its boxes
# landed on the subject's chest/torso (0/8 on the face).  SCRFD hit the face in
# 48/48 frames, boxes 122-165 x 178-257 (mask = 4.5% of the frame).  The mask has
# to sit on a face, so SCRFD is the default; the YOLO models stay selectable.
SCRFD_DETECTOR = "scrfd_det_10g"
SCRFD_PACKS = ("buffalo_l", "antelopev2")     # insightface packs that ship det_10g.onnx
SCRFD_THRESH = 0.5                            # SCRFD scores are not on the YOLO conf scale
SCRFD_MAX_PIXELS = 480 * 896                  # detection input cap; same clip: 0.23MP 48/48 @0.063s,
                                              # 0.43MP 48/48 @0.118s, 0.88MP 48/48 @0.225s per frame
FACE_DETECTOR = SCRFD_DETECTOR
# Frames a missed detection is bridged across (a face that leaves for longer is not blurred).
MAX_GAP = 12
# --- 白模路径的三项降成本参数（2026-11-30 实测：832x1120 竖屏素材，RTX 5060 Ti）---
# 未优化前每帧：MediaPipe 头部分割 488 ms（CPU，白模路径最大的一项）、
# DepthAnythingV2-Large@518 199 ms（显卡）、SCRFD+ArcFace 70 ms、合成 ~10 ms = 1069 ms/帧。
#
# 头罩每 SEG_STRIDE 帧做一次，中间帧复用上一次的头罩。头罩位置在相邻帧之间几乎不动：
# 16 帧实测头部框逐帧位移中位 1px（最差 17px，集中在头发下沿），每 4 帧复用一次误差中位
# 0.5–5.5px、最大 26px，作用在 288x336 的头框上。488 ms 因此摊成 ~122 ms。
SEG_STRIDE = 4
# 分割器喂 SEG_INPUT_SCALE 倍尺寸、再把返回的 mask 放回原尺寸（分割器按输入尺寸出图）。
# 832x1120→416x560：413→310 ms/帧，头罩与全尺寸结果一致率 99.3%。再降到 208x280 只到
# 263 ms——MediaPipe 有 ~250 ms 固定开销，继续缩尺寸没有收益。
SEG_INPUT_SCALE = 0.5
# 深度图 input_size。深度只用来生成灰度浮雕，出图会被 resize 到高斯平滑后的放置尺寸，
# 312 在 300px 量级的头部框上已接近 1:1：158→82 ms/帧。
DEPTH_INPUT_SIZE = 312
_FACE_BOXES: OrderedDict = OrderedDict()  # frame key -> tuple of boxes (fractions), largest first
_FACE_BOX_LIMIT = 20000


def parse_face_blur(value):
    """None (关), an int level 1-6, or "auto", from a node choice or an md value (``3``, ``3档``, ``自动``, ``auto``)."""
    text = str(value if value is not None else "").strip().lower().replace("档", "").replace("级", "")
    if text in {"", "0", "关", "off", "none", "no", "false", "不模糊", "无"}:
        return None
    if text in {"自动", "auto"}:
        return "auto"
    if text.isdigit() and 1 <= int(text) <= 6:
        return int(text)
    raise ValueError(f"脸部模糊只能是 关 / 自动 / 1–6 档，得到「{value}」")


def level_divisor(level: float) -> float:
    """Divisor of a (fractional) level; 0 = no blur.  Interpolated in 1/divisor (blur strength)."""
    if level < 0.5:
        return 0.0
    low = max(1, min(6, int(level)))
    high = min(6, low + 1)
    frac = min(1.0, max(0.0, level - low))
    strength = (1 - frac) / LEVEL_DIVISORS[low] + frac / LEVEL_DIVISORS[high]
    return 1.0 / strength


def auto_level(box, frame_height: int) -> float:
    """自动: the level for a face this big in the frame."""
    ratio = (box[3] - box[1]) / max(1, frame_height)
    if ratio <= AUTO_RATIOS[0][0]:
        return 0.0
    for (r0, l0), (r1, l1) in zip(AUTO_RATIOS, AUTO_RATIOS[1:]):
        if ratio <= r1:
            return l0 + (l1 - l0) * (ratio - r0) / (r1 - r0)
    return AUTO_RATIOS[-1][1]


def _frame_key(frame: torch.Tensor, detector: str) -> bytes:
    """Content key of one frame, independent of its size: the same source frame in
    overlapping windows, the preview and the enlarged 2nd pass is detected once."""
    thumb = torch.nn.functional.interpolate(frame[..., :3].movedim(-1, 0)[None].float(), size=(32, 32), mode="area")
    coarse = (thumb.clamp(0, 1) * 31).round().to(torch.uint8)
    return hashlib.sha1(coarse.numpy().tobytes() + detector.encode("utf-8")).digest()


def detector_choices() -> list:
    """SCRFD first, then the face detectors installed under the ultralytics bbox folders."""
    choices = [SCRFD_DETECTOR]
    try:
        from .face_refine import _detectors
        choices.extend(c for c in _detectors() if c not in choices)
    except Exception:
        choices.append("face_yolov8m.pt")
    return choices


class _ScrfdBoxes:
    """ultralytics-shaped ``.boxes`` (``.xyxy`` / ``.conf``) for SCRFD, ordered by
    score instead of area — see ``all_face_boxes``."""

    def __init__(self, detections):
        self.xyxy = torch.tensor([[float(v) for v in d[:4]] for d in detections], dtype=torch.float32).reshape(-1, 4)
        self.conf = torch.tensor([float(d[4]) for d in detections], dtype=torch.float32)
        self.score_ordered = True


class _ScrfdResult:
    def __init__(self, detections):
        self.boxes = _ScrfdBoxes(detections)


class _ScrfdBackend:
    """insightface's SCRFD (det_10g.onnx) behind the ``model.predict(images, conf=...)`` call
    shape the detection cache below uses.  Images are uint8 BGR numpy, as built there.

    The ONNX file is opened directly (``model_zoo.scrfd.SCRFD(session=...)``), not through
    FaceAnalysis: that works with old and new insightface builds alike, never downloads a
    pack, and lets every frame size pass its own ``input_size`` to ``detect`` (the boxes come
    back in that frame's pixels).
    """

    def __init__(self, path: str):
        self.path = path
        self.det = None

    def _model(self):
        if self.det is None:
            import onnxruntime as ort
            from insightface.model_zoo import scrfd

            try:
                session = ort.InferenceSession(self.path, providers=ort_providers())
            except Exception as exc:
                if effective_device() == "cpu":
                    raise
                logging.warning("Easy H3 动作迁移预处理：人脸检测在显卡上起不来（%s），改用 CPU。", exc)
                session = ort.InferenceSession(self.path, providers=["CPUExecutionProvider"])
            self.det = scrfd.SCRFD(model_file=self.path, session=session)
        return self.det

    def predict(self, images, conf=None, verbose=False):
        # Older insightface builds take a threshold on detect(), newer ones only det_thresh
        # at prepare(); both default to 0.5, so scores are filtered here instead.
        floor = max(float(conf or 0.0), SCRFD_THRESH)
        det = self._model()
        for image in images:
            height, width = int(image.shape[0]), int(image.shape[1])
            scale = min(1.0, (SCRFD_MAX_PIXELS / max(1.0, width * height)) ** 0.5)
            size = (max(32, int(width * scale) // 32 * 32), max(32, int(height * scale) // 32 * 32))
            found, _ = det.detect(image, input_size=size)
            yield _ScrfdResult([b for b in (found if found is not None else []) if float(b[4]) >= floor])


_SCRFD: dict = {}


def _scrfd_backend():
    if "model" not in _SCRFD:
        import os

        root = _recognition_root()
        for pack in SCRFD_PACKS:
            if os.path.exists(os.path.join(root, pack, "det_10g.onnx")):
                _SCRFD["model"] = _ScrfdBackend(os.path.join(root, pack, "det_10g.onnx"))
                break
        else:
            raise RuntimeError("H3 动作迁移预处理要用 scrfd_det_10g 需要 insightface 的人脸检测模型 "
                               "models/insightface/models/buffalo_l/det_10g.onnx（认人功能用的同一个包）。")
    return _SCRFD["model"]


def _detector(name: str = FACE_DETECTOR):
    if str(name).startswith("scrfd"):
        return _scrfd_backend()
    try:
        from . import face_refine_tracking
        return face_refine_tracking._load_detector(name)
    except ImportError as exc:
        raise RuntimeError("H3 动作迁移预处理的脸部模糊需要 ultralytics（人脸精修用的同一个库），当前环境没有安装。") from exc
    except FileNotFoundError as exc:
        raise RuntimeError(f"H3 动作迁移预处理的脸部模糊找不到人脸检测模型 {name}，"
                           "请放到 models/ultralytics/bbox/。") from exc


def face_boxes(frames: torch.Tensor, detector: str = FACE_DETECTOR, confidence: float = 0.3, batch: int = 16,
               progress=None) -> list:
    """Largest face box (x1, y1, x2, y2) of every frame, None where none is found.

    Largest by area, NOT first from the backend: SCRFD returns its boxes score-
    ordered, and a bare-nipple detection at 0.675 outranked the real tilted face
    at 0.645, sliding the mask onto the chest for a second (measured at 22s of a
    test clip; the groin did the same at 55s).
    """
    return [max(boxes, key=lambda b: (b[2] - b[0]) * (b[3] - b[1])) if boxes else None
            for boxes in all_face_boxes(frames, detector, confidence, batch, progress)]


def all_face_boxes(frames: torch.Tensor, detector: str = FACE_DETECTOR, confidence: float = 0.3, batch: int = 16,
                   progress=None) -> list:
    """Every face box (x1, y1, x2, y2) of every frame, largest first ([] where none is found).

    Boxes are cached as fractions of the frame, so a cached frame of another size
    maps back correctly.  ``progress(done)`` is called after each detected batch.
    """
    height, width = int(frames.shape[1]), int(frames.shape[2])
    keys = [_frame_key(frame, detector) for frame in frames]
    todo, queued = [], set()
    for i, key in enumerate(keys):
        if key not in _FACE_BOXES and key not in queued:     # identical frames are detected once
            queued.add(key)
            todo.append(i)
    if todo:
        model = _detector(detector)
        for begin in range(0, len(todo), batch):
            chunk = todo[begin:begin + batch]
            images = [(frames[i, ..., :3].clamp(0, 1) * 255).round().to(torch.uint8).cpu().numpy()[..., ::-1].copy()
                      for i in chunk]
            for i, result in zip(chunk, model.predict(images, conf=confidence, verbose=False)):
                found = list(result.boxes.xyxy.cpu().tolist())
                if not getattr(result.boxes, "score_ordered", False):
                    found.sort(key=lambda b: -(b[2] - b[0]) * (b[3] - b[1]))
                _FACE_BOXES[keys[i]] = tuple((x1 / width, y1 / height, x2 / width, y2 / height)
                                             for x1, y1, x2, y2 in found)
                if len(_FACE_BOXES) > _FACE_BOX_LIMIT:
                    _FACE_BOXES.popitem(last=False)
            if progress is not None:
                progress(min(len(todo), begin + batch))
    out = []
    for key in keys:
        boxes = _FACE_BOXES.get(key) or ()
        out.append([(b[0] * width, b[1] * height, b[2] * width, b[3] * height) for b in boxes])
    return out


# @blur_people (H3 动作迁移预处理): blur only these people.  Each is given in the md
# as a moment and the face centre there; the node takes that face's identity
# (insightface buffalo_l: 106-point alignment + w600k_r50, ArcFace) and keeps
# only the faces that match it.  Measured on a two-person car video: the same
# person >= 0.21 cosine even in profile, the other person <= 0.13.
PERSON_MATCH = 0.2
# A face missed by recognition (back of the head, upside down) still counts as the
# person when it overlaps the person's box of a frame at most this far away.
TRACK_FILL = 12
TRACK_IOU = 0.3
RECOGNITION_ROOT = ("insightface", "models")
# Default recognizer: insightface buffalo_l (ArcFace R50 trained on WebFace600K).
RECOGNIZER_DEFAULT = "buffalo_l/w600k_r50.onnx"
LANDMARKS_FILE = "2d106det.onnx"
# Recognition models of the insightface packs (512-d ArcFace embeddings).
RECOGNITION_FILES = ("w600k_r50.onnx", "glintr100.onnx", "w600k_mbf.onnx")
_ARCFACE = ((38.2946, 51.6963), (73.5318, 51.5014), (56.0252, 71.7366), (41.5493, 92.3655), (70.7299, 92.2041))
_FIVE_POINTS = (38, 88, 86, 52, 61)   # 106-point landmarks: eyes, nose tip, mouth corners
_RECOGNIZER: dict = {}
_EMBEDDINGS: OrderedDict = OrderedDict()   # (frame key, box) -> unit vector
# Resolved people of a block: key -> list of unit vectors (one per listed person).
_PEOPLE: OrderedDict = OrderedDict()


def _recognition_root() -> str:
    import os

    import folder_paths
    return os.path.join(getattr(folder_paths, "models_dir", "models"), *RECOGNITION_ROOT)


def recognizer_choices() -> list:
    """「人脸识别模型」: every insightface pack under models/insightface/models with the
    106-point landmark model and a recognition model, as "pack/file.onnx" (buffalo_l first)."""
    import os

    found = []
    root = _recognition_root()
    if os.path.isdir(root):
        for pack in sorted(os.listdir(root)):
            folder = os.path.join(root, pack)
            if not os.path.isfile(os.path.join(folder, LANDMARKS_FILE)):
                continue
            found += [f"{pack}/{name}" for name in RECOGNITION_FILES if os.path.isfile(os.path.join(folder, name))]
    found.sort(key=lambda choice: (choice != RECOGNIZER_DEFAULT, choice))
    return found or [RECOGNIZER_DEFAULT]


def _recognizer(name: str = RECOGNIZER_DEFAULT):
    """(landmark session, recognition session) of an insightface pack ("pack/file.onnx")."""
    name = str(name or RECOGNIZER_DEFAULT).replace("\\", "/")
    if name in _RECOGNIZER:
        return _RECOGNIZER[name]
    import os

    try:
        import onnxruntime as ort
    except ImportError as exc:
        raise RuntimeError("@blur_people 认人需要 onnxruntime，当前环境没有安装。") from exc
    pack, _, model = name.partition("/")
    folder = os.path.join(_recognition_root(), pack)
    paths = [os.path.join(folder, LANDMARKS_FILE), os.path.join(folder, model or "w600k_r50.onnx")]
    missing = [p for p in paths if not os.path.isfile(p)]
    if missing:
        raise RuntimeError(f"@blur_people 认人要用的人脸识别模型 {name} 不全：缺 {', '.join(os.path.basename(p) for p in missing)}，"
                           f"请放到 models/{'/'.join(RECOGNITION_ROOT)}/{pack}/（默认用 {RECOGNIZER_DEFAULT}）。")
    providers = ort_providers()
    _RECOGNIZER[name] = (ort.InferenceSession(paths[0], providers=providers),
                         ort.InferenceSession(paths[1], providers=providers))
    return _RECOGNIZER[name]


def _embedding(frame: torch.Tensor, box, recognizer: str = RECOGNIZER_DEFAULT) -> "object":
    """Unit identity vector (numpy, 512) of the face in ``box`` of frame [H, W, C] (0-1)."""
    import cv2
    import numpy as np

    landmarks, recognition = _recognizer(recognizer)
    image = (frame[..., :3].clamp(0, 1) * 255).round().to(torch.uint8).cpu().numpy()[..., ::-1].copy()
    x1, y1, x2, y2 = box
    cx, cy, size = (x1 + x2) / 2, (y1 + y2) / 2, max(x2 - x1, y2 - y1) * 1.5
    scale = 192 / max(1.0, size)
    matrix = np.array([[scale, 0, 96 - cx * scale], [0, scale, 96 - cy * scale]], dtype=np.float32)
    crop = cv2.warpAffine(image, matrix, (192, 192))
    blob = cv2.dnn.blobFromImage(crop, 1.0, (192, 192), (0, 0, 0), swapRB=True)
    points = (landmarks.run(None, {landmarks.get_inputs()[0].name: blob})[0].reshape(-1, 2) + 1) * 96
    inverse = cv2.invertAffineTransform(matrix)
    points = points @ inverse[:, :2].T + inverse[:, 2]
    five = points[list(_FIVE_POINTS)].astype(np.float32)
    align, _ = cv2.estimateAffinePartial2D(five, np.array(_ARCFACE, dtype=np.float32), method=cv2.LMEDS)
    if align is None:
        return None
    face = cv2.warpAffine(image, align, (112, 112), borderValue=0)
    blob = cv2.dnn.blobFromImage(face, 1.0 / 127.5, (112, 112), (127.5, 127.5, 127.5), swapRB=True)
    vector = recognition.run(None, {recognition.get_inputs()[0].name: blob})[0][0]
    norm = float(np.linalg.norm(vector))
    return vector / norm if norm > 0 else None


def _face_embedding(frame: torch.Tensor, box, detector: str, recognizer: str = RECOGNIZER_DEFAULT):
    # Box as fractions of the frame: the same face in a resized copy of the frame hits the cache.
    height, width = int(frame.shape[0]), int(frame.shape[1])
    key = (_frame_key(frame, detector), str(recognizer),
           tuple(round(v / (width if i % 2 == 0 else height), 3) for i, v in enumerate(box)))
    if key not in _EMBEDDINGS:
        _EMBEDDINGS[key] = _embedding(frame, box, recognizer)
        if len(_EMBEDDINGS) > _FACE_BOX_LIMIT:
            _EMBEDDINGS.popitem(last=False)
    return _EMBEDDINGS[key]


def resolve_people(frame_at, anchors, detector: str = FACE_DETECTOR, recognizer: str = RECOGNIZER_DEFAULT) -> list:
    """Identity vectors of the listed people.

    ``anchors``: (frame, x, y) per person, (x, y) the face centre as fractions of
    the frame; ``frame_at(frame)`` returns that source frame [H, W, C].  The face
    whose box holds the point (else the nearest) is taken.
    """
    vectors = []
    for frame_index, x, y in anchors:
        frame = frame_at(int(frame_index))[0]
        height, width = int(frame.shape[0]), int(frame.shape[1])
        boxes = all_face_boxes(frame[None], detector)[0]
        if not boxes:
            raise ValueError(f"@blur_people：第 {frame_index / FPS:.2f} 秒这一帧没有检测到人脸，"
                             "请换一个这个人正脸清楚的时间点。")
        px, py = float(x) * width, float(y) * height

        def distance(box):
            inside = box[0] <= px <= box[2] and box[1] <= py <= box[3]
            return (0 if inside else 1, ((box[0] + box[2]) / 2 - px) ** 2 + ((box[1] + box[3]) / 2 - py) ** 2)

        box = min(boxes, key=distance)
        vector = _face_embedding(frame, box, detector, recognizer)
        if vector is None:
            raise ValueError(f"@blur_people：第 {frame_index / FPS:.2f} 秒 ({x}, {y}) 的脸认不出来，请换一个正脸清楚的时间点。")
        vectors.append(vector)
    return vectors


def register_people(key: str, vectors: list, recognizer: str = RECOGNIZER_DEFAULT) -> str:
    _PEOPLE[key] = (vectors, str(recognizer))
    _PEOPLE.move_to_end(key)
    while len(_PEOPLE) > 64:
        _PEOPLE.popitem(last=False)
    return key


def people(key):
    """The registered people's vectors (None = not registered)."""
    entry = _PEOPLE.get(key) if key else None
    return entry[0] if entry else None


def people_recognizer(key) -> str:
    """The recognizer the people of ``key`` were taken with (every face is compared with the same one)."""
    entry = _PEOPLE.get(key) if key else None
    return entry[1] if entry else RECOGNIZER_DEFAULT


def _iou(a, b) -> float:
    x1, y1, x2, y2 = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    inter = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def frame_faces(frames: torch.Tensor, detector: str = FACE_DETECTOR, progress=None,
                recognizer: str = RECOGNIZER_DEFAULT) -> list:
    """Every face of every frame with its identity vector: [[(box, vector or None), ...], ...]."""
    every = all_face_boxes(frames, detector, progress=progress)
    return [[(box, _face_embedding(frames[i], box, detector, recognizer)) for box in boxes]
            for i, boxes in enumerate(every)]


def assign_people(faces: list, vectors: list) -> list:
    """One box list per listed person (None where that person's face is not seen), smoothed.

    ``faces`` from ``frame_faces``.  Every face is given to the most similar
    listed person when the similarity is at least ``PERSON_MATCH``; each person
    keeps the best face of a frame.  A face recognition misses (back of the
    head, upside down, hand over it) joins a person when it overlaps that
    person's box within ``TRACK_FILL`` frames.
    """
    import numpy as np

    count = len(faces)
    tracks = [[None] * count for _ in vectors]
    scores = [[-1.0] * count for _ in vectors]
    left = []  # (frame, box) not recognised as anyone
    matrix = np.stack(vectors) if vectors else None
    for i, found in enumerate(faces):
        for box, vector in found:
            sims = matrix @ vector if vector is not None and matrix is not None else None
            who = int(np.argmax(sims)) if sims is not None else -1
            if who >= 0 and float(sims[who]) >= PERSON_MATCH and float(sims[who]) > scores[who][i]:
                if tracks[who][i] is not None:
                    left.append((i, tracks[who][i]))
                tracks[who][i], scores[who][i] = box, float(sims[who])
            else:
                left.append((i, box))
    for i, box in left:
        best, best_iou = -1, TRACK_IOU
        for who, track in enumerate(tracks):
            if track[i] is not None:
                continue
            near = [j for j in range(max(0, i - TRACK_FILL), min(count, i + TRACK_FILL + 1)) if scores[who][j] >= 0]
            if not near:
                continue
            overlap = _iou(box, track[min(near, key=lambda j: abs(j - i))])
            if overlap >= best_iou:
                best, best_iou = who, overlap
        if best >= 0:
            tracks[best][i] = box
    return [_smooth_boxes(track) for track in tracks]


def people_tracks(frames: torch.Tensor, vectors: list, detector: str = FACE_DETECTOR, progress=None,
                  recognizer: str = RECOGNIZER_DEFAULT) -> list:
    """``assign_people`` over these frames."""
    return assign_people(frame_faces(frames, detector, progress=progress, recognizer=recognizer), vectors)


def _smooth_boxes(boxes: list) -> list:
    """Bridge short misses from the nearest detected frame, then a 5-frame median against jitter."""
    found = [i for i, box in enumerate(boxes) if box is not None]
    if not found:
        return list(boxes)
    filled = []
    for i, box in enumerate(boxes):
        nearest = min(found, key=lambda j: abs(j - i))
        filled.append(box if box is not None else (boxes[nearest] if abs(nearest - i) <= MAX_GAP else None))
    out = []
    for i, box in enumerate(filled):
        if box is None:
            out.append(None)
            continue
        near = torch.tensor([b for b in filled[max(0, i - 2):i + 3] if b is not None], dtype=torch.float64)
        out.append(tuple(near.median(dim=0).values.tolist()))
    return out


def _gaussian(image: torch.Tensor, sigma: float) -> torch.Tensor:
    """Separable Gaussian blur of [C, H, W]."""
    radius = max(1, int(sigma * 3))
    x = torch.arange(-radius, radius + 1, dtype=image.dtype)
    kernel = torch.exp(-(x * x) / (2 * sigma * sigma))
    kernel = kernel / kernel.sum()
    channels = image.shape[0]
    padded = torch.nn.functional.pad(image[None], (radius, radius, radius, radius), mode="replicate")
    out = torch.nn.functional.conv2d(padded, kernel.view(1, 1, 1, -1).repeat(channels, 1, 1, 1), groups=channels)
    out = torch.nn.functional.conv2d(out, kernel.view(1, 1, -1, 1).repeat(channels, 1, 1, 1), groups=channels)
    return out[0]


# 遮罩尺寸 (H3 动作迁移预处理): the blurred ellipse is the face ellipse scaled by this factor
# and moved by this fraction of the face box height (positive = up over the crown, negative =
# down over the hair that hangs onto the shoulders).  A face-only mask leaves the source hair
# sharp, and the Remake swap keeps that hairstyle instead of the reference picture's, so the
# mask has to reach the hair.  100% / 0% = the ellipse as before (brows to chin, cheek to
# cheek); on a 1080x1920 test clip that already covers the head silhouette but not the hair
# below the chin, which is what 发型一致性 complains about.
MASK_SCALE_DEFAULT, MASK_SCALE_MIN, MASK_SCALE_MAX = 1.0, 0.6, 3.0
MASK_UP_DEFAULT, MASK_UP_MIN, MASK_UP_MAX = 0.0, -0.5, 0.5
# The node's 遮罩尺寸 / 遮罩偏移 sliders (percent).  Measured on the test clip (face box 207x375
# px, a bob down to the shoulders): 100% covers 5.0% of the frame and stops at the chin,
# 130%/-10% covers 8.4% and reaches the hanging hair without taking the chest.  100 / 0 is the
# old face-only mask.
MASK_SIZE_DEFAULT_PCT, MASK_UP_DEFAULT_PCT = 130, -10


def _mask_percent(text: str, where: str, fraction_ok: bool = True) -> float:
    """One percent value of an md 遮罩 field → a fraction (``160`` / ``160%`` / ``1.6``).

    ``fraction_ok`` is False for 遮罩偏移: there a bare ``-10`` means -10%, and a plain
    ``0.1`` is a typo for -10%, not 10%.
    """
    text = str(text).strip().rstrip("%")
    try:
        number = float(text)
    except ValueError:
        raise ValueError(f"{where}：只能是百分比，例如 160 或 130,-10，实际是「{text}」")
    if fraction_ok and 0 < number < 10:              # 1.6 = 160%
        number *= 100.0
    return number / 100.0


def parse_face_mask(value):
    """(scale, up) of the blurred ellipse, from a node value or an md ``@face_mask``.

    ``160`` = 160% of the face ellipse, ``130,-10`` = 130% moved down by 10% of the face box
    height (the extra coverage goes to the hair hanging on the shoulders; a positive second
    number sends it up over the crown).  Empty / 默认 = 100%, no shift.
    """
    text = str(value if value is not None else "").strip().replace("％", "%").replace("，", ",")
    if text.lower() in {"", "默认", "default", "标准", "normal", "auto"}:
        return MASK_SCALE_DEFAULT, MASK_UP_DEFAULT
    parts = [part for part in text.replace(",", " ").split() if part]
    if len(parts) > 2:
        raise ValueError(f"遮罩尺寸只能写「尺寸」或「尺寸,偏移」，例如 160 或 130,-10，实际是「{value}」")
    scale = _mask_percent(parts[0], "遮罩尺寸")
    up = _mask_percent(parts[1], "遮罩偏移", fraction_ok=False) if len(parts) > 1 else MASK_UP_DEFAULT
    if not MASK_SCALE_MIN <= scale <= MASK_SCALE_MAX:
        raise ValueError(f"遮罩尺寸只能在 {MASK_SCALE_MIN * 100:.0f}–{MASK_SCALE_MAX * 100:.0f}% 之间，实际是 {scale * 100:.0f}%")
    if not MASK_UP_MIN <= up <= MASK_UP_MAX:
        raise ValueError(f"遮罩偏移只能在 {MASK_UP_MIN * 100:.0f}–{MASK_UP_MAX * 100:.0f}% 之间（正=往上，负=往下），实际是 {up * 100:.0f}%")
    return scale, up


def describe_mask(mask) -> str:
    """What the mask covers, for the log and the preview summary."""
    scale, up = mask or (MASK_SCALE_DEFAULT, MASK_UP_DEFAULT)
    text = f"遮罩 {float(scale) * 100:.0f}%"
    if abs(float(up)) >= 0.005:
        text += f"，{'上移' if up > 0 else '下移'} {abs(float(up)) * 100:.0f}%"
    return text


# 白模模式 (white model): instead of Gaussian-blurring the face ellipse, render it as a
# gray Depth-Anything-V2 relative depth map.  Blurring hides the source face on purpose
# (the look must come from the pictures), but it takes the expression geometry with it —
# brows, eyes, mouth shape — so the swapped face re-invents the expression.  A depth
# render carries no identity yet keeps that geometry as shading, so the new face follows
# the source expression.  The network is the pack's own copy (third_party/depth_anything_v2);
# the weights are read from the folders other depth nodes already fill, never downloaded.
FACE_MODE_WHITE = "white_model"
DEPTH_SIZES = {"small": "vits", "large": "vitl"}
DEPTH_CONFIGS = {
    "vits": {"encoder": "vits", "features": 64, "out_channels": [48, 96, 192, 384]},
    "vitb": {"encoder": "vitb", "features": 128, "out_channels": [96, 192, 384, 768]},
    "vitl": {"encoder": "vitl", "features": 256, "out_channels": [256, 512, 1024, 1024]},
}
# Where the Depth-Anything-V2 weights are looked for, under ComfyUI's models folder and the
# custom_nodes folder (comfyui_controlnet_aux keeps its own download in ckpts/).
DEPTH_FOLDERS = (("models", "depthanything"), ("models", "depth_anything"), ("models", "depth-anything"),
                 ("models", "annotator", "depth-anything"), ("models", "annotator", "depth_anything"),
                 ("custom_nodes", "comfyui_controlnet_aux", "ckpts", "depth-anything"))
_depth_detectors: dict = {}


def white_model_level(face_mode) -> float:
    """Blend weight of the depth rendering; 0.0 when this is not 白模 mode.

    ``face_mode`` is "white_model" (pure depth, 6 挡) or "white_model:<1-6>": the 深度挡位,
    the depth map makes up level/6 of the canvas and the @face_blur blurred face the rest.
    A lower level stays closer to the blurred canvas the swap model was trained on, which
    keeps 人物一致性 up while still guiding the expression.
    """
    text = str(face_mode or "")
    if not text.startswith(FACE_MODE_WHITE):
        return 0.0
    level = 6
    for part in text.split(":")[1:]:
        if part.strip().isdigit():
            level = max(1, min(6, int(part)))
    return level / 6.0


def white_region(face_mode) -> str:
    """"face" when the 白模 covers the face skin only (a ":face" part), else "head" (hair + face)."""
    return "face" if "face" in str(face_mode or "").split(":")[1:] else "head"


_WHITE_MISSING = None


def white_missing() -> str:
    """Empty when 白模 can run (a Depth-Anything-V2 file is installed), else what is missing."""
    global _WHITE_MISSING
    if _WHITE_MISSING is None:
        try:
            depth_weights("large")
            _WHITE_MISSING = ""
        except Exception as error:  # noqa: BLE001 - reported to the user
            _WHITE_MISSING = str(error)
    return _WHITE_MISSING


def as_white(face_mode):
    """The source face is always rendered as 白模: blur / None (old settings, old mds) become pure 白模.

    Only when no depth model is installed does the old Gaussian blur stand in, with a warning,
    so a workflow does not stop halfway on a machine without it.
    """
    mode = face_mode if white_model_level(face_mode) > 0 else FACE_MODE_WHITE
    missing = white_missing()
    if missing:
        logging.warning("Easy H3 原片白模：%s 这一次先用模糊代替。", missing)
        return None
    return mode


def depth_weights(size: str = "large") -> str:
    """Path of an installed Depth-Anything-V2 (relative depth) file of this size; never downloads."""
    import os

    import folder_paths

    encoder = DEPTH_SIZES.get(size, size)
    roots = {"models": getattr(folder_paths, "models_dir", "models"),
             "custom_nodes": os.path.join(os.path.dirname(getattr(folder_paths, "models_dir", "models")), "custom_nodes")}
    for parts in DEPTH_FOLDERS:
        base = os.path.join(roots[parts[0]], *parts[1:])
        if not os.path.isdir(base):
            continue
        for folder, _dirs, files in os.walk(base):
            for name in sorted(files):
                low = name.lower()
                if (low.startswith(f"depth_anything_v2_{encoder}") and "metric" not in low
                        and low.endswith((".pth", ".safetensors"))):
                    return os.path.join(folder, name)
    raise RuntimeError(
        f"白模（深度）需要 Depth-Anything-V2 深度模型 depth_anything_v2_{encoder}.pth 或 .safetensors，"
        "放到 models/depthanything/（或 models/annotator/depth-anything/）。本节点不会自动下载模型。")


def depth_detector(size: str = "large"):
    """The pack's own DepthAnythingV2 network with installed weights, on ComfyUI's torch device.

    Returned as an object with ``.model.infer_image(bgr, input_size, max_depth)``."""
    if size not in _depth_detectors:
        import types

        import comfy.model_management
        import comfy.utils

        from .third_party.depth_anything_v2 import DepthAnythingV2
        path = depth_weights(size)
        encoder = DEPTH_SIZES.get(size, size)
        model = DepthAnythingV2(**DEPTH_CONFIGS[encoder])
        state = comfy.utils.load_torch_file(path, safe_load=True)
        model.load_state_dict(state)
        model = model.eval().to(comfy.model_management.get_torch_device())
        logging.info("Easy H3 动作迁移预处理：白模深度模型 %s", path)
        _depth_detectors[size] = types.SimpleNamespace(model=model)
    return _depth_detectors[size]


_head_segmenter = None


def head_segmenter():
    """MediaPipe selfie multi-class segmenter (background/hair/body/face/clothes/others),
    loaded once.  None when mediapipe or the model file is missing."""
    global _head_segmenter
    if _head_segmenter is False:
        return None
    if _head_segmenter is None:
        try:
            import os
            import folder_paths
            import mediapipe as mp
            from mediapipe.tasks import python as mp_base
            from mediapipe.tasks.python import vision as mp_vision
            model = os.path.join(getattr(folder_paths, "models_dir", "models"),
                                 "mediapipe", "selfie_multiclass_256x256.tflite")
            if not os.path.isfile(model):
                _head_segmenter = False
                return None
            _head_segmenter = mp_vision.ImageSegmenter.create_from_options(
                mp_vision.ImageSegmenterOptions(
                    base_options=mp_base.BaseOptions(model_asset_path=model),
                    output_category_mask=True))
        except Exception:
            _head_segmenter = False
            return None
    return _head_segmenter


def _class_map(seg, rgb):
    """Selfie-segmenter category map of an RGB frame as a (H, W) uint8 array."""
    import numpy as np
    import mediapipe as mp
    res = seg.segment(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(rgb)))
    cls = np.asarray(res.category_mask.numpy_view())
    if cls.ndim == 3:
        cls = cls[:, :, 0]
    return cls.astype(np.uint8)


def _head_class_map(seg, rgb):
    """Category map at frame resolution, computed on a downscaled copy (``SEG_INPUT_SCALE``).

    The segmenter returns its mask at the input image size, so a smaller input is resized
    back with INTER_NEAREST.  Measured on an 832x1120 frame: 413→310 ms and 99.3% of the
    pixels identical to the full-size mask — the head outline is a coarse region, so the
    lost detail is inside the head, not at its border.
    """
    import numpy as np
    h, w = int(rgb.shape[0]), int(rgb.shape[1])
    scale = float(SEG_INPUT_SCALE)
    if not 0.0 < scale < 1.0:
        return _class_map(seg, rgb)
    import cv2
    nw, nh = max(8, int(round(w * scale))), max(8, int(round(h * scale)))
    cls = _class_map(seg, cv2.resize(np.ascontiguousarray(rgb), (nw, nh), interpolation=cv2.INTER_AREA))
    return cv2.resize(cls, (w, h), interpolation=cv2.INTER_NEAREST)


def _pick_face_box(cls, boxes, w, h):
    """The detected box whose CENTER is most face-skin (class 3); None if none qualifies.

    SCRFD fires at conf>=0.5 on bare chest and groin too, and those false faces can be
    BIGGER than a tilted real face (measured at 17-24.5s of a test clip: the chest box
    beat the face box in area AND in whole-box face-skin fraction, because its top edge
    overlapped the neck), so neither score-order nor area-order selects reliably — the
    mask landed on the chest for 8 s.  The selfie segmenter decides instead, scoring the
    INNER 60% of each box: a real face box has face skin at its center, a chest box
    only at its top edge.
    """
    best, best_key = None, None
    for box in boxes:
        x1, y1 = max(0, int(box[0])), max(0, int(box[1]))
        x2, y2 = min(w, int(box[2])), min(h, int(box[3]))
        if x2 - x1 < 8 or y2 - y1 < 8:
            continue
        cx1, cy1 = int(x1 + 0.2 * (x2 - x1)), int(y1 + 0.2 * (y2 - y1))
        cx2, cy2 = int(x2 - 0.2 * (x2 - x1)), int(y2 - 0.2 * (y2 - y1))
        if cx2 - cx1 < 4 or cy2 - cy1 < 4:
            continue
        frac = float((cls[cy1:cy2, cx1:cx2] == 3).mean())
        if frac < 0.15:
            continue
        key = (round(frac, 3), (x2 - x1) * (y2 - y1))
        if best_key is None or key > best_key:
            best, best_key = box, key
    return best


def head_geometry(seg, rgb, box):
    """(left, top, right, bottom, weight) of the whole head (hair + face skin) from the
    selfie segmenter, feathered; None when the box holds no face skin (chest/thigh/
    wall false positive or stale track) or no head is found near the face box.

    The white-model covers the entire head this way: skull and hair included, while
    hands, chest and background stay untouched.  Holes inside the head (eyes, the open
    mouth) are filled so the expression geometry is rendered, not punched out.
    """
    return _head_geometry(_head_class_map(seg, rgb), int(rgb.shape[0]), int(rgb.shape[1]), box)


def _head_geometry(cls, h, w, box, face_only: bool = False):
    """head_geometry on an already-computed category map (one segment call per frame).

    ``face_only``: the face skin alone (forehead to chin, ears), the hair left as it is."""
    import numpy as np
    import cv2
    x1, y1, x2, y2 = box
    bw, bh = max(1.0, x2 - x1), max(1.0, y2 - y1)
    # Guard: a real face box must contain face-skin pixels. SCRFD fires on
    # bare chest/thigh/groin when the face is occluded and stale tracks
    # drift onto walls; without this the gray blob lands on the body.
    bx1, by1 = max(0, int(x1)), max(0, int(y1))
    bx2, by2 = min(w, int(x2)), min(h, int(y2))
    if bx2 - bx1 < 4 or by2 - by1 < 4:
        return None
    if float((cls[by1:by2, bx1:bx2] == 3).mean()) < 0.15:
        return None
    # Split keep windows: the selfie segmenter paints bare neck/chest as face
    # skin (class 3), so face-skin pixels are only trusted down to just below
    # the chin (the box bottom); hair (class 1) may hang further down to the
    # shoulders.  One shared window let the gray blob reach 50-85 px below the
    # chin on a test clip — the "mask sits on the chest" complaint.
    face_m = (cls == 3).astype(np.uint8)
    hair_m = (cls == 1).astype(np.uint8)
    keep_face = np.zeros_like(face_m)
    keep_face[max(0, int(y1 - 1.0 * bh)):min(h, int(y2 + 0.12 * bh)),
              max(0, int(x1 - 0.6 * bw)):min(w, int(x2 + 0.6 * bw))] = 1
    keep_hair = np.zeros_like(hair_m)
    keep_hair[max(0, int(y1 - 1.2 * bh)):min(h, int(y2 + 0.6 * bh)),
              max(0, int(x1 - 0.8 * bw)):min(w, int(x2 + 0.8 * bw))] = 1
    m = face_m * keep_face if face_only else np.maximum(face_m * keep_face, hair_m * keep_hair)
    if int(m.sum()) < 64:
        return None
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (max(3, int(bw / 12)) | 1, max(3, int(bw / 12)) | 1))
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, k)
    # Anchor: keep only blobs that touch the inside of the face box, so a
    # disconnected chest patch inside the window cannot join the head.
    n, lab = cv2.connectedComponents(m)
    sx1, sy1 = max(0, int(x1 + 0.2 * bw)), max(0, int(y1 + 0.2 * bh))
    sx2, sy2 = min(w, int(x2 - 0.2 * bw)), min(h, int(y2 - 0.2 * bh))
    seeds = set(np.unique(lab[sy1:max(sy1 + 1, sy2), sx1:max(sx1 + 1, sx2)])) - {0}
    if not seeds:
        return None
    m = np.isin(lab, list(seeds)).astype(np.uint8)
    padded = np.pad(m, 1)
    cv2.floodFill(padded, np.zeros((h + 4, w + 4), np.uint8), (0, 0), 1)
    m = np.maximum(m, 1 - padded[1:-1, 1:-1])  # fill enclosed holes (eyes, mouth interior)
    ys, xs = np.where(m > 0)
    top, bottom, left, right = int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1
    if bottom - top < 16 or right - left < 16:
        return None
    margin = max(4, int(0.04 * max(bottom - top, right - left)))
    left, top = max(0, left - margin), max(0, top - margin)
    right, bottom = min(w, right + margin), min(h, bottom + margin)
    weight = cv2.GaussianBlur(m.astype(np.float32), (0, 0), max(2.0, bw * 0.03))
    return left, top, right, bottom, weight[top:bottom, left:right, None]


def white_model_faces(frames: torch.Tensor, tracks: list, plans: list, mask=None, size: str = "large",
                      blend: float = 1.0, face_detector: str = FACE_DETECTOR, repick: bool = True,
                      progress=None, face_only: bool = False) -> torch.Tensor:
    """Frames with the tracked heads rendered as gray depth maps (``face_only``: the face skin only).

    The region is the whole head (hair + face skin) from the selfie segmenter when
    available — a clay white-model of the head, hands and background untouched — and
    falls back to the blur ellipse when it is not.  Depth is read from a crop around
    each head; one shared gray scale for the whole window (the 2nd/98th percentile
    over all crops) keeps the rendering from flickering between frames.  Near = bright.
    ``blend`` < 1 mixes the depth relief with a Gaussian-blurred copy of the head at that
    ratio (the canvas the swap model knows) — the 深度挡位 below 6 挡, inside the head mask only.
    """
    import numpy as np
    import cv2
    detector = depth_detector(size)
    seg = head_segmenter()
    found = []
    # 头罩跨帧复用（SEG_STRIDE）：cls 是仍然有效的头罩，cls_i 是生成它的那一帧。
    # 头罩只用来定头部边界和验证框里有没有脸皮肤，这两件事在相邻帧之间几乎不变。
    cls, cls_i = None, -max(1, int(SEG_STRIDE))
    total = int(frames.shape[0])
    for i, frame in enumerate(frames):
        if progress is not None and i % 8 == 0:
            progress(i, total)                          # ``progress(done, total)``: the depth pass
        for track, plan in zip(tracks, plans):
            box = track[i]
            if box is None or plan[i] <= 0:
                continue
            fh, fw = int(frame.shape[0]), int(frame.shape[1])
            geo = None
            if seg is not None:
                if cls is None or i - cls_i >= max(1, int(SEG_STRIDE)):
                    rgb = frame[:, :, :3].clamp(0, 1).mul(255).round().to(torch.uint8).cpu().numpy()
                    cls = _head_class_map(seg, rgb)
                    cls_i = i
                # Segmenter-verified selection: the tracked box can be a chest/groin
                # false positive BIGGER than a tilted real face; re-pick among this
                # frame's detections (cached from tracking, no re-detect) the one that
                # actually contains face skin.
                # With @blur_people (repick False) only that person's own box counts.
                candidates = list(all_face_boxes(frame[None], face_detector)[0]) if repick else []
                pick = _pick_face_box(cls, candidates + [box], fw, fh)
                if pick is None:
                    # No detection holds face skin (face occluded / out of frame):
                    # render nothing rather than a gray blob on the body.
                    continue
                geo = _head_geometry(cls, fh, fw, pick, face_only)
                if geo is None:
                    continue
            if geo is not None:
                left, top, right, bottom, weight = geo
                ex1, ey1, ex2, ey2 = left, top, right, bottom
            else:
                geo = face_geometry(box, (1.0, 0.0) if face_only else mask, fh, fw, 0.0)
                if geo is None:
                    continue
                left, top, right, bottom, weight = geo
                bx1, by1, bx2, by2 = (max(0, int(v)) for v in box)
                if bx2 - bx1 < 8 or by2 - by1 < 8:
                    continue
                # Depth from the face box expanded by 25%: the face keeps most of the
                # 518 pixels (contrast) while the hands near the mouth get real depth.
                ex1 = max(0, int(bx1 - 0.25 * (bx2 - bx1)))
                ey1 = max(0, int(by1 - 0.25 * (by2 - by1)))
                ex2 = min(fw, int(bx2 + 0.25 * (bx2 - bx1)))
                ey2 = min(fh, int(by2 + 0.25 * (by2 - by1)))
            crop = frame[ey1:ey2, ex1:ex2, :3].clamp(0, 1).mul(255).round().to(torch.uint8).cpu().numpy()
            depth = detector.model.infer_image(cv2.cvtColor(crop, cv2.COLOR_RGB2BGR), input_size=int(DEPTH_INPUT_SIZE), max_depth=1.0)
            found.append((i, (left, top, right, bottom), weight, (ex1, ey1, ex2, ey2),
                          np.asarray(depth, dtype="float32"), float(plan[i])))
    if progress is not None:
        progress(total, total)
    if not found:
        return frames
    lo = min(float(np.percentile(depth, 2)) for _i, _g, _w, _c, depth, _p in found)
    hi = max(float(np.percentile(depth, 98)) for _i, _g, _w, _c, depth, _p in found)
    scale = max(hi - lo, 1e-6)
    out = list(frames)
    for i, (left, top, right, bottom), weight, (ex1, ey1, ex2, ey2), depth, divisor in found:
        frame = out[i]
        if depth.shape[0] != ey2 - ey1 or depth.shape[1] != ex2 - ex1:
            depth = cv2.resize(depth, (ex2 - ex1, ey2 - ey1))
        # The model's depth map is a coarse patch grid; smooth it at placement
        # resolution so the rendered relief has no banding/staircase artifacts.
        depth = cv2.GaussianBlur(depth, (0, 0), max(2.0, (ex2 - ex1) / 120.0))
        if depth.shape[0] != bottom - top or depth.shape[1] != right - left:
            depth = np.pad(depth, ((ey1 - top, bottom - ey2), (ex1 - left, right - ex2)), mode="edge")
        gray = np.clip((depth - lo) / scale, 0.0, 1.0)
        shade = torch.from_numpy(gray).to(frame.device)[..., None].repeat(1, 1, 3)
        region = frame[top:bottom, left:right, :3].float()
        # The segmenter's head weight is numpy, the ellipse fallback's a tensor: one tensor on the frame's device.
        weight = (weight.float() if isinstance(weight, torch.Tensor)
                  else torch.as_tensor(np.asarray(weight, dtype=np.float32))).to(frame.device)
        mix = shade.float()
        if blend < 1.0:
            # Below 6 挡 the depth relief is laid over the @face_blur blurred head — the canvas
            # the swap model knows — strictly inside the head mask, so hands and chest stay untouched.
            soft = _gaussian(region.movedim(-1, 0), max(1.5, (ex2 - ex1) / max(1.0, divisor))).movedim(0, -1)
            mix = soft * (1.0 - blend) + shade * blend
        new = frame.clone()
        new[top:bottom, left:right, :3] = (region * (1 - weight) + mix * weight).to(frame.dtype)
        out[i] = new
    return torch.stack(out)


def mask_ellipse(box, mask=None):
    """(cx, cy, ax, ay, scale) of the blurred ellipse of a face box in pixels.

    Without ``mask`` this is the face ellipse used before: brows to chin, cheek to
    cheek.  ``scale`` grows it over the hair; ``up`` moves it up by that fraction of
    the face box height, so the extra coverage goes to the hair instead of the neck.
    """
    x1, y1, x2, y2 = box
    bw, bh = max(1.0, x2 - x1), max(1.0, y2 - y1)
    scale, up = mask or (MASK_SCALE_DEFAULT, MASK_UP_DEFAULT)
    scale = min(MASK_SCALE_MAX, max(MASK_SCALE_MIN, float(scale)))
    up = min(MASK_UP_MAX, max(MASK_UP_MIN, float(up)))
    return (x1 + x2) / 2, (y1 + y2) / 2 - bh * up, bw * 0.62 * scale, bh * 0.68 * scale, scale


def face_geometry(box, mask, height: int, width: int, sigma: float):
    """(left, top, right, bottom, weight) of the feathered ellipse of a face box in a frame.

    ``weight`` is the [bottom-top, right-left, 1] coverage profile of the ellipse edge
    (1 inside, feathering to 0 outside); the blurred and the depth-rendered region are
    composited with it, so both renderings cover exactly the same pixels.  ``sigma``
    only grows the crop margin for the blur; the white-model pass passes 0.
    None when the region is empty.
    """
    x1, y1, x2, y2 = box
    height, width = int(height), int(width)
    bw = max(1.0, x2 - x1)
    cx, cy, ax, ay, scale = mask_ellipse(box, mask)
    # Soft edge: a solid ellipse Gaussian-blurred with sigma = 6% of the face width,
    # scaled with the mask so the edge stays about a quarter of the covered area wide.
    feather = max(1.0, bw * 0.06 * scale)
    margin = 3 * max(1.5, float(sigma)) + 3 * feather
    left, right = max(0, int(cx - ax - margin)), min(width, int(cx + ax + margin) + 1)
    top, bottom = max(0, int(cy - ay - margin)), min(height, int(cy + ay + margin) + 1)
    if right - left < 2 or bottom - top < 2:
        return None
    ys = torch.arange(top, bottom, dtype=torch.float32)[:, None]
    xs = torch.arange(left, right, dtype=torch.float32)[None, :]
    distance = torch.sqrt(((xs - cx) / ax) ** 2 + ((ys - cy) / ay) ** 2)
    # Pixels inside the ellipse edge, divided by the edge sigma: the profile of a blurred hard ellipse.
    inside = (1 - distance) * torch.sqrt(torch.tensor(ax * ay, dtype=torch.float32))
    weight = (0.5 * (1 + torch.erf(inside / (feather * 2 ** 0.5))))[..., None]
    return left, top, right, bottom, weight


def blur_face(frame: torch.Tensor, box, divisor: float, mask=None) -> torch.Tensor:
    """One frame [H, W, C] with a feathered ellipse over the face box Gaussian-blurred.

    ``mask`` = the (scale, up) of ``mask_ellipse``; None = the face ellipse only.
    """
    if divisor <= 0:
        return frame
    bw = max(1.0, box[2] - box[0])
    sigma = max(1.5, bw / divisor)
    geo = face_geometry(box, mask, int(frame.shape[0]), int(frame.shape[1]), sigma)
    if geo is None:
        return frame
    left, top, right, bottom, weight = geo
    region = frame[top:bottom, left:right, :3].float()
    soft = _gaussian(region.movedim(-1, 0), sigma).movedim(0, -1)
    out = frame.clone()
    out[top:bottom, left:right, :3] = (region * (1 - weight) + soft * weight).to(frame.dtype)
    return out


def blur_plan(boxes: list, setting, frame_height: int) -> list:
    """Divisor of every frame (0 = leave it): a fixed level, or 自动 from each face's size averaged over 9 frames."""
    if setting in (None, 0):
        return [0.0] * len(boxes)
    if setting == "auto":
        raw = [auto_level(box, frame_height) if box is not None else 0.0 for box in boxes]
        levels = [sum(raw[max(0, i - 4):i + 5]) / len(raw[max(0, i - 4):i + 5]) for i in range(len(raw))]
    else:
        levels = [float(setting)] * len(boxes)
    return [level_divisor(level) if box is not None else 0.0 for level, box in zip(levels, boxes)]


def describe_plan(boxes: list, setting, frame_height: int, mask=None) -> str:
    if setting == "auto":
        raw = [auto_level(box, frame_height) for box in boxes if box is not None]
        text = f"自动，按脸的大小 {min(raw):.1f}–{max(raw):.1f} 档" if raw else "自动"
    else:
        text = f"{int(setting)} 档"
    return f"{text}，{describe_mask(mask)}"


def blur_tracks(frames: torch.Tensor, setting, detector: str = FACE_DETECTOR, vectors=None, progress=None,
                recognizer: str = RECOGNIZER_DEFAULT) -> list:
    """Face box lists to blur: the largest face of every frame, or one list per person of ``vectors``."""
    if vectors:
        return people_tracks(frames, vectors, detector, progress=progress, recognizer=recognizer)
    return [_smooth_boxes(face_boxes(frames, detector, progress=progress))]


def render_options(render) -> dict:
    """blur_faces keywords of a run's face rendering (motion_transfer._block_face_render):
    ``{"mask": (scale, up), "mode": "white_model[:1-6]" or None}``; None = the face ellipse, blurred."""
    if not isinstance(render, dict):
        return {}
    return {"mask": render.get("mask"), "face_mode": render.get("mode")}


def face_gaps(found: list, fps: float = FPS) -> list:
    """The stretches (start, end seconds) where no face was found, so the 白模 leaves them as they are."""
    gaps, start = [], None
    for i, hit in enumerate(list(found) + [True]):
        if not hit and start is None:
            start = i
        elif hit and start is not None:
            gaps.append((round(start / fps, 2), round(i / fps, 2)))
            start = None
    return gaps


def blur_faces(frames: torch.Tensor, setting, detector: str = FACE_DETECTOR, people_key=None, mask=None,
               face_mode=None, depth_size: str = "large", stats: dict | None = None,
               progress=None) -> torch.Tensor:
    """Faces blurred (frames [N, H, W, C], 0-1): the largest face of every frame, or
    only the people registered under ``people_key`` (@blur_people).

    ``setting``: None / 0 = off, an int level 1-6, or "auto" (level from each
    frame's face size, averaged over 9 frames so it does not flicker).
    ``mask``: the (scale, up) of the blurred ellipse (``parse_face_mask``); None = the face only.
    ``face_mode``: None / "blur" = Gaussian blur (as always), "white_model" = 白模: the
    masked region is rendered as a gray depth map instead, which keeps the source
    expression geometry (brows, eyes, mouth shape) without its identity.
    """
    if setting in (None, 0) or int(frames.shape[0]) == 0:
        return frames
    vectors = people(people_key)
    if people_key and vectors is None:
        raise RuntimeError("@blur_people：要模糊的人还没有认出来（动作迁移分段没有先解析），请重新运行。")
    count = int(frames.shape[0])
    # ``progress(stage, done, total)``: "detect" while faces are found, "depth" while the 白模 is drawn.
    tracks = blur_tracks(frames, setting, detector, vectors, recognizer=people_recognizer(people_key),
                         progress=(lambda done: progress("detect", done, count)) if progress else None)
    if stats is not None:
        found = [any(track[i] is not None for track in tracks) for i in range(int(frames.shape[0]))]
        stats.update(frames=len(found), found=sum(found), gaps=face_gaps(found))
    if all(box is None for track in tracks for box in track):
        logging.warning("Easy H3 动作迁移预处理：这一窗 %d 帧都没%s，原片不做模糊", int(frames.shape[0]),
                        "认出要模糊的人" if vectors else "检测到人脸")
        return frames
    height = int(frames.shape[1])
    plans = [blur_plan(track, setting, height) for track in tracks]
    face_mode = as_white(face_mode)
    blend = white_model_level(face_mode)
    if blend > 0.0:
        face_only = white_region(face_mode) == "face"
        logging.info("Easy H3 动作迁移预处理：脸部渲染 白模（深度图 %d 挡），%s，%d 帧%s",
                     int(round(blend * 6)), "只遮脸" if face_only else describe_mask(mask), int(frames.shape[0]),
                     f"，只渲染 {len(tracks)} 个指定的人" if vectors else "")
        return white_model_faces(frames, tracks, plans, mask, depth_size, blend, detector, repick=not vectors,
                                 progress=(lambda done, total: progress("depth", done, total)) if progress else None,
                                 face_only=face_only)
    logging.info("Easy H3 动作迁移预处理：脸部模糊 %s，%d 帧%s",
                 describe_plan([b for t in tracks for b in t], setting, height, mask),
                 int(frames.shape[0]), f"，只模糊 {len(tracks)} 个指定的人" if vectors else "")
    out = []
    for i, frame in enumerate(frames):
        for track, plan in zip(tracks, plans):
            if track[i] is not None:
                frame = blur_face(frame, track[i], plan[i], mask)
        out.append(frame)
    return torch.stack(out)


def write_preview(path: str, frames_of, count: int, boxes: list, divisors: list, fps: float = FPS,
                  chunk: int = 32, progress=None, mask=None, face_mode=None,
                  detector: str = FACE_DETECTOR, people_only: bool = False) -> None:
    """Encode the blurred frames to an H.264 mp4, ``chunk`` frames at a time (``frames_of(start, stop)``).

    ``boxes`` / ``divisors``: one list per frame, or a list of such lists (one per person).
    """
    if boxes and isinstance(boxes[0], list):
        tracks, plans = boxes, divisors
    else:
        tracks, plans = [boxes], [divisors]
    import av

    face_mode = as_white(face_mode)
    blend = white_model_level(face_mode)
    with av.open(path, mode="w") as container:
        stream = None
        for start in range(0, count, chunk):
            frames = frames_of(start, min(count, start + chunk))
            if stream is None:
                stream = container.add_stream("libx264", rate=int(round(fps)))
                stream.width, stream.height = int(frames.shape[2]), int(frames.shape[1])
                stream.pix_fmt = "yuv420p"
                stream.options = {"crf": "20", "preset": "veryfast"}
            if blend > 0.0:
                stop = start + int(frames.shape[0])
                frames = white_model_faces(frames, [track[start:stop] for track in tracks],
                                           [plan[start:stop] for plan in plans], mask, blend=blend,
                                           face_detector=detector, repick=not people_only,
                                           face_only=white_region(face_mode) == "face")
            for offset, frame in enumerate(frames):
                index = start + offset
                if blend <= 0.0:
                    for track, plan in zip(tracks, plans):
                        if track[index] is not None and plan[index] > 0:
                            frame = blur_face(frame, track[index], plan[index], mask)
                pixels = (frame[..., :3].clamp(0, 1) * 255).round().to(torch.uint8).cpu().numpy()
                for packet in stream.encode(av.VideoFrame.from_ndarray(pixels, format="rgb24")):
                    container.mux(packet)
            if progress is not None:
                progress(min(count, start + chunk))
        if stream is not None:
            for packet in stream.encode():
                container.mux(packet)


def keyframe_until(model, until: float = KEYFRAME_UNTIL):
    """Drop the keyframes from every forward whose sigma is below ``until``; the references remain."""
    def release(executor, x, timestep, context, transformer_options, minimax_payload=None, **kwargs):
        payload = minimax_payload or {}
        if payload.get("keyframes") and float(timestep.flatten()[0]) / 1000 < until:
            refs = payload.get("refs") or []
            minimax_payload = dict(payload, keyframes=None, layout=None,
                                   cond_video_latents=[r["latent"] for r in refs if "latent" in r],
                                   cond_audio_latents=[r["audio_latent"] for r in refs
                                                       if r.get("audio_latent") is not None])
        return executor(x, timestep, context, transformer_options, minimax_payload=minimax_payload, **kwargs)

    if WRAPPER_KEY in (getattr(model, "wrappers", {}) or {}).get(comfy.patcher_extension.WrappersMP.DIFFUSION_MODEL, {}):
        return model
    patched = model.clone()
    patched.add_wrapper_with_key(comfy.patcher_extension.WrappersMP.DIFFUSION_MODEL, WRAPPER_KEY, release)
    return patched
