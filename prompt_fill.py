"""Setup Lite: fill a one-line person-swap / motion-transfer prompt into H3's six sections.

Fixed rules, no language model.  Ported from the 小肥猴 H3-tela Studio WebUI
(webui/server.py, 2026-12-06), where they were tested with the ref2va turbo
LoRA, CFG 1.5 and the negative prompt below.  ``looks`` are the appearance /
environment cards filled per <Picture N> on the Setup Lite node.
"""

from __future__ import annotations

import json
import re
from typing import Any, Mapping

SIX_RE = re.compile(r"subject_definitions|detailed_description|retention_analysis", re.I)
TRANSFER_RE = re.compile(r"动作迁移|迁移|做出|做.{0,24}动作|跳.{0,24}舞|舞蹈|模仿|照着.{0,24}(动|跳|做)|motion|dance", re.I)
REPLACE_RE = re.compile(r"替换|换成|换为|换脸|换人|换掉|replace|swap", re.I)
SCENE_RE = re.compile(r"(场景|背景|环境)[^。；;\n]{0,12}<Picture\s*(\d+)>|<Picture\s*(\d+)>[^。；;\n]{0,12}(场景|背景|环境)")

# tela: with CFG 1 the swap copies the source video; CFG 1.5 + this negative worked.
REPLACE_CFG = 1.5
REPLACE_NEG_ZH = "参考视频里原来的表演者，没有变化的脸，没有变化的衣服"
REPLACE_NEG = "the original performer from the guide video, unchanged face, unchanged clothes"
REPLACE_MARK = "<Subject 1>：<Picture 1> 里的人物"


def is_six_section(text: str) -> bool:
    return bool(SIX_RE.search(text or ""))


def parse_looks(value: Any) -> list[dict | None]:
    """The node stores looks as JSON: {"1": {...}, "2": {...}} keyed by picture number."""
    if isinstance(value, str):
        try:
            value = json.loads(value) if value.strip() else {}
        except ValueError:
            value = {}
    if isinstance(value, list):
        return [x if isinstance(x, dict) else None for x in value]
    if not isinstance(value, Mapping):
        return []
    numbered = {}
    for key, item in value.items():
        try:
            n = int(key)
        except (TypeError, ValueError):
            continue
        if n >= 1 and isinstance(item, dict):
            numbered[n] = item
    return [numbered.get(i) for i in range(1, max(numbered, default=0) + 1)]


def _clean(look: Mapping, key: str) -> str:
    return re.sub(r"[<>\r\n（）()]+", " ", str(look.get(key) or "")).strip()[:80]


def look_zh(look) -> str:
    """女人，深棕色波波头，上身穿针织开衫，下身穿百褶裙，配饰有蝴蝶结发箍，过膝袜。"""
    if not isinstance(look, Mapping):
        return ""
    who, hair, color, top, bottom, acc, other = (_clean(look, k) for k in ("who", "hair", "hairColor", "top", "bottom", "acc", "other"))
    parts = [who]
    if hair or color:
        human = not who or re.search(r"[人孩男女]", who)      # 猫、狗、机器人这类不说“头发”
        parts.append(color + (hair or ("头发" if human else "毛发")) if color else hair)
    if top:
        parts.append("上身穿" + top)
    if bottom:
        parts.append("下身穿" + bottom)
    if acc:
        parts.append("配饰有" + acc)
    parts.append(other)
    return "，".join(x for x in parts if x)


def env_zh(look) -> str:
    """医院病房，黄昏，晴天，柔和的窗光，温馨的氛围，白墙。"""
    if not isinstance(look, Mapping):
        return ""
    place, time_, weather, light, mood, other = (_clean(look, k) for k in ("place", "time", "weather", "light", "mood", "envOther"))
    if mood and not re.search(r"氛围|感$|风$|风格", mood):
        mood += "的氛围"
    return "，".join(x for x in (place, time_, weather, light, mood, other) if x)


