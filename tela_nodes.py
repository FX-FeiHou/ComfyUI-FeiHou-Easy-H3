"""Easy H3 Tela nodes: run motion transfer / person replacement on the tela engine.

Two new nodes, the old ones stay as they are:

* **H3 Tela 模型** (FeiHouEasyH3TelaModels) replaces the Loader: it only names
  the model files and the tela settings, nothing is loaded into ComfyUI.  Its
  h3_bundle feeds the usual Setup, which then only resolves the shot md and the
  media (no text encoding, no VAE).
* **H3 动作迁移·Tela** (FeiHouEasyH3TelaMotion) replaces 动作迁移分段 + the
  samplers + 动作迁移收束: each run takes one md block, hands its source
  video (after the face blur / white model of H3动作迁移预处理), pictures,
  audio and prompt to ``tela serve`` over /v1/videos, and outputs the block like
  动作迁移收束 does (images / audio / series_latent for Video Combine V2), then
  queues the next block.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import shutil
import time
import uuid
from pathlib import Path

import torch

import folder_paths

from . import motion_transfer as mt
from . import nodes as easy
from . import remake as remake_mode
from . import tela_client, tela_runtime, tela_settings, timed_prompt
from .production_pack import SHOT_TYPE
from .shot_prompts import load_tail

LOGGER = logging.getLogger(__name__)

AUTO = "自动"
SAMPLERS = [AUTO, "euler", "piflow", "res_multistep", "res_2s", "er_sde", "euler_ancestral", "dpmpp_2m",
            "dpmpp_2m_sde", "dpmpp_3m_sde", "lcm"]
SPARK_ON, SPARK_OFF = "开", "关"
OFF = "关闭"
REMAKE_KNOTS = ",".join(f"{value:g}" for value in remake_mode.SWAP_SIGMAS)
OUTPUT_CRF = 8


def _files(category: str) -> list[str]:
    try:
        return sorted(folder_paths.get_filename_list(category))
    except Exception:  # pragma: no cover - unknown category
        return []


def text_encoder_args(value) -> list[str]:
    """``--text-encoder`` for the node's choice. 自动 leaves it to tela, which only looks at the first level of
    models/text_encoders; an H3 encoder in a subfolder (or another models folder) is passed by its path."""
    if str(value or AUTO) != AUTO:
        return ["--text-encoder", tela_client.tela_path(_full("text_encoders", str(value)))]
    names = [name for name in _files("text_encoders") if "qwen3vl" in name.lower() and "h3" in name.lower()]
    if not names:
        return []
    top = (Path(folder_paths.models_dir) / "text_encoders").resolve()
    paths = [Path(folder_paths.get_full_path("text_encoders", name) or "") for name in names]
    if any(path.is_file() and path.resolve().parent == top for path in paths):
        return []
    paths = [path for path in paths if path.is_file()]
    if not paths:
        return []
    best = sorted(paths, key=lambda path: ("int8_convrot" not in path.name.lower(), path.name.lower()))[0]
    return ["--text-encoder", tela_client.tela_path(str(best))]


VAE_FP16 = "minimax_h3_video_vae_fp16.safetensors"
VAE_INT8 = "minimax_h3_video_vae_int8_convrot.safetensors"


def _subfolder_file(category: str, filename: str) -> str | None:
    """The full path of ``filename`` when ComfyUI has it in a subfolder (or another models folder) but not on the
    first level of models/<category>, where tela looks for it by name; else None."""
    if (Path(folder_paths.models_dir) / category / filename).is_file():
        return None
    for name in _files(category):
        if name.replace("\\", "/").rsplit("/", 1)[-1] == filename:
            path = folder_paths.get_full_path(category, name)
            if path and Path(path).is_file():
                return path
    return None


def vae_path_args(decode: str = "") -> list[str]:
    """``--video-vae`` / ``--video-vae-decode`` for H3 video VAEs that sit in a subfolder of models/vae (tela only
    looks at the first level). Goes before any ``--quant vae-video-dec`` so that one keeps its precision."""
    args = []
    encoder = _subfolder_file("vae", VAE_FP16)
    if encoder:
        args += ["--video-vae", tela_client.tela_path(encoder)]
    fp16_only = decode in ("", AUTO, "auto") and not _has_vae(VAE_INT8) and _has_vae(VAE_FP16)
    decoder = _subfolder_file("vae", VAE_FP16 if decode == "fp16" or fp16_only else VAE_INT8)
    if decoder:
        args += ["--video-vae-decode", tela_client.tela_path(decoder)]
    if fp16_only:  # tela decodes with the int8 file by default; only the fp16 one is here
        args += ["--quant", "vae-video-dec=fp16"]
    return args


def _has_vae(filename: str) -> bool:
    return (Path(folder_paths.models_dir) / "vae" / filename).is_file() or _subfolder_file("vae", filename) is not None


def _full(category: str, name: str) -> str:
    path = folder_paths.get_full_path(category, name)
    if not path:
        raise ValueError(f"找不到模型文件 {category}/{name}，请刷新节点或检查 models 文件夹。")
    return path


class TelaBundle(easy.MiniMaxH3Bundle):
    """An h3_bundle that loads nothing: Setup only resolves the shot md and the media with it."""

    def model_for(self, kind: str):
        return None

    def release_residual_second_sampling_model(self) -> None:
        return None


def _default_checkpoint(choices: list[str]) -> str:
    for pattern in (r"fl2va.*pruned", r"ref2va.*pruned", r"pruned", r"minimax_h3"):
        for name in choices:
            if re.search(pattern, name, re.I) and "image" not in name.lower():
                return name
    return choices[0] if choices else ""


class FeiHouEasyH3TelaModels:
    """Model files and engine settings for the Tela nodes; replaces the Loader in a Tela workflow."""

    CATEGORY = "FeiHou Easy H3/Tela"
    FUNCTION = "load"
    RETURN_TYPES = ("MINIMAX_H3_BUNDLE",)
    RETURN_NAMES = ("h3_bundle",)
    DESCRIPTION = (
        "Tela 模型：给「动作迁移·Tela」用的模型和 tela 引擎设置，代替 Loader 接到 Setup。这里不在 ComfyUI 里加载任何模型，"
        "由 tela 后台自己加载（显存里只有一份）。节点上能看到 tela 引擎状态；tela 用 H3-tela Studio 自带的那份（带采样预览）。"
        "tela 程序位置、显存预算、用哪块显卡等跟机器有关的设置在 ComfyUI 设置 → FeiHou Easy H3 → Tela 引擎。"
    )

    @classmethod
    def INPUT_TYPES(cls):
        models = _files("diffusion_models")
        encoders = [name for name in _files("text_encoders") if "qwen3vl" in name.lower() and "h3" in name.lower()]
        return {
            "required": {
                "checkpoint": (models or [""], {"default": _default_checkpoint(models),
                    "tooltip": "主模型（models/diffusion_models）。tela 要剪枝版 *_pruned_*（如 minimax_h3_fl2va_pruned_int8_convrot）。"
                               "人物替换选 tela 原生的 viggle_remake_swap_pruned_int8_convrot（Remake 已合进主模型，不用再挂 LoRA）；"
                               "也可以用普通剪枝底模，再在 lora_stack 挂 viggle_remake 的 LoRA。"}),
                "text_encoder": ([AUTO] + encoders, {"default": AUTO,
                    "tooltip": "文本编码器（H3 的 qwen3vl_32b）。自动：tela 在 models/text_encoders 里自己找，放在子文件夹里的也能找到。"}),
                "vae_encode": ([AUTO, "int8", "fp16"], {"default": AUTO,
                    "tooltip": "参考视频编码用的视频 VAE。tela 按标准文件名在 models/vae 里找（minimax_h3_video_vae_int8_convrot / _fp16）。"
                               "自动：只有 fp16 文件时用 fp16，否则 tela 默认。"}),
                "spark": ([SPARK_ON, SPARK_OFF], {"default": SPARK_ON,
                    "tooltip": "Spark 稀疏注意力：长视频明显更快，画质基本不变。出问题时关掉对比。"}),
                # Kept (hidden) for old workflows: a value saved here wins over ComfyUI 设置.
                "vram_budget": ("STRING", {"default": AUTO,
                    "tooltip": "旧工作流兼容：显存预算改在 ComfyUI 设置 → FeiHou Easy H3 → Tela 引擎。这里不是「自动」时优先用这里的。"}),
                "tela_path": ("STRING", {"default": "",
                    "tooltip": "旧工作流兼容：tela 程序位置改在 ComfyUI 设置 → FeiHou Easy H3 → Tela 引擎。这里有值且这台电脑上存在时优先用它。"}),
            },
            "optional": {
                "lora_stack": (easy.LORA_STACK_TYPE, {"tooltip":
                    "可选，接「LoRA 堆叠」：普通底模做人物替换时挂 viggle_remake_swap 的 LoRA（强度 1）。旁路 / 常规的开关对 tela 不起作用。"
                    "主模型已经是 viggle_remake_swap_pruned 时不要再挂。"}),
            },
        }

    @classmethod
    def VALIDATE_INPUTS(cls, checkpoint="", **_kwargs):
        if not str(checkpoint or "").strip():
            return "models/diffusion_models 里没有主模型。"
        return True

    def load(self, checkpoint, text_encoder=AUTO, vae_encode=AUTO, spark=SPARK_ON, vram_budget=AUTO,
             tela_path="", lora_stack=None):
        loras = tuple((str(name), float(strength)) for name, strength, *_rest in easy._normalize_lora_stack(lora_stack or ()))
        config = {"checkpoint": str(checkpoint), "text_encoder": str(text_encoder), "vae_encode": str(vae_encode),
                  "spark": str(spark), "vram_budget": str(vram_budget or AUTO).strip() or AUTO,
                  "tela_path": str(tela_path or "").strip(), "loras": loras}
        bundle = TelaBundle(fl2va_model_name=str(checkpoint), ref2va_model_name=str(checkpoint), clip_name="",
                            video_vae_name="", audio_vae_name="", clip=None, video_vae=None, audio_vae=None,
                            lora_stack=tuple((name, strength, False) for name, strength in loras))
        bundle.tela = config
        LOGGER.info("Easy H3 Tela：主模型 %s%s", checkpoint, "".join(f" + {name}:{strength:g}" for name, strength in loras))
        return (bundle,)


def preview_flag() -> str:
    """``--preview`` for tela serve: the TAEH3 decoder from vae_approx / vae when there is one (clear previews),
    else ``on`` (tela looks in its model folder and falls back to a rough colour preview; it never downloads)."""
    for kind in ("vae_approx", "vae"):
        for name in ("taeh3_decoder_int8.safetensors", "taeh3.safetensors"):
            try:
                path = folder_paths.get_full_path(kind, name)
            except Exception:  # noqa: BLE001 - an unknown folder kind on an old ComfyUI
                path = None
            if path:
                return tela_client.tela_path(path)
    return "on"


def _server_args(config: dict) -> tuple[list[str], dict, tuple]:
    """(``tela serve`` flags, extra environment, the profile that decides a restart) for the model config."""
    args = ["--models", tela_client.tela_path(folder_paths.models_dir),
            "--checkpoint", tela_client.tela_path(_full("diffusion_models", config["checkpoint"])), "--lora", "none"]
    for name, strength in config["loras"]:
        args += ["--lora", f"{tela_client.tela_path(_full('loras', name))}:{strength:g}"]
    args += text_encoder_args(config["text_encoder"])
    args += vae_path_args()
    encode = config.get("vae_encode", AUTO)
    if encode == AUTO:
        vaes = {name.replace("\\", "/").rsplit("/", 1)[-1] for name in _files("vae")}
        if "minimax_h3_video_vae_fp16.safetensors" in vaes and "minimax_h3_video_vae_int8_convrot.safetensors" not in vaes:
            encode = "fp16"
    if encode in ("int8", "fp16"):
        args += ["--quant", f"vae-video-enc={encode}"]
    args += ["--spark", "off" if config["spark"] == SPARK_OFF else "on", "--preview", "off", "--crf", str(OUTPUT_CRF)]
    machine, env = tela_settings.serve_args(vram_budget=config.get("vram_budget", ""))
    args += machine
    return args, env, (*args, *sorted(env.items()))


# ---------------------------------------------------------------- media files for tela

def _save_png(image: torch.Tensor, path: Path) -> str:
    import numpy as np
    from PIL import Image

    array = (image[0, ..., :3].detach().float().cpu().clamp(0, 1).numpy() * 255).round().astype(np.uint8)
    Image.fromarray(array).save(path)
    return str(path)


def _save_video(frames: torch.Tensor, audio, path: Path) -> str:
    from fractions import Fraction

    from comfy_api.latest import InputImpl, Types

    video = InputImpl.VideoFromComponents(Types.VideoComponents(
        images=frames.float().clamp(0, 1).cpu(), audio=audio, frame_rate=Fraction(24, 1)))
    video.save_to(str(path), format=Types.VideoContainer.MP4, codec=Types.VideoCodec.H264)
    return str(path)


def _save_audio(audio, path: Path) -> str:
    import wave

    import numpy as np

    waveform = audio["waveform"][0].detach().float().cpu().clamp(-1, 1)
    rate = int(audio.get("sample_rate") or 48000)
    data = (waveform.transpose(0, 1).numpy() * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as handle:
        handle.setnchannels(int(waveform.shape[0]))
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(data.tobytes())
    return str(path)


def read_video(path: str | Path) -> tuple[torch.Tensor, dict | None, float]:
    """(uint8 frames [N, H, W, 3], audio {"waveform", "sample_rate"} or None, fps) of tela's mp4."""
    import av
    import numpy as np

    frames = []
    with av.open(str(path)) as container:
        stream = container.streams.video[0]
        fps = float(stream.average_rate or 24)
        for frame in container.decode(stream):
            frames.append(torch.from_numpy(frame.to_ndarray(format="rgb24")))
    audio = None
    with av.open(str(path)) as container:
        if container.streams.audio:
            stream = container.streams.audio[0]
            rate = int(stream.rate or 48000)
            layout = "stereo" if (stream.channels or 2) >= 2 else "mono"
            resampler = av.AudioResampler(format="fltp", layout=layout, rate=rate)
            parts = []
            for frame in container.decode(stream):
                for converted in resampler.resample(frame):
                    parts.append(converted.to_ndarray())
            for converted in resampler.resample(None):
                parts.append(converted.to_ndarray())
            if parts:
                waveform = torch.from_numpy(np.concatenate(parts, axis=1).astype(np.float32))
                audio = {"waveform": waveform.unsqueeze(0), "sample_rate": rate}
    if not frames:
        raise tela_client.TelaError(f"tela 输出的视频没有画面：{path}")
    return torch.stack(frames), audio, fps


