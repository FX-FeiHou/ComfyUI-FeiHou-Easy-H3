# ComfyUI-FeiHou-Easy-H3

[English](README_EN.md) | **中文**

这是一个将参考媒体加载内嵌到主节点内的 MiniMax H3 ComfyUI 节点包。

主节点把参考媒体加载全部收进节点内部，不再需要外接 `Load Image`、`Load Video`、`Load Audio` 节点：

- 9 个图片槽位，固定 3 × 3 九宫格；
- 3 个视频槽位；
- 3 个独立音频槽位；
- 点击槽位选择文件，也可以把文件直接拖入槽位；
- 图片和视频在节点内预览，音频显示文件名；
- 已上传文件随工作流记录，重新打开工作流后仍可恢复；
- 参考模式继续支持在提示词里输入 `@` 选择 `<Picture i>`、`<Video i>`、`<Audio i>`；
- 视频原有音轨仍与该视频自动配对，3 个音频槽位作为独立参考音频；
- 默认 24 FPS、10 秒；参考图尺寸可选短边 480、544、640、736、768、832、928、1024、1088；
- 高级选项提供“强制卸载（含采样后缓存回收）”和可选“完整低显存分块（实验）”：前者在采样器结束、VAE 解码前回收未使用的缓存，后者对 H3 的 QKV、注意力、MLP/SwiGLU 和输出头执行完整分块；启用后不要再串联 `ModelAttentionBackend / comfy kitchen attention`；
- 提示词优化支持智谱、xFlow-API 聚合、Ollama、阿里云、DeepSeek 和自定义 OpenAI/Gemini/Ollama 兼容 API；
- 提示词优化也支持本地 GGUF、完整 Transformers 模型目录，以及带内置架构识别的裸 `.safetensors`；标准版内置 Qwen3 0.6B、1.7B、4B、8B、14B、32B 和 Mistral 7B Instruct v0.3 配置，改文件名不影响识别；
- 内置提示词方案之外，还可创建、编辑和选择自定义方案。

## 节点

标准版新增实验功能：[制作包分镜加载器使用说明](docs/production-packs.md)。可读取文件夹 / ZIP 内的 Shotlist，按镜应用提示词、歌曲截取和引用图，并通过原生队列递增依次生成。

