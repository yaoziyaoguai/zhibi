---
{
  "workflow": "dev_co",
  "schema": 1,
  "phase": "deliver",
  "status": "needs-user",
  "goal_revision": 18,
  "environment": "macOS 15.5 arm64，APFS disk3s1，Electron 45.7.0。实窗使用仓库外虚构样书及独立 userData，离线回读副本在本轮隔离目录。Apple 简体拼音父输入源未启用。",
  "verification": {
    "level": "integration",
    "reason": "二轮同类产品深度调研驱动的 AI 原生架构升级（前缀缓存金字塔、双时态 Lorebook、封章记忆官、深度精写内循环、角色推演、CM6 原位多段 Hunk Diff、行内批注浮卡、一键直发与伏笔节奏雷达）+ 5 路原生并发实施 + 主协调官独立源码与 de-slop 终审：最新统一构建通过 pnpm -r build、pnpm typecheck、repository_check（m1-a）、5 包快速契约 48 文件 995/995（@zhibi/book 119/119、@zhibi/narrative 159/159、@zhibi/cloud 127/127、@zhibi/engine 7/7、@zhibi/desktop 31 组 583/583），以及同一最终构建严格串行一次通过的 4 套 Electron 实窗验收 21/21（audit-experience 3/3、m1-5 6/6、m1-5.science 4/4、workbench 8/8，零失败零重跑）。apps/desktop/src/main 与 preload 零改动；本轮改动尚未提交/推送，商业云官方端点实连、macOS 原生中文输入法专项及作者本人留稿体验待验。",
    "freshness": "content",
    "repository_policy": "devco-repository.json",
    "repository_scope": "m1-a",
    "inputs": [
      "package.json",
      "pnpm-workspace.yaml",
      "pnpm-lock.yaml",
      "tsconfig.base.json",
      "devco-repository.json",
      "packages",
      "apps/desktop",
      "docs/architecture/HARNESS_ARCHITECTURE.md"
    ],
    "checks": [
      {
        "id": "typecheck",
        "argv": ["pnpm", "typecheck"],
        "cost": "local",
        "timeout_seconds": 120
      },
      {
        "id": "desktop-build",
        "argv": ["pnpm", "--filter", "@zhibi/desktop", "build"],
        "cost": "local",
        "timeout_seconds": 180
      },
      {
        "id": "workspace-test",
        "argv": ["pnpm", "test"],
        "cost": "local",
        "timeout_seconds": 600
      },
      {
        "id": "repository-check",
        "argv": ["sh", "-c", "exec python3 \"$HOME/.codex/skills/dev_co/scripts/repository_check.py\" check --root . --scope m1-a"],
        "cost": "local",
        "timeout_seconds": 60
      }
    ]
  }
}
---

# 当前开发记录（执笔 Zhibi）

## 本轮目标

### 新窗口交接

