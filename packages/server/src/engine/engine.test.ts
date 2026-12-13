import type { EngineState, EvidenceTag } from "@dialectic/shared";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { fixtureTemplate } from "../__fixtures__/fixture-template.ts";
import { templateToEngineState } from "../templates/compile.ts";
import { evaluateConditions } from "./conditions.ts";
import { replay } from "./replay.ts";
import { resolve } from "./resolve.ts";

const ALL = ["hero", "guard", "cook"];
const tag = (
  propositionId: string,
  kind: EvidenceTag["kind"],
  speakerId = "hero",
): EvidenceTag => ({
  propositionId,
  kind,
  speakerId,
});
const base = (): EngineState => templateToEngineState(fixtureTemplate());
const run = (tags: EvidenceTag[], state = base(), characterId = "guard") =>
  resolve({ state, characterId, participantIds: ALL, tags });
const score = (r: ReturnType<typeof run>, c: string, p: string) => r.state.beliefs[c]?.[p];

describe("evaluateConditions", () => {
  test("empty is true; fact null means unset; absent belief is 0 (unknown)", () => {
    const s = base();
    expect(evaluateConditions(s, [])).toBe(true);
    expect(
      evaluateConditions(s, [{ type: "fact", propositionId: "guard_lets_pass", value: null }]),
    ).toBe(true);
    expect(
      evaluateConditions(s, [{ type: "fact", propositionId: "door_is_open", value: null }]),
    ).toBe(false);
    expect(
      evaluateConditions(s, [{ type: "fact", propositionId: "door_is_open", value: false }]),
    ).toBe(true);
    expect(
      evaluateConditions(s, [
        { type: "belief", characterId: "cook", propositionId: "door_is_open", stance: "unknown" },
      ]),
    ).toBe(true);
  });

  test("conjunctive: all must hold", () => {
    const s = base();
    expect(
      evaluateConditions(s, [
        { type: "fact", propositionId: "door_is_open", value: false },
        { type: "fact", propositionId: "player_has_key", value: false },
      ]),
    ).toBe(false);
  });

  test.each([
    [49, "unknown"],
    [50, "true"],
    [100, "true"],
    [-49, "unknown"],
    [-50, "false"],
    [0, "unknown"],
  ] as const)("stance threshold at score %i is %s", (n, stance) => {
    const s = base();
    s.beliefs.guard = { player_is_honest: n };
    const holds = (st: "true" | "false" | "unknown") =>
      evaluateConditions(s, [
        { type: "belief", characterId: "guard", propositionId: "player_is_honest", stance: st },
      ]);
    expect(holds(stance)).toBe(true);
    for (const other of ["true", "false", "unknown"] as const)
      if (other !== stance) expect(holds(other)).toBe(false);
  });
});