- `加载LoRA（旁路，仅模型）（用于调试）`：完全沿用 `FeiHou LoRA Stack (Merge/Extract)` 的原生画布堆栈样式，可动态添加、启停、排序多个 LoRA；
- `FeiHou Easy H3 Loader`：从左侧接收 LoRA 堆栈，并在内部加载 FL2VA/REF2VA 模型和应用 LoRA，同时加载文本编码器、视频 VAE 和音频 VAE；
- `ComfyUI-FeiHou-Easy-H3`：主生成节点及内嵌媒体面板；
- `FeiHou Easy H3 Model Adapter`：接入外部标准 ComfyUI 模型加载链；
- `FeiHou Easy H3 Output`：拆出 Conditioning、Latent、视频 VAE、音频 VAE、FPS 和最终提示词；
- `FeiHou Easy H3 提示词预览`：显示 H3 Context 携带的最终扩写 / 反推提示词；
- `FeiHou Easy H3 接续合并`：保留接续尾部、裁去重叠画面和音频，将 `tail_latent` 交给[肥猴工具箱 Video Combine V2](https://github.com/FX-FeiHou/ComfyUI-FeiHou-Toolbox)保存。最后一段完成后由 V2 合并完整视频；接线和控制说明见[制作包文档](docs/production-packs.md#接续与合并)。

节点分类为 `FeiHou Easy H3`，类名使用独立的 `FeiHouEasyH3*` 前缀，可与原版 `ComfyUI-MiniMaxH3-Easy` 同时安装，不会发生节点 ID 或提示词优化路由冲突。

## 使用

1. 把当前 `Easy H3` 整个文件夹放到 `ComfyUI/custom_nodes/`；也可以将目录改名为 `ComfyUI-FeiHou-Easy-H3`。
2. 更新到包含官方 MiniMax H3 节点的新版 ComfyUI。
3. 重启 ComfyUI，并在 `FeiHou Easy H3` 分类中添加节点。
4. 把“加载LoRA（旁路，仅模型）（用于调试）”放在 Loader 左侧，将它的 `lora_stack` 输出接到 Loader 左侧的“LoRA 堆栈”输入；Loader 再连接主节点。LoRA 不再串联到主节点的 `model` 输出链路上。
5. 选择“参考生成视频”模式后，九宫格、3 个视频槽和 3 个音频槽都会启用。

提示词配置位于 ComfyUI“设置”左侧的 `🐵Easy H3` 独立插件分组。API 设置和“提示词优化规则”直接显示在右侧设置页，不再打开二级窗口；Base URL 可修改，API Key 粘贴后自动保存，预置服务不附带 Key 或模型。主节点关闭“高级选项”时不显示、也不执行 API 和提示词方案；打开后先选择已配置的 API 接口，再选择方案。API 未启用时方案不生效。API 密钥保存在 ComfyUI 用户目录下的本插件配置文件中，不随工作流导出。

### 本地模型依赖

Manager 安装时会执行依赖安装入口；手动解压后可在 Easy H3 设置→本地模型使用“检查依赖”和“安装/修复依赖”，或双击节点目录中的 `install-local-llm.bat`。安装器使用 ComfyUI 的 Python，按环境选择 GGUF 包；安装完成后按提示重启。详细步骤和支持范围见[本地模型依赖安装说明](docs/local-model-dependencies.md)。

### 自定义 API

自定义 API 可直接填写完整的 HTTPS 地址，例如 https://api.example.com/v1，不需要维护域名白名单文件。API Key 和模型仍在 Easy H3 设置页中配置，并保存在本机 ComfyUI 用户目录中，不随工作流导出。

外部提示词 API 仍要求 HTTPS；本机 Ollama 可使用 http://localhost:11434、127.0.0.1 或 ::1。API 设置、模型发现和即时提示词优化路由仍只接受运行 ComfyUI 的本机访问。

API 设置、模型发现、即时提示词优化、依赖检查和按路径读分镜 md 默认只接受运行 ComfyUI 的本机访问。云端（晨羽智云、RunningHub 等经反向代理访问）使用时，在服务端设置环境变量 `FEIHOU_EASY_H3_ALLOW_REMOTE=1`，或创建空文件 `ComfyUI/user/default/ComfyUI-FeiHou-Easy-H3/allow_remote`，然后重启 ComfyUI。开启后，能打开这个 ComfyUI 网址的人都能使用设置页：看不到 API Key，但能用已保存的 Key 调用优化接口、消耗额度。远程读分镜 md 只限 ComfyUI 的 input 和 user 文件夹；远程安装依赖还需要另设 `FEIHOU_EASY_H3_ALLOW_REMOTE_INSTALL=1`。

开发时可自行维护本机的同步配置；本仓库不会提交本机路径、API Key、上传媒体或输出元数据。

在“图生或首尾帧”模式下，只使用九宫格前两个图片槽：一张图按高级选项作为首帧或尾帧，两张图作为首尾帧。切换模式不会删除已选的其他参考素材，返回参考模式后可继续使用。

### RefMod 参考包接入

主节点 `ComfyUI-FeiHou-Easy-H3` 和拆分的 `FeiHou Easy H3 Setup` 均提供可选的 `refmods` 输入。安装 [ComfyUI-MiniMaxH3Mod](https://github.com/Luisacaotica/ComfyUI-MiniMaxH3Mod)，将其 `Load H3 RefMods` 的 `mods` 输出直接接入，选择 Easy H3 的“参考生成视频”模式；一采、二采仍按原来的方式连接。也可直接连接其 Create / Master 的 `mods` 输出。无需再对同一份参考执行 Apply 或 Text Encode，否则会重复注入。

RefMod 不占媒体面板的 9 图 / 3 视频 / 3 音频槽位，但会增加总参考 token 和显存开销。加载器的强度、copies、模态选择由上游处理；Easy H3 保留其处理后的 latent，并解码视觉参考供 H3 文本视觉编码器识别，不对参考 latent 再编码。保存的 Apply / Step Curve 配置不会自动应用。高级“仅文本参考”开启时，同普通素材一样，只保留文本视觉呈现，不注入 RefMod latent。

编号规则为 RefMod 在前、普通素材在后，图片 / 视频 / 音频各自连续编号。连接原版 Load H3 RefMods / Axis 后，主节点和 Setup 的 `@` 菜单会直接显示已启用参考包的类型、编号和名称，无需上传占位素材。例如 Kirara 为 video 类型时，直接选“视频1 · Kirara”；再上传普通视频则顺延为“视频2”。8 份 image 类型 RefMod 对应 `<Picture 1>`～`<Picture 8>`，随后 9 张普通图片对应 `<Picture 9>`～`<Picture 17>`；8 份 video 类型 RefMod 则对应 `<Video 1>`～`<Video 8>`，普通图片仍从 `<Picture 1>` 开始。copies 和包内模态成员分别占编号，强度为 0 或被过滤的参考不占编号。

RefMod 引用随工作流保存并绑定参考包来源，删除普通上传素材不会破坏它；关闭或移除所引用的包会提示引用失效，避免错误绑定到普通视频。之前用临时视频创建的旧引用仍绑定临时素材，需删除旧引用并从新 `@` 菜单重新选择 RefMod。多张照片堆叠成的包可能属于 video 类型。将 `Easy H3 Output.reference_map` 接到提示词预览或文本显示节点可查看实际编号，日志也会输出该表。菜单只读取包的元数据，不加载模型或解码视频；直接连接 Create / Master 时仍可手写官方标签。不同人物建议分别制作参考包；多参考身份保持和生成质量仍需实测。

只接视觉 RefMod、不上传普通素材也可使用参考模式；只接音频仍需补充图片、视频或视觉 RefMod。视频 RefMod 的文本视觉呈现按 24 FPS 重建、2 FPS 取样，与上游 Text Encode 默认规则一致，不还原原始时间戳。图生 / 首尾帧模式接入有效 RefMod 会提示切换参考模式。新增输入与 Output 编号表输出均追加到原有接口，旧工作流连接保持不变。

### Tela 引擎（实验）

人物替换 / 动作迁移可以交给 [sfumato-ai/tela](https://github.com/sfumato-ai/tela) 引擎跑，旧的 Loader / 动作迁移分段 / 收束节点不受影响，两条路可以并存：

- `H3 Tela 模型`（`FeiHouEasyH3TelaModels`）：代替 Loader 接到 Setup 的 `h3_bundle`。只选模型文件（主模型、文本编码器、视频 VAE 编码精度、Spark），ComfyUI 里不加载任何模型；节点下方的卡片显示 tela 状态。人物替换用 tela 原生的 `viggle_remake_swap_pruned_int8_convrot` 主模型，不用再挂 LoRA；主模型要用剪枝版 `*_pruned_*`。
- `H3 动作迁移·Tela`（`FeiHouEasyH3TelaMotion`）：代替「动作迁移分段 + 采样器 + 动作迁移收束」。每次运行跑分镜 md 的一块，把预处理后的参考视频、参考图、音频和提示词通过 `tela serve` 的 `/v1/videos` 接口交给 tela，长块按 md 的 `@segment` 用 tela 的上下文窗口一次跑完；输出和「动作迁移收束」一样，接 Video Combine V2，跑完自动排下一块，最后一块拼完整片。tela 后台常驻，模型只加载一次；切换主模型或 LoRA 时自动重启。
- `Easy H3 Tela Studio`（`FeiHouEasyH3TelaStudio`）：把 H3-tela Studio 的工作台搬进一个宽节点，不接 Setup。三个页签：
  - **多图参考**：人物图按顺序是 `<Picture 1>`、`<Picture 2>`…，视频 1 给动作（可选），视频 2–3、音频 1–3 是附加参考；
  - **人物替换**：视频 1 放原视频，人物图 1 放要换上去的人；可选 Viggle Remake 预设；
  - **首尾帧**：首帧、尾帧从 Media 的图片里选。只给首帧 = 图生视频，首尾同一张 = 无缝循环，都不给 = 文生视频。

  `h3_bundle` 接「H3 Tela 模型」节点：主模型、额外 LoRA（lora_stack）、文本编码器、Spark、VAE 编码在那里选（人物替换 / 多图参考用 ref2va 剪枝版，首尾帧用 fl2va 剪枝版，Viggle Remake 用 viggle_remake_swap_pruned 或挂 Remake LoRA）。`h3_media` 接 `FeiHou Easy H3 Media`：素材在 Media 节点里上传和替换，图片卡 N 就是 `<Picture N>`，视频卡 N 是 `<Video N>`，音频卡 N 是 `<Audio N>`，提示词上方的标签按钮直接插入。

  面板按 Studio 客户端的结构排、用 ComfyUI 的配色：顶部是页签、模型和素材概况、要处理的问题（黄色，点开看全部）；左栏是常用设置（采样预设（Remake 6 步 / Pika Flex 6 步 / 加速 LoRA / tela 默认 / 原版 25 步）、时长、画面比例和短边、长视频分窗口（右上角开关，关着时整段一次跑完）、种子、声音）；中间是结果舞台，生成完原视频和结果同步播放，可切并排 / 滑块 / 只看结果，首尾帧页显示首帧 → 结果 → 尾帧，下面一排是这个节点生成过的结果（点一下回看，「用这个种子」固定种子），再下面是提示词（模板、台词、反向、一句话按规则补齐六段式）；右栏四页：采样（采样器、步数、CFG、shift、参考图尺寸、VAE 解码）、输出（自动存到 output、文件名前缀、CRF 画质、另存左右拼接的对比版、生成后释放显存）、高级（局部重绘、ControlNet、放大、RefMod、Dial）、引擎（tela 状态、下载、改程序位置）。

  **面部处理**（右栏，人物替换 / 多图参考，作用在视频 1）：不处理 / 白模。白模把原人物画成灰色深度图，看不出是谁，但表情和嘴型还在，新脸跟着原片的表情走；范围可选「整个头」（头发 + 脸，发型也跟人物图走）或「只遮脸」（只遮脸部皮肤，头发保留原片的）；白模强度 1–6（6 = 纯深度）。采样预设都按 CFG 1 跑，要更高的 CFG 在「采样」页自己填。和「H3动作迁移预处理」用同样的模型（Depth-Anything-V2 + MediaPipe 头发分割），本机缺了时面板上说明缺什么。以前存的「模糊」打开后是白模。白模一做好就在「面部处理」下面静音循环播放（tela 还在生成时就能看），之后显示当前结果的那份白模。对比用的预览存在 ComfyUI 的 user 文件夹（feihou_tela_studio_previews，保留最新 120 个），重启后还在。面板上的分镜 md 默认「整片一次生成」：从勾选的第一块到最后一块整段交给 tela 分窗口一次跑完，每个窗口用它所在那块的提示词，块之间不接尾帧、不拼接，时长不限（每块最好不短于约 5 秒，太短的块会跟着相邻块的提示词）；切到「逐块生成」就一次跑一块、最后拼成整片。运行时面板顶上会显示当前在做哪一步（找脸、画白模深度图、tela 生成…），下面两条进度条分别是当前这一步和整个任务。窗口重叠处默认用 warmup 混合（先逐窗对齐再平均，避免镜头快动时的半透明重影），在左栏「长视频分窗口 › 窗口混合」可改成 pin（逐窗接力、不平均）或 auto（tela 默认，每步平均）。分镜 md 每一块的进度（准备素材 / 做白模 / 生成 n% / 保存）显示在结果上方，跑完的结果都留在节点上，用结果说明旁的 ‹ › 翻看更早的。

  **提示词**：没接分镜时就是普通提示词框。上方的 `<Picture N>` 标签点一下打开这张图的「人物 / 环境」卡片（类型、发型、服装、地点、光线……可点选），开着「自动补齐六段式」时带进补齐的提示词，环境卡可把这张图设成场景图，卡片里也能插入标签；「模板」有内置的人物替换 / 动作迁移模板，也能把当前提示词存成自己的模板（和 Setup Lite 共用）。

  **在 Studio 里载入分镜 md**：提示词上方点「载入 md」，或把 md 文件拖到 Studio 上。提示词区分成「分镜块」和「提示词」两段：每块一张小卡片，一排放 2–3 张、默认显示两排，块多时在两排里滚动（「展开」显示四排），卡片显示时间段、这块送的素材（图N、视频1、首帧，鼠标放上去浮出预览）、md 字段（图片、接上一块、原片直出等）和状态（生成中 / 已完成 / 没跑成）；勾选要跑的块，有「全选」「反选」，勾到最后一块的连续几块按顺序生成，否则只跑勾选的；点一块在下面看它的提示词，可以直接改（只在 Studio 里生效，md 文件不变，「还原成 md 的」撤销）；「跑完合并」关掉时各块不拼整片。md 里 Studio 不处理的字段（@split、@relay）会列出来。上方「刷新」重读 md 文件、「换一个」、「退出」。一次运行跑一块，跑完自动排下一块，中断后再运行接着跑。

  **提示词输入**：输入 `@` 弹出 Media 里的素材（带缩略图），方向键 / 回车插入标签；框里的 `<Picture N>` 等标签、台词 `<d>`、`[Shot n]` 和 `||` 会高亮，Media 里没有的标签标红；鼠标放到标签上浮出那张图或那段视频的预览。「预览补齐」显示最终发给 tela 的提示词（素材编号换算后，开着自动补齐时是补齐后的六段式）。

  **长视频**：开了分窗口而提示词没有按窗口用 `||` 分段时（有视频 1 时不用分），提示词上方列出每个窗口的时间，可「按 Shot 分割」（按 `[Shot n]` 的时间把镜头分到各窗口）或「复制改写模板」交给 AI 改写。人物替换 / 多图参考时，中间原视频下面有视频 1 的时间轴（和 Studio 客户端一样）：胶片条上拖两个手柄截取开始和结束、拖选区整体平移；不会自动播放：拖手柄时上面的原视频大窗显示手柄那一帧，松手后停在那一帧；胶片条左边的 ▶ 播放选中的这段，播到结尾停；点胶片条移动播放头、按住拖动可以找画面；拖动时先显示每 0.5 秒一张的预览小图（第一次打开视频时抽好并缓存），松手再定位到准确那一帧，长视频、大分辨率也不卡（有结果时原视频窗换成整段视频 1，标「原视频 · 选区」，直到下次运行；舞台的 ▶ 仍然左右一起播，左边从选区开头对齐结果）；胶片条始终是整段视频，按时间轴宽度取足够多的缩略图、不变形；播放头跟着原视频走、点胶片条跳到那里；也可以填开始 / 结束秒数、点「整段」；「找切镜」找出硬切，切点标在胶片条上，点一个镜头只截这一镜。截取结果写回 Media 里的视频 1。用分镜 md 时按 md 的 @range 截，不显示时间轴。

  **分镜 md / 制作包**：`production_shot` 接「分镜提示词」或「制作包分镜加载器」后，每次运行跑一块，跑完自动排下一块。md 的提示词、`@range`（原视频按块截取）、`@pictures`、`@first`、`@continue`（接上一块最后一帧）、`@aspect`、`@video none`、`@audio 分块`、`@face_mode white / off`、`@passthrough`（原片直出：不调用 tela，直接用视频 1 这一段的画面和声音）、`@transition crossfade`（多生成叠化的帧，和上一块留下的结尾叠化）、`@segment`（tela 上下文窗口）、`@sound`、`@hold`、`@mode swap`（按人物替换的 Remake 跑）都按 md，和 Easy H3 节点一样，素材仍来自 Media 节点；制作包的提示词、素材和秒数按制作包。每块另存在 `output/EasyH3_TelaStudio/films/`，最后一块跑完不重新编码拼成整片（文件名带 `_film`）。`@blur_people` 只按每帧最大的那张脸。
  **没写 `@video` 的块**（动作迁移分段、动作迁移·Tela、Tela Studio 和 H3-tela Studio 同一套）：视频 1 有视频就照用；视频 1 空着就按纯参考图生成。提示词里有 `<Video 1>`，或写了 `@video 1`、`@passthrough`、`@mode swap`、`@blur_people`、`@face_mode white`、`@hold` 的块必须有视频，没放会提示。Tela Studio 面板的「不用参考视频」只对其余的块生效。

  **tela 程序位置**只有一份，在 ComfyUI 设置 → 🐵Easy H3 → Tela 引擎；「H3 Tela 模型」节点卡片上的路径框就是这一项：把路径填进去，点别处或按回车就保存，留空 = 自动查找。卡片右上角「设置」直接打开 ComfyUI 设置的 🐵Easy H3 页（显卡、GPU 占用、显存上限、端口等）。后台运行时卡片上有「清理显存」：tela 腾出显存，后台不关，下次运行约 1 秒恢复；ComfyUI 自己的清理显存 / 卸载模型按钮也会顺带让 tela 腾出显存（tela 正在生成时不会）。「停止后台」则关掉 tela 进程，下次要重新加载模型。

  成片默认存到 `output/EasyH3_TelaStudio`，不用再接 Video Combine；关掉自动保存时只在 temp 里预览，舞台上可以再点「存到 output」。`images`、`audio`、`fps` 输出照旧，可以继续接超分、补帧等节点。
  - 工作流：`workflow/【MiniMax-H3】FeiHou Easy H3 tela Studio 人物替换 多图参考 首尾帧 长视频 工作流 v1.json`。

**本机设置**在 ComfyUI 设置 → 🐵Easy H3 → Tela 引擎：tela 程序位置、用哪块显卡（下拉列出这台电脑的显卡）、GPU 占用上限（10%–95% 滑杆，最右「不限」）、显存上限（滑杆：自动 / 3 GB 起每 0.5 GB 一档 / 不限制，规则同 H3-tela Studio 2.3；自动 = 显卡显存减去留给桌面的 1~2 GB）、预加载编解码器、Spark 分块复用、文本编码器精度、tela 缓存位置、端口、额外命令行参数。所有 Tela 节点共用这一份设置。旧工作流里节点上存的程序位置和显存预算仍然优先；那个位置在这台电脑上找不到时自动改用设置里的，状态卡上可以一键清除。

**tela 引擎**不随节点包分发，用 H3-tela Studio 自带的 tela（它的 `bin` 里；Linux 云端镜像是 `/root/H3-tela/bin/tela`）。在「H3 Tela 模型」节点的路径框或 ComfyUI 设置的「tela 程序位置」填 Studio 的文件夹即可（填 `小肥猴H3-tela Studio.exe` 也行）。节点上不再提供下载官方版 tela 的按钮：官方版没有采样预览。

节点按这个顺序找 tela：旧工作流里存的程序位置 → ComfyUI 设置里的「tela 程序位置」→ 环境变量 `TELA_EXECUTABLE` → H3-tela Studio 的常见位置（环境变量 `TELA_STUDIO_HOME`、ComfyUI 旁边的 `H3-tela`、用户目录的 `H3-tela`，Linux 上还有 `/root/H3-tela`）→ `ComfyUI/tela-runtime`（`TELA_HOME` 可改位置）→ ComfyUI-Mie-Tela 下载的运行时 → 系统 PATH。要求 tela 0.5.20 或更新、NVIDIA 显卡。

**采样预览**（Tela Studio 节点，默认就开）：tela 开始生成后，中间大预览窗只放采样预览：先显示「等第 1 步采样…」（分窗口的长视频第 1 步可能要 1 分钟），之后每采样完一步就循环播放这一步（标「采样预览 · 第 n/N 步」）；进度条右上角的「显示采样预览」可以关掉（换回原视频和结果并排）、再打开，节点会记住。开头几步就能看出构图和动作，不对可以直接取消；出片后换成成片。清晰的预览要 `taeh3_decoder_int8.safetensors`（约 10 MB，放 `models/vae_approx`），没有时是粗略的色块预览（标「粗略」）。只有 H3-tela Studio 自带的 tela 有这个功能，官方版 tela 照常出片、不显示预览。

tela 使用 Business Source License 1.1（个人、非商业或年收入低于 100 万美元可免费使用），与本仓库的 GPL v3 分开；节点只在用户点击时从官方 Release 下载，不修改、不打包 tela。

## 媒体限制

- 参考图片：最多 9 张；
- 参考视频：最多 3 个；
- 独立参考音频：最多 3 个；
- 参考模式至少需要一张图片或一个视频，不能只提供音频；
- 视频帧和同步音轨的编码、排序及标签规则与 ComfyUI 官方 `MiniMax H3 Reference to Video` 节点一致。

## 改编、致谢与许可

本项目是改编版本，并非独立重写。H3 节点上游来源为 [nkxx188/ComfyUI-MiniMaxH3-Easy](https://github.com/nkxx188/ComfyUI-MiniMaxH3-Easy)，原作者为 `nkxx188`，采用 MIT License；其 MIT 文本和版权声明保留在 [LICENSES/MIT-ComfyUI-MiniMaxH3-Easy.txt](LICENSES/MIT-ComfyUI-MiniMaxH3-Easy.txt)。上游项目要求对实质性复用或改编保留作者与项目署名；本仓库已在节点头部、README、[NOTICE](NOTICE) 和 Release 中明确保留该声明。

节点的 API 服务配置、模型发现和提示词优化实现借鉴自 [yawiii/ComfyUI-Prompt-Assistant](https://github.com/yawiii/ComfyUI-Prompt-Assistant)，原作者为 `yawiii`，采用 GNU GPL v3。由于本仓库包含该来源的改编内容，整个仓库按 [GNU GPL v3](LICENSE) 发布。

“完整低显存分块（实验）”包含来自 [matlowai/ComfyUI-MAINodes](https://github.com/matlowai/ComfyUI-MAINodes) 的 `H3 Streamed Blocks` 衍生实现，版权归 `MATLOWAI`，采用 GPL-3.0-or-later。保留的源文件、完整许可证与改动说明见 [NOTICE](NOTICE)、`third_party/mainodes_h3_streamed_blocks.py` 和 `LICENSES/GPL-3.0-or-later-ComfyUI-MAINodes.txt`。

FeiHou 的改动包括：固定 9 图 / 3 视频 / 3 音频的内嵌媒体面板、上传与工作流持久化、FeiHou LoRA Stack 接入、ComfyUI 设置页内的 API 与提示词规则管理、服务/模型选择、运行时提示词扩写/反推、提示词预览输出，以及独立的 RefMod 接口。普通素材的 conditioning 遵循 ComfyUI 官方 `MiniMax H3 Reference to Video` 行为；内嵌面板的数量限制不包括外部 RefMod。

完整许可证和保留声明见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。软件按“现状”提供，不附带任何担保。
