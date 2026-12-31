"""tela runtime for the Easy H3 Tela nodes: find it, check its version, download it.

tela (https://github.com/sfumato-ai/tela) is the MiniMax-H3 inference engine
the Tela nodes drive over its ``tela serve`` HTTP API.  The runtime (tela.exe and
its CUDA DLLs, ~480 MB zipped) is not shipped with this node pack: the user
points the node at an existing copy, or presses 下载 tela 引擎, which fetches
the official release archive through the fastest working mirror and checks its
SHA-256 against the table below before unpacking it.

Downloaded runtimes go to ``<ComfyUI>/tela-runtime/tela-<key>/`` with an
``active.json`` naming the active one: the same shared layout ComfyUI-Mie-Tela
reads, so one copy serves both packs.
"""

from __future__ import annotations

import ctypes
import hashlib
import json
import logging
import mmap
import os
import re
import shutil
import subprocess
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

LOGGER = logging.getLogger(__name__)

RELEASE_VERSION = "v0.5.20"
# Oldest tela the nodes accept: the /v1/videos job API, windows and remake as used here.
MIN_VERSION = (0, 5, 20)
RELEASE_BASE = "https://github.com/sfumato-ai/tela/releases/download"
NO_WINDOW = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0

# Official assets of RELEASE_VERSION (sizes and SHA-256 from the release's SHA256SUMS.txt).
# cu134 needs an NVIDIA driver for CUDA 13.0+ (R580+); cu128 runs on CUDA 12.8+ (R570+).
RUNTIME_ASSETS = {
    "win32": {
        "cu134": {"name": "tela-windows-x86_64-cu134.zip", "size": 476224651,
                  "sha256": "51f6dfc75a0fed0338b61370accd031f584ac8974571079fe7e7d9a59490e8fc"},
        "cu128": {"name": "tela-windows-x86_64-cu128.zip", "size": 600650037,
                  "sha256": "5d75428e4c04ff92f2f535a30825bc18baa607284d01f0b460bff7813f8e86f9"},
    },
    "linux": {
        "cu134": {"name": "tela-linux-x86_64-cu134.tar.gz", "size": 495848850,
                  "sha256": "6373b491c480e939c54376e5869a8ffdaf061dbabad8d6c7c039af7defee96ee"},
        "cu128": {"name": "tela-linux-x86_64-cu128.tar.gz", "size": 629031484,
                  "sha256": "dab5251d125615d40a5582885b649e90bce7a2dab7bdd65ddb8ecf45065046ca"},
    },
}
# Download sources, tried fastest first.  ``{url}`` is the github.com asset URL.
# Third-party proxies are safe here: every file is checked against the SHA-256 above.
# Add your own in <ComfyUI>/user/default/ComfyUI-FeiHou-Easy-H3/tela_mirrors.json:
# {"mirrors": [{"name": "my mirror", "url": "https://example.com/{url}"}]}
MIRRORS = (
    {"name": "GitHub 官方", "url": "{url}"},
    {"name": "gh-proxy.com", "url": "https://gh-proxy.com/{url}"},
    {"name": "ghfast.top", "url": "https://ghfast.top/{url}"},
    {"name": "gh.ddlc.top", "url": "https://gh.ddlc.top/{url}"},
    {"name": "ghproxy.net", "url": "https://ghproxy.net/{url}"},
)
PROBE_BYTES = 512 * 1024
PROBE_TIMEOUT = 12.0
CHUNK = 1024 * 1024
# A mirror slower than this for STALL_SECONDS (while a faster one exists) is dropped mid-download.
STALL_BYTES_PER_SECOND = 64 * 1024
STALL_SECONDS = 25.0
USER_AGENT = "FeiHou-Easy-H3-tela-runtime"

