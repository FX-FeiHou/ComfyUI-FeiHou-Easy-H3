import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import {
    VIDEO_SIZES, DEFAULT_VIDEO_OPTS, normalizeVideoOpts, applyVideoChange, windowSeconds,
    formatClockRange, parseClockRange, describeWindow, effectiveFps,
} from "./feihou_easy_h3_media_settings.js";

// FeiHou Easy H3 frontend: embedded media gallery and prompt references.

const NODE_CLASS = "FeiHouEasyH3";
// Split edition: media gallery node + setup node (all other behaviour shared).
const MEDIA_CLASS = "FeiHouEasyH3Media";
const CORE_CLASS = "FeiHouEasyH3Setup";
// Setup Lite: Setup with a tela-style prompt box (person swap / motion transfer only).
const LITE_CLASS = "FeiHouEasyH3SetupLite";
const LITE_TITLE = "FeiHou Easy H3 Setup Lite";
// Setup has no widgets beyond the main node's; continuation lives in the
// separate FeiHou Easy H3 Continuous node.
const CONTINUOUS_SETUP_WIDGET_NAMES = [];
const CORE_MEDIA_INPUT = "h3_media";
const CORE_TITLE = "FeiHou Easy H3 Setup";
const MEDIA_TITLE = "FeiHou Easy H3 Media";
const BRIDGE_CLASS = "FeiHouEasyH3MediaBridge";
// Media Bridge sockets and the fixed media_* slot each one fills on Setup.
// A video's synchronized soundtrack (video_N_audio) becomes the next <Audio N>
// after any RefMod audio and before standalone audio, exactly like the backend;
// it has no media_* slot of its own, so its @ reference stays the literal tag.
const BRIDGE_SLOTS = [
    ...Array.from({ length: 9 }, (_, i) => ({ name: `image_${i + 1}`, media_type: "image", slot: i + 1 })),
    ...Array.from({ length: 3 }, (_, i) => ({ name: `video_${i + 1}`, media_type: "video", slot: 10 + i })),
    ...Array.from({ length: 3 }, (_, i) => ({ name: `video_${i + 1}_audio`, media_type: "audio", soundtrack_of: `video_${i + 1}`, slot: 16 + i })),
    ...Array.from({ length: 3 }, (_, i) => ({ name: `audio_${i + 1}`, media_type: "audio", slot: 13 + i })),
];
const LOADER_CLASS = "FeiHouEasyH3Loader";
const REMIX_LOADER_CLASS = "FeiHouEasyH3RemixLoader";
const ADAPTER_CLASS = "FeiHouEasyH3ModelAdapter";
const OUTPUT_CLASS = "FeiHouEasyH3Output";
const PROMPT_PREVIEW_CLASS = "FeiHouEasyH3PromptPreview";
const LINKS_PROP = "minimax_h3_virtual_media_links";
const EMBEDDED_MEDIA_PROP = "feihou_h3_embedded_media";
const PROMPT_DOC_PROP = "minimax_h3_prompt_reference_doc";
const PROMPT_VIEW_PROP = "minimax_h3_prompt_view_mode";
const PROMPT_OPTIMIZER_SETTINGS_ENDPOINT = "/feihou_easy_h3/prompt_optimizer_settings";
const PROMPT_OPTIMIZER_SETTINGS_DEFAULTS = Object.freeze({
    active_provider: "zhipu",
    providers: [],
    active_scheme: "none",
    custom_schemes: [],
    schemes: [],
    read_media: false,
    local: { model: "", mmproj: "", device: "auto", max_tokens: 4096, context_length: 32768 },
    local_catalog: { models: [], projectors: [], missing_transformers: [], gguf_available: false },
});
let promptOptimizerSettingsCache = { ...PROMPT_OPTIMIZER_SETTINGS_DEFAULTS };
let promptOptimizerSettingsLoaded = false;
let promptOptimizerSettingsPromise = null;
const RUNTIME_REF_PREFIX = "__MINIMAX_H3_REF_";
const UNRESOLVED_REF_PREFIX = "__MINIMAX_H3_UNRESOLVED_REF_";
const DIALOGUE_CLASS = "h3-dialogue-block";
const PROMPT_VIEW_STRUCTURED = "structured";
const PROMPT_VIEW_RAW = "raw";
const PROMPT_GUIDES = [
    { value: "refmod", zh: "RefMod", en: "RefMod" },
    // Saved workflows may hold the old display names: keep them as aliases.
    { value: "feihou_h3_swap", zh: "小肥猴H3人物替换（英文）", en: "FeiHou H3 Person Swap (English)" },
    { value: "feihou_h3_swap_zh", zh: "小肥猴H3人物替换（中文）", en: "FeiHou H3 Person Swap (Chinese)" },
    { value: "feihou_h3_motion", zh: "小肥猴H3动作迁移（英文）", en: "FeiHou H3 Motion Transfer (English)",
      aliases: ["小肥猴H3动作迁移", "FeiHou H3 Motion Transfer"] },
    { value: "feihou_h3_motion_zh", zh: "小肥猴H3动作迁移（中文）", en: "FeiHou H3 Motion Transfer (Chinese)" },
    { value: "none", zh: "\u4ec5\u901a\u7528\u65b9\u6848", en: "General only" },
    { value: "r2va_enhanced", zh: "R2VA \u52a0\u5f3a\u7248", en: "R2VA Enhanced" },
    { value: "3d_animation_short", zh: "3D \u52a8\u753b\u77ed\u7247", en: "3D Animation Short" },
    { value: "brand_promo", zh: "\u54c1\u724c\u5ba3\u4f20\u7247", en: "Brand Promo Video" },
    { value: "coop_game_intro", zh: "\u5408\u4f5c\u6e38\u620f\u5f00\u573a", en: "Co-op Game Intro" },
    { value: "handdrawn_live", zh: "\u624b\u7ed8\u5b9e\u62cd\u878d\u5408", en: "Hand-drawn Live-action" },
    { value: "minimalist_product_ad", zh: "\u6781\u7b80\u4ea7\u54c1\u5e7f\u544a", en: "Minimalist Product Ad" },
    { value: "music_video_subtitle", zh: "\u97f3\u4e50\u89c6\u9891\u5b57\u5e55", en: "Music Video Subtitle" },
    { value: "paper_collage", zh: "\u7eb8\u5f20\u62fc\u8d34\u89e3\u8bf4", en: "Paper Collage Explainer" },
    { value: "papercraft_stop_motion", zh: "\u7eb8\u827a\u5b9a\u683c\u89e3\u8bf4", en: "Papercraft Stop-motion" },
];
const MODE_IMAGE = "image";
const MODE_REFERENCE = "reference";
const KEYFRAME_FIRST = "first";
const RESOLUTION_CUSTOM = "custom";
const REF_IMAGE_DEFAULT = "480";
const REF_IMAGE_MATCH = "match";
const REF_IMAGE_SHORT_EDGES = ["480", "544", "640", "736", "768", "832", "928", "1024", "1088"];
const MAX_MEDIA = 15;
const MIN_SECONDS = 0.2;
const MAX_SECONDS = 30;
const PROMPT_HISTORY_LIMIT = 120;
const PROMPT_UNDO_VERSION = "2026-08-05-editor-undo-shield-v1";
const CARET_SENTINEL = "\u200B";
const AUDIO_ICON_SVG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Crect x='0.5' y='10' width='3' height='4' rx='1.5' fill='%2300e2bb'/%3E%3Crect x='5.5' y='7' width='3' height='10' rx='1.5' fill='%2300e2bb'/%3E%3Crect x='10.5' y='4' width='3' height='16' rx='1.5' fill='%2300e2bb'/%3E%3Crect x='15.5' y='7' width='3' height='10' rx='1.5' fill='%2300e2bb'/%3E%3Crect x='20.5' y='10' width='3' height='4' rx='1.5' fill='%2300e2bb'/%3E%3C/svg%3E";
// Follow ComfyUI's own Locale setting rather than the operating-system or
// browser language.  Node schema labels use the native `locales/` files;
// this helper keeps the embedded gallery and custom dialogs in step with it.
function currentComfyLocale() {
    return String(app.ui?.settings?.getSettingValue?.("Comfy.Locale") || globalThis.navigator?.language || globalThis.navigator?.languages?.[0] || "en");
}
function isChineseComfyLocale() {
    return /^(zh)(?:[-_]|$)/i.test(currentComfyLocale());
}
const PRIMARY_BROWSER_LANGUAGE = currentComfyLocale();
const ZH_BROWSER = /^(zh)(?:[-_]|$)/i.test(PRIMARY_BROWSER_LANGUAGE);
const t = (zh, en) => (ZH_BROWSER ? zh : en);
const TEXT = {
    image: ZH_BROWSER ? "\u56fe\u7247" : "Image",
    video: ZH_BROWSER ? "\u89c6\u9891" : "Video",
    audio: ZH_BROWSER ? "\u97f3\u9891" : "Audio",
    loadImage: ZH_BROWSER ? "\u52a0\u8f7d\u56fe\u7247" : "Load image",
    loadVideo: ZH_BROWSER ? "\u52a0\u8f7d\u89c6\u9891" : "Load video",
    loadAudio: ZH_BROWSER ? "\u52a0\u8f7d\u97f3\u9891" : "Load audio",
    deleteLink: ZH_BROWSER ? "\u5220\u9664" : "Delete",
    promptPlaceholder: "Prompt...",
    rawPromptPlaceholder: ZH_BROWSER ? "\u539f\u59cb\u63d0\u793a\u8bcd..." : "Raw prompt...",
    showRawPrompt: ZH_BROWSER ? "\u663e\u793a\u539f\u59cb\u63d0\u793a\u8bcd" : "Show raw prompt",
    showStructuredPrompt: ZH_BROWSER ? "\u8fd4\u56de\u7ed3\u6784\u5316\u7f16\u8f91" : "Back to structured editor",
    optimizePrompt: ZH_BROWSER ? "\u63d0\u793a\u8bcd\u4f18\u5316" : "Prompt optimization",
    regeneratePrompt: ZH_BROWSER ? "\u91cd\u65b0\u751f\u6210" : "Regenerate",
    optimizerSettings: ZH_BROWSER ? "\u63d0\u793a\u8bcd\u4f18\u5316\u8bbe\u7f6e" : "Prompt optimization settings",
    settingsOpen: ZH_BROWSER ? "\u6253\u5f00\u63d0\u793a\u8bcd\u4f18\u5316 API \u8bbe\u7f6e" : "Open prompt optimization API settings",
    settingsSave: ZH_BROWSER ? "\u4fdd\u5b58" : "Save",
    settingsCancel: ZH_BROWSER ? "\u53d6\u6d88" : "Cancel",
    settingsClose: ZH_BROWSER ? "\u5173\u95ed" : "Close",
    settingsSaved: ZH_BROWSER ? "\u63d0\u793a\u8bcd\u4f18\u5316 API \u8bbe\u7f6e\u5df2\u4fdd\u5b58" : "Prompt optimization API settings saved",
    settingsLoadFailed: ZH_BROWSER ? "\u65e0\u6cd5\u8bfb\u53d6\u63d0\u793a\u8bcd\u4f18\u5316 API \u8bbe\u7f6e" : "Unable to load prompt optimization API settings",
    apiFormat: ZH_BROWSER ? "API \u683c\u5f0f" : "API format",
    apiUrl: ZH_BROWSER ? "API \u5730\u5740" : "API URL",
    apiKey: "API Key",
    apiModel: ZH_BROWSER ? "\u6a21\u578b\u540d" : "Model",
    promptGuide: ZH_BROWSER ? "\u63d0\u793a\u8bcd\u65b9\u6848" : "Prompt Guide",
    readMedia: ZH_BROWSER ? "\u8bfb\u53d6\u5df2\u8fde\u63a5\u5a92\u4f53" : "Read connected media",
    optimizerMissing: ZH_BROWSER ? "\u8bf7\u5148\u6253\u5f00 API \u8bbe\u7f6e\u5e76\u586b\u5199 API \u5730\u5740\u3001API Key \u548c\u6a21\u578b\u540d\u3002" : "Open API settings and enter the API URL, API key, and model first.",
    optimizerDisabled: ZH_BROWSER ? "\u8bf7\u5148\u6253\u5f00\u9ad8\u7ea7\u9009\u9879\uff0c\u5e76\u9009\u62e9\u4e00\u4e2a API \u63a5\u53e3\u3002" : "Enable Advanced options and select an API provider first.",
    optimizerFailed: ZH_BROWSER ? "\u63d0\u793a\u8bcd\u4f18\u5316\u5931\u8d25" : "Prompt optimization failed",
    optimizerRunning: ZH_BROWSER ? "\u6b63\u5728\u4f18\u5316" : "Optimizing",
    optimizerDone: ZH_BROWSER ? "\u4f18\u5316\u5b8c\u6210" : "Optimization complete",
    optimizerError: ZH_BROWSER ? "\u4f18\u5316\u5931\u8d25" : "Optimization failed",
    promptExternalConnected: ZH_BROWSER ? "\u63d0\u793a\u8bcd\u6765\u81ea\u5916\u90e8\u6587\u672c\u8fde\u63a5" : "Prompt supplied by external text input",
    referencePromptPlaceholder: ZH_BROWSER ? "Prompt... \u8f93\u5165 @ \u5f15\u7528\u5df2\u8fde\u63a5\u7d20\u6750" : "Prompt... Type @ to reference connected media",
    mentionTitle: ZH_BROWSER ? "\u5f15\u7528\u7d20\u6750" : "Reference media",
    mentionEmpty: ZH_BROWSER ? "\u5148\u5c06\u7d20\u6750\u8fde\u63a5\u5230\u4e3b\u8282\u70b9" : "Connect media to the main node first",
    mainTitle: "ComfyUI-FeiHou-Easy-H3",
    loaderTitle: ZH_BROWSER ? "FeiHou Easy H3 \u52a0\u8f7d\u5668" : "FeiHou Easy H3 Loader",
    remixLoaderTitle: ZH_BROWSER ? "FeiHou Easy H3 Remix\u52a0\u8f7d\u5668" : "FeiHou Easy H3 Remix Loader",
    adapterTitle: ZH_BROWSER ? "FeiHou Easy H3 \u6a21\u578b\u4e2d\u8f6c" : "FeiHou Easy H3 Model Bridge",
    outputTitle: ZH_BROWSER ? "FeiHou Easy H3 \u8f93\u51fa" : "FeiHou Easy H3 Output",
    category: "FeiHou Easy H3",
    mode: ZH_BROWSER ? "\u6a21\u5f0f" : "Mode",
    prompt: ZH_BROWSER ? "\u63d0\u793a\u8bcd" : "Prompt",
    resolution: ZH_BROWSER ? "\u5206\u8fa8\u7387" : "Resolution",
    aspectRatio: ZH_BROWSER ? "\u5bbd\u9ad8\u6bd4" : "Aspect ratio",
    width: ZH_BROWSER ? "\u5bbd\u5ea6" : "Width",
    height: ZH_BROWSER ? "\u9ad8\u5ea6" : "Height",
    audioDurationAuto: ZH_BROWSER ? "自动时长对齐" : "Automatic duration alignment",
    seconds: ZH_BROWSER ? "\u79d2\u6570" : "Seconds",
    advanced: ZH_BROWSER ? "\u9ad8\u7ea7\u9009\u9879" : "Advanced options",
    forceOffload: ZH_BROWSER ? "\u5f3a\u5236\u5378\u8f7d\uff08\u542b\u91c7\u6837\u540e\u7f13\u5b58\u56de\u6536\uff09" : "Force offload (with post-sampling cache release)",
    lowVramStreamedAttention: ZH_BROWSER ? "\u5b8c\u6574\u4f4e\u663e\u5b58\u5206\u5757\uff08\u5b9e\u9a8c\uff09" : "Complete low-VRAM streamed blocks (experimental)",
    referenceTextOnly: ZH_BROWSER ? "参考素材仅文本编码（不生成参考 latent）" : "Text-encoder-only references (no reference latents)",
    promptOptimizerEnabled: ZH_BROWSER ? "\u63d0\u793a\u8bcd\u4f18\u5316" : "Prompt optimization",
    promptOptimizerSettings: ZH_BROWSER ? "\u6253\u5f00\u63d0\u793a\u8bcd\u4f18\u5316 API \u8bbe\u7f6e" : "Optimizer settings",
    promptOptimizerSceneGuide: ZH_BROWSER ? "\u63d0\u793a\u8bcd\u65b9\u6848" : "Prompt Guide",
    promptOptimizerProvider: ZH_BROWSER ? "API \u670d\u52a1/\u6a21\u578b" : "API service/model",
    fps: ZH_BROWSER ? "\u5e27\u7387 (FPS)" : "Frame rate (FPS)",
    keyframeRole: ZH_BROWSER ? "\u9996\u5c3e\u5e27\u8bbe\u7f6e" : "First/last frame setup",
    refImageSize: ZH_BROWSER ? "\u53c2\u8003\u56fe\u5c3a\u5bf8\uff08\u77ed\u8fb9\uff09" : "Reference image size (short edge)",
    referenceMentionMode: ZH_BROWSER ? "@\u5f15\u7528\u65b9\u5f0f" : "@ reference mode",
    mentionByFilename: ZH_BROWSER ? "\u6309\u6587\u4ef6\u540d" : "By filename",
    mentionByIndex: ZH_BROWSER ? "\u6309\u5e8f\u53f7" : "By index",
    bundle: ZH_BROWSER ? "H3 \u6a21\u578b\u7ec4\u5408" : "H3 model bundle",
    fl2vaModel: ZH_BROWSER ? "FL2VA \u6a21\u578b" : "FL2VA model",
    ref2vaModel: ZH_BROWSER ? "REF2VA \u6a21\u578b" : "REF2VA model",
    textEncoder: ZH_BROWSER ? "\u6587\u672c\u7f16\u7801\u5668" : "Text encoder",
    videoVae: ZH_BROWSER ? "\u89c6\u9891 VAE" : "Video VAE",
    audioVae: ZH_BROWSER ? "\u97f3\u9891 VAE" : "Audio VAE",
    customSecondSampling: ZH_BROWSER ? "\u81ea\u5b9a\u4e49\u4e8c\u91c7\u6a21\u578b" : "Custom second-pass models",
    secondFl2vaModel: ZH_BROWSER ? "\u4e8c\u91c7 FL2VA \u6a21\u578b" : "Second-pass FL2VA model",
    secondRef2vaModel: ZH_BROWSER ? "\u4e8c\u91c7 REF2VA \u6a21\u578b" : "Second-pass REF2VA model",
    secondSamplingUseLora: ZH_BROWSER ? "\u4e8c\u91c7\u4f7f\u7528 LoRA" : "Use LoRA for second pass",
    loraStack: ZH_BROWSER ? "LoRA \u5806\u6808" : "LoRA stack",
    remixModel: ZH_BROWSER ? "Remix \u4e3b\u6a21\u578b" : "Remix main model",
    secondSamplingModel: ZH_BROWSER ? "\u4e8c\u91c7\u6a21\u578b" : "Second-pass model",
    firstPassLoraStack: ZH_BROWSER ? "\u4e00\u91c7 LoRA" : "First-pass LoRA",
    secondPassLoraStack: ZH_BROWSER ? "\u4e8c\u91c7 LoRA" : "Second-pass LoRA",
    noneModel: ZH_BROWSER ? "\u65e0" : "None",
    outputModel: "Model",
    outputSecondSamplingModel: ZH_BROWSER ? "\u4e8c\u6b21\u91c7\u6837\u6a21\u578b" : "Second sampling model",
    outputConditioning: "Conditioning",
    outputLatent: "Latent",
    outputClip: "CLIP",
    outputVideoVae: "Video VAE",
    outputAudioVae: "Audio VAE",
    outputAudio1: ZH_BROWSER ? "\u97f3\u9891\u8f93\u51fa" : "Audio output",
    outputFps: "FPS",
    outputPromptPreview: ZH_BROWSER ? "\u63d0\u793a\u8bcd\u53cd\u63a8\u8f93\u51fa" : "Prompt inference output",
    outputContext: "H3 Context",
    inputMedia: "Media",
    embeddedMedia: ZH_BROWSER ? "\u8282\u70b9\u5185\u5d4c\u5a92\u4f53" : "Embedded media",
    embeddedImages: ZH_BROWSER ? "\u53c2\u8003\u56fe\u7247 \u00b7 9" : "Reference images \u00b7 9",
    embeddedVideos: ZH_BROWSER ? "\u53c2\u8003\u89c6\u9891 \u00b7 3" : "Reference videos \u00b7 3",
    embeddedAudios: ZH_BROWSER ? "\u53c2\u8003\u97f3\u9891 \u00b7 3" : "Reference audio \u00b7 3",
    audioTrim: ZH_BROWSER ? "\u65f6\u95f4\u622a\u53d6" : "Trim range",
    audioTrimPlaceholder: "00:00:000",
    audioPreviewPlay: ZH_BROWSER ? "播放当前截取片段" : "Play trimmed media",
    audioPreviewStop: ZH_BROWSER ? "\u505c\u6b62\u64ad\u653e" : "Stop playback",
    audioPreviewMissing: ZH_BROWSER ? "\u8bf7\u5148\u4e0a\u4f20\u5bf9\u5e94\u7684\u53c2\u8003\u97f3\u9891" : "Upload the reference audio first",
    embeddedPick: ZH_BROWSER ? "\u70b9\u51fb\u6216\u62d6\u5165\u6587\u4ef6" : "Click or drop a file",
    mediaSettings: ZH_BROWSER ? "媒体设置" : "Media settings",
    mediaSettingsEmpty: ZH_BROWSER ? "先载入视频再设置" : "Load a video first",
    embeddedReorder: ZH_BROWSER ? "\u6309\u4f4f\u5e76\u62d6\u52a8\u4ee5\u8c03\u6574\u987a\u5e8f" : "Drag to reorder",
    embeddedDisabled: ZH_BROWSER ? "\u56fe\u751f\u89c6\u9891\u6a21\u5f0f\u4ec5\u4f7f\u7528\u524d 2 \u5f20\u56fe" : "Image mode uses the first 2 images",
    embeddedUploading: ZH_BROWSER ? "\u4e0a\u4f20\u4e2d\u2026" : "Uploading\u2026",
};
const OPTION_DEFS = {
    audio_duration_auto: {
        off: ZH_BROWSER ? "关闭" : "Off",
        auto: ZH_BROWSER ? "自动" : "Auto",
        video1: ZH_BROWSER ? "对齐Video1" : "Align Video 1",
        video2: ZH_BROWSER ? "对齐Video2" : "Align Video 2",
        video3: ZH_BROWSER ? "对齐Video3" : "Align Video 3",
        audio1: ZH_BROWSER ? "对齐Audio1" : "Align Audio 1",
        audio2: ZH_BROWSER ? "对齐Audio2" : "Align Audio 2",
        audio3: ZH_BROWSER ? "对齐Audio3" : "Align Audio 3",
    },
    mode: {
        [MODE_IMAGE]: ZH_BROWSER ? "\u56fe\u751f\u6216\u9996\u5c3e\u5e27" : "I2V or First/Last Frame",
        [MODE_REFERENCE]: ZH_BROWSER ? "\u53c2\u8003\u751f\u89c6\u9891" : "Reference-to-video",
    },
    keyframe_role: {
        first: ZH_BROWSER ? "\u9996\u5e27\u4f18\u5148" : "First frame priority",
        last: ZH_BROWSER ? "\u5c3e\u5e27\u4f18\u5148" : "Last frame priority",
    },
    ref_image_size: {
        [REF_IMAGE_MATCH]: ZH_BROWSER ? "匹配生成分辨率" : "Match generation size",
        ...Object.fromEntries(REF_IMAGE_SHORT_EDGES.map((value) => [value, value])),
    },
    reference_mention_mode: {
        filename: ZH_BROWSER ? "\u6309\u6587\u4ef6\u540d" : "By filename",
        index: ZH_BROWSER ? "\u6309\u5e8f\u53f7" : "By index",
    },
    prompt_optimizer_scene_guide: {
        none: ZH_BROWSER ? "\u4ec5\u901a\u7528\u65b9\u6848" : "General only",
    },
    resolution: {
        "360P": "360P",
        "416P": "416P",
        "480P": "480P",
        "540P": "540P",
        "640P": "640P",
        "720P": "720P",
        "768P": "768P",
        "832P": "832P",
        "928P": "928P",
        "1024P": "1024P",
        "1080P": "1080P",
        [RESOLUTION_CUSTOM]: "Custom",
    },
    aspect_ratio: {
        "1:1": "1:1",
        "2:3": "2:3",
        "3:2": "3:2",
        "3:4": "3:4",
        "4:3": "4:3",
        "9:16": "9:16",
        "16:9": "16:9",
        "21:9": "21:9",
    },
};
const OPTION_ALIASES = {
    mode: {
        [MODE_IMAGE]: MODE_IMAGE,
        "\u56fe\u751f\u6216\u9996\u5c3e\u5e27": MODE_IMAGE,
        "\u56fe\u751f\u6216\u9996\u5c3e\u5e27\u89c6\u9891": MODE_IMAGE,
        "I2V or First/Last Frame": MODE_IMAGE,
        [MODE_REFERENCE]: MODE_REFERENCE,
        "\u53c2\u8003\u751f\u89c6\u9891": MODE_REFERENCE,
        "Reference-to-video": MODE_REFERENCE,
    },
    keyframe_role: {
        first: "first",
        "\u9996\u5e27\u4f18\u5148": "first",
        "First frame priority": "first",
        last: "last",
        "\u5c3e\u5e27\u4f18\u5148": "last",
        "Last frame priority": "last",
    },
    ref_image_size: {
        ...Object.fromEntries(REF_IMAGE_SHORT_EDGES.flatMap((value) => [
            [value, value],
            [`\u77ed\u8fb9 ${value}`, value],
            [`Short edge ${value}`, value],
        ])),
        match: REF_IMAGE_MATCH,
        "\u5339\u914d\u751f\u6210\u5206\u8fa8\u7387": REF_IMAGE_MATCH,
        "Match generation size": REF_IMAGE_MATCH,
        "1k": "1024",
        "1.5k": "1088",
        "2k": "1088",
        original: "1088",
    },
    reference_mention_mode: {
        filename: "filename",
        "\u6309\u6587\u4ef6\u540d": "filename",
        "By filename": "filename",
        index: "index",
        "\u6309\u5e8f\u53f7": "index",
        "By index": "index",
    },
};
const COLOR_IMAGE = "#5aa9f0";
const COLOR_LINK_BORDER = "rgba(0,0,0,0.5)";
const COMFY_NATIVE_LINK_COLOR = "#9A9";
const LABELS = {
    image: TEXT.image,
    video: TEXT.video,
    audio: TEXT.audio,
};
const LOADERS = {
    image: { classType: "LoadImage", label: TEXT.loadImage },
    video: { classType: "LoadVideo", label: TEXT.loadVideo },
    audio: { classType: "LoadAudio", label: TEXT.loadAudio },
};

let installed = false;
let patchedCanvas = false;
let patchedPrompt = false;
let linkMenu = null;
let createMenu = null;
let quickCreateCaptureCanvas = null;
let quickCreateCaptureCleanup = null;
let activePromptNode = null;
let lastCapturedDropAt = 0;
let deferredCreateMenuPending = false;
let deferredCreateMenuToken = 0;
const videoThumbnailCache = new Map();
let mentionPreviewRefreshTimer = null;
let suppressNativeDropUntil = 0;
let nativeSearchSuppressStyle = null;
let releaseCreateMenuLinkHold = null;
let nativeThemeWatcherInstalled = false;
let lastVueNodesMode = null;

function nodeMatchesClass(node, className, displayName, installedMarker) {
    if (!node) return false;
    // Class identity owns a node. Titles are user-editable; prototype flags
    // only prevent duplicate installation and must never claim foreign nodes.
    const candidates = [
        node.comfyClass,
        node.type,
        node.constructor?.comfyClass,
        node.constructor?.type,
        node.constructor?.nodeData?.name,
    ];
    const identity = candidates.find((value) => typeof value === "string" && value.length > 0);
    return identity === className;
}

// Serialized workflow data must be plain JSON. node.properties is reactive in
// the new frontend, so values read from it can be Vue Proxies, which break
// structuredClone (e.g. when a workflow is loaded from a saved video).
function plainCopy(value) {
    if (value === undefined) return undefined;
    try {
        return JSON.parse(JSON.stringify(value));
    } catch {
        return value;
    }
}

function isTarget(node) {
    return nodeMatchesClass(node, NODE_CLASS, TEXT.mainTitle, "__feihouStandardH3EasyNodeInstalled")
        || isCoreNode(node);
}

function isCoreNode(node) {
    return nodeMatchesClass(node, CORE_CLASS, CORE_TITLE, "__feihouStandardH3EasyNodeInstalled")
        || isLiteNode(node);
}

function isLiteNode(node) {
    return nodeMatchesClass(node, LITE_CLASS, "", "__feihouStandardH3EasyNodeInstalled");
}

function isMediaNode(node) {
    return nodeMatchesClass(node, MEDIA_CLASS, MEDIA_TITLE, "__feihouStandardH3MediaNodeInstalled");
}

function isBridgeNode(node) {
    return nodeMatchesClass(node, BRIDGE_CLASS, "", "");
}

// The Media node that feeds a Core node (direct link, Reroute, or KJ Set/Get).
function mediaHostNode(node, depth = 0, matches = isMediaNode) {
    if (!node || depth > 8) return null;
    if (matches(node)) return node;
    const graph = node.graph || app.graph;
    let input = null;
    if (isCoreNode(node)) input = (node.inputs || []).find((item) => String(item?.name || "") === CORE_MEDIA_INPUT);
    else if (String(node.type || "") === "Reroute") input = node.inputs?.[0];
    else if (String(node.type || "") === "GetNode") {
        const name = node.widgets?.[0]?.value;
        const setter = (graph?._nodes || []).find((item) => String(item?.type || "") === "SetNode" && item.widgets?.[0]?.value === name);
        return setter ? mediaHostNode(setter, depth + 1, matches) : null;
    } else if (String(node.type || "") === "SetNode") input = node.inputs?.[0];
    if (!input || input.link == null) return null;
    const link = getNativeGraphLink(graph, input.link);
    const originId = link?.origin_id ?? link?.originId;
    const origin = originId == null ? null : graph?.getNodeById?.(originId);
    return origin ? mediaHostNode(origin, depth + 1, matches) : null;
}

// The Media Bridge that feeds a Core node, found the same way.
function bridgeHostNode(node) {
    return isCoreNode(node) ? mediaHostNode(node, 0, isBridgeNode) : null;
}

// Where media edits for this node are stored (Core -> its Media node).
function mediaStoreNode(node) {
    return isCoreNode(node) ? mediaHostNode(node) : node;
}

function notifyMediaConsumers(mediaNode) {
    for (const node of app.graph?._nodes || []) {
        if (!isCoreNode(node) || (mediaHostNode(node) !== mediaNode && bridgeHostNode(node) !== mediaNode)) continue;
        syncAudioDurationAuto(node);
        renderEditorFromNode(node);
    }
    requestMentionPreviewRefresh();
}

function isLoader(node) {
    return nodeMatchesClass(node, LOADER_CLASS, TEXT.loaderTitle, "__feihouStandardH3EasyLoaderInstalled");
}

function isRemixLoader(node) {
    return nodeMatchesClass(node, REMIX_LOADER_CLASS, TEXT.remixLoaderTitle, "__feihouStandardH3EasyRemixLoaderInstalled");
}

function isAdapter(node) {
    return nodeMatchesClass(node, ADAPTER_CLASS, TEXT.adapterTitle, "__feihouStandardH3EasyAdapterInstalled");
}

function isOutput(node) {
    return nodeMatchesClass(node, OUTPUT_CLASS, TEXT.outputTitle, "__feihouStandardH3EasyOutputInstalled");
}

function canonicalOption(name, value) {
    if (name === "audio_duration_auto") return durationAlignment(value);
    const raw = String(value ?? "");
    const alias = OPTION_ALIASES[name]?.[raw];
    if (alias !== undefined) return alias;
    const definition = OPTION_DEFS[name];
    if (definition) {
        for (const [key, label] of Object.entries(definition)) {
            if (raw === key || raw === label) return key;
        }
    }
    return raw;
}

function canonicalPromptGuide(value) {
    const raw = String(value ?? "");
    const found = PROMPT_GUIDES.find((item) => raw === item.value || raw === item.zh || raw === item.en
        || (item.aliases || []).includes(raw));
    if (found) return found.value;
    // Preserve a custom scheme while the global settings are still loading.
    // Once settings arrive, localizeComboWidget replaces it with its display name.
    return raw.startsWith("custom_") ? raw : "none";
}

function promptOptimizerServiceEntries() {
    const entries = [];
    for (const provider of promptOptimizerSettingsCache.providers) {
        const models = [...new Set([...(provider.llm_models || []), ...(provider.vlm_models || [])].map(String).filter(Boolean))];
        for (const model of models) {
            entries.push({
                value: `${provider.id}/${model}`,
                label: `${provider.name}/${model}`,
                provider_id: provider.id,
                model,
            });
        }
    }
    return entries;
}

function canonicalPromptProvider(value) {
    const raw = String(value ?? "").trim();
    const entries = promptOptimizerServiceEntries();
    if (!raw || raw === "disabled" || raw === "none") return entries[0]?.value || "";
    const entry = entries.find((item) => raw === item.value || raw === item.label);
    if (entry) return entry.value;
    // Migrate v0.4 workflows that stored only a provider id/name by selecting
    // that provider's configured default model, matching prompt-assistant.
    const provider = promptOptimizerSettingsCache.providers.find((item) => raw === item.id || raw === item.name);
    const model = provider?.llm_model || provider?.vlm_model || provider?.llm_models?.[0] || provider?.vlm_models?.[0];
    return provider && model ? `${provider.id}/${model}` : (entries[0]?.value || raw);
}

function localizeComboWidget(widget) {
    const name = String(widget?.name || "");
    if (name === "prompt_optimizer_scene_guide") {
        const current = canonicalPromptGuide(widget?.value);
        const isChinese = isChineseComfyLocale();
        widget.options ||= {};
        widget.options.values = PROMPT_GUIDES.map((item) => isChinese ? item.zh : item.en);
        widget.value = PROMPT_GUIDES.find((item) => item.value === current)?.[isChinese ? "zh" : "en"] || widget.value;
        widget.__h3PromptGuideLocalized = true;
        return;
    }
    if (name === "prompt_optimizer_provider") {
        const current = canonicalPromptProvider(widget?.value);
        const entries = promptOptimizerServiceEntries();
        widget.options ||= {};
        widget.options.values = entries.map((item) => item.label);
        widget.value = entries.find((item) => item.value === current)?.label || widget.value;
        widget.__h3PromptProviderLocalized = true;
        return;
    }
    const definition = OPTION_DEFS[name];
    if (!widget || !definition) return;
    const current = canonicalOption(name, widget.value);
    widget.__h3OptionName = name;
    widget.options ||= {};
    widget.options.values = Object.values(definition);
    widget.value = definition[current] ?? widget.value;
}

function isNoneModelValue(value) {
    const normalized = String(value ?? "").trim().toLowerCase();
    return normalized === "none" || normalized === "\u65e0";
}

function localizeOptionalModelWidget(widget) {
    if (!widget) return;
    widget.options ||= {};
    const values = Array.isArray(widget.options.values) ? widget.options.values : [];
    widget.options.values = [...new Set(values.map((value) => isNoneModelValue(value) ? TEXT.noneModel : value))];
    if (isNoneModelValue(widget.value)) widget.value = TEXT.noneModel;
}

function setLocalizedSlotLabel(slot, label) {
    if (!slot || !label) return;
    slot.label = label;
    slot.localized_name = label;
}

function localizeNodeInstance(node) {
    if (!node) return;
    if (isLoader(node)) {
        node.title = TEXT.loaderTitle;
        const labels = { lora_stack: TEXT.loraStack, fl2va_model: TEXT.fl2vaModel, ref2va_model: TEXT.ref2vaModel, text_encoder: TEXT.textEncoder, video_vae: TEXT.videoVae, audio_vae: TEXT.audioVae, custom_second_sampling_models: TEXT.customSecondSampling, second_fl2va_model: TEXT.secondFl2vaModel, second_ref2va_model: TEXT.secondRef2vaModel, second_sampling_use_lora: TEXT.secondSamplingUseLora };
        for (const widget of node.widgets || []) {
            if (labels[widget.name]) widget.label = labels[widget.name];
            if (["fl2va_model", "ref2va_model", "second_fl2va_model", "second_ref2va_model"].includes(widget.name)) localizeOptionalModelWidget(widget);
        }
        for (const input of node.inputs || []) if (labels[input.name]) setLocalizedSlotLabel(input, labels[input.name]);
        return;
    }
    if (isRemixLoader(node)) {
        node.title = TEXT.remixLoaderTitle;
        const labels = {
            remix_model: TEXT.remixModel,
            text_encoder: TEXT.textEncoder,
            video_vae: TEXT.videoVae,
            audio_vae: TEXT.audioVae,
            second_sampling_model: TEXT.secondSamplingModel,
            first_pass_lora_stack: TEXT.firstPassLoraStack,
            second_pass_lora_stack: TEXT.secondPassLoraStack,
        };
        for (const widget of node.widgets || []) {
            if (labels[widget.name]) widget.label = labels[widget.name];
            if (widget.name === "second_sampling_model") localizeOptionalModelWidget(widget);
        }
        for (const input of node.inputs || []) if (labels[input.name]) setLocalizedSlotLabel(input, labels[input.name]);
        return;
    }
    if (isAdapter(node)) {
        node.title = TEXT.adapterTitle;
        const labels = { fl2va_model: TEXT.fl2vaModel, ref2va_model: TEXT.ref2vaModel, text_encoder: TEXT.textEncoder, video_vae: TEXT.videoVae, audio_vae: TEXT.audioVae };
        for (const input of node.inputs || []) if (labels[input.name]) setLocalizedSlotLabel(input, labels[input.name]);
        for (const output of node.outputs || []) if (String(output.name || "").toLowerCase() === "h3_bundle") setLocalizedSlotLabel(output, TEXT.bundle);
        return;
    }
    if (isOutput(node)) {
        node.title = TEXT.outputTitle;
        if (!(node.outputs || []).some((output) => output.name === "reference_map")) {
            node.addOutput?.("reference_map", "STRING");
        }
        for (const input of node.inputs || []) {
            if (input.name === "h3_context") setLocalizedSlotLabel(input, TEXT.outputContext);
        }
        const outputLabels = { positive: TEXT.outputConditioning, latent: TEXT.outputLatent, clip: TEXT.outputClip, video_vae: TEXT.outputVideoVae, audio_vae: TEXT.outputAudioVae, audio_1: TEXT.outputAudio1, fps: TEXT.outputFps, prompt_preview: TEXT.outputPromptPreview, reference_map: isChineseComfyLocale() ? "RefMod 编号对应表" : "RefMod reference map" };
        for (const output of node.outputs || []) {
            const key = String(output.name || "").toLowerCase();
            if (outputLabels[key]) setLocalizedSlotLabel(output, outputLabels[key]);
        }
        return;
    }
    if (!isTarget(node)) return;
    // Upgrade old saved nodes by appending a socket, never by inserting a
    // serialized widget or shifting any existing input/link index.
    const lite = isLiteNode(node);
    if (lite) {
        // Setup Lite has no RefMod socket, and no 负面 output (an older build had one).
        const refmods = (node.inputs || []).findIndex((input) => input.name === "refmods");
        if (refmods >= 0) node.removeInput?.(refmods);
        const negative = (node.outputs || []).findIndex((output) => output.name === "negative");
        if (negative >= 0) node.removeOutput?.(negative);
    }
    if (!(node.inputs || []).some((input) => input.name === "production_shot")) {
        node.addInput?.("production_shot", "FEIHOU_H3_PRODUCTION_SHOT");
    }
    if (!(node.inputs || []).some((input) => input.name === "prompt")) {
        node.addInput?.("prompt", "STRING", { widget: { name: "prompt" } });
    }
    if (!lite && !(node.inputs || []).some((input) => input.name === "refmods")) {
        node.addInput?.("refmods", "H3_REF_MODS");
    }
    node.title = lite ? LITE_TITLE : isCoreNode(node) ? CORE_TITLE : TEXT.mainTitle;
    const labels = { mode: TEXT.mode, prompt: TEXT.prompt, resolution: TEXT.resolution, aspect_ratio: TEXT.aspectRatio, width: TEXT.width, height: TEXT.height, audio_duration_auto: TEXT.audioDurationAuto, seconds: TEXT.seconds, advanced: TEXT.advanced, force_offload: TEXT.forceOffload, low_vram_streamed_attention: TEXT.lowVramStreamedAttention, reference_text_only: TEXT.referenceTextOnly, prompt_optimizer_enabled: TEXT.promptOptimizerEnabled, prompt_optimizer_provider: TEXT.promptOptimizerProvider, prompt_optimizer_scene_guide: TEXT.promptOptimizerSceneGuide, fps: TEXT.fps, keyframe_role: TEXT.keyframeRole, ref_image_size: TEXT.refImageSize, reference_mention_mode: TEXT.referenceMentionMode };
    for (const widget of node.widgets || []) {
        if (labels[widget.name]) widget.label = labels[widget.name];
        localizeComboWidget(widget);
    }
    for (const input of node.inputs || []) {
        if (input.name === "h3_bundle") setLocalizedSlotLabel(input, TEXT.bundle);
        if (input.name === "production_shot") setLocalizedSlotLabel(input, isChineseComfyLocale() ? "制作包分镜" : "Production shot");
        if (input.name === "refmods") setLocalizedSlotLabel(input, "RefMod");
        if (input.name === "media") setLocalizedSlotLabel(input, TEXT.inputMedia);
    }
    const outputLabels = { model: TEXT.outputModel, second_sampling_model: TEXT.outputSecondSamplingModel, h3_context: TEXT.outputContext };
    for (const output of node.outputs || []) {
        const key = String(output.name || "").toLowerCase();
        if (outputLabels[key]) setLocalizedSlotLabel(output, outputLabels[key]);
    }
}

function localizeNodeDefinition(nodeData) {
    if (!nodeData || ![NODE_CLASS, LOADER_CLASS, REMIX_LOADER_CLASS, ADAPTER_CLASS, OUTPUT_CLASS].includes(nodeData.name)) return;
    nodeData.display_name = nodeData.name === LOADER_CLASS
        ? TEXT.loaderTitle
        : nodeData.name === REMIX_LOADER_CLASS
            ? TEXT.remixLoaderTitle
        : nodeData.name === ADAPTER_CLASS
            ? TEXT.adapterTitle
            : nodeData.name === OUTPUT_CLASS
            ? TEXT.outputTitle
            : TEXT.mainTitle;
    nodeData.category = TEXT.category;
}

function getWidget(node, name) {
    return node?.widgets?.find((widget) => widget?.name === name) || null;
}

function getWidgetValue(node, name, fallback = "") {
    const widget = getWidget(node, name);
    return widget?.value ?? fallback;
}

function asBoolean(value, fallback = false) {
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    if (typeof value === "string") {
        const normalized = value.trim().toLowerCase();
        if (["", "0", "false", "off", "no"].includes(normalized)) return false;
        if (["1", "true", "on", "yes"].includes(normalized)) return true;
    }
    return value == null ? fallback : Boolean(value);
}

function isReferenceMode(node) {
    if (isMediaNode(node) || isLiteNode(node)) return true;
    return canonicalOption("mode", getWidgetValue(node, "mode", MODE_IMAGE)) === MODE_REFERENCE;
}

function isCustomResolution(node) {
    return canonicalOption("resolution", getWidgetValue(node, "resolution", "480P")) === RESOLUTION_CUSTOM;
}

function isAdvancedEnabled(node) {
    if (isLiteNode(node)) return false;
    return asBoolean(getWidgetValue(node, "advanced", false));
}

function referenceMentionMode(node) {
    if (isLiteNode(node)) return "index";
    const value = canonicalOption("reference_mention_mode", getWidgetValue(node, "reference_mention_mode", "index"));
    return value === "index" ? "index" : "filename";
}

const EMBEDDED_MEDIA_LIMITS = Object.freeze({ image: 9, video: 3, audio: 3 });
const EMBEDDED_MEDIA_ORDER = Object.freeze({ image: 0, video: 1, audio: 2 });
const EMBEDDED_MEDIA_LAYOUT = Object.freeze({
    imageSlotBase: 72,
    // Gallery and prompt heights are distributed by ComfyUI together. Keep
    // their requested growth equal to the actual added node height so the
    // gallery never renders beyond the space allocated to it.
    previewGrowthRate: 1,
    imageSlotMin: 48,
    imageSlotMax: 128,
    videoToImageRatio: 68 / 72,
    promptBase: 96,
    promptMin: 50,
    galleryPromptGap: 8,
    workbenchPaddingTop: 2,
    promptBottomGap: 12,
    // Fixed rows/gaps inside the gallery. Keep this in sync with the CSS below:
    // headings (16px), section/grid gaps (4px), grid gaps (4px), gallery
    // gaps (8px), gallery padding (2px top/bottom), and the fixed 54px audio row.
    // A DOM widget with margin: 0 still has ComfyUI's fixed 4px widget-row
    // layout offset. Keep it separate from the actual media content height.
    widgetRowOffset: 4,
    imageModeChrome: 32,
    referenceModeChrome: 198,
});
const EMBEDDED_MEDIA_ACCEPT = Object.freeze({
    image: "image/png,image/jpeg,image/webp,image/gif,image/bmp",
    video: "video/mp4,video/webm,video/quicktime,video/x-matroska,video/x-msvideo",
    audio: "audio/*,video/mp4,video/webm,video/quicktime",
});
const EMBEDDED_MEDIA_REORDER_MIME = "application/x-feihou-h3-media-reorder";
const AUDIO_TRIM_DEFAULT = "00:00-00:00";

function parseAudioTrimPart(value) {
    let text = String(value ?? "").trim().replaceAll("\uff1a", ":").replaceAll("\uff0e", ".");
    if (!text) return { seconds: 0, valid: true };
    text = text.replace(/\s+/g, "");
    if (!text.includes(":")) {
        if (!/^\d+(?:\.\d+)?$/.test(text)) return { seconds: 0, valid: false };
        return { seconds: Math.ceil(Number.parseFloat(text)), valid: true };
    }
    const parts = text.split(":");
    if (!parts.length || parts.length > 4 || parts.some((part) => !/^\d+$/.test(part))) return { seconds: 0, valid: false };
    const values = parts.map((part) => Number.parseInt(part, 10));
    let seconds;
    if (values.length === 2) {
        seconds = values[0] * 60 + values[1];
    } else {
        const fractionIndex = values.length - 1;
        const fraction = values[fractionIndex] * (10 ** (3 - Math.min(3, parts[fractionIndex].length))) / 1000;
        seconds = values.length === 3
            ? values[0] * 60 + values[1] + fraction
            : values[0] * 3600 + values[1] * 60 + values[2] + fraction;
        seconds = Math.round(seconds * 10 + 1e-9) / 10;
    }
    return { seconds, valid: true };
}

function formatAudioTrimPart(seconds) {
    const totalTenths = Math.max(0, Math.round((Number(seconds) || 0) * 10));
    const wholeSeconds = Math.floor(totalTenths / 10);
    const hours = Math.floor(wholeSeconds / 3600);
    const minutes = Math.floor((wholeSeconds % 3600) / 60);
    const remainder = wholeSeconds % 60;
    const milliseconds = (totalTenths % 10) * 100;
    const pad = (value) => String(value).padStart(2, "0");
    const millis = String(milliseconds).padStart(3, "0");
    return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(remainder)}:${millis}` : `${pad(minutes)}:${pad(remainder)}:${millis}`;
}

function normalizeAudioTrimRange(value) {
    const text = String(value ?? "").trim();
    if (!text) return AUDIO_TRIM_DEFAULT;
    const parts = text.split(/\s*(?:-|~|\u2013|\u2014|\u81f3|to)\s*/i, 2);
    if (parts.length === 1) {
        const end = parseAudioTrimPart(parts[0]);
        return end.valid ? `00:00-${formatAudioTrimPart(end.seconds)}` : AUDIO_TRIM_DEFAULT;
    }
    const start = parseAudioTrimPart(parts[0]);
    const end = parseAudioTrimPart(parts[1]);
    if (!start.valid || !end.valid) return AUDIO_TRIM_DEFAULT;
    const startSeconds = end.seconds > 0 && end.seconds < start.seconds ? end.seconds : start.seconds;
    const endSeconds = end.seconds > 0 && end.seconds < start.seconds ? start.seconds : end.seconds;
    return `${formatAudioTrimPart(startSeconds)}-${formatAudioTrimPart(endSeconds)}`;
}

function embeddedMediaKey(mediaType, ordinal) {
    return `${String(mediaType)}_${Number(ordinal)}`;
}

function embeddedSyntheticSourceId(mediaType, ordinal) {
    const base = { image: 0, video: 100, audio: 200 }[String(mediaType)] ?? 300;
    return -(base + Math.max(1, Number(ordinal) || 1));
}

function ensureEmbeddedMedia(node) {
    if (isCoreNode(node)) {
        const host = mediaHostNode(node);
        return host ? ensureEmbeddedMedia(host) : [];
    }
    node.properties ||= {};
    const source = Array.isArray(node.properties[EMBEDDED_MEDIA_PROP])
        ? node.properties[EMBEDDED_MEDIA_PROP]
        : [];
    const normalized = [];
    const seen = new Set();
    for (const item of source) {
        const mediaType = String(item?.media_type || item?.type || "").toLowerCase();
        const ordinal = Number(item?.ordinal);
        const filename = String(item?.filename || "").trim();
        if (!Object.hasOwn(EMBEDDED_MEDIA_LIMITS, mediaType) || !Number.isInteger(ordinal)) continue;
        if (ordinal < 1 || ordinal > EMBEDDED_MEDIA_LIMITS[mediaType] || !filename) continue;
        const key = embeddedMediaKey(mediaType, ordinal);
        if (seen.has(key)) continue;
        seen.add(key);
        normalized.push({
            media_type: mediaType,
            ordinal,
            filename,
            subfolder: String(item?.subfolder || ""),
            storage: String(item?.storage || item?.type_name || "input"),
            audio_trim: ["audio", "video"].includes(mediaType) ? normalizeAudioTrimRange(item?.audio_trim || item?.trim_range || AUDIO_TRIM_DEFAULT) : "",
            ...(mediaType === "video" && item?.video_opts ? { video_opts: normalizeVideoOpts(item.video_opts) } : {}),
        });
    }
    normalized.sort((left, right) => (
        (EMBEDDED_MEDIA_ORDER[left.media_type] ?? 9) - (EMBEDDED_MEDIA_ORDER[right.media_type] ?? 9)
        || left.ordinal - right.ordinal
    ));
    node.properties[EMBEDDED_MEDIA_PROP] = normalized;
    return normalized;
}

// Cards sit on fixed media_* slots like the Media Bridge sockets: image card N
// is slot N (<Picture N>), video cards 10-12, audio cards 13-15.  An empty card
// keeps its number.
function embeddedMediaSlot(mediaType, ordinal) {
    const offset = { image: 0, video: EMBEDDED_MEDIA_LIMITS.image, audio: EMBEDDED_MEDIA_LIMITS.image + EMBEDDED_MEDIA_LIMITS.video }[mediaType] ?? 0;
    return offset + Number(ordinal);
}

function embeddedMediaRecords(node, { activeOnly = true } = {}) {
    const reference = isReferenceMode(node);
    return ensureEmbeddedMedia(node)
        .filter((item) => !activeOnly || reference || (item.media_type === "image" && item.ordinal <= 2))
        .map((item) => ({
            ...item,
            runtime_slot: embeddedMediaSlot(item.media_type, item.ordinal),
            source_id: embeddedSyntheticSourceId(item.media_type, item.ordinal),
            source_slot: 0,
        }));
}

// Connected Media Bridge sockets, in Setup's fixed slot order.  `runtime_slot`
// is the media_* index the backend fills, so @ references resolve by slot.
function bridgeMediaRecords(node) {
    const bridge = bridgeHostNode(node);
    if (!bridge) return [];
    const graph = bridge.graph || app.graph;
    const reference = isReferenceMode(node);
    const counts = { image: 0, video: 0, audio: 0 };
    const records = [];
    const linked = (name) => (bridge.inputs || []).find((entry) => String(entry?.name || "") === name)?.link != null;
    for (const item of BRIDGE_SLOTS) {
        const input = (bridge.inputs || []).find((entry) => String(entry?.name || "") === item.name);
        if (input?.link == null) continue;
        if (item.soundtrack_of && !linked(item.soundtrack_of)) continue;
        const loaded = ++counts[item.media_type];
        if (!reference && (item.media_type !== "image" || loaded > 2)) continue;
        // Reference mode numbers pictures and videos by socket, like the Media
        // cards: image_3 is @图片3 even when image_1/image_2 are empty.
        const ordinal = !reference || item.soundtrack_of || item.media_type === "audio" ? loaded
            : item.media_type === "image" ? item.slot : item.slot - EMBEDDED_MEDIA_LIMITS.image;
        const link = getNativeGraphLink(graph, input.link);
        const originId = link?.origin_id ?? link?.originId;
        const origin = originId == null ? null : graph?.getNodeById?.(originId);
        const title = String(origin?.title || origin?.type || item.name);
        records.push({
            media_type: item.media_type,
            ordinal,
            label: `${title} → ${item.name}`,
            // Bridge media are node outputs, not files: preview the source node
            // (or the LoadImage/VHS it came through) so @ chips show a thumbnail.
            preview_url: upstreamPreviewUrl(origin, item.media_type) || "",
            runtime_slot: item.soundtrack_of ? null : item.slot,
            literal_tag: Boolean(item.soundtrack_of),
            source_id: -(1000 + item.slot),
            source_slot: 0,
        });
    }
    return records;
}

// The file a loader node shows (LoadImage "image", VHS "video", ...), or "".
function sourceMediaFilename(origin) {
    for (const name of ["image", "video", "audio", "file", "filename"]) {
        const value = getWidget(origin, name)?.value;
        const filename = typeof value === "object" ? value?.filename : value;
        if (filename && typeof filename === "string") return filename.split(/[\\/]/).pop();
    }
    return "";
}

// Media node sockets wired to other nodes (LoadImage, VHS ...).  Each replaces
// the card with its number (split_nodes._linked_items), so it takes that card's
// slot and source id and shows the source's file name and preview.
function mediaLinkRecords(node) {
    const host = isCoreNode(node) ? mediaHostNode(node) : isMediaNode(node) ? node : null;
    if (!host || !Array.isArray(host.inputs)) return [];
    const graph = host.graph || app.graph;
    const reference = isReferenceMode(node);
    const records = [];
    for (const group of MEDIA_LINK_GROUPS) {
        for (const input of host.inputs) {
            const ordinal = mediaLinkNumber(input?.name, group.prefix);
            if (ordinal <= 0 || input.link == null) continue;
            if (!reference && (group.mediaType !== "image" || ordinal > 2)) continue;
            const link = getNativeGraphLink(graph, input.link);
            const originId = link?.origin_id ?? link?.originId;
            const origin = originId == null ? null : graph?.getNodeById?.(originId);
            records.push({
                media_type: group.mediaType,
                ordinal,
                label: sourceMediaFilename(origin) || String(origin?.title || origin?.type || input.name),
                preview_url: upstreamPreviewUrl(origin, group.mediaType) || "",
                runtime_slot: embeddedMediaSlot(group.mediaType, ordinal),
                source_id: embeddedSyntheticSourceId(group.mediaType, ordinal),
                source_slot: 0,
            });
        }
    }
    // A linked video_N_audio rides inside video N; the backend numbers it as
    // the next <Audio N> after the videos and before standalone audio, with no
    // media_* slot of its own, so its @ reference stays the literal tag.
    if (reference) {
        for (const input of host.inputs) {
            const match = /^video_(\d+)_audio$/.exec(String(input?.name || ""));
            if (!match || input.link == null) continue;
            const number = Number(match[1]);
            const video = host.inputs.find((item) => item?.name === `video_${number}`);
            if (video?.link == null) continue;
            records.push({
                media_type: "audio",
                ordinal: number,
                label: `视频${number}音轨`,
                preview_url: "",
                runtime_slot: null,
                order_slot: embeddedMediaSlot("audio", 0) + number / 100,
                literal_tag: true,
                source_id: -(1100 + number),
                source_slot: 0,
            });
        }
    }
    return records;
}

// A video card's own soundtrack, numbered by the backend like a linked
// video_N_audio (same source id, so a chip made for one resolves to the other).
// Skipped only when the probe already knows the file is silent.
function cardSoundtrackRecord(item) {
    if (videoProbe(item)?.has_audio === false) return null;
    return {
        media_type: "audio",
        ordinal: item.ordinal,
        label: `视频${item.ordinal}音轨`,
        preview_url: "",
        runtime_slot: null,
        order_slot: embeddedMediaSlot("audio", 0) + item.ordinal / 100,
        literal_tag: true,
        source_id: -(1100 + item.ordinal),
        source_slot: 0,
    };
}

// Media cards as Setup sees them: a linked socket wins over its card's file.
function cardMediaRecords(node) {
    const linked = mediaLinkRecords(node);
    const taken = new Set(linked.map((item) => item.runtime_slot));
    const cards = embeddedMediaRecords(node).filter((item) => !taken.has(item.runtime_slot));
    const soundtracks = isReferenceMode(node)
        ? cards.filter((item) => item.media_type === "video").map(cardSoundtrackRecord).filter(Boolean)
        : [];
    const position = (item) => item.order_slot ?? item.runtime_slot;
    return [...cards, ...soundtracks, ...linked]
        .sort((left, right) => position(left) - position(right));
}

// Everything Setup can reference: the Media gallery or the Media Bridge.
function referenceMediaRecords(node) {
    return [...cardMediaRecords(node), ...bridgeMediaRecords(node)];
}

function embeddedMediaViewUrl(item) {
    if (!item?.filename) return "";
    const params = new URLSearchParams({
        filename: String(item.filename),
        type: String(item.storage || "input"),
    });
    if (item.subfolder) params.set("subfolder", String(item.subfolder));
    return `/view?${params.toString()}`;
}

function embeddedMediaFilename(item) {
    return String(item?.filename || "").split(/[\\/]/).pop() || "";
}

function setEmbeddedMedia(node, mediaType, ordinal, value) {
    if (isCoreNode(node)) {
        const host = mediaHostNode(node);
        if (host) setEmbeddedMedia(host, mediaType, ordinal, value);
        return;
    }
    stopEmbeddedAudioPreview(node);
    const key = embeddedMediaKey(mediaType, ordinal);
    const current = ensureEmbeddedMedia(node);
    const previous = current.find((item) => embeddedMediaKey(item.media_type, item.ordinal) === key);
    const next = current.filter((item) => embeddedMediaKey(item.media_type, item.ordinal) !== key);
    if (value?.filename) {
        next.push({
            media_type: String(mediaType),
            ordinal: Number(ordinal),
            filename: String(value.filename),
            subfolder: String(value.subfolder || ""),
            storage: String(value.storage || "input"),
            audio_trim: ["audio", "video"].includes(mediaType)
                ? normalizeAudioTrimRange(value.audio_trim || previous?.audio_trim || AUDIO_TRIM_DEFAULT)
                : "",
            ...(mediaType === "video" && (value.video_opts || previous?.video_opts)
                ? { video_opts: normalizeVideoOpts(value.video_opts || previous.video_opts) } : {}),
        });
    }
    node.properties[EMBEDDED_MEDIA_PROP] = next;
    // A newly loaded video plays in full until a shot block runs on it.
    if (mediaType === "video" && value?.filename !== previous?.filename) delete node.properties[PREVIEW_BLOCK_PROP];
    ensureEmbeddedMedia(node);
    syncAudioDurationAuto(node);
    renderEmbeddedMediaGallery(node);
    renderEditorFromNode(node);
    requestMentionPreviewRefresh();
    node.setDirtyCanvas?.(true, true);
    app.graph?.change?.();
}

function audioTrimForSlot(node, ordinal, mediaType = "audio") {
    const record = ensureEmbeddedMedia(node).find((item) => item.media_type === mediaType && item.ordinal === ordinal);
    return mediaTrimText(record);
}

// Card trim row: a video with 媒体设置 shows its exact frame window.
function mediaTrimText(record) {
    if (!record) return AUDIO_TRIM_DEFAULT;
    if (record.media_type === "video" && record.video_opts) {
        return formatClockRange(windowSeconds(record.video_opts, videoProbe(record)));
    }
    return normalizeAudioTrimRange(record.audio_trim);
}

// Source facts (frame rate, length, size) of a card's video, fetched once per file.
const VIDEO_PROBES = new Map();

function embeddedMediaPath(record) {
    const path = record?.subfolder ? `${record.subfolder}/${record.filename}` : String(record?.filename || "");
    return record?.storage && record.storage !== "input" ? `${path} [${record.storage}]` : path;
}

function videoProbe(record) {
    const entry = VIDEO_PROBES.get(embeddedMediaPath(record));
    return entry && !(entry instanceof Promise) ? entry : null;
}

async function loadVideoProbe(record) {
    const key = embeddedMediaPath(record);
    const cached = VIDEO_PROBES.get(key);
    if (cached) return cached;
    const pending = api.fetchApi(`/feihou_easy_h3/media/probe?${new URLSearchParams({ file: key })}`)
        .then((response) => response.json())
        .then((data) => {
            const info = data?.ok ? data : null;
            if (info) VIDEO_PROBES.set(key, info); else VIDEO_PROBES.delete(key);
            return info;
        })
        .catch(() => { VIDEO_PROBES.delete(key); return null; });
    VIDEO_PROBES.set(key, pending);
    return pending;
}

// Store a card's 媒体设置; the legacy time trim follows so older readers agree.
function setEmbeddedVideoOpts(node, ordinal, opts) {
    if (isCoreNode(node)) {
        const host = mediaHostNode(node);
        return host ? setEmbeddedVideoOpts(host, ordinal, opts) : null;
    }
    const records = ensureEmbeddedMedia(node);
    const index = records.findIndex((item) => item.media_type === "video" && item.ordinal === ordinal);
    if (index < 0) return null;
    const normalized = normalizeVideoOpts(opts);
    const window = windowSeconds(normalized, videoProbe(records[index]));
    records[index] = { ...records[index], video_opts: normalized, audio_trim: normalizeAudioTrimRange(formatClockRange(window)) };
    node.properties[EMBEDDED_MEDIA_PROP] = records;
    syncAudioDurationAuto(node);
    const input = node.__feihouMediaGallery?.querySelector?.(`.fh-h3-audio-trim-input[data-trim-media-type="video"][data-audio-trim-ordinal="${ordinal}"]`);
    if (input) input.value = mediaTrimText(records[index]);
    syncOpenVideoSettings(records[index], normalized);
    refreshVideoPreviews();
    node.setDirtyCanvas?.(true, true);
    app.graph?.change?.();
    return records[index];
}

// Easy H3 Tela Studio's 镜头 chips: set Media video card N to a time window (seconds; end 0 = to the end).
globalThis.__feihouSetVideoWindow = (node, ordinal, start, end) => {
    const record = ensureEmbeddedMedia(node).find((item) => item.media_type === "video" && item.ordinal === ordinal);
    if (!record) return null;
    const opts = applyVideoChange(record.video_opts || DEFAULT_VIDEO_OPTS, { start, end }, videoProbe(record));
    return setEmbeddedVideoOpts(node, ordinal, opts);
};

// An open 媒体设置 popup of this card follows edits made on the card.
function syncOpenVideoSettings(record, opts) {
    const open = globalThis.__feihouVideoSettings;
    if (open && open.key === `${embeddedMediaPath(record)}#${record.ordinal}`) open.sync(opts);
}

function audioTrimParts(value) {
    const normalized = normalizeAudioTrimRange(value);
    const [start = "00:00:000", end = "00:00:000"] = normalized.split("-", 2);
    return { start, end };
}

function setEmbeddedAudioTrim(node, ordinal, value, mediaType = "audio") {
    if (isCoreNode(node)) {
        const host = mediaHostNode(node);
        return host ? setEmbeddedAudioTrim(host, ordinal, value, mediaType) : normalizeAudioTrimRange(value);
    }
    stopEmbeddedAudioPreview(node);
    const normalized = normalizeAudioTrimRange(value);
    const records = ensureEmbeddedMedia(node);
    const index = records.findIndex((item) => item.media_type === mediaType && item.ordinal === ordinal);
    if (index < 0) return normalized;
    if (mediaType === "video" && records[index].video_opts) {
        const window = parseClockRange(value);
        if (!window) return mediaTrimText(records[index]);
        const opts = applyVideoChange(records[index].video_opts, window, videoProbe(records[index]));
        return mediaTrimText(setEmbeddedVideoOpts(node, ordinal, opts));
    }
    if (mediaType === "video") {
        const window = parseClockRange(normalized);
        const open = globalThis.__feihouVideoSettings;
        if (window && open) {
            syncOpenVideoSettings(records[index], applyVideoChange(open.opts(), window, videoProbe(records[index])));
        }
    }
    records[index] = { ...records[index], audio_trim: normalized };
    node.properties[EMBEDDED_MEDIA_PROP] = records;
    syncAudioDurationAuto(node);
    if (mediaType === "video") refreshVideoPreviews();
    node.setDirtyCanvas?.(true, true);
    app.graph?.change?.();
    return normalized;
}

function embeddedMediaDragPayload(event) {
    const raw = event.dataTransfer?.getData?.(EMBEDDED_MEDIA_REORDER_MIME);
    if (!raw) return null;
    try {
        const value = JSON.parse(raw);
        const mediaType = String(value?.media_type || "").toLowerCase();
        const ordinal = Number(value?.ordinal);
        if (!Object.hasOwn(EMBEDDED_MEDIA_LIMITS, mediaType) || !Number.isInteger(ordinal)) return null;
        return { node_id: String(value?.node_id ?? ""), media_type: mediaType, ordinal };
    } catch {
        return null;
    }
}

function reorderEmbeddedMedia(node, mediaType, sourceOrdinal, targetOrdinal) {
    if (isCoreNode(node)) {
        const host = mediaHostNode(node);
        return host ? reorderEmbeddedMedia(host, mediaType, sourceOrdinal, targetOrdinal) : false;
    }
    if (mediaType !== "image" && mediaType !== "video" && mediaType !== "audio") return false;
    if (sourceOrdinal === targetOrdinal) return false;
    const allRecords = ensureEmbeddedMedia(node);
    const typedRecords = allRecords.filter((item) => item.media_type === mediaType);
    const sourceIndex = typedRecords.findIndex((item) => item.ordinal === sourceOrdinal);
    if (sourceIndex < 0) return false;
    // Cards keep fixed numbers (<Picture N> = card N), so a drop swaps the two
    // cards (or moves onto an empty one) instead of renumbering the rest.
    const otherRecords = allRecords.filter((item) => item.media_type !== mediaType);
    node.properties[EMBEDDED_MEDIA_PROP] = [
        ...otherRecords,
        ...typedRecords.map((item) => ({
            ...item,
            ordinal: item.ordinal === sourceOrdinal ? targetOrdinal : item.ordinal === targetOrdinal ? sourceOrdinal : item.ordinal,
        })),
    ];
    ensureEmbeddedMedia(node);
    renderEmbeddedMediaGallery(node);
    renderEditorFromNode(node);
    requestMentionPreviewRefresh();
    node.setDirtyCanvas?.(true, true);
    app.graph?.change?.();
    return true;
}

function ensureLinks(node) {
    node.properties ||= {};
    if (!Array.isArray(node.properties[LINKS_PROP])) {
        node.properties[LINKS_PROP] = [];
    }
    return node.properties[LINKS_PROP];
}

function isSameNode(left, right) {
    if (!left || !right) return false;
    if (left === right) return true;
    const leftId = Number(left.id);
    const rightId = Number(right.id);
    return Number.isFinite(leftId) && Number.isFinite(rightId) && leftId === rightId;
}

function resequence(node) {
    const counts = { image: 0, video: 0, audio: 0 };
    ensureLinks(node).forEach((link) => {
        const mediaType = String(link.media_type || "image").toLowerCase();
        const sequenceType = Object.hasOwn(counts, mediaType) ? mediaType : "image";
        counts[sequenceType] += 1;
        link.order = counts[sequenceType];
    });
}

function normalizeLinks(node, removeMissing = true) {
    const links = ensureLinks(node);
    const normalized = [];
    const seen = new Set();
    for (const link of links) {
        const sourceId = Number(link?.source_id);
        const sourceSlot = Number(link?.source_slot) || 0;
        const mediaType = String(link?.media_type || "image").toLowerCase();
        if (!Number.isFinite(sourceId) || !["image", "video", "audio"].includes(mediaType)) continue;
        if (Number.isFinite(Number(node?.id)) && sourceId === Number(node.id)) continue;
        const key = `${sourceId}:${sourceSlot}:${mediaType}`;
        if (seen.has(key)) continue;
        const canResolveSource = typeof app.graph?.getNodeById === "function";
        const source = canResolveSource ? app.graph.getNodeById(sourceId) : null;
        if (removeMissing && canResolveSource && !source) continue;
        seen.add(key);
        normalized.push({ ...link, source_id: sourceId, source_slot: sourceSlot, media_type: mediaType });
    }
    const changed = normalized.length !== links.length || normalized.some((link, index) => {
        const previous = links[index];
        return !previous
            || Number(previous.source_id) !== link.source_id
            || Number(previous.source_slot) !== link.source_slot
            || String(previous.media_type || "image").toLowerCase() !== link.media_type;
    });
    if (changed) node.properties[LINKS_PROP] = normalized;
    else if (links.some((link) => !Number.isFinite(Number(link?.order)))) node.properties[LINKS_PROP] = normalized;
    resequence(node);
    return ensureLinks(node);
}

function getSlotType(slot) {
    return String(slot?.type || slot?.datatype || slot?.label || "").toUpperCase();
}

function getMediaType(sourceType, sourceNode = null) {
    const type = String(sourceType || "").toUpperCase();
    if (type.includes("AUDIO")) return "audio";
    if (type.includes("VIDEO")) return "video";
    if (type.includes("IMAGE")) return "image";
    const name = String(sourceNode?.comfyClass || sourceNode?.type || "").toLowerCase();
    if (name.includes("audio")) return "audio";
    if (name.includes("video")) return "video";
    return "image";
}

function mediaLimits(node) {
    if (!isReferenceMode(node)) {
        return { image: 2, video: 0, audio: 0, total: 2 };
    }
    return { image: 9, video: 3, audio: 3, total: MAX_MEDIA };
}

function canAccept(node, mediaType) {
    const limits = mediaLimits(node);
    if (!limits[mediaType]) return false;
    const links = ensureLinks(node);
    if (links.length >= limits.total) return false;
    const count = links.filter((link) => String(link.media_type || "image") === mediaType).length;
    return count < limits[mediaType];
}

function pruneLinksForMode(node) {
    const limits = mediaLimits(node);
    const counts = { image: 0, video: 0, audio: 0 };
    const kept = [];
    for (const link of ensureLinks(node)) {
        const type = String(link.media_type || "image");
        if (!limits[type] || counts[type] >= limits[type] || kept.length >= limits.total) continue;
        counts[type] += 1;
        kept.push(link);
    }
    node.properties[LINKS_PROP] = kept;
    resequence(node);
}

function getMediaInputIndex(node) {
    return node?.inputs?.findIndex((input) => String(input?.name || "") === "media") ?? -1;
}

function getConnectionPosition(node, isInput, slotIndex) {
    const normalize = (point) => Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])
        ? [point[0], point[1]]
        : null;
    const modern = isInput
        ? normalize(node?.getInputPos?.(slotIndex))
        : normalize(node?.getOutputPos?.(slotIndex));
    if (modern) return modern;
    const out = [0, 0];
    try {
        if (typeof node?.getConnectionPos === "function") {
            const legacy = normalize(node.getConnectionPos(isInput, slotIndex, out)) || normalize(out);
            if (legacy) return legacy;
        }
    } catch {
        // Fall through to stable LiteGraph geometry.
    }
    const slot = 40 + Math.max(0, slotIndex) * 20;
    return isInput
        ? [Number(node?.pos?.[0] || 0), Number(node?.pos?.[1] || 0) + slot]
        : [Number(node?.pos?.[0] || 0) + Number(node?.size?.[0] || 160), Number(node?.pos?.[1] || 0) + slot];
}

function getMediaDot(node) {
    const index = getMediaInputIndex(node);
    if (index < 0) return null;
    const point = getConnectionPosition(node, true, index);
    return { x: point[0], y: point[1] };
}

function graphPosition(canvas, event) {
    try {
        canvas.adjustMouseEvent?.(event);
    } catch {
        // Older LiteGraph builds do not expose adjustMouseEvent.
    }
    if (Array.isArray(canvas?.graph_mouse)) return [canvas.graph_mouse[0], canvas.graph_mouse[1]];
    if (Number.isFinite(event?.canvasX) && Number.isFinite(event?.canvasY)) return [event.canvasX, event.canvasY];
    const rect = canvas?.canvas?.getBoundingClientRect?.();
    const scale = canvas?.ds?.scale || 1;
    const offset = canvas?.ds?.offset || [0, 0];
    if (rect && Number.isFinite(event?.clientX) && Number.isFinite(event?.clientY)) {
        return [(event.clientX - rect.left) / scale - offset[0], (event.clientY - rect.top) / scale - offset[1]];
    }
    return [0, 0];
}

function pointerGraphPosition(canvas, event) {
    if (Number.isFinite(event?.canvasX) && Number.isFinite(event?.canvasY)) return [event.canvasX, event.canvasY];
    const rect = canvas?.canvas?.getBoundingClientRect?.();
    if (rect && Number.isFinite(event?.clientX) && Number.isFinite(event?.clientY)) {
        const scale = canvas?.ds?.scale || 1;
        const offset = canvas?.ds?.offset || [0, 0];
        return [(event.clientX - rect.left) / scale - offset[0], (event.clientY - rect.top) / scale - offset[1]];
    }
    return graphPosition(canvas, event);
}

function clientPosition(canvas, point) {
    const rect = canvas?.canvas?.getBoundingClientRect?.();
    if (!rect) return null;
    const scale = canvas?.ds?.scale || 1;
    const offset = canvas?.ds?.offset || [0, 0];
    return { x: rect.left + (point[0] + offset[0]) * scale, y: rect.top + (point[1] + offset[1]) * scale };
}

function connectingOutput(canvas) {
    const node = canvas?.connecting_node || canvas?.connectingNode;
    if (!node) return null;
    const raw = canvas.connecting_output ?? canvas.connecting_slot ?? canvas.connecting_output_slot;
    if (raw == null && canvas.connecting_input) return null;
    const index = typeof raw === "number" ? raw : Number(raw?.slot_index ?? raw?.slot ?? 0);
    const output = node.outputs?.[Number.isFinite(index) ? index : 0] || raw || {};
    return {
        sourceNode: node,
        sourceSlot: Number.isFinite(index) ? index : 0,
        sourceType: getSlotType(output),
    };
}

function connectingInput(canvas) {
    const node = canvas?.connecting_node || canvas?.connectingNode;
    const input = canvas?.connecting_input || canvas?.connectingInput;
    if (!node || !input || !isTarget(node)) return null;
    const index = typeof input === "number" ? input : node.inputs?.indexOf(input);
    const slot = node.inputs?.[Number.isFinite(index) ? index : -1];
    if (String(slot?.name || input?.name || "") !== "media") return null;
    return { targetNode: node };
}

function clearConnecting(canvas) {
    canvas.connecting_node = null;
    canvas.connecting_output = null;
    canvas.connecting_slot = null;
    canvas.connecting_pos = null;
    canvas.connecting_input = null;
}

function addVirtualLink(targetNode, sourceNode, sourceSlot, sourceType, mediaType = null) {
    if (!targetNode || !sourceNode || isSameNode(targetNode, sourceNode)) return false;
    const sourceId = Number(sourceNode.id);
    if (!Number.isFinite(sourceId)) return false;
    mediaType ||= getMediaType(sourceType, sourceNode);
    if (!canAccept(targetNode, mediaType)) return false;
    const links = ensureLinks(targetNode);
    const exists = links.some((link) => Number(link.source_id) === sourceId && Number(link.source_slot) === Number(sourceSlot));
    if (exists) return false;
    links.push({
        source_id: sourceId,
        source_slot: Number(sourceSlot) || 0,
        source_type: sourceType || "*",
        media_type: mediaType,
        order: links.length + 1,
    });
    resequence(targetNode);
    targetNode.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.graph?.change?.();
    requestMentionPreviewRefresh();
    return true;
}

function removeVirtualLink(node, index) {
    const links = ensureLinks(node);
    if (index < 0 || index >= links.length) return false;
    links.splice(index, 1);
    resequence(node);
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    app.graph?.change?.();
    requestMentionPreviewRefresh();
    return true;
}

function getNativeGraphLink(graph, linkId) {
    if (!graph || linkId == null) return null;
    for (const links of [graph.links, graph._links]) {
        if (!links) continue;
        if (typeof links.get === "function") {
            const link = links.get(linkId) ?? links.get(String(linkId));
            if (link) return link;
        }
        const link = links[linkId] ?? links[String(linkId)];
        if (link) return link;
    }
    return null;
}

function convertNativeMediaConnection(targetNode, inputIndex, linkInfo = null) {
    if (!isTarget(targetNode) || targetNode.__h3VirtualWireClearing) return false;
    const input = targetNode.inputs?.[inputIndex];
    if (!input || !/^media(?:_\d+)?$/i.test(String(input.name || ""))) return false;

    const graph = targetNode.graph || app.graph;
    const linkId = input.link ?? linkInfo?.id ?? linkInfo?.link_id ?? linkInfo?.linkId;
    const nativeLink = getNativeGraphLink(graph, linkId) || linkInfo;
    if (!nativeLink) return false;

    const directSourceCandidate = nativeLink.origin_node || nativeLink.originNode
        || nativeLink.fromNode || nativeLink.sourceNode;
    const directSource = directSourceCandidate && typeof directSourceCandidate === "object"
        ? directSourceCandidate
        : null;
    const sourceId = nativeLink.origin_id ?? nativeLink.originId
        ?? nativeLink.from_id ?? nativeLink.fromId
        ?? (directSourceCandidate && typeof directSourceCandidate !== "object" ? directSourceCandidate : directSource?.id);
    const sourceNode = directSource || graph?.getNodeById?.(Number(sourceId));
    if (!sourceNode || isSameNode(targetNode, sourceNode)) return false;

    const rawSourceSlot = nativeLink.origin_slot ?? nativeLink.originSlot
        ?? nativeLink.from_slot ?? nativeLink.fromSlot ?? nativeLink.from?.slot ?? 0;
    const parsedSourceSlot = Number(rawSourceSlot);
    const sourceSlot = Number.isFinite(parsedSourceSlot) ? parsedSourceSlot : 0;
    const output = sourceNode.outputs?.[sourceSlot] || {};
    const sourceType = getSlotType(output)
        || String(nativeLink.type || nativeLink.origin_type || nativeLink.originType || "*").toUpperCase();

    const added = addVirtualLink(targetNode, sourceNode, sourceSlot, sourceType);
    targetNode.__h3VirtualWireClearing = true;
    try {
        if (targetNode.inputs?.[inputIndex]?.link != null && typeof targetNode.disconnectInput === "function") {
            targetNode.disconnectInput(inputIndex);
        } else if (linkId != null && typeof graph?.removeLink === "function") {
            graph.removeLink(linkId);
        }
        if (targetNode.inputs?.[inputIndex]) targetNode.inputs[inputIndex].link = null;
    } finally {
        targetNode.__h3VirtualWireClearing = false;
    }

    targetNode.setDirtyCanvas?.(true, true);
    graph?.setDirtyCanvas?.(true, true);
    requestMentionPreviewRefresh();
    return added;
}

function scheduleNativeMediaConnectionConversion(targetNode, inputIndex, linkInfo = null) {
    setTimeout(() => convertNativeMediaConnection(targetNode, inputIndex, linkInfo), 0);
    if (!linkInfo) setTimeout(() => convertNativeMediaConnection(targetNode, inputIndex), 50);
}

function cubicPoint(start, end, t) {
    const cp1 = [start[0] + 80, start[1]];
    const cp2 = [end[0] - 80, end[1]];
    const mt = 1 - t;
    return [
        mt * mt * mt * start[0] + 3 * mt * mt * t * cp1[0] + 3 * mt * t * t * cp2[0] + t * t * t * end[0],
        mt * mt * mt * start[1] + 3 * mt * mt * t * cp1[1] + 3 * mt * t * t * cp2[1] + t * t * t * end[1],
    ];
}

function linkGeometry(targetNode, link) {
    const sourceNode = targetNode.graph?.getNodeById?.(Number(link.source_id));
    const dot = getMediaDot(targetNode);
    if (!sourceNode || !dot) return null;
    const source = getConnectionPosition(sourceNode, false, Number(link.source_slot) || 0);
    const target = [dot.x, dot.y];
    return { sourceNode, source, target, mid: cubicPoint(source, target, 0.5) };
}

function getComfyLinkTypeColor(type) {
    const colors = globalThis.LGraphCanvas?.link_type_colors || {};
    const raw = String(type || "");
    const candidates = [raw, raw.toUpperCase(), raw.toLowerCase()].filter(Boolean);
    for (const candidate of candidates) {
        if (colors[candidate]) return colors[candidate];
    }
    return "";
}

function getComfyDefaultLinkColor(canvas) {
    return canvas?.default_link_color || globalThis.LiteGraph?.LINK_COLOR || COMFY_NATIVE_LINK_COLOR;
}

function linkColor(canvas, targetNode, sourceNode, link) {
    if (linkHighlighted(canvas, targetNode, sourceNode)) return "#FFF";
    const typedColor = getComfyLinkTypeColor(link?.source_type);
    if (typedColor) return typedColor;
    return String(link?.media_type || "image") === "image" ? COLOR_IMAGE : getComfyDefaultLinkColor(canvas);
}

function linkHighlighted(canvas, targetNode, sourceNode) {
    return Boolean(
        targetNode?.selected || sourceNode?.selected ||
        canvas?.selectedItems?.has?.(targetNode) || canvas?.selectedItems?.has?.(sourceNode) ||
        canvas?.selected_nodes?.[targetNode?.id] || canvas?.selected_nodes?.[sourceNode?.id]
    );
}

function hitTestLinks(graph, x, y) {
    let best = null;
    for (const targetNode of graph?._nodes || []) {
        if (!isTarget(targetNode)) continue;
        const links = ensureLinks(targetNode);
        links.forEach((link, index) => {
            const geometry = linkGeometry(targetNode, link);
            if (!geometry) return;
            const distance = Math.hypot(x - geometry.mid[0], y - geometry.mid[1]);
            if (distance <= 18 && (!best || distance < best.distance)) best = { targetNode, index, point: geometry.mid, distance };
        });
    }
    return best;
}

function closeContextMenuCompat(menu) {
    menu?.close?.();
    menu?.remove?.();
    globalThis.LiteGraph?.ContextMenu?.closeAllContextMenus?.(globalThis.window);
    if (typeof document !== "undefined") {
        document.querySelectorAll(".litecontextmenu").forEach((element) => element.remove());
    }
}

function closeLinkMenu() {
    linkMenu?.close?.();
    linkMenu?.remove?.();
    linkMenu = null;
}

function openLinkMenu(canvas, hit, event) {
    closeLinkMenu();
    const anchor = clientPosition(canvas, hit.point) || { x: event?.clientX || 0, y: event?.clientY || 0 };
    const menuEvent = typeof PointerEvent === "function"
        ? new PointerEvent("pointerdown", { clientX: anchor.x + 8, clientY: anchor.y + 8, bubbles: true, cancelable: true })
        : new MouseEvent("mousedown", { clientX: anchor.x + 8, clientY: anchor.y + 8, bubbles: true, cancelable: true });
    let menuInstance = null;
    const remove = () => {
        removeVirtualLink(hit.targetNode, hit.index);
        closeContextMenuCompat(menuInstance);
        if (linkMenu === menuInstance) linkMenu = null;
    };
    if (globalThis.LiteGraph?.ContextMenu) {
        menuInstance = new globalThis.LiteGraph.ContextMenu([
            { content: TEXT.deleteLink, callback: remove },
        ], { event: menuEvent });
        linkMenu = menuInstance;
    }
}

function openCreateMenu(canvas, targetNode, event, allowedTypes) {
    if (!targetNode) return;
    closeContextMenuCompat(createMenu);
    createMenu = null;
    releaseCreateMenuLinkHold?.();
    releaseCreateMenuLinkHold = null;
    const [x, y] = Number.isFinite(event?.canvasX) && Number.isFinite(event?.canvasY)
        ? [event.canvasX, event.canvasY]
        : graphPosition(canvas, event);
    const anchor = clientPosition(canvas, [x, y]) || { x: event?.clientX || 0, y: event?.clientY || 0 };
    const menuEvent = typeof PointerEvent === "function"
        ? new PointerEvent("pointerdown", { clientX: anchor.x, clientY: anchor.y, bubbles: true, cancelable: true })
        : new MouseEvent("mousedown", { clientX: anchor.x, clientY: anchor.y, bubbles: true, cancelable: true });
    let menuInstance = null;
    const finish = () => {
        closeContextMenuCompat(menuInstance);
        if (createMenu === menuInstance) createMenu = null;
        releaseCreateMenuLinkHold?.();
        releaseCreateMenuLinkHold = null;
        deferredCreateMenuPending = false;
        setNativeSearchVisualSuppression(false);
        clearTemporaryRenderLink(canvas);
    };
    const items = allowedTypes.filter((type) => canAccept(targetNode, type)).map((type) => ({
        content: LOADERS[type].label,
        callback: () => {
            createResourceNode(canvas, targetNode, type, [x, y]);
            finish();
        },
    }));
    if (!globalThis.LiteGraph?.ContextMenu || !items.length) {
        deferredCreateMenuPending = false;
        setNativeSearchVisualSuppression(false);
        clearTemporaryRenderLink(canvas);
        return;
    }
    releaseCreateMenuLinkHold = holdDroppedLinkForMenu(canvas, { canvasX: x, canvasY: y });
    setNativeSearchVisualSuppression(true);
    menuInstance = new globalThis.LiteGraph.ContextMenu(items, { event: menuEvent });
    createMenu = menuInstance;
    menuInstance.controller?.signal?.addEventListener?.("abort", () => {
        if (createMenu === menuInstance) createMenu = null;
        releaseCreateMenuLinkHold?.();
        releaseCreateMenuLinkHold = null;
        deferredCreateMenuPending = false;
        setNativeSearchVisualSuppression(false);
        clearTemporaryRenderLink(canvas);
    }, { once: true });
}

function alignNodeOutputToDrop(node, slot, position) {
    if (!node || slot < 0 || !Number.isFinite(position?.[0]) || !Number.isFinite(position?.[1])) return false;
    const current = node.pos || [0, 0];
    const connection = getConnectionPosition(node, false, slot);
    if (!Number.isFinite(connection?.[0]) || !Number.isFinite(connection?.[1])) return false;
    node.pos = [current[0] + position[0] - connection[0], current[1] + position[1] - connection[1]];
    node.setDirtyCanvas?.(true, true);
    return true;
}

function createResourceNode(canvas, targetNode, mediaType, position) {
    const spec = LOADERS[mediaType];
    const graph = canvas?.graph || app.graph;
    const LiteGraph = globalThis.LiteGraph;
    if (!spec || !graph || !LiteGraph?.createNode) return false;
    const node = LiteGraph.createNode(spec.classType);
    if (!node) return false;
    node.pos = [position[0], position[1]];
    graph.add(node);
    const slot = node.outputs?.findIndex((output) => getMediaType(getSlotType(output), node) === mediaType) ?? 0;
    alignNodeOutputToDrop(node, slot, position);
    if (isVueNodesMode() && typeof requestAnimationFrame === "function") {
        const placedPosition = [Number(node.pos?.[0]) || 0, Number(node.pos?.[1]) || 0];
        requestAnimationFrame(() => {
            const stillAtPlacedPosition = Math.abs((Number(node.pos?.[0]) || 0) - placedPosition[0]) < 0.5
                && Math.abs((Number(node.pos?.[1]) || 0) - placedPosition[1]) < 0.5;
            if (stillAtPlacedPosition) alignNodeOutputToDrop(node, slot, position);
        });
    }
    const output = node.outputs?.[slot] || {};
    addVirtualLink(targetNode, node, slot, getSlotType(output) || mediaType.toUpperCase(), mediaType);
    graph.setDirtyCanvas?.(true, true);
    return true;
}

function getSlotIndex(slots, rawSlot) {
    if (typeof rawSlot === "number") return slots?.[rawSlot] ? rawSlot : -1;
    for (const key of ["slot_index", "slot", "index"]) {
        const value = rawSlot?.[key];
        if (typeof value === "number" && slots?.[value]) return value;
    }
    if (Array.isArray(slots) && rawSlot) {
        const direct = slots.indexOf(rawSlot);
        if (direct >= 0) return direct;
        const name = typeof rawSlot === "string" ? rawSlot : rawSlot?.name;
        if (name) return slots.findIndex((slot) => slot?.name === name);
    }
    return -1;
}

function getPendingConnectorLink(canvas) {
    const link = canvas?.linkConnector?.renderLinks?.at?.(0);
    if (!link) return null;
    const endpointNode = link.node || link.fromNode || link.originNode || link.sourceNode || link.toNode || link.targetNode
        || link.inputNode || link.outputNode;
    const endpointSlot = link.fromSlot ?? link.slot ?? link.output ?? link.input ?? link.toSlot ?? {};
    const toType = String(link.toType || link.targetType || link.targetSlotType || "").toLowerCase();
    let direction = toType.includes("output") ? "from_input" : "from_output";
    const inputIndex = getSlotIndex(endpointNode?.inputs, endpointSlot);
    const outputIndex = getSlotIndex(endpointNode?.outputs, endpointSlot);
    if (inputIndex >= 0 && outputIndex < 0) direction = "from_input";
    if (outputIndex >= 0 && inputIndex < 0) direction = "from_output";
    if (direction === "from_input") {
        const input = endpointNode?.inputs?.[inputIndex] || endpointSlot;
        if (!isTarget(endpointNode) || String(input?.name || "") !== "media") return null;
        return { direction, targetNode: endpointNode, targetSlot: inputIndex };
    }
    const output = endpointNode?.outputs?.[outputIndex] || endpointSlot || {};
    return {
        direction,
        sourceNode: endpointNode,
        sourceSlot: Math.max(0, outputIndex),
        sourceType: getSlotType(output),
    };
}

function nodeAtGraphPoint(canvas, x, y, ignoredNode = null) {
    const nodes = canvas?.graph?._nodes || app.graph?._nodes || [];
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
        const node = nodes[index];
        if (!node || node === ignoredNode) continue;
        const pos = node.pos || [0, 0];
        const size = node.size || node.computeSize?.() || [0, 0];
        if (x >= pos[0] && y >= pos[1] && x <= pos[0] + Number(size[0] || 0) && y <= pos[1] + Number(size[1] || 0)) return node;
    }
    return null;
}

function findNativeSearchContainer() {
    const active = document.activeElement;
    const activeRoot = active?.closest?.("[role='search'], .node-search-box-dialog-mask, .invisible-dialog-root, .p-dialog, [data-pc-name='dialog']");
    return document.querySelector(".node-search-box-dialog-mask .comfy-vue-node-search-container")
        || document.querySelector(".invisible-dialog-root .comfy-vue-node-search-container")
        || document.querySelector(".comfy-vue-node-search-container")
        || activeRoot
        || document.querySelector("[role='search']");
}

function findNativeSearchInput(container) {
    const active = document.activeElement;
    if (active?.tagName === "INPUT" && (!container || container.contains(active))) return active;
    return container?.querySelector?.('input[id^="comfy-vue-node-search-box-input-"]')
        || container?.querySelector?.(".comfy-vue-node-search-box input")
        || container?.querySelector?.("input")
        || document.querySelector('input[id^="comfy-vue-node-search-box-input-"]');
}

function setNativeSearchVisualSuppression(enabled) {
    const className = "minimax-h3-easy-hide-native-search";
    if (enabled) {
        if (!nativeSearchSuppressStyle) {
            nativeSearchSuppressStyle = document.createElement("style");
            nativeSearchSuppressStyle.textContent = `
body.${className} .node-search-box-dialog-mask,
body.${className} .p-dialog-mask:has(.comfy-vue-node-search-container),
body.${className} .invisible-dialog-root:has(.comfy-vue-node-search-container),
body.${className} .comfy-vue-node-search-container {
    opacity: 0 !important;
    pointer-events: none !important;
}`;
            document.head?.appendChild(nativeSearchSuppressStyle);
        }
        document.body?.classList?.add(className);
    } else {
        document.body?.classList?.remove(className);
    }
}

function closeNativeNodeSearchSoon() {
    const close = () => {
        const container = findNativeSearchContainer();
        const input = findNativeSearchInput(container);
        if (!container && !input) return;
        const init = { key: "Escape", code: "Escape", keyCode: 27, which: 27, bubbles: true, cancelable: true };
        input?.dispatchEvent?.(new KeyboardEvent("keydown", init));
        container?.dispatchEvent?.(new KeyboardEvent("keydown", init));
        document.dispatchEvent(new KeyboardEvent("keydown", init));
    };
    for (const delay of [0, 16, 50, 120]) setTimeout(close, delay);
}

function holdDroppedLinkForMenu(canvas, detail) {
    const events = canvas?.linkConnector?.events;
    if (!events) return null;
    const preventReset = (event) => event.preventDefault?.();
    canvas.linkConnector.state ||= {};
    if (Number.isFinite(detail?.canvasX) && Number.isFinite(detail?.canvasY)) {
        canvas.linkConnector.state.snapLinksPos = [detail.canvasX, detail.canvasY];
    }
    events.addEventListener("reset", preventReset, { once: true });
    return () => events.removeEventListener("reset", preventReset);
}

function clearTemporaryRenderLink(canvas) {
    const connector = canvas?.linkConnector;
    connector?.reset?.();
    if (Array.isArray(connector?.renderLinks)) connector.renderLinks.length = 0;
    canvas?.setDirty?.(true, true);
    (canvas?.graph || app.graph)?.setDirtyCanvas?.(true, true);
}

function shouldSuppressNativeDrop(type) {
    return type === "dropped-on-canvas"
        && (Boolean(createMenu) || deferredCreateMenuPending)
        && performance.now() < suppressNativeDropUntil;
}

function suppressNativeDrop(event) {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    event?.stopImmediatePropagation?.();
    closeNativeNodeSearchSoon();
}

function primeInputDropSuppression(canvas) {
    const pending = getPendingConnectorLink(canvas);
    if (pending?.direction !== "from_input") return false;
    deferredCreateMenuPending = true;
    suppressNativeDropUntil = performance.now() + 1000;
    setNativeSearchVisualSuppression(true);
    closeNativeNodeSearchSoon();
    return true;
}

function getTargetInputLinkId(pending) {
    if (!pending?.targetNode) return null;
    const inputIndex = getSlotIndex(pending.targetNode.inputs, pending.targetSlot);
    return inputIndex >= 0 ? pending.targetNode.inputs?.[inputIndex]?.link ?? null : null;
}

function getVirtualLinkCount(node) {
    return isTarget(node) ? ensureLinks(node).length : 0;
}

function hasDeferredInputDropConnected(canvas, pending, before, nativeLinkCreated = false) {
    if (nativeLinkCreated) return true;
    const inputLinkId = getTargetInputLinkId(pending);
    if (inputLinkId != null && inputLinkId !== before.inputLinkId) return true;
    if (getVirtualLinkCount(pending?.targetNode) > before.virtualLinkCount) return true;
    const graphVersion = Number((canvas?.graph || app.graph)?._version) || 0;
    return graphVersion > before.graphVersion;
}

function buildInputDropDetail(canvas, event) {
    const [canvasX, canvasY] = pointerGraphPosition(canvas, event);
    return {
        clientX: event?.clientX,
        clientY: event?.clientY,
        canvasX,
        canvasY,
        shiftKey: Boolean(event?.shiftKey),
        ctrlKey: Boolean(event?.ctrlKey),
        metaKey: Boolean(event?.metaKey),
        altKey: Boolean(event?.altKey),
        pointerType: event?.pointerType,
        originalEvent: event,
        target: event?.target,
    };
}

function scheduleDeferredInputCreateMenu(canvas, event, pending, allowed) {
    if (pending?.direction !== "from_input") return false;
    const token = ++deferredCreateMenuToken;
    const detail = buildInputDropDetail(canvas, event);
    const linkSnapshot = { ...pending };
    const before = {
        inputLinkId: getTargetInputLinkId(linkSnapshot),
        virtualLinkCount: getVirtualLinkCount(linkSnapshot.targetNode),
        graphVersion: Number((canvas?.graph || app.graph)?._version) || 0,
    };

    deferredCreateMenuPending = true;
    suppressNativeDropUntil = performance.now() + 1000;
    setNativeSearchVisualSuppression(true);
    closeNativeNodeSearchSoon();
    const releaseDeferredHold = holdDroppedLinkForMenu(canvas, detail);
    const events = canvas?.linkConnector?.events;
    let settled = false;
    let nativeLinkCreated = false;

    const cleanupNativeListeners = () => {
        events?.removeEventListener?.("link-created", onNativeLinkCreated);
        events?.removeEventListener?.("after-drop-links", onAfterDropLinks);
    };
    const releaseHold = () => releaseDeferredHold?.();
    const finishConnected = () => {
        if (settled || token !== deferredCreateMenuToken) return false;
        if (!hasDeferredInputDropConnected(canvas, linkSnapshot, before, nativeLinkCreated)) return false;
        settled = true;
        deferredCreateMenuPending = false;
        cleanupNativeListeners();
        releaseHold();
        setNativeSearchVisualSuppression(false);
        clearTemporaryRenderLink(canvas);
        return true;
    };
    const onNativeLinkCreated = () => {
        nativeLinkCreated = true;
        setTimeout(() => finishConnected(), 0);
    };
    const onAfterDropLinks = () => setTimeout(() => finishConnected(), 0);
    const checkConnectedSoon = () => {
        if (settled || token !== deferredCreateMenuToken || finishConnected()) return;
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => finishConnected());
    };

    events?.addEventListener?.("link-created", onNativeLinkCreated);
    events?.addEventListener?.("after-drop-links", onAfterDropLinks);
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(checkConnectedSoon);
    setTimeout(checkConnectedSoon, 16);
    setTimeout(checkConnectedSoon, 32);

    setTimeout(() => {
        if (settled) return;
        if (token !== deferredCreateMenuToken) {
            settled = true;
            cleanupNativeListeners();
            releaseHold();
            setNativeSearchVisualSuppression(false);
            return;
        }
        deferredCreateMenuPending = false;
        if (createMenu) {
            settled = true;
            cleanupNativeListeners();
            releaseHold();
            return;
        }
        if (finishConnected()) return;

        settled = true;
        cleanupNativeListeners();
        releaseHold();
        suppressNativeDropUntil = performance.now() + 800;
        openCreateMenu(canvas, linkSnapshot.targetNode, detail, allowed);
        closeNativeNodeSearchSoon();
    }, 70);
    return true;
}

function installQuickCreateCapture(canvas) {
    if (!canvas?.canvas || !canvas?.linkConnector?.events) return false;
    if (canvas === quickCreateCaptureCanvas && canvas.__feihouStandardH3EasyQuickCreateCaptureInstalled) return true;

    // Nodes 2.0 can replace app.canvas while the page is starting. A module-global
    // "installed" flag leaves the handlers attached to the discarded canvas and
    // makes the live canvas rely on the less reliable mouse-up fallback. Remove the
    // old global listeners and install against the current canvas instance instead.
    quickCreateCaptureCleanup?.();
    quickCreateCaptureCleanup = null;
    quickCreateCaptureCanvas = canvas;
    canvas.__feihouStandardH3EasyQuickCreateCaptureInstalled = true;
    const handler = (event) => {
        // A ContextMenu item click also bubbles through the global pointer-up
        // listeners while the temporary connector is still being held. Without
        // this guard, the first menu click is mistaken for another canvas drop:
        // the temporary line is reset and the menu is reopened before its item
        // callback can create the resource node.
        if (createMenu || deferredCreateMenuPending || event?.target?.closest?.(".litecontextmenu")) return;
        if (event?.button > 0 || performance.now() - lastCapturedDropAt < 80) return;
        const pending = getPendingConnectorLink(canvas);
        if (!pending) return;
        const [x, y] = pointerGraphPosition(canvas, event);
        if (pending.direction === "from_output") {
            const target = (canvas.graph?._nodes || []).find((node) => {
                if (!isTarget(node)) return false;
                const dot = getMediaDot(node);
                return dot && Math.hypot(x - dot.x, y - dot.y) <= 18;
            });
            if (!target) return;
            if (isSameNode(target, pending.sourceNode)) return;
            const added = addVirtualLink(target, pending.sourceNode, pending.sourceSlot, pending.sourceType);
            if (!added) return;
            lastCapturedDropAt = performance.now();
            event.preventDefault?.();
            event.stopPropagation?.();
            event.stopImmediatePropagation?.();
            canvas.linkConnector.reset?.();
            closeNativeNodeSearchSoon();
            return;
        }
        const allowed = isReferenceMode(pending.targetNode) ? ["image", "video", "audio"] : ["image"];
        if (scheduleDeferredInputCreateMenu(canvas, event, pending, allowed)) {
            lastCapturedDropAt = performance.now();
        }
    };
    const pointerTargets = [window, document, canvas.canvas];
    for (const target of pointerTargets) {
        target.addEventListener?.("pointerup", handler, true);
        target.addEventListener?.("mouseup", handler, true);
    }

    const events = canvas.linkConnector.events;
    const originalDispatch = typeof events.dispatch === "function" ? events.dispatch : null;
    const originalDispatchEvent = events.dispatchEvent;
    let wrappedDispatch = null;
    let wrappedDispatchEvent = null;
    if (originalDispatch) {
        wrappedDispatch = function dispatchWithMediaDropGuard(type, detail) {
            if (type === "before-drop-links") primeInputDropSuppression(canvas);
            if (shouldSuppressNativeDrop(type)) {
                closeNativeNodeSearchSoon();
                return false;
            }
            return originalDispatch.call(events, type, detail);
        };
        events.dispatch = wrappedDispatch;
    }
    wrappedDispatchEvent = function dispatchEventWithMediaDropGuard(event) {
        if (event?.type === "before-drop-links") primeInputDropSuppression(canvas);
        if (shouldSuppressNativeDrop(event?.type)) {
            suppressNativeDrop(event);
            return false;
        }
        return originalDispatchEvent.call(events, event);
    };
    events.dispatchEvent = wrappedDispatchEvent;
    const beforeDropLinksHandler = () => primeInputDropSuppression(canvas);
    const droppedOnCanvasHandler = (event) => {
        if (shouldSuppressNativeDrop(event?.type)) suppressNativeDrop(event);
    };
    events.addEventListener("before-drop-links", beforeDropLinksHandler, { capture: true });
    events.addEventListener("dropped-on-canvas", droppedOnCanvasHandler, { capture: true });

    quickCreateCaptureCleanup = () => {
        for (const target of pointerTargets) {
            target.removeEventListener?.("pointerup", handler, true);
            target.removeEventListener?.("mouseup", handler, true);
        }
        events.removeEventListener?.("before-drop-links", beforeDropLinksHandler, { capture: true });
        events.removeEventListener?.("dropped-on-canvas", droppedOnCanvasHandler, { capture: true });
        if (wrappedDispatch && events.dispatch === wrappedDispatch) events.dispatch = originalDispatch;
        if (events.dispatchEvent === wrappedDispatchEvent) events.dispatchEvent = originalDispatchEvent;
        canvas.__feihouStandardH3EasyQuickCreateCaptureInstalled = false;
        if (quickCreateCaptureCanvas === canvas) quickCreateCaptureCanvas = null;
    };
    return true;
}

function drawLinks(canvas, ctx) {
    const graph = canvas?.graph || app.graph;
    if (!graph?._nodes || canvas.links_render_mode === globalThis.LiteGraph?.HIDDEN_LINK) return;
    let missingLinkFound = false;
    for (const targetNode of graph._nodes) {
        if (!isTarget(targetNode)) continue;
        const links = ensureLinks(targetNode);
        for (const link of links) {
            const geometry = linkGeometry(targetNode, link);
            if (!geometry) {
                missingLinkFound = true;
                continue;
            }
            const highlighted = linkHighlighted(canvas, targetNode, geometry.sourceNode);
            const color = linkColor(canvas, targetNode, geometry.sourceNode, link);
            const width = canvas.connections_width || 3;
            ctx.save();
            ctx.lineJoin = "round";
            ctx.shadowBlur = 0;
            ctx.shadowColor = "transparent";
            ctx.beginPath();
            ctx.moveTo(geometry.source[0], geometry.source[1]);
            ctx.bezierCurveTo(geometry.source[0] + 80, geometry.source[1], geometry.target[0] - 80, geometry.target[1], geometry.target[0], geometry.target[1]);
            ctx.lineWidth = width + 4;
            ctx.strokeStyle = canvas.render_connections_border !== false && !canvas.low_quality ? COLOR_LINK_BORDER : "transparent";
            if (ctx.strokeStyle !== "transparent") ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(geometry.source[0], geometry.source[1]);
            ctx.bezierCurveTo(geometry.source[0] + 80, geometry.source[1], geometry.target[0] - 80, geometry.target[1], geometry.target[0], geometry.target[1]);
            ctx.lineWidth = width;
            ctx.strokeStyle = color;
            ctx.stroke();
            if (canvas.linkMarkerShape !== 0 && (canvas.ds?.scale ?? 1) >= 0.6 && canvas.highquality_render !== false) {
                ctx.beginPath();
                ctx.arc(geometry.mid[0], geometry.mid[1], 5, 0, Math.PI * 2);
                ctx.fillStyle = color;
                ctx.fill();
                ctx.fillStyle = highlighted ? "#222" : "#fff";
                ctx.font = "bold 7px sans-serif";
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(String(link.order || 1), geometry.mid[0], geometry.mid[1] + 0.3);
            }
            ctx.restore();
        }
    }
    if (missingLinkFound) requestMentionPreviewRefresh();
}

function patchCanvas() {
    const canvas = app.canvas;
    if (!canvas || canvas.__h3EasyCanvasPatched || typeof canvas.drawConnections !== "function") return;
    canvas.__h3EasyCanvasPatched = true;
    patchedCanvas = true;
    const originalDraw = canvas.drawConnections;
    canvas.drawConnections = function drawConnectionsWithH3Links(ctx) {
        const result = originalDraw?.apply(this, arguments);
        const connectionContext = ctx || this.bgctx || this.ctx;
        const onConnectionLayer = connectionContext?.canvas === this?.bgcanvas || connectionContext === this?.bgctx || !this?.bgcanvas;
        if (connectionContext && onConnectionLayer) drawLinks(this, connectionContext);
        return result;
    };

    const originalDown = canvas.processMouseDown;
    canvas.processMouseDown = function processMouseDownWithH3Links(event) {
        if (!getInputConnection(this)) {
            const [x, y] = graphPosition(this, event);
            const hit = hitTestLinks(this.graph || app.graph, x, y);
            if (hit) {
                openLinkMenu(this, hit, event);
                event?.preventDefault?.();
                event?.stopImmediatePropagation?.();
                return true;
            }
        }
        const result = originalDown?.apply(this, arguments);
        return result;
    };

    const linkPointerHandler = (event) => {
        if (getPendingConnectorLink(canvas) || connectingOutput(canvas) || connectingInput(canvas)) return;
        const [x, y] = graphPosition(canvas, event);
        const hit = hitTestLinks(canvas.graph || app.graph, x, y);
        if (!hit) return;
        openLinkMenu(canvas, hit, event);
        event.preventDefault?.();
        event.stopPropagation?.();
        event.stopImmediatePropagation?.();
    };
    canvas.canvas?.addEventListener?.("pointerdown", linkPointerHandler, true);
    installQuickCreateCapture(canvas);
}

function getInputConnection(canvas) {
    const node = canvas?.connecting_node || canvas?.connectingNode;
    const input = canvas?.connecting_input || canvas?.connectingInput;
    if (!node || !isTarget(node) || !input) return null;
    const slot = typeof input === "number" ? node.inputs?.[input] : input;
    if (String(slot?.name || "") !== "media") return null;
    return { targetNode: node };
}

function promptInputSlot(node) {
    return (node?.inputs || []).find((input) => String(input?.name || "") === "prompt") || null;
}

function promptInputIsConnected(node) {
    return promptInputSlot(node)?.link != null;
}

function refmodsInputIsConnected(node) {
    return (node?.inputs || []).some((input) => input.name === "refmods" && input.link != null);
}

let refmodCatalog = new Map();
let refmodCatalogRequest = null;
let refmodCatalogUpdatedAt = 0;

async function refreshRefmodCatalog(force = false) {
    if (refmodCatalogRequest) return refmodCatalogRequest;
    if (!force && Date.now() - refmodCatalogUpdatedAt < 5000) return;
    refmodCatalogUpdatedAt = Date.now();
    refmodCatalogRequest = (async () => {
        const response = await api.fetchApi("/feihou_easy_h3/refmods");
        if (!response.ok) throw new Error(`RefMod metadata: ${response.status}`);
        const data = await response.json();
        const next = new Map((data.references || []).map(entry => [entry.name, entry.members]));
        const changed = JSON.stringify([...next]) !== JSON.stringify([...refmodCatalog]);
        refmodCatalog = next;
        if (changed) requestMentionPreviewRefresh();
    })().catch(error => console.warn("Easy H3: could not refresh RefMod references", error))
        .finally(() => { refmodCatalogRequest = null; });
    return refmodCatalogRequest;
}

function refmodSourceNode(node, depth = 0) {
    if (!node || depth > 16 || node.mode === 2 || node.mode === 4) return null;
    const type = String(node.comfyClass || node.type || "");
    if (["MiniMaxH3RefModsLoader", "MiniMaxH3RefModsAxis"].includes(type)) return node;
    const graph = node.graph || app.graph;
    if (type === "GetNode") {
        const setter = (graph?._nodes || []).find(item => item.type === "SetNode" && item.widgets?.[0]?.value === node.widgets?.[0]?.value);
        return refmodSourceNode(setter, depth + 1);
    }
    const input = isTarget(node) ? (node.inputs || []).find(item => item.name === "refmods")
        : ["Reroute", "SetNode", "MiniMaxH3RefModSave", "MiniMaxH3RefModBundleSave"].includes(type) ? node.inputs?.[0] : null;
    if (input?.link == null) return null;
    const link = getNativeGraphLink(graph, input.link);
    return refmodSourceNode(graph?.getNodeById?.(link?.origin_id ?? link?.originId), depth + 1);
}

function refmodReferences(node) {
    const source = refmodSourceNode(node);
    if (!source) return [];
    const axis = String(source.comfyClass || source.type) === "MiniMaxH3RefModsAxis";
    const refs = [];
    for (let slot = 1; slot <= 8; slot++) {
        const value = Number(getWidgetValue(source, axis ? `value_${slot}` : `strength_${slot}`, axis ? 0 : 1));
        if (!Number.isFinite(value) || (axis ? Math.abs(value) < 1e-6 : value <= 0)) continue;
        const name = String(getWidgetValue(source, axis ? `mod_${value > 0 ? "b" : "a"}_${slot}` : `mod_${slot}`, "(none)"));
        const selection = String(getWidgetValue(source, `components_${slot}`, "All"));
        const members = refmodCatalog.get(name) || [];
        const copies = axis ? 1 : Number(getWidgetValue(source, `copies_${slot}`, 1));
        for (const member of members) {
            const component = member.kind === "audio" ? "Audio" : "Visual";
            if (selection !== "All" && selection !== component) continue;
            if (Number(getWidgetValue(source, `${component.toLowerCase()}_strength_${slot}`, 1)) <= 0) continue;
            for (let copy = 0; copy < copies; copy++) refs.push({
                type: member.kind, fullLabel: `${member.name} · RefMod`, source: `RefMod · ${name}`,
                sourceId: source.id, sourceSlot: slot,
                refmodKey: `${source.id}:${slot}:${name}:${member.index}:${copy}`, previewUrl: "",
            });
        }
    }
    return refs;
}

function buildRuntimePrompt(node, runtimeLinks) {
    const promptWidget = getWidget(node, "prompt");
    const fallback = String(promptWidget?.value || "");
    const doc = node?.properties?.[PROMPT_DOC_PROP];
    if (!Array.isArray(doc?.parts)) return fallback;
    const options = mentionOptions(node);
    return doc.parts.map((part) => {
        if (part?.type === "dialogue") return `<d>${String(part.text || "")}</d>`;
        if (part?.type !== "mention") return String(part?.text || "");
        const mediaType = String(part.mediaType || "image").toLowerCase();
        const option = findMentionOption(options, part, referenceMentionMode(node));
        if (part.refmodKey || option?.refmodKey) {
            return option ? option.tag : `${UNRESOLVED_REF_PREFIX}${mediaType}__`;
        }
        const partSourceId = part.sourceId != null && Number.isFinite(Number(part.sourceId)) ? Number(part.sourceId) : null;
        const modCount = options.filter(item => item.refmodKey && item.type === mediaType).length;
        const partOrdinal = Number(part.ordinal) - modCount;
        let index = -1;
        if ((referenceMentionMode(node) === "index" || partSourceId == null) && Number.isFinite(partOrdinal) && partOrdinal > 0) {
            let ordinal = 0;
            for (let runtimeIndex = 0; runtimeIndex < runtimeLinks.length; runtimeIndex += 1) {
                const link = runtimeLinks[runtimeIndex];
                if (String(link.media_type || "image").toLowerCase() !== mediaType) continue;
                ordinal += 1;
                if (ordinal === partOrdinal) {
                    index = runtimeIndex;
                    break;
                }
            }
        }
        if (index < 0 && partSourceId != null) {
            index = runtimeLinks.findIndex((link) =>
                Number(link.source_id) === partSourceId
                && Number(link.source_slot) === Number(part.sourceSlot || 0)
                && String(link.media_type || "image").toLowerCase() === mediaType
            );
        }
        if (index >= 0 && runtimeLinks[index].literal_tag) return option?.tag || promptMentionTag(mediaType, Number(part.ordinal));
        if (index >= 0) return `${RUNTIME_REF_PREFIX}${runtimeLinks[index].runtime_slot ?? index + 1}__`;
        if (!isReferenceMode(node)) return String(part.tag || part.token || "");
        // Direct official tags can also come from connected Create/Master nodes.
        if (refmodsInputIsConnected(node) && partSourceId == null && Number.isInteger(partOrdinal) && partOrdinal > 0) {
            return promptMentionTag(mediaType, Number(part.ordinal));
        }
        return `${UNRESOLVED_REF_PREFIX}${mediaType}__`;
    }).join("");
}

function patchGraphToPrompt() {
    if (patchedPrompt || typeof app.graphToPrompt !== "function") return;
    patchedPrompt = true;
    const original = app.graphToPrompt;
    app.graphToPrompt = async function graphToPromptWithOrderedMedia() {
        if ((app.graph?._nodes || []).some(node => isTarget(node) && refmodsInputIsConnected(node))) {
            await refreshRefmodCatalog(true);
        }
        const promptData = await original.apply(this, arguments);
        const output = promptData?.output || {};
        for (const node of app.graph?._nodes || []) {
            if (!isTarget(node)) continue;
            const promptNode = output[String(node.id)];
            if (!promptNode) continue;
            promptNode.inputs ||= {};
            delete promptNode.inputs.media;
            for (let index = 1; index <= MAX_MEDIA; index += 1) {
                delete promptNode.inputs[`media_${index}`];
                delete promptNode.inputs[`media_type_${index}`];
                delete promptNode.inputs[`media_trim_${index}`];
                delete promptNode.inputs[`media_opts_${index}`];
            }
            if (node.__h3Editor) syncPromptFromEditor(node, false);
            const runtimeLinks = embeddedMediaRecords(node);
            runtimeLinks.forEach((link) => {
                const slot = link.runtime_slot;
                const path = link.subfolder ? `${link.subfolder}/${link.filename}` : link.filename;
                promptNode.inputs[`media_${slot}`] = path;
                promptNode.inputs[`media_type_${slot}`] = String(link.media_type || "image");
                promptNode.inputs[`media_trim_${slot}`] = ["audio", "video"].includes(link.media_type) ? normalizeAudioTrimRange(link.audio_trim) : "";
                if (link.media_type === "video" && link.video_opts) promptNode.inputs[`media_opts_${slot}`] = JSON.stringify(link.video_opts);
            });
            const promptInput = promptInputSlot(node);
            const promptLinkId = promptInput?.link;
            const existingPromptLink = promptNode.inputs.prompt;
            const hasPromptConnection = promptLinkId != null || Array.isArray(existingPromptLink);
            if (!hasPromptConnection) {
                promptNode.inputs.prompt = buildRuntimePrompt(node, referenceMediaRecords(node));
            } else if (promptLinkId != null && (!Array.isArray(existingPromptLink) || existingPromptLink.length < 2)) {
                // ComfyUI normally preserves connected widget inputs in graphToPrompt.
                // Reconstruct the link as a fallback for frontends that omit it after
                // the custom DOM editor replaces the native prompt widget.
                const promptLink = getNativeGraphLink(node.graph || app.graph, promptLinkId);
                const originId = promptLink?.origin_id ?? promptLink?.originId;
                const originSlot = promptLink?.origin_slot ?? promptLink?.originSlot ?? 0;
                if (originId != null) promptNode.inputs.prompt = [String(originId), Number(originSlot) || 0];
            }
            // The embedded editor has to add its media values manually, but it
            // must never replace normal ComfyUI widget-to-input connections.
            // graphToPrompt has already serialized those links into `inputs`;
            // only write a widget value when the corresponding input is not
            // connected. This keeps external numeric/boolean/combo controls
            // functional exactly like native ComfyUI nodes.
            const setWidgetInput = (name, value) => {
                const input = (node.inputs || []).find((item) => String(item?.name || "") === name);
                const existing = promptNode.inputs[name];
                if (Array.isArray(existing) && existing.length >= 2) return;
                const rawLink = input?.link ?? (Array.isArray(input?.links) ? input.links[0] : null);
                if (rawLink != null) {
                    const link = getNativeGraphLink(node.graph || app.graph, rawLink);
                    const originId = link?.origin_id ?? link?.originId;
                    const originSlot = link?.origin_slot ?? link?.originSlot ?? 0;
                    if (originId != null) {
                        promptNode.inputs[name] = [String(originId), Number(originSlot) || 0];
                        return;
                    }
                }
                promptNode.inputs[name] = value;
            };
            setWidgetInput("mode", canonicalOption("mode", getWidgetValue(node, "mode", MODE_IMAGE)));
            setWidgetInput("audio_duration_auto", durationAlignment(getWidgetValue(node, "audio_duration_auto", "off")));
            setWidgetInput("resolution", canonicalOption("resolution", getWidgetValue(node, "resolution", "480P")));
            setWidgetInput("aspect_ratio", canonicalOption("aspect_ratio", getWidgetValue(node, "aspect_ratio", "16:9")));
            setWidgetInput("width", Number(getWidgetValue(node, "width", 1344)));
            setWidgetInput("height", Number(getWidgetValue(node, "height", 768)));
            setWidgetInput("seconds", Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Number(getWidgetValue(node, "seconds", 10)) || 10)));
            const advanced = asBoolean(getWidgetValue(node, "advanced", false));
            // Keep a valid service-model value in the serialized prompt even
            // when optimization is off.  ComfyUI validates combo values before
            // execution; the enable switch below remains the sole execution
            // gate, so this never calls an API while disabled.
            const providerId = canonicalPromptProvider(getWidgetValue(node, "prompt_optimizer_provider", ""));
            setWidgetInput("advanced", advanced);
            setWidgetInput("force_offload", asBoolean(getWidgetValue(node, "force_offload", false)));
            setWidgetInput("low_vram_streamed_attention", asBoolean(getWidgetValue(node, "low_vram_streamed_attention", false)));
            setWidgetInput("reference_text_only", asBoolean(getWidgetValue(node, "reference_text_only", false)));
            delete promptNode.inputs.prompt_optimizer_settings;
            setWidgetInput("prompt_optimizer_enabled", asBoolean(getWidgetValue(node, "prompt_optimizer_enabled", false)));
            setWidgetInput("prompt_optimizer_provider", providerId);
            setWidgetInput("prompt_optimizer_scene_guide", canonicalPromptGuide(getWidgetValue(node, "prompt_optimizer_scene_guide", "none")));
            const currentPromptText = String(getWidgetValue(node, "prompt", ""));
            promptNode.inputs.prompt_optimizer_applied = Boolean(
                node.__h3OptimizerLastResult
                && currentPromptText === String(node.__h3OptimizerLastResult),
            );
            const secondSamplingOutput = (node.outputs || []).find((item) => String(item?.name || "") === "second_sampling_model");
            promptNode.inputs.second_sampling_output_connected = Array.isArray(secondSamplingOutput?.links)
                ? secondSamplingOutput.links.length > 0
                : secondSamplingOutput?.links != null;
            setWidgetInput("fps", Number(getWidgetValue(node, "fps", 24)));
            setWidgetInput("keyframe_role", canonicalOption("keyframe_role", getWidgetValue(node, "keyframe_role", KEYFRAME_FIRST)));
            setWidgetInput("ref_image_size", canonicalOption("ref_image_size", getWidgetValue(node, "ref_image_size", REF_IMAGE_DEFAULT)));
            setWidgetInput("reference_mention_mode", canonicalOption("reference_mention_mode", getWidgetValue(node, "reference_mention_mode", "index")));
            if (Array.isArray(promptNode.inputs.production_shot)) {
                // UI previews must not change the fallback settings of a later
                // queued shot which omits FPS/resolution/aspect metadata.
                for (const [name, value] of Object.entries(productionFallbackValues(node))) setWidgetInput(name, value);
            }
        }
        return promptData;
    };
}

function editorText(editor) {
    let result = "";
    const visit = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
            result += String(node.textContent || "").replaceAll("\u200B", "");
            return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        if (node.classList?.contains("h3-mention-chip")) {
            result += node.dataset.token || "";
            return;
        }
        if (node.tagName === "BR") {
            result += "\n";
            return;
        }
        const block = ["DIV", "P"].includes(node.tagName);
        if (block && result && !result.endsWith("\n")) result += "\n";
        for (const child of node.childNodes || []) visit(child);
    };
    for (const child of editor.childNodes || []) visit(child);
    return result;
}

function sourceLabel(node) {
    return String(node?.title || node?.comfyClass || node?.type || "Media");
}

function widgetFilename(value) {
    const candidate = typeof value === "object" ? (value?.filename || value?.name || "") : value;
    const text = String(candidate || "").trim();
    if (!text || /^data:|^blob:|^https?:/i.test(text)) return "";
    return text.split(/[\\/]/).pop() || text;
}

function sourceFilename(node, mediaType) {
    if (!node) return "";
    const preferred = {
        image: ["image", "filename", "file"],
        video: ["video", "file", "filename", "video_file", "videofile"],
        audio: ["audio", "file", "filename", "audio_file", "audiofile"],
    }[mediaType] || ["file", "filename"];
    const preferredSet = new Set(preferred);
    const widgets = Array.isArray(node.widgets) ? node.widgets : [];
    const ordered = [
        ...widgets.filter((widget) => preferredSet.has(String(widget?.name || "").toLowerCase())),
        ...widgets,
    ];
    for (const widget of ordered) {
        const name = String(widget?.name || "").toLowerCase();
        const filename = widgetFilename(widget?.value);
        if (!filename) continue;
        if (preferredSet.has(name) || /\.(png|jpe?g|webp|gif|bmp|mp4|webm|mov|mkv|avi|m4v|mp3|wav|flac|ogg|m4a)$/i.test(filename)) return filename;
    }
    return widgetFilename(node?.properties?.filename || node?.properties?.file || "");
}

function truncateMentionLabel(value, maxLength = 22) {
    const text = String(value || "");
    if (text.length <= maxLength) return text;
    return `${text.slice(0, Math.max(4, maxLength - 1))}\u2026`;
}

function mentionOptions(node) {
    if (!isReferenceMode(node)) return [];
    if (refmodsInputIsConnected(node)) void refreshRefmodCatalog();
    const orderedLinks = referenceMediaRecords(node);
    const counts = { image: 0, video: 0, audio: 0 };
    const mode = referenceMentionMode(node);
    const mods = refmodReferences(node).map(ref => {
        const ordinal = ++counts[ref.type];
        const label = mode === "index" ? `${LABELS[ref.type] || ref.type}${ordinal}` : truncateMentionLabel(ref.fullLabel);
        return { ...ref, ordinal, label, tag: promptMentionTag(ref.type, ordinal),
            token: `@${mode === "index" ? label : ref.fullLabel}`, referenceMode: mode };
    });
    return [...mods, ...orderedLinks.map((link) => {
        const type = String(link.media_type || "image");
        counts[type] = (counts[type] || 0) + 1;
        const ordinal = counts[type];
        const tag = type === "image" ? `<Picture ${ordinal}>` : type === "video" ? `<Video ${ordinal}>` : `<Audio ${ordinal}>`;
        const fullLabel = link.label || embeddedMediaFilename(link) || tag;
        const label = mode === "index" ? `${LABELS[type] || type}${ordinal}` : truncateMentionLabel(fullLabel);
        const viewUrl = link.filename ? embeddedMediaViewUrl(link) : String(link.preview_url || "");
        return {
            type,
            tag,
            token: `@${mode === "index" ? label : fullLabel}`,
            label,
            fullLabel,
            ordinal,
            referenceMode: mode,
            source: TEXT.embeddedMedia,
            sourceId: Number(link.source_id),
            sourceSlot: Number(link.source_slot) || 0,
            previewUrl: !viewUrl ? "" : type === "image" ? viewUrl
                : type === "video" ? (getVideoFrameThumbnail(viewUrl) || viewUrl) : "",
        };
    })];
}

function findMentionOption(options, reference, mode) {
    if (reference?.refmodKey) return options.find(item => item.refmodKey === reference.refmodKey) || null;
    const type = String(reference?.mediaType || reference?.type || "image").toLowerCase();
    const ordinal = Number(reference?.ordinal);
    const rawSourceId = reference?.sourceId;
    const sourceId = rawSourceId == null || rawSourceId === "" ? Number.NaN : Number(rawSourceId);
    const sourceSlot = Number(reference?.sourceSlot) || 0;
    const findByOrdinal = () => Number.isFinite(ordinal) && ordinal > 0
        ? options.find((item) => item.type === type && Number(item.ordinal) === ordinal
            && (!Number.isFinite(sourceId) || !item.refmodKey))
        : null;
    if (mode === "index") return findByOrdinal() || (Number.isFinite(sourceId)
        ? options.find(item => !item.refmodKey && Number(item.sourceId) === sourceId
            && Number(item.sourceSlot) === sourceSlot && item.type === type) || null : null);
    if (Number.isFinite(sourceId)) {
        return options.find((item) => Number(item.sourceId) === sourceId
            && Number(item.sourceSlot) === sourceSlot
            && item.type === type) || null;
    }
    // Official tags pasted before their media exists only carry a type and an
    // ordinal. In filename mode, use that ordinal once to claim the future
    // source; after resolution updateMentionChip stores sourceId/sourceSlot and
    // the reference becomes source-bound like any other filename-mode chip.
    return findByOrdinal();
}

function isLikelyVideoUrl(url) {
    const value = String(url || "").toLowerCase();
    return /\.(mp4|webm|mov|mkv|avi|m4v)(?:[?#].*)?$/.test(value)
        || /[?&]filename=[^&]*\.(mp4|webm|mov|mkv|avi|m4v)(?:[&#]|$)/.test(value);
}

function mediaViewUrlFromWidgets(node, preferredNames) {
    const widgets = Array.isArray(node?.widgets) ? node.widgets : [];
    const preferred = new Set(preferredNames);
    const candidates = [
        ...widgets.filter((widget) => preferred.has(String(widget?.name || "").toLowerCase())),
        ...widgets,
    ];
    for (const widget of candidates) {
        const value = widget?.value;
        if (!value) continue;
        const filename = typeof value === "object" ? value?.filename : value;
        if (!filename) continue;
        const name = String(widget?.name || "").toLowerCase();
        if (!preferred.has(name) && !/\.(mp4|webm|mov|mkv|avi|m4v)$/i.test(String(filename))) continue;
        const params = new URLSearchParams({
            filename: String(filename),
            type: typeof value === "object" ? String(value.type || "input") : "input",
        });
        if (typeof value === "object" && value.subfolder) params.set("subfolder", String(value.subfolder));
        return `/view?${params.toString()}`;
    }
    return "";
}

function getNodeVideoSrc(node) {
    for (const widget of node?.widgets || []) {
        const element = widget?.element;
        const video = element?.matches?.("video") ? element : element?.querySelector?.("video");
        if (video?.currentSrc || video?.src) return video.currentSrc || video.src;
    }
    return mediaViewUrlFromWidgets(node, ["video", "file", "filename", "video_file", "videofile"]);
}

function refreshMentionPreviews() {
    for (const node of app.graph?._nodes || []) {
        if (!isTarget(node)) continue;
        normalizeLinks(node);
        if (!isReferenceMode(node)) {
            closeMentionMenu(node);
            continue;
        }
        const options = mentionOptions(node);
        if (isLiteNode(node)) renderLiteBar(node, options);
        if (durationAlignment(getWidgetValue(node, "audio_duration_auto", "off")) === "auto" && syncAudioDurationAuto(node)) {
            node.setDirtyCanvas?.(true, true);
        }
        const currentMode = referenceMentionMode(node);
        for (const chip of node.__h3Editor?.querySelectorAll?.(".h3-mention-chip") || []) {
            const sourceId = chip.dataset.sourceId ? Number(chip.dataset.sourceId) : null;
            const ordinal = Number(chip.dataset.ordinal) || null;
            const option = findMentionOption(options, {
                mediaType: chip.dataset.mediaType || "image",
                ordinal,
                sourceId,
                sourceSlot: Number(chip.dataset.sourceSlot) || 0,
                refmodKey: chip.dataset.refmodKey || "",
            }, currentMode);
            updateMentionChip(chip, option || {
                type: chip.dataset.mediaType || "image",
                token: chip.dataset.token || "",
                label: chip.dataset.label || chip.dataset.fullLabel || "",
                fullLabel: chip.dataset.fullLabel || chip.dataset.label || "",
                referenceMode: currentMode,
                ordinal,
                sourceId,
                sourceSlot: Number(chip.dataset.sourceSlot) || 0,
                refmodKey: chip.dataset.refmodKey || "",
                previewUrl: "",
                unresolved: true,
                pending: sourceId == null && ordinal != null,
            });
        }
        if (node.__h3Editor) syncPromptFromEditor(node, false);
        const menu = node.__h3MentionMenu;
        if (menu) {
            const query = String(menu.mention?.query || "").toLowerCase();
            menu.options = options.filter((option) => !query || `${option.label} ${option.fullLabel || ""} ${option.source}`.toLowerCase().includes(query));
            menu.activeIndex = Math.min(menu.activeIndex, Math.max(0, menu.options.length - 1));
            renderMentionMenu(node);
        }
        node.setDirtyCanvas?.(true, true);
    }
    app.graph?.setDirtyCanvas?.(true, true);
}

function updateMentionChip(chip, option) {
    if (!chip || !option) return;
    const nextToken = option.token || option.tag || chip.dataset.token || "";
    const nextTag = option.tag || chip.dataset.tag || nextToken;
    const nextLabel = option.label || chip.dataset.label || nextToken;
    const nextFullLabel = option.fullLabel || nextLabel;
    const nextPreviewUrl = option.previewUrl || "";
    chip.classList.toggle("is-pending", Boolean(option.pending));
    chip.classList.toggle("is-unresolved", Boolean(option.unresolved) && !option.pending);
    chip.dataset.token = nextToken;
    chip.dataset.tag = nextTag;
    chip.dataset.label = nextLabel;
    chip.dataset.fullLabel = nextFullLabel;
    chip.dataset.mediaType = option.type || chip.dataset.mediaType || "image";
    chip.dataset.referenceMode = option.referenceMode || chip.dataset.referenceMode || "index";
    chip.dataset.ordinal = Number(option.ordinal) || chip.dataset.ordinal || "";
    chip.dataset.pendingReference = option.pending ? "true" : "";
    if (option.sourceId != null) chip.dataset.sourceId = String(option.sourceId);
    if (option.sourceSlot != null) chip.dataset.sourceSlot = String(Number(option.sourceSlot) || 0);
    chip.dataset.refmodKey = option.refmodKey || "";
    chip.dataset.previewUrl = nextPreviewUrl;
    chip.title = option.pending
        ? (ZH_BROWSER ? "\u7b49\u5f85\u8fde\u63a5\u5bf9\u5e94\u5e8f\u53f7\u7684\u5a92\u4f53\u7d20\u6750" : "Waiting for media with the matching index")
        : option.unresolved
            ? (ZH_BROWSER ? "\u5df2\u65ad\u5f00\uff1a\u8bf7\u91cd\u65b0\u8fde\u63a5\u6216\u5220\u9664\u8be5\u5f15\u7528" : "Disconnected: reconnect or remove this reference")
        : nextFullLabel;
    const label = chip.querySelector?.(".h3-mention-chip-label");
    if (label) label.textContent = `@${nextLabel}`;
    const thumb = chip.querySelector?.(".h3-mention-chip-thumb");
    if (thumb && (thumb.dataset?.previewUrl !== nextPreviewUrl || thumb.dataset?.mediaType !== (option.type || "image"))) {
        const replacement = makeMentionThumb(option);
        replacement.dataset.previewUrl = nextPreviewUrl;
        thumb.replaceWith(replacement);
    } else if (!thumb) {
        const replacement = makeMentionThumb(option);
        replacement.dataset.previewUrl = nextPreviewUrl;
        chip.prepend(replacement);
    }
}

function requestMentionPreviewRefresh() {
    if (mentionPreviewRefreshTimer) return;
    mentionPreviewRefreshTimer = setTimeout(() => {
        mentionPreviewRefreshTimer = null;
        refreshMentionPreviews();
    }, 0);
}

function watchMediaSourceNode(node) {
    if (!node) return;
    node.__feihouStandardH3MediaSourceWatchInstalled = true;
    for (const widget of node.widgets || []) {
        if (!widget || widget.__feihouStandardH3MediaSourceWatchInstalled) continue;
        widget.__feihouStandardH3MediaSourceWatchInstalled = true;
        const originalCallback = widget.callback;
        widget.callback = function onMediaSourceWidgetChange(value) {
            const result = originalCallback?.apply(this, arguments);
            requestMentionPreviewRefresh();
            return result;
        };
        const element = widget.inputEl || widget.element;
        element?.addEventListener?.("change", requestMentionPreviewRefresh, true);
        element?.addEventListener?.("input", requestMentionPreviewRefresh, true);
    }
}

function installMediaSourceNode(nodeType, nodeData) {
    const name = String(nodeData?.name || "").toLowerCase();
    if (!name.includes("loadimage") && !name.includes("loadvideo") && !name.includes("loadaudio")) return;
    if (nodeType.prototype.__feihouStandardH3MediaSourceInstalled) return;
    nodeType.prototype.__feihouStandardH3MediaSourceInstalled = true;
    const originalCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function onNodeCreatedH3MediaSource() {
        const result = originalCreated?.apply(this, arguments);
        watchMediaSourceNode(this);
        return result;
    };
    const originalConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function onConfigureH3MediaSource(info) {
        const result = originalConfigure?.apply(this, arguments);
        watchMediaSourceNode(this);
        requestMentionPreviewRefresh();
        return result;
    };
}

function getVideoFrameThumbnail(videoUrl) {
    if (!videoUrl) return "";
    const cached = videoThumbnailCache.get(videoUrl);
    if (cached?.dataUrl) return cached.dataUrl;
    if (cached?.loading) return "";
    if (cached?.failed) {
        if (Date.now() - Number(cached.failedAt || 0) < 1800) return "";
        videoThumbnailCache.delete(videoUrl);
    }
    if (!isLikelyVideoUrl(videoUrl) && !/^blob:|^data:video\//i.test(videoUrl)) return "";

    const entry = { loading: true, dataUrl: "" };
    videoThumbnailCache.set(videoUrl, entry);
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    let finished = false;
    let sampleTimes = [];
    let sampleIndex = 0;
    let bestFrame = null;

    const cleanup = () => {
        video.removeAttribute("src");
        video.load?.();
    };
    const succeed = (dataUrl) => {
        if (finished || !dataUrl) return;
        finished = true;
        entry.loading = false;
        entry.dataUrl = dataUrl;
        cleanup();
        requestMentionPreviewRefresh();
    };
    const fail = () => {
        if (finished) return;
        finished = true;
        entry.loading = false;
        entry.failed = true;
        entry.failedAt = Date.now();
        cleanup();
    };
    const measureFrame = (context, width, height) => {
        try {
            const data = context.getImageData(0, 0, width, height).data;
            let total = 0;
            let bright = 0;
            let count = 0;
            const stride = 4 * Math.max(1, Math.floor((width * height) / 1600));
            for (let index = 0; index < data.length; index += stride) {
                const luminance = (data[index] * 0.2126) + (data[index + 1] * 0.7152) + (data[index + 2] * 0.0722);
                total += luminance;
                if (luminance > 24) bright += 1;
                count += 1;
            }
            const average = count ? total / count : 0;
            const brightRatio = count ? bright / count : 0;
            return { score: average + brightRatio * 90, usable: average > 18 || brightRatio > 0.035 };
        } catch {
            return { score: 255, usable: true };
        }
    };
    const capture = () => {
        if (finished || !video.videoWidth || !video.videoHeight) return;
        try {
            const canvas = document.createElement("canvas");
            const scale = Math.min(1, 96 / Math.max(video.videoWidth, video.videoHeight));
            canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
            canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
            const context = canvas.getContext("2d");
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            const quality = measureFrame(context, canvas.width, canvas.height);
            const dataUrl = canvas.toDataURL("image/jpeg", 0.8);
            if (!bestFrame || quality.score > bestFrame.score) bestFrame = { dataUrl, score: quality.score };
            if (quality.usable) succeed(dataUrl);
            else seekNextSample();
        } catch {
            fail();
        }
    };
    const captureDecodedFrame = () => {
        if (finished) return;
        if (typeof video.requestVideoFrameCallback === "function") video.requestVideoFrameCallback(capture);
        else setTimeout(capture, 80);
    };
    const seekNextSample = () => {
        if (finished) return;
        if (sampleIndex >= sampleTimes.length) {
            if (bestFrame?.dataUrl && bestFrame.score > 18) succeed(bestFrame.dataUrl);
            else fail();
            return;
        }
        const nextTime = sampleTimes[sampleIndex++];
        try {
            if (Math.abs(Number(video.currentTime || 0) - nextTime) < 0.015) captureDecodedFrame();
            else video.currentTime = nextTime;
        } catch {
            captureDecodedFrame();
        }
    };

    setTimeout(fail, 4500);
    video.addEventListener("loadedmetadata", () => {
        const duration = Number(video.duration);
        if (!Number.isFinite(duration) || duration <= 0) sampleTimes = [0];
        else {
            const end = Math.max(0, duration - 0.06);
            sampleTimes = Array.from(new Set([
                duration * 0.12,
                0.5,
                duration * 0.3,
                duration * 0.55,
                duration * 0.8,
            ].map((time) => Number(Math.min(end, Math.max(0, time)).toFixed(3)))));
        }
        seekNextSample();
    }, { once: true });
    video.addEventListener("seeked", captureDecodedFrame);
    video.addEventListener("error", fail, { once: true });
    video.src = videoUrl;
    video.load?.();
    return "";
}

// A media can reach the bridge through a chain (LoadImage -> RMBG -> bridge),
// so walk a few links upstream until a node that can show a preview is found.
function upstreamPreviewUrl(node, mediaType, depth = 4, seen = null) {
    if (!node || depth <= 0) return "";
    const direct = sourcePreviewUrl(node, mediaType);
    if (direct) return direct;
    const visited = seen || new Set([node.id]);
    for (const input of node.inputs || []) {
        if (input?.link == null) continue;
        const link = getNativeGraphLink(node.graph || app.graph, input.link);
        const originId = link?.origin_id ?? link?.originId;
        if (originId == null || visited.has(originId)) continue;
        const origin = (node.graph || app.graph)?.getNodeById?.(originId);
        if (!origin) continue;
        visited.add(originId);
        const found = upstreamPreviewUrl(origin, mediaType, depth - 1, visited);
        if (found) return found;
    }
    return "";
}

function sourcePreviewUrl(node, mediaType) {
    if (!node) return "";
    if (mediaType === "audio") return "";
    if (mediaType === "image") {
        const currentImageUrl = mediaViewUrlFromWidgets(node, ["image", "file", "filename"]);
        if (currentImageUrl) return currentImageUrl;
    }
    const image = (node.imgs || []).find((item) => item?.src && !isLikelyVideoUrl(item.src));
    if (image?.src) return image.src;
    for (const widget of node.widgets || []) {
        const element = widget?.element;
        const img = element?.matches?.("img") ? element : element?.querySelector?.("img");
        if (img?.src) return img.src;
        const video = element?.matches?.("video") ? element : element?.querySelector?.("video");
        if (mediaType === "video" && video?.poster) return video.poster;
    }
    if (mediaType === "video") return getVideoFrameThumbnail(getNodeVideoSrc(node));
    const value = getWidget(node, "image")?.value;
    const filename = typeof value === "object" ? value?.filename : value;
    if (!filename) return "";
    const params = new URLSearchParams({ filename: String(filename), type: typeof value === "object" ? String(value.type || "input") : "input" });
    if (typeof value === "object" && value.subfolder) params.set("subfolder", String(value.subfolder));
    return `/view?${params.toString()}`;
}

function makeAudioIcon(className) {
    const image = document.createElement("img");
    image.className = className;
    image.alt = "";
    image.draggable = false;
    image.setAttribute("aria-hidden", "true");
    image.src = AUDIO_ICON_SVG;
    image.style.background = "transparent";
    return image;
}

function makeMentionThumb(option, menu = false) {
    const className = menu ? "h3-mention-menu-thumb" : "h3-mention-chip-thumb";
    if (option.type === "audio") {
        const audio = makeAudioIcon(className);
        audio.dataset.previewUrl = "";
        audio.dataset.mediaType = "audio";
        return audio;
    }
    if (option.previewUrl) {
        const image = document.createElement("img");
        image.className = className;
        image.alt = "";
        image.draggable = false;
        image.src = option.previewUrl;
        image.dataset.previewUrl = option.previewUrl;
        image.dataset.mediaType = option.type || "image";
        image.addEventListener("error", () => image.replaceWith(makeMentionThumb({ ...option, previewUrl: "" }, menu)), { once: true });
        return image;
    }
    const icon = document.createElement("span");
    icon.className = `${className} is-${option.type || "image"}`;
    icon.setAttribute("aria-hidden", "true");
    icon.dataset.previewUrl = "";
    icon.dataset.mediaType = option.type || "image";
    return icon;
}

function makeMentionChip(option) {
    const chip = document.createElement("span");
    chip.className = `h3-mention-chip${option.pending ? " is-pending" : option.unresolved ? " is-unresolved" : ""}`;
    chip.contentEditable = "false";
    chip.dataset.token = option.token || option.tag || "";
    chip.dataset.tag = option.tag || option.token || "";
    chip.dataset.label = option.label || "";
    chip.dataset.fullLabel = option.fullLabel || option.label || "";
    chip.dataset.mediaType = option.type || "image";
    chip.dataset.referenceMode = option.referenceMode || "index";
    chip.dataset.ordinal = Number(option.ordinal) || "";
    chip.dataset.sourceId = option.sourceId != null ? String(option.sourceId) : "";
    chip.dataset.sourceSlot = String(option.sourceSlot || 0);
    chip.dataset.refmodKey = option.refmodKey || "";
    chip.dataset.previewUrl = option.previewUrl || "";
    chip.dataset.pendingReference = option.pending ? "true" : "";
    chip.title = option.pending
        ? (ZH_BROWSER ? "\u7b49\u5f85\u8fde\u63a5\u5bf9\u5e94\u5e8f\u53f7\u7684\u5a92\u4f53\u7d20\u6750" : "Waiting for media with the matching index")
        : option.unresolved
            ? (ZH_BROWSER ? "\u5df2\u65ad\u5f00\uff1a\u8bf7\u91cd\u65b0\u8fde\u63a5\u6216\u5220\u9664\u8be5\u5f15\u7528" : "Disconnected: reconnect or remove this reference")
        : (option.fullLabel || option.label || "");
    const label = document.createElement("span");
    label.className = "h3-mention-chip-label";
    label.textContent = `@${option.label || ""}`;
    chip.append(makeMentionThumb(option), label);
    chip.addEventListener("pointerdown", (event) => {
        if (event.target?.closest?.(".h3-mention-chip-label")) return;
        event.preventDefault();
        event.stopPropagation();
        const selection = window.getSelection?.();
        if (!selection) return;
        const range = document.createRange();
        const before = event.clientX < chip.getBoundingClientRect().left + chip.getBoundingClientRect().width / 2;
        before ? range.setStartBefore(chip) : range.setStartAfter(chip);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
    });
    return chip;
}

function isDialogueBlock(node) {
    return node?.nodeType === Node.ELEMENT_NODE && node.classList?.contains(DIALOGUE_CLASS);
}

function dialogueBlockText(block) {
    return editorText(block);
}

function makeDialogueBlock(value = "") {
    const block = document.createElement("span");
    block.className = DIALOGUE_CLASS;
    block.spellcheck = false;
    block.dataset.dialogue = "true";
    appendTextWithBreaks(block, value);
    if (!String(value || "")) block.append(makeCaretSentinel());
    return block;
}

function ensureDialogueInnerCaret(block) {
    if (!block || dialogueBlockText(block)) return;
    if (![...(block.childNodes || [])].some((node) => isCaretSentinelText(node))) {
        block.append(makeCaretSentinel());
    }
}

function appendDialogueBlock(container, value = "") {
    container.append(makeCaretSentinel(), makeDialogueBlock(value), makeCaretSentinel());
}

function appendPromptTextWithDialogueBlocks(container, value) {
    const source = String(value || "");
    const pattern = /<d>([\s\S]*?)<\/d>/gi;
    let cursor = 0;
    let match;
    while ((match = pattern.exec(source))) {
        appendTextWithBreaks(container, source.slice(cursor, match.index));
        appendDialogueBlock(container, match[1]);
        cursor = match.index + match[0].length;
    }
    appendTextWithBreaks(container, source.slice(cursor));
}

function promptViewMode(node) {
    return String(node?.properties?.[PROMPT_VIEW_PROP] || PROMPT_VIEW_STRUCTURED) === PROMPT_VIEW_RAW
        ? PROMPT_VIEW_RAW
        : PROMPT_VIEW_STRUCTURED;
}

function isRawPromptMode(node) {
    return promptViewMode(node) === PROMPT_VIEW_RAW;
}

function setPromptViewMode(node, mode) {
    if (!node) return;
    node.properties ||= {};
    node.properties[PROMPT_VIEW_PROP] = mode === PROMPT_VIEW_RAW ? PROMPT_VIEW_RAW : PROMPT_VIEW_STRUCTURED;
}

function promptMentionTag(type, ordinal) {
    const mediaType = String(type || "image").toLowerCase();
    const index = Number(ordinal);
    if (!Number.isFinite(index) || index <= 0) return "";
    if (mediaType === "image") return "<Picture " + index + ">";
    if (mediaType === "video") return "<Video " + index + ">";
    if (mediaType === "audio") return "<Audio " + index + ">";
    return "";
}

function promptTextFromPart(part) {
    if (part?.type === "dialogue") return "<d>" + String(part.text || "") + "</d>";
    if (part?.type !== "mention") return String(part?.text || "");
    return String(part.tag || part.token || promptMentionTag(part.mediaType, part.ordinal) || "");
}

function promptDocTextFromParts(parts) {
    return (Array.isArray(parts) ? parts : []).map((part) => promptTextFromPart(part)).join("");
}

function promptPartsFromText(node, value) {
    const text = String(value || "");
    const parts = [];
    const pushText = (chunk) => {
        const next = String(chunk || "");
        if (!next) return;
        if (parts.at(-1)?.type === "text") parts[parts.length - 1].text += next;
        else parts.push({ type: "text", text: next });
    };
    let plainStart = 0;
    let cursor = 0;
    const candidates = pastedMentionCandidates(node);
    while (cursor < text.length) {
        const dialogueMatch = text.slice(cursor).match(/^<d>([\s\S]*?)<\/d>/i);
        const match = dialogueMatch ? {
            raw: dialogueMatch[0],
            kind: "dialogue",
            text: dialogueMatch[1] || "",
        } : pastedOfficialMediaTagMatch(node, text, cursor)
            || candidates.find((candidate) => text.slice(cursor, cursor + candidate.raw.length).toLocaleLowerCase() === candidate.raw.toLocaleLowerCase());
        if (!match) {
            cursor += 1;
            continue;
        }
        if (plainStart < cursor) pushText(text.slice(plainStart, cursor));
        if (match.kind === "dialogue") {
            parts.push({ type: "dialogue", text: match.text });
            cursor += match.raw.length;
            plainStart = cursor;
            continue;
        }
        const option = match.option || {};
        parts.push({
            type: "mention",
            token: match.raw || option.token || "",
            tag: option.tag || match.raw || option.token || "",
            label: option.label || "",
            fullLabel: option.fullLabel || option.label || "",
            mediaType: option.type || "image",
            referenceMode: option.referenceMode || referenceMentionMode(node),
            ordinal: Number(option.ordinal) || null,
            sourceId: option.sourceId != null ? Number(option.sourceId) : null,
            sourceSlot: Number(option.sourceSlot) || 0,
            refmodKey: option.refmodKey || "",
            previewUrl: option.previewUrl || "",
            unresolved: Boolean(option.unresolved),
            pending: Boolean(option.pending),
        });
        cursor += match.raw.length;
        plainStart = cursor;
    }
    if (plainStart < text.length) pushText(text.slice(plainStart));
    return parts;
}

function serializeRawPromptDoc(node, editor) {
    let text = "";
    const parts = [];
    const pushText = (value) => {
        const next = String(value || "").replaceAll(CARET_SENTINEL, "");
        if (!next) return;
        text += next;
    };
    const visit = (item) => {
        if (item.nodeType === Node.TEXT_NODE) {
            pushText(item.textContent);
            return;
        }
        if (item.nodeType !== Node.ELEMENT_NODE) return;
        if (isDialogueBlock(item)) {
            const dialogue = dialogueBlockText(item);
            text += `<d>${dialogue}</d>`;
            return;
        }
        if (isMentionChip(item)) {
            text += String(item.dataset.tag || item.dataset.token || "");
            return;
        }
        if (item.tagName === "BR") {
            text += "\n";
            return;
        }
        for (const child of item.childNodes || []) visit(child);
    };
    for (const child of editor.childNodes || []) visit(child);
    return {
        version: 1,
        text,
        parts: promptPartsFromText(node, text),
    };
}

function appendRawPromptText(container, value) {
    appendTextWithBreaks(container, String(value || ""));
}

function serializeEditorDoc(editor) {
    const node = editorPromptNode(editor);
    if (isRawPromptMode(node)) {
        const current = node?.properties?.[PROMPT_DOC_PROP];
        if (!node?.__h3RawPromptNeedsSync && current) return clonePromptDoc(current);
        return serializeRawPromptDoc(node, editor);
    }
    const parts = [];
    const pushText = (text) => {
        const value = String(text || "").replaceAll("\u200B", "");
        if (!value) return;
        if (parts.at(-1)?.type === "text") parts[parts.length - 1].text += value;
        else parts.push({ type: "text", text: value });
    };
    const visit = (item) => {
        if (item.nodeType === Node.TEXT_NODE) {
            pushText(item.textContent);
            return;
        }
        if (item.nodeType !== Node.ELEMENT_NODE) return;
        if (isDialogueBlock(item)) {
            const text = dialogueBlockText(item);
            parts.push({ type: "dialogue", text });
            return;
        }
        if (item.classList?.contains("h3-mention-chip")) {
            parts.push({
                type: "mention",
                token: item.dataset.token || "",
                tag: item.dataset.tag || item.dataset.token || "",
                label: item.dataset.label || "",
                fullLabel: item.dataset.fullLabel || item.dataset.label || "",
                mediaType: item.dataset.mediaType || "image",
                referenceMode: item.dataset.referenceMode || "index",
                ordinal: Number(item.dataset.ordinal) || null,
                sourceId: item.dataset.sourceId ? Number(item.dataset.sourceId) : null,
                sourceSlot: Number(item.dataset.sourceSlot) || 0,
                refmodKey: item.dataset.refmodKey || "",
                previewUrl: item.dataset.previewUrl || "",
            });
            return;
        }
        if (item.tagName === "BR") {
            pushText("\n");
            return;
        }
        const block = ["DIV", "P"].includes(item.tagName);
        if (block && parts.length && !(parts.at(-1)?.type === "text" && parts.at(-1).text.endsWith("\n"))) pushText("\n");
        for (const child of item.childNodes || []) visit(child);
    };
    for (const child of editor.childNodes || []) visit(child);
    return {
        version: 1,
        text: promptDocTextFromParts(parts),
        parts,
    };
}

function appendTextWithBreaks(container, value) {
    String(value || "").split("\n").forEach((part, index) => {
        if (index) container.append(document.createElement("br"));
        if (part) container.append(document.createTextNode(part));
    });
}

function renderEditorFromNode(node, force = false) {
    const editor = node?.__h3Editor;
    const widget = getWidget(node, "prompt");
    if (!editor || !widget || (document.activeElement === editor && !force)) return;
    const doc = node.properties?.[PROMPT_DOC_PROP];
    editor.textContent = "";
    const raw = isRawPromptMode(node);
    editor.classList.toggle("is-raw", raw);
    node.__h3EditorWrap?.classList?.toggle("is-raw", raw);
    if (raw) {
        closeMentionMenu(node);
        appendRawPromptText(editor, Array.isArray(doc?.parts) ? promptDocTextFromParts(doc.parts) : String(doc?.text ?? widget.value ?? ""));
        return;
    }
    if (!Array.isArray(doc?.parts)) {
        appendPromptTextWithDialogueBlocks(editor, String(widget.value || ""));
        return;
    }
    const live = mentionOptions(node);
    for (const part of doc.parts) {
        if (part?.type === "dialogue") {
            appendDialogueBlock(editor, String(part.text || ""));
            continue;
        }
        if (part?.type !== "mention") {
            appendTextWithBreaks(editor, part?.text || "");
            continue;
        }
        const currentMode = referenceMentionMode(node);
        const partSourceId = part.sourceId != null && Number.isFinite(Number(part.sourceId)) ? Number(part.sourceId) : null;
        const partOrdinal = Number(part.ordinal) || null;
        const option = findMentionOption(live, {
            mediaType: part.mediaType || "image",
            ordinal: partOrdinal,
            sourceId: partSourceId,
            sourceSlot: Number(part.sourceSlot) || 0,
            refmodKey: part.refmodKey || "",
        }, currentMode);
        editor.append(makeMentionChip({
            type: part.mediaType || option?.type || "image",
            token: option?.token || part.token || option?.tag || "",
            tag: option?.tag || part.tag || part.token || "",
            label: option?.label || part.label || part.token || "",
            fullLabel: option?.fullLabel || part.fullLabel || part.label || part.token || "",
            referenceMode: currentMode,
            ordinal: option?.ordinal ?? part.ordinal,
            sourceId: option?.sourceId ?? part.sourceId,
            sourceSlot: option?.sourceSlot ?? part.sourceSlot ?? 0,
            refmodKey: option?.refmodKey || part.refmodKey || "",
            previewUrl: option?.previewUrl || "",
            unresolved: !option,
            pending: !option && partSourceId == null && partOrdinal != null,
        }));
    }
}

function syncPromptFromEditor(node, markDirty = true) {
    const editor = node?.__h3Editor;
    const widget = getWidget(node, "prompt");
    if (!editor || !widget || node.__h3EditorSyncing) return;
    node.__h3EditorSyncing = true;
    try {
        const doc = serializeEditorDoc(editor);
        widget.value = doc.text;
        if (widget._state) widget._state.value = doc.text;
        node.properties ||= {};
        node.properties[PROMPT_DOC_PROP] = doc;
        if (isRawPromptMode(node)) node.__h3RawPromptNeedsSync = false;
        if (markDirty) {
            node.setDirtyCanvas?.(true, true);
            app.graph?.setDirtyCanvas?.(true, true);
            app.graph?.change?.();
        }
    } finally {
        node.__h3EditorSyncing = false;
    }
}

function clonePromptDoc(doc) {
    const source = doc && typeof doc === "object" ? doc : {};
    return {
        version: 1,
        text: String(source.text || ""),
        parts: Array.isArray(source.parts) ? source.parts.map((part) => ({ ...part })) : [],
    };
}

function promptDocKey(doc) {
    return JSON.stringify(clonePromptDoc(doc));
}

function editorPromptNode(editor) {
    return editor?.__h3PromptNode || null;
}

function editorFromEvent(event) {
    const target = event?.target;
    if (target?.closest) {
        const editor = target.closest(".h3-prompt-editor");
        if (editor) return editor;
    }
    const active = typeof document !== "undefined" ? document.activeElement : null;
    return active?.closest?.(".h3-prompt-editor") || activePromptNode?.__h3Editor || null;
}

function isPromptUndoRedoEvent(event) {
    if (!(event?.ctrlKey || event?.metaKey)) return false;
    const key = String(event.key || "").toLowerCase();
    const code = String(event.code || "");
    return key === "z" || key === "y" || code === "KeyZ" || code === "KeyY";
}

function ensurePromptHistory(node) {
    const editor = node?.__h3Editor;
    if (!editor) return null;
    if (node.__h3PromptHistory) return node.__h3PromptHistory;
    const doc = clonePromptDoc(serializeEditorDoc(editor));
    node.__h3PromptHistory = {
        undo: [{ doc }],
        redo: [],
        lastKey: promptDocKey(doc),
        applying: false,
    };
    return node.__h3PromptHistory;
}

function resetPromptHistory(node) {
    node.__h3PromptHistory = null;
    ensurePromptHistory(node);
}

function pushPromptHistory(node) {
    const history = ensurePromptHistory(node);
    const editor = node?.__h3Editor;
    if (!history || !editor || history.applying) return;
    const doc = clonePromptDoc(serializeEditorDoc(editor));
    const key = promptDocKey(doc);
    if (key === history.lastKey) return;
    history.undo.push({ doc });
    if (history.undo.length > PROMPT_HISTORY_LIMIT) history.undo.shift();
    history.redo = [];
    history.lastKey = key;
}

function setEditorCaretAtEnd(editor) {
    if (!editor) return;
    const selection = window.getSelection?.();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
}

function applyPromptHistoryEntry(node, entry) {
    const history = node?.__h3PromptHistory;
    const editor = node?.__h3Editor;
    const widget = getWidget(node, "prompt");
    if (!history || !editor || !entry?.doc || !widget) return false;
    history.applying = true;
    try {
        const doc = clonePromptDoc(entry.doc);
        node.properties ||= {};
        node.properties[PROMPT_DOC_PROP] = doc;
        widget.value = doc.text;
        if (widget._state) widget._state.value = doc.text;
        renderEditorFromNode(node, true);
        syncPromptFromEditor(node, false);
        history.lastKey = promptDocKey(doc);
    } finally {
        history.applying = false;
    }
    closeMentionMenu(node);
    editor.focus();
    setEditorCaretAtEnd(editor);
    return true;
}

function handlePromptHistoryKeydown(node, event) {
    if (!isPromptUndoRedoEvent(event)) return false;
    event.preventDefault?.();
    event.stopPropagation?.();
    event.stopImmediatePropagation?.();
    const history = ensurePromptHistory(node);
    if (!history) return true;
    const key = String(event.key || "").toLowerCase();
    const isRedo = key === "y" || String(event.code || "") === "KeyY" || (key === "z" && event.shiftKey);
    if (isRedo) {
        const entry = history.redo.pop();
        if (!entry) return true;
        history.undo.push(entry);
        applyPromptHistoryEntry(node, entry);
        return true;
    }
    if (history.undo.length <= 1) return true;
    const current = history.undo.pop();
    if (current) history.redo.push(current);
    applyPromptHistoryEntry(node, history.undo[history.undo.length - 1]);
    return true;
}

function handlePromptUndoRedoCapture(event) {
    if (!isPromptUndoRedoEvent(event)) return;
    const node = editorPromptNode(editorFromEvent(event));
    if (node && !node.__h3PromptComposing) {
        pushPromptHistory(node);
        handlePromptHistoryKeydown(node, event);
    }
}

function handlePromptHistoryBeforeInputCapture(event) {
    if (event?.inputType !== "historyUndo" && event?.inputType !== "historyRedo") return;
    const node = editorPromptNode(editorFromEvent(event));
    if (!node || node.__h3PromptComposing) return;
    const isRedo = event.inputType === "historyRedo";
    pushPromptHistory(node);
    handlePromptHistoryKeydown(node, {
        ctrlKey: true,
        metaKey: false,
        shiftKey: isRedo,
        key: isRedo ? "y" : "z",
        code: isRedo ? "KeyY" : "KeyZ",
        preventDefault: () => event.preventDefault?.(),
        stopPropagation: () => event.stopPropagation?.(),
        stopImmediatePropagation: () => event.stopImmediatePropagation?.(),
    });
}

function ensurePromptUndoRedoShield() {
    if (globalThis.__H3_PROMPT_UNDO_SHIELD_INSTALLED || typeof window === "undefined") return;
    globalThis.__H3_PROMPT_UNDO_SHIELD_INSTALLED = true;
    globalThis.__H3_PROMPT_UNDO_VERSION = PROMPT_UNDO_VERSION;
    window.addEventListener("keydown", handlePromptUndoRedoCapture, true);
    window.addEventListener("pointerdown", (event) => {
        const editor = event?.target?.closest?.(".h3-prompt-editor");
        activePromptNode = editorPromptNode(editor);
    }, true);
    document.addEventListener("focusin", (event) => {
        const editor = event?.target?.closest?.(".h3-prompt-editor");
        activePromptNode = editorPromptNode(editor);
    }, true);
    document.addEventListener("beforeinput", handlePromptHistoryBeforeInputCapture, true);
}

function patchLiteGraphPromptProcessKey() {
    if (globalThis.__H3_PROMPT_PROCESS_KEY_PATCHED || !globalThis.LGraphCanvas?.prototype) return;
    const proto = globalThis.LGraphCanvas.prototype;
    const originalProcessKey = proto.processKey;
    if (typeof originalProcessKey !== "function") return;
    globalThis.__H3_PROMPT_PROCESS_KEY_PATCHED = true;
    proto.processKey = function processKeyH3PromptEditorShield(event) {
        const node = editorPromptNode(editorFromEvent(event));
        if (node && isPromptUndoRedoEvent(event)) {
            pushPromptHistory(node);
            handlePromptHistoryKeydown(node, event);
            return;
        }
        return originalProcessKey.apply(this, arguments);
    };
}

function preparePromptEditorForUndo(editor) {
    if (!editor) return;
    if (editor.__h3UndoPrepared && editor.dataset?.h3UndoVersion === PROMPT_UNDO_VERSION) return;
    editor.setAttribute("data-h3-undo-version", PROMPT_UNDO_VERSION);
    try {
        Object.defineProperty(editor, "type", {
            value: "textarea",
            configurable: true,
        });
    } catch {
        editor.type = "textarea";
    }
    editor.__h3UndoPrepared = true;
}

function getMentionRange(editor) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount || !selection.isCollapsed) return null;
    const caret = selection.getRangeAt(0);
    if (!editor.contains(caret.startContainer)) return null;
    if (caret.startContainer.parentElement?.closest?.(`.${DIALOGUE_CLASS}`)) return null;
    // Mention chips are contentEditable=false elements whose visible text also
    // contains an "@". Reading cloneContents().textContent therefore made a
    // normal character typed after an existing chip look like an active @ query.
    // Build a small editable-text stream instead, treating chips and line breaks
    // as hard boundaries.
    const units = [];
    const visit = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
            if (!node.parentElement?.closest?.(".h3-mention-chip")) units.push({ kind: "text", node });
            return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        if (isDialogueBlock(node)) {
            units.push({ kind: "dialogue", node });
            return;
        }
        if (node.classList?.contains("h3-mention-chip")) {
            units.push({ kind: "chip", node });
            return;
        }
        if (node.tagName === "BR") {
            units.push({ kind: "break", node });
            return;
        }
        for (const child of node.childNodes || []) visit(child);
    };
    visit(editor);

    if (caret.startContainer.nodeType !== Node.TEXT_NODE) return null;
    const currentIndex = units.findIndex((unit) => unit.kind === "text" && unit.node === caret.startContainer);
    if (currentIndex < 0) return null;

    const selected = [];
    for (let index = currentIndex; index >= 0; index -= 1) {
        const unit = units[index];
        if (unit.kind !== "text") break;
        const end = index === currentIndex ? caret.startOffset : (unit.node.textContent || "").length;
        selected.unshift({ unit, text: (unit.node.textContent || "").slice(0, end) });
    }
    const before = selected.map((entry) => entry.text).join("");
    const match = before.match(/@[^@\n]*$/);
    if (!match) return null;

    const targetStart = before.length - match[0].length;
    let offset = 0;
    const range = document.createRange();
    for (const entry of selected) {
        const next = offset + entry.text.length;
        if (targetStart <= next) {
            range.setStart(entry.unit.node, Math.max(0, targetStart - offset));
            break;
        }
        offset = next;
    }
    range.setEnd(caret.startContainer, caret.startOffset);
    // Vue node rendering keeps a zero-width caret sentinel beside editable
    // text. It must not become part of the search term after typing `@`, or an
    // otherwise populated media menu is filtered down to zero matches.
    return { range, query: match[0].slice(1).replaceAll(CARET_SENTINEL, "") };
}

function closeMentionMenu(node) {
    const menu = node?.__h3MentionMenu;
    menu?.element?.remove?.();
    if (node) node.__h3MentionMenu = null;
}

function dialogueBlockAtSelection(editor) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount) return null;
    const container = selection.getRangeAt(0).startContainer;
    const element = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
    const block = element?.closest?.(`.${DIALOGUE_CLASS}`);
    return block && editor.contains(block) ? block : null;
}

function dialogueBoundary(block, side) {
    if (!block?.parentNode) return null;
    const sibling = side === "before" ? block.previousSibling : block.nextSibling;
    if (isCaretSentinelText(sibling)) return sibling;
    const marker = makeCaretSentinel();
    block.parentNode.insertBefore(marker, side === "before" ? block : block.nextSibling);
    return marker;
}

function setCaretAtEndOfNode(node) {
    if (!node) return;
    const selection = window.getSelection?.();
    if (!selection) return;
    const range = document.createRange();
    let target = node;
    while (target?.lastChild) target = target.lastChild;
    if (target?.nodeType === Node.TEXT_NODE) {
        range.setStart(target, target.textContent.length);
    } else if (target?.parentNode && target !== node) {
        range.setStartAfter(target);
    } else {
        range.setStart(node, node.childNodes.length);
    }
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
}

function exitDialogueBlock(node, editor, block) {
    const marker = dialogueBoundary(block, "after");
    if (!marker) return false;
    const text = String(marker.textContent || "");
    const index = text.indexOf(CARET_SENTINEL);
    editor.focus({ preventScroll: true });
    setCaretAtNode(marker, index >= 0 ? index + CARET_SENTINEL.length : text.length);
    closeMentionMenu(node);
    return true;
}

function insertDialogueBlockAtSelection(node, editor) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount || !editor) return false;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return false;
    if (dialogueBlockAtSelection(editor)) return false;
    range.deleteContents();
    const before = makeCaretSentinel();
    const block = makeDialogueBlock("");
    const after = makeCaretSentinel();
    const fragment = document.createDocumentFragment();
    fragment.append(before, block, after);
    range.insertNode(fragment);
    editor.focus({ preventScroll: true });
    setCaretAtEndOfNode(block);
    closeMentionMenu(node);
    return true;
}

function findDialogueAcrossWhitespace(start, root, direction) {
    let current = start;
    const skipped = [];
    while (current) {
        if (isDialogueBlock(current)) return { block: current, skipped };
        if (isIgnorableTextNode(current)) {
            skipped.push(current);
            current = adjacentLeaf(current, root, direction);
            continue;
        }
        return null;
    }
    return null;
}

function deleteLastDialogueContent(block) {
    const leaves = [];
    const visit = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
            leaves.push(node);
            return;
        }
        if (node.nodeType === Node.ELEMENT_NODE && node.tagName === "BR") {
            leaves.push(node);
            return;
        }
        for (const child of node.childNodes || []) visit(child);
    };
    for (const child of block.childNodes || []) visit(child);
    for (let index = leaves.length - 1; index >= 0; index -= 1) {
        const leaf = leaves[index];
        if (leaf.nodeType === Node.TEXT_NODE) {
            if (deleteLastVisibleChar(leaf)) {
                setCaretAtEndOfNode(block);
                return true;
            }
            if (!leaf.textContent) leaf.remove();
            continue;
        }
        if (leaf.nodeType === Node.ELEMENT_NODE && leaf.tagName === "BR") {
            const next = leaf.nextSibling;
            leaf.remove();
            if (isOnlyCaretSentinelText(next)) next.remove();
            setCaretAtEndOfNode(block);
            return true;
        }
    }
    ensureDialogueInnerCaret(block);
    setCaretAtEndOfNode(block);
    return false;
}

function removeDialogueBlock(block) {
    if (!block?.parentNode) return false;
    const parent = block.parentNode;
    const before = block.previousSibling;
    const after = block.nextSibling;
    let marker = isCaretSentinelText(before) ? before : null;
    if (!marker) {
        marker = makeCaretSentinel();
        parent.insertBefore(marker, block);
    }
    block.remove();
    if (after !== marker && isOnlyCaretSentinelText(after)) after.remove();
    setCaretAtNode(marker, marker.textContent.length);
    return true;
}

function backspaceDialogueBoundary(editor, node) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
    const activeBlock = dialogueBlockAtSelection(editor);
    if (activeBlock) {
        if (!dialogueBlockText(activeBlock)) {
            const removed = removeDialogueBlock(activeBlock);
            if (removed) closeMentionMenu(node);
            return removed;
        }
        return false;
    }
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return false;
    const scan = getDeletionScanStart(range, editor, "backward");
    if (!scan) return false;
    const found = findDialogueAcrossWhitespace(scan.start, editor, "backward");
    if (!found?.block) return false;
    for (const skipped of found.skipped) skipped.remove?.();
    const block = found.block;
    if (dialogueBlockText(block)) {
        if (!deleteLastDialogueContent(block)) return false;
        closeMentionMenu(node);
        return true;
    }
    const removed = removeDialogueBlock(block);
    if (removed) closeMentionMenu(node);
    return removed;
}

function positionMentionMenu(element, editor) {
    const selection = window.getSelection?.();
    const caret = selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
    const editorRect = editor.getBoundingClientRect();
    const rect = caret && (caret.width || caret.height) ? caret : editorRect;
    const width = Math.min(280, Math.max(198, element.offsetWidth || 198));
    const height = Math.min(360, element.offsetHeight || 120);
    let left = rect.left;
    let top = rect.bottom + 6;
    if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
    element.style.left = `${Math.max(8, Math.round(left))}px`;
    element.style.top = `${Math.max(8, Math.round(top))}px`;
}

function chooseMention(node, option) {
    const state = node?.__h3MentionMenu;
    const range = state?.mention?.range;
    const editor = node?.__h3Editor;
    if (!range || !editor) return;
    range.deleteContents();
    const before = document.createTextNode("\u200B");
    const chip = makeMentionChip(option);
    const after = document.createTextNode("\u200B");
    const fragment = document.createDocumentFragment();
    fragment.append(before, chip, after);
    range.insertNode(fragment);
    const selection = window.getSelection?.();
    if (selection) {
        const caret = document.createRange();
        caret.setStart(after, after.textContent.length);
        caret.collapse(true);
        selection.removeAllRanges();
        selection.addRange(caret);
    }
    closeMentionMenu(node);
    syncPromptFromEditor(node);
    pushPromptHistory(node);
    editor.focus();
}

function renderMentionMenu(node) {
    const state = node?.__h3MentionMenu;
    if (!state) return;
    const { element, options, activeIndex } = state;
    element.textContent = "";
    const title = document.createElement("div");
    title.className = "h3-mention-menu-title";
    title.textContent = TEXT.mentionTitle;
    element.append(title);
    if (!options.length) {
        const empty = document.createElement("div");
        empty.className = "h3-mention-menu-empty";
        empty.textContent = TEXT.mentionEmpty;
        element.append(empty);
        return;
    }
    options.forEach((option, index) => {
        const item = document.createElement("div");
        item.className = `h3-mention-menu-item${index === activeIndex ? " is-active" : ""}`;
        const main = document.createElement("div");
        main.className = "h3-mention-menu-main";
        main.textContent = option.label;
        main.title = option.fullLabel || option.label || "";
        const detail = document.createElement("div");
        detail.className = "h3-mention-menu-detail";
        detail.textContent = option.source;
        const text = document.createElement("div");
        text.append(main, detail);
        item.append(makeMentionThumb(option, true), text);
        item.addEventListener("pointermove", () => {
            if (!node.__h3MentionMenu || node.__h3MentionMenu.activeIndex === index) return;
            node.__h3MentionMenu.activeIndex = index;
            renderMentionMenu(node);
        });
        item.addEventListener("pointerdown", (event) => {
            event.preventDefault();
            event.stopPropagation();
            chooseMention(node, option);
        });
        element.append(item);
    });
}

function openMentionMenu(node, editor) {
    if (!isReferenceMode(node)) {
        closeMentionMenu(node);
        return false;
    }
    const mention = getMentionRange(editor);
    if (!mention) {
        closeMentionMenu(node);
        return false;
    }
    const query = mention.query.toLowerCase();
    const options = mentionOptions(node).filter((option) => !query || `${option.label} ${option.fullLabel || ""} ${option.source}`.toLowerCase().includes(query));
    const existing = node.__h3MentionMenu;
    if (existing) {
        existing.mention = mention;
        existing.options = options;
        existing.activeIndex = Math.min(existing.activeIndex, Math.max(0, options.length - 1));
        renderMentionMenu(node);
        positionMentionMenu(existing.element, editor);
        return true;
    }
    const element = document.createElement("div");
    element.className = "h3-mention-menu";
    element.dataset.feihouNodeId = String(node.id ?? "");
    element.dataset.optionCount = String(options.length);
    element.dataset.query = query;
    applyNativeEditorTheme(element);
    document.body.append(element);
    node.__h3MentionMenu = { element, mention, options, activeIndex: 0 };
    renderMentionMenu(node);
    positionMentionMenu(element, editor);
    return true;
}

function syncMentionMenuToCaret(node, editor) {
    if (!isReferenceMode(node) || !getMentionRange(editor)) {
        closeMentionMenu(node);
        return false;
    }
    return openMentionMenu(node, editor);
}

function setWidgetOption(widget, key, value) {
    if (!widget) return;
    widget.options ||= {};
    if (value === undefined) delete widget.options[key];
    else widget.options[key] = value;
    if (widget._state?.options) {
        if (value === undefined) delete widget._state.options[key];
        else widget._state.options[key] = value;
    }
}

function isVueNodesMode() {
    return Boolean(globalThis.LiteGraph?.vueNodesMode);
}

function applyNativeEditorTheme(element) {
    if (!element?.style) return;
    const LiteGraph = globalThis.LiteGraph || {};
    const modern = isVueNodesMode();
    const widgetBg = LiteGraph.WIDGET_BGCOLOR || "#222";
    const widgetText = LiteGraph.WIDGET_TEXT_COLOR || "#ddd";
    const outline = LiteGraph.WIDGET_OUTLINE_COLOR || "rgba(255, 255, 255, 0.18)";
    const menuBg = LiteGraph.NODE_DEFAULT_BGCOLOR || "#1f1f1f";
    const signature = `${modern ? 1 : 0}|${widgetBg}|${widgetText}|${outline}|${menuBg}`;
    if (element.__h3NativeThemeSignature === signature) return;
    element.__h3NativeThemeSignature = signature;
    element.classList?.toggle("h3-native-vue-nodes", modern);
    element.classList?.toggle("h3-native-legacy-nodes", !modern);
    if (modern) {
        element.style.setProperty("--h3-native-widget-bg", "var(--component-node-widget-background, var(--secondary-background, #222))");
        element.style.setProperty("--h3-native-widget-text", "var(--component-node-foreground, var(--base-foreground, #ddd))");
        element.style.setProperty("--h3-native-widget-outline", "var(--component-node-widget-background-highlighted, var(--border-default, rgba(255, 255, 255, 0.18)))");
        element.style.setProperty("--h3-native-widget-focus", "var(--component-node-widget-background-highlighted, var(--border-default, rgba(255, 255, 255, 0.28)))");
        element.style.setProperty("--h3-native-widget-muted", "var(--component-node-foreground-secondary, var(--muted-foreground, rgba(255, 255, 255, 0.42)))");
        element.style.setProperty("--h3-native-menu-bg", "var(--component-node-widget-background, var(--comfy-menu-bg, #1f1f1f))");
        element.style.setProperty("--h3-native-widget-radius", "var(--radius-lg, 8px)");
        element.style.setProperty("--h3-native-widget-padding", "8px 12px");
        element.style.setProperty("--h3-native-widget-line-height", "var(--text-xs--line-height, 1.3333333)");
        element.style.setProperty("--h3-native-widget-text-size", "var(--text-xs, var(--comfy-textarea-font-size, 12px))");
        return;
    }
    element.style.setProperty("--h3-native-widget-bg", `var(--comfy-input-bg, ${widgetBg})`);
    element.style.setProperty("--h3-native-widget-text", `var(--input-text, ${widgetText})`);
    element.style.setProperty("--h3-native-widget-outline", `var(--border-color, ${outline})`);
    element.style.setProperty("--h3-native-widget-focus", `var(--border-color, ${outline})`);
    element.style.setProperty("--h3-native-widget-muted", "rgba(255, 255, 255, 0.42)");
    element.style.setProperty("--h3-native-menu-bg", `var(--comfy-menu-bg, ${menuBg})`);
    element.style.setProperty("--h3-native-widget-radius", "0px");
    element.style.setProperty("--h3-native-widget-padding", "2px");
    element.style.setProperty("--h3-native-widget-line-height", "normal");
    element.style.setProperty("--h3-native-widget-text-size", "var(--comfy-textarea-font-size, 12px)");
}

function syncEditorThemes(force = false) {
    const modern = isVueNodesMode();
    if (!force && lastVueNodesMode === modern) return;
    lastVueNodesMode = modern;
    for (const node of app.graph?._nodes || []) {
        if (isMediaNode(node)) applyNativeEditorTheme(node.__feihouMediaWorkbench);
        if (!isTarget(node)) continue;
        applyNativeEditorTheme(node.__h3EditorWrap);
        applyNativeEditorTheme(node.__h3MentionMenu?.element);
    }
    app.graph?.setDirtyCanvas?.(true, true);
}

function installNativeThemeWatcher() {
    if (nativeThemeWatcherInstalled) return;
    nativeThemeWatcherInstalled = true;
    lastVueNodesMode = null;
    setInterval(() => syncEditorThemes(), 1000);
    for (const delay of [0, 60, 180]) setTimeout(() => syncEditorThemes(true), delay);
}

function patchEditorKeyHandling() {
    const proto = globalThis.LGraphCanvas?.prototype;
    if (!proto || proto.__h3PromptKeyHandlingPatched || typeof proto.processKey !== "function") return;
    proto.__h3PromptKeyHandlingPatched = true;
    const original = proto.processKey;
    proto.processKey = function processKeyWithH3PromptEditor(event) {
        const editor = event?.target?.closest?.(".h3-prompt-editor")
            || document.activeElement?.closest?.(".h3-prompt-editor")
            || activePromptNode?.__h3Editor;
        if (editor) {
            const node = editorPromptNode(editor);
            if (node && isPromptUndoRedoEvent(event)) handlePromptHistoryKeydown(node, event);
            return;
        }
        return original.apply(this, arguments);
    };
}

function hideOriginalPromptWidget(widget) {
    if (!widget) return;
    if (!widget.__h3PromptHidden) {
        widget.__h3PromptHidden = true;
        widget.__h3OriginalType = widget.type;
        widget.__h3OriginalComputeSize = widget.computeSize;
        widget.__h3OriginalHidden = widget.hidden;
        widget.__h3OriginalOptionsHidden = widget.options?.hidden;
        widget.__h3OriginalOptionsCanvasOnly = widget.options?.canvasOnly;
    }
    widget.hidden = true;
    setWidgetOption(widget, "hidden", true);
    setWidgetOption(widget, "canvasOnly", true);
    widget.type = "hidden";
    widget.computeSize = () => [0, -4];
}

function restoreOriginalPromptWidget(widget) {
    if (!widget?.__h3PromptHidden) return;
    widget.type = widget.__h3OriginalType || "customtext";
    widget.computeSize = widget.__h3OriginalComputeSize || (() => [220, 120]);
    widget.hidden = widget.__h3OriginalHidden ?? false;
    setWidgetOption(widget, "hidden", widget.__h3OriginalOptionsHidden);
    setWidgetOption(widget, "canvasOnly", widget.__h3OriginalOptionsCanvasOnly);
    widget.__h3PromptHidden = false;
}

function hideDomEditorWidget(widget) {
    if (!widget) return;
    if (!widget.__h3EditorHidden) {
        widget.__h3EditorHidden = true;
        widget.__h3EditorType = widget.type;
        widget.__h3EditorComputeSize = widget.computeSize;
    }
    widget.hidden = true;
    setWidgetOption(widget, "hidden", true);
    widget.type = "hidden";
    widget.computeSize = () => [0, -4];
}

function showDomEditorWidget(widget) {
    if (!widget?.__h3EditorHidden) return;
    widget.type = widget.__h3EditorType || "h3_prompt_mentions";
    widget.computeSize = widget.__h3EditorComputeSize || (() => [220, 96]);
    widget.hidden = false;
    setWidgetOption(widget, "hidden", false);
    widget.__h3EditorHidden = false;
}

function refreshVueNodeWidgets(node) {
    if (!Array.isArray(node?.widgets)) return;
    const widgets = [...node.widgets];
    try {
        if (isVueNodesMode()) node.widgets = [];
        node.widgets = widgets;
    } catch { /* Some frontends expose widgets as a read-only field. */ }
}

function getConditionalWidgetHeight(node, widget) {
    if (!widget) return Number(globalThis.LiteGraph?.NODE_WIDGET_HEIGHT) || 20;
    const storedHeight = Number(widget.__h3ConditionalRowHeight);
    if (Number.isFinite(storedHeight) && storedHeight > 0) return storedHeight;
    const measure = widget.__h3ConditionalOrigComputeSize || widget.computeSize;
    try {
        const measured = measure?.call(widget, Math.max(80, Number(node?.size?.[0]) || 220));
        const height = Number(measured?.[1]);
        if (Number.isFinite(height) && height > 0) {
            widget.__h3ConditionalRowHeight = height;
            return height;
        }
    } catch { /* Use the standard row height when a widget cannot be measured. */ }
    const height = Number(widget.computedHeight) > 0
        ? Number(widget.computedHeight)
        : Number(globalThis.LiteGraph?.NODE_WIDGET_HEIGHT) || 20;
    widget.__h3ConditionalRowHeight = height;
    return height;
}

function adjustNodeHeight(node, delta) {
    if (!node?.size || !Number.isFinite(delta) || !delta) return;
    const width = Number(node.size[0]) || 0;
    const beforeHeight = Number(node.size[1]) || 0;
    const nextHeight = Math.max(0, beforeHeight + delta);
    const nextSize = [width, nextHeight];
    node.setSize?.(nextSize);
    if (node.size) {
        node.size[0] = width;
        node.size[1] = nextHeight;
    } else {
        node.size = nextSize;
    }
    node._widgetSlotsDirty = true;
    node.setDirtyCanvas?.(true, true);
    node.graph?.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
}

function setNodeSizeExact(node, size) {
    if (!node || !Array.isArray(size) || size.length < 2) return false;
    const width = Number(size[0]);
    const height = Number(size[1]);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
    const nextSize = [width, height];
    node.setSize?.(nextSize);
    if (Array.isArray(node.size)) {
        node.size[0] = width;
        node.size[1] = height;
    } else {
        node.size = nextSize;
    }
    node._widgetSlotsDirty = true;
    node.setDirtyCanvas?.(true, true);
    node.graph?.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
    return true;
}

function restorePromptEditorStableSize(node) {
    const stableSize = Array.isArray(node?.__h3EditorStableSize) ? [...node.__h3EditorStableSize] : null;
    if (!stableSize || stableSize.length < 2) return false;
    const restored = setNodeSizeExact(node, stableSize);
    if (restored) node.__h3EditorStableSize = null;
    return restored;
}

function hideConditionalWidget(widget) {
    if (!widget) return false;
    let compactSize = false;
    try {
        const measured = widget.computeSize?.();
        compactSize = Number(measured?.[0]) === 0 && Number(measured?.[1]) === -4;
    } catch { /* The widget may not expose a measurable size yet. */ }
    const wasVisible = widget.hidden !== true
        || widget.options?.hidden !== true
        || widget.type !== "hidden"
        || !compactSize;
    const originalType = widget.type;
    const originalComputeSize = widget.computeSize;
    const originalHidden = widget.hidden;
    if (widget.type !== "hidden" && widget.type !== "converted-widget") widget.__h3ConditionalOrigType = widget.type;
    if (!Object.prototype.hasOwnProperty.call(widget, "__h3ConditionalOrigComputeSize")) {
        widget.__h3ConditionalOrigComputeSize = originalComputeSize;
        widget.__h3ConditionalHadComputeSize = Object.prototype.hasOwnProperty.call(widget, "computeSize");
        widget.__h3ConditionalOrigHidden = originalHidden;
        widget.__h3ConditionalOrigOptionsHidden = widget.options?.hidden;
        widget.__h3ConditionalOrigOptionsCanvasOnly = widget.options?.canvasOnly;
        widget.__h3ConditionalOrigComputedHeight = widget.computedHeight;
        widget.__h3ConditionalHadComputedHeight = Object.prototype.hasOwnProperty.call(widget, "computedHeight");
    }
    widget.hidden = true;
    if (widget.inputEl) widget.inputEl.style.display = "none";
    if (widget.element) widget.element.style.display = "none";
    widget.type = "hidden";
    widget.computeSize = () => [0, -4];
    widget.computedHeight = 0;
    setWidgetOption(widget, "hidden", true);
    setWidgetOption(widget, "canvasOnly", true);
    if (widget._state) {
        widget._state.hidden = true;
        widget._state.type = "hidden";
        widget._state.computedHeight = 0;
    }
    return wasVisible;
}

function showConditionalWidget(widget) {
    if (!widget) return false;
    const wasHidden = widget.type === "hidden"
        || widget.hidden === true
        || widget.options?.hidden === true
        || widget._state?.type === "hidden"
        || widget._state?.hidden === true
        || widget._state?.options?.hidden === true;
    if (!wasHidden) return false;
    widget.hidden = widget.__h3ConditionalOrigHidden ?? false;
    if (widget.inputEl) widget.inputEl.style.display = "";
    if (widget.element) widget.element.style.display = "";
    if (widget.type === "hidden") widget.type = widget.__h3ConditionalOrigType || "combo";
    if (widget.__h3ConditionalHadComputeSize) widget.computeSize = widget.__h3ConditionalOrigComputeSize;
    else delete widget.computeSize;
    if (widget.__h3ConditionalHadComputedHeight) widget.computedHeight = widget.__h3ConditionalOrigComputedHeight;
    else delete widget.computedHeight;
    setWidgetOption(widget, "hidden", false);
    setWidgetOption(widget, "canvasOnly", false);
    if (widget._state) {
        widget._state.hidden = widget.hidden;
        widget._state.type = widget.type;
        if (widget.__h3ConditionalHadComputedHeight) widget._state.computedHeight = widget.computedHeight;
        else delete widget._state.computedHeight;
        widget._state.options ||= {};
        if (widget.options?.hidden === undefined) delete widget._state.options.hidden;
        else widget._state.options.hidden = widget.options.hidden;
        if (widget.options?.canvasOnly === undefined) delete widget._state.options.canvasOnly;
        else widget._state.options.canvasOnly = widget.options.canvasOnly;
    }
    localizeComboWidget(widget);
    return wasHidden;
}

function setConditionalWidgetVisible(node, widget, visible, { adjustHeight = true } = {}) {
    if (!widget) return false;
    node.__h3ConditionalVisibility ||= new Map();
    const key = String(widget.name || widget.label || node.widgets?.indexOf(widget) || "widget");
    const previousTarget = node.__h3ConditionalVisibility.get(key);
    const rowHeight = getConditionalWidgetHeight(node, widget);
    // A hidden ComfyUI widget still contributes -4 px through computeSize().
    // Showing a row therefore needs rowHeight + 4 px, not just rowHeight;
    // otherwise the flexible prompt editor is compressed a little for every
    // expanded setting row instead of the node extending downward.
    const layoutDelta = rowHeight + 4;
    const changed = visible ? showConditionalWidget(widget) : hideConditionalWidget(widget);
    node.__h3ConditionalVisibility.set(key, Boolean(visible));
    if (!changed) return false;
    // Change height only when the desired state actually changed. ComfyUI may
    // reconstruct widget visibility while switching workflow tabs; that is a
    // visual reset, not a user-requested row insertion/removal, and must not
    // grow the node again.
    if (adjustHeight && (previousTarget === undefined || previousTarget !== Boolean(visible))) {
        adjustNodeHeight(node, visible ? layoutDelta : -layoutDelta);
    }
    refreshVueNodeWidgets(node);
    node._widgetSlotsDirty = true;
    return true;
}

function syncModeWidgets(node, { adjustHeight = true } = {}) {
    // Display only: persistence uses the backend order, not this array order.
    for (const name of ["reference_text_only"]) {
        const widget = getWidget(node, name);
        const anchor = getWidget(node, "low_vram_streamed_attention");
        if (widget && anchor && node.widgets.indexOf(widget) > node.widgets.indexOf(anchor)) {
            node.widgets.splice(node.widgets.indexOf(widget), 1);
            node.widgets.splice(node.widgets.indexOf(anchor), 0, widget);
        }
    }
    const advanced = isAdvancedEnabled(node);
    const optimizerEnabled = advanced && asBoolean(getWidgetValue(node, "prompt_optimizer_enabled", false));
    const changed = [
        syncAudioDurationAuto(node),
        setConditionalWidgetVisible(node, getWidget(node, "fps"), advanced, { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "keyframe_role"), advanced && !isReferenceMode(node), { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "ref_image_size"), advanced, { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "reference_mention_mode"), advanced && isReferenceMode(node), { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "force_offload"), advanced, { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "low_vram_streamed_attention"), advanced, { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "reference_text_only"), advanced, { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "prompt_optimizer_enabled"), advanced, { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "prompt_optimizer_provider"), optimizerEnabled, { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "prompt_optimizer_scene_guide"), optimizerEnabled, { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "aspect_ratio"), !isCustomResolution(node), { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "width"), isCustomResolution(node), { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "height"), isCustomResolution(node), { adjustHeight }),
        ...(isLiteNode(node) ? LITE_HIDDEN_WIDGETS.map(name => setConditionalWidgetVisible(node, getWidget(node, name), false, { adjustHeight })) : []),
    ].some(Boolean);
    if (changed) {
        refreshVueNodeWidgets(node);
        node._widgetSlotsDirty = true;
        node.setDirtyCanvas?.(true, true);
        app.graph?.setDirtyCanvas?.(true, true);
    }
    return changed;
}

function durationAlignment(value) {
    if (value === true) return "audio1";
    if (value === false || value == null) return "off";
    const compact = String(value).trim().toLowerCase().replace(/[\s_-]+/g, "");
    if (["", "off", "none", "false", "0", "关闭", "关闭对齐"].includes(compact)) return "off";
    if (["auto", "自动"].includes(compact)) return "auto";
    const legacy = {
        "true": "audio1", "1": "audio1", audio: "audio1", "参考音频对齐": "audio1", referenceaudio: "audio1",
        video: "video1", "参考视频对齐": "video1", referencevideo: "video1",
    };
    if (legacy[compact]) return legacy[compact];
    const match = compact.match(/^(?:对齐|align)?(video|视频|audio|音频)([123])$/);
    if (match) return `${["video", "视频"].includes(match[1]) ? "video" : "audio"}${match[2]}`;
    return "off";
}

// 自动: align to Video 1 when the node has a reference video, else keep 秒数 editable.
function resolveAutoAlignment(node, alignment) {
    if (alignment !== "auto") return alignment;
    let hasVideo = false;
    try {
        hasVideo = isReferenceMode(node) && mentionOptions(node).some(option => option?.type === "video");
    } catch (error) {
        hasVideo = false;
    }
    return hasVideo ? "video1" : "off";
}

function syncAudioDurationAuto(node) {
    const secondsWidget = getWidget(node, "seconds");
    if (!secondsWidget) return false;
    const alignment = resolveAutoAlignment(node, durationAlignment(getWidgetValue(node, "audio_duration_auto", "off")));
    const enabled = alignment !== "off";
    const wasDisabled = Boolean(secondsWidget.__h3AudioDurationAutoDisabled);
    secondsWidget.__h3AudioDurationAutoDisabled = enabled;
    secondsWidget.disabled = enabled;
    setWidgetOption(secondsWidget, "disabled", enabled);
    if (secondsWidget.inputEl) secondsWidget.inputEl.disabled = enabled;
    if (secondsWidget.element instanceof HTMLInputElement) secondsWidget.element.disabled = enabled;
    if (secondsWidget._state) {
        secondsWidget._state.disabled = enabled;
        secondsWidget._state.options ||= {};
        secondsWidget._state.options.disabled = enabled;
    }
    let valueChanged = false;
    if (enabled) {
        const sourceKind = alignment.startsWith("video") ? "video" : "audio";
        const sourceOrdinal = Number(alignment.slice(-1)) || 1;
        const [startRaw, endRaw] = normalizeAudioTrimRange(audioTrimForSlot(node, sourceOrdinal, sourceKind)).split("-", 2);
        const start = parseAudioTrimPart(startRaw);
        const end = parseAudioTrimPart(endRaw);
        const record = ensureEmbeddedMedia(node).find(item => item.media_type === sourceKind && item.ordinal === sourceOrdinal);
        if (record) {
            const url = embeddedMediaViewUrl(record);
            const cache = node.__h3MediaDurationCache ||= new Map();
            if (!cache.has(url)) {
                cache.set(url, null);
                const probe = document.createElement(sourceKind === "video" ? "video" : "audio");
                const release = () => { probe.removeAttribute("src"); probe.load(); };
                probe.addEventListener("loadedmetadata", () => {
                    cache.set(url, Number(probe.duration));
                    release();
                    syncAudioDurationAuto(node);
                    node.setDirtyCanvas?.(true, true);
                }, { once: true });
                probe.addEventListener("error", release, { once: true });
                probe.preload = "metadata";
                probe.src = url;
                probe.load();
            }
            const duration = cache.get(url);
            if (Number.isFinite(duration) && duration > 0) {
                end.seconds = end.seconds > 0 ? Math.min(end.seconds, duration) : duration;
            }
        }
        if (start.valid && end.valid && end.seconds > start.seconds) {
            const next = Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, end.seconds - start.seconds));
            if (Math.abs(Number(secondsWidget.value) - next) > 1e-6) {
                secondsWidget.value = next;
                if (secondsWidget._state) secondsWidget._state.value = next;
                valueChanged = true;
            }
        }
    }
    return wasDisabled !== enabled || valueChanged;
}

function syncLoaderWidgets(node, { adjustHeight = true } = {}) {
    if (!isLoader(node)) return false;
    const enabled = asBoolean(getWidgetValue(node, "custom_second_sampling_models", false));
    const changed = [
        setConditionalWidgetVisible(node, getWidget(node, "second_fl2va_model"), enabled, { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "second_ref2va_model"), enabled, { adjustHeight }),
        setConditionalWidgetVisible(node, getWidget(node, "second_sampling_use_lora"), enabled, { adjustHeight }),
    ].some(Boolean);
    if (changed) {
        node._widgetSlotsDirty = true;
        node.setDirtyCanvas?.(true, true);
        app.graph?.setDirtyCanvas?.(true, true);
    }
    return changed;
}

function repairNodeLayout(node) {
    if (!node) return;
    const run = () => {
        refreshVueNodeWidgets(node);
        node._widgetSlotsDirty = true;
        node.setDirtyCanvas?.(true, true);
        app.graph?.setDirtyCanvas?.(true, true);
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 0);
}

function syncPromptViewButton(node) {
    const button = node?.__h3PromptViewButton;
    if (!button) return;
    const raw = isRawPromptMode(node);
    const label = raw ? TEXT.showStructuredPrompt : TEXT.showRawPrompt;
    button.textContent = raw ? "@" : "</>";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.setAttribute("aria-pressed", raw ? "true" : "false");
    // The icon already communicates the current view. Keep the button's
    // visual treatment identical in both modes instead of adding a colored
    // active border in raw-prompt mode.
    button.classList.remove("is-active");
}

function togglePromptView(node) {
    const editor = node?.__h3Editor;
    if (!editor) return;
    const raw = isRawPromptMode(node);
    if (!raw) syncPromptFromEditor(node, false);
    else if (node.__h3RawPromptNeedsSync) syncPromptFromEditor(node, false);
    setPromptViewMode(node, raw ? PROMPT_VIEW_STRUCTURED : PROMPT_VIEW_RAW);
    node.__h3RawPromptNeedsSync = false;
    renderEditorFromNode(node, true);
    syncEditorMode(node);
    editor.focus({ preventScroll: true });
    setEditorCaretAtEnd(editor);
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
}

function normalizePromptOptimizerSettings(value) {
    const source = value && typeof value === "object" ? value : {};
    const providers = Array.isArray(source.providers) ? source.providers.map((item, index) => {
        const provider = item && typeof item === "object" ? item : {};
        const apiFormat = ["openai", "gemini", "ollama", "local"].includes(String(provider.api_format || "").toLowerCase())
            ? String(provider.api_format).toLowerCase()
            : "openai";
        return {
            id: String(provider.id || `provider_${index + 1}`),
            name: String(provider.name || provider.id || `Provider ${index + 1}`),
            api_format: apiFormat,
            api_url: String(provider.api_url || "").trim(),
            api_key: String(provider.api_key || ""),
            api_key_exists: asBoolean(provider.api_key_exists, Boolean(provider.api_key)),
            api_key_masked: String(provider.api_key_masked || ""),
            llm_models: Array.isArray(provider.llm_models) ? provider.llm_models.map(String).filter(Boolean) : [],
            vlm_models: Array.isArray(provider.vlm_models) ? provider.vlm_models.map(String).filter(Boolean) : [],
            llm_model: String(provider.llm_model || provider.model || "").trim(),
            vlm_model: String(provider.vlm_model || "").trim(),
            temperature: Number.isFinite(Number(provider.temperature)) ? Number(provider.temperature) : 0.7,
            max_tokens: Number.isFinite(Number(provider.max_tokens)) ? Number(provider.max_tokens) : 4096,
            top_p: Number.isFinite(Number(provider.top_p)) ? Number(provider.top_p) : 0.9,
            ollama_disable_thinking: asBoolean(provider.ollama_disable_thinking, false),
            builtin: asBoolean(provider.builtin, false),
        };
    }) : [];
    const schemes = Array.isArray(source.schemes) ? source.schemes.map((item) => ({
        id: String(item?.id || ""),
        name: String(item?.name || item?.id || ""),
        name_zh: String(item?.name_zh || item?.name || item?.id || ""),
        prompt: String(item?.prompt || ""),
        editable: asBoolean(item?.editable, false),
    })).filter((item) => item.id) : [];
    const activeProvider = String(source.active_provider || providers[0]?.id || "zhipu");
    const localSource = source.local && typeof source.local === "object" ? source.local : {};
    const local = {
        model: String(localSource.model || "").trim(),
        mmproj: String(localSource.mmproj || "").trim(),
        device: ["auto", "cpu", "cuda"].includes(String(localSource.device || "")) ? String(localSource.device) : "auto",
        max_tokens: Number.isFinite(Number(localSource.max_tokens)) ? Math.max(1, Math.min(16384, Number(localSource.max_tokens))) : 4096,
        context_length: Number.isFinite(Number(localSource.context_length)) ? Math.max(2048, Math.min(131072, Number(localSource.context_length))) : 32768,
    };
    const localCatalog = source.local_catalog && typeof source.local_catalog === "object" ? source.local_catalog : {};
    return {
        active_provider: providers.some((item) => item.id === activeProvider) ? activeProvider : providers[0]?.id || "zhipu",
        providers,
        active_scheme: String(source.active_scheme || "none"),
        custom_schemes: Array.isArray(source.custom_schemes)
            ? source.custom_schemes.map((item) => ({
                id: String(item?.id || ""),
                name: String(item?.name || ""),
                prompt: String(item?.prompt || ""),
            })).filter((item) => item.id && item.name && item.prompt)
            : [],
        schemes,
        read_media: asBoolean(source.read_media, false),
        local,
        local_catalog: {
            models: Array.isArray(localCatalog.models) ? localCatalog.models : [],
            projectors: Array.isArray(localCatalog.projectors) ? localCatalog.projectors : [],
            missing_transformers: Array.isArray(localCatalog.missing_transformers) ? localCatalog.missing_transformers.map(String) : [],
            gguf_available: asBoolean(localCatalog.gguf_available, false),
        },
    };
}

function updatePromptGuideCatalog(settings) {
    const schemes = Array.isArray(settings?.schemes) ? settings.schemes : [];
    if (!schemes.length) return;
    const next = schemes.map((item) => ({
        value: String(item.id),
        zh: String(item.name_zh || item.name || item.id),
        en: String(item.name || item.name_zh || item.id),
        // Old display names saved in workflows (e.g. before 「（英文）」 was added).
        aliases: PROMPT_GUIDES.find((known) => known.value === String(item.id))?.aliases || [],
    }));
    // Built-in names stay short; distinguish editable rules with the same name.
    for (const locale of ["zh", "en"]) {
        const used = new Set(next.filter((item) => !item.value.startsWith("custom_")).map((item) => item[locale]));
        for (const item of next.filter((entry) => entry.value.startsWith("custom_"))) {
            const base = item[locale];
            if (used.has(item[locale])) item[locale] = `${base}${locale === "zh" ? "（自定义）" : " (Custom)"}`;
            if (used.has(item[locale])) item[locale] = `${item[locale]} [${item.value}]`;
            used.add(item[locale]);
        }
    }
    PROMPT_GUIDES.splice(0, PROMPT_GUIDES.length, ...next);
}

function promptOptimizerNodes() {
    // app.graph is a guarded getter and logs an initialization error when the
    // settings request completes before the first workflow canvas exists.
    // The canvas graph is equivalent once ready and can be checked quietly.
    return (app.canvas?.graph?._nodes || []).filter((node) => isTarget(node));
}

function syncPromptOptimizerNodes() {
    for (const node of promptOptimizerNodes()) {
        localizeComboWidget(getWidget(node, "prompt_optimizer_provider"));
        localizeComboWidget(getWidget(node, "prompt_optimizer_scene_guide"));
        syncModeWidgets(node, { adjustHeight: false });
        syncPromptOptimizerButton(node);
        node.setDirtyCanvas?.(true, true);
    }
}

async function loadPromptOptimizerSettings({ force = false } = {}) {
    if (promptOptimizerSettingsPromise && !force) return promptOptimizerSettingsPromise;
    if (promptOptimizerSettingsLoaded && !force) return promptOptimizerSettingsCache;
    promptOptimizerSettingsPromise = (async () => {
        const response = await api.fetchApi(PROMPT_OPTIMIZER_SETTINGS_ENDPOINT);
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data?.ok) throw new Error(data?.error || `HTTP ${response.status}`);
        promptOptimizerSettingsCache = normalizePromptOptimizerSettings(data.settings);
        updatePromptGuideCatalog(promptOptimizerSettingsCache);
        promptOptimizerSettingsLoaded = true;
        syncPromptOptimizerNodes();
        return promptOptimizerSettingsCache;
    })().finally(() => {
        promptOptimizerSettingsPromise = null;
    });
    return promptOptimizerSettingsPromise;
}

function promptOptimizerState(node) {
    const requestedService = canonicalPromptProvider(getWidgetValue(node, "prompt_optimizer_provider", ""));
    const selected = promptOptimizerServiceEntries().find((item) => item.value === requestedService);
    const requestedProvider = selected?.provider_id || "";
    const requestedModel = selected?.model || "";
    const provider = promptOptimizerSettingsCache.providers.find(
        (item) => item.id === requestedProvider,
    ) || {};
    return {
        ...promptOptimizerSettingsCache,
        ...provider,
        local: promptOptimizerSettingsCache.local,
        requested_service: requestedService,
        requested_provider: requestedProvider,
        requested_model: requestedModel,
    };
}

function notifyPromptOptimizer(message, severity = "error") {
    const detail = String(message || "");
    const toast = app.extensionManager?.toast;
    if (toast?.add) {
        toast.add({ severity, summary: severity === "error" ? TEXT.optimizerFailed : TEXT.optimizerSettings, detail, life: 6000 });
        return;
    }
    globalThis.alert?.(detail);
}

function syncPromptExternalConnectionState(node) {
    const connected = promptInputIsConnected(node);
    node.__h3PromptExternalConnected = connected;
    const editor = node?.__h3Editor;
    const wrap = node?.__h3EditorWrap;
    if (editor) {
        editor.contentEditable = connected ? "false" : "true";
        editor.setAttribute("aria-readonly", connected ? "true" : "false");
        editor.title = connected ? TEXT.promptExternalConnected : "";
        editor.classList.toggle("is-external", connected);
        editor.tabIndex = connected ? -1 : 0;
        if (connected) {
            closeMentionMenu(node);
            if (document.activeElement === editor) editor.blur();
        }
    }
    wrap?.classList?.toggle("is-external", connected);
    syncPromptOptimizerButton(node);
}

function clearPromptOptimizerStatusTimers(node) {
    if (!node) return;
    if (node.__h3OptimizerStatusTimer) clearInterval(node.__h3OptimizerStatusTimer);
    if (node.__h3OptimizerStatusHideTimer) clearTimeout(node.__h3OptimizerStatusHideTimer);
    node.__h3OptimizerStatusTimer = null;
    node.__h3OptimizerStatusHideTimer = null;
}

function setPromptOptimizerStatus(node, state = "idle") {
    if (!node) return;
    clearPromptOptimizerStatusTimers(node);
    node.__h3OptimizerStatus = state;
    const status = node.__h3PromptOptimizerStatus;
    const label = node.__h3PromptOptimizerStatusText;
    if (!status || !label) return;
    const loading = state === "loading";
    status.hidden = !loading;
    status.className = `h3-prompt-editor-status${loading ? " is-loading" : ""}`;
    if (!loading) {
        label.textContent = "";
        return;
    }
    const startedAt = Number(node.__h3OptimizerStartedAt) || (globalThis.performance?.now?.() || Date.now());
    node.__h3OptimizerStartedAt = startedAt;
    const update = () => {
        const elapsed = Math.max(0, Math.floor(((globalThis.performance?.now?.() || Date.now()) - startedAt) / 1000));
        label.textContent = elapsed > 1 ? `${TEXT.optimizerRunning} \u00b7 ${elapsed}s` : `${TEXT.optimizerRunning}...`;
    };
    update();
    node.__h3OptimizerStatusTimer = setInterval(update, 1000);
}

function syncPromptOptimizerButton(node) {
    const button = node?.__h3PromptOptimizeButton;
    if (!button) return;
    const state = promptOptimizerState(node);
    const advanced = isAdvancedEnabled(node);
    const enabled = advanced
        && asBoolean(getWidgetValue(node, "prompt_optimizer_enabled", false))
        && Boolean(state.requested_provider && state.requested_model);
    const model = state.requested_model;
    const local = state.api_format === "local";
    const keyReady = local || state.api_format === "ollama" || state.api_key_exists || Boolean(String(state.api_key || "").trim());
    const localModelReady = local && promptOptimizerSettingsCache.local_catalog.models.some((item) => String(item?.id || "") === String(model || ""));
    const configured = enabled && (local
        ? Boolean(String(model || "").trim() && localModelReady)
        : Boolean(String(state.api_url || "").trim() && String(model || "").trim() && keyReady));
    const external = promptInputIsConnected(node);
    const pending = Boolean(node.__h3OptimizerPending);
    const locked = external || pending;
    button.title = external ? TEXT.promptExternalConnected : !enabled ? TEXT.optimizerDisabled : TEXT.optimizePrompt;
    button.setAttribute("aria-label", button.title);
    button.classList.toggle("is-configured", configured);
    button.classList.toggle("is-loading", pending);
    button.classList.toggle("is-external", external);
    button.setAttribute("aria-disabled", pending || external || !enabled ? "true" : "false");
    button.disabled = pending || external || !enabled;
    const editor = node?.__h3Editor;
    const wrap = node?.__h3EditorWrap;
    if (editor) {
        editor.contentEditable = locked ? "false" : "true";
        editor.setAttribute("aria-readonly", locked ? "true" : "false");
        editor.setAttribute("aria-busy", pending ? "true" : "false");
        editor.tabIndex = locked ? -1 : 0;
        editor.title = external ? TEXT.promptExternalConnected : pending ? TEXT.optimizerRunning : "";
        editor.classList.toggle("is-loading", pending);
    }
    wrap?.classList?.toggle("is-loading", pending);
    if (pending) closeMentionMenu(node);
}

function sourceAssetDescriptor(node, mediaType) {
    if (!node) return null;
    const preferred = {
        image: ["image", "filename", "file"],
        video: ["video", "file", "filename", "video_file", "videofile"],
        audio: ["audio", "file", "filename", "audio_file", "audiofile"],
    }[mediaType] || ["file", "filename"];
    const preferredSet = new Set(preferred);
    const widgets = Array.isArray(node.widgets) ? node.widgets : [];
    const ordered = [...widgets.filter((widget) => preferredSet.has(String(widget?.name || "").toLowerCase())), ...widgets];
    for (const widget of ordered) {
        const value = widget?.value;
        const filename = typeof value === "object" ? String(value?.filename || value?.name || "") : String(value || "");
        if (!filename || /^data:|^blob:|^https?:/i.test(filename)) continue;
        if (!preferredSet.has(String(widget?.name || "").toLowerCase()) && !/\.(png|jpe?g|webp|gif|bmp|mp4|webm|mov|mkv|avi|m4v|mp3|wav|flac|ogg|m4a|aac)$/i.test(filename)) continue;
        return {
            filename,
            subfolder: typeof value === "object" ? String(value?.subfolder || "") : "",
            storage: typeof value === "object" ? String(value?.type || "input") : "input",
        };
    }
    return null;
}

function promptOptimizerResources(node) {
    const counts = { image: 0, video: 0, audio: 0 };
    const mods = refmodReferences(node).map(ref => {
        const ordinal = ++counts[ref.type];
        return { type: ref.type, tag: promptMentionTag(ref.type, ordinal), name: ref.fullLabel };
    });
    return [...mods, ...cardMediaRecords(node).map((link) => {
        const type = String(link.media_type || "image").toLowerCase();
        counts[type] = (counts[type] || 0) + 1;
        const ordinal = counts[type];
        // A linked socket is a node output, not a file: tag and source name only.
        if (!link.filename) return { type, tag: promptMentionTag(type, ordinal), name: link.label || "" };
        return {
            type,
            tag: promptMentionTag(type, ordinal),
            name: embeddedMediaFilename(link),
            asset: {
                filename: link.filename,
                subfolder: link.subfolder || "",
                storage: link.storage || "input",
            },
        };
    }), ...bridgeMediaRecords(node).map((link) => {
        // Media Bridge inputs exist only while the graph runs: the optimizer gets
        // their tags and source names (no pixels) so it knows every reference.
        const type = String(link.media_type || "image").toLowerCase();
        counts[type] = (counts[type] || 0) + 1;
        return { type, tag: promptMentionTag(type, counts[type]), name: link.label || "" };
    })];
}

// "@图片1" / "@Video 2" typed as plain text -> the official <Picture 1> / <Video 2> tags.
function officialMentionText(text) {
    const kinds = [["Picture", /@(?:图片|图像|image|picture)\s*(\d+)/gi], ["Video", /@(?:视频|video)\s*(\d+)/gi], ["Audio", /@(?:音频|audio)\s*(\d+)/gi]];
    return kinds.reduce((value, [tag, pattern]) => value.replace(pattern, (_match, index) => `<${tag} ${index}>`), String(text || ""));
}

function setPromptFromOptimizedText(node, value) {
    const text = String(value || "").replace(/^```(?:text)?\s*/i, "").replace(/\s*```$/, "").trim();
    const doc = { version: 1, text, parts: promptPartsFromText(node, text) };
    const widget = getWidget(node, "prompt");
    node.properties ||= {};
    node.properties[PROMPT_DOC_PROP] = doc;
    if (widget) {
        widget.value = text;
        if (widget._state) widget._state.value = text;
    }
    node.__h3RawPromptNeedsSync = false;
    renderEditorFromNode(node, true);
    syncPromptFromEditor(node, false);
    pushPromptHistory(node);
    node.setDirtyCanvas?.(true, true);
    app.graph?.change?.();
}

async function optimizePromptFromEditor(node) {
    if (!node || node.__h3OptimizerPending || promptInputIsConnected(node)) return;
    syncPromptFromEditor(node, false);
    pushPromptHistory(node);
    try {
        await loadPromptOptimizerSettings();
    } catch (error) {
        notifyPromptOptimizer(error?.message || TEXT.settingsLoadFailed);
        return;
    }
    const state = promptOptimizerState(node);
    if (!isAdvancedEnabled(node) || !asBoolean(getWidgetValue(node, "prompt_optimizer_enabled", false)) || !state.requested_provider || !state.requested_model) {
        notifyPromptOptimizer(TEXT.optimizerDisabled, "warn");
        return;
    }
    if (refmodsInputIsConnected(node)) await refreshRefmodCatalog(true);
    const resources = promptOptimizerResources(node);
    const model = state.requested_model;
    const local = state.api_format === "local";
    const keyReady = local || state.api_format === "ollama" || state.api_key_exists || Boolean(String(state.api_key || "").trim());
    const localModelReady = local && promptOptimizerSettingsCache.local_catalog.models.some((item) => String(item?.id || "") === String(model || ""));
    if (local ? !String(model || "").trim() || !localModelReady : !String(state.api_url || "").trim() || !String(model || "").trim() || !keyReady) {
        notifyPromptOptimizer(TEXT.optimizerMissing);
        return;
    }
    const currentPrompt = String(getWidget(node, "prompt")?.value || "");
    const sourcePrompt = node.__h3OptimizerLastResult === currentPrompt && node.__h3OptimizerSourcePrompt != null
        ? node.__h3OptimizerSourcePrompt
        : currentPrompt;
    if (!sourcePrompt.trim()) return;
    const requestPrompt = officialMentionText(sourcePrompt);
    const mediaCounts = { image: 0, video: 0, audio: 0 };
    resources.forEach((item) => { mediaCounts[item.type] = (mediaCounts[item.type] || 0) + 1; });
    node.__h3OptimizerPending = true;
    node.__h3OptimizerStartedAt = globalThis.performance?.now?.() || Date.now();
    setPromptOptimizerStatus(node, "loading");
    syncPromptOptimizerButton(node);
    try {
        const response = await api.fetchApi("/feihou_easy_h3/prompt_optimize", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                prompt: requestPrompt,
                mode: canonicalOption("mode", getWidgetValue(node, "mode", MODE_IMAGE)),
                seconds: Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Number(getWidgetValue(node, "seconds", 10)) || 10)),
                ref_image_size: canonicalOption("ref_image_size", getWidgetValue(node, "ref_image_size", REF_IMAGE_DEFAULT)),
                service_model: state.requested_service,
                provider_id: state.requested_provider,
                model: state.requested_model,
                scene_guide: canonicalPromptGuide(getWidgetValue(node, "prompt_optimizer_scene_guide", "none")),
                media_counts: mediaCounts,
                resources,
                external_reference_map: mentionOptions(node).filter(option => option.refmodKey)
                    .map(option => `${option.tag} = ${option.fullLabel}`).join("\n"),
            }),
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data?.ok) throw new Error(data?.error || `HTTP ${response.status}`);
        node.__h3OptimizerSourcePrompt = sourcePrompt;
        node.__h3OptimizerLastResult = String(data.prompt || "");
        setPromptFromOptimizedText(node, node.__h3OptimizerLastResult);
        setPromptOptimizerStatus(node, "success");
        notifyPromptOptimizer(`${TEXT.optimizerDone} · ${data.provider_id || state.requested_provider}/${data.model || state.requested_model}`, "success");
    } catch (error) {
        setPromptOptimizerStatus(node, "error");
        notifyPromptOptimizer(error?.message || error);
    } finally {
        node.__h3OptimizerPending = false;
        syncPromptOptimizerButton(node);
    }
}

function syncEditorMode(node) {
    syncModeWidgets(node, { adjustHeight: false });
    const widget = getWidget(node, "prompt");
    const editor = node.__h3Editor;
    const wrap = node.__h3EditorWrap;
    if (!widget || !editor || !wrap) return;
    syncPromptExternalConnectionState(node);
    const reference = isReferenceMode(node);
    const raw = isRawPromptMode(node);
    hideOriginalPromptWidget(widget);
    editor.style.display = "block";
    wrap.style.display = "block";
    editor.dataset.placeholder = raw ? TEXT.rawPromptPlaceholder : reference ? TEXT.referencePromptPlaceholder : TEXT.promptPlaceholder;
    editor.classList.toggle("is-raw", raw);
    wrap.classList.toggle("is-raw", raw);
    syncPromptViewButton(node);
    applyNativeEditorTheme(wrap);
    if (!reference || raw) closeMentionMenu(node);
}

function handleMentionMenuKeydown(node, event) {
    const state = node?.__h3MentionMenu;
    if (!state) return false;
    if (event.key === "Escape") {
        closeMentionMenu(node);
        return true;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (state.options.length) {
            const delta = event.key === "ArrowDown" ? 1 : -1;
            state.activeIndex = (state.activeIndex + delta + state.options.length) % state.options.length;
            renderMentionMenu(node);
            state.element.querySelector(".is-active")?.scrollIntoView?.({ block: "nearest" });
        }
        return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
        const option = state.options[state.activeIndex];
        if (option) chooseMention(node, option);
        return Boolean(option);
    }
    return false;
}

function stripCaretSentinels(value) {
    return String(value ?? "").replaceAll(CARET_SENTINEL, "");
}

function makeCaretSentinel() {
    return document.createTextNode(CARET_SENTINEL);
}

function isCaretSentinelText(node) {
    return node?.nodeType === Node.TEXT_NODE && String(node.textContent || "").includes(CARET_SENTINEL);
}

function isOnlyCaretSentinelText(node) {
    return node?.nodeType === Node.TEXT_NODE && stripCaretSentinels(node.textContent) === "";
}

function isIgnorableTextNode(node) {
    return node?.nodeType === Node.TEXT_NODE && stripCaretSentinels(node.textContent).trim() === "";
}

function isMentionChip(node) {
    return node?.nodeType === Node.ELEMENT_NODE && node.classList?.contains("h3-mention-chip");
}

function deepestLeaf(node, direction) {
    let current = node;
    if (isMentionChip(current) || isDialogueBlock(current)) return current;
    while (current?.childNodes?.length) {
        if (isMentionChip(current) || isDialogueBlock(current) || current.contentEditable === "false") return current;
        current = direction === "backward"
            ? current.childNodes[current.childNodes.length - 1]
            : current.childNodes[0];
    }
    return current;
}

function adjacentLeaf(node, root, direction) {
    if (!node || node === root) return null;
    let current = node;
    while (current && current !== root) {
        const sibling = direction === "backward" ? current.previousSibling : current.nextSibling;
        if (sibling) return deepestLeaf(sibling, direction);
        current = current.parentNode;
    }
    return null;
}

function getAdjacentLeafFromCaret(range, root, direction) {
    const container = range.startContainer;
    const offset = range.startOffset;
    if (container.nodeType === Node.TEXT_NODE) {
        if (direction === "backward" && offset > 0) return null;
        if (direction === "forward" && offset < container.textContent.length) return null;
        return adjacentLeaf(container, root, direction);
    }
    if (container.nodeType === Node.ELEMENT_NODE) {
        if (direction === "backward") {
            if (offset > 0) return deepestLeaf(container.childNodes[offset - 1], "backward");
            return adjacentLeaf(container, root, "backward");
        }
        if (offset < container.childNodes.length) return deepestLeaf(container.childNodes[offset], "forward");
        return adjacentLeaf(container, root, "forward");
    }
    return null;
}

function findChipAcrossWhitespace(start, root, direction) {
    let current = start;
    const skipped = [];
    while (current) {
        if (isMentionChip(current)) return { chip: current, skipped };
        if (isIgnorableTextNode(current)) {
            skipped.push(current);
            current = adjacentLeaf(current, root, direction);
            continue;
        }
        if (current.nodeType === Node.ELEMENT_NODE && current.tagName === "BR") return null;
        return null;
    }
    return null;
}

function findLineBreakAcrossWhitespace(start, root, direction) {
    let current = start;
    const skipped = [];
    while (current) {
        if (current.nodeType === Node.ELEMENT_NODE && current.tagName === "BR") {
            return { breakNode: current, skipped };
        }
        if (isIgnorableTextNode(current)) {
            skipped.push(current);
            current = adjacentLeaf(current, root, direction);
            continue;
        }
        return null;
    }
    return null;
}

function setCaretAtNode(node, offset = 0) {
    const selection = window.getSelection?.();
    if (!selection || !node) return;
    const range = document.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
}

function getDeletionScanStart(range, editor, direction) {
    let spacer = null;
    let start = null;
    const container = range.startContainer;
    const offset = range.startOffset;
    if (container.nodeType === Node.TEXT_NODE) {
        const text = container.textContent || "";
        if (direction === "backward") {
            const before = text.slice(0, offset);
            if (before && stripCaretSentinels(before).trim() !== "") return null;
            spacer = before ? container : null;
            start = before ? adjacentLeaf(container, editor, "backward") : getAdjacentLeafFromCaret(range, editor, "backward");
        } else {
            const after = text.slice(offset);
            if (after && stripCaretSentinels(after).trim() !== "") return null;
            spacer = after ? container : null;
            start = after ? adjacentLeaf(container, editor, "forward") : getAdjacentLeafFromCaret(range, editor, "forward");
        }
    } else {
        start = getAdjacentLeafFromCaret(range, editor, direction);
    }
    return { start, spacer, container, offset };
}

function removeSpacerText(spacer, offset, direction) {
    if (spacer?.nodeType !== Node.TEXT_NODE) return;
    if (direction === "backward") spacer.deleteData(0, offset);
    else spacer.deleteData(offset, spacer.textContent.length - offset);
    if (!spacer.textContent) spacer.remove();
}

function deleteLastVisibleChar(textNode) {
    const text = String(textNode?.textContent || "");
    let cursor = 0;
    let last = null;
    for (const char of Array.from(text)) {
        const length = char.length;
        if (char !== CARET_SENTINEL) last = { index: cursor, length };
        cursor += length;
    }
    if (!last) return false;
    textNode.deleteData(last.index, last.length);
    if (!textNode.textContent) textNode.remove();
    return true;
}

function deletePreviousVisibleCharBeforeOffset(textNode, offset) {
    if (textNode?.nodeType !== Node.TEXT_NODE) return false;
    const text = String(textNode.textContent || "");
    const limit = Math.max(0, Math.min(Number(offset) || 0, text.length));
    let cursor = 0;
    let target = null;
    for (const char of Array.from(text)) {
        const length = char.length;
        const next = cursor + length;
        if (next > limit) break;
        if (char !== CARET_SENTINEL) target = { index: cursor, length };
        cursor = next;
    }
    if (!target) return false;
    textNode.deleteData(target.index, target.length);
    setCaretAtNode(textNode, target.index);
    return true;
}

function getOrInsertCaretSentinel(chip, side) {
    if (!chip?.parentNode) return null;
    const sibling = side === "before" ? chip.previousSibling : chip.nextSibling;
    if (isCaretSentinelText(sibling)) return sibling;
    const marker = makeCaretSentinel();
    chip.parentNode.insertBefore(marker, side === "before" ? chip : chip.nextSibling);
    return marker;
}

function removeMentionChip(chip, direction = "backward") {
    if (!chip?.parentNode) return null;
    const marker = makeCaretSentinel();
    chip.parentNode.insertBefore(marker, direction === "backward" ? chip : chip.nextSibling);
    chip.remove();
    return marker;
}

function findPreviousContentFromSentinel(marker, editor) {
    let current = adjacentLeaf(marker, editor, "backward");
    const skipped = [];
    while (current) {
        if (isOnlyCaretSentinelText(current)) {
            skipped.push(current);
            current = adjacentLeaf(current, editor, "backward");
            continue;
        }
        return { node: current, skipped };
    }
    return { node: null, skipped };
}

function removeEmptyCaretMarker(marker) {
    if (isOnlyCaretSentinelText(marker)) marker.remove?.();
}

function placeCaretAfterPreviousContent(marker, editor) {
    const previous = findPreviousContentFromSentinel(marker, editor);
    if (previous.node?.nodeType === Node.TEXT_NODE) {
        setCaretAtNode(previous.node, previous.node.textContent.length);
        removeEmptyCaretMarker(marker);
        return true;
    }
    if (isMentionChip(previous.node)) {
        const afterMarker = getOrInsertCaretSentinel(previous.node, "after");
        setCaretAtNode(afterMarker, afterMarker.textContent.length);
        if (afterMarker !== marker) removeEmptyCaretMarker(marker);
        return true;
    }
    setCaretAtNode(marker, marker.textContent.length);
    return false;
}

function isSentinelBeforeChip(marker, editor) {
    const next = adjacentLeaf(marker, editor, "forward");
    return Boolean(findChipAcrossWhitespace(next, editor, "forward")?.chip);
}

function backspaceBeforeChip(editor, node) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    const marker = range.startContainer;
    if (!editor.contains(marker) || !isCaretSentinelText(marker) || !isSentinelBeforeChip(marker, editor)) return false;
    if (deletePreviousVisibleCharBeforeOffset(marker, range.startOffset)) return true;
    const previous = findPreviousContentFromSentinel(marker, editor);
    if (!previous.node) {
        if (isSentinelBeforeChip(marker, editor)) setCaretAtNode(marker, marker.textContent.length);
        else if (marker.textContent === CARET_SENTINEL) marker.remove();
        closeMentionMenu(node);
        return true;
    }
    if (previous.node.nodeType === Node.TEXT_NODE) deleteLastVisibleChar(previous.node);
    else if (isMentionChip(previous.node)) previous.node.remove();
    else if (previous.node.nodeType === Node.ELEMENT_NODE && previous.node.tagName === "BR") previous.node.remove();
    else return false;
    for (const item of previous.skipped) item.remove?.();
    setCaretAtNode(marker, marker.textContent.length);
    closeMentionMenu(node);
    return true;
}

function backspaceAtLooseSentinel(editor, node) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    const marker = range.startContainer;
    if (!editor.contains(marker) || !isCaretSentinelText(marker) || isSentinelBeforeChip(marker, editor)) return false;
    if (deletePreviousVisibleCharBeforeOffset(marker, range.startOffset)) return true;
    const previous = findPreviousContentFromSentinel(marker, editor);
    if (!previous.node || (previous.node.nodeType === Node.ELEMENT_NODE && previous.node.tagName === "BR")) return false;
    if (previous.node.nodeType === Node.TEXT_NODE) deleteLastVisibleChar(previous.node);
    else if (isMentionChip(previous.node)) previous.node.remove();
    else return false;
    for (const item of previous.skipped) item.remove?.();
    setCaretAtNode(marker, marker.textContent.length);
    closeMentionMenu(node);
    return true;
}

function deleteLineBreakNearCaret(editor, node, direction) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return false;
    const scan = getDeletionScanStart(range, editor, direction);
    if (!scan) return false;
    const found = findLineBreakAcrossWhitespace(scan.start, editor, direction);
    if (!found?.breakNode) return false;
    const marker = makeCaretSentinel();
    found.breakNode.parentNode?.insertBefore(marker, found.breakNode);
    found.breakNode.remove();
    for (const item of found.skipped) item.remove?.();
    removeSpacerText(scan.spacer, scan.offset, direction);
    placeCaretAfterPreviousContent(marker, editor);
    closeMentionMenu(node);
    return true;
}

function blockNativeSentinelDeletion(editor) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    const marker = range.startContainer;
    if (!editor.contains(marker) || !isCaretSentinelText(marker)) return false;
    if (stripCaretSentinels(marker.textContent || "") !== "") return false;
    const previous = adjacentLeaf(marker, editor, "backward");
    const next = adjacentLeaf(marker, editor, "forward");
    return Boolean(
        findChipAcrossWhitespace(previous, editor, "backward")?.chip
        || findChipAcrossWhitespace(next, editor, "forward")?.chip
    );
}

function deleteChipNearCaret(editor, node, direction) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount || !selection.isCollapsed) return false;
    const range = selection.getRangeAt(0);
    const editorNode = range.startContainer;
    if (!editor.contains(editorNode)) return false;
    const directChip = editorNode.nodeType === Node.ELEMENT_NODE
        ? editorNode.closest?.(".h3-mention-chip")
        : editorNode.parentElement?.closest?.(".h3-mention-chip");
    if (directChip && editor.contains(directChip)) {
        const marker = removeMentionChip(directChip, direction);
        setCaretAtNode(marker, marker.textContent.length);
        closeMentionMenu(node);
        return true;
    }
    const scan = getDeletionScanStart(range, editor, direction);
    if (!scan) return false;
    const found = findChipAcrossWhitespace(scan.start, editor, direction);
    if (!found?.chip) return false;
    const marker = removeMentionChip(found.chip, direction);
    for (const item of found.skipped) item.remove?.();
    removeSpacerText(scan.spacer, scan.offset, direction);
    setCaretAtNode(marker, marker.textContent.length);
    closeMentionMenu(node);
    return true;
}

function insertEditorLineBreak(editor) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount) return false;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return false;
    range.deleteContents();
    const br = document.createElement("br");
    const marker = document.createTextNode("\u200B");
    const fragment = document.createDocumentFragment();
    fragment.append(br, marker);
    range.insertNode(fragment);
    const caret = document.createRange();
    caret.setStart(marker, marker.textContent.length);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
    return true;
}

function insertPlainText(editor, text) {
    if (document.execCommand?.("insertText", false, text)) return;
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStartAfter(node);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
}

function pastedMentionCandidates(node) {
    if (!isReferenceMode(node)) return [];
    const labels = {
        image: ["\u56fe\u7247", "Image", "image", "Picture", "picture"],
        video: ["\u89c6\u9891", "Video", "video"],
        audio: ["\u97f3\u9891", "Audio", "audio"],
    };
    const candidates = [];
    const seen = new Set();
    for (const option of mentionOptions(node)) {
        const aliases = new Set();
        if (option.fullLabel) aliases.add(`@${option.fullLabel}`);
        if (option.token) aliases.add(option.token);
        for (const prefix of labels[option.type] || []) {
            aliases.add(`@${prefix}${option.ordinal}`);
            aliases.add(`@${prefix} ${option.ordinal}`);
        }
        for (const raw of aliases) {
            const value = String(raw || "");
            const key = value.toLocaleLowerCase();
            if (!value || seen.has(key)) continue;
            seen.add(key);
            candidates.push({ raw: value, option });
        }
    }
    return candidates.sort((left, right) => right.raw.length - left.raw.length);
}

function pastedOfficialMediaTagMatch(node, value, cursor) {
    if (!isReferenceMode(node)) return null;
    const match = String(value || "").slice(cursor).match(/^<\s*(picture|video|audio)\s*(\d+)\s*>/i);
    if (!match) return null;
    const type = match[1].toLowerCase() === "picture" ? "image" : match[1].toLowerCase();
    const ordinal = Number(match[2]);
    if (!Number.isFinite(ordinal) || ordinal <= 0) return null;
    const live = mentionOptions(node);
    const resolved = live.find((option) => option.type === type && Number(option.ordinal) === ordinal);
    const tag = type === "image" ? `<Picture ${ordinal}>` : type === "video" ? `<Video ${ordinal}>` : `<Audio ${ordinal}>`;
    const fallbackLabel = `${LABELS[type] || type}${ordinal}`;
    return {
        raw: match[0],
        option: resolved || {
            type,
            tag,
            token: `@${fallbackLabel}`,
            label: fallbackLabel,
            fullLabel: fallbackLabel,
            ordinal,
            referenceMode: referenceMentionMode(node),
            sourceId: null,
            sourceSlot: 0,
            previewUrl: "",
            unresolved: true,
            pending: true,
        },
    };
}

function appendPastedText(fragment, text) {
    let last = null;
    String(text || "").split("\n").forEach((part, index) => {
        if (index) {
            last = document.createElement("br");
            fragment.append(last);
        }
        if (part) {
            last = document.createTextNode(part);
            fragment.append(last);
        }
    });
    return last;
}

function insertTextWithMentionChips(node, editor, text) {
    const selection = window.getSelection?.();
    if (!selection || !selection.rangeCount || !editor.contains(selection.anchorNode)) return false;
    const range = selection.getRangeAt(0);
    const value = String(text || "");
    if (!value) return false;
    const candidates = pastedMentionCandidates(node);
    range.deleteContents();
    const fragment = document.createDocumentFragment();
    let plainStart = 0;
    let cursor = 0;
    while (cursor < value.length) {
        const match = pastedOfficialMediaTagMatch(node, value, cursor)
            || candidates.find((candidate) => value.slice(cursor, cursor + candidate.raw.length).toLocaleLowerCase() === candidate.raw.toLocaleLowerCase());
        if (!match) {
            cursor += 1;
            continue;
        }
        if (plainStart < cursor) appendPastedText(fragment, value.slice(plainStart, cursor));
        fragment.append(document.createTextNode(CARET_SENTINEL));
        fragment.append(makeMentionChip(match.option));
        fragment.append(document.createTextNode(CARET_SENTINEL));
        cursor += match.raw.length;
        plainStart = cursor;
    }
    if (plainStart < value.length) appendPastedText(fragment, value.slice(plainStart));
    const caretMarker = document.createTextNode(CARET_SENTINEL);
    fragment.append(caretMarker);
    range.insertNode(fragment);
    const caret = document.createRange();
    caret.setStart(caretMarker, caretMarker.textContent.length);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
    return true;
}

function ensurePromptEditor(node) {
    if (node.__h3Editor) {
        preparePromptEditorForUndo(node.__h3Editor);
        return;
    }
    if (typeof document === "undefined" || typeof node.addDOMWidget !== "function") return;
    // A workflow tab can deactivate and reactivate the same node instance.
    // `onRemoved` clears the DOM editor, but older builds left its DOM widget
    // in `node.widgets`. Adding another one on every activation makes ComfyUI
    // allocate the editor row repeatedly and the node grows on each tab switch.
    removePromptEditorWidgets(node);
    ensurePromptUndoRedoShield();
    patchLiteGraphPromptProcessKey();
    const widget = getWidget(node, "prompt");
    if (!widget) return;
    hideOriginalPromptWidget(widget);
    const wrap = document.createElement("div");
    wrap.className = "h3-prompt-editor-wrap";
    wrap.style.minHeight = "0px";
    applyNativeEditorTheme(wrap);
    const editor = document.createElement("div");
    editor.className = "comfy-multiline-input h3-prompt-editor";
    editor.dataset.feihouNodeId = String(node.id ?? "");
    editor.contentEditable = "true";
    preparePromptEditorForUndo(editor);
    editor.__h3PromptNode = node;
    editor.tabIndex = 0;
    editor.setAttribute("role", "textbox");
    editor.setAttribute("aria-label", "prompt");
    editor.dataset.placeholder = isReferenceMode(node) ? TEXT.referencePromptPlaceholder : TEXT.promptPlaceholder;
    editor.spellcheck = false;
    const editorTools = document.createElement("div");
    editorTools.className = "h3-prompt-editor-tools";
    const optimizerStatus = document.createElement("div");
    optimizerStatus.className = "h3-prompt-editor-status";
    optimizerStatus.hidden = true;
    optimizerStatus.setAttribute("role", "status");
    optimizerStatus.setAttribute("aria-live", "polite");
    const optimizerStatusSpinner = document.createElement("span");
    optimizerStatusSpinner.className = "h3-prompt-editor-status-spinner";
    const optimizerStatusText = document.createElement("span");
    optimizerStatus.append(optimizerStatusSpinner, optimizerStatusText);
    const viewButton = document.createElement("button");
    viewButton.type = "button";
    viewButton.className = "h3-prompt-editor-tool h3-prompt-editor-view-toggle";
    viewButton.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        event.stopPropagation();
    });
    viewButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        togglePromptView(node);
    });
    const optimizeButton = document.createElement("button");
    optimizeButton.type = "button";
    optimizeButton.className = "h3-prompt-editor-tool h3-prompt-editor-optimize";
    optimizeButton.textContent = "\u2726";
    optimizeButton.addEventListener("pointerdown", (event) => {
        event.preventDefault();
        event.stopPropagation();
    });
    optimizeButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        optimizePromptFromEditor(node);
    });
    editorTools.append(optimizeButton, viewButton);
    editor.addEventListener("beforeinput", (event) => {
        if (isRawPromptMode(node)) {
            node.__h3DialogueHashHandled = false;
            return;
        }
        if (node.__h3DialogueHashHandled) {
            node.__h3DialogueHashHandled = false;
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            return;
        }
        if (event.inputType === "insertText" && event.data === "#" && insertDialogueBlockAtSelection(node, editor)) {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            syncPromptFromEditor(node);
            pushPromptHistory(node);
            return;
        }
        if (isReferenceMode(node) && event.data === "@") setTimeout(() => syncMentionMenuToCaret(node, editor), 0);
    });
    editor.addEventListener("input", (event) => {
        const raw = isRawPromptMode(node);
        if (raw) node.__h3RawPromptNeedsSync = true;
        syncPromptFromEditor(node);
        if (event?.isComposing || event?.inputType === "insertCompositionText" || node.__h3PromptComposing) {
            if (!raw) syncMentionMenuToCaret(node, editor);
            return;
        }
        pushPromptHistory(node);
        if (raw) {
            closeMentionMenu(node);
            return;
        }
        syncMentionMenuToCaret(node, editor);
    });
    editor.addEventListener("compositionstart", () => {
        node.__h3PromptComposing = true;
    });
    editor.addEventListener("compositionend", () => {
        node.__h3PromptComposing = false;
        if (isRawPromptMode(node)) node.__h3RawPromptNeedsSync = true;
        syncPromptFromEditor(node);
        pushPromptHistory(node);
    });
    editor.addEventListener("focus", () => {
        activePromptNode = node;
        applyNativeEditorTheme(wrap);
        // Focusing the editor must not open the picker by itself. It should only
        // appear when the caret is actually inside a freshly typed @ query.
        if (isRawPromptMode(node)) closeMentionMenu(node);
        else syncMentionMenuToCaret(node, editor);
    });
    editor.addEventListener("pointerdown", () => {
        activePromptNode = node;
    }, true);
    editor.addEventListener("keyup", (event) => {
        if (isRawPromptMode(node) || !isReferenceMode(node) || ["ArrowUp", "ArrowDown", "Enter", "Escape", "Tab"].includes(event.key)) return;
        syncMentionMenuToCaret(node, editor);
        event.stopPropagation();
    });
    editor.addEventListener("keydown", (event) => {
        if (isPromptUndoRedoEvent(event)) {
            handlePromptHistoryKeydown(node, event);
        }
    }, true);
    editor.addEventListener("keydown", (event) => {
        const key = String(event.key || "").toLowerCase();
        // Ctrl+Enter is ComfyUI's Queue Prompt: store the text and let the key
        // reach ComfyUI instead of inserting a line break.
        if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
            closeMentionMenu(node);
            syncPromptFromEditor(node);
            return;
        }
        if ((event.ctrlKey || event.metaKey) && key === "s") {
            syncPromptFromEditor(node);
            event.preventDefault();
            return;
        }
        const raw = isRawPromptMode(node);
        if (raw) closeMentionMenu(node);
        if (!raw && handleMentionMenuKeydown(node, event)) {
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (!raw && event.key === "#" && !event.ctrlKey && !event.metaKey && !event.altKey && insertDialogueBlockAtSelection(node, editor)) {
            event.preventDefault();
            event.stopPropagation();
            node.__h3DialogueHashHandled = true;
            setTimeout(() => { node.__h3DialogueHashHandled = false; }, 0);
            syncPromptFromEditor(node);
            pushPromptHistory(node);
            return;
        }
        const dialogue = dialogueBlockAtSelection(editor);
        if (event.key === "Enter" && dialogue && !event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
            exitDialogueBlock(node, editor, dialogue);
            syncPromptFromEditor(node);
            pushPromptHistory(node);
            return;
        }
        if (event.key === "Enter" && dialogue && event.shiftKey && insertEditorLineBreak(editor)) {
            event.preventDefault();
            event.stopPropagation();
            syncPromptFromEditor(node);
            pushPromptHistory(node);
            return;
        }
        if (event.key === "Backspace" && (
            backspaceDialogueBoundary(editor, node)
            || deleteLineBreakNearCaret(editor, node, "backward")
            || deleteChipNearCaret(editor, node, "backward")
            || backspaceBeforeChip(editor, node)
            || backspaceAtLooseSentinel(editor, node)
            || blockNativeSentinelDeletion(editor)
        )) {
            event.preventDefault();
            syncPromptFromEditor(node);
            pushPromptHistory(node);
        } else if (event.key === "Delete" && deleteChipNearCaret(editor, node, "forward")) {
            event.preventDefault();
            syncPromptFromEditor(node);
            pushPromptHistory(node);
        } else if (event.key === "Enter" && insertEditorLineBreak(editor)) {
            event.preventDefault();
            closeMentionMenu(node);
            syncPromptFromEditor(node);
            pushPromptHistory(node);
        } else if (event.key === "Escape") {
            closeMentionMenu(node);
        }
        event.stopPropagation();
    });
    editor.addEventListener("paste", (event) => {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        const text = event.clipboardData?.getData("text/plain") || "";
        if (isRawPromptMode(node)) {
            insertPlainText(editor, text);
            node.__h3RawPromptNeedsSync = true;
            syncPromptFromEditor(node);
            pushPromptHistory(node);
            return;
        }
        insertTextWithMentionChips(node, editor, text);
        syncPromptFromEditor(node);
        pushPromptHistory(node);
        syncMentionMenuToCaret(node, editor);
    });
    editor.addEventListener("blur", () => {
        syncPromptFromEditor(node);
        setTimeout(() => {
            if (!node.__h3MentionMenu?.element?.matches?.(":hover")) closeMentionMenu(node);
        }, 160);
    });
    wrap.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
        if (!event.target?.closest?.(".h3-mention-chip")) closeMentionMenu(node);
    });
    const wheelHandler = (event) => {
        const editorFocused = document.activeElement === editor;
        const horizontal = Math.abs(event.deltaX || 0) > Math.abs(event.deltaY || 0);
        const maxScrollTop = Math.max(0, editor.scrollHeight - editor.clientHeight);
        const lineHeight = parseFloat(getComputedStyle(editor).lineHeight) || 16;
        const deltaY = event.deltaMode === 1
            ? event.deltaY * lineHeight
            : event.deltaMode === 2
                ? event.deltaY * editor.clientHeight
                : event.deltaY;
        if (!editorFocused) {
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            app.canvas?.processMouseWheel?.(event);
            return;
        }
        if (!event.ctrlKey && !horizontal && maxScrollTop > 0 && deltaY) {
            const next = Math.max(0, Math.min(maxScrollTop, editor.scrollTop + deltaY));
            if (next !== editor.scrollTop) {
                editor.scrollTop = next;
                event.preventDefault();
                event.stopPropagation();
                event.stopImmediatePropagation?.();
                return;
            }
        }
        if (!event.ctrlKey && !horizontal && maxScrollTop > 0) {
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        app.canvas?.processMouseWheel?.(event);
    };
    editor.addEventListener("wheel", wheelHandler, { passive: false, capture: true });
    wrap.addEventListener("wheel", wheelHandler, { passive: false });
    wrap.append(editor, optimizerStatus, editorTools);
    node.__h3Editor = editor;
    node.__h3EditorWrap = wrap;
    node.__h3PromptEditorTools = editorTools;
    node.__h3PromptViewButton = viewButton;
    node.__h3PromptOptimizeButton = optimizeButton;
    node.__h3PromptOptimizerStatus = optimizerStatus;
    node.__h3PromptOptimizerStatusText = optimizerStatusText;
    syncPromptExternalConnectionState(node);
    renderEditorFromNode(node);
    syncPromptOptimizerButton(node);
    resetPromptHistory(node);
    const workbench = node.__feihouMediaWorkbench;
    if (!workbench) {
        restoreOriginalPromptWidget(widget);
        wrap.remove();
        node.__h3Editor = null;
        node.__h3EditorWrap = null;
        node.__h3PromptEditorTools = null;
        node.__h3PromptViewButton = null;
        node.__h3PromptOptimizeButton = null;
        return;
    }
    // Gallery and prompt deliberately share one DOM widget. New ComfyUI
    // layouts distribute height per DOM widget, so separate widgets can leave
    // blank space or overlap while their inner content scales.
    workbench.append(wrap);
    if (isLiteNode(node)) {
        optimizeButton.style.display = "none";
        ensureLiteBar(node);
    }
    node.__h3DomWidget = null;
    syncEditorMode(node);
    syncEmbeddedMediaResponsiveLayout(node, { resetBaseline: true });
    repairNodeLayout(node);
}

// Used only for a connected production-pack preview. Backend execution also
// applies the socket payload, so queueing multiple shots cannot race this UI.
function productionFallbackValues(node) {
    node.properties ||= {};
    const state = node.properties.feihou_h3_production_preview ||= { fallback: {}, shown: {} };
    delete state.fallback.resolution;
    delete state.fallback.width;
    delete state.fallback.height;
    for (const name of ["fps", "aspect_ratio"]) {
        const current = getWidgetValue(node, name);
        // A manual edit after a preview deliberately becomes the new fallback.
        // `shown` is empty when the node was saved by an older build (or by a
        // preview that never completed), and a stale fallback would then keep
        // overwriting the user's own choice on every queued shot.
        const applied = Object.hasOwn(state.shown, name) ? state.shown[name] : undefined;
        if (!Object.hasOwn(state.fallback, name) || applied === undefined || current !== applied) {
            state.fallback[name] = current;
        }
    }
    return state.fallback;
}

export function applyProductionShotPreview(node, shot) {
    if (!isTarget(node) || !shot?.media || !shot?.params) return;
    node.properties ||= {};
    // Show the shot's media where this node keeps its gallery: its own for the
    // main node, the connected Media node for Setup (as the main node did).
    const mediaStore = mediaStoreNode(node);
    if (mediaStore) {
        mediaStore.properties ||= {};
        mediaStore.properties[EMBEDDED_MEDIA_PROP] = shot.media.map((item) => ({ ...item }));
    }
    const params = { ...productionFallbackValues(node), ...shot.params };
    delete params.resolution;
    delete params.width;
    delete params.height;
    for (const [name, value] of Object.entries(params)) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        widget.value = name === "audio_duration_auto" ? durationAlignment(value) : value;
        if (widget._state) widget._state.value = widget.value;
    }
    node.properties.feihou_h3_production_preview.shown = Object.fromEntries(
        ["fps", "resolution", "aspect_ratio"].map((name) => [name, getWidgetValue(node, name)]));
    ensureEmbeddedMedia(node);
    setPromptFromOptimizedText(node, shot.prompt);
    syncModeWidgets(node, { adjustHeight: false });
    renderEmbeddedMediaGallery(node);
    if (mediaStore && mediaStore !== node) {
        ensureEmbeddedMedia(mediaStore);
        renderEmbeddedMediaGallery(mediaStore);
        refreshVueNodeWidgets(mediaStore);
        mediaStore.setDirtyCanvas?.(true, true);
    }
    renderEditorFromNode(node, true);
    refreshVueNodeWidgets(node);
    node.setDirtyCanvas?.(true, true);
}

function installPromptEditorSoon(node) {
    if (!node || node.__h3PromptInstallPending || node.__h3PromptInstallRetry || node.__h3Editor) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (now < (Number(node.__h3PromptInstallNextAt) || 0)) return;
    node.__h3PromptInstallPending = true;
    const run = () => {
        node.__h3PromptInstallPending = false;
        ensurePromptEditor(node);
        if (node.__h3Editor) {
            if (restorePromptEditorStableSize(node)) repairNodeLayout(node);
            node.__h3PromptInstallAttempts = 0;
            node.__h3PromptInstallNextAt = 0;
            return;
        }
        const attempts = Math.min(8, (Number(node.__h3PromptInstallAttempts) || 0) + 1);
        const delay = Math.min(2000, 120 * (2 ** Math.min(attempts - 1, 4)));
        node.__h3PromptInstallAttempts = attempts;
        node.__h3PromptInstallNextAt = (typeof performance !== "undefined" ? performance.now() : Date.now()) + delay;
        node.__h3PromptInstallRetry = setTimeout(() => {
            node.__h3PromptInstallRetry = null;
            installPromptEditorSoon(node);
        }, delay);
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 0);
}

function removePromptEditorWidgets(node) {
    if (!Array.isArray(node?.widgets)) return false;
    const stale = node.widgets.filter((widget) =>
        widget === node.__h3DomWidget || String(widget?.name || "") === "h3_prompt_mentions"
    );
    if (!stale.length) return false;
    for (const widget of stale) {
        try { widget.element?.remove?.(); } catch { /* Already detached. */ }
    }
    const next = node.widgets.filter((widget) => !stale.includes(widget));
    node.widgets = next;
    if (Array.isArray(node._widgets)) node._widgets = next;
    node.__h3DomWidget = null;
    node._widgetSlotsDirty = true;
    refreshVueNodeWidgets(node);
    return true;
}

function updatePromptEditor(node) {
    if (!node.__h3Editor) {
        installPromptEditorSoon(node);
        return;
    }
    const editor = node.__h3Editor;
    if (!editor) return;
    preparePromptEditorForUndo(editor);
    syncEditorMode(node);
}

function isTransportInputName(name) {
    return /^media$/i.test(String(name || ""))
        || /^media_[0-9]+$/i.test(String(name || ""))
        || /^media_type_[0-9]+$/i.test(String(name || ""))
        || /^media_trim_[0-9]+$/i.test(String(name || ""))
        || /^media_opts_[0-9]+$/i.test(String(name || ""))
        || /^prompt_optimizer_applied$/i.test(String(name || ""))
        || /^second_sampling_output_connected$/i.test(String(name || ""));
}

function removeInputSlot(node, index) {
    const input = node?.inputs?.[index];
    if (!input) return false;
    if (input.link != null) {
        try {
            node.disconnectInput?.(index);
        } catch {
            // Ignore and fall through to hard removal.
        }
        if (input.link != null) {
            try {
                node.graph?.removeLink?.(input.link);
            } catch {
                // Ignore - the slot is going away either way.
            }
            input.link = null;
        }
    }
    if (typeof node.removeInput === "function") node.removeInput(index);
    else node.inputs.splice(index, 1);
    return true;
}

function pruneTransportInputs(nodeData) {
    const sections = [nodeData?.input?.required, nodeData?.input?.optional];
    let changed = false;
    for (const section of sections) {
        if (!section || typeof section !== "object") continue;
        for (const name of Object.keys(section)) {
            if (!isTransportInputName(name)) continue;
            delete section[name];
            changed = true;
        }
    }
    if (Array.isArray(nodeData?.inputs)) {
        nodeData.inputs = nodeData.inputs.filter((input) => !isTransportInputName(input?.name));
        changed = true;
    }
    return changed;
}

function pruneTransportInputsFromNode(node, { requestLayout = true, force = false } = {}) {
    if (!node || (!force && !isTarget(node))) return false;
    let changed = false;
    if (Array.isArray(node.inputs)) {
        for (let index = node.inputs.length - 1; index >= 0; index -= 1) {
            const input = node.inputs[index];
            const name = String(input?.name || "");
            if (!isTransportInputName(name)) continue;
            if (/^media_\d+$/i.test(name) && input.link != null) {
                convertNativeMediaConnection(node, index);
            }
            removeInputSlot(node, index);
            changed = true;
        }
    }
    if (Array.isArray(node.widgets)) {
        const stale = node.widgets.filter((widget) => isTransportInputName(widget?.name));
        if (stale.length) {
            for (const widget of stale) {
                try { widget.element?.remove?.(); } catch { /* Already detached. */ }
            }
            node.widgets = node.widgets.filter((widget) => !stale.includes(widget));
            if (Array.isArray(node._widgets)) {
                node._widgets = node._widgets.filter((widget) => !stale.includes(widget));
            }
            refreshVueNodeWidgets(node);
            changed = true;
        }
    }
    if (changed) {
        node._widgetSlotsDirty = true;
        app.graph?.change?.();
        node.setDirtyCanvas?.(true, true);
        app.graph?.setDirtyCanvas?.(true, true);
        if (requestLayout) repairNodeLayout(node);
    }
    return changed;
}

function setConfiguredWidgetValue(node, name, value) {
    const widget = getWidget(node, name);
    if (!widget || value === undefined) return;
    widget.value = value;
    if (widget._state) widget._state.value = value;
}

function bindPromptOptimizerWidgetCallbacks(node) {
    const names = ["prompt_optimizer_enabled", "prompt_optimizer_provider", "prompt_optimizer_scene_guide"];
    for (const name of names) {
        const widget = getWidget(node, name);
        if (!widget || widget.__h3PromptOptimizerCallbackBound) continue;
        widget.__h3PromptOptimizerCallbackBound = true;
        const original = widget.callback;
        widget.callback = (value) => {
            original?.call(widget, value);
            if (name === "prompt_optimizer_scene_guide") widget.value = isChineseComfyLocale()
                ? (PROMPT_GUIDES.find((item) => item.value === canonicalPromptGuide(value))?.zh || value)
                : (PROMPT_GUIDES.find((item) => item.value === canonicalPromptGuide(value))?.en || value);
            if (name === "prompt_optimizer_provider") {
                const serviceValue = canonicalPromptProvider(value);
                widget.value = promptOptimizerServiceEntries().find((item) => item.value === serviceValue)?.label || value;
            }
            syncModeWidgets(node);
            syncPromptOptimizerButton(node);
            node.setDirtyCanvas?.(true, true);
            app.graph?.change?.();
        };
    }
}

function repairConfiguredWidgetValues(node, info) {
    const raw = Array.isArray(info?.widgets_values) ? [...info.widgets_values] : [];
    if (!raw.length) return;

    const defaults = {
        mode: MODE_IMAGE,
        prompt: "",
        resolution: "480P",
        aspect_ratio: "16:9",
        width: 1344,
        height: 768,
        audio_duration_auto: "off",
        seconds: 10,
        advanced: false,
        force_offload: false,
        low_vram_streamed_attention: false,
        reference_text_only: false,
        fps: 24,
        keyframe_role: KEYFRAME_FIRST,
        ref_image_size: REF_IMAGE_DEFAULT,
        reference_mention_mode: "index",
        prompt_optimizer_enabled: false,
        prompt_optimizer_provider: "",
        prompt_optimizer_scene_guide: "none",
    };
    // This sequence is the backend INPUT_TYPES order and must also be the
    // serialized widgets_values order.  Do not derive it from `defaults`:
    // force-offload/low-VRAM are intentionally grouped in the defaults above
    // but live after the prompt-optimizer fields in the node definition.
    const names = [
        "mode", "prompt", "resolution", "aspect_ratio", "width", "height",
        "audio_duration_auto", "seconds", "advanced", "fps", "keyframe_role",
        "ref_image_size", "reference_mention_mode", "prompt_optimizer_enabled",
        "prompt_optimizer_provider", "prompt_optimizer_scene_guide",
        "force_offload", "low_vram_streamed_attention",
        "reference_text_only",
    ];
    const values = raw;
    // Embedded gallery and rich prompt editor DOM widgets serialize null
    // placeholders. Remove the gallery placeholder before applying the older
    // prompt-placeholder migration below.
    const resolutionAfterDomWidgets = canonicalOption("resolution", values[4]);
    if (values[1] == null && values[3] == null
        && Object.prototype.hasOwnProperty.call(OPTION_DEFS.resolution, resolutionAfterDomWidgets)) {
        values.splice(1, 1);
    }
    // Some ComfyUI workflow versions serialize an extra null placeholder
    // after the prompt widget. Remove it before restoring the named rows so
    // resolution, dimensions, duration, and the advanced values stay aligned.
    const resolutionAt = canonicalOption("resolution", values[2]);
    const nextResolution = canonicalOption("resolution", values[3]);
    const hasResolution = Object.prototype.hasOwnProperty.call(OPTION_DEFS.resolution, resolutionAt);
    const hasShiftedResolution = Object.prototype.hasOwnProperty.call(OPTION_DEFS.resolution, nextResolution);
    if (!hasResolution && hasShiftedResolution) values.splice(2, 1);

    // Versions that exposed the API-settings toggle serialized two extra rows
    // before FPS: [settings boolean, prompt scheme]. Remove only the obsolete
    // API row and move the prompt scheme to its new, final widget position.
    if (typeof values[8] === "boolean" && typeof values[9] === "string" && values.length >= 14) {
        const legacyPromptGuide = values[9];
        values.splice(8, 2);
        values[12] = legacyPromptGuide;
    }
    // Earlier workflows did not have an explicit enable switch.  Add it ahead
    // of the selected API/model and keep optimization safely disabled.
    if (values.length <= 14) values.splice(12, 0, false);
    // v1.4 adds an always-visible toggle immediately above Seconds. Old
    // workflows have a numeric Seconds value in slot 6, so insert the safe
    // disabled default only when that slot is not already an alignment value.
    const alignmentValue = values[6];
    const isAlignmentValue = typeof alignmentValue === "boolean"
        || (typeof alignmentValue === "string"
            && (durationAlignment(alignmentValue) !== "off"
                || ["off", "none", "false", "0", "关闭", "关闭对齐"].includes(alignmentValue.trim().toLowerCase())));
    if (!isAlignmentValue) values.splice(6, 0, "off");

    // v1.4.0 briefly wrote the final nine values in defaults-object order:
    // force offload, low VRAM, FPS, keyframe, reference size, mention mode,
    // optimizer switch, provider, guide. Restore that malformed sequence once
    // before reading it with the real backend INPUT_TYPES order.
    const malformedV140Order = typeof values[9] === "boolean"
        && typeof values[10] === "boolean"
        && Number.isFinite(Number(values[11]))
        && [KEYFRAME_FIRST, KEYFRAME_LAST].includes(canonicalOption("keyframe_role", values[12]));
    if (malformedV140Order) {
        const malformed = values.slice(9, 18);
        values.splice(9, 9,
            malformed[2], malformed[3], malformed[4], malformed[5], malformed[6],
            malformed[7], malformed[8], malformed[0], malformed[1],
        );
    }

    // Migrate the brief two-switch build without enabling text-only by mistake.
    if (typeof values[19] === "boolean") values.splice(18, 1);

    const normalized = {
        mode: Object.prototype.hasOwnProperty.call(OPTION_DEFS.mode, canonicalOption("mode", values[0]))
            ? canonicalOption("mode", values[0]) : defaults.mode,
        prompt: typeof values[1] === "string" ? values[1] : defaults.prompt,
        resolution: Object.prototype.hasOwnProperty.call(OPTION_DEFS.resolution, canonicalOption("resolution", values[2]))
            ? canonicalOption("resolution", values[2]) : defaults.resolution,
        aspect_ratio: Object.prototype.hasOwnProperty.call(OPTION_DEFS.aspect_ratio, canonicalOption("aspect_ratio", values[3]))
            ? canonicalOption("aspect_ratio", values[3]) : defaults.aspect_ratio,
        width: Number.isFinite(Number(values[4])) ? Number(values[4]) : defaults.width,
        height: Number.isFinite(Number(values[5])) ? Number(values[5]) : defaults.height,
        audio_duration_auto: durationAlignment(values[6]),
        seconds: Number.isFinite(Number(values[7]))
            ? Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Number(values[7])))
            : defaults.seconds,
        advanced: asBoolean(values[8], defaults.advanced),
        force_offload: asBoolean(values[16], defaults.force_offload),
        low_vram_streamed_attention: asBoolean(values[17], defaults.low_vram_streamed_attention),
        reference_text_only: asBoolean(values[18], defaults.reference_text_only),
        fps: Number.isFinite(Number(values[9])) ? Number(values[9]) : defaults.fps,
        keyframe_role: Object.prototype.hasOwnProperty.call(OPTION_DEFS.keyframe_role, canonicalOption("keyframe_role", values[10]))
            ? canonicalOption("keyframe_role", values[10]) : defaults.keyframe_role,
        ref_image_size: Object.prototype.hasOwnProperty.call(OPTION_DEFS.ref_image_size, canonicalOption("ref_image_size", values[11]))
            ? canonicalOption("ref_image_size", values[11]) : defaults.ref_image_size,
        reference_mention_mode: Object.prototype.hasOwnProperty.call(OPTION_DEFS.reference_mention_mode, canonicalOption("reference_mention_mode", values[12]))
            ? canonicalOption("reference_mention_mode", values[12]) : defaults.reference_mention_mode,
        prompt_optimizer_enabled: asBoolean(values[13], defaults.prompt_optimizer_enabled),
        prompt_optimizer_provider: canonicalPromptProvider(values[14] ?? defaults.prompt_optimizer_provider),
        prompt_optimizer_scene_guide: canonicalPromptGuide(values[15] ?? defaults.prompt_optimizer_scene_guide),
    };
    for (const name of names) setConfiguredWidgetValue(node, name, normalized[name]);
    if (isCoreNode(node)) {
        // The optional plan socket is not a widget. Continuous controls are
        // appended only for Setup, preserving the main-node legacy array.
        const named = info?.widgets_values_named && typeof info.widgets_values_named === "object"
            ? info.widgets_values_named : {};
        CONTINUOUS_SETUP_WIDGET_NAMES.forEach((name, index) => {
            const rawValue = Object.prototype.hasOwnProperty.call(named, name)
                ? named[name]
                : values[names.length + index];
            if (rawValue !== undefined) setConfiguredWidgetValue(node, name, rawValue);
        });
        info.widgets_values = [
            ...names.map((name) => normalized[name]),
            ...CONTINUOUS_SETUP_WIDGET_NAMES.map((name) => getWidget(node, name)?.value ?? null),
        ];
    } else {
        info.widgets_values = names.map((name) => normalized[name]);
    }
}

function embeddedMediaCell(node, mediaType, ordinal) {
    return node.__feihouMediaGallery?.querySelector?.(
        `[data-media-type="${mediaType}"][data-ordinal="${ordinal}"]`,
    ) || null;
}

async function uploadEmbeddedMediaFile(node, mediaType, ordinal, file) {
    if (!file) return;
    const cell = embeddedMediaCell(node, mediaType, ordinal);
    cell?.classList?.add("is-uploading");
    const status = cell?.querySelector?.(".fh-h3-media-slot-status");
    if (status) status.textContent = TEXT.embeddedUploading;
    try {
        const body = new FormData();
        body.append("image", file, file.name || `${mediaType}_${ordinal}`);
        body.append("type", "input");
        const response = await api.fetchApi("/upload/image", { method: "POST", body });
        if (!response.ok) throw new Error(`Upload failed (${response.status})`);
        const uploaded = await response.json();
        if (!uploaded?.name) throw new Error("ComfyUI did not return an uploaded filename");
        setEmbeddedMedia(node, mediaType, ordinal, {
            filename: uploaded.name,
            subfolder: uploaded.subfolder || "",
            storage: uploaded.type || "input",
        });
    } catch (error) {
        notifyPromptOptimizer(error?.message || String(error));
        renderEmbeddedMediaGallery(node);
    } finally {
        embeddedMediaCell(node, mediaType, ordinal)?.classList?.remove("is-uploading");
    }
}

const EMBEDDED_MEDIA_EXTENSIONS = Object.freeze({
    image: /\.(png|jpe?g|webp|gif|bmp)$/i,
    video: /\.(mp4|webm|mov|mkv|avi|m4v)$/i,
    audio: /\.(mp3|wav|flac|ogg|m4a|aac|opus|mp4|webm|mov)$/i,
});

function embeddedMediaFileFits(mediaType, file) {
    const kind = String(file?.type || "").split("/")[0];
    if (kind) return kind === mediaType || (mediaType === "audio" && kind === "video");
    return EMBEDDED_MEDIA_EXTENSIONS[mediaType]?.test(String(file?.name || "")) || false;
}

// Several files dropped or picked at once fill this card and the ones after it,
// in file-name order (2 before 10, like the folder view); files past the last
// card are dropped.  A single file only replaces this card, as before.
async function uploadEmbeddedMediaFiles(node, mediaType, ordinal, fileList) {
    const files = Array.from(fileList || []).filter((file) => embeddedMediaFileFits(mediaType, file));
    if (files.length <= 1) {
        if (files[0] || fileList?.[0]) await uploadEmbeddedMediaFile(node, mediaType, ordinal, files[0] || fileList[0]);
        return;
    }
    files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    const targets = [];
    for (let slot = ordinal; slot <= EMBEDDED_MEDIA_LIMITS[mediaType]; slot += 1) {
        if (!embeddedMediaCell(node, mediaType, slot)?.classList?.contains("is-disabled")) targets.push(slot);
    }
    const placed = files.slice(0, targets.length);
    if (files.length > placed.length) {
        console.info(`[Easy H3] 拖入 ${files.length} 个文件，从卡片 ${ordinal} 起放得下 ${placed.length} 个，后面的 ${files.length - placed.length} 个已忽略`);
    }
    for (const [index, file] of placed.entries()) await uploadEmbeddedMediaFile(node, mediaType, targets[index], file);
}

function chooseEmbeddedMediaFile(node, mediaType, ordinal) {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = EMBEDDED_MEDIA_ACCEPT[mediaType] || "";
    input.style.display = "none";
    input.addEventListener("change", () => {
        const files = Array.from(input.files || []);
        input.remove();
        if (files.length) uploadEmbeddedMediaFiles(node, mediaType, ordinal, files);
    }, { once: true });
    document.body.append(input);
    input.click();
}

function createEmbeddedMediaSlot(node, mediaType, ordinal) {
    const cell = document.createElement("div");
    cell.className = `fh-h3-media-slot is-${mediaType}`;
    cell.dataset.mediaType = mediaType;
    cell.dataset.ordinal = String(ordinal);
    cell.tabIndex = 0;
    cell.setAttribute("role", "button");
    cell.addEventListener("pointerdown", (event) => event.stopPropagation());
    cell.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (Date.now() < (cell.__h3SuppressClickUntil || 0)) return;
        if (cell.classList.contains("is-disabled") || cell.classList.contains("is-uploading")) return;
        chooseEmbeddedMediaFile(node, mediaType, ordinal);
    });
    cell.addEventListener("keydown", (event) => {
        if (!["Enter", " "].includes(event.key) || cell.classList.contains("is-disabled")) return;
        event.preventDefault();
        event.stopPropagation();
        chooseEmbeddedMediaFile(node, mediaType, ordinal);
    });
    cell.addEventListener("dragstart", (event) => {
        if (!cell.classList.contains("has-media") || cell.classList.contains("is-disabled")) {
            event.preventDefault();
            return;
        }
        cell.__h3SuppressClickUntil = Date.now() + 350;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(EMBEDDED_MEDIA_REORDER_MIME, JSON.stringify({
            node_id: String(node.id ?? ""), media_type: mediaType, ordinal,
        }));
        cell.classList.add("is-reordering");
    });
    cell.addEventListener("dragend", () => {
        node.__feihouMediaGallery?.querySelectorAll?.(".is-reordering, .is-reorder-target, .is-dragover")
            .forEach((element) => element.classList.remove("is-reordering", "is-reorder-target", "is-dragover"));
    });
    cell.addEventListener("dragover", (event) => {
        if (cell.classList.contains("is-disabled")) return;
        const payload = embeddedMediaDragPayload(event);
        event.preventDefault();
        event.stopPropagation();
        if (payload) {
            if (payload.node_id === String(node.id ?? "") && payload.media_type === mediaType && payload.ordinal !== ordinal) cell.classList.add("is-reorder-target");
            return;
        }
        cell.classList.add("is-dragover");
    });
    cell.addEventListener("dragleave", () => cell.classList.remove("is-dragover", "is-reorder-target"));
    cell.addEventListener("drop", (event) => {
        cell.classList.remove("is-dragover", "is-reorder-target");
        if (cell.classList.contains("is-disabled")) return;
        const payload = embeddedMediaDragPayload(event);
        event.preventDefault();
        event.stopPropagation();
        if (payload) {
            if (payload.node_id === String(node.id ?? "") && payload.media_type === mediaType) reorderEmbeddedMedia(node, mediaType, payload.ordinal, ordinal);
            return;
        }
        const files = event.dataTransfer?.files;
        if (files?.length) uploadEmbeddedMediaFiles(node, mediaType, ordinal, files);
    });
    return cell;
}

function createEmbeddedMediaSection(node, mediaType, count, title) {
    const section = document.createElement("section");
    section.className = `fh-h3-media-section is-${mediaType}`;
    const heading = document.createElement("div");
    heading.className = "fh-h3-media-heading";
    heading.textContent = title;
    const grid = document.createElement("div");
    grid.className = `fh-h3-media-grid is-${mediaType}`;
    for (let ordinal = 1; ordinal <= count; ordinal += 1) {
        grid.append(createEmbeddedMediaSlot(node, mediaType, ordinal));
    }
    section.append(heading, grid);
    if (mediaType !== "image") section.append(createEmbeddedAudioTrimControls(node, mediaType));
    return section;
}

function stopEmbeddedAudioPreview(node) {
    const state = node?.__h3AudioTrimPlayback;
    if (!state) return;
    node.__h3AudioTrimPlayback = null;
    clearInterval(state.timer);
    try { state.audio.pause(); state.audio.removeAttribute("src"); state.audio.load(); } catch {}
    if (state.mediaType === "video") state.audio.remove();
    if (state.button?.isConnected) {
        state.button.textContent = "▶";
        state.button.title = TEXT.audioPreviewPlay;
        state.button.setAttribute("aria-label", TEXT.audioPreviewPlay);
    }
}

function playEmbeddedAudioTrim(node, ordinal, button, mediaType = "audio") {
    const active = node?.__h3AudioTrimPlayback;
    if (active?.ordinal === ordinal && active.mediaType === mediaType) {
        stopEmbeddedAudioPreview(node); return;
    }
    stopEmbeddedAudioPreview(node);
    const record = ensureEmbeddedMedia(node).find((item) => item.media_type === mediaType && item.ordinal === ordinal);
    if (!record) return;
    const [a, b] = normalizeAudioTrimRange(record.audio_trim).split("-", 2);
    const start = parseAudioTrimPart(a).seconds, end = parseAudioTrimPart(b).seconds;
    const audio = document.createElement(mediaType === "video" ? "video" : "audio");
    if (mediaType === "video") {
        audio.className = "fh-h3-media-preview";
        audio.style.zIndex = "2";
        audio.style.pointerEvents = "none";
        audio.playsInline = true;
        embeddedMediaCell(node, mediaType, ordinal)?.append(audio);
    }
    const state = { ordinal, mediaType, audio, button, end: 0, timer: null };
    node.__h3AudioTrimPlayback = state;
    button.textContent = "■";
    button.title = TEXT.audioPreviewStop;
    button.setAttribute("aria-label", TEXT.audioPreviewStop);
    const finish = () => { if (node.__h3AudioTrimPlayback === state) stopEmbeddedAudioPreview(node); };
    audio.addEventListener("loadedmetadata", async () => {
        if (node.__h3AudioTrimPlayback !== state) return;
        state.end = end > 0 ? Math.min(end, audio.duration) : audio.duration;
        if (!Number.isFinite(state.end) || state.end <= start) {
            notifyPromptOptimizer("截取起点超出素材时长，或范围无效 / Invalid media range");
            finish(); return;
        }
        audio.currentTime = start;
        try {
            await audio.play();
            if (node.__h3AudioTrimPlayback !== state) { audio.pause(); return; }
            state.timer = setInterval(() => { if (audio.currentTime >= state.end) finish(); }, 20);
        } catch (error) { notifyPromptOptimizer(error.message); finish(); }
    }, { once: true });
    audio.addEventListener("ended", finish, { once: true });
    audio.addEventListener("error", () => {
        if (node.__h3AudioTrimPlayback === state) notifyPromptOptimizer("素材预览加载失败 / Media preview failed");
        finish();
    }, { once: true });
    audio.preload = "metadata";
    audio.src = embeddedMediaViewUrl(record);
    audio.load();
}

function createEmbeddedAudioTrimControls(node, mediaType = "audio") {
    const wrap = document.createElement("div");
    wrap.className = "fh-h3-audio-trim-grid";
    wrap.title = TEXT.audioTrim;
    wrap.dataset.trimMediaType = mediaType;
    for (let ordinal = 1; ordinal <= EMBEDDED_MEDIA_LIMITS[mediaType]; ordinal += 1) {
        const control = document.createElement("div");
        control.className = "fh-h3-audio-trim-control";
        const input = document.createElement("input");
        input.type = "text";
        input.className = "fh-h3-audio-trim-input";
        input.dataset.audioTrimOrdinal = String(ordinal);
        input.dataset.trimMediaType = mediaType;
        input.placeholder = `${TEXT.audioTrimPlaceholder}-${TEXT.audioTrimPlaceholder}`;
        input.value = audioTrimForSlot(node, ordinal, mediaType);
        input.setAttribute("aria-label", `${TEXT.audioTrim} ${ordinal}`);
        input.title = TEXT.audioTrim;
        input.addEventListener("pointerdown", (event) => event.stopPropagation());
        input.addEventListener("keydown", (event) => event.stopPropagation());
        const commit = () => {
            input.value = setEmbeddedAudioTrim(node, ordinal, input.value, mediaType);
        };
        input.addEventListener("change", commit);
        input.addEventListener("blur", commit);
        const button = document.createElement("button");
        button.type = "button";
        button.className = "fh-h3-audio-preview-button";
        button.dataset.audioPreviewOrdinal = String(ordinal);
        button.dataset.trimMediaType = mediaType;
        button.textContent = "▶";
        button.title = TEXT.audioPreviewPlay;
        button.setAttribute("aria-label", TEXT.audioPreviewPlay);
        button.addEventListener("pointerdown", (event) => event.stopPropagation());
        button.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            playEmbeddedAudioTrim(node, ordinal, button, mediaType);
        });
        control.append(input, button);
        wrap.append(control);
    }
    return wrap;
}

function createVideoSettingsButton(node, ordinal, enabled) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "fh-h3-media-settings-button";
    button.textContent = TEXT.mediaSettings;
    button.disabled = !enabled;
    button.title = enabled ? TEXT.mediaSettings : TEXT.mediaSettingsEmpty;
    const record = ensureEmbeddedMedia(node).find((item) => item.media_type === "video" && item.ordinal === ordinal);
    button.classList.toggle("is-set", Boolean(record?.video_opts));
    for (const type of ["pointerdown", "mousedown", "dblclick"]) button.addEventListener(type, (event) => event.stopPropagation());
    button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const linked = linkedVideoSource(node, ordinal);
        if (linked) notifyLinkedVideoSettings(ordinal, linked);
        else if (enabled) openVideoSettings(node, ordinal, button);
    });
    return button;
}

// The node wired into the Media node's video_N socket, or null.  A linked
// video replaces card N, so the card's 媒体设置 would not reach it.
function linkedVideoSource(node, ordinal) {
    const host = isCoreNode(node) ? mediaHostNode(node) : isMediaNode(node) ? node : null;
    const input = (host?.inputs || []).find((item) => item?.name === `video_${ordinal}`);
    if (input?.link == null) return null;
    const graph = host.graph || app.graph;
    const link = getNativeGraphLink(graph, input.link);
    const originId = link?.origin_id ?? link?.originId;
    return (originId == null ? null : graph?.getNodeById?.(originId)) || { title: `video_${ordinal}` };
}

function notifyLinkedVideoSettings(ordinal, origin) {
    const source = String(origin?.title || origin?.type || `video_${ordinal}`);
    const detail = ZH_BROWSER
        ? `视频 ${ordinal} 是外接的（${source}），媒体设置对它不起作用。请在来源节点上设置：帧率（force_rate）、跳过前 X 帧（skip_first_frames）、读取帧上限（frame_load_cap）、尺寸（custom_width / custom_height）。`
        : `Video ${ordinal} is linked from ${source}; Media settings do not apply to it. Set frame rate, skipped frames, frame cap and size on that node.`;
    const toast = app.extensionManager?.toast;
    if (toast?.add) {
        toast.add({ severity: "info", summary: TEXT.mediaSettings, detail, life: 8000 });
        return;
    }
    globalThis.alert?.(detail);
}

function closeVideoSettings() {
    const open = globalThis.__feihouVideoSettings;
    globalThis.__feihouVideoSettings = null;
    if (!open) return;
    open.panel.remove();
    document.removeEventListener("pointerdown", open.outside, true);
    document.removeEventListener("keydown", open.escape, true);
}

// 「媒体设置」 popup of one video card.  Every change is stored at once; frame
// rate, frame cap, skipped frames and duration follow each other.
function openVideoSettings(node, ordinal, anchor) {
    closeVideoSettings();
    const find = () => ensureEmbeddedMedia(node).find((item) => item.media_type === "video" && item.ordinal === ordinal);
    const record = find();
    if (!record) return;
    const panel = document.createElement("div");
    panel.className = "fh-h3-video-settings";
    panel.addEventListener("pointerdown", (event) => event.stopPropagation());
    panel.addEventListener("wheel", (event) => event.stopPropagation(), { passive: true });
    const title = document.createElement("div");
    title.className = "fh-h3-video-settings-title";
    title.textContent = `${TEXT.mediaSettings} · ${ZH_BROWSER ? "视频" : "Video"} ${ordinal}`;
    const fileLine = document.createElement("div");
    fileLine.className = "fh-h3-video-settings-note";
    fileLine.textContent = embeddedMediaFilename(record);
    const sourceLine = document.createElement("div");
    sourceLine.className = "fh-h3-video-settings-note";
    sourceLine.textContent = ZH_BROWSER ? "正在读取原片信息…" : "Reading the source…";
    const rows = document.createElement("div");
    rows.className = "fh-h3-video-settings-rows";
    const field = (label, hint, control) => {
        const row = document.createElement("label");
        row.className = "fh-h3-video-settings-row";
        const name = document.createElement("span");
        name.textContent = label;
        const help = document.createElement("small");
        help.textContent = hint;
        row.append(name, control, help);
        rows.append(row);
        control.addEventListener("keydown", (event) => event.stopPropagation());
        return control;
    };
    const numberInput = (step) => {
        const input = document.createElement("input");
        input.type = "number";
        input.min = "0";
        input.step = String(step);
        return input;
    };
    const fps = field(ZH_BROWSER ? "帧率" : "Frame rate", ZH_BROWSER ? "0 = 原始帧率" : "0 = source rate", numberInput(1));
    fps.max = "120";
    const size = field(ZH_BROWSER ? "短边长" : "Short edge", ZH_BROWSER ? "默认 720P：超过才缩小，低于保持原尺寸" : "Default 720P: larger sources shrink, smaller ones stay as they are", document.createElement("select"));
    for (const value of VIDEO_SIZES) size.append(new Option(value, value));
    const cap = field(ZH_BROWSER ? "读取帧上限" : "Frame load cap", ZH_BROWSER ? "0 = 读到结尾" : "0 = to the end", numberInput(1));
    const skip = field(ZH_BROWSER ? "跳过前 X 帧" : "Skip first frames", ZH_BROWSER ? "按上面的帧率计" : "At the frame rate above", numberInput(1));
    const duration = field(ZH_BROWSER ? "时长" : "Duration", ZH_BROWSER ? "起-止，结束 00:00:000 = 到结尾" : "start-end; end 00:00:000 = to the end", document.createElement("input"));
    duration.type = "text";
    duration.placeholder = "00:00:000-00:00:000";
    const summary = document.createElement("div");
    summary.className = "fh-h3-video-settings-summary";
    const actions = document.createElement("div");
    actions.className = "fh-h3-video-settings-actions";
    const reset = document.createElement("button");
    reset.type = "button";
    reset.textContent = ZH_BROWSER ? "恢复默认" : "Reset";
    const done = document.createElement("button");
    done.type = "button";
    done.textContent = ZH_BROWSER ? "完成" : "Done";
    actions.append(reset, done);
    panel.append(title, fileLine, sourceLine, rows, summary, actions);

    let opts = normalizeVideoOpts(record.video_opts || DEFAULT_VIDEO_OPTS);
    if (!record.video_opts) {
        // First open: start from the card's time trim.
        const window = parseClockRange(record.audio_trim);
        if (window) opts = applyVideoChange(opts, window, videoProbe(record));
    }
    const show = () => {
        const probe = videoProbe(find() || record);
        fps.value = String(opts.fps);
        size.value = opts.size;
        cap.value = String(opts.cap);
        skip.value = String(opts.skip);
        if (document.activeElement !== duration) duration.value = formatClockRange(windowSeconds(opts, probe));
        const { fps: rate, frames, seconds } = describeWindow(opts, probe);
        summary.textContent = frames == null
            ? (ZH_BROWSER ? `按 ${rate} fps 读取` : `Read at ${rate} fps`)
            : (ZH_BROWSER ? `将读取 ${frames} 帧 ≈ ${seconds.toFixed(3)} 秒（${rate} fps）`
                : `Reads ${frames} frames ≈ ${seconds.toFixed(3)} s (${rate} fps)`);
    };
    const commit = (change) => {
        opts = applyVideoChange(opts, change, videoProbe(find() || record));
        setEmbeddedVideoOpts(node, ordinal, opts);
        anchor?.classList?.add("is-set");
        show();
    };
    fps.addEventListener("change", () => commit({ fps: Number(fps.value) }));
    size.addEventListener("change", () => commit({ size: size.value }));
    cap.addEventListener("change", () => commit({ cap: Number(cap.value) }));
    skip.addEventListener("change", () => commit({ skip: Number(skip.value) }));
    duration.addEventListener("change", () => {
        const window = parseClockRange(duration.value);
        if (window) commit(window); else show();
    });
    duration.addEventListener("blur", show);
    reset.addEventListener("click", () => {
        opts = normalizeVideoOpts(DEFAULT_VIDEO_OPTS);
        commit({});
    });
    done.addEventListener("click", closeVideoSettings);

    document.body.append(panel);
    const place = () => {
        const box = anchor.getBoundingClientRect();
        const width = panel.offsetWidth, height = panel.offsetHeight;
        const left = Math.min(Math.max(8, box.left), window.innerWidth - width - 8);
        const below = box.bottom + 6;
        const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, box.top - height - 6);
        panel.style.left = `${Math.round(left)}px`;
        panel.style.top = `${Math.round(top)}px`;
    };
    show();
    place();
    loadVideoProbe(record).then((info) => {
        if (globalThis.__feihouVideoSettings?.panel !== panel) return;
        if (!info) {
            sourceLine.textContent = ZH_BROWSER ? "读不到原片信息，按填写的帧率计算" : "Source info unavailable";
            return;
        }
        sourceLine.textContent = ZH_BROWSER
            ? `原片 ${info.width}×${info.height} · ${info.fps} fps · ${info.duration} 秒 · ${info.frames} 帧${info.has_audio ? " · 有声" : " · 无声"}`
            : `Source ${info.width}×${info.height} · ${info.fps} fps · ${info.duration} s · ${info.frames} frames`;
        // Clamp a window that runs past the end of this file.
        opts = applyVideoChange(opts, {}, info);
        show();
        place();
    });
    const outside = (event) => {
        if (!panel.contains(event.target) && event.target !== anchor) closeVideoSettings();
    };
    const escape = (event) => {
        if (event.key === "Escape") { event.stopPropagation(); closeVideoSettings(); }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    globalThis.__feihouVideoSettings = {
        panel, outside, escape,
        key: `${embeddedMediaPath(record)}#${ordinal}`,
        opts: () => opts,
        sync: (next) => { opts = normalizeVideoOpts(next); show(); },
    };
}

// ---- Video card preview -------------------------------------------------
// A loaded video plays muted on a loop; hovering the card turns the sound on.
// Once a 分镜提示词 node has run a block, every video card plays that block's
// part of the source (on a loop) until the next block runs; a block that does not
// use the video (@video none, or lying inside the @hold) plays the whole video.
const PREVIEW_BLOCK_PROP = "feihou_h3_preview_block";
const SHOT_PROMPTS_CLASS = "FeiHouEasyH3ShotPrompts";

function shotPromptsActive() {
    // Enabled = present and neither muted (2) nor bypassed (4).
    return (app.graph?._nodes || []).some((node) => node?.type === SHOT_PROMPTS_CLASS && (node.mode ?? 0) === 0);
}

// Where reference video 1's timeline starts in the file: the 媒体设置 window or the card's time trim.
function videoTimelineStart(record) {
    if (record?.video_opts) return windowSeconds(record.video_opts, videoProbe(record)).start;
    return parseClockRange(record?.audio_trim)?.start || 0;
}

// The file range a card should play now, or null for the whole video.
function videoPreviewRange(node, record) {
    const host = isCoreNode(node) ? mediaHostNode(node) : node;
    const block = host?.properties?.[PREVIEW_BLOCK_PROP];
    if (!block || !shotPromptsActive() || block.video === false) return null;
    const range = parseClockRange(block.range);
    if (!range || !(range.end > range.start)) return null;
    const origin = videoTimelineStart(record);
    // The md's @hold holds the video's first frame this long in front of it: the block's
    // film time minus the hold is its time in the file.  A block inside the hold does not use it.
    const hold = Math.max(0, Number(block.hold) || 0);
    const end = range.end - hold;
    if (end <= 0) return null;
    return { start: origin + Math.max(0, range.start - hold), end: origin + end };
}

function applyPreviewRange(video, range) {
    video.__h3Range = range;
    video.loop = !range;
    if (range && video.readyState >= 1 && (video.currentTime < range.start - 0.05 || video.currentTime >= range.end)) {
        video.currentTime = range.start;
    }
}

// A card cell is re-rendered in place: stop its old player and drop its hover
// listeners, or a removed/replaced video keeps playing detached and every old
// player is unmuted again on hover (overlapping sound).
function releaseCardPreview(cell) {
    cell.__h3PreviewListeners?.abort();
    cell.__h3PreviewListeners = null;
    const old = cell.__h3Preview;
    cell.__h3Preview = null;
    if (!old) return;
    old.pause();
    old.muted = true;
    old.removeAttribute("src");
    old.load();
}

function createVideoCardPreview(node, cell, record, viewUrl) {
    releaseCardPreview(cell);
    const listeners = new AbortController();
    const preview = document.createElement("video");
    cell.__h3Preview = preview;
    cell.__h3PreviewListeners = listeners;
    preview.className = "fh-h3-media-preview fh-h3-card-player";
    preview.muted = true;
    preview.autoplay = true;
    preview.playsInline = true;
    preview.preload = "auto";
    preview.dataset.mediaKey = embeddedMediaPath(record);
    applyPreviewRange(preview, videoPreviewRange(node, record));
    const keepInRange = () => {
        const range = preview.__h3Range;
        if (range && (preview.currentTime >= range.end || preview.currentTime < range.start - 0.25)) {
            preview.currentTime = range.start;
            preview.play().catch(() => {});
        }
    };
    const watch = () => {
        if (!preview.isConnected) return;
        keepInRange();
        if (typeof preview.requestVideoFrameCallback === "function") preview.requestVideoFrameCallback(watch);
    };
    preview.addEventListener("loadedmetadata", () => {
        applyPreviewRange(preview, preview.__h3Range);
        preview.play().catch(() => {});
        if (typeof preview.requestVideoFrameCallback === "function") preview.requestVideoFrameCallback(watch);
    });
    preview.addEventListener("timeupdate", () => {
        // Follow a bypassed/enabled 分镜提示词 node or edited settings while playing.
        const ordinal = Number(cell.dataset.ordinal);
        const current = ensureEmbeddedMedia(node).find((item) => item.media_type === "video" && item.ordinal === ordinal);
        const range = current ? videoPreviewRange(node, current) : null;
        if (JSON.stringify(range) !== JSON.stringify(preview.__h3Range)) applyPreviewRange(preview, range);
        keepInRange();
    });
    preview.addEventListener("ended", () => {
        if (preview.__h3Range) { preview.currentTime = preview.__h3Range.start; preview.play().catch(() => {}); }
    });
    cell.addEventListener("mouseenter", () => {
        preview.muted = false;
        preview.play().catch(() => { preview.muted = true; preview.play().catch(() => {}); });
    }, { signal: listeners.signal });
    cell.addEventListener("mouseleave", () => { preview.muted = true; }, { signal: listeners.signal });
    preview.src = viewUrl;
    // A frame window counted at the file's own rate needs that rate for the range.
    if (record.video_opts && !videoProbe(record)) {
        loadVideoProbe(record).then(() => applyPreviewRange(preview, videoPreviewRange(node, record)));
    }
    return preview;
}

// Re-aim every video card at the current block (after a run or a settings change).
function refreshVideoPreviews() {
    for (const node of app.graph?._nodes || []) {
        const gallery = node?.__feihouMediaGallery;
        if (!gallery) continue;
        const records = ensureEmbeddedMedia(node);
        gallery.querySelectorAll(".fh-h3-card-player").forEach((video) => {
            const cell = video.closest("[data-ordinal]");
            const record = records.find((item) => item.media_type === "video" && item.ordinal === Number(cell?.dataset.ordinal));
            if (record) applyPreviewRange(video, videoPreviewRange(node, record));
        });
    }
}

function installVideoPreviewFollower() {
    api.addEventListener("executed", (event) => {
        const shot = event?.detail?.output?.feihou_shot?.[0];
        if (!shot?.range) return;
        const block = { index: Number(shot.index) || 0, range: String(shot.range), hold: Number(shot.hold) || 0,
            video: shot.video !== false };
        for (const node of app.graph?._nodes || []) {
            if (!isMediaNode(node) && !(node?.type === NODE_CLASS && node.__feihouMediaGallery)) continue;
            node.properties ||= {};
            node.properties[PREVIEW_BLOCK_PROP] = block;
        }
        // Saved with the workflow, so a reload keeps playing the last block.
        app.extensionManager?.workflow?.activeWorkflow?.changeTracker?.checkState?.();
        refreshVideoPreviews();
    });
}

// Audio cards start at this height (it is part of referenceModeChrome).
const AUDIO_SLOT_MIN = 54;

function embeddedGalleryHeight(reference, imageSlotHeight, videoSlotHeight = null, audioSlotHeight = AUDIO_SLOT_MIN) {
    const layout = EMBEDDED_MEDIA_LAYOUT;
    const imageHeight = Math.round(Number(imageSlotHeight) || layout.imageSlotBase);
    if (!reference) return imageHeight * 3 + layout.imageModeChrome + layout.widgetRowOffset;
    const videoHeight = Math.round(videoSlotHeight ?? imageHeight * layout.videoToImageRatio);
    const audioHeight = Math.round(audioSlotHeight ?? AUDIO_SLOT_MIN);
    return imageHeight * 3 + videoHeight + audioHeight - AUDIO_SLOT_MIN + layout.referenceModeChrome + layout.widgetRowOffset;
}

// Card heights grow together as the node grows taller (growth 0..1):
// pictures from imageSlotMin up to 2:3 portrait, videos from square up to 2:3,
// audio from AUDIO_SLOT_MIN up to 4:3 landscape.  All three are linear in growth.
function cardHeightsAt(cellWidth, growth) {
    const minimumImage = EMBEDDED_MEDIA_LAYOUT.imageSlotMin;
    const lerp = (low, high) => low + growth * Math.max(0, high - low);
    return {
        image: lerp(minimumImage, cellWidth * 1.5),
        video: lerp(cellWidth, cellWidth * 1.5),
        audio: lerp(AUDIO_SLOT_MIN, cellWidth * 0.75),
    };
}

function videoCellWidth(node) {
    const measured = Number(node?.__feihouMediaGallery?.clientWidth);
    const width = measured > 0 ? measured : Math.max(120, (Number(node?.size?.[0]) || 420) - 20);
    const cell = (width - 2 * 4) / 3;
    node.__h3VideoCellWidth = cell;
    return cell;
}


function syncEmbeddedMediaResponsiveLayout(node, { resetBaseline = false } = {}) {
    const gallery = node?.__feihouMediaGallery;
    const workbench = node?.__feihouMediaWorkbench;
    const galleryWidget = node?.__feihouMediaGalleryWidget;
    const promptWrap = node?.__h3EditorWrap;
    if (isCoreNode(node)) {
        if (!workbench || !galleryWidget || !promptWrap) return false;
        const base = EMBEDDED_MEDIA_LAYOUT;
        const pad = base.workbenchPaddingTop + base.promptBottomGap;
        const nodeH = Number(node?.size?.[1]);
        let st = node.__h3EmbeddedResponsiveLayout;
        if (resetBaseline || !st || st.mode !== "prompt") {
            st = { mode: "prompt", nodeHeight: Number.isFinite(nodeH) && nodeH > 0 ? nodeH : 0,
                   hostHeight: Math.max(base.promptBase + pad, Number(galleryWidget.computedHeight) || base.promptBase + pad) };
            node.__h3EmbeddedResponsiveLayout = st;
        }
        // Prompt-only host: CSS lets the editor fill whatever height ComfyUI
        // gives the widget, so a tab switch can never leave it half-sized.
        workbench.style.removeProperty("--fh-h3-prompt-height");
        workbench.style.setProperty("--fh-h3-gallery-height", "0px");
        node._widgetSlotsDirty = true;
        return true;
    }
    const promptless = isMediaNode(node);
    if (!gallery || !workbench || !galleryWidget || (!promptWrap && !promptless)) return false;
    const reference = isReferenceMode(node);
    const layout = promptless
        ? { ...EMBEDDED_MEDIA_LAYOUT, promptMin: 0, promptBase: 0, galleryPromptGap: 0 }
        : EMBEDDED_MEDIA_LAYOUT;
    const modeKey = reference ? "reference" : "image";
    const cellWidth = videoCellWidth(node);
    const minimumScale = layout.imageSlotMin / layout.imageSlotBase;
    const maximumScale = layout.imageSlotMax / layout.imageSlotBase;
    const lowest = cardHeightsAt(cellWidth, 0);
    const minGalleryHeight = embeddedGalleryHeight(reference, lowest.image, lowest.video, lowest.audio);
    const padding = layout.workbenchPaddingTop + layout.promptBottomGap;
    const hostMinHeight = minGalleryHeight + layout.promptMin + layout.galleryPromptGap + padding;
    const nodeHeight = Number(node?.size?.[1]);
    const modernNodes = isVueNodesMode();
    let state = node.__h3EmbeddedResponsiveLayout;
    if (resetBaseline || !state || state.mode !== modeKey) {
        state = {
            mode: modeKey,
            nodeHeight: Number.isFinite(nodeHeight) && nodeHeight > 0 ? nodeHeight : 0,
            hostHeight: Math.max(hostMinHeight, Number(galleryWidget.computedHeight) || hostMinHeight),
        };
        node.__h3EmbeddedResponsiveLayout = state;
    }
    // Vue Nodes owns DOM-widget sizing and its computedHeight does not match the
    // row it draws.  Read the workbench's own height instead: CSS size
    // containment keeps our content from stretching it, so there is no loop.
    // The baseline + node height delta is only for a workbench not laid out yet.
    workbench.style.setProperty("--fh-h3-workbench-min-height", `${Math.round(hostMinHeight)}px`);
    const allocatedHeight = Number(modernNodes ? workbench.clientHeight : galleryWidget.computedHeight);
    const delta = Number.isFinite(nodeHeight) && nodeHeight > 0 ? nodeHeight - state.nodeHeight : 0;
    const hostHeight = Math.max(
        hostMinHeight,
        Number.isFinite(allocatedHeight) && allocatedHeight > 0
            ? allocatedHeight
            : state.hostHeight + delta,
    );
    // Cards and the prompt grow linearly with one growth value: solve for it.
    const highest = cardHeightsAt(cellWidth, 1);
    const cardsAt = (heights) => embeddedGalleryHeight(reference, heights.image, heights.video, heights.audio);
    const promptAt = (growth) => layout.promptBase * (minimumScale + growth * (maximumScale - minimumScale));
    const low = cardsAt(lowest) + promptAt(0);
    const high = cardsAt(highest) + promptAt(1);
    const available = hostHeight - padding - layout.galleryPromptGap;
    const growth = high > low ? Math.max(0, Math.min(1, (available - low) / (high - low))) : 0;
    const cards = cardHeightsAt(cellWidth, growth);
    const imageSlotHeight = cards.image;
    const videoSlotHeight = Math.round(cards.video);
    const audioSlotHeight = Math.round(cards.audio);
    const galleryHeight = embeddedGalleryHeight(reference, imageSlotHeight, videoSlotHeight, audioSlotHeight);
    const previewAtMax = growth >= 1;
    // Reserve the footer inside the allocated host, not as an external margin.
    // Use the exact remainder after rounded preview rows to avoid overflow.
    const promptHeight = Math.max(layout.promptMin, hostHeight - galleryHeight - layout.galleryPromptGap - padding);
    gallery.style.setProperty("--fh-h3-image-slot-height", `${Math.round(imageSlotHeight)}px`);
    gallery.style.setProperty("--fh-h3-video-slot-height", `${videoSlotHeight}px`);
    gallery.style.setProperty("--fh-h3-audio-slot-height", `${audioSlotHeight}px`);
    workbench.style.setProperty("--fh-h3-gallery-height", `${Math.round(galleryHeight)}px`);
    workbench.style.setProperty("--fh-h3-prompt-height", `${Math.round(promptHeight)}px`);
    workbench.classList.toggle("is-preview-capped", previewAtMax);
    node.__h3EmbeddedPreviewAtMax = previewAtMax;
    node.__h3EmbeddedResponsiveMetrics = {
        galleryHeight,
        promptHeight,
        hostHeight,
    };
    node._widgetSlotsDirty = true;
    return true;
}

function renderEmbeddedMediaGallery(node) {
    const gallery = node?.__feihouMediaGallery;
    if (!gallery) return;
    const records = ensureEmbeddedMedia(node);
    stopEmbeddedAudioPreview(node);
    const activePlayback = node.__h3AudioTrimPlayback;
    if (activePlayback && !records.some((item) => item.media_type === activePlayback.mediaType && item.ordinal === activePlayback.ordinal)) {
        stopEmbeddedAudioPreview(node);
    }
    gallery.querySelectorAll?.(".fh-h3-audio-preview-button").forEach((button) => {
        const ordinal = Number(button.dataset.audioPreviewOrdinal);
        button.disabled = !records.some((item) => item.media_type === button.dataset.trimMediaType && item.ordinal === ordinal);
    });
    const reference = isReferenceMode(node);
    gallery.dataset.feihouNodeId = String(node.id ?? "");
    gallery.dataset.mediaCount = String(records.length);
    gallery.dataset.referenceMode = reference ? "true" : "false";
    gallery.classList.toggle("is-reference-mode", reference);
    gallery.classList.toggle("is-image-mode", !reference);
    for (const mediaType of Object.keys(EMBEDDED_MEDIA_LIMITS)) {
        for (let ordinal = 1; ordinal <= EMBEDDED_MEDIA_LIMITS[mediaType]; ordinal += 1) {
            const cell = embeddedMediaCell(node, mediaType, ordinal);
            if (!cell) continue;
            const disabled = !reference && (mediaType !== "image" || ordinal > 2);
            const record = records.find((item) => item.media_type === mediaType && item.ordinal === ordinal);
            cell.classList.toggle("is-disabled", disabled);
            cell.classList.toggle("has-media", Boolean(record));
            cell.draggable = Boolean(record) && !disabled;
            cell.title = record && !disabled ? TEXT.embeddedReorder : "";
            cell.tabIndex = disabled ? -1 : 0;
            cell.setAttribute("aria-disabled", disabled ? "true" : "false");
            releaseCardPreview(cell);
            cell.replaceChildren();

            if (record) {
                const viewUrl = embeddedMediaViewUrl(record);
                if (mediaType === "image") {
                    const preview = document.createElement("img");
                    preview.className = "fh-h3-media-preview";
                    preview.alt = "";
                    preview.draggable = false;
                    preview.src = viewUrl;
                    cell.append(preview);
                } else if (mediaType === "video") {
                    cell.append(createVideoCardPreview(node, cell, record, viewUrl));
                } else {
                    const icon = makeAudioIcon("fh-h3-media-audio-icon");
                    cell.append(icon);
                }
            }

            const badge = document.createElement("span");
            badge.className = "fh-h3-media-slot-badge";
            badge.textContent = String(ordinal);
            const status = document.createElement("span");
            status.className = "fh-h3-media-slot-status";
            status.textContent = record ? embeddedMediaFilename(record) : disabled ? TEXT.embeddedDisabled : TEXT.embeddedPick;
            cell.append(badge, status);
            if (mediaType === "video") cell.append(createVideoSettingsButton(node, ordinal, !disabled && (Boolean(record) || Boolean(linkedVideoSource(node, ordinal)))));
            if (record) {
                const clear = document.createElement("button");
                clear.type = "button";
                clear.className = "fh-h3-media-slot-clear";
                clear.textContent = "\u00d7";
                clear.title = ZH_BROWSER ? "\u79fb\u9664\u7d20\u6750" : "Remove media";
                clear.addEventListener("pointerdown", (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                });
                clear.addEventListener("click", (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setEmbeddedMedia(node, mediaType, ordinal, null);
                });
                cell.append(clear);
            }
        }
    }
    gallery.querySelectorAll(".fh-h3-audio-trim-input").forEach((input) => {
        const record = records.find((item) => item.media_type === input.dataset.trimMediaType && item.ordinal === Number(input.dataset.audioTrimOrdinal));
        input.disabled = !reference || !record;
        input.value = mediaTrimText(record);
    });
    // A frame window counted at the file's own rate needs that rate.
    for (const record of records) {
        if (record.media_type !== "video" || !record.video_opts || videoProbe(record)) continue;
        loadVideoProbe(record).then((info) => {
            const input = gallery.querySelector?.(`.fh-h3-audio-trim-input[data-trim-media-type="video"][data-audio-trim-ordinal="${record.ordinal}"]`);
            if (info && input && document.activeElement !== input) input.value = mediaTrimText(record);
        });
    }
    syncEmbeddedMediaResponsiveLayout(node);
    node._widgetSlotsDirty = true;
    repairNodeLayout(node);
    if (isMediaNode(node)) notifyMediaConsumers(node);
}

function removeEmbeddedMediaGalleryWidgets(node) {
    if (!Array.isArray(node?.widgets)) return;
    const stale = node.widgets.filter((widget) => String(widget?.name || "") === "feihou_h3_embedded_media");
    for (const widget of stale) widget.element?.remove?.();
    if (stale.length) {
        node.widgets = node.widgets.filter((widget) => !stale.includes(widget));
        if (Array.isArray(node._widgets)) node._widgets = node._widgets.filter((widget) => !stale.includes(widget));
    }
}

function ensureCorePromptHost(node) {
    if (node.__feihouMediaWorkbench || typeof document === "undefined" || typeof node.addDOMWidget !== "function") return;
    const workbench = document.createElement("div");
    workbench.className = "fh-h3-embedded-workbench is-prompt-only";
    const domWidget = node.addDOMWidget("feihou_h3_prompt_host", "feihou_h3_prompt_host", workbench, {
        serialize: false,
        margin: 0,
        getMinHeight: () => EMBEDDED_MEDIA_LAYOUT.promptMin
            + EMBEDDED_MEDIA_LAYOUT.workbenchPaddingTop + EMBEDDED_MEDIA_LAYOUT.promptBottomGap
            + (node.__h3LiteBar?.isConnected ? node.__h3LiteBar.offsetHeight + 8 : 0),
        afterResize: () => {
            if (isVueNodesMode()) return;
            syncEmbeddedMediaResponsiveLayout(node);
            applyNativeEditorTheme(node.__h3EditorWrap);
        },
    });
    if (!domWidget) {
        workbench.remove();
        return;
    }
    domWidget.serialize = false;
    setWidgetOption(domWidget, "serialize", false);
    setWidgetOption(domWidget, "canvasOnly", false);
    node.__feihouMediaWorkbench = workbench;
    node.__feihouMediaGalleryWidget = domWidget;
    const domIndex = node.widgets?.indexOf(domWidget) ?? -1;
    const modeIndex = node.widgets?.indexOf(getWidget(node, "mode")) ?? -1;
    if (domIndex >= 0 && modeIndex >= 0 && domIndex !== modeIndex + 1) {
        node.widgets.splice(domIndex, 1);
        node.widgets.splice(node.widgets.indexOf(getWidget(node, "mode")) + 1, 0, domWidget);
    }
    if (Array.isArray(node.size) && node.size[0] < 420) node.setSize?.([420, node.size[1]]);
}

function ensureEmbeddedMediaGallery(node) {
    if (isCoreNode(node)) {
        ensureCorePromptHost(node);
        return;
    }
    if (node.__feihouMediaGallery || typeof document === "undefined" || typeof node.addDOMWidget !== "function") return;
    removeEmbeddedMediaGalleryWidgets(node);
    ensureEmbeddedMedia(node);
    const workbench = document.createElement("div");
    workbench.className = isMediaNode(node) ? "fh-h3-embedded-workbench is-media-only" : "fh-h3-embedded-workbench";
    const gallery = document.createElement("div");
    gallery.className = "fh-h3-media-gallery";
    gallery.addEventListener("pointerdown", (event) => event.stopPropagation());
    gallery.addEventListener("wheel", (event) => event.stopPropagation(), { passive: true });
    gallery.append(
        createEmbeddedMediaSection(node, "image", 9, TEXT.embeddedImages),
        createEmbeddedMediaSection(node, "video", 3, TEXT.embeddedVideos),
        createEmbeddedMediaSection(node, "audio", 3, TEXT.embeddedAudios),
    );
    workbench.append(gallery);
    const domWidget = node.addDOMWidget("feihou_h3_embedded_media", "feihou_h3_embedded_media", workbench, {
        serialize: false,
        margin: 0,
        // One flexible host owns gallery + prompt. Its lower bound is fixed;
        // every extra pixel is then partitioned inside the workbench.
        getMinHeight: () => embeddedGalleryHeight(
            isReferenceMode(node), EMBEDDED_MEDIA_LAYOUT.imageSlotMin,
            node.__h3VideoCellWidth ?? null,
        ) + (isMediaNode(node) ? 0 : EMBEDDED_MEDIA_LAYOUT.promptMin + EMBEDDED_MEDIA_LAYOUT.galleryPromptGap)
            + EMBEDDED_MEDIA_LAYOUT.workbenchPaddingTop + EMBEDDED_MEDIA_LAYOUT.promptBottomGap,
        afterResize: () => {
            // Vue Nodes already runs its own DOM measurement after a resize.
            // Calling our layout twice (including once on the next animation
            // frame) creates a self-amplifying height negotiation.
            if (isVueNodesMode()) return;
            syncEmbeddedMediaResponsiveLayout(node);
            applyNativeEditorTheme(node.__h3EditorWrap);
            requestAnimationFrame?.(() => syncEmbeddedMediaResponsiveLayout(node));
        },
    });
    if (!domWidget) {
        workbench.remove();
        return;
    }
    domWidget.serialize = false;
    setWidgetOption(domWidget, "serialize", false);
    setWidgetOption(domWidget, "canvasOnly", false);
    node.__feihouMediaGallery = gallery;
    node.__feihouMediaWorkbench = workbench;
    node.__feihouMediaGalleryWidget = domWidget;
    if (typeof ResizeObserver === "function") {
        // Nodes 2.0 lays the row out after our setup; a switch between 2.0 and classic resizes it too.
        new ResizeObserver(() => {
            if (node.__feihouMediaWorkbench !== workbench || !workbench.clientHeight) return;
            syncEmbeddedMediaResponsiveLayout(node);
        }).observe(workbench);
    }
    const domIndex = node.widgets?.indexOf(domWidget) ?? -1;
    const modeIndex = node.widgets?.indexOf(getWidget(node, "mode")) ?? -1;
    if (domIndex >= 0 && modeIndex >= 0 && domIndex !== modeIndex + 1) {
        node.widgets.splice(domIndex, 1);
        node.widgets.splice(node.widgets.indexOf(getWidget(node, "mode")) + 1, 0, domWidget);
    }
    if (Array.isArray(node.size) && node.size[0] < 420) node.setSize?.([420, node.size[1]]);
    renderEmbeddedMediaGallery(node);
}

function setupMainNodeFrontend(node) {
    if (!node || !isTarget(node)) return;
    node.properties ||= {};
    void refreshRefmodCatalog();
    delete node.properties[LINKS_PROP];
    ensureEmbeddedMedia(node);
    pruneTransportInputsFromNode(node, { force: true });
    localizeNodeInstance(node);
    bindPromptOptimizerWidgetCallbacks(node);
    syncModeWidgets(node);
    ensureEmbeddedMediaGallery(node);
    installPromptEditorSoon(node);

    const modeWidget = getWidget(node, "mode");
    if (modeWidget && !modeWidget.__feihouModeCallbackBound) {
        modeWidget.__feihouModeCallbackBound = true;
        const originalCallback = modeWidget.callback;
        modeWidget.callback = (value) => {
            originalCallback?.call(modeWidget, value);
            syncModeWidgets(node);
            renderEmbeddedMediaGallery(node);
            syncEditorMode(node);
            renderEditorFromNode(node);
            requestMentionPreviewRefresh();
            repairNodeLayout(node);
            node.setDirtyCanvas?.(true, true);
        };
    }
    const resolutionWidget = getWidget(node, "resolution");
    if (resolutionWidget && !resolutionWidget.__h3ConditionalCallbackBound) {
        resolutionWidget.__h3ConditionalCallbackBound = true;
        const originalCallback = resolutionWidget.callback;
        resolutionWidget.callback = (value) => {
            originalCallback?.call(resolutionWidget, value);
            syncModeWidgets(node);
            repairNodeLayout(node);
            node.setDirtyCanvas?.(true, true);
        };
    }
    const advancedWidget = getWidget(node, "advanced");
    if (advancedWidget && !advancedWidget.__h3ConditionalCallbackBound) {
        advancedWidget.__h3ConditionalCallbackBound = true;
        const originalCallback = advancedWidget.callback;
        advancedWidget.callback = (value) => {
            originalCallback?.call(advancedWidget, value);
            syncModeWidgets(node);
            syncPromptOptimizerButton(node);
            repairNodeLayout(node);
            node.setDirtyCanvas?.(true, true);
        };
    }
    const autoDurationWidget = getWidget(node, "audio_duration_auto");
    if (autoDurationWidget && !autoDurationWidget.__h3AudioDurationCallbackBound) {
        autoDurationWidget.__h3AudioDurationCallbackBound = true;
        const originalCallback = autoDurationWidget.callback;
        autoDurationWidget.callback = (value) => {
            originalCallback?.call(autoDurationWidget, value);
            syncAudioDurationAuto(node);
            node.setDirtyCanvas?.(true, true);
            app.graph?.change?.();
        };
    }
    const referenceMentionWidget = getWidget(node, "reference_mention_mode");
    if (referenceMentionWidget && !referenceMentionWidget.__h3ConditionalCallbackBound) {
        referenceMentionWidget.__h3ConditionalCallbackBound = true;
        const originalCallback = referenceMentionWidget.callback;
        referenceMentionWidget.callback = (value) => {
            originalCallback?.call(referenceMentionWidget, value);
            syncModeWidgets(node);
            renderEditorFromNode(node);
            requestMentionPreviewRefresh();
            repairNodeLayout(node);
            node.setDirtyCanvas?.(true, true);
        };
    }
}

function applyFreshNodeDefaults(node) {
    if (!node || node.__h3FreshDefaultsApplied) return;
    node.__h3FreshDefaultsApplied = true;
    setConfiguredWidgetValue(node, "seconds", 10);
    setConfiguredWidgetValue(node, "fps", 24);
    setConfiguredWidgetValue(node, "ref_image_size", REF_IMAGE_DEFAULT);
    setConfiguredWidgetValue(node, "prompt_optimizer_enabled", false);
}

function installNode(nodeType, nodeData) {
    if (nodeData?.name !== NODE_CLASS && nodeData?.name !== CORE_CLASS && nodeData?.name !== LITE_CLASS) return;
    // Strip the virtual-wire transport fields from every frontend definition
    // before a node instance can be constructed. Execution still receives
    // them through the prompt patch and the Python INPUT_TYPES declaration.
    pruneTransportInputs(nodeData);
    if (nodeType?.nodeData && nodeType.nodeData !== nodeData) pruneTransportInputs(nodeType.nodeData);
    if (nodeType?.prototype?.constructor?.nodeData && nodeType.prototype.constructor.nodeData !== nodeData) {
        pruneTransportInputs(nodeType.prototype.constructor.nodeData);
    }
    if (nodeType.prototype.__feihouStandardH3EasyNodeInstalled) return;
    nodeType.prototype.__feihouStandardH3EasyNodeInstalled = true;
    const originalCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function onNodeCreatedH3Easy() {
        const result = originalCreated?.apply(this, arguments);
        applyFreshNodeDefaults(this);
        setupMainNodeFrontend(this);
        return result;
    };

    const originalAdded = nodeType.prototype.onAdded;
    nodeType.prototype.onAdded = function onAddedH3Easy(graph) {
        const result = originalAdded?.apply(this, arguments);
        this.properties ||= {};
        delete this.properties[LINKS_PROP];
        ensureEmbeddedMedia(this);
        pruneTransportInputsFromNode(this, { force: true });
        localizeNodeInstance(this);
        bindPromptOptimizerWidgetCallbacks(this);
        ensureEmbeddedMediaGallery(this);
        // A workflow-tab activation is a restore operation. Its serialized or
        // previously stable size is already authoritative, so reapplying the
        // same widget visibility must not add/subtract rows again.
        syncModeWidgets(this, { adjustHeight: false });
        repairNodeLayout(this);
        return result;
    };

    const originalConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function onConfigureH3Easy(info) {
        const configuredSize = Array.isArray(info?.size) && info.size.length >= 2
            ? [Number(info.size[0]), Number(info.size[1])]
            : null;
        const result = originalConfigure?.apply(this, arguments);
        if (configuredSize && configuredSize.every(Number.isFinite)) {
            // Adding/replacing the DOM prompt editor may make ComfyUI expand
            // the node to its calculated minimum. Restore the exact workflow
            // size after the editor is mounted instead of accumulating that
            // minimum every time the workflow tab is activated.
            this.__h3EditorStableSize = configuredSize;
        }
        if (info?.properties?.[PROMPT_DOC_PROP]) {
            this.properties ||= {};
            this.properties[PROMPT_DOC_PROP] = info.properties[PROMPT_DOC_PROP];
        }
        if (info?.properties?.[PROMPT_VIEW_PROP]) {
            this.properties ||= {};
            this.properties[PROMPT_VIEW_PROP] = info.properties[PROMPT_VIEW_PROP];
        }
        repairConfiguredWidgetValues(this, info);
        this.properties ||= {};
        delete this.properties[LINKS_PROP];
        ensureEmbeddedMedia(this);
        pruneTransportInputsFromNode(this, { force: true });
        localizeNodeInstance(this);
        bindPromptOptimizerWidgetCallbacks(this);
        ensureEmbeddedMediaGallery(this);
        syncModeWidgets(this, { adjustHeight: false });
        renderEmbeddedMediaGallery(this);
        renderEditorFromNode(this);
        resetPromptHistory(this);
        syncEditorMode(this);
        requestMentionPreviewRefresh();
        installPromptEditorSoon(this);
        if (this.__h3Editor && restorePromptEditorStableSize(this)) repairNodeLayout(this);
        repairNodeLayout(this);
        const mediaInputIndex = getMediaInputIndex(this);
        if (mediaInputIndex >= 0 && this.inputs?.[mediaInputIndex]?.link != null) {
            scheduleNativeMediaConnectionConversion(this, mediaInputIndex);
        }
        if (isCoreNode(this)) {
            // Links to the Media node may be restored after this node.
            for (const delay of [0, 120, 500]) {
                setTimeout(() => {
                    syncAudioDurationAuto(this);
                    renderEditorFromNode(this);
                    requestMentionPreviewRefresh();
                }, delay);
            }
        }
        return result;
    };

    const originalResize = nodeType.prototype.onResize;
    nodeType.prototype.onResize = function onResizeH3Easy() {
        const result = originalResize?.apply(this, arguments);
        syncEmbeddedMediaResponsiveLayout(this);
        return result;
    };

    const originalConnectionsChange = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function onConnectionsChangeH3Easy(type, index, connected, linkInfo) {
        const result = originalConnectionsChange?.apply(this, arguments);
        const inputIndex = Number(index);
        const input = this.inputs?.[Number.isFinite(inputIndex) ? inputIndex : -1];
        if (String(input?.name || "") === "production_shot" && !connected) {
            delete this.properties?.feihou_h3_production_preview;
        }
        if (String(input?.name || "") === "prompt") {
            syncPromptExternalConnectionState(this);
            globalThis.requestAnimationFrame?.(() => syncPromptExternalConnectionState(this));
        }
        if ([CORE_MEDIA_INPUT, "refmods"].includes(String(input?.name || ""))) {
            setTimeout(() => {
                syncAudioDurationAuto(this);
                renderEditorFromNode(this);
                requestMentionPreviewRefresh();
            }, 0);
        }
        if (connected && !this.__h3VirtualWireClearing && /^media(?:_\d+)?$/i.test(String(input?.name || ""))) {
            scheduleNativeMediaConnectionConversion(this, inputIndex, linkInfo);
        }
        return result;
    };

    const originalSerialize = nodeType.prototype.onSerialize;
    nodeType.prototype.onSerialize = function onSerializeH3Easy(info) {
        if (this.__h3Editor) syncPromptFromEditor(this, false);
        const result = originalSerialize?.apply(this, arguments);
        if (info && this.properties?.[PROMPT_DOC_PROP]) {
            info.properties ||= {};
            info.properties[PROMPT_DOC_PROP] = plainCopy(this.properties[PROMPT_DOC_PROP]);
        }
        if (info && this.properties?.[PROMPT_VIEW_PROP]) {
            info.properties ||= {};
            info.properties[PROMPT_VIEW_PROP] = plainCopy(this.properties[PROMPT_VIEW_PROP]);
        }
        if (info) {
            info.properties ||= {};
            if (isCoreNode(this)) delete info.properties[EMBEDDED_MEDIA_PROP];
            else info.properties[EMBEDDED_MEDIA_PROP] = plainCopy(ensureEmbeddedMedia(this));
            // Keep all original slots unchanged, regardless of display order
            // or non-serializable gallery/editor DOM widgets.
            const names = [
                "mode", "prompt", "resolution", "aspect_ratio", "width", "height",
                "audio_duration_auto", "seconds", "advanced", "fps", "keyframe_role",
                "ref_image_size", "reference_mention_mode", "prompt_optimizer_enabled",
                "prompt_optimizer_provider", "prompt_optimizer_scene_guide",
                "force_offload", "low_vram_streamed_attention",
                "reference_text_only",
            ];
            if (isCoreNode(this)) names.push(...CONTINUOUS_SETUP_WIDGET_NAMES);
            info.widgets_values = names.map((name) => getWidget(this, name)?.value ?? null);
            info.widgets_values_named = Object.fromEntries(names.map((name, i) => [name, info.widgets_values[i]]));
        }
        return result;
    };

    const originalDraw = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function onDrawForegroundH3Easy(ctx) {
        const result = originalDraw?.apply(this, arguments);
        if (!this.__h3Editor && !this.__h3PromptInstallPending && !this.__h3PromptInstallRetry) installPromptEditorSoon(this);
        return result;
    };

    const originalRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function onRemovedH3Easy() {
        stopEmbeddedAudioPreview(this);
        if (Array.isArray(this.size) && this.size.length >= 2) this.__h3EditorStableSize = [...this.size];
        clearPromptOptimizerStatusTimers(this);
        closeMentionMenu(this);
        if (this.__h3PromptInstallRetry) clearTimeout(this.__h3PromptInstallRetry);
        this.__h3PromptInstallRetry = null;
        this.__h3PromptInstallPending = false;
        this.__h3PromptInstallAttempts = 0;
        this.__h3PromptInstallNextAt = 0;
        this.__h3EditorWrap?.remove?.();
        this.__h3Editor = null;
        this.__h3EditorWrap = null;
        this.__h3PromptEditorTools = null;
        this.__h3PromptViewButton = null;
        this.__h3RawPromptNeedsSync = false;
        this.__h3PromptOptimizerStatus = null;
        this.__h3PromptOptimizerStatusText = null;
        this.__feihouMediaGallery?.remove?.();
        this.__feihouMediaGallery = null;
        this.__feihouMediaWorkbench = null;
        this.__feihouMediaGalleryWidget = null;
        removeEmbeddedMediaGalleryWidgets(this);
        removePromptEditorWidgets(this);
        this.__h3DomWidget = null;
        return originalRemoved?.apply(this, arguments);
    };
}

function installLoaderNode(nodeType, nodeData) {
    if (nodeData?.name !== LOADER_CLASS) return;
    if (nodeType.prototype.__feihouStandardH3EasyLoaderInstalled) return;
    nodeType.prototype.__feihouStandardH3EasyLoaderInstalled = true;
    const originalCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function onNodeCreatedH3Loader() {
        const result = originalCreated?.apply(this, arguments);
        localizeNodeInstance(this);
        syncLoaderWidgets(this, { adjustHeight: false });
        const toggle = getWidget(this, "custom_second_sampling_models");
        if (toggle && !toggle.__h3SecondSamplingCallbackBound) {
            toggle.__h3SecondSamplingCallbackBound = true;
            const originalCallback = toggle.callback;
            toggle.callback = (value) => {
                originalCallback?.call(toggle, value);
                syncLoaderWidgets(this);
            };
        }
        return result;
    };
    const originalConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function onConfigureH3Loader(info) {
        const result = originalConfigure?.apply(this, arguments);
        localizeNodeInstance(this);
        syncLoaderWidgets(this, { adjustHeight: false });
        return result;
    };
}

function installRemixLoaderNode(nodeType, nodeData) {
    if (nodeData?.name !== REMIX_LOADER_CLASS) return;
    if (nodeType.prototype.__feihouStandardH3EasyRemixLoaderInstalled) return;
    nodeType.prototype.__feihouStandardH3EasyRemixLoaderInstalled = true;
    const originalCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function onNodeCreatedH3RemixLoader() {
        const result = originalCreated?.apply(this, arguments);
        localizeNodeInstance(this);
        return result;
    };
    const originalConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function onConfigureH3RemixLoader(info) {
        const result = originalConfigure?.apply(this, arguments);
        localizeNodeInstance(this);
        return result;
    };
}

function installAdapterNode(nodeType, nodeData) {
    if (nodeData?.name !== ADAPTER_CLASS) return;
    if (nodeType.prototype.__feihouStandardH3EasyAdapterInstalled) return;
    nodeType.prototype.__feihouStandardH3EasyAdapterInstalled = true;
    const originalCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function onNodeCreatedH3Adapter() {
        const result = originalCreated?.apply(this, arguments);
        localizeNodeInstance(this);
        return result;
    };
    const originalConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function onConfigureH3Adapter(info) {
        const result = originalConfigure?.apply(this, arguments);
        localizeNodeInstance(this);
        return result;
    };
}

function installOutputNode(nodeType, nodeData) {
    if (nodeData?.name !== OUTPUT_CLASS) return;
    if (nodeType.prototype.__feihouStandardH3EasyOutputInstalled) return;
    nodeType.prototype.__feihouStandardH3EasyOutputInstalled = true;
    const originalCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function onNodeCreatedH3Output() {
        const result = originalCreated?.apply(this, arguments);
        localizeNodeInstance(this);
        return result;
    };
    const originalConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function onConfigureH3Output(info) {
        const result = originalConfigure?.apply(this, arguments);
        localizeNodeInstance(this);
        return result;
    };
}

function install() {
    if (installed) return;
    installed = true;
    patchGraphToPrompt();
    patchEditorKeyHandling();
    installNativeThemeWatcher();
    document.addEventListener("pointerdown", (event) => {
        for (const node of app.graph?._nodes || []) {
            const state = node?.__h3MentionMenu;
            if (!state) continue;
            if (state.element?.contains?.(event.target) || node.__h3EditorWrap?.contains?.(event.target)) continue;
            closeMentionMenu(node);
        }
    }, true);
    window.addEventListener("feihou-h3-settings-updated", () => {
        promptOptimizerSettingsLoaded = false;
        loadPromptOptimizerSettings({ force: true }).catch(() => {});
    });
    setTimeout(() => loadPromptOptimizerSettings().catch(() => {}), 0);
    const style = document.createElement("style");
    style.textContent = `
      .fh-h3-embedded-workbench {
        display: flex; flex-direction: column; gap: 8px; width: auto; height: 100%; min-width: 0; min-height: 0; box-sizing: border-box; margin: 0 10px; padding: ${EMBEDDED_MEDIA_LAYOUT.workbenchPaddingTop}px 0 ${EMBEDDED_MEDIA_LAYOUT.promptBottomGap}px;
      }
      .fh-h3-embedded-workbench:not(.is-prompt-only) { contain: size; contain-intrinsic-height: var(--fh-h3-workbench-min-height, 0px); }
      .fh-h3-embedded-workbench.is-media-only { pointer-events: none; }
      .fh-h3-embedded-workbench.is-prompt-only .h3-prompt-editor-wrap { height: auto; flex: 1 1 0; min-height: ${EMBEDDED_MEDIA_LAYOUT.promptMin}px; }
      .fh-h3-embedded-workbench.is-media-only .fh-h3-media-gallery { pointer-events: auto; }
      .fh-h3-media-gallery {
        --fh-h3-image-slot-height: 72px; --fh-h3-video-slot-height: 68px;
        display: grid; grid-auto-rows: max-content; align-content: start; gap: 8px; width: 100%; height: var(--fh-h3-gallery-height, auto); flex: 0 0 var(--fh-h3-gallery-height, auto); min-width: 0; box-sizing: border-box; margin: 0; padding: 0;
        color: var(--h3-native-widget-text, rgba(255,255,255,.88)); font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .fh-h3-media-gallery.is-image-mode .fh-h3-media-section.is-video,
      .fh-h3-media-gallery.is-image-mode .fh-h3-media-section.is-audio { display: none; }
      .fh-h3-media-section { display: grid; grid-auto-rows: max-content; align-content: start; gap: 4px; min-width: 0; }
      .fh-h3-media-heading {
        overflow: hidden; color: var(--h3-native-widget-muted, rgba(255,255,255,.54)); font-size: 10px; font-weight: 650;
        line-height: 16px; letter-spacing: .035em; text-transform: uppercase; text-overflow: ellipsis; white-space: nowrap;
      }
      .fh-h3-media-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); grid-auto-rows: max-content; align-content: start; gap: 4px; min-width: 0; }
      .fh-h3-media-slot {
        appearance: none; position: relative; display: flex; align-items: center; justify-content: center; min-width: 0; height: var(--fh-h3-image-slot-height); overflow: hidden;
        box-sizing: border-box; padding: 0; border: 1px dashed var(--h3-native-widget-outline, rgba(255,255,255,.18)); border-radius: 7px;
        background: rgba(255,255,255,.035); color: var(--h3-native-widget-muted, rgba(255,255,255,.48)); cursor: pointer;
        transition: border-color .12s ease, background-color .12s ease, opacity .12s ease, transform .12s ease;
      }
      .fh-h3-media-grid.is-video .fh-h3-media-slot { height: var(--fh-h3-video-slot-height); }
      .fh-h3-media-gallery .fh-h3-media-grid.is-audio .fh-h3-media-slot { height: var(--fh-h3-audio-slot-height, 54px); }
      .fh-h3-media-settings-button {
        position: absolute; left: 4px; right: 4px; bottom: 4px; z-index: 3; height: 20px; padding: 0 4px; box-sizing: border-box;
        border: 1px solid rgba(255,255,255,.22); border-radius: 4px; background: rgba(0,0,0,.62); color: rgba(255,255,255,.9);
        font: 600 10px/18px system-ui, -apple-system, "Segoe UI", sans-serif; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .fh-h3-media-settings-button:hover:not(:disabled), .fh-h3-media-settings-button:focus-visible { border-color: rgba(79,150,255,.9); background: rgba(30,60,110,.85); outline: none; }
      .fh-h3-media-settings-button.is-set { border-color: rgba(0,226,187,.7); color: rgb(120,240,215); }
      .fh-h3-media-settings-button:disabled { opacity: .38; cursor: not-allowed; }
      .fh-h3-media-grid.is-video .fh-h3-media-slot-status { bottom: 28px; }
      .fh-h3-video-settings {
        position: fixed; z-index: 10000; width: 300px; max-width: calc(100vw - 16px); box-sizing: border-box; padding: 10px 12px;
        border: 1px solid rgba(255,255,255,.18); border-radius: 8px; background: #1f2126; color: rgba(255,255,255,.9);
        box-shadow: 0 10px 30px rgba(0,0,0,.45); font: 12px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
      }
      .fh-h3-video-settings-title { font-weight: 700; font-size: 13px; margin-bottom: 2px; }
      .fh-h3-video-settings-note { color: rgba(255,255,255,.55); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .fh-h3-video-settings-rows { display: grid; gap: 6px; margin: 8px 0; }
      .fh-h3-video-settings-row { display: grid; grid-template-columns: 78px minmax(0, 1fr); align-items: center; column-gap: 8px; }
      .fh-h3-video-settings-row small { grid-column: 2; color: rgba(255,255,255,.45); font-size: 10px; }
      .fh-h3-video-settings-row input, .fh-h3-video-settings-row select {
        width: 100%; min-width: 0; height: 24px; box-sizing: border-box; padding: 1px 6px; border: 1px solid rgba(255,255,255,.2);
        border-radius: 4px; background: rgba(0,0,0,.3); color: inherit; font: 500 11px/1 Consolas, "Courier New", monospace; outline: none;
      }
      .fh-h3-video-settings-row select { font-family: inherit; }
      .fh-h3-video-settings-row input:focus, .fh-h3-video-settings-row select:focus { border-color: rgba(79,150,255,.9); }
      .fh-h3-video-settings-summary { padding: 5px 7px; border-radius: 4px; background: rgba(0,226,187,.08); color: rgb(150,235,215); font-size: 11px; }
      .fh-h3-video-settings-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
      .fh-h3-video-settings-actions button {
        height: 24px; padding: 0 12px; border: 1px solid rgba(255,255,255,.22); border-radius: 4px; background: rgba(255,255,255,.06);
        color: inherit; cursor: pointer; font: 600 11px/1 system-ui, sans-serif;
      }
      .fh-h3-video-settings-actions button:last-child { border-color: rgba(79,150,255,.8); background: rgba(79,150,255,.22); }
      .fh-h3-audio-trim-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; min-width: 0; }
      .fh-h3-audio-trim-control { display: flex; min-width: 0; gap: 3px; }
      .fh-h3-audio-trim-input {
        display: block; width: 100%; min-width: 0; flex: 1 1 auto; height: 24px; box-sizing: border-box; padding: 1px 5px;
        border: 1px solid var(--h3-native-widget-outline, rgba(255,255,255,.18)); border-radius: 4px;
        background: var(--h3-native-widget-bg, rgba(0,0,0,.22)); color: var(--h3-native-widget-text, rgba(255,255,255,.88));
        font: 500 10px/1 Consolas, "Courier New", monospace; outline: none;
      }
      .fh-h3-audio-trim-input:focus { border-color: var(--h3-native-widget-focus, rgba(79,150,255,.9)); }
      .fh-h3-audio-trim-input:disabled { opacity: .42; cursor: not-allowed; }
      .fh-h3-audio-preview-button { flex: 0 0 24px; width: 24px; height: 24px; padding: 0; border: 1px solid var(--h3-native-widget-outline, rgba(255,255,255,.18)); border-radius: 4px; background: var(--h3-native-widget-bg, rgba(0,0,0,.22)); color: var(--h3-native-widget-text, rgba(255,255,255,.88)); cursor: pointer; font: 700 11px/1 system-ui; }
      .fh-h3-audio-preview-button:hover:not(:disabled), .fh-h3-audio-preview-button:focus-visible { border-color: rgba(79,150,255,.9); background: rgba(79,150,255,.18); outline: none; }
      .fh-h3-audio-preview-button:disabled { opacity: .42; cursor: not-allowed; }
      .fh-h3-media-slot:hover, .fh-h3-media-slot:focus-visible, .fh-h3-media-slot.is-dragover {
        border-color: rgba(0,226,187,.64); background: rgba(0,226,187,.075); outline: none;
      }
      .fh-h3-media-slot.has-media[draggable="true"] { cursor: grab; }
      .fh-h3-media-slot.is-reordering { opacity: .45; cursor: grabbing; }
      .fh-h3-media-slot.is-reorder-target { border-color: rgba(79,150,255,.95); background: rgba(79,150,255,.16); box-shadow: inset 0 0 0 1px rgba(79,150,255,.4); }
      .fh-h3-media-slot:active:not(.is-disabled) { transform: scale(.985); }
      .fh-h3-media-slot.has-media { border-style: solid; border-color: rgba(255,255,255,.18); background: rgba(0,0,0,.28); }
      .fh-h3-media-slot.is-disabled { opacity: .24; cursor: not-allowed; filter: grayscale(.8); }
      .fh-h3-media-slot.is-uploading { cursor: wait; opacity: .68; }
      .fh-h3-media-preview { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; background: #111; pointer-events: none; }
      /* Image cards show the top of the picture (faces / heads), centred horizontally. */
      img.fh-h3-media-preview { object-position: center top; }
      .fh-h3-media-audio-icon { width: 40px; height: 40px; object-fit: contain; opacity: .86; pointer-events: none; }
      .fh-h3-media-slot-badge {
        position: absolute; left: 4px; top: 4px; z-index: 2; display: inline-flex; align-items: center; justify-content: center; width: 17px; height: 17px;
        border-radius: 5px; background: rgba(0,0,0,.68); color: rgba(255,255,255,.9); font: 700 9px/1 Consolas, monospace; pointer-events: none;
      }
      .fh-h3-media-slot-status {
        position: absolute; left: 4px; right: 4px; bottom: 4px; z-index: 2; overflow: hidden; padding: 2px 4px; border-radius: 4px;
        background: rgba(0,0,0,.62); color: rgba(255,255,255,.8); font: 500 8px/12px system-ui, sans-serif; text-overflow: ellipsis; white-space: nowrap; pointer-events: none;
      }
      .fh-h3-media-slot:not(.has-media) .fh-h3-media-slot-status { background: transparent; color: inherit; white-space: normal; text-align: center; }
      .fh-h3-media-slot-clear {
        appearance: none; position: absolute; right: 4px; top: 4px; z-index: 3; display: inline-flex; align-items: center; justify-content: center;
        width: 18px; height: 18px; padding: 0; border: 0; border-radius: 5px; background: rgba(0,0,0,.7); color: #fff; cursor: pointer; font: 700 14px/1 system-ui;
      }
      .fh-h3-media-slot-clear:hover, .fh-h3-media-slot-clear:focus-visible { background: rgba(212,70,70,.9); outline: none; }
      .h3-prompt-editor-wrap {
        position: relative; display: block; width: 100%; height: var(--fh-h3-prompt-height, 96px); flex: 0 0 var(--fh-h3-prompt-height, 96px); min-width: 0; min-height: 0; max-height: none; margin: 0;
        box-sizing: border-box; padding: 0; border-radius: var(--h3-native-widget-radius, 0); overflow: hidden; contain: size layout paint;
      }
      .h3-prompt-editor {
        --h3-prompt-text-size: var(--h3-native-widget-text-size, var(--comfy-textarea-font-size, 12px));
        display: block; width: 100%; height: 100%; min-width: 0; min-height: 0; max-height: 100%; box-sizing: border-box;
        padding: var(--h3-native-widget-padding, 2px);
        padding-bottom: calc(var(--h3-native-widget-padding, 2px) + 24px); overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain;
        white-space: pre-wrap; overflow-wrap: anywhere; border: 0; border-radius: var(--h3-native-widget-radius, 0); outline: none;
        resize: none; background-color: var(--h3-native-widget-bg, var(--comfy-input-bg, #222));
        color: var(--h3-native-widget-text, var(--input-text, #ddd)); caret-color: var(--h3-native-widget-text, var(--input-text, #ddd));
        font-family: Consolas, "Courier New", monospace; font-size: var(--h3-prompt-text-size); font-weight: 400;
        font-style: normal; line-height: var(--h3-native-widget-line-height, normal); letter-spacing: 0;
      }
      .h3-prompt-editor :not(.h3-mention-chip):not(.h3-mention-chip *):not(.h3-dialogue-block):not(.h3-dialogue-block *) {
        font-family: Consolas, "Courier New", monospace !important; font-size: var(--h3-prompt-text-size) !important;
        font-weight: 400 !important; font-style: normal !important; line-height: var(--h3-native-widget-line-height, normal) !important; letter-spacing: 0 !important;
      }
      .h3-prompt-editor-wrap.h3-native-vue-nodes .h3-prompt-editor:focus {
        box-shadow: 0 0 0 1px var(--h3-native-widget-focus, var(--h3-native-widget-outline, rgba(255,255,255,.18)));
      }
      .h3-prompt-editor-wrap.is-external .h3-prompt-editor {
        color: var(--h3-native-widget-muted, rgba(255,255,255,.42)); caret-color: transparent; cursor: not-allowed; opacity: .72;
      }
      .h3-prompt-editor-wrap.is-external .h3-prompt-editor:focus { box-shadow: none; }
      .h3-prompt-editor-wrap.is-loading .h3-prompt-editor { cursor: wait; opacity: .72; }
      .h3-prompt-editor:empty::before { content: attr(data-placeholder); color: var(--h3-native-widget-muted, rgba(255,255,255,.38)); pointer-events: none; }
      .h3-prompt-editor-status {
        position: absolute; left: 12px; bottom: 4px; z-index: 3; display: inline-flex; align-items: center; gap: 5px; max-width: calc(100% - 92px);
        overflow: hidden; color: var(--h3-native-widget-text, rgba(255,255,255,.78)); opacity: .56; pointer-events: none; user-select: none;
        font: 600 9px/18px Consolas, "Courier New", monospace; letter-spacing: 0; white-space: nowrap; text-overflow: ellipsis;
      }
      .h3-prompt-editor-status[hidden] { display: none !important; }
      .h3-prompt-editor-status-spinner {
        display: inline-block; width: 8px; height: 8px; flex: 0 0 8px; box-sizing: border-box; border: 1px solid currentColor; border-radius: 50%;
      }
      .h3-prompt-editor-status.is-loading .h3-prompt-editor-status-spinner { border-right-color: transparent; animation: h3-prompt-status-spin .72s linear infinite; }
      @keyframes h3-prompt-status-spin { to { transform: rotate(360deg); } }
      .h3-prompt-editor-tools {
        position: absolute; right: 14px; bottom: 4px; z-index: 3; display: flex; align-items: center; gap: 3px; pointer-events: auto;
      }
      .h3-prompt-editor-tool {
        appearance: none; display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 18px; padding: 0;
        border: 1px solid transparent; border-radius: 4px; outline: none; background: transparent; box-shadow: none;
        color: var(--h3-native-widget-text, rgba(255,255,255,.78)); opacity: .34; cursor: pointer; user-select: none;
        font: 600 9px/1 Consolas, "Courier New", monospace; letter-spacing: -.4px; transition: opacity .12s ease, background-color .12s ease, border-color .12s ease, color .12s ease;
      }
      .h3-prompt-editor-tool:hover, .h3-prompt-editor-tool:focus-visible {
        opacity: .62; background: rgba(255,255,255,.045); border-color: rgba(255,255,255,.1);
      }
      .h3-prompt-editor-tool.is-active {
        opacity: .5; color: rgba(190,255,244,.88); background: rgba(0,226,187,.04); border-color: rgba(0,226,187,.12);
      }
      .h3-prompt-editor-tool.is-configured { opacity: .46; }
      .h3-prompt-editor-tool.is-loading { opacity: .64; animation: h3-prompt-tool-pulse .8s ease-in-out infinite alternate; }
      .h3-prompt-editor-tool:disabled, .h3-prompt-editor-tool.is-external { opacity: .16; cursor: not-allowed; pointer-events: none; }
      @keyframes h3-prompt-tool-pulse { from { transform: scale(.88); } to { transform: scale(1.06); } }
      .h3-mention-chip {
        display: inline; max-width: 150px; margin: 0 1px; padding: 0; vertical-align: baseline; border: 0; border-radius: 0;
        background: transparent; color: rgba(0,226,187,.98); font-family: inherit; font-size: var(--h3-prompt-text-size, 12px);
        font-weight: 400; line-height: inherit; letter-spacing: 0; user-select: text; cursor: text;
      }
      .h3-mention-chip.is-unresolved { color: #ff9b9b; text-decoration: underline wavy rgba(255,110,110,.86); text-decoration-thickness: 1px; }
      .h3-mention-chip-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: baseline; }
      .h3-dialogue-block {
        display: inline; margin: 0 1px; padding: 2px 4px; vertical-align: 1px; border: 0; border-radius: 4px;
        background: rgba(0,226,187,.14); color: rgba(190,255,244,.98); font-family: Consolas, "Courier New", monospace; font-size: var(--h3-prompt-text-size, 12px);
        box-shadow: inset 0 0 0 1px rgba(0,226,187,.16); font-weight: 400; line-height: calc(1em + 6px); letter-spacing: 0; white-space: pre-wrap;
        -webkit-box-decoration-break: clone; box-decoration-break: clone; user-select: text; cursor: text; outline: none;
      }
      .h3-dialogue-block:focus { background: rgba(0,226,187,.19); box-shadow: inset 0 0 0 1px rgba(0,226,187,.26); }
      .h3-mention-chip-thumb { display: inline-block; width: 16px; height: 16px; margin-right: 2px; object-fit: cover; border-radius: 3px; vertical-align: -2px; background: rgba(255,255,255,.12); user-select: none; }
      .h3-mention-chip-thumb.is-image, .h3-mention-menu-thumb.is-image { background: #5aa9f0; }
      .h3-mention-chip-thumb.is-video, .h3-mention-menu-thumb.is-video { position: relative; background: linear-gradient(135deg, #1557b8, #49b6ff); }
      .h3-mention-chip-thumb.is-video::after {
        content: ""; position: absolute; left: 6px; top: 4px; border-left: 6px solid rgba(255,255,255,.9); border-top: 4px solid transparent; border-bottom: 4px solid transparent;
      }
      .h3-mention-menu-thumb.is-video::after {
        content: ""; position: absolute; left: 13px; top: 10px; border-left: 10px solid rgba(255,255,255,.9); border-top: 7px solid transparent; border-bottom: 7px solid transparent;
      }
      .h3-mention-menu {
        position: fixed; z-index: 10080; width: 198px; min-width: 198px; max-width: 198px; max-height: 360px; overflow: auto; padding: 5px;
        border: 1px solid var(--h3-native-widget-outline, rgba(255,255,255,.16)); border-radius: 8px;
        background: var(--h3-native-menu-bg, rgba(28,28,28,.98)); box-shadow: 0 16px 38px rgba(0,0,0,.42);
        color: var(--h3-native-widget-text, rgba(255,255,255,.94)); font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .h3-mention-menu-title { padding: 6px 8px 7px; color: var(--h3-native-widget-muted, rgba(255,255,255,.62)); font-size: 12px; }
      .h3-mention-menu-empty { padding: 9px 10px; color: var(--h3-native-widget-muted, rgba(255,255,255,.62)); font-size: 12px; }
      .h3-mention-menu-item { display: grid; grid-template-columns: 38px minmax(0,1fr); gap: 8px; align-items: center; min-height: 42px; padding: 4px 7px; border-radius: 6px; cursor: pointer; }
      .h3-mention-menu-item.is-active, .h3-mention-menu-item:hover { background: rgba(160,255,178,.15); }
      .h3-mention-menu-thumb { display: block; width: 36px; height: 36px; object-fit: cover; border-radius: 5px; background: rgba(255,255,255,.1); }
      .h3-mention-menu-main { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 700; }
      .h3-mention-menu-detail { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 2px; color: var(--h3-native-widget-muted, rgba(255,255,255,.55)); font-size: 11px; }
      .h3-optimizer-settings-overlay {
        --h3-settings-bg-base: #1c1e23; --h3-settings-bg-surface: #26282e; --h3-settings-bg-hover: #31343c; --h3-settings-text: #e3e3e3;
        --h3-settings-muted: #a8adb8; --h3-settings-border: rgba(255,255,255,.12); --h3-settings-border-light: rgba(255,255,255,.18);
        --h3-settings-accent: #a8c7fa; --h3-settings-accent-dark: #041e49;
        position: fixed; inset: 0; z-index: 10090; display: flex; align-items: center; justify-content: center; padding: 16px;
        box-sizing: border-box; background: rgba(0,0,0,.58); color: var(--h3-settings-text);
        font-family: "Google Sans", "Segoe UI", system-ui, -apple-system, sans-serif;
      }
      .h3-optimizer-settings-dialog {
        width: min(440px, calc(100vw - 32px)); max-height: calc(100vh - 32px); box-sizing: border-box; overflow: auto; border: 1px solid rgba(255,255,255,.15); border-radius: 16px;
        background: var(--h3-settings-bg-base); color: var(--h3-settings-text); box-shadow: 0 24px 64px rgba(0,0,0,.6), inset 0 1px 0 rgba(255,255,255,.05);
      }
      .h3-optimizer-settings-header { display: flex; align-items: center; justify-content: space-between; gap: 14px; padding: 14px 20px 12px; border-bottom: 1px solid var(--h3-settings-border); }
      .h3-optimizer-settings-title { min-width: 0; color: var(--h3-settings-text); font-size: 17px; font-weight: 600; letter-spacing: 0; }
      .h3-optimizer-settings-header-actions { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; }
      .h3-optimizer-settings-close {
        appearance: none; width: 28px; height: 28px; flex: 0 0 28px; padding: 0; border: 1px solid transparent; border-radius: 8px; background: transparent;
        color: rgba(227,227,227,.56); cursor: pointer; font: inherit; font-size: 17px; font-weight: 500; line-height: 1; transition: background .2s, border-color .2s, color .2s;
      }
      .h3-optimizer-settings-close:hover, .h3-optimizer-settings-close:focus-visible { border-color: rgba(168,199,250,.32); background: rgba(168,199,250,.1); color: #dce7fa; outline: none; }
      .h3-optimizer-settings-form { display: grid; gap: 10px; padding: 14px 20px 12px; }
      .h3-optimizer-settings-row { display: flex; flex-direction: column; align-items: stretch; gap: 5px; min-height: 0; }
      .h3-optimizer-settings-label { color: var(--h3-settings-muted); font-size: 13px; font-weight: 500; }
      .h3-optimizer-settings-control {
        width: 100%; min-width: 0; box-sizing: border-box; height: 34px; padding: 7px 12px; border: 1px solid var(--h3-settings-border); border-radius: 8px;
        background: var(--h3-settings-bg-base); color: var(--h3-settings-text); outline: none; font: inherit; font-size: 14px; transition: border-color .2s, background .2s, box-shadow .2s;
      }
      .h3-optimizer-settings-control:hover { border-color: var(--h3-settings-border-light); }
      .h3-optimizer-settings-control:focus, .h3-optimizer-settings-control.is-open { border-color: var(--h3-settings-accent); background: #1a1b1e; box-shadow: none; }
      .h3-optimizer-settings-select-wrap { position: relative; min-width: 0; width: 100%; user-select: none; }
      .h3-optimizer-settings-select { display: flex; align-items: center; justify-content: space-between; gap: 10px; text-align: left; cursor: pointer; }
      .h3-optimizer-settings-select-value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .h3-optimizer-settings-select-chevron { width: 8px; height: 8px; flex: 0 0 8px; margin: -4px 3px 0 0; border-right: 1.5px solid var(--h3-settings-muted); border-bottom: 1.5px solid var(--h3-settings-muted); transform: rotate(45deg); transition: transform .15s ease-out, border-color .15s ease-out; }
      .h3-optimizer-settings-select:hover .h3-optimizer-settings-select-chevron, .h3-optimizer-settings-select.is-open .h3-optimizer-settings-select-chevron { border-color: var(--h3-settings-text); }
      .h3-optimizer-settings-select.is-open .h3-optimizer-settings-select-chevron { transform: rotate(225deg) translate(-1px, -1px); }
      .h3-optimizer-settings-select-menu {
        position: absolute; top: calc(100% + 6px); left: 0; right: 0; z-index: 100; overflow: hidden; padding: 6px; border: 1px solid rgba(255,255,255,.08); border-radius: 12px;
        background: rgba(38,40,46,.96); backdrop-filter: blur(12px); box-shadow: 0 12px 32px rgba(0,0,0,.6); opacity: 1; transform: translateY(0);
      }
      .h3-optimizer-settings-select-option {
        display: flex; align-items: center; justify-content: space-between; width: 100%; min-height: 38px; padding: 10px 12px; border: 0; border-radius: 8px; background: transparent;
        color: var(--h3-settings-text); cursor: pointer; font: inherit; font-size: 14px; text-align: left; transition: background .12s, color .12s;
      }
      .h3-optimizer-settings-select-option:hover { background: rgba(255,255,255,.06); }
      .h3-optimizer-settings-select-option.is-selected { background: rgba(168,199,250,.1); color: var(--h3-settings-accent); font-weight: 500; }
      .h3-optimizer-settings-select-option.is-selected::after { content: "\\2713"; margin-left: auto; color: currentColor; font-size: 14px; }
      .h3-optimizer-settings-check { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-height: 26px; color: var(--h3-settings-text); font-size: 13px; cursor: pointer; }
      .h3-optimizer-settings-switch { position: relative; display: inline-block; width: 40px; height: 22px; flex: 0 0 40px; padding: 0; border: 0; background: transparent; cursor: pointer; }
      .h3-optimizer-settings-switch-track { position: absolute; inset: 0; display: block; border: 1px solid rgba(255,255,255,.1); border-radius: 22px; background: #22252a; transition: background-color .2s, border-color .2s; }
      .h3-optimizer-settings-switch-thumb { position: absolute; left: 3px; bottom: 3px; width: 16px; height: 16px; border-radius: 50%; background: #747a83; box-shadow: 0 1px 3px rgba(0,0,0,.32); transition: transform .2s, background-color .2s; }
      .h3-optimizer-settings-switch.is-on .h3-optimizer-settings-switch-track { border-color: rgba(255,255,255,.17); background: #30343a; }
      .h3-optimizer-settings-switch.is-on .h3-optimizer-settings-switch-thumb { background: #969ca5; }
      .h3-optimizer-settings-switch.is-on .h3-optimizer-settings-switch-thumb { transform: translateX(18px); }
      .h3-optimizer-settings-switch:focus-visible { outline: 2px solid var(--h3-settings-accent); outline-offset: 3px; border-radius: 12px; }
      .h3-optimizer-settings-error { margin: -3px 20px 2px; color: #f28b82; font-size: 12px; line-height: 1.5; }
      .h3-optimizer-settings-footer { display: flex; justify-content: flex-end; gap: 8px; padding: 0 20px 14px; }
      .h3-optimizer-settings-button {
        appearance: none; min-width: 76px; height: 34px; padding: 0 14px; border: 1px solid rgba(255,255,255,.1); border-radius: 9px; cursor: pointer; font: inherit; font-size: 13px; font-weight: 500; transition: all .2s cubic-bezier(.2,0,0,1);
      }
      .h3-optimizer-settings-button.is-secondary { background: rgba(255,255,255,.05); color: var(--h3-settings-text); }
      .h3-optimizer-settings-button.is-secondary:hover, .h3-optimizer-settings-button.is-secondary:focus-visible { background: rgba(255,255,255,.1); border-color: rgba(255,255,255,.2); color: var(--h3-settings-text); outline: none; transform: translateY(-1px); }
      .h3-optimizer-settings-button.is-primary { border-color: rgba(255,255,255,.16); background: rgba(255,255,255,.07); color: var(--h3-settings-text); font-weight: 600; box-shadow: inset 0 1px 0 rgba(255,255,255,.06); }
      .h3-optimizer-settings-button.is-primary:hover, .h3-optimizer-settings-button.is-primary:focus-visible { border-color: rgba(168,199,250,.5); background: rgba(168,199,250,.16); color: #dce7fa; outline: none; transform: translateY(-1px); box-shadow: inset 0 1px 0 rgba(255,255,255,.08), 0 4px 12px rgba(168,199,250,.08); }
      .h3-optimizer-settings-button.is-header { min-width: 0; width: auto; height: 28px; padding: 0 9px; border-color: transparent; border-radius: 8px; background: transparent; color: rgba(227,227,227,.56); font-size: 12px; font-weight: 500; box-shadow: none; }
      .h3-optimizer-settings-button.is-header:hover, .h3-optimizer-settings-button.is-header:focus-visible { border-color: rgba(168,199,250,.32); background: rgba(168,199,250,.1); color: #dce7fa; outline: none; transform: none; box-shadow: none; }
      .h3-optimizer-settings-button:disabled { cursor: wait; opacity: .52; filter: none; }
    `;
    document.head.append(style);
}

function installResolutionNode(nodeType, nodeData) {
    if (nodeData?.name !== "FeiHouEasyH3Resolution") return;
    const sync = (node) => {
        const custom = isCustomResolution(node);
        for (const name of ["width", "height"]) {
            setConditionalWidgetVisible(node, getWidget(node, name), custom, { adjustHeight: false });
        }
        node.setSize?.([node.size[0], node.computeSize()[1]]);
        node.setDirtyCanvas?.(true, true);
    };
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const result = created?.apply(this, arguments);
        const node = this;
        const resolution = getWidget(this, "resolution");
        if (resolution) {
            const callback = resolution.callback;
            resolution.callback = function () {
                const result = callback?.apply(this, arguments);
                sync(node);
                return result;
            };
        }
        sync(this);
        return result;
    };
    const configured = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
        const result = configured?.apply(this, arguments);
        sync(this);
        return result;
    };
}

function installFaceRefineNode(nodeType, nodeData) {
    if (nodeData?.name !== "FeiHouEasyH3FaceRefine") return;
    const sync = node => {
        const advanced = Boolean(getWidget(node, "advanced")?.value);
        const chunk = getWidget(node, "chunk_frames");
        const faceMode = getWidget(node, "face_mode");
        const multi = ["multi", "多人"].includes(String(faceMode?.value || "single").toLowerCase());
        if (chunk && !["不分段", "240", "192", "120", "72"].includes(String(chunk.value))) {
            const n = Number(chunk.value);
            chunk.value = String([72, 120, 192, 240].find(v => v >= n) || "不分段");
        } else if (chunk) chunk.value = String(chunk.value);
        for (const name of ["canvas_size", "confidence", "crop_factor", "chunk_frames", "sampler_name", "scheduler", "audio_lock", "clean_second_model", "force_offload"]) {
            setConditionalWidgetVisible(node, getWidget(node, name), advanced, {adjustHeight: false});
        }
        setConditionalWidgetVisible(node, faceMode, true, {adjustHeight: false});
        setConditionalWidgetVisible(node, getWidget(node, "target"), !multi, {adjustHeight: false});
        setConditionalWidgetVisible(node, getWidget(node, "max_faces"), multi, {adjustHeight: false});
        setConditionalWidgetVisible(node, getWidget(node, "prompt"), false, {adjustHeight: false});
        node.setSize?.([node.size[0], node.computeSize()[1]]);
        node.setDirtyCanvas?.(true, true);
    };
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const result = created?.apply(this, arguments);
        const node = this;
        // Display order is independent of the canonical positional save order.
        this.__faceCanonicalNames = this.widgets.map(w => w.name);
        this.__faceDefaults = Object.fromEntries(this.widgets.map(w => [w.name, w.value]));
        const offload = getWidget(this, "force_offload");
        if (offload) this.widgets = [...this.widgets.filter(w => w !== offload), offload];
        const toggle = getWidget(this, "advanced");
        const faceMode = getWidget(this, "face_mode");
        if (toggle) {
            const cb = toggle.callback;
            toggle.callback = function () { const r = cb?.apply(this, arguments); sync(node); return r; };
        }
        if (faceMode) {
            const cb = faceMode.callback;
            faceMode.callback = function () { const r = cb?.apply(this, arguments); sync(node); return r; };
        }
        sync(this);
        return result;
    };
    const configured = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
        const info = arguments[0];
        const result = configured?.apply(this, arguments);
        for (const [i, name] of (this.__faceCanonicalNames || []).entries()) {
            const w = getWidget(this, name);
            const value = info?.face_widgets_named?.[name] ?? info?.widgets_values?.[i] ?? this.__faceDefaults?.[name];
            if (w && value !== undefined) w.value = value;
        }
        sync(this); return result;
    };
    const serialized = nodeType.prototype.onSerialize;
    nodeType.prototype.onSerialize = function (info) {
        const result = serialized?.apply(this, arguments);
        const names = this.__faceCanonicalNames || [];
        info.widgets_values = names.map(name => getWidget(this, name)?.value);
        info.face_widgets_named = Object.fromEntries(names.map((name, i) => [name, info.widgets_values[i]]));
        return result;
    };
}

// Media node sockets: one socket point per card section. Every wire dropped on
// it lands on the section's next free socket, numbered in connection order
// (images 1-9, videos 1-3, audio 1-3); unplugging one renumbers the rest. The
// sockets of a section are stacked on the same point, so it reads as one
// socket. A linked socket overrides the card with the same number (the backend
// merges it into Setup). IMAGE videos (e.g. VHS frames) also take a soundtrack
// on a second point just below the video point.
const MEDIA_LINK_GROUPS = [
    { mediaType: "image", prefix: "image_", max: 9, type: "IMAGE", label: "图片" },
    { mediaType: "video", prefix: "video_", max: 3, type: "IMAGE,VIDEO", label: "视频" },
    { mediaType: "audio", prefix: "audio_", max: 3, type: "AUDIO", label: "音频" },
];
const MEDIA_LINK_SPACING = 20;
const MEDIA_NODE_DEFAULT_WIDTH = 480;
// Left/right gutter of the Media node: room to grab the socket and its wires.
const MEDIA_NODE_GUTTER = 28;

function mediaLinkNumber(name, prefix) {
    const match = new RegExp(`^${prefix}(\\d+)$`).exec(String(name || ""));
    return match ? Number(match[1]) : 0;
}

function mediaLinkSourceType(node, input) {
    const link = input?.link != null ? (node.graph || app.graph)?.links?.[input.link] : null;
    return String(link?.type || "").toUpperCase();
}

// The sockets sit on the section headings: no text (it would overprint them);
// a linked card shows 已外接 instead. The real name is kept for the tooltip.
const MEDIA_LINK_LABEL = " ";

function setMediaLinkName(input, name, label) {
    input.name = name;
    input.label = MEDIA_LINK_LABEL;
    input.localized_name = label;
    input.tooltip = label;
}

function syncMediaLinkInputs(node) {
    if (!isMediaNode(node) || node.__h3SyncingMediaLinks || !Array.isArray(node.inputs)) return;
    pinMediaWidgetStart(node);
    node.__h3SyncingMediaLinks = true;
    try {
        for (const group of MEDIA_LINK_GROUPS) {
            const sockets = () => node.inputs
                .map((input, index) => ({ input, index, number: mediaLinkNumber(input?.name, group.prefix) }))
                .filter((item) => item.number > 0);
            // Pair each video with its soundtrack socket before renumbering.
            const audioOf = new Map();
            if (group.mediaType === "video") {
                for (const input of node.inputs) {
                    const match = /^video_(\d+)_audio$/.exec(String(input?.name || ""));
                    if (match) audioOf.set(Number(match[1]), input);
                }
            }
            // Drop free sockets (and the soundtrack of a video that is gone).
            for (const item of sockets().reverse()) {
                if (item.input.link != null) continue;
                const soundtrack = audioOf.get(item.number);
                if (soundtrack) {
                    const index = node.inputs.indexOf(soundtrack);
                    if (index >= 0) node.removeInput(index);
                    audioOf.delete(item.number);
                }
                node.removeInput(node.inputs.indexOf(item.input));
            }
            for (const [number, soundtrack] of [...audioOf]) {
                if (sockets().some((item) => item.number === number)) continue;
                const index = node.inputs.indexOf(soundtrack);
                if (index >= 0) node.removeInput(index);
                audioOf.delete(number);
            }
            // Renumber the linked sockets in order: 1, 2, 3...
            const linked = sockets().sort((a, b) => a.number - b.number);
            linked.forEach((item, position) => {
                const number = position + 1;
                const soundtrack = audioOf.get(item.number);
                setMediaLinkName(item.input, `${group.prefix}${number}`, `${group.label}${number}`);
                if (soundtrack) setMediaLinkName(soundtrack, `video_${number}_audio`, `视频${number}音轨`);
            });
            if (group.mediaType === "video") {
                linked.forEach((item, position) => {
                    const number = position + 1;
                    const name = `video_${number}_audio`;
                    const soundtrack = node.inputs.find((input) => input?.name === name);
                    const wantsSoundtrack = mediaLinkSourceType(node, item.input) === "IMAGE";
                    if (wantsSoundtrack && !soundtrack) {
                        node.addInput(name, "AUDIO", { label: MEDIA_LINK_LABEL, tooltip: `视频${number}音轨` });
                    }
                    if (!wantsSoundtrack && soundtrack && soundtrack.link == null) node.removeInput(node.inputs.indexOf(soundtrack));
                });
            }
            if (linked.length < group.max) {
                const number = linked.length + 1;
                node.addInput(`${group.prefix}${number}`, group.type,
                    { label: MEDIA_LINK_LABEL, tooltip: `${group.label}${number}` });
            }
        }
    } finally {
        node.__h3SyncingMediaLinks = false;
    }
    for (const input of node.inputs) {
        if (MEDIA_LINK_GROUPS.some((group) => mediaLinkNumber(input?.name, group.prefix) > 0)
            || /^video_\d+_audio$/.test(String(input?.name || ""))) input.label = MEDIA_LINK_LABEL;
    }
    node.__h3MediaLinkLayoutKey = "";
    layoutMediaLinkInputs(node);
    markMediaLinkCards(node);
    // Linked sockets are @ references on Setup: refresh its menu and chips.
    requestMentionPreviewRefresh();
    node.setDirtyCanvas?.(true, true);
}

function mediaSectionOffset(node, mediaType) {
    const workbench = node.__feihouMediaWorkbench;
    const widget = node.__feihouMediaGalleryWidget;
    const section = workbench?.querySelector?.(`.fh-h3-media-section.is-${mediaType}`);
    if (!workbench || !widget || !section) return null;
    const scale = Number(app.canvas?.ds?.scale) || 1;
    const top = section.getBoundingClientRect?.().top;
    const base = workbench.getBoundingClientRect?.().top;
    const height = section.getBoundingClientRect?.().height;
    // Hidden DOM (low zoom, collapsed, image-only mode) has no geometry.
    if (!Number.isFinite(top) || !Number.isFinite(base) || !height) return null;
    const widgetY = Number(widget.y ?? widget.last_y);
    if (!Number.isFinite(widgetY)) return null;
    return widgetY + (top - base) / scale;
}

function pinMediaWidgetStart(node) {
    // Widgets normally start below the lowest input slot. The sockets sit next
    // to the cards (inside the gallery), so without a fixed start every socket
    // move pushed the gallery down, which moved the sockets again: endless growth.
    const rows = Math.max(1, node.outputs?.length || 0);
    node.widgets_start_y = rows * (globalThis.LiteGraph?.NODE_SLOT_HEIGHT || 20) + 6;
}

function layoutMediaLinkInputs(node) {
    if (!isMediaNode(node) || !Array.isArray(node.inputs)) return;
    pinMediaWidgetStart(node);
    const offsets = MEDIA_LINK_GROUPS.map((group) => mediaSectionOffset(node, group.mediaType));
    const key = `${offsets.map((y) => (y == null ? "-" : Math.round(y))).join(",")}|${node.inputs.map((i) => i?.name).join(",")}`;
    if (key === node.__h3MediaLinkLayoutKey) return;
    node.__h3MediaLinkLayoutKey = key;
    // Centered in the node's left gutter.
    const x = MEDIA_NODE_GUTTER / 2;
    MEDIA_LINK_GROUPS.forEach((group, groupIndex) => {
        const top = offsets[groupIndex];
        if (top == null) return;
        const ordered = node.inputs
            .filter((input) => mediaLinkNumber(input?.name, group.prefix) > 0)
            .sort((a, b) => mediaLinkNumber(a.name, group.prefix) - mediaLinkNumber(b.name, group.prefix));
        for (const input of ordered) {
            input.pos = [x, top + 8];
            if (group.mediaType !== "video") continue;
            const soundtrack = node.inputs.find((item) => item?.name === `${input.name}_audio`);
            if (soundtrack) soundtrack.pos = [x, top + 8 + MEDIA_LINK_SPACING];
        }
    });
    node.setDirtyCanvas?.(true, false);
}

function markMediaLinkCards(node) {
    for (const group of MEDIA_LINK_GROUPS) {
        for (let number = 1; number <= group.max; number += 1) {
            const input = node.inputs?.find((item) => item?.name === `${group.prefix}${number}`);
            const cell = embeddedMediaCell(node, group.mediaType, number);
            if (!cell) continue;
            const linked = input?.link != null;
            cell.classList.toggle("is-linked", linked);
            cell.dataset.linkedLabel = linked ? "已外接" : "";
            // A linked video's 媒体设置 button explains where to set it instead.
            const settings = group.mediaType === "video" ? cell.querySelector(".fh-h3-media-settings-button") : null;
            if (settings && linked) settings.disabled = false;
        }
    }
}

function installMediaLinkStyles() {
    if (typeof document === "undefined" || document.getElementById("fh-h3-media-link-style")) return;
    const style = document.createElement("style");
    style.id = "fh-h3-media-link-style";
    style.textContent = `
      .fh-h3-media-slot.is-linked { border-style: solid; border-color: rgba(120, 200, 120, .75); }
      .fh-h3-embedded-workbench.is-media-only { margin: 0 ${MEDIA_NODE_GUTTER}px; }
      /* ComfyUI's DOM-widget wrapper spans the whole node width and would swallow
         clicks on the sockets in the gutter; only the gallery itself takes the pointer. */
      .dom-widget:has(> .fh-h3-embedded-workbench.is-media-only) { pointer-events: none !important; }
      .fh-h3-media-slot.is-linked::after {
        content: attr(data-linked-label); position: absolute; top: 4px; right: 4px; z-index: 4; padding: 0 5px;
        border-radius: 4px; background: rgba(40, 120, 40, .85); color: #fff; font: 600 10px/16px system-ui, sans-serif;
      }`;
    document.head.append(style);
}

function freeMediaSocket(node, input) {
    const name = String(input?.name || "");
    if (/^video_\d+_audio$/.test(name)) {
        return node.inputs.findIndex((item) => /^video_\d+_audio$/.test(String(item?.name || "")) && item.link == null);
    }
    const group = MEDIA_LINK_GROUPS.find((item) => mediaLinkNumber(name, item.prefix) > 0);
    if (!group) return -1;
    return node.inputs.findIndex((item) => mediaLinkNumber(item?.name, group.prefix) > 0 && item.link == null);
}

function installMediaLinkHooks(nodeType) {
    installMediaLinkStyles();
    // Pin the widget start before a workflow (or a tab switch) restores the
    // node: otherwise the restored sockets push the gallery down while loading
    // and the node keeps the taller size.
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function onNodeCreatedH3MediaLinks() {
        pinMediaWidgetStart(this);
        return created?.apply(this, arguments);
    };
    const configuring = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function onConfigureH3MediaLinks(info) {
        pinMediaWidgetStart(this);
        for (const input of this.inputs || []) delete input.pos;
        const result = configuring?.apply(this, arguments);
        pinMediaWidgetStart(this);
        this.__h3MediaLinkLayoutKey = "";
        return result;
    };
    // Socket positions follow the cards at draw time; never save them.
    const serializing = nodeType.prototype.onSerialize;
    nodeType.prototype.onSerialize = function onSerializeH3MediaLinks(info) {
        const result = serializing?.apply(this, arguments);
        for (const input of info?.inputs || []) delete input.pos;
        return result;
    };
    const connecting = nodeType.prototype.onConnectInput;
    nodeType.prototype.onConnectInput = function onConnectInputH3MediaLinks(slot, type, output, origin, originSlot) {
        const input = this.inputs?.[slot];
        if (input?.link != null && origin && Number.isInteger(originSlot) && originSlot >= 0) {
            const free = freeMediaSocket(this, input);
            if (free < 0) return false; // the section is full: keep the existing wires
            if (free !== slot) {
                setTimeout(() => origin.connect(originSlot, this, free), 0);
                return false;
            }
        }
        return connecting ? connecting.apply(this, arguments) : true;
    };
    const changed = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function onConnectionsChangeH3MediaLinks() {
        const result = changed?.apply(this, arguments);
        if (!this.__h3SyncingMediaLinks) setTimeout(() => syncMediaLinkInputs(this), 0);
        return result;
    };
    const drawn = nodeType.prototype.onDrawForeground;
    nodeType.prototype.onDrawForeground = function onDrawForegroundH3MediaLinks() {
        const result = drawn?.apply(this, arguments);
        layoutMediaLinkInputs(this);
        return result;
    };
}

function installMediaNode(nodeType, nodeData) {
    if (nodeData?.name !== MEDIA_CLASS) return;
    if (nodeType.prototype.__feihouStandardH3MediaNodeInstalled) return;
    nodeType.prototype.__feihouStandardH3MediaNodeInstalled = true;
    const setup = (node) => {
        node.properties ||= {};
        ensureEmbeddedMedia(node);
        ensureEmbeddedMediaGallery(node);
        // The gallery is the only widget, so its DOM would cover the node's
        // bottom corners. A small empty canvas row keeps the resize grips free.
        if (!getWidget(node, "feihou_h3_media_resize_spacer") && typeof node.addCustomWidget === "function") {
            node.addCustomWidget({
                name: "feihou_h3_media_resize_spacer",
                type: "feihou_h3_spacer",
                value: null,
                serialize: false,
                options: { serialize: false },
                draw() {},
                computeSize: () => [0, 16],
            });
        }
        applyNativeEditorTheme(node.__feihouMediaWorkbench);
        renderEmbeddedMediaGallery(node);
        syncEmbeddedMediaResponsiveLayout(node, { resetBaseline: true });
        setTimeout(() => syncMediaLinkInputs(node), 0);
    };
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function onNodeCreatedH3Media() {
        const result = created?.apply(this, arguments);
        this.title = MEDIA_TITLE;
        setup(this);
        // ComfyUI sets a new node's size to its computed minimum after this
        // hook; widen it afterwards. A node loaded from a workflow (onConfigure)
        // keeps its saved size.
        this.__h3FreshMediaNode = true;
        setTimeout(() => {
            if (!this.__h3FreshMediaNode) return;
            this.__h3FreshMediaNode = false;
            if (Number(this.size?.[0]) >= MEDIA_NODE_DEFAULT_WIDTH) return;
            this.setSize?.([MEDIA_NODE_DEFAULT_WIDTH, this.size[1]]);
            this.setSize?.([MEDIA_NODE_DEFAULT_WIDTH, this.computeSize?.()[1] ?? this.size[1]]);
            syncEmbeddedMediaResponsiveLayout(this, { resetBaseline: true });
            this.setDirtyCanvas?.(true, true);
        }, 0);
        return result;
    };
    const configured = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function onConfigureH3Media(info) {
        const result = configured?.apply(this, arguments);
        this.__h3FreshMediaNode = false;
        if (Array.isArray(info?.properties?.[EMBEDDED_MEDIA_PROP])) {
            this.properties ||= {};
            this.properties[EMBEDDED_MEDIA_PROP] = info.properties[EMBEDDED_MEDIA_PROP];
        }
        setup(this);
        return result;
    };
    installMediaLinkHooks(nodeType);
    const resized = nodeType.prototype.onResize;
    nodeType.prototype.onResize = function onResizeH3Media() {
        const result = resized?.apply(this, arguments);
        syncEmbeddedMediaResponsiveLayout(this);
        return result;
    };
    const serialized = nodeType.prototype.onSerialize;
    nodeType.prototype.onSerialize = function onSerializeH3Media(info) {
        const result = serialized?.apply(this, arguments);
        if (info) {
            info.properties ||= {};
            info.properties[EMBEDDED_MEDIA_PROP] = plainCopy(ensureEmbeddedMedia(this));
        }
        return result;
    };
    const removed = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function onRemovedH3Media() {
        stopEmbeddedAudioPreview(this);
        this.__feihouMediaGallery?.remove?.();
        this.__feihouMediaGallery = null;
        this.__feihouMediaWorkbench = null;
        this.__feihouMediaGalleryWidget = null;
        removeEmbeddedMediaGalleryWidgets(this);
        const result = removed?.apply(this, arguments);
        setTimeout(() => notifyMediaConsumers(null), 0);
        return result;
    };
}

function installMediaBridgeNode(nodeType, nodeData) {
    if (nodeData?.name !== BRIDGE_CLASS) return;
    for (const hook of ["onConfigure", "onConnectionsChange", "onRemoved"]) {
        const previous = nodeType.prototype[hook];
        nodeType.prototype[hook] = function () {
            const result = previous?.apply(this, arguments);
            setTimeout(() => notifyMediaConsumers(this), 0);
            return result;
        };
    }
}

function installRefmodMentionRefresh(nodeType, nodeData) {
    if (!["MiniMaxH3RefModsLoader", "MiniMaxH3RefModsAxis"].includes(nodeData?.name)) return;
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const result = created?.apply(this, arguments);
        for (const widget of this.widgets || []) {
            const callback = widget.callback;
            widget.callback = function () {
                const value = callback?.apply(this, arguments);
                void refreshRefmodCatalog(true);
                requestMentionPreviewRefresh();
                return value;
            };
        }
        void refreshRefmodCatalog(true);
        return result;
    };
    for (const hook of ["onConfigure", "onConnectionsChange", "onRemoved"]) {
        const previous = nodeType.prototype[hook];
        nodeType.prototype[hook] = function () {
            const result = previous?.apply(this, arguments);
            requestMentionPreviewRefresh();
            return result;
        };
    }
}

// Runtime prompt hand-off: a shot-list node can show which prompt is running
// inside the connected Setup node.  The editor renders from the doc property,
// so setting only the widget value would leave the old text on screen.
window.addEventListener("feihou-h3-set-prompt", (event) => {
    const detail = event?.detail || {};
    const text = String(detail.text ?? "");
    if (!text) return;
    const nodes = app.graph?._nodes || [];
    const target = detail.nodeId != null && Number.isFinite(Number(detail.nodeId))
        ? nodes.find((node) => Number(node?.id) === Number(detail.nodeId))
        : nodes.find((node) => node?.type === "FeiHouEasyH3Setup");
    if (!target) return;
    const widget = getWidget(target, "prompt");
    if (!widget) return;
    // Rebuild the rich document: official tags (<Picture 1>, <Video 1>, <Audio 1>)
    // become mention chips again, resolved against the media this node receives.
    const parts = promptPartsFromText(target, text);
    const doc = { version: 1, text: promptDocTextFromParts(parts), parts };
    target.properties ||= {};
    target.properties[PROMPT_DOC_PROP] = doc;
    widget.value = doc.text;
    if (widget._state) widget._state.value = doc.text;
    renderEditorFromNode(target, true);
    target.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
});

app.registerExtension({
    name: "FeiHouEasyH3",
    setup() {
        install();
        installVideoPreviewFollower();
    },
    async refreshComboInNodes() {
        // ComfyUI's R refresh overwrites localized combo options with backend IDs.
        // Reload the catalog so rules saved in another page also become selectable.
        try {
            await loadPromptOptimizerSettings({ force: true });
        } catch (error) {
            console.warn("Easy H3: could not refresh prompt rules; using cached names", error);
            syncPromptOptimizerNodes();
        }
    },
    beforeRegisterNodeDef(nodeType, nodeData) {
        installRefmodMentionRefresh(nodeType, nodeData);
        installFaceRefineNode(nodeType, nodeData);
        installResolutionNode(nodeType, nodeData);
        localizeNodeDefinition(nodeData);
        installLoaderNode(nodeType, nodeData);
        installRemixLoaderNode(nodeType, nodeData);
        installAdapterNode(nodeType, nodeData);
        installOutputNode(nodeType, nodeData);
        installNode(nodeType, nodeData);
        installMediaNode(nodeType, nodeData);
        installMediaBridgeNode(nodeType, nodeData);
    },
});

// ============================================================ Setup Lite
// tela-style prompt box: a row of media tags (click a <Picture N> to fill its
// appearance / environment card), a tool row (模板 / 反向 / 自动补齐 / 预览).
// Looks live in the hidden `looks` widget as JSON keyed by picture number; the
// backend (prompt_fill.py) fills a one-line prompt into six sections at run time.
const LITE_HIDDEN_WIDGETS = ["mode", "advanced", "auto_fill", "negative_prompt", "looks"];
const LITE_TPL_KEY = "feihou_h3_lite_templates";
const LITE_LOOK_FIELDS = [["who", "类型", "女人 / 男人 / 女孩 / 男孩 / 动物 / 机器人…"], ["hair", "发型", "例如：短卷发、高马尾"], ["hairColor", "发色", "例如：黑色"],
    ["top", "上衣", "例如：白色衬衫"], ["bottom", "下装", "例如：牛仔裤"], ["acc", "配饰", "例如：眼镜、围巾"], ["other", "其他", "鞋、袜子、体型、肤色等，可不填"]];
const LITE_ENV_FIELDS = [["place", "地点", "例如：医院病房、海边、咖啡馆"], ["time", "时间", "例如：黄昏"], ["weather", "天气", "例如：晴天"],
    ["light", "光线", "例如：柔和的窗光、暖色灯光"], ["mood", "氛围", "例如：温馨、安静"], ["envOther", "其他", "地面、墙面、主要物件、颜色等，可不填"]];
const LITE_OPTIONS = {
    who: ["女人", "男人", "女孩", "男孩", "猫", "狗", "机器人"],
    hair: ["长直发", "长卷发", "短发", "波波头", "齐刘海", "高马尾", "双马尾", "丸子头", "寸头", "光头"],
    hairColor: ["黑色", "深棕色", "浅棕色", "金色", "银白色", "红色", "粉色", "蓝色"],
    top: ["白色T恤", "衬衫", "针织开衫", "毛衣", "卫衣", "西装外套", "夹克", "吊带", "连衣裙"],
    bottom: ["牛仔裤", "长裤", "短裤", "短裙", "百褶裙", "长裙", "西裤"],
    acc: ["眼镜", "墨镜", "帽子", "耳环", "项链", "发夹", "蝴蝶结", "围巾"],
    other: ["运动鞋", "高跟鞋", "靴子", "过膝袜", "丝袜", "白皙皮肤", "身材高挑"],
    place: ["卧室", "客厅", "办公室", "教室", "咖啡馆", "医院病房", "街道", "公园", "海边", "森林", "舞台", "摄影棚"],
    time: ["清晨", "白天", "黄昏", "夜晚"],
    weather: ["晴天", "阴天", "下雨", "下雪", "起雾"],
    light: ["自然光", "柔和的窗光", "暖色灯光", "冷色灯光", "霓虹灯", "逆光", "舞台灯光"],
    mood: ["温馨", "明亮清新", "安静", "热闹", "梦幻", "冷峻", "复古", "赛博朋克"],
    envOther: ["木地板", "白墙", "落地窗", "绿植", "雨后的湿地面"],
};
const LITE_MULTI = { hair: 1, top: 1, acc: 1, other: 1, light: 1, mood: 1, envOther: 1 };
const LITE_ICONS = {
    image: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 17-5-5-9 8"/></svg>',
    video: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3"/></svg>',
    audio: '<svg viewBox="0 0 24 24"><path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/></svg>',
    doc: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/></svg>',
    minus: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg>',
    spark: '<svg viewBox="0 0 24 24"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5L20 7"/></svg>',
    pen: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
    eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    down: '<svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>',
    up: '<svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg>',
};
let liteTemplateCache = null;

const liteEsc = (value) => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const liteParts = (value) => String(value || "").split(/[、，,]\s*/).map(x => x.trim()).filter(Boolean);
const liteFilled = (look, fields) => !!look && fields.some(([key]) => String(look[key] || "").trim());
const liteHasPerson = (look) => liteFilled(look, LITE_LOOK_FIELDS);
const liteHasEnv = (look) => liteFilled(look, LITE_ENV_FIELDS) || !!(look && look.scene);
const liteLookLine = (look) => [...LITE_LOOK_FIELDS, ...LITE_ENV_FIELDS].map(([key]) => String(look?.[key] || "").trim())
    .filter(Boolean).concat(look?.scene ? ["背景用这张图"] : []).join("，");

function liteLooks(node) {
    try {
        const value = JSON.parse(String(getWidgetValue(node, "looks", "{}") || "{}"));
        return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
        return {};
    }
}

function setLiteWidget(node, name, value) {
    const widget = getWidget(node, name);
    if (!widget) return;
    widget.value = value;
    if (widget._state) widget._state.value = value;
    node.setDirtyCanvas?.(true, true);
    app.graph?.change?.();
}

function saveLiteLooks(node, looks) {
    const clean = {};
    for (const [key, look] of Object.entries(looks || {})) {
        if (!look || typeof look !== "object") continue;
        if (liteHasPerson(look) || liteHasEnv(look) || look.scene === false) clean[key] = look;
    }
    setLiteWidget(node, "looks", JSON.stringify(clean));
}

function litePromptText(node) {
    if (node.__h3Editor) syncPromptFromEditor(node, false);
    return String(getWidgetValue(node, "prompt", "") || "");
}

function setLitePrompt(node, text) {
    const widget = getWidget(node, "prompt");
    if (!widget) return;
    const parts = promptPartsFromText(node, text);
    const doc = { version: 1, text: promptDocTextFromParts(parts), parts };
    node.properties ||= {};
    node.properties[PROMPT_DOC_PROP] = doc;
    widget.value = doc.text;
    if (widget._state) widget._state.value = doc.text;
    renderEditorFromNode(node, true);
    pushPromptHistory(node);
    node.setDirtyCanvas?.(true, true);
    app.graph?.change?.();
}

function insertLiteTag(node, tag) {
    const editor = node.__h3Editor;
    if (!editor) return;
    editor.focus();
    const selection = window.getSelection?.();
    if (selection && (!selection.rangeCount || !editor.contains(selection.anchorNode))) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
    }
    if (insertTextWithMentionChips(node, editor, tag)) {
        syncPromptFromEditor(node);
        pushPromptHistory(node);
    }
}

function liteMediaCounts(options) {
    const count = (type) => options.filter(item => item.type === type).length;
    const videos = count("video");
    // A gallery video's soundtrack becomes <Audio N> in the backend; the browser
    // cannot tell whether a video has sound, so assume it does.
    return { images: count("image"), videos, audios: count("audio") || (videos ? 1 : 0) };
}

function ensureLiteBar(node) {
    const workbench = node.__feihouMediaWorkbench;
    if (!workbench) return;
    let bar = node.__h3LiteBar;
    if (!bar) {
        bar = document.createElement("div");
        bar.className = "fh-h3-lite-bar";
        bar.addEventListener("pointerdown", (event) => event.stopPropagation());
        bar.addEventListener("click", (event) => onLiteBarClick(node, event));
        bar.addEventListener("input", (event) => {
            if (event.target?.dataset?.liteNeg) setLiteWidget(node, "negative_prompt", event.target.value);
        });
        bar.addEventListener("keydown", (event) => event.stopPropagation());
        bar.addEventListener("pointerenter", () => renderLiteBar(node));
        if (typeof ResizeObserver === "function") {
            // Node width changes how many tags fit on the first row.
            new ResizeObserver(() => syncLiteMore(node)).observe(bar);
        }
        node.__h3LiteBar = bar;
    }
    if (bar.parentElement !== workbench) workbench.append(bar);
    applyNativeEditorTheme(bar);
    renderLiteBar(node);
}

function renderLiteBar(node, options = null) {
    const bar = node.__h3LiteBar;
    if (!bar) return;
    options ||= mentionOptions(node);
    const looks = liteLooks(node);
    const autoFill = asBoolean(getWidgetValue(node, "auto_fill", true), true);
    node.properties ||= {};
    const showNeg = !!node.properties.feihou_lite_show_negative;
    const open = !!node.properties.feihou_lite_assets_open;
    const assets = options.filter(item => ["image", "video", "audio"].includes(item.type));
    const signature = JSON.stringify([assets.map(item => [item.tag, item.previewUrl]), looks, autoFill, showNeg, open]);
    if (bar.__liteSignature === signature) return;
    bar.__liteSignature = signature;
    const chips = assets.map(item => {
        const picture = item.type === "image" ? item.ordinal : 0;
        const look = picture ? looks[String(picture)] : null;
        const done = picture && (liteHasPerson(look) || liteHasEnv(look));
        const title = picture
            ? (done ? `已填：${liteLookLine(look)} · 点一下修改` : "点一下填写这张图的人物外貌或环境，会带进自动补齐的提示词。不填容易照抄原片")
            : `在光标处插入 ${item.tag}`;
        const state = picture ? (done ? "is-done" : "is-todo") : "is-insert";
        const badge = picture ? (done ? `${LITE_ICONS.check}已填` : `${LITE_ICONS.pen}未填`) : `${LITE_ICONS.plus}插入`;
        return `<button type="button" class="fh-lite-asset ${state}" data-lite-tag="${liteEsc(item.tag)}" ${picture ? `data-lite-look="${picture}"` : ""} title="${liteEsc(title)}">`
            + `${LITE_ICONS[item.type] || ""}<span>${liteEsc(item.tag.slice(1, -1))}</span><em>${badge}</em></button>`;
    }).join("");
    bar.innerHTML = `<div class="fh-lite-assets-box ${open ? "is-open" : ""}">`
        + `<div class="fh-lite-row fh-lite-assets">${chips || '<span class="fh-lite-empty">把 Media 节点接到 h3_media，人物图和视频会出现在这里</span>'}</div>`
        + `<button type="button" class="fh-lite-more" data-lite-act="more" hidden></button></div>`
        + `<div class="fh-lite-row fh-lite-tools">`
        + `<button type="button" class="fh-lite-chip" data-lite-act="tpl" title="内置的人物替换 / 动作迁移模板，也可以把当前提示词存成模板">${LITE_ICONS.doc}<span>模板</span></button>`
        + `<button type="button" class="fh-lite-chip ${showNeg ? "is-on" : ""}" data-lite-act="neg" title="反向提示词（仅 cfg > 1 时生效）">${LITE_ICONS.minus}<span>反向</span></button>`
        + `<button type="button" class="fh-lite-chip ${autoFill ? "is-on" : ""}" data-lite-act="fill" title="打开后提示词只写一句话就行（例如：把 <Video 1> 里的人换成 <Picture 1> 里的人），运行时按固定规则补齐成 H3 的六段式。已经是六段式的不会再动">${LITE_ICONS.spark}<span>自动补齐</span></button>`
        + `<button type="button" class="fh-lite-chip" data-lite-act="preview" title="看看补齐后实际送进模型的提示词">${LITE_ICONS.eye}<span>预览</span></button>`
        + `</div>`
        + (showNeg ? `<textarea class="fh-lite-neg" data-lite-neg="1" spellcheck="false" placeholder="反向提示词（不想出现的内容）">${liteEsc(getWidgetValue(node, "negative_prompt", ""))}</textarea>` : "");
    // More tags (or the 反向 box) take room from the prompt box, not from the node.
    syncLiteMore(node);
}

// Folded: one row of tags and a "+N 展开" button; unfolded: every tag and 收起.
function syncLiteMore(node) {
    const bar = node.__h3LiteBar;
    const row = bar?.querySelector?.(".fh-lite-assets");
    const more = bar?.querySelector?.(".fh-lite-more");
    if (!row || !more) return;
    const open = !!node.properties?.feihou_lite_assets_open;
    const chips = [...row.querySelectorAll(".fh-lite-asset")];
    row.style.maxHeight = "";
    const top = chips[0]?.offsetTop ?? 0;
    const hidden = chips.filter(chip => chip.offsetTop > top + 2);
    more.hidden = !hidden.length;
    if (!hidden.length) return;
    const todo = hidden.filter(chip => chip.classList.contains("is-todo")).length;
    if (!open) row.style.maxHeight = `${chips[0].offsetHeight}px`;
    more.classList.toggle("has-todo", !open && todo > 0);
    more.innerHTML = open ? `收起 ${LITE_ICONS.up}` : `+${hidden.length} 展开 ${LITE_ICONS.down}`;
    more.title = open ? "只显示第一行素材标签"
        : `还有 ${hidden.length} 个素材标签没显示${todo ? `，其中 ${todo} 张图还没填外貌/环境` : ""}，点一下展开`;
}

function onLiteBarClick(node, event) {
    const button = event.target?.closest?.("button");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    if (button.dataset.liteLook) return openLiteLookCard(node, button, Number(button.dataset.liteLook));
    if (button.dataset.liteTag) return insertLiteTag(node, button.dataset.liteTag);
    const act = button.dataset.liteAct;
    if (act === "more") {
        node.properties ||= {};
        node.properties.feihou_lite_assets_open = !node.properties.feihou_lite_assets_open;
        renderLiteBar(node);
        node.setDirtyCanvas?.(true, true);
    } else if (act === "fill") {
        setLiteWidget(node, "auto_fill", !asBoolean(getWidgetValue(node, "auto_fill", true), true));
        renderLiteBar(node);
    } else if (act === "neg") {
        node.properties ||= {};
        node.properties.feihou_lite_show_negative = !node.properties.feihou_lite_show_negative;
        renderLiteBar(node);
    } else if (act === "tpl") {
        void openLiteTemplateMenu(node, button);
    } else if (act === "preview") {
        void openLitePreview(node, button);
    }
}

function closeLitePopover() {
    const pop = document.querySelector(".fh-lite-pop");
    if (pop) {
        pop.__liteClose?.();
        pop.remove();
    }
}

function openLitePopover(anchor, className, html) {
    closeLitePopover();
    const pop = document.createElement("div");
    pop.className = `fh-lite-pop ${className}`;
    pop.innerHTML = html;
    applyNativeEditorTheme(pop);
    document.body.append(pop);
    const place = () => {
        const rect = anchor.getBoundingClientRect();
        const width = pop.offsetWidth;
        const height = pop.offsetHeight;
        pop.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - width - 8))}px`;
        const above = rect.top - height - 8;
        pop.style.top = `${Math.max(8, above > 8 ? above : Math.min(rect.bottom + 8, innerHeight - height - 8))}px`;
    };
    place();
    const outside = (event) => { if (!pop.contains(event.target) && !anchor.contains(event.target)) closeLitePopover(); };
    const key = (event) => { if (event.key === "Escape") { event.stopPropagation(); closeLitePopover(); } };
    setTimeout(() => {
        window.addEventListener("pointerdown", outside, true);
        window.addEventListener("keydown", key, true);
    }, 0);
    pop.__liteClose = () => {
        window.removeEventListener("pointerdown", outside, true);
        window.removeEventListener("keydown", key, true);
    };
    pop.__litePlace = place;
    for (const type of ["pointerdown", "wheel", "keydown"]) pop.addEventListener(type, (event) => event.stopPropagation());
    return pop;
}

function openLiteLookCard(node, anchor, picture) {
    const looks = liteLooks(node);
    const key = String(picture);
    const look = looks[key] = looks[key] || {};
    const option = mentionOptions(node).find(item => item.type === "image" && item.ordinal === picture);
    const tag = `<Picture ${picture}>`;
    let page = !liteHasPerson(look) && liteHasEnv(look) ? "env" : "person";
    const pop = openLitePopover(anchor, "fh-lite-look", "");
    const fields = () => page === "env" ? LITE_ENV_FIELDS : LITE_LOOK_FIELDS;
    const save = () => { saveLiteLooks(node, looks); renderLiteBar(node); };
    const paint = () => {
        for (const chip of pop.querySelectorAll("[data-opt]")) {
            const k = chip.dataset.opt;
            const on = LITE_MULTI[k] ? liteParts(look[k]).includes(chip.dataset.v) : String(look[k] || "").trim() === chip.dataset.v;
            chip.classList.toggle("is-on", on);
        }
        for (const tab of pop.querySelectorAll("[data-page]")) {
            tab.classList.toggle("has", tab.dataset.page === "env" ? liteHasEnv(look) : liteHasPerson(look));
        }
    };
    const draw = (focus = true) => {
        const env = page === "env";
        pop.innerHTML = `<div class="fh-lite-look-head">${option?.previewUrl ? `<img src="${liteEsc(option.previewUrl)}" alt="">` : `<span class="fh-lite-thumb">${LITE_ICONS.image}</span>`}`
            + `<div><b>${liteEsc(tag.slice(1, -1))} 的${env ? "环境" : "外貌"}</b><span>${env
                ? "填了会带进自动补齐的提示词，把背景换成这里描述的样子。不填就保留参考视频原来的背景。"
                : "填了会带进自动补齐的提示词，告诉模型要换成什么样的人。想到什么填什么，不用全填。"}</span></div></div>`
            + `<div class="fh-lite-tabs"><button type="button" data-page="person" class="${env ? "" : "is-on"}">人物<i></i></button><button type="button" data-page="env" class="${env ? "is-on" : ""}">环境<i></i></button></div>`
            + (env ? `<div class="fh-lite-scene ${picture > 1 ? "" : "is-off"}"><div><b>背景用这张图</b><span>${picture > 1
                ? "打开后这张图当场景图：地点、布局和物件按它来，不再当作人物的另一个角度"
                : "第一张固定是人物图。在这里填的环境，会用文字描述新的背景"}</span></div>`
                + `<button type="button" class="fh-lite-toggle ${look.scene && picture > 1 ? "is-on" : ""}" data-a="scene" ${picture > 1 ? "" : "disabled"}></button></div>` : "")
            + fields().map(([k, label, placeholder]) => `<label class="fh-lite-field"><span>${label}</span><input data-k="${k}" value="${liteEsc(look[k] || "")}" placeholder="${liteEsc(placeholder)}" maxlength="80"></label>`
                + `<div class="fh-lite-opts">${(LITE_OPTIONS[k] || []).map(v => `<button type="button" data-opt="${k}" data-v="${liteEsc(v)}">${liteEsc(v)}</button>`).join("")}</div>`).join("")
            + `<div class="fh-lite-foot"><button type="button" data-a="ins">插入 ${liteEsc(tag)}</button><span></span><button type="button" data-a="clear">清空这一页</button><button type="button" class="is-primary" data-a="ok">完成</button></div>`;
        pop.__litePlace?.();
        paint();
        if (focus) ([...pop.querySelectorAll("input")].find(x => !x.value) || pop.querySelector("input"))?.focus();
    };
    // From picture 2 on: a card with only the environment filled becomes the scene picture.
    const autoScene = (k) => {
        if (picture > 1 && look.scene === undefined && look[k] && LITE_ENV_FIELDS.some(([x]) => x === k) && !liteHasPerson(look)) {
            look.scene = true;
            pop.querySelector('[data-a="scene"]')?.classList.add("is-on");
        }
    };
    pop.addEventListener("input", (event) => {
        const k = event.target?.dataset?.k;
        if (!k) return;
        look[k] = event.target.value;
        autoScene(k);
        save();
        paint();
    });
    pop.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || !event.target?.dataset?.k) return;
        event.preventDefault();
        const inputs = [...pop.querySelectorAll("input")];
        const index = inputs.indexOf(event.target);
        if (index < inputs.length - 1) inputs[index + 1].focus();
        else closeLitePopover();
    });
    pop.addEventListener("click", (event) => {
        const button = event.target?.closest?.("button");
        if (!button || button.disabled) return;
        if (button.dataset.page) {
            if (page !== button.dataset.page) { page = button.dataset.page; draw(); }
            return;
        }
        if (button.dataset.opt) {
            const k = button.dataset.opt;
            const v = button.dataset.v;
            if (LITE_MULTI[k]) {
                const parts = liteParts(look[k]);
                parts.includes(v) ? parts.splice(parts.indexOf(v), 1) : parts.push(v);
                look[k] = parts.join("、");
            } else {
                look[k] = String(look[k] || "").trim() === v ? "" : v;
            }
            const input = pop.querySelector(`input[data-k="${k}"]`);
            if (input) input.value = look[k];
            autoScene(k);
            save();
            paint();
            input?.focus();
            return;
        }
        const action = button.dataset.a;
        if (action === "scene") {
            look.scene = !look.scene;
            button.classList.toggle("is-on", !!look.scene);
            save();
            paint();
        } else if (action === "clear") {
            for (const [k] of fields()) delete look[k];
            if (page === "env") delete look.scene;
            save();
            draw();
        } else if (action === "ins") {
            closeLitePopover();
            insertLiteTag(node, tag);
        } else if (action === "ok") {
            closeLitePopover();
        }
    });
    draw();
}

function liteUserTemplates() {
    try {
        const value = JSON.parse(localStorage.getItem(LITE_TPL_KEY) || "[]");
        return Array.isArray(value) ? value : [];
    } catch {
        return [];
    }
}

async function liteConfirm(title, message) {
    const dialog = app.extensionManager?.dialog;
    if (typeof dialog?.confirm === "function") {
        try {
            return !!(await dialog.confirm({ title, message }));
        } catch { /* fall back to the browser dialog */ }
    }
    return window.confirm(`${title}\n${message}`);
}

async function applyLiteTemplate(node, text) {
    closeLitePopover();
    if (litePromptText(node).trim() && !(await liteConfirm("用模板替换当前提示词？", "现在框里写的内容会被模板覆盖。"))) return;
    setLitePrompt(node, text);
}

async function openLiteTemplateMenu(node, anchor) {
    if (!liteTemplateCache) {
        try {
            const response = await api.fetchApi("/feihou_easy_h3/lite_templates");
            const data = await response.json();
            liteTemplateCache = Array.isArray(data?.templates) ? data.templates : null;
        } catch {
            liteTemplateCache = null;
        }
    }
    const builtin = liteTemplateCache || [];
    const mine = liteUserTemplates();
    const item = (kind, index, name, removable = false) => `<div class="fh-lite-menu-item"><button type="button" data-tpl="${kind}" data-i="${index}">${LITE_ICONS.doc}<span>${liteEsc(name)}</span></button>`
        + (removable ? `<button type="button" class="fh-lite-menu-del" data-del="${index}" title="删除这个模板">×</button>` : "") + `</div>`;
    const pop = openLitePopover(anchor, "fh-lite-menu",
        builtin.map((t, i) => item("builtin", i, t.name)).join("")
        + (mine.length ? `<hr>${mine.map((t, i) => item("mine", i, t.name, true)).join("")}` : "")
        + `<hr><div class="fh-lite-menu-item"><button type="button" data-save="1"><span>＋ 把当前提示词存为模板</span></button></div>`);
    pop.addEventListener("click", (event) => {
        const button = event.target?.closest?.("button");
        if (!button) return;
        if (button.dataset.del != null) {
            const list = liteUserTemplates();
            list.splice(Number(button.dataset.del), 1);
            localStorage.setItem(LITE_TPL_KEY, JSON.stringify(list));
            void openLiteTemplateMenu(node, anchor);
            return;
        }
        if (button.dataset.save) {
            const text = litePromptText(node).trim();
            closeLitePopover();
            if (!text) return window.alert("提示词是空的");
            const name = window.prompt("给这个模板起个名字", text.slice(0, 12));
            if (!name || !name.trim()) return;
            localStorage.setItem(LITE_TPL_KEY, JSON.stringify([...liteUserTemplates(), { name: name.trim(), text }]));
            return;
        }
        const list = button.dataset.tpl === "mine" ? liteUserTemplates() : builtin;
        const template = list[Number(button.dataset.i)];
        if (template) void applyLiteTemplate(node, template.text);
    });
}

async function openLitePreview(node, anchor) {
    const prompt = litePromptText(node);
    const counts = liteMediaCounts(mentionOptions(node));
    const pop = openLitePopover(anchor, "fh-lite-preview", `<div class="fh-lite-preview-head"><b>补齐后的提示词</b><span>读取中…</span></div>`);
    let data = null;
    try {
        const response = await api.fetchApi("/feihou_easy_h3/lite_fill", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ prompt, looks: liteLooks(node), ...counts }),
        });
        data = await response.json();
    } catch (error) {
        data = { ok: false, error: String(error?.message || error) };
    }
    if (!pop.isConnected) return;
    const autoFill = asBoolean(getWidgetValue(node, "auto_fill", true), true);
    let note;
    let text = prompt;
    if (!data?.ok) note = `预览失败：${data?.error || "未知错误"}`;
    else if (data.prompt) {
        text = data.prompt;
        note = autoFill ? "运行时按这个发送（会按实际接入的素材再补一次）" : "「自动补齐」没打开，运行时会原样发送框里的内容";
    } else if (data.six) note = "已经是六段式，原样发送";
    else if (!counts.images || !counts.videos) note = "至少要一张人物图和一段参考视频才会补齐，现在会原样发送";
    else note = "提示词是空的";
    pop.innerHTML = `<div class="fh-lite-preview-head"><b>补齐后的提示词</b><span>${liteEsc(note)}</span></div>`
        + `<pre>${liteEsc(text || "（空）")}</pre>`
        + `<div class="fh-lite-foot"><span></span>${data?.prompt ? '<button type="button" data-a="write">写进提示词框</button>' : ""}<button type="button" class="is-primary" data-a="ok">关闭</button></div>`;
    pop.__litePlace?.();
    pop.addEventListener("click", (event) => {
        const action = event.target?.closest?.("button")?.dataset?.a;
        if (action === "write") {
            closeLitePopover();
            setLitePrompt(node, data.prompt);
        } else if (action === "ok") {
            closeLitePopover();
        }
    });
}

(() => {
    if (typeof document === "undefined") return;
    const style = document.createElement("style");
    style.textContent = `
      .fh-h3-lite-bar { flex: 0 0 auto; display: flex; flex-direction: column; gap: 6px; min-width: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
      .fh-lite-row { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; min-width: 0; }
      .fh-lite-tools { padding-top: 6px; border-top: 1px solid var(--h3-native-widget-outline, rgba(255,255,255,.1)); }
      .fh-lite-empty { font-size: 11px; color: var(--h3-native-widget-muted, rgba(255,255,255,.42)); }
      .fh-lite-chip { appearance: none; display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 9px; border-radius: 999px; cursor: pointer;
        border: 1px solid var(--h3-native-widget-outline, rgba(255,255,255,.18)); background: transparent; color: var(--h3-native-widget-text, #ddd);
        font: 500 11px/1 system-ui, sans-serif; opacity: .82; transition: opacity .12s, background-color .12s, border-color .12s; }
      .fh-lite-chip:hover { opacity: 1; background: rgba(255,255,255,.06); }
      .fh-lite-chip svg, .fh-lite-pop svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; flex: 0 0 auto; }
      .fh-lite-assets { gap: 6px; }
      .fh-lite-assets-box { display: flex; align-items: flex-start; gap: 6px; min-width: 0; }
      .fh-lite-assets-box .fh-lite-assets { flex: 1 1 auto; overflow: hidden; }
      .fh-lite-more { appearance: none; flex: 0 0 auto; display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 9px; border-radius: 7px; cursor: pointer;
        border: 1px dashed rgba(250,199,117,.55); background: rgba(239,159,39,.08); color: #fac775; font: 600 11px/1 system-ui, sans-serif; white-space: nowrap; }
      .fh-lite-more:hover { background: rgba(239,159,39,.18); border-style: solid; }
      .fh-lite-more[hidden] { display: none; }
      .fh-lite-more.has-todo { box-shadow: 0 0 0 1px rgba(239,159,39,.35), 0 0 8px rgba(239,159,39,.35); }
      .fh-lite-more svg { width: 11px; height: 11px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
      .fh-lite-asset { appearance: none; display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 4px 0 10px; border-radius: 7px; cursor: pointer;
        border: 1px solid; font: 600 12px/1 system-ui, sans-serif; transition: transform .1s, filter .12s, box-shadow .12s; }
      .fh-lite-asset:hover { filter: brightness(1.18); transform: translateY(-1px); box-shadow: 0 3px 10px rgba(0,0,0,.35); }
      .fh-lite-asset:active { transform: translateY(0); }
      .fh-lite-asset svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; flex: 0 0 auto; }
      .fh-lite-asset em { display: inline-flex; align-items: center; gap: 3px; height: 18px; padding: 0 7px 0 5px; margin-left: 2px; border-radius: 5px; font: 600 11px/1 system-ui, sans-serif; font-style: normal; }
      .fh-lite-asset em svg { width: 11px; height: 11px; stroke-width: 2.6; }
      .fh-lite-asset.is-todo { color: #fac775; border-color: #ba7517; background: rgba(239,159,39,.16); }
      .fh-lite-asset.is-todo em { color: #412402; background: #ef9f27; }
      .fh-lite-asset.is-done { color: #9fe1cb; border-color: #1d9e75; background: rgba(29,158,117,.2); }
      .fh-lite-asset.is-done em { color: #04342c; background: #5dcaa5; }
      .fh-lite-asset.is-insert { color: #cecbf6; border-color: #534ab7; background: rgba(127,119,221,.18); }
      .fh-lite-asset.is-insert em { color: #26215c; background: #afa9ec; }
      .fh-lite-chip.is-on { color: #b5d4f4; border-color: rgba(133,183,235,.55); background: rgba(55,138,221,.18); opacity: 1; }
      .fh-lite-neg { width: 100%; min-height: 44px; box-sizing: border-box; resize: vertical; padding: 6px 8px; border: 0; border-radius: var(--h3-native-widget-radius, 4px);
        background: var(--h3-native-widget-bg, #222); color: var(--h3-native-widget-text, #ddd); font: 400 12px/1.4 Consolas, "Courier New", monospace; outline: none; }
      .fh-lite-pop { position: fixed; z-index: 10000; box-sizing: border-box; padding: 12px; border-radius: 10px; font: 400 12px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
        background: var(--h3-native-menu-bg, #1f1f1f); color: var(--h3-native-widget-text, #ddd); border: 1px solid var(--h3-native-widget-outline, rgba(255,255,255,.18)); box-shadow: 0 10px 30px rgba(0,0,0,.45); }
      .fh-lite-look { width: 340px; max-height: calc(100vh - 16px); overflow-y: auto; }
      .fh-lite-look-head { display: flex; gap: 10px; align-items: center; margin-bottom: 8px; }
      .fh-lite-look-head img, .fh-lite-thumb { width: 40px; height: 52px; object-fit: cover; border-radius: 6px; flex: 0 0 auto; background: rgba(255,255,255,.06); display: inline-flex; align-items: center; justify-content: center; }
      .fh-lite-look-head b { display: block; font-weight: 600; }
      .fh-lite-look-head span { display: block; color: var(--h3-native-widget-muted, rgba(255,255,255,.5)); font-size: 11px; line-height: 1.4; }
      .fh-lite-tabs { display: flex; gap: 6px; margin-bottom: 6px; }
      .fh-lite-tabs button, .fh-lite-opts button, .fh-lite-foot button, .fh-lite-menu-item button { appearance: none; cursor: pointer; font: 500 11px/1 system-ui, sans-serif; color: inherit;
        border: 1px solid var(--h3-native-widget-outline, rgba(255,255,255,.18)); background: transparent; border-radius: 999px; }
      .fh-lite-tabs button { position: relative; padding: 5px 12px; }
      .fh-lite-tabs button.has i { position: absolute; top: 2px; right: 3px; width: 5px; height: 5px; border-radius: 50%; background: #5dcaa5; }
      .fh-lite-tabs button.is-on, .fh-lite-opts button.is-on, .fh-lite-foot .is-primary { color: #b5d4f4; border-color: rgba(133,183,235,.6); background: rgba(55,138,221,.2); }
      .fh-lite-field { display: grid; grid-template-columns: 36px minmax(0, 1fr); gap: 8px; align-items: center; margin-top: 7px; }
      .fh-lite-field span { color: var(--h3-native-widget-muted, rgba(255,255,255,.55)); }
      .fh-lite-field input { min-width: 0; height: 26px; box-sizing: border-box; padding: 0 8px; border-radius: 6px; outline: none; color: inherit; font: inherit;
        background: var(--h3-native-widget-bg, #222); border: 1px solid transparent; }
      .fh-lite-field input:focus { border-color: rgba(133,183,235,.6); }
      .fh-lite-opts { display: flex; flex-wrap: wrap; gap: 4px; margin: 5px 0 0 44px; }
      .fh-lite-opts button { padding: 3px 8px; opacity: .85; }
      .fh-lite-scene { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 8px; margin: 4px 0; border-radius: 8px; background: rgba(255,255,255,.04); }
      .fh-lite-scene.is-off { opacity: .55; }
      .fh-lite-scene b { display: block; font-weight: 600; }
      .fh-lite-scene span { display: block; font-size: 11px; color: var(--h3-native-widget-muted, rgba(255,255,255,.5)); }
      .fh-lite-toggle { appearance: none; position: relative; flex: 0 0 32px; width: 32px; height: 18px; border-radius: 999px; border: 0; cursor: pointer; background: rgba(255,255,255,.18); }
      .fh-lite-toggle::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff; transition: left .12s; }
      .fh-lite-toggle.is-on { background: #378add; }
      .fh-lite-toggle.is-on::after { left: 16px; }
      .fh-lite-foot { display: flex; gap: 6px; align-items: center; margin-top: 10px; }
      .fh-lite-foot span { flex: 1 1 auto; }
      .fh-lite-foot button { padding: 6px 12px; }
      .fh-lite-menu { min-width: 220px; padding: 6px; }
      .fh-lite-menu hr { border: 0; border-top: 1px solid var(--h3-native-widget-outline, rgba(255,255,255,.12)); margin: 5px 2px; }
      .fh-lite-menu-item { display: flex; align-items: center; gap: 4px; }
      .fh-lite-menu-item button { border: 0; border-radius: 6px; padding: 7px 8px; display: flex; gap: 6px; align-items: center; flex: 1 1 auto; text-align: left; }
      .fh-lite-menu-item button:hover { background: rgba(255,255,255,.07); }
      .fh-lite-menu-item .fh-lite-menu-del { flex: 0 0 auto; padding: 4px 8px; opacity: .6; }
      .fh-lite-preview { width: 520px; max-width: calc(100vw - 16px); }
      .fh-lite-preview-head b { display: block; font-weight: 600; }
      .fh-lite-preview-head span { display: block; font-size: 11px; color: var(--h3-native-widget-muted, rgba(255,255,255,.5)); }
      .fh-lite-preview pre { max-height: 50vh; overflow: auto; margin: 8px 0 0; padding: 8px; border-radius: 6px; white-space: pre-wrap; word-break: break-word;
        background: var(--h3-native-widget-bg, #222); font: 400 11px/1.5 Consolas, "Courier New", monospace; }
    `;
    document.head.append(style);
})();