describe("tag validation (step 1)", () => {
  test("invalid: unknown proposition, unknown speaker, speaker outside the dialogue", () => {
    const s = base();
    s.characters.push({
      id: "ghost",
      name: "G",
      isPlayer: false,
      evidenceWeights: { asserted: 1, demonstrated: 1 },
    });
    const r = resolve({
      state: s,
      characterId: "guard",
      participantIds: ["hero", "guard"],
      tags: [
        tag("nope", "asserted_true"),
        tag("player_has_key", "asserted_true", "nobody"),
        tag("player_has_key", "asserted_true", "ghost"),
        tag("player_has_key", "asserted_true", "hero"),
      ],
    });
    expect(r.report.evidence.map((e) => e.disposition)).toEqual([
      "invalid",
      "invalid",
      "invalid",
      "applied",
    ]);
    expect(score(r, "guard", "player_has_key")).toBe(20);
  });

  test("rejected_by_fact: a falsehood cannot be demonstrated, but can be asserted", () => {
    const r = run([
      tag("door_is_open", "demonstrated_true"),
      tag("player_has_key", "demonstrated_false"),
      tag("player_has_key", "demonstrated_true"),
      tag("door_is_open", "asserted_true"),
      tag("door_is_open", "demonstrated_false"),
      tag("player_is_honest", "demonstrated_true"),
    ]);
    expect(r.report.evidence.map((e) => e.disposition)).toEqual([
      "rejected_by_fact",
      "rejected_by_fact",
      "applied",
      "applied",
      "applied",
      "applied",
    ]);
    expect(score(r, "guard", "player_has_key")).toBe(100);
  });

  test("duplicate: identical tags beyond the first; different speaker/kind is not a duplicate", () => {
    const r = run([
      tag("player_has_key", "asserted_true"),
      tag("player_has_key", "asserted_true"),
      tag("player_has_key", "asserted_true", "cook"),
      tag("player_has_key", "asserted_false"),
      tag("player_has_key", "asserted_true"),
    ]);
    expect(r.report.evidence.map((e) => e.disposition)).toEqual([
      "applied",
      "duplicate",
      "applied",
      "applied",
      "duplicate",
    ]);
    expect(score(r, "guard", "player_has_key")).toBe(20); // +20 +20 -20
  });

  test("self: the NPC's own tags are reported but not applied", () => {
    const r = run([
      tag("player_has_key", "asserted_true", "guard"),
      tag("player_has_key", "demonstrated_true", "guard"),
      tag("player_has_key", "asserted_true", "guard"),
      tag("player_has_key", "asserted_true"),
    ]);
    expect(r.report.evidence.map((e) => e.disposition)).toEqual([
      "self",
      "self",
      "self",
      "applied",
    ]);
    expect(score(r, "guard", "player_has_key")).toBe(20); // only the hero's tag
    expect(r.report.beliefChanges.filter((c) => c.propositionId === "player_has_key")).toHaveLength(
      1,
    );
    const only = run([tag("player_has_key", "demonstrated_true", "guard")]);
    expect(only.report.evidence[0]?.disposition).toBe("self");
    expect(only.report.beliefChanges.some((c) => c.propositionId === "player_has_key")).toBe(false);
    expect(score(only, "guard", "player_has_key")).toBe(base().beliefs.guard?.player_has_key);
  });

  test("self precedence: invalid > self > duplicate > rejected_by_fact", () => {
    const r = run([
      tag("nope", "asserted_true", "guard"), // unknown proposition beats self
      tag("door_is_open", "demonstrated_true", "guard"), // self beats rejected_by_fact
      tag("door_is_open", "demonstrated_true", "guard"), // repeat of a self tag is self, not duplicate
      tag("door_is_open", "demonstrated_true"), // different speaker: rejected_by_fact
    ]);
    expect(r.report.evidence.map((e) => e.disposition)).toEqual([
      "invalid",
      "self",
      "self",
      "rejected_by_fact",
    ]);
    const notParticipant = resolve({
      state: base(),
      characterId: "guard",
      participantIds: ["hero"],
      tags: [tag("player_has_key", "asserted_true", "guard")],
    });
    expect(notParticipant.report.evidence[0]?.disposition).toBe("invalid");
  });

  test("evidence report preserves tag order and content", () => {
    const tags = [tag("player_has_key", "asserted_true"), tag("nope", "asserted_false", "cook")];
    expect(run(tags).report.evidence.map(({ disposition: _d, ...t }) => t)).toEqual(tags);
  });
});

describe("beliefs (step 2)", () => {
  test("weights are signed by kind; per-character weights are used", () => {
    const g = run([
      tag("player_has_key", "asserted_true"),
      tag("player_is_honest", "demonstrated_false"),
      tag("guard_raises_alarm", "asserted_false"),
    ]);
    expect(score(g, "guard", "player_has_key")).toBe(20);
    expect(score(g, "guard", "player_is_honest")).toBe(-100);
    expect(score(g, "guard", "guard_raises_alarm")).toBe(-20);
    const c = run(
      [tag("player_has_key", "asserted_true"), tag("player_is_honest", "demonstrated_false")],
      base(),
      "cook",
    );
    expect(score(c, "cook", "player_has_key")).toBe(30);
    expect(score(c, "cook", "player_is_honest")).toBe(-60);
  });

  test("belief rule overrides the weight, speaker-specific beats any-speaker, delta used as-is", () => {
    expect(
      score(run([tag("player_is_honest", "asserted_true", "hero")]), "guard", "player_is_honest"),
    ).toBe(60);
    expect(
      score(run([tag("player_is_honest", "asserted_true", "cook")]), "guard", "player_is_honest"),
    ).toBe(10);
    // a rule for another kind does not apply: weight used
    expect(
      score(run([tag("player_is_honest", "asserted_false", "hero")]), "guard", "player_is_honest"),
    ).toBe(-20);
    // a rule for guard does not apply to cook
    expect(
      score(
        run([tag("player_is_honest", "asserted_true")], base(), "cook"),
        "cook",
        "player_is_honest",
      ),
    ).toBe(30);
  });

  test("equally specific rules: first in template order wins", () => {
    const s = base();
    s.beliefRules.unshift({
      characterId: "guard",
      propositionId: "player_is_honest",
      kind: "asserted_true",
      delta: 5,
    });
    expect(
      score(run([tag("player_is_honest", "asserted_true")], s), "guard", "player_is_honest"),
    ).toBe(5);
  });

  test("scores clamp to [-100, 100] after each step", () => {
    const r = run([
      tag("player_is_honest", "demonstrated_true"), // +100
      tag("player_is_honest", "asserted_true"), // +60 rule -> clamp 100
      tag("player_is_honest", "asserted_false"), // -20 -> 80 (140 - 20 unclamped would be 100 after clamp)
    ]);
    expect(score(r, "guard", "player_is_honest")).toBe(80);
    const low = run([
      tag("guard_is_asleep", "demonstrated_false"),
      tag("guard_is_asleep", "asserted_true"),
    ]);
    expect(score(low, "guard", "guard_is_asleep")).toBe(-80); // starts -100; -100 clamp, +20
  });

  test("beliefs change only for the dialogue character", () => {
    const r = run([tag("player_has_key", "demonstrated_true")]);
    expect(r.state.beliefs.cook).toBeUndefined();
    expect(r.state.beliefs.hero).toBeUndefined();
    expect(r.report.beliefChanges.every((c) => c.characterId === "guard")).toBe(true);
  });
});

