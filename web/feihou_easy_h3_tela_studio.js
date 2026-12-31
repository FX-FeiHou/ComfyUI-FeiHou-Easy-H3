// Easy H3 Tela Studio: H3-tela Studio's workbench as one wide ComfyUI node.
//
// Built like the Studio client — mode tabs on top, a preview stage
// with the prompt under it, settings on both sides — but as a ComfyUI node: it uses
// the ComfyUI theme colours, the media stay in the linked FeiHou Easy H3 Media node
// (shown here only as tags to insert), and the model files come from the linked
// Tela 模型 node.  Left: the everyday settings.  Centre: the result next to the
// source video (side by side or with a wipe slider), the past results, the prompt.
// Right: sampling, output (auto save to ComfyUI/output) and the advanced options.  The tela
// runtime (status, download, location) lives on the Tela 模型 node only.  A 分镜提示词 / 制作包分镜加载器 on production_shot takes over the
// prompt and the length: one block per run, the next one queued, the film joined at the end.
//
// The whole panel state lives in the node's `studio` widget (JSON, hidden); the
// seed stays a real ComfyUI widget (with control_after_generate), shown on the
// panel.  The Media node's gallery is sent with the prompt as the hidden
// `studio_media` input.  Results come back through onExecuted (`tela_studio`) and
// are kept in the node's properties.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { hideWidget } from "./feihou_easy_h3_tela.js";
import { parseClockRange } from "./feihou_easy_h3_media_settings.js";

const NODE = "FeiHouEasyH3TelaStudio";
const MEDIA_CLASS = "FeiHouEasyH3Media";
const BRIDGE_CLASS = "FeiHouEasyH3MediaBridge";
const MODEL_CLASS = "FeiHouEasyH3TelaModels";
const SHOT_CLASSES = { FeiHouEasyH3ShotPrompts: "分镜 md", FeiHouEasyH3ProductionPackLoader: "制作包" };
const MEDIA_PROP = "feihou_h3_embedded_media";
const HISTORY_PROP = "tela_studio_history";
const COUNT_PROP = "tela_studio_count";
const LIVE_PROP = "tela_studio_live_preview";   // false: 显示采样预览 switched off
const HISTORY_MAX = 12;
const LIMITS = { image: 9, video: 3, audio: 3 };
const OFFSET = { image: 0, video: 9, audio: 12 };
const TAG = { image: "Picture", video: "Video", audio: "Audio" };
const KIND = { image: "图片", video: "视频", audio: "音频" };
const FPS = 24;
const MULTISTEP = new Set(["res_multistep", "dpmpp_2m", "dpmpp_2m_sde", "er_sde", "dpmpp_3m_sde"]);
const SEED_MODES = [["randomize", "每次随机"], ["fixed", "固定"], ["increment", "递增"], ["decrement", "递减"]];
const NODE_SIZE = [1320, 800];
const MIN_WIDTH = 1120;
const PANEL_MIN_HEIGHT = 620;

const SVG = (body) => `<svg class="ic" viewBox="0 0 24 24">${body}</svg>`;
const ICON = {
  eye: SVG('<path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>'),
  multi: SVG('<circle cx="9" cy="8" r="3.2"/><circle cx="16.5" cy="9.5" r="2.6"/><path d="M3.5 19c.6-3.3 2.9-5 5.5-5s4.9 1.7 5.5 5M14 14.6c.8-.4 1.6-.6 2.5-.6 2.2 0 4 1.4 4.5 4.2"/>'),
  replace: SVG('<circle cx="8" cy="8" r="3"/><path d="M3 18.5c.5-3 2.6-4.5 5-4.5s4.5 1.5 5 4.5"/><path d="M15 6h5l-2-2M20 6l-2 2M20 17h-5l2 2M15 17l2-2"/>'),
  fl: SVG('<rect x="2.5" y="6" width="7" height="12" rx="1.6"/><rect x="14.5" y="6" width="7" height="12" rx="1.6"/><path d="M10.5 12h3M12.4 10.6 13.8 12l-1.4 1.4"/>'),
  t2v: SVG('<path d="M4 5.5h10M9 5.5V18"/><path d="M14.5 13.5h6M14.5 17h4"/><path d="m17.5 5 .9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z"/>'),
  dice: SVG('<rect x="4" y="4" width="16" height="16" rx="3.5"/><circle cx="9" cy="9" r="1.1" fill="currentColor"/><circle cx="15" cy="15" r="1.1" fill="currentColor"/><circle cx="15" cy="9" r="1.1" fill="currentColor"/><circle cx="9" cy="15" r="1.1" fill="currentColor"/>'),
  alert: SVG('<path d="M12 4 21 19.5H3Z"/><path d="M12 10v4M12 17h.01"/>'),
  chev: SVG('<path d="m6 9 6 6 6-6"/>'),
  play: SVG('<path d="M7 5v14l12-7Z" fill="currentColor"/>'),
  pause: SVG('<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor"/>'),
  sound: SVG('<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4Z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>'),
  mute: SVG('<path d="M4 9.5h3.5L12 6v12l-4.5-3.5H4Z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>'),
  film: SVG('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M8 4.5v15M16 4.5v15M3.5 9.5H8M3.5 14.5H8M16 9.5h4.5M16 14.5h4.5"/>'),
  scissors: SVG('<circle cx="6" cy="6.5" r="2.5"/><circle cx="6" cy="17.5" r="2.5"/><path d="M8.2 7.8 20 18M8.2 16.2 20 6"/>'),
  arrow: SVG('<path d="M4 12h15M14 7l5 5-5 5"/>'),
};

// ---------------------------------------------------------------- styles

const CSS = `
.fh-studio{--bg:var(--component-node-widget-background,var(--comfy-input-bg,#222));--bg2:var(--comfy-menu-secondary-bg,rgba(255,255,255,.06));
  --panel:rgba(0,0,0,.16);--fg:var(--component-node-foreground,var(--input-text,#ddd));--muted:var(--descrip-text,#999);
  --line:var(--border-color,#4e4e4e);--accent:var(--p-primary-color,#4a8fe7);--accent-fg:var(--p-primary-contrast-color,#fff);
  --warn:#e0a84a;--bad:#e06c6c;--ok:#5bbf7a;
  /* Nodes 2.0 sizes a widget row from its content: size containment keeps the panel at the height the node gives it. */
  contain:size;contain-intrinsic-height:${PANEL_MIN_HEIGHT}px;
  position:relative;box-sizing:border-box;width:100%;height:100%;display:flex;flex-direction:column;gap:6px;color:var(--fg);overflow:hidden;
  font-size:12px;line-height:1.45;font-family:inherit}
.fh-studio *{box-sizing:border-box}
.fh-studio svg.ic{width:14px;height:14px;flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.fh-studio .scroll{overflow:auto;scrollbar-width:thin}
.fh-studio .grow{flex:1}
.fh-studio .top{flex:none;display:flex;align-items:center;gap:8px;min-width:0}
.fh-studio .tabs{display:flex;border:1px solid var(--line);border-radius:6px;overflow:hidden;flex:none}
.fh-studio .tab{all:unset;display:flex;align-items:center;gap:5px;padding:4px 12px;cursor:pointer;color:var(--muted);background:var(--bg);font-size:12px}
.fh-studio .tab+.tab{border-left:1px solid var(--line)}
.fh-studio .tab:hover{color:var(--fg)}
.fh-studio .tab.on{color:var(--accent-fg);background:var(--accent)}
.fh-studio .chip{display:flex;align-items:center;gap:5px;padding:3px 9px;border-radius:6px;font-size:11.5px;color:var(--muted);background:var(--bg);border:1px solid var(--line);white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}
.fh-studio .chip b{color:var(--fg);font-weight:600}
.fh-studio .chip.bad{color:var(--warn);border-color:var(--warn)}
@keyframes fhsPulse{50%{opacity:.3}}
.fh-studio .chip.alert{all:unset;box-sizing:border-box;cursor:pointer;display:flex;align-items:center;gap:5px;padding:3px 9px;border-radius:6px;font-size:11.5px;
  color:var(--warn);border:1px solid color-mix(in srgb,var(--warn) 55%,transparent);background:color-mix(in srgb,var(--warn) 10%,var(--bg));
  white-space:nowrap;min-width:0;max-width:380px;overflow:hidden}
.fh-studio .chip.alert span{overflow:hidden;text-overflow:ellipsis}
.fh-studio .chip.alert b{color:var(--warn)}
.fh-studio .chip.alert:hover{border-color:var(--warn)}
.fh-studio .chip.shot b{color:var(--accent)}
.fh-studio .cols{flex:1;min-height:0;display:grid;grid-template-columns:var(--lw,258px) 6px minmax(0,1fr) 6px var(--rw,284px);gap:0}
.fh-studio .vsplit,.fh-studio .hsplit{position:relative;flex:none;touch-action:none;z-index:2}
.fh-studio .vsplit{cursor:col-resize}
.fh-studio .hsplit{height:6px;cursor:row-resize}
.fh-studio .vsplit::after,.fh-studio .hsplit::after{content:"";position:absolute;border-radius:2px;background:transparent;transition:background .12s}
.fh-studio .vsplit::after{top:30%;bottom:30%;left:2px;width:2px}
.fh-studio .hsplit::after{left:30%;right:30%;top:2px;height:2px}
.fh-studio .vsplit:hover::after,.fh-studio .hsplit:hover::after,.fh-studio .vsplit.on::after,.fh-studio .hsplit.on::after{background:var(--accent)}
.fh-studio .col{min-height:0;display:flex;flex-direction:column;border-radius:6px;background:var(--panel);border:1px solid var(--line)}
.fh-studio .col-head{flex:none;display:flex;align-items:center;gap:6px;padding:5px 9px;border-bottom:1px solid var(--line);font-weight:600;font-size:12px}
.fh-studio .col-head small{font-weight:400;color:var(--muted);font-size:11px}
.fh-studio .col-body{flex:1;min-height:0;padding:7px 9px 9px}
.fh-studio .seg{display:flex;gap:2px;flex:1}
.fh-studio .seg button{all:unset;flex:1;text-align:center;padding:2px 0;border-radius:4px;cursor:pointer;font-size:11.5px;color:var(--muted);font-weight:600}
.fh-studio .seg button:hover{color:var(--fg)}
.fh-studio .seg button.on{color:var(--accent-fg);background:var(--accent)}
.fh-studio .center{min-width:0;min-height:0;display:flex;flex-direction:column;gap:0}
.fh-studio .stage{flex:1;min-height:200px;display:flex;flex-direction:column;border-radius:6px;border:1px solid var(--line);background:#111;overflow:hidden}
.fh-studio .stage-top,.fh-studio .stage-bar{flex:none;display:flex;align-items:center;gap:5px;padding:4px 6px;background:var(--panel);min-width:0}
.fh-studio .stage-top{border-bottom:1px solid var(--line)}
.fh-studio .stage-bar{border-top:1px solid var(--line)}
.fh-studio .meta{color:var(--muted);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.fh-studio .area{position:relative;flex:1;min-height:0;display:flex;align-items:stretch;justify-content:center;gap:6px;padding:6px}
.fh-studio .pane{position:relative;flex:1;min-width:0;display:flex;align-items:center;justify-content:center}
.fh-studio .pane video,.fh-studio .pane img{max-width:100%;max-height:100%;object-fit:contain;border-radius:3px;background:#000}
.fh-studio .pane .cap{position:absolute;left:6px;top:4px;padding:0 6px;border-radius:3px;font-size:10.5px;color:#eee;background:rgba(0,0,0,.6);pointer-events:none;z-index:2}
.fh-studio .pane.res{flex:1.001}
.fh-studio .pane.res .cap{background:var(--accent);color:var(--accent-fg)}
.fh-studio .pane .miss{color:var(--muted);font-size:11px;border:1px dashed var(--line);border-radius:4px;padding:18px 12px;text-align:center}
.fh-studio .to{align-self:center;color:var(--muted)}
.fh-studio .wipe{position:relative;height:100%;max-width:100%;aspect-ratio:var(--ar,9/16);cursor:ew-resize;touch-action:none}
.fh-studio .wipe video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;max-width:none;max-height:none;border-radius:0}
.fh-studio .wipe .top-v{clip-path:inset(0 0 0 var(--x,50%))}
.fh-studio .wipe .line{position:absolute;top:0;bottom:0;left:var(--x,50%);width:2px;margin-left:-1px;background:var(--accent);pointer-events:none}
.fh-studio .wipe .line::after{content:"";position:absolute;top:50%;left:50%;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:var(--accent);border:2px solid #fff}
.fh-studio .wipe .cap{position:absolute;left:6px;top:4px;z-index:2;padding:0 6px;border-radius:3px;font-size:10.5px;color:#eee;background:rgba(0,0,0,.6);pointer-events:none}
.fh-studio .wipe .cap.r{left:auto;right:6px;background:var(--accent);color:var(--accent-fg)}
.fh-studio .hello{align-self:center;text-align:center;color:var(--muted);font-size:12px;line-height:1.8}
.fh-studio .hello .ic{width:30px;height:30px;display:block;margin:0 auto 4px}
.fh-studio .scrub{flex:1;min-width:60px;accent-color:var(--accent);height:14px}
.fh-studio .time{color:var(--muted);font-size:11px;font-family:Consolas,monospace;white-space:nowrap}
.fh-studio .saved{color:var(--ok);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:240px}
.fh-studio a.b{text-decoration:none}
.fh-studio .hi{all:unset;box-sizing:border-box;flex:none;cursor:pointer;padding:2px 8px;border-radius:4px;font-size:11px;color:var(--fg);background:var(--bg);border:1px solid var(--line);white-space:nowrap}
.fh-studio .hi small{color:var(--muted);margin-left:4px}
.fh-studio .hi:hover{border-color:var(--muted)}
.fh-studio .hi.on{border-color:var(--accent);color:var(--accent)}
.fh-studio .prompt{flex:none;display:flex;flex-direction:column;gap:5px;padding:6px;border-radius:6px;background:var(--panel);border:1px solid var(--line)}
.fh-studio textarea{width:100%;resize:none;padding:6px 8px;border-radius:4px;outline:none;color:var(--fg);background:var(--bg);border:1px solid var(--line);font-size:12px;line-height:1.55;font-family:inherit}
.fh-studio textarea:focus{border-color:var(--accent)}
.fh-studio textarea.main{height:var(--ta,92px)}
.fh-studio textarea.neg{height:44px}
.fh-studio .tools{flex:none;display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.fh-studio .tok{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:3px;padding:1px 7px;border-radius:4px;cursor:pointer;font-size:11px;color:var(--fg);background:var(--bg);border:1px solid var(--line);white-space:nowrap}
.fh-studio .tok:hover{border-color:var(--muted)}
.fh-studio .tok.tag{font-family:Consolas,monospace;color:var(--accent)}
.fh-studio .tok.on{border-color:var(--accent);color:var(--accent)}
.fh-studio .cnt{color:var(--muted);font-size:10.5px}
.fh-studio .warns{display:flex;flex-direction:column;gap:2px}
.fh-studio .warns div{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--warn)}
.fh-studio .field{margin-top:10px}
.fh-studio .field:first-child{margin-top:0}
.fh-studio .fl{display:flex;align-items:baseline;gap:6px;margin-bottom:4px;color:var(--fg);font-size:11.5px;font-weight:600}
.fh-studio .fl small{font-weight:400;color:var(--muted)}
.fh-studio .row{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.fh-studio .row+.row{margin-top:5px}
.fh-studio .lbl{color:var(--muted);font-size:11px;white-space:nowrap}
.fh-studio .pill,.fh-studio .b{all:unset;box-sizing:border-box;cursor:pointer;display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:4px;font-size:11.5px;color:var(--fg);background:var(--bg);border:1px solid var(--line);white-space:nowrap}
.fh-studio .pill:hover,.fh-studio .b:hover{border-color:var(--muted)}
.fh-studio .pill.on,.fh-studio .b.on{color:var(--accent-fg);background:var(--accent);border-color:var(--accent)}
.fh-studio .pill.dis{opacity:.4;cursor:default}
.fh-studio .b.ghost{background:transparent;border-color:transparent;color:var(--muted)}
.fh-studio .desc{margin-top:5px;color:var(--muted);font-size:11px;line-height:1.5}
.fh-studio .hint{margin-top:4px;color:var(--muted);font-size:10.5px;line-height:1.5}
.fh-studio .warn{margin-top:5px;color:var(--warn);font-size:11px}
.fh-studio .grid2{display:grid;grid-template-columns:1fr 1fr;gap:5px 8px}
.fh-studio .grid2>label{display:flex;flex-direction:column;gap:2px;min-width:0}
.fh-studio .grid2 .row{flex-wrap:nowrap}
.fh-studio .grid2 .row input{flex:1;width:auto;min-width:0}
.fh-studio select,.fh-studio input[type=number],.fh-studio input[type=text]{height:24px;width:100%;padding:0 6px;border-radius:4px;outline:none;color:var(--fg);font-size:12px;font-family:inherit;background:var(--bg);border:1px solid var(--line);min-width:0}
.fh-studio select:focus,.fh-studio input:focus{border-color:var(--accent)}
.fh-studio input.short{width:64px}
.fh-studio .sw{all:unset;cursor:pointer;display:inline-flex;align-items:center;gap:6px;color:var(--fg);font-size:11.5px}
.fh-studio .sw i{position:relative;flex:none;width:26px;height:14px;border-radius:7px;background:var(--bg);border:1px solid var(--line)}
.fh-studio .sw i::after{content:"";position:absolute;left:1px;top:1px;width:10px;height:10px;border-radius:50%;background:var(--muted);transition:transform .12s}
.fh-studio .sw.on i{background:var(--accent);border-color:var(--accent)}
.fh-studio .sw.on i::after{background:var(--accent-fg);transform:translateX(12px)}
.fh-studio .seed{display:flex;align-items:center;gap:4px}
.fh-studio .seed input{flex:1;font-family:Consolas,monospace}
.fh-studio .seed select{width:84px;flex:none}
.fh-studio .sec{margin-top:6px;border-radius:4px;border:1px solid var(--line);background:var(--bg)}
.fh-studio .sec:first-child{margin-top:0}
.fh-studio .sec>.head{all:unset;box-sizing:border-box;width:100%;display:flex;align-items:center;gap:6px;padding:4px 8px;cursor:pointer;color:var(--fg);font-size:11.5px;font-weight:600}
.fh-studio .sec>.head small{font-weight:400;color:var(--muted);font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;text-align:right}
.fh-studio .sec>.head .ic{color:var(--muted);transition:transform .12s;transform:rotate(-90deg)}
.fh-studio .sec.open>.head .ic{transform:none}
.fh-studio .sec>.head .dot{width:6px;height:6px;border-radius:50%;background:var(--line);flex:none}
.fh-studio .sec.active>.head .dot{background:var(--accent)}
.fh-studio .sec>.sec-body{padding:2px 8px 8px}
.fh-studio .list{display:flex;flex-direction:column;gap:4px;margin-top:4px}
.fh-studio .item{display:flex;align-items:center;gap:4px}
.fh-studio .item select{flex:1}
.fh-studio .item input{width:54px;flex:none}
.fh-studio .hlwrap{position:relative;flex:none;height:var(--ta,92px);border-radius:4px;background:var(--bg)}
.fh-studio .hlwrap.tall{height:calc(var(--ta,92px) + 28px)}
.fh-studio .hlwrap textarea{position:absolute;inset:0;height:100%;box-sizing:border-box;background:transparent;scrollbar-width:thin;scrollbar-gutter:stable}
.fh-studio .hlwrap .hl{position:absolute;inset:0;box-sizing:border-box;padding:6px 8px;border:1px solid transparent;font-size:12px;line-height:1.55;font-family:inherit;white-space:pre-wrap;overflow-wrap:break-word;word-break:break-word;overflow:hidden;color:transparent;pointer-events:none;scrollbar-width:thin;scrollbar-gutter:stable}
.fh-studio .hl mark{color:transparent;border-radius:3px;background:color-mix(in srgb,var(--accent) 30%,transparent)}
.fh-studio .hl mark.bad{background:color-mix(in srgb,#e5534b 45%,transparent)}
.fh-studio .hl mark.d{background:color-mix(in srgb,#d29922 32%,transparent)}
.fh-studio .hl mark.shot{background:color-mix(in srgb,#57ab5a 30%,transparent)}
.fh-studio .hl mark.seg{background:color-mix(in srgb,#e5534b 55%,transparent)}
.fh-studio .atpop{position:absolute;z-index:17;min-width:200px;max-width:300px;max-height:240px;overflow:auto;padding:3px;border-radius:6px;background:var(--comfy-menu-bg,#1f1f1f);border:1px solid var(--line);box-shadow:0 8px 24px rgba(0,0,0,.5)}
.fh-studio .atpop button{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:7px;width:100%;padding:3px 7px;border-radius:4px;cursor:pointer;font-size:12px;color:var(--fg)}
.fh-studio .atpop button.on{background:var(--bg2)}
.fh-studio .atpop img,.fh-studio .atpop .ph{width:26px;height:26px;border-radius:3px;object-fit:cover;flex:none;background:var(--bg);display:grid;place-items:center;font-size:10px;color:var(--muted)}
.fh-studio .atpop b{font-family:Consolas,monospace;color:var(--accent);font-weight:500}
.fh-studio .atpop small{color:var(--muted)}
.fh-studio .modal{position:absolute;inset:0;z-index:20;display:grid;place-items:center;background:rgba(0,0,0,.45)}
.fh-studio .modal>div{width:min(720px,86%);max-height:84%;display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:8px;background:var(--comfy-menu-bg,#1f1f1f);border:1px solid var(--line);box-shadow:0 12px 36px rgba(0,0,0,.6)}
.fh-studio .modal .mh{display:flex;align-items:center;gap:8px}
.fh-studio .modal .mh b{font-size:13px}
.fh-studio .kinds{display:flex;gap:2px;margin-left:4px;padding-left:6px;border-left:1px solid var(--line)}
.fh-studio .runbar{flex:none;padding:5px 8px 6px;background:var(--bg2);border-bottom:1px solid var(--line)}
.fh-studio .runbar.fail b{color:#e66}
.fh-studio .prog{display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--fg);min-width:0}
.fh-studio .prog .pt{display:flex;align-items:baseline;gap:6px;min-width:0}
.fh-studio .prog .pt b{font-weight:600;color:var(--accent);white-space:nowrap}
.fh-studio .prog .pt span{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fh-studio .prog .pt .grow{flex:1}
.fh-studio .prog .pl{display:grid;grid-template-columns:30px 1fr 38px;align-items:center;gap:6px;color:var(--muted);font-size:10.5px}
.fh-studio .prog .pl em{font-style:normal;text-align:right;font-variant-numeric:tabular-nums}
.fh-studio .prog .tr{position:relative;height:5px;border-radius:3px;background:rgba(127,127,127,.22);overflow:hidden}
.fh-studio .prog .tr i{position:absolute;left:0;top:0;bottom:0;border-radius:3px;background:var(--accent);transition:width .35s}
.fh-studio .prog .tr.all i{background:#3fb37f}
.fh-studio .prog .tr.wait i{width:30%!important;animation:fhslide 1.2s linear infinite}
@keyframes fhslide{from{left:-30%}to{left:100%}}
.fh-studio .segs.face button{padding:4px 0}
.fh-studio .wcfg{display:flex;flex-direction:column;gap:8px;margin-top:9px}
.fh-studio .wline{display:flex;align-items:center;gap:8px}
.fh-studio .wline>span{flex:none;width:26px;font-size:11px;color:var(--muted)}
.fh-studio .wpick{flex:1;display:flex;gap:5px;min-width:0}
.fh-studio .wpick button{all:unset;box-sizing:border-box;flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;gap:1px;padding:4px 4px 3px;border-radius:5px;border:1px solid var(--line);background:var(--bg);cursor:pointer;line-height:1.25}
.fh-studio .wpick b{font-size:11.5px;font-weight:600;color:var(--fg)}
.fh-studio .wpick small{font-size:10px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.fh-studio .wpick button:hover{border-color:var(--muted)}
.fh-studio .wpick button.on{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 14%,var(--bg))}
.fh-studio .wpick button.on b{color:var(--accent)}
.fh-studio .wmeter{flex:1;display:flex;align-items:center;gap:3px;min-width:0}
.fh-studio .wmeter i{flex:1;height:12px;border-radius:3px;border:1px solid var(--line);background:var(--bg);cursor:pointer;transition:background .12s}
.fh-studio .wmeter i:hover{border-color:var(--muted)}
.fh-studio .wmeter i.on{border-color:transparent;background:var(--accent)}
.fh-studio .wvid:empty{display:none}
.fh-studio .wvid video{display:block;width:100%;max-height:320px;object-fit:contain;margin-top:9px;border-radius:5px;background:#000}
.fh-studio .wmeter em{flex:none;margin-left:5px;min-width:50px;text-align:right;font-style:normal;font-size:11px;color:var(--fg);white-space:nowrap}
.fh-studio .modal video{max-width:100%;max-height:58vh;align-self:center;border-radius:4px;background:#000}
.fh-studio .modal pre{margin:0;flex:1;min-height:80px;overflow:auto;white-space:pre-wrap;word-break:break-word;padding:8px;border-radius:5px;background:var(--bg);font-size:12px;line-height:1.55;font-family:inherit}
.fh-studio .winwarn{display:flex;flex-direction:column;gap:5px;padding:6px 8px;border-radius:5px;background:color-mix(in srgb,#d29922 12%,var(--bg));border:1px solid color-mix(in srgb,#d29922 55%,transparent);font-size:11.5px;line-height:1.5}
.fh-studio .winwarn .wins{display:flex;gap:4px;flex-wrap:wrap}
.fh-studio .winwarn .wins i{font-style:normal;padding:0 6px;border-radius:3px;background:var(--bg);border:1px solid var(--line);font-size:11px}
.fh-studio .winwarn .wins i em{font-style:normal;color:var(--muted);margin-left:4px}
.fh-studio .winwarn .acts{display:flex;gap:5px;flex-wrap:wrap}
.fh-studio .mdlist{display:flex;flex-direction:column;gap:5px}
.fh-studio .mdlist .mh{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--muted)}
.fh-studio .mdlist .mh .segs{flex:none;width:auto}
.fh-studio .mdlist .mh .segs button{white-space:nowrap;padding:2px 9px;flex:none}
.fh-studio .sect{display:flex;align-items:center;gap:8px;margin-top:3px;font-size:11px;font-weight:600;color:var(--fg);letter-spacing:.02em}
.fh-studio .sect::after{content:"";flex:1;height:1px;background:var(--line)}
.fh-studio .sect small{font-weight:400;color:var(--muted)}
.fh-studio .sect .more{order:2;font-weight:400;padding:0 6px}
.fh-studio .mdchips{position:relative;display:grid;grid-template-columns:repeat(auto-fill,minmax(158px,1fr));gap:4px;max-height:104px;overflow-y:auto;padding-right:2px;scrollbar-width:thin}
.fh-studio .mdc{display:flex;flex-direction:column;gap:3px;min-width:0;padding:4px 8px;border-radius:5px;cursor:pointer;background:var(--bg);border:1px solid var(--line);font-size:11px}
.fh-studio .mdc:hover{border-color:var(--muted)}
.fh-studio .mdc.on{border-color:var(--accent);box-shadow:inset 3px 0 0 var(--accent)}
.fh-studio .mdc.off{opacity:.55}
.fh-studio .mdc.bad{border-color:#e5534b}
.fh-studio .mdc .r1,.fh-studio .mdc .r2{display:flex;align-items:center;gap:5px;min-width:0}
.fh-studio .mdc input{margin:0;width:13px;height:13px;flex:none}
.fh-studio .mdc .r1 b{flex:none;font-size:12px}
.fh-studio .mdc .st{flex:none;font-style:normal;font-size:10px;padding:0 5px;border-radius:3px;background:var(--bg2);color:var(--muted)}
.fh-studio .mdc .st.done{color:#57ab5a}
.fh-studio .mdc .st.run{color:var(--accent)}
.fh-studio .mdc .st.fail{color:#e5534b}
.fh-studio .mdc .tm{margin-left:auto;flex:none;color:var(--muted);font-family:Consolas,monospace;font-size:10px}
.fh-studio .mdc .refs{flex:none;display:flex;gap:3px}
.fh-studio .mdc .ref{padding:0 5px;border-radius:3px;font-size:10.5px;color:var(--accent);background:color-mix(in srgb,var(--accent) 14%,transparent);border:1px solid color-mix(in srgb,var(--accent) 35%,transparent);cursor:default}
.fh-studio .mdc .ref.miss{color:#e5534b;border-color:color-mix(in srgb,#e5534b 45%,transparent);background:transparent}
.fh-studio .mdc .tg{flex:1;min-width:0;font-size:10.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fh-studio .mdc .ed{flex:none;color:#d29922}
.fh-studio .peek{position:absolute;z-index:30;pointer-events:none;padding:4px;border-radius:6px;background:var(--comfy-menu-bg,#1f1f1f);border:1px solid var(--line);box-shadow:0 10px 28px rgba(0,0,0,.6)}
.fh-studio .peek img,.fh-studio .peek video{display:block;max-width:220px;max-height:220px;border-radius:4px;background:#000}
.fh-studio .peek span{display:block;margin-top:3px;font-size:10.5px;color:var(--muted);text-align:center}
.fh-studio .mdlist .hint.warn{color:#e5534b}
.fh-studio .cutrow{display:flex;gap:4px;flex-wrap:wrap;margin-top:5px}
.fh-studio .vtrim{flex:none;box-sizing:border-box;align-self:stretch;width:auto;margin:0 6px 6px;padding:8px 10px 9px;border-radius:8px;background:var(--bg2);border:1px solid var(--line)}
.fh-studio .vtrim .vnums{flex-wrap:wrap}
.fh-studio .vtrim .vnum{flex:0 1 150px;min-width:84px}
.fh-studio .vtrim .vnums .b{flex:none}
.fh-studio .vtrim .vnum+.b{margin-left:auto}
.fh-studio .vtrim{position:relative}
.fh-studio .pane{position:relative}
.fh-studio .vcover{position:absolute;z-index:2;pointer-events:none;image-rendering:auto}
.fh-studio .vrow{display:flex;align-items:stretch;gap:6px}
.fh-studio .vrow .vtrack{flex:1;min-width:0}
.fh-studio .vplay{flex:none;width:30px;display:flex;align-items:center;justify-content:center;padding:0;border-radius:6px;border:1px solid var(--line);background:var(--bg);color:var(--fg);cursor:pointer}
.fh-studio .vplay:hover{border-color:var(--accent);color:var(--accent)}
.fh-studio .vplay svg{width:14px;height:14px}
.fh-studio .vph{position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:#fff;box-shadow:0 0 3px rgba(0,0,0,.8);pointer-events:none;z-index:3}
.fh-studio .vname{display:flex;align-items:center;gap:6px;min-width:0;margin:0 0 7px;font-size:11px;color:var(--muted)}
.fh-studio .vname svg{flex:none;width:12px;height:12px}
.fh-studio .vname em{margin-left:auto;flex:none;font-style:normal;color:var(--fg);font-weight:600;white-space:nowrap}
.fh-studio .vname b{flex:0 1 auto;min-width:40px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fg);font-weight:600}
.fh-studio .vname span{flex:none;white-space:nowrap}
.fh-studio .vtrack{position:relative;height:44px;border-radius:6px;overflow:hidden;background:#000;cursor:pointer;touch-action:none;user-select:none}
.fh-studio .vstrip{position:absolute;inset:0;width:100%;height:100%;object-fit:fill;pointer-events:none}
.fh-studio .vsel{position:absolute;top:0;bottom:0;box-sizing:border-box;border-top:2px solid var(--accent);border-bottom:2px solid var(--accent);box-shadow:0 0 0 999px rgba(8,8,12,.62);cursor:grab}
.fh-studio .vhd{position:absolute;top:0;bottom:0;width:9px;margin-left:-4.5px;border-radius:3px;background:var(--accent);cursor:ew-resize;z-index:2}
.fh-studio .vhd::after{content:"";position:absolute;left:3.5px;top:35%;bottom:35%;width:2px;border-radius:1px;background:rgba(255,255,255,.85)}
.fh-studio .vcut{position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:#f0b429;pointer-events:none;z-index:1}
.fh-studio .vnums{display:flex;align-items:center;gap:5px;margin-top:8px}
.fh-studio .vnum{flex:1;min-width:0;display:flex;align-items:center;gap:4px;height:26px;padding:0 7px;border-radius:5px;background:var(--bg);border:1px solid var(--line);font-size:11px;color:var(--muted)}
.fh-studio .vnum:focus-within{border-color:var(--accent)}
.fh-studio .vnum input{all:unset;flex:1;min-width:0;width:100%;text-align:right;font:600 12px Consolas,monospace;color:var(--fg)}
.fh-studio .vnums .b{flex:1;height:26px;padding:0 7px;justify-content:center}
.fh-studio .vnums+.vnums{margin-top:5px}
.fh-studio .cutrow .shot{all:unset;box-sizing:border-box;cursor:pointer;padding:1px 7px;border-radius:4px;font-size:11px;background:var(--bg);border:1px solid var(--line)}
.fh-studio .cutrow .shot i{font-style:normal;color:var(--muted);margin-left:4px}
.fh-studio .cutrow .shot.on{border-color:var(--accent);color:var(--accent)}
.fh-studio .cutrow .shot.in{border-color:color-mix(in srgb,var(--accent) 45%,var(--line))}
.fh-studio .mdbar{display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding:5px 7px;border-radius:5px;background:var(--bg);border:1px solid var(--accent)}
.fh-studio .mdbar b{color:var(--accent);font-weight:600}
.fh-studio .mdbar .meta{color:var(--muted);font-size:11px}
.fh-studio .mdbar select,.fh-studio .mdbar input{width:auto;flex:none;height:22px;font-size:11px;padding:0 4px}
.fh-studio .mdbar input{width:64px}
.fh-studio .tok.tag.filled{border-color:var(--ok,#4caf50)}
.fh-studio .tok.tag i{font-style:normal;font-size:10px;color:var(--muted)}
.fh-studio .tok.tag.filled i{color:var(--ok,#4caf50)}
.fh-studio .drop{outline:2px dashed var(--accent);outline-offset:-4px}
.fh-studio .look{position:absolute;z-index:16;width:360px;max-height:470px;overflow:auto;padding:9px;border-radius:7px;background:var(--comfy-menu-bg,#1f1f1f);border:1px solid var(--line);box-shadow:0 10px 28px rgba(0,0,0,.55);font-size:12px;color:var(--fg)}
.fh-studio .look .lh{display:flex;gap:8px;align-items:center;margin-bottom:7px}
.fh-studio .look .lh img{width:44px;height:44px;object-fit:cover;border-radius:4px;flex:none}
.fh-studio .look .lh span{display:block;color:var(--muted);font-size:11px;margin-top:2px}
.fh-studio .look .ltabs{display:flex;gap:4px;margin-bottom:7px}
.fh-studio .look .ltabs button,.fh-studio .look .lopts button,.fh-studio .look .lfoot button{all:unset;cursor:pointer;padding:2px 8px;border-radius:4px;border:1px solid var(--line);background:var(--bg);font-size:11px}
.fh-studio .look .ltabs button.on,.fh-studio .look .lopts button.on{border-color:var(--accent);color:var(--accent)}
.fh-studio .look .ltabs button.has::after{content:" ●";color:var(--ok,#4caf50);font-size:9px}
.fh-studio .look label{display:flex;align-items:center;gap:6px;margin-top:6px}
.fh-studio .look label span{width:34px;flex:none;color:var(--muted)}
.fh-studio .look label input{flex:1;min-width:0;height:22px}
.fh-studio .look .lopts{display:flex;flex-wrap:wrap;gap:3px;margin:3px 0 0 40px}
.fh-studio .look .lopts button{padding:0 6px}
.fh-studio .look .lscene{display:flex;align-items:center;gap:8px;padding:6px;border-radius:5px;background:var(--bg);margin-bottom:4px}
.fh-studio .look .lscene div{flex:1}
.fh-studio .look .lscene span{display:block;color:var(--muted);font-size:11px}
.fh-studio .look .lfoot{display:flex;gap:5px;margin-top:9px;align-items:center}
.fh-studio .look .lfoot .grow{flex:1}
.fh-studio .look .lfoot .primary{background:var(--accent);color:#fff;border-color:var(--accent)}
.fh-studio .menu{position:absolute;z-index:15;min-width:220px;max-width:420px;padding:3px;border-radius:6px;background:var(--comfy-menu-bg,#1f1f1f);border:1px solid var(--line);box-shadow:0 8px 24px rgba(0,0,0,.5)}
.fh-studio .menu button{all:unset;display:block;box-sizing:border-box;width:100%;padding:4px 9px;border-radius:4px;cursor:pointer;color:var(--fg);font-size:12px}
.fh-studio .menu button:hover{background:var(--bg2)}
.fh-studio .grp,.fh-studio .col-body>.field{margin-top:7px;padding:8px 9px 9px;border-radius:6px;background:var(--bg2);border:1px solid var(--line)}
.fh-studio .grp:first-child,.fh-studio .col-body>.field:first-child{margin-top:0}
.fh-studio .grp .grp{margin-top:6px;background:var(--bg)}
.fh-studio .gh{display:flex;align-items:center;gap:6px;margin-bottom:7px;min-width:0}
.fh-studio .gh>span{font-size:11.5px;font-weight:600;color:var(--fg)}
.fh-studio .gh em{margin-left:auto;font-style:normal;font-size:11px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.fh-studio .gh em.acc{color:var(--accent)}
.fh-studio .gh .ghsw{margin-left:auto}
.fh-studio .gh .ghsw span:empty{display:none}
.fh-studio .ghsw.dis{opacity:.55;cursor:not-allowed}
.fh-studio .grp.fold .gh{margin-bottom:0}
.fh-studio .opts{display:flex;flex-direction:column;gap:3px}
.fh-studio .opt{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:6px;padding:5px 9px;border-radius:5px;cursor:pointer;
  border:1px solid var(--line);background:var(--bg);font-size:12px;color:var(--fg)}
.fh-studio .opt small{margin-left:auto;color:var(--muted);font-size:10.5px;white-space:nowrap}
.fh-studio .opt:hover{border-color:var(--muted)}
.fh-studio .opt.on{border-color:var(--accent);box-shadow:inset 3px 0 0 var(--accent);background:color-mix(in srgb,var(--accent) 12%,var(--bg))}
.fh-studio .opt.on small{color:var(--fg)}
.fh-studio .opt.dis{opacity:.4;cursor:not-allowed}
.fh-studio .segs{display:flex;border:1px solid var(--line);border-radius:5px;overflow:hidden}
.fh-studio .segs button{all:unset;flex:1;text-align:center;padding:3px 0;font-size:11.5px;cursor:pointer;color:var(--muted);background:var(--bg)}
.fh-studio .segs button+button{border-left:1px solid var(--line)}
.fh-studio .segs button:hover{color:var(--fg)}
.fh-studio .segs button.on{color:var(--accent-fg);background:var(--accent)}
.fh-studio .segs button.dis{opacity:.4;cursor:not-allowed}
.fh-studio .inl{display:flex;align-items:center;gap:6px;min-width:0}
.fh-studio .inl input[type=number]{width:72px;flex:none}
.fh-studio .unit{color:var(--muted);font-size:11px;white-space:nowrap}
.fh-studio .gap{margin-top:7px}
.fh-studio .note{margin-top:6px;color:var(--muted);font-size:10.5px;line-height:1.5}
.fh-studio .note.warn{color:var(--warn)}
.fh-studio textarea.main[readonly]{color:var(--muted);background:transparent;border-style:dashed}
.fh-studio .loading{flex:1;display:flex;align-items:center;justify-content:center;color:var(--muted);flex-direction:column;gap:8px}
`;

