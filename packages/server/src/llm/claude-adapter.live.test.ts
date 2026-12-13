import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { buildCharacterContext, buildTagContext } from "../context.ts";
import { compileTemplate, templateToEngineState } from "../templates/compile.ts";
import { ClaudeAdapter } from "./claude-adapter.ts";
import { createLlmAdapter } from "./index.ts";

// Live contract test (AC10). Spends real budget; run via `pnpm test:live`.
// Contexts are built from the real Riddles template; the adapter uses the default models
// (env is deliberately NOT passed through, so DIALECTIC_*_MODEL cannot override them).
const adapter = createLlmAdapter({ DIALECTIC_LLM: "claude" });
const DEFAULT_CHARACTER_MODEL = "claude-sonnet-5-5";
const DEFAULT_TAGGER_MODEL = "claude-haiku-5-5";

const templatePath = fileURLToPath(
  new URL("../../../../templates/riddles-in-the-dark.json", import.meta.url),
);
const template = compileTemplate(JSON.parse(readFileSync(templatePath, "utf8")));
const state = templateToEngineState(template);
const characters = template.characters.map((c) => ({
  id: c.id,
  name: c.name,
  persona: c.persona,
  isPlayer: c.isPlayer,
  openingLine: c.openingLine ?? null,
}));
const gollum = characters.find((c) => c.id === "gollum");

test("adapter is a ClaudeAdapter with default models", () => {
  expect(adapter).toBeInstanceOf(ClaudeAdapter);
  const a = adapter as ClaudeAdapter;
  expect(a.characterModel).toBe(DEFAULT_CHARACTER_MODEL);
  expect(a.taggerModel).toBe(DEFAULT_TAGGER_MODEL);
});

test("live characterTurn on the Riddles template returns a valid reply", async () => {
  const opening = gollum?.openingLine ?? "Ask us a riddle, precious.";
  const ctx = buildCharacterContext(state, characters, template.propositions, "gollum", [
    { seq: 1, speakerId: "gollum", text: opening },
    { seq: 2, speakerId: "bilbo", text: "What have I got in my pocket?" },
  ]);
  const { reply, meta } = await adapter.characterTurn(ctx);
  console.log(
    "live turn reply:",
    JSON.stringify(reply),
    "cost:",
    meta.costUsd,
    "ms:",
    meta.durationMs,
  );
  expect(reply.line.length).toBeGreaterThan(0);
  expect(typeof reply.endsDialogue).toBe("boolean");
  expect(meta.ok).toBe(true);
  expect(meta.kind).toBe("turn");
  expect(meta.model).toBe(DEFAULT_CHARACTER_MODEL);
  expect(meta.costUsd).toBeGreaterThan(0);
});

test("live tagEvidence on the Riddles template returns tags with template ids only", async () => {
  const ctx = buildTagContext(template.propositions, characters, [
    { seq: 1, speakerId: "gollum", text: "What has roots as nobody sees? Answer, thief!" },
    { seq: 2, speakerId: "bilbo", text: "A mountain! That is easy." },
    { seq: 3, speakerId: "gollum", text: "Yes, yes... clever little thief. Show us, precious!" },
    { seq: 4, speakerId: "bilbo", text: "*draws his glowing sword Sting* Here is my sword." },
  ]);
  const { tags, meta } = await adapter.tagEvidence(ctx);
  console.log("live tags:", JSON.stringify(tags), "cost:", meta.costUsd, "ms:", meta.durationMs);
  const props = new Set(template.propositions.map((p) => p.id));
  const chars = new Set(template.characters.map((c) => c.id));
  for (const t of tags) {
    expect(props.has(t.propositionId)).toBe(true);
    expect(chars.has(t.speakerId)).toBe(true);
  }
  expect(meta.ok).toBe(true);
  expect(meta.kind).toBe("tag");
  expect(meta.model).toBe(DEFAULT_TAGGER_MODEL);
  expect(meta.costUsd).toBeGreaterThan(0);
});