**2026-12-29 · 爆款网文总导演「五大深水区」Swarm 并发全量落地与零抢焦点实连终验**　在 100x 总导演工坊基线之上，经契约先行冻结（Wave 0）+ 原生 Swarm 双路隔离实施（Wave 1：`director-engine` + `director-ui`）+ 主协调官集成审查与全仓验收（Wave 2），按重要度一次性打通 5 块长篇连载深水区能力（全程 `apps/desktop/src/main`、`apps/desktop/src/preload`、`apps/desktop/src/renderer/styles.css` **零改动**，本机真实 `shell-config.json` 零改动，尚未 `git commit / push`）：
- **P0 · 动态数值与时间演进账本（`webnovel-director-contract.ts` / `chapter-seal.ts` / `director-codex-sync.ts` / `webnovel-director.ts`）**：封章同步提取 `stateUpdates`（逐条经去 `%%` 公开正文 `quoteVerified` 校验）与 `elapsedHoursEstimate`；纯函数 `foldMutableStateLedger` + `computeRemainingCountdownHint` 自动覆写同槽位旧值并按跨章流逝时长算出倒计时上限约束、同步剔除静态设定库中已过期旧倒计时；`autoSealAndSyncChapter` 在写入既有实体可变槽位新事实前，严格按章序（防逆序重封章误标 `validTo <= validFrom`）为前章同槽位旧事实自动写入 `validTo` 双时态归档。
- **P1 · 分场断点续传 + 弱钩子自动回炉 + 预览一键加爽/换钩（`studio-store.ts` / `webnovel-director.ts` / `DirectorWorkbench.tsx`）**：Pass 1 完成后即以确定性哈希锁存断点（30 分钟有效），Pass 2/3 超时重试直接从下半场续接（`resumedFromCheckpoint: true`）；成稿检出 `flat` 平淡收尾时自动发射 `stage: "reforging_hook"` 重铸末尾 2～3 段强钩子（`autoReforgedHook: true`，并防模型偶发整章回吐双倍拼接）；新增 `refineDirectorDraft` 支持预览卡一键 `🔥 打脸再拉狠一点` 与 `🪝 换个更炸的结尾钩子`。
- **P2 · 百章级 Lorebook 预算裁剪 + 卷级地图升维与爽点排重（`webnovel-director.ts` / `director-codex-sync.ts` / `DirectorWorkbench.tsx`）**：立项建卡自动为主角写入 `lorebook: { constant: true, priority: 100 }`、核心配角写入 `sticky: 3`；总导演起草接入 `@zhibi/narrative` `selectLorebookEntities`（5,500 字预算、主角常驻、近 3 章粘性、公开事实 1 跳关联）并修正第 1 章章首可见位置为 `{ kind: "position", offsetU16: 0 }`；蓝图新增 `volumeArc` 卷级阶段地图弧光条与近 5 章套路/场地排重表。
- **P3 · 手改剧情漂移顺延调纲 + 半截旧书一键反推蓝图接管（`webnovel-director.ts` / `studio-session.ts` / `studio-port.ts` / `DirectorWorkbench.tsx` / `App.tsx`）**：封章后运行 `detectBlueprintDrift` 检出大幅手改或角色终局状态变更，在下章分场卡弹出 `director-drift-banner` 一键 `cascadeUpdatePlannedBeats` 顺延调整后续待写章（绝不改动已写章）；打开或导入已有章节但无蓝图的书库时呈现 `director-takeover-bar`，一键 `bootstrapBlueprintFromManuscript` 分层抽样通读（严剥 `%%` 私密行）反推全书蓝图并续排后 3 章 4 幕分场卡。
- **P4 · 4 套高点击书名/简介挑一 + 独立「作者有话说」+ 快慢双模型分工槽（`webnovel-director.ts` / `DirectorWorkbench.tsx` / `App.tsx`）**：立项直出 4 套商业切角书名+简介（支持一键切换与 `regenerateTitleCandidates` 重抽）；已成章验收条提供绝不写入 `.md` 正文的 `💬 作者有话说` 双 Tab 卡片（悬念求追读 + 角色小剧场，支持连同去 `%%` 正文一键复制发布稿）；通过 `resolveDirectorProfileIds` 支持「🧠 主脑规划模型 + ⚡ 快笔码字模型」双核分工（单模型零打扰共用，配 GPT/Gemini/DeepSeek 多档案时一键分流）。
- **最终验证证据（含首轮精读抓错后 5 处深水区接缝修补与二轮全链路静默深度试用）**：
  - **深度试用顺手根治的 5 处真实接缝缺陷**：① `webnovel-director.ts` 为 `buildWebNovelVoicePrompt` 增加分段 `stageDirective` 并撤出 Pass 1 提示词里的下半场具体节拍（消除粉红大象越界重演与 `sharpen_hook` 扩写半章），新增 `stitchTailReplacement` 锚点去重，并将 `cleanProseChunk` 扩展至全行剥离 `（接续上半场）`/`（尾段重铸）` 及无配对行尾 `）`；② `repairJsonStrings` 区分 JSON Key/Value 及 `,` 后合法 token，消除中文句内 `":` / `", 中文` 截断解析失败，并为立项与旧书反推加 1 次自动内部重试；③ `director-codex-sync.ts` 新增 `inferEntityKindFromSubject` 避免将「林氏集团/林家」归为角色；④ `webnovel-director-contract.ts` + `App.tsx` 打通纯本地章末 220 字手改漂移检测（在 `navigate` 离开且已落盘后零云端请求更新 `driftNotice`）；⑤ `cascadeUpdatePlannedBeats` 改为读取最近一章非空正文（不再被刚物化的空第 3 章遮挡）并保留待写章原 `chapterId`。
  - **本地构建与核心契约回归**：`pnpm -r typecheck`、`pnpm -r build`、`repository_check.py check --scope m1-a` 全部退出 `0`；受影响 3 组核心契约单测 **`184 / 184` 全绿**（[webnovel-director.contract.test.ts](file:///Users/jinkun.wang/work_space/zhibi/apps/desktop/test/webnovel-director.contract.test.ts) **16/16**、`studio-intelligence.contract.test.ts` **147/147**、`studio-seal-agentic.contract.test.ts` **21/21**，结合同日 5 包全仓快速契约 `1,052` 项基线）；受保护路径 `main/`、`preload/`、`styles.css` 保持 **0 diff**。
  - **零抢焦点 `DeepSeek Flash` 五大深水区全链路实连深度试用（`ZHIBI_SILENT_MODE=hidden`，`anyStoleFocus: false`，`shellConfigUntouched: true`，`consoleErrors: 0`）**：
    - `director-5pillars-full-self-trial.mts`（新书全链路 9/9 断言全绿）：双模型分工槽展开 → **一次成功立项**（36.1s、0 UI 报错、4 套书名点选切换与 3 阶段卷级地图弧光）→ 第 1 章 **2,910 字**经一键 `🪝 换个更炸的结尾钩子` 精准升至 **3,188 字**（`+278 字`、0 处 `**`、0 处元备注残留）→ 独立「作者有话说 / 角色小剧场」双 Tab 非空且 `.md` 0 污染 → 第 2 章 **3,957 字**在 CM6 真文末手改追加「今晚零点闯城南林氏老祠堂开箱验账」并 `Cmd+S` 落盘 → 切第 3 章自动弹出 `⚠️ 剧情偏离提醒` → 点击 `一键顺延调整后续待写分场` 后第 3 章 4 幕与左栏第 4 章自动吸收「老祠堂抵押契」新走向 → 实写出第 3 章 **3,168 字**（磁盘累计 27 份设定、5 份带 `lorebook:` 标签、**6 条 `validTo:` 双时态自动归档**、`1380px / 1000px` 均 `0px` 横向溢出）；
    - `director-p3-takeover-trial.mts`（半截旧书全闭环通过）：3 章规则怪谈旧书《十三号地铁站守则》（含 `%%` 隐藏亲哥哥暗线）自动呈现 `director-takeover-bar` → 44.3s 反推蓝图与第 4～6 章分场卡 → **真实起草并采纳第 4 章《第四章 十三票换十三人》（3,972 字**，自动同步 +16 项设定、0 处 `**`、0 处元备注、`%%` 暗线 **0 泄漏**）；
    - **二阶尾巴清零与定向静默复验（`director-3tails-verify.mts` 3/3 全通过，`anyStoleFocus: false`，`shellConfigUntouched: true`，`consoleErrors: 0`）**：① `foldMutableStateLedger` 对手改未重封章按最新公开正文逐条复核 `quote` 保活仍有效状态、`draftChapterByBeats` 补齐手改章首尾实况兜底、`cascadeUpdatePlannedBeats` 自动重封被手改章并按 1 基叙事章序锁定最新已写章，同时 [App.tsx](file:///Users/jinkun.wang/work_space/zhibi/apps/desktop/src/renderer/App.tsx) 在空章顺延改题后自动落盘并重挂同步编辑器标题输入框（实测第 5 章由《第五章 请出示你的票根》自动同步为《第五章 第一口棺材是空的》，0 跨章倒退）；② 旧书一键接管即刻幂等种入 `codex/*.yaml`（实测起草第 4 章前左栏即显示 `设定 8`、8 份全带 `lorebook:` 标签）；③ `director-workbench.css` 补 `scroll-margin-top: 68px`（`shellTop: 128`，滚顶零遮挡）。

**2026-12-29 · 100x「爆款网文总导演工坊」全栈升级与黄金三章无感实战验收通过**　围绕“小白零门槛当总导演 + 稳定产出 3,000+ 字商业网文大章 + 爆款拆书 + 后台全自动记忆防吃书”四大方向，经契约先行（`webnovel-director-contract.ts`）与双路隔离并发实施 + 主协调官集成审查精修完成全栈落地（全程 `apps/desktop/src/main`、`apps/desktop/src/preload`、`apps/desktop/src/renderer/styles.css` **零改动**，本机真实 `shell-config.json` 零改动，尚未 `git commit / push`）：
- **共享契约与纯工具（`shared/webnovel-director-contract.ts`、`shared/studio-contract.ts`）**：定义 6 大商业网文赛道预设（都市脑洞 / 悬疑智斗 / 玄幻系统 / 情绪拉扯 / 末日生存 / 爆款拆书）、`HitNovelDna`、`StoryDirectorBlueprint`（6 章黄金三章+首卷活章纲与 `起/承/转/合` 4 幕节拍）与 `DirectorProgressEvent`；新增 `inheritChapterNumbering`（自动承接 `第X章` 并去重）、`countWebNovelWords`（剥离 `%%` 私密行）、`scrubSampleProperNouns`（拆书原专名脱敏）与 `suggestSubfolderBookDir`（非空目录一键子目录救援）。
- **后端总导演深模块与两段式 3,000 字成章引擎（`utility/webnovel-director.ts`、`studio-store.ts`、`studio-port.ts`、`studio-session.ts`、`studio-materials.ts`、`chapter-seal.ts`、`renderer/studio-client.ts`）**：`StudioStore` 持久化校验活蓝图；新增 `deconstructHitSample`（拆解爆款 4 维基因并脱敏原专名）、`generateStoryBlueprint`（一句话脑洞直出 6 章黄金三章与明牌/暗线人设）、`regenerateChapterBeats`（单章重排或超界自动续排后 3 章）、`draftChapterByBeats`（`buildWebNovelVoicePrompt` 反文艺腔 0 帧入局 + 上下半场 2-Pass 接龙 + 不足 75% 自动触发 Pass 3 字数钩子保底 + `W/R/POV` 受限视角底牌防泄密，产物作为标准 `StudioCandidate` 经 CM6 原子采纳）；同步加固 `chapter-seal.ts` 对 4,000 字长章 JSON 引号容错与实体类别别名兼容。
- **总导演旗舰主航道界面与后台全自动记忆（`renderer/DirectorWorkbench.tsx`、`director-workbench.css`、`director-codex-sync.ts`、`BookShelf.tsx`、`bookshelf.css`、`FirstChapterStart.tsx`、`BookRail.tsx`、`chapter-header.css`、`App.tsx`）**：首页 Hero 接入 6 赛道快选与 `disallowed_existing_entries` 非空目录一键自动新建独立子目录救援（`shelf-auto-subfolder-btn`）；携带灵感建书直达总导演立项舱，一键立项自动建第一章、将明牌与 `readerFrom: null` 隐藏底牌批量落盘 `codex/*.yaml`、将拆书 DNA 写入 `styles.yaml`，左栏同步展示待写章纲蓝图（`rail-planned-chapter`）；单章 4 幕分场卡流式成章并经既有 CM6 `adoptWritingCandidate` 采纳落盘，采纳后自动后台静默执行 `autoSealAndSyncChapter` 同步时间线与已核验设定；同步优化 `chapter-header.css` 让长网文章题独享整行不裁切。
- **最终验证证据**：
  - **本地门禁**：`pnpm -r typecheck`、`pnpm -r build`、`repository_check.py --scope m1-a` 全部退出 `0`；受影响 6 组核心契约单测 **307 / 307 全绿**（含 `webnovel-director.contract.test.ts` 10/10、`studio-intelligence.contract.test.ts` 147/147、`studio-ui-state.contract.test.ts` 78/78、`studio-workbench.contract.test.ts` 35/35、`onboarding.contract.test.ts` 27/27、`first-chapter.contract.test.ts` 10/10）；受保护路径 `main/`、`preload/`、`styles.css` 零差异。
  - **自测试用 6 项精修与二轮零抢焦点 `DeepSeek Flash` 全链路实测（`director-full-self-trial.mts`，`ZHIBI_SILENT_MODE=hidden`，`anyStoleFocus: false`，`shellConfigUntouched: true`，`consoleErrors: 0`）**：
    - 首轮精读原稿与截图后顺手根治 6 处真实痛点：① `webnovel-director.ts` 增补 Pass 1 `【下半场保留节拍】`防抢写围栏与 Pass 2 防时光倒流/防跨日抢写后续章约束；② `cleanProseChunk` 确定性净化裸 Markdown `**星号**`（面板类转为 `【……】`，保留 `%%` 私密行）并拦截模型偶发附带的 `【初评：……】` 自评元段落；③ `buildUntitledBookFolderName` + `displayDirectorBookTitle` 告别截断 12 字半截残句书名，立项后顶栏自动切换为推荐书名；④ 空书舞台将总导演立项舱置顶、把手动兜底栏克制收纳到底部（保全全部 `data-testid`）；⑤ `DirectorWorkbench.tsx` 改用实时 `<0.4ms` `analyzeNarrativeRetention` 消除 `钩子 · 强钩子` 重复前缀；⑥ `prose-quality.ts` 扩充急促反问+退场、播报中断+断电空座等网文强断章识别。
    - 二轮实测全链路一次跑通：非空文件夹一键子目录救援生成干净书库（顶栏 `未命名新书`、总导演立项舱置顶）→ 9.3s 爆款拆书零原专名泄漏 → 24.3s 黄金三章蓝图立项（顶栏自动升级为《退婚现场：我能看见全城倒霉倒计时》，自动写入 5 项设定与拆书文风）→ 9.0s `🎲 换一版分场走向` 4 幕实时重排与手改节拍生效 → 连写并采纳黄金三章合计 **11,807 字**（《第一章 婚戒摔进拆表盘》**3,704 字** · `强钩子 · 底牌半露` · 自动同步 +10；《第二章 三百万的支票兑现了》**4,286 字** · `强钩子 · 利益诱惑` · 自动同步 +8；《第三章 林氏宴会厅当众价目表》**3,817 字** · 自动同步 +18；三章正文 **0 处裸 `**` 星号**、上下半场 **0 时光倒流重演**、左栏自动长至 **`设定 24`**）→ 顶栏 `总导演` 总览切换与 `返回正文`、左栏 `04 待写` 一键物化落盘、`1380px / 1000px` 伴写台分屏 `0px` 溢出及夜间暗色模式全部实机验证通过。

**2026-12-25 核对 · 目标 18 本地交付与现代 UI/UX 重构已完成，待作者试用。** 在 `/Users/jinkun.wang/work_space/zhibi` 原工作区继续。先读本节、[当前决定](#当前决定)、[验收标准](#验收标准)和[下一步](#下一步)。需要查某项结论时再看[目标 18 独立审计复核](#目标-18-独立审计复核)。下方旧试用书架、历史任务和旧预算仅供追溯。

**2026-12-29 · 三轮 Swarm 调研驱动的 100x 小白体验、顶级 UI/UX 与网文追读成瘾（钩子/推荐/反转）AI 引擎升级**　经三轮原生 Swarm 深度调研与 Wave 2 四路文件隔离实施（`craft-engine` / `editor-flow` / `copilot-desk` / `shelf-surface`）+ 独立验收官与主协调官终审闭环，落地五大叙事技法引擎与现代微表面 UI（全程 `apps/desktop/src/main`、`apps/desktop/src/preload` 与 `apps/desktop/src/renderer/styles.css` **零改动**，本机真实 `shell-config.json` 零改动，尚未 `git commit/push`）：
- **网文追读成瘾 AI 引擎与离线诊断（`studio-contract.ts` / `prose-quality.ts` / `studio-{input,materials,output,session,store}.ts` / `creative-methods.ts` / `chapter-seal.ts`）**：新增 `<0.4ms` 离线 `analyzeNarrativeRetention`（五大章末钩子母型、四大平收杀手、三大开篇慢热症结与节奏阶段，严跳 `%%` 私密行）与高置信度 `flat_telling` 流水账诊断；默认 `draft` 提示词零改动，按需支持 `story_ignite`（开篇点火 3 卡）、`vivid`（化平为奇改写）、`opening_grab`（黄金开篇抓手）、`chapter_hook`（章末留钩子）、`proactive_next`（下一步 3 抓手推荐）与 `plot_reversal`（反套路反转 3 卡，自动挂入公开伏笔与先序状态并执行 `touchesBlindSecret` 全 8 源底牌防泄密硬拦截）；封章零 Token 记录 `endingHookTier` 与 `pacingPhase`。
- **零挫败点火、指尖原位心流与 5 级微表面（`paper.css` / `onboarding-state.ts` / `BookShelf.tsx` / `FirstChapterStart.tsx` / `ChapterEditor.tsx` / `StudioDesk.tsx` / `StudioManuscript.tsx` / `StudioBrief.tsx` / `StudioImpact.tsx`）**：拉开暗色 5 级微表面阶梯与矿物精装书脊，新增空框温和递笔与 `<60` 字三维种子追问胶囊；CM6 接入浮层双向 Flip 避让、行尾 `+++` 幽灵续写胶囊、`⌘K` 与选区浮条互斥消除叠影及位置感知第 5 技法芯片（含 `<600` 字短章首尾重叠区消歧）；伴写台新增空书 `帮我搭 3 个抓人开局`、合并版下章承接卡（`推荐 3 个下一步抓手` + `设计反套路反转`）、封章角色池双时态 + `fileHashHex` fail-closed 护栏、候选稿 `RetentionPulseBar` 一键留钩子、本章约定白话化去黑话，以及全书雷达钩子分布与连续压抑/平收预警。
- **本轮验证证据（本地与真实服务分开说明）**：
  - **① 本地构建、全仓快速契约与后台静默 UI 巡检**：全仓 5 包 `pnpm typecheck` 与 `pnpm -r build` 退出 `0`；48 文件快速单测 **1,032/1,032 全绿**（`@zhibi/book` 5 文件 **119/119**、`@zhibi/narrative` 7 文件 **159/159**、`@zhibi/cloud` 4 文件 **127/127**、`@zhibi/engine` 1 文件 **7/7**、`@zhibi/desktop` 31 文件 **620/620**）；`repository_check.py --scope m1-a` 通过；后台隐身 Electron（`ZHIBI_SILENT_MODE=hidden`，`anyStoleFocus: false`，`shellConfigUntouched: true`）完成 9 张 2x Retina 实窗 UI 巡检截图（含暗色 `1000×660` 矮窗零越界零重叠目检）。
  - **② 后台静默隔离实连真模型 5 大技法全链路终验（`DeepSeek Flash` / `compatible-1`）**：独立临时 `userData` 与临时书库在 `silent-electron-main.mjs` 隐身模式下一次跑通全部 5 项实战能力且 `anyStoleFocus: false, shellConfigUntouched: true`：`story_ignite` 直出 3 张抓人开局卡 → 短章中段 `vivid` 化平为奇改写（430 字动作对白转译）并采纳保存 → 短章末段（493 字全文末段）精确浮现 `章末留钩子` 芯片并完成 `chapter_hook` 高张力断章改写（87 字）采纳保存 → `写下一章` 承接卡实连 `proactive_next` 产出 3 个下一步抓手方向卡 → `plot_reversal` 产出 3 张反套路反转方向卡，3 张实连高清截图均经目检确认无误。
  - **③ 边界与待验项**：全程 `apps/desktop/src/main`、`preload` 与 `styles.css` 零改动，仓库无未跟踪临时文件，尚未执行 `git commit/push`；商业云其他官方端点实连、macOS 原生中文输入法专项及作者本人留稿体验仍待验。
- **2026-12-29 续修与第二轮零抢焦点跨题材小白实机试用（6 处体验/生成精修）**：针对首轮 9 阶段无感试用暴露的 4 处毛刺与次轮新捕的 2 处真实缺陷完成定向修复与复验（仍严守 `main/`、`preload/`、`styles.css` 零改动，未提交/未推送）：
  - **修复清单**：① `StudioDesk.tsx` 带半句灵感进入空书时常驻保留 `studio-ignite-btn`（「✨ 帮我搭 3 个抓人开局」），仅收起空白填空模板；② `studio-output.ts` 增加规范简体中文要求与跨题材自然断章切点约束（避免悬念抛出后再补出门/街景/入睡尾声），并在结构化方向卡解析中剥离「走向一：」「①」「02.」等重复序号（保留「302室」「1号仓」）；③ `StudioNotes.tsx` `resolveDiscussionScrollTarget` 在带方向卡且无专业透镜大表时定位至消息顶部，不再滚过 01/02 卡；④ `chapter-seal.ts` 封章提示强化跨午夜相对日数与前夜「明天」约定锚定；⑤ `ChapterEditor.tsx` `dispatchAcceptAllHunks` 与 `dispatchAcceptHunk` 采纳后自动折叠 CM6 选区至段尾，消除幽灵选区浮条及后续点击「润色与审稿」被误导向单段返修的问题；⑥ `prose-quality.ts` 扩充克制器物暗刻/机芯异响类悬疑结尾信号，避免高质感克制悬疑收尾被离线 `analyzeNarrativeRetention` 误报为「平淡收尾」（维持单章 `<0.4ms` 与日常平收检出率）。
  - **本地与静默实连复验**：`pnpm typecheck`、`pnpm --filter @zhibi/desktop build`、`repository_check.py --scope m1-a` 全部退出 `0`；受影响 6 组契约单测（`studio-workbench` 35、`studio-ui-state` 77、`studio-seal-agentic` 20、`studio-intelligence` 147、`studio-watch` 21、`editor-hunk-diff` 14）全部通过；使用 `silent-electron-main.mjs`（`ZHIBI_SILENT_MODE=hidden`，`anyStoleFocus: false`，`shellConfigUntouched: true`，`consoleErrors: 0`）换用民国钟表匠跨午夜悬疑新题材实连 `DeepSeek Flash` 跑通 8 阶段试用（含带半句脑洞点火开局、3 方向卡零冗余前缀与首卡置顶、第 1 章《十点之前》1,337 字零繁体零错标点强钩子自然收尾、CM6 `化平为奇` 逐段原位对比采纳并自动折选区、三人读者团盲测 4 意见 + 推理预测、跨午夜封章准确锚定「第1日子夜后至第2日黎明前 / 均视为第2日当日之约」、以及 `写两版挑一版` 直出第 2 章《十点》1,602 字自然续接，7 份 `codex/*.yaml` 与 2 份 `manuscript/*.md` 完整落盘；注：本轮脚本第 7 阶段误用旧标签 `'讨论'` 未切到 `'聊剧情'` 按钮，角色推演实窗交互留待下轮补测）。
- **2026-12-29 全功能 10 域无感扫雷 → 14 项根因全量修复与完整小白走测闭环**：对旧稿导入、个人文风工坊、暗色/专注/快照/净稿、设定底牌与伏笔、全文/末次检索、雷达/因果排查、角色推演、卷纲矩阵、双写法试写、真双稿 A/B 对比、连续性审校等全部深水区进行静默扫雷并完成全部根因修复（全程 `main/`、`preload/`、`styles.css` 零改动，尚未 `git commit/push`）：
  - **P0 修复**：`App.tsx` 旧稿导入循环在 `createChapter` 后补 `connected.list()` 刷新目录快照并以 `try/catch/finally` 保底挂载 `listing` 与收起书架，彻底消除导入中断与永久白屏。
  - **P1 修复**：`App.tsx` 专注模式改用 `window` 全局 `Escape` 监听（焦点在 `document.body` 亦可退出）；`StudioDesk.tsx` 将「角色推演」（含 2+ 演员点选胶囊）与「深度精写」从 `+ 风格` 抽屉外显至主工具栏，并在开启双稿对照 A/B 或双稿赛马完成时自动 `setWide(true)` 展开双栏（510px×2）；`studio-output.ts` / `studio-session.ts` 支持多行/围栏/同行紧接正文的章头 JSON 剥离、`rehearsal` 一维/空 `sceneSources` 归一化，以及连续性审校外层引号容错、多意见部分失配保留有效项与 `>=6` 字前文子句 `evidence` 匹配；`StudioImpact.tsx` 按句精确核对 `hit.term` 消除同段无关前句误标「正文提到」。
  - **P2 修复**：`StudioDesk.tsx` 审校态伏笔区改称「核对伏笔」并优先展示公开锚点摘要、焦点/点击切至左栏或搜索框时通过 `focusin / pointerdown / click` 捕获自动收起正文选区浮条，并在 `useLayoutEffect` 依赖补齐 `editorFocusInChrome` + `.cm-selectionBackground` 锚点回退以防重挂载漂移至 `(0, 0)` 遮挡顶栏；`SearchPanel.tsx`「最后提及」空结果明确提示「当前光标之前未提及…」；`StudioImpact.tsx` 雷达顶栏副标动态同步为「全书节奏与伏笔账本」；`manuscript-import.css` 修复「选择文件」折行，`style-workshop.css` 补底部滚距防半行裁切，`editor-flow.css` / `studio.css` 改 `.zstudio-taste-row` 折行并收紧窄列上下文行。
  - **最终验证证据**：`pnpm typecheck`、`pnpm -r build`、`repository_check.py --scope m1-a` 全部退出 `0`；全仓 5 包 48 文件快速契约单测 **1,036/1,036 全绿**（新增选区浮条重挂载回归后 `studio-ui-state` 78/78、`studio-seal-agentic` 21/21 复验通过）；`novice-full-retest.mts` 与 `verify-selbar-fix.mts` 在隐身无焦点模式（`anyStoleFocus: false`，`shellConfigUntouched: true`，`consoleErrors: 0`）下实连 `DeepSeek Flash` 8 项全通过，且选区浮条在左栏搜索/点击「最后提及」期间全程隐藏、回到正文后精确重锚定在 `(550, 471)`（`overlapsTopLauncher: false`）；最终补修章头同行紧接正文 JSON 剥离已由单元测试与构建验证。

**2026-12-27 · 8 场景小白全流程实测后的 9 项体验与取材精修（5 P1 + 4 P2）**　在 `9be79f4` 基线之上，依据 8 场景隔离实窗小白试用定位出的 5 项 P1 与 4 项 P2 问题完成全量修复（全程 `apps/desktop/src/main` 与 `preload` 零改动，本机真实 `shell-config.json` 零改动，未提交/未推送）：
- **P1 修复（布局、大纲、采纳反馈、快捷发送与中文标点/光标时间线）**：
  - `studio.css`：修复 `max-height: 720px` 隐藏 `.zstudio-bar-close` 关闭图标的问题（改为 `:not(.zstudio-bar-close) .ink-icon` 并加 `flex-shrink: 0`），将 `[data-tone="warn"]` 预览胶囊改为平静透明底样式避免正常态误像报错黄框；
  - `studio-output.ts` / `studio-materials.ts` / `StudioDesk.tsx` / `studio.css`：大纲矩阵约束复用 2–3 条固定线名与既有角色姓名、为未封章讨论补入章首 4 句观察句（`headSentences`）与 `collectTimelineEvidence`、生成完成后自动收起下方输入栏（`readingOutline`）并为矩阵表加边框滚槽与单元格限宽；
  - `StudioManuscript.tsx`：采纳落盘等待态按钮显示「正在写入正式稿…」替代灰态原名；
  - `ChapterEditor.tsx` / `App.tsx` / `StudioDesk.tsx`：`⌘K` 行内指令条按回车或点发送携带 `autoSubmit: true` 经标准 `preview → evaluateSendReadiness → send` 路径一键发起改写/续写（仍守住拦下项与安全门禁），`+++` 光标续写主按钮改称「光标处续写」；
  - `studio-output.ts` / `studio-session.ts` / `studio-materials.ts`：在起草/返修/试写提示词要求全角中文标点并增加确定性 `normalizeCjkProsePunctuation`（自动修正紧邻汉字的半角 `,` `:` `"`，严保 `10:40`、`1,000`、URL、`%%` 私密行与必留原句 `keep`）；章内光标续写（`target.cursor`）补入光标前状态账本与时间线锚点并附单向钟点提示。
- **P2 修复（引导与对比度）**：`StudioBrief.tsx` 试写按钮明确为「采用写法 A / B」并补未选态引导；`StudioDesk.tsx` 打开「整理本章记忆」自动退回分屏（且在 `panel === "seal"` 时不被背景试写/大纲强锁宽屏）使左侧正文可见；`StyleWorkshopModal.tsx` 将「零 Token 消耗」改写为「不消耗 AI 额度」；`styles.css` / `chapter-header.css` 提高 `.chapter-actions` 默认对比度（`opacity: 0.85`、`var(--ink-2)`），`BookRail.tsx` 伏笔空态补明「因果排查」可查看全书张力与伏笔回响雷达。
- **本轮验证证据（本地与真实服务分开说明）**：
  - **本地构建与契约回归**：`pnpm typecheck`、`pnpm --filter @zhibi/desktop build`、`repository_check.py --scope m1-a` 全部退出 `0`；5 组核心契约单测 **144/144 全部通过**（`studio-seal-agentic` 16/16 含新增中文标点与光标/大纲取材 2 项测试、`studio-ui-state` 68/68、`studio-workbench` 30/30、`studio-watch` 21/21、`impact-view` 9/9）。
  - **真实模型隔离实窗复验（同一最终构建，`DeepSeek Flash` / `compatible-1`）**：独立临时 `userData` 与临时书库一次跑通全部 9 项（`0` 条控制台报错、`shellConfigUntouched: true`）：首章 927 字 0 处半角中标点、`⌘K` 回车直发（`autoSubmitted: true`，0 处半角中标点）、`+++` 按钮显示「光标处续写」且钟点由 `上午十点四十` 自然推进至 `快十二点了`（277 字、0 处半角中标点）、大纲矩阵 3 条固定线且下方输入栏自动收起并沿用角色名、试写显示「采用写法 A / B」+ 引导且 0 处半角中标点、试写关闭后点「整理本章记忆」以左右分屏呈现（左正文 `648px` + 右变更单 `327px`）、夜间 `1000×660` 右上角 `×` 图标清晰可见（`14×14`）且预览胶囊透明无黄框、`.chapter-actions` 透明度 `0.85`。

**2026-12-27 · 文档优先去 Agent 化界面重构 + 小白模式真模型实连核验 + 三层全书时间线记忆引擎**　在二轮 AI 原生架构升级之上，结合小白真实试用与在线模型实测完成两阶段打磨（全程 `apps/desktop/src/main` 与 `preload` 零改动，本机真实 `shell-config.json` 零改动，未提交/未推送）：
- **文档优先去 Agent 化 UI（`paper.css` / `styles.css` / `studio.css` / `companion.css` / `bookshelf.css` / `StudioDesk.tsx` / `ChapterEditor.tsx` / `profile/styles.css`）**：去除霓虹渐变、Bento 框线与 Agent 对话工作台噪点，收敛为 Notion/Craft/Ulysses/Lex 风格纯白/深灰无界文档画布与哑光黑/珍珠白高对比主按钮；顶部 9 键工具条收敛为轻量悬浮胶囊，右侧栏折起冗余风格胶囊与开发态遥测，并将次级操作收进 `···` 菜单；修复 `+++` 续写聚焦、分屏右侧左缘裁切、`1000×660` 发送按钮越界与空行 Hunk Diff 误警示。
- **三层全书时间线记忆引擎与小白链路提质（`studio-contract.ts` / `chapter-seal.ts` / `studio-store.ts` / `studio-state-index.ts` / `studio-materials.ts` / `studio-output.ts` / `studio-session.ts` / `StudioDesk.tsx`）**：
  - 本地零延迟层：`studio-state-index.ts` 新增 `collectTimelineEvidence`，在不触发额外云端调用、不挤占单章 12 条非续写上限的前提下，提取上一章 `tailStart` 前最后 4 条钟表/换班/离场位移原句与全书跨章纪年/倒推日期锚点（Top 6，严跳 `%%` 私密批注）；
  - 封章长程编年层：`ChapterSealBundle` 向后兼容扩展 `storyTimeSpan`、`chapterEndState`、`timelineEvents`（逐条严格以剥离 `%%` 后的正文核验 `quoteVerified`），`studio-materials.ts` 近 6 章带入时间跨度与章末定格状态，超过 6 章的早期历史章汇总为经隐私与视角过滤的有界 `全书时间线账本`（至多 24 行），`StudioDesk.tsx` 挂载同步已封章集合并在「写下一章」提供非阻断一键「先整理上章时间线与记忆」入口；
  - 起草与解析护栏：`studio-output.ts` 仅对「反套路三选一（`unstuck`）」放宽并归一化对齐 `sceneSources` 长度（保留普通前提讨论既有严格契约）、禁止中文正文无故混入英文单词；`studio-materials.ts` 续写提示词与 `studio-session.ts` `deepMode` 暗审显式锁定单向时间箭头、离场位置与专名/票证逐字一致。
- **本轮验证证据（本地与真实服务分开说明）**：
  - **本地构建与契约回归**：`pnpm typecheck`、`pnpm --filter @zhibi/desktop build`、`repository_check.py --scope m1-a` 全部退出 `0`；6 组核心契约单测 **225/225 全部通过**（`studio-seal-agentic` 14/14 含新增 3 项时间线与容错测试、`studio-intelligence` 144/144、`continuation-premise` 5/5、`studio-lenses` 11/11、`studio-watch` 21/21、`studio-workbench` 30/30）。
  - **真实模型隔离实窗复测（`DeepSeek Flash` / `compatible-1`）**：使用独立临时 `userData` 与临时书库跑完同一句小白灵感全链路（反套路三选一首轮偶发 JSON 截断、次轮 8.6s 通过 → 第 1 章《凌晨的存根》1,662 字、0 处 `analyzeProseQuality` 套话 → 三人读者团 5 条意见 + CM6 波浪线定位与 1.4s 原位精修 → 封章提炼 7/7 全部 `quoteVerified: true` 的时间线节点与章末定格并落盘 → 开启深度精写触发 v1→v2 自修产出第 2 章《候车厅》1,754 字、0 套话、0 英文漏字、精准衔接 6:47 出门至 6:54 到站与 7:05 发车、工牌/身份证留馆与养老院细节零吃书）。

**2026-12-27 · 二轮同类产品调研驱动的 AI 原生架构升级（5 路原生并发实现 + 主协调官独立终审，零 Codex）**　在 `454885f` 基线之上，先经 7 成员 Swarm 对 Sudowrite / Novelcrafter / Cursor / Canvas / 阅文妙笔 / 番茄 / 笔灵 / SillyTavern Lorebook / 开源长篇 Agent 与执笔源码开展二轮深度调研与自我解剖，随后由主协调官结合新手低门槛偏好与全仓契约完成 5 项蓝图纠偏，拆分为 5 路严格文件隔离的原生 Worker（`cache-cloud` / `book-search` / `studio-engine` / `cm6-flow` / `desk-radar`）并发落地，最后由主协调官亲自完成逐模块源码与 `de-slop` 独立终审（全程 `apps/desktop/src/main` 与 `preload` 零改动）：
- **前缀缓存金字塔与双时态 Lorebook（`@zhibi/narrative` + `@zhibi/cloud` + `@zhibi/book`）**：`compile.ts` 解耦预算淘汰优先级与线序稳定层，将稳定文风/事实/状态/声纹/前文排在动态 `instruction` 之前（空书单块仍精确等于 `【本次要求】\n接着写。`），助力 OpenAI/DeepSeek 自动前缀 KV 缓存命中；新增 `lorebook.ts`（`selectLorebookEntities`，支持 `constant` / 显式 / 主次关键词 / `sticky` / `group` 互斥 / 至多 `1 跳` 关联 / 预算裁剪）并在 `@zhibi/book` 支持实体 YAML 可选 `lorebook` 字段无损解析与保存；`@zhibi/cloud` 不改 `BoundProfile`，在 `StreamOptions` 新增可选 `cacheRetention`（缺省 `"none"` 零追踪，桌面实连 Anthropic 自动启 `"short"` 并限 4 断点）；修复 `packages/zhibi-book/src/search-worker.ts` 与 `search-content.ts` 历史遗留的本地检索回查 `%%` 私密批注隔离漏洞；收窄 `visibility.ts` 通用背景短语跨章误锁。
- **封章记忆官、深度精写内循环与角色推演（`apps/desktop/src/utility/` + `studio-contract.ts`）**：新增 `chapter-seal.ts` 与 `sealChapter`/`listChapterSeals` RPC（显式触发、彻底剥离 `%%`、不外传内部 `entity.id` 也不经别名展开未出现真名、在剥离后正文逐字核验 `quoteVerified`、落盘书外 `userData/studio/`，经作者确认后才原子写回实体 YAML，并优先注入后续章节摘要/声纹/状态）；新增可选 `deepMode`（初稿→暗审吃书/AI 味/防泄底→至多 1 轮定向自修并保留 v1/v2 版本链）与 `rehearsal`（跨角保密潜台词对戏）；升级 `readDraft` 宽容接纳无 JSON 首行纯正文、`unstuck` 放宽为 2–4 走向、`signal-limit.ts` 补齐百千万/小数、`prose-quality.ts` 改为否定奇偶极性判定与模糊量词过滤并增强 AI 总结腔检测、收窄 `sceneFilter` 与 `creative-methods.ts` 误伤。
- **CM6 原位多段 Hunk Diff、极简一键直发与伏笔节奏雷达（`apps/desktop/src/renderer/` + `docs/engineering-rules.md`）**：新增 `editor-hunk-diff.ts` 与 `ChapterEditor.tsx` 原位多段 Hunk Diff（严保 `%%` 行与可撤销 `Cmd+Z` 事务）及点击审稿波浪线就地展开行内批注浮卡；按 Q1=A 收敛 `evaluateSendReadiness` 与 `assertGrounded` 解除正常态 16 态确认墙（仅保留 6 种真实风险/歧义态阻断，同步更新 `docs/engineering-rules.md`）；走向卡新增一键「就按这个写」、输入栏新增单行轻滑「深度精写 / 角色推演」胶囊、采纳后新增「整理本章记忆」变更单与默认关闭的空闲 30s Opt-in 开关、`StudioFactForm` 以 `<details>` 默认折叠 5 个时间下拉框；`StudioImpact` 原地升级解除人物 32 处截断并新增 0 Token「伏笔与节奏雷达」页签。
- **主协调官独立审计揪出并修复的 6 项问题**：① `chapter-seal.ts:77` 与 `studio-session.ts:986` 严格 `tsc` 编译错误；② `chapter-seal.ts:154-159` 提示词外传内部 `entity.id` 与别名展开未出现实体的隐私隐患；③ `de-slop` 清理 `studio-materials.ts` / `StudioDesk.tsx` / `App.tsx` 约 150 行并行过渡兼容代码与冗余断言，补齐切书重置封章缓存与 30s 防抖；④ `creative-methods.ts:134,147` 补齐受限前提秘密身份与亲属关系词表修复 `studio-repair` 隐私回归；⑤ 恢复 `creative-methods.ts` `formatScenes` 连续原句行格式修复 `m1-5.science` 场景 E 校验；⑥ 修复 `1000×660` 窄分屏下快捷胶囊折行叠加反馈条挤压 `.zstudio-thread` 高度导致 `studio-write-direction` 被遮挡的真实布局缺陷。
- **同一最终构建验证证据**：`pnpm -r build`、`pnpm typecheck`、`repository_check.py --scope m1-a` 全部退出 `0`；5 包快速契约测试 **48 文件 / 995/995 全绿**（`@zhibi/book` **119/119**、`@zhibi/narrative` **159/159**、`@zhibi/cloud` **127/127**、`@zhibi/engine` **7/7**、`@zhibi/desktop` 31 组快速契约 **583/583**）；同一最终构建严格串行一次通过 4 套 Electron 实窗验收 **21/21**（`audit-experience` **3/3**、`m1-5` **6/6**、`m1-5.science` **4/4**、`workbench` **8/8**，零重跑、零失败）。当前改动尚未提交/推送；商业云官方端点实连、macOS 原生中文输入法与作者本人实稿体验仍待验。

**2026-12-26 · 6 路原生子 Agent `deepseek-flash` 实连压测与全原生修复闭环（零 Codex）**　在获得用户授权的虚构样书实连测试下，先通过执笔受信模型档案窗将 `DeepSeek Flash`（`compatible-1`，`https://api.deepseek.com/v1`，`deepseek-flash`）加密配置进本机默认 `userData`，随后并发派出 6 路原生子 Agent 覆盖全生命周期与真实 Electron 桌面窗，实锤暴露并经 4 路原生子 Agent 全量修复以下真模型缺陷（全程零 `apps/desktop/src/main` 与 `preload` 改动、零密钥落盘、既有基线测试零放宽）：
- **DeepSeek Flash 极速模式与 `finalRound` 工具协议闭环（`@zhibi/cloud` + `presets.ts` + `profile/controller.ts`）**：实测发现 `deepseek-flash` 缺省会以重度思考模式耗尽 62%–87% 输出配额（4096/8192 频发 0 字截断）并在多轮 `find_source` 续传报 HTTP 400 `reasoning_content` 缺失、在 `finalRound` 去 `tools` 后直接向正文泄漏原始 `<｜｜DSML｜｜ calls>` 标签。现于 `packages/zhibi-cloud/src/index.ts` 对 `openai-completions` 末轮保留 `tools: [FIND_SOURCE]` + `tool_choice: "none"`、对 `deepseek-flash`/`v4`/`reasoner` 非思考默认与工具续轮注入 `thinking: { type: "disabled" }`（实测响应从 30–53s 降至 0.99–6.3s，0 思考配额饥饿、0 HTTP 400），并增加不改变 `CloudEvent` 的 `onThinking` 回调；`presets.ts` 补入 `deepseek-flash`（`128K / 32768`）且 `profile/controller.ts` 支持点选兼容预设芯片自动回填官方端点（不覆盖手工网关）。
- **输出解析护盾、审稿模板修正与重排防双重反转（`studio-output.ts` + `studio-session.ts` + `prose-quality.ts`）**：新增 `PROTOCOL_LEAK_RE` 在 `draftDelta`/`readDraft`/`readReplacement`/`structured` 全链路阻断 DSML/工具标记；`structured`/`readDraft` 支持剥离单层 ```` ```json ```` 围栏、首行空行及 `cleanStop` 漏 `[[章末]]` 降级放行（附提示）；`blind`/`facts` 审稿模板移除诱发拒收的 `evidence` 字段并容忍自章引文（`facts` 由 0/3 升至 100% 通过）；`StudioUsage` 与 `usageOver` 透传 `reasoningTokens` 并新增 `thinking` 运行事件；修复 `messageId === optionMessageId` 重复注入 `【讨论摘录】` 与自然语言重排第二轮双重反转；修正 `revise` 剥离中文对白引号 `“”` 及 `verifyReplacementSafety` 汉字数字漏检与否定词 50% 误报。
- **单章状态账本、动作前置对白、专业透镜与实窗 UX 打磨（`studio-state-index.ts` / `studio-voice.ts` / `creative-methods.ts` / `signal-limit.ts` / `studio-materials.ts` / `renderer/`）**：单章书续写启用状态账本（`chapters.length < 1`）并扩展 `injury` 伤情正则；`studio-voice.ts` 支持角色名 + 动作前置对白；`formatDirection` 显式编号 `场景1：...` / `后果：...`；`signal-limit.ts` 支持 `光秒`/`光分`/`光时` 与非超光速可行性提问；`studio-materials.ts` 修复尾部 `%%` 饿死章尾、`worldAsOf` 闪回取材、公开伏笔自锁及多轮 `find_source` 去重与空材料拆词兜底；渲染层新增思考态提示、候选稿 Token 用量徽标、采纳局部润色后光标折叠避让选区浮条、引导文案对齐「AI 模型」与底栏留白。
- **最新最终构建验证证据**：`pnpm -r build`、`pnpm typecheck`、`repository_check.py --scope m1-a` 全部退出 `0`；5 包快速契约测试 **44 文件 / 954/954 全绿**（`@zhibi/book` **117/117**、`@zhibi/narrative` **150/150**、`@zhibi/cloud` **123/123**、`@zhibi/engine` **7/7**、`@zhibi/desktop` 29 组快速契约 **557/557**，其中 `studio-workbench.contract.test.ts` 29 文件高并发下超 250ms 线 4.6ms 后单独复跑 **32/32** 通过）；同一最终构建串行一次通过 2 组 Electron 实窗验收 **9/9**（`audit-experience` **3/3**、`m1-5` **6/6**）；真实 `deepseek-flash` 实连复验全部核心 P0/P1 链路（首章起草 4.8s、事实提炼 1.0s、读者团盲测 2.3s、跨章多轮 `find_source` 查据 6.3s、自然语言重排转起草 9.8s、对白微创润色保引号 1.0s、单章状态账本与 8192 受限悬疑起草 4.7s）全部通过，且临时密钥文件已销毁并扫盘确认 0 残留。已收尾提交并推送到 `main`；商业云官方端点实连、macOS 原生中文输入法与作者本人实稿体验仍待验。

**2026-12-26 · 独立第一性原理源码复审与多路 Codex Ultra 并行清零（`0 P0 / 0 P1`）**　在 100x 创作智能增强增量之上执行独立源码级复审，发现并经多波并行 Codex `gpt-6.3-astra`（`ultra` + `priority`）工兵修复 + 三轮独立只读复审收敛清零全部高危缺陷（`apps/desktop/src/main` 与 `preload` 零改动，既有基线测试零放宽）：
- **多厂商推理能力精准收敛（`@zhibi/cloud`）**：`provider-capabilities.ts` 接入锁版 `@earendil-works/pi-ai@1.8.0` 的 `OPENAI_MODELS`（过滤 `typeof model.reasoning === "boolean"` 避免 `openai-decisions` 重名覆盖）与 `clampThinkingLevel`，拒绝 `gpt-4.1`/`gpt-4o` 等非推理模型发 `reasoning_effort`，按目录裁剪 `gpt-5`/`gpt-6.2-sol` 与 `YYYYMMDD`/`YYYY-MM-DD` 日期快照（精确目录优先），并将旧版/未知 Claude 的 `max` 档安全收敛至 `high`。
- **复合备注公开专名防自锁 + 盲测防误杀（`@zhibi/narrative` + `desktop/utility`）**：完整私密备注继续保持精确全串正向锁（100% 兼容既有 `"程曦"`/`"林青"` 契约），同时在 `visibility()` 单调不动点、`protectedFragment` 反向片段匹配、`materials.ts`（`view.knownPublicTerms`）及 `studio-materials.ts` 派生分句上豁免已确认公开专名，消除「`林晚星：其实是前朝遗孤`」误锁主角章节与讨论摘录；`studio-session.ts` 的 `evaluateBlindLeakRisk` 排除完全落在已公开专名区间内的 4/6 字窗口，保留跨界窗口与真实底牌检测。
- **双写法赛马强制确认、异步防串台与预览隔离（`desktop/renderer`）**：`studio-preview-state.ts` 强制所有 `raceVariant` 进入确认（零材料同摘要也不直发）并对齐 Utility 的上章原句判定（含 `item.source?.chapter === previous.chapterId`）；`StudioDesk.tsx` 建立单调预览请求序号并延伸至异步 `editTopic(create)` 之后、快捷叮嘱同步失效旧确认、`PendingPreview.syncLivePreview` 防止 `unstuck`/`raceVariant`/`microPolish` 及其分段选择污染主预览，并以 `draftRaceRef` + `registerRaceSubtext` 函数式合并第二路登记、禁止未登记前提前汇合，消除跨主题重返赛马后单路取消遗留错误红条。
- **全栈统一 `%%` 私密批注语法与 `findPassages` 性能收敛（`@zhibi/narrative` + `@zhibi/book` + `desktop`）**：全栈统一 `%%` 行首水平空白（含全角缩进 `\u3000`）与全部 5 种换行符（`\r\n`/`\r`/`\n`/`\u2028`/`\u2029`），修复 `visibility.ts`/`locations.ts`/`search-content.ts`/`save.ts`/`studio-adoption.ts`/`App.tsx`/`ChapterEditor.tsx`/`clean-manuscript.ts`/`style-analyzer.ts` 中全角缩进批注漏入审稿及非 LF 批注两侧正文误拦截；`prose-quality.ts` 导出 `createProseSpanBuilder` 裁剪邻文批注；`StudioManuscript.tsx` `findPassages` 改为两阶段去重 + 严格定位，850 行双份重复基准由 ~3.17s 降至 46–91 ms；`studio-materials.ts` 修复空 `tail` 时 `tailStart` 误取 `0` 跳过整章状态账本的问题。
- **最新最终构建验证证据**：`pnpm -r build`、`pnpm typecheck`、`repository_check.py --scope m1-a` 全部退出 `0`；5 个包快速契约测试 **44 文件 / 950/950 全绿**（`@zhibi/book` **117/117**、`@zhibi/narrative` **150/150**、`@zhibi/cloud` **120/120**、`@zhibi/engine` **7/7**、`@zhibi/desktop` 29 组快速契约 **556/556**）；同一最终构建严格串行一次通过 3 组 Electron 实窗验收 **13/13**（`audit-experience` **3/3**、`m1-5` **6/6**、`m1-5.science` **4/4**，零重跑、零失败）。独立终审确认 **0 P0 / 0 P1**，仅余 1 条极端合成 76KB 双份批注逐行拷贝场景下 `findPassages` 耗时 ~0.4s 的局部 P2 备注；另记一条本轮授权范围外的历史排查备注：`packages/zhibi-book/src/search-worker.ts` 本地全文检索回查原文在正文与批注含相同搜索词时可能命中批注（非云端出站），待后续专项处理。当前改动尚未提交/推送；商业云实连、自定义网关实连、macOS 原生中文输入法与作者本人实稿体验仍待验。

**2026-12-26 · 100x 创作智能增强与多轮 Codex Astra 6.3 对抗终审清零（`0 P0 / 0 P1 / 0 P2`）**　在已推送的 `0e2e9df` 基线之上，经独立 Codex `gpt-6.3-astra`（`xhigh` / `ultra` + `priority`）联合深度调研、多工兵并行开发与七轮只读对抗审修闭环完成全栈创作智能升级，全程保持 `apps/desktop/src/main` 与 `preload` 零改动、作者真源与零默认额外付费请求不变：
- **底层多厂商推理与前缀缓存锚点**：新增 `packages/zhibi-cloud/src/provider-capabilities.ts`，按锁版 `@earendil-works/pi-ai@1.8.0` 的模型目录精确对齐 Claude 4.6/4.7 自适应思考（`thinkingDisplay: "omitted"`、`xhigh` 按 `thinkingLevelMap` 收敛防错发）、非自适应 Claude `1024/256/1280` 预算安全门禁、OpenAI/兼容网关隐式推理与工具续轮降级、`high/xhigh/max` 600s 流超时及前缀哈希锚点；在 `transport.ts` 底层发网紧前一行接入同步 `beforeSend` 钩子消除 SDK 内部微任务竞态。
- **长篇记忆与声音保真（零额外 Token 成本）**：新增 `studio-voice.ts`（单说话人全品类引号对白声纹 RAG，拦截多说话人/混用引号/冒号引入误归属）、`studio-state-index.ts`（跨章物理伤势/物件/债务/承诺/退场状态账本，受 `W/R/POV` 约束）与 `studio-style-evidence.ts`（文风节奏量化继承）；`studio-materials.ts` 接入公开伏笔一键织入（`weaveForeshadowIds` 升级 `required: true` 且全轮复核、对齐书仓 160,000 字符 Unicode 叙事 ID 契约）。
- **导演式起草、反套路破局、微创润色与三人读者团盲测**：新增 `<5ms` 离线 `prose-quality.ts`（五类中文小说 AI 腔调/模板句/重复小动作/替读者解释/章末说教诊断 + `verifyReplacementSafety` 替换安全门禁与数字/否定词变化告警）；升级 `creative-methods.ts`、`studio-output.ts`、`studio-session.ts` 支持 5 拍戏剧导演与反派理性博弈指导、反套路三选一破局（严格 3 个互异非空场景走向）、三人读者团盲测（`retention` / `deduction` / `character` + 本机全 8 源底牌防泄底硬拦截，基于 `viewAt().facts` 避免误杀已公开事实）及双写法并发赛马（`action` vs `subtext`，同 `raceGroupId` 绑定完整授权任务快照消除竞态与篡改）。
- **极简新手 UI 与安全边界彻底闭合**：`StudioDesk.tsx` / `StudioManuscript.tsx` / `StudioNotes.tsx` / `studio.css` 以轻胶囊/小徽标无缝接入上述能力（保留全部既有 `data-testid`），`ChapterEditor.tsx` 新增 CM6 `critiqueAnchorField`（`StateField` + `mapPos` 跨版位移追踪并拦截私密批注行），`App.tsx` 与 `studio-adoption.ts` 双端强制选区采纳同基版哈希且经 `preservesPrivateNoteLines` 保护相邻 `%%` 行首换行；`packages/zhibi-narrative` 闭合 `F01/F02` 整稿 `%%` 投影定位、统一含顿号复合秘密分句、以 `min(W, R)` + `observationRanges` + `hasForeignExclusivePerception` + 场景 `worldAsOf` 构造唯一真源 `view.publicTerms` 并实现桌面与独立 `compile()` 双向单调不动点收敛；`packages/zhibi-book` 对 `INVALID_FORESHADOW` 诊断保全 `protectedNote` / `hasUnextractableNote`。
- **最终验证证据（同一最终构建）**：`pnpm -r build`、`pnpm typecheck`、`repository_check.py --scope m1-a` 全部退出 `0`；快测全量 **823/823 通过**（`@zhibi/book` **111/111**、`@zhibi/narrative` **134/134**、`@zhibi/cloud` **76/76**、`@zhibi/engine` **7/7**、`@zhibi/desktop` 29 组快速契约 **495/495**）；5 套 Electron 真实窗口验收串行 **28/28 通过**（`m1-1` **7/7**、`audit-experience` **3/3**、`workbench` **8/8**（`伴写 · 1000 长段跨行` 首次超时后单独复跑 `1/1` 3.41s 通过）、`m1-5` **6/6**、`m1-5.science` **4/4**）。当前改动尚未提交/推送；商业云实连、自定义网关实连、macOS 原生中文输入法与作者本人实稿体验仍待验。

**2026-12-26 · 三轮独立对抗审计修复闭环（`0 P0 / 0 P1`）**　在现代 UI/UX 重构与 5 大生产力升级之上完成三轮独立审修闭环（`apps/desktop/src/main` 与 `preload` 零改动）：
- **首轮审计修复（7 项：`2 P0 + 4 P1 + 1 P2`）**：`search-content.ts` 增加等长空格遮罩 `maskPrivateNoteLines` 阻断 `%%` 行进分词与实体提及；`zhibi-narrative` 隔离 `%%` 行范围并在 `review` 剥离、`selectionBoundaries` 自动避让；`saveStyle` 改为 `YAML.parseDocument` 无损更新并补齐 `styles.fileHashHex` 与交换后暂存清理；`App.tsx` / `ManuscriptImportModal.tsx` 完善导入错误保留与 `pendingImportRef` 清理；`ChapterEditor.tsx` 悬停卡按阅读序过滤事实、`daily-progress.ts` 改为单章当日最高水位线防撤销虚增、`StudioDesk.tsx` `@` 点名屏蔽邮箱。
- **次轮二阶审计修复（5 项：`2 P1 + 3 P2`）**：
  - `R2-P1-1`（`packages/zhibi-narrative/src/visibility.ts`）：移除对 `%%` 原行的无条件 `protectLiteral`，仅对长度 `>= 6` 且不在公开实体名/别名/章名集合中的实质备忘与分句登记字面量黑名单，避免短词书签 `%% 崔掌柜` 误杀全书人名；行范围硬隔离与 `review` 剥离仍无条件生效。
  - `R2-P1-2`（`apps/desktop/src/renderer/style-analyzer.ts`、`StyleWorkshopModal.tsx`、`packages/zhibi-book/src/save.ts`）：文风样章提取跳过多句 `%%` 行且 `prefix / suffix` 严格限同行；`saveStyle` 拒绝引用 `%%` 行或缺失基线哈希覆盖已有 `styles.yaml`，补齐 `isCurrentBook()` / `checkoutVerdict() === "ok"` 检出校验、字节不变短路与并发冲突换出件转存恢复区清理。
  - `R2-P2-1 ~ R2-P2-3`：`studio-materials.ts` 补齐「单段正文 + `%%` 批注」裁剪返回干净单段；`App.tsx` 导入消费增加 `entities.length === 0` 与循环内 `bindingRef` 切书中止；`ChapterEditor.tsx` 悬停卡支持 `worldAsOf` 回溯过滤及 `Escape` / 滚动收起。
- **第三轮独立 Diff 终审**：逐文件复核上述全部改动，确认 **`0 P0 / 0 P1`**，无静默兜底与类型断言逃逸。
- **本轮验证证据**：`pnpm typecheck`、全仓 5 包 `build`、`repository_check.py --scope m1-a` 全部退出 `0`；`@zhibi/book` **110/110**（5 文件）、`@zhibi/narrative` **76/76**（6 文件）、`@zhibi/engine` **7/7**（1 文件）、`@zhibi/desktop` 快速契约与配置窗 **251/251**（22 文件，含新增 regression 用例）；同一最终构建串行通过 5 套 Electron 实窗验收（`m1-1` **7/7**、`audit-experience` **3/3**、`workbench` **8/8**（`伴写 · 1000 长段跨行` 首次超时后单独复跑 `1/1` 通过；先前 00:24–00:26 宿主机 1 分钟负载峰值达 `111.96` 导致首次 `quitWritingWindow` / `/json/list` 超时，回落至 `27.84` 后复跑通过）、`m1-5` **6/6**、`m1-5.science` **4/4**）。商业云实连、自定义网关实连、macOS 原生中文输入法与作者本人试用仍待验。

**2026-12-25 · 调研驱动的 5 大核心生产力升级（`dev_co` 全量落地）**　在现代 UI/UX 重构之上，按 P0 → P2 顺序全部完成并保持 `apps/desktop/src/main` 与 `preload` 零改动、原件真源与 `W/R/POV` 隐私边界不变：
- **去程序员化 + 平台发布净稿 + 单章快照**：`BookRail.tsx` 新增 `formatDiagnosticBadge` 人话诊断标签与底部可点击「个人文风 · 从样章提取」（保留 `sr-only` 断言兼容）；`EntityPanel.tsx` / `StudioFactForm.tsx` 隐藏工程黑话并折叠内部标识；新增 `clean-manuscript.ts`（剥离独占行 `%%` 私密备注、保留正文 `%`、全角两格缩进、未闭合标点提醒）与 `chapter-snapshots.ts`（单章 15 条本地快照对比还原），接入 `ChapterHeader.tsx`。
- **外部旧稿一键切章导入建书**：新增 `manuscript-import.ts`（UTF-8 strict + GB18030 自动回退、对话引号防误切、序章与 Markdown Frontmatter 剥离）与 `ManuscriptImportModal.tsx`，接入 `BookShelf.tsx`、只读诊断救援页及 `App.tsx` 复用 `openBook(new) + createChapter + save` 零特权导入流水线。
- **受控 `saveStyle` + 个人文风工坊 + 定稿提炼设定**：在 `@zhibi/book`（`types/save/repository/protocol/client`）新增 `saveStyle` 原子写入（含越界软链拦截、引文真实性校验、基线哈希保护与原子交换）；新增离线零 Token `style-analyzer.ts`（句长/对白/短段指纹与忌用词避让作者习惯）及 `StyleWorkshopModal.tsx`；右侧栏新增「提取本章新设定」一键入口。
- **CM6 指尖 AI 心流 + 中文码字人体工学**：新增独立存储 `editor-ergonomics.ts`（`zhibi.ergonomics.v1`）与 `ReadingSettings.tsx` 4 项开关；`ChapterEditor.tsx` 接入首行两格视觉缩进、`%%` 私密备注高亮、非组字态中文成对标点补全、打字机居中滚动、视口内人物/设定下划线与防剧透悬停卡、`⌘K`（`Mod-k`）原位 AI 毛玻璃指令条及 `+++` 行尾回车续写（`Prec.high` 优先于默认回车）；`StudioDesk.tsx` 接入 `@` 万物点名菜单。
- **日更目标环 + 页边审稿锚点 + 全题材叮嘱 + 双槽模型路由**：新增 `daily-progress.ts` 与顶栏 `daily-word-pill`（含近 7 日柱状图与目标切换）、`ChapterEditor ↔ StudioDesk` 页边审稿波浪锚点点击定位、跨题材快捷创作叮嘱胶囊，以及 `model-routing.ts` 审稿/提炼自动选用轻量辅助模型（可随时覆盖）。
- **本轮验证证据**：`pnpm typecheck`、全仓 5 包 `build`、`repository_check.py --scope m1-a` 全部退出 `0`；`@zhibi/book`（含新增 `save-style.contract.test.ts`）**109/109**、`@zhibi/narrative` **74/74**、`@zhibi/engine` **7/7**、`@zhibi/desktop` 快速契约与配置窗（含新增 `manuscript-import`、`clean-manuscript-snapshots`、`style-analyzer-ergonomics`）**22/22 文件，248/248 全部通过**；5 组串行实窗 Electron 验收全部通过（`m1-1` **7/7**、`audit-experience` **3/3**、`workbench` **8/8**、`m1-5` **6/6**、`m1-5.science` **4/4**，其中 `workbench` 的 `伴写 · 1000 长段跨行` 首次超时后单独复跑 1/1 通过）；并完成最新实窗截图目检。未提交、未推送；商业云实连、自定义网关实连、macOS 原生中文输入法与作者本人试用仍待验。

**2026-12-25 · 现代 UI/UX 重构**　仅改动桌面表现层（`apps/desktop/src/shared/paper.css`、`apps/desktop/src/renderer/`、`apps/desktop/src/profile/`）与 4 组 UI 契约测试，未触碰书仓、叙事隐私、CM6 落稿权、Main/Preload/Utility 安全边界与恢复语义。
- **现代设计系统**：移除旧宣纸褐底与山水船印 SVG（`<Landscape />`），改用清透冷白 / 深邃石墨灰中性基底、靛紫（`#5B5BD6` / `#7C82FF`）主强调色与青绿（`#0D9488` / `#2DD4BF`）参考色、无衬线 UI 层次与大圆角卡片；仅在正文阅读与写作舞台（`.formal-stage` / `.reading-specimen`）保留可选「纯白 / 暖纸」护眼纸色切换（`zhibi.paper.v1`）。
- **灵感直达首页**：中心化单句灵感输入卡（3 个多题材灵感胶囊、`直出首章 / 先聊走向` 分段切换、一键选目录建书入场）、次级双卡快捷入口（`新建空白书` / `打开文件夹`）、可折叠手工路径区与 Bento 渐变封面书库画廊；首章无材料时支持一键直发，取消强制“0 材料复核墙”。
- **统一写作舞台与右侧 AI 伴写**：顶栏新增可折叠左侧栏按钮（`⌘\`）与 `AI 模型` 实时连接状态点；左侧检索升级为现代搜索栏胶囊；选区浮条升级为毛玻璃胶囊工具条；合并并统一右侧 `AI 伴写` 与 `写正文 · 聊剧情 · 大纲` 分段切换、悬浮圆角输入框与空态快捷提示词，同步现代化独立受信 `AI 模型设置` 窗。
- **本次构建验证**：`pnpm typecheck` 与 `pnpm --filter @zhibi/desktop build` 退出 `0`；11 组桌面快速 UI 契约测试 **152/152 通过**；4 组串行实窗验收全部通过（`audit-experience.desktop.test.ts` 3/3、`workbench.desktop.test.ts` 8/8、`m1-1.desktop.acceptance.test.ts` 通过、`m1-5.desktop.acceptance.test.ts` 6/6），覆盖 `1380×880` 与 `1000×660` 视口及 `840×570` / `554×472` 模型设置窗，并完成 15 张最新实窗截图目检。未改动底层引擎与核心逻辑；商业云实连、自定义网关实连、macOS 原生中文输入法与作者本人上手体验仍待验。

**提交与归属状态**　基于 `main` 基线 `f437ad0` 获准按归属分两次提交并同步至 `origin/main`：
- 协作规则：`AGENTS.md` 与新增的 [engineering-rules.md](engineering-rules.md) 单独成组提交，避免遗漏被引用新文件。
- 产品与测试：`packages/zhibi-book`、`packages/zhibi-narrative`、`apps/desktop` 下的目标 18 审计修复、现代 UI/UX 重构、五大生产力升级、三轮对抗审计修复与本记录文件合并提交。本机忽略目录 `.project-workflow/` 不纳入提交。

**按问题定位**　下表为相对仓库根的路径。修表摊、家书和栖港是测试样书，产品保持全题材自由创作。

| 已完成 | 实现入口 | 先看哪组回归 |
|---|---|---|
| Core-1～3 正式原句与文风取材、跨视角保密、公开词查据。按实际场景、世界时点与读者进度判定，空接续提示核对 | `packages/zhibi-narrative/src/{materials,observations,visibility,compile}.ts`、`apps/desktop/src/utility/studio-materials.ts` | `visibility-continuity`、`tool-privacy`、`studio-materials-visibility-continuity` |
| Core-4 续章显式引用讨论时采用更正或撤回，旧候选审改保留原决定。原问题复现在会话接口 | `apps/desktop/src/utility/studio-{premises,session,input}.ts`、`src/shared/studio-contract.ts`（桌面包内） | `continuation-premise`、`studio-premises` |
| UI-P0～P2 三种开书方式、默认分屏、参考摘要和单次发送、双稿宽屏、选区浮条、人物事实、因果排查、主题与模型档案 | `apps/desktop/src/renderer/` 下的 `BookShelf`、`App`、`BookRail`、`ChapterHeader`、`StudioDesk`、`useStudioLivePreview`、`EntityPanel`、`StudioImpact`，另见 `apps/desktop/src/profile/` | `audit-experience`、`studio-workbench`、`workbench`、`studio-watch` |
| 实窗启动失焦恢复，限测试驱动的单窗无书阶段。系统最初失焦原因未确定 | `apps/desktop/test/support/m12-{window.ts,main-probe.mjs}` | [主动失焦验证](../.project-workflow/repair-audit-vLiAYp/recovery2/audit.json) |

**可复用证据**　12 月 20 日构建 `023519b614bf`。交接时重算了 [222 项源码和配置](../.project-workflow/repair-audit-vLiAYp/full6/source.json)及 [21 份产物](../.project-workflow/repair-audit-vLiAYp/full6/result.json)的哈希，均与验收时一致。交接仅改文档，未重跑应用测试。以 [verified.json](../.project-workflow/repair-audit-vLiAYp/verified.json) 和 `full6` 为最终结果。127 项探针通过，类型检查与构建通过，`ZHIBI_TEST_NATIVE_WINDOW=1 pnpm test` 通过 594 项、默认跳过 2 项。长书另跑通过，原生输入仍待验。[61 个创作实窗](../.project-workflow/repair-audit-vLiAYp/full6/audit.json)覆盖六项、四入口和 A–E，290 次受控请求、55 次非空工具续轮、[16 组变更对照](../.project-workflow/repair-audit-vLiAYp/full6/counterfactuals.json)。[首章引导](../.project-workflow/repair-audit-vLiAYp/guide2/audit.json)及[界面专项](../.project-workflow/repair-audit-vLiAYp/native2/audit.json)单列。[34 张实窗截图](../.project-workflow/repair-audit-vLiAYp/compare.html)和探针均在本机忽略目录，勿清理或纳入提交。

**接下来**　优先按作者反馈复现。没有新反馈时，从下方「直接试用」走首章手改、冷开续章，记录首处卡点、实际带入的原句及作者是否愿意留稿。无新增实连授权时用隔离虚构样书和受控响应。商业云此版未复测，自定义网关未实连，原生中文组字及 M1.6 作者留稿独立待验。仅有交接需求时无需重跑全仓。改动后按影响验证，阶段交付再用同一构建联合复验。

**协作状态**　代码实现曾用 agy Gemini Neon XHigh，交接时默认 tmux 中没有 `zhibi:agy`。后续有代码任务时先核对会话和归属。若仍缺失且会话名空闲，在仓库根用 `tmux new-session -d -s zhibi -n agy -c "$PWD" 'agy --no-server --model gemini-4-neon-xhigh --effort xhigh --mode auto'` 恢复。按文件分工，不并发争用实窗焦点。

### 试用与历史入口

**2026-12-20 · 独立审计复核**　[问题与范围](../.project-workflow/audit-2026-12-20-f437ad0.md) · [本轮验证](#目标-18-独立审计复核) · [七组实窗对照与首章实操](../.project-workflow/repair-audit-vLiAYp/compare.html)。核实并修复 Core-1 至 Core-4，完成书架、分屏创作、设定与长书导航的 UI-P0 至 UI-P2。以下本机证据链接在验收机上可用。

**直接试用**　在仓库根运行 `pnpm --filter @zhibi/desktop start`。新书架点「带我写第一章」，填想法、选新目录，再选择自己写或配置模型。已有书可从「切换或新建」回书架。首章采纳后手改一句，等「已保存」，关窗重开点「写下一章」，只说“继续”。在参考摘要里核对刚改的原句。

**目标 18 · 从一句话到两章。** 这次用同一个主题走完直写、选方向、改前提、挑写法、保留原句、局改、采纳、手改和冷开续写。已有三本用指定 OpenAI 档案写出的虚构样书。题材自由选择，栖港是按需启用专业辅助的一个例子。[试用与修复](#目标-18-实连试用与交互审计) · [本地反例](#目标-18-从一句话到两章) · [仍需验证](#下一步)

**2026-12-14 · 带我写第一章**　[提交前试用](#目标-18-提交前试用) · [首章实操与复验](#目标-18-首章实操) · [试用书架](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/ferry-recent-1380-9i3km4gt/ferry-recent/00-shelf.png) · [九本虚构样书](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/books18/inventory.json) · [已启动的试用窗口](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/window.json)。首次点击「带我写第一章」，也可以直接写、聊或打开已有书。跳过后，在首页点顶栏「新手引导」→「重新选择起步方式」。保留[上一版三条起步路径](#目标-18-首次使用引导)。

**2026-12-14 · 从空书到下一章**　[实窗前后对照](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/compare.html) · [逐项复核与验收](#目标-18-通用创作与新手体验复核) · [联合执行包](../.project-workflow/m1-4-m1-5-execution.md#再试用后的通用修复与上手) · [九本虚构书](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/books18/inventory.json)。本页的 `.project-workflow` 链接和试用书架仅在验收机上可用。新克隆按[快速启动](../README.md#环境要求与快速启动)构建，用 `pnpm --filter @zhibi/desktop start` 开日常书架。

```sh
cd "$HOME/work_space/zhibi"
pnpm --filter @zhibi/desktop start --user-data-dir="$PWD/.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/books18/userData"
```

1. 「带我写第一章」→ 输入自己的想法或点「试填示例」→「选保存位置」→ 选一个新的空文件夹 →「新建一本书」→「我自己写」。在下方正文写开头，点「写变化」，写出人物的反应，再点「写结尾」。正文保存后点「完成第一章」→「完成引导」。从左栏回读，从上方「写下一章」继续。试用书架没有模型档案，手写全程离线。已配好模型时也可选「预览取材」，核对后亲自发送，读完点「采用为新章」，再亲手改一句。
2. 想看改稿，用《渡口的铜扣》→《靠岸以前》，选“一枚旧铜扣”→「精修选区」→「五感扩写」→「预览取材」。回原稿还可选它「埋伏笔」，在《迟到的船》选“那枚铜扣”回收。把第二章前移看看时间冲突，取消后仍可回到原句。
3. 想看跨章和旧稿，读《修表摊》第二章，打开「主题记录」→「创作笔记」找 D2《打烊》，回到讨论比较同场两种写法。「写下一章」能预览实际接续依据。换《戏园散场》看大纲、运行记录，再到《江岸夜话》展开另一个方向，确认前原决定保留。

《渡口的铜扣》是可改的三章练习稿。余下八本来自本次受控运行的独立副本。日常书架和试用书架分开，受控稿件供核对流程与版本关系，无法评价模型的写作品质。

**回看上轮问题**　在仓库根启动下方书架。点《最后一袋底片》→「排版」→「温纸」和 20 号，读《七点以前》末段，再读《门槛》里梁姨拿钥匙的动作。选一句看就地出现的精修入口。进「主题记录」对照 B 与 B2 的押金句。要复现当初的整章审稿，改用第二个书架，在主题中选 B →「审稿」→「连续性审校」→「预览取材」。可用[当时的完整审稿指令](#原试用审稿指令)复核。这两份是从同一本虚构样书分离的两个时点，无模型档案，供离线复核。[本轮证据](#目标-18-独立试用复核与工作台修复) · [联合执行包](../.project-workflow/m1-4-m1-5-execution.md#试用修复与工作台联合决策)

```sh
cd "$HOME/work_space/zhibi"
D="$PWD/.project-workflow/m1-4-m1-5/independent-fix-PwBqGc"
pnpm --filter @zhibi/desktop start --user-data-dir="$D/film/userData"
# 退出后按需打开采纳前的审稿现场
pnpm --filter @zhibi/desktop start --user-data-dir="$D/film-prior/userData"
```

**另两本实连样书**　双击 `$HOME/work_space/zhibi-read18-SJzbQd/启动执笔.command`，点《小摊上的钟》，读《待取》最后一句，再读《过夜》开头和结尾。看谁拿走当票、谁留下表、摊子还能不能交。打开「主题记录」中的同一主题，点「B2 待取」看原句和局改，再点「查看正式稿」读回手改。进「聊一个主题」回看两种写法，交换左右后仍可追到实际用了这段写法的稿版。《栖港三年》可从《留台》读到《本站时间》，对照「意见」中的站长原话和旁白硬伤。[两书目录和指纹](../.project-workflow/m1-4-m1-5/live18-XUTBYS/release/live-books.json)

**启动当前构建**　在仓库根执行 `pnpm --filter @zhibi/desktop start` 使用日常书架。双击入口使用同一份本机 `apps/desktop/dist` 和独立书架，等效命令如下。两书只迁入虚构作者文件和各自的创作记录，未复制档案、恢复稿和索引。阅读不会发起生成。

```sh
cd "$HOME/work_space/zhibi"
pnpm --filter @zhibi/desktop start --user-data-dir="$HOME/work_space/zhibi-read18-SJzbQd/体验书架/userData"
```

**受控回读**　[另有八本受控虚构样书](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/books18/inventory.json)。在仓库根用 `pnpm --filter @zhibi/desktop start --user-data-dir="$PWD/.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/books18/userData"` 打开《修表摊》，读《打烊》《半张票》，再看「主题记录」→「创作笔记」→「D2 打烊」。界面显示的兼容网关名称来自隔离的受控测试，副本无档案或凭据。这些应答可以复核取材、版本和采纳，文稿效果请读上面的两本实连作品。

**创作路径**　选择空目录新建书，在「写成整章」输入几句话即可直写。若想先比较，在「剧情讨论」选走向，用「方向」更正作者原话或记「私密便签」，点「试两种写法」。读完可交换左右、点句保留、两份都不要，或填一句反馈并采用。起草后选原文或点「返修选区」找一句，读差异再决定是否采用。保存正式手改，关闭重开，点「写下一章」，可展开「上章衔接」或只写“继续”。选择写法、生成、采用分别由作者发起。

**目标 16 历史体验入口**　双击 `$HOME/work_space/zhibi-studio-v16-9hgjvmpy/启动执笔.command`。先在《栖港收报簿》点「主题记录」→「地球与栖港殖民地……」→「意见」或「聊一个主题」，向上滚动看三种走向。《江岸夜话》先打开第四十三章，在「老崔究竟认没认出来……」主题查看 B2、B3、合写和续章。《戏园散场》先打开《戏台》，选择旧戏园主题，点「聊一个主题」向上看矩阵；《离岸与鱼符》可直接点「因果热力」。另含空书、直写两章、家规和雾季书铺。全部回读本都是受控虚构样书，七份台账逐字节迁入独立 `userData/studio/`，不带模型档案、恢复区和旧索引。新生成须先从独立受信窗口配置档案，只有作者可选择采用。该包依赖本机仓库已安装的 Electron，不是可在其他机器安装的发行包。[目录与指纹](../.project-workflow/m1-4-m1-5/repair16/check3/delivery.json) · [两个入口与八本书实测](../.project-workflow/m1-4-m1-5/repair16/check3/smoke-report.json) · [离线 B3](../.project-workflow/m1-4-m1-5/repair16/check3/smoke-jKY41x/江岸夜话B3.png)

[目标 18 试用](#目标-18-实连试用与交互审计) · [目标 17 修复](#目标-17-联合审计与修复) · [下一步](#下一步) · [全题材与专业能力](architecture/HARNESS_ARCHITECTURE.md#全题材与专业能力) · [原型实测](#原型与接口复核) · [两章验收](architecture/HARNESS_ARCHITECTURE.md#两章创作验收)。本机唯一执行包见[一句话到两章](../.project-workflow/m1-4-m1-5-execution.md#一句话到两章)。

## 当前决定

- 目标 18 的本章约定跟随主题、章目标和所选决定。试写是讨论回信，选中后只借写法。必留句逐字检查，返修只替换给定范围。只留本机的备注不参与出站。新章按最新正式稿和可见范围查证，不继承上一章的知情权。

- v5.1 沿用方案 B。正式章以书中的 Markdown 为准。主题、决定、候选版本、审稿意见和采纳关系实际保存在书外 `userData/studio/`，按真实书目录和书 ID 隔离。系列资料跨书复用留到后续切片。
- 四个入口按[原型定型](architecture/HARNESS_ARCHITECTURE.md#创作工作台与原型定型)补齐。大纲矩阵按章对照多线、人物关系、选择与后果，安排可改、可重开、可交给指定章。沉浸写作支持前文分屏和选区对白精修、五感扩写、去套话、个人文风。因果热力从设定或伏笔回到原句和受影响段落，只改选中的一处。赛马审稿要能合写、盲读、查依据和按意见修订。保留无大纲直写。
- 任何题材都能直接描述自己的规则和写法。专业方法按任务推荐、组合、增减或关闭，无预设也能用 `discuss / draft / revise / review`。科技推演、社会演化、悬疑线索与角色认知是当前例子。科幻用 E 验证边界、代价和长短期后果，区分科学常识、合理外推、虚构假设与待查说法。无需给全书分类，不强制通用任务返回科学字段。
- 「聊一个主题」与「写成整章」共用会话。直写自动留主题。追溯作者有效前提和更正、撤回，只用本次明确选择与获准材料。调整场景次序要改变稿件。选择方向、预览 A/B 和采纳正文分别生效。一个主题可服务多章，一章可引用多个主题的决定。
- 发起时固定目标和引用。旧候选审改默认沿用其决定与视角，明确改用新版时以实际来源记账。合写按面板标明候选 A、候选 B 和可选正式基稿，保留双亲。迟到结果留在原版旁。局部修改只替换选定范围。采纳经 CM6 与匹配耐久回执落稿，下一章服从正式手改。[创作会话](architecture/HARNESS_ARCHITECTURE.md#12-创作会话契约) · [采纳](architecture/HARNESS_ARCHITECTURE.md#14-从候选到正式稿)
- 一本书由 `outline.yaml`、章节 Markdown、实体 YAML 和可选 `styles.yaml` 构成，`.zhibi/cache/index.sqlite` 随时可重建。打开已有书先识别目录，保全作者文件的路径和原始字节。发现 `.zhibi/state.db` 时优先只读诊断，保全原件与 WAL/SHM 旁文件。仅挂载清单有效且书卷身份明确的 v1 书。`outline.yaml` 须包含 `foreshadows` 数组，空数组有效。疑似缺库的 v4 投影、损坏或缺失的根清单、未知格式或版本及不明非空目录也只读诊断。
- 显式新建书可用尚不存在的目录或空目录。已有目录仅允许 `.git` 实目录、格式为 `gitdir: <非空路径>` 的普通 `.git` 指针文件，以及普通 `.gitignore`、`.DS_Store` 的任意组合。指针仅校验文本，支持带空格的相对或绝对路径。所有准入条目原样保留，发现其他条目即在写入前拒绝。
- 开书采用两阶段交接：utility 先完成候选挂载或诊断识别并回复 `open_book_prepared`，但保留当前工作区；仅当 Main 在 15 秒内接受并发送 `commit_open` 后，utility 才撤销旧书、交付端口并回复 `open_book_committed`。Main 超时发送 `abort_open`；超时后迟到的准备结果若已无等待项，Main 直接回发 `abort_open` 丢弃候选。候选准备或提交失败时保留当前活端口。诊断结果同样在提交时才撤销旧工作区。utility 退出后撤销失效挂载，以 `existing` 模式重新识别原目录。识别失败时窗口回到空闲。
- v1 章节改名保留 ID，跨卷按目标卷检查 `order`。孤儿卷不入阅读顺序，其中可确定的章 ID 参与全书查重。重 ID 暂停按该 ID 读写。同卷仅 `order` 重复时各章仍可按 ID 独立读写，依赖该先后的操作暂停。实体文件名须与内部 ID 一致，坏文件或冲突实体待复核，健康章节仍可用。隐藏、临时文件不登记。
- `read({diagnosticPath})` 只读预览当前挂载的 `list` 已列出的异常 MD/YAML 原件。读取时复核书根和链接边界，越界只报路径。保存正文仍按章 ID 提交。
- 写作 Preload 现有八个壳方法，新增的 `configureProfile()` 只打开受信录入窗。桌面在同一物理端口分流 `workspace_req` 和 `studio_req`，书仓受理固定的 `saveFact`，创作帧受理五项业务命令。旧 `workspace_req.run/cancel`、v4 动态帧及明文凭据通道仍拒绝。另存由系统对话框选择目标，Main 拒绝覆盖现有文件或写入当前书根。
- M1.3 由 `@zhibi/book` 的独立 Worker 复用 v1 文件发现，维护 `.zhibi/cache/index.sqlite` 的中文分词、FTS5 和实体提及。正式保存回执先发送，索引随后收到异步刷新通知。缓存、分词和查询不进入保存的等待路径。结果回读正式原文，携带章 ID、整文件哈希、完整原句及邻文。配角最后提及按卷章阅读顺序截断于当前正文光标。跳转复核目标章节，经现有离开握手保全当前稿件后，用 CM6 的 UTF-16 选区定位。
- M1.2 点哪章编辑哪章。主动新建立即在当前卷末落一份可重开的空 Markdown。改题只改章头 `title`，保留初始文件名。章头与正文共用快照、编辑序号与保存队列。停笔 1 秒、连续输入每 5 秒尝试保存已确认文字。`⌘S`、切章、切书、关窗立即 `flush()`，最新正式稿落盘后正常离开。
- 改题时短暂留空，暂停正式自动保存。主动保存或离开仍可保全空题本机稿，填好章题可继续正式保存。未编辑的原件移走时显示重读提示。Git 检出改变时，干净会话采用当前检出读取的章节。两种情况下都可直接切章和关窗。有未保存文字、正在组字或保存待确认时沿用保全与离开握手。
- 外改冲突留在当前章。正式 Markdown 由作者决定，继续输入只更新本机恢复稿。**只有最新已确认编辑序号的本机稿确实落盘，作者才可点「保留本机稿并离开」。** 仅在内存中时保留窗口供另存或复制。冷启动先显示磁盘稿，未决候选可预览、稍后处理。局部合并以作者核对过的磁盘章头为模板，撤销和重做只恢复章题或正文。显式采用整份原件按所选快照写入。正式采用成功后，同一章、编辑会话和检出中更早的待办收起，原件仍可按 `saveId` 读取。新章重送复核书身份和原检出。[恢复与离开](architecture/HARNESS_ARCHITECTURE.md#32-失去-ack-或发现外部编辑)
- 按 W、R、POV 逐轮复核作者前提、决定、历史、检索和工具结果。正文请求带有效人称和视角条件。未建卡的前文、缺少保护字段的旧选项都不能整段视为公开。区分经核对的操作对象与前文参考。事实由作者确认，写章不强制建卡或封章。[出站与取材](architecture/HARNESS_ARCHITECTURE.md#43-模型出站与作者日常操作)
- BYOK 受信窗口支持 OpenAI、Anthropic 和自定义 HTTPS OpenAI-compat 网关。Main 通过 `safeStorage` 加密档案，拒绝 `basic_text`，通过 utility 私有通道交付选定档案。写作窗口可见档案 ID、配置状态及供辨别的通道名称。缺档案时保留指令，配置后由作者显式发送。

## 原型与接口复核

**2026-12-12。** 本机隔离 Chrome 加载[归档 HTML](prototypes/zhibi-flagship-studio.html)，在 [Main 配置的两组尺寸](../apps/desktop/src/main/index.ts#L653)复演。以下数字是网页视口测量。归档页使用预置文本，以下现象只说明原型未能证明相应行为。后续桌面实现与运行证据见[最近验证](#最近验证)。

| 实际操作与观察 | 本次定下的要求 |
|---|---|
| [换脑洞后生成卷纲](prototypes/zhibi-flagship-studio.html#L2952)，提示成功，矩阵文本前后相同。[指令轨](prototypes/zhibi-flagship-studio.html#L2112)只存指令和回答等显示信息 | 同一主题改方向、换场景顺序，实际写章请求与正文要有可核对的差异 |
| [从矩阵进第 43 章再合入](prototypes/zhibi-flagship-studio.html#L3159)，目录选中 43，正文却变成 42 | 任务绑定明确目标，结果回原处，比较与采纳显示目标章 |
| [分别选 A、B](prototypes/zhibi-flagship-studio.html#L3261)，两版均显示[同一段预设文字](prototypes/zhibi-flagship-studio.html#L2210) | 比较所读的版本、实际替换的文本与重开后的正式稿，不能只断言出现成功提示 |
| [选中首段四个字](prototypes/zhibi-flagship-studio.html#L3212)要求只改所选，82 字符整段变成 56 字符，末句丢失。切走再回也未保留修改 | 返修保留选区外原文、手改和来源稿版，未采纳版本可在主题中找回 |
| 1380 × 880 分屏时中央区宽 816 像素。1000 × 660 时只有 436 像素，[两列](prototypes/zhibi-flagship-studio.html#L642)需 600 像素，正文被截，指令输入区只剩 82 像素宽 | 小窗先收侧栏，可同位切换版本。两种尺寸都要能读完、输入、改稿和采用 |

**接手基线。** 五项创作命令、运行事件、专业辅助、候选采纳、事实读写、叙事编译和绑定档案已有实现。复用[现有模块](architecture/HARNESS_ARCHITECTURE.md#一模块与权力边界)。本轮用最终出站、稿版与文件验证结果。四个入口各自需要可操作、有数据来路和可复核的真实结果。

## 验收标准

完整的故障场景、样书、平台范围和判据见宪章第六节。[切片与验收](architecture/HARNESS_ARCHITECTURE.md#六纵向切片与验收)

| 切片 | 需要取得的证据 | 状态 |
|---|---|---|
| M1.1 打开一本可携带的书 | 真实 Electron 窗口核对新建准入与重开、首屏零挂载与切书重连、冲突原件逐份预览及旧特权桥不可达。对比纯 MD/YAML 克隆书的路径集合与原始字节 SHA-256，复验外部探针正向对照与构建产物隔离。 | 已验证 |
| M1.2 安心写完一章 | [六项验收](architecture/HARNESS_ARCHITECTURE.md#m12-单章桌面验收)覆盖目标卷实际换出稿、真实中文输入及保存、冲突留稿后离开、冷启动恢复与桌面回归 | 原有 23 项单章实窗和新增失焦恢复通过。Apple 拼音父输入源未启用，原生输入与延迟待验 |
| M1.3 查回原文 | 中文全文检索、阅读截止位置的配角最后提及和原句跳转。用 1,500 章、约 300 万字样书核对冷建时码字与保存，测热查询延迟，重建缓存后引文仍可定位 | 普通检索及[本轮前台长书专项](#目标-18-独立审计复核)通过，冷建保存 P95 197.9 ms，热查 64.7 ms。原生输入延迟另验 |
| M1.4 在正确的视角里写 | B 操作对象与外部引用，D 家书、无卡跨视角、人称与事实纠正，E 两条路径的有效前提和保密 | [本轮同构建受控实窗](#目标-18-独立审计复核)覆盖 B、D、E 的指定正反例与两种尺寸。无人物卡且场景归属不明时仍保守取材 |
| M1.5 从主题到定稿 | 同一最终构建验四入口、开放题材与 A–E，检查候选、回执、手改和冷开续写 | [商业云普通创作与栖港 E](#目标-18-实连试用与交互审计)有修复前的实连证据。自定义网关未实连，未完整签收 |
| M1.6 两章真实创作 | 用原型未预置的新题，经真实模型写出作者愿意留下的两章。保留耗时、返修和重述次数，以及冷重开、外改恢复和无显式 AI 操作时零外发的证据 | 待验证 |

**历史计时**　M1.2 收尾构建的单章 `flush()` 到耐久回执 p95 为 **183.7 ms**（24 个实测样本）。M1.3 最终构建长书冷建期间的 `flush()` 到耐久回执 p95 为 **435.8 ms**（目标 ≤500 ms）。锁屏时采到的热查询到视口首条结果帧 p95 为 **71.2 ms**（目标 ≤250 ms），CDP 合成输入到匹配帧 p95 为 **25.1 ms**，每组 24 个有效样本。当时的热查询前台可见性和真实中文输入 p95 待验。本轮另见[目标 18](#目标-18-从一句话到两章)。

## 后续切片的复核事项

按切片归档证据，M1.4 与 M1.5 共用一次交付。下方 `S-` 开头的编号沿用早期审计，原有六项见[联合复核与交接](#联合复核与交接)，再审见[目标 17](#目标-17-联合审计与修复)。前台长书数据已在目标 18 单列。原生中文输入仍待补验。

### M1.2 单章保存与恢复

- **交换冲突与丢回执（S-P0-1）。** 在最后一次基线检查后换入外部稿 `Hx`，发布本地稿 `H1` 后终止真实 utility，再清理索引缓存并重启。核对基版 `H0`、本地稿和实际换出的稿件均可取回。缺少换出版本或等价耐久证据时保持 `Indeterminate`。冲突时标明正式路径当前版本，停止自动写回该路径，定时器仅更新本机稿。另覆盖主路径又出现 `H2` 的情况，需要写回时再次核对作者实际看过的版本，保住后来的磁盘稿和已合并的文字。
- **运行中切换 Git 分支（S-P1-1）。** 即使章文件哈希未变，正常自动保存和恢复重送也要核对检出上下文。检测到切换或无法确认归属时，留下恢复候选。书在仓库子目录或 linked worktree 中是两种可用的取证样例。
- **中文输入法（S-P1-2）。** 用真实 Electron 窗口及 macOS 中文输入法分别观察组合、确认和取消。作者文件只接收已确认的快照。组合期间较早的保存可以完成，迟到的回执不得把未确认文字标为已保存或打断候选框。保存延迟从 `flush` 起算。
- **章头与正文（S-P1-3）。** 一章的元数据和正文共用完整快照、单调递增的 `editSeq` 和保存队列。并发修改章头与正文后撤销、重做，核对未触及的注释和字段、最终文字及回执归属。M1.2 的保存应能在没有索引时独立完成。

#### M1.2 实施顺序与证据

验收定义见[宪章第六节](architecture/HARNESS_ARCHITECTURE.md#m12-单章桌面验收)。第 1、2 步及第 3–5 步自动化验证已在 2026-12-11 取得证据；原生输入法待补验，见「最近验证」。

| 顺序 | 入口与交付 | 本步可复核的结果 |
|---|---|---|
| 1. 验证目标卷 | 读宪章 §3.1、§3.2 和[旧写盘函数](../packages/zhibi-engine/src/outbox.ts#L93)。在隔离样书完成下表的四组实证。 | 已通过：独立新进程仅凭 `saveId` 找回实际换出的 `Hx`，观察器逐字节核对；A/B1/B2/C/D 各自符合预期。证据见「最近验证」的 M1.2 第 1 步。 |
| 2. 接文件仓与端口 | [章快照与文件仓接口](../packages/zhibi-book/src/types.ts#L250)、[读取与身份发现](../packages/zhibi-book/src/repository.ts#L824)、[保存服务](../packages/zhibi-book/src/save.ts)、[端口分发](../packages/zhibi-book/src/protocol.ts#L38)。实现新章无覆盖、已有章按 ID、整文件基线、同一保存重送、恢复记录与实际换出稿关联。 | 已通过（2026-12-11）：字节保真、新建重送只有一章、注释/未知字段/BOM/CRLF 保留、整文件基线冲突、交换窗口外部 Hx 取回、结果回执丢失补 Saved、证据缺失 Indeterminate、能力缺失保护原件。恢复区在书外；契约测试 12 项通过。 |
| 3. 接真实编辑器与离开 | [CM6 编辑器](../apps/desktop/src/renderer/ChapterEditor.tsx)、[单章会话](../apps/desktop/src/renderer/chapter-session.ts)、[Main 离开协调](../apps/desktop/src/main/index.ts)。章题与正文共用撤销历史、快照和保存队列，等待组合结束再放行。 | 定向契约 4/4；实窗自动调度、快捷键、切章、切书、关窗、退出与合成组字通过。真实系统输入法待验证。 |
| 4. 联调冲突与恢复 | [比较与恢复 UI](../apps/desktop/src/renderer/RecoveryComparison.tsx)、[真实 Electron 验收](../apps/desktop/test/m1-2.desktop.acceptance.test.ts)。覆盖外部改稿、Git 检出、同会话重连、冷启动与最新本机稿离开。 | 实窗通过：三个 utility 中断点及缺件、隔离真实 Git 切分支、H2、留稿离开与冷启动显式采用。 |
| 5. 桌面交付 | 在同一目标机核对宪章六项和 M1.1 回归，保留独立文件比对、进程时点、窗口截图和 p95 原样本。 | 最终四项项目检查退出 `0`，M1.2 桌面自动化 23/23，M1.1 实窗回归 5/5（含正向对照）。原生拼音及其 p95 因输入源阻塞待验证。 |

**第 1 步如何判定（本卷已验证）。** 优先用实际书库预定的 macOS 本地卷。未另指定时，可在工作区所在卷的仓库外建一次性样书，记录实测卷标识、文件系统、正式路径与同目录暂存件的 `st_dev`，以及书外恢复区所在卷。可先考察 Darwin 的 `renameatx_np` 配合 `RENAME_SWAP`。系统声明和卷能力标志只作预检。[Apple 交换语义](https://raw.githubusercontent.com/apple-oss-distributions/xnu/main/bsd/man/man2/rename.2)

| 隔离样本与中断位置 | 用新进程核实的结果 |
|---|---|
| 无外改，交换与同步完成，回执丢失 | 取回换出的基版 `H0`，核实主路径为目标版 `H1`，补发同一 `saveId` 的 `Saved`。不再交换，更新的本机候选仍在。 |
| 交换前终止 | 主路径仍是原版 `H0`，若独立写者已经换入外部稿则为 `Hx`。不得补报交换成功。 |
| 最后一次基线核对后，独立写者换入独有字节的 `Hx`。交换成功后阻止转存与回执，硬终止实际写进程 | 只凭 `saveId` 和应用持久现场找回真正换出的 `Hx`，保全 `H0/H1/Hx`，返回 `Conflict`，同时指出正式路径现版。 |
| 在另一隔离样本中移除唯一换出件，且无等价证据 | 结果是 `Indeterminate`。该对照只证明缺件时提示正确。卷能力通过仍须上一行确实找回 `Hx`。 |

用进程间同步信号固定上述次序，记录实际交换、同步、终止的位置及返回结果。若采用独立 helper，要覆盖真正执行交换的进程，记录原写者和新恢复进程的 PID。恢复进程仅能访问应用持久现场，不给它夹具字节、写者的源副本或预期常量。观察器独立逐字节比对并记录整文件 SHA-256、路径与时点。缺目标卷或运行条件记为环境阻塞，取回错误内容记为失败。安全另存是能力不足时的作者出路，卷验证仍待通过。进程中断实证限于本次环境。

### M1.3 搜索与索引

- **索引隔离（S-P1-6）。** 旧内核会在同一事件循环同步追平脏章。用词频有差异的固定样书（1,500 章、约 300 万字），在冷索引实际运行期间采样输入和保存 p95。重建后核对召回、跳转与热查询时延。[旧索引路径](../packages/zhibi-engine/src/workspace-kernel.ts#L456)
- **引文来源（S-P1-4、S-P0-2）。** 命中保留章 ID、来源快照版本、准确原句与必要邻文，供稍后的权限判断。用重复句、仅改一个否定字、段落移动及 `𠮷` 检查定位。原文失配或无法唯一消歧时撤下旧定位，作者本地全文搜索仍可查全书。[旧定位器](../packages/zhibi-engine/src/grounding.ts#L46)

### M1.4 事实与 POV

- **事实的输入与纠正。** 复用[类型化的事实与来源](../packages/zhibi-book/src/types.ts#L253)和[单实体提交](../packages/zhibi-book/src/types.ts#L362)。按[事实读写与续章取材](architecture/HARNESS_ARCHITECTURE.md#44-事实读写与续章取材)保留确认、重开、源句改动和冲突回归。无设定空书仍能起草。专业推演与已选计划不能自动写入设定。
- **原文出站（S-P0-2、S-P0-3）。** 分别核对读者位置 `R`、世界时点 `W` 和人物知情。跨 POV 检索、样章、工具后续轮、历史消息与缓存前缀都须有当前版本的准入依据。角色被提及、在场或与来源段采用同一 POV，都不足以单独授权整段。揭示或依据原句失配时先撤下受影响范围，范围无法划清才扩大到场景或章。全知视角仍受读者揭示约束。
- **家书正反对照（S-P0-2、S-P0-3）。** 在首轮及非空工具后续轮的最终请求中核对私密邻句、改写后的揭示句和已许可的公开动作。陆沉读信前、读信后、光标退回和闪回分别取证。反转旧盲区标签的泄密断言，覆盖活跃区拼入光标后段落的旧路径。[旧出站断言](../packages/zhibi-engine/test/engine.contract.test.ts#L367) · [活跃区拼接](../packages/zhibi-engine/src/skills/omni-director.ts#L562)
- **无 POV 与跨界选区（S-P1-5、S-P2-2）。** 录入允许“未知”。无 POV 时核对明确的公共事实与有依据的现场观察，伤势、外貌不自动公开。选区跨揭示点或视角时先在本地分段预览，由作者选择一段，按该段起点算 `R/W/POV`。尚未获准的分界句留在本地。
- **本轮准入复验。** D 保留原家书 22 次请求，补无卡跨视角和不同人称。B 保留合法任务对象，禁止借候选发送锁定资料。E [手动起草](../apps/desktop/src/utility/studio-materials.ts)和[选后直接写](../apps/desktop/src/utility/studio-session.ts)都须带有效前提，在首轮和带实际引文的工具续轮剔除标题、后果、历史和场景里的底牌。另测先普通讨论、后来才保密。见[§4.5](architecture/HARNESS_ARCHITECTURE.md#45-推演材料的出站边界)。

### M1.5 主题、云端候选与采纳

- **A–C 与原有玩法。** 复用[工作台](../apps/desktop/src/renderer/StudioDesk.tsx)与[单书端口](../apps/desktop/src/utility/studio-port.ts)。两条走向各自写章，调换场景顺序、切换决定版本、交换 A/B 合写都有可辨差异。B 手改 B2、按意见返修 B3、采用、撤销和再定稿后在原书完成 C。正式手改鱼符去向，冷开只说“从灭灯后继续”。另保留 A 直写、清索引重开与续章。两种窗口均验四个入口。
- **真实边界（S-P0-4）。** 受信档案入口继续走 [Preload](../apps/desktop/src/preload/index.ts)，保留[精确白名单、旧桥和旧帧拒绝测试](../apps/desktop/test/m1-1.desktop.acceptance.test.ts)。保留两个档案的端点配对与普通开书、查据不加载模型的检查。商业云与自定义网关分开取证，历史实连不授予新权限。
- **截断与续接（S-P0-3）。** [适配器](../packages/zhibi-engine/src/llm/pi-ai-adapter.ts#L308)带回 `stopReason`，[旧导演](../packages/zhibi-engine/src/skills/omni-director.ts#L740)未据此区分截断。新链路要核对停止原因和意图，覆盖工具中间回合、取消、超时与半章。用非空查据结果完成第二轮并取得实际用量，按通道能力验证思考签名。分开验证缓存亲和与服务端历史续接，换任务或撤回授权材料后不得暗带历史。[旧 wire 快照](../packages/zhibi-engine/test/engine.contract.test.ts#L465)
- **选择与落稿（S-P1-4、S-P2-1、S-P2-2）。** 保留[任意选区](../apps/desktop/src/renderer/ChapterEditor.tsx#L43)、一次采纳一次撤销、章末换行和[正式保存回执](../apps/desktop/src/renderer/chapter-session.ts#L336)回归。无文风档案时不强加题材与禁句。新建空章和写入正文分开核对。
- **E 与开放题材。** 保留栖港三轮原题，核验技术代价、短期与长期社会影响、三条不同解释、选第二条起草、四类审稿判断、局部返修、采纳、手改纸带去向及冷开续章。切回普通题材复验两种入口。另用无专门预设的家规与人物视角等自由要求走通写、审、改，核对关闭辅助和跨主题隔离。受控流程与实连效果分开。[场景 E 的完整输入与判据](architecture/HARNESS_ARCHITECTURE.md#科幻与悬疑组合验收)

### M1.6 两章真实创作

按[两章创作验收](architecture/HARNESS_ARCHITECTURE.md#两章创作验收)区分可交互样例、受控桌面测试与真实云端新题。检查最终稿保住手改，续章只说“从灭灯后继续”也能接住鱼符去向和人物所知。作者实际新题另记是否愿意留稿、用时、返修和重述次数。编辑、自动保存、冲突处理与重开期间零外发。4,000 字仅为可用的稿件负载样本。

[目标 18](#目标-18-从一句话到两章)已验证本地创作约定、同场试写、定向回修和接续。作者是否愿意保留两章，仍待新题实测。体验时间只作观察，接受与否由作者看稿决定。

## 代码导航

- `@zhibi/book` 负责新建准入、目录识别、原件读取、受控保存与恢复和端口契约。[包入口](../packages/zhibi-book/src/index.ts) · [新建准入](../packages/zhibi-book/src/create.ts) · [目录识别](../packages/zhibi-book/src/inspect.ts) · [保存/恢复服务](../packages/zhibi-book/src/save.ts) · [原生交换 helper](../packages/zhibi-book/native/rename-swap.c) · [只读契约测试](../packages/zhibi-book/test/book.contract.test.ts) · [保存契约测试](../packages/zhibi-book/test/book.save.contract.test.ts)
- **桌面浏览壳与启动**　原有打开、重连和诊断仍由 `@zhibi/book` 服务。模型适配在创作任务通过取材和档案校验后加载。[Shell 契约](../apps/desktop/src/shared/shell-contract.ts) · [Main](../apps/desktop/src/main/index.ts) · [Preload](../apps/desktop/src/preload/index.ts) · [utility](../apps/desktop/src/utility/engine-entry.ts) · [Renderer](../apps/desktop/src/renderer/App.tsx) · [桌面构建脚本](../apps/desktop/scripts/build.mjs)
- **M1.2 写作、离开与恢复**：[CM6 编辑器](../apps/desktop/src/renderer/ChapterEditor.tsx) · [单章保存队列](../apps/desktop/src/renderer/chapter-session.ts) · [YAML 章题局部补丁](../packages/zhibi-book/src/chapter-format.ts) · [Main 离开](../apps/desktop/src/main/index.ts#L717) · [比较与恢复](../apps/desktop/src/renderer/RecoveryComparison.tsx) · [真实桌面验收](../apps/desktop/test/m1-2.desktop.acceptance.test.ts) · [原生拼音验收](../apps/desktop/test/m1-2.native-ime.test.ts)。
- **M1.1 真实 Electron 验收与测试侧外部探针**：[桌面验收测试](../apps/desktop/test/m1-1.desktop.acceptance.test.ts) 与 `apps/desktop/test/support/{main-tripwire,utility-tripwire,utility-tripwire-entry,control-main,control-utility}.mjs`。
- **未删除的 v4 试验源码与存量文件**：`packages/zhibi-engine`（含 [旧内核](../packages/zhibi-engine/src/workspace-kernel.ts) 与既有契约测试）及未引用的 `apps/desktop/src/shared/presets.ts` 保持原样未删，未进入 M1.1 桌面运行时装配。保留与替换理由见宪章第五节。[现有试验代码的处置](architecture/HARNESS_ARCHITECTURE.md#五现有试验代码的处置)
- **M1.3 检索与跳转**　[Worker 接口](../packages/zhibi-book/src/search-index.ts) · [单书端口](../packages/zhibi-book/src/protocol.ts) · [检索面板](../apps/desktop/src/renderer/SearchPanel.tsx)。
- **M1.4 事实与叙事**　[YAML 局部事实补丁](../packages/zhibi-book/src/fact-format.ts) · [视角判定](../packages/zhibi-narrative/src/visibility.ts) · [出站编译](../packages/zhibi-narrative/src/compile.ts) · [桌面逐轮取材](../apps/desktop/src/utility/studio-materials.ts) · [家书实窗](../apps/desktop/test/m1-4.desktop.acceptance.test.ts)。
- **M1.5 创作与采纳**　[工作台](../apps/desktop/src/renderer/StudioDesk.tsx) · [创作会话](../apps/desktop/src/utility/studio-session.ts) · [本机记录](../apps/desktop/src/utility/studio-store.ts) · [正式回执关联](../apps/desktop/src/utility/studio-adoption.ts) · [受信档案](../apps/desktop/src/main/profile-store.ts) · [生产云端适配](../packages/zhibi-cloud/src/index.ts) · [直接写实窗](../apps/desktop/test/m1-5.desktop.acceptance.test.ts) · [讨论实窗](../apps/desktop/test/m1-5.discussion.acceptance.test.ts)。
- **专业能力接入点**　[专业辅助与推荐](../apps/desktop/src/shared/creative-lenses.ts) · [推演展示](../apps/desktop/src/renderer/StudioLenses.tsx) · [任务和决定类型](../apps/desktop/src/shared/studio-contract.ts) · [按任务组合的方法和线索](../apps/desktop/src/utility/creative-methods.ts) · [条件传播下限](../apps/desktop/src/utility/signal-limit.ts) · [创作取材](../apps/desktop/src/utility/studio-materials.ts) · [叙事编译](../packages/zhibi-narrative/src/compile.ts) · [桌面场景 E](../apps/desktop/test/m1-5.science.acceptance.test.ts)。
- **接手时的专业任务契约**　`lenses` 省略时按任务推荐，空数组表示本次不用。`optionMessageId` 可固定产生走向的答复。`expertise` 区分条件、依据和时间跨度，`clue / secret` 表达线索与解释，`assessment` 区分冲突、留谜、证词不可靠和证据不足。保留已有能力，另查作者前提是否完整、缺少保护字段时是否仍按本轮准入。方法标识在边界校验，无预设要求走自然语言。

- **创作入口与来源**　[提出、更正和撤回作者前提](../apps/desktop/src/utility/studio-premises.ts) · [无卡可观察句式](../packages/zhibi-narrative/src/observations.ts) · [原章授权范围与候选保留句](../packages/zhibi-narrative/src/materials.ts) · [大纲矩阵](../apps/desktop/src/renderer/StudioMatrix.tsx) · [单处影响预演](../apps/desktop/src/renderer/StudioImpact.tsx) · [稿版交换与差异](../apps/desktop/src/renderer/StudioManuscript.tsx)。
- **目标 18**　[创作约定与试写](../apps/desktop/src/renderer/StudioBrief.tsx) · [样段版本、必留句和场景出处](../apps/desktop/src/utility/studio-brief.ts) · [修表摊反例](../apps/desktop/test/studio-watch.contract.test.ts) · [同书两章实窗](../apps/desktop/test/studio-watch.desktop.test.ts) · [受控样文](../apps/desktop/test/support/watch-shop.ts)。
- **新反例与实窗入口**　[六项及扩展反例](../apps/desktop/test/studio-repair.contract.test.ts) · [前提与同句多来源](../apps/desktop/test/studio-premises.desktop.test.ts) · [矩阵、分屏精修、开放题材](../apps/desktop/test/studio-play.desktop.test.ts) · [因果热力](../apps/desktop/test/studio-impact.desktop.test.ts) · [按请求验渡口](../apps/desktop/test/support/m15-ferry.ts) · [按请求验栖港](../apps/desktop/test/support/m15-station.ts)。

## 推进约定

- 目标 18 复验同书两章和原有边界。后续沿用方案 B、v1 书格式、五个会话入口与四类意图，保留原玩法和 A–E，不按题材复制系统。
- 保留既有 Node.js、Electron、纯 ESM、严格类型与 `pi-ai` 锁版约束。涉及实质代码的切片按既有流程在验证前执行 `de-slop` 收敛。付费云调用须有相应授权。
- frontmatter 中的 `repository_scope` 沿用现存仓库基线标识 `m1-a`。此标识用于比较文件归属。当前产品切片按 M1.1 至 M1.6 编号。Git 提交、推送遵循任务授权。

## 最近验证

### 目标 18 独立审计复核

**修复前**　基线 `f437ad0`。[原探针与新对照](../.project-workflow/repair-audit-vLiAYp/before/checks.json)复现四项问题。Core-4 需要在续章接口显式引用讨论，当前界面没有传该上下文。原 L5 缺少 `learned` 且目标不是卷末，保留原输入，另加[跨卷对照](../.project-workflow/repair-audit-vLiAYp/before/extra.json)。[六组保存与重连](../.project-workflow/repair-audit-vLiAYp/before/session.jsonl)未复现覆盖手改。[原构建实窗](../.project-workflow/repair-audit-vLiAYp/ui-original/report.json)中，续写、讨论隐藏了正式稿，折叠的伏笔仍显示备注。空路径打开已有书确实会调起选目录流程，使用模拟选择结果验证。

**创作与保密**　按每句实际场景、世界时点和读者进度判断。已知同一视角及明确全知可带入合规前文、内心动机与文风样章。另一有限视角未获知的动作默认不发，删除人物卡、改掉“独自”也不改变边界。作者可单独确认在场动作，改原稿、接收场景或指令会使确认失效。无人物卡且场景不明时仍保守筛选，空接续会提示核对。公开姓名和道具可查，普通无命中保留闭合的工具回合。含受限内容的查询或标识符不回显，预算和保密允许时向模型说明本轮未取到可用前文。续章引用主题时使用有效更正，旧候选审改仍按自身决定。

**界面**　书架首屏分为「带我写第一章」「新建空白书」「打开已有书」。手动路径收起，有书以后「写下一章」旁的箭头可选整章起草。讨论、续写、精修默认可对照正文，选区工具条随选区浮现。可查看或撤下即将带入的原句。常规请求在摘要就绪后点一次或按 ⌘Enter 发送，首次引导、显式预览、材料变化、空接续或需要调整范围时停下核对。未确认落盘的原件标「本地原稿」，只有匹配编辑序号和文件的耐久回执才显示「已保存」。

**长书与设置**　目录、设定和伏笔分栏，章序按钮在悬停或键盘聚焦后显示。伏笔备注默认折叠。可直接登记人物、补充和修订事实，默认私密。因果排查沿用当前人物或选区。章头显示人名和叙述视角，文件属性与 YAML 按需展开。新用户默认跟随系统明暗，保留旧偏好。模型档案可选建议或自由输入，既有档案的上下文上限保持原值。

**修复后**　原始探针和补充对照在基线失败 30/119。先取得[内核 123 项通过](../.project-workflow/repair-audit-vLiAYp/after02/checks.json)，再调整工作台。复核时增加删除人物卡的跨视角对照，[本轮 127 项](../.project-workflow/repair-audit-vLiAYp/release/checks.json)全部通过，含原句移除、跨卷、更正撤回和六组保存重连。检查对象是生产适配器序列化后的实际请求，部分探针截取请求后主动停止。

**交互复核**　双稿回读自动展开宽屏，切到别章后，原章的伴写任务单独展示。快速把指令从 A 改到 B 又回到 A 时，调度器曾直接复用 A，漏掉取消 B。现已作废未发起及在途的 B，保留作者的剔除项。[同一探针修复前](../.project-workflow/repair-audit-vLiAYp/rapid-before.log) · [修复后](../.project-workflow/repair-audit-vLiAYp/rapid-after.log) · [18 项工作台测试](../.project-workflow/repair-audit-vLiAYp/scheduler.log)

**实窗与取材**　[布局巡检](../.project-workflow/repair-audit-vLiAYp/ui-release/checks.json)覆盖 15 个画面，检查浮条、保存区、分屏、折叠备注、文字和可用按钮热区。[首章四个前台窗口](../.project-workflow/repair-audit-vLiAYp/guide2/audit.json)验证独立书架、手写、受控起草、采纳手改与冷开。删去上章结尾或交接句，受控续写会拒绝作答，换人后第二章开头随之改变。[另三个前台窗口](../.project-workflow/repair-audit-vLiAYp/native2/audit.json)核对点击和 ⌘Enter 均只发送一次最新要求，未采纳时原稿不变。新建人物与编辑事实无模型请求。两种外框为 1000×660 与 1380×880，使用项目驱动操作实际 Electron 窗口，目录选择和模型服务在隔离环境内受控。

**验收驱动**　早期构建出现双稿第二段在窗外、切章仍并排显示原章伴写及小窗圈选超时。修复布局后，大、小窗圈选及双稿回看均已通过。单章采样中起始正文偏离和失焦的两组无效数据未纳入统计。暂停时中断的回归与调整摘要后中止的旧构建回归均不计通过。

同一应用构建的[内容尺寸回归](../.project-workflow/repair-audit-vLiAYp/full4/completed-only.json)和[外框尺寸回归](../.project-workflow/repair-audit-vLiAYp/full5/completed-only.json)各有一次启动失焦，整轮退出码均为 1。实际尺寸正确，尚未开书、无请求和回执。两条用例均在原模式单独复跑通过（[大窗创作](../.project-workflow/repair-audit-vLiAYp/station-resume/audit.json) · [小窗冷开](../.project-workflow/repair-audit-vLiAYp/control-resume/audit.json)）。旧驱动连续执行相同的置前动作，系统最初移交焦点的原因未确定。测试驱动现在仅在启动时、单一写作窗口且无书、首次恢复未生效的条件下隐藏后重显一次。没有增加超时或模拟焦点。[三组主动失焦实窗](../.project-workflow/repair-audit-vLiAYp/recovery2/audit.json)核对两次失焦、可见性、真实焦点和开书，未修改书稿。

**最终构建**　[核验汇总](../.project-workflow/repair-audit-vLiAYp/verified.json) · [构建](../.project-workflow/repair-audit-vLiAYp/build-u6.log) · [类型检查](../.project-workflow/repair-audit-vLiAYp/type-u7.log) · [全仓日志](../.project-workflow/repair-audit-vLiAYp/full6/run.log) · [退出状态和 21 项产物哈希](../.project-workflow/repair-audit-vLiAYp/full6/result.json)。应用构建 `023519b614bf`。驱动修补后用 `ZHIBI_TEST_NATIVE_WINDOW=1 pnpm test` 跑完全仓，退出码 0。594 项通过，默认跳过长书和原生输入两项。长书已单独通过。另跑[原先失焦的大窗](../.project-workflow/repair-audit-vLiAYp/station2/audit.json)与[小窗](../.project-workflow/repair-audit-vLiAYp/control2/audit.json)均通过。本次同一完整回归没有触发额外恢复，恢复分支由主动失焦探针覆盖。全量、引导、界面专项和长书开始及结束时核对了相同的 222 项代码与配置和 21 份产物。

**受控请求与落稿**　[全仓创作实窗](../.project-workflow/repair-audit-vLiAYp/full6/audit.json)覆盖四入口、六项回归、同书两章和 A–E。61 个窗口，290 次请求，含 55 次非空工具续轮。按轮复核请求字节、挂载和任务归属，核对 58 条保存记录、16 份创作台账、54 份文件与 22 条采纳。首次引导和另外三窗的数据分列，不累加到这些数字。[16 组条件变更](../.project-workflow/repair-audit-vLiAYp/full6/counterfactuals.json)逐条以实窗捕获的原始请求重算。换样段、分钟数、反馈、指定原句、持票人或交接人，6 组答复改变。删除关键引文、夹带私密便签、错标稿版等 10 组由受控服务拒答。错误输入被检出与产品本地阻止外发分别判断。

**前台性能**　[单章 24 次](../.project-workflow/repair-audit-vLiAYp/full6/receipt-check.json)保存至匹配耐久回执 P95 为 249.8 ms。逐次核对编辑序号、保存标识、磁盘字节哈希以及下一次保存的基线。[长书 1,500 章、3,037,211 个码点](../.project-workflow/m1-3/long-book-BeFSd5/timing-and-network-summary.json)前台 6 轮，冷建期间 24 组有效保存 P95 为 197.9 ms，24 次热查至可见结果 P95 为 64.7 ms。CDP 合成输入至匹配帧的 P95 分别为 31.8 和 32.6 ms。

**未验范围**　[系统只读预检](../.project-workflow/repair-audit-vLiAYp/input-state.json)确认 Apple 拼音父输入源未启用，未更改系统设置，原生中文输入和候选框待验。写作端未读取真实凭据或书稿，未重新实连商业云或自定义网关。受控实窗验证交互、取材和保存，实际生成质量与两章留稿仍由作者判断。

### 目标 18 提交前试用

**2026-12-14**　[最终构建](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/build.json) `4bdf3dcb8895`。与[初试构建](../.project-workflow/m1-4-m1-5/release-trial-49jnuQ/build.json)相比，21 份产物中只有创作进程代码和两份源码映射变化。首章实操使用项目 Electron 驱动，打开[四个独立前台窗口](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/review/verified.json)，外框 1000×660 和 1380×880。通用桌面控制工具两次未取得窗口。改用 CDP 向真实编辑器输入正文，保存到独立书架。建书直接填写目录，未核对原生选择器。

**试用中修复**　[初试](../.project-workflow/m1-4-m1-5/release-trial-49jnuQ/trial/run.log)时“帘子还没落下”已写入第一章，续章取材却漏了这句。旧规则主要识别已完成的动作。多写一个“来”后，“还没落下来”又会被当成方位描写，甚至把[疑问句](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/questions.log)当成陈述。现在单独判断具体物件及相应的否定状态，不推断动作已经发生。见[叙事层正反例](../packages/zhibi-narrative/test/narrative-actions.contract.test.ts)和[桌面取材回归](../apps/desktop/test/studio-materials-continuity.contract.test.ts)。[修复前后请求对比](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/review/difference.json)显示，续章请求仅新增章尾原句，前文引用从四句变成五句。

- **手写**　《没取的相片》从空书架试填并清空示例、写入新想法，返回上一步确认目录与书名保留。修改章题，按起笔、变化和收尾输入，[完成后核对磁盘文件](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/review/repair16/zhibi-first-local-1000-wKGGBy/write/first.md)。[重开预览](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/review/repair16/zhibi-first-local-1000-wKGGBy/cold/12-preview.png)核对末句，未配置模型，未发请求。
- **本地受控起草**　《舞台尽头》现场配置虚构档案，预览前后均未发送，确认后按实际请求中的人物、钥匙刻号和指定末句返回[候选](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/review/repair16/zhibi-first-ai-1380-PcdBNQ/write/07-candidate.png)。[采用后](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/review/repair16/zhibi-first-ai-1380-PcdBNQ/write/adopted.md)手动将接钥匙的人从鼓手改为[裁缝阿桃](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/review/repair16/zhibi-first-ai-1380-PcdBNQ/write/edited.md)。重启后仅输入“继续”，[发送材料](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/review/repair16/zhibi-first-ai-1380-PcdBNQ/next/11-materials.png)和[第二章正式文件](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/review/repair16/zhibi-first-ai-1380-PcdBNQ/next/second.md)均反映新去向。删掉交接或章尾引文会被受控端拒绝，替换接钥匙的人会改变下一章开头。[两次保存与改后哈希](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/review/repair16/zhibi-first-ai-1380-PcdBNQ/result.json)。没有接入商业云或自定义网关，稿件是否值得保留由作者判断。
- **实际移除引文**　《江上候闸》同一章冷开两次，保留或[点击「不带入」](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/toggle/repair16/zhibi-lock-state-1380-daDrfI/without/02-removed.png)。[请求和候选对照](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/toggle/repair16/zhibi-lock-state-1380-daDrfI/paired.json)中，只在保留时发送“闸门还没升起”，候选也随选择改变。两次都未带出猜测和疑问。未采用候选，原稿字节不变。
- **全仓**　[类型检查](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/types.log)、桌面、书仓和叙事测试的严格类型检查通过。[pnpm test](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/full.log)连续跑完，508 项通过、2 项默认跳过。[单章 24 次](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/full/m1-2-desktop-acceptance/2026-12-14T13-57-58-149Z-7a740371/p95/timing-and-network-summary.json)输入到可见帧、点击保存到耐久回执 P95 为 27.0 和 290.8 ms。此前在前后台切换时失败的三案本次均通过。[长书专项](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/long/verified.json)另跑通过，输入、保存与检索 P95 为 29.8、274.7、119.5 ms。原生中文组字仍未验。
- **请求复核**　[创作实窗](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/full/audit.json)覆盖直写续章、讨论改选与合写、正式稿接续、家书视角与栖港组合，以及原有工作台玩法。58 个创作窗口、288 次受控请求、55 次有引文的工具续轮。按录到的请求字节重算，[16 组变更对照](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/full/counterfactuals.json)覆盖换条件、交换版本、删除引文等，[复跑通过](../.project-workflow/m1-4-m1-5/release-confirm-bHuH5S/full/replay.log)。本机验证记录和虚构书留在忽略目录。

### 目标 18 首章实操

**2026-12-14**　[联合约定](../.project-workflow/m1-4-m1-5-execution.md#从一个想法到首章实操) · [Carbon High 复核](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/carbon-audit.md) · [Neon xhigh 分工](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/neon.md) · [分支入口修复](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/neon-fixes.md) · [最终核验](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/report.json)。本次只动桌面渲染层、新增契约测试与本记录。主进程、模型请求、书稿格式和保存流程沿用原有实现。新增引导只把本机的完成或跳过状态写入引导偏好，想法经当前工作台继续使用。

- [上一构建](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-recent-1000-_8ap_38a/walk-recent/proof.json)可以[生成并采纳](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-base-ai-1380-6suc8egp/walk-base-ai/proof.json)，初访者仍要自己把介绍和真实操作联系起来。现在从[写下想法](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-manual-recent-1000-np6_ttev/walk-manual-recent/01-idea.png)到[选空目录](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-manual-recent-1000-np6_ttev/walk-manual-recent/02-location.png)、[起草](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-manual-recent-1000-np6_ttev/walk-manual-recent/03-start.png)、[亲手写出变化](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-manual-recent-1000-np6_ttev/walk-manual-recent/05-turn.png)、[保存成功](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-manual-recent-1000-np6_ttev/walk-manual-recent/08-complete.png)、[冷开续章入口](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-manual-recent-1000-np6_ttev/walk-return/02-next.png)都使用真实控件。完成需同一章的有效正文改动和对应编辑序号的耐久保存。引导不替作者判断文学质量。
- [第一轮反例](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/alpha/stress.log)复现专注切换丢进度、点下一步后光标不在正文、删空后仍显示完成。改为同章隐藏时保留组件、推进后聚焦编辑器、按当前版本复核完成状态。[第二轮反例](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/beta/extra.log)复现空舞台与左栏另建第一章脱离引导、读完帮助提前完成、误退无法接回、纯标点能过关。现在只认本次同一挂载的空书首章，从不同入口建章都能继续。[找回同一本空书](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-resume-1380-nlqh0nz6/walk-resume/03b-resume.png)保留已改输入，[长正文](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-marks-1000-tyvf1e23/walk-marks/06-ending.png)与引导分别占位，写作时直接读取已确认的正文，避免反复拼拆文件头。首次选错目录、取消、切书和[外改冲突](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-conflict-1380-1jafla5c/walk-conflict/07-conflict.png)都有单独检查。窄窗已选档案的预览未复现选择框遮挡，未选时增加先选档案的提示和高亮。
- **本地自动验证**　[构建 7a4b07fa098d](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/final/hashes.json)，21 份产物对照上一构建仅渲染 JS、CSS 及映射有变。[类型、归属和差异](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/finalchecks/checks.tsv)、[桌面 228 项](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/finalchecks/desktop.log)、[四个包 205 项](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/packages.log)通过。[同一构建的离屏交互](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/final/journeys-all.json)包括 24 组原回归与 18 组新增，共 48 次独立启动、265 张截图。使用隔离 Electron、虚构书和真实本地文件，覆盖 1000×660 松烟、1380×880 温纸。测试主入口仅更改窗口可见性，选择器受控，输入由 CDP 驱动。另开[可见试用窗口](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/window.json)，只核验启动。
- **本地受控 AI**　两条完整链分别用[窄窗请求](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-ai-recent-1000-jvj99oso/walk-ai-recent/wire-proof.json)和[宽窗请求](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-ai-1380-ga3grzi1/walk-ai/wire-proof.json)。虚构档案与本地响应按生产请求正文及摘要绑定。预览没有发送，删引文、改数量不会返回原答案，换人物会改变结果。[候选](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-ai-recent-1000-jvj99oso/walk-ai-recent/06-candidate.png)未入书，[采纳后](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-ai-recent-1000-jvj99oso/walk-ai-recent/07-adopted.png)仍需[手改并保存](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-ai-recent-1000-jvj99oso/walk-ai-recent/adoption.json)。[截断](../.project-workflow/m1-4-m1-5/first-chapter-bDiDtD/walk-ai-short-1000-cifqr3w0/walk-ai-short/proof.json)不产生可采纳章节。未读真实凭据，未向模型发送书稿。商业云、网关、前台全量、原生中文输入和作者留稿本次均未验，历史证据单列。

### 目标 18 首次使用引导

**2026-12-14**　[执行边界](../.project-workflow/m1-4-m1-5-execution.md#首次进书的引导) · [独立复核](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/codex-audit.md) · [Carbon High 审计](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/carbon-audit.md) · [Neon xhigh 修复](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/neon-fixes.md) · [最终核验](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/report.json)。只改桌面渲染层与新增契约测试。构建 `3f0b769bc55e` 的 21 份产物与[上一版](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/prior/hashes.json)相比仅渲染层 JS、CSS 及对应映射变化。书架样书来自上一版的离线验收材料，单独复制到新目录，清单中的旧指纹标识样本来源。

- [旧版有书的首页](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/baseline-recent-1000-85edegmn/baseline-recent/00-shelf.png)只按最近书数量决定文案。[空架也找不到引导](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/discuss-1380-u41nqgqi/discuss/proof.json)。现在按本机偏好显示[欢迎入口](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/ferry-recent-1000-4dmt8q8q/ferry-recent/00-shelf.png)，只记录跳过或完成。选目录不建书，明确新建成功且同一本空书挂载后才交接到[相应的输入框](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/discuss-recent-1000-rm98nnq3/discuss-recent/02-ready.png)。
- [初次小窗](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/alpha/sample.log)有按钮越界。[中间版复现](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/beta/new.log)了看完引导丢失讨论方向、跳过后找不回入口、切书导览残留、在新建路径按回车误入诊断。[交叉复核](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/beta/more.log)还发现示例串模式、卷章栏自动收起与焦点跳转。已分开处理起步选择和完成记录，改用真实触发按钮还原焦点。只在示例原样保留时随模式切换，作者手改或粘贴同文都保留。首次[书内提示](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/ferry-recent-1380-fwme35g8/ferry-recent/01-formal.png)可关闭，翻看引导保留[正式稿选区和未发指令](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/ferry-recent-1000-4dmt8q8q/ferry-recent/02-selection.png)。
- [桌面 202 项](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/finalchecks/desktop.log)含 21 项引导契约。[其余包 205 项](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/packages.log)、[全仓类型、测试严格类型、归属、差异检查](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/finalchecks/checks.tsv)通过。[离屏交互](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/final/journeys-all.json)在 1000×660 与 1380×880、松烟与温纸下共 24 组、28 次启动，含冷重开。使用同一最终渲染包，仅在隔离副本将主窗口显示标志设为关闭，选目录用受控返回，未获取前台焦点，未解密凭据或发送模型请求。原有书稿文件哈希未变。
- [普通桌面窗口](../.project-workflow/m1-4-m1-5/onboard-H3MBUF/window.json)已用独立书架启动，只核对可见窗口。前台交互、原生目录选择与原生组字未复验。此次未跑全量 `pnpm test`、受控生成、商业云或网关。前次全量失败与重跑中断仍见下节。留稿由作者判断。

### 目标 18 通用创作与新手体验复核

**2026-12-14**　[试用基线与原始报告](../.project-workflow/m1-4-m1-5/trial-92ec31e-478Kcd/report.md) `92ec31e` · [逐项复核](../.project-workflow/m1-4-m1-5/codex-review-478Kcd-70rJh3/review.md) · [首章讨论反证](../.project-workflow/m1-4-m1-5/codex-review-478Kcd-70rJh3/discussion.md) · [联合取舍](../.project-workflow/m1-4-m1-5-execution.md#再试用后的通用修复与上手) · [实窗对照](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/compare.html)。[Codex](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/codex-plan.md) 和 [agy Carbon High](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/carbon-plan.md) 分别出方案。[agy Neon xhigh](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/neon-done.md) 分组实施，分开写文件。Codex 补了辅助拒绝、实窗焦点和对应测试，独立核对请求、差异与落盘。[21 项产物与各轮证据](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/release.json) 的摘要为 `4f7810d8f3e48e0af5640985b2efc66bcd4cc7b28cfe33b126a7171563d710f4`。

| 原问题 | 根因、修复和验证 |
|---|---|
| ZB-01、02，续章、审稿、伴写缺少依据 | 原句筛选漏掉带状语或省略主语的动作，短对白又挤掉中段结果。整章讨论虽选了章，原先读到章首。现在整章回看读到章末，光标与选区仍有边界，盲读不继承前文。原句须符合文件版本、时点和视角限制，并排除作者选过「不带入」的内容。看[首轮与工具续轮](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/gates.json)、[更换交接人、删除、隐蔽](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/compiled.json)和[连续性与盲读](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/continuity.json)。[六组新题](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/genre.json)不向产品提供题材或答案。句式识别保守，仍可能少收不确定的句子。 |
| ZB-03、04、07，重复要求被拦或明确拒绝仍被推荐 | 原来把纯输出要求当作未公开内容，重申必留句又把原句外层引号当作定界符丢掉。现在区分[写法指令与故事内容](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/directions.json)，沿用[完整锁句](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/pinsession.json)，真实改字仍拦截。按本句处理拒绝与保留，手动选择优先。看[24 组预览和系统指令](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/pref.json)。 |
| ZB-05、08、10、13，当前对象和落稿位置不清楚 | 没有选区时只保留轻提示。展开方向只进入编辑，确认后才改选。跨章版本带目标，操作写明追加、全文替换、光标插入或局改。整章采纳回到章头，局改保留阅读位置，成稿仍以正式回执为准。窄窗保留两稿和身份，14 个版本均可点。看[窄窗回读](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/entry-1ndhrhqo/startup.json)和[宽窗回读](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/entry-g4rn1hda/startup.json)。 |
| ZB-06、09、11、12、14，错误、记录、矩阵、设定 | 档案显示已启用，发送时才核验凭据。失败提示去重，保留指令和真实阶段，重试不代发。运行记录显示时间、目标、版次与用量，区分零和未知。点「大纲矩阵」定位卷纲。常见实体类型显示中文，自定义类型仍可辨认。 |
| 新手与 ZB-15 | 区分已有书与新书，选目录只回填，遇冲突不丢书名。[空架建书与伴写](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/newcomer-ak32ds9v/repair16/)及[指定卷与章题手写](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/volume-du3mji_5/repair16/)均在两种实际窗框取证。实窗测试现在同时核对焦点和尺寸。试用时的手改哈希恰好对应少一个句号的版本，[原哈希和受控复现](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/receipt-contrast.md)及[本构建回执](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/receipt-fxj81zgc/repair16/)均保留。旧现场没有事件源，不能归因给作者、输入法或存盘。 |

**交叉审计和二次修复**　[Carbon High 的 6 项发现](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/carbon-audit.md) · [Codex 独立复核](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/codex-audit.md) · [Neon xhigh 修复清单](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/neon-fix.md)。复现了无逗号隐蔽动作误入、缩进影响排除、输出要求导致前提误变。修复后复核[54 组动作和隐蔽信息](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/discretion.json)、[实际书库索引命中](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/observed.json)、[缩进对照](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/indent.json)及[原前提](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/original-premise.json)。另三项涉及跨章方向错认、矩阵不能再开、建书与审稿提示不符。用[第 42 章看到第 43 章按钮的旧现场](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/first-ux/entry-tm0nhs3l/startup.json)核对新旧行为。复核还发现[选第二卷仍写入第一卷](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/volume-k77rhxmr/run.log)，两种窗框现均检查实际路径、章名和正文。

**实窗**　类型检查、桌面构建和仓库归属检查退出 0。另对桌面、叙事和书仓测试做了严格类型检查。[全量](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/suite-tepy_c1k/run.log)退出 1，455 项通过、3 项失败、2 项默认跳过，重跑因锁屏中断。[原生外框](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/native-all-8vcjaza_/run.log)另跑 39 项，全部通过。两组创作场景均覆盖四入口、A 直写、B 讨论改选、C 两条同书续章、D 家书与无卡视角、E 组合任务以及矩阵、伴写、因果热力、赛马、盲读、审稿、采纳与撤销。[前台长书](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/long-pfqs15xb/evidence/timing-and-network-summary.json)单跑，CDP 输入、保存与检索 P95 分别为 10.7、239.6、49.8 ms。原生中文组字未验证，不能据此推断输入法兼容性。

**未通过和中断的记录**　[中间构建](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/suite-4kf8x4ux/run.log)有 3 项未等到启动焦点，另有一次输入框比预期多出一个字符，来源未知。启动时现在会核对主进程回执和实际焦点，超时上限不变。[最终构建首次全量](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/suite-tepy_c1k/run.log)有 455 项通过、3 项在等待页面隐藏时超时、2 项跳过。[独立观测](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/window-state.json)在 5 个真实窗口看到原生层已隐藏且失焦、页面仍报可见。[补充对照](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/native-state-dx3e0mt7/run.log)按原生状态继续后，外移、换分支及恢复输入并保存均成功。另有[外框运行遇锁屏中止](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/native-all-16vquttp/screen.json)。[空白窗口](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/hide-check.log)可以复现可见性差异，[唤醒后](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-run-c/blank.log)及[全量前](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-run-c/blank-before-suite.log)同一程序均恢复正常，[按原条件重跑](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/suite-g0ac36iq/run.log)时，原先的 3 项全部通过。单章 P95 采样在第 17 个有效样本后失焦，随后[锁屏中止](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/suite-g0ac36iq/screen.json)，本次样本作废。前一轮[24 个完整样本](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/suite-tepy_c1k/m1-2-desktop-acceptance/2026-12-14T06-46-02-501Z-f6ae56e8/p95/timing-and-network-summary.json)单独保留。解锁后键鼠持续使用，[前台检查](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-run-d/focused-window.json)未再启动桌面进程。未将各轮通过数合并，尚无整轮全绿结果。未能确定操作系统层面的原因。

**回读与版本**　[第一次加测](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/entry-lkpwrfwv/startup.json)一发现标签就点击，未能切到第一版。[失败截图](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/entry-lkpwrfwv/error.png)仍保留。随后等界面绘制并记录尺寸变化、按下、抬起和点击事件，分别核对两种窗宽下《江岸夜话》14 个按钮的实际命中、版号与全文。回读《修表摊》时另查 10 个版本及 D2 正文。两个窗口各取 19 个画面，书稿和主题记录的字节未变。

**受控响应**　[内容区](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/suite-tepy_c1k/audit.json)和[外框](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/native-all-8vcjaza_/audit.json)各核对 58 个创作窗口、288 次请求和 55 次有效工具续轮。两轮分别用[内容区请求](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/suite-tepy_c1k/counterfactuals.json)与[外框请求](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/native-all-8vcjaza_/counterfactuals.json)改条件、交换版本、删引文。每轮 16 次，6 次响应改变，10 次拒答。两组各验 22 次采纳，候选与正式稿和回执可逐一核对。另有[独立反例](../.project-workflow/m1-4-m1-5/author-flow-9FEcTP/final-cases-b/probes.log)和新手实窗的收件人变化、删除依据对照。受控模型只证明流程与请求依赖。

**本机复跑**　在仓库根先按本页的类型检查和构建命令生成产物，再顺序运行以下各项。独立验证脚本位于验收机，输出各自写新目录。记录每一步的退出码，前台检查期间保持桌面可用。

```sh
D=.project-workflow/m1-4-m1-5/author-flow-9FEcTP
pnpm test
sh "$D/cases.sh" "contracts-$(date +%Y%m%d-%H%M%S)"
python3 -B "$D/guarded.py" native-all
python3 -B "$D/guarded.py" newcomer
python3 -B "$D/guarded.py" volume
python3 -B "$D/guarded.py" receipt
python3 -B "$D/guarded.py" long
python3 -B "$D/guarded.py" entry
ZHIBI_VISUAL_CASE=compact python3 -B "$D/guarded.py" entry
```

**商业云、网关与留稿**　试用报告记录旧构建商业云 9 次运行，8 次完成、1 次失败。失败的那次缺少可核实的用量和详细原因。当前构建没有另调付费模型，未读凭据或外传书稿。自定义网关未实连。真实作者的上手难度与是否愿意保留两章仍需本人判断。

### 目标 18 书架与写作工作台视觉复核

**2026-12-14 · 同一构建**　[21 份产物与验证汇总](../.project-workflow/m1-4-m1-5/visual-cmMId7/release.json) `c903adbfd94bb62cb065941a471964aa6d50c3da8fd3de42e51de33704b66ed5`。Codex 与 agy 的 Carbon High 分别看实窗，确定[中文书页方案](../.project-workflow/m1-4-m1-5/visual-cmMId7/decision.md)。[Neon XHigh](../.project-workflow/m1-4-m1-5/visual-cmMId7/neon-final.txt) 用 Swarm 分四组独占 12 个视图文件，另有只读审计。写入结束后，Codex 统一修正、构建和跑实窗。应用改动限书架、书稿、伴写、稿版、维护窗和档案窗。保留原四入口、A–E、全题材自由描述与按需专业辅助，编辑坐标、落盘和出站链路不变。

| 作者操作 | 复核与修正 |
|---|---|
| 从书架接着写 | 松烟与温纸采用同一幅内联山水。最近一本整行直达。空路径新建先选目录，选择只填回路径，再确认新建。长路径如果只按字数裁，会把同名书的不同父目录一起裁掉。[原来四条只能辨出三条](../.project-workflow/m1-4-m1-5/visual-cmMId7/dir-before.log)，现在逐级补到不同处并允许换行。[四条复核](../.project-workflow/m1-4-m1-5/visual-cmMId7/dir-after.log) · [小窗同名书](../.project-workflow/m1-4-m1-5/visual-cmMId7/suite-cu86grge/repair16/zhibi-passage-1000-onCDI5/reread/00-同名书架.png) |
| 圈选原稿，精修、审稿或埋伏笔 | 目录整行定位，按需显示选区工具。固定位置与章头分开，避免滚到卷末后压住正文。伴写里方法到输入框的间隔从宽窗 224、窄窗 165 px 收到 12、9 px。选中前后首行位移均为 0。抽屉只平移，消除透字。[改前失败](../.project-workflow/m1-4-m1-5/visual-cmMId7/folio-16342tzv/run.log) · [两档实测](../.project-workflow/m1-4-m1-5/visual-cmMId7/layout.json) |
| 换写法，切回旧稿 | 稿版标题与正文左缘差由 195、157 px 变为 0。首轮[全量命令](../.project-workflow/m1-4-m1-5/visual-cmMId7/suite-31e5mac6/run.log) 有 1 项失败。14 版横滚时，系统滚动条占了 26 px 按钮底部 14 px，按下 B3、抬起却落在滚动条。[交叉复核](../.project-workflow/m1-4-m1-5/visual-cmMId7/neon-b3.txt) · [新增断言修前失败](../.project-workflow/m1-4-m1-5/visual-cmMId7/b3-before-MvfRzO/run.log)。单独留出滚动轨道后，26 px 均命中，[连续切稿 61 次](../.project-workflow/m1-4-m1-5/visual-cmMId7/b3-final.json)，[实窗](../.project-workflow/m1-4-m1-5/visual-cmMId7/suite-cu86grge/repair16/zhibi-m15-discuss-1000-3nPIhK/discussion/05d-另一条走向已经开船.png)。保留逐字检查与原等待时限 |

**本机验证**　`pnpm typecheck`、桌面与书仓测试的独立严格检查、`pnpm --filter @zhibi/desktop build`、仓库归属检查均退出 0。[全量 pnpm test](../.project-workflow/m1-4-m1-5/visual-cmMId7/suite-cu86grge/run.log) 376 项通过，默认跳过长书与原生输入两项。[含标题栏的真实外框](../.project-workflow/m1-4-m1-5/visual-cmMId7/native-all-qgyxcmrm/run.log) 10 个创作文件 39 项通过。两组均覆盖 1380 × 880 和 1000 × 660。按外框设定时，内容区实际为 1380 × 852 和 1000 × 632。[宽窗](../.project-workflow/m1-4-m1-5/visual-cmMId7/entry-_ksnaa_2/startup.json)与[窄窗](../.project-workflow/m1-4-m1-5/visual-cmMId7/entry-nsgwt2co/startup.json)用正式启动入口打开九本虚构书组成的书架，核对试用前后书稿与台账，未发现外发。[17 组前后对照](../.project-workflow/m1-4-m1-5/visual-cmMId7/compare.html)可用左右键换画面，按住 Shift 看原版。

**受控响应**　按[内容区](../.project-workflow/m1-4-m1-5/visual-cmMId7/suite-cu86grge/audit.json)和[外框](../.project-workflow/m1-4-m1-5/visual-cmMId7/native-all-qgyxcmrm/audit.json)分别核对，每组 36 个情形、58 窗、225 次运行。288 次生产适配器序列化请求中有 55 次非空工具续轮。22 次采纳逐项匹配书仓耐久回执。抽查[修表摊](../.project-workflow/m1-4-m1-5/visual-cmMId7/suite-cu86grge/repair16/zhibi-watch-1000-s9FUvs/watch.json)、[空书直写](../.project-workflow/m1-4-m1-5/visual-cmMId7/suite-cu86grge/repair16/zhibi-m15-direct-1000-07M1nN/two-chapters.json)和[第 43 章换序、B3 采纳手改后到第 44 章](../.project-workflow/m1-4-m1-5/visual-cmMId7/suite-cu86grge/repair16/zhibi-m15-discuss-1000-3nPIhK/two-chapters.json)。[内容区反例](../.project-workflow/m1-4-m1-5/visual-cmMId7/suite-cu86grge/counterfactuals.json)与[外框反例](../.project-workflow/m1-4-m1-5/visual-cmMId7/native-all-qgyxcmrm/counterfactuals.json)均基于本次请求重算，每组单改条件、样段或交接者等有 6 项改变正文，删引文、混稿或错标等 10 项被受控响应拒绝。

**验证边界**　[普通编辑](../.project-workflow/m1-4-m1-5/visual-cmMId7/suite-cu86grge/m1-2-desktop-acceptance/2026-12-13T16-27-32-380Z-9b26293f/p95/timing-and-network-summary.json)与[单独补跑的前台长书](../.project-workflow/m1-4-m1-5/visual-cmMId7/long-q_zxtlrr/evidence/timing-and-network-summary.json)均为合成输入。长书共 1,500 章、3,037,211 个 Unicode 码点。输入、耐久保存、热检索 p95 分别为 31.3、192.3、74.2 ms。系统原生组字专项仍待验。模型档案用隔离测试资料，本次未调用商业模型，商业云实连沿用[历史构建记录](#目标-18-实连试用与交互审计)。自定义网关未实连。M1.6 是否留稿由作者判断。

### 目标 18 档案、伴写和卷章维护

**2026-12-13 · 本机构建**　三项已实现。21 份产物统一指纹 `935eea4e8cc081c6d6aaa0e14eb1cc0acdcb45c9570a64c9d52303e9a1a9d3fc`。本轮按[联合执行包](../.project-workflow/m1-4-m1-5-execution.md#试用修复与工作台联合决策)实施。用户指定的 tmux 窗口 zhibi 已切到 Gemini 4 Neon · xhigh，agy 用 [Swarm](../.project-workflow/m1-4-m1-5/workbench-M3s01O/agy-session.txt) 开发档案窗、受信存取和运行守卫。Codex 负责写作窗、伴写、卷章交互、集成与前台实窗。书仓由独立协作者负责，交接后整合者修复冷恢复。只有一条前台验收序列。基线没有 HEAD，按开工前文件逐一比较，见[改动清单](../.project-workflow/m1-4-m1-5/workbench-M3s01O/changes.json)与[本轮差异](../.project-workflow/m1-4-m1-5/workbench-M3s01O/source.diff)。

| 功能 | 作者看到的行为 | 已复核的边界 |
|---|---|---|
| 模型档案 | 独立窗按名字辨认同类档案，支持改名、可逆停用和恢复。停用保留输入，恢复后由作者重选。原预览失效，打开或保存配置不会自动发送 | [档案交接](../.project-workflow/m1-4-m1-5/workbench-M3s01O/profile-done.txt)。别名、状态、版本保存在书外。列表及壳状态不解密。运行以原 ID 验端点、模型与状态，停用后不代投、不查下一轮、不自动重试 |
| 伴写 | 圈定正式原文，切换讨论、精修、审稿、查前文。宽窗同屏，窄窗可返回。原文与拟替换文字分列，章节候选、比较、矩阵进宽工作台。视角、保密和辅助选择随当前任务保留 | 左侧仍为同一 CM6。只滚动、改字号不会改稿。跨段重句、扩展汉字、连续两次盲读、切章返回、晚到结果与手改冲突、正式采纳及撤销重做均有窗口用例。手改使旧预览失效，正式保存仍以回执为准 |
| 伏笔和调序 | 选中正式原句登记、查看来源、回收和撤销回收。目录使用箭头或 ⌥↑ / ⌥↓ 预览同卷移动。查看实体、时间线、引文、伏笔和计划变更文件，再确认 | [书仓交接](../.project-workflow/m1-4-m1-5/workbench-M3s01O/book-contract.txt)。仅维护在盘来源可核实的书，存在目录诊断时保守拒绝。可用序号间隔时单章改写，稠密时交换两章。书外保存恢复凭证。依赖本机 Darwin 原子交换，跨卷移动未开放。外部直接读文件的程序不参与执笔的目录锁 |

**两边怎么查错**

- [首轮 18 项](../.project-workflow/m1-4-m1-5/workbench-M3s01O/agy-audit.txt)与[第二轮复核](../.project-workflow/m1-4-m1-5/workbench-M3s01O/recheck.txt)覆盖伴写 A1–A9、档案与端口 B1–B4、书仓 C1–C5。复审仍发现宽工作台误用旧章快照，以及外部改名和解密期间并发变更两个档案问题。见[运行与端口](../.project-workflow/m1-4-m1-5/workbench-M3s01O/b-done.txt)、[并发复核](../.project-workflow/m1-4-m1-5/workbench-M3s01O/n-done.txt)、[两组独立复跑](../.project-workflow/m1-4-m1-5/workbench-M3s01O/verified-n.log)和[最后交叉核对](../.project-workflow/m1-4-m1-5/workbench-M3s01O/joint-check.txt)。
- [首轮失败](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-x5ae6zio/run.log)保留冷恢复与切章反例。普通保存不能调序。作者对照后采用旧章头的整份恢复稿，要核对同章、来源原件哈希、章序来历和同卷冲突。只传恢复编号、伪改章序均拒绝。[修前](../.project-workflow/m1-4-m1-5/workbench-M3s01O/r2-before.log) · [修后](../.project-workflow/m1-4-m1-5/workbench-M3s01O/r2-after.log) · [冷恢复及两档宽工作台实窗](../.project-workflow/m1-4-m1-5/workbench-M3s01O/focusfix-d9gmatu7/run.log)。
- [书仓反例](../packages/zhibi-book/test/book.maintenance.contract.test.ts)覆盖失效回收点、尾注与无尾换行、目录越界、并发外改、逐项回执、反向交换保全、索引中途维护和缓存重建。中断用真实本机子进程 SIGKILL，未做物理断电。一次验收进程在窗已关闭后长时间等待系统状态恢复服务，见[堆栈](../.project-workflow/m1-4-m1-5/workbench-M3s01O/teardown/27800.txt)。只给隔离测试进程加忽略旧窗口状态的启动参数，未改系统设置或放宽断言。

**同构建证据**

- **环境与构建**　[汇总、命令、退出码和 21 份产物哈希](../.project-workflow/m1-4-m1-5/workbench-M3s01O/release.json) · [类型](../.project-workflow/m1-4-m1-5/workbench-M3s01O/release-typecheck.log) · [构建](../.project-workflow/m1-4-m1-5/workbench-M3s01O/release-build.log) · [仓库归属](../.project-workflow/m1-4-m1-5/workbench-M3s01O/release-repository.log)。严格检查的测试清单见[桌面](../.project-workflow/m1-4-m1-5/workbench-M3s01O/strict-command.txt)和[书仓](../.project-workflow/m1-4-m1-5/workbench-M3s01O/strict-book-command.txt)。定版后补了一组档案断言，严格编译和独立复跑均通过，产品源文件和构建未变。
- **全量命令与分项复验**　本版三次 `pnpm test` 退出码均为 1。[第一次](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/workspace-subset.json)和[第二次](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-5eg9f9ug/workspace-subset.json)各 375 通过、1 失败、2 跳过，分别在单章计时、合成组字时失焦。[第三次](../.project-workflow/m1-4-m1-5/workbench-M3s01O/workspace-q75gcffr/run.log)以 `ZHIBI_TEST_NATIVE_WINDOW=1` 启动，373 通过、3 失败、2 跳过。单章计时失焦，场景 E 两个窄窗未取得前台焦点。独立[前台复验](../.project-workflow/m1-4-m1-5/workbench-M3s01O/inputcheck-6o68k4d5/run.log)通过合成组字、重新取焦与 24 组计时共 3 项，单章保存回执 P95 为 {p95} ms。场景 E 在同构建两次内容区和第一次外框的整文件中通过。分项复验不计为全量一次通过。
- **实窗和受控响应**　[内容区 39 项](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/content-only.json)从第一次修复后全量命令中单独核出，该命令本身退出 1。[外框 39 项来源](../.project-workflow/m1-4-m1-5/workbench-M3s01O/outer-evidence/sources.json)按完整通过的文件归集。第一次外框 9 个文件 35 项，第三次全量补齐《修表摊》文件 4 项，两次原始失败均保留。[逐项索引](../.project-workflow/m1-4-m1-5/workbench-M3s01O/outer-evidence/evidence-map.json)可查 1000×660 和 1380×880 两档，含标题栏时实测内容高分别为 632 和 852 px。每组 36 个情形、58 个实际窗口阶段，分别核对 288 次生产适配器序列化请求，其中 55 次带非空工具结果，22 次采纳和 54 份作者文件。模型端由本机受控响应接管。[内容区反例](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/counterfactuals.json) · [外框反例](../.project-workflow/m1-4-m1-5/workbench-M3s01O/outer-evidence/counterfactuals.json)，每组 16 次单项改动均改变请求哈希，6 次改变返回，10 次因缺条件、错配或越界拒答。
- **界面和落盘**　[并排阅读](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-side-1380-KJRANK/writing/02-待采用.png) · [窄窗伴写](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-side-1000-Aq13Ze/writing/01-伴写.png) · [温纸跨段审稿](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-passage-1380-C6R9Mj/reread/01-温纸跨行审稿.png) · [档案列表](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-profiles-1380-BPnSuC/aliases/档案列表-840.png) · [换序预览](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-continuity-1000-1yNgpa/maintenance/03-换序预览.png)。1380 宽窗保留约 710 px 主稿、382 px 伴写。1000 窄窗单栏切换。长章调字号并返回后，跨行原选区原样保留，四处位置偏差最大 0.242 px。[日夜文字取样](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-handwriting-1000-KGTzfs/shelf/contrast.json)最低 约 6.52∶1，仅覆盖所测文字。
- **正式入口**　[九本隔离书架](../.project-workflow/m1-4-m1-5/workbench-M3s01O/entry-wawu6010/startup.json)核过[选中铜扣](../.project-workflow/m1-4-m1-5/workbench-M3s01O/entry-wawu6010/01a-渡口伴写.png)、[五感预览](../.project-workflow/m1-4-m1-5/workbench-M3s01O/entry-wawu6010/01a-五感预览.png)、伏笔和调序取消、《修表摊》两章原稿、D2、[两段试写](../.project-workflow/m1-4-m1-5/workbench-M3s01O/entry-wawu6010/05-试写.png)和接续材料。逐份复核作者原件与已有主题台账未变。另查[底片采纳前](../.project-workflow/m1-4-m1-5/workbench-M3s01O/entry-film-qluwymye-prior/startup.json) · [两章后](../.project-workflow/m1-4-m1-5/workbench-M3s01O/entry-film-qluwymye/startup.json) · [重开](../.project-workflow/m1-4-m1-5/workbench-M3s01O/entry-film-qluwymye-restart/startup.json)，比对同一 B 版。空书时可预览连续性审稿，两章后提示旧卷末变化，禁止用后文扩张可见范围。没有重新请求模型。
- **中断与专项**　[首轮外框](../.project-workflow/m1-4-m1-5/workbench-M3s01O/native-all-qw00vzco/run.log)中修表摊两个窗口失焦，[首次历史回读](../.project-workflow/m1-4-m1-5/workbench-M3s01O/entry-film-tgjfg1b8-prior/startup.json)也因失焦中断。[本轮九书入口首次](../.project-workflow/m1-4-m1-5/workbench-M3s01O/entry-rzol9nz3/startup.json)在首屏截图前未获焦点。以上失败均保留，未放松前台检查。[Apple 简体拼音专项](../.project-workflow/m1-4-m1-5/workbench-M3s01O/ime-ra_zkgl1/run.log)因父输入源未启用在发键前退出 1，原生组字和延迟待验，未改系统设置。[前台长书](../.project-workflow/m1-4-m1-5/workbench-M3s01O/long-f2m10hor/evidence/timing-and-network-summary.json)约 300 万字、1,500 章，索引冷建 24 组保存回执 P95 274.4 ms，热查 P95 72.5 ms。

| 分项 | 当前构建可查的证据 |
|---|---|
| 新增创作流程 | [修表摊](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-watch-1000-rNWD0K/watch.json)核对两种写法、换序、两份都不要、指定原句、局改、手改和只说“继续”。[取消和截断](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-watch-boundaries-1000-B6UAOO/guards/failed.json) |
| 原有六项 | [逐轮条件与材料](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/evidence-map.json)按组列出原样请求、主题及回执位置。覆盖前提、后置保密、无卡视角、保句、旧决定和合写双亲 |
| 目标 17 反例 | [同句多来源、反悔与改选](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-m15-premises-1000-05pLci/post/wire-runs.json)，联查无卡可见动作、手改卷末、换交接人和删引文 |
| 四入口 | [多线矩阵和分屏](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-m15-matrix-1000-XlbRNf/matrix/matrix.json) · [因果热力](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-m15-impact-1000-QWqKyf/impact/impact.json) · [赛马与版本](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-m15-discuss-1000-rV5vhu/discussion/versions.json) |
| A、B 分别到 C | [空书直写到第二章](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-m15-direct-1000-o5O2j6/two-chapters.json)与[第 43 章 B3 同书到第 44 章](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-m15-discuss-1000-rV5vhu/two-chapters.json) |
| D | [家书视角](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-m14-family-1000-zkxAky/viewpoints/viewpoints.json) · [无卡对照](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-m14-uncarded-1000-1ShWG8/observations/observations.json)，查据后仍有可见折纸动作 |
| E 与自由题材 | [栖港](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-m15-science-1000-qMHXUQ/science.json) · [手选与一句话的首轮、续轮](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-m15-station-tools-1000-guYsAC/station-tools/sources.json) · [无预设、关闭辅助、回到普通作品](../.project-workflow/m1-4-m1-5/workbench-M3s01O/suite-yfsrbnnp/repair16/zhibi-m15-free-1000-rrY9yP/family/open-genre.json) |

**证据分界**　这一轮使用隔离虚构书、模拟档案和本机按实际请求生成的受控响应。没有读取作者凭据、付费或外传书稿。商业云历史结果保留在[此前实连](#目标-18-最终构建的追加实连)，当前构建未重新实连。自定义网关未实连。M1.6 两章是否愿留由作者决定。

### 目标 18 独立试用复核与工作台修复

**2026-12-13 · 本机交付。** [试用报告和两章原件](#目标-18-最终构建的追加实连)对应《最后一袋底片》。可核到另一窗口的结论、分轮耗时、截图、原候选与回执。仓库及约定的试用目录未找到另一本全能力试用的独立 `REPORT.md`。界面判断由 Codex 与用户指定的 agy 另行评估，未把设计建议算作作者意见。[联合决策和后续实施条件](../.project-workflow/m1-4-m1-5-execution.md#试用修复与工作台联合决策) · [agy 的反例与最终确认](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/design-decision.txt)

**逐项复核**

| 试用发现 | 裁定与修复 | 可复核证据 |
|---|---|---|
| 审整章被拒，只审一段可过 | 撤回“先聊两个实质不同的方向”时，旧逻辑把“两个”当成独立的情节数量，命中了“两个人”。改为仅在明确索取几份答复时免拆数量，原整句仍撤回。保留真实人数、信件、分钟、旧时刻和私密原话的拦截。数量和叙述人识别仍是有限句式 | [改前两条指令均被拦](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/before.log) · [改后原指令、改指令、选区连续性和盲读](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/local-replay.log) · [独立契约反例](../apps/desktop/test/studio-watch.contract.test.ts) |
| 换成林栖第一人称后旧样段不能成章 | 旧样段未按受限视角取材。保留拦截，补同一人称换人物。提示具体变化，可只撤下样段或预览重试。单撤产生新版约定，原指令、代价、偏好、必留句和历史版保留，无自动外发 | [复现对照](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/grounding.test.ts) · [松烟小窗](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/native-all-k95goxzj/repair16/zhibi-watch-1000-Egetjb/first/02a-视角变化可单撤.png) |
| 同视角后点击发送超时 | 截图里的指令重引“买主明早七点到。”，有限视角暂不能确认这条旧前提可见。删该句可过，仅把指令改成“到达”仍拦。确认公开前提和可见场景后，同指令可带三项材料。原驱动一直等禁用按钮。现将本机拦截和可操作入口置顶，驱动遇到明确禁发立即报因 | [原图](../.project-workflow/m1-4-m1-5/sol18-current-kVSS5x/same-view-GSRodJ/04b-同视角重试-预览.png) · [四组重放](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/local-replay.log) |
| 冷开全文核对超时 | CM6 对长文按视口渲染，单读 DOM 漏行。正式入口逐页滚动、验证重叠并拼合。首次与冷开均逐字匹配，4 页和 5 页。温纸、宋体、20 px 跨进程保留。正文含换行共 964、944 字符，界面去空白后为 928、895，包含标点 | [首次读回](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/entry-film-zrlvbxdd/startup.json) · [同书冷开](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/entry-film-zrlvbxdd-restart/startup.json) |
| 等首段时间长 | 原实连八次生成累计约 15 分 58 秒，输出 73,950 token 中有 69,664 个推理 token。等待时显示查据与计时，可先回书稿再回同一运行。没有改推理档位，未测得模型提速 | [运行条](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/native-all-k95goxzj/repair16/zhibi-watch-1000-Egetjb/first/00a-等待回信.png) · [原实连用量](../.project-workflow/m1-4-m1-5/sol18-current-kVSS5x/summary.json) |
| 搬箱铺陈、跨夜提示不足、读后明知故问 | 起草提示连续动作要有新信息，续章关注跳时线索，审稿检查人物所知，局改尊重试探等动机。保留作者的慢写与留白。原稿未改，成稿改善尚无新盲读证据 | [取材](../apps/desktop/src/utility/studio-materials.ts) · [各任务指令](../apps/desktop/src/utility/studio-output.ts) |

#### 原试用审稿指令

> 从读者角度核对赔押金的代价、取件单和钥匙的去向，以及动作有没有反复解释。给两至三条可执行意见，每条引用本稿连续的原文，指出哪里能更具体。避开指定要保留的句子和章末交接句。

**实窗分两种时点。** 首次在已经写完两章的书上重审 B，得到“卷末接续位置已变化”。核对后发现 B 的原目标是空书起点。保留这个拒绝，防止把后文带回旧稿。用该书最初五次运行、原有两份候选和原清单还原采纳前的现场。正式入口读入相同 SHA-256 的 B（951 字符），用原指令整章预览得到四项，含完整候选。两份副本分别核对了操作前后的原件和台账，字节未变，均未发送。无档案时确认发送仍禁用。[采纳前](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/entry-film-zrlvbxdd-prior/startup.json) · [整章预览](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/entry-film-zrlvbxdd-prior/05-整章取材.png) · [采纳后的过期目标](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/entry-film-zrlvbxdd-restart/05-旧卷末复核.png)

#### 交互与同构建回归

**阅读和操作。** [松烟、温纸与随系统](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/entry-film-zrlvbxdd/01a-温纸.png)配宋黑两体、四档字号，本机只记三个外观选项。档案窗共用色值并独立跟随系统，可保存并回到书稿。空书保留手写，正式稿突出写下一章。字数增量计算，失焦保留选区。双栏可按各自滚动范围联动，工作台容器 ≤920 px 时切单栏。核对 4,647 字符长稿左右独立位置和双向联动。实窗发现温纸下输入框仍有旧暗色硬编码，已修。三处控件的文字对比度取样为日间 15.70、6.52、6.52，夜间 11.00、7.97、9.94。仅为局部验收。[空书](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/native-all-k95goxzj/repair16/zhibi-handwriting-1000-s18ahY/shelf/02-空书写章.png) · [选区](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/native-all-k95goxzj/repair16/zhibi-handwriting-1000-s18ahY/shelf/04a-温纸选区.png) · [对比度](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/native-all-k95goxzj/repair16/zhibi-handwriting-1000-s18ahY/shelf/contrast.json) · [双稿同步](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/native-all-k95goxzj/repair16/zhibi-watch-reading-1000-wyeAjG/reading/03b-联动阅读.png)

**同一构建。** 指纹 `c005a11d38b9a68092aecf0416af3585022944fbf29b9af742b36b7d3dfcb900`。逐项核对 dist 的 21 个文件及实窗加载的构建文件。[汇总与退出码](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/release.json) · [167 份原件基线与差异清单](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/changes.json) · [逐行差异](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/source.diff)

| 项目 | 本轮结论 |
|---|---|
| 基础与全量 | 类型检查、桌面 10 份与书仓 2 份测试严格检查、构建、归属检查通过。[全量](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/suite-vooy6_57/run.log) 247 通过，默认跳过的 2 项下列单验。两项原始数据本机预览另跑。中途改正短稿无法滚动、控件赋值类型和取色解析等驱动问题，未将中断计入通过 |
| 实窗 | 内容区 1380×880、1000×660，系统外框同两尺寸，外框内实际可用 1380×852、1000×632。[外框九文件](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/native-all-k95goxzj/run.log) 31 通过。每组在创作样本中单独核对 28 组场景、46 个窗口、208 张截图，非所有场景均重复双尺寸。一次入口取证碰到可见性切换，未计通过，等待真实可见且聚焦后复核 |
| 新增流程 | 修表摊同题直写、改前提、指定代价、交换写法、两份都不要、锁句、局改、手改和冷开交接。重复原句、漏句、截断、锁句重叠、只留本机分别核对。[受控八书正式入口](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/entry-jrhfxxn9/startup.json)重新打开 D2、两段试写和接续引文 |
| 原六项与目标 17 反例 | 逐轮前提、后置保密、无卡视角、候选保留原句、旧决定、合写来源。包含同句多来源、撤改保留独立行动、无卡可见动作、卷末手改及删除交接引文。[内容区](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/suite-vooy6_57/audit.json) · [外框](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/native-all-k95goxzj/audit.json) |
| 四入口与 A–E | 多线矩阵、分屏精修、因果热力与赛马。A 直写进入 C、B3 在同书进入 C 分开核。D 有卡和无卡，E 手选与一句话两路起草均核首轮和工具续轮。另核无预设题材、关辅助和切回普通作品 |
| 受控响应 | 两组各 276 条生产适配器请求、55 个非空工具续轮。各对账 213 次运行、49 个保存、22 次采纳、20 个最终回执、16 份台账与 54 个文件。每组各 16 个固定轮次的单变量反例，6 个改文、10 个拒答。核对改分钟数、换版本和接手人、删引文、错标合写来源及带入私密原话。[内容区反例](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/suite-vooy6_57/counterfactuals.json) · [外框反例](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/native-all-k95goxzj/counterfactuals.json) |
| 独立专项 | [长书](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/long-7jz355wi/evidence/timing-and-network-summary.json) 1,500 章、3,037,211 码点，6 次冷建 24 组有效输入与回执，CDP 输入 P95 31.1 ms、保存 202.7 ms、热查 70 ms。[原生专项](../.project-workflow/m1-4-m1-5/independent-fix-PwBqGc/ime-t6757_le/run.log)退出 1，系统未启用 Apple 简体拼音父输入源，未改系统设置。CDP 数值不能证明原生组字性能 |
| 实连与作者 | 原报告使用旧构建 `2dbe82aa…` 的商业云实连。当前构建只离线复核历史虚构材料并跑受控请求，无新增实连或费用。自定义网关未实连。未签收完整 M1.5，M1.6 留稿仍由作者判断 |

**复跑。** 从仓库根运行。实窗串行，保持窗口可见。每次运行会生成新目录，`analyze.sh` 的参数用本次打印的目录名。离线入口使用核验时未修改的样书副本。原生专项单独运行，环境不具备时保留失败记录。

```sh
D=.project-workflow/m1-4-m1-5/independent-fix-PwBqGc
sh "$D/checks.sh"
(cd "$D" && ../../../node_modules/.bin/vitest run review.test.ts grounding.test.ts --root .)
python3 -B "$D/guarded.py" suite
python3 -B "$D/guarded.py" native-all
python3 -B "$D/guarded.py" long
python3 -B "$D/guarded.py" entry
python3 -B "$D/guarded.py" film
python3 -B "$D/guarded.py" ime
python3 $HOME/.codex/skills/dev_co/scripts/repository_check.py check --root . --scope m1-a
# 以下命令复核本次已归档的请求
sh "$D/analyze.sh" suite-vooy6_57
sh "$D/analyze.sh" native-all-k95goxzj
```

### 目标 18 最终构建的追加实连

2026-12-13 以当时的独立授权，在工作台修复前的构建用「OpenAI 1」的 `gpt-6.2-sol`、推理强度 MAX，向 `api.openai.com` 发送新编虚构样书《最后一袋底片》。预算上限 20 美元。应用从安全存储加载指定档案。试用结束时已撤下隔离档案引用，并在无档案的实窗逐页拼合核对两章全文。构建指纹为 `2dbe82aaace4041eda3fa449de4771e074819cc6b8568da21520a458b61ed74d`。[调用、用量和回执](../.project-workflow/m1-4-m1-5/sol18-current-kVSS5x/summary.json) · [窗口轨迹](../.project-workflow/m1-4-m1-5/sol18-current-kVSS5x/trial.json)

- **作者动作**　先直写《取件联》，再在同一主题讨论并由“林栖自己进暗房”改为“把进不进留给梁姨”。买主到达由八点改为七点。两段同视角试写分别为 140、143 字符。交换左右后按原第二段起草，保留「留一盏灯就行。」。按一条选区连续性审稿意见，只替换 UTF-16 区间 `[315,338)` 的押金句。核对区间外全文一致。
- **正式书稿**　[《七点以前》](../.project-workflow/m1-4-m1-5/sol18-current-kVSS5x/最后一袋底片/manuscript/v_1/七点以前.md) 964 字符，采纳后手改由梁姨持暗房钥匙，取件单留在柜台。冷开逐页核对原件，只给「继续」。三个续写请求中两次带非空查据结果，均含钥匙交接原句。[《门槛》](../.project-workflow/m1-4-m1-5/sol18-current-kVSS5x/最后一袋底片/manuscript/v_1/门槛.md) 944 字符，梁姨锁好暗房，在七点等买主来找她拿钥匙。第一章采纳、手改、第二章采纳的耐久回执依次为 `1097051b`、`eae18e85`、`915b8860`，冷开和最后回读的正文哈希相符。
- **成稿观察**　直写版用冲洗合影换取愿意赔押金的结局。采用版把犹豫放在椅子、取件单和钥匙的动作上，第二章让梁姨参与交铺。选区返修点明由“我”承担押金，读过条款后转头问梁姨的对白略显刻意。《门槛》中段搬箱细节偏长，从打烊跳到六点五十二缺少过夜提示。作品是否值得留稿仍由作者判断。
- **本地取材和回读**　初次试写用第三人称，成章才指定第一人称，导致旧样段被拦。将前提写成“买主明早七点到达”，同一走向确认可见动作，再以第一人称试写后继续。当时整章连续性审稿有[后续已修复的误拦](#目标-18-独立试用复核与工作台修复)，撤下“两个方向”时留下的数量词“两个”匹配到了正文里的“两个人”。本轮选择清场约一段发起连续性审稿，返回一条能定位的意见。[视角换回对照](../.project-workflow/m1-4-m1-5/sol18-current-kVSS5x/viewpoint-preview.log) · [整章与选区对照](../.project-workflow/m1-4-m1-5/sol18-current-kVSS5x/review-preview.log)。三次本地预览或确认中断均为零请求。首次冷开核对把编辑器已渲染的部分当成全文而超时，复用滚动分段比对后重开成功，两次正式稿哈希一致。

| 操作 | HTTP 请求 | 首段可读 / 完成（秒） |
|---|---:|---:|
| 直写 | 1 | 211.6 / 217.9 |
| 讨论两个方向 | 1 | 80.2 / 80.2 |
| 同场试写与固定视角后重试 | 2 | 62.3 / 62.3，104.9 / 104.9 |
| 按所选写法成章 | 1 | 174.5 / 174.5 |
| 选区连续性审稿 | 1 | 40.9 / 40.9 |
| 按意见局改 | 1 | 23.0 / 23.0 |
| 冷开续章 | 3 | 244.6 / 254.3 |

八次生成共十个请求，等待从桌面确认发送计时，八次合计约 15 分 58 秒。5,773 个输入 token 含 1,065 个缓存写入，73,950 个输出 token 含 69,664 个推理 token，总计 79,723。按 Standard 短上下文及两档缓存写入费率估算 **0.7516 至 0.7542 美元**。按全部输入每百万 5 美元保守计价为 0.768365 美元，最高预留 0.878815 美元。费用以实际账单为准。本节统计仅对应这次 20 美元授权。[OpenAI 模型价格](https://developers.openai.com/api/docs/models/gpt-6.2-sol) · [逐次用量复算](../.project-workflow/m1-4-m1-5/sol18-current-kVSS5x/usage-audit.log)

在仓库根用下面的命令打开隔离书架。选择《最后一袋底片》，先读《七点以前》章尾，再看《门槛》末段。主题记录可回看直写、交换试写、审稿和局改。

```sh
pnpm --filter @zhibi/desktop start --user-data-dir="$PWD/.project-workflow/m1-4-m1-5/sol18-current-kVSS5x/userData"
```

### 目标 18 实连试用与交互审计

**2026-12-13 · 读稿入口**　[两本书与最短路径](#本轮目标) · [模型调用与用量](../.project-workflow/m1-4-m1-5/live18-XUTBYS/cloud-summary.json) · [分组复算](../.project-workflow/m1-4-m1-5/live18-XUTBYS/release/usage-groups.json) · [两书本地取材复核](../.project-workflow/m1-4-m1-5/live18-XUTBYS/release/grounding-jibZ8W/grounding.json)。实连用虚构材料和本轮指定的 OpenAI 1，模型为 `gpt-6.2-sol`，推理强度 MAX，接收方为 `api.openai.com`。试用、修复、再试用跨越多个构建，每次指纹见调用记录。最后的界面和解析改动用本地构建复验，未追加付费生成。

#### 两本书实际写到了哪里

| 实连样书 | 首章及手改 | 冷开只说「继续」 |
|---|---|---|
| [小摊上的钟](../.project-workflow/m1-4-m1-5/live18-XUTBYS/voice-proof.json) | 同一主题直写 A《四点差八分》507 字符。讨论选第二条，把八分钟改成六分钟，父亲的位置留在本机。选第二种写法，B《待取》555 字符保住「这表走得比你准。」。在正文 UTF-16 区间 `[250,295)` 局改找零钱的动作，B2 其余逐字相同。采纳后把「姐姐取走表。」改成「姐姐把表留在柜台，只拿走当票。」。正式 606 字符。 | 《过夜》822 字符。表进抽屉，当票在姐姐兜里，妹妹把交钥匙推到姐姐来取表以后。首章采纳、手改和次章保存的回执前缀依次为 `2a557de0`、`97311602`、`ca790ba1`。两个正式文件的 SHA-256 前缀为 `46235248`、`3e910817`。 |
| [栖港三年](../.project-workflow/m1-4-m1-5/live18-XUTBYS/station-delivery.json) | 有引子的样书。用《留台》手改版 E2 植入「常规信道三年跨过十二光年」。五条审稿意见分清人物声称、旁白矛盾、悬疑和待查。只换 `[259,296)`，许谦算出少了九年，站长的话保留。E3 采纳后，手改为把印着档号的纸带交给夜班测时员罗霁。正式 554 字符。 | 《本站时间》1,030 字符。罗霁查出时间是本站入机时标，许谦拒签来文无误，留台查下去。两轮查据后续请求带入交接原句。回执依次为 `6b561074`、`ff019c97`、`d9a97c6f`。文件指纹前缀为 `3a7b827a`、`79999dd7`。 |

**普通创作与可选专业任务**　[栖港](../.project-workflow/m1-4-m1-5/live18-XUTBYS/science-proof.json)连续三轮讨论，保留四类科学判断，另验十年、百年的家庭、法律、贸易和治理变化。指令选第二条「同一场广播，两种通行证」后写出《本站时刻》。另用同一解释分别由指令选后写和手选起草，两条路都在首轮后拿到非空查据，获准的蓝色信封原句在场，私密邻句缺席。切回[城南糕点铺](../.project-workflow/m1-4-m1-5/live18-XUTBYS/bakery-proof.json)用两个新主题，未启用专业辅助，未带入栖港内容。直写《最后一笼》386 字符，讨论后选「糕和钥匙一起交出去」写出《问掌柜》404 字符，两份均停在候选。

**取材反例**　[本地重放](../.project-workflow/m1-4-m1-5/live18-XUTBYS/release/recheck.test.ts)从两书各复制首章、已有引子和完整历史，不复制第二章文件、模型档案和索引。按新书根重开会话，只给「继续」。原件的 16 项、10 项预览材料分别与实连记录中首轮材料逐项一致。互换表与当票、把罗霁改为赵芹后，末句随正式文件改变。删句后分别剩 15、9 项，旧句均未复活。每条引文核对文件哈希、正文偏移及原字。这一项只验本地取材。[请求与成文的对照](#目标-18-从一句话到两章)另用实窗受控应答检查。

#### 试用中发现并修复的问题

- **试写和等稿**　同一情节的两段样稿起初共用了连续 51 个字符，空书还去查据。固定场面，把差别落到叙述声音、动作和节奏，空书不提供无据可查的工具。相同输入复测最长相同片段为 5 个字符。早期一次[连续四轮查据](../.project-workflow/m1-4-m1-5/live18-XUTBYS/next-Tlwe0A/report.json)没交稿，已在最后一轮收回工具并明确交稿。指令已选方向时，模型还曾重写三份备选。现在选向轮只回所选项和场景顺序，再进入起草，实测选向轮从 342.577 秒、24,169 个输出 token 降到 5.446 秒、318 个。这两个数字只计选向，整章用时另列。
- **查据和续章**　多词连查会错过实际原句。无匹配时只从已准入原句取词回查，逐条复核章、版本、偏移和引文。跨标点拼接误把「复核，收报员」识成「核收」，改按分句检查。原先漏掉[广播、数字出处和并列行动](../.project-workflow/m1-4-m1-5/live18-XUTBYS/coldevidence-cfotAH/report.json)，修后[九条正式引文及人称](../.project-workflow/m1-4-m1-5/live18-XUTBYS/coldevidence-SeLIbb/report.json)进入接续依据。人称取自被采用稿的起草要求，遵守更正、撤回和本次明确指令。另用[同一份《五点以前》及旧账](../.project-workflow/m1-4-m1-5/live18-XUTBYS/transaction-proof.json)查出漏掉买主五点到、钱收进抽屉，补交易动作后正式依据由 11 条变为 13 条，新稿从抽屉取出两张一百，到五点交钥匙。
- **读稿和落稿**　真实生成出现[照抄引子完整句](../.project-workflow/m1-4-m1-5/live18-XUTBYS/dedup-8ozOGo/report.json)。对没有要求保留的重句提供定位和手改，[实测选中后删去 17 个字符](../.project-workflow/m1-4-m1-5/live18-XUTBYS/dedup-603wA4/report.json)，父版仍在。检查[多余章末标记、删除外带说明、空行后围栏](../.project-workflow/m1-4-m1-5/live18-XUTBYS/release/contract-d2r3q8zl/run.log)，拒绝把格式错误的回答当成稿件。[复核 43 项](../.project-workflow/m1-4-m1-5/live18-XUTBYS/release/contract-0fd6dcxt/run.log)。初期两次采纳取证把建章回执当作保存回执，脚本判失败，保留原结果，另按保存事件、版本和正式文件复核[修表摊局改](../.project-workflow/m1-4-m1-5/live18-XUTBYS/change-receipts.json)及[交易样书](../.project-workflow/m1-4-m1-5/live18-XUTBYS/transaction-proof.json)。
- **界面与操作**　重做[书架](../apps/desktop/src/renderer/BookShelf.tsx)、最近打开和键盘开关。正文用宋体，专注阅读可收起目录。修复空书编辑区高度、滚动打断阅读和候选比对丢位置。分屏两侧分别记住阅读位置，差异只标改变处。生成中显示已等时间、阶段和本次引用，可定位原稿、回到同次生成、停止或重新跟随新段落。旧章节的试写只能回读，可追到当时采用的版本。处理[侧栏保存和撤回的偏好、原句未同步到试写区](../.project-workflow/m1-4-m1-5/live18-XUTBYS/release/voices-rl89hqtz/run.log)并[复核](../.project-workflow/m1-4-m1-5/live18-XUTBYS/release/voices-vedi8k9m/run.log)。已采纳的追加稿改为「查看正式稿」，侧栏挤窄正文时自动把当前标签移入可视区，正文不跟着跳。

**文稿局限**　[严格排重检查](../.project-workflow/m1-4-m1-5/live18-XUTBYS/delivery-strict.log)发现两书都有「拇指」。核查出站和工具返回均无这个词。两处分别是「我用拇指把纸角按回去」「他用拇指把卡角按平」，存在动作雷同，不能据此承诺风格无重复。程序保留原稿供读者比较，不自动删除。两书采用和手改均由实窗驱动操作，M1.6 留稿由作者本人判断。

#### 真实用量与等待

| 渠道 | 主动生成 / HTTP | 正常停止 / 工具调用 | 有工具结果的后续轮 / 已核实指定原句 | 输入 / 输出 token | 估费（美元） |
|---|---|---|---|---|---|
| OpenAI 普通创作 | 15 / 22 | 14 / 8 | 7 / 4 | 12,511 / 162,339 | 1.648412 |
| OpenAI 栖港 E | 14 / 26 | 18 / 8 | 8 / 5 | 31,646 / 217,631 | 2.242468 至 2.294360 |
| 自定义在线网关 | 0 / 0 | 未授权 | 未实连 | 无 | 0 |

**用时**　首段可读和生成结束分别计时，单位为秒。修表摊直写 115.9 / 120.7，选写法后起草 181.1 / 185.3，局改 199.3 / 199.5，冷开续章 278.3 / 288.5。栖港指令选后成章 387.1 / 407.8，手选《留台》174.8 / 174.9，审稿 200.8 / 201.1，返修 55.3 / 55.5，续章 364.4 / 376.2。糕点铺直写 68.3 / 71.2，选后起草 63.1 / 65.7。逐次耗时、请求指纹、工具和停止原因见[调用记录](../.project-workflow/m1-4-m1-5/live18-XUTBYS/cloud-summary.json)。

**费用边界**　29 次主动生成含试错、重复取证和一次未交稿，不能当作作者操作次数。48 次请求全部对账，9 个核实指定引文的后续轮包含未交稿的两轮。总计 424,127 token。普通输入 19,446，缓存写入 20,757、读取 3,954，输出 379,970，含推理 353,952。按[OpenAI 公布单价](https://developers.openai.com/api/docs/models/gpt-6.2-sol)估算，缓存保留时间未返回，按两档写入价合计约 3.89 至 3.94 美元，以实际账单为准。保守计价 4.020485 美元，调用前最高预留 4.247815 美元，低于本轮 20 美元上限。隔离试用的档案引用已移除，不沿用本轮预算。

#### 最终构建与实窗证据

[构建、命令和实际退出码](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/release.json) · [全量日志](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/run.log) · [外框实窗日志](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/native-all-yd_s6i9i/run.log) · [请求与书稿核对](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/audit.json) · [外框独立核对](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/native-all-yd_s6i9i/audit.json) · [本轮文件清单](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/goal18-source.json)。macOS 15.5 arm64、APFS、Node 22.23.5、pnpm 11.24.0、Electron 45.7.0。最后一版 21 个构建文件，按相对路径排序，对文件名与 SHA-256 映射的紧凑 JSON 取 SHA-256，指纹为 `2dbe82aaace4041eda3fa449de4771e074819cc6b8568da21520a458b61ed74d`。各组开始和结束逐个文件复核。

**实窗**　类型检查、桌面构建、9 个桌面与 2 个书仓测试文件的严格检查、[仓库归属](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/release-repository.log)通过。全量 245 项通过，默认跳过两个独立专项。九个创作文件另用系统外框跑了 31 项，和全量有重叠。两组分别以 CDP 内容区和 BrowserWindow 外框指定 1380 × 880、1000 × 660。每组各有 28 组场景、46 个真实 Electron 窗口、203 张截图、213 次任务、49 次成功保存、22 次采纳，核对 16 份台账、54 个原件和 20 份最终回执。独立开书与保存用例另计。

**受控响应**　每组经生产适配器序列化 276 次请求，其中 55 次含非空工具结果。窗口、端口、编辑器、文件仓都实际运行，HTTPS 只在测试边界接管。对[内容区](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/counterfactuals.json)和[系统外框](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/native-all-yd_s6i9i/counterfactuals.json)各固定轮号，重算原始回答，再改一项输入。时长、选中样段、反馈、必留句、持票人和纸带接手人六项均改变回答。缺代价、错标签、移除引文和夹带本机内容等十项按轮报错。例见[首章与三份接续请求](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-1000-g48zBj/watch.json)，原始工具轮分别见[持票人改变](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-1000-g48zBj/姑姑/wire-runs.json)和[删去交接](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-1000-g48zBj/removed/wire-runs.json)。

**小窗复查**　[从空书开始](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-handwriting-1000-uw7nB8/shelf/02-空书写章.png)可直接下指令。第一次发现[新建首章后仍显示空书就绪](../.project-workflow/m1-4-m1-5/live18-XUTBYS/release/native-all-re2eze4e/repair16/zhibi-handwriting-1000-zVzQmJ/shelf/05-选区操作.png)。[旧版复现](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/writing-yy0bucjh/run.log)时已显示新章，状态沿用至下一次轮询。现在目录章数变化时撤下旧提示，立即重查，章数由索引进程返回。[单项复验](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/writing-lo5jqcpf/run.log)及[全量选区实窗](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-handwriting-1000-uw7nB8/shelf/05-选区操作.png)均为 1/1。早先的[锁屏中断](../.project-workflow/m1-4-m1-5/live18-XUTBYS/release/suite-0bj6ismn/screen.json)和[锁屏时的界面定位](../.project-workflow/m1-4-m1-5/live18-XUTBYS/release/launcher-diagWnBcyc/startup.json)未计通过。

| 本轮实窗 | 操作与复核 |
|---|---|
| 新增同书路径 | [修表摊](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-1000-g48zBj/watch.json)同一主题 10 次任务、13 次请求，含 3 次非空查据后续轮。先直写八分钟，后来改成六分钟，拒绝两段和分别选两种写法产生三份不同文本。未带入改述成四百八十秒的旧安排、无关场景、私密位置或未选样段。[局改](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-1000-g48zBj/first/05-只改递表.png)只换正文 `[164,179)`，两处相同原句和句号仍在原位。正式手改和续章回执前缀为 `4f6957b2`、`10c03ab6`。 |
| 正式来源与反例 | [改持票人](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-1000-g48zBj/姑姑/07a-生成时的接续原句.png)后去寄卖行的从姐姐变成姑姑，[回看原句](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-1000-g48zBj/姑姑/07b-对照原稿不打断.png)不重发。[删交接句](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-1000-g48zBj/removed/08-第二章后果.png)则从登记簿翻页开始。[漏锁句、截断、交叠、换稿与切书](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-boundaries-1000-9VTP7w/guards/failed.json)核对本地拒绝、已发请求和运行终态。 |
| A 直写、B 多稿、C 同书续写 | [空书两章](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m15-direct-1000-RFBczj/two-chapters.json)与[第四十三章 B3 到第四十四章](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m15-discuss-1000-pDTmxM/two-chapters.json)分别核对。合写保留双亲，交换左右改变请求和合写结果，旧版审改与明确改选分开。对比[稿版和决定](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m15-discuss-1000-pDTmxM/discussion/versions.json)和[正式原句](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m15-discuss-1000-pDTmxM/reopen/10-原书续章只用正式原句.png)。 |
| D 家书与无卡叙事 | [有卡](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m14-family-1000-0C1Pb0/viewpoints/viewpoints.json)和[无卡](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m14-uncarded-1000-3rTY4R/observations/observations.json)分别核对 22 次、8 次请求。核查人物知情、读者可见、视角和光标回退。允许的外部动作保留，未揭示内容、另一人独听独见、私密邻句不出现。事实依据改动后重新确认。 |
| E 与开放题材 | [栖港](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m15-science-1000-ApXhTK/science.json)及[两种选向和查据](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m15-station-tools-1000-TfEmi7/station-tools/sources.json)分别核对 13 次、24 次请求。两种起草均查首轮与非空工具后续轮。验前提更正和撤回、先讨论后保密、关闭辅助、手改纸带归属与冷开。[普通作品](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m15-free-1000-FL2ltE/family/open-genre.json)可自由输入，换主题不继承其他专业任务。 |
| 四入口和原有六项 | [多线矩阵与分屏](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m15-matrix-1000-m5DiXA/matrix/matrix.json)、[因果热力](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m15-impact-1000-RZeTs8/impact/impact.json)、[赛马与审稿](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m15-discuss-1000-pDTmxM/discussion/03b-对调面板来源.png)保留。按[原有六项](../.project-workflow/m1-4-m1-5-execution.md#六项修复与联合复验)和[目标 17](#目标-17-联合审计与修复)逐项交叉核对。[取消、截断、切书和断开重开](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-m15-control-1000-VUgeOf/lifecycle.json)不误写、不自动重发。 |

**可读区域**　[同文对照](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/release.json)核对同一篇 4,647 字符长稿的正文指纹。1000 × 660 内容区内，单稿可读高度由 288 增至 406 像素，双稿由 208 增至 360 像素。系统外框 1000 × 660 时实得内容区 1000 × 632，单稿 378、双稿 332 像素。[切换长稿再收起意见](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-reading-1000-wxi2lS/reading/reading.json)后回到左稿原段。[回读已采用的正式手改](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-1000-g48zBj/姐姐/11-采纳后直接回读手改稿.png)与[等待时核对章尾依据](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/repair16/zhibi-watch-1000-g48zBj/姐姐/07a-生成时的接续原句.png)均来自同一成品。

**正式入口**　[双击脚本](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/launcher-n_m21wef/startup.json)打开栖港，在审稿侧栏展开时仍能[看见当前标签](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/launcher-n_m21wef/04-同版审稿.png)，从意见[定位到原稿冲突](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/launcher-n_m21wef/05-定位冲突.png)。[正式 start](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/liveentry-kuz1ezjr/startup.json)逐屏读出修表摊两章，交换试写后核对实际采用的写法，从 [B2](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/liveentry-kuz1ezjr/04-B2.png) 打开[正式手改](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/liveentry-kuz1ezjr/05c-已采用稿回读正式手改.png)。四个正式章节按页拼合去重，全文和文件哈希一致。两个入口均在前台，观察期间没有页面网络请求，作者文件和台账指纹未变，Main 和 utility 均正常退出。

[八本受控书入口首测](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/entry-ntqxs2n4/startup.json)等「八个稿版」超时。重句定位的测试手改留下 F2 和 F3，台账与窗口均有十版。保留[原检查](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/entry-ntqxs2n4/driver-original.mjs)，[修正检查](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/entry.mjs)核实新增版本的父子关系、插入和删除的完整内容，再逐项比对十个 ID 与版本。[重开复验](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/entry-s3bcikk_/startup.json)通过，D2、同场试写和接续依据可读。

**单章与长书**　[单章窗口](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/suite-gzo_ijhf/m1-2-desktop-acceptance/2026-12-13T01-53-23-522Z-0e29ea65/automated-checks.json)共 24 项通过，另取 24 次保存及匹配回执，P95 为 180.2 ms。[前台长书](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/long-fson9nu9/evidence/timing-and-network-summary.json)为 1,500 章、3,037,211 字符，五轮冷建共保存 25 次。第 12 次未满足全量冷建条件，仍保留在[原始记录](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/long-fson9nu9/evidence/raw-timing.ndjson)。按最近秩复算，24 对有效保存 P95 为 192.5 ms，24 次热查 P95 为 64 ms。[原生输入专项](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/ime-lxies41v/evidence/report.json)退出 1，系统未启用 Apple 简体拼音父输入源，无原生组字样本。未改变系统设置，日常输入法不影响模型选择、取材或生成。合成输入不能证明原生输入延迟达标。

**本轮范围**　按开工指纹核对，检查范围中原有 150 份文件全部保留，现有 159 份。累计涉及 48 份，含 9 份新增。只更新本页进度。[代码与测试差异](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/final-source.diff) · [相对开工时的文件和指纹](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/goal18-source.json)。工作区在 `main`，无初始提交，未提交或推送。

#### 在本机复跑

在仓库根按顺序执行。实窗需可见并保持解锁，避免并行运行两个桌面驱动。核对本次成品可以直接用已生成的 `apps/desktop/dist`。若改了代码，先重新检查、构建。每次验收生成新目录和退出码。锁屏、超时、中断或终端缺少末尾结果均不计通过。

```sh
D=.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3
pnpm typecheck
pnpm --filter @zhibi/desktop build
python3 -B "$D/guarded.py" suite
python3 -B "$D/guarded.py" native-all
python3 -B "$D/guarded.py" launcher
python3 -B "$D/guarded.py" liveentry
python3 -B "$D/guarded.py" entry
python3 -B "$D/guarded.py" long
python3 -B "$D/guarded.py" ime
python3 $HOME/.codex/skills/dev_co/scripts/repository_check.py check --root . --scope m1-a
```

[本机命令](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/verify.py)中 `suite` 运行 `pnpm test`，`native-all` 以 `ZHIBI_TEST_NATIVE_WINDOW=1` 跑九个创作文件。`long`、`ime` 分别打开 `ZHIBI_RUN_M13_LONG=1`、`ZHIBI_RUN_NATIVE_IME=1`。只看新建书或修表摊可将最后一个参数改为 `writing` 或 `watch`。[前台检查](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/guarded.py)只在本轮进程运行期间防止自动息屏。[原始请求核查与变更重放](../.project-workflow/m1-4-m1-5/live18-XUTBYS/verified-PPjuP3/analyze.sh)用 `sh "$D/analyze.sh" "$RUN"`，`RUN` 分别填本次打印的 `suite-*`、`native-all-*` 目录名。各运行只用本地受控应答或离线回读，不会复跑付费试用。`launcher` 和 `liveentry` 对照初始书稿指纹，在本人改动这两本隔离样书之后，原始字节校验会提示变化。

### 目标 18 从一句话到两章

**2026-12-12 至 13 日 · 首轮本地实施，以下数据截至实连前**　[启动和体验](#本轮目标) · [执行包](../.project-workflow/m1-4-m1-5-execution.md#一句话到两章) · [构建、环境、命令和退出码](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/release.json) · [全量日志](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/run.log) · [外框实测](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/native-all-2p44drqm/run.log) · [核对脚本](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/audit.py)。工作区仍在 `main`，无首个提交。[差异清单](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/final-changed.json)按[开工指纹](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/base.sha)核对，[初版差异](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/scope-source.diff)和[复核差异](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/runtime-source.diff)分别冻结，清理仅限本轮改动。[最终差异](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/frames-source.diff)含回读定位、长书章头复用、窗口恢复和 H2 回执定位。未改历史包、宪章和用户书稿。

**实窗与取证**　Node 22.23.5、pnpm 11.24.0、Electron 45.7.0，macOS 15.5 arm64。同一批 21 个构建文件，路径与 SHA-256 映射的指纹为 `ced327ed7825e2354c635a09f36659db1e92209186433a4b3a1f912852ec2fcc`。工作区类型检查、桌面构建、7 个桌面和 2 个文件仓测试文件的严格类型检查、[仓库归属检查](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/release-repository.log)通过。全量 229 项通过，默认跳过 2 个独立专项。真实 Electron 先用 CDP 固定 1380 × 880、1000 × 660 内容区，再以同尺寸 BrowserWindow 外框跑全部 9 个创作测试文件，后者 30 项通过。两组各含 27 组样书场景、45 段实窗进程、166 张截图，分别见[内容区审计](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/audit.json)、[外框审计](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/native-all-2p44drqm/audit.json)。

**受控响应**　实窗覆盖 UI、单书端口、会话、叙事取材、生产云适配器序列化、CM6 和文件仓。测试边界拦截 HTTPS，以虚构档案和按实际请求选取的样文应答。每组 213 次有请求的作者任务、274 次受控请求、53 次含非空工具结果的续轮。按请求字节重算 SHA-256，逐条比对档案、挂载、运行和回复绑定，核对 16 份离线台账、54 个作者文件、22 次采纳及 20 个有保存的正式文件。只有同章、同会话、同编辑序号、同保存 ID 和同目标哈希的耐久回执才计入采纳。

| 作者动作 | 实际结果与反例 |
|---|---|
| 一句话起草或先选方向 | [改前红例](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/red.log)同时复现了“八改六”后四百八十秒仍在、交接句却被漏掉。[当前契约](../apps/desktop/test/studio-watch.contract.test.ts)和[实窗](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-watch-1000-ocv6mQ/watch.json)覆盖直写、改前提、选走向及撤回。试写前暂时移除原话，四百八十秒和“整节短课”都按来源退出，登记簿与压当票的独立动作仍在。[只撤相关项](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-watch-1000-ocv6mQ/first/01a-按出处移除.png) |
| 挑写法、定原句 | [试两种写法](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/native-all-2p44drqm/repair16/zhibi-watch-1000-9iqcb5/first/02-同一场面试写.png)在一次 `discuss` 中返回 125 和 122 字符两段，未建正文候选。拒绝两份仍可写，交换显示顺序后按当前面板确认。选报工钱那版让妹妹重复报价，改选拆表那版后妹妹摆螺丝，去掉机芯说明，逐字保留「这表走得比你准。」[实际请求和绑定响应](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-watch-1000-ocv6mQ/first/utility-tripwire.ndjson)可逐轮核对。本机备注、未选样段、无关推演和未采纳的出海情节都未进入后续请求。[漏句、截断、主动停止及切书取消](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-watch-boundaries-1000-8KNEmx/guards/failed.json)没有可采纳的半稿。 |
| 只改一句 | [D → D2](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/native-all-2p44drqm/repair16/zhibi-watch-1000-9iqcb5/first/05-只改递表.png)只替换 UTF-16 区间 `[164,179)`，把“心虚得不敢看她”改为低头数找零。局改只发目标文字和准入参考，范围外逐字相同。放弃先回 D，重选 D2 才采纳。重复句由作者点选，少选末标点可返修，错位置或跨版意见不能借用。选区撞必留句或点名本机秘密时本地拦截，零请求。 |
| 手改后冷开 | 每个尺寸同一主题 10 次任务、13 次请求、2 次采纳和 1 次正式手改。首窗 1–7 轮依次为直写、讨论、试写、都不要、选报工钱、选拆表、局改。三个续章分支各 2 轮（首轮、带引文的工具续轮）。外改后每次清掉隔离索引并冷开，只说“继续”。[引文与起点](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/native-all-2p44drqm/repair16/zhibi-watch-1000-9iqcb5/姐姐/07-接续依据.png)指向正式章 ID、文件哈希和原句。[姐姐持票](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-watch-1000-ocv6mQ/姐姐/08-第二章后果.png)去寄卖行按手印，[换姑姑](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-watch-1000-ocv6mQ/姑姑/08-第二章后果.png)后改为姑姑按手印。[删掉交接](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-watch-1000-ocv6mQ/removed/08-第二章后果.png)只依据登记簿开新事件，没有推定相反事实。[第一章](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-watch-1000-ocv6mQ/offline/book/manuscript/v_1/打烊.md) · [第二章](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-watch-1000-ocv6mQ/offline/book/manuscript/v_1/半张票.md) · [冷开回执](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-watch-1000-ocv6mQ/姐姐/port.json) |
| 阅读空间 | 同一篇 4,647 字符长稿核对正文 SHA-256，含 105 行重复句式，用于测量阅读区域和位置。1000 × 660 内容区单稿高 288 → 406 像素。原有双稿用同一段 182 字符样文，高 208 → 360 像素。相同外框扣除标题栏后内容区高 632，分别为 378 和 332。长稿在 A/B 切读及展开、收起意见后回到原段。[原单稿](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/long-before/repair16/zhibi-m15-direct-1000-rs4OI1/two-chapters.json) · [原双稿](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/before/repair16/zhibi-m15-discuss-1000-jqfFYA/discussion/reading.json) · [新读稿位置](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/native-all-2p44drqm/repair16/zhibi-watch-reading-1000-vzwlXl/reading/reading.json) |

**独立反证**　[内容区重放](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/counterfactuals.json)与[外框重放](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/native-all-2p44drqm/counterfactuals.json)分别以原始请求复算绑定响应，再保持轮号不动。改分钟数、所选写法、反馈、必留句、持票人、栖港交接人，6 次文字随之改变。另 10 次缺代价、丢失依据、夹入未选稿或本机备注、合写错标、前后轮冲突或删引文，受控端拒绝。它们是离线变体，不计为实窗新请求。

| 原有边界 | 同构建回归证据 |
|---|---|
| 四入口与开放题材 | [矩阵与沉浸精修](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m15-matrix-1000-z7cEn1/matrix/matrix.json)改一条线、调序、分屏留选区，按对白、五感、去套话及样章风格精修。[因果热力](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m15-impact-1000-tXmQZF/impact/impact.json)回查鱼符，只采用一处。赛马与审稿见 B。[虚构家规](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m15-free-1000-zBmXA7/family/wire-runs.json)无专门预设，组合、撤回、关闭辅助后换主题，另验切书。[原句起题](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m15-threads-1000-4oTJR5/from-quote/wire-runs.json)复核本次方法与主题隔离。 |
| A、B 分别到 C | [直写两章](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m15-direct-1000-h1IXhC/two-chapters.json)与[第 43 章 B3 同书续第 44 章](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m15-discuss-1000-hFmQf1/two-chapters.json)分别核对采纳、正式手改、重开和新章来源。[B 稿版与顺序](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m15-discuss-1000-hFmQf1/discussion/versions.json)覆盖保留首句后续审改、旧稿默认沿用原决定及明确改选、合写交换 A/B 与双亲，正式基稿单列（P0-4、P1-5、P1-6）。[运行控制](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m15-control-1000-fwbQ1q/lifecycle.json)覆盖取消、乱序、截断、切书和重开。 |
| D 家书与无卡 | [时点与知情](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m14-family-1000-ZsMcMh/viewpoints/viewpoints.json)逐轮核对折纸动作，茶寮、揭晓、读信前后、光标回退、全知、未知视角和闪回分别限界。[事实](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m14-family-1000-ZsMcMh/reopened/facts.json)确认、重开、依据改变撤下、重新圈选。[无卡跨视角](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m14-uncarded-1000-mTBTH8/observations/observations.json)保留动作，过滤独听、独见与私念（P0-3）。 |
| E 栖港 | [三轮讨论、改序、推演、四类判断、局改和交接](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m15-science-1000-1oHdcp/science.json)。[两种起草及关闭辅助对照](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m15-station-tools-1000-1W0ce6/station-tools/sources.json)的 4–5、8–9、13–14、17–18 轮均验首轮和非空工具续轮。十二光年、三年和异常纸带有效，普通选择后再限知也不泄底（P0-1、P0-2）。 |
| 目标 17 反例 | [雾季书铺](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/repair16/zhibi-m15-premises-1000-UNBBfa/post/wire-runs.json)更正、重选与后置保密，联同 D 无卡视角、限知矩阵、B3 原位置少选标点和 E 交接人置换覆盖原反例。来源明确的改述按引用撤下。旧自由文本缺依赖时对疑似冲突的数量保守提示，任意隐喻、无来源同义改写仍可能漏判或误拦。 |

**回归中修复的问题**　[首轮全量](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-ggz2903y/run.log)暴露前章 POV 误授新章知情权和真实窗口失焦。已移除默认授权，选区与输入前复核焦点。[同构建定向 11 项](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/focus-fbnpnkxg/run.log)复测通过。[受干扰复跑](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-yc50fj22/interrupted.json)出现额外编辑序号，中断不计通过。[H2 超时](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-4gfe6gc3/run.log)时书仓已发出与通过样本同哈希的回执。测试改按窗口新发的请求 ID 配对并核查保存 ID、序号和原件字节，[单项复测](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/h2-check.json)及最终全量通过。调试中的截断、超时和筛选掉的测试未计入通过数。

**长书与窗口超时**　[逐阶段计时及全部尝试](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/long-compare.json)按最近秩法复算，保留了不满足冷建条件的保存。首次[前台中断](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/long-iouozqlc/run.log)仅有 10 对有效样本。完整的[首轮 24 对](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/long-mxtkdzq_/evidence/timing-and-network-summary.json)保存 P95 为 980.4 ms。每次保存为查重重读和解析 1,500 章。[同书计数](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/discovery-mcjgsdjd/cost.json)显示，复用相同 SHA-256 的章头仍要读 1,502 个文件。[中途失焦](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/long-b3mm2dqh/run.log)未计，[复测](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/long-idetecll/evidence/timing-and-network-summary.json)仍达 830.8 ms。

[文件仓](../packages/zhibi-book/src/repository.ts)现在只在 Darwin 同次挂载的保存查重时，复用未变邻章的有效章头。逐条复查边界、卷和重号，仅限单链接的普通文件且路径未重定向，设备、inode、创建时间、状态变更时间、修改时间（纳秒）、大小一致，原始读取前后身份稳定。粗粒度时间和链接退回原件。目标章、普通列目录和索引仍读原始字节。保留了[重复解析](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/book-red.log)、[邻章重读](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/sibling-red.log)和[拦截重号](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/sibling-green2.log)的对照。等长外改后恢复 mtime、同路径替换和改成内部链接都能拦截。请求到暂存完成的 P95 从 806.5 降至 84.4 ms，保留原子交换、旧版比对和两处耐久核验。数据受本机负载影响。

[退出超时](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/long-tcmnfzt5/evidence/cold-7/main-tripwire.ndjson)时窗口和 utility 已关，未取得主进程的正常退出码。现在先释放页面调试连接，再由 Main 正常退出，独立核对窗口关闭、退出事件及进程码，保留 10 秒上限。旧轮次缺主进程末段记录，当时系统内的阻塞点未确认。早期正式入口也有[试写滚出视区](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/entry-7uhbxc5e/startup.json)和[退出异常](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/entry-wxsp7ico/startup.json)。回看时先定位试写，核对两篇样段的中心命中和进程结果。

[另一次全量](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-f2t_0azp/run.log)单章计时在 6 次保存后失焦。隐藏时 Chromium 可暂停绘制，原驱动把等待两帧放在同一个 CDP 求值里，直到 22 秒超时才交还控制。[主动隐藏窗口](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/refocus-yuxwy5qt/run.log)复现。现在先记录绘制是否完成，驱动可在两帧之间重新核对可见性与焦点，不重发文字。[中间复测](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/position-2pquux3i/run.log)恢复成功，但计时另有编辑序号从 2 跳到 5、目标哈希不符，整轮不计。加入输入前正文比对，[恢复和计时复验](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/position-qd9nsi67/run.log)及全量均通过。

**适用范围**　修表摊两章是测试用的短样，正式正文分别为 228、137 个字符。重复的「我在玻璃上写了个零。」用于检查重句定位。受控应答中的人物、段落和故障都来自[测试端](../apps/desktop/test/support/watch-shop.ts)，正式程序没有无档案代写路径。试写提示约 120–220 字，解析容许 100–250 个字符，拒绝只改标点和空白的重复段落。实连后的回读见[两本书实际写到了哪里](#两本书实际写到了哪里)，是否愿留下由作者判断。

| 验证对象 | 本轮结论 |
|---|---|
| 正式入口 | [正式 start](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/entry-398cqlfv/startup.json)使用独立 userData 副本，核对八本标题、两章正式正文、D2、[两段试写同屏](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/entry-398cqlfv/05-试写.png)和[接续依据](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/entry-398cqlfv/06-接续依据.png)。核对前后作者文件和台账哈希不变，主进程和 utility 退出码均为 0。关闭浏览器调试通道时连接先断开，退出结果按进程核对。 |
| M1.2 单章 | [原有 23 项与窗口恢复](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/m1-2-desktop-acceptance/2026-12-12T15-53-47-294Z-696693f4/automated-checks.json)通过。[24 个样本](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/suite-kdi35i9q/m1-2-desktop-acceptance/2026-12-12T15-53-47-294Z-696693f4/p95/timing-and-network-summary.json)的保存 P95 为 171.8 ms。[原生专项](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/ime-9k_5q5sj/run.log)退出码 1，[Apple 拼音父输入源未启用](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/ime-9k_5q5sj/evidence/report.json)。未改设置，合成输入不能证明原生中文输入及 50 ms 指标。 |
| M1.3 前台长书 | [前台长书](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/long-gml3go4w/evidence/timing-and-network-summary.json)在 1,500 章、3,037,211 字符样书上完成 4 轮冷建，26 次保存均核对回执和原件，24 对处于冷建期间，保存 P95 为 176.9 ms（上限 500）。24 次热查首条可见原句 P95 为 70.3 ms（上限 250）。CDP 输入到可见帧 P95 为 33.4 ms，未测原生输入。探针未发现网络请求，覆盖范围见报告。 |
| 商业云通用 | 首轮未实连，后续见[实连用量](#真实用量与等待)。 |
| 商业云栖港 E | 首轮未实连，后续见[栖港样书](#两本书实际写到了哪里)。 |
| 自定义 OpenAI-compat 网关 | 未实连。受控档案配对与换档不能证明网关兼容性。 |
| M1.6 作者留稿 | 未验。此轮本地受控检查未使用真实档案，不产生模型费用。 |

**复跑**　在仓库根执行，保持桌面解锁。实窗按顺序运行，避免其他窗口或输入打断。独立专项单列，任一失败均检查对应目录的 `run.log` 与 `result.json`。本机脚本把每次结果存入新的随机子目录。

```sh
D=.project-workflow/m1-4-m1-5/goal18-mTWpg3
pnpm typecheck
pnpm --filter @zhibi/desktop build
python3 "$D/verify.py" suite
python3 "$D/verify.py" native-all
python3 "$D/verify.py" long
python3 "$D/verify.py" ime
python3 $HOME/.codex/skills/dev_co/scripts/repository_check.py check --root . --scope m1-a
```

`suite` 执行 `pnpm test`，包含新增契约、修表摊和长稿切读。[脚本](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/verify.py)中 `native-all` 指定 9 个文件和 `ZHIBI_TEST_NATIVE_WINDOW=1`，`long`、`ime` 分别打开独立开关。仅验新增实窗可用 `python3 "$D/verify.py" watch`。仅复测窗口恢复和单章计时可用 `python3 "$D/verify.py" position`。离线回读执行 `python3 "$D/verify.py" entry`。复核命令见[桌面严格检查](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/strict-command.txt)和[文件仓严格检查](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/strict-book-command.txt)。

[请求核对脚本](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/audit.py)和[反例重放](../.project-workflow/m1-4-m1-5/goal18-mTWpg3/captured.test.ts)使用本轮生成的证据。复跑时把 `RUN` 换成新产生的 `suite-*` 或 `native-all-*` 目录名。在仓库根设置前述 `D` 后执行。

```sh
(cd "$D" && RUN=suite-kdi35i9q && python3 -B audit.py "$RUN" && CAPTURE_DIR="$RUN" ../../../node_modules/.bin/vitest run captured.test.ts --root .)
```

### 目标 17 联合审计与修复

**本轮可交接本地实现。** Oracle Web 最高档 Power（5/5）独立审阅脱敏操作链和虚构反例。我在本机查源码、旧请求、稿件与回执，复现和修复。Oracle 没有访问工作区或作者书稿。优先处理会让作者改了白改、人物提前知道答案、稿件漏掉选定情节的问题。保留 v5.1、四个入口和全部题材。新增创作体验见[执行包](../.project-workflow/m1-4-m1-5-execution.md#一句话到两章)，本轮没有实施目标 18。

| 可复现问题 | 修复及证据边界 |
|---|---|
| 更正或移除前提，旧决定、历史和组合写章又带回原要求 | [前提](../apps/desktop/src/utility/studio-premises.ts)按主题和原话追溯旧快照，[取材](../apps/desktop/src/utility/studio-materials.ts)复核旧分句和数量。回放移除白瓷钟后仍保留翻开值班簿。没有把删除描写解释成相反的世界事实。 |
| 关掉专业辅助后，身份解释从普通旧前提混入限知写章 | [创作方法](../apps/desktop/src/utility/creative-methods.ts)按本轮视角和要求提取可见条件。旧身份推断留在本机，异常纸带和到港条件仍能用。无关方法不再默认要求推演或分类字段。 |
| 没有实体卡，把其他人物独自听见或看见的内容当作公共材料 | [观察](../packages/zhibi-narrative/src/observations.ts)和[材料准入](../packages/zhibi-narrative/src/materials.ts)分开推断与确认，核对感知者、别名及冲突。切视角后复核默认取材、手选和工具。家书可见折纸动作，另一人的私密感知不能沿查据返回。 |
| 重审真实 B3 时，少选句号导致合法内容被拦 | 以实际原文范围和整章版本判定。回放同一份旧 B3 含末句号和不含末句号两种选区均通过。另验来源失效、挪用未来句和范围外复制仍拒绝。 |
| 限知矩阵丢交会点和行动，下一章复用一句时连本章也被过滤 | 按当前决定对同类行动和场景去重。回放《戏园散场》保留母亲留戏台、妹妹还戏单、散场相遇与两场顺序。未选章的独有安排、动机和伏笔不开放。 |
| 栖港受控续章把已改掉的安排写回来 | [测试应答](../apps/desktop/test/support/m15-station.ts)从实际查据交接句取得收件人。替换收件人时应答跟着变，缺原句时拒绝。问题出在预写回包。这项修复没有测出真实模型服从性。 |

[初次失败](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/red.log) · [完整矩阵失败](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/red-matrix.log) · [修复后契约](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/green-matrix.log) · [编译回放](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/replay.json)。回放用内存书仓和历史受控样本。当前对旧自由文本仍靠原句、数量和有限句型，无法保证识别任意改写或隐喻，也可能误拦。作者本轮主动发送的指令会进入模型请求，私密信息应留在本地专属字段。目标 18 用明确来源与替代关系减少对猜测的依赖。

**最终构建实测。** [命令与退出码](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/release.json) · [构建指纹](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/final-build.json) · [全量日志](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/final-workspace-test.log) · [独立核对](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/final-audit.json) · [仓库增量](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/post-repository-check.log)。类型检查、桌面构建、变更测试严格类型检查和全量套件通过。全仓 211 通过，2 项按默认配置跳过（原生输入法与长书性能）。本机样本放在[新证据目录](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/final-workspace-test/repair16)，测试驱动仍用内层目录名 `repair16`。

- 1380 × 880 和 1000 × 660 内容区覆盖直写、讨论、手改后冷开、家书、科幻和开放题材。复核 21 个构建文件的哈希及每组记录中的 12 个产物，23 组样本、35 段进程记录、132 张截图。236 次受控请求逐一匹配哈希、档案、运行与回复。44 次含非空工具结果。14 份离线台账中的 18 次采纳均有候选、同一保存序号、耐久回执和相符的正式稿快照。此数量只计最终一轮。
- A 直写，B 交换 A/B 顺序后合写和双亲随之交换，核验旧决定、新决定与明确换版。C 重启后“从灭灯后继续”只按正式鱼符去向接写。D 家书取材随知情范围变化。E 直写与手选都检查三年、十二光年、光速、公开异常和禁发信息，改为四年、再撤前提也会改变相应请求。家规主题未附带栖港或科技要求。因果预演采纳后只改目标章。上述为实窗加受控回复。
- 早先[全量](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/workspace-test.log)和[外框](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/native.log)遇到真实焦点问题。调整测试驱动，等待窗口确实可见并聚焦，外改前验证真实失焦，保留换分支和关窗断言。[两项专项](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/focus-check.json)通过。按带标题栏的窗口外框另跑的[全量](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/integration.json)与[复核](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/native-audit.json)也通过，使用最后一次矩阵共用动作修复前的构建。该轮只作为窗口补证。

**窄窗实录**　[双稿对读](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/final-workspace-test/repair16/zhibi-m15-discuss-1000-MBY7uN/discussion/03-双稿比较与章尾.png) → [B3 四字返修](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/final-workspace-test/repair16/zhibi-m15-discuss-1000-MBY7uN/discussion/05-B3四字返修.png) → [重启后只用正式原句](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/final-workspace-test/repair16/zhibi-m15-discuss-1000-MBY7uN/reopen/10-原书续章只用正式原句.png) → [第四十四章落稿](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/final-workspace-test/repair16/zhibi-m15-discuss-1000-MBY7uN/reopen/11-第44章正式采用.png)。另见[栖港手改交接](../.project-workflow/m1-4-m1-5/repair17/check-sFO8NF/final-workspace-test/repair16/zhibi-m15-science-1000-O89X1r/station/07-亲手更改纸带去向.png)。

**为什么还要读新稿。** 实窗用隔离的虚构书，测试拦截模型请求并按条件提供预写回复。A 首稿 218 个字符。窄窗 C 稿 4,647 个字符，其中 105 行是同一句式换序号。栖港续章只有 46 个字符。它们可检验选稿、长文交互和交接，不能证明能写两章精品小说。当前构建的商业云通用小样、栖港效果和自定义网关仍需分别获准实测。M1.6 由作者用临时新题读两章，记录保留内容、重述和返修。没有使用真实凭据、付费生成或外发作者稿。

### 联合复核与交接

**2026-12-12 · 目标版本 16 开工反例。** 下表是修复前的差距和复验判据，原始版本对照见[开工副本](../.project-workflow/m1-4-m1-5/repair16/before/)与[旧决定及合写来源复核](../.project-workflow/m1-4-m1-5/repair16/red-ferry.json)。P0/P1 表示影响程度，同批完成。历史通过数不能据此签收新目标。

| 问题 | 已发现的差距 | 复验要看什么 |
|---|---|---|
| P0-1 作者前提丢失 | [栖港首轮](../.project-workflow/m1-4-m1-5/creative-lenses/zhibi-m15-science-1380-lTrVea/station/utility-tripwire.ndjson#L9)有“地球、三年、停战令”，第 2–6 次请求缺失，包括[选后直接写](../.project-workflow/m1-4-m1-5/creative-lenses/zhibi-m15-science-1380-lTrVea/station/utility-tripwire.ndjson#L15)与[手选起草](../.project-workflow/m1-4-m1-5/creative-lenses/zhibi-m15-science-1380-lTrVea/station/utility-tripwire.ndjson#L19)。[修复前的预置回答](../.project-workflow/m1-4-m1-5/repair16/before/apps/desktop/test/m1-5.science.acceptance.test.ts#L13)仍有正确情节 | 助手不复述原题时仍带有效条件，修正或撤回后旧值消失。核对两种入口的逐轮请求和成稿 |
| P0-2 普通讨论后保密失效 | [选项投递](../apps/desktop/src/utility/creative-methods.ts#L65)依赖已有线索与秘密字段。普通选项标题和后果可能直接说出谁伪造电文 | 后续才要求工程师有限视角时，两条起草路径都只带可见线索，关闭专业辅助也不泄底 |
| P0-3 无卡跨视角越界 | [前文取材](../apps/desktop/src/utility/studio-materials.ts#L153)可能把折纸动作和老崔承认造假的内心话同时送给陆沉。相同证据下人称要求也可能没有传到模型 | 无卡、全选参考仍保留可见动作并排除内心话。首轮和工具轮能区分第一人称、第三人称有限与全知 |
| P0-4 候选被误拦截 | [原文范围判定](../packages/zhibi-narrative/src/materials.ts#L81)使保留原章首句的合法重写稿在审稿或另写时触发 `outside-reader-range` | 限定版本、来源和用途，合法原句可继续加工，越界或失效内容仍受限 |
| P1-5 决定版本错配 | [旧稿的任务取材](../apps/desktop/src/utility/studio-session.ts#L191)可借用新决定，结果却记旧版。栖港两版内容近同掩盖差异，见[版本记录](../.project-workflow/m1-4-m1-5/creative-lenses/zhibi-m15-science-1380-lTrVea/offline-manifest.json) | 用内容不同的两版，默认随稿，显式改选才换。预览、实际请求、父版、新结果与冷重开记录一致 |
| P1-6 合写对象不明 | [第 43 章合写请求](../.project-workflow/m1-4-m1-5/zhibi-m15-discuss-1380-Y69zYX/discussion/utility-tripwire.ndjson#L26)有三段同名“任务原文”，指令仅按两稿顺序描述 | 正式基稿与候选 A/B 明确区分。交换两稿后再取 A 对白和 B 收尾，成文随之改变，双亲可查 |

**修复前的证据边界。** [A 直写续章](../.project-workflow/m1-4-m1-5/zhibi-m15-direct-1380-gZzr1f/two-chapters.json)和 [B 稿版](../.project-workflow/m1-4-m1-5/zhibi-m15-discuss-1380-Y69zYX/discussion/versions.json)各有实窗记录，缺 B3 在同书连续进入 C 的证明。[D 家书](../.project-workflow/m1-4-m1-5/zhibi-m14-family-1380-Bveq9g/viewpoints/viewpoints.json)已有带标注样例，另须检验无卡跨视角。E 已有专业辅助及操作记录，前提、两条路径的非空工具续轮和真实效果仍需验证。四个创作入口按[两章验收](architecture/HARNESS_ARCHITECTURE.md#两章创作验收)补齐。

**本轮取证。** [受控传输](../apps/desktop/test/support/m15-provider.mjs)须按最终请求作答。缺必要条件、混淆来源或泄底时应检出。改动前提、方向、顺序或视角后核对相应变化。测试可以用虚构文本，不能按调用序号直接发正确答案。保留旧证据，新证据按同一构建关联窗口、轮次、稿版、回执和文件。[上轮全量测试](../.project-workflow/m1-4-m1-5/creative-lenses/final-checks/results-delivery.json)用时 292.92 秒。本轮增加实窗覆盖，仅把 `workspace-test` 整套命令的执行上限从 300 秒调到 600 秒，产品性能门槛和单项判据不变。

### 目标 16 的修复证据与口径

**2026-12-12 · 同构建联合复验。** [最终验证命令和退出码](../.project-workflow/m1-4-m1-5/repair16/check3/results.json) · [完整日志](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test.log) · [构建指纹](../.project-workflow/m1-4-m1-5/repair16/check3/build.json) · [请求、稿版、磁盘回执和截图索引](../.project-workflow/m1-4-m1-5/repair16/check3/verification.json)。macOS 15.5 arm64，本轮构建清单摘要 `9ba83cfe81f79c4589932f364578fe17f8d5a0277216c1cfb1198f438ce85206`。项目类型、构建、新增测试严格编译、全量及仓库检查均退出 0。工作区 207 通过（Engine 7、Book 50、Narrative 43、Cloud 27、桌面 80），原生拼音及 1,500 章长书专项 2 项默认跳过。全量内目标 16 在 Electron 内容区 1380×880 与 1000×660 共 35 次进程运行、132 张前台截图、236 份受控请求、44 份带非空引文的工具续轮、18 笔匹配采纳。同一任务可跨回合，以上不是付费请求数。

| 受控实窗及反例 | 在原件、台账和实际请求上核对的结果 |
|---|---|
| A · 空书直写 | [雪夜渡口两章](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-direct-1000-sRbAu7/two-chapters.json)在无卡、无文风、无预设下生成，手改、定稿、再手改后删除派生索引。新进程重建，续章只用最新正文。[窄窗长稿](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-direct-1000-sRbAu7/reopen/06a-窄窗长稿章尾.png)可读到最后一行。 |
| B · P0-4、P1-5、P1-6 | [江岸夜话版本链](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-discuss-1380-8wEtsk/discussion/versions.json)保留「东窗上落了一层霜。」继续加工。两个相反的渡船结局、同方向倒序、旧稿默认 v1 和显式 v2 均检查成稿。第 6、7 次请求单列基稿和两亲，[交换左右](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-discuss-1000-qJk7aR/discussion/03b-对调面板来源.png)后取不同对白和收尾。盲读不带计划；[B3](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-discuss-1380-8wEtsk/discussion/第43章-B3.md)只改四字，保留 B2 手改对白。 |
| C · 不换书续章 | [同书记录](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-discuss-1380-8wEtsk/two-chapters.json)从 B3 的 `e5a87d02-3b9d-4fa3-ac9c-3676f9934018` 经过撤销、重做、正式选区返修及手改。鱼符交给船夫的 `editSeq=9` 对应 `01253b26-3055-412f-89df-c0577cee4138`；重开只输「从灭灯后继续」，[两轮查据](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-discuss-1380-8wEtsk/reopen/utility-tripwire.ndjson)使用三声梆子和新去向，不带密约与旧分支。[隔水听声](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-discuss-1380-8wEtsk/reopen/第44章-隔水听声.md)正式采纳 `3092d67a-d630-4256-b72f-8125d7404de5`。 |
| D · P0-3 | 每个视口[家书八组](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m14-family-1380-qqEkmQ/viewpoints/viewpoints.json)和[事实三态](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m14-family-1380-qqEkmQ/reopened/facts.json)共 22 轮；[无卡另 8 轮](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m14-uncarded-1000-abIhy2/observations/observations.json)对照同证据下三种人称、折纸与铜铃旁的内心话。主动点名锁定材料在本地阻止。 |
| E · P0-1、P0-2 | [原题与冷开两章](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-science-1380-fISZyA/science.json)区分宣称和收到，检验技术代价、时代后果、四类审稿、只修冲突句、正式改交罗霁，再冷开续章，异书重跑直写与讨论。[带正式引子的对照](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-station-tools-1380-Jqcj2s/station-tools/sources.json)的 4→5、8→9、13→14、17→18 分别核对两种起草入口与普通选项后置保密；19–24 验三年改四年再撤回挂钟。[雾季书铺](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-premises-1000-TgR4PK/post/wire-runs.json)另验更正、补充、后置保密及同一位置双来源引文。 |
| 原型玩法与开放题材 | [多线卷纲与分屏精修](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-matrix-1380-sKt9I6/matrix/matrix.json)改一线、保留另一线，定向写、继续精修、舍弃、采用、撤销与冷开修改。正式稿和候选分别检验选区、焦点和滚动。[设定影响](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-impact-1000-KfPhDj/impact/impact.json)验证人物、物件、伏笔、待核段落和只改一处。[自定家规](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-free-1000-prJUlr/family/open-genre.json)由悬疑与认知组合到撤下一种、全部关闭、第一人称写审改、同书换主题。另保留[运行控制](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-control-1000-XZaaUY/lifecycle.json)的迟到、取消、截断和切书。 |

**原生外框补验。** 同一构建再按 `BrowserWindow` 真实外框 1380×880、1000×660（标题栏后实际内容区 1380×852、1000×632）验证。[一次补验](../.project-workflow/m1-4-m1-5/repair16/check3/native.log)有两个宽窗冷开等待尺寸及焦点超时，Main 已记录实际尺寸；[两项单独复测](../.project-workflow/m1-4-m1-5/repair16/check3/native-focus.log)和[完整外框专项 44 项](../.project-workflow/m1-4-m1-5/repair16/check3/native-confirm.log)随后均退出 0。原生外框与内容区两批分别复核，各 236 次请求、44 次非空查据续轮、18 笔正式采纳；不将复跑用例重复计入工作区通过数。[外框实图](../.project-workflow/m1-4-m1-5/repair16/check3/native-confirm/repair16/zhibi-m15-matrix-1000-HgPus8/matrix/正式稿章尾分屏.png) · [正式稿的鱼符去向](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-discuss-1380-8wEtsk/discussion/第43章-正式手改鱼符.md) · [家规局部修订](../.project-workflow/m1-4-m1-5/repair16/check3/workspace-test/repair16/zhibi-m15-free-1000-prJUlr/family/家规审稿后只改一句.png)。隔离 HOME 下仓库首次启动未出现调试端口；指回已安装的 Corepack 缓存并关闭下载后，`pnpm --filter @zhibi/desktop start` 进入试写空书，交付启动器逐本回读，均正常退出且文件哈希一致。

**复跑。** 仓库根目录依次执行下列命令；验收书与 `userData` 在同卷仓库外新建，证据进入新目录。保持 macOS 解锁并避免其他前台自动化同时抢焦点。`native` 只影响测试窗口外框，不更改应用默认设置。

```sh
pnpm typecheck
pnpm --filter @zhibi/desktop build
evidence=$(mktemp -d "$PWD/.project-workflow/m1-4-m1-5/repair16/again-XXXXXX")
ZHIBI_TEST_EVIDENCE_ROOT="$evidence/suite" pnpm test
ZHIBI_TEST_EVIDENCE_ROOT="$evidence/frame" ZHIBI_TEST_NATIVE_WINDOW=1 pnpm --filter @zhibi/desktop exec vitest run test/m1-4.desktop.acceptance.test.ts test/m1-5.desktop.acceptance.test.ts test/m1-5.discussion.acceptance.test.ts test/m1-5.science.acceptance.test.ts test/studio-impact.desktop.test.ts test/studio-lenses.contract.test.ts test/studio-play.desktop.test.ts test/studio-premises.desktop.test.ts test/studio-repair.contract.test.ts test/studio-thread.desktop.test.ts
python3 $HOME/.codex/skills/dev_co/scripts/repository_check.py check --root . --scope m1-a
```

- **复现与收敛。** [桌面原始六项失败](../.project-workflow/m1-4-m1-5/repair16/desktop-red.log)与[纯叙事失败](../.project-workflow/m1-4-m1-5/repair16/narrative-red.log)先于对应修复。随后又复现[允许起草时漏补充、后置保密、手选内心话、同一引文多次命中](../.project-workflow/m1-4-m1-5/repair16/extra-counterexamples.log)及[移除前提后旧答复带回](../.project-workflow/m1-4-m1-5/repair16/withdrawal-red.log)。[桌面定向 18 项](../.project-workflow/m1-4-m1-5/repair16/withdrawal-green.log)、[叙事定向 43 项](../.project-workflow/m1-4-m1-5/repair16/narrative-green.log)通过。
- **本机权限。** 无卡动作建议采用保守的外在动作、对白、声响等句式筛选，再核对正文版本、场景边界、实际视角及本次确认。不能确认的内容不自动送出；受限选项缺少可用线索时提示补充。保留句按同一章、基线和原始范围授权，不扩展到指令、外部参考或查据参数。受控测试证明指定对照内容和来源，不保证任意自然语言的隐含语义或模型不会自行推断答案。
- **增量核对。** 按 [de-slop 冻结差异](../.project-workflow/m1-4-m1-5/repair16/audit.patch)清除取材链上恒真的推荐参数、重复传空的私密材料列表，沿用已解析的专业方法。保留独立撤回、未知视角、同句消歧、跨稿版和耐久回执校验。实窗只在测试边界接管 HTTPS，按完整请求计算答复并比对 SHA-256；调用序号仅用于并发信箱。每个阶段由 `utility-tripwire.ndjson`、`wire-runs.json`、`port.json` 和 `runtime.json` 分别保留实际请求与应答、运行归属、界面事件与回执、前台进程与原件哈希。
- **调试记录。** [第一轮宽窗](../.project-workflow/m1-4-m1-5/repair16/first-windows.log)把固定审稿协议里的「禁止拼接或伪造」误当成剧情金丝雀，单独识别这句协议后复验。分屏先复现[候选高度变化](../.project-workflow/m1-4-m1-5/repair16/play-first.log)与[正式稿聚焦回章首](../.project-workflow/m1-4-m1-5/repair16/formal-pin-position.log)，不再因读参考收起反馈，实测聚焦后滚动并核对选区在屏内。[严格编译旧走向测试](../.project-workflow/m1-4-m1-5/repair16/check1/strict-desktop.log)发现卷纲分支返回类型不统一，改用同一走向契约。一次[全量检查](../.project-workflow/m1-4-m1-5/repair16/check2/workspace-test.log)有 30 项窗口焦点或可见性失败，不计通过；[前台复测](../.project-workflow/m1-4-m1-5/repair16/foreground-check.log)三项通过，过滤的 22 项不计入该次结果。

### 2026-12-12 A–E 联合桌面验收

以下为目标版本 15 的历史基线。旧启动器只用于回看原交付，不代表本轮修复构建。

**本机体验。** `$HOME/work_space/zhibi-studio-VNYE4K/启动执笔.command` 使用仓库内的 Electron 和本次复制的 `app/`，独立用户目录为同目录 `userData/`。有一份空书、受控通用两章、栖港受控回读本和此前 OpenAI 实连小样。栖港回读本原样复制测试中生成的两章 MD、书清单与该书的单份 `workspace.json`，按新书目录和书 ID 计算本地记录位置。没有复制模型档案、凭据、索引或恢复区。新推理须经受信窗口配置档案并明确发送。[交付目录和内容指纹](../.project-workflow/m1-4-m1-5/creative-lenses/delivery.json)

- **通用 A–C。** 1380 × 880 与 1000 × 660 两种实窗验证从空书直写、手改后采用、更改鱼符去向、清理缓存、冷开和续章。窄窗长候选 4,647 码点，滚到最后一行后手改定稿。另一份样书的第 43 章生成时切看第 42 章、手动与指令换方向、双亲合写、B2 至 B3 四字差异、原版意见定位、正式稿选区返修、独立撤销和迟到保护保留。[两章与正式回执](../.project-workflow/m1-4-m1-5/zhibi-m15-direct-1380-JINUUt/two-chapters.json) · [窄窗章尾](../.project-workflow/m1-4-m1-5/zhibi-m15-direct-1000-prECr6/reopen/06a-窄窗长稿章尾.png) · [稿版与正式回执](../.project-workflow/m1-4-m1-5/zhibi-m15-discuss-1380-4Z8spf/discussion/versions.json) · [运行控制](../.project-workflow/m1-4-m1-5/zhibi-m15-control-1380-E6JbwE/lifecycle.json)
- **M1.4 家书 D。** 8 个视角与读者位置，以及事实确认、来源变更和重选三种状态，合计 22 次受控请求。首轮与非空查据续轮保留折纸原句、排除受限底牌与邻句。另验从书中伏笔的正式原句开主题、撤下一个专业方法和关闭本次全部方法，私有笔记未发送。[家书与视角回归](../.project-workflow/m1-4-m1-5/zhibi-m14-family-1380-KmVpFA/viewpoints/viewpoints.json) · [事实修改](../.project-workflow/m1-4-m1-5/zhibi-m14-family-1380-KmVpFA/reopened/facts.json) · [伏笔与开关](../.project-workflow/m1-4-m1-5/zhibi-m15-threads-1000-mW6n2i/from-quote/port.json)
- **M1.4 栖港 E 出站。** 每个视口记录 11 次生产适配器序列化、测试 HTTPS 传输端接收的请求。旧断言检查了已有保护字段的选项、线索与排除项，遗漏作者前提。非空工具引文来自重开续写，尚缺两条首章起草路径的非空查据对照。旧测试切回《城南糕点铺》检查了异书隔离。[宽窗验收](../.project-workflow/m1-4-m1-5/creative-lenses/zhibi-m15-science-1380-hUZNSl/science.json) · [窄窗验收](../.project-workflow/m1-4-m1-5/creative-lenses/zhibi-m15-science-1000-F7iFMJ/science.json) · [异书普通写章](../.project-workflow/m1-4-m1-5/creative-lenses/zhibi-m15-science-1000-F7iFMJ/reopen/07-同窗异书普通写章.png)
- **M1.5 栖港 E 创作。** 受控回答演示三轮讨论、三种解释与选定第二种写第一章。另检验技术假设、十年内至三个世纪后的制度变化和人物压力。手改一处陈述造成明确矛盾，连续性意见区分规则冲突、证词不可靠、叙事留谜与证据不足。针对意见只改一处后采纳，正式稿手改纸带去向，再冷开仅说“从这里继续”，新章引用罗霁收到纸带的实际文字。两次采用均与真实正文 `saveId`、章 ID、编辑序号和哈希一致。宽窗进程 31755 → 31912，窄窗 31950 → 32024。[跨时段推演](../.project-workflow/m1-4-m1-5/creative-lenses/zhibi-m15-science-1380-hUZNSl/station/04-同一假设的短期与跨世纪影响.png) · [审稿](../.project-workflow/m1-4-m1-5/creative-lenses/zhibi-m15-science-1380-hUZNSl/station/05-对手改稿的分项审稿.png) · [栖港回读本原始清单](../.project-workflow/m1-4-m1-5/creative-lenses/zhibi-m15-science-1380-hUZNSl/offline-manifest.json)
- **启动与回读。** 已实际运行 `pnpm --filter @zhibi/desktop start` 和交付启动器，两者退出 `0`。在独立试用窗口依次打开四本书，首屏最近书以《栖港收报簿》居首。点「主题记录」，选择“地球与栖港殖民地……”即可查看四个候选版本、三个走向和四类意见。测试样书正文与工作台记录的哈希在回读前后相同。[启动与离线核查](../.project-workflow/m1-4-m1-5/creative-lenses/smoke-report.json) · [回读实图](../.project-workflow/m1-4-m1-5/creative-lenses/smoke-mFqyqE/离线稿版与四类意见.png)
- **最终验证。** `pnpm typecheck`、`pnpm --filter @zhibi/desktop build`、新增实窗用例的严格编译、`pnpm test` 及 `m1-a` 增量检查均退出 `0`。全量 166 项通过（Book 50、Narrative 30、Cloud 27、Engine 7、桌面 52），原生输入和长书专项 2 项按原规则跳过。首次全量设置窗先关闭，CDP 回包丢失。复跑另有输入帧、窗口关闭、选区和手改按钮等 5 处超时。手改截图显示 A2 已经失焦保存。驱动改为核对 Main 关闭事件、写作页恢复焦点和原稿的唯一新版本，保留原始断言。5 项定向和最终全量均通过。[构建与初检](../.project-workflow/m1-4-m1-5/creative-lenses/final-checks/results.json) · [复跑日志](../.project-workflow/m1-4-m1-5/creative-lenses/final-checks/workspace-test-recheck.log) · [定向复验](../.project-workflow/m1-4-m1-5/creative-lenses/final-checks/focused-after-foreground.log) · [最终全量](../.project-workflow/m1-4-m1-5/creative-lenses/final-checks/workspace-test-delivery.log) · [最终退出码](../.project-workflow/m1-4-m1-5/creative-lenses/final-checks/results-delivery.json)
- **实际范围。** 场景 E 的模型输出来自测试适配器。真实模型能否给出有说服力的解释、严谨的科学判断以及可留用章稿，需在授权范围内另验。未复用之前的付费权限。此前真实 OpenAI 结果单列在下方。

### 2026-12-12 全题材与科幻专业能力定稿

目标版本 15 同步执行包、v5.1 宪章、协作入口、README 与当前记录。本次同步仅调整文档和验收范围。工作树已有科技推演、社会演化、悬疑线索和角色认知的类型及界面代码，按在研记录。以下通用工作台与 OpenAI 小样的记录属于原验证范围，不能替代新增科幻推演、跨题材隔离及真实新题证据。

### 2026-12-12 OpenAI GPT 6.2 Sol MAX 实连

- OpenAI 官方模型元数据返回 `200`。直连握手超时，已配置的本机 HTTPS 隧道可用。GPT 6.2 Sol 的档案可选 `MAX`，工具和成稿使用 `/v1/responses`。首轮 Chat Completions 工具请求曾返回 `400`，迁入 Responses 后首轮与续轮均为 `200`。保留 `store: false`，续轮使用本次重新获准的工具结果，无 `previous_response_id`。[模型授权预检](../.project-workflow/m1-4-m1-5/openai-sol-proxy-preflight.json) · [协议与档案验证](../.project-workflow/m1-4-m1-5/openai-sol-responses-checks.log)
- 虚构书《雪栈渡口》的第 2 章《第二碗茶》实连通过。OpenAI 首轮返回 `tool_calls`，续轮带入获准的「陆沉听见三声梆子。」并以 `stop` 完成。前台 Electron 实际显示 392 码点候选，采用后正式 Markdown 整文件 SHA-256 为 `9556dfaac06ff99adbbac1203755e94ecf234c52b1f12695732c3f75b4b9c661`，与匹配耐久回执一致。进程正常退出 `0`。[实连与落稿证据](../.project-workflow/m1-4-m1-5/openai-sol-live-evidence.json)
- 成功运行的提供方用量为输入 771、输出 9,091（其中推理 8,667），共 9,862 token。发送至匹配耐久采用耗时 141.76 秒。先前一次 60 秒等待被应用中止，续轮用量缺失。一次 6,144 token 续轮实际返回 `max_output_tokens`，输出全用于推理。最终样书档案用 `max` 和 25,000 token 单次上限通过，最多两轮；这次成功的报告用量按公开标准价折算约 0.092 美元。[实际用量](../.project-workflow/m1-4-m1-5/openai-sol-live-evidence.json) · [OpenAI 标准价](https://developers.openai.com/api/docs/models/gpt-6.2-sol)
- 可直接启动 `$HOME/work_space/zhibi-sol-live-YIiZUo/app-sol`，为该包指定同目录的 `userData-sol/` 并打开 `book/`。隔离用户目录已通过受信窗口保存 OpenAI 1 档案。打开书和读取候选继续沿用本机路径。真实新题的留稿质量由作者验收，自定义网关仍待授权实连。

### 2026-12-12 M1.4 与 M1.5 联合交付

**启动。** `pnpm --filter @zhibi/desktop start` 和复制出的交付包均实际启动并退出 `0`。在仓库根目录运行下面命令可使用独立包。打开同目录 `blank-book/` 直接写，或打开 `discussion-book/` 的《灯灭后》从第 43 章开主题。首次发送可配置模型档案。无档案时实际验证指令保留，写作窗口打开独立受信设置窗。供试用的两本书和 `userData/` 保持初始状态。[构建指纹与试用书](../.project-workflow/m1-4-m1-5/demo-bundle.json) · [启动记录](../.project-workflow/m1-4-m1-5/demo-smoke.json)

```sh
cd "$HOME/work_space/zhibi"
demo=$HOME/work_space/zhibi-studio-demo-dwwoewhd
pnpm --filter @zhibi/desktop exec electron "$demo/app" "--user-data-dir=$demo/userData"
```

- **直写与续章。** 1380 × 880 与 1000 × 660 的前台 Electron 均用三句话从空书取得章稿。等待模型及手改候选时，作者目录无新增 Markdown。明确选 A2 后，空章创建与正式正文使用不同 `saveId`，按 `editSeq`、正式文件 SHA-256、换出与同步探针和本机采纳记录核对。手改鱼符交给船夫后另取一笔耐久回执。退出后删除派生索引，新进程重建索引并读回主题和正式稿。作者只输入“从灭灯后继续”，第二章的出站材料含新鱼符去向和三声梆子，被作者撤下的原句未进入请求。另用 4,647 码点的受控候选在窄窗滚到章尾，手改后采用实际选定版本。[宽窗两章记录](../.project-workflow/m1-4-m1-5/zhibi-m15-direct-1380-zNroHM/two-chapters.json) · [窄窗两章记录](../.project-workflow/m1-4-m1-5/zhibi-m15-direct-1000-hnADIv/two-chapters.json) · [窄窗章尾实图](../.project-workflow/m1-4-m1-5/zhibi-m15-direct-1000-hnADIv/reopen/06a-窄窗长稿章尾.png)
- **讨论与定稿。** 双视口确认提问只讨论，选第二条并调整藏符、灭灯次序后写出不同结果。第 43 章运行期间切到第 42 章，结果和稿版回到原目标，第 42 章字节不变。A/B 可切换，合写有双父版，盲读和连续性意见指向手改 B2。变成 B3 时四字“勃然大怒”改为“抿了抿嘴”，选区外逐字一致，之前对白手改保留。核对 B3 真正落稿、一次撤销、重做、正式稿局部返修和迟到结果对编辑现场的保护。[宽窗稿版与回执](../.project-workflow/m1-4-m1-5/zhibi-m15-discuss-1380-VzyTAU/discussion/versions.json) · [窄窗 B3 差异](../.project-workflow/m1-4-m1-5/zhibi-m15-discuss-1000-BElaDM/discussion/05-B3四字返修.png)
- **M1.4 出站与事实。** 家书用例覆盖揭晓前后、陆沉读信前后、回退、闪回、全知和无 POV。8 种阅读位置加 3 组确认、来源修改和重选，共捕获 22 次受控 HTTPS 请求，逐轮核对非空工具结果、允许的折纸动作、禁止的底牌和私密邻句。实际核对事实只改目标 YAML，别名、注释和其余文件保留。SDK 测试另核对三条通道的 12 组场景，每组含首轮和非空后续轮。[实窗视角](../.project-workflow/m1-4-m1-5/zhibi-m14-family-1380-DYHc3i/viewpoints/viewpoints.json) · [事实确认与重选](../.project-workflow/m1-4-m1-5/zhibi-m14-family-1380-DYHc3i/reopened/facts.json) · [SDK 出站断言](../packages/zhibi-cloud/test/cloud.contract.test.ts)
- **运行与档案。** 独立受信窗录入两个可区分的测试档案，核对端点、模型和凭据配对。真实桌面以受控 HTTPS 响应核验取消、截断、乱序回稿、切书终止、同书 ID 的不同目录隔离和冷重开零自动重发。普通读写、自动保存、事实确认及浏览探针中没有模型请求。商业云和在线网关的真实服务、用量与成稿质量仍需授权样本，不据受控响应签收完整 M1.5。[运行保护](../.project-workflow/m1-4-m1-5/zhibi-m15-control-1380-nho0ne/lifecycle.json) · [六组前台证据与构建指纹](../.project-workflow/m1-4-m1-5/final-desktop-evidence.json)
- **项目检查。** `pnpm typecheck`、桌面构建、`pnpm test` 和 `m1-a` 增量检查最终均退出 `0`。全量 155 项通过，其中桌面 42 项、Book 50 项、Narrative 30 项、Cloud 26 项、旧 Engine 7 项。原生输入与长书前台性能 2 项按原规则默认跳过。首轮全量曾因旧式事实从实体浏览消失失败，恢复原文的本地「待复核」显示后，同一断言及全量通过。窄窗长稿与冷建补测 2/2。最后重建仅更新采纳模块源映射，验收运行文件与交付包逐字节一致。[最终检查](../.project-workflow/m1-4-m1-5/final-recheck/results.json) · [全量日志](../.project-workflow/m1-4-m1-5/final-recheck/workspace-test.log) · [首轮回归](../.project-workflow/m1-4-m1-5/final-verification/workspace-test.log) · [窄窗和缓存补测](../.project-workflow/m1-4-m1-5/chapter-tail-and-cache.log) · [重建比对](../.project-workflow/m1-4-m1-5/delivery-rebuild.json)

**2026-12-12 v5.1 原型与接口复审。** [两种视口的操作结果](#原型与接口复核)已记录。对照桌面装配、创作任务、CM6 选区与回执、叙事数据和模型回合逐项修订契约。[架构图](architecture/HARNESS_ARCHITECTURE.md#11-架构图)已在本机渲染，四份文档的本地链接与标题锚点、dev_co 状态解析和仓库增量检查通过。归档 HTML 与产品源码保持原样。仅为文档及归档交互复核，未运行新的桌面产品验收或真实云调用。

**2026-12-12 M1.3 功能交付与实测。**

- 目标 Mac 处于锁屏状态，前台实窗用例在焦点检查超时。最终构建的 Electron CDP 视口诊断 2/2 通过。检索含 `𠮷` 的原句后，等当前章匹配的耐久回执再跨章定位。以《守门》光标查询陆沉，结果是《夜渡》的别名「陆七」，排除「大陆沉没」和截止位置之后的角色出现。原句随段落移动后可重定位，改一个「不」与邻文相同的重句分别提示原文变化和位置不唯一。退出后删除派生 SQLite，重建后仍能定位同一引文，重建前后作者文件逐字节一致。缓存越界链接时仍完成正式耐久保存，越界目标原样保全。[前台失败日志](../.project-workflow/m1-3/search-window-integrated.log) · [最终跳转报告](../.project-workflow/m1-3/zhibi-m13-search-ZUE8Ha/search-report.json) · [缓存不可用报告](../.project-workflow/m1-3/zhibi-m13-cache-boundary-5vtUqe/cache-boundary.json)
- 最终构建用同卷 1,500 章、3,037,211 个正文 Unicode 码点的固定隔离本实际冷建 8 轮。24 组有效配对样本在输入前和耐久回执后均处于全量冷建，实测进度继续增长。按原文件完整 SHA-256 与耐久记录逐笔核对，`flush()` 到正式耐久回执 p95 **435.8 ms**。24 次热查询的 CDP 视口首条结果帧 p95 **71.2 ms**，CDP 合成输入首帧 p95 **25.1 ms**、下一帧 **57.2 ms**。原生输入与热查询的前台可见性待补验。采样期间 Renderer CDP、Chromium 会话与 Main/utility Node 探针的网络请求为零。[长书摘要](../.project-workflow/m1-3/long-book-2a5YIu/timing-and-network-summary.json) · [原始计时](../.project-workflow/m1-3/long-book-2a5YIu/raw-timing.ndjson)
- 全量 `pnpm test` 退出 `1`。Book 42 项、Engine 7 项、M1.1 实窗 5 项和会话 4 项通过。M1.2 的 23 个实窗用例和 M1.3 的 2 个实窗用例在屏幕锁定时停在前台焦点检查，默认跳过原生拼音与长书专项。最后修正冷建中单章保存会短暂重置已索引数的问题后，`pnpm typecheck`、`pnpm --filter @zhibi/desktop build`、Book 42 项、M1.1 5 项、小样书视口 2 项与长书视口专项均退出 `0`。长书命令为 `ZHIBI_M13_VIEWPORT_DIAGNOSTIC=1 ZHIBI_RUN_M13_LONG=1 pnpm --filter @zhibi/desktop exec vitest run test/m1-3.long-book.test.ts`。`m1-a` 仓库增量检查退出 `0`。[全量检查及退出码](../.project-workflow/m1-3/project-checks.log) · [最终构建与定向日志](../.project-workflow/m1-3/final-available-checks.log)
- 交付可单独启动的构建和样书《渡口旧灯》。从仓库根运行 `pnpm --filter @zhibi/desktop exec electron $HOME/work_space/zhibi-m13-demo-Ce6GaG/app --user-data-dir=$HOME/work_space/zhibi-m13-demo-Ce6GaG/userData`，打开同目录 `book/`。搜索「守门人用袖口擦亮了刻着𠮷字的铜铃。」。点回《守门》后选角色「陆沉」查最后提及，回到《夜渡》的「陆七收起纸伞，沿堤岸走进茶寮。」。交付包已用样书副本实际启动并走通两条操作，供试用的书和 `userData` 保持初始状态。[构建指纹与样书路径](../.project-workflow/m1-3/demo-bundle.json) · [交付包启动与操作记录](../.project-workflow/m1-3/demo-smoke.json)

**2026-12-11 23:53（UTC+8）M1.2 原生签收复验。**

- 使用仓库当前 `apps/desktop/dist`，五项产物指纹与收尾构建逐一一致。`ZHIBI_RUN_NATIVE_IME=1 pnpm --filter @zhibi/desktop exec vitest run test/m1-2.native-ime.test.ts` 退出 `1`。Apple 简体拼音父输入源 `com.apple.inputmethod.SCIM` 未启用，驱动在发键前退出。原生输入事件 0 条，有效样本 0 个，p95 无实测值。实际 Markdown 为预检时的隔离样章基版。M1.2 保持待验收。[构建指纹](../.project-workflow/m1-2-closeout/native-tested-build.sha256) · [命令与退出码](../.project-workflow/m1-2-native-ime/signoff-ebIF9L/m1-2.native-ime.log) · [原生报告](../.project-workflow/m1-2-native-ime/zhibi-m1-2-native-ime-w3w7fd/report.json) · [预检样章](../.project-workflow/m1-2-native-ime/zhibi-m1-2-native-ime-w3w7fd/preflight-original.md)

**2026-12-11 22:54–23:13（UTC+8）M1.2 收尾复验。**

- 使用当前工作树的 `apps/desktop/dist`。Git 样书位于同一 APFS 卷的仓库外，书和 `userData` 相互独立。隔离 Git 仓库的 `first`、`second` 指向同一测试提交。修复前 `pnpm --filter @zhibi/desktop exec vitest run test/m1-2.desktop.acceptance.test.ts -t 'clean-checkout'` 退出 `1`。回焦读到了新检出标识，两种离开操作都因 `preserveDraft(editSeq=0)` 收到 `INVALID_SAVE_REQUEST` 而停在原章。[修复前日志](../.project-workflow/m1-2-closeout/clean-checkout-before.log) · [两次现场记录](../.project-workflow/m1-2-desktop-acceptance/2026-12-11T14-54-24-723Z-fe6f91e0/clean-checkout/clean-checkout.json)
- `ChapterSession.checkDisk()` 对没有待保全编辑或待确认保存的会话采用回焦时读到的当前版本。待保全会话沿用冲突保护。修复后 `clean-checkout` 在同一用例中通过切章和直接关窗。两份正式 Markdown 的字节、inode 和 mtime 在操作前后各自一致，`save`、`preserveDraft` 请求及恢复区新增条目均为零。[会话代码](../apps/desktop/src/renderer/chapter-session.ts#L408) · [修复后记录与文件信息](../.project-workflow/m1-2-desktop-acceptance/2026-12-11T14-56-10-588Z-38611e27/clean-checkout/clean-checkout.json) · [切章实窗](../.project-workflow/m1-2-desktop-acceptance/2026-12-11T14-56-10-588Z-38611e27/clean-checkout/switch/switched.png)
- 定向组合 8 项通过，`external-delete` 在首份本机稿落盘后遇到 `CDP Runtime.evaluate` 超时，组合退出 `1`。独立复跑 `pnpm --filter @zhibi/desktop exec vitest run test/m1-2.desktop.acceptance.test.ts -t 'external-(move|delete)'` 退出 `0`，两项均核实最新本机稿落盘后才可显式离开。定向严格 TypeScript 检查退出 `0`。[定向组合日志](../.project-workflow/m1-2-closeout/checkout-and-protection-after.log) · [独立复跑日志](../.project-workflow/m1-2-closeout/dirty-removal-recheck.log)
- `ZHIBI_RUN_NATIVE_IME=1 pnpm --filter @zhibi/desktop exec vitest run test/m1-2.native-ime.test.ts` 实际退出 `1`。Apple 简体拼音的父输入源 `com.apple.inputmethod.SCIM` 未启用，驱动在发键前退出。原生输入事件 0 条，有效样本 0 个，p95 无实测值，实际 Markdown 保持试验基版。改题、正文组字取消与确认、末句号切章和冷重开均待原生实测。[专项日志](../.project-workflow/m1-2-closeout/native-ime.log) · [原生报告](../.project-workflow/m1-2-native-ime/zhibi-m1-2-native-ime-S67eNL/report.json) · [预检时读取的 Markdown](../.project-workflow/m1-2-native-ime/zhibi-m1-2-native-ime-S67eNL/preflight-original.md)
- 首轮类型检查、桌面构建和仓库增量检查均退出 `0`。`pnpm test` 退出 `1`，既有 `leaving` 用例在切书保存后遇到 `CDP Runtime.evaluate` 超时。单独复跑 `leaving` 退出 `0`，实际核对了切书、关窗和退出的三笔耐久回执。[首轮项目检查日志](../.project-workflow/m1-2-closeout/final-checks.log) · [离开复验](../.project-workflow/m1-2-desktop-acceptance/2026-12-11T15-03-11-432Z-a4aad29f/leaving/leaving.json)
- 第二轮 `pnpm test` 中 `leaving` 通过，`clean-move` 等待回焦后的原件移走提示超时，全量退出 `1`。实窗测试驱动随后改为先激活隔离 Electron 应用，再聚焦窗口。测试确认窗口可见且实际获得焦点后才继续，保留原有文件、保存回执和离开断言。定向复跑 `clean-checkout`、`clean-move`、`leaving`、`external-move` 和 `external-delete`，5 项均通过，退出 `0`。[第二轮全量日志](../.project-workflow/m1-2-closeout/workspace-test-recheck.log) · [前台定向复验](../.project-workflow/m1-2-closeout/foreground-recheck.log)
- 最终 `pnpm typecheck`、`pnpm --filter @zhibi/desktop build`、`pnpm test` 和 `python3 $HOME/.codex/skills/dev_co/scripts/repository_check.py check --root . --scope m1-a` 均退出 `0`。全量 69 项通过（Book 30、Engine 7、Desktop 32），默认跳过 1 项原生专项。M1.2 实窗 23/23，M1.1 实窗与正向对照 5/5。最终桌面构建的 Main、Preload、Renderer、utility 和交换 helper 与原生专项启动时的产物逐一匹配，指纹检查退出 `0`。[最终项目检查](../.project-workflow/m1-2-closeout/foreground-final-checks.log) · [构建指纹](../.project-workflow/m1-2-closeout/native-tested-build.sha256) · [实窗报告](../.project-workflow/m1-2-desktop-acceptance/2026-12-11T15-12-03-561Z-82a0ad5c/automated-checks.json) · [Git 实窗记录](../.project-workflow/m1-2-desktop-acceptance/2026-12-11T15-12-03-561Z-82a0ad5c/clean-checkout/clean-checkout.json)
- 最终 24 个样本按 nearest-rank 得到 `flush()` 到匹配耐久回执 p95 **183.7 ms**，目标 ≤500 ms。自动保存观察窗未产生云请求，索引缓存未创建。目标卷实际换出稿找回沿用第 1 步的 APFS 实证。[保存计时原样本](../.project-workflow/m1-2-desktop-acceptance/2026-12-11T15-12-03-561Z-82a0ad5c/p95/raw-timing.ndjson)

**2026-12-11 21:45–21:48（UTC+8）M1.2 返修最终复验。**

- 环境为同一目标机 macOS 15.5（24F74，Darwin 24.5.0 arm64）、APFS `/dev/disk3s1`（UUID 已隐去，`st_dev=16777229`）、Node v22.23.1、Electron 45.7.0。样书、独立 `userData` 均在同卷仓库外。原子交换与耐久协议沿用既有实现，原稿找回结论沿用第 1 步卷实证。全量套件按原用例复验三个中断时点及缺件。
- `pnpm typecheck`、`pnpm --filter @zhibi/desktop build`、`pnpm test`、`python3 $HOME/.codex/skills/dev_co/scripts/repository_check.py check --root . --scope m1-a` 全部退出 `0`。全量 68 项通过（Book 30、Engine 7、Desktop 31），默认跳过 1 项原生专项。三个受影响的桌面测试文件单独严格编译退出 `0`。完整日志 `.project-workflow/m1-2-trial-fixes/final-checks.log`，SHA-256 `18c526b159d84fce235555a7836743f215802775fda4d98a66ee4f1a252d29fb`。
- 本轮实窗证据根 `R` 为 `.project-workflow/m1-2-desktop-acceptance/2026-12-11T13-46-50-394Z-b601fb5a/`。`R/automated-checks.json` 22/22，通过报告 SHA-256 `603f662e82ad772ce8aa288eef1c9b37a90dba44ade1b0d12d01a8e349904fa6`。关键证据在 `R/{trial-title,clean-move,external-move,external-delete,h2,cold-draft,create-replay}/`。M1.1 四项和正向对照也通过，本轮 `.project-workflow/m1-1-desktop-acceptance/acceptance-report.json` SHA-256 `7b605ac5123411d208d13806d7a53c8812953dd527e4a2109496a061061627d4`。试写构建已经通过同一 Electron 入口启动到「未打开书库」首屏，报告为 `.project-workflow/m1-2-trial-fixes/trial-launch-smoke.json`。
- `R/p95/raw-timing.ndjson` 有 24 组，按 nearest-rank 计算。`flush()` 到匹配的耐久回执 p95 **280.5 ms**，目标 **500 ms**。计时从实际保存按钮进入处理前起算，回执与原文件哈希、耐久记录独立匹配，自动保存调度等待另计。CDP 合成输入首个匹配帧 **33.9 ms**，下一帧 **65.9 ms**。自动保存网络观察为空，索引缓存不存在，正向对照可捕获本地回环。摘要 `R/p95/timing-and-network-summary.json`，SHA-256 `b94ad160b2c789ab1684eb47dfa23daed80167907c09448ce94025b48cb04476`。
- `ZHIBI_RUN_NATIVE_IME=1 pnpm --filter @zhibi/desktop exec vitest run test/m1-2.native-ime.test.ts` 退出 `1`。系统简体拼音的父输入源仍未启用，驱动在发键前退出，零原生事件和零 p95 样本。原生脚本按 Renderer 同一时钟从可信确认键 `keydown` 计到匹配文稿的可见帧，并包含改题、组合、取消、确认、末句号、切章及冷重开；这些原生项目待实际执行。环境与输入法设置未更改。`.project-workflow/m1-2-native-ime/zhibi-m1-2-native-ime-FooneB/report.json`，SHA-256 `d81dbf3d9ba45e46350e819c4d4a9b874115e41d77b87e17808dc6f020b569fb`。

**2026-12-11 21:24（UTC+8）M1.2 返修试写版。**

- 实窗复现表明，空标题在停笔后提交正式稿收到 `INVALID_SAVE_REQUEST`，恢复到有效标题后仍只保本机稿。未编辑原件移走后，重新聚焦触发编辑序号为 0 的保稿请求，同样被拒，无法切章。修复前两条定向命令退出 `1`，日志为 `.project-workflow/m1-2-trial-fixes/{step1-before,clean-move-before}.log`。
- 修复后 `pnpm --filter @zhibi/desktop build` 退出 `0`。定向 `pnpm --filter @zhibi/desktop exec vitest run test/m1-2.desktop.acceptance.test.ts -t 'clean-move|trial-title'` 退出 `0`，两条实窗均通过，报告和原始字节位于 `.project-workflow/m1-2-desktop-acceptance/2026-12-11T13-24-48-301Z-06ea4558/{trial-title,clean-move}/`。同一构建实窗移动／删除带未保存文字的章节时，最后一句在恢复区逐字核对后才可显式离开。
- 单独保留的试写版位于 `$HOME/work_space/zhibi-m12-trial-c6t3o0q4/`（同卷），从仓库根运行 `pnpm --filter @zhibi/desktop exec electron ../zhibi-m12-trial-c6t3o0q4/app --user-data-dir=$HOME/work_space/zhibi-m12-trial-c6t3o0q4/userData`，打开其中 `book/`。样书里的 `manuscript/v_one/原始文件名.md` 来自实窗落盘副本，SHA-256 `a16603ef69563247c98cf88438b03ae584ffdbc250d2bb63d665162444384614`。

**2026-12-11 21:29–21:40（UTC+8）M1.2 返修定向复验。**

- 正文合并：旧构建在 H2 用例中收到 `Saved`，但把外部 `order`、POV、注释和未知字段写回成旧版，逐字节断言失败。修复用作者已核对的正式文件作模板，CM6 撤销和重做只改文字。`merge-after.log` 退出 `0`，定向 H2、写作和混合换行契约 3 项通过；完整 Markdown 和回执见 `.project-workflow/m1-2-desktop-acceptance/2026-12-11T13-33-01-151Z-022bbdc7/h2/`。
- 两轮恢复稿：旧构建冷启仍列出两条过期的 R1 待办。修复按被采用稿的章、编辑会话和检出上下文收起更早待办。实窗整份采用 R2 后重开只剩 R3 和另一会话。由真实端口读回 R1、R2 的原始快照，正式稿逐字及 inode、mtime 不变，也没有再次交换。
- 新章重送：用真实创建的准备记录复现正式文件和结果都尚未发布的入口。旧构建换到同哈希的另一分支后仍创建文件。修复复用书身份和检出校验，两种变化分别返回 `Indeterminate(checkout-changed)`、`Indeterminate(path-changed)`，准备记录仍在，返回原书和原分支后以同一 `saveId` 发布原章 ID。隔离夹具使用真实的 `git switch`。冷启动恢复、新章重送和子目录、linked worktree 检出共 4 项通过，`recovery-replay-after.log` 退出 `0`，证据见 `.project-workflow/m1-2-desktop-acceptance/2026-12-11T13-39-48-188Z-27a8d3ff/{cold-draft,create-replay,checkout-subdirectory,checkout-linked}/`。
- 修复前日志 `merge-before.log`、`cold-draft-before.log`、`recovery-replay-before.log` 各退出 `1`；上述日志均在 `.project-workflow/m1-2-trial-fixes/`。

**2026-12-11 18:18–18:21（UTC+8）M1.2 第 3–5 步：最终自动化通过，原生输入法待验证。**

- 环境：MacBookPro18,3、macOS 15.5（24F74 / Darwin 24.5.0，arm64）、Node v22.23.1、Electron 45.7.0、Vitest 3.2.7。仓库、一次性样书、暂存件和独立 `userData/recovery/` 在目标 APFS `/dev/disk3s1`，卷 UUID 已隐去、`st_dev=16777229`。书在仓库外；真实作者书稿、真实凭据和云服务未参与。
- 最终检查：`pnpm typecheck` → `0`；`pnpm --filter @zhibi/desktop build` → `0`；`pnpm test` → `0`（**65 通过**：Book 30、Engine 7、Desktop 28，另有 1 项原生 IME 专项默认跳过）；`python3 $HOME/.codex/skills/dev_co/scripts/repository_check.py check --root . --scope m1-a` → `0`（「仓库增量检查通过」）。含各条 `EXIT` 记录的完整日志 `.project-workflow/m1-2-delivery/final-checks.log`，SHA-256 `512c191f1ebd9e06fc9abbeff8143e871aacc2fa2677a49e2433ce7711bde092`。
- 下表的 `R` 为 `.project-workflow/m1-2-desktop-acceptance/2026-12-11T10-19-35-200Z-864c9ba1/`。`R/automated-checks.json` 的 19 个场景均为 `passed: true`，SHA-256 `eabee6095ba64beb37dc4f7b430be4555443b004e4f17db3da1d354c011aea83`。`R/build-and-volume.json` 记录本次 Main、Preload、Renderer、utility 和交换 helper 的产物哈希。恢复只传 `saveId`，读取已经挂载的书和应用持久文件；夹具字节由独立观察器核对，`Hx` 只经 stdin 交给独立写者。报告下随附观察到的 Markdown 原始副本；隔离测试样书本体运行后已清理。

| 宪章 §6 项 | 本次结果 | 证据位置 |
|---|---|---|
| 1. 目标卷与中断 | **通过。** 暂存与目录同步后终止，冷启动只报 `Failed(pre-swap-terminated)`，正式路径仍为 `H0`。真实交换后、转存前终止，冷启动逐字找回实际 `Hx` 并报 `Conflict`，正式路径仍为 `H1`。耐久结果已备但回执尚未发出时终止，热重连核对原 `saveId` 并补 `Saved`，没有再次交换。移除唯一换出件的对照报 `Indeterminate`。 | `R/{staged,external-swap,reply,missing}/{before-interrupt,interruption,verified-recovery}.json`，同级 `recovered-<saveId>/` 保留证据副本。 |
| 2. 写完一章 | **实窗自动化通过，原生待验证。** 显式新建空章即落盘，关窗重开仍在；改题《渡江》保原名和 ID，章题与正文连续撤销／重做，切章保留末句号。旧章的 BOM、CRLF、注释、未知字段与末尾换行逐字节复核。合成组字覆盖取消、确认和末字，但未取得系统输入法证据。 | `R/writing/writing.json`、同目录 `*.md` 与 `create/created-empty.png`、`reopened/bom-crlf-after-save.png`；`R/synthetic-ime/`。 |
| 3. 自动保存与离开 | **保存与离开通过，原生输入 p95 待验证。** 停笔 `1005.8 ms`、持续输入 `5005.2 ms` 发起保存；`⌘S`、切章、切书、关窗和退出核对最新正式回执。旧回执不把新编辑标为已保存。冲突时仅保本机稿，旧恢复回执不能放行；最新稿落盘且作者点选才离开。 | `R/scheduling/schedule-timing.json`、`R/leaving/leaving.json`、`R/{older-ack,cold-draft}/`；受控最新稿未落盘的按钮禁用截图在 `R/cold-draft/conflicted-window/latest-draft-not-yet-durable.png`。 |
| 4. 两边都改过 | **通过。** 比较期间实际换入 `H2` 后拒绝按旧比较基线覆盖，保全 `H2` 和合并稿；另存逐字核对且不覆盖现有目标，采用核对过的当前磁盘稿不重写。两份仓库外 Git 样书分别位于仓库子目录、linked worktree，真实 `git switch` 前后提交和章文件哈希相同，保存与重送均识别检出变化。 | `R/h2/second-external-edit.json`、`R/checkout-{subdirectory,linked}/same-hash-checkout.json`。另存复验替换的是对话框选址，实际 IPC 与 Main 写入未替换。 |
| 5. 恢复与失败 | **通过。** 全应用冷启动先显示正式稿；预览、稍后处理、显式留稿离开均未改写正式稿，显式采用后目标文字恰好一次。删除样本缓存后仍能恢复。外部移动／删除原件不悄悄补写；真实 utility 的暂存 I/O 边界分别注入 `ENOSPC`、`EACCES`，核对失败提示和保全版本，未填满或更改目标卷权限。 | `R/cold-draft/draft-recovery.json`、`R/storage-{full,permission}/storage-fault.json`、`R/external-{move,delete}/external-removal.json`。 |
| 6. 桌面回归 | **通过。** 本构建 M1.1 四项实窗和探针正向对照均通过；异常诊断只读，旧桥、旧帧和旧内核执行不可达。自动保存样本中 Renderer CDP、Electron 会话、Main/utility Node Socket/Dgram 探针未观察到云请求；本地回环正向对照收到 3 个请求，未声称全系统抓包。保存期间没有索引缓存。 | `.project-workflow/m1-1-desktop-acceptance/acceptance-report.json`（SHA-256 `f28bb3eddd5ad4b412a3d178d8955742a05435503f6a8a27b733d20a0ea66ed6`）、`R/network-control/positive-loopback-network.json`、`R/p95/timing-and-network-summary.json`。 |

- 真实中断 PID：暂存组 `13735 → 13749`（冷启动）；交换组独立写者 `13797` 写入 `Hx`，原 utility `13792` 的 helper `13799` 返回 `0/swapped` 后才 SIGKILL，恢复 utility `13816` 取回三版；丢回执组 `13829 → 13841`（热重连），缺件组 `13868 → 13900`（冷启动）。核心组三版整文件 SHA-256 见 `R/external-swap/verified-recovery.json`，前缀为 `H0=40d2d033`、`H1=120135a4`、`Hx=adbf6835`。结果仅支持本次 macOS/APFS 的实测进程中断条件，不外推至掉电或其他卷。
- 延迟样本：`R/p95/raw-timing.ndjson` 共 24 组，nearest-rank。合成输入到首个含新文字的可见 rAF **8.3 ms**，下一帧 **15.9 ms**，不是物理扫描输出或原生输入法延迟。实窗 `flush()` 到耐久回执 **229.7 ms**（≤500 ms）；从保存点击进入处理前计时，到匹配 `saveId/editSeq/目标哈希` 的端口回执，独立核对正式文件与耐久记录，1 秒／5 秒调度等待不计入。
- **原生阻塞：** `ZHIBI_RUN_NATIVE_IME=1 pnpm --filter @zhibi/desktop exec vitest run test/m1-2.native-ime.test.ts` 单独执行退出 `1`。系统 `TISSelectInputSource` 返回 `-50`；随后预检确认 Apple 简体拼音模式的父输入源未启用。未更改输入法或权限设置，未向第三方输入法发键，没有原生组合事件或原生 p95 样本。日志和报告为 `.project-workflow/m1-2-native-ime/{second-native-run.log,final-native-preflight.log,zhibi-m1-2-native-ime-yNZouy/report.json}`。默认套件跳过不作通过证据。

**2026-12-11 16:35（UTC+8）M1.2 第 2 步：文件仓与受控 save 端口契约通过。**

- 环境：macOS 15.5（Darwin 24.5.0，arm64），Node v22.23.1；Vitest 3.2.7。测试样书与独立恢复区均位于 `os.tmpdir()` 下的一次性目录；`rename-swap` helper 由测试进程用 `cc` 从 `packages/zhibi-book/native/rename-swap.c` 编译（Darwin `renameatx_np` + `RENAME_SWAP`）。
- 实现：`mountV1Book(bookDir, { recoveryRoot, swapHelperPath })`；恢复区 `<userData>/recovery/books/<bookKey>/sessions/<saveId>/`（`journal.json`、`base.md`、`target.md`、必要时 `swapped-out.md`、`external.md`、`swap-verified.json`、`result.json`）。保存前先在恢复区耐久保全 `H0/H1` 并写 journal，再同目录暂存、最终复核、helper 原子交换、目录 fsync、读取实际换出件并保全，最后写结果。端口新增 `save/createChapter/recover/listRecoveries`；`find/run/cancel` 与旧 v4 帧仍 `UNSUPPORTED_METHOD`。
- 命令与结果：`pnpm typecheck` 退出码 `0`；`pnpm --filter @zhibi/desktop build` 退出码 `0`（产物含 `dist/native/rename-swap`）；`pnpm test` 退出码 `0`，全量 **33/33 通过**（`@zhibi/book` 21，其中新增保存契约 12；`@zhibi/engine` 7；`@zhibi/desktop` 5，四项真实窗口验收与正向对照通过）。完整日志 `.project-workflow/m1-2-save-port/step2-full-checks.log`（SHA-256 `ac50debbdeb41fcd5cd0286d7ea851df0eddab87f86b4ab5ae8e9533f21eaf2e`）。
- 覆盖：新建章 UTF-8/LF 空正文无覆盖落盘、同 saveId 重送仅一章；改题保留文件名；BOM/CRLF/注释/未知字段逐字节保留；整文件基线不符返回 `Conflict(baseline-mismatch)` 并保全外部版；交换窗口外部写入 `Hx` 后返回 `Conflict(swapped-external)` 且 `swapped-out.md` 逐字节等于外部稿，删除回执后仅凭 journal + 等价证据仍取回同一结论；同一 saveId 不重写文件；换目标字节触发 `SAVE_ID_REUSED`；helper 缺失返回 `swap-unavailable` 且正式路径/目录不变；交换前终止返回 `swap-failed`，恢复补报 `pre-swap-terminated` 且不再交换；回执丢失补 `Saved(already-saved)`，证据全缺返回 `Indeterminate`；书在仓库子目录切分支（章字节未变）与 linked worktree 指针/commondir/packed-refs 均按检出上下文拒绝；端口端到端 save/create/recover/listRecoveries 可用。
- 范围与缺口：以上为本机 APFS 卷上的契约级验证，尚未接入 CM6、中文输入法、Main 离开协调、冷启动恢复 UI；M1.2 六项产品验收与 p95 仍待验证。进程杀死场景沿用第 1 步的实证，不在本轮单测中重复。
- 回归说明：M1.1 验收 4 原断言 `save` 为 `UNSUPPORTED_METHOD`，已按 M1.2 契约改为“方法已路由、非法参数返回 `INVALID_SAVE_REQUEST`”，其余未授权方法与旧帧仍逐一拒绝；端口拦截计数由 8 改为 7。

**2026-12-11 15:54（UTC+8）M1.2 第 1 步：目标卷交换与中断恢复实证通过。**

- 环境：macOS 15.5（Darwin 24.5.0，arm64），Node v22.23.1；APFS 数据卷 `/dev/disk3s1`（Volume UUID 已隐去，挂载点 `/System/Volumes/Data`，FileVault 开，可用空间 149 GiB）。一次性样书与独立 `userData` 在仓库外同卷 `$HOME/work_space/zhibi-m1-2-volume-samples/20261211-075459-4c54ca/`。仓库、样书、正式路径、同目录暂存件和 `userData/recovery/` 的 `st_dev` 均为 `16777229`；正式路径与暂存件同目录、不同 inode，恢复区与书同卷。
- 命令：`node .project-workflow/m1-2-volume/run-probe.mjs`，退出码 `0`。主报告 `.project-workflow/m1-2-volume/evidence/20261211-075459-4c54ca/report.json`（SHA-256 `156926ec3765ba11eac38e28bdf51a425ea29c9a9b264e64f63ed851de9464a8`），`overallPassed: true`。逐案的 `timeline.jsonl`、`pre-recovery/`（含 helper 日志与外部写者日志）、`recovery-result.json` 与独立 `observer-report.json` 位于同目录；观察器五案分别 76/66/76/88/71 项检查全部通过。
- A 正常交换后丢 ACK：写者 PID `88556` 完成 `renameatx_np(..., RENAME_SWAP)`（返回 `0`）并同步目录后，在转存与 ACK 前被 SIGKILL，无子进程。恢复 PID `88617` 仅收到 `saveId` 与 `userData`；取回实际换出的 `H0`（`659b04…`），主路径为 `H1`（`963b33…`），以同一 `saveId` 补 `Saved`；正式路径与暂存件 inode/mtime 未再变化，更新候选保留。
- B1 交换前终止：写者 PID `88628` 在交换前被 SIGKILL；主路径仍 `H0`（`0636da…`），暂存件仍 `H1`（`7759e6…`）。恢复 PID `88679` 返回 `Failed`，未补报交换成功。
- B2 交换前终止且外部稿已落主路径：外部写者 PID `88708` 先换入 `Hx`（`928612…`），写者 PID `88687` 在交换前被 SIGKILL；暂存件仍 `H1`。恢复 PID `88728` 返回 `Failed`，主路径保持外部稿，未冒认交换完成。
- C 核心组（外部 `Hx` + 交换成功 + 硬终止）：基线核对时主路径 `H0`（`108ea3…`）、暂存件 `H1`（`fcb57d…`）。外部写者 PID `88751` 落下 `Hx`（`8e731a…`）后，写者 PID `88732` 执行交换并返回 `0`，在 `WAITING_TRANSCODE_ACK` 被 SIGKILL；无子进程、无转存件、无 ACK。恢复 PID `88790` 仅凭 `saveId` 与应用持久现场取回真正换出的 `Hx`（逐字节 `cmp` 与 `observer-report.json` 均与夹具/写者源副本一致），保全 `H0/H1/Hx`，返回 `Conflict` 并给出主路径现版 `H1`；主路径、暂存件与候选在恢复前后 stat 不变。
- D 唯一换出件与等价证据均缺失：交换成功后删除暂存件，恢复 PID `88852` 返回 `Indeterminate`，不写回、不发 ACK，候选保留。
- 所有交换前均持久写入 journal（`saveId`、检出目录、书、章、正式路径、暂存名、`H0/H1` 哈希）与恢复区副本；恢复进程的 argv 只有 `[saveId, userData]`、cwd 为 `userData`，索引缓存已在恢复前删除，观察器核对 `H0/H1/Hx` 与正式路径整文件字节及 SHA-256，并复核 helper 日志只有一次 `SWAP_RET=0`、无 `ACK=`/`TRANSCODED`。
- 范围与缺口：本结论只支持本机 macOS 15.5/APFS 卷与本次 SIGKILL 中断；尚未接入产品文件仓、CM6、桌面离开协调，M1.2 六项验收和 p95 仍待验证。

**2026-12-11 M1.2 设计审计。** Oracle Web 已在最高档 `Power, item 5 of 5` 完成文本审计。本地对照文件仓、旧覆盖式写盘、桌面断连与退出入口，明确了目标卷四组对照和旧回执的适用范围。本轮只核对文档，M1.2 六项产品验收与 p95 仍待验证。

**2026-12-11 14:06（UTC+8）M1.1 切书超时专项返修**

- 根因：旧 utility 在发送开书回执前就关闭 A 并挂载 B。Main 超时后忽略迟到响应、窗口仍显示 A，但 A 的工作区端口已被撤销，后续从 A 读取章节失败。
- 修复前失败证据：`.project-workflow/m1-1-switch-timeout/before-fix-acceptance2.log`（mtime 13:58:18，SHA-256 `0bd2db60c076e1e07f1627bbb922d6941f48f8da0b5be006b30b3aac8cfa4b5c`，退出码 `1`）。真实窗口先报告 `等待 utilityProcess 打开书库超时`；放行迟到的 B 回执后，从 A 原端口读取 `ch_river` 等待 10 秒超时。修复前源码副本与上一轮正式报告保存在同目录。
- 修复：Main 与 utility 改为 `open_book_prepared → commit_open → open_book_committed` 两阶段交接，`abort_open` 丢弃候选；只有 Main 接受准备结果后才撤销当前书。测试侧 [switch-timeout-gate](../apps/desktop/test/support/switch-timeout-gate.cjs) 通过既有 [main-tripwire](../apps/desktop/test/support/main-tripwire.mjs) 包装真实 `UtilityProcess`，仅扣住一次目标书的真实 `open_book_prepared`，不修改产品 IPC。
- 定向复验：`pnpm --filter @zhibi/desktop exec vitest run -t '验收 2'` 退出码 `0`，1 项通过；日志 `.project-workflow/m1-1-switch-timeout/after-fix-acceptance2.log`（mtime 14:04:49，SHA-256 `93ebe11258d5000c14fbdbf5d8461df612924b8cc98b8d4de5fe1a7984068b0b`）。
- 完整检查：`pnpm typecheck`、`pnpm --filter @zhibi/desktop build`、`pnpm test` 均退出码 `0`。全量 **21/21 通过**（`@zhibi/book` 9、`@zhibi/engine` 7、`@zhibi/desktop` 5），完整日志 `.project-workflow/m1-1-switch-timeout/after-fix-full-test.log`（SHA-256 `6dfc275d44717ab001a4ff6066421e43383f4c557976e2cd0d3a66e2020e8d30`）。
- 正式报告与六张截图由该次完整 `pnpm test` 于 14:05–14:06 重建：`.project-workflow/m1-1-desktop-acceptance/acceptance-report.json`（mtime 14:06:13，SHA-256 `2a6a4c5185806e25f2be009fe9b674d0d589759a9c46d3a6f4be598d3230045b`），`probePositiveControl` 与 `acceptance1` 至 `acceptance4` 均为 `passed: true`。
- 验收 2 超时专项：测试侧于 14:05:40.526 截获有效 B 请求，14:05:40.617 扣住真实准备回执；窗口于 14:05:55.529 记录 `workspace_open_failed`，14:05:55.647 才放行迟到回执。放行后会话仍为原 `mount_7049966ccbd8`（`book_fengxue`），点击 `ch_river` 读到完整正文 `江南春雨湿透了船篷。\n`，本次失败切换端口交付 `0`；作者显式重开 B 进入 `book_jianyu`，读到正文 `暮色里城门缓缓合拢。\n`，相对起始新增端口 `1`。
- 仓库检查：`python3 $HOME/.codex/skills/dev_co/scripts/repository_check.py check --root . --scope m1-a` 退出码 `0`，输出「仓库增量检查通过」，比较范围 `m1-a`，Git 起点 `main`、`head: null`。

**2026-12-11 M1.1 返修复验**

- `pnpm --filter @zhibi/book test` 退出码 `0`，9 项通过。修复前同一命令退出码 `1`，分别复现普通文本冒名 `.git` 被接受和缺少 `foreshadows` 仍挂载。
- 构建桌面后，`pnpm --filter @zhibi/desktop exec vitest run -t '验收 2'` 在交接修复前退出码 `1`，B 打开失败后，点读 A 的《家书》超时。修复后定向验收一至三的命令 `pnpm --filter @zhibi/desktop exec vitest run -t '验收 [123]'` 最终退出码 `0`，3 项通过。定向复验将夹具移动与只读写入观察分开，并以移动前的源卷顺序验证移除章 ID。
- 最终 `pnpm typecheck`、`pnpm --filter @zhibi/desktop build`、`pnpm test` 均退出码 `0`。桌面产物位于 `dist/{main,preload,utility,renderer}`。全量测试 **21/21 通过**，`@zhibi/book` 9 项、`@zhibi/engine` 7 项、`@zhibi/desktop` 5 项，包含四项真实窗口验收和探针正向对照。
- `python3 $HOME/.codex/skills/dev_co/scripts/repository_check.py check --root . --scope m1-a` 退出码 `0`，仓库增量检查通过。
- 扫描 `apps/desktop/dist` 的 JS、CJS、HTML、CSS，`better-sqlite3`、`workspace-kernel`、`pi-ai`、`PiAiAdapter`、`openBookWorkspaceKernel`、`jieba`、`sqlite`、`safeStorage` 均为 0 处。`state.db` 在 `utility/engine-entry.js` 出现 10 次，用于检查标记及旁文件是否存在，以及输出只读诊断。

| 宪章验收 | M1.1 当时的观察 | 当前代码中的对应场景 |
|---|---|---|
| 1. 新建准入与重开 | 5 本书新建并重开，书 ID 保持一致。分别逐字节比对 `.git/HEAD`、相对与绝对 `.git` 指针、`.gitignore`、`.DS_Store`。5 个拒绝目标均无新增 `outline.yaml`，拒绝阶段 utility 写调用 0 次。 | [Git 契约](../packages/zhibi-book/test/book.contract.test.ts#L126) · [真实窗口](../apps/desktop/test/m1-1.desktop.acceptance.test.ts#L437) |
| 2. 首屏、切书与重连 | 冷启动挂载、端口交付、utility fork 均为 0。A→B→A 的两本克隆书路径、哈希与写入观察通过。点击已移走的最近书 B 后显示目录不存在，A 保留原会话，点读此前未预览的 `ch_letter` 得到完整正文。有效切换交付 1 个端口。有效 B 的请求被测试侧扣住跨过 15 秒期限后，窗口先报超时；放行迟到准备结果后会话与 `mountId` 不变，从 A 原端口读到 `ch_river` 完整正文，本次失败切换交付 0 个端口；随后显式重开 B 交付 1 个端口并读到其正文。`foreshadows` 缺失、`null`、对象三例均在窗口的 `outline.yaml` 路径报 `corrupt_outline`，端口交付均为 0，原件快照一致。B 有旧库标记时优先报 `legacy_db_v1_conflict`，保全 WAL/SHM，两个诊断路径均撤销原 A 的读取服务。终止真实 utility 后，有效目录交付 1 个新端口，目录消失时回到 `idle`，遇混合标记时显示 `legacy_db_v1_conflict`。后两种重连均交付 0 个端口。 | [失败后继续读](../apps/desktop/test/m1-1.desktop.acceptance.test.ts#L946) · [根清单及旧库诊断](../apps/desktop/test/m1-1.desktop.acceptance.test.ts#L1044) · [重连](../apps/desktop/test/m1-1.desktop.acceptance.test.ts#L1108) |
| 3. 冲突原件预览 | 同章 ID 两份原件仍分别可预览。`codex/e_dup_ent.yaml`、`codex/e_dup_ent_2.yaml` 分别显示设定甲、乙原文。目标卷 DOM 顺序为 `ch_south_100 → ch_healthy → ch_south_200`，源卷移除 `ch_healthy`，原 ID 在 `manuscript/v_south/m-密信南下_改名.md` 继续可读。`manuscript/v_escape_dir` 显示 `OUTSIDE_SYMLINK`，无子文件条目及外部正文。`list` 后替换诊断条目的复核也通过。 | [原件预览](../apps/desktop/test/m1-1.desktop.acceptance.test.ts#L1511) · [父卷边界](../apps/desktop/test/m1-1.desktop.acceptance.test.ts#L1569) · [跨卷排序](../apps/desktop/test/m1-1.desktop.acceptance.test.ts#L1630) |
| 4. 写作窗口权限 | Preload 暴露 5 个允许方法，Main 注册 4 个允许 IPC。6 个旧桥调用均抛 `TypeError`，8 个端口请求返回 `UNSUPPORTED_METHOD`，之后合法读仍成功。外部探针和 `lsof` 观测旧通道注册、`safeStorage` 调用、旧模块加载、旧库打开和旧库/旧模块文件描述符均为 0。显式新建对应 5 次 utility 写调用，记录中的目标为书根与 `outline.yaml`。正向对照捕获 2 个旧 IPC、`encryptString` 与 `decryptStringAsync`、609 次旧模块加载、2 次写入及 3 个旧库或原生模块文件描述符。 | [正向对照](../apps/desktop/test/m1-1.desktop.acceptance.test.ts#L390) · [真实端口](../apps/desktop/test/m1-1.desktop.acceptance.test.ts#L1830) · [外部探针](../apps/desktop/test/m1-1.desktop.acceptance.test.ts#L1937) |

报告为 `.project-workflow/m1-1-desktop-acceptance/acceptance-report.json`。报告的 `probePositiveControl` 与 `acceptance1` 至 `acceptance4` 均为 `passed: true`。同目录保留 `01-cold-start-zero-mount.png`、`02-book-a-chapter-reader.png`、`03-book-a-codex-entity.png`、`04-reconnect-mixed-db-diagnostic.png`、`05-conflict-duplicate-id-preview.png` 和 `06-failed-switch-keeps-book-a.png`。报告和六张截图均产自 2026-12-11 14:04:59–14:06:13（UTC+8）的同一次全量 `pnpm test`，报告修改时间为 14:06:13。

- **历史记录（2026-12-11 01:59，M1.1 返修前）**。该轮全量测试通过，随后独立复审发现验收缺口。以下仅记录当时的观察，报告和截图路径由后续运行复用。
  - `pnpm typecheck` → 通过（`@zhibi/book` / `@zhibi/engine` / `@zhibi/desktop`）。
  - `pnpm --filter @zhibi/desktop build` → 通过（`Built @zhibi/desktop -> dist/{main,preload,utility,renderer}`）。
  - 桌面构建产物关键字扫描（`apps/desktop/dist` 非 `.map` 文件）→ `better-sqlite3`、`workspace-kernel`、`pi-ai`、`PiAiAdapter`、`openBookWorkspaceKernel`、`jieba`、`sqlite`、`safeStorage` 均为 0；`state.db` 仅出现在 `utility/engine-entry.js` 的只读诊断文案（10 处）与 source map 中。
  - 验收 1 时序竞态修复与稳定性复验：前序全量运行中验收 1 曾出现一次 `[data-testid="book-dir-input"]` 超时（空书挂载循环仅等待 `session-status-pill`、未等待 `handlePort`/`client.list()` 完成并自动收起面板，叠加 `ensureLauncherPanelOpen` 单次快照判定导致）。已在 `apps/desktop/test/m1-1.desktop.acceptance.test.ts` 中加固 `ensureLauncherPanelOpen`（同一轮询内复核并展开）并新增 `waitForEmptyBookMounted`（等待状态栏、空书工作区标题一致且面板已自动收起）；修复后连续 3 轮复跑验收 1 全部通过（3/3）。
  - 最终全量 `pnpm test` → **19/19 通过**（`@zhibi/book` 7 passed、`@zhibi/engine` 7 passed、`@zhibi/desktop` 5 passed；未传显式 `NO_PROXY` 前缀，harness 内部为 Electron 子进程设置 `NO_PROXY=127.0.0.1,localhost`）。
  - 真实窗口验收证据产物（`.project-workflow/` 被 `.gitignore` 忽略，均由最后一次通过的 `pnpm test` 于 `2026-12-11 01:59` 生成）：
    - 报告：`.project-workflow/m1-1-desktop-acceptance/acceptance-report.json`
    - 截图：`.project-workflow/m1-1-desktop-acceptance/01-cold-start-zero-mount.png`、`02-book-a-chapter-reader.png`、`03-book-a-codex-entity.png`、`04-reconnect-mixed-db-diagnostic.png`、`05-conflict-duplicate-id-preview.png`
    - 实测摘要：
      - `probePositiveControl`：`passed = true`；捕获 legacy IPC 2 个、`safeStorage` 方法 `decryptStringAsync` / `encryptString`、utility 旧模块加载 609 次、写调用 2 次、`lsof` 旧库与原生模块 fd 3 个。
      - `acceptance1`：`passed = true`；三类允许目录新建并重开，三类拒绝目录零写入；`preservedGitignoreSha256 = 99e2bd42e8c8dc5d53135a5f7b5978b5b58886846bc8d8415fa22765cecff4fa`。
      - `acceptance2`：`passed = true`；`coldStartMountRequests/PortDeliveries/UtilityForks = 0/0/0`；克隆书 A→B→A 原件零写入事件；注册 IPC 仅 4 个允许通道、`safeStorageCalls = 0`；utility 探针 `legacyModulesLoaded/legacyDbFilesOpened/legacyOpenFileDescriptors/utilityWriteCalls = 0/0/0/0`；终止真实 utility 后自动重连进入 `legacy_db_v1_conflict`，覆核全部 8 类 §2.1 诊断码。
      - `acceptance3`：`passed = true`；同 ID 冲突原件逐份预览、按 ID 读取暂停、同卷重 `order` 按唯一 ID 独立可读、改名跨卷保留章 ID、越界链接与 TOCTOU 调包拦截且外部秘密零进入窗口。
      - `acceptance4`：`passed = true`；Preload 仅暴露 `getState`/`listRecent`/`onSessionState`/`openBook`/`pickDirectory` 5 个方法，旧桥方法调用全部抛 `TypeError`；8 类非法/旧 v4 端口帧全部返回 `UNSUPPORTED_METHOD`；`legacyChannelsRegistered = 0`、`safeStorageCalls = 0`；`utilityWriteCalls = 5`，`utilityWriteTargets` 全部位于真实书根内且不含 `.zhibi` / `state.db`。
  - `python3 $HOME/.codex/skills/dev_co/scripts/repository_check.py check --root . --scope m1-a` → 「仓库增量检查通过」。
  - 仍未验证范围：M1.2 至 M1.6 全部产品切片（CM6 中文输入与单章保存恢复、300 万字索引隔离、事实与 POV 出站门禁、云端小样本实连、4,000 字日更验收及 p95 性能指标）。
- 2026-12-10 核对宪章、项目入口和本记录，定稿新建目录准入、旧库诊断、孤儿卷查重及诊断原件预览规则。
- v4 的旧记录涉及 32 表 DDL、FTS5 `rank = 1` 和 Anthropic 缓存断点试验，仅供查阅。v5.0 各切片需要各自的运行证据。

## 下一步

接手先看[新窗口交接](#新窗口交接)。下一步由作者从「带我写第一章」试用，核对手改后第二章开头是否接对、是否愿意保留两章。原生中文输入、商业云与网关分别补验。

新手回访先从[独立试用书架](#本轮目标)开始，不额外提示。观察能否自己发现「带我写第一章」，写下想法、建书、完成首章并说出文件在哪，以及误退后能否找回引导。观察能否手写第一段、指出这次带入哪几句、说清采用会写到哪一章，再关窗重开继续。记录第一次需要解释的位置和愿意保留的文字。纯文本导出、分段差异与命令面板仍待作者反馈。

**目标 18**　[两本实连样书和修复记录](#目标-18-实连试用与交互审计) · [本地正反例](#目标-18-从一句话到两章)。商业云普通创作和栖港 E 在此前构建已用获准的虚构材料实测，工作台修复后未重新实连。自定义 OpenAI-compat 网关尚未授权实连。补测需要明确接收方、档案与模型、虚构材料范围和新的费用上限，凭据只由受信入口管理。按同一口径核对首段与完成时间、非空查据后续轮、停止原因、用量、费用和采纳。未据本轮实连签收完整 M1.5。

**作者留稿**　M1.6 由作者临时另出一题，尝试直写与选择写法后再写。可分两天完成，记录第一处愿留文字的时间、重述与主动返修次数、愿留的句段、第二章具体承接了什么和是否愿继续。保留拒绝两稿的结论。修表摊只用于开发回读。

**原生中文输入**　系统具备已启用的 Apple 简体拼音输入源时，按[独立专项](#在本机复跑)复验改题、组字、取消、确认、跨章、重开和输入延迟。日常使用无需换输入法。

## 候选想法

可按真实创作需要为更多领域增加专门方法。历史、玄幻、武侠、奇幻、社会经济、情感等题材现在就应能通过自然语言创作。多模型并发赛马、整组评委、第三方技能沙箱、固定四级摘要、跨章自动批改和大规模旧书转换仍后移。本轮不建设通用插件平台、独立 Agent 集群、物理仿真或文明模拟引擎。
