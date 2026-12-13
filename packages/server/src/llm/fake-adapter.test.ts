import { type CharacterTurnContext, LlmError, type TagContext } from "@dialectic/shared";
import { expect, test } from "vitest";
import { FakeAdapter } from "./fake-adapter.ts";

function turnCtx(text: string, extra = 0): CharacterTurnContext {
  const transcript = [{ speakerId: "gollum", speakerName: "Gollum", text: "Hello" }];
  for (let i = 0; i < extra; i++) {
    transcript.push({ speakerId: "bilbo", speakerName: "Bilbo", text: "x" });
    transcript.push({ speakerId: "gollum", speakerName: "Gollum", text: "y" });
  }
  transcript.push({ speakerId: "bilbo", speakerName: "Bilbo", text });
  return {
    character: { id: "gollum", name: "Gollum", persona: "p" },
    player: { id: "bilbo", name: "Bilbo" },
    knownFacts: [],
    beliefs: [],
    transcript,
  };
}

test("characterTurn echoes and ends on #end", async () => {
  const a = new FakeAdapter();
  const r = await a.characterTurn(turnCtx("hi"));
  expect(r.reply).toEqual({ line: "Gollum hears: hi", endsDialogue: false });
  expect(r.meta).toMatchObject({
    kind: "turn",
    model: "fake",
    ok: true,
    costUsd: 0,
    durationMs: 0,
  });
  expect((await a.characterTurn(turnCtx("bye #end"))).reply.endsDialogue).toBe(true);
});

test("#fail-turn fails once per (character, length, text) key", async () => {
  const a = new FakeAdapter();
  const c = turnCtx("oops #fail-turn");
  await expect(a.characterTurn(c)).rejects.toBeInstanceOf(LlmError);
  const err = await new FakeAdapter().characterTurn(c).catch((e) => e);
  expect(err.meta).toMatchObject({ ok: false, error: "fake failure", kind: "turn" });
  expect((await a.characterTurn(c)).reply.line).toBe("Gollum hears: oops #fail-turn");
  // a different position fails again
  await expect(a.characterTurn(turnCtx("oops #fail-turn", 1))).rejects.toBeInstanceOf(LlmError);
});

const tagCtx = (lines: [string, string][]): TagContext => ({
  propositions: [],
  characters: [
    { id: "bilbo", name: "Bilbo", isPlayer: true },
    { id: "gollum", name: "Gollum", isPlayer: false },
  ],
  transcript: lines.map(([s, text]) => ({ speakerId: s, speakerName: s, text })),
});

test("tagEvidence emits markers from player lines only, in order, without dedup", async () => {
  const a = new FakeAdapter();
  const r = await a.tagEvidence(
    tagCtx([
      ["gollum", "#tag(asserted_true,ignored)"],
      ["bilbo", "#tag(asserted_true,a_b) and #tag(demonstrated_false,c1) #tag(bogus,x)"],
      ["bilbo", "#tag(asserted_true,a_b)"],
    ]),
  );
  expect(r.tags).toEqual([
    { propositionId: "a_b", kind: "asserted_true", speakerId: "bilbo" },
    { propositionId: "c1", kind: "demonstrated_false", speakerId: "bilbo" },
    { propositionId: "a_b", kind: "asserted_true", speakerId: "bilbo" },
  ]);
  expect(r.meta).toMatchObject({ kind: "tag", model: "fake", ok: true, costUsd: 0 });
});

test("#fail-tag fails once per transcript", async () => {
  const a = new FakeAdapter();
  const c = tagCtx([["bilbo", "#fail-tag #tag(asserted_true,a)"]]);
  await expect(a.tagEvidence(c)).rejects.toBeInstanceOf(LlmError);
  expect((await a.tagEvidence(c)).tags).toHaveLength(1);
  // gollum saying it does not trigger
  expect((await a.tagEvidence(tagCtx([["gollum", "#fail-tag"]]))).tags).toEqual([]);
});
