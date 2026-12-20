// tela runtime status card (H3 Tela 模型, and the bottom of Easy H3 Tela Studio): version, where it
// was found, the resident backend, and the 下载 tela 引擎 flow (mirror speed test, progress, SHA-256).
// Machine settings (程序位置, 显卡, 显存预算 …) live in ComfyUI 设置 → 🐵Easy H3 → Tela 引擎; they are
// pushed to the backend, which starts `tela serve` with them.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE = "FeiHouEasyH3TelaModels";
const CARD_NODES = new Set([NODE, "FeiHouEasyH3TelaStudio"]);
const MB = 1048576;
const HEADERS = { "Content-Type": "application/json", "X-FeiHou-Tela-Download": "1" };

const SOURCES = {
  "工作流里指定的位置": "工作流指定",
  "ComfyUI 设置": "ComfyUI 设置",
  "环境变量 TELA_EXECUTABLE": "环境变量",
  "tela-runtime 文件夹": "tela-runtime",
  "ComfyUI-Mie-Tela 下载的运行时": "Mie-Tela",
  "系统 PATH": "系统 PATH",
};

const SVG = (body) => `<svg viewBox="0 0 24 24">${body}</svg>`;
const ICONS = {
  gear: SVG('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>'),
  chip: SVG('<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/><path d="m10 12 1.5 1.5L14 11"/>'),
  stop: SVG('<rect x="6" y="6" width="12" height="12" rx="2.5"/>'),
  refresh: SVG('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>'),
  download: SVG('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'),
  x: SVG('<path d="M6 6l12 12M18 6 6 18"/>'),
};

const STAGES = { "准备": "准备下载", "测速": "正在测速", "下载": "正在下载", "校验": "正在校验", "解压": "正在解压" };

