import { describe, expect, test } from "vitest";
import {
  ApiErrorSchema,
  ConditionSchema,
  CreateGameBodySchema,
  EvidenceTagSchema,
  GameSummarySchema,
  IdSchema,
  type LlmCallMeta,
  LlmError,
  PlayerTurnBodySchema,
  ResolutionReportSchema,
  StartDialogueBodySchema,
  stanceOf,
  TemplateSchema,
} from "./index.ts";

const validTemplate = {
  id: "t1",
  title: "T",
  description: "d",
  propositions: [{ id: "p1", description: "P one" }],
  characters: [
    { id: "me", name: "Me", persona: "", isPlayer: true },
    {
      id: "npc",
      name: "Npc",
      persona: "grumpy",
      isPlayer: false,
      openingLine: "Hi",
      evidenceWeights: { asserted: 10, demonstrated: 90 },
    },
  ],
  facts: [{ propositionId: "p1", value: true }],
  visibility: [{ characterId: "npc", propositionId: "p1" }],
  initialBeliefs: [{ characterId: "npc", propositionId: "p1", score: -100 }],
  beliefRules: [
    { characterId: "npc", propositionId: "p1", kind: "asserted_true", speakerId: "me", delta: 5 },
  ],
  factRules: [
    {
      id: "r1",
      priority: 1,
      when: [{ type: "belief", characterId: "npc", propositionId: "p1", stance: "true" }],
      set: { propositionId: "p1", value: false },
    },
  ],
  objectives: [
    {
      id: "o1",
      outcome: "win",
      priority: 1,
      description: "win",
      when: [{ type: "fact", propositionId: "p1", value: null }],
    },
  ],
};

describe("stanceOf", () => {
  test.each([
    [49, "unknown"],
    [50, "true"],
    [100, "true"],
    [-49, "unknown"],
    [-50, "false"],
    [-100, "false"],
    [0, "unknown"],
  ] as const)("score %i -> %s", (score, stance) => {
    expect(stanceOf(score)).toBe(stance);
  });
});

describe("IdSchema", () => {
  test("accepts snake_case", () =>
    expect(IdSchema.safeParse("bilbo_has_ring2").success).toBe(true));
  test.each(["", "Bilbo", "1abc", "a-b", "a b", "_a"])("rejects %j", (v) =>
    expect(IdSchema.safeParse(v).success).toBe(false),
  );
});

describe("ConditionSchema", () => {
  test("accepts fact with true/false/null", () => {
    for (const value of [true, false, null])
      expect(ConditionSchema.safeParse({ type: "fact", propositionId: "p", value }).success).toBe(
        true,
      );
  });
  test("accepts belief with each stance", () => {
    for (const stance of ["true", "false", "unknown"])
      expect(
        ConditionSchema.safeParse({ type: "belief", characterId: "c", propositionId: "p", stance })
          .success,
      ).toBe(true);
  });
  test("rejects bad stance, missing value and unknown type", () => {
    expect(
      ConditionSchema.safeParse({
        type: "belief",
        characterId: "c",
        propositionId: "p",
        stance: "maybe",
      }).success,
    ).toBe(false);
    expect(ConditionSchema.safeParse({ type: "fact", propositionId: "p" }).success).toBe(false);
    expect(ConditionSchema.safeParse({ type: "other" }).success).toBe(false);
  });
});

describe("EvidenceTagSchema", () => {
  test("accepts each kind", () => {
    for (const kind of [
      "asserted_true",
      "asserted_false",
      "demonstrated_true",
      "demonstrated_false",
    ])
      expect(
        EvidenceTagSchema.safeParse({ propositionId: "p", kind, speakerId: "s" }).success,
      ).toBe(true);
  });
  test("rejects unknown kind and non-snake_case id", () => {
    expect(
      EvidenceTagSchema.safeParse({ propositionId: "p", kind: "implied", speakerId: "s" }).success,
    ).toBe(false);
    expect(
      EvidenceTagSchema.safeParse({ propositionId: "P!", kind: "asserted_true", speakerId: "s" })
        .success,
    ).toBe(false);
  });
});