describe("visible-fact clamps (steps 3 and 5)", () => {
  test("a visible set fact overrides tag-driven scores (before rules)", () => {
    const r = run([
      tag("door_is_open", "asserted_true"),
      tag("door_is_open", "asserted_true", "cook"),
    ]);
    expect(score(r, "guard", "door_is_open")).toBe(-100);
    expect(r.report.beliefChanges).toEqual([
      { characterId: "guard", propositionId: "door_is_open", before: 0, after: -100 },
    ]);
  });

  test("newly set facts clamp too (after rules), and chained rules reach a fixpoint", () => {
    const r = run([tag("player_is_honest", "asserted_true")]);
    expect(r.report.factChanges).toEqual([
      { propositionId: "guard_lets_pass", before: null, after: true, ruleId: "pass_rule" },
      { propositionId: "door_is_open", before: false, after: true, ruleId: "open_rule" },
    ]);
    expect(score(r, "guard", "door_is_open")).toBe(100);
    expect(score(r, "guard", "guard_lets_pass")).toBe(100);
    expect(r.state.facts.door_is_open).toBe(true);
    expect(r.report.beliefChanges).toEqual([
      { characterId: "guard", propositionId: "player_is_honest", before: 0, after: 60 },
      { characterId: "guard", propositionId: "door_is_open", before: 0, after: 100 },
      { characterId: "guard", propositionId: "guard_lets_pass", before: 0, after: 100 },
    ]);
  });

  test("belief changes report only differing scores (initial -100 held by clamp is not a change)", () => {
    const s = base();
    s.beliefs.guard = { door_is_open: -100, guard_is_asleep: -100 };
    const r = run([tag("guard_is_asleep", "asserted_false")], s);
    expect(r.report.beliefChanges).toEqual([]);
  });
});

describe("fact rules (step 4)", () => {
  test("each rule fires at most once per resolution (flip-flopping rules terminate)", () => {
    const s = base();
    s.factRules = [
      {
        id: "r3",
        priority: 3,
        when: [{ type: "fact", propositionId: "guard_raises_alarm", value: false }],
        set: { propositionId: "guard_raises_alarm", value: true },
      },
      {
        id: "r1",
        priority: 1,
        when: [{ type: "fact", propositionId: "guard_raises_alarm", value: null }],
        set: { propositionId: "guard_raises_alarm", value: true },
      },
      {
        id: "r2",
        priority: 2,
        when: [{ type: "fact", propositionId: "guard_raises_alarm", value: true }],
        set: { propositionId: "guard_raises_alarm", value: false },
      },
    ];
    const r = run([], s);
    expect(r.report.factChanges.map((c) => [c.ruleId, c.before, c.after])).toEqual([
      ["r1", null, true],
      ["r2", true, false],
      ["r3", false, true],
    ]);
    expect(r.state.facts.guard_raises_alarm).toBe(true);
  });

  test("rules scan by (priority, id); a scan restarts from the top after each firing", () => {
    const s = base();
    const rule = (id: string, priority: number, p: string, value: boolean, whenFact?: string) => ({
      id,
      priority,
      when: whenFact ? [{ type: "fact" as const, propositionId: whenFact, value: true }] : [],
      set: { propositionId: p, value },
    });
    s.factRules = [
      rule("b", 1, "guard_lets_pass", true),
      rule("a", 1, "guard_raises_alarm", true),
      rule("z", 0, "door_is_open", true, "guard_raises_alarm"),
    ];
    const r = run([], s);
    expect(r.report.factChanges.map((c) => c.ruleId)).toEqual(["a", "z", "b"]);
  });

  test("a rule whose set would not change the fact does not fire", () => {
    const s = base();
    s.factRules = [
      { id: "noop", priority: 1, when: [], set: { propositionId: "door_is_open", value: false } },
    ];
    const r = run([], s);
    expect(r.report.factChanges).toEqual([]);
  });

  test("a rule may depend on beliefs after tags are applied", () => {
    const r = run([tag("player_is_honest", "demonstrated_false")]);
    expect(r.report.factChanges.map((c) => c.ruleId)).toEqual(["alarm_rule"]);
  });
});