def _renumber_pictures(prompt: str, labels: dict | None, order: list[int]) -> str:
    """<Picture label> -> <Picture position in the refs> when a block keeps pictures under their own numbers."""
    if not labels:
        return prompt
    mapping = {labels[index]: position for position, index in enumerate(order, start=1) if index in labels}
    if all(old == new for old, new in mapping.items()):
        return prompt
    return re.sub(r"<Picture\s+(\d+)>", lambda m: f"<Picture {mapping.get(int(m.group(1)), int(m.group(1)))}>", prompt)


def _segmentation(shot: dict) -> tuple[int, int] | None:
    """tela window (frames, overlap) from the block's @segment; None = one pass over the block."""
    written = shot.get("segmentation") if isinstance(shot, dict) else None
    if not written:
        return None
    mode = written.get("mode")
    if mode == mt.SEGMENTATION_CONTEXT:
        frames = mt._grid_frames(mt._window_frames(written.get("segment_frames", "345")))
        overlap = int(mt.context_windows.LEGACY_OVERLAPS.get(str(written.get("overlap_frames", "73")),
                                                             str(written.get("overlap_frames", "73"))))
        return frames, overlap
    if mode == mt.SEGMENTATION_CHAIN:
        return (mt._grid_frames(mt._window_frames(written.get("segment_frames", mt.SEGMENT_FRAME_DEFAULT))),
                int(written.get("overlap_frames", 22)))
    return None


