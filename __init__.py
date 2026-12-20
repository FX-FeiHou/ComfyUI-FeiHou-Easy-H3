import os as _os

if _os.name == "nt":
    # On some Windows setups aiohttp's sendfile (TransmitFile) stalls after the
    # headers, so /view and static files never arrive (media cards stuck at
    # "上传中"). The plain read/write fallback is the same as AIOHTTP_NOSENDFILE=1.
    try:
        import aiohttp.web_fileresponse as _fileresponse

        _fileresponse.NOSENDFILE = True
    except Exception:
        pass

from .nodes import (
    FeiHouEasyH3Resolution,
    FeiHouEasyH3,
    FeiHouEasyH3Loader,
    FeiHouEasyH3RemixLoader,
    FeiHouEasyH3ModelAdapter,
    FeiHouEasyH3LoraStack,
    FeiHouEasyH3Output,
    FeiHouEasyH3DurationCrop,
    FeiHouEasyH3PromptPreview,
)

from .production_pack import FeiHouEasyH3ProductionPackLoader
from .shot_prompts import FeiHouEasyH3ShotPrompts
from .production_continuation import FeiHouEasyH3ContinueOut
from .face_refine import FeiHouEasyH3FaceRefine
from .split_nodes import FeiHouEasyH3Media, FeiHouEasyH3MediaBridge, FeiHouEasyH3Setup, FeiHouEasyH3SetupLite
from .dual_sample import FeiHouEasyH3SampleEnhancer1st, FeiHouEasyH3SampleEnhancer2nd
from .motion_transfer import FeiHouEasyH3MotionCollect, FeiHouEasyH3MotionPreprocess, FeiHouEasyH3MotionSegment
from .tela_nodes import FeiHouEasyH3TelaModels, FeiHouEasyH3TelaMotion, register_routes as _register_tela_routes
from .tela_studio import FeiHouEasyH3TelaStudio, register_routes as _register_studio_routes

NODE_CLASS_MAPPINGS = {
    "FeiHouEasyH3FaceRefine": FeiHouEasyH3FaceRefine,
    "FeiHouEasyH3Resolution": FeiHouEasyH3Resolution,
    "FeiHouEasyH3ProductionPackLoader": FeiHouEasyH3ProductionPackLoader,
    "FeiHouEasyH3ShotPrompts": FeiHouEasyH3ShotPrompts,
    "FeiHouEasyH3LoraStack": FeiHouEasyH3LoraStack,
    "FeiHouEasyH3Loader": FeiHouEasyH3Loader,
    "FeiHouEasyH3RemixLoader": FeiHouEasyH3RemixLoader,
    "FeiHouEasyH3ModelAdapter": FeiHouEasyH3ModelAdapter,
    "FeiHouEasyH3": FeiHouEasyH3,
    "FeiHouEasyH3Media": FeiHouEasyH3Media,
    "FeiHouEasyH3MediaBridge": FeiHouEasyH3MediaBridge,
    "FeiHouEasyH3Setup": FeiHouEasyH3Setup,
    "FeiHouEasyH3SetupLite": FeiHouEasyH3SetupLite,
    "FeiHouEasyH3ContinueOut": FeiHouEasyH3ContinueOut,
    "FeiHouEasyH3Output": FeiHouEasyH3Output,
    "FeiHouEasyH3DurationCrop": FeiHouEasyH3DurationCrop,
    "FeiHouEasyH3PromptPreview": FeiHouEasyH3PromptPreview,
    "FeiHouEasyH3SampleEnhancer1st": FeiHouEasyH3SampleEnhancer1st,
    "FeiHouEasyH3SampleEnhancer2nd": FeiHouEasyH3SampleEnhancer2nd,
    "FeiHouEasyH3MotionPreprocess": FeiHouEasyH3MotionPreprocess,
    "FeiHouEasyH3MotionSegment": FeiHouEasyH3MotionSegment,
    "FeiHouEasyH3MotionCollect": FeiHouEasyH3MotionCollect,
    "FeiHouEasyH3TelaModels": FeiHouEasyH3TelaModels,
    "FeiHouEasyH3TelaMotion": FeiHouEasyH3TelaMotion,
    "FeiHouEasyH3TelaStudio": FeiHouEasyH3TelaStudio,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "FeiHouEasyH3FaceRefine": "FeiHou Easy H3 Face Refine (Experimental)",
    "FeiHouEasyH3Resolution": "FeiHou Easy H3 Resolution",
    "FeiHouEasyH3ProductionPackLoader": "FeiHou Easy H3 Production Pack Loader",
    "FeiHouEasyH3ShotPrompts": "FeiHou Easy H3 分镜提示词",
    "FeiHouEasyH3LoraStack": "Load LoRA (Model Only)",
    "FeiHouEasyH3Loader": "FeiHou Easy H3 Loader",
    "FeiHouEasyH3RemixLoader": "FeiHou Easy H3 Remix Loader",
    "FeiHouEasyH3ModelAdapter": "FeiHou Easy H3 Model Adapter",
    "FeiHouEasyH3": "ComfyUI-FeiHou-Easy-H3",
    "FeiHouEasyH3Media": "FeiHou Easy H3 Media",
    "FeiHouEasyH3MediaBridge": "FeiHou Easy H3 Media Bridge（媒体桥接）",
    "FeiHouEasyH3Setup": "FeiHou Easy H3 Setup",
    "FeiHouEasyH3SetupLite": "FeiHou Easy H3 Setup Lite",
    "FeiHouEasyH3ContinueOut": "FeiHou Easy H3 接续合并",
    "FeiHouEasyH3Output": "FeiHou Easy H3 Output",
    "FeiHouEasyH3DurationCrop": "FeiHou Easy H3 Digital Human/MV Duration Crop",
    "FeiHouEasyH3PromptPreview": "FeiHou Easy H3 Prompt Preview",
    "FeiHouEasyH3SampleEnhancer1st": "FeiHou Easy H3 1st Sample Enhancer（一采）",
    "FeiHouEasyH3SampleEnhancer2nd": "FeiHou Easy H3 2nd Sample Enhancer（二采）",
    "FeiHouEasyH3MotionPreprocess": "H3动作迁移预处理",
    "FeiHouEasyH3MotionSegment": "FeiHou Easy H3 Motion Segment（动作迁移分段）",
    "FeiHouEasyH3MotionCollect": "FeiHou Easy H3 Motion Collect（动作迁移收束）",
    "FeiHouEasyH3TelaModels": "H3 Tela 模型",
    "FeiHouEasyH3TelaMotion": "H3 动作迁移·Tela",
    "FeiHouEasyH3TelaStudio": "Easy H3 Tela Studio",
}

WEB_DIRECTORY = "./web"

# Routes of the Tela nodes: runtime status and the 下载 tela 运行时 button.
_register_tela_routes()
_register_studio_routes()

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]

# Manual ZIP installs do not execute install.py. Surface optional dependency
# gaps without downloading packages or slowing ComfyUI startup with DLL probes.
from . import local_dependencies
import logging

_dependency_summary = local_dependencies.light_status()
if not _dependency_summary["gguf_installed"] or _dependency_summary["missing_transformers"]:
    logging.info("[Easy H3] 本地模型依赖未完全安装。请到设置→Easy H3→本地模型→安装/修复依赖，"
                 "或运行节点目录内 install-local-llm.bat。API 提示词模式不受影响。")
