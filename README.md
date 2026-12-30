# ![执笔 Zhibi · 本地优先的 AI 网文总导演与小说创作工作台](docs/readme/zhibi.svg)

[核心能力](#核心能力) · [快速启动](#环境要求与快速启动) · [从脑洞到黄金三章](#从一句话脑洞到黄金三章) · [手改顺延与精修](#手改顺延与精修工作台) · [技术架构](#技术架构) · [书稿与备份](#书稿与备份) · [开发与验证](#开发与验证) · [许可协议](#许可协议)

**执笔（Zhibi）是一款本地优先的 AI 长篇网文总导演与中文小说桌面工作台。** 给一句话脑洞，或贴一段喜爱的爆款样章，即可在同一条主航道里完成商业立项、黄金三章 4 幕排场、两段式 3,000+ 字成章，并在每次封章后自动更新动态状态账本与双时态设定库。书稿始终以标准 `Markdown + YAML` 保存在本机文件夹，支持离线纯手写、选区微创返修与半截旧书一键接管；AI 候选稿永不直写磁盘，正式落稿权始终在作者手里。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/director-night.png">
  <img src="docs/readme/director-day.png" width="100%" alt="执笔总导演工作台实机界面。虚构样书《退婚现场：我能看见全城倒霉倒计时》连写黄金三章累计 11,807 字，左侧自动沉淀 24 项设定与第 4 至 6 章待写队列，正上方显示实字数、钩子评级与封章记忆同步回执。">
</picture>

*日夜模式自适应实机画面（虚构样书《退婚现场：我能看见全城倒霉倒计时》）。连写黄金三章累计 11,807 字，左栏自动沉淀 24 项人物与世界观设定，并排好第 4–6 章待写蓝图。*

---

## 核心能力

![执笔 Zhibi · 爆款网文总导演长篇闭环](docs/readme/director-pipeline.png)

| 长篇创作痛点 | 执笔的工程做法 |
| --- | --- |
| **新手开书卡壳，写过十章就套路重复** | 首屏内置 6 大主流赛道（都市脑洞、悬疑智斗、玄幻系统、情绪拉扯、末日生存、爆款拆书）；拆书只抽节奏与钩子基因、不搬原专名；立项一次给出 **4 套商业切角书名简介**即点即换，并规划 **3 阶段卷级换地图升维弧光**。 |
| **单次生成水字、断腰或前后半章打架** | 每章拆为 **起（0 帧入局）· 承（施压拉扯）· 转（亮牌爽点）· 合（悬念断章）** 4 幕可编辑分场卡；支持 `2,000 / 3,000 / 4,000` 字档位，上下半场两段式接力直出高密度正文，预览期一键 **「🔥 打脸再拉狠一点」** 或 **「🪝 换个更炸的结尾钩子」** 精准重铸尾段。 |
| **写到几十章吃书、道具与倒计时对不上** | 每次采纳正文自动触发[封章记忆官](apps/desktop/src/utility/chapter-seal.ts)：维护人物筹码、伤势与倒计时扣减账本；旧状态写入 `validTo` 历史归档而不粗暴覆盖，续写时由 [`Lorebook`](packages/zhibi-narrative/src/lorebook.ts) 在 5,500 字预算内按常驻主角、`sticky` 余温与一跳关联精准唤醒设定。 |
| **作者手改章末剧情后，后面的大纲作废** | 离开章节自动落盘，纯本地比对章末走向偏离；切至下一章即弹出偏离提醒，支持**一键顺延重排后续待写分场**并同步空章标题。已有若干章的半截旧书也可一键接管，反推后续 3 章分场并补种设定卡。 |
| **规划要强推理，码字要快且省成本** | 内置**跨厂商双模型分工**：可将强推理模型（如 OpenAI `gpt-6.3-astra` / `gpt-6.2-sol`、Anthropic Claude）设为主脑负责立项、排场与顺延调纲，将高速高性价比模型（如 DeepSeek 兼容网关）设为快笔负责正文起草与封章记账。 |
| **担心暗线剧透或书稿被云端平台锁定** | [`@zhibi/narrative`](packages/zhibi-narrative/src/compile.ts) 逐轮执行 `W / R / POV` 三态时点裁剪、`%%` 私有备注剥离与[盲读防泄密门禁](packages/zhibi-narrative/src/visibility.ts)；书稿就是普通本机文件夹，经 [`APFS rename-swap`](packages/zhibi-book/src/save.ts) 原子写盘，随时可用 Git 或任意编辑器读写。 |

---

## 环境要求与快速启动

当前桌面验收平台为 **macOS**。从源码运行需要 Node.js `>= 22.19.0`、pnpm `>= 10` 以及可用的 C 编译器 `cc`（构建时会编译[原生原子保存辅助程序](packages/zhibi-book/scripts/build-native.mjs)）。

```sh
git clone https://github.com/yaoziyaoguai/zhibi.git
cd zhibi
pnpm install
pnpm --filter @zhibi/desktop build
pnpm --filter @zhibi/desktop start
```

启动后会直接打开 Electron 桌面窗口，无需另起后端服务。首次进入可以直接在首屏选赛道输入一句话灵感、点击「新建空白书」离线开写，或点「打开已有书」载入包含 `outline.yaml` 的本机书目录。

### 配置模型与双模型分工

1. 点击顶栏「AI 模型」打开独立的模型档案窗口，选择 **OpenAI**、**Anthropic** 或 **自定义 HTTPS 兼容网关**（如 DeepSeek，基址填 `https://api.deepseek.com/v1` 等），填入模型名与自己的 API 密钥。
2. 密钥仅由主进程经系统 [`safeStorage`](apps/desktop/src/main/profile-store.ts) 加密保存，明文不会进入渲染窗口、环境变量或书目录。**建书、离线手写、自动保存与本地全文索引均不触发任何云端请求。**
3. 配置两份及以上档案后，可在总导演工作台点开 **「⚙ 双模型分工」**，分别指定「主脑规划模型」与「快笔码字模型」。发送任何创作请求前，都可以在伴写栏点「预览取材」逐条核查本轮真正出站的原句与设定。

<details>
<summary>OpenAI Responses 推理档位与本机代理自动衔接</summary>

- 执笔已为 `gpt-6.3-astra`（默认 `medium` 推理）与 `gpt-6.2-sol`（支持 `MAX` 推理）接入 `/v1/responses` 协议，单次输出上限涵盖推理与可见正文。具体路由见[档案策略](apps/desktop/src/main/profile-policy.ts)与[传输适配](packages/zhibi-cloud/src/transport.ts)。
- OpenAI 官方请求按优先级识别本机无凭据回环 HTTP 代理 `ZHIBI_OPENAI_PROXY`（如 `http://127.0.0.1:7890`）、`HTTPS_PROXY` 隧道（遵循 `ZHIBI_OPENAI_NO_PROXY` / `NO_PROXY`）；若未显式设置或环境中仅存在公司网关，传输层会自动读取 macOS `scutil --proxy` 中的本机回环代理（`127.0.0.1` / `localhost` / `::1`），直接运行 `pnpm --filter @zhibi/desktop start` 即可连通。

</details>

---

## 从一句话脑洞到黄金三章

| 1. 首屏 6 大赛道与灵感入口 | 2. 四套商业书名简介与卷级地图弧光 |
| --- | --- |
| ![首屏六大赛道与一句话灵感入口](docs/readme/bookshelf-channels.png) | ![立项方案预览：四套商业切角书名简介、金手指铁律与三阶段卷级地图弧光](docs/readme/blueprint-4titles.png) |

1. **选赛道或拆爆款样章。** 哪怕只输入一句没加标点的口语脑洞，也能直接立项；若选中的文件夹已有其他文件，执笔会提示一键在其下新建专属书稿子目录，绝不覆盖原有资料。
2. **敲定活蓝图与书名切角。** 一次立项同步产出 4 套不同卖点切角的书名与简介（反差悬念、打脸爽感、身份揭秘、危机倒计时等），点选即刻切换并可随时「再换 4 套」；下方同步锁定金手指铁律、黄金三章推进卡与防百章套路重复的 3 阶段卷级地图。
3. **检视 4 幕分场并直出大章。** 进入章节后，总导演会展示 `起·承·转·合` 4 张可自由手改的分场卡片，并支持「换一版分场走向」。选定字数档位后两段式接力直出整章正文，零裸星号、零提示词残片。
4. **采纳落稿与章末小剧场。** 点击采纳写入正式 `.md` 正文并自动封章记账；章末同步附带独立的「作者有话说 / 角色小剧场」双页签互动卡片，方便复制到连载平台，且绝不混入正文文件。

---

## 手改顺延与精修工作台

| 一键加狠爽点与重铸断章钩子 | 手改自动落盘与剧情偏离一键顺延 |
| --- | --- |
| ![第一章预览卡：实字数统计、钩子评级以及一键打脸加狠与换结尾钩子按钮](docs/readme/chapter-boost-preview.png) | ![在 CodeMirror 6 手改章末走向后切换下一章，自动弹出剧情偏离提醒与一键顺延调整后续分场按钮](docs/readme/handedit-drift-cascade.png) |

- **尾段微创加爽与换钩。** 草稿预览卡实时展示网文实字数与章末钩子评级。觉得前半章铺垫到位但结尾不够炸，直接点 **「🔥 打脸再拉狠一点」** 或 **「🪝 换个更炸的结尾钩子」**，只重铸后段并自动去重缝合，无需整章推倒重来。
- **离开自动保存，手改即顺延。** 在 `CodeMirror 6` 正文中亲手改写章末剧情后，哪怕忘了按 `Cmd+S` 直接点进下一章，执笔也会先自动落盘并重校前章动态账本，再弹出「⚠️ 剧情偏离提醒」，一键把你的手改走向顺延写进后续待写分场与空章标题。
- **半截旧书一键接管。** 打开电脑上已经写了三章、十章的本地书稿，总导演会通读既有正文与设定，自动反推当前卷级弧光、即时种入结构化 `Lorebook` 设定卡，并把后续 3 章分场直接排好。

除总导演主航道外，所有题材（悬疑、现实、历史、科幻、奇幻等）都可以随时调用右侧伴写与深度审稿工具：

| 创作场景 | 对应工具与能力 |
| --- | --- |
| **只想改一段话，且必须保住某句金句** | 圈选原文呼出选区浮条「返修选区」，在「必留原句」中锁定台词，逐段对照 Diff 差异后再采纳；同一句重复出现时仅修改所选位置。 |
| **拿不准这场戏用哪种节奏写** | 使用「试两种写法」或「赛马审稿 · A/B」同场生成两版对比，支持左右互换盲读，甚至保留 A 稿开头与 B 稿结尾「合写新稿」。 |
| **想贴合自己的笔风，或对照前章细节** | 打开「分屏参考」边读前章边改当前段；在左下角「个人文风 · 从样章提取」导入自己的样章，伴写自动沿用句式节奏与用词习惯。 |
| **改掉一件关键道具，怕牵连前面伏笔** | 在「大纲矩阵」调整情节线交汇点，在「因果热力」预演改动影响（区分明确关联与待核推断），点原文引用直达对应段落。 |
| **发布前查漏洞与防剧透体检** | 开启「读者团盲测」与「连续性审校」回查前文依据；需要硬核推演时再按需开启「专业透镜」（科技推演、社会演化、悬疑线索、角色认知），不用即关。 |

---

## 技术架构

执笔基于 **Electron ≥ 38 + TypeScript strict + 纯 ESM** 构建，采用三进程四边界隔离与单书专属 `MessagePort` 通道。下图完整展示 5 大运行域、原子写盘状态机、四重确定性出站防火墙、`①`–`⑨` 全链路闭环与跨厂商双核路由：**青玉色**代表本地书稿真源与原子写盘（零云端请求），**暖金色**代表总导演编排与双核流式链路（对正式稿只读），**赤金虚线**代表 `safeStorage` 凭据与书外恢复隔离边界。点击可放大查看[3040px 架构原图](docs/readme/architecture.png)。

[![执笔 Zhibi · 四界隔离与双核模型桌面架构](docs/readme/architecture.png)](docs/readme/architecture.png)

### 工作区包划分

| 工作区包 | 职责边界 | 核心入口 |
| --- | --- | --- |
| `@zhibi/desktop` | Electron 主进程、Preload 最小桥、React 19 + CodeMirror 6 渲染工作台、单书 UtilityProcess 引擎 | [`apps/desktop/src/main/index.ts`](apps/desktop/src/main/index.ts) · [`DirectorWorkbench.tsx`](apps/desktop/src/renderer/DirectorWorkbench.tsx) · [`StudioDesk.tsx`](apps/desktop/src/renderer/StudioDesk.tsx) |
| `@zhibi/book` | `formatVersion: 1` 本地 `Markdown + YAML` 书库、APFS `rename-swap` 原子写盘、书外恢复日志与 Worker 全文检索 | [`save.ts`](packages/zhibi-book/src/save.ts) · [`search-worker.ts`](packages/zhibi-book/src/search-worker.ts) · [`search-index.ts`](packages/zhibi-book/src/search-index.ts) |
| `@zhibi/narrative` | 确定性 `W / R / POV` 三态叙事投影、`%%` 私有备注剥离、8 源盲读防泄密门禁与 5,500 字预算 `Lorebook` 选择器 | [`compile.ts`](packages/zhibi-narrative/src/compile.ts) · [`visibility.ts`](packages/zhibi-narrative/src/visibility.ts) · [`lorebook.ts`](packages/zhibi-narrative/src/lorebook.ts) |
| `@zhibi/cloud` | 基于锁定版本 [`@earendil-works/pi-ai@1.8.0`](packages/zhibi-cloud/package.json) 的无状态流式传输层、公网 DNS SSRF 守卫、双模型协议与代理适配 | [`packages/zhibi-cloud/src/index.ts`](packages/zhibi-cloud/src/index.ts) · [`transport.ts`](packages/zhibi-cloud/src/transport.ts) |
| `@zhibi/engine` | 共享工作区契约与早期核心试验模块 | [`packages/zhibi-engine/src`](packages/zhibi-engine/src) |

### 四条核心工程不变量

1. **三进程隔离与单书专属端口。** [主进程](apps/desktop/src/main/index.ts)只负责目录准入与 `safeStorage` 密钥托管，不解析书稿正文；[Preload](apps/desktop/src/preload/index.ts) 只暴露固定能力桥。每次开书，[工作进程入口](apps/desktop/src/utility/engine-entry.ts)挂载独立书实例，通过[单书端口](apps/desktop/src/utility/studio-port.ts)隔离处理书稿读写与创作会话消息。
2. **总导演编排与双时态封章记忆。** [总导演引擎](apps/desktop/src/utility/webnovel-director.ts)负责拆书基因、活蓝图、4 幕两段式成章与手改顺延调纲；[创作会话](apps/desktop/src/utility/studio-session.ts)管理讨论、试写与审校版本；每次落稿后由[封章记忆官](apps/desktop/src/utility/chapter-seal.ts)折叠动态状态与倒计时账本，并通过 `validFrom` / `validTo` 归档历史设定。
3. **四重出站防火墙与跨厂商双核路由。** 创作会话对正式书稿严格只读，[材料组织器](apps/desktop/src/utility/studio-materials.ts)经由[叙事编译器](packages/zhibi-narrative/src/compile.ts)逐轮核对故事时点、读者进度、视角可见性与 `%%` 私有暗线，连同模型请求补查的原句也一并受检；随后由[云端适配层](packages/zhibi-cloud/src/index.ts)流式发往主脑或快笔模型。
4. **作者唯一落稿权与原子持久回执。** 讨论、预览与顺延都不改正式文件；作者在[正文编辑器](apps/desktop/src/renderer/ChapterEditor.tsx)采纳后，由[保存队列](apps/desktop/src/renderer/chapter-session.ts)交[文件仓](packages/zhibi-book/src/save.ts)按原始整文件哈希比对并以原生 `rename-swap` 原子写盘，[采纳记录](apps/desktop/src/utility/studio-adoption.ts)绑定具体稿版与磁盘回执——只有匹配当前编辑序号的耐久回执返回，界面才显示「已保存」。

---

## 书稿与备份

一本书就是一个干净的本地文件夹，文件名可自由命名，内部通过文件头章节 ID 保持身份稳定：

```text
退婚现场-我能看见全城倒霉倒计时/
├── outline.yaml                      书名、卷序、伏笔与章目清单
├── manuscript/
│   └── v_1/
│       ├── 001-婚戒摔进拆表盘.md       标准 Markdown 正文（frontmatter 记章节 ID 与顺序）
│       └── 002-三百万的支票.md
├── codex/
│   └── e_chenmo.yaml                 人物/组织/道具设定、Lorebook 触发词与 validFrom/validTo 事实
├── styles.yaml                       可选的个人文风样章与写作约束
└── .zhibi/cache/index.sqlite         可随时删除重建的本地检索缓存
```

- **备份正式作品**：保留 `outline.yaml`、`manuscript/`、`codex/` 和 `styles.yaml` 即可。使用 Git 管理长篇书稿时，直接将 `.zhibi/cache/` 加入 `.gitignore`。
- **会话态与书外恢复隔离**：总导演活蓝图、动态状态账本、候选草稿与审校历史保存在本机 `userData/studio/`，异常退出时的未落盘恢复稿保存在书外的 `userData/recovery/`，按书目录与书 ID 严格隔离，不会污染书稿目录。详见[文件归属](docs/architecture/HARNESS_ARCHITECTURE.md#21-文件归属)。

---

## 开发与验证

先按[环境要求与快速启动](#环境要求与快速启动)完成桌面端构建，再在仓库根目录运行静态类型检查与契约测试：

```sh
pnpm typecheck
pnpm test
```

若需在后台静默执行 Electron 实窗验收而不抢占当前桌面焦点与鼠标，可在启动测试脚本时传入 `ZHIBI_SILENT_MODE=hidden`。长书前台性能与 macOS 原生中文输入法组字验收有独立条件，详见验收文档。

- **架构与产品契约**：[架构宪章 v5.1](docs/architecture/HARNESS_ARCHITECTURE.md) · [从候选到正式稿](docs/architecture/HARNESS_ARCHITECTURE.md#14-从候选到正式稿) · [推演材料的出站边界](docs/architecture/HARNESS_ARCHITECTURE.md#45-推演材料的出站边界) · [全题材与专业能力](docs/architecture/HARNESS_ARCHITECTURE.md#全题材与专业能力)
- **当前状态与验证记录**：[验收标准](docs/CURRENT.md#验收标准) · [代码导航](docs/CURRENT.md#代码导航) · [独立审计与实连记录](docs/CURRENT.md#目标-18-实连试用与交互审计)

---

## 许可协议

执笔采用 **Apache License 2.0 附加 Commons Clause v1.0**（源码可用、禁止商业化售卖软件），完整条款见 [LICENSE](LICENSE)。

- **允许**：免费下载、日常使用、阅读源码、本地修改及参与社区贡献。**作者使用执笔创作的小说正文、大纲与设定版权 100% 归作者本人所有**，商业连载、签约与出版不受任何限制。
- **禁止软件商业化**：未经版权方书面授权，严禁将执笔（或其修改衍生版）打包售卖、提供付费托管 / SaaS 服务、套壳收费分发，或围绕本软件主体功能向第三方提供收费商业服务。
