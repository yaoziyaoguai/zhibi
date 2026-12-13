# 执笔（Zhibi）

执笔是面向全题材中文小说创作的本地优先 AI 协作工作台，采用云端自带密钥（BYOK）。作者可以用几句话起一整章，围绕一个主题持续讨论，比较、编辑和返修候选稿，选定正式稿后续写下一章。书保存在本地文件夹，正文是 Markdown。

## 通用创作与专业能力

不用先选题材。可以直接说「家祭那天，养女能不能替父亲执礼？按我写的家规想两个会有不同后果的走向」，也可以让 AI 用她的第一人称写一章。没有专用预设的题材，同样可以用自己的话提出规则、写法或审稿要求。

[专业辅助](docs/architecture/HARNESS_ARCHITECTURE.md#全题材与专业能力)随本次任务选用。科幻推演是其中一种。例如，讨论一项新能源技术会怎样影响两代人的职业和家庭，再把代价写成悬疑线索。在「取材设置」中可组合科技推演、社会演化、悬疑线索和角色认知，也可选「本次不用」。讨论和假设留在本机主题，作者确认事实后才写入实体文件。

可以点「选择此方向」调整场景，也可以把选择和要求一次写进指令，点「讨论并起草」。阅读候选时能手改、比较版本、要求盲读或连续性审校，再决定采用哪版。

## 从脑洞到定稿

| 想做什么 | 在工作台里怎样操作 |
| --- | --- |
| 给几条剧情线排顺序 | 点「大纲矩阵」，输入脑洞，选定一章。改一条线的人物选择和后果，调整场景顺序，核对目标再保存。可从「主题记录」找回原安排和各次修订。 |
| 拿前文对照着写 | 在正式稿或候选里圈选几个字，点「分屏参考」读另一章。回到当前稿，在正式稿点「精修选区」，在候选点「返修选区」。可选对白、五感、去套话或个人文风。查看差异后可以继续改、舍弃或采用。 |
| 改设定前先查影响 | 打开「因果热力」，选择人物、道具或伏笔，输入拟改内容。对照明确关联和待核推断，点原句回到该段。预演不写书，采纳局部修改只替换选区。 |
| 比较两种写法 | 在候选上点「另写一版」和「赛马审稿 · A/B」，选定两版后点「合写新稿」，说明各取哪部分。选旧稿审改时默认沿用当时的决定。盲读看读感，连续性审校可回查依据。 |

在「方向」中核对和更正作者前提。准备发送时展开「预览取材」，检查视角、已选场景和获准原句。采用后若又手改了正式稿，等保存完成，再从正式稿写下一章。换作品或换主题时，按本次任务重新选材料。

本机受控验收、真实模型实连和作者留稿判断分别见[当前验收记录](docs/CURRENT.md#验收标准)。[联合复核](docs/CURRENT.md#联合复核与交接) · [通用两章与家书](docs/architecture/HARNESS_ARCHITECTURE.md#两章创作验收) · [栖港样书](docs/architecture/HARNESS_ARCHITECTURE.md#科幻与悬疑组合验收)

## 目录结构

- [桌面应用](apps/desktop/src) 包含 Electron Main、Preload、utility 与 React / CodeMirror 6 窗口。
- [书文件与检索](packages/zhibi-book/src) 负责 MD/YAML 读写、章节保存恢复、单书端口和独立 Worker 中的派生索引。
- [叙事取材](packages/zhibi-narrative/src) 用正式原句、世界时点、读者位置与 POV 知情编译每一轮模型请求。
- [云端适配](packages/zhibi-cloud/src) 连接商业云和兼容网关，处理流式文字、查据回合、停止原因与用量。
- [早期引擎试验](packages/zhibi-engine/src) 保留导演、文风、原句定位与云适配样例。
- [当前开发记录](docs/CURRENT.md) 记录工作台实窗证据和真实模型实连的验收状态。
- [v5.1 架构与工作台](docs/architecture/HARNESS_ARCHITECTURE.md) 说明[模块和接口](docs/architecture/HARNESS_ARCHITECTURE.md#一模块与权力边界)、[采纳与落稿](docs/architecture/HARNESS_ARCHITECTURE.md#14-从候选到正式稿)及[两章创作验收](docs/architecture/HARNESS_ARCHITECTURE.md#两章创作验收)。[归档原型](docs/prototypes/zhibi-flagship-studio.html)使用预置文本，交互限制与复核结果见[当前记录](docs/CURRENT.md#原型与接口复核)。

## 环境要求与快速启动

- Node.js `>= 22.19.0`、`pnpm >= 10`。当前桌面验收平台为 macOS。

```sh
# 1. 安装依赖
pnpm install

# 2. 构建与验证
pnpm --filter @zhibi/desktop build
pnpm typecheck
pnpm test

# 3. 启动桌面工作台
pnpm --filter @zhibi/desktop start
```

打开或新建一本书后，点「写成整章」可直接输入创意，也可先点「聊一个主题」。第一次发送可从指令区打开「模型设置」，在独立窗口配置 OpenAI、Anthropic 或自定义 HTTPS 兼容网关。OpenAI 档案填 `gpt-6.2-sol` 后可选 `MAX`，查据和生成经 OpenAI Responses API。单次输出上限合计推理和可见正文。兼容端点填写 API 基址，例如 `https://gateway.example/v1`。配置完成后返回工作台，选择档案并发送。

OpenAI 官方连接可沿用启动环境里无认证的本机 `HTTPS_PROXY` 隧道，并遵循 `NO_PROXY`。此路由由支持该选项的 Node.js HTTPS Agent 建立，要求 Node 22.21+ 或 24.5+。

生成期间可以停止。完稿后可以手改、另写一版、比较、审稿或返修选区。明确采用后由 CM6 和正式保存队列落稿。重开原书，点「写下一章」可预览本轮接续的正式原句。正文与设定在书目录内，主题和候选留在独立的 `userData/studio/`，派生索引可重建。
