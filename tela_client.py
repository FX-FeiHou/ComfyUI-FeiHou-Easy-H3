"""``tela serve`` for the Easy H3 Tela nodes: one background server, jobs over /v1/videos.

The server keeps the H3 weights warm between shot blocks, so a long film loads
them once.  Jobs go through the OpenAI-style async API (POST /v1/videos, poll
GET /v1/videos/{id}, fetch /content, DELETE), not the deprecated POST /render.
ComfyUI's own models are unloaded before the server starts, so the GPU never
holds two copies of H3.
"""

from __future__ import annotations

import atexit
import collections
import ctypes
import json
import logging
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

from . import tela_runtime

LOGGER = logging.getLogger(__name__)

READY_TIMEOUT = 30 * 60.0
POLL_SECONDS = 1.0
PREVIEW_SECONDS = 2.5   # how often a running job is asked for a new sampling preview
LOG_LINES = 300


class TelaError(RuntimeError):
    pass


# ---------------------------------------------------------------- paths tela can read

def _ascii(text: str) -> bool:
    try:
        str(text).encode("ascii")
        return True
    except UnicodeEncodeError:
        return False


def tela_path(path) -> str:
    """A path tela can open: Chinese characters are swapped for the Windows short (8.3) name."""
    text = str(path)
    if _ascii(text) or os.name != "nt":
        # Linux / macOS tela takes UTF-8 paths as they are; only Windows needs the short name.
        return text
    if os.name == "nt":
        buffer = ctypes.create_unicode_buffer(32768)
        if ctypes.windll.kernel32.GetShortPathNameW(text, buffer, len(buffer)) and _ascii(buffer.value):
            return buffer.value
    raise TelaError(f"路径里有中文，tela 读不了：{text}。请把它改成英文路径（文件夹名和文件名都不要有中文）。")


def work_root() -> Path:
    """An ASCII temp folder for the files handed to tela (refs, guide video, outputs)."""
    candidates = []
    try:
        import folder_paths

        candidates.append(Path(folder_paths.get_temp_directory()) / "feihou_tela")
    except Exception:  # pragma: no cover
        pass
    candidates.append(Path(tempfile.gettempdir()) / "feihou_tela")
    if os.name == "nt":
        candidates.append(Path(os.environ.get("SystemDrive", "C:") + "\\") / "feihou_tela_tmp")
    for folder in candidates:
        try:
            folder.mkdir(parents=True, exist_ok=True)
            return Path(tela_path(folder))
        except (OSError, TelaError):
            continue
    raise TelaError("找不到能放 tela 临时文件的英文路径文件夹。")


# ---------------------------------------------------------------- child process lifetime

_JOB_HANDLE = None


def _die_with_parent() -> None:  # pragma: no cover - runs in the forked child (Linux)
    """Linux: tela gets SIGTERM when ComfyUI's process (the thread that started it) is gone, even after a kill -9."""
    try:
        libc = ctypes.CDLL("libc.so.6", use_errno=True)
        libc.prctl(1, 15)  # PR_SET_PDEATHSIG, SIGTERM
        if os.getppid() == 1:  # ComfyUI already died between fork and prctl
            os._exit(0)
    except Exception:
        pass


def _popen_extra() -> dict:
    if sys.platform.startswith("linux"):
        return {"preexec_fn": _die_with_parent}
    return {}


