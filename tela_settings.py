"""Machine-wide tela settings (ComfyUI 设置 → FeiHou Easy H3 → Tela 引擎).

The browser keeps them in ComfyUI's own settings and pushes them here on load
and on every change; this module stores the last pushed values in the user
directory, so a run queued through the API uses them too.  They only change
how the ``tela serve`` background process is started, never a single video.
"""

from __future__ import annotations

import json
import logging
import os
import re
import subprocess
import threading
import time
from pathlib import Path

LOGGER = logging.getLogger(__name__)

AUTO = "auto"
UNLIMITED = "unlimited"
DEFAULTS = {
    "path": "",            # tela.exe or its folder; empty = look for it
    "gpu": "",             # CUDA device index; empty = the first one
    "gpu_limit": "off",    # GPU usage cap in percent (10-95, step 5), off = no cap
    "vram_budget": AUTO,   # auto = the card minus 1-2 GB for the desktop; unlimited; or 9.5gb
    "preload_codecs": AUTO,
    "spark_reuse": AUTO,   # Spark re-block reuse: auto / on / off
    "text_quant": AUTO,    # text encoder file precision: auto / int8 / w4a8 / nvfp4a8
    "cache_dir": "",       # TELA_CACHE; empty = tela's default
    "port": 0,             # 0 = a free port
    "extra_args": "",      # appended to `tela serve`
}
CHOICES = {
    "preload_codecs": (AUTO, "on", "off"),
    "spark_reuse": (AUTO, "on", "off"),
    "text_quant": (AUTO, "int8", "w4a8", "nvfp4a8"),
}
_LOCK = threading.Lock()
_CACHE: dict | None = None


def _file() -> Path:
    try:
        import folder_paths

        base = Path(folder_paths.get_user_directory())
    except Exception:  # pragma: no cover - outside ComfyUI
        base = Path(__file__).resolve().parent
    return base / "feihou_easy_h3_tela.json"


def clean(values: dict | None) -> dict:
    """Known keys with sane values; anything odd falls back to the default."""
    values = values if isinstance(values, dict) else {}
    out = dict(DEFAULTS)
    path = str(values.get("path") or "").strip().strip('"')
    out["path"] = path
    gpu = str(values.get("gpu") if values.get("gpu") is not None else "").strip()
    out["gpu"] = gpu if re.fullmatch(r"\d{1,2}", gpu) else ""
    limit = str(values.get("gpu_limit") or "off").strip().lower().rstrip("%")
    out["gpu_limit"] = limit if re.fullmatch(r"\d{2,3}", limit) and 10 <= int(limit) <= 100 else "off"
    if limit == "100":
        out["gpu_limit"] = "off"
    budget = str(values.get("vram_budget") or AUTO).strip().lower().replace(" ", "")
    if budget in ("", AUTO, "自动"):
        budget = AUTO
    elif budget in (UNLIMITED, "不限制", "off"):
        budget = UNLIMITED
    elif re.fullmatch(r"\d+(\.\d+)?", budget):
        budget += "gb"
    out["vram_budget"] = budget if budget in (AUTO, UNLIMITED) or re.fullmatch(r"\d+(\.\d+)?(gb|g|mb|m)", budget) else AUTO
    for key, allowed in CHOICES.items():
        value = str(values.get(key) or AUTO).strip().lower()
        out[key] = value if value in allowed else AUTO
    out["cache_dir"] = str(values.get("cache_dir") or "").strip().strip('"')
    try:
        port = int(values.get("port") or 0)
    except (TypeError, ValueError):
        port = 0
    out["port"] = port if 1024 <= port <= 65535 else 0
    out["extra_args"] = str(values.get("extra_args") or "").replace("\n", " ").strip()
    return out


def load() -> dict:
    global _CACHE
    with _LOCK:
        if _CACHE is None:
            try:
                _CACHE = clean(json.loads(_file().read_text(encoding="utf-8")))
            except (OSError, ValueError):
                _CACHE = dict(DEFAULTS)
        return dict(_CACHE)