const CSS = `
.fh-tela{--ok:#4ade80;--warn:#fbbf24;--bad:#f87171;--accent:#38bdf8;--ink:#e8edf3;--dim:#8b96a5;
  position:relative;box-sizing:border-box;width:100%;padding:12px 12px 10px;border-radius:12px;color:var(--ink);
  font:12px/1.45 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;overflow:hidden;
  background:radial-gradient(120% 140% at 0% 0%,rgba(56,189,248,.16),transparent 55%),
             linear-gradient(160deg,#1c2430 0%,#141a22 100%);
  border:1px solid rgba(148,163,184,.16);box-shadow:inset 0 1px 0 rgba(255,255,255,.04)}
.fh-tela[data-tone=ok]{background:radial-gradient(120% 140% at 0% 0%,rgba(74,222,128,.15),transparent 55%),linear-gradient(160deg,#1a2620 0%,#131a17 100%)}
.fh-tela[data-tone=bad]{background:radial-gradient(120% 140% at 0% 0%,rgba(248,113,113,.17),transparent 55%),linear-gradient(160deg,#291c1e 0%,#1a1415 100%)}
.fh-tela[data-tone=warn]{background:radial-gradient(120% 140% at 0% 0%,rgba(251,191,36,.16),transparent 55%),linear-gradient(160deg,#28231a 0%,#1a1712 100%)}
.fh-tela .top{display:flex;align-items:center;gap:9px}
.fh-tela .dot{flex:none;width:9px;height:9px;border-radius:50%;background:var(--tone);box-shadow:0 0 0 3px color-mix(in srgb,var(--tone) 22%,transparent),0 0 12px var(--tone)}
.fh-tela .dot.pulse{animation:fhTelaPulse 1.6s ease-in-out infinite}
@keyframes fhTelaPulse{50%{box-shadow:0 0 0 6px color-mix(in srgb,var(--tone) 8%,transparent),0 0 18px var(--tone)}}
.fh-tela .name{font-size:15px;font-weight:650;letter-spacing:.2px}
.fh-tela .name small{font-size:11px;font-weight:500;color:var(--dim);margin-left:6px}
.fh-tela .chip{margin-left:auto;flex:none;padding:2px 8px;border-radius:999px;font-size:10.5px;color:var(--dim);
  background:rgba(148,163,184,.12);border:1px solid rgba(148,163,184,.18);white-space:nowrap}
.fh-tela input.path{all:unset;box-sizing:border-box;display:block;width:100%;margin-top:8px;padding:6px 8px;border-radius:7px;
  background:rgba(0,0,0,.28);border:1px solid transparent;cursor:text;
  font:11px/1.35 ui-monospace,Consolas,"Cascadia Mono",monospace;color:#b8c3d1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.fh-tela input.path:hover{background:rgba(0,0,0,.4)}
.fh-tela input.path:focus{color:var(--ink);border-color:var(--accent)}
.fh-tela input.path::placeholder{color:#7d8896}
.fh-tela input.path.saved{border-color:var(--ok)}
.fh-tela .top button.set{margin-left:auto;flex:none;padding:2px 10px;font-size:10.5px}
.fh-tela .pin{margin-top:8px;display:flex;align-items:center;gap:6px;padding:5px 6px 5px 9px;border-radius:8px;font-size:11px;
  color:#f5deb0;background:rgba(251,191,36,.1);border:1px solid rgba(251,191,36,.22)}
.fh-tela .pin span{flex:1;min-width:0}
.fh-tela .pin button{padding:2px 9px;font-size:10.5px}
.fh-tela .note{margin-top:6px;font-size:11px;color:#f5deb0}
.fh-tela .line{margin-top:7px;display:flex;align-items:center;gap:6px;color:var(--dim);font-size:11.5px}
.fh-tela .line b{color:var(--ink);font-weight:600}
.fh-tela .line .mini{width:6px;height:6px;border-radius:50%;background:var(--ok);box-shadow:0 0 8px var(--ok)}
.fh-tela .msg{margin-top:8px;font-size:11.5px;color:#f3d0d0;white-space:pre-wrap;word-break:break-word;max-height:96px;overflow:auto}
.fh-tela .hint{margin-top:6px;font-size:11px;color:var(--dim)}
.fh-tela .bar{margin-top:10px;height:8px;border-radius:999px;background:rgba(0,0,0,.35);overflow:hidden}
.fh-tela .bar i{display:block;height:100%;width:0;border-radius:inherit;transition:width .5s ease;
  background:linear-gradient(90deg,#38bdf8,#818cf8,#f472b6);background-size:200% 100%;animation:fhTelaFlow 2.4s linear infinite}
@keyframes fhTelaFlow{to{background-position:-200% 0}}
.fh-tela .nums{margin-top:5px;display:flex;justify-content:space-between;font-size:11px;color:var(--dim)}
.fh-tela .nums b{font-size:16px;color:var(--ink);font-weight:650;margin-right:4px}
.fh-tela .mirrors{margin-top:9px;display:grid;grid-template-columns:auto 1fr auto;gap:3px 8px;align-items:center;font-size:10.5px;color:var(--dim)}
.fh-tela .mirrors .m{height:4px;border-radius:999px;background:rgba(148,163,184,.14);overflow:hidden}
.fh-tela .mirrors .m i{display:block;height:100%;background:var(--accent);border-radius:inherit}
.fh-tela .mirrors .best{color:var(--ink)}
.fh-tela .mirrors .best .m i{background:var(--ok)}
.fh-tela .mirrors .off{opacity:.45}
.fh-tela .acts{margin-top:10px;display:flex;gap:6px;flex-wrap:wrap}
.fh-tela .acts button{flex:1 1 auto;justify-content:center}
.fh-tela button svg{flex:none;width:13px;height:13px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.fh-tela button.soft{display:inline-flex;align-items:center;gap:5px;padding:6px 11px;border-radius:8px;font-weight:550;
  background:rgba(255,255,255,.06);border:1px solid rgba(148,163,184,.24);box-shadow:inset 0 1px 0 rgba(255,255,255,.05)}
.fh-tela button.soft:hover{background:rgba(255,255,255,.12);border-color:rgba(148,163,184,.4)}
.fh-tela button.soft.mem{color:#bdf4d0;background:rgba(74,222,128,.1);border-color:rgba(74,222,128,.34)}
.fh-tela button.soft.mem:hover{background:rgba(74,222,128,.18)}
.fh-tela button.soft.stop{color:#ffc9c9}
.fh-tela button.soft.stop:hover{background:rgba(248,113,113,.14);border-color:rgba(248,113,113,.4)}
.fh-tela .top button.soft.set{padding:4px 10px;font-size:11px}
.fh-tela button{all:unset;box-sizing:border-box;cursor:pointer;padding:5px 11px;border-radius:999px;font-size:11.5px;
  color:var(--ink);background:rgba(148,163,184,.13);border:1px solid rgba(148,163,184,.2);transition:background .15s,transform .1s}
.fh-tela button:hover{background:rgba(148,163,184,.24)}
.fh-tela button:active{transform:scale(.97)}
.fh-tela button.primary{font-weight:600;color:#ffc9c9;background:rgba(248,113,113,.12);border-color:rgba(248,113,113,.4);box-shadow:inset 0 1px 0 rgba(255,255,255,.05)}
.fh-tela .acts button{display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:6px 11px;border-radius:8px;white-space:nowrap}

.fh-tela button.primary:hover{background:rgba(248,113,113,.2);border-color:rgba(248,113,113,.55)}
.fh-tela button.ghost{background:transparent;border-color:transparent;color:var(--dim)}
.fh-tela button.ghost:hover{color:var(--ink);background:rgba(148,163,184,.12)}
.fh-tela button:disabled{opacity:.42;cursor:default;filter:saturate(.4)}
.fh-tela button:disabled:hover{background:rgba(255,255,255,.06)}
.fh-tela .acts{display:grid;grid-template-columns:repeat(auto-fit,minmax(96px,1fr))}
`;

function injectStyle() {
  if (document.getElementById("fh-tela-style")) return;
  const style = document.createElement("style");
  style.id = "fh-tela-style";
  style.textContent = CSS;
  document.head.appendChild(style);
}

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function widgetOf(node, name) {
  return node.widgets?.find((w) => w.name === name);
}