# ---------------------------------------------------------------- the node

class FeiHouEasyH3TelaMotion:
    """One md block per run on tela: person replacement (Remake) or motion transfer, output like 动作迁移收束."""

    CATEGORY = "FeiHou Easy H3/Tela"
    FUNCTION = "run"
    OUTPUT_NODE = True
    RETURN_TYPES = ("IMAGE", "AUDIO", "AUDIO", "LATENT", "FLOAT")
    RETURN_NAMES = ("images", "audio", "generated_audio", "series_latent", "fps")
    DESCRIPTION = (
        "动作迁移·Tela：用 tela 引擎跑人物替换 / 动作迁移，代替「动作迁移分段 + 采样器 + 动作迁移收束」。"
        "每次运行跑分镜 md 的一块：参考视频 1（先按「H3动作迁移预处理」做脸部模糊 / 白模）、参考图、音频和提示词交给 tela 后台，"
        "长块用 tela 自己的上下文窗口一次跑完（窗口按 md 的 @segment），跑完自动排下一块；输出和「动作迁移收束」一样，接 Video Combine V2。"
        "Setup 的 h3_bundle 要接「Tela 模型」。"
    )

    @classmethod
    def INPUT_TYPES(cls):
        upscalers = _files("latent_upscale_models")
        return {
            "required": {
                "h3_context": ("MINIMAX_H3_CONTEXT", {"tooltip": "接「H3动作迁移预处理」或 Setup 的 h3_context（Setup 的 h3_bundle 要接「Tela 模型」）。"}),
                "shot_prompts": (SHOT_TYPE, {"forceInput": True, "tooltip": "接「分镜提示词」的 production_shot（和 Setup 接同一个输出）。"}),
                "seed": ("INT", {"default": 0, "min": 0, "max": 0xFFFFFFFF, "control_after_generate": True}),
                "sampler": (SAMPLERS, {"default": AUTO,
                    "tooltip": "动作迁移的采样器。自动：tela 默认。人物替换（Remake）固定用 euler + Remake 的 6 步曲线，这里不起作用。"}),
                "steps": ("INT", {"default": 0, "min": 0, "max": 100,
                    "tooltip": "动作迁移的步数，0 = tela 默认。人物替换不起作用。"}),
                "cfg": ("FLOAT", {"default": 1.0, "min": 1.0, "max": 10.0, "step": 0.1, "round": 0.01,
                    "tooltip": "动作迁移的 CFG。tela 的上下文窗口只支持 1，块比一个窗口长时自动用 1。人物替换固定 1。"}),
                "second_pass": ([OFF] + upscalers, {"default": OFF,
                    "tooltip": "latent 二采：选 models/latent_upscale_models 里的 H3 放大模型，tela 一采后放大再精修。人物替换（Remake）不能用（tela 不支持）。"}),
                "second_scale": ("FLOAT", {"default": 1.5, "min": 1.0, "max": 2.0, "step": 0.05,
                    "tooltip": "二采放大倍数。"}),
                "second_denoise": ("FLOAT", {"default": 0.55, "min": 0.05, "max": 1.0, "step": 0.05,
                    "tooltip": "二采重采强度（denoise）。"}),
                "audio_output": ([mt.AUDIO_AUTO, mt.AUDIO_SOURCE, mt.AUDIO_GENERATED], {"default": mt.AUDIO_AUTO,
                    "tooltip": "audio 输出：自动按 md 的 @sound（没写用原声）；也可固定原声 / 生成音频。"}),
                "auto_queue": ("BOOLEAN", {"default": True, "label_on": "自动排队下一块", "label_off": "手动排队"}),
                "color_match": ("BOOLEAN", {"default": False, "label_on": "颜色匹配原片", "label_off": "不调色",
                    "tooltip": "和「动作迁移收束」的颜色匹配一样：按原片背景修正整体偏色。"}),
                "color_match_strength": ("FLOAT", {"default": 1.0, "min": 0.0, "max": 1.0, "step": 0.05}),
                "release_vram": ("BOOLEAN", {"default": False, "label_on": "每块跑完释放显存", "label_off": "保持模型（快）",
                    "tooltip": "保持：tela 后台一直占着显存，下一块马上开跑。释放：每块跑完让 tela 让出显存（后台不关，下次约 1 秒恢复），"
                               "同时要用 ComfyUI 跑别的工作流时打开。"}),
            },
            "hidden": {"prompt": "PROMPT", "unique_id": "UNIQUE_ID"},
        }

    @classmethod
    def IS_CHANGED(cls, **_kwargs):
        return float("nan")  # one block per run

    def run(self, h3_context, shot_prompts, seed=0, sampler=AUTO, steps=0, cfg=1.0, second_pass=OFF, second_scale=1.5,
            second_denoise=0.55, audio_output=mt.AUDIO_AUTO, auto_queue=True, color_match=False,
            color_match_strength=1.0, release_vram=False, prompt=None, unique_id=None):
        if not isinstance(h3_context, easy.MiniMaxH3Context):
            raise ValueError("h3_context 要接「H3动作迁移预处理」或 Setup 的 h3_context。")
        builder = getattr(h3_context, "segment_builder", None)
        shot = shot_prompts.get("motion") if isinstance(shot_prompts, dict) else None
        if builder is None or not isinstance(shot, dict):
            raise ValueError("动作迁移·Tela 要接「分镜提示词」，Setup 选「参考生视频」，并重新运行 Setup。")
        config = _bundle_config(h3_context, builder)
        shot = mt.follow_video(shot, int(getattr(builder, "source_frames", 0) or 0) > 0)
        fps = float(mt.h3.FPS)
        video, _audio = mt._split_av(h3_context.latent["samples"])
        width, height = int(video.shape[-1]) * mt.VAE_DOWNSAMPLE, int(video.shape[-2]) * mt.VAE_DOWNSAMPLE
        if shot.get("passthrough"):
            result = _passthrough(builder, shot, width, height, fps, audio_output, auto_queue)
        else:
            result = _render_block(h3_context, builder, shot, config, width, height, fps, int(seed), str(sampler),
                                   int(steps), float(cfg), str(second_pass), float(second_scale), float(second_denoise),
                                   audio_output, bool(auto_queue), bool(color_match), float(color_match_strength),
                                   bool(release_vram))
        info = result["ui"]["feihou_motion"][0]
        if info.get("next"):
            info["queued"] = mt._queue_next_run(info)
        return result


