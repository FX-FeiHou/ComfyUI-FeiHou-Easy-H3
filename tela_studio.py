"""Easy H3 Tela Studio: H3-tela Studio's workbench as one ComfyUI node.

Three pages on one panel — 多图参考, 人物替换 and 首尾帧 (首帧 only = 图生视频,
no frame = 文生视频) — rendered by ``tela serve`` over /v1/videos.  Media come
from the FeiHou Easy H3 Media node (its cards are numbered like the prompt tags:
image card N = <Picture N>, video card N = <Video N>, audio card N = <Audio N>).

The request rules follow H3-tela Studio (webui/static/app.js ``buildJobs`` and
webui/server.py ``run_job`` / ``apply_extras`` / ``apply_inpaint``): presets,
sigma tables, windows, inpaint, ControlNet, latent second pass, pixel upscale,
RefMod, dial and the fixed six-section prompt fill.  The panel state is one JSON
widget (``studio``); everything machine-wide is in ComfyUI 设置 (tela_settings).
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shutil
import struct
import threading
import time
import uuid
from pathlib import Path

import torch

import folder_paths

from . import media_options, prompt_fill, timed_prompt
from . import nodes as easy
from . import remake as remake_mode
from . import tela_client, tela_runtime, tela_settings
from . import tela_nodes as tn
from .shot_prompts import follow_video
from .split_nodes import MEDIA_TYPE, _bridge_media

SHOT_TYPE = "FEIHOU_H3_PRODUCTION_SHOT"

LOGGER = logging.getLogger(__name__)

FPS = 24
_PUSH = threading.local()


def push(event: str, **data) -> None:
    """A message for this node's panel, sent to every browser: a md block queued by the queue hook is not the
    browser's own prompt, and the frontend drops that prompt's executed / progress messages."""
    tag = getattr(_PUSH, "tag", None)
    if not tag:
        return
    try:
        from server import PromptServer

        PromptServer.instance.send_sync(event, {**tag, **data})
    except Exception:  # noqa: BLE001 - the panel is a nicety; the run goes on
        pass


class RunProgress:
    """What a run is doing, for the panel's two bars: the current step (done / total) and the whole run.
    Steps weigh what they take on a long 白模 film; a step that does not happen drops out of the total."""

    STEPS = (("prepare", "读取素材", 3), ("detect", "白模 · 找脸", 9), ("depth", "白模 · 画深度图", 22),
             ("assets", "整理素材交给 tela", 4), ("render", "tela 生成", 57), ("save", "保存结果", 5))

    def __init__(self, event: str = "feihou_tela_studio_state", steps=None, **extra):
        self.event, self.extra = event, extra
        self.steps = [step for step in self.STEPS if steps is None or step[0] in steps]
        self.current, self.last = None, 0.0

    def __call__(self, stage: str, done: float = 0, total: float = 0, note: str = "") -> None:
        names = [name for name, _label, _w in self.steps]
        if stage not in names:
            return
        if self.current in names and names.index(stage) > names.index(self.current) + 1:
            # skipped steps (no 白模) leave the total
            skipped = set(names[names.index(self.current) + 1:names.index(stage)])
            self.steps = [step for step in self.steps if step[0] not in skipped]
            names = [name for name, _label, _w in self.steps]
        changed = stage != self.current
        now = time.monotonic()
        if not changed and now - self.last < 0.4 and not (total and done >= total):
            return
        self.current, self.last = stage, now
        frac = max(0.0, min(1.0, float(done) / float(total))) if total else None
        index = names.index(stage)
        weights = sum(w for _n, _l, w in self.steps) or 1
        before = sum(w for _n, _l, w in self.steps[:index])
        overall = (before + self.steps[index][2] * (frac or 0.0)) / weights
        label = self.steps[index][1]
        detail = note or (f"{int(done)}/{int(total)} 帧" if total and stage in ("detect", "depth") else "")
        push(self.event, state=stage, label=label, detail=detail, sub=None if frac is None else round(frac, 4),
             overall=round(overall, 4), step=index + 1, steps=len(self.steps), **self.extra)


def stage(name: str, done: float = 0, total: float = 0, note: str = "") -> None:
    """The run's current step for the panel (nothing outside a Studio run)."""
    tracker = getattr(_PUSH, "progress", None)
    if tracker is not None:
        tracker(name, done, total, note)


def _progress(bar):
    def update(percent: int) -> None:
        if bar is not None:
            bar(percent)
        stage("render", max(0, min(100, int(percent))), 100, f"{max(0, min(100, int(percent)))}%")
    return update
VALID_FRAMES = [17 * (k + 1) + 5 for k in range(85)]   # 22 … 1450: the panel's list (longer is allowed)
MAX_FRAMES = 24 * 3600                                   # no real cap: tela's 分窗口 runs any length