def _bind_child(process: subprocess.Popen) -> None:
    """Windows: kill tela with ComfyUI even when ComfyUI is killed (job object, kill on close).

    Linux does the same with PR_SET_PDEATHSIG at spawn time (``_popen_extra``).
    """
    global _JOB_HANDLE
    if os.name != "nt":
        return
    try:
        kernel32 = ctypes.windll.kernel32
        if _JOB_HANDLE is None:
            handle = kernel32.CreateJobObjectW(None, None)
            if not handle:
                return

            class _Basic(ctypes.Structure):
                _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                            ("LimitFlags", ctypes.c_uint32), ("MinimumWorkingSetSize", ctypes.c_size_t),
                            ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", ctypes.c_uint32),
                            ("Affinity", ctypes.c_size_t), ("PriorityClass", ctypes.c_uint32),
                            ("SchedulingClass", ctypes.c_uint32)]

            class _Io(ctypes.Structure):
                _fields_ = [(name, ctypes.c_uint64) for name in ("a", "b", "c", "d", "e", "f")]

            class _Extended(ctypes.Structure):
                _fields_ = [("Basic", _Basic), ("Io", _Io), ("ProcessMemoryLimit", ctypes.c_size_t),
                            ("JobMemoryLimit", ctypes.c_size_t), ("PeakProcessMemoryUsed", ctypes.c_size_t),
                            ("PeakJobMemoryUsed", ctypes.c_size_t)]

            info = _Extended()
            info.Basic.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if not kernel32.SetInformationJobObject(handle, 9, ctypes.byref(info), ctypes.sizeof(info)):
                return
            _JOB_HANDLE = handle
        kernel32.AssignProcessToJobObject(_JOB_HANDLE, int(process._handle))
    except Exception:  # best effort: atexit still stops it on a normal exit
        LOGGER.debug("tela: job object binding failed", exc_info=True)


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def free_comfy_vram() -> None:
    """Unload ComfyUI's models so tela has the GPU to itself."""
    try:
        import comfy.model_management as mm

        _UNLOADING.own = True
        try:
            mm.unload_all_models()
        finally:
            _UNLOADING.own = False
        mm.soft_empty_cache(True)
    except Exception:  # pragma: no cover - outside ComfyUI
        LOGGER.debug("tela: could not unload ComfyUI models", exc_info=True)


# ---------------------------------------------------------------- the server

