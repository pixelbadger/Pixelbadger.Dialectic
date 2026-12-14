import { expect, test } from "vitest";
import { ClaudeAdapter, createLlmAdapter, FakeAdapter } from "./index.ts";

test("selection from env", () => {
  expect(createLlmAdapter({ DIALECTIC_LLM: "fake" })).toBeInstanceOf(FakeAdapter);
  expect(createLlmAdapter({ DIALECTIC_LLM: "claude" })).toBeInstanceOf(ClaudeAdapter);
  expect(createLlmAdapter({})).toBeInstanceOf(ClaudeAdapter);
});

test("unknown value throws naming the variable", () => {
  expect(() => createLlmAdapter({ DIALECTIC_LLM: "gpt" })).toThrow(/DIALECTIC_LLM/);
});

test("D7: default models and timeout", () => {
  const a = createLlmAdapter({}) as ClaudeAdapter;
  expect(a.characterModel).toBe("claude-sonnet-5-5");
  expect(a.taggerModel).toBe("claude-haiku-5-5");
  expect(a.timeoutMs).toBe(90_000);
});

test("D7: model env overrides", () => {
  const a = createLlmAdapter({
    DIALECTIC_LLM: "claude",
    DIALECTIC_CHARACTER_MODEL: "char-x",
    DIALECTIC_TAGGER_MODEL: "tag-y",
  }) as ClaudeAdapter;
  expect(a.characterModel).toBe("char-x");
  expect(a.taggerModel).toBe("tag-y");
});