function injectStyle() {
  if (document.getElementById("fh-studio-style")) document.getElementById("fh-studio-style").remove();
  const style = document.createElement("style");
  style.id = "fh-studio-style";
  style.textContent = CSS;
  document.head.appendChild(style);
}

function h(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function icon(name, cls = "") {
  const span = h("span");
  span.innerHTML = ICON[name] || "";
  const svg = span.firstElementChild;
  if (svg && cls) svg.classList.add(cls);
  return svg || span;
}

const LAYOUT_KEY = "feihou.easyh3.studio.layout";
const LAYOUT_DEFAULT = { lw: 258, rw: 284, ta: 92 };
function loadLayout() {
  try { return { ...LAYOUT_DEFAULT, ...JSON.parse(localStorage.getItem(LAYOUT_KEY) || "{}") }; } catch { return { ...LAYOUT_DEFAULT }; }
}
const FRAME_MODES = ["fl", "t2v"];

const widgetOf = (node, name) => node.widgets?.find((w) => w.name === name);
const clone = (value) => JSON.parse(JSON.stringify(value));
const short = (path) => String(path || "").split(/[\\/]/).pop().replace(/\.safetensors$/, "");

// ---------------------------------------------------------------- catalogue

let catalogPromise = null;
function loadCatalog(force = false) {
  if (!catalogPromise || force) {
    catalogPromise = api.fetchApi("/feihou_easy_h3/tela/studio/catalog")
      .then((r) => r.json())
      .then((data) => (data?.ok ? data.catalog : Promise.reject(new Error(data?.error || "读不到 Studio 目录"))))
      .catch((error) => { catalogPromise = null; throw error; });
  }
  return catalogPromise;
}

function merge(base, value) {
  if (base && typeof base === "object" && !Array.isArray(base)) {
    const out = {};
    const src = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    for (const key of Object.keys(base)) out[key] = merge(base[key], src[key]);
    for (const key of Object.keys(src)) if (!(key in base)) out[key] = src[key];
    return out;
  }
  return value === undefined || value === null ? clone(base) : value;
}

// ---------------------------------------------------------------- media from the linked Media node

function linkOrigin(node, input) {
  if (!input || input.link == null) return null;
  const graph = node.graph || app.graph;
  const link = graph?.links?.[input.link] ?? graph?.links?.get?.(input.link) ?? graph?._links?.get?.(input.link);
  const id = link?.origin_id ?? link?.originId;
  return id == null ? null : graph?.getNodeById?.(id);
}

// The node an input is wired to, through Reroute and SetNode / GetNode pairs.
function upstream(node, inputName) {
  let current = linkOrigin(node, (node.inputs || []).find((item) => item?.name === inputName));
  for (let depth = 0; current && depth < 8; depth += 1) {
    const type = String(current.comfyClass || current.type || "");
    if (type === "Reroute" || type === "SetNode") current = linkOrigin(current, current.inputs?.[0]);
    else if (type === "GetNode") {
      const name = current.widgets?.[0]?.value;
      current = (current.graph || app.graph)?._nodes?.find((item) => item?.type === "SetNode" && item.widgets?.[0]?.value === name) || null;
    } else return current;
  }
  return null;
}

function mediaHost(node) {
  const host = upstream(node, "h3_media");
  const type = String(host?.comfyClass || host?.type || "");
  return type === MEDIA_CLASS || type === BRIDGE_CLASS ? host : null;
}

// What the Tela 模型 node on h3_bundle picked: {linked, ok, checkpoint, lora}.
function modelInfo(node) {
  const input = (node.inputs || []).find((item) => item?.name === "h3_bundle");
  const host = upstream(node, "h3_bundle");
  if (!host) return { linked: input?.link != null, ok: false };
  if (String(host.comfyClass || host.type || "") !== MODEL_CLASS) return { linked: true, ok: false, other: true };
  return {
    linked: true, ok: true, node: host,
    checkpoint: String(widgetOf(host, "checkpoint")?.value || ""),
    lora: (host.inputs || []).some((item) => item?.name === "lora_stack" && item.link != null),
  };
}

// What production_shot is wired to: {linked, label, pack}.
function shotInfo(node) {
  const input = (node.inputs || []).find((item) => item?.name === "production_shot");
  if (input?.link == null) return { linked: false };
  const host = upstream(node, "production_shot");
  // A bypassed / muted 分镜提示词 or 制作包 node sends nothing: the panel's own prompt (or md) is used.
  if (host && (host.mode === 2 || host.mode === 4)) return { linked: false, off: true };
  const type = String(host?.comfyClass || host?.type || "");
  return { linked: true, label: SHOT_CLASSES[type] || "分镜", pack: type === "FeiHouEasyH3ProductionPackLoader" };
}

// The Media node's cards: [{kind, n, slot, path, filename, subfolder, storage, trim, opts, linked}]
function mediaCards(node) {
  const host = mediaHost(node);
  if (!host) return { host: null, cards: [] };
  const type = String(host.comfyClass || host.type || "");
  const cards = new Map();
  if (type === MEDIA_CLASS) {
    for (const item of host.properties?.[MEDIA_PROP] || []) {
      const kind = String(item?.media_type || "").toLowerCase();
      const n = Number(item?.ordinal);
      if (!LIMITS[kind] || !Number.isInteger(n) || n < 1 || n > LIMITS[kind] || !item.filename) continue;
      const path = item.subfolder ? `${item.subfolder}/${item.filename}` : item.filename;
      cards.set(`${kind}${n}`, { kind, n, slot: OFFSET[kind] + n, path, filename: item.filename, subfolder: item.subfolder || "",
        storage: item.storage || "input", trim: kind === "image" ? "" : String(item.audio_trim || ""), opts: kind === "video" ? item.video_opts || null : null });
    }
  }
  // Linked sockets on the Media / Bridge node override their cards (filled in by the backend).
  for (const input of host.inputs || []) {
    const match = /^(image|video|audio)_(\d+)$/.exec(String(input?.name || ""));
    if (!match || input.link == null) continue;
    const kind = match[1];
    const n = Number(match[2]);
    cards.set(`${kind}${n}`, { kind, n, slot: OFFSET[kind] + n, linked: true });
  }
  const order = { image: 0, video: 1, audio: 2 };
  return { host, cards: [...cards.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.n - b.n) };
}

// ---------------------------------------------------------------- small widgets

function pill(label, on, onClick, extra = "") {
  const b = h("button", `pill${on ? " on" : ""}${extra ? ` ${extra}` : ""}`, label);
  b.type = "button";
  b.addEventListener("click", (event) => { event.stopPropagation(); onClick?.(); });
  return b;
}

function btn(label, onClick, cls = "b") {
  const b = h("button", cls, label);
  b.type = "button";
  b.addEventListener("click", (event) => { event.stopPropagation(); onClick?.(event); });
  return b;
}

function toggle(label, on, onChange) {
  const b = h("button", `sw${on ? " on" : ""}`);
  b.type = "button";
  b.append(h("i"), h("span", "", label));
  b.addEventListener("click", (event) => { event.stopPropagation(); onChange(!on); });
  return b;
}

function select(options, value, onChange) {
  const s = h("select");
  for (const [v, text] of options) {
    const o = h("option", "", text);
    o.value = String(v);
    s.appendChild(o);
  }
  s.value = String(value ?? "");
  if (s.value !== String(value ?? "") && options.length) s.value = String(options[0][0]);
  s.addEventListener("change", () => onChange(s.value));
  return s;
}

function num(value, onChange, { min, max, step = 1, placeholder = "", cls = "" } = {}) {
  const i = h("input", cls);
  i.type = "number";
  if (min !== undefined) i.min = min;
  if (max !== undefined) i.max = max;
  i.step = step;
  i.placeholder = placeholder;
  i.value = value === "" || value === null || value === undefined ? "" : String(value);
  i.addEventListener("change", () => onChange(i.value === "" ? "" : Number(i.value)));
  return i;
}

const label = (text) => h("span", "lbl", text);

function row(...children) {
  const r = h("div", "row");
  r.append(...children.filter(Boolean));
  return r;
}

function field(title, note, ...children) {
  const f = h("div", "field");
  const head = h("div", "fl", title);
  if (note) head.appendChild(h("small", "", note));
  f.appendChild(head);
  f.append(...children.filter(Boolean));
  return f;
}

function wrap(cls, ...children) {
  const d = h("div", cls);
  d.append(...children.filter(Boolean));
  return d;
}

// A titled group of the left column: title, the current value on the right, controls under it.
function group(title, value, ...children) {
  const g = h("div", "grp");
  const head = h("div", "gh");
  head.appendChild(h("span", "", title));
  if (value) head.appendChild(typeof value === "string" ? h("em", "", value) : value);
  g.appendChild(head);
  g.append(...children.filter(Boolean));
  return g;
}

// A segmented choice: [[value, text, disabledReason?]].
function segs(options, value, onChange) {
  const box = h("div", "segs");
  for (const [v, text, off] of options) {
    const b = h("button", `${v === value ? "on" : ""}${off ? " dis" : ""}`, text);
    b.type = "button";
    if (off) b.title = off;
    b.addEventListener("click", (event) => { event.stopPropagation(); if (!off && v !== value) onChange(v); });
    box.appendChild(b);
  }
  return box;
}

// A labelled input in a two-column grid.
function cell(text, control) {
  const l = h("label");
  l.append(label(text), control);
  return l;
}

// Keep keyboard events inside the panel (ComfyUI would take them as canvas shortcuts), and the
// wheel inside a column that can still scroll that way.
function isolate(root) {
  for (const type of ["keydown", "keyup", "keypress", "pointerdown", "mousedown", "dblclick", "contextmenu"]) {
    root.addEventListener(type, (event) => event.stopPropagation());
  }
  root.addEventListener("wheel", (event) => {
    if (event.target.closest?.("select,.menu")) { event.stopPropagation(); return; }
    const box = event.target.closest?.(".scroll, textarea");
    if (!box || box.scrollHeight <= box.clientHeight + 1) return;
    const down = event.deltaY > 0;
    const atEnd = down ? box.scrollTop + box.clientHeight >= box.scrollHeight - 1 : box.scrollTop <= 0;
    if (!atEnd) event.stopPropagation();
  }, { passive: true });
}

// ---------------------------------------------------------------- the panel

// H3 renders 5 + 17N frames; no upper limit (tela's 分窗口 runs any length).
const framesFor = (catalog, seconds) => {
  const target = Math.max(1, Math.round(Number(seconds) * FPS - 0.5));
  return 17 * Math.max(1, Math.ceil((target - 5) / 17)) + 5;
};


// ``v``: the result a file belongs to.  temp is cleared when ComfyUI starts and its names count from _00001_
// again, so a new preview can have an old one's name: without it the browser shows the old file from its
// cache, or the panel takes the new file for the old, missing one.
const fileUrl = (file) => file.type === "studio"
  ? api.apiURL(`/feihou_easy_h3/tela/studio/preview/${encodeURIComponent(file.filename)}`)
  : api.apiURL(`/view?${new URLSearchParams({ filename: file.filename, subfolder: file.subfolder || "", type: file.type || "output",
  ...(file.v ? { v: String(file.v) } : {}) })}`);
const cardUrl = (card) => fileUrl({ filename: card.filename, subfolder: card.subfolder, type: card.storage || "input" });
// Text of what runs now, the step bar (当前) and the whole-run bar (总).
function progBox(run, prefix = "", failText = "") {
  const box = h("div", "prog");
  const top = h("div", "pt");
  const step = run.steps ? `第 ${run.step}/${run.steps} 步 · ` : "";
  top.append(h("b", "", prefix + (failText || run.label || "运行中")), h("span", "", run.detail || ""), h("span", "grow"),
    h("span", "", `${step}已用 ${clock(Math.round((Date.now() - (run.since || Date.now())) / 1000))}`));
  box.appendChild(top);
  if (failText) return box;
  const line = (name, frac, cls) => {
    const row = h("div", "pl");
    const track = h("div", `tr ${cls}${frac == null ? " wait" : ""}`);
    const fill = h("i");
    fill.style.width = `${Math.round((frac || 0) * 100)}%`;
    track.appendChild(fill);
    row.append(h("span", "", name), track, h("em", "", frac == null ? "…" : `${Math.round(frac * 100)}%`));
    return row;
  };
  box.append(line("当前", run.sub, ""), line("总", run.overall ?? 0, "all"));
  return box;
}

const clock = (t) => {
  const s = Math.max(0, Math.floor(Number(t) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const shortModel = (path) => short(path).replace(/^minimax[-_]h3[-_]/i, "").replace(/_pruned/i, "").replace(/_convrot(hq)?/i, "").replace(/_/g, " ");

class StudioPanel {
  constructor(node) {
    this.node = node;
    this.catalog = null;
    this.error = "";
    this.open = new Set();
    this.tab = "sample";
    this.view = "side";          // side | wipe | result
    this.wipe = 50;
    this.muted = false;
    this.media = { host: null, cards: [] };
    this.model = { linked: false, ok: false };
    this.linkShot = { linked: false };
    this.linkSig = "";
    this.videos = new Map();     // one <video> per file, reused across renders
    this.gone = new Set();       // preview files that no longer load (temp is cleared when ComfyUI starts)
    this.history = [];
    this.current = null;
    this.root = h("div", "fh-studio");
    isolate(this.root);
    this.layout = loadLayout();
    this.applyLayout();
    this.root.addEventListener("dragover", (event) => {
      if ([...(event.dataTransfer?.items || [])].some((item) => item.kind === "file")) {
        event.preventDefault();
        event.stopPropagation();
        this.root.classList.add("drop");
      }
    });
    this.root.addEventListener("dragleave", () => this.root.classList.remove("drop"));
    this.root.addEventListener("drop", (event) => {
      this.root.classList.remove("drop");
      const file = [...(event.dataTransfer?.files || [])].find((f) => /\.(md|markdown|txt)$/i.test(f.name));
      if (!file) return;
      event.preventDefault();
      event.stopPropagation();
      if (!this.linkShot?.linked) this.dropMd(file);
      else alert("production_shot 已经接了分镜节点：md 在那个节点上换。");
    });
    this.root.appendChild(h("div", "loading", "读取 Studio 目录…"));
    this.stage = h("div", "stage");
    this.loadHistory();
  }

  get form() {
    if (!this._form) {
      let data = {};
      try { data = JSON.parse(widgetOf(this.node, "studio")?.value || "{}"); } catch { data = {}; }
      this._form = merge(this.catalog?.defaults || {}, data);
    }
    return this._form;
  }

  save(rerender = true) {
    const widget = widgetOf(this.node, "studio");
    if (widget) widget.value = JSON.stringify(this.form);
    this.node.setDirtyCanvas?.(true, true);
    if (rerender) this.render();
  }

  set(path, value, rerender = true) {
    const keys = path.split(".");
    let target = this.form;
    for (const key of keys.slice(0, -1)) target = target[key] ||= {};
    target[keys.at(-1)] = value;
    this.save(rerender);
  }

  async init() {
    try {
      this.catalog = await loadCatalog();
      this._form = null;
      this.error = "";
    } catch (error) {
      this.error = String(error?.message || error);
    }
    this.render();
  }

  stop() {
    for (const video of this.videos.values()) { video.pause(); video.removeAttribute("src"); video.load(); }
    this.videos.clear();
  }

  refreshLinks() {
    const media = mediaCards(this.node);
    const model = modelInfo(this.node);
    const shot = shotInfo(this.node);
    const sig = JSON.stringify([media.host?.id ?? null, media.cards.map((c) => [c.kind, c.n, c.path, c.trim, c.linked]),
      model.linked, model.ok, model.checkpoint, model.lora, model.other, shot]);
    if (sig !== this.linkSig) {
      this.linkSig = sig;
      this.media = media;
      this.model = model;
      this.linkShot = shot;
      if (this.catalog) this.render();
    }
  }

  // --- results
  loadHistory() {
    const list = this.node.properties?.[HISTORY_PROP];
    this.history = Array.isArray(list) ? list.filter((r) => r?.video?.filename) : [];
    if (!this.history.includes(this.current)) this.current = this.history[0] || null;
  }

  addResult(record) {
    if (record?.uid && this.history.some((r) => r.uid === record.uid)) return;
    const stamp = record.uid || `${Date.now()}`;
    for (const key of ["video", "source", "white", "compare", "film"]) {
      if (record[key]?.filename && record[key].type !== "output") record[key] = { ...record[key], v: stamp };
    }
    this.runState = null;
    this.live = null;
    this.liveVideo?.pause();
    this.liveWhite = null;
    this.waitWhite = false;
    this.trimLive = false;
    const props = (this.node.properties ||= {});
    props[COUNT_PROP] = (Number(props[COUNT_PROP]) || 0) + 1;
    record.n = props[COUNT_PROP];
    this.history = [record, ...this.history].slice(0, HISTORY_MAX);
    props[HISTORY_PROP] = this.history;
    this.current = record;
    const done = record.md;
    if (done?.fp && this._form?.md?.text) {
      const md = this.form.md;
      const list = md.done?.fp === done.fp ? [...(md.done.list || [])] : [];
      for (const x of done.indexes || [done.index]) if (!list.includes(x)) list.push(x);
      md.done = { fp: done.fp, list };
      if (this.mdRun?.n === done.index || done.whole) this.mdRun = null;
      this.save(false);
    }
    if (this.catalog) this.render();
  }

  // --- helpers on the current form
  get mode() { return this.catalog.modes[this.form.mode]; }
  get ref() { return !FRAME_MODES.includes(this.form.mode); }
  // The Tela 模型 node's viggle_remake checkpoint makes the run a Viggle Remake (a remake LoRA does too,
  // which the panel cannot see; the run log says so).
  get remake() { return this.ref && /remake/i.test(this.model.checkpoint || ""); }

  // What drives the blocks: a node on production_shot, else the 分镜 md loaded on the panel.
  get shot() {
    if (this.linkShot?.linked) return this.linkShot;
    if (this.mdText) return { linked: true, label: "分镜 md", pack: false, panel: true };
    return this.linkShot || { linked: false };
  }

  get mdText() { return String(this._form ? this.form.md?.text || "" : "").trim(); }

  get preset() {
    if (this.remake && this.catalog?.remake) return this.catalog.remake;
    const presets = this.mode.presets;
    return presets.find((p) => p.id === this.form.preset) || presets.find((p) => p.id === "turbo8") || presets[0];
  }
  cards(kind) { return this.media.cards.filter((c) => c.kind === kind); }
  card(kind, n) { return this.media.cards.find((c) => c.kind === kind && c.n === Number(n)); }
  has(kind, n) { return !!this.card(kind, n); }

  insert(text) {
    const area = this.textarea;
    if (!area) return;
    const start = area.selectionStart ?? area.value.length;
    const end = area.selectionEnd ?? start;
    area.value = area.value.slice(0, start) + text + area.value.slice(end);
    area.focus();
    area.selectionStart = area.selectionEnd = start + text.length;
    this.form.prompt = area.value;
    this.save(false);
    this.updateCount();
    this.paintPrompt();
  }

  // ------------------------------------------------------------ layout

  render() {
    this.unpeek?.();
    const root = this.root;
    const keepScroll = [...root.querySelectorAll(".scroll")].map((el) => el.scrollTop);
    root.replaceChildren();
    if (!this.catalog) {
      const box = h("div", "loading", this.error ? `Studio 目录读取失败：${this.error}` : "读取 Studio 目录…");
      if (this.error) box.appendChild(btn("重试", () => this.init()));
      root.appendChild(box);
      return;
    }
    root.appendChild(this.renderTop());
    const cols = h("div", "cols");
    const W = () => this.root.clientWidth || 1000;
    cols.append(this.renderLeft(), this.splitter("vsplit", "lw", 1, () => W() - this.layout.rw - 320), this.renderCenter(),
      this.splitter("vsplit", "rw", -1, () => W() - this.layout.lw - 320), this.renderRight());
    root.appendChild(cols);
    this.updateWarnings();
    root.querySelectorAll(".scroll").forEach((el, i) => { el.scrollTop = keepScroll[i] || 0; });
  }

  applyLayout() {
    for (const key of Object.keys(LAYOUT_DEFAULT)) this.root.style.setProperty(`--${key}`, `${Math.round(this.layout[key])}px`);
  }

  // A drag handle: dir 1 = dragging right / down grows the size, -1 = left / up grows it. Double-click resets.
  splitter(cls, key, dir, maxOf) {
    const bar = h("div", cls);
    const x = cls === "vsplit";
    const MIN = { lw: 200, rw: 220, ta: 44 };
    bar.title = "拖动改大小，双击恢复";
    bar.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      bar.setPointerCapture(event.pointerId);
      const scale = this.root.getBoundingClientRect().width / (this.root.offsetWidth || 1) || 1;   // canvas zoom
      const start = x ? event.clientX : event.clientY;
      const from = this.layout[key];
      bar.classList.add("on");
      const move = (ev) => {
        const delta = ((x ? ev.clientX : ev.clientY) - start) / scale * dir;
        this.layout[key] = Math.max(MIN[key], Math.min(Math.max(MIN[key], maxOf()), from + delta));
        this.applyLayout();
      };
      const up = () => {
        bar.classList.remove("on");
        bar.removeEventListener("pointermove", move);
        bar.removeEventListener("pointerup", up);
        bar.removeEventListener("pointercancel", up);
        try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(this.layout)); } catch {}
        if (key !== "ta") this.updateStage?.();
      };
      bar.addEventListener("pointermove", move);
      bar.addEventListener("pointerup", up);
      bar.addEventListener("pointercancel", up);
    });
    bar.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      this.layout[key] = LAYOUT_DEFAULT[key];
      this.applyLayout();
      try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(this.layout)); } catch {}
    });
    return bar;
  }

  column(title, cls = "") {
    const col = h("div", `col ${cls}`);
    const head = h("div", "col-head");
    if (title) head.append(title);
    const body = h("div", "col-body scroll");
    col.append(head, body);
    return [col, body, head];
  }

  renderTop() {
    const form = this.form;
    const top = h("div", "top");
    const tabs = h("div", "tabs");
    for (const [id, spec] of Object.entries(this.catalog.modes)) {
      const tab = h("button", `tab${form.mode === id ? " on" : ""}`);
      tab.type = "button";
      tab.append(icon(id), h("span", "", spec.name));
      tab.addEventListener("click", (event) => {
        event.stopPropagation();
        if (form.mode === id) return;
        form.mode = id;
        if (!this.mode.presets.some((p) => p.id === form.preset)) form.preset = "";
        if (!this.mode.audio.some(([v]) => v === form.audio)) form.audio = "";
        this.save();
      });
      tabs.appendChild(tab);
    }
    top.appendChild(tabs);
    // Model: chosen on the Tela 模型 node.
    const model = this.model;
    const mchip = h("span", `chip${model.ok ? "" : " bad"}`);
    if (model.ok) {
      mchip.append("模型 ", h("b", "", shortModel(model.checkpoint) || "未选"), model.lora ? " + LoRA" : "");
      mchip.title = `${model.checkpoint}\n在「Tela 模型」节点里换主模型、挂 LoRA、改 Spark / 文本编码器`;
    } else {
      mchip.textContent = model.other ? "h3_bundle 要接「Tela 模型」节点" : "h3_bundle 还没接「Tela 模型」";
    }
    top.appendChild(mchip);
    // Media: they stay in the Media node (a 制作包 brings its own).
    const media = h("span", `chip${this.media.host || !this.ref || this.shot.pack ? "" : " bad"}`);
    if (this.shot.pack) media.append("素材 ", h("b", "", "按制作包"));
    else if (!this.media.host) media.textContent = this.ref ? "h3_media 还没接 Media 节点" : "没接 Media：文生视频";
    else {
      const counts = ["image", "video", "audio"].map((k) => this.cards(k).length);
      media.append("Media ", h("b", "", String(counts[0])), " 图 · ", h("b", "", String(counts[1])), " 视频 · ", h("b", "", String(counts[2])), " 音频");
      media.title = "素材在 FeiHou Easy H3 Media 节点里上传和替换";
    }
    top.appendChild(media);
    if (this.shot.linked) {
      const chip = h("span", "chip shot");
      chip.append(h("b", "", this.shot.label), " · 每块跑完自动排下一块");
      chip.title = `提示词和时长按${this.shot.label}，一次运行跑一块，跑完排下一块；最后一块跑完拼成整片存进 output。\n在「${this.shot.pack ? "制作包分镜加载器" : "分镜提示词"}」节点里改分镜、选从哪一块开始。`;
      top.appendChild(chip);
    }
    this.warnChip = h("button", "chip alert");
    this.warnChip.type = "button";
    this.warnChip.addEventListener("click", (event) => {
      event.stopPropagation();
      this.menu(this.warnChip, this.problems().map((text) => [`⚠ ${text}`, () => {}]));
    });
    top.append(this.warnChip, h("span", "grow"));
    return top;
  }

  // ------------------------------------------------------------ left: everyday settings

  renderLeft() {
    const [col, body] = this.column("常用");
    const form = this.form;
    const preset = this.preset;
    const list = h("div", "opts");
    for (const p of this.mode.presets) {
      // a viggle_remake model only runs as Remake: the other presets wait for a plain model
      const locked = this.remake && p.id !== "remake";
      const o = h("button", `opt${p.id === preset.id ? " on" : ""}${locked ? " dis" : ""}`);
      o.type = "button";
      o.title = locked ? "「Tela 模型」选的是 viggle_remake，只能按 Remake 跑；换回普通主模型再选这个。" : p.desc;
      o.append(h("span", "", p.name), h("small", "", this.presetMeta(p)));
      o.addEventListener("click", (event) => {
        event.stopPropagation();
        if (p.id === preset.id || locked) return;
        form.preset = p.id;
        form.steps = "";
        form.cfg = "";
        form.sampler = "";
        this.save();
      });
      list.appendChild(o);
    }
    body.appendChild(group("采样预设", this.remake ? "Viggle Remake" : "", list, h("div", "note", this.remake
      ? "「Tela 模型」选的是 viggle_remake：只能按 Remake 6 步跑。"
      : preset.id === "remake" ? "Remake 要在「Tela 模型」节点选 viggle_remake 主模型。"
      : preset.accel ? "加速 LoRA 用「Tela 模型」lora_stack 里挂的；没挂时自动加。" : "")));
    if (form.mode === "fl") this.groupFrames(body);
    this.groupLength(body);
    this.groupPicture(body);
    this.groupWindow(body);
    this.groupSeed(body);
    const audio = select(this.mode.audio, form.audio || this.mode.audio[0][0], (v) => this.set("audio", v));
    audio.title = this.ref ? "原片声音：照搬视频 1（或音频 1）的声音，没有声音时自动改成生成。" : `${this.mode.name}只能生成声音或无声。`;
    body.appendChild(group("声音", "", audio));
    return col;
  }

  presetMeta(p) {
    const steps = p.knots ? p.knots.split(",").length - 1 : 0;
    return steps ? `${steps} 步` : "步数自动";
  }

  groupFrames(body) {
    const form = this.form;
    const opts = [[0, "不用"], ...this.cards("image").map((c) => [c.n, `图片 ${c.n}`])];
    const first = Number(form.first);
    const last = Number(form.last);
    const what = !first && !last ? "文生视频" : first && !last ? "图生视频" : first && first === last ? "无缝循环" : !first ? "只给尾帧" : "首尾帧过渡";
    const grid = h("div", "grid2");
    grid.append(cell("首帧", select(opts, form.first, (v) => this.set("first", Number(v)))),
      cell("尾帧", select(opts, form.last, (v) => this.set("last", Number(v)))));
    const swap = btn("首尾互换", () => { const a = form.first; form.first = form.last; form.last = a; this.save(); }, "b ghost");
    body.appendChild(group("首尾帧", what, grid, wrap("gap", swap)));
  }

  groupLength(body) {
    const form = this.form;
    if (this.shot.linked) {
      body.appendChild(group("时长", `按${this.shot.label}`,
        h("div", "note", this.shot.pack ? "每个分镜的秒数按制作包。" : "每块的长度按 md 的 @range，原视频按块截取。")));
      return;
    }
    const follow = this.ref && !!form.follow && this.has("video", 1);
    const box = h("div", "inl");
    if (this.ref) box.appendChild(toggle("跟随视频 1", !!form.follow, (on) => this.set("follow", on)));
    if (!follow) {
      box.append(h("span", "grow"), num(form.seconds, (v) => this.set("seconds", v || 5), { min: 0.5, max: 3600, step: 0.5 }), h("span", "unit", "秒"));
    }
    const frames = framesFor(this.catalog, Number(form.seconds) || 5);
    body.appendChild(group("时长", follow ? "视频 1 的剪辑长度" : `${frames} 帧`, box));
  }

  // 视频 1: the client's trim timeline — film strip, two handles, the hard cuts, start / end, 整段, 找切镜 and
  // the shot chips. The window goes to the Media node's video 1 (the same window its 媒体设置 sets).
  groupCuts(card) {
    const props = (this.node.properties ||= {});
    const store = props.tela_studio_cuts ||= {};
    const key = `${card.storage}/${card.subfolder}/${card.filename}`;
    const found = store[key];
    const strips = (this.strips ||= new Map());
    const across = Math.max(200, Math.round(((this.stage?.clientWidth || 640) - 34) / 80) * 80);
    const stripKey = `${key}@${across}`;
    let info = strips.get(stripKey) || strips.get(key);
    if (!strips.has(stripKey)) {
      strips.set(stripKey, info = info?.duration ? { ...info, loading: true } : { loading: true });
      api.fetchApi("/feihou_easy_h3/tela/studio/strip", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: card.filename, subfolder: card.subfolder, type: card.storage || "input", width: across }),
      }).then((r) => r.json()).then((data) => {
        const got = data.ok ? data : { error: data.error || "读不出这段视频" };
        strips.set(stripKey, got);
        if (data.ok) strips.set(key, got);
      }).catch((error) => strips.set(stripKey, { error: String(error?.message || error) }))
        .finally(() => this.updateStage());
    }
    const scrubs = (this.scrubs ||= new Map());
    if (!scrubs.has(key)) {
      scrubs.set(key, null);
      api.fetchApi("/feihou_easy_h3/tela/studio/scrub", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: card.filename, subfolder: card.subfolder, type: card.storage || "input" }),
      }).then((r) => r.json()).then((data) => {
        if (!data.ok) return;
        const img = new Image();
        img.onload = () => scrubs.set(key, { ...data, img });
        img.src = fileUrl(data.sprite);
      }).catch(() => {});
    }
    const d = Number(info.duration) || Number(found?.duration) || 0;
    const range = parseClockRange(card.trim) || { start: 0, end: 0 };
    let s = Math.max(0, range.start || 0), e = range.end > 0 ? range.end : d;
    if (d) { s = Math.min(s, d); e = Math.min(Math.max(e, s), d); }
    const lenText = (a, b) => `${(b - a).toFixed(1)} 秒 · ${framesFor(this.catalog, b - a)} 帧`;
    const head = h("em", "", d ? lenText(s, e) : "");
    const commit = (a, b, seek = true) => this.setVideoWindow(+a.toFixed(2), b >= d - 0.05 ? 0 : +b.toFixed(2), seek);
    const parts = [];

    const name = h("div", "vname");
    name.title = card.filename;
    name.append(icon("scissors"), h("b", "", card.filename), h("span", "", [d ? `${d.toFixed(1)} 秒` : "", info.width ? `${info.width}×${info.height}` : "",
      info.fps ? `${Math.round(info.fps)} fps` : ""].filter(Boolean).join(" · ")), head);
    parts.push(name);
    const panel = h("div", "vtrim");
    panel.addEventListener("pointerdown", (event) => event.stopPropagation());

    if (!d) {
      parts.push(h("div", "hint", info.error ? `时间轴读不出来：${info.error}` : "读取视频…"));
      panel.append(...parts);
      return panel;
    }
    const track = h("div", "vtrack");
    if (info.strip) {
      const img = h("img", "vstrip");
      img.src = fileUrl(info.strip);
      img.draggable = false;
      track.appendChild(img);
    }
    const sel = h("div", "vsel");
    const hs = h("div", "vhd");
    const he = h("div", "vhd");
    for (const t of found?.cuts || []) {
      if (t <= 0 || t >= d) continue;
      const mark = h("i", "vcut");
      mark.style.left = `${(t / d) * 100}%`;
      track.appendChild(mark);
    }
    const ph = h("div", "vph");
    track.append(sel, hs, he, ph);
    // Like a phone's / editor's trim: nothing plays by itself. The big source pane shows the dragged handle's
    // frame and stays there; ▶ plays the selection once (from the playhead when it is inside) and stops at its
    // end; a click on the strip moves the playhead, dragging the playhead scrubs. With a result on the stage
    // the source pane switches to the whole video 1 (unsynced) the first time the timeline is used.
    const cardSrc = cardUrl(card);
    const stageVideo = () => { const v = this.videos?.get(cardSrc); return v?.isConnected ? v : null; };
    const takeOver = () => {
      // a result's source pane holds the clip of that run: put the whole card in its place, unsynced
      if (!this.current || stageVideo()) return stageVideo();
      const old = this.current.source && this.videos?.get(fileUrl(this.current.source));
      if (!old?.isConnected) return null;
      this.trimLive = true;
      const fresh = this.videoEl(cardSrc);
      fresh.classList.remove("top-v");
      Object.assign(fresh, { muted: true, loop: false, controls: false });
      old.pause();
      old.replaceWith(fresh);
      fresh._fhSlave = null;
      if (this.master) { this.master._fhSlave = fresh; this.master._fhOffset = s; }
      return fresh;
    };
    const guard = (video) => {
      video._fhRange = [s, e];
      if (video._fhGuard) return;
      video._fhGuard = true;
      video.loop = false;
      // playing (▶ here or the video's own controls) always runs inside the selection
      video.addEventListener("play", () => {
        const r = video._fhRange;
        if (r && (video.currentTime < r[0] - 0.05 || video.currentTime >= r[1] - 0.05)) video.currentTime = r[0];
      });
    };
    queueMicrotask(() => {
      const video = stageVideo();
      if (!video) return;
      guard(video);
      if (video.paused && (video.currentTime < s - 0.05 || video.currentTime > e + 0.05)) video.currentTime = s;
    });
    const playBtn = h("button", "vplay");
    playBtn.type = "button";
    playBtn.title = "播放选中的这段（播到结尾停）";
    playBtn.addEventListener("pointerdown", (event) => event.stopPropagation());
    playBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const video = takeOver();
      if (!video) return;
      guard(video);
      if (video.paused) video.play().catch(() => {}); else video.pause();
    });
    // The playhead follows the source video; playback stops at the selection's end.
    let shown = "";
    const follow = () => {
      if (!ph.isConnected) return;
      const video = stageVideo();
      const t = video ? video.currentTime : null;
      if (video && !video.paused && t >= e - 0.02) { video.pause(); video.currentTime = e; }
      ph.style.display = t == null ? "none" : "";
      if (t != null) ph.style.left = `${(Math.max(0, Math.min(d, t)) / d) * 100}%`;
      const state = video && !video.paused ? "pause" : "play";
      if (state !== shown) { shown = state; playBtn.replaceChildren(icon(state)); }
      requestAnimationFrame(follow);
    };
    requestAnimationFrame(follow);
    const startIn = h("input");
    const endIn = h("input");
    const paint = (a, b) => {
      sel.style.left = hs.style.left = `${(a / d) * 100}%`;
      sel.style.width = `${((b - a) / d) * 100}%`;
      he.style.left = `${(b / d) * 100}%`;
      head.textContent = lenText(a, b);
      if (document.activeElement !== startIn) startIn.value = a.toFixed(1);
      if (document.activeElement !== endIn) endIn.value = b.toFixed(1);
    };
    const MIN = 0.5;
    const tOf = (event) => {
      const box = track.getBoundingClientRect();
      return Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * d;
    };
    track.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      const t0 = tOf(event);
      const mode = event.target === hs ? "s" : event.target === he ? "e" : event.target === sel ? "move" : "seek";
      track.setPointerCapture(event.pointerId);
      let a = s, b = e, moved = false;
      const x0 = event.clientX;
      const live = takeOver();
      live?.pause();
      if (live) guard(live);
      const sheet = scrubs.get(key);
      let cover = null, want = null;
      if (live && sheet) {
        cover = h("canvas", "vcover");
        cover.width = sheet.cell_w;
        cover.height = sheet.cell_h;
        const box = live.parentElement;
        // over the picture itself (the video is object-fit: contain inside its box)
        const bw = live.offsetWidth, bh = live.offsetHeight, ar = sheet.cell_w / sheet.cell_h;
        const w = bw / bh > ar ? bh * ar : bw, hh = bw / bh > ar ? bh : bw / ar;
        Object.assign(cover.style, { left: `${live.offsetLeft + (bw - w) / 2}px`, top: `${live.offsetTop + (bh - hh) / 2}px`,
          width: `${w}px`, height: `${hh}px` });
        box.appendChild(cover);
      }
      const paintCover = (x) => {
        if (!cover) return;
        const i = Math.max(0, Math.min(sheet.count - 1, Math.round(x / sheet.step)));
        cover.getContext("2d").drawImage(sheet.img, (i % sheet.cols) * sheet.cell_w, Math.floor(i / sheet.cols) * sheet.cell_h,
          sheet.cell_w, sheet.cell_h, 0, 0, sheet.cell_w, sheet.cell_h);
      };
      const seekLive = (x) => {
        // one seek at a time, always to the newest position (seeks never queue up behind the pointer)
        want = x;
        if (!live || live.seeking) return;
        live.currentTime = x;
      };
      live?.addEventListener("seeked", function next() {
        if (want != null && Math.abs(live.currentTime - want) > 0.02) { live.currentTime = want; return; }
        if (!dragging) { cover?.remove(); live.removeEventListener("seeked", next); }
      });
      let dragging = true;
      const frameAt = (x) => {
        paintCover(x);
        if (cover) want = x; else seekLive(x);
      };
      // seek: click / drag on the strip outside the selection's body moves the playhead
      frameAt(mode === "e" ? b : mode === "seek" ? t0 : mode === "s" ? a : live?.currentTime ?? a);
      const move = (ev) => {
        if (!moved && Math.abs(ev.clientX - x0) < 3) return;
        moved = true;
        const t = tOf(ev);
        if (mode === "seek") { frameAt(t); return; }
        if (mode === "s") a = Math.min(t, e - MIN);
        else if (mode === "e") b = Math.max(t, s + MIN);
        else { const shift = Math.max(-s, Math.min(d - e, t - t0)); a = s + shift; b = e + shift; }
        paint(a, b);
        frameAt(mode === "e" ? b : a);
      };
      const up = () => {
        track.removeEventListener("pointermove", move);
        track.removeEventListener("pointerup", up);
        track.removeEventListener("pointercancel", up);
        dragging = false;
        // released: the real video seeks the exact frame once, the scrub frame stays until it is there
        const finalT = mode === "move" && !moved ? t0 : want;
        if (live && finalT != null) {
          want = finalT;
          if (Math.abs(live.currentTime - finalT) < 0.02 && !live.seeking) cover?.remove();
          else if (!live.seeking) live.currentTime = finalT;
        } else cover?.remove();
        if (mode === "move" && !moved) return;                         // a click in the selection = seek there
        if (live) live._fhRange = [a, b];                                // stays paused on the handle's frame
        if (Math.abs(a - s) > 0.01 || Math.abs(b - e) > 0.01) commit(a, b, false);
      };
      track.addEventListener("pointermove", move);
      track.addEventListener("pointerup", up);
      track.addEventListener("pointercancel", up);
    });
    const row = h("div", "vrow");
    row.append(playBtn, track);
    parts.push(row);

    if (found) {
      if (!found.cuts.length) parts.push(h("div", "hint", "没找到硬切，整段是一个镜头"));
      else {
        const edges = [0, ...found.cuts.filter((t) => t > 0 && t < d), d];
        const near = (x, y) => Math.abs(x - y) < 0.06;
        const chips = h("div", "cutrow");
        for (let i = 0; i < edges.length - 1; i++) {
          const [a, b] = [edges[i], edges[i + 1]];
          if (b - a < 0.3) continue;
          const on = near(a, s) && near(b, e), inside = a < e - 0.05 && b > s + 0.05;
          const chip = h("button", `shot${on ? " on" : inside ? " in" : ""}`);
          chip.type = "button";
          chip.append(String(i + 1), h("i", "", `${(b - a).toFixed(1)}s`));
          chip.title = `镜头 ${i + 1}：${a.toFixed(2)}–${b.toFixed(2)} 秒，点一下只截这一镜`;
          chip.addEventListener("click", (event) => { event.stopPropagation(); commit(a, b); });
          chips.appendChild(chip);
        }
        parts.push(chips);
      }
    }

    const field = (label, input, which) => {
      input.type = "number";
      input.step = "0.1";
      input.min = "0";
      input.max = String(d);
      input.addEventListener("pointerdown", (event) => event.stopPropagation());
      input.addEventListener("change", () => {
        let a = s, b = e;
        const v = Math.max(0, Math.min(d, Number(input.value) || 0));
        if (which === "s") a = Math.min(v, e - MIN); else b = Math.max(v, s + MIN);
        commit(a, b);
      });
      const box = h("label", "vnum");
      box.append(h("span", "", label), input);
      return box;
    };
    const whole = btn("整段", () => commit(0, d), `b${s < 0.05 && e > d - 0.05 ? " on" : ""}`);
    whole.title = "用整段视频";
    const cut = btn(this.cutting ? "找切镜中…" : found ? `切镜 ${found.cuts.length}` : "找切镜", async () => {
      if (this.cutting) return;
      this.cutting = true;
      this.render();
      try {
        const response = await api.fetchApi("/feihou_easy_h3/tela/studio/cuts", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: card.filename, subfolder: card.subfolder, type: card.storage || "input" }),
        });
        const data = await response.json();
        if (!data.ok) throw new Error(data.error || "没找出来");
        store[key] = { cuts: data.cuts, duration: data.duration };
      } catch (error) {
        alert(`找切镜失败：${error?.message || error}`);
      }
      this.cutting = false;
      this.render();
    }, `b${found ? " on" : ""}`);
    cut.title = "逐帧比对画面，找出视频 1 里的硬切（换镜头）的位置；之后点一个镜头只截那一镜";
    const nums = h("div", "vnums");
    nums.append(field("开始", startIn, "s"), field("结束", endIn, "e"), whole, cut);
    parts.push(nums);
    paint(s, e);
    panel.append(...parts);
    return panel;
  }

  setVideoWindow(start, end, seek = true) {
    const host = this.media.host;
    if (!host || String(host.comfyClass || host.type || "") !== MEDIA_CLASS || typeof globalThis.__feihouSetVideoWindow !== "function") {
      alert("要用 FeiHou Easy H3 Media 节点放视频 1，才能从这里截镜头。");
      return;
    }
    globalThis.__feihouSetVideoWindow(host, 1, start, end);
    this.form.follow = true;
    this.linkSig = "";
    this.refreshLinks();
    this.save();
    // nothing plays by itself: show the new start (a dragged handle keeps its own frame)
    const video = this.videos?.get(cardUrl(this.card("video", 1) || {}));
    if (seek && video?.isConnected) { video.pause(); video.currentTime = start; }
  }

  outputSize() {
    const form = this.form;
    if (form.ratio === "custom") return `${Math.round(form.cw / 32) * 32}×${Math.round(form.ch / 32) * 32}`;
    const match = /^(\d+):(\d+)$/.exec(String(form.ratio));
    if (!match) return form.mode === "fl" ? "跟随首帧" : form.mode === "t2v" ? "16:9" : "跟随素材";
    const [a, b] = [Number(match[1]), Number(match[2])];
    const short = Number(form.side) || 736;
    const long = Math.round((short * Math.max(a, b)) / Math.min(a, b) / 32) * 32;
    return a >= b ? `${long}×${short}` : `${short}×${long}`;
  }

  groupPicture(body) {
    const form = this.form;
    const grid = h("div", "grid2");
    const ratios = [["auto", form.mode === "fl" ? "跟随首帧" : form.mode === "t2v" ? "默认 16:9" : "跟随素材"], ...this.catalog.ratios.map((x) => [x, x]), ["custom", "自定义"]];
    grid.appendChild(cell("比例", select(ratios, form.ratio, (v) => this.set("ratio", v))));
    if (form.ratio === "custom") {
      grid.append(cell("宽", num(form.cw, (v) => this.set("cw", v), { min: 256, max: 4096, step: 32 })),
        cell("高", num(form.ch, (v) => this.set("ch", v), { min: 256, max: 4096, step: 32 })));
    } else {
      grid.appendChild(cell("短边", select(this.catalog.sides.map((x) => [x, `${x}`]), form.side, (v) => this.set("side", Number(v)))));
    }
    body.appendChild(group("画面", this.outputSize(), grid,
      this.shot.linked && !this.shot.pack ? h("div", "note", "md 写了 @aspect 的块按 md 的比例。") : null));
  }

  faceMode() {
    // 不处理 / 白模 only: an old form's 模糊 (or a blur level without a mode) is 白模 now.
    const face = this.form.face || {};
    if (face.mode === "off" || face.mode === "white") return face.mode;
    if (face.mode === "blur") return "white";
    return !this.form.face_blur || this.form.face_blur === "关" ? "off" : "white";
  }

  groupFace(body) {
    const form = this.form;
    const face = (form.face ||= {});
    const mode = this.faceMode();
    const white = this.catalog.white || "";
    const pick = segs([["off", "不处理"], ["white", "白模", white]], mode, (v) => {
      face.mode = v;
      this.save();
    });
    pick.title = "先处理视频 1 里原人物的脸，换人时不容易照抄原来的脸。\n白模：画成灰色深度图，看不出是谁，但保留表情和嘴型，新脸跟着原片的表情走。";
    pick.classList.add("face");
    let value = mode === "white" ? "白模" : "不处理";
    const parts = [pick];
    if (mode === "white") {
      const cfg = h("div", "wcfg");
      const area = h("div", "wline");
      area.appendChild(h("span", "", "范围"));
      const regions = h("div", "wpick");
      const now = face.region === "face" ? "face" : "head";
      for (const [v, name, sub, tip] of [
        ["head", "整个头", "头发 + 脸", "头发和脸一起遮，换人时发型也跟人物图走。"],
        ["face", "只遮脸", "保留原发型", "只遮脸部皮肤，头发保留原片的。"]]) {
        const b = h("button", v === now ? "on" : "");
        b.type = "button";
        b.title = tip;
        b.append(h("b", "", name), h("small", "", sub));
        b.addEventListener("click", (event) => { event.stopPropagation(); if (v !== now) this.set("face.region", v); });
        regions.appendChild(b);
      }
      area.appendChild(regions);
      const level = Math.max(1, Math.min(6, Number(face.depth ?? 6) || 6));
      const strength = h("div", "wline");
      strength.title = "白模强度：深度图有多实，6 = 纯深度，表情引导最强；低一些更接近 Remake 训练时的画面。";
      strength.appendChild(h("span", "", "强度"));
      const meter = h("div", "wmeter");
      for (let n = 1; n <= 6; n += 1) {
        const cell = h("i", n <= level ? "on" : "");
        if (n <= level) cell.style.opacity = String(0.35 + 0.65 * n / 6);
        cell.title = n === 6 ? "6 · 纯深度" : `强度 ${n}`;
        cell.addEventListener("click", (event) => { event.stopPropagation(); if (n !== level) this.set("face.depth", n); });
        meter.appendChild(cell);
      }
      meter.appendChild(h("em", "", level === 6 ? "6 · 纯深度" : String(level)));
      strength.appendChild(meter);
      cfg.append(area, strength);
      parts.push(cfg, this.whiteBox = h("div", "wvid"));
      if (face.region === "face") value += " · 只遮脸";
      if (Number(face.depth ?? 6) < 6) value += ` · ${face.depth}`;
    }
    if (form.inpaint?.on) parts.push(h("div", "note", "开着局部重绘时不处理原片的脸。"));
    if (white) parts.push(h("div", "note", `白模用不了：${white}`));
    body.appendChild(group("面部处理", value, ...parts));
    this.paintWhite();
  }

  // The 白模 under 面部处理: this run's as soon as it is made, else the shown result's. Muted loop, no text.
  paintWhite() {
    const box = this.whiteBox;
    if (!box) return;                     // (render builds the panel before it is on the page: paint anyway)
    const file = this.liveWhite || (this.waitWhite ? null : this.current?.white);
    const url = file ? fileUrl(file) : "";
    const old = box.querySelector("video");
    if (old && old.dataset.src === url) return;
    old?.pause();
    box.replaceChildren();
    if (!url || this.gone.has(url)) return;
    const video = h("video");
    Object.assign(video, { muted: true, loop: true, autoplay: true, playsInline: true, src: url });
    video.dataset.src = url;
    video.addEventListener("error", () => { this.gone.add(url); box.replaceChildren(); });
    box.appendChild(video);
    video.play?.().catch(() => {});
  }

  groupSeed(body) {
    const seed = widgetOf(this.node, "seed");
    const control = this.seedControl();
    const box = h("div", "seed");
    const input = h("input");
    input.type = "number";
    input.min = 0;
    input.max = 4294967295;
    input.value = String(seed?.value ?? 0);
    input.addEventListener("change", () => {
      if (seed) seed.value = Math.max(0, Math.min(4294967295, Math.round(Number(input.value) || 0)));
      this.node.setDirtyCanvas?.(true, true);
      this.syncSeed();
    });
    this.seedInput = input;
    const dice = btn("", () => {
      if (seed) seed.value = Math.floor(Math.random() * 4294967296);
      input.value = String(seed?.value ?? 0);
      this.node.setDirtyCanvas?.(true, true);
    });
    dice.title = "换一个随机种子";
    dice.appendChild(icon("dice"));
    box.append(input, dice);
    if (control) {
      const mode = select(SEED_MODES, control.value, (v) => { control.value = v; this.node.setDirtyCanvas?.(true, true); });
      mode.title = "每次随机 / 递增 / 递减在点「运行」后改种子，和 ComfyUI 自带的一样。";
      box.appendChild(mode);
    }
    body.appendChild(group("种子", "", box));
  }

  // ------------------------------------------------------------ centre: stage, results, prompt

  renderCenter() {
    const center = h("div", "center");
    this.updateStage();
    // the prompt grows upwards; the stage keeps at least 200 px
    const room = () => (center.clientHeight || 600) - 200 - ((this.promptBox?.offsetHeight || 140) - this.layout.ta) - 6;
    center.append(this.stage, this.splitter("hsplit", "ta", -1, room), this.renderPrompt());
    return center;
  }

  videoEl(url, { muted = true } = {}) {
    let video = this.videos.get(url);
    if (!video) {
      video = h("video");
      video.playsInline = true;
      video.preload = "metadata";
      video.loop = true;
      video.muted = muted;
      video.src = url;
      video.addEventListener("error", () => {
        if (this.gone.has(url)) return;
        this.gone.add(url);
        this.updateStage();
      });
      this.videos.set(url, video);
    }
    return video;
  }

  // The result plays; the source follows it.
  bind(master, slave, offset = 0) {
    this.master = master;
    master._fhSlave = slave && slave !== master ? slave : null;
    master._fhOffset = offset;
    if (slave) { slave.muted = true; slave.loop = false; slave.controls = false; }
    if (master._fhBound) return;
    master._fhBound = true;
    const follow = (force) => {
      const s = master._fhSlave;
      if (!s || !s.isConnected) return;
      const at = (master._fhOffset || 0) + master.currentTime;
      const stop = s._fhRange ? s._fhRange[1] : s.duration || at;
      if (at >= stop - 0.02) { if (!s.paused) s.pause(); return; }      // past the selection: hold its end
      if (force || Math.abs(s.currentTime - at) > 0.15) {
        try { s.currentTime = Math.min(at, (s.duration || at) - 0.01); } catch { /* not loaded */ }
      }
    };
    master.addEventListener("play", () => { follow(true); master._fhSlave?.play?.().catch(() => {}); this.onTime(master); });
    master.addEventListener("pause", () => { master._fhSlave?.pause?.(); follow(true); this.onTime(master); });
    master.addEventListener("seeked", () => follow(true));
    master.addEventListener("timeupdate", () => { follow(false); this.onTime(master); });
    master.addEventListener("loadedmetadata", () => this.onTime(master));
  }

  onTime(master) {
    if (master !== this.master) return;
    if (this.scrub && document.activeElement !== this.scrub && master.duration) this.scrub.value = String(Math.round((master.currentTime / master.duration) * 1000));
    if (this.timeEl) this.timeEl.textContent = `${clock(master.currentTime)} / ${clock(master.duration)}`;
    if (this.playBtn) this.playBtn.replaceChildren(icon(master.paused ? "play" : "pause"));
  }

  pane(child, caption, cls = "") {
    const p = h("div", `pane ${cls}`);
    if (caption) p.appendChild(h("span", "cap", caption));
    p.appendChild(child);
    return p;
  }

  image(card, fallback) {
    if (!card || card.linked) return h("div", "miss", card ? `图片 ${card.n}（外接连线）` : fallback);
    const img = h("img");
    img.src = cardUrl(card);
    return img;
  }

  arrow() {
    const to = h("span", "to");
    to.appendChild(icon("arrow"));
    return to;
  }

  updateStage() {
    const stage = this.stage;
    for (const video of stage.querySelectorAll("video")) video.pause();
    stage.replaceChildren();
    this.master = null;
    this.scrub = this.timeEl = this.playBtn = null;
    const rec = this.current;
    const form = this.form;
    const top = h("div", "stage-top");
    const area = h("div", "area");
    stage.append(top, this.runEl || (this.runEl = h("div", "runbar")), area);
    this.paintRun();
    // 视频 1's timeline sits at the foot of the stage, under the source video (md runs cut video 1 by @range)
    const video1 = this.ref ? this.card("video", 1) : null;
    if (video1 && !video1.linked && !this.shot.linked) {
      const trim = this.groupCuts(video1);
      queueMicrotask(() => { if (trim.isConnected === false && stage.contains(area)) stage.appendChild(trim); });
    }


    if (this.live && this.showLive()) {
      this.paintLive(top, area);
      return;
    }

    if (!rec) {
      top.appendChild(h("span", "meta", "还没有结果：点「运行」生成后，结果会在这里和原素材对比"));
      const video1 = this.ref ? this.card("video", 1) : null;
      if (video1 && !video1.linked) {
        const v = this.videoEl(cardUrl(video1));
        v.classList.remove("top-v");
        v.controls = true;
        area.appendChild(this.pane(v, "原视频 · 视频 1"));
      } else if (form.mode === "fl" && (Number(form.first) || Number(form.last))) {
        area.append(this.pane(this.image(Number(form.first) ? this.card("image", form.first) : null, "没有首帧"), "首帧"),
          this.arrow(), this.pane(this.image(Number(form.last) ? this.card("image", form.last) : null, "没有尾帧"), "尾帧"));
      } else {
        const hello = h("div", "hello");
        hello.append(icon("film"), "生成的视频会在这里预览");
        area.appendChild(hello);
      }
      return;
    }

    const resultUrl = fileUrl(rec.video);
    const result = this.videoEl(resultUrl, { muted: this.muted });
    result.muted = this.muted;
    result.controls = false;
    const trimCard = this.trimLive && this.ref && !this.shot.linked ? this.card("video", 1) : null;
    const sourceUrl = trimCard && !trimCard.linked ? cardUrl(trimCard) : rec.source ? fileUrl(rec.source) : "";
    const free = !!(trimCard && !trimCard.linked);       // the timeline's pick: plays with the result from its start
    const trimStart = free ? (parseClockRange(trimCard.trim)?.start || 0) : 0;
    const sourceCap = free ? "原视频 · 选区" : "原视频";
    const hasSource = !!sourceUrl && !this.gone.has(sourceUrl);
    const isFl = rec.mode === "fl";
    const views = [["side", "并排"], ...(hasSource ? [["wipe", "滑块"]] : []), ["result", "只看结果"]];
    if (!views.some(([v]) => v === this.view)) this.view = "side";
    for (const [value, text] of views) {
      top.appendChild(pill(text, this.view === value, () => { this.view = value; this.updateStage(); }));
    }
    // Older results: ‹ › step through this node's list (the strip under the stage is gone).
    const at = this.history.indexOf(rec);
    if (this.history.length > 1) {
      const nav = h("span", "kinds");
      const go = (step) => { this.current = this.history[at + step]; this.render(); };
      const older = btn("‹", () => go(1), "b");
      older.disabled = at < 0 || at >= this.history.length - 1;
      older.title = "上一个（更早的）结果";
      const newer = btn("›", () => go(-1), "b");
      newer.disabled = at <= 0;
      newer.title = "下一个（更新的）结果";
      nav.append(older, h("span", "meta", `${at + 1}/${this.history.length}`), newer);
      top.appendChild(nav);
    }
    top.appendChild(h("span", "meta grow",
      `#${rec.n ?? ""}${rec.block ? ` · 分镜 ${rec.block}/${rec.blocks}` : ""} · ${rec.time || ""} · 种子 ${rec.seed} · ${rec.seconds} 秒 · ${rec.size || ""} · ${rec.preset || ""} · 用时 ${clock(rec.elapsed)}`));
    top.appendChild(btn("用这个种子", () => {
      const seed = widgetOf(this.node, "seed");
      const control = this.seedControl();
      if (seed) seed.value = Number(rec.seed) || 0;
      if (control) control.value = "fixed";
      this.node.setDirtyCanvas?.(true, true);
      this.render();
    }));

    if (this.gone.has(resultUrl)) {
      area.appendChild(h("div", "hello", "这个结果的文件找不到了（以前的预览存在 temp，ComfyUI 重启时清掉了；现在的结果不会再丢）。"));
    } else if (this.view === "wipe" && hasSource) {
      const source = this.videoEl(sourceUrl);
      const wipe = h("div", "wipe");
      const [w, hgt] = String(rec.size || "").split("×").map(Number);
      if (w && hgt) wipe.style.setProperty("--ar", `${w}/${hgt}`);
      wipe.style.setProperty("--x", `${this.wipe}%`);
      result.classList.add("top-v");
      source.classList.remove("top-v");
      const right = h("span", "cap r", "结果");
      wipe.append(source, result, h("i", "line"), h("span", "cap", sourceCap), right);
      const move = (event) => {
        const box = wipe.getBoundingClientRect();
        this.wipe = Math.max(0, Math.min(100, ((event.clientX - box.left) / box.width) * 100));
        wipe.style.setProperty("--x", `${this.wipe}%`);
      };
      wipe.addEventListener("pointerdown", (event) => { wipe.setPointerCapture(event.pointerId); move(event); });
      wipe.addEventListener("pointermove", (event) => { if (event.buttons) move(event); });
      area.appendChild(wipe);
      this.bind(result, source, free ? trimStart : 0);
    } else {
      result.classList.remove("top-v");
      if (this.view === "side" && isFl) {
        area.append(this.pane(this.image(rec.first ? this.card("image", rec.first) : null, "没有首帧"), "首帧"),
          this.pane(result, `结果 #${rec.n ?? ""}`, "res"),
          this.pane(this.image(rec.last ? this.card("image", rec.last) : null, "没有尾帧"), "尾帧"));
        this.bind(result, null);
      } else if (this.view === "side" && hasSource) {
        const source = this.videoEl(sourceUrl);
        source.classList.remove("top-v");
        area.append(this.pane(source, sourceCap), this.pane(result, `结果 #${rec.n ?? ""}`, "res"));
        this.bind(result, source, free ? trimStart : 0);
      } else {
        area.appendChild(this.pane(result, `结果 #${rec.n ?? ""}`, "res"));
        this.bind(result, null);
      }
    }

    // Transport and saving.
    const bar = h("div", "stage-bar");
    this.playBtn = btn("", () => { if (result.paused) result.play().catch(() => {}); else result.pause(); });
    this.playBtn.title = "播放 / 暂停（原视频跟着结果走）";
    this.scrub = h("input", "scrub");
    this.scrub.type = "range";
    this.scrub.min = 0;
    this.scrub.max = 1000;
    this.scrub.value = 0;
    this.scrub.addEventListener("input", () => {
      if (result.duration) result.currentTime = (Number(this.scrub.value) / 1000) * result.duration;
    });
    this.timeEl = h("span", "time", "0:00 / 0:00");
    const sound = btn("", () => { this.muted = !this.muted; result.muted = this.muted; sound.replaceChildren(icon(this.muted ? "mute" : "sound")); });
    sound.title = "结果的声音";
    sound.appendChild(icon(this.muted ? "mute" : "sound"));
    bar.append(this.playBtn, this.scrub, this.timeEl, sound);
    if (rec.video.type === "output") {
      const where = [rec.video.subfolder, rec.video.filename].filter(Boolean).join("/");
      const saved = h("span", "saved", `已存 output/${where}`);
      saved.title = `ComfyUI/output/${where}`;
      bar.appendChild(saved);
    } else {
      bar.appendChild(btn("存到 output", async () => {
        try {
          const response = await api.fetchApi("/feihou_easy_h3/tela/studio/save", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...rec.video, prefix: this.form.output?.prefix || "" }),
          });
          const data = await response.json();
          if (!data.ok) throw new Error(data.error || "保存失败");
          rec.video = data.file;
          this.node.properties[HISTORY_PROP] = this.history;
          this.updateStage();
        } catch (error) {
          alert(String(error?.message || error));
        }
      }, "b on"));
    }
    const download = h("a", "b", "下载");
    download.href = resultUrl;
    download.download = rec.video.filename;
    download.addEventListener("click", (event) => event.stopPropagation());
    bar.appendChild(download);
    if (rec.film) {
      const film = h("a", "b on", "整片");
      film.href = fileUrl(rec.film);
      film.target = "_blank";
      film.title = `全部分镜拼好的整片：output/${[rec.film.subfolder, rec.film.filename].filter(Boolean).join("/")}`;
      film.addEventListener("click", (event) => event.stopPropagation());
      bar.appendChild(film);
    }
    if (rec.compare) {
      const pair = h("a", "b", "对比版");
      pair.href = fileUrl(rec.compare);
      pair.target = "_blank";
      pair.title = "原视频和结果左右拼接的那一份（已存在 output）";
      pair.addEventListener("click", (event) => event.stopPropagation());
      bar.appendChild(pair);
    }
    stage.appendChild(bar);
    this.onTime(result);
  }

  problems() {
    const form = this.form;
    const out = [];
    if (!this.model.ok) out.push(this.model.other ? "h3_bundle 要接「Tela 模型」节点，普通 Loader 的模型 tela 用不了" : "h3_bundle 还没接「Tela 模型」节点");
    if (this.model.ok && this.model.checkpoint) {
      const name = short(this.model.checkpoint).toLowerCase();
      if (form.mode === "fl" && !name.includes("fl2va")) out.push("首尾帧一般用 fl2va 主模型：在「Tela 模型」节点换成 minimax_h3_fl2va_pruned");
      if (this.ref && name.includes("fl2va")) out.push(`${this.mode.name}一般用 ref2va 主模型：在「Tela 模型」节点换成 minimax_h3_ref2va_pruned`);
    }
    if (!this.shot.linked && !String(form.prompt || "").trim()) out.push("还没写提示词");
    if (form.mode === "replace" && !this.shot.linked && !this.has("video", 1)) out.push("人物替换要在 Media 的视频 1 放原视频");
    if (this.ref && this.faceMode() === "white" && this.catalog.white) out.push(`白模用不了：${this.catalog.white}`);
    if (this.ref && form.inpaint.on && !form.inpaint.mask) out.push("局部重绘还没选遮罩");
    const win = this.winCheck();
    if (win?.kind === "vram") out.push(`约 ${(win.frames / FPS).toFixed(0)} 秒，超过这张显卡一次能生成的长度，建议打开「长视频分窗口」`);
    if (win?.kind === "split") out.push(`会分成 ${win.wins.length} 个窗口，提示词${win.segs > 1 ? `写了 ${win.segs} 段，对不上` : "没有用 || 分段"}：会从头再演一遍`);
    if (form.cn.on && this.ref && form.inpaint.on) out.push("ControlNet 不能和局部重绘一起用");
    if (form.cn.on && form.window.on) out.push("ControlNet 不能和长视频分窗口一起用");
    if (form.up.mode === "latent" && this.preset.id === "remake") out.push("Viggle Remake 不能和 latent 二采一起用");
    if (form.mode === "fl") {
      for (const key of ["first", "last"]) {
        if (Number(form[key]) && this.media.host && !this.has("image", Number(form[key]))) out.push(`${key === "first" ? "首帧" : "尾帧"}选的图片 ${form[key]} 在 Media 里是空的`);
      }
    }
    const wanted = this.preset.accel && this.model.lora ? [] : this.preset.loras || [];   // a lora_stack may carry its own
    const missing = wanted.filter((name) => !this.catalog.preset_loras[name]);
    if (missing.length) out.push(`models/loras 里没有预设要的 LoRA：${missing.map(short).join("、")}（或在「Tela 模型」的 lora_stack 挂一个加速 LoRA）`);
    return out;
  }

  updateWarnings() {
    const chip = this.warnChip;
    if (!chip || !this.catalog) return;
    const list = this.problems();
    chip.style.display = list.length ? "" : "none";
    chip.replaceChildren(icon("alert"));
    if (list.length > 1) chip.appendChild(h("b", "", `${list.length} 项`));
    chip.appendChild(h("span", "", list[0] || ""));
    chip.title = `${list.join("\n")}\n（点一下看全部）`;
  }

  updateCount() {
    if (this.countEl) this.countEl.textContent = `${(this.form.prompt || "").length} 字`;
    this.updateWarnings();
  }

  renderPrompt() {
    const form = this.form;
    const box = h("div", "prompt");
    this.promptBox = box;
    if (this.shot.panel) {
      box.appendChild(this.renderMdBar());
      box.appendChild(this.renderMdList());
      return box;
    }
    if (this.shot.linked) {
      const tools = h("div", "tools");
      tools.append(h("span", "lbl", `提示词按${this.shot.label}，每块用它自己的`), h("span", "grow"));
      const area = h("textarea", "main");
      area.readOnly = true;
      area.value = "";
      area.placeholder = this.shot.pack
        ? "提示词、素材和秒数都来自「制作包分镜加载器」选的那一镜。换分镜、从哪一镜开始，在制作包节点上改。"
        : "提示词、时长、@pictures、@first、@continue、@aspect 和 @face_* 都按「分镜提示词」里的 md。改 md、选从哪一块开始，在分镜提示词节点上改。\n素材还是来自 Media 节点：图片卡 N 就是 md 里的 <Picture N>。";
      box.append(tools, area);
      return box;
    }
    const tools = h("div", "tools");
    const tok = (text, onClick, cls = "", title = "") => {
      const b = h("button", `tok ${cls}`, text);
      b.type = "button";
      if (title) b.title = title;
      b.addEventListener("click", (event) => { event.stopPropagation(); onClick(event); });
      tools.appendChild(b);
      return b;
    };
    if (this.ref) {
      for (const card of this.media.cards) {
        const tag = `<${TAG[card.kind]} ${card.n}>`;
        if (card.kind === "image") {
          const look = (form.looks || {})[String(card.n)];
          const filled = lookFilled(look);
          const b = tok(tag, (event) => this.openLook(event.currentTarget, card), `tag${filled ? " filled" : ""}`,
            filled ? `已填：${lookLine(look)}\n点一下修改` : `点一下填 ${tag} 的人物外貌或环境，会带进自动补齐的提示词（不填容易照抄原片）；卡片里也能插入这个标签`);
          b.appendChild(h("i", "", filled ? " ✓" : " ✎"));
          this.peekOn(b, "Picture", card.n);
        } else {
          this.peekOn(tok(tag, () => this.insert(tag), "tag", `插入 ${tag}（Media 里的${KIND[card.kind]} ${card.n}）`), TAG[card.kind], card.n);
        }
      }
    }
    if (this.mode.dialogue) {
      tok("台词", () => {
        const area = this.textarea;
        const start = area.selectionStart ?? 0;
        const end = area.selectionEnd ?? start;
        const picked = area.value.slice(start, end) || "要说的话";
        area.setRangeText(`<d>[Chinese] ${picked}</d>`, start, end, "end");
        form.prompt = area.value;
        this.save(false);
        this.paintPrompt();
        area.focus();
      }, "", "把选中的字包成一句台词");
    }
    tok("模板 ▾", (event) => this.templateMenu(event.currentTarget), "", "内置的人物替换 / 动作迁移模板；也能把当前提示词存成自己的模板（和 Setup Lite 共用）");
    tok("反向", () => { this.showNeg = !this.showNeg; this.render(); }, this.showNeg || form.neg ? "on" : "", "反向提示词");
    if (this.ref) {
      tok("自动补齐六段式", () => this.set("auto_fill", !form.auto_fill), form.auto_fill ? "on" : "",
        "一句话的人物替换 / 动作迁移，生成时按固定规则补齐成 H3 的六段式（有人物图和视频 1 时）。已经是六段式的原样发送。");
      if (form.auto_fill) tok(form.fill_lang === "en" ? "EN" : "中", () => this.set("fill_lang", form.fill_lang === "en" ? "zh" : "en"), "", "补齐用的语言");
    }
    if (this.ref) tok("预览补齐", () => this.previewFill(), "", "看发给 tela 的最终提示词：素材编号换算后的标签，开着「自动补齐六段式」时是补齐后的六段式");
    tok("载入 md", () => this.pickMd(), "", "载入分镜 md：一次运行跑一块，跑完自动排下一块，最后拼成整片。也可以把 md 文件拖到 Studio 上");
    tools.appendChild(h("span", "grow"));
    this.countEl = h("span", "cnt", `${(form.prompt || "").length} 字`);
    tools.appendChild(this.countEl);
    box.appendChild(tools);
    const warn = this.renderWinWarn();
    if (warn) box.appendChild(warn);
    const area = h("textarea", "main");
    area.placeholder = `${this.mode.ph}${this.ref ? "\n输入 @ 选素材标签。" : ""}`;
    area.value = form.prompt || "";
    area.spellcheck = false;
    this.textarea = area;
    const wrap = this.highlighted(area);
    area.addEventListener("input", () => { form.prompt = area.value; this.save(false); this.updateCount(); this.paintPrompt(); this.atUpdate(); });
    area.addEventListener("keydown", (event) => this.atKey(event));
    area.addEventListener("click", () => this.atUpdate());
    area.addEventListener("blur", () => setTimeout(() => { if (!this.root.querySelector(".atpop:hover")) this.atClose(); }, 120));
    box.appendChild(wrap);
    if (this.showNeg || form.neg) {
      const neg = h("textarea", "neg");
      neg.placeholder = "反向提示词：不想出现的东西（CFG 大于 1 时才用；分窗口时 tela 不用）";
      neg.value = form.neg || "";
      neg.addEventListener("input", () => { form.neg = neg.value; this.save(false); });
      box.appendChild(neg);
    }
    return box;
  }

  // ------------------------------------------------------------ right: sampling, output, advanced

  renderRight() {
    const [col, body, head] = this.column("");
    const seg = h("div", "seg");
    const extras = this.extras();
    for (const [key, text] of [["sample", "采样"], ["output", "输出"], ["more", extras.length ? `高级 · ${extras.length}` : "高级"]]) {
      const b = h("button", this.tab === key ? "on" : "", text);
      b.type = "button";
      b.addEventListener("click", (event) => { event.stopPropagation(); this.tab = key; this.render(); });
      seg.appendChild(b);
    }
    head.appendChild(seg);
    if (!["sample", "output", "more"].includes(this.tab)) this.tab = "sample";
    ({ sample: () => this.inspectSampling(body), output: () => this.inspectOutput(body), more: () => this.inspectMore(body) })[this.tab]();
    if (this.ref) this.groupFace(body);         // 面部处理 · 白模, on every tab
    return col;
  }

  extras() {
    const form = this.form;
    const out = [];
    if (this.ref && form.inpaint.on) out.push("局部重绘");
    if (form.cn.on) out.push("ControlNet");
    if (form.up.mode) out.push(form.up.mode === "latent" ? "latent 二采" : "超分");
    if (this.ref && form.refmods.length) out.push(`RefMod ×${form.refmods.length}`);
    if (form.dials.length) out.push(`Dial ×${form.dials.length}`);
    return out;
  }

  inspectSampling(body) {
    const form = this.form;
    const preset = this.preset;
    const catalog = this.catalog;
    const steps = preset.knots ? preset.knots.split(",").length - 1 : "";
    const grid = h("div", "grid2");
    grid.append(
      cell("采样器", select([["", `预设（${preset.sampler || "tela 默认"}）`], ...catalog.samplers], form.sampler, (v) => this.set("sampler", v))),
      cell("步数", num(form.steps, (v) => this.set("steps", v), { min: 1, max: 200, placeholder: String(steps || "默认") })),
      cell("CFG", num(form.cfg, (v) => this.set("cfg", v), { min: 1, max: 20, step: 0.1, placeholder: String(preset.cfg ?? "默认") })),
      cell("Shift 视频 / 音频", row(
        num(form.shift_v, (v) => this.set("shift_v", v), { min: 0.1, max: 100, step: 0.5, placeholder: (preset.shift || "").split("/")[0] || "默认" }),
        num(form.shift_a, (v) => this.set("shift_a", v), { min: 0.1, max: 100, step: 0.5, placeholder: (preset.shift || "").split("/")[1] || "默认" }))),
    );
    body.appendChild(field("采样", "留空 = 用预设的", grid,
      h("div", "hint", "改了步数会按 shift 公式重新排 sigma；CFG 大于 1 时生成时间约翻倍。")));
    const more = h("div", "grid2");
    if (this.ref) more.appendChild(cell("参考图尺寸", select([["match", "按输出尺寸"], ["max", "原图尺寸"]], form.ref_size, (v) => this.set("ref_size", v))));
    more.appendChild(cell("VAE 解码", select([["auto", "自动"], ["int8", "int8（省显存）"], ["int4", "int4（更省）"]],
      form.engine?.vae_dec || "auto", (v) => this.set("engine.vae_dec", v))));
    body.appendChild(field("参考与解码", "", more));
    body.appendChild(field("模型", "", h("div", "hint",
      "主模型、额外 LoRA、文本编码器、Spark、VAE 编码都在「Tela 模型」节点里选，接到这个节点的 h3_bundle。")));
  }

  inspectOutput(body) {
    const out = this.form.output || {};
    body.appendChild(field("保存", "", row(toggle("生成完自动存到 output", out.save !== false, (on) => this.set("output.save", on))),
      h("div", "hint", out.save !== false ? "存在 ComfyUI/output 下面，文件名自动编号。" : "关着时只在节点上预览（放在 temp，重启 ComfyUI 会清掉）；想留的点舞台下面的「存到 output」。")));
    const prefix = h("input");
    prefix.type = "text";
    prefix.value = out.prefix ?? "EasyH3_TelaStudio/video";
    prefix.placeholder = "EasyH3_TelaStudio/video";
    prefix.addEventListener("change", () => this.set("output.prefix", prefix.value.trim() || "EasyH3_TelaStudio/video"));
    body.appendChild(field("文件名前缀", "可带子文件夹，日期写 %date:yyyy-MM-dd%", prefix));
    body.appendChild(field("画质", "", row(num(out.crf ?? 19, (v) => this.set("output.crf", v === "" ? 19 : v), { min: 0, max: 51, cls: "short" }),
      label("CRF（h264 mp4）")), h("div", "hint", "越小越清晰、文件越大；19 和以前 Video Combine 的设置一样。")));
    if (this.shot.linked) {
      body.appendChild(field("分镜整片", "", h("div", "hint",
        "接了分镜时，每块另存一份在 output/EasyH3_TelaStudio/films/，最后一块跑完按顺序拼成整片（文件名带 _film），不重新编码。")));
    }
    body.appendChild(field("对比版", "", row(toggle("另存一份原视频 | 结果左右拼接", !!out.compare, (on) => this.set("output.compare", on))),
      h("div", "hint", "只在有视频 1 的人物替换 / 多图参考里有；文件名带 _compare。")));
    body.appendChild(field("显存", "", row(toggle("生成完释放 tela 显存", !!this.form.release_vram, (on) => this.set("release_vram", on))),
      h("div", "hint", "关着时 tela 后台常驻，下一条不用重新加载模型。")));
  }

  inspectMore(body) {
    if (this.ref) this.renderInpaint(body);
    this.renderControl(body);
    this.renderUpscale(body);
    if (this.ref) this.renderRefmod(body);
    this.renderDial(body);
  }

  seedControl() {
    const seed = widgetOf(this.node, "seed");
    return seed?.linkedWidgets?.find((w) => /control/i.test(w.name)) || widgetOf(this.node, "control_after_generate");
  }

  syncSeed() {
    const seed = widgetOf(this.node, "seed");
    if (!seed) return;
    if (this.seedInput && document.activeElement !== this.seedInput) this.seedInput.value = String(seed.value ?? 0);
  }

  section(key, title, summary, active, build) {
    const open = this.open.has(key);
    const sec = h("div", `sec${open ? " open" : ""}${active ? " active" : ""}`);
    const head = h("button", "head");
    head.type = "button";
    head.append(h("i", "dot"), h("span", "", title), h("small", "", summary), icon("chev"));
    head.addEventListener("click", (event) => {
      event.stopPropagation();
      if (open) this.open.delete(key);
      else this.open.add(key);
      this.render();
    });
    sec.appendChild(head);
    if (open) {
      const b = h("div", "sec-body");
      build(b);
      sec.appendChild(b);
    }
    return sec;
  }

  mediaOptions(kinds) {
    const out = [];
    for (const kind of kinds) for (const card of this.cards(kind)) out.push([`${kind}:${card.n}`, `${KIND[kind]} ${card.n}`]);
    return out;
  }

  // 长视频分窗口, in the left column under 时长.
  groupWindow(body) {
    const form = this.form;
    const w = form.window;
    const sampler = form.sampler || this.preset.sampler || "";
    // The md's 整片一次生成 always runs in windows: the switch shows on and cannot be turned off there.
    const forced = !!this.mdText && this.mdWhole;
    const on = forced || !!w.on;
    const sw = toggle("", on, (v) => { if (!forced) this.set("window.on", v); });
    sw.classList.add("ghsw");
    sw.title = forced ? "分镜 md「整片一次生成」总是分窗口接续；要关掉请切到「逐块生成」。"
      : on ? "开：长视频按窗口分段接续生成。关：整段一次跑完，不分窗口。" : "关：整段一次跑完，不分窗口。打开后按窗口分段接续。";
    if (forced) sw.classList.add("dis");
    const parts = [];
    const blendSel = select([["warmup", "warmup · 先对齐再平均"], ["pin", "pin · 逐窗接力"], ["auto", "auto · 每步平均"]],
      w.blend || "warmup", (v) => this.set("window.blend", v));
    if (MULTISTEP.has(sampler)) blendSel.disabled = true;
    const blendCell = cell("窗口混合", blendSel);
    blendCell.title = "窗口重叠处怎么接：\nwarmup：前几步一个窗口接一个窗口跑，让人物和光线先对齐，最后两步再平均重叠处，重影少、接缝也平。\n"
      + "pin：完全逐窗接力，前一窗的重叠帧冻结，不做平均，不会重影，接缝处可能轻微跳一下。\n"
      + "auto：每一步都把重叠处直接平均（tela 默认），镜头动得快时会出现半透明的重影。\n分镜 md「整片一次生成」也按这里。"
      + (MULTISTEP.has(sampler) ? `\n${sampler} 会记住前几步，窗口固定逐个接力（pin）。` : "");
    if (on) {
      parts.push(blendCell);
      const grid = h("div", "grid2");
      grid.style.marginTop = "8px";
      grid.append(cell("窗口帧数", num(w.frames, (v) => this.set("window.frames", v || 141), { min: 22, max: 86400 })),
        cell("重叠帧数", num(w.overlap, (v) => this.set("window.overlap", v === "" ? 39 : v), { min: 0, max: 400 })));
      parts.push(grid);
    }
    const g = group("长视频分窗口", sw, ...parts);
    if (!on) g.classList.add("fold");
    body.appendChild(g);
  }

  renderInpaint(root) {
    const p = this.form.inpaint;
    root.appendChild(this.section("inpaint", "局部重绘", p.on ? `遮罩 ${p.mask.replace("image:", "图片 ").replace("video:", "视频 ") || "未选"}` : "关", !!p.on, (body) => {
      body.appendChild(row(toggle("只重画视频 1 里遮罩盖住的地方", !!p.on, (on) => this.set("inpaint.on", on))));
      if (!p.on) return;
      const masks = this.mediaOptions(["image", "video"]).filter(([v]) => v !== "video:1");
      const grid = h("div", "grid2");
      grid.style.marginTop = "8px";
      grid.append(
        cell("遮罩", select([["", "选图或视频"], ...masks], p.mask, (v) => this.set("inpaint.mask", v))),
        cell("重绘强度", num(p.denoise, (v) => this.set("inpaint.denoise", v === "" ? 1 : v), { min: 0.05, max: 1, step: 0.05 })),
        cell("外扩", num(p.grow, (v) => this.set("inpaint.grow", v || 0), { min: 0, max: 256 })),
        cell("羽化", num(p.feather, (v) => this.set("inpaint.feather", v || 0), { min: 0, max: 256 })),
      );
      body.appendChild(grid);
      const flags = row(toggle("反转遮罩", !!p.invert, (on) => this.set("inpaint.invert", on)), toggle("修脸", !!p.facefix, (on) => this.set("inpaint.facefix", on)));
      flags.style.marginTop = "8px";
      body.appendChild(flags);
      body.appendChild(h("div", "hint", "视频 1 是底片，遮罩白色 = 要重画的地方；遮罩和底片不当参考发给模型。"));
    }));
  }

  renderControl(root) {
    const c = this.form.cn;
    const files = this.catalog.controlnets;
    root.appendChild(this.section("cn", "ControlNet", c.on ? `${c.src === "edges" ? "视频 1 的边缘" : c.src} · ${c.strength}` : files.length ? "关" : "没有模型", !!c.on, (body) => {
      if (!files.length) {
        body.appendChild(h("div", "hint", "models/model_patches 里没有 H3 的 ControlNet（minimax_h3_fun_controlnet_union…）。"));
        return;
      }
      body.appendChild(row(toggle("用 ControlNet 锁住构图 / 动作", !!c.on, (on) => {
        c.on = on;
        if (on && !c.file) c.file = files[0].file;
        this.save();
      })));
      if (!c.on) return;
      const sources = [["edges", "视频 1 的边缘（自动提取）"], ...this.mediaOptions(["image", "video"]).map(([v, t]) => [v, `${t}（已是控制图）`])];
      const grid = h("div", "grid2");
      grid.style.marginTop = "8px";
      grid.append(
        cell("模型", select(files.map((f) => [f.file, f.name]), c.file, (v) => this.set("cn.file", v))),
        cell("控制素材", select(sources, c.src, (v) => this.set("cn.src", v))),
        cell("强度", num(c.strength, (v) => this.set("cn.strength", v === "" ? 1 : v), { min: 0, max: 3, step: 0.05 })),
        cell("开始 / 结束", row(num(c.start, (v) => this.set("cn.start", v || 0), { min: 0, max: 1, step: 0.05 }),
          num(c.end, (v) => this.set("cn.end", v === "" ? 1 : v), { min: 0, max: 1, step: 0.05 }))),
      );
      body.appendChild(grid);
      body.appendChild(h("div", "hint", "不能和局部重绘、长视频分窗口一起用。"));
    }));
  }

  renderUpscale(root) {
    const u = this.form.up;
    const catalog = this.catalog;
    const names = catalog.upscaler_names;
    const text = u.mode === "latent" ? `latent 二采 ×${u.scale}` : u.mode === "pixel" ? names[u.pixel] || u.pixel : "关";
    root.appendChild(this.section("up", "放大", text, !!u.mode, (body) => {
      const r = row();
      r.appendChild(pill("不放大", !u.mode, () => this.set("up.mode", "")));
      r.appendChild(pill("latent 二采", u.mode === "latent", () => {
        u.mode = "latent";
        if (!u.file && catalog.latent_upscalers.length) u.file = catalog.latent_upscalers[0].file;
        this.save();
      }, catalog.latent_upscalers.length ? "" : "dis"));
      r.appendChild(pill("像素超分", u.mode === "pixel", () => this.set("up.mode", "pixel")));
      body.appendChild(r);
      const grid = h("div", "grid2");
      grid.style.marginTop = "8px";
      if (u.mode === "latent") {
        if (!catalog.latent_upscalers.length) {
          body.appendChild(h("div", "warn", "models/latent_upscale_models 里没有 H3 的放大模型。"));
          return;
        }
        grid.append(
          cell("模型", select(catalog.latent_upscalers.map((f) => [f.file, f.name]), u.file, (v) => this.set("up.file", v))),
          cell("倍数", num(u.scale, (v) => this.set("up.scale", v || 1.5), { min: 1, max: 4, step: 0.25 })),
          cell("做法", select([["split", "拆步（先小后大）"], ["refine", "整段重绘"], ["plain", "只放大"]], u.how || "split", (v) => this.set("up.how", v))),
        );
        if ((u.how || "split") === "split") {
          grid.append(cell("小图 / 放大后步数", row(num(u.s1, (v) => this.set("up.s1", v), { min: 1, max: 200, placeholder: "预设" }),
            num(u.s2, (v) => this.set("up.s2", v || 1), { min: 1, max: 50 }))));
        } else if (u.how === "refine") {
          grid.append(cell("重绘强度", num(u.denoise, (v) => this.set("up.denoise", v || 0.55), { min: 0.05, max: 1, step: 0.05 })));
        }
        body.appendChild(grid);
        body.appendChild(h("div", "hint", "latent 二采不能和 Viggle Remake 一起用；和像素超分二选一。"));
      } else if (u.mode === "pixel") {
        const options = Object.entries(names).map(([k, t]) => [k, `${t}${catalog.upscalers[k] ? "" : "（缺模型）"}`]);
        grid.append(cell("超分模型", select(options, u.pixel, (v) => this.set("up.pixel", v))));
        if (String(u.pixel).startsWith("relayvsr")) {
          grid.append(cell("细节", num(u.detail, (v) => this.set("up.detail", v), { min: 0, max: 1, step: 0.05, placeholder: "默认" })),
            cell("关键帧间隔", num(u.interval, (v) => this.set("up.interval", v), { min: 1, max: 120, placeholder: "默认" })));
        } else {
          grid.append(cell("颜色校正", select([["lab", "lab（默认）"], ["wavelet", "wavelet"], ["adain", "adain"], ["off", "关"]], u.cfix, (v) => this.set("up.cfix", v))),
            cell("分块", num(u.tile, (v) => this.set("up.tile", v || 0), { min: 0, max: 2048, step: 64, placeholder: "0 = 不分" })));
        }
        body.appendChild(grid);
        if (!catalog.upscalers[u.pixel]) body.appendChild(h("div", "warn", "模型目录里没找到它的模型或 VAE（diffusion_models / upscale_models + vae）。"));
      }
    }));
  }

  renderList(root, key, title, files, emptyText, make, defaults) {
    const list = this.form[key];
    root.appendChild(this.section(key, title, list.length ? list.map((x) => short(x.file)).join("、") : files.length ? "不用" : "没有文件", list.length > 0, (body) => {
      if (!files.length) {
        body.appendChild(h("div", "hint", emptyText));
        return;
      }
      const box = h("div", "list");
      list.forEach((item, index) => {
        const line = h("div", "item");
        line.appendChild(select(files.map((f) => [f.file, f.name]), item.file, (v) => { item.file = v; this.save(); }));
        for (const part of make(item)) line.appendChild(part);
        line.appendChild(btn("✕", () => { list.splice(index, 1); this.save(); }, "b ghost"));
        box.appendChild(line);
      });
      body.appendChild(box);
      const add = row(btn(`＋ 加一个 ${title}`, () => { list.push({ file: files[0].file, ...defaults }); this.save(); }));
      add.style.marginTop = "6px";
      body.appendChild(add);
    }));
  }

  renderRefmod(root) {
    this.renderList(root, "refmods", "RefMod", this.catalog.refmods, "models/refmods 里没有 RefMod 文件。",
      (item) => [num(item.strength, (v) => { item.strength = v === "" ? 1 : v; this.save(false); }, { min: 0, max: 1, step: 0.05, placeholder: "强度" }),
        num(item.copies, (v) => { item.copies = v || 1; this.save(false); }, { min: 1, max: 10, placeholder: "份数" })],
      { strength: 1, copies: 1 });
  }

  renderDial(root) {
    this.renderList(root, "dials", "Dial", this.catalog.dials, "models/dials 里没有 dial 文件。",
      (item) => [num(item.strength, (v) => { item.strength = v === "" ? 1 : v; this.save(false); }, { min: -5, max: 5, step: 0.1, placeholder: "强度" }),
        toggle("保持", !!item.hold, (on) => { item.hold = on; this.save(); })],
      { strength: 1, hold: false });
  }

  // ------------------------------------------------------------ prompt highlight, @ tags, 预览补齐
  highlighted(area, tall = false) {
    const wrap = h("div", `hlwrap${tall ? " tall" : ""}`);
    const back = h("div", "hl");
    wrap.append(back, area);
    const exists = (kind, n) => !this.media.host || this.media.cards.some((c) => TAG[c.kind] === kind && c.n === n);
    const paint = () => { back.innerHTML = markPrompt(area.value, exists); back.scrollTop = area.scrollTop; };
    area.addEventListener("scroll", () => { back.scrollTop = area.scrollTop; this.unpeek(); });
    area.addEventListener("input", paint);
    area.addEventListener("mousemove", (event) => {
      const hit = [...back.querySelectorAll("mark[data-tag]")].find((mark) => [...mark.getClientRects()].some((r) =>
        event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom));
      if (hit) this.peek(hit.dataset.tag, Number(hit.dataset.n), event);
      else this.unpeek();
    });
    area.addEventListener("mouseleave", () => this.unpeek());
    area._paint = paint;
    paint();
    return wrap;
  }

  paintPrompt() { this.textarea?._paint?.(); }

  // Floating preview of Media card <Picture n> / <Video n> / <Audio n> next to the mouse.
  peek(tag, n, event) {
    const kind = { Picture: "image", Video: "video", Audio: "audio" }[tag];
    const card = this.card(kind, n);
    const key = `${tag}${n}`;
    let pop = this.root.querySelector(".peek");
    if (!pop || pop.dataset.key !== key) {
      pop?.remove();
      pop = h("div", "peek");
      pop.dataset.key = key;
      if (!card) {
        pop.appendChild(h("span", "", `Media 里没有${KIND[kind]} ${n}`));
      } else if (card.linked || !card.filename) {
        pop.appendChild(h("span", "", `${KIND[kind]} ${n}：接线输入，运行时才有`));
      } else if (kind === "image") {
        const img = h("img");
        img.src = cardUrl(card);
        pop.append(img, h("span", "", `<${tag} ${n}>`));
      } else if (kind === "video") {
        const video = h("video");
        Object.assign(video, { muted: true, loop: true, autoplay: true, playsInline: true, src: cardUrl(card) });
        const range = parseClockRange(card.trim);
        if (range?.start) video.addEventListener("loadedmetadata", () => { video.currentTime = range.start; }, { once: true });
        pop.append(video, h("span", "", `<${tag} ${n}>${card.trim && !/^0+:0+(:0+)?-0+:0+(:0+)?$/.test(card.trim) ? ` · ${card.trim}` : ""}`));
      } else {
        pop.appendChild(h("span", "", `<${tag} ${n}> · ${card.filename}`));
      }
      this.root.appendChild(pop);
    }
    const r = this.root.getBoundingClientRect();
    const scale = r.width / (this.root.offsetWidth || r.width) || 1;
    const x = (event.clientX - r.left) / scale, y = (event.clientY - r.top) / scale;
    const w = pop.offsetWidth || 230, hgt = pop.offsetHeight || 230;
    pop.style.left = `${Math.max(4, Math.min(x + 14, this.root.offsetWidth - w - 4))}px`;
    pop.style.top = `${y - hgt - 12 >= 4 ? y - hgt - 12 : Math.min(y + 16, this.root.offsetHeight - hgt - 4)}px`;
  }

  unpeek() { this.root.querySelector(".peek")?.remove(); }

  peekOn(el, tag, n) {
    el.addEventListener("mousemove", (event) => this.peek(tag, n, event));
    el.addEventListener("mouseleave", () => this.unpeek());
    return el;
  }

  atItems(query) {
    const q = String(query || "").toLowerCase();
    return this.media.cards.filter((c) => !c.linked || true).map((c) => ({
      tag: `<${TAG[c.kind]} ${c.n}>`, label: `${KIND[c.kind]} ${c.n}`, card: c,
    })).filter((x) => !q || x.tag.toLowerCase().includes(q) || x.label.includes(q) || String(x.card.n) === q
      || ({ p: "image", i: "image", 图: "image", v: "video", 视: "video", a: "audio", 音: "audio" })[q[0]] === x.card.kind && (q.length === 1 || q.slice(1) === String(x.card.n)));
  }

  atUpdate() {
    const area = this.textarea;
    if (!area || !this.ref || area.readOnly) return this.atClose();
    const pos = area.selectionStart ?? 0;
    if (pos !== area.selectionEnd) return this.atClose();
    const m = /@([^\s@<>]{0,16})$/.exec(area.value.slice(0, pos));
    if (!m) return this.atClose();
    const items = this.atItems(m[1]);
    if (!items.length) return this.atClose();
    const keep = this.at && this.at.start === pos - m[0].length ? Math.min(this.at.i, items.length - 1) : 0;
    this.at = { start: pos - m[0].length, end: pos, items, i: keep };
    this.atPaint();
  }

  atPaint() {
    const at = this.at;
    const area = this.textarea;
    let pop = this.root.querySelector(".atpop");
    if (!pop) {
      pop = h("div", "atpop");
      pop.addEventListener("pointerdown", (event) => event.preventDefault());
      this.root.appendChild(pop);
    }
    pop.replaceChildren();
    at.items.forEach((item, i) => {
      const b = h("button", i === at.i ? "on" : "");
      b.type = "button";
      if (item.card.kind === "image" && item.card.filename) {
        const img = h("img");
        img.src = cardUrl(item.card);
        b.appendChild(img);
      } else {
        b.appendChild(h("span", "ph", item.card.kind === "video" ? "视频" : "音频"));
      }
      b.append(h("b", "", item.tag), h("small", "", item.card.linked ? `${item.label} · 接线` : item.label));
      b.addEventListener("click", (event) => { event.stopPropagation(); this.atPick(i); });
      pop.appendChild(b);
    });
    const xy = caretXY(area, at.start);
    const a = area.getBoundingClientRect();
    const r = this.root.getBoundingClientRect();
    const scale = r.width / (this.root.offsetWidth || r.width) || 1;
    const left = (a.left - r.left) / scale + xy.x;
    const top = (a.top - r.top) / scale + xy.y;
    pop.style.left = `${Math.max(4, Math.min(left, this.root.offsetWidth - 310))}px`;
    const below = top + xy.line + 4;
    pop.style.top = `${below + pop.offsetHeight > this.root.offsetHeight - 4 ? Math.max(4, top - pop.offsetHeight - 4) : below}px`;
    pop.querySelector("button.on")?.scrollIntoView({ block: "nearest" });
  }

  atKey(event) {
    if (!this.at) return;
    const at = this.at;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      at.i = (at.i + (event.key === "ArrowDown" ? 1 : at.items.length - 1)) % at.items.length;
      this.atPaint();
    } else if (event.key === "Enter" || event.key === "Tab") {
      this.atPick(at.i);
    } else if (event.key === "Escape") {
      this.atClose();
    } else {
      return;
    }
    event.preventDefault();
  }

  atPick(i) {
    const at = this.at;
    const item = at?.items[i];
    const area = this.textarea;
    if (!item || !area) return this.atClose();
    area.setRangeText(item.tag, at.start, at.end, "end");
    this.atClose();
    area.focus();
    area.dispatchEvent(new Event("input"));
  }

  atClose() {
    this.at = null;
    this.root.querySelector(".atpop")?.remove();
  }

  // What the node is doing now (pushed by the node, also for md blocks the queue hook queued).
  onRunState(info) {
    const state = info?.state;
    if (state === "fail" || state === "prepare") this.dropLive();
    if (state === "fail") {
      this.runState = this.runState ? { ...this.runState, state } : null;
      if (this.waitWhite) { this.waitWhite = false; this.paintWhite(); }
    } else this.runState = { ...info, since: state === "prepare" || !this.runState ? Date.now() : this.runState.since };
    if (state === "prepare" && (this.liveWhite || this.current?.white)) {
      // the next run starts: the last 白模 goes; this run's shows once it is made
      this.liveWhite = null;
      this.waitWhite = true;
      this.paintWhite();
    }
    this.paintRun();
  }

  // tela's newest sampling step (a short silent clip), pushed while it renders; the result replaces it.
  onPreview(info) {
    if (!info?.file?.filename && !info?.wait) return;
    const first = !this.live;
    this.live = info;
    if (first) this.paintRun();                     // the 显示采样预览 switch shows from now on
    if (!this.showLive()) return;                   // switched off: the usual two videos stay as they are
    if (info.file && this.liveVideo?.isConnected && this.liveCap?.isConnected) this.swapLive();
    else this.updateStage();
  }

  dropLive() {
    if (!this.live) return;
    this.live = null;
    this.liveVideo?.pause();
    this.paintRun();
    this.updateStage();
  }

  showLive() {
    return this.node.properties?.[LIVE_PROP] !== false;
  }

  liveSwitch() {
    const on = this.showLive();
    const b = pill("显示采样预览", on, () => {
      (this.node.properties ||= {})[LIVE_PROP] = !on;
      if (on) this.liveVideo?.pause();
      this.paintRun();
      this.updateStage();
    }, "livesw");
    b.prepend(icon("eye"));
    b.title = on ? "关掉：中间换回原视频和结果并排" : "打开：中间放 tela 每一步的采样预览";
    return b;
  }

  liveText() {
    const live = this.live;
    return `采样预览 · 第 ${live.step}${live.steps ? `/${live.steps}` : ""} 步${live.kind === "linear" ? " · 粗略" : ""}`;
  }

  swapLive() {
    const video = this.liveVideo;
    video.src = fileUrl(this.live.file);
    video.play().catch(() => {});
    this.liveCap.textContent = this.liveText();
  }

  paintLive(top, area) {
    if (!this.liveVideo) {
      const video = h("video", "live");
      video.playsInline = true;
      video.muted = true;
      video.loop = true;
      video.autoplay = true;
      this.liveVideo = video;
    }
    top.appendChild(h("span", "meta grow", "正在生成"));
    const waiting = !this.live.file;
    const live = waiting ? this.pane(h("div", "hello live-wait", "等第 1 步采样…"), "", "res live") : this.pane(this.liveVideo, "", "res live");
    this.liveCap = h("span", "cap", "");
    live.prepend(this.liveCap);
    area.appendChild(live);
    if (waiting) this.liveCap.textContent = "采样预览";
    else this.swapLive();
  }

  // The run's 白模, pushed as soon as it is made: it plays under 面部处理 while tela renders.
  onWhite(record) {
    this.liveWhite = record;
    this.waitWhite = false;
    this.paintWhite();
  }

  paintRun() {
    const el = this.runEl;
    if (!el) return;
    const run = this.runState;
    el.style.display = run ? "" : "none";
    el.classList.toggle("fail", run?.state === "fail");
    if (!run) return;
    const n = this.mdRun?.n;
    const all = this.mdRun?.all;
    const block = all?.length > 1 ? `整片 分镜 ${all[0]}–${all.at(-1)} · `
      : n && this._plan?.data?.blocks?.length ? `分镜 ${n}/${this._plan.data.blocks.length} · ` : "";
    const box = progBox(run, block, run.state === "fail" ? "没跑成，看 ComfyUI 的报错" : "");
    if (this.live && run.state !== "fail") box.querySelector(".pt")?.appendChild(this.liveSwitch());
    el.replaceChildren(box);
  }

  showText(title, text, note = "") {
    this.root.querySelector(".modal")?.remove();
    const modal = h("div", "modal");
    const card = h("div");
    const head = h("div", "mh");
    head.append(h("b", "", title), h("span", "grow"));
    const copy = btn("复制", async () => {
      try { await navigator.clipboard.writeText(text); copy.textContent = "已复制"; } catch { copy.textContent = "复制不了：手动选中"; }
    }, "b");
    head.append(copy, btn("关闭", () => modal.remove(), "b ghost"));
    card.appendChild(head);
    if (note) card.appendChild(h("div", "hint", note));
    card.appendChild(h("pre", "", text));
    modal.appendChild(card);
    modal.addEventListener("pointerdown", (event) => { if (event.target === modal) modal.remove(); });
    this.root.appendChild(modal);
  }

  async previewFill() {
    const form = this.form;
    if (!String(form.prompt || "").trim()) { alert("先写一句提示词"); return; }
    const cards = { image: [], video: [], audio: [] };
    for (const c of this.media.cards) cards[c.kind]?.push(c.n);
    try {
      const response = await api.fetchApi("/feihou_easy_h3/tela/studio/fill_preview", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ form, cards, remake: this.remake }),
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "读不出来");
      this.showText(data.filled ? "补齐后发给 tela 的提示词" : "发给 tela 的提示词", data.prompt || "（空）", data.note || "");
    } catch (error) {
      alert(`预览补齐失败：${error?.message || error}`);
    }
  }

  // ------------------------------------------------------------ 长视频分窗口 check
  // Frames this run makes: 秒数, or 视频 1's window when 跟随视频 1 is on (its length read once).
  plannedFrames() {
    const form = this.form;
    if (!(this.ref && form.follow && this.has("video", 1))) return framesFor(this.catalog, Number(form.seconds) || 5);
    const card = this.card("video", 1);
    if (card.linked) return null;
    const range = parseClockRange(card.trim) || { start: 0, end: 0 };
    if (range.end > range.start) return framesFor(this.catalog, range.end - range.start);
    const url = cardUrl(card);
    const known = (this.durations ||= new Map()).get(url);
    if (known === undefined) {
      this.durations.set(url, null);
      const probe = document.createElement("video");
      probe.preload = "metadata";
      probe.muted = true;
      probe.addEventListener("loadedmetadata", () => { this.durations.set(url, probe.duration || 0); probe.src = ""; this.render(); }, { once: true });
      probe.src = url;
      return null;
    }
    return known ? framesFor(this.catalog, known - (range.start || 0)) : null;
  }

  winCheck() {
    if (this.shot.linked || !this.catalog || this.mdText) return null;
    const form = this.form;
    const frames = this.plannedFrames();
    if (!frames) return null;
    const w = form.window || {};
    if (!w.on) return null;
    const wf = Number(w.frames) || 141, wo = w.overlap === "" || w.overlap == null ? 39 : Number(w.overlap) || 0;
    if (frames <= wf) return null;
    if (this.ref && this.has("video", 1)) return null;          // the reference video carries the timing
    const wins = winList(frames, wf, wo);
    const prompt = String(form.prompt || "");
    const segs = prompt.includes("||") ? prompt.split("||").length : 1;
    if (segs === wins.length) return null;
    return { kind: "split", frames, wf, wo, wins, segs, shots: segs === 1 && hasShots(prompt) ? [...prompt.matchAll(SHOT_RE)].length : 0 };
  }

  renderWinWarn() {
    const c = this.winCheck();
    if (!c) return null;
    const box = h("div", "winwarn");
    if (c.kind === "vram") {
      box.appendChild(h("div", "", `这段约 ${(c.frames / FPS).toFixed(1)} 秒（${c.frames} 帧），超过这张显卡一次能生成的长度（约 ${Math.floor(singleMaxF() / FPS)} 秒）。建议打开「长视频分窗口」，分段连续生成。`));
      box.appendChild(h("div", "acts")).append(btn("打开分窗口", () => this.set("window.on", true), "b on"));
      return box;
    }
    box.appendChild(h("div", "", `这条会分成 ${c.wins.length} 个窗口，提示词${c.segs > 1 ? `写了 ${c.segs} 段，和窗口数对不上` : "没有用 || 分段"}。tela 每个窗口只读一段：没分段时每个窗口都拿到整段，会从头再演一遍，看起来像在循环。用 || 分成和窗口一样多的段，第 2 段起只写这个窗口新出现的镜头。`));
    const wins = h("div", "wins");
    for (const [i, x] of winPlan(c.frames, c.wf, c.wo).entries()) {
      const tag = h("i", "", `窗口 ${i + 1}`);
      tag.appendChild(h("em", "", `${x.a.toFixed(1)}–${x.b.toFixed(1)} 秒`));
      wins.appendChild(tag);
    }
    box.appendChild(wins);
    const acts = h("div", "acts");
    if (c.shots) {
      acts.appendChild(btn(`按 Shot 分割（${c.shots} 个镜头）`, () => {
        const split = splitByShots(String(this.form.prompt || ""), c.frames, c.wf, c.wo);
        if (!split) { alert("拆不开：检查 [Shot n] 的写法"); return; }
        this.form.prompt = split;
        this.save();
      }, "b on"));
    }
    acts.appendChild(btn("复制改写模板", async () => {
      const text = winTemplate(c.frames, c.wf, c.wo);
      try { await navigator.clipboard.writeText(text); alert("改写模板已复制：粘贴到 AI 聊天窗口，提示词贴在最后一起发，改好的结果贴回提示词框。"); }
      catch { this.showText("分窗改写模板", text); }
    }, "b"));
    acts.lastChild.title = "带上这条视频的窗口时间，让 ChatGPT / Claude / DeepSeek 这类 AI 帮你按窗口改写";
    box.appendChild(acts);
    return box;
  }

  // ------------------------------------------------------------ 分镜 md on the panel
  renderMdBar() {
    const md = this.form.md;
    const plan = this.mdPlan();
    const bar = h("div", "mdbar");
    bar.append(h("b", "", "分镜 md"), h("span", "", md.name || "（粘贴的 md）"), h("span", "meta", plan ? `${plan.blocks.length} 块` : "读取中…"), h("span", "grow"));
    bar.append(btn("刷新", () => this.refreshMd()), btn("换一个", () => this.pickMd()),
      btn("退出", () => { if (confirm("退出这份分镜 md？提示词恢复成自己写的。")) { this.form.md = { ...this.form.md, text: "", path: "", name: "", numbers: "1", edits: {} }; this.save(); } }));
    bar.title = md.path ? `md：${md.path}\n改了 md 文件后点「刷新」重读` : "这份 md 没有记住路径：改了文件后点「换一个」重新选";
    return bar;
  }

  // The blocks of the loaded md (from the backend parser, cached per text); null while reading.
  mdPlan() {
    const text = String(this.form.md?.text || "");
    if (this._plan?.text === text) return this._plan.data;
    this._plan = { text, data: null };
    api.fetchApi("/feihou_easy_h3/tela/studio/md_plan", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
    }).then((r) => r.json()).then((data) => {
      if (this._plan?.text !== text) return;
      this._plan.data = data.ok ? data : { fp: "", blocks: [], errors: [data.error || "读不出来"], skipped: [] };
      this.render();
    }).catch((error) => {
      if (this._plan?.text === text) { this._plan.data = { fp: "", blocks: [], errors: [String(error?.message || error)], skipped: [] }; this.render(); }
    });
    return null;
  }

  get mdWhole() { return (this.form.md?.render || "whole") === "whole"; }

  mdPicks(plan) {
    const md = this.form.md;
    const total = plan.blocks.length;
    if (md.start === MD_MANUAL) return parsePicks(md.numbers, total);
    const k = Math.max(1, Math.min(total, parseInt(String(md.numbers || "1"), 10) || 1));
    return Array.from({ length: total - k + 1 }, (_, i) => k + i);
  }

  mdSpanSeconds(plan, lo, hi) {
    const a = plan.blocks.find((b) => b.n === lo), b = plan.blocks.find((x) => x.n === hi);
    return a && b ? Math.max(0, Number(b.end) - Number(a.start)) : 0;
  }

  // Checked blocks → 顺序生成 from k (when they run to the end) or 手动设置 with the list.
  setPicks(plan, list) {
    const md = this.form.md;
    const total = plan.blocks.length;
    const picks = [...new Set(list)].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
    if (!picks.length) { alert("至少勾一块"); this.render(); return; }
    const k = picks[0];
    if (picks.length === total - k + 1) {
      md.start = MD_SEQUENCE;
      md.numbers = `${k}!`;          // "!": start there afresh
    } else {
      md.start = MD_MANUAL;
      md.numbers = packPicks(picks);
    }
    this.save();
  }

  mdState(plan, n) {
    const md = this.form.md;
    if (this.mdRun?.fp === plan.fp && (this.mdRun.n === n || this.mdRun.all?.includes(n))) return ["run", "生成中"];
    if (this.mdFail?.has(`${plan.fp}:${n}`)) return ["fail", "没跑成"];
    if (md.done?.fp === plan.fp && (md.done.list || []).includes(n)) return ["done", "已完成"];
    return null;
  }

  renderMdList() {
    const form = this.form;
    const md = form.md;
    const box = h("div", "mdlist");
    const plan = this.mdPlan();
    if (!plan) { box.appendChild(h("div", "hint", "读取分镜…")); return box; }
    const picks = this.mdPicks(plan);
    const head = h("div", "mh");
    const total = plan.blocks.length;
    const whole = this.mdWhole;
    const lo = picks[0] || 1, hi = picks.length ? Math.max(...picks) : 1;
    const gaps = whole && picks.length && hi - lo + 1 > picks.length;
    const way = segs([["whole", "整片一次生成"], ["blocks", "逐块生成"]], whole ? "whole" : "blocks", (v) => this.set("md.render", v));
    way.title = "整片一次生成：从勾选的第一块到最后一块，整段交给 tela 分窗口一次跑完；每个窗口用它所在那块的提示词，"
      + "块与块之间不接尾帧、不用拼接，不会一块块劣化。\n逐块生成：一次运行跑一块，自动排下一块，最后拼成整片（块之间是硬切）。";
    head.append(way, h("span", "", whole
      ? `第 ${lo}–${hi} 块一次跑完（${mmss0((this.mdSpanSeconds(plan, lo, hi)))}），tela 分窗口接续${gaps ? "；中间没勾的块也算在内" : ""}`
      : md.start === MD_MANUAL ? `只跑勾选的 ${picks.length} 块（${packPicks(picks)}），一次运行跑一块，自动排下一块`
        : `从第 ${lo} 块往后跑 ${picks.length} 块，一次运行跑一块，中断后再运行接着跑`), h("span", "grow"));
    head.append(btn("全选", () => this.setPicks(plan, plan.blocks.map((b) => b.n)), "b ghost"),
      btn("反选", () => this.setPicks(plan, plan.blocks.map((b) => b.n).filter((n) => !picks.includes(n))), "b ghost"));
    if (!whole) {
      head.append(toggle("跑完合并", md.merge !== false, (on) => this.set("md.merge", on)));
      head.lastChild.title = "勾选的块全部跑完后，按顺序接成一个整片（存进 output，文件名带 _film）";
    }
    const sect = h("div", "sect", "分镜块");
    const doneCount = md.done?.fp === plan.fp ? (md.done.list || []).length : 0;
    sect.appendChild(h("small", "", `${total} 块 · 勾选 ${picks.length}${doneCount ? ` · 已完成 ${doneCount}` : ""}`));
    const more = btn(this.mdBig ? "收起" : "展开", () => { this.mdBig = !this.mdBig; this.mdScroll = 0; this.render(); }, "b ghost more");
    more.title = "块多的时候在这几行里滚动；展开多显示两行";
    sect.appendChild(more);
    box.append(sect, head);
    const chips = h("div", `mdchips${this.mdBig ? " big" : ""}`);
    chips.addEventListener("scroll", () => { this.mdScroll = chips.scrollTop; });
    const cur = plan.blocks.some((b) => b.n === this.mdCur) ? this.mdCur : (picks[0] || plan.blocks[0]?.n);
    this.mdCur = cur;
    for (const b of plan.blocks) {
      const on = picks.includes(b.n);
      const chip = h("div", `mdc${b.n === cur ? " on" : ""}${on ? "" : " off"}${b.bad ? " bad" : ""}`);
      const check = h("input");
      check.type = "checkbox";
      check.checked = on;
      check.title = "要不要跑这一块";
      check.addEventListener("click", (event) => event.stopPropagation());
      check.addEventListener("change", () => this.setPicks(plan, check.checked ? [...picks, b.n] : picks.filter((n) => n !== b.n)));
      const r1 = h("div", "r1");
      r1.append(check, h("b", "", String(b.n)));
      const state = this.mdState(plan, b.n);
      if (state) r1.appendChild(h("em", `st ${state[0]}`, state[1]));
      if (String(md.edits?.[b.n] ?? "").trim()) r1.appendChild(h("span", "ed", "已改"));
      const tm = h("span", "tm", `${mmss0(b.start)}–${mmss0(b.end)}`);
      tm.title = `${mmss1(b.start)}–${mmss1(b.end)} · ${b.seconds.toFixed(1)} 秒`;
      r1.appendChild(tm);
      // The cards this block sends; hover for a preview.
      const r2 = h("div", "r2");
      const refs = h("span", "refs");
      const pictures = b.refs?.pictures ?? this.cards("image").map((c) => c.n);
      const ref = (label, tag, n) => {
        const item = h("span", `ref${this.card(tag === "Picture" ? "image" : "video", n) ? "" : " miss"}`, label);
        refs.appendChild(this.peekOn(item, tag, n));
      };
      if (b.refs?.first) ref(`首帧 图${b.refs.first}`, "Picture", b.refs.first);
      for (const n of pictures) ref(`图${n}`, "Picture", n);
      if (this.mdUsesVideo(b)) ref("视频1", "Video", 1);
      if (refs.childNodes.length) r2.appendChild(refs);
      const rest = b.tags.filter((x) => !/^(图片 |首帧=|不送图片)/.test(x));
      r2.appendChild(h("span", "tg", b.bad || rest.join(" · ")));
      chip.append(r1, r2);
      chip.title = `分镜 ${b.n}${b.tags.length ? `：${b.tags.join("、")}` : ""}\n点一下在下面看和改它的提示词`;
      chip.addEventListener("click", (event) => { event.stopPropagation(); this.mdCur = b.n; this.render(); });
      chips.appendChild(chip);
    }
    box.appendChild(chips);
    // Exactly two rows (four when 展开), the chosen block in view; laid out once the panel is on screen.
    const fit = (tries = 0) => {
      const first = chips.querySelector(".mdc");
      if (!chips.isConnected || !first || !first.offsetHeight) { if (tries < 20) requestAnimationFrame(() => fit(tries + 1)); return; }
      chips.style.maxHeight = `${(this.mdBig ? 4 : 2) * (first.offsetHeight + 4) - 4}px`;
      chips.scrollTop = this.mdScroll || 0;
      const on = chips.querySelector(".mdc.on");
      if (on && (on.offsetTop < chips.scrollTop || on.offsetTop + on.offsetHeight > chips.scrollTop + chips.clientHeight)) {
        chips.scrollTop = Math.max(0, on.offsetTop - 4);
      }
      // 展开 only when the blocks do not fit the two rows.
      const more = box.querySelector(".sect .more");
      if (more) more.style.display = chips.scrollHeight > chips.clientHeight + 2 || this.mdBig ? "" : "none";
    };
    requestAnimationFrame(() => fit());
    const note = this.mdVideoNote(plan, picks);
    if (note) box.appendChild(note);
    for (const error of plan.errors) box.appendChild(h("div", "hint warn", error));
    if (plan.skipped.length) box.appendChild(h("div", "hint", `这些字段 Studio 不处理，已忽略：${plan.skipped.join("；")}`));
    const block = plan.blocks.find((b) => b.n === cur);
    if (!block) return box;
    const edits = (md.edits ||= {});
    const edited = String(edits[cur] ?? "").trim() !== "";
    const psect = h("div", "sect", `分镜 ${cur} 的提示词`);
    psect.appendChild(h("small", "", `${mmss1(block.start)}–${mmss1(block.end)}`));
    box.appendChild(psect);
    const label = h("div", "mh");
    label.append(h("span", "", edited ? "已改：只在 Studio 里生效，md 文件不变" : "可以直接改，只在 Studio 里生效；鼠标放到标签上看素材"), h("span", "grow"));
    if (edited) label.appendChild(btn("还原成 md 的", () => { delete edits[cur]; this.save(); }, "b ghost"));
    box.appendChild(label);
    const area = h("textarea", "main");
    area.value = edited ? edits[cur] : block.prompt;
    area.placeholder = block.bad ? "这一块没有提示词" : "";
    area.spellcheck = false;
    this.textarea = area;
    const wrap = this.highlighted(area, true);
    area.addEventListener("input", () => {
      if (area.value.trim() === block.prompt.trim()) delete edits[cur];
      else edits[cur] = area.value;
      this.save(false);
      this.atUpdate();
    });
    area.addEventListener("keydown", (event) => this.atKey(event));
    area.addEventListener("blur", () => setTimeout(() => { if (!this.root.querySelector(".atpop:hover")) this.atClose(); this.render(); }, 150));
    box.appendChild(wrap);
    return box;
  }

  // Which blocks take 视频 1 when the md does not say (the backend's follow_video, same rule as H3-tela Studio).
  mdNeedsVideo(b) {
    const edit = String(this.form.md.edits?.[b.n] ?? "");
    if (b.refs?.video && /[<＜]\s*Video\s*1\s*[>＞]/i.test(edit)) return true;
    return !!b.refs?.needs_video;
  }

  mdUsesVideo(b) {
    if (!b.refs?.video) return false;
    return this.mdNeedsVideo(b) || (this.has("video", 1) && !this.form.md.no_video);
  }

  mdVideoNote(plan, picks) {
    const md = this.form.md;
    const run = plan.blocks.filter((b) => picks.includes(b.n));
    const card = this.card("video", 1);
    if (!card) {
      const need = this.ref ? run.filter((b) => b.refs?.video && this.mdNeedsVideo(b)) : [];
      return need.length ? h("div", "hint warn", `分镜 ${packPicks(need.map((b) => b.n))} 要用参考视频，还没放：把视频放到 Media 的视频 1`) : null;
    }
    const free = run.filter((b) => b.refs?.video && !this.mdNeedsVideo(b));
    if (!free.length || (this.mdWhole && free.length < run.filter((b) => b.refs?.video).length)) return null;
    const name = card.filename || "视频 1";
    const note = h("div", "mh");
    note.append(h("span", "", md.no_video ? `不用参考视频：${free.length} 块按纯参考图生成` : `会用参考视频 ${name}：${free.length} 块没写 @video none`),
      btn(md.no_video ? "改回用参考视频" : "不用参考视频", () => this.set("md.no_video", !md.no_video)));
    return note;
  }

  // Block status from the run: a block starts (executing), finishes (addResult / progress) or fails.
  onMdStart() {
    const plan = this._plan?.data;
    if (!plan?.blocks?.length || !this.mdText) return;
    const md = this.form.md;
    const picks = this.mdPicks(plan);
    const done = md.done?.fp === plan.fp ? md.done.list || [] : [];
    if (this.mdWhole) {
      const all = picks.length ? Array.from({ length: Math.max(...picks) - picks[0] + 1 }, (_, i) => picks[0] + i) : [];
      this.mdRun = { fp: plan.fp, n: picks[0], all };
      for (const x of all) this.mdFail?.delete(`${plan.fp}:${x}`);
      this.render();
      return;
    }
    const n = this.mdRun?.fp === plan.fp && this.mdRun.n ? this.mdRun.n
      : md.start === MD_MANUAL ? (picks.find((x) => !done.includes(x)) ?? picks[0]) : picks[0];
    this.mdRun = { fp: plan.fp, n };
    this.mdFail?.delete(`${plan.fp}:${n}`);
    this.render();
  }

  onMdFail() {
    this.dropLive();
    if (!this.mdRun) return;
    for (const x of this.mdRun.all || [this.mdRun.n]) (this.mdFail ||= new Set()).add(`${this.mdRun.fp}:${x}`);
    this.mdRun = null;
    this.render();
  }

  setMd(text, name, path = "") {
    const md = this.form.md || (this.form.md = {});
    const same = md.text === text;
    if (!same && (path || "") !== (md.path || "")) md.no_video = false;
    Object.assign(md, { text, name: name || md.name || "", path: path || "" });
    if (!same) { md.start = MD_SEQUENCE; md.numbers = "1"; md.edits = {}; md.done = null; this.mdRun = null; this.mdCur = 0; }
    this.save();
    const count = mdBlocks(text).length;
    void loadGpu();
    console.info(`[Easy H3] Studio 载入分镜 md：${path || name}（${count} 块）`);
    if (!count) alert("这份 md 里没有找到 ===== FEIHOU_SHOT nn ===== 分块，检查一下格式。");
  }

  async pickMd() {
    try {
      const data = await mdApi("pick", { initial: this.form.md?.path || "" });
      if (data.cancelled) return;
      this.setMd(data.text, data.name || String(data.path || "").split(/[\\/]/).pop(), data.path);
      return;
    } catch (error) {
      if (!error.remote) { alert(`选择 md 失败：${error.message}`); return; }
    }
    // Not on the ComfyUI machine: the browser's own picker (no path, so 刷新 needs a new pick).
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".md,.markdown,.txt";
    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (file) this.setMd(await file.text(), file.name, "");
    });
    input.click();
  }

  async refreshMd() {
    const md = this.form.md;
    if (!md.path) { this.pickMd(); return; }
    try {
      const data = await mdApi("read", { path: md.path });
      this.setMd(data.text, md.name, data.path || md.path);
    } catch (error) {
      alert(`重读 md 失败：${error.message}`);
    }
  }

  async dropMd(file) {
    const text = await file.text();
    let path = "";
    try { path = (await mdApi("locate", { name: file.name, size: file.size, mtime: file.lastModified, hint: this.form.md?.path || "" })).path || ""; } catch { path = ""; }
    this.setMd(text, file.name, path);
  }

  onShotProgress(info) {
    const md = this.form.md;
    if (!md?.text) return;
    const fp = this._plan?.data?.fp || "";
    this.mdRun = info.shot_done || !info.shot_next ? null : { fp, n: Number(info.shot_next) };
    if (md.start !== MD_MANUAL) md.numbers = info.shot_done ? "1" : String(info.shot_next || md.numbers);
    this.save();
  }

  // ------------------------------------------------------------ 模板
  templateMenu(anchor) {
    const form = this.form;
    const apply = (name, text) => {
      if (form.prompt.trim() && !confirm(`用「${name}」替换现在的提示词？`)) return;
      form.prompt = text;
      this.save();
    };
    const items = this.mode.templates.map(([name, text]) => [name, () => apply(name, text)]);
    const mine = userTemplates();
    for (const [i, t] of mine.entries()) items.push([`★ ${t.name}`, () => apply(t.name, t.text)]);
    items.push(["＋ 把当前提示词存成模板", () => {
      const text = String(form.prompt || "").trim();
      if (!text) { alert("提示词是空的"); return; }
      const name = prompt("给这个模板起个名字", text.slice(0, 12));
      if (name?.trim()) localStorage.setItem(TPL_KEY, JSON.stringify([...userTemplates(), { name: name.trim(), text }]));
    }]);
    if (mine.length) items.push(["－ 删除一个自己的模板…", () => {
      const name = prompt(`要删除的模板名：\n${mine.map((t) => t.name).join("\n")}`);
      if (name) localStorage.setItem(TPL_KEY, JSON.stringify(mine.filter((t) => t.name !== name.trim())));
    }]);
    this.menu(anchor, items);
  }

  // ------------------------------------------------------------ 人物 / 环境 card of a picture
  openLook(anchor, card) {
    this.root.querySelector(".look")?.remove();
    const form = this.form;
    const looks = (form.looks ||= {});
    const key = String(card.n);
    const look = (looks[key] ||= {});
    const tag = `<Picture ${card.n}>`;
    let page = !lookHas(look, LOOK_PERSON) && lookHas(look, LOOK_ENV) ? "env" : "person";
    const pop = h("div", "look");
    const keep = () => {
      if (!lookFilled(look) && look.scene !== false) delete looks[key];
      else looks[key] = look;
      this.save(false);
    };
    const draw = () => {
      pop.replaceChildren();
      const env = page === "env";
      const head = h("div", "lh");
      if (card.filename) {
        const img = h("img");
        const query = new URLSearchParams({ filename: card.filename, subfolder: card.subfolder || "", type: card.storage || "input" });
        img.src = api.apiURL(`/view?${query}`);
        head.appendChild(img);
      }
      const text = h("div");
      text.append(h("b", "", `${tag.slice(1, -1)} 的${env ? "环境" : "外貌"}`),
        h("span", "", env ? "填了会带进自动补齐的提示词，把背景换成这里描述的样子；不填就保留原片的背景。"
          : "填了会带进自动补齐的提示词，告诉模型换成什么样的人。想到什么填什么，不用全填。"));
      head.appendChild(text);
      const tabs = h("div", "ltabs");
      for (const [id, name, fields] of [["person", "人物", LOOK_PERSON], ["env", "环境", LOOK_ENV]]) {
        const b = h("button", `${page === id ? "on" : ""}${lookHas(look, fields) ? " has" : ""}`, name);
        b.type = "button";
        b.addEventListener("click", () => { page = id; draw(); });
        tabs.appendChild(b);
      }
      pop.append(head, tabs);
      if (env) {
        const scene = h("div", "lscene");
        const words = h("div");
        words.append(h("b", "", "背景用这张图"), h("span", "", card.n > 1 ? "打开后这张图当场景图：地点、布局和物件按它来，不再当作人物的另一个角度。"
          : "第一张固定是人物图；这里填的环境会用文字描述新的背景。"));
        const sw = toggle("", !!look.scene && card.n > 1, (on) => { look.scene = on; keep(); draw(); });
        if (card.n <= 1) sw.disabled = true;
        scene.append(words, sw);
        pop.appendChild(scene);
      }
      for (const [k, name, placeholder] of env ? LOOK_ENV : LOOK_PERSON) {
        const row = h("label");
        const input = h("input");
        input.type = "text";
        input.maxLength = 80;
        input.placeholder = placeholder;
        input.value = look[k] || "";
        input.addEventListener("input", () => {
          look[k] = input.value;
          if (card.n > 1 && env && look.scene === undefined && !lookHas(look, LOOK_PERSON)) look.scene = true;
          keep();
          paint();
        });
        row.append(h("span", "", name), input);
        const opts = h("div", "lopts");
        for (const v of LOOK_OPTIONS[k] || []) {
          const b = h("button", "", v);
          b.type = "button";
          b.dataset.k = k;
          b.dataset.v = v;
          b.addEventListener("click", () => {
            if (LOOK_MULTI[k]) {
              const parts = lookParts(look[k]);
              parts.includes(v) ? parts.splice(parts.indexOf(v), 1) : parts.push(v);
              look[k] = parts.join("、");
            } else {
              look[k] = String(look[k] || "").trim() === v ? "" : v;
            }
            input.value = look[k];
            keep();
            paint();
          });
          opts.appendChild(b);
        }
        pop.append(row, opts);
      }
      const foot = h("div", "lfoot");
      const ins = h("button", "", `插入 ${tag}`);
      ins.addEventListener("click", () => { pop.remove(); this.insert(tag); });
      const clear = h("button", "", "清空这一页");
      clear.addEventListener("click", () => {
        for (const [k] of env ? LOOK_ENV : LOOK_PERSON) delete look[k];
        if (env) delete look.scene;
        keep();
        draw();
      });
      const ok = h("button", "primary", "完成");
      ok.addEventListener("click", () => { pop.remove(); this.render(); });
      for (const b of [ins, clear, ok]) b.type = "button";
      foot.append(ins, h("span", "grow"), clear, ok);
      pop.appendChild(foot);
      paint();
    };
    const paint = () => {
      for (const b of pop.querySelectorAll(".lopts button")) {
        const k = b.dataset.k;
        b.classList.toggle("on", LOOK_MULTI[k] ? lookParts(look[k]).includes(b.dataset.v) : String(look[k] || "").trim() === b.dataset.v);
      }
    };
    draw();
    const a = anchor.getBoundingClientRect();
    const r = this.root.getBoundingClientRect();
    const scale = r.width / (this.root.offsetWidth || r.width) || 1;
    pop.style.left = `${Math.max(4, Math.min((a.left - r.left) / scale, this.root.offsetWidth - 370))}px`;
    pop.style.top = `${Math.max(4, (a.top - r.top) / scale - 480)}px`;
    this.root.appendChild(pop);
    const close = (event) => {
      if (!pop.isConnected) { document.removeEventListener("pointerdown", close, true); return; }
      if (!pop.contains(event.target) && event.target !== anchor) {
        pop.remove();
        document.removeEventListener("pointerdown", close, true);
        this.render();
      }
    };
    setTimeout(() => document.addEventListener("pointerdown", close, true), 0);
    pop.querySelector("input")?.focus();
  }

  menu(anchor, items) {
    this.root.querySelector(".menu")?.remove();
    const menu = h("div", "menu");
    for (const [text, action] of items) menu.appendChild(btn(text, () => { menu.remove(); action(); }, ""));
    const a = anchor.getBoundingClientRect();
    const r = this.root.getBoundingClientRect();
    const scale = r.width / (this.root.offsetWidth || r.width) || 1;
    menu.style.left = `${(a.left - r.left) / scale}px`;
    menu.style.top = `${(a.bottom - r.top) / scale + 3}px`;
    this.root.appendChild(menu);
    const close = (event) => {
      if (!menu.contains(event.target)) {
        menu.remove();
        document.removeEventListener("pointerdown", close, true);
      }
    };
    setTimeout(() => document.addEventListener("pointerdown", close, true), 0);
  }
}