class TelaServer:
    """One ``tela serve`` child process, restarted when its load profile changes."""

    def __init__(self):
        self.process: subprocess.Popen | None = None
        self.profile = None
        self.port = 0
        self.log = collections.deque(maxlen=LOG_LINES)
        self.lock = threading.RLock()
        self.busy = False      # a /v1/videos job is running
        self.parked = False    # its VRAM was handed back (POST /free); the next job takes it again
        self.preview = False   # started with sampling previews on (GET /v1/videos/{id}/preview)
        self.preview_route = "preview"   # "clip" for Studio's tela 0.6.0+, where /preview is upstream's still PNG

    # -- process

    def alive(self) -> bool:
        return self.process is not None and self.process.poll() is None

    def _reader(self, process: subprocess.Popen) -> None:
        for raw in iter(process.stdout.readline, b""):
            line = raw.decode("utf-8", "replace").rstrip()
            if not line:
                continue
            self.log.append(line)
            LOGGER.info("tela: %s", line)

    def tail(self, count: int = 8) -> str:
        return "\n".join(list(self.log)[-count:])

    def stop(self) -> None:
        with self.lock:
            process, self.process, self.profile = self.process, None, None
            self.parked = False
        if process is None or process.poll() is not None:
            return
        process.terminate()
        try:
            process.wait(15)
        except subprocess.TimeoutExpired:
            process.kill()
        LOGGER.info("tela: 后台已关闭")

    def ensure(self, exe: Path, args: list[str], profile, env_extra: dict | None = None, port: int = 0) -> None:
        """Start (or restart) the server for ``profile`` and wait until it has loaded the weights."""
        with self.lock:
            profile = (profile, int(port or 0))
            if self.alive() and self.profile == profile and self._ready():
                return
            self.stop()
            free_comfy_vram()
            args = list(args)
            if "--preview" in args[:-1]:
                # a tela without the preview endpoint (the official releases) gets it off
                at = args.index("--preview") + 1
                if not tela_runtime.has_preview(exe):
                    args[at] = "off"
                self.preview = args[at] != "off"
                self.preview_route = "clip" if tela_runtime.has_preview(exe, tela_runtime.CLIP_MARK) else "preview"
            else:
                self.preview = False
            self.port = int(port) if port else _free_port()
            work = work_root() / "serve"
            work.mkdir(parents=True, exist_ok=True)
            command = [str(exe), "serve", *args, "--work-dir", str(work), "--allow-local-paths",
                       "--listen", f"127.0.0.1:{self.port}"]
            env = tela_runtime.runtime_env(exe, {**os.environ, "NO_COLOR": "1", **(env_extra or {})})
            LOGGER.info("tela: 启动后台 %s", " ".join(f'"{part}"' if " " in part else part for part in command))
            self.log.clear()
            try:
                self.process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                                stdin=subprocess.DEVNULL, cwd=str(exe.parent), env=env,
                                                creationflags=tela_runtime.NO_WINDOW, **_popen_extra())
            except OSError as error:
                raise TelaError(f"tela 启动不了：{error}") from error
            _bind_child(self.process)
            threading.Thread(target=self._reader, args=(self.process,), daemon=True).start()
            self.profile = profile
        started = time.monotonic()
        while time.monotonic() - started < READY_TIMEOUT:
            _check_interrupt()
            if not self.alive():
                tail = self.tail()
                self.stop()
                raise TelaError("tela 加载模型时退出了：" + (tail or "没有输出") + _hint(tail))
            if self._ready():
                LOGGER.info("tela: 模型已加载（%.0f 秒）", time.monotonic() - started)
                return
            time.sleep(1.0)
        self.stop()
        raise TelaError("tela 加载模型超过 30 分钟还没好，已停止。")

    def _ready(self) -> bool:
        # /health answers while the models load; "ready" turns true once they are in (as H3-tela Studio checks).
        try:
            with urllib.request.urlopen(self.url("/health"), timeout=5) as response:
                return bool(json.loads(response.read().decode("utf-8") or "{}").get("ready"))
        except Exception:
            return False

    def url(self, path: str) -> str:
        return f"http://127.0.0.1:{self.port}{path}"

    # -- requests

    def call(self, method: str, path: str, body: dict | None = None, timeout: float = 60.0):
        data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        request = urllib.request.Request(self.url(path), data=data, method=method,
                                         headers={"Content-Type": "application/json"} if data else {})
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                raw = response.read()
                return json.loads(raw.decode("utf-8")) if raw else {}
        except urllib.error.HTTPError as error:
            raw = error.read().decode("utf-8", "replace")
            try:
                message = json.loads(raw).get("error", {}).get("message") or raw
            except (ValueError, AttributeError):
                message = raw
            raise TelaError(f"tela 拒绝了请求（{error.code}）：{message}") from error
        except urllib.error.URLError as error:
            raise TelaError(f"连不上 tela 后台：{error.reason}" + ("" if self.alive() else "（后台已退出）\n" + self.tail()))

    def free(self) -> bool:
        """Park tela's VRAM (POST /free); the next job restores it in under a second.  Not while a job runs."""
        if not self.alive() or self.busy:
            return False
        try:
            self.call("POST", "/free", {}, timeout=60)
            self.parked = True
            LOGGER.info("tela: 已释放显存（后台保留，下次很快恢复）")
            return True
        except TelaError as error:
            LOGGER.warning("tela: 释放显存失败：%s", error)
            return False

    def render_video(self, spec: dict, output: Path, on_progress=None, on_preview=None) -> dict:
        """Run one /v1/videos job; the finished mp4 is written to ``output``.
        ``on_preview(mp4 bytes, step, steps, kind)`` gets each new sampling preview when the server has them."""
        self.busy, self.parked = True, False
        try:
            return self._render_video(spec, output, on_progress, on_preview if self.preview else None)
        finally:
            self.busy = False

    def _preview(self, job_id: str, have: str):
        """(mp4, step, steps, kind) when the job has a step newer than ``have``; None when not; False when the
        server says previews are off."""
        try:
            with urllib.request.urlopen(self.url(f"/v1/videos/{job_id}/{self.preview_route}"), timeout=20) as response:
                step = response.headers.get("x-preview-step") or ""
                if response.status != 200 or not step or step == have:
                    return None
                return (response.read(), step, response.headers.get("x-preview-steps") or "",
                        response.headers.get("x-preview-kind") or "")
        except urllib.error.HTTPError as error:
            try:
                body = error.read()
            except OSError:
                body = b""
            return False if error.code == 404 and b"preview_disabled" in body else None
        except (urllib.error.URLError, OSError, ValueError):
            return None

    def _render_video(self, spec: dict, output: Path, on_progress=None, on_preview=None) -> dict:
        job = self.call("POST", "/v1/videos", spec, timeout=120)
        job_id = job.get("id")
        if not job_id:
            raise TelaError(f"tela 没有返回任务编号：{job}")
        LOGGER.info("tela: 任务 %s 已提交", job_id)
        last = -1
        have, asked = "", 0.0
        try:
            while True:
                if _interrupted():
                    self._cancel(job_id)
                    _check_interrupt()
                state = self.call("GET", f"/v1/videos/{job_id}", timeout=30)
                progress = int(state.get("progress") or 0)
                if on_progress is not None and progress != last:
                    on_progress(progress)
                    last = progress
                status = state.get("status")
                if status == "completed":
                    break
                if status == "failed":
                    error = state.get("error") or {}
                    message = error.get("message") if isinstance(error, dict) else str(error)
                    raise TelaError("tela 生成失败：" + str(message or "未知错误") + _hint(str(message)))
                if not self.alive():
                    raise TelaError("tela 后台在生成时退出了：\n" + self.tail() + _hint(self.tail()))
                if on_preview is not None and status == "in_progress" and time.monotonic() - asked >= PREVIEW_SECONDS:
                    asked = time.monotonic()
                    got = self._preview(job_id, have)
                    if got is False:
                        on_preview = None
                    elif got:
                        have = got[1]
                        try:
                            on_preview(*got)
                        except Exception:  # noqa: BLE001 - a preview never stops the job
                            LOGGER.debug("tela: preview callback failed", exc_info=True)
                time.sleep(POLL_SECONDS)
            request = urllib.request.Request(self.url(f"/v1/videos/{job_id}/content"))
            with urllib.request.urlopen(request, timeout=600) as response, open(output, "wb") as handle:
                while True:
                    block = response.read(1 << 20)
                    if not block:
                        break
                    handle.write(block)
        finally:
            try:
                self.call("DELETE", f"/v1/videos/{job_id}", timeout=30)
            except TelaError:
                pass
        return state

    def _cancel(self, job_id: str) -> None:
        try:
            self.call("DELETE", f"/v1/videos/{job_id}", timeout=30)
            LOGGER.info("tela: 已取消任务 %s", job_id)
        except TelaError as error:
            # A build without cancel answers 409: stop the server, the weights reload next time.
            LOGGER.warning("tela: 取消任务失败（%s），关闭后台", error)
            self.stop()