def _bundle_config(h3_context, builder) -> dict:
    raw = getattr(builder, "raw", None)
    config = raw.get("tela") if isinstance(raw, dict) else None
    if not isinstance(config, dict):
        raise ValueError("Setup 的 h3_bundle 要接「Tela 模型」节点（不是 Loader），改好后重新运行。")
    return config


def _passthrough(builder, shot, width, height, fps, audio_output, auto_queue):
    """「原片直出」block: no generation, the source frames (as 动作迁移收束 does)."""
    block, blocks = int(shot.get("block") or 1), int(shot.get("blocks") or 1)
    series, fingerprint = str(shot.get("series") or ""), str(shot.get("fingerprint") or "")
    block_start, block_frames = int(shot.get("start_frame") or 0), int(shot.get("frames") or 0)
    run = mt._RUN
    same = run.get("mode") == "block" and run.get("fingerprint") == fingerprint and run.get("series") == series
    carried = run.get("tail") if same and int(run.get("block") or 0) == block - 1 else None
    run.clear()
    run.update(mode="block", fingerprint=fingerprint, block=block, series=series, segment=0, tail=carried,
               images=[], audio=[])
    state = {"run": run, "mode": "block", "passthrough": True, "index": 0, "count": 1, "skip": 0,
             "sound": str(shot.get("sound") or ""), "keep": block_frames, "overlap": 0, "block": block,
             "blocks": blocks, "series": series, "is_last": bool(shot["is_last"]) if "is_last" in shot else block >= blocks,
             "fingerprint": fingerprint, "block_start": block_start, "block_frames": block_frames,
             "source_frames": builder.source_frames, "source_audio": builder.source_audio,
             "source_window": getattr(builder, "source_window", None), "fps": fps, "width": width, "height": height}
    audio_output = mt.FeiHouEasyH3MotionCollect._block_audio_output(state, audio_output)
    return mt.FeiHouEasyH3MotionCollect._collect_passthrough(state, audio_output, auto_queue)