// ---------------------------------------------------------------- 长视频分窗口: windows, [Shot n] split, VRAM

// Roughly how many frames one pass fits, by the GPU's memory (tela: Spark on ≈ 651 frames on 32 GB).
let GPU_GB = null;
async function loadGpu() {
  if (GPU_GB !== null) return;
  GPU_GB = 0;
  try {
    const data = await (await api.fetchApi("/system_stats")).json();
    const dev = (data?.devices || []).find((d) => Number(d?.vram_total) > 0);
    GPU_GB = dev ? Number(dev.vram_total) / 1024 ** 3 : 0;
  } catch { GPU_GB = 0; }
}
function singleMaxF() {
  const v = GPU_GB || 0;
  if (!v) return 362;
  return v >= 30 ? 651 : v >= 22 ? 481 : v >= 14 ? 362 : v >= 10 ? 243 : 141;
}
// tela's windows: step rounded to 17 frames (about window - overlap), the last one sits on the end.
function winList(frames, wf, wo) {
  if (!(wf > 0) || frames <= wf) return [[0, frames]];
  const st = Math.max(17, Math.round((wf - wo) / 17) * 17), out = [];
  for (let a = 0; a + wf < frames; a += st) out.push([a, a + wf]);
  out.push([frames - wf, frames]);
  return out;
}
function winPlan(frames, wf, wo) {
  const wins = winList(frames, wf, wo), end = frames / FPS;
  return wins.map((w, k) => ({ a: Math.min((k ? wins[k - 1][1] : 0) / FPS, end), b: Math.min(Math.min(w[1], frames) / FPS, end) }));
}
const SEC_NAMES = ["subject_definitions", "summary", "retention_analysis", "detailed_description", "overall_soundscape", "non_diegetic_music"];
const SHOT_RE = /^[ \t]*\[Shot\s*(\d+)\]/gim;
const hasShots = (p) => /^[ \t]*\[Shot\s*\d+\]/im.test(p || "");
// [Shot n] times: "3.00–4.50 秒" (range), "At 00:04.200," (cut only) or none (spread evenly).
function shotTimes(desc, total) {
  const ms = [...desc.matchAll(SHOT_RE)];
  if (!ms.length) return { head: desc, shots: [] };
  const shots = ms.map((m, i) => {
    const body = desc.slice(m.index, i + 1 < ms.length ? ms[i + 1].index : desc.length), tag = m[0].length;
    const r = /(\d+(?:\.\d+)?)\s*(?:秒|s|sec)?\s*[–—\-~～至到]\s*(\d+(?:\.\d+)?)\s*(秒|s\b|sec\b|seconds?\b)/i.exec(body.slice(tag, tag + 120));
    const a = /\bAt\s+(?:(\d+):)?(\d+(?:\.\d+)?)\s*(?:s\b|秒)?\s*[,，]?\s*/i.exec(body.slice(tag, tag + 40));
    const sh = { n: +m[1], body, t0: null, t1: null, kind: "none" };
    if (r && (!a || r.index < a.index)) Object.assign(sh, { t0: +r[1], t1: +r[2], kind: "range", at: tag + r.index, len: r[0].length, unit: r[3] });
    else if (a) Object.assign(sh, { t0: +a[2] + 60 * (+a[1] || 0), kind: "at", at: tag + a.index, len: a[0].length });
    return sh;
  });
  if (shots.every((x) => x.t0 == null)) shots.forEach((x, i) => { x.t0 = total * i / shots.length; });
  if (shots[0].t0 == null) shots[0].t0 = 0;
  for (let i = 0; i < shots.length; i++) if (shots[i].t0 == null) {
    let j = i; while (j < shots.length && shots[j].t0 == null) j++;
    const a = shots[i - 1].t0, b = j < shots.length ? shots[j].t0 : total;
    for (let k = i; k < j; k++) shots[k].t0 = a + (b - a) * (k - i + 1) / (j - i + 1);
    i = j;
  }
  shots.forEach((x, i) => { if (x.t1 == null) x.t1 = i + 1 < shots.length ? shots[i + 1].t0 : Math.max(total, x.t0); });
  return { head: desc.slice(0, ms[0].index), shots };
}
// One prompt section per window (joined with ||): every [Shot n] goes into the window where it starts,
// so a shot and its lines are played once; from window 2 on, the overlap is "carry on as before".
function splitByShots(prompt, frames, wf, wo) {
  if (!prompt || prompt.includes("||")) return null;
  const wins = winList(frames, wf, wo); if (wins.length < 2) return null;
  const total = frames / FPS, W = wf / FPS, C = wo / FPS, f2 = (x) => x.toFixed(2);
  const mmss = (x) => `${String(Math.floor(x / 60)).padStart(2, "0")}:${(x % 60).toFixed(3).padStart(6, "0")}`;
  const re = new RegExp(`^(${SEC_NAMES.join("|")})\\s*:\\s*$`, "gm"), parts = []; let last = 0, name = null, m;
  while ((m = re.exec(prompt))) { if (m.index > last || name !== null) parts.push([name, prompt.slice(last, m.index)]); name = m[1]; last = m.index + m[0].length; }
  parts.push([name, prompt.slice(last)]);
  const di = parts.findIndex((x) => x[0] === "detailed_description");
  const { head, shots } = shotTimes(di >= 0 ? parts[di][1] : prompt, total);
  if (!shots.length) return null;
  const own = wins.map((w, k) => [(k ? wins[k - 1][1] : 0) / FPS, w[1] / FPS]);
  const segOf = (t) => { for (let k = own.length - 1; k > 0; k--) if (t >= own[k][0] - 0.05) return k; return 0; };
  const groups = own.map(() => []); shots.forEach((x) => groups[segOf(x.t0)].push(x));
  const timed = (x, l0, l1) => x.kind === "range" ? x.body.slice(0, x.at) + `${f2(l0)}–${f2(l1)} ${x.unit}` + x.body.slice(x.at + x.len)
    : x.kind === "at" ? x.body.slice(0, x.at) + (l0 < 0.05 ? "" : `At ${mmss(l0)}, `) + x.body.slice(x.at + x.len) : x.body;
  return own.map(([a, b], k) => {
    const g = groups[k], keep = [];
    const a2 = k && g.length ? Math.max(a, g[0].t0) : a, b2 = g.length ? Math.min(b, g[g.length - 1].t1) : b;
    const map = (t) => k ? C + (Math.min(t, b2) - a2) * (W - C) / Math.max(0.01, b2 - a2) : Math.min(t, W);
    if (k) keep.push(`[Shot 0] ${shots[0].kind === "range" ? `0.00–${f2(C)} ${shots[0].unit}，` : ""}接着上一段的画面原样延续，不加新动作，没有人说话。\n`);
    g.forEach((x, i) => keep.push(timed(x, map(x.t0), i === g.length - 1 ? W : map(x.t1)).trimEnd() + "\n"));
    if (!g.length) keep.push("[Shot +] 继续当前这个镜头，人物保持穿着、位置和情绪，动作自然延续，不切回前面的镜头，不说新的台词。\n");
    const only = g.length ? `这一段只演 ${g.map((x) => "Shot " + x.n).join("、")}；别的镜头在其他段里，这里不要演，也不要重复前面演过的镜头和台词。` : "这一段不加新镜头，也不要重复前面演过的镜头和台词。";
    const desc = head + keep.join("");
    if (di < 0) return (only + "\n" + desc).trim();
    return parts.map(([n, c], i) => (n ? n + ":" : "") + (i === di ? desc : n === "summary" ? c.replace(/\s*$/, "\n" + only + "\n\n") : c)).join("").trim();
  }).join("\n || \n");
}
// The rewrite brief (with this video's window times) to paste into an AI chat.
function winTemplate(frames, wf, wo) {
  const pl = winPlan(frames, wf, wo), n = pl.length, W = wf / FPS, C = wo / FPS, f2 = (x) => x.toFixed(2);
  const sec = pl[n - 1].b;
  const lines = pl.map((x, k) => `- 第 ${k + 1} 段：成片 ${f2(x.a)}–${f2(x.b)} 秒（${k ? "新内容" : "共"}约 ${(x.b - x.a).toFixed(1)} 秒）`).join("\n");
  return `请帮我把下面的视频提示词改写成「分窗口」格式。这是给 MiniMax H3 视频模型（tela 长视频分窗口）用的，请严格按下面的规则改写。

【这条视频怎么分】
成片共 ${+sec.toFixed(2)} 秒，分成 ${n} 个窗口，每个窗口单独读一段提示词：
${lines}

【改写规则】
1. 一共写 ${n} 段，段与段之间用单独一行的 || 隔开，段数必须正好是 ${n}。
2. 每段都是完整的六段式：subject_definitions、summary、retention_analysis、detailed_description、overall_soundscape、non_diegetic_music。人物和场景的定义每段都要写全（哪怕这一段里没出场），<Picture n>、<Subject n>、(S1)/(S2) 这些编号全片保持一致。
3. 把我的提示词里的镜头按成片时间分给各段：镜头开始的时间落在哪一段的范围里，就放进哪一段。每个镜头只放进一段。
4. 第 1 段照常写，镜头时间从 0.00 秒排到 ${f2(W)} 秒。
5. 从第 2 段起，detailed_description 的第一个镜头固定写成：
   [Shot 1] 0.00–${f2(C)} 秒，接着上一段的画面原样延续，不加新动作，没有人说话。
   后面只写这一段新出现的镜头，编号接着往下排，时间从 ${f2(C)} 秒排到 ${f2(W)} 秒。
6. 不要重写前面段里已经出现过的镜头、服装、动作或台词。模型会把一段里列出的镜头全部演一遍：写了旧镜头就会重播，旧台词会再说一遍。
7. 每句台词只在一段里出现。新内容不到 2 秒的那一段，只放一个镜头。
8. 每段的 summary 和 overall_soundscape 只写这一段里的画面和声音。
9. 只输出改写好的提示词本身，不要解释。

【我的提示词】
我的提示词可能贴在这条消息的这里，也可能在下一条消息里单独发给你。
- 这里已经有提示词：直接按上面的规则改写。
- 这里还没有提示词：先只回复一句「规则收到，请发提示词」，不要自己编内容；等我发来提示词后，再按上面的规则改写。
`;
}