_VERSION_RE = re.compile(r"tela\s+v?(\d+)\.(\d+)\.(\d+)(?:\s*\(abi\s*v?(\d+)\))?", re.I)
_VERSION_CACHE: dict = {}
_PREVIEW_CACHE: dict = {}
PREVIEW_MARK = b"sampling previews are off"   # only the tela H3-tela Studio builds has GET /v1/videos/{id}/preview
# H3-tela Studio's tela 0.6.0 and later: the mp4 preview moved to GET /v1/videos/{id}/clip (/preview is upstream's still PNG)
CLIP_MARK = b"clip preview: encoding produced no data"
_JOB_LOCK = threading.Lock()
_JOB: dict = {"state": "idle"}


def exe_name() -> str:
    return "tela.exe" if sys.platform == "win32" else "tela"


def platform_key() -> str | None:
    if sys.platform not in RUNTIME_ASSETS:
        return None
    import platform

    return sys.platform if platform.machine().lower() in {"amd64", "x86_64"} else None


def comfy_root() -> Path:
    try:
        import folder_paths

        return Path(folder_paths.base_path)
    except Exception:  # pragma: no cover - outside ComfyUI
        return Path(__file__).resolve().parents[2]


def runtime_root() -> Path:
    """Shared runtime folder (TELA_HOME, else <ComfyUI>/tela-runtime)."""
    configured = os.environ.get("TELA_HOME", "").strip()
    return Path(configured).expanduser() if configured else comfy_root() / "tela-runtime"


def user_dir() -> Path:
    try:
        import folder_paths

        base = Path(folder_paths.get_user_directory())
    except Exception:  # pragma: no cover
        base = comfy_root() / "user"
    return base / "default" / "ComfyUI-FeiHou-Easy-H3"


def runtime_key(build: str) -> str:
    # cu128 keeps the bare version: the directory names ComfyUI-Mie-Tela uses.
    return RELEASE_VERSION if build == "cu128" else f"{RELEASE_VERSION}-{build}"


# ---------------------------------------------------------------- finding it

def _executable_in(path: Path) -> Path | None:
    """tela.exe for a path that is the exe, its bin folder or the runtime folder.  Another file there
    (H3-tela Studio's own 小肥猴H3-tela Studio.exe, a shortcut target) means its folder."""
    if path.is_file():
        if path.name.lower() == exe_name():
            return path
        path = path.parent
    for candidate in (path / exe_name(), path / "bin" / exe_name()):
        if candidate.is_file():
            return candidate
    return None


def _shared_runtime() -> Path | None:
    root = runtime_root()
    try:
        active = json.loads((root / "active.json").read_text(encoding="utf-8")).get("active")
    except (OSError, ValueError, AttributeError):
        active = None
    if isinstance(active, str) and re.fullmatch(r"[A-Za-z0-9_.-]+", active):
        found = _executable_in(root / f"tela-{active}")
        if found:
            return found
    # No (valid) active.json: the newest unpacked runtime.
    if root.is_dir():
        for folder in sorted(root.glob("tela-v*"), reverse=True):
            found = _executable_in(folder)
            if found:
                return found
    return None


def has_preview(exe: Path, mark: bytes = PREVIEW_MARK) -> bool:
    """True for a tela that serves sampling previews (H3-tela Studio's own build; the official releases do not).
    Windows: the mark is in tela.exe; Linux: in bin/tela or lib/libtela*.so."""
    exe = Path(exe)
    try:
        stat = exe.stat()
    except OSError:
        return False
    key = (str(exe), stat.st_mtime_ns, stat.st_size, mark)
    if key not in _PREVIEW_CACHE:
        files = [exe, exe.parent / "tela.dll", exe.parent / "h3.dll"]
        if sys.platform != "win32":
            files += sorted(exe.parent.glob("libtela*.so*")) + sorted((exe.parent.parent / "lib").glob("libtela*.so*"))
        found = False
        for file in files:
            try:
                with open(file, "rb") as handle, mmap.mmap(handle.fileno(), 0, access=mmap.ACCESS_READ) as data:
                    if data.find(mark) != -1:
                        found = True
                        break
            except (OSError, ValueError):
                continue
        _PREVIEW_CACHE[key] = found
    return _PREVIEW_CACHE[key]