def save(values: dict) -> dict:
    """Store what the browser pushed; returns the cleaned values."""
    global _CACHE
    cleaned = clean(values)
    with _LOCK:
        if cleaned == _CACHE:
            return dict(cleaned)
        target = _file()
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            temp = target.with_suffix(".tmp")
            temp.write_text(json.dumps(cleaned, ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(temp, target)
        except OSError as error:
            LOGGER.warning("Easy H3 Tela：保存 tela 设置失败：%s", error)
        _CACHE = cleaned
    return dict(cleaned)


# ---------------------------------------------------------------- graphics cards (nvidia-smi)

_GPUS: list[dict] = []
_GPUS_AT = 0.0
GPU_TTL = 60.0


def gpus(refresh: bool = False) -> list[dict]:
    """[{index, name, mem_total (MB)}] in nvidia-smi order (= CUDA_DEVICE_ORDER=PCI_BUS_ID); [] without it."""
    global _GPUS, _GPUS_AT
    with _LOCK:
        if not refresh and _GPUS_AT and time.monotonic() - _GPUS_AT < GPU_TTL:
            return [dict(g) for g in _GPUS]
    found: list[dict] = []
    try:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        result = subprocess.run(["nvidia-smi", "--query-gpu=index,name,memory.total", "--format=csv,noheader,nounits"],
                                capture_output=True, timeout=10, creationflags=flags)
        for line in result.stdout.decode("utf-8", "replace").splitlines():
            parts = [p.strip() for p in line.split(",")]
            if len(parts) >= 3 and parts[0].isdigit():
                found.append({"index": int(parts[0]), "name": parts[1].replace("NVIDIA GeForce ", ""),
                              "mem_total": int(float(parts[2] or 0))})
    except (OSError, subprocess.SubprocessError, ValueError):
        LOGGER.debug("Easy H3 Tela：读不到 nvidia-smi", exc_info=True)
    with _LOCK:
        _GPUS, _GPUS_AT = found, time.monotonic()
    return [dict(g) for g in found]


def gpu_of(settings: dict | None = None) -> dict | None:
    """The card tela uses: the chosen one if it is there, else the first."""
    s = settings or load()
    cards = gpus()
    want = int(s["gpu"]) if str(s.get("gpu") or "").isdigit() else 0
    return next((g for g in cards if g["index"] == want), cards[0] if cards else None)


def vram_reserve_gb(total_mb: float) -> float:
    """What 自动 leaves for the desktop (as H3-tela Studio 2.3): 1 GB on 8 GB cards and smaller, 1.5 GB
    below 24 GB, 2 GB from 24 GB.  nvidia-smi reports a bit under the label (23.99), so round first."""
    nominal = round(total_mb / 1024)
    return 2.0 if nominal >= 24 else 1.0 if nominal <= 8 else 1.5


def auto_vram_budget(settings: dict | None = None) -> str:
    """The cap 自动 gives tela: the card minus the reserve, in 256 MB steps, at least 3 GB; "" = no card read.
    Without a cap tela fills what Windows reports free; the desktop needs some too, and once VRAM is full
    Windows quietly moves part of it to system RAM and generation gets tens of times slower."""
    card = gpu_of(settings)
    mb = (card or {}).get("mem_total", 0)
    if not mb:
        return ""
    return f"{max(3072, int(mb - vram_reserve_gb(mb) * 1024) // 256 * 256)}mb"


def vram_flag(budget: str, settings: dict | None = None) -> str:
    """A budget value → the --vram-budget argument; "" = none (unlimited, or 自动 without a readable card)."""
    value = str(budget or AUTO).strip().lower()
    if value in (AUTO, "自动", ""):
        return auto_vram_budget(settings)
    if value == UNLIMITED:
        return ""
    match = re.fullmatch(r"(\d+(?:\.\d+)?)(gb|g|mb|m)", value)
    if not match:
        return auto_vram_budget(settings)
    number = float(match.group(1))
    if match.group(2).startswith("m"):
        return f"{int(number)}mb"
    return f"{int(number)}gb" if number == int(number) else f"{int(number * 1024)}mb"


def serve_args(settings: dict | None = None, vram_budget: str = "") -> tuple[list[str], dict]:
    """(extra ``tela serve`` flags, extra environment) from the machine settings.

    ``vram_budget``: a node's own value (old workflows); empty / 自动 = the setting.
    """
    s = settings or load()
    args: list[str] = []
    env: dict = {}
    budget = str(vram_budget or "").strip()
    if not budget or budget in ("自动", AUTO):
        budget = s["vram_budget"]
    flag = vram_flag(budget, s)
    if flag:
        args += ["--vram-budget", flag]
    if s["gpu_limit"] != "off":
        args += ["--gpu-limit", s["gpu_limit"]]
    if s["preload_codecs"] in ("on", "off"):
        args += ["--preload-codecs", s["preload_codecs"]]
    if s["spark_reuse"] in ("on", "off"):
        args += ["--spark-reblock-reuse", s["spark_reuse"]]
    if s["text_quant"] != AUTO:
        args += ["--quant", f"text={s['text_quant']}"]
    if s["extra_args"]:
        args += s["extra_args"].split()
    if s["gpu"]:
        env["CUDA_DEVICE_ORDER"] = "PCI_BUS_ID"
        env["CUDA_VISIBLE_DEVICES"] = s["gpu"]
    if s["cache_dir"]:
        try:
            Path(s["cache_dir"]).mkdir(parents=True, exist_ok=True)
            from . import tela_client

            env["TELA_CACHE"] = tela_client.tela_path(s["cache_dir"])
        except (OSError, ImportError) as error:
            LOGGER.warning("Easy H3 Tela：设置里的 tela 缓存位置用不了（%s），用 tela 默认位置", error)
    return args, env