function pathOf(node) {
  return String(widgetOf(node, "tela_path")?.value || "").trim().replace(/^"(.*)"$/, "$1");
}

function budgetOf(node) {
  const value = String(widgetOf(node, "vram_budget")?.value || "").trim();
  return value && value !== "自动" && value.toLowerCase() !== "auto" ? value : "";
}

async function fetchStatus(node) {
  const response = await api.fetchApi(`/feihou_easy_h3/tela/status?path=${encodeURIComponent(pathOf(node))}`);
  return response.json();
}

async function post(url, body) {
  const response = await api.fetchApi(url, { method: "POST", headers: HEADERS, body: JSON.stringify(body || {}) });
  const data = await response.json();
  if (!data.ok) throw new Error(data.error || "请求失败");
  return data;
}

function button(label, cls, onClick, iconName) {
  const b = el("button", cls);
  if (iconName && ICONS[iconName]) b.insertAdjacentHTML("beforeend", ICONS[iconName]);
  b.append(label);
  b.addEventListener("pointerdown", (e) => e.stopPropagation());
  b.addEventListener("click", (e) => { e.stopPropagation(); onClick(b); });
  return b;
}

// tela_path / vram_budget stay normal widgets at their old positions (old workflows keep their
// values), but are not shown: machine settings belong in ComfyUI 设置.
export function hideWidget(node, name) {
  const w = widgetOf(node, name);
  if (!w || w.__fhTelaHidden) return;
  w.__fhTelaHidden = true;
  w.hidden = true;
  w.options ||= {};
  w.options.hidden = true;
  w.type = "hidden";
  w.computeSize = () => [0, -4];
  if (w.inputEl) w.inputEl.style.display = "none";
}

function clearWidget(node, name, value) {
  const w = widgetOf(node, name);
  if (!w) return;
  w.value = value;
  w.callback?.(value);
  node.setDirtyCanvas?.(true, true);
  app.graph?.change?.();
  refresh(node);
}

// Opens ComfyUI 设置 on 🐵Easy H3 (the frontend has no public way to pick the page, so the menu
// entry is clicked once the dialog is up) and scrolls to Tela 引擎.
function landOnEasyH3() {
  let tries = 0;
  const step = () => {
    const dialog = document.querySelector(".settings-container, [role=dialog]");
    const items = dialog ? [...dialog.querySelectorAll("nav *, [role=listbox] *, [role=option], li, button, a")] : [];
    const entry = items.find((item) => item.childElementCount <= 3 && /Easy H3/.test(item.textContent || "")
      && (item.textContent || "").length < 24);
    if (entry) {
      (entry.closest("[role=option], li, button, a") || entry).click();
      setTimeout(() => {
        const head = [...document.querySelectorAll("h1,h2,h3,h4,span,div")].find((node) => node.childElementCount === 0
          && (node.textContent || "").trim() === "Tela 引擎");
        head?.scrollIntoView({ block: "start", behavior: "smooth" });
      }, 250);
      return;
    }
    if (++tries < 40) setTimeout(step, 50);
  };
  setTimeout(step, 50);
}

export function openTelaSettings() {
  const commands = app.extensionManager?.command;
  try {
    if (commands?.execute) {
      commands.execute("Comfy.ShowSettingsDialog");
      landOnEasyH3();
      return;
    }
  } catch { /* older frontends */ }
  try {
    if (app.ui?.settings?.show) { app.ui.settings.show(); return; }
  } catch { /* ignore */ }
  window.alert("在 ComfyUI 设置 → 🐵Easy H3 → Tela 引擎 里改。");
}

// tela 程序位置: the input is the ComfyUI setting (Easy H3 设置 → Tela 引擎) itself.  Typing a path and
// leaving the box (or Enter) saves it; an empty box = auto find, the path found is the placeholder.
// The same element is kept across re-renders so a status refresh never eats what is being typed.
function pathInput(node, runtime) {
  let input = node._telaPath;
  if (!input) {
    input = node._telaPath = el("input", "path");
    input.spellcheck = false;
    for (const type of ["keydown", "keyup", "keypress", "pointerdown", "mousedown", "dblclick", "contextmenu", "wheel"]) {
      input.addEventListener(type, (event) => event.stopPropagation());
    }
    const save = async () => {
      const value = input.value.trim().replace(/^"(.*)"$/, "$1");
      input.value = value;
      if (value === String(settingValue("path", "") || "")) return;
      await safe(() => setSetting("path", value));
      input.classList.add("saved");
      setTimeout(() => input.classList.remove("saved"), 1200);
      refresh(node);
    };
    input.addEventListener("change", save);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") input.blur();
      if (event.key === "Escape") { input.value = String(settingValue("path", "") || ""); input.blur(); }
    });
  }
  if (document.activeElement !== input) input.value = String(settingValue("path", "") || "");
  const found = runtime?.ready ? `自动找到：${runtime.path}` : "tela.exe、它所在的文件夹，或 H3-tela Studio 的文件夹；留空 = 自动查找";
  input.placeholder = found;
  input.title = "tela 程序位置：填好后点别处或按回车就保存（就是 Easy H3 设置 → Tela 引擎 里那一项，所有 Tela 节点共用）。"
    + (runtime?.ready ? `\n现在用的：${runtime.path}（${SOURCES[runtime.source] || runtime.source || ""}）` : "");
  return input;
}