def _render_block(h3_context, builder, shot, config, width, height, fps, seed, sampler, steps, cfg, second_pass,
                  second_scale, second_denoise, audio_output, auto_queue, color_match, color_match_strength,
                  release_vram):
    raw = builder.raw
    block, blocks = int(shot.get("block") or 1), int(shot.get("blocks") or 1)
    series, fingerprint = str(shot.get("series") or ""), str(shot.get("fingerprint") or "")
    block_start, block_frames = int(shot.get("start_frame") or 0), int(shot.get("frames") or 0)
    if block_frames < 1:
        raise ValueError("分镜提示词：本块的帧数无效，请检查 md 的 @range。")
    continues = bool(shot.get("continue")) or bool(shot.get("relay"))
    if shot.get("relay"):
        LOGGER.info("Easy H3 Tela：分镜 %d 写了 @relay，tela 没有 latent 接续，按 @continue 用上一块最后一帧接上", block)
    # @transition crossfade: render that many frames early, Collect's helper blends them in.
    lead = min(int(shot.get("crossfade") or 0), block_start) if not continues else 0
    start, count = block_start - lead, block_frames + lead
    frames_out = mt._ceil_grid(count)

    preprocess = getattr(h3_context, "motion_preprocess", None)
    talk = shot.get("video") is False
    remake = mt._block_mode(preprocess, shot) == mt.MODE_SWAP and not talk
    face_blur, face_detector = mt._block_face_blur(preprocess, shot)
    if talk:
        face_blur = None
    elif face_blur and not remake:
        face_blur = mt._native_face_blur(face_blur, shot)
    face_people = face_render = None
    if face_blur:
        face_render = mt._block_face_render(preprocess, shot)
        if isinstance(preprocess, dict) and preprocess.get("face_device"):
            remake_mode.set_device(preprocess["face_device"])
        face_people = mt._block_people(builder, shot, face_detector, mt._preprocess_recognizer(preprocess))
    if remake and not _has_remake(config):
        LOGGER.warning("Easy H3 Tela：分镜 %d 是人物替换（Remake），但主模型和 LoRA 都不是 viggle_remake："
                       "换人效果会很差。「Tela 模型」选 viggle_remake_swap_pruned_int8_convrot，或挂 Remake LoRA", block)
    if remake and second_pass != OFF:
        LOGGER.info("Easy H3 Tela：人物替换（Remake）不能用 latent 二采（tela 不支持），本块不做二采")
        second_pass = OFF

    work = tela_client.work_root() / f"job_{time.strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}"
    work.mkdir(parents=True, exist_ok=True)
    try:
        spec = _build_spec(raw, builder, shot, work, start, count, frames_out, width, height, seed, remake, talk,
                           face_blur, face_detector, face_people, face_render, sampler, steps, cfg, second_pass,
                           second_scale, second_denoise, continues, lead, series, block)
        exe, info, source = tela_runtime.resolve(config.get("tela_path", ""))
        args, env, profile = _server_args(config)
        LOGGER.info("Easy H3 Tela：分镜 %d/%d，%s，原片帧 %d-%d（%d 帧，生成 %d 帧），%dx%d，tela %s（%s）",
                    block, blocks, "人物替换（Remake）" if remake else ("口播（无参考视频）" if talk else "动作迁移"),
                    start, start + count - 1, count, frames_out, width, height, info["version"], source)
        server = tela_client.SERVER
        server.ensure(exe, args, (str(exe), *profile), env, tela_settings.load()["port"])
        progress = _progress_bar()
        output = work / "tela_out.mp4"
        started = time.monotonic()
        server.render_video(spec, output, progress)
        LOGGER.info("Easy H3 Tela：分镜 %d 生成完成（%.0f 秒）", block, time.monotonic() - started)
        frames_u8, generated, _fps = read_video(output)
        if release_vram:
            server.free()
    finally:
        shutil.rmtree(work, ignore_errors=True)

    if int(frames_u8.shape[0]) < count:
        LOGGER.warning("Easy H3 Tela：tela 输出 %d 帧，少于本块 %d 帧，末尾用最后一帧补齐", int(frames_u8.shape[0]), count)
        pad = frames_u8[-1:].repeat(count - int(frames_u8.shape[0]), 1, 1, 1)
        frames_u8 = torch.cat([frames_u8, pad])
    frames = frames_u8[:count].float().div_(255)
    if generated is not None:
        generated = mt._audio_slice(generated, 0, count, fps)
    return _collect(builder, shot, frames, generated, fps, lead, audio_output, auto_queue, color_match,
                    color_match_strength, block, blocks, series, fingerprint, start, count)