def replace_template_zh(text, extra_tags, audio, look="", scene_pic=None, env=""):
    """人物替换的中文通用六段式。段名、<Picture n> 这类标签和 fully_preserved 这类关键字保持英文（H3 认的是这些）。"""
    forced = audio == "forced"
    lk = f"（{look}）" if look else ""
    more = f"{extra_tags} 是同一个人的其他角度和远近，脸部细节以其中最清楚的那张脸为准。" if extra_tags else ""
    snd = "声音来自 <Audio 1>。" if forced else ""
    lip = "表情和对口型的说话" if audio != "none" else "和表情"
    ev = f"（{env}）" if env else ""
    new_bg = bool(scene_pic or env)
    sp = f"<Picture {scene_pic}>" if scene_pic else ""
    where = " <Subject 2> 的场景里" if scene_pic else f"新的场景里{ev}" if env else "<Video 1> 的同一个地点"
    L = ["subject_definitions:",
         f"{REPLACE_MARK}{lk}，和 <Video 1> 里原来的表演者不是同一个人。脸、脸型、眼睛、眉毛、鼻子、嘴唇、肤色、发型、头发长度，"
         f"以及 <Picture 1> 里身上穿戴的一切都按 <Picture 1>，服装的款式和颜色完全一致。{more}"]
    if scene_pic:
        L.append(f"<Subject 2>：{sp} 里的场景{ev}，地点、布局、主要物件、材质、光线方向和颜色都按 {sp}。")
    L += ["",
          "summary:",
          f"[reference generation] 一段新的视频：<Subject 1> 在{where}，做 <Video 1> 里表演者做的事。"
          f"<Video 1> 里原来的表演者不出现，画面里只有 <Subject 1>，脸、头发、配饰和服装都是 <Picture 1> 的样子。{snd}",
          "",
          "retention_analysis:",
          "<Subject 1> (throughout [Shot 1]): 脸、身份、发型、配饰、服装 fully_preserved from <Picture 1>."]
    if scene_pic:
        L.append(f"<Subject 2> (throughout [Shot 1]): 场景的地点、布局、物件、材质、光线和颜色 fully_preserved from {sp}.")
    L.append("<Video 1> (throughout [Shot 1]): 只有身体动作、手势、转头、表情节奏、镜头取景和手里的道具 attribute_transfer from <Video 1>；原表演者的脸、发型、配饰、服装和 <Video 1> 原来的背景都不保留。"
             if new_bg else
             "<Video 1> (throughout [Shot 1]): 只有身体动作、手势、转头、表情节奏、镜头取景、背景和道具 attribute_transfer from <Video 1>；原表演者的脸、发型、配饰和服装不保留。")
    if forced:
        L.append("<Audio 1> (throughout [Shot 1]): 语音和节奏 fully_copy from <Audio 1>.")
    L += ["",
          "detailed_description:",
          f"[Shot 1] 真人实拍镜头，取景和镜头运动与 <Video 1> 相同。画面里唯一的人物是 <Subject 1>{lk}，每一帧都和 <Picture 1> 一模一样："
          "同样的脸和脸型，同样的发型和头发长度，穿戴着 <Picture 1> 里的全部服饰。"
          "<Subject 1> 从第一帧到最后一帧都穿着和 <Picture 1> 同款同色的服装，身上的配饰和 <Picture 1> 里的一样，不多也不少。"
          "<Video 1> 里表演者的脸、发型、配饰和衣服被完全替换，任何一帧都看不到。"
          f"<Subject 1> 做出和 <Video 1> 里表演者相同的手势、姿态变化、{lip}，拿着同样的道具。"
          + ((f"背景是 <Subject 2>：{sp} 里的地点、布局和物件{ev}。" if scene_pic else f"背景换成新的场景：{env}。")
             + "<Video 1> 原来的背景任何一帧都看不到。场景的光照在 <Subject 1> 的皮肤、头发和衣服上，亮度、色调和影子都和场景一致，像是在现场一起拍下来的。"
             if new_bg else "背景、物件和光线都是 <Video 1> 的，<Subject 1> 的受光与之匹配。")
          + "真实画质，皮肤有自然纹理。",
          f"用户要求：{text}",
          "",
          "overall_soundscape: " + ("与 <Audio 1> 完全一致，口型同步。" if forced
                                    else "现场自然环境声，与动作同步。" if audio == "generate" else "N/A"),
          "",
          "non_diegetic_music: N/A"]
    return "\n".join(L)