def _studio_installs() -> list[Path]:
    """tela of an H3-tela Studio install in the usual places (the cloud images put Studio in /root/H3-tela)."""
    places = []
    env = os.environ.get("TELA_STUDIO_HOME", "").strip()
    if env:
        places.append(Path(env).expanduser())
    places += [comfy_root().parent / "H3-tela", Path.home() / "H3-tela"]
    if sys.platform != "win32":
        places.append(Path("/root/H3-tela"))
    found = []
    for place in places:
        try:
            exe = _executable_in(place)
        except OSError:
            exe = None
        if exe:
            found.append(exe)
    return found


def _mie_tela_runtimes() -> list[Path]:
    """Runtimes ComfyUI-Mie-Tela downloaded into its own .runtime folder."""
    found = []
    nodes_dir = comfy_root() / "custom_nodes"
    for pack in sorted(nodes_dir.glob("ComfyUI-Mie-Tela*")) if nodes_dir.is_dir() else ():
        for folder in sorted((pack / ".runtime").glob("tela-*"), reverse=True):
            exe = _executable_in(folder)
            if exe:
                found.append(exe)
    return found


SOURCE_NODE = "工作流里指定的位置"
SOURCE_SETTING = "ComfyUI 设置"


def _setting_path() -> str:
    try:
        from . import tela_settings
    except ImportError:  # pragma: no cover - loaded outside the package
        return ""
    return tela_settings.load().get("path", "")


def lookup(configured: str = "", setting: str | None = None) -> tuple[list[tuple[str, Path]], list[str]]:
    """((source, tela executable) in lookup order, notes about places that were skipped).

    Order: the path an old workflow saved on the node, then ComfyUI 设置, then the
    automatic places.  A saved path that does not exist on this machine (a workflow
    from someone else, a cloud box) is skipped with a note instead of failing.
    """
    result: list[tuple[str, Path]] = []
    notes: list[str] = []
    setting = _setting_path() if setting is None else setting
    for source, text in ((SOURCE_NODE, configured), (SOURCE_SETTING, setting)):
        text = str(text or "").strip().strip('"')
        if not text:
            continue
        found = _executable_in(Path(text).expanduser())
        if found is None:
            notes.append(f"{source}找不到 {exe_name()}：{text}，已跳过")
            continue
        result.append((source, found))
    env = os.environ.get("TELA_EXECUTABLE", "").strip()
    if env:
        found = _executable_in(Path(env).expanduser())
        if found:
            result.append(("环境变量 TELA_EXECUTABLE", found))
    result += [("H3-tela Studio", exe) for exe in _studio_installs()]
    shared = _shared_runtime()
    if shared:
        result.append(("tela-runtime 文件夹", shared))
    result += [("ComfyUI-Mie-Tela 下载的运行时", exe) for exe in _mie_tela_runtimes()]
    on_path = shutil.which(exe_name())
    if on_path:
        result.append(("系统 PATH", Path(on_path)))
    unique, seen = [], set()
    for source, exe in result:
        key = str(exe.resolve()).lower()
        if key not in seen:
            seen.add(key)
            unique.append((source, exe))
    return unique, notes


def candidates(configured: str = "", setting: str | None = None) -> list[tuple[str, Path]]:
    """(source, tela executable) in lookup order; missing ones are left out."""
    return lookup(configured, setting)[0]


def runtime_env(exe: Path, env: dict | None = None) -> dict:
    """Environment for running tela.

    Linux: the runtime's own lib/ (libtela.so, libcudart / libcublasLt, FFmpeg) goes first on
    LD_LIBRARY_PATH, so a cloud image's own CUDA libraries on that path are not picked up instead.
    """
    env = dict(os.environ if env is None else env)
    if sys.platform != "win32":
        lib = Path(exe).resolve().parent.parent / "lib"
        if lib.is_dir():
            current = env.get("LD_LIBRARY_PATH", "")
            env["LD_LIBRARY_PATH"] = str(lib) + (os.pathsep + current if current else "")
    return env