def _upscaler_name(name: str) -> str:
    """/v1/videos takes the latent upscaler as a bare file name, looked up in <models>/latent_upscale_models."""
    path = Path(_full("latent_upscale_models", name))
    expected = Path(folder_paths.models_dir) / "latent_upscale_models" / path.name
    if not expected.is_file() or not os.path.samefile(expected, path):
        raise ValueError(f"二采模型要直接放在 {expected.parent}（不能在子文件夹或别的模型目录），tela 只在那里找：{name}")
    return path.name


def _has_remake(config: dict) -> bool:
    names = [config.get("checkpoint", "")] + [name for name, _strength in config.get("loras", ())]
    return any("remake" in str(name).lower() for name in names)


def _build_spec(raw, builder, shot, work, start, count, frames_out, width, height, seed, remake, talk, face_blur,
                face_detector, face_people, face_render, sampler, steps, cfg, second_pass, second_scale, second_denoise,
                continues, lead, series, block) -> dict:
    items = list(raw.get("items") or ())
    end = int(shot.get("start_frame") or 0) + int(shot.get("frames") or 0)
    windowed = easy._window_reference_items(items, start, frames_out, end=end, soundtrack=True)
    pictures = [item for item in windowed if item.media_type == "image"]
    videos = [] if talk else [item for item in windowed if item.media_type == "video"]
    audios = [item for item in windowed if item.media_type == "audio"]

    picture_refs = []
    for number, item in enumerate(pictures, start=1):
        if not isinstance(item.value, torch.Tensor) or item.value.ndim != 4:
            raise ValueError("参考图要是 IMAGE。")
        picture_refs.append(_save_png(item.value, work / f"picture_{number}.png"))
    video_refs = []
    for number, item in enumerate(videos, start=1):
        frames, soundtrack, _fps = easy._video_parts(item.value)
        frames = easy.media_options.as_float_frames(frames)
        if number == 1:
            if remake:
                frames = remake_mode.cover(frames, width, height)
            if face_blur:
                frames = remake_mode.blur_faces(frames, face_blur, face_detector, people_key=face_people,
                                                **remake_mode.render_options(face_render))
        video_refs.append(_save_video(frames, soundtrack, work / f"video_{number}.mp4"))
        if remake:
            break  # Remake edits reference video 1 only
    audio_refs = [] if remake else [_save_audio(item.value, work / f"audio_{number}.wav")
                                    for number, item in enumerate(audios, start=1)
                                    if isinstance(item.value, dict) and isinstance(item.value.get("waveform"), torch.Tensor)]

    text = timed_prompt.strip_time_tags(str(raw.get("prompt") or ""))
    text = _renumber_pictures(text, raw.get("picture_labels"), [item.input_index for item in pictures])
    if not text.strip():
        raise ValueError(f"分镜 {block} 没有提示词。")
    if remake:
        if not video_refs:
            raise ValueError("人物替换（Remake）需要参考视频 1（要替换人物的原视频）。")
        if not picture_refs:
            raise ValueError("人物替换（Remake）需要至少一张人物图。")
        refs = [tela_client.tela_path(video_refs[0])] + [tela_client.tela_path(path) for path in picture_refs]
    else:
        refs = [tela_client.tela_path(path) for path in picture_refs + video_refs + audio_refs]
    spec = {"prompt": text, "refs": refs, "frames": int(frames_out), "width": int(width), "height": int(height),
            "seed": int(seed), "crf": OUTPUT_CRF}
    options = []
    sound = str(shot.get("sound") or "")
    if video_refs:
        spec["audio"] = "generate" if sound == "generated" else "forced"
    elif len(audio_refs) == 1:
        spec["audio"] = "forced"
    else:
        spec["audio"] = "generate"
    if remake:
        spec.update(sampler="euler", cfg=1.0)
        options += ["remake=on", f"keyframe-until={remake_mode.KEYFRAME_UNTIL:g}", f"knots={REMAKE_KNOTS}"]
    else:
        if sampler != AUTO:
            spec["sampler"] = sampler
        if steps > 0:
            spec["steps"] = int(steps)
        spec["cfg"] = float(cfg)
    window = _segmentation(shot)
    if window and frames_out > window[0]:
        spec["window_frames"], spec["window_overlap"] = int(window[0]), int(window[1])
        if float(spec.get("cfg", 1.0)) > 1.0:
            LOGGER.info("Easy H3 Tela：tela 的上下文窗口只支持 CFG 1，本块 CFG %.1f 改为 1", float(spec["cfg"]))
            spec["cfg"] = 1.0
        LOGGER.info("Easy H3 Tela：本块 %d 帧，按窗口 %d / 重叠 %d 一次跑完", frames_out, window[0], window[1])
    first = None
    if not remake and not lead:
        if continues:
            tail = load_tail(series, block - 1)
            if tail is not None and int(getattr(tail, "shape", (0,))[0]):
                first = tail[-1:]
                LOGGER.info("Easy H3 Tela：分镜 %d 接上一块（@continue），用上一块最后一帧作首帧", block)
            else:
                LOGGER.warning("Easy H3 Tela：分镜 %d 写了 @continue，但找不到上一块的尾帧，从头生成", block)
        elif getattr(builder, "first_frame", None) is not None:
            first = builder.first_frame
            LOGGER.info("Easy H3 Tela：分镜 %d 用 @first 首帧图", block)
    if first is not None:
        spec["first_frame"] = tela_client.tela_path(_save_png(first.float()[:1] if first.dtype != torch.uint8
                                                              else first[:1].float().div(255), work / "first_frame.png"))
    if second_pass != OFF:
        options.append(f"latent-upscaler={_upscaler_name(second_pass)}:x{second_scale:g}:denoise={second_denoise:g}")
        LOGGER.info("Easy H3 Tela：latent 二采 %s ×%g，denoise %g", second_pass, second_scale, second_denoise)
    if options:
        spec["options"] = options
    return spec


