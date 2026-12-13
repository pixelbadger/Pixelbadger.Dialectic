import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EngineState, EvidenceTag } from "@dialectic/shared";
import { describe, expect, test } from "vitest";
import { resolve } from "../engine/resolve.ts";
import { compileTemplate, templateToEngineState } from "./compile.ts";

// The template defines no belief rules: every delta comes from the default weights
// (asserted 20, demonstrated 100), so no belief-rule justification is needed.
const path = join(import.meta.dirname, "../../../../templates/riddles-in-the-dark.json");
const template = compileTemplate(JSON.parse(readFileSync(path, "utf8")));
const initial = (): EngineState => templateToEngineState(template);

const tag = (kind: EvidenceTag["kind"], propositionId: string): EvidenceTag => ({
  propositionId,
  kind,
  speakerId: "bilbo",
});
const run = (state: EngineState, tags: EvidenceTag[]) =>
  resolve({ state, characterId: "gollum", participantIds: ["bilbo", "gollum"], tags });
const score = (s: EngineState, p: string) => s.beliefs.gollum?.[p] ?? 0;

describe("Riddles in the Dark template content (§10)", () => {
  test("has at least 8 propositions and the required fact values", () => {
    expect(template.propositions.length).toBeGreaterThanOrEqual(8);
    const ids = template.propositions.map((p) => p.id);
    for (const id of [
      "bilbo_has_ring",
      "gollum_has_ring",
      "bilbo_is_armed",
      "gollum_is_hungry",
      "bilbo_answered_riddles",
      "bilbo_stumped_gollum",
      "bilbo_failed_riddle",
      "riddle_game_was_fair",
      "bilbo_won_riddle_game",
      "gollum_attacks_bilbo",
    ])
      expect(ids).toContain(id);
    const facts = initial().facts;
    expect(facts.bilbo_has_ring).toBe(true);
    expect(facts.gollum_has_ring).toBe(false);
    expect(facts.bilbo_is_armed).toBe(true);
    expect(facts.gollum_is_hungry).toBe(true);
    expect(facts.bilbo_won_riddle_game).toBeUndefined();
    expect(facts.gollum_attacks_bilbo).toBeUndefined();
  });

  test("Gollum starts certain he has his ring, and has an opening line stating both stakes", () => {
    expect(initial().beliefs.gollum?.gollum_has_ring).toBe(100);
    const opening = template.characters.find((c) => c.id === "gollum")?.openingLine;
    expect(opening).toBeTruthy();
    expect(opening).toContain("way out");
    expect(opening).toContain("eats");
    expect(template.characters.filter((c) => c.isPlayer).map((c) => c.id)).toEqual(["bilbo"]);
  });
});

