import type { CharacterTurnContext, TagContext } from "@dialectic/shared";
import { expect, test } from "vitest";
import { ClaudeAdapter } from "./claude-adapter.ts";
import { createLlmAdapter } from "./index.ts";

// Live contract test (AC10). Spends real budget; run via `pnpm test:live`.
const adapter = createLlmAdapter({ ...process.env, DIALECTIC_LLM: "claude" });
test("adapter is a ClaudeAdapter with default models", () => {
  expect(adapter).toBeInstanceOf(ClaudeAdapter);
});

const transcript = [
  { speakerId: "gollum", speakerName: "Gollum", text: "Ask us a riddle, precious, if you dares." },
  {
    speakerId: "bilbo",
    speakerName: "Bilbo",
    text: "Thirty white horses on a red hill. What are they?",
  },
  {
    speakerId: "gollum",
    speakerName: "Gollum",
    text: "Teeth! Teeth, my precious! Now ask us another.",
  },
  { speakerId: "bilbo", speakerName: "Bilbo", text: "What have I got in my pocket?" },
];

test("live characterTurn returns a valid reply", async () => {
  const ctx: CharacterTurnContext = {
    character: {
      id: "gollum",
      name: "Gollum",
      persona:
        "A wretched, hissing creature living in the dark under the mountains. You call everything 'precious', speak of yourself as 'we', are hungry and cunning, and are bound by the sacred rules of the riddle game.",
    },
    player: { id: "bilbo", name: "Bilbo" },
    knownFacts: [
      { propositionId: "gollum_is_hungry", description: "Gollum is hungry", value: true },
    ],
    beliefs: [
      {
        propositionId: "gollum_has_ring",
        description: "Gollum has his precious ring",
        stance: "true",
      },
    ],
    transcript,
  };
  const { reply, meta } = await adapter.characterTurn(ctx);
  expect(reply.line.length).toBeGreaterThan(0);
  expect(typeof reply.endsDialogue).toBe("boolean");
  expect(meta.ok).toBe(true);
  expect(meta.kind).toBe("turn");
  expect(meta.costUsd).toBeGreaterThan(0);
});

test("live tagEvidence returns tags referencing only given ids", async () => {
  const ctx: TagContext = {
    propositions: [
      { id: "bilbo_answered_riddles", description: "Bilbo answered Gollum's riddles correctly" },
      { id: "bilbo_stumped_gollum", description: "Bilbo posed a riddle Gollum could not answer" },
      { id: "bilbo_is_armed", description: "Bilbo carries a sword" },
    ],
    characters: [
      { id: "bilbo", name: "Bilbo", isPlayer: true },
      { id: "gollum", name: "Gollum", isPlayer: false },
    ],
    transcript: [
      {
        speakerId: "gollum",
        speakerName: "Gollum",
        text: "What has roots as nobody sees? Answer, thief!",
      },
      {
        speakerId: "bilbo",
        speakerName: "Bilbo",
        text: "A mountain! That is easy. Now: what have I got in my pocket?",
      },
      {
        speakerId: "gollum",
        speakerName: "Gollum",
        text: "Not fair! Not fair, precious! We cannot guess it!",
      },
      { speakerId: "bilbo", speakerName: "Bilbo", text: "I have a sword, you know." },
    ],
  };
  const { tags, meta } = await adapter.tagEvidence(ctx);
  const props = new Set(ctx.propositions.map((p) => p.id));
  const chars = new Set(ctx.characters.map((c) => c.id));
  for (const t of tags) {
    expect(props.has(t.propositionId)).toBe(true);
    expect(chars.has(t.speakerId)).toBe(true);
  }
  expect(meta.ok).toBe(true);
  expect(meta.kind).toBe("tag");
  expect(meta.costUsd).toBeGreaterThan(0);
});