def _transfer_template(text, extra, extra_tags, pics_all, forced, audio, scene_pic, env):
    """动作迁移（tela 的中文六段式）。"""
    L = ["subject_definitions:"]
    s1 = "<Subject 1> 是 <Picture 1> 中的目标人物：脸、五官、发型、发饰、身材比例、全身服装、配饰和鞋全部按 <Picture 1>。"
    if extra:
        s1 += f"{extra_tags} 是同一个人的补充参考，提供脸部特写和其他角度的细节，五官以其中最清楚的那张脸为准。"
    L.append(s1)
    L.append("<Subject 2> 是 <Video 1> 中原来那个主要人物完整的身体动作、姿势和面部表演，由 <Subject 1> 完成。")
    if scene_pic:
        L.append(f"<Subject 3> 是 <Picture {scene_pic}> 里的场景" + (f"（{env}）" if env else "") + f"：地点、布局、主要物件、材质、光线方向和颜色全部按 <Picture {scene_pic}>。")
    if forced:
        L.append("<Audio 1> 是 <Video 1> 的同步原声。")
    L += ["", "summary:"]
    reuse = " + audio reuse" if forced else ""
    if scene_pic:
        L.append(f"[reference generation{reuse}] <Subject 1> 在 <Subject 3> 的场景里完成 <Video 1> 里的动作，机位、景别和运镜跟随 <Video 1>，人物的光线和色调跟场景一致。")
    else:
        L.append(f"[reference generation{reuse}] <Subject 1> 在新的场景里完成 <Video 1> 里的动作，机位、景别和运镜跟随 <Video 1>，人物的光线和色调跟场景一致。")
    L += ["", "retention_analysis:",
          f"<Subject 1>: fully_preserved - 长相、脸型、发型、发饰、身材、服装、配饰和鞋全部来自 {pics_all}，受光和色调融入场景。"]
    if scene_pic:
        L.append(f"<Subject 3>: fully_preserved - 场景的布局、物件、材质、光线和颜色来自 <Picture {scene_pic}>。")
    L.append("<Subject 2>: attribute_transfer - 原片的动作、姿势、表情、视线和节奏由 <Subject 1> 完成，原人物的脸、发型、服装和原片的场景都不保留。")
    L.append("<Video 1>: weak_reference - 机位、景别、构图、运镜和动作时间。")
    if forced:
        L.append("<Audio 1>: partially_copy - 原片的声音。")
    L += ["", "detailed_description:"]
    lip = "嘴型配合 <Audio 1>，" if forced else ""
    where = ("<Subject 3> 的场景，布局、物件和光线都按它来" if scene_pic else f"这样的场景：{env}" if env
             else "下面“用户的要求”里写的场景；没有写场景时，用 <Picture 1> 里人物所在的环境")
    L.append(f"[Shot 1] 从第一帧起，画面是{where}。<Subject 1> 从头到脚都是 <Picture 1> 里的样子，看不到的背面按 <Picture 1> 补全。人物在画面里的位置、大小和机位跟 <Video 1> 一样。")
    L.append(f"动作跟随原片：走路、转身、抬手、跳跃、舞步和停下都按 <Video 1> 的姿势、节奏和时间。表情、视线和嘴型逐刻跟随原片，{lip}保持 <Subject 1> 的脸型。头发和衣服随动作自然摆动。")
    L.append("场景的光照在人物的皮肤、头发和每件衣服上，人物的亮度、色调和影子跟场景一致，像是在现场一起拍下来的。运镜跟随 <Video 1>。真实画质，皮肤有自然纹理。")
    L.append(f"用户的要求：{text}")
    L += ["", "overall_soundscape:",
          "<Audio 1> 的原声。" if forced else ("和画面动作同步的现场环境声。" if audio == "generate" else "无。"),
          "", "non_diegetic_music:",
          "<Audio 1> 里的配乐，保持原片的时间。" if forced else "无。"]
    return "\n".join(L)


def expand(text: str, images: int, videos: int, audios: int, looks: Any = None) -> str | None:
    """Fill ``text`` into six sections.  None = send it unchanged (empty, already
    six sections, or no picture / no video connected)."""
    text = (text or "").strip()
    if not text or is_six_section(text) or images < 1 or videos < 1:
        return None
    looks = parse_looks(looks)
    audio = "forced" if audios > 0 else "generate"
    forced = audio == "forced"
    # Appearance: the first card that has a person filled in.
    look = look_zh(next((x for x in looks if look_zh(x)), None))
    # Scene picture: the card with 「背景用这张图」 on (picture 1 is always the person);
    # an untouched switch on a card with only the environment filled counts too.
    is_scene = lambda x: x.get("scene") is True or (x.get("scene") is None and bool(env_zh(x)) and not look_zh(x))
    scene_card = next((i + 1 for i, x in enumerate(looks) if i and x and is_scene(x)), None)
    env = env_zh(looks[scene_card - 1]) if scene_card else ""
    env = env or next((env_zh(x) for x in looks if env_zh(x)), "")
    transfer = bool(TRANSFER_RE.search(text)) and not REPLACE_RE.search(text)
    scene_pic = None
    if transfer and images >= 2:
        m = SCENE_RE.search(text)
        if m:
            n = int(m.group(2) or m.group(3))
            if 2 <= n <= images:
                scene_pic = n
    if scene_card and 2 <= scene_card <= images:
        scene_pic = scene_card
    person_pics = [i for i in range(1, images + 1) if i != scene_pic]
    extra = [i for i in person_pics if i != 1]
    extra_tags = "、".join(f"<Picture {i}>" for i in extra)
    pics_all = "、".join(f"<Picture {i}>" for i in person_pics)
    if not transfer:
        return replace_template_zh(text, extra_tags, audio, look, scene_pic, env)
    full = _transfer_template(text, extra, extra_tags, pics_all, forced, audio, scene_pic, env)
    if look:
        full = full.replace("<Subject 1> 是 <Picture 1> 中的目标人物", f"<Subject 1> 是 <Picture 1> 中的目标人物（{look}）", 1)
    return full


