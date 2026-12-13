# AGENTS.md — 执笔（Zhibi）工程协作入口

## 当前权威入口

- **进度、证据和下一步**　[当前记录](docs/CURRENT.md) · [目标 17 的修复和证据](docs/CURRENT.md#目标-17-联合审计与修复)。本机唯一执行包在 `.project-workflow/m1-4-m1-5-execution.md`。目标 18 的新增范围见「一句话到两章」，既有六项、四入口与 A–E 保持回归。产品契约以宪章为准。
- **M1 架构与 Harness 工程宪章（v5.1，方案 B）**　[创作工作台](docs/architecture/HARNESS_ARCHITECTURE.md#创作工作台与原型定型) · [架构图](docs/architecture/HARNESS_ARCHITECTURE.md#11-架构图) · [创作会话](docs/architecture/HARNESS_ARCHITECTURE.md#12-创作会话契约) · [运行事件](docs/architecture/HARNESS_ARCHITECTURE.md#13-单书端口与运行事件) · [采纳](docs/architecture/HARNESS_ARCHITECTURE.md#14-从候选到正式稿)
- **仓库增量归属规则**：[devco-repository.json](devco-repository.json)
- **原始交互原型（只读归档）**　[大纲矩阵、沉浸写作、因果热力与赛马审稿](docs/prototypes/zhibi-flagship-studio.html)。交付深度见[通用两章与家书验收](docs/architecture/HARNESS_ARCHITECTURE.md#两章创作验收)和[科幻与悬疑组合验收](docs/architecture/HARNESS_ARCHITECTURE.md#科幻与悬疑组合验收)。

## 硬性工程约束

- **产品交付**　执笔面向全题材中文小说创作。从几句话或主题讨论生成完整章稿，作者可编辑、比较、审稿、返修、采用并在冷重开后继续下一章。M1.4 与 M1.5 一次修完六项问题，补齐四个创作入口，在同一最终构建联合复验 A–E。原生输入与长书前台证据独立补验。
- **玩法与题材**　多线大纲可改选并交给指定章。分屏参考保住选区，支持对白精修、五感扩写、去套话和个人文风。因果热力从人物、设定和伏笔回查受影响段落并可单处返修。赛马支持合写、盲读与有依据的连续性审稿。[专业能力](docs/architecture/HARNESS_ARCHITECTURE.md#全题材与专业能力)按任务组合和关闭。科幻是其中一种，场景 E 必验。任何题材都可用自然语言提出要求，无需预设或给全书分类。
- **专业任务边界**　共用 `discuss / draft / revise / review` 与同一取材、版本、运行和采纳链。保留科技推演、社会演化、悬疑线索和角色认知。科学判断区分常识、外推、假设与待查。未启用的方法不强加提示或结果格式。保留[栖港实窗](apps/desktop/test/m1-5.science.acceptance.test.ts)与[专业辅助选择和撤回](apps/desktop/test/studio-thread.desktop.test.ts)，补无预设题材和切回普通作品的对照。
- **运行时**　Node.js `>= 22.19.0`、Electron `>= 38`、纯 ESM（`"type": "module"`）、TypeScript strict。精确锁定 `@earendil-works/pi-ai@1.8.0`。
- **开书与真源**　`outline.yaml`、章节 Markdown、实体 YAML 和可选 `styles.yaml` 是作者真源，`.zhibi/cache/index.sqlite` 可重建。`openBook(existing)` 先识别目录，存在 `.zhibi/state.db` 时优先只读诊断，不连接旧库，保全原件及已有 WAL 旁文件。仅挂载清单有效且书卷身份明确的 v1 书。疑似缺库的 v4 投影、根清单缺失或损坏、格式或版本未知、归属不明时只读诊断。查询壳状态不得挂载或初始化书，重开与重连须重新识别。
- **新建书**　`openBook(new)` 只接受作者明确指定的尚不存在的目录、空目录，或仅含 `.git` 元数据项、普通文件 `.gitignore`、`.DS_Store` 的目录。允许项可任意组合并须原样保留，有其他条目即在写入前拒绝。
- **文件身份与冲突**　仅登记书根内约定层级的普通作者文件。隐藏、临时文件不参与身份发现。章 ID 来自章头，阅读顺序取卷序与卷内 `order`。改名保留 ID，跨卷后按目标卷检查顺序。孤儿卷只读且不入阅读顺序，其中可确定的章 ID 仍参与全书查重。重 ID 时列出全部路径，暂停按该 ID 读写。同卷仅 `order` 重复时仍可按唯一 ID 独立读写，暂停依赖该先后的操作。实体文件名须与内部 ID 相符，冲突或损坏的设定待复核，独立章节仍可用。
- **诊断预览**　`read({diagnosticPath})` 只读预览当前挂载的 `list` 已列出的异常 MD/YAML 原件。读取时复核书根及链接边界，越界链接只报路径。正文保存只接受章 ID。
- **M1.1 桌面验收**　真实窗口已验证开书与重开、零挂载与切书重连、冲突预览及旧特权桥隔离，并核对了克隆书的路径与原始字节。后续回归保留这些边界。[M1.1 真实桌面验收](docs/architecture/HARNESS_ARCHITECTURE.md#m11-真实桌面验收)
- **模块与进程**　Main 管书库、端口与受信凭据入口。当前单书端口已接文件、恢复及受控 `find`。桌面层在同一端口分流书操作与创作消息，utility 装配创作会话。书操作一问一答，运行增量和终态按挂载、主题与运行归属。旧内核和旧特权桥保持隔离。文件仓负责正式落盘，独立 Worker 更新索引。
- **创作记录与采纳**　主题、决定、候选和意见留在书外 `userData/studio/`，与正式稿、恢复稿和索引分开。任务固定有效前提、决定、目标和范围。旧稿审改默认沿用自身决定，明确改选才换，记录与实际使用一致。合写按面板标明候选 A/B，正式基稿单列，保留双亲。切章不改目标，讨论与比较不落正文。只有作者采纳并经 CM6 与匹配的书仓耐久回执才算落稿。空章创建、预览和 `flush()` 布尔值均不算。
- **正文与恢复**　作者握有唯一落稿权。应用内正文输入、采纳和撤销由 CM6 完成，坐标为去掉文件头、统一 LF 后的正文 UTF-16 半开区间。单章保存以原始整文件哈希为基线。只有与当前编辑序号相符的耐久回执才可显示“已保存”。外改冲突须保全基版、本地稿与磁盘稿。恢复稿存于书目录外的 `userData/recovery/`。
- **叙事与出站**　创作会话只读正式书稿，续章以最新正式原句与已确认事实为准。追溯作者前提及更正、撤回。按 W、R、POV 逐轮复核检索、旧讨论、选项、工具与缓存。明确叙述人称和视角。区分可操作的稿版与一般引用。普通讨论后才要求保密、无卡跨视角、关闭辅助时仍受[出站约束](docs/architecture/HARNESS_ARCHITECTURE.md#45-推演材料的出站边界)。私有或未揭示事实不得出站。事实由作者确认，写章无需封章，跨书复用须由作者选择。
- **云端密钥**　仅支持商业云模型与自定义 OpenAI-compat 在线网关。Main 通过受信本机入口录入凭据，以 `safeStorage` 托管，拒绝 `basic_text`。utility 经私有通道取得同一档案绑定的端点、模型与凭据。明文不得进入写作 Renderer、`process.env` 或书目录。自动保存与索引不触发云端请求。
- **联合验收**　受控响应根据生产适配器序列化的实际请求作答，缺前提、串稿、泄底须能检出。A 直写续章与 B3 同书进入 C 分别留证，D 补无卡对照，E 两条起草路径均验首轮与非空工具续轮。旧报告、受控实窗、各通道授权实连与 M1.6 作者留稿判断分列。无实连授权继续本地交付，不代签。
- **代码纪律**　在 IPC、文件、模型输出、SQLite 行等外部边界校验与收敛类型，内部信任静态契约，禁止静默兜底。

## 常用命令

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm --filter @zhibi/desktop build
pnpm --filter @zhibi/desktop start
```