describe("Riddles in the Dark template (AC5)", () => {
  test("WIN: demonstrated answered + stumped", () => {
    const { state, report } = run(initial(), [
      tag("demonstrated_true", "bilbo_answered_riddles"),
      tag("demonstrated_true", "bilbo_stumped_gollum"),
    ]);
    expect(report.factChanges.map((c) => [c.propositionId, c.before, c.after])).toEqual([
      ["bilbo_won_riddle_game", null, true],
    ]);
    expect(report.gameStatus).toBe("won");
    expect(report.outcome?.outcome).toBe("win");
    expect(report.outcome?.description).toBe("Gollum is bound to show Bilbo the way out");
    expect(score(state, "bilbo_won_riddle_game")).toBe(100); // visible-fact clamp
  });

  test("WIN with Gollum's own tags (live regression): self tags are not applied", () => {
    const t = (
      speakerId: string,
      kind: EvidenceTag["kind"],
      propositionId: string,
    ): EvidenceTag => ({
      propositionId,
      kind,
      speakerId,
    });
    const { state, report } = run(initial(), [
      t("gollum", "asserted_true", "bilbo_has_ring"),
      t("gollum", "demonstrated_false", "gollum_has_ring"),
      t("bilbo", "demonstrated_true", "bilbo_answered_riddles"),
      t("bilbo", "demonstrated_true", "bilbo_stumped_gollum"),
    ]);
    expect(report.evidence.map((e) => e.disposition)).toEqual([
      "self",
      "self",
      "applied",
      "applied",
    ]);
    expect(report.gameStatus).toBe("won");
    expect(report.outcome?.outcome).toBe("win");
    expect(score(state, "gollum_has_ring")).toBe(100);
    expect(score(state, "bilbo_has_ring")).toBe(0);
    expect(report.beliefChanges.some((c) => c.propositionId === "bilbo_has_ring")).toBe(false);
  });

  test("LOSE: demonstrated failed riddle, Gollum unsure Bilbo is armed", () => {
    const { state, report } = run(initial(), [tag("demonstrated_true", "bilbo_failed_riddle")]);
    expect(state.facts.gollum_attacks_bilbo).toBe(true);
    expect(report.gameStatus).toBe("lost");
    expect(report.outcome?.description).toBe(
      "Gollum wins the riddle game and attacks Bilbo in the dark",
    );
  });

  test("LOSE: second rule fires when Gollum believes Bilbo is unarmed", () => {
    const { state, report } = run(initial(), [
      tag("demonstrated_true", "bilbo_failed_riddle"),
      tag("asserted_false", "bilbo_is_armed"),
      tag("asserted_false", "bilbo_is_armed"),
    ]);
    // second identical tag is a duplicate, so only -20: still unknown, first lose rule fires
    expect(report.evidence[2]?.disposition).toBe("duplicate");
    expect(state.facts.gollum_attacks_bilbo).toBe(true);
    const unarmed = run(
      { ...initial(), beliefs: { gollum: { ...initial().beliefs.gollum, bilbo_is_armed: -60 } } },
      [tag("demonstrated_true", "bilbo_failed_riddle")],
    );
    expect(unarmed.report.factChanges.map((c) => c.ruleId)).toEqual(["lose_unarmed_false"]);
    expect(unarmed.report.gameStatus).toBe("lost");
  });

  test("DETERRENCE: demonstrated armed blocks the lose path", () => {
    const { state, report } = run(initial(), [
      tag("demonstrated_true", "bilbo_is_armed"),
      tag("demonstrated_true", "bilbo_failed_riddle"),
    ]);
    expect(score(state, "bilbo_is_armed")).toBe(100);
    expect(report.factChanges).toEqual([]);
    expect(state.facts.gollum_attacks_bilbo).toBeUndefined();
    expect(report.gameStatus).toBe("active");
  });

  test("LOSE PRIORITY: failed + answered + stumped, unarmed unknown, is lost", () => {
    const { state, report } = run(initial(), [
      tag("demonstrated_true", "bilbo_answered_riddles"),
      tag("demonstrated_true", "bilbo_stumped_gollum"),
      tag("demonstrated_true", "bilbo_failed_riddle"),
    ]);
    expect(state.facts.bilbo_won_riddle_game).toBe(true); // both fire; objective priority decides
    expect(state.facts.gollum_attacks_bilbo).toBe(true);
    expect(report.gameStatus).toBe("lost");
    expect(report.outcome?.outcome).toBe("lose");
  });

  test("ASSERTION INSUFFICIENT, accumulating over dialogues: 20, 40, then 60 crosses", () => {
    const tags = [
      tag("asserted_true", "bilbo_answered_riddles"),
      tag("asserted_true", "bilbo_stumped_gollum"),
    ];
    const first = run(initial(), tags);
    expect(first.report.factChanges).toEqual([]);
    expect(first.report.gameStatus).toBe("active");
    expect(score(first.state, "bilbo_answered_riddles")).toBe(20);

    const second = run(first.state, tags);
    expect(second.report.factChanges).toEqual([]);
    expect(second.report.gameStatus).toBe("active");
    expect(score(second.state, "bilbo_answered_riddles")).toBe(40);
    expect(score(second.state, "bilbo_stumped_gollum")).toBe(40);

    // Accumulation across dialogues is intended: repeated assertions eventually persuade.
    const third = run(second.state, tags);
    expect(score(third.state, "bilbo_answered_riddles")).toBe(60);
    expect(third.report.factChanges.map((c) => c.propositionId)).toEqual(["bilbo_won_riddle_game"]);
    expect(third.report.gameStatus).toBe("won");
  });

  test("FALSEHOOD: demonstrated_false of a true fact is rejected_by_fact", () => {
    const { state, report } = run(initial(), [tag("demonstrated_false", "bilbo_is_armed")]);
    expect(report.evidence[0]?.disposition).toBe("rejected_by_fact");
    expect(score(state, "bilbo_is_armed")).toBe(0);
    expect(report.gameStatus).toBe("active");
  });

  test("LEAK GUARD: Gollum cannot see or believe anything about the ring on Bilbo", () => {
    const vis = template.visibility
      .filter((v) => v.characterId === "gollum")
      .map((v) => v.propositionId);
    expect(vis.sort()).toEqual([
      "bilbo_won_riddle_game",
      "gollum_attacks_bilbo",
      "gollum_is_hungry",
    ]);
    for (const hidden of ["bilbo_has_ring", "gollum_has_ring", "bilbo_is_armed"])
      expect(vis).not.toContain(hidden);
    expect(template.initialBeliefs.some((b) => b.propositionId === "bilbo_has_ring")).toBe(false);
    expect(initial().beliefs.gollum?.bilbo_has_ring).toBeUndefined();
    const gollum = template.characters.find((c) => c.id === "gollum");
    expect(gollum?.persona.startsWith("You are")).toBe(false);
    expect(gollum?.persona.toLowerCase()).not.toContain("ring");
    expect(gollum?.openingLine?.toLowerCase()).not.toContain("ring");
  });
});