describe("TemplateSchema", () => {
  test("accepts a valid template", () => {
    expect(TemplateSchema.safeParse(validTemplate).success).toBe(true);
  });
  test("accepts optional fields omitted", () => {
    const t = structuredClone(validTemplate);
    t.characters = [{ id: "me", name: "Me", persona: "", isPlayer: true }];
    t.beliefRules = [];
    expect(TemplateSchema.safeParse(t).success).toBe(true);
  });
  test("rejects score out of range with a path", () => {
    const t = structuredClone(validTemplate);
    t.initialBeliefs[0].score = 101;
    const r = TemplateSchema.safeParse(t);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].path).toEqual(["initialBeliefs", 0, "score"]);
  });
  test("rejects non-integer priority, bad id, missing section", () => {
    const t1 = structuredClone(validTemplate);
    t1.factRules[0].priority = 1.5;
    expect(TemplateSchema.safeParse(t1).success).toBe(false);
    const t2 = structuredClone(validTemplate);
    t2.propositions[0].id = "Bad Id";
    expect(TemplateSchema.safeParse(t2).success).toBe(false);
    const { objectives: _o, ...t3 } = validTemplate;
    expect(TemplateSchema.safeParse(t3).success).toBe(false);
  });
  test("rejects bad objective outcome", () => {
    const t = structuredClone(validTemplate);
    (t.objectives[0] as { outcome: string }).outcome = "draw";
    expect(TemplateSchema.safeParse(t).success).toBe(false);
  });
});

describe("API schemas", () => {
  test("PlayerTurnBody trims and bounds 1..1000", () => {
    expect(PlayerTurnBodySchema.parse({ text: "  hi  " }).text).toBe("hi");
    expect(PlayerTurnBodySchema.safeParse({ text: "   " }).success).toBe(false);
    expect(PlayerTurnBodySchema.safeParse({ text: "a".repeat(1000) }).success).toBe(true);
    expect(PlayerTurnBodySchema.safeParse({ text: "a".repeat(1001) }).success).toBe(false);
  });
  test("request bodies", () => {
    expect(CreateGameBodySchema.safeParse({ templateId: "riddles" }).success).toBe(true);
    expect(CreateGameBodySchema.safeParse({}).success).toBe(false);
    expect(StartDialogueBodySchema.safeParse({ characterId: "gollum" }).success).toBe(true);
    expect(StartDialogueBodySchema.safeParse({ characterId: 3 }).success).toBe(false);
  });
  test("ApiError accepts known codes only", () => {
    expect(ApiErrorSchema.safeParse({ error: { code: "busy", message: "m" } }).success).toBe(true);
    expect(ApiErrorSchema.safeParse({ error: { code: "nope", message: "m" } }).success).toBe(false);
  });
  test("GameSummary status includes incompatible", () => {
    const base = {
      id: "x",
      templateTitle: "t",
      createdAt: "2026-01-01T00:00:00Z",
      dialogueCount: 0,
    };
    expect(GameSummarySchema.safeParse({ ...base, status: "incompatible" }).success).toBe(true);
    expect(GameSummarySchema.safeParse({ ...base, status: "paused" }).success).toBe(false);
  });
  test("ResolutionReport accepts null outcome and rejects bad disposition", () => {
    const ok = {
      evidence: [
        { propositionId: "p", kind: "asserted_true", speakerId: "s", disposition: "applied" },
      ],
      beliefChanges: [{ characterId: "c", propositionId: "p", before: 0, after: 20 }],
      factChanges: [{ propositionId: "p", before: null, after: true, ruleId: "r" }],
      gameStatus: "active",
      outcome: null,
    };
    expect(ResolutionReportSchema.safeParse(ok).success).toBe(true);
    ok.evidence[0].disposition = "ignored";
    expect(ResolutionReportSchema.safeParse(ok).success).toBe(false);
  });
});

describe("LlmError", () => {
  test("carries meta and is an Error", () => {
    const meta: LlmCallMeta = {
      kind: "turn",
      model: "m",
      ok: false,
      error: "boom",
      costUsd: null,
      durationMs: 5,
    };
    const e = new LlmError("boom", meta);
    expect(e).toBeInstanceOf(Error);
    expect(e.meta).toBe(meta);
    expect(e.name).toBe("LlmError");
  });
});
