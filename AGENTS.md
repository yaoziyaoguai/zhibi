# 执笔协作入口

## 当前权威入口

- 以本次用户要求界定范围。续做先看[本轮目标](docs/CURRENT.md#本轮目标)、[当前决定](docs/CURRENT.md#当前决定)和[验收标准](docs/CURRENT.md#验收标准)。按其中的链接定位证据与本机执行包。历史目标不自动成为本轮任务。
- 产品契约以[工程宪章](docs/architecture/HARNESS_ARCHITECTURE.md)为准，目录归属见[仓库规则](devco-repository.json)。实施和审查时按影响范围核对以下细则。

## 硬性工程约束

- **运行时**　Node.js `>= 22.19.0`、Electron `>= 38`、纯 ESM（`"type": "module"`）、TypeScript strict。精确锁定 `@earendil-works/pi-ai@1.8.0`。
- [创作体验](docs/engineering-rules.md#创作体验与专业能力)适用全题材。讨论、起草、返修和审稿共用取材、版本和采纳链。未启用的专业能力不强加给作者。
- [书库与文件身份](docs/engineering-rules.md#书库与文件身份)以作者文件为真源。旧库、损坏或归属不明时只读诊断。新建不得覆盖已有内容，重复章 ID 暂停读写，正文保存只接受章 ID。测试使用隔离样书与独立 userData。
- [进程与作者落稿](docs/engineering-rules.md#进程与作者落稿)须区分候选与正式稿。作者握有唯一落稿权。讨论和预览不写正文，作者经 CM6 采纳。以原始整文件哈希校验，只有匹配当前编辑序号的耐久回执才能显示已保存。冲突保留基版、本地稿与磁盘稿，恢复稿留在书外。
- [出站与凭据](docs/engineering-rules.md#出站与凭据)逐轮核对视角、工具和缓存。私有及未揭示事实不得出站。凭据只经受信入口与安全存储，禁止明文落入 Renderer、环境或书目录。保存和索引不触发云端请求。
- **代码纪律**　在 IPC、文件、模型输出、SQLite 行等外部边界校验与收敛类型，内部信任静态契约，禁止静默兜底。

## 常用命令

按改动选择验证，依赖已就绪时无需重装。安装与启动均不代表通过验收。

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm --filter @zhibi/desktop build
pnpm --filter @zhibi/desktop start
```

阶段交付按 [CURRENT 验收标准](docs/CURRENT.md#验收标准)与[联合验收细则](docs/engineering-rules.md#联合验收)核对。同一最终构建复验六项、四入口与 A–E。原生输入、长书前台、受控实窗、授权实连和作者留稿判断各自留证，不能相互替代。