def version_of(exe: Path) -> dict:
    """{"version": "0.5.20", "tuple": (0, 5, 20), "abi": 5} from ``tela --version`` (cached by file stamp)."""
    exe = Path(exe)
    stat = exe.stat()
    key = (str(exe), stat.st_mtime_ns, stat.st_size)
    if key in _VERSION_CACHE:
        return _VERSION_CACHE[key]
    try:
        result = subprocess.run([str(exe), "--version"], capture_output=True, encoding="utf-8", errors="replace",
                                timeout=30, creationflags=NO_WINDOW, cwd=str(exe.parent),
                                env=runtime_env(exe, {**os.environ, "NO_COLOR": "1"}))
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RuntimeError(f"tela 运行不起来（{exe}）：{error}") from error
    text = (result.stdout or "") + (result.stderr or "")
    match = _VERSION_RE.search(text)
    if not match:
        raise RuntimeError(f"读不出 tela 的版本号（{exe}）：{text.strip()[:200] or '没有输出'}")
    numbers = tuple(int(part) for part in match.groups()[:3])
    info = {"version": ".".join(map(str, numbers)), "tuple": numbers,
            "abi": int(match.group(4)) if match.group(4) else None}
    _VERSION_CACHE[key] = info
    return info


def resolve(configured: str = "", setting: str | None = None) -> tuple[Path, dict, str]:
    """(tela executable, version info, where it came from); raises with what to do when none fits."""
    found, notes = lookup(configured, setting)
    for note in notes:
        LOGGER.warning("Easy H3 Tela：%s", note)
    rejected = list(notes)
    for source, exe in found:
        try:
            info = version_of(exe)
        except RuntimeError as error:
            rejected.append(str(error))
            continue
        if info["tuple"] >= MIN_VERSION:
            return exe, info, source
        rejected.append(f"{source}的 tela 是 {info['version']}（{exe}），太旧")
    need = ".".join(map(str, MIN_VERSION))
    detail = "；".join(rejected)
    raise RuntimeError(
        f"没找到可用的 tela 引擎（要 {need} 或更新）。在节点的路径框，"
        f"或 ComfyUI 设置 → FeiHou Easy H3 → Tela 引擎 →「tela 程序位置」填 H3-tela Studio 的文件夹。"
        + (f"\n找到但不能用：{detail}" if detail else ""))


def status(configured: str = "") -> dict:
    """Runtime state for the node's status line."""
    notes = lookup(configured)[1]
    try:
        exe, info, source = resolve(configured)
        return {"ready": True, "path": str(exe), "version": info["version"], "abi": info["abi"], "source": source,
                "release": RELEASE_VERSION, "update": info["tuple"] < _tuple(RELEASE_VERSION), "notes": notes}
    except (RuntimeError, FileNotFoundError) as error:
        return {"ready": False, "error": str(error), "release": RELEASE_VERSION, "notes": notes}


def _tuple(version: str) -> tuple:
    return tuple(int(part) for part in version.lstrip("v").split("."))


# ---------------------------------------------------------------- downloading it

def cuda_driver_version() -> int | None:
    """CUDA driver API version (e.g. 13000 = 13.0), or None without an NVIDIA driver."""
    name = "nvcuda.dll" if sys.platform == "win32" else "libcuda.so.1"
    try:
        driver = ctypes.CDLL(name)
        value = ctypes.c_int()
        if driver.cuDriverGetVersion(ctypes.byref(value)) == 0 and value.value > 0:
            return int(value.value)
    except OSError:
        return None
    return None


def pick_build(driver: int | None = None) -> str:
    driver = cuda_driver_version() if driver is None else driver
    if driver is None:
        raise RuntimeError("没检测到 NVIDIA 显卡驱动：tela 只能在 NVIDIA 显卡上运行。")
    if driver >= 13000:
        return "cu134"
    if driver >= 12080:
        return "cu128"
    raise RuntimeError(f"显卡驱动太旧（CUDA {driver // 1000}.{driver % 1000 // 10}）：tela 要 CUDA 12.8 以上的驱动"
                       "（NVIDIA R570 或更新），请先更新显卡驱动。")


