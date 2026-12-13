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