describe("objectives (step 6)", () => {
  test("first match by (priority, id) wins; lose over win by priority", () => {
    const s = base();
    s.facts.guard_raises_alarm = true;
    s.facts.door_is_open = true;
    const r = run([], s);
    expect(r.report.gameStatus).toBe("lost");
    expect(r.report.outcome).toEqual({
      objectiveId: "lose_alarm",
      outcome: "lose",
      description: "The alarm is raised",
    });
    expect(r.state.gameStatus).toBe("lost");
  });

  test("equal priority breaks ties by id", () => {
    const s = base();
    s.objectives = [
      { id: "b_obj", outcome: "lose", priority: 1, description: "b", when: [] },
      { id: "a_obj", outcome: "win", priority: 1, description: "a", when: [] },
    ];
    expect(run([], s).report.outcome?.objectiveId).toBe("a_obj");
  });

  test("win via a chain of rules; no match leaves status unchanged with null outcome", () => {
    const won = run([tag("player_is_honest", "asserted_true")]);
    expect(won.report.gameStatus).toBe("won");
    expect(won.report.outcome?.objectiveId).toBe("win_door");
    const none = run([tag("player_has_key", "asserted_true")]);
    expect(none.report.gameStatus).toBe("active");
    expect(none.report.outcome).toBeNull();
  });
});

describe("purity", () => {
  test("never mutates its input and returns a fresh state", () => {
    const s = base();
    const copy = structuredClone(s);
    const r = run([tag("player_is_honest", "asserted_true")], s);
    expect(s).toEqual(copy);
    expect(r.state).not.toBe(s);
    expect(r.state.beliefs).not.toBe(s.beliefs);
  });

  test("replay folds resolve", () => {
    const tags = [tag("player_is_honest", "asserted_true")];
    const direct = run(tags).state;
    expect(replay(base(), [{ characterId: "guard", participantIds: ALL, tags }])).toEqual(direct);
    expect(replay(base(), [])).toEqual(base());
  });

  test("property: deterministic, non-mutating, scores in range (100 random cases)", () => {
    const props = [
      "door_is_open",
      "guard_is_asleep",
      "player_has_key",
      "player_is_honest",
      "guard_lets_pass",
      "guard_raises_alarm",
      "bogus",
    ];
    const kinds = [
      "asserted_true",
      "asserted_false",
      "demonstrated_true",
      "demonstrated_false",
    ] as const;
    const tagArb = fc.record({
      propositionId: fc.constantFrom(...props),
      kind: fc.constantFrom(...kinds),
      speakerId: fc.constantFrom("hero", "cook", "guard", "nobody"),
    });
    const stateArb = fc
      .record({
        facts: fc.array(fc.tuple(fc.constantFrom(...props.slice(0, 6)), fc.boolean())),
        scores: fc.array(
          fc.tuple(fc.constantFrom(...props.slice(0, 6)), fc.integer({ min: -100, max: 100 })),
        ),
      })
      .map(({ facts, scores }) => {
        const s = base();
        s.facts = Object.fromEntries(facts);
        s.beliefs = { guard: Object.fromEntries(scores) };
        return s;
      });
    fc.assert(
      fc.property(
        stateArb,
        fc.array(tagArb, { maxLength: 15 }),
        fc.constantFrom("guard", "cook"),
        (state, tags, c) => {
          const snapshot = structuredClone(state);
          const input = { state, characterId: c, participantIds: ["hero", c], tags };
          const a = resolve(input);
          const b = resolve(input);
          expect(a).toEqual(b);
          expect(state).toEqual(snapshot);
          for (const scores of Object.values(a.state.beliefs))
            for (const v of Object.values(scores)) expect(v >= -100 && v <= 100).toBe(true);
          expect(a.report.evidence).toHaveLength(tags.length);
        },
      ),
      { numRuns: 100 },
    );
  });
});