// What an old workflow pinned on the node (it wins over ComfyUI 设置), with a way to drop it.
function pins(node, card, runtime) {
  const path = pathOf(node);
  if (path) {
    const used = runtime.ready && runtime.source === "工作流里指定的位置";
    const pin = el("div", "pin");
    pin.append(el("span", "", used ? "这个工作流里指定了 tela 位置，优先于 ComfyUI 设置"
      : `工作流里指定的位置在这台电脑上找不到，已改用${runtime.ready ? "下面这个" : "设置 / 自动查找"}`));
    pin.title = path;
    pin.appendChild(button("清除，改用设置", "ghost", () => clearWidget(node, "tela_path", "")));
    card.appendChild(pin);
  }
  const budget = budgetOf(node);
  if (budget) {
    const pin = el("div", "pin");
    pin.append(el("span", "", `这个工作流里指定了显存预算 ${budget}，优先于 ComfyUI 设置`));
    pin.appendChild(button("清除", "ghost", () => clearWidget(node, "vram_budget", "自动")));
    card.appendChild(pin);
  }
}

async function setSetting(key, value) {
  const store = app.extensionManager?.setting;
  if (store?.set) await store.set(settingId(key), value);
  else app.ui?.settings?.setSettingValue?.(settingId(key), value);
  pushSettings();
}

function mirrorsView(mirrors) {
  const box = el("div", "mirrors");
  const top = Math.max(0.01, ...mirrors.filter((m) => m.ok).map((m) => m.speed || 0));
  mirrors.forEach((m, index) => {
    const best = m.ok && index === 0;
    const name = el("span", best ? "best" : m.ok ? "" : "off", (best ? "★ " : "") + m.name);
    const track = el("span", "m" + (m.ok ? "" : " off"));
    const fill = el("i");
    fill.style.width = m.ok ? `${Math.max(4, ((m.speed || 0) / top) * 100)}%` : "0";
    track.appendChild(fill);
    const value = el("span", best ? "best" : m.ok ? "" : "off", m.ok ? `${m.speed} MB/s` : "不通");
    if (!m.ok && m.error) value.title = m.error;
    box.append(name, track, value);
  });
  return box;
}