def mirrors() -> list[dict]:
    """Built-in mirrors plus the user's own (tela_mirrors.json), the user's first."""
    own = []
    try:
        data = json.loads((user_dir() / "tela_mirrors.json").read_text(encoding="utf-8"))
        for item in data.get("mirrors", []) if isinstance(data, dict) else []:
            url = str(item.get("url") or "")
            if url.startswith(("https://", "http://")) and "{url}" in url:
                own.append({"name": str(item.get("name") or url), "url": url})
    except (OSError, ValueError):
        pass
    seen, result = set(), []
    for item in own + list(MIRRORS):
        if item["url"] not in seen:
            seen.add(item["url"])
            result.append(item)
    return result


def _open(url: str, start: int = 0, end: int | None = None, timeout: float = 30.0):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    if start or end is not None:
        request.add_header("Range", f"bytes={start}-{'' if end is None else end}")
    return urllib.request.urlopen(request, timeout=timeout)


def _content_total(response) -> int | None:
    match = re.match(r"bytes\s+\d+-\d+/(\d+)", response.headers.get("Content-Range") or "")
    if match:
        return int(match.group(1))
    length = response.headers.get("Content-Length")
    return int(length) if length and length.isdigit() and response.status == 200 else None


def probe(mirror: dict, asset_url: str, size: int, cancel: threading.Event | None = None) -> dict:
    """Fetch the first PROBE_BYTES through one mirror: its speed, or why it does not work."""
    url = mirror["url"].replace("{url}", asset_url)
    started = time.monotonic()
    try:
        with _open(url, 0, PROBE_BYTES - 1, PROBE_TIMEOUT) as response:
            total = _content_total(response)
            if total is not None and total != size:
                return {**mirror, "full": url, "ok": False, "error": f"文件大小不对（{total}）"}
            got = 0
            while got < PROBE_BYTES:
                if cancel is not None and cancel.is_set():
                    return {**mirror, "full": url, "ok": False, "error": "已取消"}
                if time.monotonic() - started > PROBE_TIMEOUT:
                    break
                block = response.read(min(65536, PROBE_BYTES - got))
                if not block:
                    break
                got += len(block)
            ranged = response.status == 206
    except Exception as error:  # network errors of every kind just rank the mirror out
        return {**mirror, "full": url, "ok": False, "error": str(error)[:120]}
    elapsed = max(time.monotonic() - started, 1e-3)
    if got < min(PROBE_BYTES, 64 * 1024):
        return {**mirror, "full": url, "ok": False, "error": "太慢"}
    return {**mirror, "full": url, "ok": True, "speed": got / elapsed, "ranged": ranged}


def rank_mirrors(asset_url: str, size: int, cancel: threading.Event | None = None) -> list[dict]:
    """Probe every mirror at once; the working ones fastest first, then the failed ones."""
    items = mirrors()
    with ThreadPoolExecutor(max_workers=len(items)) as pool:
        results = list(pool.map(lambda item: probe(item, asset_url, size, cancel), items))
    working = sorted((item for item in results if item["ok"]), key=lambda item: -item["speed"])
    return working + [item for item in results if not item["ok"]]


def _set_job(**fields) -> None:
    with _JOB_LOCK:
        _JOB.update(fields)


def job_status() -> dict:
    with _JOB_LOCK:
        return {key: value for key, value in _JOB.items() if key != "cancel"}