def _progress_bar():
    try:
        import comfy.utils

        bar = comfy.utils.ProgressBar(100)
    except Exception:  # pragma: no cover
        return None

    def update(percent: int) -> None:
        bar.update_absolute(max(0, min(100, int(percent))), 100)

    return update


def _collect(builder, shot, frames, generated, fps, lead, audio_output, auto_queue, color_match, color_match_strength,
             block, blocks, series, fingerprint, start, count):
    """The rendered block (lead included) through 动作迁移收束's own finishing steps."""
    run = mt._RUN
    same = run.get("mode") == "block" and run.get("fingerprint") == fingerprint and run.get("series") == series
    carried = run.get("tail") if same and int(run.get("block") or 0) == block - 1 else None
    run.clear()
    run.update(mode="block", fingerprint=fingerprint, block=block, series=series, segment=0, tail=carried,
               images=[], audio=[])
    overlap = mt.CONTEXT_CHAIN_OVERLAP
    state = {"run": run, "mode": "block", "index": 0, "count": 1, "skip": 0,
             "sound": str(shot.get("sound") or ""), "crossfade_lead": lead,
             "crossfade_next": int(shot.get("crossfade_next") or 0), "keep": count, "overlap": overlap,
             "block": block, "blocks": blocks, "series": series,
             "is_last": bool(shot["is_last"]) if "is_last" in shot else block >= blocks,
             "fingerprint": fingerprint, "block_start": start, "block_frames": count,
             "source_frames": builder.source_frames, "source_audio": builder.source_audio,
             "source_window": getattr(builder, "source_window", None), "fps": fps}
    audio_output = mt.FeiHouEasyH3MotionCollect._block_audio_output(state, audio_output)
    frames = mt._color_matched(frames, state, start, color_match, color_match_strength)
    source_audio = builder.source_audio
    frame_count = int(frames.shape[0])
    if audio_output == mt.AUDIO_SOURCE and source_audio is not None:
        audio = mt._audio_slice(source_audio, start, frame_count, fps)
    else:
        if audio_output == mt.AUDIO_SOURCE:
            LOGGER.warning("Easy H3 Tela：参考视频 1 没有音轨，用生成音频")
        audio = mt._audio_slice(generated, 0, frame_count, fps) if generated is not None else None
    tail = frames[-overlap:]
    frames, audio, generated = mt._transition_frames(frames, audio, generated, state, fps)
    ui = {"feihou_motion": [{"next": bool(auto_queue), "done": 1, "count": 1, "block": block, "blocks": blocks}]}
    return mt.FeiHouEasyH3MotionCollect._finish_block(run, state, frames, audio, generated, ui, tail)