function render(node, data) {
  const card = node._telaCard;
  if (!card) return;
  node._telaData = data;
  const runtime = data?.runtime || {};
  const job = data?.job || {};
  const running = job.state === "running";
  card.replaceChildren();

  let tone = "ok";
  let toneColor = "var(--ok)";
  if (running) { tone = "warn"; toneColor = "var(--accent)"; }
  else if (!runtime.ready || job.state === "error") { tone = "bad"; toneColor = "var(--bad)"; }
  else if (runtime.update) { tone = "warn"; toneColor = "var(--warn)"; }
  card.dataset.tone = tone;
  card.style.setProperty("--tone", toneColor);

  const top = el("div", "top");
  const dot = el("span", "dot" + (running || data?.server?.running ? " pulse" : ""));
  const name = el("div", "name");
  if (running) {
    name.textContent = STAGES[job.stage] || job.stage || "正在下载";
    name.appendChild(el("small", "", `tela ${job.version || runtime.release || ""} · ${job.build || ""}`));
  } else if (runtime.ready) {
    name.textContent = `tela ${runtime.version}`;
    name.appendChild(el("small", "", runtime.update ? `可更新到 ${runtime.release}` : "已就绪"));
  } else {
    name.textContent = "还没有 tela 引擎";
  }
  top.append(dot, name);
  const settings = button("设置", "soft set", () => openTelaSettings(), "gear");
  settings.title = "打开 ComfyUI 设置 → 🐵Easy H3 → Tela 引擎：显卡、GPU 占用、显存上限等";
  top.appendChild(settings);
  card.appendChild(top);

  if (running) {
    const percent = job.total ? Math.min(100, Math.floor((job.done / job.total) * 100)) : 0;
    const bar = el("div", "bar");
    const fill = el("i");
    fill.style.width = `${job.total ? percent : 3}%`;
    bar.appendChild(fill);
    const nums = el("div", "nums");
    const left = el("span");
    left.append(el("b", "", job.total ? `${percent}%` : "…"), job.total ? `${(job.done / MB).toFixed(0)} / ${(job.total / MB).toFixed(0)} MB` : "");
    nums.append(left, el("span", "", job.speed ? `${job.speed} MB/s` : ""));
    card.append(bar, nums, el("div", "hint", job.message || ""));
    if (Array.isArray(job.mirrors) && job.mirrors.length) card.appendChild(mirrorsView(job.mirrors));
  } else if (runtime.ready) {
    card.appendChild(pathInput(node, runtime));
    pins(node, card, runtime);
    const line = el("div", "line");
    if (data?.server?.running && data.server.busy) {
      line.append(el("span", "mini"), el("b", "", "正在生成"));
    } else if (data?.server?.running && data.server.parked) {
      line.append(el("span", "mini"), el("b", "", "后台运行中"), "显存已腾出，下次运行约 1 秒恢复");
    } else if (data?.server?.running) {
      line.append(el("span", "mini"), el("b", "", "后台运行中"), "模型已在显存里，下一块马上开跑");
    } else {
      line.append("后台未启动 · 第一次生成时自动加载模型");
    }
    card.appendChild(line);
  } else {
    // The standard "not found" text says what the hint says; show only what is specific.
    const error = String(runtime.error || "");
    const detail = error.startsWith("没找到可用的 tela 引擎") ? error.split("\n").slice(1).join("\n") : error;
    if (detail) card.appendChild(el("div", "msg", detail));
    pins(node, card, runtime);
    card.appendChild(el("div", "hint", "把 H3-tela Studio 的文件夹填进下面的框，点别处就保存。"));
    card.appendChild(pathInput(node, runtime));
  }
  if (job.state === "error") card.appendChild(el("div", "msg", `下载失败：${job.message}`));
  if (job.state === "done" || job.state === "cancelled") card.appendChild(el("div", "hint", job.message));

  const acts = el("div", "acts");
  if (running) {
    acts.appendChild(button("取消下载", "soft", async () => { await safe(() => post("/feihou_easy_h3/tela/download", { cancel: true })); refresh(node); }, "x"));
  } else {
    // The official tela download is hidden: only H3-tela Studio's own tela has sampling previews.
    const server = data?.server || {};
    if (runtime.ready) {
      // always the same four buttons; the two that need the background are greyed out while it is off
      // ComfyUI's own 清理显存 does not reach tela (another process); this hands tela's VRAM back,
      // the background stays and the next run takes it again in about a second.
      const free = button(server.parked ? "显存已腾出" : "清理显存", "soft mem", async (b) => {
        b.disabled = true;
        await safe(() => post("/feihou_easy_h3/tela/free"));
        refresh(node);
      }, "chip");
      free.disabled = !server.running || !!(server.parked || server.busy);
      free.title = !server.running ? "后台没在运行，tela 没占显存" : server.busy ? "正在生成，生成完再清理"
        : "让 tela 腾出显存（后台不关，下次运行约 1 秒恢复）。ComfyUI 自己的清理显存 / 卸载模型按钮现在也会顺带这样做。";
      acts.appendChild(free);
      const stop = button("停止后台", "soft stop", async (b) => {
        b.disabled = true;
        await safe(() => post("/feihou_easy_h3/tela/stop"));
        refresh(node);
      }, "stop");
      stop.disabled = !server.running;
      stop.title = server.running ? "关掉 tela 后台进程，显存和内存全部还回；下次运行要重新加载模型" : "后台没在运行";
      acts.appendChild(stop);
    }
    acts.appendChild(button("重新检查", "soft", () => refresh(node), "refresh"));
  }
  card.appendChild(acts);
  node._telaHook?.(data);
  fit(node);
}

async function safe(action) {
  try {
    return await action();
  } catch (error) {
    window.alert(String(error?.message || error));
    return null;
  }
}

async function download(node, runtime) {
  const sure = window.confirm(
    (runtime?.ready && !runtime.update ? "重新下载 tela 引擎？\n\n" : "") +
    "下载 tela 引擎（MiniMax-H3 推理引擎，sfumato-ai 官方发布，约 480–600 MB）到 ComfyUI/tela-runtime。\n\n" +
    "会先测试 GitHub 官方和几个国内加速镜像的速度，用最快的那条下载，慢了自动换线路，下完校验 SHA-256。\n" +
    "tela 使用 Business Source License：个人 / 非商业 / 年收入 100 万美元以下可免费使用。");
  if (!sure) return;
  await safe(() => post("/feihou_easy_h3/tela/download", { build: "auto" }));
  refresh(node);
}

async function refresh(node) {
  clearTimeout(node._telaTimer);
  try {
    const data = await fetchStatus(node);
    render(node, data);
    if (data?.job?.state === "running") node._telaTimer = setTimeout(() => refresh(node), 1000);
  } catch (error) {
    render(node, { runtime: { ready: false, error: `读取 tela 状态失败：${error}` } });
  }
}

// The widget is as tall as the card; the node follows, keeping the width the user set.
function fit(node) {
  if (node._telaEmbedded) return;
  requestAnimationFrame(() => {
    const height = Math.ceil(node._telaCard?.offsetHeight || 0);
    if (!height || height === node._telaHeight) return;
    node._telaHeight = height;
    const size = node.computeSize?.([node.size[0], node.size[1]]);
    if (size) node.setSize([node.size[0], size[1]]);
    node.setDirtyCanvas?.(true, true);
    app.graph?.setDirtyCanvas?.(true, true);
  });
}

export { refresh as refreshRuntimeCard };