def _download_file(asset: dict, destination: Path, label: str, cancel: threading.Event,
                   done_before: int, total_all: int) -> None:
    """Download one release asset to ``destination`` through the fastest mirrors, verified by SHA-256."""
    asset_url = f"{RELEASE_BASE}/{RELEASE_VERSION}/{asset['name']}"
    size = int(asset["size"])
    part = destination.with_name(destination.name + ".part")
    if destination.is_file() and destination.stat().st_size == size and _sha256(destination) == asset["sha256"]:
        return
    _set_job(stage="测速", message=f"{label}：测试各下载线路的速度…")
    ranked = rank_mirrors(asset_url, size, cancel)
    if cancel.is_set():
        raise _Cancelled()
    working = [item for item in ranked if item["ok"]]
    _set_job(mirrors=[{"name": item["name"], "ok": item["ok"],
                       "speed": round(item.get("speed", 0) / 1048576, 2), "error": item.get("error", "")}
                      for item in ranked])
    if not working:
        raise RuntimeError("所有下载线路都连不上：" + "；".join(f"{item['name']} {item['error']}" for item in ranked)
                           + "。检查网络或代理后再试；也可以手动从 GitHub 下载后在「tela 程序位置」填路径。")
    offset = part.stat().st_size if part.is_file() else 0
    if offset > size:
        part.unlink()
        offset = 0
    errors = []
    for index, mirror in enumerate(working):
        others = index + 1 < len(working)
        _set_job(stage="下载", mirror=mirror["name"],
                 message=f"{label}：从 {mirror['name']} 下载（测速 {mirror['speed'] / 1048576:.1f} MB/s）")
        try:
            offset = _fetch(mirror["full"], part, offset, size, cancel, others, done_before, total_all)
        except _Stalled as error:
            offset = part.stat().st_size if part.is_file() else 0
            errors.append(f"{mirror['name']} {error}")
            LOGGER.warning("tela 引擎下载：%s 太慢，换下一条线路（已下载 %.0f MB）", mirror["name"], offset / 1048576)
            continue
        except _Cancelled:
            raise
        except Exception as error:
            offset = part.stat().st_size if part.is_file() else 0
            errors.append(f"{mirror['name']} {str(error)[:120]}")
            LOGGER.warning("tela 引擎下载：%s 出错（%s），换下一条线路", mirror["name"], error)
            continue
        if offset >= size:
            break
    if not part.is_file() or part.stat().st_size != size:
        raise RuntimeError("下载没完成：" + "；".join(errors or ["线路都断开了"]) + "。再点一次会接着下载。")
    _set_job(stage="校验", message=f"{label}：校验 SHA-256…")
    digest = _sha256(part)
    if digest != asset["sha256"]:
        part.unlink(missing_ok=True)
        raise RuntimeError(f"{label} 的 SHA-256 不对（下载被篡改或损坏），已删除，请重新下载。")
    os.replace(part, destination)


class _Stalled(Exception):
    pass


class _Cancelled(Exception):
    pass


def _fetch(url: str, part: Path, offset: int, size: int, cancel: threading.Event, may_switch: bool,
           done_before: int, total_all: int) -> int:
    """Append bytes [offset, size) from ``url`` to ``part``; returns the new offset."""
    with _open(url, offset, None, 30.0) as response:
        if offset and response.status != 206:
            # The mirror ignores Range: start this file over rather than corrupt it.
            offset = 0
        mode = "ab" if offset else "wb"
        window_start, window_bytes = time.monotonic(), 0
        speed_start, speed_bytes = time.monotonic(), 0
        with open(part, mode) as handle:
            while offset < size:
                if cancel.is_set():
                    raise _Cancelled()
                block = response.read(CHUNK)
                if not block:
                    break
                handle.write(block)
                offset += len(block)
                window_bytes += len(block)
                speed_bytes += len(block)
                now = time.monotonic()
                if now - speed_start >= 1.0:
                    _set_job(done=done_before + offset, total=total_all,
                             speed=round(speed_bytes / (now - speed_start) / 1048576, 2))
                    speed_start, speed_bytes = now, 0
                if now - window_start >= STALL_SECONDS:
                    rate = window_bytes / (now - window_start)
                    if may_switch and rate < STALL_BYTES_PER_SECOND:
                        raise _Stalled(f"只有 {rate / 1024:.0f} KB/s")
                    window_start, window_bytes = now, 0
    _set_job(done=done_before + offset, total=total_all)
    return offset


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(CHUNK * 4), b""):
            digest.update(block)
    return digest.hexdigest()