# ---------------------------------------------------------------- routes (status / download)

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

    @routes.get("/feihou_easy_h3/tela/status")
    async def _tela_status(request):
        configured = request.query.get("path", "")
        state = await asyncio.to_thread(tela_runtime.status, configured)
        server = tela_client.SERVER
        return web.json_response({"ok": True, "runtime": state, "job": tela_runtime.job_status(),
                                  "server": {"running": server.alive(), "busy": server.busy,
                                             "parked": server.alive() and server.parked}})

    @routes.post("/feihou_easy_h3/tela/free")
    async def _tela_free(request):
        # 清理显存 on the card: tela hands its VRAM back, the background stays (next job restores it quickly).
        if not easy._web_access_allowed(request):
            return easy._local_only_route_response(web)
        if request.headers.get("X-FeiHou-Tela-Download") != "1" or request.headers.get("Sec-Fetch-Site") == "cross-site":
            return web.json_response({"ok": False, "error": "请从本机 ComfyUI 页面的「Tela 模型」节点操作。"}, status=403)
        server = tela_client.SERVER
        if server.busy:
            return web.json_response({"ok": False, "error": "tela 正在生成，生成完再清理显存。"})
        if not server.alive():
            return web.json_response({"ok": True, "freed": False})
        freed = await asyncio.to_thread(server.free)
        return web.json_response({"ok": freed, "freed": freed, **({} if freed else {"error": "tela 没有释放显存，看看控制台日志。"})})

    @routes.get("/feihou_easy_h3/tela/gpus")
    async def _tela_gpus(request):
        cards = await asyncio.to_thread(tela_settings.gpus, request.query.get("refresh") == "1")
        settings = tela_settings.load()
        return web.json_response({"ok": True, "gpus": cards, "auto_vram": tela_settings.auto_vram_budget(settings),
                                  "reserve": tela_settings.vram_reserve_gb((tela_settings.gpu_of(settings) or {}).get("mem_total", 0))
                                  if cards else 0})

    @routes.post("/feihou_easy_h3/tela/download")
    async def _tela_download(request):
        if not easy._remote_install_allowed(request):
            return easy._local_only_route_response(web, install=True)
        origin = request.headers.get("Origin", "")
        if (request.headers.get("X-FeiHou-Tela-Download") != "1" or request.headers.get("Sec-Fetch-Site") == "cross-site"
                or (origin and origin != f"{request.scheme}://{request.host}")):
            return web.json_response({"ok": False, "error": "请从本机 ComfyUI 页面的「Tela 模型」节点下载。"}, status=403)
        try:
            payload = await request.json()
        except Exception:
            payload = {}
        try:
            if payload.get("cancel"):
                return web.json_response({"ok": True, "job": tela_runtime.cancel_download()})
            job = await asyncio.to_thread(tela_runtime.start_download, str(payload.get("build") or "auto"))
            return web.json_response({"ok": True, "job": job})
        except (ValueError, RuntimeError) as error:
            return web.json_response({"ok": False, "error": str(error)}, status=400)

    @routes.post("/feihou_easy_h3/tela/stop")
    async def _tela_stop(request):
        if not easy._web_access_allowed(request):
            return easy._local_only_route_response(web)
        if request.headers.get("X-FeiHou-Tela-Download") != "1" or request.headers.get("Sec-Fetch-Site") == "cross-site":
            return web.json_response({"ok": False, "error": "请从本机 ComfyUI 页面的「Tela 模型」节点操作。"}, status=403)
        await asyncio.to_thread(tela_client.SERVER.stop)
        return web.json_response({"ok": True})

    @routes.get("/feihou_easy_h3/tela/settings")
    async def _tela_settings_get(request):
        return web.json_response({"ok": True, "settings": tela_settings.load()})

    @routes.post("/feihou_easy_h3/tela/settings")
    async def _tela_settings_post(request):
        # ComfyUI 设置 → Tela 引擎 pushes its values here; they decide how `tela serve` starts.
        if not easy._web_access_allowed(request):
            return easy._local_only_route_response(web)
        if request.headers.get("X-FeiHou-Tela-Download") != "1" or request.headers.get("Sec-Fetch-Site") == "cross-site":
            return web.json_response({"ok": False, "error": "请从 ComfyUI 设置里改。"}, status=403)
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "设置格式不对"}, status=400)
        saved = await asyncio.to_thread(tela_settings.save, payload)
        return web.json_response({"ok": True, "settings": saved})

    tela_client.follow_comfy_unload()
    register_routes._done = True
    return True