// The card inside another node's own panel (Tela Studio): no widget, no node resizing;
// ``hook(data)`` gets every status it shows.
export function mountRuntimeCard(node, container, hook) {
  injectStyle();
  const card = el("div", "fh-tela");
  card.style.setProperty("--tone", "var(--dim)");
  card.appendChild(el("div", "hint", "读取 tela 状态…"));
  container.appendChild(card);
  node._telaCard = card;
  node._telaEmbedded = true;
  node._telaHook = hook;
  const removed = node.onRemoved;
  node.onRemoved = function () {
    clearTimeout(node._telaTimer);
    return removed?.apply(this, arguments);
  };
  setTimeout(() => refresh(node), 200);
  return card;
}

export function installRuntimeCard(node) {
  if (node._telaCard || typeof document === "undefined" || typeof node.addDOMWidget !== "function") return;
  injectStyle();
  const host = el("div");
  host.style.cssText = "width:100%;box-sizing:border-box;padding:2px 0 4px;";
  const card = el("div", "fh-tela");
  card.style.setProperty("--tone", "var(--dim)");
  card.appendChild(el("div", "hint", "读取 tela 状态…"));
  host.appendChild(card);
  node._telaCard = card;
  node._telaHeight = 0;
  const wanted = () => (node._telaHeight || 120) + 6;
  const widget = node.addDOMWidget("tela_status", "tela_status", host, {
    serialize: false, hideOnZoom: false, getValue: () => "", setValue: () => {},
    getMinHeight: () => wanted(), getMaxHeight: () => wanted(),
  });
  widget.computeSize = (width) => [width, wanted()];
  hideWidget(node, "tela_path");
  hideWidget(node, "vram_budget");
  const removed = node.onRemoved;
  node.onRemoved = function () {
    clearTimeout(node._telaTimer);
    return removed?.apply(this, arguments);
  };
  setTimeout(() => refresh(node), 200);
}

// After a run the backend may have started or stopped: refresh the cards in view.
let pending = null;
api.addEventListener?.("status", () => {
  clearTimeout(pending);
  pending = setTimeout(() => {
    for (const node of app.graph?._nodes || []) {
      if (node._telaCard && (CARD_NODES.has(node.comfyClass) || CARD_NODES.has(node.type))) refresh(node);
    }
  }, 1500);
});

// ---------------------------------------------------------------- ComfyUI 设置 → 🐵Easy H3 → Tela 引擎

const SECTION = ["🐵Easy H3", "Tela 引擎"];
const SETTINGS = [
  ["path", "text", "", "tela 程序位置", "tela.exe 或它所在的文件夹。留空 = 自动查找（环境变量 TELA_EXECUTABLE → ComfyUI/tela-runtime → ComfyUI-Mie-Tela 下载的 → PATH）。已装 H3-tela Studio 的可以填它的 bin 文件夹。"],
  ["gpu", "gpu", "", "用哪块显卡", "tela 用哪块显卡（nvidia-smi 的编号顺序）。自动 = 第一块。"],
  ["gpu_limit", "gpulimit", "off", "GPU 占用上限", "让 tela 生成时别把显卡吃满，留一点给别的程序。往左拉越省、越慢；默认「不限」最快。"],
  ["vram_budget", "vram", "auto", "显存上限", "限制 tela 最多用多少显存。默认「自动」：按显卡大小留出 1~2 GB 给桌面和别的程序，免得显存挤满后 Windows 把一部分挪到内存里，生成慢几十倍、看着像卡住。"],
  ["preload_codecs", "combo", "auto", "预加载编解码器", "auto = tela 默认；on 第一条片子更快，但多占显存。", ["auto", "on", "off"]],
  ["spark_reuse", "combo", "auto", "Spark 分块复用", "auto = tela 默认（0.5.20 起）。出现画面异常时可以试 off。", ["auto", "on", "off"]],
  ["text_quant", "combo", "auto", "文本编码器精度", "tela 用哪种精度的 Qwen3-VL 文件。auto = tela 自己挑。", ["auto", "int8", "w4a8", "nvfp4a8"]],
  ["cache_dir", "text", "", "tela 缓存位置", "TELA_CACHE。留空 = tela 默认（用户文件夹\\.cache\\h3）。放到大一点的盘可以留住更多缓存。"],
  ["port", "number", 0, "tela 端口", "tela 后台监听的端口。0 = 自动找一个空闲的。"],
  ["extra_args", "text", "", "额外命令行参数", "原样加在 tela serve 后面，一般不用填。"],
];
const settingId = (key) => `FeiHouEasyH3.Tela.${key}`;

function settingValue(key, fallback) {
  try {
    const store = app.extensionManager?.setting;
    const value = store?.get ? store.get(settingId(key)) : app.ui?.settings?.getSettingValue?.(settingId(key));
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

let pushTimer = null;
function pushSettings() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    const values = {};
    for (const [key, , fallback] of SETTINGS) values[key] = settingValue(key, fallback);
    try {
      await api.fetchApi("/feihou_easy_h3/tela/settings", { method: "POST", headers: HEADERS, body: JSON.stringify(values) });
    } catch { /* the backend keeps the last values it got */ }
    for (const node of app.graph?._nodes || []) if (node._telaCard) refresh(node);
  }, 400);
}