// Prompt text with its tags marked, for the highlight layer behind the prompt box.
const HL_RE = /<(Picture|Video|Audio)\s+(\d+)>|<\/?d>|^[ \t]*\[Shot\s*[\d+]+\]|\|\|/gim;
const escHtml = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function markPrompt(text, exists) {
  let out = "", last = 0;
  for (const m of String(text || "").matchAll(HL_RE)) {
    out += escHtml(text.slice(last, m.index));
    const cls = m[1] ? (exists(m[1], Number(m[2])) ? "" : "bad") : /^<\/?d>$/i.test(m[0]) ? "d" : m[0] === "||" ? "seg" : "shot";
    out += m[1] ? `<mark class="${cls}" data-tag="${m[1]}" data-n="${m[2]}">${escHtml(m[0])}</mark>` : `<mark class="${cls}">${escHtml(m[0])}</mark>`;
    last = m.index + m[0].length;
  }
  return out + escHtml(text.slice(last)) + "\n ";
}

// Caret position inside a textarea (px from its top-left, scroll applied), by a mirror div.
function caretXY(area, pos) {
  const style = getComputedStyle(area);
  const mirror = document.createElement("div");
  for (const key of ["boxSizing", "width", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth",
    "borderBottomWidth", "borderLeftWidth", "fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "wordBreak", "overflowWrap"]) mirror.style[key] = style[key];
  Object.assign(mirror.style, { position: "absolute", visibility: "hidden", whiteSpace: "pre-wrap", top: "0", left: "-9999px", overflow: "hidden" });
  mirror.textContent = area.value.slice(0, pos);
  const mark = document.createElement("span");
  mark.textContent = "​";
  mirror.appendChild(mark);
  document.body.appendChild(mirror);
  const xy = { x: mark.offsetLeft, y: mark.offsetTop - area.scrollTop, line: parseFloat(style.lineHeight) || 18 };
  mirror.remove();
  return xy;
}

function parsePicks(text, total) {
  const value = String(text || "").replace(/!$/, "").trim();
  if (!value || /^0+$/.test(value)) return Array.from({ length: total }, (_, i) => i + 1);
  const out = new Set();
  for (const chunk of value.split(/[,，;；\s]+/)) {
    const m = /^(\d+)\s*[-~]\s*(\d+)$/.exec(chunk);
    if (m) { for (let i = Math.min(+m[1], +m[2]); i <= Math.max(+m[1], +m[2]); i++) out.add(i); }
    else if (/^\d+$/.test(chunk)) out.add(+chunk);
  }
  return [...out].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b);
}
function packPicks(list) {
  const out = [];
  for (let i = 0; i < list.length; i++) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    out.push(j > i + 1 ? `${list[i]}-${list[j]}` : j === i + 1 ? `${list[i]},${list[j]}` : String(list[i]));
    i = j;
  }
  return out.join(",");
}
// Short clock: 0:04, or 0:04.5 when not on a whole second.
const mmss0 = (t) => { const r = Math.round(t * 10) / 10; return `${Math.floor(r / 60)}:${String(Math.floor(r % 60)).padStart(2, "0")}${r % 1 ? `.${Math.round((r % 1) * 10)}` : ""}`; };
const mmss1 = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;

