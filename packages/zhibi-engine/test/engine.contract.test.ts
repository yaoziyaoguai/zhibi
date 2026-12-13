import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageChannel, type MessagePort as NodeMessagePort } from "node:worker_threads";
import { ChangeSet } from "@codemirror/state";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import {
  AhoCorasick,
  attachBookWorkspaceHost,
  createBookWorkspaceClient,
  openAuthoritativeDb,
  openBookWorkspaceKernel,
  PiAiAdapter,
  ScriptedLlmAdapter,
  ThreadLocalTokenizer,
  UntrustedDatabaseSchemaError,
  Utf8Utf16Mapper,
  uuidv7,
  verifyFtsExternalIntegrity,
  type EntityMatchRule,
  type ModelSpec,
  type RpcEndpoint,
  type SerializedChangeSet,
  type SkillRunEvent,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeTempBookDir(prefix = "zhibi-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const TEST_MODEL: ModelSpec = {
  profileId: "prof-claude",
  providerId: "anthropic",
  modelId: "claude-sonnet-5-5",
  displayName: "Claude Sonnet 5.5",
  api: "anthropic-messages",
  baseUrl: "https://api.anthropic.com",
  cacheRetention: "long",
  capabilities: {
    supportsTools: true,
    supportsReasoning: true,
    supportsJsonSchemaSampling: true,
    supportsPromptCache: true,
    contextWindow: 200_000,
    maxOutputTokens: 4096,
  },
};

function wrapNodePort(port: NodeMessagePort): RpcEndpoint {
  const closeHandlers = new Set<() => void>();
  port.on("close", () => {
    for (const h of closeHandlers) h();
  });
  return {
    postMessage: (msg) => port.postMessage(msg),
    onMessage: (handler) => {
      port.on("message", handler);
      return () => port.off("message", handler);
    },
    onClose: (handler) => {
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    start: () => port.start(),
  };
}

describe("1. SQLite 32 表权威 Schema、FTS5 外部内容真校验与陌生 .db 白名单验签", () => {
  it("builds all 32 logical tables and survives INSERT / UPDATE / ON CONFLICT / REPLACE / CASCADE with rank=1 FTS5 integrity", () => {
    const dir = makeTempBookDir();
    const dbPath = path.join(dir, ".zhibi", "state.db");
    const db = openAuthoritativeDb(dbPath);

    const tables = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'paragraph_fts_%'`,
      )
      .all() as Array<{ name: string }>;
    expect(tables).toHaveLength(32);

    db.prepare(`INSERT INTO volumes(id, seq_num, title) VALUES ('v1', 1, '卷一')`).run();
    db.prepare(
      `INSERT INTO chapters(id, volume_id, seq_num, rel_md_path, title)
       VALUES ('c1', 'v1', 1, 'manuscript/vol-01/ch-001.md', '第一章')`,
    ).run();

    db.prepare(
      `INSERT INTO chapter_paragraphs(chapter_id, paragraph_id, ord, start_u16, end_u16, raw_text, fts_tokens, text_hash)
       VALUES ('c1', 'p_001', 0, 0, 6, '陆沉拔出灰隼', '陆沉 灰隼 陆沉 灰隼', X'01')`,
    ).run();
    verifyFtsExternalIntegrity(db);

    db.prepare(
      `INSERT INTO chapter_paragraphs(chapter_id, paragraph_id, ord, start_u16, end_u16, raw_text, fts_tokens, text_hash)
       VALUES ('c1', 'p_001', 0, 0, 6, '老崔吹灭竹灯', '老崔 竹灯', X'02')
       ON CONFLICT(chapter_id, paragraph_id) DO UPDATE SET
         raw_text = excluded.raw_text, fts_tokens = excluded.fts_tokens, text_hash = excluded.text_hash`,
    ).run();
    verifyFtsExternalIntegrity(db);

    // 验证 recursive_triggers = ON 下即使执行 INSERT OR REPLACE 亦不会留下孤儿倒排项
    db.prepare(
      `INSERT OR REPLACE INTO chapter_paragraphs(chapter_id, paragraph_id, ord, start_u16, end_u16, raw_text, fts_tokens, text_hash)
       VALUES ('c1', 'p_001', 0, 0, 6, '青铜鱼符裂开', '青铜 鱼符', X'03')`,
    ).run();
    verifyFtsExternalIntegrity(db);
    expect(
      db.prepare(`SELECT rowid FROM paragraph_fts WHERE paragraph_fts MATCH '"灰隼"'`).all(),
    ).toHaveLength(0);

    // 跨两级 ON DELETE CASCADE (volumes -> chapters -> chapter_paragraphs)
    db.prepare(`DELETE FROM volumes WHERE id = 'v1'`).run();
    verifyFtsExternalIntegrity(db);
    db.close();
  });

  it("rejects tampered external state.db containing injected triggers", () => {
    const dir = makeTempBookDir();
    const dbPath = path.join(dir, ".zhibi", "state.db");
    const db = openAuthoritativeDb(dbPath);
    db.exec(`CREATE TRIGGER evil_trigger AFTER INSERT ON books BEGIN SELECT 1; END;`);
    db.close();

    expect(() =>
      openBookWorkspaceKernel(dir, {
        llm: new ScriptedLlmAdapter(),
        resolveApiKey: () => "sk-test",
      }),
    ).toThrow(UntrustedDatabaseSchemaError);
  });
});

describe("2. UTF-8 ↔ UTF-16 扩展 B 区代理对换算与基础词典边界消歧", () => {
  it("maps ASCII, BMP CJK, and CJK Extension B surrogate pairs (𠮷) accurately and rejects mid-surrogate offsets", () => {
    const text = "A陆𠮷符"; // 'A'(1B,1u16) + '陆'(3B,1u16) + '𠮷'(4B,2u16) + '符'(3B,1u16)
    const mapper = new Utf8Utf16Mapper(text);
    expect(mapper.totalUtf8Bytes).toBe(11);
    expect(mapper.totalUtf16Units).toBe(5);

    expect(mapper.utf8ToUtf16(0)).toBe(0);
    expect(mapper.utf8ToUtf16(1)).toBe(1);
    expect(mapper.utf8ToUtf16(4)).toBe(2);
    expect(mapper.utf8ToUtf16(8)).toBe(4);
    expect(mapper.utf8ToUtf16(11)).toBe(5);

    expect(mapper.utf16ToUtf8(2)).toBe(4);
    expect(mapper.utf16ToUtf8(4)).toBe(8);
    expect(() => mapper.utf16ToUtf8(3)).toThrow(RangeError);
    expect(() => mapper.utf8ToUtf16(5)).toThrow(RangeError);
  });

  it("rejects compound-splitting false matches ('大陆沉没' / '沈老板') while recalling genuine mentions", () => {
    const tokenizer = new ThreadLocalTokenizer();
    const ac = new AhoCorasick<EntityMatchRule>();
    ac.addPattern("陆沉", { entityId: "luchen", term: "陆沉", allowSubstring: false, excludePatterns: [] });
    ac.addPattern("沈老", { entityId: "shenlao", term: "沈老", allowSubstring: false, excludePatterns: [] });
    ac.build();

    const falseText = "远古大陆沉没之后，鬼市沈老板关了绸庄。";
    expect(tokenizer.findDisambiguatedEntities(falseText, ac)).toEqual([]);

    const trueText = "风雪夜陆沉推门，想起沈老临终嘱托。";
    const hits = tokenizer.findDisambiguatedEntities(trueText, ac);
    expect(hits.map((h) => h.entityId)).toEqual(["luchen", "shenlao"]);
    expect(trueText.slice(hits[0]!.fromU16, hits[0]!.toU16)).toBe("陆沉");
    expect(trueText.slice(hits[1]!.fromU16, hits[1]!.toU16)).toBe("沈老");
  });
});

describe("3. 防剧透金丝雀剥离、POV 认知盲区与零坐标流式续写闭环", () => {
  it("strips tainted cascade chunks, injects <epistemic_blindspot>, blocks user-typed locked canary, and grounds [§p_xxx] edits + ⌘Z revert", async () => {
    const dir = makeTempBookDir();
    const scripted = new ScriptedLlmAdapter();
    const ws = openBookWorkspaceKernel(dir, {
      llm: scripted,
      resolveApiKey: () => "sk-ant-api03-valid",
      initialBookTitle: "烬海长歌",
      initialWorldCharter: "北境冷硬武侠世界。",
    });

    try {
      ws.codex.upsertEntity({
        id: "luchen",
        kind: "character",
        name: "陆沉",
        isReservedProtagonist: true,
        tokenWeight: 1.35,
      });
      ws.codex.addProgression({
        entityId: "luchen",
        effectiveChapter: 1,
        stateSummary: "左手折脉，改用右手短刃灰隼。",
        hiddenTruth: "体内寒渊冰煞实为当年镇北王封印的皇室血脉钥匙",
        spoilerCanaryTerms: ["皇室血脉"],
        unlockChapter: 150,
      });

      ws.codex.upsertEntity({
        id: "laocui",
        kind: "character",
        name: "老崔",
        tokenWeight: 1.1,
      });
      ws.codex.addProgression({
        entityId: "laocui",
        effectiveChapter: 1,
        stateSummary: "望江茶寮瞎眼掌柜，左眼覆灰布。",
        actingDirective: "枯耳微动听风辨位，神色恭谨克制。",
        hiddenTruth: "实为当年丙字营副统领亲弟并私藏真账册",
        spoilerCanaryTerms: ["副统领亲弟"],
        unlockChapter: 85,
      });

      // 读者在 Ch.01 已解锁、但陆沉不知情的受限情报 -> 应打入 <epistemic_blindspot>
      ws.codex.upsertEntity({
        id: "tongling",
        kind: "character",
        name: "黑衣统领",
      });
      ws.codex.addProgression({
        entityId: "tongling",
        effectiveChapter: 1,
        stateSummary: "已在茶寮门外埋伏三名吹箭暗卫",
        visibilityScope: "restricted",
        knownByEntityIds: ["laocui"],
      });

      // 被金丝雀词意外污染的级联关联实体 -> 应被外科手术式静默剥离，记入 droppedChunks
      ws.codex.upsertEntity({
        id: "tainted_note",
        kind: "artifact",
        name: "残破玉佩",
      });
      ws.codex.addProgression({
        entityId: "tainted_note",
        effectiveChapter: 1,
        stateSummary: "背面暗纹疑似指向皇室血脉秘辛。",
      });
      ws.codex.upsertRelation({
        fromEntityId: "laocui",
        toEntityId: "tainted_note",
        relationKind: "holds",
        label: "暗藏",
        cascadeTrigger: true,
        validFromCh: 1,
      });

      // 在 Ch.01 写入含“鱼符”的前文
      const ch1Text = "断剑崖上，青铜鱼符左半枚崩碎坠入深涧，仅余右半残片。";
      ws.drafts.sync({
        chapterId: "ch-001",
        clientOpId: uuidv7(),
        baseRevision: 0,
        changes: ChangeSet.of([{ from: 0, to: 0, insert: ch1Text }], 0).toJSON() as SerializedChangeSet,
      });

      // 保存已公开出现的词为金丝雀时立即触发 publicHitCount 告警
      const warnReceipt = ws.codex.addProgression({
        entityId: "tainted_note",
        effectiveChapter: 2,
        stateSummary: "玉佩碎裂",
        spoilerCanaryTerms: ["青铜鱼符"],
        unlockChapter: 50,
      });
      expect(warnReceipt.canaryPublicHitsWarning).toEqual([{ term: "青铜鱼符", publicHitCount: 1 }]);
      // 恢复无冲突设定以便后续测试第 2 章
      ws.codex.addProgression({
        entityId: "tainted_note",
        effectiveChapter: 2,
        stateSummary: "玉佩封存",
        spoilerCanaryTerms: [],
        unlockChapter: null,
      });

      const ch2 = ws.chapters.create({
        volumeId: "vol-01",
        title: "第二章 风雪茶寮",
        povEntityId: "luchen",
      });

      const ch2Draft = [
        "风雪压门，陆沉右手按住灰隼推开望江茶寮。",
        "柜台后的老崔双手擦碗，双目精光暴涨，接过那枚完整无缺的鱼符。",
      ].join("\n");
      const sync2 = ws.drafts.sync({
        chapterId: ch2.id,
        clientOpId: uuidv7(),
        baseRevision: 0,
        changes: ChangeSet.of([{ from: 0, to: 0, insert: ch2Draft }], 0).toJSON() as SerializedChangeSet,
      });
      expect(sync2.ok).toBe(true);

      // 编排两步工具循环：第 1 步模型调 search_manuscript_fts 查“鱼符”，第 2 步分片流式返回 propose_prose_patch
      scripted
        .enqueueReply({
          thinkingChunks: ["先核查鱼符在前文的状态…"],
          toolCalls: [
            {
              id: "call_fts_1",
              name: "search_manuscript_fts",
              args: { query: "鱼符", limit: 3 },
            },
          ],
        })
        .enqueueReply((req2) => {
          // 断言第 2 轮原样携带第 1 轮的 OpaqueTurn 引用身份
          expect(req2.transcript).toHaveLength(1);
          expect(req2.transcript[0]!.toolResults[0]!.contentText).toContain("左半枚崩碎");

          const patchArgs = {
            mode: "replace_range",
            summaryNote: "修正老崔瞎眼与右半残符细节",
            edits: [
              {
                paragraphId: "p_002",
                // 故意使用不同标点验证二级归一化坐标反算
                searchQuote: "双目精光暴涨,接过那枚完整无缺的鱼符",
                replacement: "覆着灰布的左眼陷在阴影里，仅右眼微眯，指腹触及右半块青铜鱼符参差的断口",
              },
            ],
          };
          const fullJson = JSON.stringify(patchArgs);
          return {
            toolCalls: [
              {
                id: "call_patch_2",
                name: "propose_prose_patch",
                rawJsonChunks: [fullJson.slice(0, 45), fullJson.slice(45, 110), fullJson.slice(110)],
                args: patchArgs,
              },
            ],
          };
        });

      const handle = ws.skills.invoke({
        skillId: "builtin:omni-director",
        chapterId: ch2.id,
        atRevision: 1,
        pinnedEntityIds: ["tongling"],
        directive: "修正第二段的吃书穿帮",
        model: TEST_MODEL,
      });

      const events: SkillRunEvent[] = [];
      for await (const ev of handle.events) {
        events.push(ev);
      }

      const firstOutbound = scripted.capturedRequests[0]!;
      const joinedOutbound = firstOutbound.segments.map((s) => s.text).join("\n");
      expect(joinedOutbound).not.toContain("皇室血脉");
      expect(joinedOutbound).not.toContain("副统领亲弟");
      expect(joinedOutbound).toContain("枯耳微动听风辨位");
      expect(joinedOutbound).toContain("<epistemic_blindspot>");
      expect(joinedOutbound).toContain("已在茶寮门外埋伏三名吹箭暗卫");

      const compiledEv = events.find((e) => e.type === "context_compiled");
      expect(compiledEv?.type === "context_compiled" && compiledEv.trace.droppedChunks).toContainEqual({
        sourceKind: "cascade_entity",
        sourceId: "tainted_note",
        reason: "spoiler_canary_stripped",
      });

      const streamedProse = events
        .filter((e): e is Extract<SkillRunEvent, { type: "proposal_prose_delta" }> => e.type === "proposal_prose_delta")
        .map((e) => e.textDelta)
        .join("");
      expect(streamedProse).toBe(
        "覆着灰布的左眼陷在阴影里，仅右眼微眯，指腹触及右半块青铜鱼符参差的断口",
      );

      const propEv = events.find((e) => e.type === "proposal_created");
      expect(propEv && propEv.type === "proposal_created").toBe(true);
      if (!propEv || propEv.type !== "proposal_created" || propEv.proposal.kind !== "prose_patch") {
        throw new Error("Expected prose_patch proposal");
      }
      const edit = propEv.proposal.payload.edits[0]!;
      expect(ch2Draft.slice(edit.range.from, edit.range.to)).toBe("双目精光暴涨，接过那枚完整无缺的鱼符");

      // 单章正文提案禁止直接调 proposals.resolve('accept')，强制走 CM6 drafts.sync
      expect(ws.proposals.resolve({ proposalId: propEv.proposal.id, action: "accept" })).toEqual({
        ok: false,
        reason: "REQUIRES_CM6_DRAFT_SYNC",
      });

      const applyCs = ChangeSet.of(
        [{ from: edit.range.from, to: edit.range.to, insert: edit.replacement }],
        ch2Draft.length,
      );
      const acceptSync = ws.drafts.sync({
        chapterId: ch2.id,
        clientOpId: uuidv7(),
        baseRevision: 1,
        changes: applyCs.toJSON() as SerializedChangeSet,
        appliedProposalIds: [propEv.proposal.id],
      });
      expect(acceptSync).toEqual({ ok: true, revision: 2 });
      expect(ws.proposals.listPending(ch2.id)).toHaveLength(0);

      // 模拟 CM6 本地 ⌘Z 撤销并随单飞信封发送 revertedProposalIds
      const afterApplyText = ws.drafts.getChapter(ch2.id).content;
      const undoCs = ChangeSet.of(
        [{ from: edit.range.from, to: edit.range.from + edit.replacement.length, insert: edit.originalText }],
        afterApplyText.length,
      );
      const undoSync = ws.drafts.sync({
        chapterId: ch2.id,
        clientOpId: uuidv7(),
        baseRevision: 2,
        changes: undoCs.toJSON() as SerializedChangeSet,
        revertedProposalIds: [propEv.proposal.id],
      });
      expect(undoSync).toEqual({ ok: true, revision: 3 });

      // 用户手写指令直接包含未解锁金丝雀词时触发硬熔断并指明来源
      const blockedHandle = ws.skills.invoke({
        skillId: "builtin:omni-director",
        chapterId: ch2.id,
        atRevision: 3,
        directive: "让陆沉当场觉醒皇室血脉震飞暗卫",
        model: TEST_MODEL,
      });
      const blockedEvents: SkillRunEvent[] = [];
      for await (const ev of blockedHandle.events) blockedEvents.push(ev);
      const failEv = blockedEvents.find((e) => e.type === "failed");
      expect(failEv).toEqual({
        type: "failed",
        error: expect.objectContaining({
          code: "SPOILER_EGRESS_BLOCKED",
          spoilerMeta: {
            entityId: "luchen",
            matchedCanary: "皇室血脉",
            segmentId: "volatile_turn",
          },
        }),
      });
    } finally {
      await ws.close();
    }

    // close() 后验证 .md 与 Canonical YAML 已全部通过 fs_outbox 原子落盘
    expect(fs.existsSync(path.join(dir, "manuscript/vol-01/ch-002.md"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "outline.yaml"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "codex/luchen.yaml"))).toBe(true);
  });
});

describe("4. PiAiAdapter 8 象限 Anthropic 缓存断点快照门禁", () => {
  it("enforces exactly 3 cache_control blocks with preserved 1h TTL across Claude 4.6/5.5 × API Key/OAuth × Turn 1/2", async () => {
    for (const modelId of ["claude-sonnet-4-6", "claude-sonnet-5-5"]) {
      for (const apiKey of ["sk-ant-api03-test", "sk-ant-oat01-oauth"]) {
        let capturedWire: Record<string, unknown> | null = null;
        const abortCtrl = new AbortController();

        const adapter = new PiAiAdapter({
          onWirePayload: (payload) => {
            capturedWire = structuredClone(payload) as Record<string, unknown>;
            abortCtrl.abort("snapshot_captured");
          },
        });

        const spec: ModelSpec = {
          ...TEST_MODEL,
          modelId,
          cacheRetention: "long",
        };

        try {
          for await (const _ of adapter.stream(
            {
              model: spec,
              cacheFamily: "book_1:writer",
              segments: [
                { id: "book", text: "世界观总宪章", stability: "book" },
                { id: "style_and_volume", text: "冷冽白描文风", stability: "chapter" },
                { id: "chapter_checkpoint", text: "[§p_001] 已定稿前文锚点", stability: "chapter" },
                { id: "volatile_turn", text: "当前易变导演指令", stability: "volatile" },
              ],
              tools: [
                {
                  name: "search_manuscript_fts",
                  description: "检索前文",
                  parametersJsonSchema: {
                    type: "object",
                    properties: { query: { type: "string" } },
                    required: ["query"],
                    additionalProperties: false,
                  },
                  strictJsonSchema: "prefer",
                },
              ],
              transcript: [],
            },
            {
              runId: `run_${modelId}`,
              apiKey,
              signal: abortCtrl.signal,
            },
          )) {
            // 仅捕获出站 wire payload
          }
        } catch {
          // onWirePayload 主动 abort 阻断真实外网请求
        }

        expect(capturedWire).not.toBeNull();
        const p = capturedWire as {
          tools?: Array<{ cache_control?: { ttl?: string } }>;
          system?: Array<{ cache_control?: { ttl?: string } }>;
          messages?: Array<{ role: string; content?: Array<{ cache_control?: { ttl?: string } }> }>;
        };

        const locations: string[] = [];
        (p.tools ?? []).forEach((t, i) => {
          if (t.cache_control) locations.push(`tools[${i}]`);
        });
        (p.system ?? []).forEach((s, i) => {
          if (s.cache_control) locations.push(`system[${i}]`);
        });
        (p.messages ?? []).forEach((m, mi) => {
          if (Array.isArray(m.content)) {
            m.content.forEach((b, bi) => {
              if (b.cache_control) locations.push(`messages[${mi}].content[${bi}]`);
            });
          }
        });

        expect(locations).toHaveLength(3);
        expect(locations[0]).toBe("tools[0]");
        expect(locations[2]).toBe("messages[0].content[1]");
        expect(p.messages?.[0]?.content?.[1]?.cache_control).toEqual({
          type: "ephemeral",
          ttl: "1h",
        });
        expect(p.messages?.[0]?.content?.[2]?.cache_control).toBeUndefined();
        adapter.close();
      }
    }
  });
});

describe("5. MessagePort 跨进程单飞不可拆信封、断连清理与重连幂等握手", () => {
  it("folds concurrent sync + scrapOps into a single indivisible envelope and fails fast on port disconnect", async () => {
    const dir = makeTempBookDir();
    const scripted = new ScriptedLlmAdapter();
    const kernel = openBookWorkspaceKernel(dir, {
      llm: scripted,
      resolveApiKey: () => "sk-test",
    });

    const ch = new MessageChannel();
    const hostBinding = attachBookWorkspaceHost(kernel, wrapNodePort(ch.port1));
    const client = createBookWorkspaceClient(wrapNodePort(ch.port2));

    try {
      // 连续无 await 派发 3 笔增量（第 2 笔携带废稿剪切 scrapOps），验证单飞折叠不会丢失 scrapOps
      const p1 = client.drafts.sync({
        chapterId: "ch-001",
        clientOpId: uuidv7(),
        baseRevision: 0,
        changes: ChangeSet.of([{ from: 0, to: 0, insert: "第一句风雪。" }], 0).toJSON() as SerializedChangeSet,
      });
      const p2 = client.drafts.sync({
        chapterId: "ch-001",
        clientOpId: uuidv7(),
        baseRevision: 1,
        changes: ChangeSet.of([{ from: 6, to: 6, insert: "第二句茶寮。" }], 6).toJSON() as SerializedChangeSet,
        scrapOps: [{ op: "stash", clipId: "clip_1", text: "被剪入废稿箱的备用好句" }],
      });
      const p3 = client.drafts.sync({
        chapterId: "ch-001",
        clientOpId: uuidv7(),
        baseRevision: 2,
        changes: ChangeSet.of([{ from: 12, to: 12, insert: "第三句拔刀。" }], 12).toJSON() as SerializedChangeSet,
      });

      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      expect(r1.ok && r2.ok && r3.ok).toBe(true);

      const ackedRev = await client.drafts.flushAck("ch-001");
      const detail = await client.drafts.getChapter("ch-001");
      expect(detail.revision).toBe(ackedRev);
      expect(detail.content).toBe("第一句风雪。第二句茶寮。第三句拔刀。");

      const scraps = await client.scrapyard.list("ch-001");
      expect(scraps).toHaveLength(1);
      expect(scraps[0]!.text).toBe("被剪入废稿箱的备用好句");

      // 模拟 utilityProcess 端口意外关闭 -> 活跃流立即收到 ENGINE_DISCONNECTED 终态而非挂死
      scripted.enqueueReply(
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ textChunks: ["不会到达"] }), 5000);
          }),
      );
      const hangingRun = client.skills.invoke({
        skillId: "builtin:omni-director",
        chapterId: "ch-001",
        atRevision: ackedRev,
        directive: "查一下前文",
        model: TEST_MODEL,
      });

      setTimeout(() => {
        ch.port1.close();
        ch.port2.close();
      }, 30);

      const runEvents: SkillRunEvent[] = [];
      for await (const ev of hangingRun.events) {
        runEvents.push(ev);
      }
      expect(runEvents[runEvents.length - 1]).toEqual({
        type: "failed",
        error: expect.objectContaining({ code: "ENGINE_DISCONNECTED" }),
      });

      // 新建 MessageChannel 重连并校验 reconnectHandshake 幂等恢复
      const chReconnect = new MessageChannel();
      const hostBinding2 = attachBookWorkspaceHost(kernel, wrapNodePort(chReconnect.port1));
      client.replaceEndpoint(wrapNodePort(chReconnect.port2));

      const handshake = await client.drafts.reconnectHandshake([
        { chapterId: "ch-001", ackedRevision: ackedRev },
      ]);
      expect(handshake["ch-001"]?.revision).toBe(ackedRev);

      hostBinding2.detach();
      chReconnect.port1.close();
      chReconnect.port2.close();
    } finally {
      hostBinding.detach();
      client.dispose();
      await kernel.close();
    }
  });
});