# Templates offered by the node's 模板 menu (same as the tela WebUI's 人物替换 page).
TEMPLATES = [
    ("人物替换 · 自动补齐", "把 <Video 1> 里的人换成 <Picture 1> 里的人，保留原视频的动作、表情、镜头运动和光线，真实画质，皮肤有自然纹理。"),
    ("人物替换 · 六段式手动填写", "subject_definitions:\n<Subject 1> 是 <Picture 1> 中的目标人物：脸、五官、［发型］、身材比例、［上衣］、［下装］和［配饰］全部按 <Picture 1>。\n<Subject 2> 是 <Video 1> 中那个［原人物的一句外观］完整的身体动作和面部表演，由 <Subject 1> 完成。\n<Audio 1> 是 <Video 1> 的同步原声。\n\nsummary:\n[video editing + audio reuse] 把 <Video 1> 里［在哪、做什么］的［原人物］换成 <Subject 1>，动作和表情跟随原片，人物和画面一样是［一句环境色］，场景和镜头保留原片。\n\nretention_analysis:\n<Subject 1>: fully_preserved - 长相、脸型、发型、身材、服装和配饰全部来自 <Picture 1>，整体色调和受光融入 <Video 1>。\n<Video 1>: weak_reference - 场景、其他人物、道具、光线、色调、机位、景别、运镜和节奏。\n<Subject 2>: attribute_transfer - 原片的动作、姿势、表情、视线和嘴型由 <Subject 1> 完成。\n<Audio 1>: partially_copy - 原片的声音。\n\ndetailed_description:\n[Shot 1] 从这个镜头的第一帧起，<Video 1> 里［位置 + 外观］的那个人就是 <Subject 1>，从头到脚都是 <Picture 1> 里的样子。原人物的［发型、上衣、下装、配饰］，换成人物的［发型、上衣、下装、配饰］。人物手里拿的东西照原片。\n动作跟随原片：［一两句动作，按顺序］。表情、眉眼、眨眼、视线和嘴型逐刻跟随原片，嘴型配合 <Audio 1>，转头和换角度时保持 <Subject 1> 的脸型。头发和衣服随动作自然摆动。\n［环境色：画面整体是什么颜色，人物的皮肤、头发和每件衣服在这种光下是什么颜色］\n服装的款式和本来的颜色按 <Picture 1>，跟周围画面融成一体，像是在原片现场一起拍下来的。场景、光线、景别和运镜保留原片。真实画质，皮肤有自然纹理。\n\noverall_soundscape:\n<Audio 1> 的原声。\n\nnon_diegetic_music:\n<Audio 1> 里的配乐，保持原片的时间。"),
    ("动作迁移", "<Picture 1> 里的人在［场景］中，完整做出 <Video 1> 里的动作，镜头跟随人物，表情自然变化，真实画质。"),
    ("多图参考", "<Picture 1> 是人物全身，<Picture 2> 是脸部特写。把 <Video 1> 里的人换成这个人，五官以 <Picture 2> 为准，保留动作和光线。"),
]


def register_routes(routes, prefix: str = "/feihou_easy_h3"):
    """POST {prefix}/lite_fill: the Setup Lite node's 预览 / 模板 menu (RH uses /feihou_easy_h3_rh)."""
    from aiohttp import web

    @routes.post(prefix + "/lite_fill")
    async def _lite_fill(request):
        try:
            body = await request.json() if request.can_read_body else {}
            body = body if isinstance(body, dict) else {}
            count = lambda key: max(0, int(body.get(key) or 0))
            text = str(body.get("prompt") or "")
            full = expand(text, count("images"), count("videos"), count("audios"), body.get("looks"))
            return web.json_response({"ok": True, "prompt": full, "six": is_six_section(text)})
        except Exception as exc:
            return web.json_response({"ok": False, "error": str(exc)}, status=400)

    @routes.get(prefix + "/lite_templates")
    async def _lite_templates(_request):
        return web.json_response({"ok": True, "templates": [{"name": n, "text": t} for n, t in TEMPLATES],
                                  "negative": REPLACE_NEG_ZH, "cfg": REPLACE_CFG})
