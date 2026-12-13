import type { EngineState, Turn } from "@dialectic/shared";
import { describe, expect, test } from "vitest";
import { buildCharacterContext, buildTagContext } from "./context.ts";

const propositions = [
  { id: "p_visible_set", description: "Visible and set" },
  { id: "p_visible_unset", description: "Visible but unset" },
  { id: "p_hidden_fact", description: "Hidden fact" },
  { id: "p_held", description: "Held belief" },
  { id: "p_held_known", description: "Held and also a known fact" },
  { id: "p_not_held", description: "No belief row" },
];
const characters = [
  { id: "me", name: "Me", persona: "player", isPlayer: true, openingLine: null },
  { id: "npc", name: "Npc", persona: "an npc", isPlayer: false, openingLine: null },
];
const weights = { asserted: 20, demonstrated: 100 };
const state: EngineState = {
  gameStatus: "active",
  propositions,
  characters: characters.map((c) => ({
    id: c.id,
    name: c.name,
    isPlayer: c.isPlayer,
    evidenceWeights: weights,
  })),
  facts: { p_visible_set: true, p_hidden_fact: true, p_held_known: false },
  visibility: [
    { characterId: "npc", propositionId: "p_visible_set" },
    { characterId: "npc", propositionId: "p_visible_unset" },
    { characterId: "npc", propositionId: "p_held_known" },
    { characterId: "me", propositionId: "p_hidden_fact" },
  ],
  beliefs: { npc: { p_held: 60, p_held_known: -100, p_visible_set: 100 } },
  beliefRules: [],
  factRules: [],
  objectives: [],
};
const turns: Turn[] = [
  { seq: 2, speakerId: "me", text: "second" },
  { seq: 1, speakerId: "npc", text: "first" },
];

describe("buildCharacterContext", () => {
  const ctx = buildCharacterContext(state, characters, propositions, "npc", turns);

  test("knownFacts: visible with a set value only, in template order", () => {
    expect(ctx.knownFacts.map((f) => [f.propositionId, f.value])).toEqual([
      ["p_visible_set", true],
      ["p_held_known", false],
    ]);
  });

  test("beliefs: only held rows, excluding known facts; never un-held or hidden propositions", () => {
    expect(ctx.beliefs).toEqual([
      { propositionId: "p_held", description: "Held belief", stance: "true" },
    ]);
    const all = JSON.stringify(ctx);
    expect(all).not.toContain("p_not_held");
    expect(all).not.toContain("p_hidden_fact");
    expect(all).not.toContain("p_visible_unset");
  });

  test("transcript is complete, ordered by seq, with names", () => {
    expect(ctx.transcript).toEqual([
      { speakerId: "npc", speakerName: "Npc", text: "first" },
      { speakerId: "me", speakerName: "Me", text: "second" },
    ]);
    expect(ctx.character).toEqual({ id: "npc", name: "Npc", persona: "an npc" });
    expect(ctx.player).toEqual({ id: "me", name: "Me" });
  });

  test("throws for an unknown character", () => {
    expect(() => buildCharacterContext(state, characters, propositions, "zzz", [])).toThrow();
  });
});

describe("buildTagContext", () => {
  test("carries propositions, participants and the transcript", () => {
    const ctx = buildTagContext(propositions, characters, turns);
    expect(ctx.propositions).toHaveLength(propositions.length);
    expect(ctx.characters).toEqual([
      { id: "me", name: "Me", isPlayer: true },
      { id: "npc", name: "Npc", isPlayer: false },
    ]);
    expect(ctx.transcript.map((l) => l.text)).toEqual(["first", "second"]);
  });
});