def _unpack(archive: Path, target: Path) -> None:
    staging = target.with_name(target.name + ".unpack")
    shutil.rmtree(staging, ignore_errors=True)
    staging.mkdir(parents=True)
    root = staging.resolve()

    def safe(name: str) -> Path:
        path = (staging / name).resolve()
        if root != path and root not in path.parents:
            raise RuntimeError(f"压缩包里有不安全的路径：{name}")
        return path

    if archive.suffix == ".zip":
        with zipfile.ZipFile(archive) as bundle:
            for name in bundle.namelist():
                safe(name)
            bundle.extractall(staging)
    else:
        with tarfile.open(archive, "r:gz") as bundle:
            members = bundle.getmembers()
            for member in members:
                safe(member.name)
                if member.issym() or member.islnk():
                    safe(os.path.join(os.path.dirname(member.name), member.linkname))
            if hasattr(tarfile, "data_filter"):
                # Python's safe extraction: no absolute paths, links out of the tree or device files.
                bundle.extractall(staging, members=members, filter="data")
            else:  # pragma: no cover - Python < 3.12
                bundle.extractall(staging, members=members)
    # Archives may wrap everything in one top folder.
    inner = staging if (staging / "bin").is_dir() else next((p for p in staging.iterdir() if (p / "bin").is_dir()), None)
    if inner is None:
        raise RuntimeError("压缩包里没有 bin 文件夹，不像 tela 引擎。")
    shutil.rmtree(target, ignore_errors=True)
    os.replace(inner, target)
    shutil.rmtree(staging, ignore_errors=True)


def _install(build: str, cancel: threading.Event) -> None:
    key = platform_key()
    if key is None:
        raise RuntimeError("tela 只支持 Windows / Linux 64 位。")
    # The separate W4A4 library on the release page is for third-party callers; tela itself
    # has those kernels built in (0.5.20 loads no external W4A4 library), so it is not fetched.
    runtime = RUNTIME_ASSETS[key][build]
    root = runtime_root()
    downloads = root / "_download"
    downloads.mkdir(parents=True, exist_ok=True)
    total = int(runtime["size"])
    archive = downloads / runtime["name"]
    _download_file(runtime, archive, f"tela {RELEASE_VERSION}（{build}）", cancel, 0, total)
    _set_job(stage="解压", message="解压 tela 引擎…")
    target = root / f"tela-{runtime_key(build)}"
    _unpack(archive, target)
    exe = target / "bin" / exe_name()
    if sys.platform != "win32":
        exe.chmod(0o755)
    info = version_of(exe)
    (root / "active.json").write_text(json.dumps({"active": runtime_key(build)}, ensure_ascii=False), encoding="utf-8")
    archive.unlink(missing_ok=True)
    _set_job(state="done", stage="完成", message=f"tela {info['version']} 已装好：{exe}", path=str(exe),
             done=total, total=total)
    LOGGER.info("tela 引擎 %s 已装好：%s", info["version"], exe)


def start_download(build: str = "auto") -> dict:
    """Start the runtime download in the background (one at a time)."""
    with _JOB_LOCK:
        if _JOB.get("state") == "running":
            return {key: value for key, value in _JOB.items() if key != "cancel"}
    if build in ("", "auto", None):
        build = pick_build()
    if build not in ("cu134", "cu128"):
        raise ValueError(f"不认识的 tela 版本：{build}")
    cancel = threading.Event()
    with _JOB_LOCK:
        _JOB.clear()
        _JOB.update(state="running", stage="准备", build=build, version=RELEASE_VERSION, done=0, total=0,
                    message="准备下载…", cancel=cancel, started=time.time())

    def work():
        try:
            _install(build, cancel)
        except _Cancelled:
            _set_job(state="cancelled", stage="已取消", message="已取消下载（再点下载会接着下）")
        except Exception as error:
            LOGGER.warning("tela 引擎下载失败：%s", error)
            _set_job(state="error", stage="失败", message=str(error))

    threading.Thread(target=work, name="feihou-tela-download", daemon=True).start()
    return job_status()


def cancel_download() -> dict:
    with _JOB_LOCK:
        event = _JOB.get("cancel")
    if event is not None:
        event.set()
    return job_status()
