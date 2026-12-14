# ![执笔 Zhibi · 中文小说创作工作台](docs/readme/zhibi.svg)

[快速启动](#环境要求与快速启动) · [写第一章](#写第一章) · [续写](#从一个场面写到下一章) · [技术架构](#技术架构) · [书稿备份](#书稿与备份)

**执笔是一款本地优先的中文小说桌面应用。** 可以离线手写，也可以给 AI 几句话起草整章。你能在同一本书里讨论走向、比较写法、圈选一句返修。正文按章保存为 Markdown，AI 候选稿由你决定是否采用。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/companion-night.png">
  <img src="docs/readme/companion-day.png" width="100%" alt="执笔伴写界面。左侧是《没取的相片》的卷章目录，中间选中父亲接电话时的动作，右侧输入精修要求。">
</picture>

*《没取的相片》中的一处精修。选中父亲接电话时的动作，告诉伴写「保留这两声。让父亲的沉默再长一点，别替他解释。」*

## 环境要求与快速启动

当前桌面验收平台为 **macOS**。从源码启动需要 Node.js `>= 22.19.0`、pnpm `>= 10` 和可用的 C 编译器。macOS 构建会用 `cc` 编译[文件保存辅助程序](packages/zhibi-book/scripts/build-native.mjs)。

```sh
git clone https://github.com/yaoziyaoguai/zhibi.git
cd zhibi
pnpm install
pnpm --filter @zhibi/desktop build
pnpm --filter @zhibi/desktop start
```

启动后会打开 Electron 窗口，无需另开本地服务。首次体验可以直接点 **「带我写第一章」**。已有执笔书稿，点「打开已有书」并选择包含 `outline.yaml` 的书目录。

### 使用 AI 时再配置模型

打开「模型档案」，在独立窗口选择 OpenAI、Anthropic 或自定义 HTTPS 兼容网关，填写模型和自己的 API 密钥。回到工作台后选择这份档案。兼容网关填写 API 基址，例如 `https://gateway.example/v1`。

发送前可以点「预览取材」，检查本轮会带入哪些原句、决定和设定。**「已启用」是档案状态**，执笔在实际发送时才核验凭据与连接。在线生成可能产生服务商费用。建书、手写、自动保存和索引都不会调用模型。

<details>
<summary>OpenAI 档案的推理与代理选项</summary>

执笔为 `gpt-6.2-sol` 提供 `MAX` 推理选项，生成与查据走 Responses API。单次输出上限包含推理和可见正文。具体路由见[档案策略](apps/desktop/src/main/profile-policy.ts)与[传输适配](packages/zhibi-cloud/src/transport.ts)。

OpenAI 官方连接可沿用启动环境中无认证的本机 `HTTPS_PROXY` 隧道，并遵循 `NO_PROXY`。这条路径要求运行时支持 HTTPS Agent 的代理选项，适用于 Node.js 22.21 及以上的 22.x，或 24.5 及以上版本。

</details>

## 写第一章

> 搬迁前夜，小越在母亲留下的照相馆里找到一张没有人来取的照片。照片中的他还没出生。

| 先把想法写下来 | 在正式稿里写出变化 |
| --- | --- |
| ![首章引导的想法页，已填入照相馆的故事](docs/readme/idea.png) | ![手写引导的第二步，作者写下照片背面取件人一栏竟是小越的名字](docs/readme/first-chapter.png) |

1. **写下想法。** 可以用上面两句话，也可以点「试填示例」再改成自己的故事。点「选保存位置」时，想法仍留在本机。
2. **建书。** 起个书名，选一个空文件夹，点「新建一本书」。刚才的想法会带到工作台。
3. **起草。** 点「我自己写」，跟着提示写开头、变化和收尾。想让 AI 起草，选「写成整章」，预览后发送。读完候选，满意时点「采用为新章」，再亲手改一句。
4. **定稿。** 等正文保存后点「完成第一章」。完成卡会显示这一章的文件位置。以后可以从卷章目录回读，或点「写下一章」。

想跳过练习，可以直接从书架新建或打开书。需要帮助时，点顶部的「新手引导」。

## 从一个场面写到下一章

下面用《修表摊》试一次。题材、视角和写法都可以直接写进指令。

> 妹妹要卖掉母亲留下的修表摊。姐姐来赎一块每天慢八分钟的表。用妹妹的第一人称，让我看见她舍不得，别替她解释。

### 先选走向，再试两种写法

在「聊一个主题」里让 AI 给出两个后果不同的走向。点「选择此方向」后，可以在「方向」里更正前提、补上人物要付的代价。想直接看整章，可以点「讨论并起草」。

点「试两种写法」，看同一次还价怎么写。左稿让姐妹争工钱，右稿让妹妹一遍遍数螺丝。交换左右再读，选中一句保留，也可以两份都不要。

![同场试写。两栏对照姐妹还价的不同写法，下方可以填写反馈和必留原句](docs/readme/audition.png)

### 留一句，改一处

把「这表走得比你准。」填入「必留原句」。读到不满意的段落时，圈选原文，点「返修选区」，只提一个具体要求。

> 别写她心虚。让她低头数找零，数到第三遍还多给了一枚。

对照差异后再采用。若同一句话在文中出现两次，可以回看所选位置，只改指定的那一处。

### 重开后只说「继续」

假设你在正式稿里把「姐姐取走表」改成了「姐姐把表留在柜台，只拿走当票。」保存并重开这本书，点「写下一章」，输入「继续」。展开「接续依据」就能核对这次引用的是哪一句。

![重开《修表摊》后，接续依据显示姐姐只拿走当票。可打开原句、指定起点或取消带入](docs/readme/continuation.png)

点「从这句接」可以指定起点。点「不带入」会从本轮材料中移除该句。自动取材会按故事时点和人物视角筛选，若缺了想接的动作，可以在指令里补一句现场描写。

*截图来自 Electron 实窗和虚构样书。《修表摊》使用本地受控响应演示交互，实际文稿随模型和指令而变。*

## 工作台

| 写作时遇到的问题 | 可以这样做 |
| --- | --- |
| 两条情节线应该在哪一章相交？ | 打开「大纲矩阵」，按章节对照人物选择与后果，改选一条线，调整场景顺序后交给指定章。 |
| 想看前章，又怕丢掉正在改的句子？ | 圈选正文后打开「分屏参考」。回到「伴写」做对白精修、五感扩写、去套话或按个人文风改写。 |
| 换掉一件道具，会影响哪些伏笔？ | 在「因果热力」里预演改动，区分明确关联和待核推断。点原句回到该段，再决定改哪一处。 |
| 喜欢 A 稿的开头和 B 稿的结尾？ | 点「赛马审稿 · A/B」，选定两稿后「合写新稿」。用盲读看读感，用连续性审校回查前文依据。 |

**任何题材都可以用自然语言创作。** 例如「按我写的家规，养女能不能替父亲执礼？给我两个后果不同的走向。」需要时再在「专业辅助」中组合科技推演、社会演化、悬疑线索或角色认知。选「本次不用」即可关闭。科幻只是其中一种用法。

## 技术架构

执笔基于 Electron，使用 TypeScript 严格模式和 ESM。React 19 负责[工作台](apps/desktop/src/renderer/StudioDesk.tsx)，CodeMirror 6 负责正文编辑。模型适配封装在 `@zhibi/cloud` 中，依赖 [`@earendil-works/pi-ai` 1.8.0](packages/zhibi-cloud/package.json)。

每次打开一本书，主进程会为写作窗口和当前书的工作进程建立专属消息端口。图中**青色**表示书稿读写与检索，**金色**表示创作请求和模型响应。点击可查看[架构原图](docs/readme/architecture.svg)。

[![桌面架构。写作窗口通过单书端口与工作进程通信，创作会话只读书稿，经叙事检查后调用模型。文件仓负责正式保存。](docs/readme/architecture.svg)](docs/readme/architecture.svg)

1. **开书。** [主进程](apps/desktop/src/main/index.ts)管理书库和受信档案，[Preload](apps/desktop/src/preload/index.ts)向窗口提供固定操作入口。[工作进程](apps/desktop/src/utility/engine-entry.ts)识别并挂载当前书，通过[单书端口](apps/desktop/src/utility/studio-port.ts)分别处理书稿和创作消息。
2. **查前文。** [索引线程](packages/zhibi-book/src/search-worker.ts)异步更新 SQLite。[检索接口](packages/zhibi-book/src/search-index.ts)返回原句、文件版本和出处，供创作会话核对。
3. **生成候选。** [创作会话](apps/desktop/src/utility/studio-session.ts)固定目标章、前提和稿版，再[组织材料](apps/desktop/src/utility/studio-materials.ts)。[叙事模块](packages/zhibi-narrative/src/compile.ts)按故事时点、读者进度和人物视角逐轮筛选，包括模型要求补查的原句。[云端适配器](packages/zhibi-cloud/src/index.ts)只发送获准内容，流式返回结果。
4. **采用并保存。** 创作会话对正式书稿只读。作者采用后，[正文编辑器](apps/desktop/src/renderer/ChapterEditor.tsx)应用变更，[保存队列](apps/desktop/src/renderer/chapter-session.ts)交给[文件仓](packages/zhibi-book/src/save.ts)核对原文件哈希并写盘。[采纳记录](apps/desktop/src/utility/studio-adoption.ts)关联具体稿版和保存结果。只有回执与当前编辑序号相符，界面才显示「已保存」。

模型密钥由主进程通过 `safeStorage` 托管。工作进程经私有通道取得本次档案，明文密钥不会进入写作窗口、环境变量或书目录。详见[模型档案](apps/desktop/src/main/profile-store.ts)和[请求边界](docs/architecture/HARNESS_ARCHITECTURE.md#45-推演材料的出站边界)。

## 书稿与备份

一本书对应一个文件夹。下面以《没取的相片》为例，实际文件名可以和章题不同。

```text
没取的相片/
├── outline.yaml                   书名、卷序和伏笔
├── manuscript/
│   └── v_1/
│       ├── 招牌拆掉以前.md         正文，文件头记录章节 ID 与顺序
│       └── 夹在字典里的夏天.md
├── codex/
│   └── e_xiaoyue.yaml             人物或设定及已确认的事实
├── styles.yaml                    可选的文风要求和样章引用
└── .zhibi/cache/index.sqlite       可重建的检索缓存
```

**备份正式作品**时保留 `outline.yaml`、`manuscript/`、`codex/` 和已有的 `styles.yaml`。用 Git 管理书稿时可以忽略 `.zhibi/cache/`。

**主题、候选和历史版本**保存在应用本机的 `userData/studio/`，待恢复的正文另存在 `userData/recovery/`。它们按书的实际目录和书 ID 隔离。单独复制书文件夹不会迁移这些记录。详见[文件归属](docs/architecture/HARNESS_ARCHITECTURE.md#21-文件归属)。

## 开发与验证

先按[快速启动](#环境要求与快速启动)构建桌面应用，再在仓库根目录运行以下命令。

```sh
pnpm typecheck
pnpm test
```

实窗测试会打开 Electron 并切换焦点。长书性能与原生中文组字有独立的验证条件，见[当前验收记录](docs/CURRENT.md#验收标准)。

- [架构与创作契约 v5.1](docs/architecture/HARNESS_ARCHITECTURE.md) · [从候选到正式稿](docs/architecture/HARNESS_ARCHITECTURE.md#14-从候选到正式稿) · [全题材与专业能力](docs/architecture/HARNESS_ARCHITECTURE.md#全题材与专业能力)
- [首章实操与本地验证](docs/CURRENT.md#目标-18-提交前试用) · [真实模型试用记录](docs/CURRENT.md#目标-18-实连试用与交互审计) · [待验证事项](docs/CURRENT.md#下一步)
- [早期引擎试验](packages/zhibi-engine/src) · [归档交互原型](docs/prototypes/zhibi-flagship-studio.html) · [原型与桌面实现的差异](docs/CURRENT.md#原型与接口复核)