// ---- 用哪块显卡 / GPU 占用上限 / 显存上限: drawn here (the same rules as H3-tela Studio 2.3)

let GPUS = null;          // {gpus: [{index, name, mem_total}], ...} from nvidia-smi
let gpuLoad = null;
function loadGpus() {
  gpuLoad ||= api.fetchApi("/feihou_easy_h3/tela/gpus").then((r) => r.json()).then((data) => { GPUS = data; return data; })
    .catch(() => { GPUS = { gpus: [] }; return GPUS; });
  return gpuLoad;
}
const gb = (mb) => Math.round(mb / 1024);           // the label size (nvidia-smi reports a bit under it)
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function vramReserve(mb) { const n = Math.round(mb / 1024); return n >= 24 ? 2 : n <= 8 ? 1 : 1.5; }
function autoVramGb(mb) { return mb ? Math.max(3, Math.floor((mb - vramReserve(mb) * 1024) / 256) * 256 / 1024) : 0; }
function chosenCard() {
  const cards = GPUS?.gpus || [];
  const want = String(settingValue("gpu", "") || "0");
  return cards.find((g) => String(g.index) === want) || cards[0] || null;
}
// slider positions: 0 = 自动, 1..n = lo + (pos-1)/2 GB, n+1 = 不限制
function vramScale() {
  const mb = chosenCard()?.mem_total || 0, lo = 3;
  const hi = mb ? Math.max(lo + 1, Math.floor((mb / 1024) * 2) / 2) : 32;
  return { mb, lo, hi, auto: autoVramGb(mb), n: Math.round((hi - lo) * 2) + 1 };
}
function vramPos(v, VR) {
  v = String(v || "auto").toLowerCase();
  if (v === "auto") return 0;
  if (v === "unlimited") return VR.n + 1;
  const value = parseFloat(v) / (/m(b)?$/.test(v) ? 1024 : 1);
  return Number.isFinite(value) ? clamp(Math.round((value - VR.lo) * 2) + 1, 1, VR.n) : 0;
}
const vramVal = (pos, VR) => (pos <= 0 ? "auto" : pos > VR.n ? "unlimited" : `${VR.lo + (pos - 1) / 2}gb`);
const vramText = (pos, VR) => (pos <= 0 ? (VR.auto ? `自动 · ${+VR.auto.toFixed(2)} GB` : "自动") : pos > VR.n ? "不限制" : `${VR.lo + (pos - 1) / 2} GB`);
const gpulPos = (v) => (v && v !== "off" && /^\d+$/.test(String(v)) ? clamp(Math.round(+v / 5) * 5, 10, 100) : 100);
const gpulText = (p) => (p >= 100 ? "不限" : `${p}%`);

const SET_CSS = `
.fh-tset{display:grid;gap:6px;width:min(360px,46vw);font:12px system-ui,"Microsoft YaHei",sans-serif;color:var(--input-text,#ddd)}
.fh-tset .head{display:flex;justify-content:flex-end}
.fh-tset .val{font:600 13px ui-monospace,Consolas,monospace;color:#7cc4ff}
.fh-tset .val.danger{color:#ff8a8a}
.fh-tset input[type=range]{width:100%;margin:0;accent-color:#3d8ef5;cursor:pointer}
.fh-tset input[type=range].danger{accent-color:#f87171}
.fh-tset .ticks{position:relative;height:14px;font-size:10.5px;color:#8b93a1}
.fh-tset .ticks span{position:absolute;transform:translateX(-50%);white-space:nowrap}
.fh-tset .ticks span:first-child{transform:none}
.fh-tset .ticks span:last-child{transform:translateX(-100%)}
.fh-tset .warn{display:flex;gap:7px;padding:8px 10px;border-radius:7px;background:rgba(248,113,113,.1);border:1px solid rgba(248,113,113,.35);color:#ffc9c9;font-size:11.5px;line-height:1.5}
.fh-tset .warn b{display:block;color:#ff9f9f}
.fh-tset select{box-sizing:border-box;width:100%;padding:8px 10px;border:1px solid #494d58;border-radius:7px;background:#111216;color:#eee;font:inherit;font-size:13px}
.fh-tset .note{font-size:11px;color:#8b93a1}
`;
function setStyle() {
  if (document.getElementById("fh-tela-set-style")) return;
  const style = document.createElement("style");
  style.id = "fh-tela-set-style";
  style.textContent = SET_CSS;
  document.head.appendChild(style);
}
function ticks(items) {
  const box = el("div", "ticks");
  for (const [at, text] of items) { const t = el("span", "", text); t.style.left = `${at}%`; box.appendChild(t); }
  return box;
}

