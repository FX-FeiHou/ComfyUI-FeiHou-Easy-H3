# SPDX-License-Identifier: Apache-2.0
"""Depth-Anything-V2 relative-depth network (DPT head on a DINOv2 encoder).

Vendored for the 白模（深度） face rendering of H3 动作迁移预处理, so the pack needs no other
custom node pack.  Source: https://github.com/DepthAnything/Depth-Anything-V2 (Apache-2.0;
the DINOv2 layers are Meta's, Apache-2.0), as packaged in comfyui_controlnet_aux.  Only the
imports were made relative and ``image2tensor`` follows the model's device; the license is in
LICENSES/Apache-2.0-Depth-Anything-V2.txt.  Weights are not included (see remake.depth_weights).
"""
from .dpt import DepthAnythingV2

__all__ = ["DepthAnythingV2"]