def round_frames(count: float) -> int:
    """The H3 frame count (5 + 17N, at least 22) that holds ``count`` frames."""
    k = max(1, -(-(int(round(count)) - 5) // 17))
    return 17 * k + 5
OUTPUT_CRF = tn.OUTPUT_CRF
MAX_SEED = 4294967295

K6 = "1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0"          # pika flex's 6 steps
K8 = "1.0,0.976744,0.947368,0.909091,0.857143,0.782609,0.666667,0.461538,0.0"
K25 = ("1.0,0.986,0.972,0.957,0.940,0.923,0.905,0.885,0.864,0.842,0.818,0.792,0.765,0.735,0.702,0.667,0.628,0.585,"
       "0.538,0.486,0.429,0.364,0.290,0.207,0.111,0.0")
KREMAKE = "1.0,0.990476,0.965243,0.923077,0.8,0.631579,0.0"
PIKA_FILE = "pika_h3_flex_ref2va_v1_bf16.safetensors"
TURBO_FL = "H3/minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors"
TURBO_REF = "H3/minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors"
# These samplers remember earlier steps: a windowed run can only hand windows on one by one (pin).
MULTISTEP = ("res_multistep", "dpmpp_2m", "dpmpp_2m_sde", "er_sde", "dpmpp_3m_sde")
SAMPLERS = [("euler", "euler"), ("lcm", "lcm"), ("piflow", "piflow"), ("euler_ancestral", "euler_ancestral · 带随机"),
            ("res_2s", "res_2s · 两段式，每步算两次"), ("res_multistep", "res_multistep · 二阶"),
            ("dpmpp_2m", "dpmpp_2m · 二阶"), ("dpmpp_2m_sde", "dpmpp_2m_sde · 二阶带随机"),
            ("er_sde", "er_sde · 细节和动感更强"), ("dpmpp_3m_sde", "dpmpp_3m_sde · 三阶带随机")]
RATIOS = [("9:16", 736, 1312), ("3:4", 832, 1120), ("1:1", 1024, 1024), ("4:3", 1120, 832), ("16:9", 1312, 736), ("21:9", 1728, 736)]
SIDES = [480, 544, 640, 736, 864, 1088]

# Viggle Remake: picked on the panel, and also forced when the Tela 模型 node has a viggle_remake
# checkpoint or LoRA (that model only runs this way).
_REMAKE = {"id": "remake", "name": "Remake 6 步", "sampler": "euler", "cfg": 1, "knots": KREMAKE,
           "opts": ["remake=on", "keyframe-until=0.9"],
           "desc": "Viggle Remake 换人：视频 1 当画布，人物图当角色表，Remake 自己的 6 步 sigma，CFG 1。"
                   "要在「Tela 模型」节点选 viggle_remake 主模型（或在 lora_stack 挂 viggle_remake LoRA）；选了它时自动用这个预设。"}
_REF_PRESETS = [
    _REMAKE,
    {"id": "pika6", "name": "Pika Flex 6 步", "sampler": "euler", "cfg": 1, "knots": K6, "loras": [PIKA_FILE], "accel": "pika",
     "desc": "pika flex 加速 LoRA，按它的 6 步 sigma，CFG 1。「Tela 模型」lora_stack 里挂了 pika 就用那个，没挂时自动加。"},
    {"id": "turbo8", "name": "加速 LoRA", "sampler": "euler", "cfg": 1, "knots": K8, "loras": [TURBO_REF], "accel": "turbo",
     "desc": "ref2v turbo 8 步加速 LoRA，CFG 1。"
             "「Tela 模型」lora_stack 里挂了 turbo 就用那个，没挂时自动加。"},
    {"id": "default", "name": "tela 默认", "cfg": 1, "desc": "不加预设 LoRA，步数和采样器由 tela 决定，CFG 1。"},
    {"id": "std25", "name": "原版 25 步", "sampler": "euler", "cfg": 1, "knots": K25, "desc": "Euler 25 步，不加速，CFG 1。质量稳，速度慢。"},
]
_FL_PRESETS = [
    {"id": "turbo8", "name": "Turbo 8 步", "sampler": "euler", "cfg": 1, "shift": "6/3", "knots": K8, "loras": [TURBO_FL],
     "desc": "官方推荐：fl2v turbo 8 步 LoRA，shift 6/3。"},
    {"id": "std25", "name": "标准 25 步", "sampler": "euler", "cfg": 1, "shift": "6/3", "knots": K25,
     "desc": "不加 LoRA，Euler 25 步，最稳但慢约 3 倍。"},
    {"id": "default", "name": "tela 默认", "desc": "不指定采样参数。"},
]
SIX_TEMPLATE = (
    "subject_definitions:\n<Subject 1> 是 <Picture 1> 中的目标人物：脸、五官、［发型］、身材比例、［上衣］、［下装］和［配饰］全部按 <Picture 1>。\n"
    "<Subject 2> 是 <Video 1> 中那个［原人物的一句外观］完整的身体动作和面部表演，由 <Subject 1> 完成。\n<Audio 1> 是 <Video 1> 的同步原声。\n\n"
    "summary:\n[video editing + audio reuse] 把 <Video 1> 里［在哪、做什么］的［原人物］换成 <Subject 1>，动作和表情跟随原片，人物和画面一样是［一句环境色］，场景和镜头保留原片。\n\n"
    "retention_analysis:\n<Subject 1>: fully_preserved - 长相、脸型、发型、身材、服装和配饰全部来自 <Picture 1>，整体色调和受光融入 <Video 1>。\n"
    "<Video 1>: weak_reference - 场景、其他人物、道具、光线、色调、机位、景别、运镜和节奏。\n"
    "<Subject 2>: attribute_transfer - 原片的动作、姿势、表情、视线和嘴型由 <Subject 1> 完成。\n<Audio 1>: partially_copy - 原片的声音。\n\n"
    "detailed_description:\n[Shot 1] 从这个镜头的第一帧起，<Video 1> 里［位置 + 外观］的那个人就是 <Subject 1>，从头到脚都是 <Picture 1> 里的样子。"
    "原人物的［发型、上衣、下装、配饰］，换成人物的［发型、上衣、下装、配饰］。人物手里拿的东西照原片。\n"
    "动作跟随原片：［一两句动作，按顺序］。表情、眉眼、眨眼、视线和嘴型逐刻跟随原片，嘴型配合 <Audio 1>，转头和换角度时保持 <Subject 1> 的脸型。头发和衣服随动作自然摆动。\n"
    "［环境色：画面整体是什么颜色，人物的皮肤、头发和每件衣服在这种光下是什么颜色］\n"
    "服装的款式和本来的颜色按 <Picture 1>，跟周围画面融成一体，像是在原片现场一起拍下来的。场景、光线、景别和运镜保留原片。真实画质，皮肤有自然纹理。\n\n"
    "overall_soundscape:\n<Audio 1> 的原声。\n\nnon_diegetic_music:\n<Audio 1> 里的配乐，保持原片的时间。")

MODES = {
    "multi": {
        "name": "多图参考", "icon": "users", "family": "ref2va", "ckpt": r"ref2va_pruned_int8", "rec": r"ref2va",
        "presets": _REF_PRESETS, "audio": [["forced", "原片声音"], ["generate", "生成"], ["none", "无声"]],
        "need_video": False,
        "hint": "人物图按顺序是 <Picture 1>、<Picture 2>…；视频 1 给动作（可选），视频 2–3 是附加参考；音频 1–3 是独立声音。",
        "ph": "描述要做什么。例：<Picture 1> 是人物全身，<Picture 2> 是脸部特写。让这个人在海边完整做出 <Video 1> 里的动作，真实画质。",
        "templates": [
            ["多图参考", "<Picture 1> 是人物全身，<Picture 2> 是脸部特写。把 <Video 1> 里的人换成这个人，五官以 <Picture 2> 为准，保留动作和光线。"],
            ["动作迁移", "<Picture 1> 里的人在［场景］中，完整做出 <Video 1> 里的动作，镜头跟随人物，表情自然变化，真实画质。"],
            ["人物 + 场景图", "<Picture 1> 里的人在 <Picture 2> 的场景里，完整做出 <Video 1> 里的动作，人物的光线和色调跟场景一致，真实画质。"],
            ["多图生视频（无视频）", "<Picture 1> 里的人在［场景］中［动作］，镜头［运镜］，表情自然，真实画质。"],
        ],
    },
    "replace": {
        "name": "人物替换", "icon": "swap", "family": "ref2va", "ckpt": r"ref2va_pruned_int8", "rec": r"ref2va",
        "presets": _REF_PRESETS, "audio": [["forced", "原片声音"], ["generate", "生成"], ["none", "无声"]],
        "need_video": True,
        "hint": "视频 1 是要换人的原视频，人物图 1 是要换上去的人（图 2 起可放脸部特写或别的角度）。",
        "ph": "例：把 <Video 1> 里的人换成 <Picture 1> 里的人，保留原视频的动作、表情、镜头运动和光线，真实画质。",
        "templates": [
            ["人物替换 · 自动扩写", "把 <Video 1> 里的人换成 <Picture 1> 里的人，保留原视频的动作、表情、镜头运动和光线，真实画质，皮肤有自然纹理。"],
            ["人物替换 · 六段式手动填写", SIX_TEMPLATE],
            ["换人 + 换背景", "把 <Video 1> 里的人换成 <Picture 1> 里的人，背景换成 <Picture 2> 的场景，动作、表情和镜头跟随原片，真实画质。"],
        ],
    },
    "fl": {
        "name": "首尾帧", "icon": "frames", "family": "fl2va", "ckpt": r"fl2va_pruned_int8", "rec": r"fl2va",
        "presets": _FL_PRESETS, "audio": [["generate", "生成声音"], ["none", "无声"]], "need_video": False, "dialogue": True,
        "hint": "首帧、尾帧从 Media 的图片里选。只给首帧 = 图生视频，首尾放同一张 = 无缝循环，都不给 = 文生视频。",
        "ph": "描述首帧到尾帧之间发生什么。例：镜头缓慢推近，人物从看向窗外转为看向镜头，光线保持连贯。要说话，点「台词」把要说的话包起来。",
        "templates": [
            ["平滑过渡", "镜头从首帧平稳过渡到尾帧，［动作描述］，光线和色调保持连贯，真实画质。"],
            ["无缝循环", "画面轻微运动后回到起始状态，［循环动作］，首尾完全衔接。"],
            ["图生视频", "［主体］在画面中［动作］，镜头［运镜］，环境声自然。"],
            ["对镜口播", "［人物描述］坐在［场景］里，面对镜头自然地说：<d>[Chinese] ［台词］</d>，表情随语气变化，室内环境声。"],
            ["空镜", "［场景描述］，［时间与光线］，镜头［运镜］，［环境声］。"],
            ["多段台词", "［人物］对镜头说：<d>[Chinese] ［第一句］</d> || 停顿后接着说：<d>[Chinese] ［第二句］</d>"],
        ],
    },
    "t2v": {
        "name": "文生视频", "icon": "text", "family": "fl2va", "ckpt": r"fl2va_pruned_int8", "rec": r"fl2va|ref2va",
        "presets": _FL_PRESETS, "audio": [["generate", "生成声音"], ["none", "无声"]], "need_video": False, "dialogue": True,
        "hint": "只靠提示词生成，不用 Media 素材。",
        "ph": "描述画面里发生什么：主体、动作、场景、光线、运镜和声音。例：清晨的海边，一个穿白衬衫的人沿着沙滩慢慢走，镜头侧面跟随，海浪声。要说话，点「台词」把要说的话包起来。",
        "templates": [
            ["人物场景", "［人物描述］在［场景］里［动作］，镜头［运镜］，［时间与光线］，真实画质，环境声自然。"],
            ["对镜口播", "［人物描述］坐在［场景］里，面对镜头自然地说：<d>[Chinese] ［台词］</d>，表情随语气变化，室内环境声。"],
            ["空镜", "［场景描述］，［时间与光线］，镜头［运镜］，［环境声］。"],
            ["多段台词", "［人物］对镜头说：<d>[Chinese] ［第一句］</d> || 停顿后接着说：<d>[Chinese] ［第二句］</d>"],
        ],
    },
}
MODE_IDS = tuple(MODES)
FRAME_MODES = ("fl", "t2v")      # fl2va-style runs: no reference pictures / videos, frames only (文生视频: none)

DEFAULT_FORM = {
    "mode": "replace", "prompt": "", "neg": "", "auto_fill": True, "fill_lang": "zh",
    # 人物 / 环境 cards of the Media pictures, keyed by card number (Setup Lite's fields).
    "looks": {},
    # 分镜 md loaded on the panel itself: text, path, file name, 顺序生成 / 手动设置, 镜号.
    "md": {"text": "", "path": "", "name": "", "start": "顺序生成", "numbers": "1", "edits": {}, "merge": True,
           "render": "whole",
           # 「不用参考视频」: blocks that do not write @video and do not need video 1 run on pictures alone.
           "no_video": False},
    "preset": "", "sampler": "", "steps": "", "cfg": "", "shift_v": "", "shift_a": "",
    "follow": True, "seconds": 5, "ratio": "auto", "side": 736, "cw": 1280, "ch": 720, "audio": "",
    "first": 1, "last": 0, "ref_size": "match", "face_blur": "自动",
    # 原片的脸 (视频 1): off / white (白模: the head as a depth map, strength 1–6; old forms' blur = white),
    # mask = the ellipse in % of the face (60–300), up = shift in % of the face box (−50…50, negative = down).
    "face": {"mode": "", "depth": 6, "region": "head", "mask": remake_mode.MASK_SIZE_DEFAULT_PCT, "up": remake_mode.MASK_UP_DEFAULT_PCT},
    "window": {"on": False, "frames": 141, "overlap": 39, "blend": "warmup"},
    "inpaint": {"on": False, "mask": "", "invert": False, "grow": 0, "feather": 0, "denoise": 1.0, "facefix": False},
    "cn": {"on": False, "file": "", "src": "edges", "strength": 1.0, "start": 0.0, "end": 1.0},
    "up": {"mode": "", "file": "", "scale": 1.5, "how": "split", "s1": "", "s2": 1, "denoise": 0.55,
           "pixel": "relayvsr-x2", "detail": "", "interval": "", "cfix": "lab", "tile": 0},
    "refmods": [], "dials": [],
    "engine": {"vae_dec": "auto"},
    "output": {"save": True, "prefix": "EasyH3_TelaStudio/video", "crf": 19, "compare": False},
    "release_vram": False,
}


class StudioError(ValueError):
    """A setting the user has to change; the message says what to do."""


# ---------------------------------------------------------------- the form

def _merge(base, value):
    if isinstance(base, dict):
        value = value if isinstance(value, dict) else {}
        return {key: _merge(base[key], value.get(key)) for key in base} | {
            key: item for key, item in value.items() if key not in base}
    return base if value is None else value


def parse_form(text) -> dict:
    try:
        data = json.loads(text) if isinstance(text, str) and text.strip() else (text if isinstance(text, dict) else {})
    except ValueError as error:
        raise StudioError(f"Studio 面板的设置读不出来：{error}") from error
    form = _merge(DEFAULT_FORM, data if isinstance(data, dict) else {})
    if form["mode"] not in MODES:
        form["mode"] = DEFAULT_FORM["mode"]
    if form["mode"] == "t2v":
        form["first"] = form["last"] = 0
    return form


def preset_of(form: dict) -> dict:
    if form.get("preset") == "remake" and form["mode"] not in FRAME_MODES:
        return _REMAKE
    presets = MODES[form["mode"]]["presets"]
    # nothing picked: 加速 LoRA (turbo 8), as before Remake and Pika were added in front of it
    fallback = next((p for p in presets if p["id"] == "turbo8"), presets[0])
    return next((p for p in presets if p["id"] == form.get("preset")), fallback)


BEAT_SEP = "\n\n||\n\n"          # tela: " || " (whitespace around) gives each context window its own prompt


def split_beats(prompt: str) -> list[str]:
    parts = [part.strip() for part in re.split(r"\s\|\|\s", str(prompt or ""))]
    return [part for part in parts if part] or [str(prompt or "")]


def tela_windows(frames: int, window_frames: int, overlap: int) -> list[tuple[int, int]]:
    """tela's context windows for a render, as pixel frames [start, end): its plan_windows (latent frames
    5k + 2, a window snapped to them, stride from the overlap; the last window ends at the end)."""
    latent = lambda n: 2 if n <= 5 else (n - 5) // 17 * 5 + 2
    pixels = lambda t: 5 if t <= 2 else (t - 2) // 5 * 17 + 5
    total = latent(int(frames))
    win = 5 * max(2, (int(window_frames) - 5 + 8) // 17) + 2
    if total <= win or total < 12:
        return [(0, int(frames))]
    if overlap > 0:
        want = min(max(int(round(overlap * 5.0 / 17.0)), 5), win - 5)
        stride = min(max(((win - want + 2) // 5) * 5, 5), win - 5)
    else:
        stride = win - 12 if win >= 27 else 15 if win == 22 else max(5, ((win - 7) // 5) * 5)
    starts = list(range(0, total - win, stride))
    if not starts or starts[-1] != total - win:
        starts.append(total - win)
    span = pixels(win)
    return [(min(int(frames), round(t * 17 / 5)), min(int(frames), round(t * 17 / 5) + span)) for t in starts]


def window_beats(beats: list[dict], windows: list[tuple[int, int]]) -> tuple[list[str], list[int]]:
    """The prompt of every context window: the md block its new frames mostly fall in.  Returns the prompts
    and, per window, the block number."""
    prompts, owners = [], []
    previous_end = 0
    for start, end in windows:
        lo = max(start, previous_end) if end > previous_end else start   # the frames this window adds
        best, best_cover = beats[0], -1
        for beat in beats:
            cover = min(end, beat["start"] + beat["frames"]) - max(lo, beat["start"])
            if cover > best_cover:
                best, best_cover = beat, cover
        prompts.append(best["prompt"])
        owners.append(int(best["index"]))
        previous_end = end
    return prompts, owners


WINDOW_BLENDS = ("warmup", "pin", "auto")


def window_blend(form: dict, sampler: str = "") -> str:
    """tela's --window-blend for a windowed render.  warmup (default): the first steps run window by window so
    they agree on the person and light, only the last steps average the overlaps (auto = every step averaged,
    which leaves see-through double images where windows differ); pin: window by window, the overlap frozen,
    nothing averaged.  Multistep samplers keep a history, so they always pin.  "" = tela's own (auto)."""
    if str(sampler or "") in MULTISTEP:
        return "pin"
    blend = str(((form or {}).get("window") or {}).get("blend") or "warmup")
    return "" if blend == "auto" or blend not in WINDOW_BLENDS else blend


def frames_for(seconds: float) -> int:
    return round_frames(max(1.0, float(seconds) * FPS - 0.5))


def _num(value, low, high, default):
    try:
        if str(value).strip() in ("", "None"):
            return default
        return max(low, min(high, float(value)))
    except (TypeError, ValueError):
        return default


def knots_of(form: dict, preset: dict) -> str:
    if not preset.get("knots"):
        return ""
    return preset["knots"]


def step_knots(form: dict, preset: dict) -> str:
    """The sigma table for the step count: the preset's own, or (another count) the shift formula Studio uses."""
    base = knots_of(form, preset)
    steps = form.get("steps")
    if steps in ("", None) or not _num(steps, 0, 999, 0):
        return base
    n = int(round(float(steps)))
    if base and len(base.split(",")) - 1 == n:
        return base
    if not base and n == 6:
        return ""
    shift = 6 if n <= 12 else 3
    values = []
    for index in range(n + 1):
        x = 1 - index / n
        values.append(round(shift * x / (1 + (shift - 1) * x), 6))
    return ",".join("1.0" if v == 1 else "0.0" if v == 0 else format(v, ".6f").rstrip("0").rstrip(".") for v in values)


def preset_steps(form: dict, preset: dict) -> int:
    knots = knots_of(form, preset)
    return len(knots.split(",")) - 1 if knots else int(preset.get("steps") or 6)


def video_size(form: dict, aspect: float | None) -> str | None:
    """The size the panel picks: 自定义 W x H, a ratio at the short edge, or 跟随 the source's aspect."""
    if form["ratio"] == "custom":
        snap = lambda v: int(max(256, min(4096, round(_num(v, 0, 9999, 1280) / 32) * 32)))
        return f"{snap(form['cw'])}x{snap(form['ch'])}"
    side = int(form["side"]) if int(_num(form.get("side"), 0, 9999, 736)) in SIDES else 736
    if form["ratio"] == "auto":
        if not aspect:
            if form["mode"] == "fl":
                return None                               # tela follows the first frame
            return f"{side * side * 16 / 9 / 1e6:.2f}mp"
        ar = aspect
    else:
        x, _, y = str(form["ratio"]).partition(":")
        ar = float(x) / float(y) if x and y else 16 / 9
    snap32 = lambda v: max(64, int(round(v / 32)) * 32)
    width, height = (snap32(side * ar), side) if ar >= 1 else (side, snap32(side / ar))
    return f"{width}x{height}"


# ---------------------------------------------------------------- prompt fill (H3-tela Studio, fixed rules, no LLM)

SIX_RE = re.compile(r"subject_definitions|detailed_description|retention_analysis", re.I)
TRANSFER_RE = re.compile(r"动作迁移|迁移|做出|做.{0,24}动作|跳.{0,24}舞|舞蹈|模仿|照着.{0,24}(动|跳|做)|motion|dance", re.I)
REPLACE_RE = re.compile(r"替换|换成|换为|换脸|换人|换掉|replace|swap", re.I)
SCENE_RE = re.compile(r"(场景|背景|环境)[^。；;\n]{0,12}<Picture\s*(\d+)>|<Picture\s*(\d+)>[^。；;\n]{0,12}(场景|背景|环境)")
REPLACE_CFG = 1.5
REPLACE_NEG = "the original performer from the guide video, unchanged face, unchanged clothes"
REPLACE_NEG_ZH = "参考视频里原来的表演者，没有变化的脸，没有变化的衣服"
REPLACE_MARK = "<Subject 1>：<Picture 1> 里的人物"


def _replace_template_zh(text, extra_tags, audio, scene_pic=None, env=""):
    forced = audio == "forced"
    more = f"{extra_tags} 是同一个人的其他角度和远近，脸部细节以其中最清楚的那张脸为准。" if extra_tags else ""
    snd = "声音来自 <Audio 1>。" if forced else ""
    lip = "表情和对口型的说话" if audio != "none" else "和表情"
    ev = f"（{env}）" if env else ""
    new_bg = bool(scene_pic or env)
    sp = f"<Picture {scene_pic}>" if scene_pic else ""
    where = " <Subject 2> 的场景里" if scene_pic else f"新的场景里{ev}" if env else "<Video 1> 的同一个地点"
    lines = ["subject_definitions:",
             f"{REPLACE_MARK}，和 <Video 1> 里原来的表演者不是同一个人。脸、脸型、眼睛、眉毛、鼻子、嘴唇、肤色、发型、头发长度，"
             f"以及 <Picture 1> 里身上穿戴的一切都按 <Picture 1>，服装的款式和颜色完全一致。{more}"]
    if scene_pic:
        lines.append(f"<Subject 2>：{sp} 里的场景{ev}，地点、布局、主要物件、材质、光线方向和颜色都按 {sp}。")
    lines += ["", "summary:",
              f"[reference generation] 一段新的视频：<Subject 1> 在{where}，做 <Video 1> 里表演者做的事。"
              f"<Video 1> 里原来的表演者不出现，画面里只有 <Subject 1>，脸、头发、配饰和服装都是 <Picture 1> 的样子。{snd}",
              "", "retention_analysis:",
              "<Subject 1> (throughout [Shot 1]): 脸、身份、发型、配饰、服装 fully_preserved from <Picture 1>."]
    if scene_pic:
        lines.append(f"<Subject 2> (throughout [Shot 1]): 场景的地点、布局、物件、材质、光线和颜色 fully_preserved from {sp}.")
    lines.append("<Video 1> (throughout [Shot 1]): 只有身体动作、手势、转头、表情节奏、镜头取景和手里的道具 attribute_transfer from <Video 1>；"
                 "原表演者的脸、发型、配饰、服装和 <Video 1> 原来的背景都不保留。" if new_bg else
                 "<Video 1> (throughout [Shot 1]): 只有身体动作、手势、转头、表情节奏、镜头取景、背景和道具 attribute_transfer from <Video 1>；"
                 "原表演者的脸、发型、配饰和服装不保留。")
    if forced:
        lines.append("<Audio 1> (throughout [Shot 1]): 语音和节奏 fully_copy from <Audio 1>.")
    lines += ["", "detailed_description:",
              "[Shot 1] 真人实拍镜头，取景和镜头运动与 <Video 1> 相同。画面里唯一的人物是 <Subject 1>，每一帧都和 <Picture 1> 一模一样："
              "同样的脸和脸型，同样的发型和头发长度，穿戴着 <Picture 1> 里的全部服饰。"
              "<Subject 1> 从第一帧到最后一帧都穿着和 <Picture 1> 同款同色的服装，身上的配饰和 <Picture 1> 里的一样，不多也不少。"
              "<Video 1> 里表演者的脸、发型、配饰和衣服被完全替换，任何一帧都看不到。"
              f"<Subject 1> 做出和 <Video 1> 里表演者相同的手势、姿态变化、{lip}，拿着同样的道具。"
              + ((f"背景是 <Subject 2>：{sp} 里的地点、布局和物件{ev}。" if scene_pic else f"背景换成新的场景：{env}。")
                 + "<Video 1> 原来的背景任何一帧都看不到。场景的光照在 <Subject 1> 的皮肤、头发和衣服上，亮度、色调和影子都和场景一致，像是在现场一起拍下来的。"
                 if new_bg else "背景、物件和光线都是 <Video 1> 的，<Subject 1> 的受光与之匹配。")
              + "真实画质，皮肤有自然纹理。",
              f"用户要求：{text}", "",
              "overall_soundscape: " + ("与 <Audio 1> 完全一致，口型同步。" if forced
                                        else "现场自然环境声，与动作同步。" if audio == "generate" else "N/A"),
              "", "non_diegetic_music: N/A"]
    return "\n".join(lines)


def _replace_template_en(text, extra_tags, audio, scene_pic=None, env=""):
    forced = audio == "forced"
    more = (f" {extra_tags} show the same person from other angles and distances; take the facial details from the clearest face among them."
            if extra_tags else "")
    snd = " Soundtrack from <Audio 1>." if forced else ""
    lip = "expressions, and lip-synced speech" if audio != "none" else "and expressions"
    place = (f"in the scene shown in <Picture {scene_pic}>" if scene_pic else f"in a new setting ({env})" if env
             else "in the same place as <Video 1>")
    lines = ["subject_definitions:",
             "<Subject 1>: The person shown in <Picture 1>, a different person from the performer in <Video 1>, keeping the exact face, face shape, "
             "eyes, eyebrows, nose, lips, skin tone, hairstyle, hair length, and everything worn in <Picture 1>, with the outfit in its exact color." + more,
             "", "summary:",
             f"[reference generation] A new video of <Subject 1> {place}, doing what the performer in <Video 1> does. The performer of <Video 1> "
             "does not appear; only <Subject 1> appears, with the face, hair, accessories, and outfit of <Picture 1>." + snd,
             "", "retention_analysis:",
             "<Subject 1> (throughout [Shot 1]): face, identity, hairstyle, accessories, and outfit fully_preserved from <Picture 1>.",
             "<Video 1> (throughout [Shot 1]): only body motion, gestures, head turns, expression timing, camera framing, background, and props "
             "attribute_transfer from <Video 1>; the performer's face, hairstyle, accessories, and clothing are not kept."]
    if forced:
        lines.append("<Audio 1> (throughout [Shot 1]): speech and timing fully_copy from <Audio 1>.")
    background = ((f"The background is the scene shown in <Picture {scene_pic}>" + (f" ({env})" if env else "") if scene_pic
                   else f"The background is a new setting: {env}")
                  + "; the original background of <Video 1> is not visible in any frame, and <Subject 1> is lit to match the new scene. "
                  if (scene_pic or env) else "The background, objects, and lighting are those of <Video 1>, and <Subject 1> is lit to match them. ")
    lines += ["", "detailed_description:",
              "[Shot 1] Live-action shot with the same framing and camera motion as <Video 1>. The only person on screen is <Subject 1>, looking "
              "exactly like <Picture 1> in every frame: the same face and face shape, the same hairstyle and hair length, and wearing everything "
              "that is worn in <Picture 1>. From the first frame to the last, <Subject 1> wears the same outfit in the same color and exactly the "
              "same accessories as in <Picture 1>, nothing added. The face, hairstyle, accessories, and clothes of the performer in <Video 1> are "
              f"completely replaced and are not visible in any frame. <Subject 1> makes the same gestures, posture shifts, {lip} as the performer "
              "in <Video 1>, holding the same props. " + background + "Realistic footage with natural skin texture.",
              f"User request: {text}", "",
              "overall_soundscape: " + ("Matches <Audio 1> verbatim with synchronized lip motion." if forced
                                        else "Natural on-location sound synchronized with the action." if audio == "generate" else "N/A"),
              "", "non_diegetic_music: N/A"]
    return "\n".join(lines)


def expand_prompt(text: str, pictures: int, videos: int, audio: str, lang: str = "zh", looks=None) -> str | None:
    """A one-line 人物替换 / 动作迁移 prompt filled out to H3 Ref2VA's six sections (Studio's fixed rules).

    None when it does not apply (already six sections, no picture or no video): the prompt is sent as written.
    ``looks``: the pictures' 人物 / 环境 cards ({"1": {...}} by tela picture position, as in Setup Lite):
    the person's look goes into <Subject 1>, a card marked 背景用这张图 is the scene, its environment the place.
    """
    text = (text or "").strip()
    if not text or SIX_RE.search(text) or not pictures or not videos:
        return None
    cards = prompt_fill.parse_looks(looks)[:pictures]
    look = prompt_fill.look_zh(next((x for x in cards if prompt_fill.look_zh(x)), None))
    is_scene = lambda x: x.get("scene") is True or (x.get("scene") is None and bool(prompt_fill.env_zh(x))
                                                     and not prompt_fill.look_zh(x))
    scene_card = next((i + 1 for i, x in enumerate(cards) if i and x and is_scene(x)), None)
    env = prompt_fill.env_zh(cards[scene_card - 1]) if scene_card else ""
    env = env or next((prompt_fill.env_zh(x) for x in cards if prompt_fill.env_zh(x)), "")
    full = _expand_prompt(text, pictures, videos, audio, lang, scene_card, env)
    if full and look:
        for mark in (REPLACE_MARK, "<Subject 1> 是 <Picture 1> 中的目标人物", "<Subject 1>: The person shown in <Picture 1>"):
            if mark in full:
                full = full.replace(mark, f"{mark}（{look}）" if "<Subject 1>:" not in mark[:12] else f"{mark} ({look})", 1)
                break
    return full


def _expand_prompt(text: str, pictures: int, videos: int, audio: str, lang: str, scene_card, env: str) -> str | None:
    if str(audio).startswith("forced:"):
        audio = "forced"
    forced = audio == "forced"
    transfer = bool(TRANSFER_RE.search(text)) and not REPLACE_RE.search(text)
    scene_pic = None
    if transfer and pictures >= 2:
        match = SCENE_RE.search(text)
        if match:
            number = int(match.group(2) or match.group(3))
            if 2 <= number <= pictures:
                scene_pic = number
    if scene_card and 2 <= scene_card <= pictures:
        scene_pic = scene_card
    person_pics = [i for i in range(1, pictures + 1) if i != scene_pic]
    extra = [i for i in person_pics if i != 1]
    extra_tags = "、".join(f"<Picture {i}>" for i in extra)
    pics_all = "、".join(f"<Picture {i}>" for i in person_pics)
    if not transfer:
        return (_replace_template_en if lang == "en" else _replace_template_zh)(text, extra_tags, audio, scene_pic, env)
    lines = ["subject_definitions:"]
    first = "<Subject 1> 是 <Picture 1> 中的目标人物：脸、五官、发型、发饰、身材比例、全身服装、配饰和鞋全部按 <Picture 1>。"
    if extra:
        first += f"{extra_tags} 是同一个人的补充参考，提供脸部特写和其他角度的细节，五官以其中最清楚的那张脸为准。"
    lines.append(first)
    lines.append("<Subject 2> 是 <Video 1> 中原来那个主要人物完整的身体动作、姿势和面部表演，由 <Subject 1> 完成。")
    if scene_pic:
        lines.append(f"<Subject 3> 是 <Picture {scene_pic}> 里的场景：地点、布局、主要物件、材质、光线方向和颜色全部按 <Picture {scene_pic}>。")
    if forced:
        lines.append("<Audio 1> 是 <Video 1> 的同步原声。")
    reuse = " + audio reuse" if forced else ""
    lines += ["", "summary:",
              f"[reference generation{reuse}] <Subject 1> 在{'<Subject 3> 的场景里' if scene_pic else '新的场景里'}完成 <Video 1> 里的动作，"
              "机位、景别和运镜跟随 <Video 1>，人物的光线和色调跟场景一致。",
              "", "retention_analysis:",
              f"<Subject 1>: fully_preserved - 长相、脸型、发型、发饰、身材、服装、配饰和鞋全部来自 {pics_all}，受光和色调融入场景。"]
    if scene_pic:
        lines.append(f"<Subject 3>: fully_preserved - 场景的布局、物件、材质、光线和颜色来自 <Picture {scene_pic}>。")
    lines.append("<Subject 2>: attribute_transfer - 原片的动作、姿势、表情、视线和节奏由 <Subject 1> 完成，原人物的脸、发型、服装和原片的场景都不保留。")
    lines.append("<Video 1>: weak_reference - 机位、景别、构图、运镜和动作时间。")
    if forced:
        lines.append("<Audio 1>: partially_copy - 原片的声音。")
    lip = "嘴型配合 <Audio 1>，" if forced else ""
    where = ("<Subject 3> 的场景，布局、物件和光线都按它来" if scene_pic
             else "下面“用户的要求”里写的场景；没有写场景时，用 <Picture 1> 里人物所在的环境")
    lines += ["", "detailed_description:",
              f"[Shot 1] 从第一帧起，画面是{where}。<Subject 1> 从头到脚都是 <Picture 1> 里的样子，看不到的背面按 <Picture 1> 补全。"
              "人物在画面里的位置、大小和机位跟 <Video 1> 一样。",
              f"动作跟随原片：走路、转身、抬手、跳跃、舞步和停下都按 <Video 1> 的姿势、节奏和时间。表情、视线和嘴型逐刻跟随原片，{lip}"
              "保持 <Subject 1> 的脸型。头发和衣服随动作自然摆动。",
              "场景的光照在人物的皮肤、头发和每件衣服上，人物的亮度、色调和影子跟场景一致，像是在现场一起拍下来的。运镜跟随 <Video 1>。真实画质，皮肤有自然纹理。",
              f"用户的要求：{text}", "", "overall_soundscape:",
              "<Audio 1> 的原声。" if forced else ("和画面动作同步的现场环境声。" if audio == "generate" else "无。"),
              "", "non_diegetic_music:", "<Audio 1> 里的配乐，保持原片的时间。" if forced else "无。"]
    return "\n".join(lines)


def renumber_tags(prompt: str, maps: dict) -> str:
    """<Picture 3> -> <Picture 1> etc.: Media card numbers -> positions among the refs tela gets."""
    def sub(kind):
        mapping = maps.get(kind) or {}

        def apply(match):
            number = int(match.group(1))
            return f"<{kind} {mapping.get(number, number)}>"
        return apply
    for kind in ("Picture", "Video", "Audio"):
        prompt = re.sub(rf"<{kind}\s+(\d+)>", sub(kind), prompt)
    return prompt


# ---------------------------------------------------------------- model files tela looks up by name

# Over /v1, models other than the checkpoint (upscaler, latent upscaler, ControlNet, dial, RefMod) are
# accepted only as a bare file name, which tela looks up in the first level of each category of its model
# roots, ASCII names only.  Studio's answer, kept here: tela gets TELA_MODELS = a link folder (first) and
# COMFYUI_MODELS = the real models folder; a file in a subfolder or with a non-ASCII name gets an ASCII
# hard link in the link folder (no extra disk space) and that name is sent.
ASSET_CATEGORY = {"upscaler": "diffusion_models", "latent-upscaler": "latent_upscale_models", "controlnet": "model_patches",
                  "dial": "dials", "refmod": "refmods"}
_VIEW_LOCK = threading.Lock()
_ABS_TOKEN = re.compile(r"(?:(?<=^)|(?<=[:=]))((?:[A-Za-z]:[\\/]|/)[^:]+)")


def models_root() -> Path:
    return Path(folder_paths.models_dir)


def _ascii(text: str) -> bool:
    return all(ord(ch) < 128 for ch in str(text))


def view_dir() -> Path:
    root = models_root().resolve()
    key = hashlib.sha1(str(root).lower().encode("utf-8")).hexdigest()[:8]
    try:
        user = Path(folder_paths.get_user_directory()).resolve()
    except Exception:  # pragma: no cover
        user = None
    if user is not None and _ascii(str(user)) and user.anchor.lower() == root.anchor.lower():
        return user / "feihou_tela_view" / f"view-{key}"
    return Path(root.anchor) / ".feihou-tela-view" / f"view-{key}"


def asset_name(path, category: str) -> str:
    """A model file -> the name tela gets: first-level ASCII files as they are, others through a hard link."""
    source = Path(path)
    if not source.is_file():
        raise StudioError(f"模型文件不在了：{source}")
    root = models_root().resolve()
    try:
        relative = source.resolve().relative_to(root)
    except ValueError:
        relative = None
    if relative is not None and len(relative.parts) == 2 and relative.parts[0] == category and _ascii(source.name) \
            and ":" not in source.name:
        return source.name
    name = source.name if _ascii(source.name) and ":" not in source.name else \
        "m_" + hashlib.sha1(str(source).encode("utf-8")).hexdigest()[:12] + source.suffix
    top = root / category / name
    if top.is_file() and not os.path.samefile(top, source):
        name = "m_" + hashlib.sha1(str(source).encode("utf-8")).hexdigest()[:12] + source.suffix
    link = view_dir() / category / name
    with _VIEW_LOCK:
        try:
            link.parent.mkdir(parents=True, exist_ok=True)
            if link.exists() and not os.path.samefile(link, source):
                link.unlink()
            if not link.exists():
                os.link(source, link)
        except OSError as error:
            raise StudioError(f"{source.name} 在子文件夹里、在别的盘或名字带中文，tela 按名字找不到，建链接也没成功（{error}）。"
                              f"把它移到 {root / category} 第一层、改成英文名再试。") from error
    return name


def asset_options(options: list[str]) -> list[str]:
    """Full model paths inside options (incl. an upscaler's vae=) -> the names tela accepts."""
    out = []
    for option in options:
        key, eq, value = str(option).partition("=")
        category = ASSET_CATEGORY.get(key.strip().lower().replace("_", "-"))
        if not eq or not category:
            out.append(option)
            continue

        def sub(match, category=category, value=value):
            before = value[:match.start()]
            return asset_name(match.group(1), "vae" if before.endswith("vae=") else category)
        out.append(f"{key}={_ABS_TOKEN.sub(sub, value)}")
    return out


# ---------------------------------------------------------------- the catalogue the panel shows

UPSCALERS = {"relayvsr-x2": "RelayVSR ×2", "relayvsr-x4": "RelayVSR ×4", "seedvr2": "SeedVR2 3B", "seedvr2-7b": "SeedVR2 7B",
             "seedvr2-7b-sharp": "SeedVR2 7B sharp"}
EXTRA_DIRS = {"latent_upscalers": ("latent_upscale_models",), "controlnets": ("model_patches",), "dials": ("dials", "loras/dials"),
              "refmods": ("refmods",)}
_SEEDVR_OK: dict = {}


def _ups_kind(name: str):
    name = name.lower()
    if "relayvsr" in name:
        return ("relayvsr-x4" if "x4" in name else "relayvsr"), ("vae" if ("vae" in name or "flash" in name) else "dit")
    if "seedvr2" in name or name.startswith("ema_vae"):
        if "vae" in name:
            return "seedvr2-vae", "vae"
        if "7b" in name:
            return ("seedvr2-7b-sharp" if "sharp" in name else "seedvr2-7b"), "dit"
        return "seedvr2", "dit"
    return None, None


def _seedvr2_ok(path: Path) -> bool:
    """tela only reads the Comfy-Org SeedVR2 (with positive_conditioning); reads the safetensors header only."""
    try:
        stat = path.stat()
        key = (str(path), stat.st_size, stat.st_mtime)
        if key not in _SEEDVR_OK:
            with open(path, "rb") as handle:
                size = struct.unpack("<Q", handle.read(8))[0]
                _SEEDVR_OK[key] = size < 100_000_000 and b'"positive_conditioning"' in handle.read(size)
        return _SEEDVR_OK[key]
    except OSError:
        return False


def upscaler_files() -> dict:
    """{relayvsr / relayvsr-x4 / seedvr2 / seedvr2-7b / seedvr2-7b-sharp: {"dit": Path|None, "vae": Path|None}}."""
    root = models_root()
    dits, vaes = {}, {}
    for folder in ("diffusion_models", "upscale_models"):
        base = root / folder
        if base.is_dir():
            for path in base.rglob("*.safetensors"):
                kind, role = _ups_kind(path.name)
                if role == "dit" and (not kind.startswith("seedvr2") or _seedvr2_ok(path)):
                    dits.setdefault(kind, []).append((path, path.parent == base))
    if (root / "vae").is_dir():
        for path in (root / "vae").rglob("*.safetensors"):
            kind, role = _ups_kind(path.name)
            if role == "vae":
                vaes.setdefault(kind, []).append((path, path.parent == root / "vae"))

    def best(found):
        if not found:
            return None
        rank = lambda item: (not item[1], 0 if "fp16" in item[0].name.lower() else 1 if "fp32" in item[0].name.lower()
                             else 2 if "fp8" in item[0].name.lower() else 3, item[0].name.lower())
        return sorted(found, key=rank)[0][0]
    out = {}
    for name, vae in (("relayvsr", "relayvsr"), ("relayvsr-x4", "relayvsr-x4"), ("seedvr2", "seedvr2-vae"),
                      ("seedvr2-7b", "seedvr2-vae"), ("seedvr2-7b-sharp", "seedvr2-vae")):
        out[name] = {"dit": best(dits.get(name)), "vae": best(vaes.get(vae))}
    return out


def extra_files() -> dict:
    """Latent upscalers, ControlNets (H3 ones), dials and RefMods under the models folder (subfolders too)."""
    root = models_root()
    out = {}
    for key, folders in EXTRA_DIRS.items():
        items = []
        for folder in folders:
            base = root / folder
            if not base.is_dir():
                continue
            for path in sorted(base.rglob("*.safetensors"),
                               key=lambda p: (not p.name.lower().startswith("minimax"), p.name.lower())):
                low = path.name.lower()
                if key in ("latent_upscalers", "controlnets") and not ("h3" in low or "minimax" in low):
                    continue
                items.append({"file": f"{folder}/{path.relative_to(base).as_posix()}", "name": path.stem,
                              "mb": round(path.stat().st_size / 2 ** 20)})
        out[key] = items
    return out


def extra_path(relative: str) -> str:
    relative = str(relative or "").replace("\\", "/").lstrip("/")
    path = (models_root() / relative).resolve()
    if ".." in Path(relative).parts or not path.is_file():
        raise StudioError(f"模型文件不在了：{relative}")
    return str(path)


def lora_name(wanted: str) -> str:
    """A preset LoRA by its path under models/loras, or else by file name anywhere in the LoRA lists."""
    names = tn._files("loras")
    wanted_norm = wanted.replace("\\", "/").lower()
    base = wanted_norm.rsplit("/", 1)[-1]
    for name in names:
        if name.replace("\\", "/").lower() == wanted_norm:
            return name
    for name in names:
        if name.replace("\\", "/").lower().rsplit("/", 1)[-1] == base:
            return name
    return ""


def catalog() -> dict:
    """Everything the panel lists: pages, presets, models found in the ComfyUI models folders."""
    extras = extra_files()
    ups = upscaler_files()
    preset_loras = {}
    for spec in MODES.values():
        for preset in spec["presets"]:
            for wanted in preset.get("loras") or []:
                preset_loras[wanted] = lora_name(wanted)
    return {
        "modes": MODES, "samplers": SAMPLERS, "ratios": [r[0] for r in RATIOS], "sides": SIDES,
        "valid_frames": VALID_FRAMES, "fps": FPS, "defaults": DEFAULT_FORM,
        "preset_loras": preset_loras, "remake": _REMAKE,
        "latent_upscalers": extras["latent_upscalers"], "controlnets": extras["controlnets"],
        "dials": extras["dials"], "refmods": extras["refmods"],
        "upscalers": {("relayvsr-x2" if key == "relayvsr" else key): bool(value["dit"] and value["vae"]) for key, value in ups.items()},
        "upscaler_names": UPSCALERS, "face_blur": remake_mode.FACE_BLUR_CHOICES,
        "white": white_status(),
        "mask": {"min": int(remake_mode.MASK_SCALE_MIN * 100), "max": int(remake_mode.MASK_SCALE_MAX * 100),
                 "up_min": int(remake_mode.MASK_UP_MIN * 100), "up_max": int(remake_mode.MASK_UP_MAX * 100),
                 "size": remake_mode.MASK_SIZE_DEFAULT_PCT, "up": remake_mode.MASK_UP_DEFAULT_PCT},
    }


def white_status() -> str:
    """Empty when 白模（深度）can run here, else what is missing (nothing is downloaded)."""
    import importlib.util

    try:
        remake_mode.depth_weights("large")
    except Exception as error:  # noqa: BLE001 - shown in the panel
        return str(error)
    model = Path(folder_paths.models_dir) / "mediapipe" / "selfie_multiclass_256x256.tflite"
    if not model.is_file():
        return f"白模还要 MediaPipe 头发分割模型：{model}"
    if importlib.util.find_spec("mediapipe") is None:
        return "白模要 Python 包 mediapipe（pip install mediapipe）"
    return ""


def face_render(form: dict, motion: dict | None = None):
    """(level or None, mask (scale, up), face_mode) for video 1: off, or 白模.

    Blur is gone: a form or md from before (模糊, @face_blur N, @face_mode blur) becomes 白模.
    The level is only the base under a 白模 strength below 6.  The md block's @face_* win.
    """
    motion = motion or {}
    face = form.get("face") or {}
    level = str(form.get("face_blur") or remake_mode.FACE_BLUR_OFF)
    mode = str(face.get("mode") or "")
    if mode not in ("off", "white"):            # blur, or a form from before 原片的脸
        mode = "off" if mode != "blur" and level in ("", remake_mode.FACE_BLUR_OFF) else "white"
    auto = remake_mode.parse_face_blur(remake_mode.FACE_BLUR_AUTO)
    blur = None
    if mode == "white":
        blur = auto if level in ("", remake_mode.FACE_BLUR_OFF) else remake_mode.parse_face_blur(level)
    depth = int(_num(face.get("depth"), 1, 6, 6))
    render = remake_mode.FACE_MODE_WHITE if depth >= 6 else f"{remake_mode.FACE_MODE_WHITE}:{depth}"
    mask_text = f"{int(_num(face.get('mask'), 60, 300, remake_mode.MASK_SIZE_DEFAULT_PCT))},{int(_num(face.get('up'), -50, 50, remake_mode.MASK_UP_DEFAULT_PCT))}"
    written_blur = str(motion.get("face_blur") or "").strip()
    written = str(motion.get("face_mode") or "").strip()
    if written_blur:                            # an old md: @face_blur N = 白模 on, off = off
        blur = remake_mode.parse_face_blur(written_blur)
    if written == "off":
        blur = None
    elif written:
        blur = blur or auto
        if written != remake_mode.FACE_MODE_WHITE and remake_mode.white_model_level(written) > 0:
            render = written                    # a level written in the md; plain white keeps the panel's 强度
    if str(motion.get("face_mask") or "").strip():
        mask_text = str(motion["face_mask"])
    if face.get("region") == "face" and remake_mode.white_region(render) != "face":
        render += ":face"                       # 只遮脸: face skin only, the hair stays
    return blur, remake_mode.parse_face_mask(mask_text), render


# ---------------------------------------------------------------- media from the Media node

class Assets:
    """Media saved for tela, by kind and card number (image 1-9, video 1-3, audio 1-3)."""

    def __init__(self):
        self.images: dict[int, str] = {}
        self.videos: dict[int, dict] = {}     # {"path", "frames" (tensor), "audio", "has_audio", "width", "height"}
        self.audios: dict[int, str] = {}
        self.image_sizes: dict[int, tuple[int, int]] = {}


def media_kwargs(studio_media, h3_media) -> dict:
    """The Media node's cards (sent by the panel as JSON) as Setup's media_* fields, linked sockets on top."""
    kwargs = {}
    try:
        records = json.loads(studio_media) if isinstance(studio_media, str) and studio_media.strip() else (studio_media or [])
    except ValueError:
        records = []
    for record in records if isinstance(records, list) else []:
        try:
            slot = int(record.get("slot"))
        except (TypeError, ValueError, AttributeError):
            continue
        if not 1 <= slot <= easy.MAX_MEDIA or not record.get("path"):
            continue
        kwargs[f"media_{slot}"] = str(record["path"])
        kwargs[f"media_type_{slot}"] = str(record.get("media_type") or "")
        kwargs[f"media_trim_{slot}"] = str(record.get("trim") or "")
        if record.get("opts"):
            kwargs[f"media_opts_{slot}"] = record["opts"] if isinstance(record["opts"], str) else json.dumps(record["opts"])
    return _bridge_media(kwargs, h3_media)


def card_of(slot: int) -> tuple[str, int]:
    if slot <= easy.MAX_IMAGES:
        return "image", slot
    if slot <= easy.MAX_IMAGES + easy.MAX_VIDEOS:
        return "video", slot - easy.MAX_IMAGES
    return "audio", slot - easy.MAX_IMAGES - easy.MAX_VIDEOS


def video_seconds(kwargs: dict, slot: int) -> float | None:
    """How long video card ``slot`` runs (its trim / 媒体设置 window), without decoding it."""
    value = kwargs.get(f"media_{slot}")
    if value is None:
        return None
    if isinstance(value, str):
        trim = str(kwargs.get(f"media_trim_{slot}") or "")
        options = media_options.parse_video_options(kwargs.get(f"media_opts_{slot}"))
        try:
            _origin, length, _info = media_options.timeline(easy._embedded_media_path(value), options,
                                                            easy._audio_trim_range(trim) if trim.strip() else None)
            return float(length)
        except Exception as error:  # noqa: BLE001 - shown to the user
            raise StudioError(f"读不了视频 {value}：{error}") from error
    frames, _audio, fps = easy._video_parts(value)
    return float(frames.shape[0]) / float(fps or FPS)


# ---------------------------------------------------------------- edges for ControlNet

def edge_frames(frames: torch.Tensor) -> torch.Tensor:
    """White lines on black (a Sobel edge map, close to ffmpeg's edgedetect) for ControlNet."""
    out = []
    kx = torch.tensor([[-1.0, 0, 1], [-2, 0, 2], [-1, 0, 1]]).view(1, 1, 3, 3)
    ky = kx.transpose(2, 3)
    for start in range(0, int(frames.shape[0]), 16):
        chunk = frames[start:start + 16, ..., :3].float()
        gray = (chunk[..., 0] * 0.299 + chunk[..., 1] * 0.587 + chunk[..., 2] * 0.114).unsqueeze(1)
        gx = torch.nn.functional.conv2d(gray, kx, padding=1)
        gy = torch.nn.functional.conv2d(gray, ky, padding=1)
        magnitude = torch.sqrt(gx * gx + gy * gy)
        edges = ((magnitude - 0.08) / (0.22 - 0.08)).clamp(0, 1)
        out.append(edges.squeeze(1).unsqueeze(-1).repeat(1, 1, 1, 3))
    return torch.cat(out)


# ---------------------------------------------------------------- building the request

def server_profile(form: dict, config: dict, loras: list[tuple[str, float]]) -> tuple[list[str], dict, tuple]:
    """(``tela serve`` flags, environment, restart profile) for Studio.

    ``config`` is the Tela 模型 node's settings (checkpoint, text encoder, VAE encode, Spark, VRAM budget);
    ``loras`` are the preset's LoRAs followed by the ones on the Tela 模型 node."""
    path = tn._full("diffusion_models", config["checkpoint"])
    q4 = bool(re.search(r"int4|w4a8|w4a4|nvfp4", Path(path).name, re.I))
    args = ["--checkpoint", tela_client.tela_path(path), "--lora", "none"]
    for name, strength in loras:
        args += ["--lora", f"{tela_client.tela_path(tn._full('loras', name))}:{strength:g}" + (":branch" if q4 else "")]
    args += tn.text_encoder_args(config.get("text_encoder"))
    args += tn.vae_path_args(str((form.get("engine") or {}).get("vae_dec") or ""))
    encode = str(config.get("vae_encode") or tn.AUTO)
    if encode == tn.AUTO:
        vaes = {name.replace("\\", "/").rsplit("/", 1)[-1] for name in tn._files("vae")}
        if "minimax_h3_video_vae_fp16.safetensors" in vaes and "minimax_h3_video_vae_int8_convrot.safetensors" not in vaes:
            encode = "fp16"
    if encode in ("int8", "fp16"):
        args += ["--quant", f"vae-video-enc={encode}"]
    decode = str((form.get("engine") or {}).get("vae_dec") or "")
    if decode in ("int8", "int4"):
        args += ["--quant", f"vae-video-dec={decode}"]
    args += ["--spark", "off" if config.get("spark") == tn.SPARK_OFF else "on", "--preview", tn.preview_flag(), "--crf", str(OUTPUT_CRF)]
    machine, env = tela_settings.serve_args(vram_budget=config.get("vram_budget", ""))
    args += machine
    view = view_dir()
    try:
        view.mkdir(parents=True, exist_ok=True)
        env["TELA_MODELS"] = tela_client.tela_path(view)
    except OSError as error:
        LOGGER.warning("Easy H3 Tela Studio：建不了模型链接文件夹 %s（%s），子文件夹里的超分 / ControlNet 等可能找不到", view, error)
    env["COMFYUI_MODELS"] = tela_client.tela_path(models_root())
    return args, env, ("studio", *args, *sorted(env.items()))


def build_request(form: dict, assets: Assets, frames: int, seed: int, aspect: float | None, catalog_loras=None) -> dict:
    """The /v1/videos body plus what the node needs around it.

    Returns {"spec", "loras" (preset LoRAs to load), "checkpoint", "notes", "edges", "inpaint_canvas"}.
    The asset paths are the files already saved for tela.
    """
    mode = form["mode"]
    spec_mode = MODES[mode]
    preset = preset_of(form)
    notes: list[str] = []
    prompt = str(form.get("prompt") or "").strip()
    if not prompt:
        raise StudioError("先写提示词。")
    ref = mode in ("multi", "replace")
    inpaint = form["inpaint"] if ref and form["inpaint"].get("on") else None
    cn = form["cn"] if form["cn"].get("on") else None
    remake = preset["id"] == "remake"
    used_cards: set[tuple[str, int]] = set()   # cards used as mask / control: not sent as references
    if inpaint:
        kind, _, number = str(inpaint.get("mask") or "").partition(":")
        if kind not in ("image", "video") or not number.isdigit():
            raise StudioError("局部重绘：在「遮罩」里选一张图片或一段视频（白色 = 要重画的地方）。")
        used_cards.add((kind, int(number)))
    if cn and cn.get("src") not in ("edges", "", None):
        kind, _, number = str(cn["src"]).partition(":")
        if kind in ("image", "video") and number.isdigit():
            used_cards.add((kind, int(number)))
    pictures = sorted(n for n in assets.images if ("image", n) not in used_cards)
    videos = sorted(n for n in assets.videos if ("video", n) not in used_cards)
    audios = sorted(assets.audios)
    guide = 1 if 1 in videos else None

    request: dict = {}
    maps = {"Picture": {}, "Video": {}, "Audio": {}}
    video_count = 0
    if mode in FRAME_MODES:
        first, last = int(form.get("first") or 0), int(form.get("last") or 0)
        for key, number in (("first_frame", first), ("last_frame", last)):
            if number:
                if number not in assets.images:
                    raise StudioError(f"首尾帧：选的图片 {number} 在 Media 里是空的。")
                request[key] = tela_client.tela_path(assets.images[number])
    else:
        if spec_mode["need_video"] and not guide:
            raise StudioError("人物替换要在 Media 的视频 1 放要换人的原视频。")
        if not pictures and not videos and not form.get("refmods"):
            raise StudioError("至少放一张人物图或一段参考视频（Media 节点）。")
        if remake and (not guide or not (pictures or any(x.get("name") for x in form.get("refmods") or []))):
            raise StudioError("Viggle Remake 要视频 1，再加至少一张人物图（或一个 RefMod）。")
        refs = []
        size_suffix = ":max" if form.get("ref_size") == "max" else ""
        for position, number in enumerate(pictures, start=1):
            maps["Picture"][number] = position
            refs.append(tela_client.tela_path(assets.images[number]) + size_suffix)
        video_refs = []
        for number in videos:
            if inpaint and number == 1:
                continue                                   # the canvas, not a reference
            maps["Video"][number] = len(video_refs) + 1
            video_refs.append(tela_client.tela_path(assets.videos[number]["path"]))
        for position, number in enumerate(audios, start=1):
            maps["Audio"][number] = position
        audio_refs = [tela_client.tela_path(assets.audios[n]) for n in audios]
        video_count = len(video_refs)
        if remake:
            refs = video_refs[:1] + refs                    # Remake: the video is the canvas, pictures are the cast sheet
            audio_refs = []
        else:
            refs = refs + video_refs + audio_refs
        if refs:
            request["refs"] = refs
    prompt = renumber_tags(prompt, maps)

    request["frames"] = int(frames)
    size = video_size(form, aspect)
    if size:
        request["size"] = size
    audio = str(form.get("audio") or spec_mode["audio"][0][0])
    if audio not in [item[0] for item in spec_mode["audio"]]:
        audio = spec_mode["audio"][0][0]
    if ref and audio == "forced":
        if len(audios) > 1:
            audio = "generate"
            notes.append("放了多段音频时 tela 不接受「原片声音」，改成生成声音")
        elif guide and len(videos) > 1 and not audios:
            audio = "generate"
            notes.append("多段参考视频时 tela 不知道该照搬哪一段的声音，改成生成声音")
        elif not guide and not audios:
            audio = "generate"
            notes.append("没有视频 1（也没有音频）就没有原声可用，改成生成声音")
        elif guide and not audios and not assets.videos[1].get("has_audio"):
            audio = "generate"
            notes.append("视频 1 没有声音，改成生成声音")
    request["audio"] = audio
    request["seed"] = int(seed) & MAX_SEED

    # sampling
    options: list[str] = []
    sampler = str(form.get("sampler") or preset.get("sampler") or "")
    if sampler:
        request["sampler"] = sampler
    cfg = form.get("cfg")
    cfg = preset.get("cfg") if cfg in ("", None) else cfg
    if cfg not in ("", None):
        request["cfg"] = float(cfg)
    window = form["window"]
    windowed = bool(window.get("on")) and frames > int(_num(window.get("frames"), 22, MAX_FRAMES, 141))
    if windowed:
        request["window_frames"] = int(_num(window.get("frames"), 22, MAX_FRAMES, 141))
        request["window_overlap"] = int(_num(window.get("overlap"), 0, MAX_FRAMES, 39))
        blend = window_blend(form, sampler)
        if blend:
            request["window_blend"] = blend
    if sampler == "piflow":
        if form.get("steps") not in ("", None):
            request["steps"] = int(_num(form["steps"], 1, 200, 6))
    elif preset.get("steps") and not preset.get("knots"):
        request["steps"] = int(_num(form.get("steps"), 1, 200, preset["steps"])) if form.get("steps") not in ("", None) else preset["steps"]
    else:
        knots = step_knots(form, preset)
        if knots:
            options.append("knots=" + knots)
    if preset.get("shift") or form.get("shift_v") not in ("", None) or form.get("shift_a") not in ("", None):
        default_v, _, default_a = (preset.get("shift") or "12/3").partition("/")
        video_shift = _num(form.get("shift_v"), 0.01, 100, 0) or float(default_v)
        audio_shift = _num(form.get("shift_a"), 0.01, 100, 0) or float(default_a)
        options.append(f"shift={video_shift:g}/{audio_shift:g}")
    options += list(preset.get("opts") or [])
    neg = str(form.get("neg") or "").strip()

    # prompt fill (人物替换 / 多图参考)
    prompt_sent = prompt
    if ref and form.get("auto_fill") and not remake:
        looks = {}
        for card, look in (form.get("looks") or {}).items():
            position = maps["Picture"].get(int(card)) if str(card).isdigit() else None
            if position and isinstance(look, dict):
                looks[str(position)] = look
        lang = "en" if form.get("fill_lang") == "en" else "zh"
        parts = split_beats(prompt) if re.search(r"\s\|\|\s", prompt) else [prompt]
        filled = [expand_prompt(part, len(pictures), video_count, audio, lang, looks) for part in parts]
        full = BEAT_SEP.join(filled) if all(filled) else ""
        if full:
            prompt_sent = full
            notes.append("提示词按通用规则补齐成六段式")
            replace_fill = full.startswith("subject_definitions:\n" + REPLACE_MARK) or \
                full.startswith("subject_definitions:\n<Subject 1>: The person shown in")
            if replace_fill:
                if "cfg" not in request:
                    request["cfg"] = REPLACE_CFG
                if float(request.get("cfg") or 1) > 1.0 and not neg:
                    neg = REPLACE_NEG_ZH if full.startswith("subject_definitions:\n" + REPLACE_MARK) else REPLACE_NEG
    if neg:
        request["prompt_neg"] = neg
    if windowed:
        if float(request.get("cfg") or 1) > 1.0:
            notes.append(f"开了长视频分窗口：tela 分窗口不支持 CFG 大于 1，CFG {request['cfg']:g} 改成 1")
        request["cfg"] = 1.0
        request.pop("prompt_neg", None)
    request["prompt"] = prompt_sent

    # inpaint
    canvas = None
    if inpaint:
        if not guide:
            raise StudioError("局部重绘要在 Media 的视频 1 放底片（要改的那段视频）。")
        kind, _, number = str(inpaint["mask"]).partition(":")
        mask = assets.images.get(int(number)) if kind == "image" else (assets.videos.get(int(number)) or {}).get("path")
        if not mask:
            raise StudioError(f"局部重绘：遮罩选的{'图片' if kind == 'image' else '视频'} {number} 在 Media 里是空的。")
        canvas = assets.videos[1]["path"]
        suffix = ":invert" if inpaint.get("invert") else ""
        grow, feather = int(_num(inpaint.get("grow"), 0, 256, 0)), int(_num(inpaint.get("feather"), 0, 256, 0))
        suffix += (f":grow={grow}" if grow else "") + (f":feather={feather}" if feather else "")
        options += [f"canvas={tela_client.tela_path(canvas)}", f"mask={tela_client.tela_path(mask)}{suffix}"]
        denoise = _num(inpaint.get("denoise"), 0.05, 1.0, 1.0)
        if denoise < 0.999:
            options.append(f"denoise={denoise:g}")
        if inpaint.get("facefix"):
            options.append("facefix=on")
        if request.get("audio") == "forced":
            request["audio"] = tela_client.tela_path(canvas) if assets.videos[1].get("has_audio") else "generate"

    # ControlNet
    edges = False
    if cn:
        if inpaint:
            raise StudioError("ControlNet 不能和局部重绘一起用（tela 不支持），关掉其中一个。")
        if windowed:
            raise StudioError("ControlNet 不能和长视频分窗口一起用（tela 不支持），关掉分窗口或把时长缩到一个窗口以内。")
        if not cn.get("file"):
            raise StudioError("ControlNet：models/model_patches 里没有选 H3 的 ControlNet 模型。")
        strength, start, end = _num(cn.get("strength"), 0, 3, 1), _num(cn.get("start"), 0, 1, 0), _num(cn.get("end"), 0, 1, 1)
        if end <= start:
            raise StudioError("ControlNet：结束要比开始晚。")
        src = str(cn.get("src") or "edges")
        if src == "edges":
            if not guide:
                raise StudioError("ControlNet 选了「视频 1 的边缘」，先在 Media 的视频 1 放一段视频。")
            edges = True
            media = "{edges}"
        else:
            kind, _, number = src.partition(":")
            media = assets.images.get(int(number)) if kind == "image" else (assets.videos.get(int(number)) or {}).get("path")
            if not media:
                raise StudioError(f"ControlNet：控制素材选的{'图片' if kind == 'image' else '视频'} {number} 在 Media 里是空的。")
            media = tela_client.tela_path(media)
        options += [f"controlnet={extra_path(cn['file'])}:{strength:g}:{start:g}:{end:g}", f"control={media}"]

    # second pass / upscale
    up = form["up"]
    if up.get("mode") == "latent":
        if remake:
            raise StudioError("Viggle Remake 不能和 latent 二采一起用（tela 不支持），把二采关掉。")
        if not up.get("file"):
            raise StudioError("latent 二采：models/latent_upscale_models 里没有选 H3 的放大模型。")
        spec = extra_path(up["file"]) + f":x{_num(up.get('scale'), 1.0, 4.0, 1.5):g}"
        how = up.get("how") or "split"
        if how == "split":
            first_steps = int(_num(up.get("s1"), 1, 200, 0)) or preset_steps(form, preset)
            second_steps = int(_num(up.get("s2"), 1, 200, 1))
            spec += f":{first_steps}+{second_steps}"
            options = [o for o in options if not o.startswith("knots=")]
            request["steps"] = first_steps + second_steps
        elif how == "refine":
            spec += f":denoise={_num(up.get('denoise'), 0.05, 1.0, 0.55):g}"
        options.append("latent-upscaler=" + spec)
    elif up.get("mode") == "pixel":
        name = str(up.get("pixel") or "relayvsr-x2")
        key = "relayvsr" if name == "relayvsr-x2" else name
        found = upscaler_files().get(key)
        if not found or not found["dit"]:
            raise StudioError(f"模型目录里没找到 {UPSCALERS.get(name, name)} 的模型。")
        if not found["vae"]:
            raise StudioError(f"模型目录的 vae 里没找到 {UPSCALERS.get(name, name)} 要的 VAE。")
        spec = f"{found['dit']}:x{4 if key == 'relayvsr-x4' else 2}:vae={found['vae']}" if key.startswith("relayvsr") \
            else f"{found['dit']}:vae={found['vae']}"
        if key.startswith("relayvsr"):
            if str(up.get("detail") or "").strip():
                spec += f":detail={_num(up['detail'], 0, 1, 0.5):g}"
            if str(up.get("interval") or "").strip():
                spec += f":interval={int(_num(up['interval'], 1, 120, 15))}"
        else:
            if up.get("cfix") in ("wavelet", "adain", "off"):
                spec += f":color-fix={up['cfix']}"
            if int(_num(up.get("tile"), 0, 2048, 0)) > 0:
                spec += f":tile={int(_num(up['tile'], 256, 2048, 512))}"
        options.append("upscaler=" + spec)

    # RefMod / dial
    for item in form.get("refmods") or []:
        if not item.get("file"):
            continue
        options.append(f"refmod={extra_path(item['file'])}:{_num(item.get('strength'), 0, 1, 1):g}:{int(_num(item.get('copies'), 1, 10, 1))}")
    for item in form.get("dials") or []:
        if not item.get("file"):
            continue
        options.append(f"dial={extra_path(item['file'])}:{_num(item.get('strength'), -5, 5, 1):g}" + (":hold" if item.get("hold") else ""))

    if options:
        request["options"] = options
    request["crf"] = OUTPUT_CRF

    preset_loras = []
    # the accel LoRA already on the Tela 模型 node's lora_stack is used as it is
    own = preset.get("accel") and preset["accel"] in (form.get("_accels") or [form.get("_accel")])
    for wanted in ([] if own else preset.get("loras") or []):
        found = (catalog_loras or {}).get(wanted) if catalog_loras is not None else lora_name(wanted)
        if not found:
            raise StudioError(f"「{preset['name']}」要用的 LoRA 不在 models/loras 里：{wanted.rsplit('/', 1)[-1]}。"
                              "放进去，或换一个采样预设（如 tela 默认）。")
        preset_loras.append((found, 1.0))
    return {"spec": request, "loras": preset_loras, "notes": notes, "edges": edges,
            "inpaint_canvas": canvas, "preset": preset}


def tela_config(h3_bundle) -> dict:
    """The Tela 模型 node's settings carried by its h3_bundle."""
    config = getattr(h3_bundle, "tela", None)
    if not isinstance(config, dict) or not config.get("checkpoint"):
        raise StudioError("h3_bundle 要接「Tela 模型」节点（FeiHou Easy H3 Tela 模型），普通 Loader 的模型 tela 用不了。")
    return config


def model_kind(config: dict) -> tuple[bool, str]:
    """(Viggle Remake?, accel LoRA "pika" / "turbo" / "") from the Tela 模型 node's checkpoint and lora_stack."""
    name = Path(str(config.get("checkpoint") or "")).name.lower()
    loras = [Path(str(n)).name.lower() for n, _s in config.get("loras") or ()]
    remake = "remake" in name or any("remake" in lora for lora in loras)
    accel = "pika" if any("pika" in lora for lora in loras) else "turbo" if any("turbo" in lora for lora in loras) else ""
    return remake, accel


def apply_model(form: dict, config: dict, shot: dict | None = None) -> dict:
    """The model picks Remake and the accel LoRA: nothing on the panel does."""
    remake, accel = model_kind(config)
    loras = [Path(str(n)).name.lower() for n, _s in config.get("loras") or ()]
    accels = [kind for kind in ("pika", "turbo") if any(kind in lora for lora in loras)]
    swap = bool(shot and str(shot["motion"].get("mode") or "") == "swap")
    if swap and not remake:
        raise StudioError(f"分镜 {shot['index']} 写了 @mode swap（Viggle Remake 换人）：在「Tela 模型」节点选 viggle_remake_swap_pruned "
                          "主模型，或在它的 lora_stack 挂 viggle_remake 的 LoRA。")
    if remake and form["mode"] not in FRAME_MODES:
        if form.get("preset") != "remake":
            LOGGER.info("Easy H3 Tela Studio：「Tela 模型」选了 viggle_remake，按 Viggle Remake 跑（6 步，CFG 1）")
        form["preset"] = "remake"
    elif form.get("preset") == "remake" and form["mode"] not in FRAME_MODES:
        raise StudioError("采样预设选了「Remake 6 步」：要在「Tela 模型」节点选 viggle_remake 主模型"
                          "（或在 lora_stack 挂 viggle_remake 的 LoRA），不然换一个采样预设。")
    elif form.get("preset") == "remake":
        form["preset"] = ""
    if form["mode"] not in FRAME_MODES and form.get("preset", "turbo8") in ("turbo8", "") and accels == ["pika"]:
        # turbo on top of the pika LoRA the model node already has would stack two accel LoRAs
        LOGGER.info("Easy H3 Tela Studio：「Tela 模型」lora_stack 挂的是 pika flex，按「Pika Flex 6 步」跑")
        form["preset"] = "pika6"
    form["_accel"] = accel
    form["_accels"] = accels
    return form


def check_model(form: dict, preset: dict, config: dict) -> list[str]:
    """Notes for a model that is not the usual pick."""
    name = Path(str(config["checkpoint"])).name.lower()
    notes = []
    rec = MODES[form["mode"]]["rec"]
    if rec and not re.search(rec, name, re.I) and "remake" not in name:
        notes.append(f"{MODES[form['mode']]['name']}一般用 *{rec}* 主模型，现在是 {Path(str(config['checkpoint'])).name}")
    return notes


def _fit_height(frames: torch.Tensor, height: int) -> torch.Tensor:
    """[F, H, W, C] frames scaled to ``height`` (width by aspect, even)."""
    if int(frames.shape[1]) == height:
        return frames
    width = max(2, int(round(frames.shape[2] * height / frames.shape[1] / 2)) * 2)
    out = torch.nn.functional.interpolate(frames.permute(0, 3, 1, 2), size=(height, width), mode="bilinear", align_corners=False)
    return out.permute(0, 2, 3, 1).clamp(0, 1)


def _encode(frames: torch.Tensor, audio, path: Path, crf: int) -> None:
    from fractions import Fraction

    from comfy_api.latest import InputImpl, Types

    video = InputImpl.VideoFromComponents(Types.VideoComponents(
        images=frames.float().clamp(0, 1).cpu(), audio=audio, frame_rate=Fraction(FPS, 1)))
    try:
        video.save_to(str(path), format=Types.VideoContainer.MP4, codec=Types.VideoCodec.H264, crf=crf)
    except TypeError:                       # older ComfyUI: no crf argument
        video.save_to(str(path), format=Types.VideoContainer.MP4, codec=Types.VideoCodec.H264)


_DATE_TOKEN = re.compile(r"%date:([^%]*)%", re.I)
_DATE_PART = re.compile(r"yyyy|yy|MM|M|dd|d|hh|h|mm|m|ss|s")


def expand_prefix(prefix: str, now: float | None = None) -> str:
    """The file name prefix with ComfyUI's date placeholders filled in, as the Save nodes' widgets get them
    in the browser: %date:yyyy-MM-dd%, %date:hhmmss% … (%year% %month% %day% %hour% %minute% %second% are left
    to ComfyUI).  Characters Windows refuses in a folder name become "-"."""
    t = time.localtime(time.time() if now is None else now)
    values = {"yyyy": f"{t.tm_year:04}", "yy": f"{t.tm_year % 100:02}", "MM": f"{t.tm_mon:02}", "M": str(t.tm_mon),
              "dd": f"{t.tm_mday:02}", "d": str(t.tm_mday), "hh": f"{t.tm_hour:02}", "h": str(t.tm_hour),
              "mm": f"{t.tm_min:02}", "m": str(t.tm_min), "ss": f"{t.tm_sec:02}", "s": str(t.tm_sec)}
    text = _DATE_TOKEN.sub(lambda m: _DATE_PART.sub(lambda p: values[p.group(0)], m.group(1) or "yyyy-MM-dd"),
                           str(prefix or ""))
    text = re.sub(r"%date%", values["yyyy"] + "-" + values["MM"] + "-" + values["dd"], text, flags=re.I)
    return re.sub(r'[:*?"<>|]', "-", text)


PREVIEW_KEEP = 120           # newest preview files kept (result / 原视频 / 白模原片 of the last runs)


def preview_dir() -> Path:
    """Where the panel's previews live: the user folder, which ComfyUI does not empty when it starts (temp it does)."""
    return Path(folder_paths.get_user_directory()) / "feihou_tela_studio_previews"


def preview_file(suffix: str = "") -> tuple[Path, dict]:
    """A new preview mp4 and its record for the panel (served by /feihou_easy_h3/tela/studio/preview)."""
    folder = preview_dir()
    folder.mkdir(parents=True, exist_ok=True)
    old = sorted((f for f in folder.glob("*.mp4") if not f.name.startswith(LIVE_PREFIX)), key=lambda f: f.stat().st_mtime)
    for stale in old[: max(0, len(old) - PREVIEW_KEEP + 1)]:
        try:
            stale.unlink()
        except OSError:
            pass
    filename = f"{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}{suffix}.mp4"
    return folder / filename, {"filename": filename, "subfolder": "", "type": "studio"}


LIVE_PREFIX = "live_"


def clear_live() -> None:
    """Remove the sampling previews of the last run."""
    for stale in preview_dir().glob(LIVE_PREFIX + "*.mp4"):
        try:
            stale.unlink()
        except OSError:
            pass


def live_preview(data: bytes, step: str, steps: str, kind: str) -> None:
    """tela's newest sampling step (a short silent mp4): saved next to the panel previews, then pushed to the panel."""
    folder = preview_dir()
    folder.mkdir(parents=True, exist_ok=True)
    clear_live()
    name = f"{LIVE_PREFIX}{uuid.uuid4().hex[:10]}.mp4"
    (folder / name).write_bytes(data)
    push("feihou_tela_studio_preview", file={"filename": name, "subfolder": "", "type": "studio"},
         step=int(step or 0), steps=int(steps or 0) if str(steps).isdigit() else 0, kind=kind)


def _target(prefix: str, save: bool, frames: torch.Tensor, suffix: str = "") -> tuple[Path, dict]:
    """A new numbered file under output (save) or the preview folder, and its record."""
    if not save:
        return preview_file(suffix)
    root = folder_paths.get_output_directory()
    kind = "output"
    prefix = expand_prefix((prefix or "EasyH3_TelaStudio/video").strip()).replace("\\", "/").strip("/") or "EasyH3_TelaStudio/video"
    folder, name, counter, subfolder, _ = folder_paths.get_save_image_path(
        prefix + suffix, root, int(frames.shape[2]), int(frames.shape[1]))
    os.makedirs(folder, exist_ok=True)
    filename = f"{name}_{counter:05}_.mp4"
    return Path(folder) / filename, {"filename": filename, "subfolder": subfolder, "type": kind}


def _encode_preview(frames: torch.Tensor, path: Path) -> None:
    """A panel preview (原视频 / 白模): H.264 veryfast at the clip's own size, a frame at a time.

    Previews are only looked at on the panel; the slow full-quality encode took minutes on a long film."""
    import av

    count, height, width = int(frames.shape[0]), int(frames.shape[1]) // 2 * 2, int(frames.shape[2]) // 2 * 2
    with av.open(str(path), mode="w") as container:
        stream = container.add_stream("libx264", rate=FPS)
        stream.width, stream.height, stream.pix_fmt = width, height, "yuv420p"
        stream.options = {"crf": "23", "preset": "veryfast"}
        for i in range(count):
            pixels = frames[i, :height, :width, :3].float().clamp(0, 1).mul(255).round().to(torch.uint8).cpu().numpy()
            for packet in stream.encode(av.VideoFrame.from_ndarray(pixels, format="rgb24")):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)


def save_outputs(form: dict, images: torch.Tensor, audio, source: torch.Tensor | None,
                 white: torch.Tensor | None = None, white_file: dict | None = None) -> dict:
    """Write the result (output when 自动保存, else temp) and, for 对比, the source clip and the 白模 video 1 tela
    was given (previews in the user folder); returns the panel record.  ``white_file``: the 白模 preview the run
    already wrote (shown while tela rendered), used as it is instead of encoding the 白模 again."""
    out = form.get("output") or {}
    save = bool(out.get("save", True))
    crf = int(_num(out.get("crf"), 0, 51, 19))
    record = {}
    path, record["video"] = _target(out.get("prefix"), save, images)
    _encode(images, audio, path, crf)
    if source is not None and source.shape[0]:
        clip = source[: images.shape[0]]
        spath, record["source"] = _target("", False, clip, "_src")
        _encode_preview(clip, spath)
        if white_file:
            record["white"] = dict(white_file)
        elif white is not None and white.shape[0]:
            wpath, record["white"] = _target("", False, white, "_white")
            _encode_preview(white[: images.shape[0]], wpath)
        if save and out.get("compare"):
            clip = _fit_height(clip, int(images.shape[1]))
            count = min(int(clip.shape[0]), int(images.shape[0]))
            pair = torch.cat([clip[:count], images[:count]], dim=2)
            cpath, record["compare"] = _target(out.get("prefix"), True, pair, "_compare")
            _encode(pair, audio, cpath, crf)
    return record


# ---------------------------------------------------------------- 分镜 md / 制作包 shots

def shot_info(production_shot) -> dict | None:
    """What Studio takes from a 分镜提示词 / 制作包分镜加载器 shot; None when nothing is connected."""
    if production_shot is None:
        return None
    if not isinstance(production_shot, dict) or production_shot.get("schema") != 1:
        raise StudioError("production_shot 要接「分镜提示词」或「制作包分镜加载器」。")
    motion = production_shot.get("motion") if isinstance(production_shot.get("motion"), dict) else {}
    md = bool(production_shot.get("keep_media")) and bool(motion)
    index = max(1, int(production_shot.get("index") or 1))
    total = max(index, int(production_shot.get("total") or 1))
    if md:
        key = str(motion.get("series") or "") or f"md_{str(motion.get('fingerprint') or '')[:12]}"
        last = bool(motion.get("is_last")) if "is_last" in motion else index >= total
        follows = bool(motion.get("continue") or motion.get("relay"))
    else:
        key = str(production_shot.get("pack_key") or production_shot.get("id") or "pack")
        last = index >= total
        follows = index > 1 and str(production_shot.get("transition") or "") == "continue"
    passthrough = bool(production_shot.get("passthrough") or motion.get("passthrough"))
    prompt = timed_prompt.strip_time_tags(str(production_shot.get("prompt") or "")).strip()
    if not prompt and not passthrough:
        raise StudioError(f"分镜 {index} 没有提示词。")
    start = int(motion.get("start_frame") or 0)
    return {"raw": production_shot, "md": md, "motion": motion, "index": index, "total": total,
            "key": re.sub(r"[^0-9A-Za-z_\-]", "_", key)[:64] or "film", "is_last": last, "continue": follows,
            "prompt": prompt, "source": "md" if md else "制作包", "passthrough": passthrough and md,
            # @transition crossfade: frames rendered before the block start and blended over the previous
            # block's held-back tail; crossfade_next: frames this block holds back for the next one.
            "beats": list(production_shot.get("beats") or []) if md else [],
            "whole": list(motion.get("whole") or []) if md else [],
            "lead": 0 if follows or not md else max(0, min(int(motion.get("crossfade") or 0), start)),
            "hold_next": int(motion.get("crossfade_next") or 0) if md else 0}


def panel_md_shot(md: dict, prompt, unique_id):
    """The block to run of the md loaded on the panel: the 分镜提示词 node's own picking (顺序生成 / 手动设置,
    镜号, resume state), so the queue hook runs the next block and the film joins at the end."""
    from . import shot_prompts

    try:
        out = shot_prompts.FeiHouEasyH3ShotPrompts.load(
            prompt_text=str(md.get("text") or ""), md_path=str(md.get("path") or ""),
            start=str(md.get("start") or shot_prompts.START_SEQUENCE), shot_numbers=str(md.get("numbers") or "1"),
            prompt=prompt if isinstance(prompt, dict) else {"_": {"class_type": "FeiHouEasyH3TelaStudio"}},
            unique_id=unique_id)
    except ValueError as error:
        raise StudioError(f"分镜 md：{error}") from error
    info = out["ui"]["feihou_shot"][0]
    payload = out["result"][0]
    index = int(payload.get("index") or info.get("index") or 1)
    edit = str((md.get("edits") or {}).get(str(index)) or "").strip()
    if edit:
        LOGGER.info("Easy H3 Tela Studio：分镜 %d 用面板上改过的提示词", index)
        payload = {**payload, "prompt": edit}
        if payload["motion"].get("needs_video") or shot_prompts.VIDEO_TAG.search(edit):
            shot = shot_prompts.parse_shot_prompts(str(md.get("text") or ""))[index - 1]
            payload["motion"] = {**payload["motion"], "needs_video": shot.needs_video(edit)}
    ui = {key: info.get(key) for key in ("index", "total", "next", "is_last", "range")}
    ui["fp"] = str((payload.get("motion") or {}).get("fingerprint") or shot_prompts.fingerprint(str(md.get("text") or "")))
    ui["edited"] = bool(edit)
    return payload, ui


MD_WHOLE, MD_BLOCKS = "whole", "blocks"


def panel_md_whole(md: dict):
    """整片一次生成: the picked blocks, from the first to the last, as one tela render with context windows;
    every window takes the prompt of the block it covers (tela's per-window prompts), so nothing is chained
    from a block's last frame and nothing is joined."""
    from . import shot_prompts

    text = str(md.get("text") or "")
    try:
        shots = shot_prompts.parse_shot_prompts(text)
    except ValueError as error:
        raise StudioError(f"分镜 md：{error}") from error
    total = len(shots)
    fp = shot_prompts.fingerprint(text)
    picks = []
    if shot_prompts.start_mode(md.get("start")) == shot_prompts.START_MANUAL:
        try:
            picks = shot_prompts.parse_picks(str(md.get("numbers") or ""), total)
        except ValueError:
            picks = []
    else:
        found = re.search(r"\d+", str(md.get("numbers") or ""))
        first_pick = max(1, min(total, int(found.group(0)) if found else 1))
        picks = list(range(first_pick, total + 1))       # 顺序生成 from block k: k to the end
    picks = picks or list(range(1, total + 1))
    span = shots[min(picks) - 1:max(picks)]
    stray = [s.index for s in span if s.passthrough]
    if stray:
        raise StudioError(f"分镜 {'、'.join(map(str, stray))} 是原片直出（@passthrough），整片一次生成做不了："
                          "面板上切到「逐块生成」，或者不勾这几块。")
    first, last = span[0], span[-1]
    edits = md.get("edits") or {}
    beats = []
    for shot in span:
        prompt = str(edits.get(str(shot.index)) or "").strip() or shot.prompt
        prompt = timed_prompt.strip_time_tags(prompt).strip()
        if not prompt:
            raise StudioError(f"分镜 {shot.index} 没有提示词。")
        beats.append({"index": shot.index, "start": shot.start_frame - first.start_frame, "frames": shot.frames,
                      "prompt": prompt})
    frames = last.start_frame + last.frames - first.start_frame
    explicit = all(shot.pictures_explicit for shot in span)
    pictures = sorted({int(n) for shot in span for n in shot.pictures}) if explicit else []
    payload = shot_prompts.shot_payload(first, total, fp, shot_prompts.new_series(fp), True)
    payload = shot_prompts.standalone_payload(payload, first, studio=True)
    rng = f"{shot_prompts.time_text(first.start)}-{shot_prompts.time_text(last.end)}"
    payload.update(prompt=beats[0]["prompt"], pictures=pictures, pictures_explicit=explicit, is_last=True,
                   range=rng, title=f"分镜 {first.index}–{last.index}/{total}", transition="cut", beats=beats)
    payload["motion"] = {**payload["motion"], "frames": frames, "range": [first.start, last.end], "continue": False,
                         "relay": False, "crossfade": 0, "crossfade_next": 0, "is_last": True, "splits": [],
                         # one render: any block that needs video 1 makes the whole film need it
                         "needs_video": next((why for shot, beat in zip(span, beats)
                                              if (why := shot.needs_video(beat["prompt"]))), ""),
                         "first_picture": int(first.first_picture), "whole": [shot.index for shot in span]}
    if any(shot.first_picture for shot in span[1:]) or any(shot.video is False for shot in span) != (first.video is False):
        LOGGER.info("Easy H3 Tela Studio：整片一次生成按第 %d 块的 @first / @video，后面各块的这两项不单独生效", first.index)
    LOGGER.info("Easy H3 Tela Studio：分镜 md 整片一次生成：第 %d–%d 块 %s，%d 帧（%.1f 秒），tela 分窗口接续",
                first.index, last.index, rng, frames, frames / FPS)
    ui = {"index": first.index, "total": total, "next": None, "is_last": True, "range": rng, "fp": fp,
          "edited": any(str(edits.get(str(shot.index)) or "").strip() for shot in span),
          "indexes": [shot.index for shot in span], "whole": True}
    return payload, ui


# What the panel shows of each block; fields Studio does not run are listed as skipped.
_MD_SKIPPED = {"splits": "@split 块内再分（Studio 交给 tela 分窗口）",
               "relay": "@relay 接力（整片一次生成时由 tela 分窗口接续）"}


def md_plan(text: str) -> dict:
    """The blocks of a 分镜 md for the panel's block list: {fp, blocks, errors, skipped, aspect}."""
    from . import shot_prompts

    text = str(text or "")
    try:
        shots = shot_prompts.parse_shot_prompts(text)
    except ValueError as error:
        return {"fp": shot_prompts.fingerprint(text), "blocks": [], "errors": [str(error)], "skipped": []}
    skipped: set[str] = set()
    blocks = []
    for shot in shots:
        tags = []
        if shot.passthrough:
            tags.append("原片直出")
        elif not shot.video:
            tags.append("不送视频")
        if shot.pictures_explicit:
            tags.append(f"图片 {'、'.join(map(str, shot.pictures))}" if shot.pictures else "不送图片")
        if shot.first_picture:
            tags.append(f"首帧=图片 {shot.first_picture}")
        if shot.continues or shot.relay:
            tags.append("接上一块")
        if shot.crossfade:
            tags.append(f"叠化 {shot.crossfade} 帧")
        if shot.sound:
            tags.append("原声" if shot.sound == "source" else "生成声音")
        if shot.mode == "swap":
            tags.append("换人")
        if shot.aspect:
            tags.append(shot.aspect)
        if shot.face_mode or shot.face_blur:
            tags.append("不处理脸" if "off" in (shot.face_mode, shot.face_blur) else "白模")
        for key, note in _MD_SKIPPED.items():
            if getattr(shot, key):
                skipped.add(note)
        refs = {"pictures": list(shot.pictures) if shot.pictures_explicit else None, "first": shot.first_picture,
                "video": bool(shot.video or shot.passthrough), "needs_video": shot.needs_video()}
        blocks.append({"n": shot.index, "start": shot.start, "end": shot.end, "seconds": shot.seconds, "refs": refs,
                       "prompt": timed_prompt.strip_time_tags(shot.prompt).strip(), "tags": tags,
                       "bad": "" if shot.passthrough or shot.prompt.strip() else "没有提示词"})
    return {"fp": shot_prompts.fingerprint(text), "blocks": blocks, "errors": [], "skipped": sorted(skipped)}


def preview_fill(form: dict, cards: dict, remake: bool = False) -> dict:
    """「预览补齐」: the prompt tela would get, from the panel form and the Media cards' numbers."""
    form = parse_form(form)
    mode = form["mode"]
    prompt = str(form.get("prompt") or "").strip()
    if mode not in ("multi", "replace"):
        return {"prompt": prompt, "filled": False, "note": f"{MODES[mode]['name']}不补齐，提示词原样发送。"}
    used: set[tuple[str, int]] = set()
    if form["inpaint"].get("on"):
        kind, _, number = str(form["inpaint"].get("mask") or "").partition(":")
        if number.isdigit():
            used.add((kind, int(number)))
    if form["cn"].get("on") and form["cn"].get("src") not in ("edges", "", None):
        kind, _, number = str(form["cn"]["src"]).partition(":")
        if number.isdigit():
            used.add((kind, int(number)))
    numbers = {kind: sorted(int(n) for n in (cards.get(kind) or []) if str(n).isdigit() and (kind, int(n)) not in used)
               for kind in ("image", "video", "audio")}
    maps = {"Picture": {n: i for i, n in enumerate(numbers["image"], 1)}, "Audio": {n: i for i, n in enumerate(numbers["audio"], 1)}}
    videos = [n for n in numbers["video"] if not (form["inpaint"].get("on") and n == 1)]
    maps["Video"] = {n: i for i, n in enumerate(videos, 1)}
    sent = renumber_tags(prompt, maps)
    if not form.get("auto_fill"):
        return {"prompt": sent, "filled": False, "note": "「自动补齐六段式」关着，提示词原样发送。"}
    if remake or preset_of(form)["id"] == "remake":
        return {"prompt": sent, "filled": False, "note": "Viggle Remake 不补齐，提示词原样发送。"}
    audio = str(form.get("audio") or MODES[mode]["audio"][0][0])
    looks = {str(maps["Picture"][int(c)]): v for c, v in (form.get("looks") or {}).items()
             if str(c).isdigit() and int(c) in maps["Picture"] and isinstance(v, dict)}
    full = expand_prompt(sent, len(numbers["image"]), len(videos), audio, "en" if form.get("fill_lang") == "en" else "zh", looks)
    if not full:
        why = "已经是六段式" if SIX_RE.search(sent) else "要有人物图和视频 1 才补齐" if sent else "还没写提示词"
        return {"prompt": sent, "filled": False, "note": f"{why}，提示词原样发送。"}
    return {"prompt": full, "filled": True, "note": "按通用规则补齐成六段式；素材编号已换成发给 tela 的顺序。"}


def detect_cuts(path: Path, threshold: float = 0.35) -> dict:
    """Hard cuts of a video (seconds), from small colour histograms of every frame; cached by size and mtime."""
    import av
    import numpy as np

    stat = path.stat()
    key = f"{stat.st_size}:{int(stat.st_mtime)}:{threshold}"
    cache = Path(folder_paths.get_temp_directory()) / "feihou_tela_cuts" / (re.sub(r"[^0-9A-Za-z_\-]", "_", path.stem)[:60] + ".json")
    try:
        data = json.loads(cache.read_text(encoding="utf-8"))
        if data.get("key") == key:
            return data["result"]
    except (OSError, ValueError, KeyError):
        pass
    times, scores = [], []
    previous = None
    duration = 0.0
    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        stream.thread_type = "AUTO"
        for frame in container.decode(stream):
            t = float(frame.time or 0.0)
            duration = max(duration, t)
            small = frame.to_ndarray(width=64, height=36, format="rgb24").astype(np.int32)
            hist = np.concatenate([np.bincount(small[..., c].ravel() // 16, minlength=16) for c in range(3)]).astype(np.float64)
            hist /= hist.sum() / 3.0
            if previous is not None:
                hdiff = float(np.abs(hist - previous[0]).sum() / 6.0)
                pdiff = float(np.abs(small - previous[1]).mean() / 255.0)
                times.append(t)
                scores.append(0.7 * hdiff + 0.3 * min(1.0, pdiff * 2.5))
            previous = (hist, small)
        rate = float(stream.average_rate or 24)
    duration += 1.0 / max(1.0, rate)
    cuts: list[float] = []
    for i, (t, score) in enumerate(zip(times, scores)):
        # A cut stands out from its neighbours (flashes and fast pans stay high for several frames).
        around = scores[max(0, i - 3):i] + scores[i + 1:i + 4]
        if score < threshold or (around and score < 2.0 * max(around) and score - max(around) < 0.25):
            continue
        if t < 0.2 or t > duration - 0.2 or (cuts and t - cuts[-1] < 0.4):
            continue
        cuts.append(round(t, 3))
    result = {"cuts": cuts, "duration": round(duration, 3)}
    try:
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(json.dumps({"key": key, "result": result}), encoding="utf-8")
    except OSError:
        pass
    return result


STRIP_HEIGHT = 56          # thumbnail height in the strip jpg (shown 44 px tall)
STRIP_SHOWN = 44


def film_strip(path: Path, width: int = 600) -> dict:
    """A film strip of a video for the panel's timeline (thumbnails side by side, a jpg in the preview
    folder) and the video's duration / size / fps; cached by file size and mtime.

    ``width``: the timeline's width on the panel; as many thumbnails as fit it undistorted at 44 px tall."""
    import av
    import numpy as np
    from PIL import Image

    stat = path.stat()
    width = max(100, min(4000, int(width or 600)))
    tag = hashlib.sha1(f"{path}|{stat.st_size}|{int(stat.st_mtime)}|{width}|{STRIP_HEIGHT}".encode("utf-8")).hexdigest()[:16]
    folder = preview_dir()
    folder.mkdir(parents=True, exist_ok=True)
    image = folder / f"strip_{tag}.jpg"
    info = folder / f"strip_{tag}.json"
    if image.is_file() and info.is_file():
        try:
            return json.loads(info.read_text(encoding="utf-8"))
        except ValueError:
            pass
    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        stream.thread_type = "AUTO"
        duration = float(stream.duration * stream.time_base) if stream.duration else float(container.duration or 0) / 1e6
        height = int(stream.codec_context.height)
        rate = float(stream.average_rate or stream.guessed_rate or 0) or 0.0
        aspect = width_px / max(1, height) if (width_px := int(stream.codec_context.width)) else 16 / 9
        count = max(4, min(60, int(round(width / (STRIP_SHOWN * aspect)))))
        thumb_w = max(8, int(round(STRIP_HEIGHT * aspect)))
        origin = float(stream.start_time * stream.time_base) if stream.start_time is not None else 0.0
        thumbs = []
        for i in range(count):
            at = duration * (i + 0.5) / count
            container.seek(int((origin + at) / stream.time_base), stream=stream, backward=True)
            picked = None
            for frame in container.decode(stream):
                picked = frame
                if frame.pts is not None and float(frame.pts * stream.time_base) - origin >= at - 0.02:
                    break
            if picked is None:
                continue
            thumbs.append(picked.to_image().resize((thumb_w, STRIP_HEIGHT)))
    if not thumbs:
        raise StudioError("这段视频读不出画面。")
    strip = Image.new("RGB", (thumb_w * len(thumbs), STRIP_HEIGHT))
    for i, thumb in enumerate(thumbs):
        strip.paste(thumb, (i * thumb_w, 0))
    strip.save(image, quality=82)
    result = {"strip": {"filename": image.name, "subfolder": "", "type": "studio"}, "duration": round(duration, 3),
              "width": width_px, "height": height, "fps": round(rate, 3), "count": len(thumbs)}
    info.write_text(json.dumps(result), encoding="utf-8")
    return result


SCRUB_STEP = 0.5          # seconds between the frames the timeline shows while dragging
SCRUB_MAX = 240
SCRUB_HEIGHT = 240
SCRUB_COLS = 16


def scrub_sprite(path: Path) -> dict:
    """Small frames every SCRUB_STEP seconds in one grid jpg (a video site's seek preview): the panel
    shows the nearest one in the big source pane while a timeline handle is dragged, so dragging never
    waits for the browser to seek the real video. Cached by file size and mtime in the preview folder."""
    import av
    from PIL import Image

    stat = path.stat()
    tag = hashlib.sha1(f"{path}|{stat.st_size}|{int(stat.st_mtime)}|{SCRUB_STEP}|{SCRUB_MAX}|{SCRUB_HEIGHT}".encode("utf-8")).hexdigest()[:16]
    folder = preview_dir()
    folder.mkdir(parents=True, exist_ok=True)
    image = folder / f"scrub_{tag}.jpg"
    info = folder / f"scrub_{tag}.json"
    if image.is_file() and info.is_file():
        try:
            return json.loads(info.read_text(encoding="utf-8"))
        except ValueError:
            pass
    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        stream.thread_type = "AUTO"
        duration = float(stream.duration * stream.time_base) if stream.duration else float(container.duration or 0) / 1e6
        width_px, height = int(stream.codec_context.width), int(stream.codec_context.height)
        cell_h = min(SCRUB_HEIGHT, height) or SCRUB_HEIGHT
        cell_w = max(8, int(round(cell_h * width_px / max(1, height)))) // 2 * 2
        count = max(2, min(SCRUB_MAX, int(duration / SCRUB_STEP) + 1))
        step = duration / count
        origin = float(stream.start_time * stream.time_base) if stream.start_time is not None else 0.0
        frames = []
        last_at = None
        for i in range(count):
            at = i * step
            # forward in time: keep decoding unless the target is past the next keyframe's reach
            if last_at is None or at - last_at > 2.0:
                container.seek(int((origin + at) / stream.time_base), stream=stream, backward=True)
            picked = None
            for frame in container.decode(stream):
                picked = frame
                if frame.pts is None or float(frame.pts * stream.time_base) - origin >= at - 0.02:
                    break
            if picked is None:
                break
            last_at = at
            frames.append(picked.reformat(width=cell_w, height=cell_h, format="rgb24").to_image())
    if not frames:
        raise StudioError("这段视频读不出画面。")
    cols = min(SCRUB_COLS, len(frames))
    rows = (len(frames) + cols - 1) // cols
    sheet = Image.new("RGB", (cell_w * cols, cell_h * rows))
    for i, frame in enumerate(frames):
        sheet.paste(frame, ((i % cols) * cell_w, (i // cols) * cell_h))
    sheet.save(image, quality=70)
    result = {"sprite": {"filename": image.name, "subfolder": "", "type": "studio"}, "count": len(frames),
              "cols": cols, "cell_w": cell_w, "cell_h": cell_h, "step": round(step, 4), "duration": round(duration, 3)}
    info.write_text(json.dumps(result), encoding="utf-8")
    return result


def _media_file(body: dict) -> Path:
    """A Media card's file (input / output / temp only), from the panel's {filename, subfolder, type}."""
    kind = str(body.get("type") or "input")
    roots = {"input": folder_paths.get_input_directory(), "output": folder_paths.get_output_directory(),
             "temp": folder_paths.get_temp_directory()}
    if kind not in roots:
        raise StudioError("不认识的文件位置")
    root = Path(roots[kind]).resolve()
    sub = str(body.get("subfolder") or "").replace("\\", "/").strip("/")
    path = (root / sub / Path(str(body.get("filename") or "")).name).resolve()
    if root not in path.parents or not path.is_file():
        raise StudioError("找不到这段视频")
    return path


def shot_form(form: dict, shot: dict) -> dict:
    """The panel settings an md block overrides, like the motion-transfer graph does."""
    motion = shot["motion"]
    form["prompt"] = shot["prompt"]
    if str(motion.get("aspect") or "") in [r[0] for r in RATIOS]:
        form["ratio"] = motion["aspect"]
    sound = str(motion.get("sound") or "")
    if sound in ("source", "generated") and form["mode"] not in FRAME_MODES:
        form["audio"] = "forced" if sound == "source" else "generate"
    if str(motion.get("mode") or "") == "swap" and form["mode"] != "replace":
        LOGGER.info("Easy H3 Tela Studio：分镜 %d 写了 @mode swap，按人物替换跑", shot["index"])
        form["mode"] = "replace"
    if motion.get("blur_people"):
        LOGGER.info("Easy H3 Tela Studio：分镜 %d 写了 @blur_people，Studio 按每帧最大的那张脸处理", shot["index"])
    return form


def pad_frames(video_frames: torch.Tensor, frames: int) -> torch.Tensor:
    """``video_frames`` held on its last frame up to ``frames``.  The run's length is rounded up to tela's
    17k+5 grid (1869 → 1875); Viggle Remake needs a guide of exactly that length."""
    short = int(frames) - int(video_frames.shape[0])
    if short <= 0 or not int(video_frames.shape[0]):
        return video_frames
    return torch.cat([video_frames, video_frames[-1:].expand(short, *video_frames.shape[1:])], dim=0)


def clip_of(item, frames: int):
    """A video card as float frames at 24 fps (its trim applied, at most ``frames``) and its soundtrack."""
    value = item.value
    if str(item.audio_trim or "").strip():
        value = easy._trim_reference_video(value, item.audio_trim)
    video_frames, soundtrack, source_fps = easy._video_parts(value)
    video_frames = easy._resample_video_frames(video_frames, source_fps)
    video_frames = media_options.as_float_frames(video_frames)[:frames]
    if isinstance(soundtrack, dict) and isinstance(soundtrack.get("waveform"), torch.Tensor):
        # A md block's window keeps its soundtrack indexed from the timeline start (frame_offset):
        # take this block's part, not the first seconds of the video.
        soundtrack = easy._window_audio(soundtrack, easy._frame_offset(value), int(video_frames.shape[0]))
    else:
        soundtrack = None
    return video_frames, soundtrack


def _audio_part(audio, start_frame: int, frames: int | None = None):
    if not isinstance(audio, dict) or not isinstance(audio.get("waveform"), torch.Tensor):
        return None
    rate = int(audio["sample_rate"])
    a = int(round(start_frame / FPS * rate))
    b = None if frames is None else a + int(round(frames / FPS * rate))
    return {**audio, "waveform": audio["waveform"][..., a:b]}


def crossfade_in(shot: dict, images: torch.Tensor, audio, lead: int):
    """Blend the first ``lead`` frames (and their sound) over the previous block's held-back tail."""
    if not lead:
        return images, audio
    path = film_dir(shot["key"]) / f"xfade_{shot['index'] - 1:03}.pt"
    if not path.is_file():
        LOGGER.warning("Easy H3 Tela Studio：分镜 %d 要叠化，但没有上一块留下的结尾，按硬切处理", shot["index"])
        return images[lead:], _audio_part(audio, lead)
    tail = torch.load(path, map_location="cpu")
    held = tail["frames"].float().div(255)
    count = min(lead, int(held.shape[0]), int(images.shape[0]))
    if held.shape[1:] != images.shape[1:]:
        held = torch.nn.functional.interpolate(held.permute(0, 3, 1, 2), size=tuple(images.shape[1:3]),
                                               mode="bilinear", align_corners=False).permute(0, 2, 3, 1)
    weight = torch.linspace(1, count, count).div(count + 1).view(-1, 1, 1, 1)
    images = images.clone()
    images[:count] = held[-count:] * (1 - weight) + images[:count] * weight
    if lead > count:
        images = images[lead - count:]
    old = tail.get("audio")
    if isinstance(audio, dict) and isinstance(old, dict) and int(old["sample_rate"]) == int(audio["sample_rate"]):
        new = audio["waveform"].clone()
        prev = old["waveform"].to(new.dtype)
        n = min(int(prev.shape[-1]), int(new.shape[-1]))
        if prev.shape[:-1] == new.shape[:-1] and n:
            ramp = torch.linspace(0, 1, n)
            new[..., :n] = prev[..., -n:] * (1 - ramp) + new[..., :n] * ramp
            audio = {**audio, "waveform": new}
    LOGGER.info("Easy H3 Tela Studio：分镜 %d 叠化进来（%d 帧）", shot["index"], count)
    return images, audio


def hold_back(shot: dict, images: torch.Tensor, audio):
    """@transition crossfade on the next block: keep this block's last frames for it to blend over."""
    count = min(int(shot["hold_next"]), int(images.shape[0]) - 1)
    if count <= 0:
        return images, audio
    folder = film_dir(shot["key"])
    folder.mkdir(parents=True, exist_ok=True)
    keep = int(images.shape[0]) - count
    torch.save({"frames": images[keep:].mul(255).round().to(torch.uint8).cpu(), "audio": _audio_part(audio, keep)},
               folder / f"xfade_{shot['index']:03}.pt")
    return images[:keep], _audio_part(audio, 0, keep)


def pack_kwargs(raw: dict) -> dict:
    """A 制作包 shot's own media as media_* fields (card N of each kind = its N-th file)."""
    offsets = {"image": 0, "video": easy.MAX_IMAGES, "audio": easy.MAX_IMAGES + easy.MAX_VIDEOS}
    limits = {"image": easy.MAX_IMAGES, "video": easy.MAX_VIDEOS, "audio": easy.MAX_MEDIA - easy.MAX_IMAGES - easy.MAX_VIDEOS}
    kwargs, seen = {}, {"image": 0, "video": 0, "audio": 0}
    for item in raw.get("media") or []:
        kind = str(item.get("media_type") or "")
        if kind not in offsets:
            continue
        seen[kind] += 1
        number = int(item.get("ordinal") or seen[kind])
        if not 1 <= number <= limits[kind]:
            continue
        slot = offsets[kind] + number
        name = str(item.get("filename") or "")
        kwargs[f"media_{slot}"] = f"{item['subfolder']}/{name}" if item.get("subfolder") else name
        kwargs[f"media_type_{slot}"] = kind
        kwargs[f"media_trim_{slot}"] = str(item.get("audio_trim") or "")
    return kwargs


def shot_media(kwargs: dict, shot: dict) -> tuple[dict, int]:
    """The md block's cards: @pictures keeps only those pictures (numbers stay), @video none drops the videos.
    Returns the fields and the @first picture number (0 = none)."""
    raw, motion = shot["raw"], shot["motion"]
    kwargs = dict(kwargs)

    def drop(slot):
        for prefix in ("media_", "media_type_", "media_trim_", "media_opts_"):
            kwargs.pop(f"{prefix}{slot}", None)

    if raw.get("pictures_explicit"):
        wanted = {int(n) for n in raw.get("pictures") or []}
        for slot in range(1, easy.MAX_IMAGES + 1):
            if slot not in wanted:
                drop(slot)
    if motion.get("video") is False:
        for slot in range(easy.MAX_IMAGES + 1, easy.MAX_IMAGES + easy.MAX_VIDEOS + 1):
            drop(slot)
    return kwargs, int(motion.get("first_picture") or 0)


def film_dir(key: str) -> Path:
    return Path(folder_paths.get_output_directory()) / "EasyH3_TelaStudio" / "films" / key


def join_blocks(paths: list[Path], target: Path) -> None:
    """Concatenate the block mp4s (same codec and size) without re-encoding.

    Every block is shifted as a whole (picture and sound together, so they stay in sync), far enough
    that its first decode time comes after the previous block's last one: H.264 with B-frames starts
    one frame before zero, so a join may hold a frame longer.
    """
    import av
    from fractions import Fraction

    with av.open(str(target), "w") as dst:
        streams: dict = {}
        offset = Fraction(0)
        for path in paths:
            with av.open(str(path)) as src:
                ins = [s for s in src.streams if s.type in ("video", "audio")]
                if not streams:
                    for stream in ins:
                        if stream.type not in streams:
                            make = getattr(dst, "add_stream_from_template", None)
                            streams[stream.type] = make(stream) if make else dst.add_stream(template=stream)
                packets = [packet for packet in src.demux(*[s for s in ins if s.type in streams])
                           if packet.dts is not None and packet.pts is not None]
                if not packets:
                    continue
                lead = min(Fraction(packet.dts) * packet.stream.time_base for packet in packets)
                shift = offset - min(lead, Fraction(0))
                video_end = other_end = Fraction(0)
                for packet in packets:
                    base = packet.stream.time_base
                    end = (packet.pts + (packet.duration or 0)) * base
                    if packet.stream.type == "video":
                        video_end = max(video_end, end)
                    else:
                        other_end = max(other_end, end)
                    ticks = int(round(shift / base))
                    packet.pts += ticks
                    packet.dts += ticks
                    packet.stream = streams[packet.stream.type]
                    dst.mux(packet)
                offset = shift + (video_end or other_end)


def finish_film(shot: dict, record: dict, images: torch.Tensor, form: dict) -> None:
    """Keep this block (and its last frame for @continue) in the film folder; on the last block join the film."""
    folder = film_dir(shot["key"])
    if not shot["md"] and shot["index"] == 1 and folder.is_dir():
        shutil.rmtree(folder, ignore_errors=True)            # a pack run from shot 1 starts a new film
    folder.mkdir(parents=True, exist_ok=True)
    video = record["video"]
    root = folder_paths.get_output_directory() if video["type"] == "output" else folder_paths.get_temp_directory()
    shutil.copyfile(Path(root) / video.get("subfolder", "") / video["filename"], folder / f"block_{shot['index']:03}.mp4")
    tn._save_png(images[-1:], folder / f"tail_{shot['index']:03}.png")
    record.update(block=shot["index"], blocks=shot["total"], shot_source=shot["source"])
    if not shot["is_last"]:
        return
    md = form.get("md") or {}
    if str(md.get("text") or "").strip() and md.get("merge") is False:
        LOGGER.info("Easy H3 Tela Studio：分镜 md 关了「跑完合并」，各块留在 %s", folder)
        return
    blocks = sorted(folder.glob("block_*.mp4"))
    if len(blocks) < 2:
        return
    path, record["film"] = _target(str((form.get("output") or {}).get("prefix") or ""), True, images, "_film")
    try:
        join_blocks(blocks, path)
        LOGGER.info("Easy H3 Tela Studio：%d 块拼成整片 %s", len(blocks), path)
    except Exception as error:  # noqa: BLE001 - the blocks stay on disk
        record.pop("film", None)
        LOGGER.warning("Easy H3 Tela Studio：整片拼接失败（%s），各块在 %s", error, folder)


def continue_frame(shot: dict, work: Path) -> str | None:
    """@continue / 接续: the previous block's last frame, saved by finish_film."""
    tail = film_dir(shot["key"]) / f"tail_{shot['index'] - 1:03}.png"
    if tail.is_file():
        target = work / "continue.png"
        shutil.copyfile(tail, target)
        return str(target)
    LOGGER.warning("Easy H3 Tela Studio：分镜 %d 要接上一块，但没有上一块的尾帧（%s），从头生成", shot["index"], tail)
    return None


def _some_audio(audio, images: torch.Tensor, fps) -> dict:
    """The block's sound, or silence of the same length (the audio output always has a waveform)."""
    if isinstance(audio, dict) and isinstance(audio.get("waveform"), torch.Tensor):
        return audio
    samples = max(1, int(round(images.shape[0] / float(fps or FPS) * 48000)))
    return {"waveform": torch.zeros(1, 2, samples), "sample_rate": 48000}


# ---------------------------------------------------------------- the node

class FeiHouEasyH3TelaStudio:
    """H3-tela Studio's workbench on the tela engine: 多图参考 / 人物替换 / 首尾帧."""

    CATEGORY = "FeiHou Easy H3/Tela"
    FUNCTION = "run"
    RETURN_TYPES = ("IMAGE", "AUDIO", "FLOAT")
    RETURN_NAMES = ("images", "audio", "fps")
    OUTPUT_NODE = True
    DESCRIPTION = (
        "Easy H3 Tela Studio：把小肥猴 H3-tela Studio 的工作台搬进 ComfyUI。一个节点三个页签：多图参考、人物替换、首尾帧"
        "（只给首帧 = 图生视频，不给帧 = 文生视频）。h3_bundle 接「Tela 模型」节点（主模型、LoRA、引擎设置在那里选）。"
        "生成完在节点上和原视频对比预览，并自动存进 ComfyUI 的 output 文件夹（面板「输出」页可改）。素材接 FeiHou Easy H3 Media：图片卡 N 就是 <Picture N>，视频卡 N 是 <Video N>，"
        "音频卡 N 是 <Audio N>。人物替换 / 多图参考可把视频 1 里原人物的头做成白模（去掉长相、留下表情）；提示词上方点 <Picture N> 填这张图的人物外貌或环境，自动补齐时带进去。分镜 md 可以直接在面板上「载入 md」（或拖到节点上，块列表里勾选要跑的块、改单块提示词），提示词里输入 @ 选素材标签，也可以 production_shot 接「分镜提示词」或"
        "「制作包分镜加载器」：一次跑一块，跑完自动排下一块，最后拼成整片；md 的 @passthrough（原片直出）、"
        "@transition crossfade（叠化）、@segment、@sound、@hold、@mode swap 和 Easy H3 节点一样生效。由 tela 后台生成（ComfyUI 里不加载模型），"
        "没有 tela 时在「Tela 模型」节点上点「下载 tela 引擎」。"
        "tela 程序位置、显卡、显存预算在 ComfyUI 设置 → 🐵Easy H3 → Tela 引擎。"
    )

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "studio": ("STRING", {"default": json.dumps(DEFAULT_FORM, ensure_ascii=False), "multiline": True,
                                      "tooltip": "Studio 面板的全部设置（由面板维护）。"}),
                "seed": ("INT", {"default": 42, "min": 0, "max": MAX_SEED, "control_after_generate": True,
                                 "tooltip": "种子。面板上可选每次随机 / 固定 / 递增 / 递减。"}),
            },
            "optional": {
                "h3_bundle": ("MINIMAX_H3_BUNDLE", {"tooltip": "接「Tela 模型」节点：主模型、文本编码器、Spark、额外 LoRA 都在那里选。"}),
                "h3_media": (MEDIA_TYPE, {"tooltip": "接 FeiHou Easy H3 Media（或 Media Bridge）。图片卡 N = <Picture N>，视频卡 N = <Video N>，音频卡 N = <Audio N>。"}),
                "production_shot": (SHOT_TYPE, {"forceInput": True, "tooltip":
                    "可选：接「分镜提示词」（分镜 md）或「制作包分镜加载器」。接上后提示词、时长、比例和脸部设置按 md / 制作包，"
                    "每次运行跑一块，跑完自动排下一块，最后一块跑完拼成整片存进 output。"}),
            },
            "hidden": {"studio_media": "STRING", "unique_id": "UNIQUE_ID", "prompt": "PROMPT",
                       "extra_pnginfo": "EXTRA_PNGINFO"},
        }

    @classmethod
    def IS_CHANGED(cls, studio="", **kwargs):
        # A md on the panel moves to its next block every run.
        try:
            md = (json.loads(studio or "{}").get("md") or {})
        except (TypeError, ValueError):
            md = {}
        return float("nan") if str(md.get("text") or "").strip() else ""

    def run(self, studio, seed, h3_bundle=None, h3_media=None, production_shot=None, studio_media="", unique_id=None,
            prompt=None, extra_pnginfo=None):
        workflow = (extra_pnginfo or {}).get("workflow") if isinstance(extra_pnginfo, dict) else None
        _PUSH.tag = {"node": str(unique_id) if unique_id is not None else None,
                     "workflow": workflow.get("id") if isinstance(workflow, dict) else None}
        _PUSH.progress = RunProgress()
        media_options.PROGRESS.hook = lambda done, total: stage(
            "prepare", done, total, f"解码视频 {done}/{total} 帧" if total else f"解码视频 {done} 帧")
        try:
            stage("prepare")
            result = self._run(studio, seed, h3_bundle, h3_media, production_shot, studio_media, unique_id, prompt)
            record = result["ui"]["tela_studio"][0]
            record.setdefault("uid", uuid.uuid4().hex)
            push("feihou_tela_studio_result", record=record)
            return result
        except BaseException:
            push("feihou_tela_studio_state", state="fail")
            raise
        finally:
            _PUSH.tag = None
            _PUSH.progress = None
            media_options.PROGRESS.hook = None

    def _run(self, studio, seed, h3_bundle, h3_media, production_shot, studio_media, unique_id, prompt):
        form = parse_form(studio)
        md_ui = None
        if production_shot is None and str((form.get("md") or {}).get("text") or "").strip():
            if (form["md"].get("render") or MD_WHOLE) == MD_WHOLE:
                production_shot, md_ui = panel_md_whole(form["md"])
            else:
                production_shot, md_ui = panel_md_shot(form["md"], prompt, unique_id)
        shot = shot_info(production_shot)
        motion = shot["motion"] if shot else {}
        if shot:
            form = shot_form(form, shot)
        kwargs = pack_kwargs(shot["raw"]) if shot and not shot["md"] else media_kwargs(studio_media, h3_media)
        first_picture = 0
        if shot and shot["md"]:
            has_video = any(kwargs.get(f"media_{slot}") is not None and str(kwargs[f"media_{slot}"]).strip()
                            for slot in range(easy.MAX_IMAGES + 1, easy.MAX_IMAGES + easy.MAX_VIDEOS + 1)
                            ) or any(x.get("name") for x in form.get("refmods") or [])
            if form["mode"] not in FRAME_MODES:
                try:
                    motion = follow_video(motion, has_video, bool(md_ui and (form.get("md") or {}).get("no_video")))
                except ValueError as error:
                    raise StudioError(str(error)) from error
                shot["motion"] = motion
                if motion.get("video") is False and form["mode"] == "replace":
                    # nobody to replace: the block is pure reference generation, the 多图参考 page's run
                    LOGGER.info("Easy H3 Tela Studio：分镜 %d 不用参考视频，按多图参考跑", shot["index"])
                    form["mode"] = "multi"
            kwargs, first_picture = shot_media(kwargs, shot)
        if shot and shot["passthrough"]:
            result = self._passthrough(form, shot, kwargs, seed)
            if md_ui:
                result["ui"]["tela_studio"][0]["md"] = md_ui
            return result
        if not str(form.get("prompt") or "").strip():
            raise StudioError("先写提示词。")
        mode = form["mode"]
        config = tela_config(h3_bundle)
        form = apply_model(form, config, shot)
        preset = preset_of(form)
        model_notes = check_model(form, preset, config)

        # How many frames: an md block's @range, a pack shot's seconds, 跟随 video 1 or the panel's seconds.
        slots = {card_of(int(key.rsplit("_", 1)[1])): int(key.rsplit("_", 1)[1]) for key in kwargs
                 if re.fullmatch(r"media_\d+", key) and kwargs[key] is not None and str(kwargs[key]).strip() != ""}
        video1 = slots.get(("video", 1))
        keep = None                                   # frames kept of the render (an md block's own length)
        lead = 0
        if shot and shot["md"]:
            count = int(motion.get("frames") or 0)
            if count < 1:
                raise StudioError(f"分镜 {shot['index']}：帧数无效，检查 md 的 @range。")
            lead = shot["lead"]
            keep = count + lead
            frames = round_frames(keep)
            window = (int(motion.get("start_frame") or 0) - lead, frames)
            items = (easy.FeiHouEasyH3._collect_media(kwargs, window=window, hold=int(motion.get("hold_frames") or 0))
                     if slots else [])
            if motion.get("audio_window") and len(motion.get("range") or ()) == 2:
                start, end = (float(x) for x in motion["range"])
                items = [easy._MediaInput(item.input_index, item.media_type,
                                          easy._window_reference_audio(easy._trim_reference_audio(item.value, item.audio_trim), start, end), "")
                         if item.media_type == "audio" else item for item in items]
            LOGGER.info("Easy H3 Tela Studio：分镜 md 第 %d/%d 块 %s，%d 帧%s", shot["index"], shot["total"],
                        shot["raw"].get("range") or "", count, f"（前面多生成 {lead} 帧叠化）" if lead else "")
        else:
            if shot:
                seconds = _num((shot["raw"].get("params") or {}).get("seconds"), 0.5, MAX_FRAMES / FPS, form.get("seconds") or 5)
            elif mode not in FRAME_MODES and form.get("follow") and video1:
                seconds = video_seconds(kwargs, video1) or float(form.get("seconds") or 5)
                seconds = min(seconds, MAX_FRAMES / FPS)
            else:
                seconds = _num(form.get("seconds"), 0.5, MAX_FRAMES / FPS, 5)
            frames = frames_for(seconds)
            items = easy.FeiHouEasyH3._collect_media(kwargs, head=frames) if slots else []
            if shot:
                LOGGER.info("Easy H3 Tela Studio：制作包分镜 %d/%d，%.2f 秒", shot["index"], shot["total"], seconds)

        if shot and shot["beats"]:
            window = form["window"] = {**(form.get("window") or {}), "on": True}
            wf = int(_num(window.get("frames"), 22, MAX_FRAMES, 141))
            wo = int(_num(window.get("overlap"), 0, MAX_FRAMES, 39))
            windows = tela_windows(frames, wf, wo)
            beats = shot["beats"]
            if len(windows) > 1 and len(beats) > 1:
                prompts, owners = window_beats(beats, windows)
                form["prompt"] = BEAT_SEP.join(prompts)
                missing = [b["index"] for b in beats if b["index"] not in owners]
                LOGGER.info("Easy H3 Tela Studio：%d 个窗口（%d / 重叠 %d），各窗口的提示词按分镜 %s%s", len(windows), wf, wo,
                            "、".join(map(str, owners)),
                            f"；分镜 {'、'.join(map(str, missing))} 太短，没有自己的窗口，跟着相邻的块" if missing else "")
            elif len(beats) > 1:
                longest = max(beats, key=lambda b: b["frames"])
                form["prompt"] = longest["prompt"]
                LOGGER.info("Easy H3 Tela Studio：整段只有一个窗口，用最长的分镜 %d 的提示词", longest["index"])

        work = tela_client.work_root() / f"studio_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
        work.mkdir(parents=True, exist_ok=True)
        try:
            assets, aspect = self._save_assets(items, work, form, frames, motion)
            built = build_request(form, assets, frames, seed, aspect)
            spec = built["spec"]
            first = None
            if mode not in FRAME_MODES and preset["id"] != "remake" and not lead:
                if shot and shot["continue"] and mode == "replace":
                    # 人物替换 follows video 1 block by block: the blocks already line up.  Feeding each block the
                    # last generated frame of the one before compounds (colour, contrast, smeared skin get worse
                    # every block), so @continue starts from video 1 and Picture N instead.
                    LOGGER.info("Easy H3 Tela Studio：分镜 %d 的 @continue 在人物替换里不接上一块的尾帧"
                                "（逐块接尾帧会越来越劣化），照着视频 1 和人物图生成", shot["index"])
                elif shot and shot["continue"]:
                    first = continue_frame(shot, work)
                if first is None and first_picture:
                    picked = easy.FeiHouEasyH3._collect_media({k: v for k, v in media_kwargs(studio_media, h3_media).items()
                                                               if k.endswith(f"_{first_picture}")})
                    if picked and isinstance(picked[0].value, torch.Tensor):
                        first = tn._save_png(picked[0].value, work / "first_frame.png")
                        LOGGER.info("Easy H3 Tela Studio：分镜 %d 用 @first 图片 %d 作首帧", shot["index"], first_picture)
            if first:
                spec["first_frame"] = tela_client.tela_path(first)
            segment = tn._segmentation(motion) if motion else None
            if segment and frames > segment[0]:
                spec["window_frames"], spec["window_overlap"] = int(segment[0]), int(segment[1])
                if "window_blend" not in spec and window_blend(form, spec.get("sampler", "")):
                    spec["window_blend"] = window_blend(form, spec.get("sampler", ""))
                if float(spec.get("cfg", 1.0)) > 1.0:
                    spec["cfg"] = 1.0
                LOGGER.info("Easy H3 Tela Studio：按 md 的 @segment，窗口 %d / 重叠 %d 一次跑完（CFG 1）", *segment)
            if built["edges"]:
                source = assets.videos[1]["raw"]
                path = tn._save_video(edge_frames(source), None, work / "edges.mp4")
                spec["options"] = [o.replace("{edges}", tela_client.tela_path(path)) for o in spec["options"]]
            spec["options"] = asset_options(spec.get("options") or [])
            if not spec["options"]:
                spec.pop("options")
            loras = list(built["loras"]) + [(str(name), float(strength)) for name, strength in config.get("loras") or ()]
            for note in model_notes + built["notes"]:
                LOGGER.info("Easy H3 Tela Studio：%s", note)
            exe, info, source = tela_runtime.resolve(config.get("tela_path", ""))
            args, env, profile = server_profile(form, config, loras)
            LOGGER.info("Easy H3 Tela Studio：%s · %s · %d 帧（%.2f 秒）· %s · 主模型 %s%s · tela %s（%s）",
                        MODES[mode]["name"], preset["name"], frames, frames / FPS, spec.get("size") or "跟随首帧",
                        config["checkpoint"], "".join(f" + {n}:{s:g}" for n, s in loras), info["version"], source)
            server = tela_client.SERVER
            server.ensure(exe, args, (str(exe), *profile), env, tela_settings.load()["port"])
            output = work / "tela_out.mp4"
            started = time.monotonic()
            stage("render", 0, 100, "启动 tela，编码提示词和参考素材")
            if server.preview:
                push("feihou_tela_studio_preview", wait=True)     # the stage waits for the first sampling step
            try:
                server.render_video(spec, output, _progress(tn._progress_bar()), live_preview)
            finally:
                clear_live()
            LOGGER.info("Easy H3 Tela Studio：生成完成（%.0f 秒）", time.monotonic() - started)
            elapsed = time.monotonic() - started
            frames_u8, audio, fps = tn.read_video(output)
            if form.get("release_vram"):
                server.free()
            if keep and int(frames_u8.shape[0]) > keep:
                frames_u8 = frames_u8[:keep]
                audio = _audio_part(audio, 0, keep)
            images = frames_u8.float().div_(255)
            source = assets.videos[1]["raw"][lead:] if mode not in FRAME_MODES and 1 in assets.videos else None
            white = assets.videos[1].get("white") if mode not in FRAME_MODES and 1 in assets.videos else None
            if shot:
                images, audio = crossfade_in(shot, images, audio, lead)
                images, audio = hold_back(shot, images, audio)
            stage("save")
            white_file = assets.videos[1].get("white_record") if white is not None and not lead else None
            record = save_outputs(form, images, audio, source, white[lead:] if white is not None else None, white_file)
            if shot and shot["whole"]:
                record.update(block=f"{shot['whole'][0]}–{shot['whole'][-1]}", blocks=shot["total"], shot_source="md")
            elif shot:
                finish_film(shot, record, images, form)
        finally:
            shutil.rmtree(work, ignore_errors=True)
        record.update(seed=int(seed), mode=mode, frames=int(images.shape[0]), seconds=round(images.shape[0] / float(fps or FPS), 2),
                      elapsed=round(elapsed), size=f"{int(images.shape[2])}×{int(images.shape[1])}", preset=preset["name"],
                      first=int(form.get("first") or 0) if mode in FRAME_MODES else 0, last=int(form.get("last") or 0) if mode in FRAME_MODES else 0,
                      time=time.strftime("%H:%M"))
        if md_ui:
            record["md"] = md_ui
        return {"ui": {"tela_studio": [record]}, "result": (images, _some_audio(audio, images, fps), float(fps or FPS))}

    @staticmethod
    def _passthrough(form: dict, shot: dict, kwargs: dict, seed) -> dict:
        """@passthrough: no generation, reference video 1's frames and sound for this block (as 动作迁移收束 does)."""
        motion = shot["motion"]
        count = int(motion.get("frames") or 0)
        lead = shot["lead"]
        slot = easy.MAX_IMAGES + 1
        only = {k: v for k, v in kwargs.items() if k.endswith(f"_{slot}")}
        if not only.get(f"media_{slot}"):
            raise StudioError(f"分镜 {shot['index']} 是原片直出（@passthrough），要在 Media 的视频 1 放原视频。")
        window = (int(motion.get("start_frame") or 0) - lead, count + lead)
        items = easy.FeiHouEasyH3._collect_media(only, window=window, hold=int(motion.get("hold_frames") or 0))
        images, audio = clip_of(items[0], count + lead)
        if int(images.shape[0]) < count + lead:
            images = torch.cat([images, images[-1:].repeat(count + lead - int(images.shape[0]), 1, 1, 1)])
        images, audio = crossfade_in(shot, images, audio, lead)
        images, audio = hold_back(shot, images, audio)
        LOGGER.info("Easy H3 Tela Studio：分镜 %d/%d 原片直出，%d 帧，不生成", shot["index"], shot["total"], int(images.shape[0]))
        record = save_outputs(form, images, audio, None)
        finish_film(shot, record, images, form)
        record.update(seed=int(seed), mode=form["mode"], frames=int(images.shape[0]), seconds=round(images.shape[0] / FPS, 2),
                      elapsed=0, size=f"{int(images.shape[2])}×{int(images.shape[1])}", preset="原片直出",
                      first=0, last=0, time=time.strftime("%H:%M"))
        return {"ui": {"tela_studio": [record]}, "result": (images, _some_audio(audio, images, FPS), float(FPS))}

    @staticmethod
    def _save_assets(items, work: Path, form: dict, frames: int, motion: dict | None = None) -> tuple[Assets, float | None]:
        assets = Assets()
        aspect = None
        blur = mask = render = None
        if form["mode"] not in FRAME_MODES and not form["inpaint"].get("on"):
            blur, mask, render = face_render(form, motion)
        for item in items:
            kind, number = card_of(int(item.input_index))
            if kind == "image":
                value = item.value
                if not isinstance(value, torch.Tensor) or value.ndim != 4:
                    raise StudioError(f"图片 {number} 不是有效的图片。")
                assets.images[number] = tn._save_png(value, work / f"picture_{number}.png")
                assets.image_sizes[number] = (int(value.shape[2]), int(value.shape[1]))
            elif kind == "video":
                video_frames, soundtrack = clip_of(item, frames)
                if number == 1 and preset_of(form)["id"] == "remake" and 0 < frames - int(video_frames.shape[0]) < 17:
                    # only the rounding to 17k+5: hold the last frame (Remake refuses a shorter guide)
                    LOGGER.info("Easy H3 Tela Studio：视频 1 有 %d 帧，补最后一帧到 %d 帧（tela 帧数要 17k+5）",
                                int(video_frames.shape[0]), frames)
                    video_frames = pad_frames(video_frames, frames)
                raw = video_frames
                white = white_record = None
                if number == 1 and blur:
                    LOGGER.info("Easy H3 Tela Studio：视频 1 原片的脸做成白模（%s）", render)
                    stage("detect", 0, int(video_frames.shape[0]))
                    video_frames = remake_mode.blur_faces(video_frames, blur, remake_mode.FACE_DETECTOR,
                                                          mask=mask, face_mode=render, progress=stage)
                    stage("assets")
                    white = video_frames
                path = tn._save_video(video_frames, soundtrack, work / f"video_{number}.mp4")
                if white is not None:
                    try:
                        live, record = preview_file("_white")
                        shutil.copyfile(path, live)
                        push("feihou_tela_studio_white", record=record)
                        white_record = record
                    except Exception as error:  # noqa: BLE001 - only the panel preview
                        LOGGER.warning("Easy H3 Tela Studio：白模预览没放出来：%s", error)
                assets.videos[number] = {"path": path, "has_audio": soundtrack is not None, "raw": raw,
                                         "width": int(raw.shape[2]), "height": int(raw.shape[1]), "white": white,
                                         "white_record": white_record}
            elif kind == "audio":
                value = item.value
                if str(item.audio_trim or "").strip():
                    value = easy._trim_reference_audio(value, item.audio_trim)
                if isinstance(value, dict) and isinstance(value.get("waveform"), torch.Tensor):
                    assets.audios[number] = tn._save_audio(value, work / f"audio_{number}.wav")
        if form["mode"] == "fl":
            first = int(form.get("first") or 0)
            if first in assets.image_sizes:
                width, height = assets.image_sizes[first]
                aspect = width / height
        elif 1 in assets.videos:
            aspect = assets.videos[1]["width"] / assets.videos[1]["height"]
        elif assets.image_sizes:
            width, height = assets.image_sizes[min(assets.image_sizes)]
            aspect = None if form["ratio"] == "auto" else width / height
        return assets, aspect


def register_routes() -> bool:
    try:
        from aiohttp import web
        from server import PromptServer
    except Exception:
        return False
    routes = getattr(getattr(PromptServer, "instance", None), "routes", None)
    if routes is None or getattr(register_routes, "_done", False):
        return bool(getattr(register_routes, "_done", False))
    import asyncio

    @routes.get("/feihou_easy_h3/tela/studio/preview/{name}")
    async def _studio_preview(request):
        name = request.match_info.get("name", "")
        path = preview_dir() / name
        if not re.fullmatch(r"[\w.-]+\.(mp4|jpg)", name) or not path.is_file():
            return web.Response(status=404)
        return web.FileResponse(path)

    @routes.post("/feihou_easy_h3/tela/studio/scrub")
    async def studio_scrub(request):
        try:
            body = await request.json()
            data = await asyncio.to_thread(scrub_sprite, _media_file(body))
            return web.json_response({"ok": True, **data})
        except Exception as error:
            return web.json_response({"ok": False, "error": str(error)})

    @routes.post("/feihou_easy_h3/tela/studio/strip")
    async def _studio_strip(request):
        """The film strip and length of a Media video card, for the 视频 1 timeline."""
        try:
            body = await request.json()
            data = await asyncio.to_thread(film_strip, _media_file(body), int(body.get("width") or 600))
        except StudioError as error:
            return web.json_response({"ok": False, "error": str(error)}, status=404)
        except Exception as error:  # noqa: BLE001 - shown on the panel
            return web.json_response({"ok": False, "error": str(error)}, status=500)
        return web.json_response({"ok": True, **data})

    @routes.get("/feihou_easy_h3/tela/studio/catalog")
    async def _studio_catalog(request):
        try:
            data = await asyncio.to_thread(catalog)
        except Exception as error:  # noqa: BLE001 - shown on the panel
            return web.json_response({"ok": False, "error": str(error)}, status=500)
        return web.json_response({"ok": True, "catalog": data})

    @routes.post("/feihou_easy_h3/tela/studio/save")
    async def _studio_save(request):
        """Copy a temp preview into output (for results made with 自动保存 off)."""
        try:
            body = await request.json()
            name = Path(str(body.get("filename") or "")).name
            sub = str(body.get("subfolder") or "").replace("\\", "/").strip("/")
            temp = Path(folder_paths.get_temp_directory()).resolve()
            src = (temp / sub / name).resolve()
            if temp not in src.parents or src.suffix.lower() != ".mp4" or not src.is_file():
                return web.json_response({"ok": False, "error": "预览文件不在了，重新生成一次。"}, status=404)
            prefix = expand_prefix(str(body.get("prefix") or "EasyH3_TelaStudio/video")).replace("\\", "/").strip("/")
            folder, base, counter, subfolder, _ = folder_paths.get_save_image_path(prefix, folder_paths.get_output_directory(), 1, 1)
            os.makedirs(folder, exist_ok=True)
            filename = f"{base}_{counter:05}_.mp4"
            await asyncio.to_thread(shutil.copy2, src, Path(folder) / filename)
        except Exception as error:  # noqa: BLE001 - shown on the panel
            return web.json_response({"ok": False, "error": str(error)}, status=500)
        return web.json_response({"ok": True, "file": {"filename": filename, "subfolder": subfolder, "type": "output"}})

    @routes.post("/feihou_easy_h3/tela/studio/md_plan")
    async def _studio_md_plan(request):
        try:
            body = await request.json()
            data = await asyncio.to_thread(md_plan, str(body.get("text") or ""))
        except Exception as error:  # noqa: BLE001 - shown on the panel
            return web.json_response({"ok": False, "error": str(error)}, status=500)
        return web.json_response({"ok": True, **data})

    @routes.post("/feihou_easy_h3/tela/studio/fill_preview")
    async def _studio_fill_preview(request):
        try:
            body = await request.json()
            data = await asyncio.to_thread(preview_fill, body.get("form") or {}, body.get("cards") or {}, bool(body.get("remake")))
        except Exception as error:  # noqa: BLE001 - shown on the panel
            return web.json_response({"ok": False, "error": str(error)}, status=500)
        return web.json_response({"ok": True, **data})

    @routes.post("/feihou_easy_h3/tela/studio/cuts")
    async def _studio_cuts(request):
        """Hard cuts of a Media video card (input / output / temp files only)."""
        try:
            body = await request.json()
            kind = str(body.get("type") or "input")
            roots = {"input": folder_paths.get_input_directory(), "output": folder_paths.get_output_directory(),
                     "temp": folder_paths.get_temp_directory()}
            if kind not in roots:
                return web.json_response({"ok": False, "error": "不认识的文件位置"}, status=400)
            root = Path(roots[kind]).resolve()
            sub = str(body.get("subfolder") or "").replace("\\", "/").strip("/")
            path = (root / sub / Path(str(body.get("filename") or "")).name).resolve()
            if root not in path.parents or not path.is_file():
                return web.json_response({"ok": False, "error": "找不到这段视频"}, status=404)
            data = await asyncio.to_thread(detect_cuts, path)
        except Exception as error:  # noqa: BLE001 - shown on the panel
            return web.json_response({"ok": False, "error": str(error)}, status=500)
        return web.json_response({"ok": True, **data})

    register_routes._done = True
    return True