function gpuControl(_name, setter, value) {
  setStyle();
  const root = el("div", "fh-tset");
  const draw = () => {
    const cards = GPUS?.gpus || [];
    const select = el("select");
    const add = (val, text) => { const o = el("option", "", text); o.value = val; select.appendChild(o); };
    const first = cards[0];
    add("", first ? `自动 · 第一块（${first.name} · ${gb(first.mem_total)} GB）` : "自动 · 第一块");
    for (const g of cards) add(String(g.index), `${g.index} · ${g.name} · ${gb(g.mem_total)} GB`);
    const current = String(value ?? "");
    if (current && !cards.some((g) => String(g.index) === current)) add(current, `${current} · 这台电脑上没有这块卡`);
    select.value = current;
    select.addEventListener("change", () => setter(select.value));
    root.replaceChildren(select);
    if (GPUS && !cards.length) root.appendChild(el("div", "note", "读不到显卡（nvidia-smi 不可用），tela 会用第一块。"));
  };
  if (GPUS) draw(); else { root.appendChild(el("div", "note", "读取显卡…")); loadGpus().then(draw); }
  return root;
}

function gpuLimitControl(_name, setter, value) {
  setStyle();
  const root = el("div", "fh-tset");
  const head = el("div", "head");
  const shown = el("span", "val", gpulText(gpulPos(value)));
  head.appendChild(shown);
  const range = el("input");
  Object.assign(range, { type: "range", min: 10, max: 100, step: 5, value: gpulPos(value) });
  range.addEventListener("input", () => { shown.textContent = gpulText(+range.value); });
  range.addEventListener("change", () => setter(+range.value >= 100 ? "off" : String(range.value)));
  const at = (v) => ((v - 10) / 90) * 100;
  root.append(head, range, ticks([[0, "10%"], [at(25), "25%"], [at(50), "50%"], [at(75), "75%"], [100, "不限"]]));
  return root;
}

function vramControl(_name, setter, value) {
  setStyle();
  const root = el("div", "fh-tset");
  const draw = () => {
    const VR = vramScale();
    const pos = vramPos(value, VR), max = VR.n + 1, at = (p) => (p / max) * 100;
    const head = el("div", "head");
    const shown = el("span", "val", vramText(pos, VR));
    head.appendChild(shown);
    const range = el("input");
    Object.assign(range, { type: "range", min: 0, max, step: 1, value: pos });
    const marks = [[0, "自动"]];
    for (let g = Math.ceil(VR.lo / 4) * 4; g < VR.hi; g += VR.hi > 24 ? 8 : 4) {
      const a = at((g - VR.lo) * 2 + 1);
      if (a > 9 && a < 88) marks.push([a, `${g}G`]);       // keep clear of 自动 / 不限制
    }
    marks.push([100, "不限制"]);
    const warn = el("div", "warn");
    const words = el("div");
    words.append(el("b", "", "已关掉显存上限"), "tela 会把显存用到满。桌面、浏览器和 ComfyUI 也要显存，一旦挤满，Windows 会悄悄把显存挪到内存里，"
      + "生成慢几十倍甚至像卡死。只有显卡专门给 tela 用、不接显示器时才建议这样设，否则拉回「自动」。");
    warn.appendChild(words);
    const mark = (p) => {
      const off = p > VR.n;
      shown.textContent = vramText(p, VR);
      shown.classList.toggle("danger", off);
      range.classList.toggle("danger", off);
      warn.hidden = !off;
    };
    range.addEventListener("input", () => mark(+range.value));
    range.addEventListener("change", () => { value = vramVal(+range.value, VR); setter(value); });
    mark(pos);
    const note = el("div", "note", VR.mb ? `这块 ${Math.round(VR.mb / 1024)} GB 的卡，「自动」留出 ${vramReserve(VR.mb)} GB 给桌面和别的程序`
      : "读不到显卡时，「自动」交给 tela 自己定");
    root.replaceChildren(head, range, ticks(marks), note, warn);
  };
  if (GPUS) draw(); else { root.appendChild(el("div", "note", "读取显卡…")); loadGpus().then(draw); }
  return root;
}
const CONTROLS = { gpu: gpuControl, gpulimit: gpuLimitControl, vram: vramControl };

app.registerExtension({
  name: "FeiHou.EasyH3.Tela",
  settings: SETTINGS.map(([key, type, defaultValue, name, tooltip, options], index) => ({
    id: settingId(key), name, tooltip, type: CONTROLS[type] || type, defaultValue, category: [...SECTION, name],
    sortOrder: SETTINGS.length - index, // the list shows higher first: keep the order above
    ...(options ? { options } : {}),
    ...(type === "number" ? { attrs: { min: 0, max: 65535, step: 1 } } : {}),
    onChange: () => pushSettings(),
  })),
  setup() {
    pushSettings();
    loadGpus();
  },
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== NODE) return;
    const created = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const result = created?.apply(this, arguments);
      installRuntimeCard(this);
      return result;
    };
    const configured = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const result = configured?.apply(this, arguments);
      installRuntimeCard(this);
      hideWidget(this, "tela_path");
      hideWidget(this, "vram_budget");
      refresh(this);
      return result;
    };
  },
});