// ---------------------------------------------------------------- 分镜 md on the panel, 人物 / 环境 cards

const MD_SENTINEL = /^=+\s*FEIHOU_SHOT\s+(\d+)\s*=+\s*$/i;
const MD_SEQUENCE = "顺序生成";
const MD_MANUAL = "手动设置";
const TPL_KEY = "feihou_h3_lite_templates";      // shared with Setup Lite's 模板
const LOOK_PERSON = [["who", "类型", "女人 / 男人 / 女孩 / 男孩 / 动物…"], ["hair", "发型", "例如：短卷发、高马尾"], ["hairColor", "发色", "例如：黑色"],
  ["top", "上衣", "例如：白色衬衫"], ["bottom", "下装", "例如：牛仔裤"], ["acc", "配饰", "例如：眼镜、围巾"], ["other", "其他", "鞋、袜子、体型、肤色等"]];
const LOOK_ENV = [["place", "地点", "例如：医院病房、海边、咖啡馆"], ["time", "时间", "例如：黄昏"], ["weather", "天气", "例如：晴天"],
  ["light", "光线", "例如：柔和的窗光"], ["mood", "氛围", "例如：温馨、安静"], ["envOther", "其他", "地面、墙面、主要物件、颜色等"]];
const LOOK_OPTIONS = {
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
const LOOK_MULTI = { hair: 1, top: 1, acc: 1, other: 1, light: 1, mood: 1, envOther: 1 };
const lookParts = (value) => String(value || "").split(/[、，,]\s*/).map((x) => x.trim()).filter(Boolean);
const lookHas = (look, fields) => !!look && fields.some(([key]) => String(look[key] || "").trim());
const lookFilled = (look) => lookHas(look, LOOK_PERSON) || lookHas(look, LOOK_ENV) || !!look?.scene;
const lookLine = (look) => [...LOOK_PERSON, ...LOOK_ENV].map(([key]) => String(look?.[key] || "").trim()).filter(Boolean)
  .concat(look?.scene ? ["背景用这张图"] : []).join("，");

// [{n, prompt}] of a 分镜 md (the same sentinel the 分镜提示词 node reads; @ lines are directives).
function mdBlocks(text) {
  const blocks = [];
  let current = null;
  for (const line of String(text || "").replace(/\r\n?/g, "\n").split("\n")) {
    const match = line.match(MD_SENTINEL);
    if (match) { current = { n: Number(match[1]), lines: [] }; blocks.push(current); continue; }
    if (current && !/^@/.test(line.trim())) current.lines.push(line);
  }
  return blocks.map((b, i) => ({ n: i + 1, id: b.n, prompt: b.lines.join("\n").trim() }));
}

async function mdApi(action, body) {
  const response = await api.fetchApi(`/feihou_easy_h3/shot_md/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-FeiHou-Shot-Md": "1" }, body: JSON.stringify(body || {}),
  });
  let data = {};
  try { data = await response.json(); } catch { data = {}; }
  if (!response.ok || !data.ok) {
    const error = new Error(data.error || `HTTP ${response.status}`);
    error.remote = data.local === false || data.ok === undefined;
    throw error;
  }
  return data;
}

function userTemplates() {
  try {
    const list = JSON.parse(localStorage.getItem(TPL_KEY) || "[]");
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

// ---------------------------------------------------------------- node setup

function install(node) {
  if (node._studio || typeof document === "undefined" || typeof node.addDOMWidget !== "function") return;
  injectStyle();
  hideWidget(node, "studio");
  const panel = new StudioPanel(node);
  node._studio = panel;
  // The panel fills the node: ComfyUI gives the widget whatever height the node has left.
  node.addDOMWidget("studio_panel", "studio_panel", panel.root, {
    serialize: false, hideOnZoom: false, getValue: () => "", setValue: () => {},
    getMinHeight: () => PANEL_MIN_HEIGHT,
  });
  hideSeed(node);
  node._studioTimer = setInterval(() => {
    if (!node.graph) return;
    panel.refreshLinks();
    panel.syncSeed();
  }, 1200);
  const removed = node.onRemoved;
  node.onRemoved = function () {
    clearInterval(node._studioTimer);
    panel.stop();
    return removed?.apply(this, arguments);
  };
  const resized = node.onResize;
  node.onResize = function (size) {
    if (size && size[0] < MIN_WIDTH) size[0] = MIN_WIDTH;
    return resized?.apply(this, arguments);
  };
  panel.refreshLinks();
  panel.init();
  if (node.size[0] < MIN_WIDTH || node.size[1] < PANEL_MIN_HEIGHT) node.setSize([...NODE_SIZE]);
}

function hideSeed(node) {
  hideWidget(node, "seed");
  const seed = widgetOf(node, "seed");
  const extra = [...(seed?.linkedWidgets || []), widgetOf(node, "control_after_generate")].filter(Boolean);
  for (const w of extra) {
    if (w.__fhTelaHidden) continue;
    w.__fhTelaHidden = true;
    w.hidden = true;
    w.options ||= {};
    w.options.hidden = true;
    w.computeSize = () => [0, -4];
  }
}

// The Media node's gallery travels with the prompt as `studio_media`.
let patched = false;
function patchGraphToPrompt() {
  if (patched || typeof app.graphToPrompt !== "function") return;
  patched = true;
  const original = app.graphToPrompt;
  app.graphToPrompt = async function graphToPromptWithStudioMedia() {
    const data = await original.apply(this, arguments);
    const output = data?.output || {};
    for (const node of app.graph?._nodes || []) {
      if (String(node.comfyClass || node.type) !== NODE) continue;
      const entry = output[String(node.id)];
      if (!entry) continue;
      entry.inputs ||= {};
      const { cards } = mediaCards(node);
      entry.inputs.studio_media = JSON.stringify(cards.filter((c) => !c.linked).map((c) => ({
        slot: c.slot, media_type: c.kind, path: c.path, trim: c.trim || "", ...(c.opts ? { opts: c.opts } : {}),
      })));
      if (node._studio?._form) entry.inputs.studio = JSON.stringify(node._studio.form);
    }
    return data;
  };
}

app.registerExtension({
  name: "FeiHou.EasyH3.TelaStudio",
  setup() {
    patchGraphToPrompt();
    // The queue hook ran a block of the md on the panel and queued the next one: move 镜号 along.
    const studioOf = (id) => {
      const node = id == null ? null : app.graph?.getNodeById?.(id);
      return node?.type === NODE ? node._studio : null;
    };
    api.addEventListener("executing", (event) => {
      const detail = event?.detail;
      studioOf(detail && typeof detail === "object" ? detail.node : detail)?.onMdStart();
    });
    api.addEventListener("execution_error", (event) => studioOf(event?.detail?.node_id)?.onMdFail());
    api.addEventListener("execution_interrupted", (event) => studioOf(event?.detail?.node_id)?.onMdFail());
    void loadGpu();
    // Pushed by the node itself: the frontend drops executed / progress of prompts it did not queue
    // (the md blocks after the first one are queued by the server).
    const pushed = (detail) => {
      const graphId = app.graph?.id ?? app.rootGraph?.id;
      if (detail?.workflow && graphId && detail.workflow !== graphId) return null;
      return studioOf(detail?.node);
    };
    api.addEventListener("feihou_tela_studio_state", (event) => pushed(event?.detail)?.onRunState(event.detail));
    api.addEventListener("feihou_tela_studio_white", (event) => {
      const record = event?.detail?.record;
      if (record) pushed(event.detail)?.onWhite(record);
    });
    api.addEventListener("feihou_tela_studio_preview", (event) => pushed(event?.detail)?.onPreview(event.detail));
    api.addEventListener("feihou_tela_studio_result", (event) => {
      const record = event?.detail?.record;
      if (record) pushed(event.detail)?.addResult(record);
    });
    api.addEventListener("feihou_shot_progress", (event) => {
      const info = event?.detail;
      const node = info?.node == null ? null : app.graph?.getNodeById?.(info.node);
      if (node?.type === NODE && node._studio) node._studio.onShotProgress(info);
    });
  },
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== NODE) return;
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const result = created?.apply(this, arguments);
      install(this);
      return result;
    };
    const configured = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const result = configured?.apply(this, arguments);
      install(this);
      hideWidget(this, "studio");
      hideSeed(this);
      if (this._studio) {
        this._studio._form = null;
        this._studio.loadHistory();
        this._studio.render();
      }
      return result;
    };
    const executed = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (output) {
      const result = executed?.apply(this, arguments);
      const record = output?.tela_studio?.[0];
      if (record && this._studio) this._studio.addResult(record);
      return result;
    };
  },
});