def _interrupted() -> bool:
    try:
        import comfy.model_management as mm

        return bool(mm.processing_interrupted())
    except Exception:  # pragma: no cover
        return False


def _check_interrupt() -> None:
    try:
        import comfy.model_management as mm

        mm.throw_exception_if_processing_interrupted()
    except ImportError:  # pragma: no cover
        pass


def _hint(text: str) -> str:
    text = str(text or "").lower()
    if "out of memory" in text or "cudaerrormemoryallocation" in text or "oom" in text:
        return "\n显存不够：把 Setup 分辨率调低一档，或在「Tela 模型」节点把显存预算调低 / 打开 Spark。"
    if "no cuda-capable device" in text or "cuda device unavailable" in text:
        return "\ntela 找不到 NVIDIA 显卡：检查显卡驱动是否正常，或是否用了远程桌面 / 虚拟机等看不到显卡的环境。"
    if "driver" in text and "cuda" in text:
        return "\n显卡驱动太旧：cu134 版 tela 要 NVIDIA R580 以上驱动；更新驱动，或下载 cu128 版 tela。"
    if "no tensor" in text or "safetensors" in text:
        return "\n模型文件 tela 读不了：主模型要用剪枝版（*_pruned_*），文本编码器 / VAE 用 H3 官方文件。"
    return ""


SERVER = TelaServer()
atexit.register(SERVER.stop)

_UNLOADING = threading.local()


def follow_comfy_unload() -> bool:
    """ComfyUI's 清理显存 / 卸载模型 (and any node pack's VRAM purge) end in
    ``comfy.model_management.unload_all_models``; tela is another process, so they never reached it.
    After that call tela parks its VRAM too (in the background, never during a job).  Our own unload
    before starting tela is skipped."""
    try:
        import comfy.model_management as mm
    except Exception:  # pragma: no cover - outside ComfyUI
        return False
    original = mm.unload_all_models
    if getattr(original, "_fh_tela", False):
        return True

    def unload_all_models(*args, **kwargs):
        result = original(*args, **kwargs)
        if not getattr(_UNLOADING, "own", False) and SERVER.alive() and not SERVER.busy and not SERVER.parked:
            threading.Thread(target=SERVER.free, name="tela-free", daemon=True).start()
        return result

    unload_all_models._fh_tela = True
    unload_all_models.__wrapped__ = original
    mm.unload_all_models = unload_all_models
    return True
