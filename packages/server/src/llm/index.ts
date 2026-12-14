import type { LlmAdapter } from "@dialectic/shared";
import { ClaudeAdapter } from "./claude-adapter.ts";
import { FakeAdapter } from "./fake-adapter.ts";

export { ClaudeAdapter } from "./claude-adapter.ts";
export { FakeAdapter } from "./fake-adapter.ts";

/** Select the adapter from DIALECTIC_LLM (claude by default). */
export function createLlmAdapter(
  env: Record<string, string | undefined> = process.env,
): LlmAdapter {
  const choice = env.DIALECTIC_LLM;
  if (choice === "fake") return new FakeAdapter();
  if (choice === undefined || choice === "" || choice === "claude") {
    return new ClaudeAdapter({
      characterModel: env.DIALECTIC_CHARACTER_MODEL ?? "claude-sonnet-5-5",
      taggerModel: env.DIALECTIC_TAGGER_MODEL ?? "claude-haiku-5-5",
    });
  }
  throw new Error(`Invalid DIALECTIC_LLM value "${choice}": expected "claude" or "fake"`);
}
