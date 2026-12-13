import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CharacterReply,
  CharacterTurnContext,
  Dialogue,
  EvidenceTag,
  GameState,
  LlmAdapter,
  LlmCallMeta,
  TagContext,
} from "@dialectic/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "./app.ts";
import { FakeAdapter } from "./llm/fake-adapter.ts";
import { buildCharacterSystemPrompt, buildCharacterUserPrompt } from "./llm/prompts.ts";

const realTemplates = join(import.meta.dirname, "../../../templates");

/** Records every context it receives and answers like the FakeAdapter. */
class CapturingAdapter implements LlmAdapter {
  characterCtxs: CharacterTurnContext[] = [];
  tagCtxs: TagContext[] = [];
  private inner = new FakeAdapter();
  characterTurn(ctx: CharacterTurnContext): Promise<{ reply: CharacterReply; meta: LlmCallMeta }> {
    this.characterCtxs.push(structuredClone(ctx));
    return this.inner.characterTurn(ctx);
  }
  tagEvidence(ctx: TagContext): Promise<{ tags: EvidenceTag[]; meta: LlmCallMeta }> {
    this.tagCtxs.push(structuredClone(ctx));
    return this.inner.tagEvidence(ctx);
  }
}

let root: string;
let app: FastifyInstance | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dialectic-leak-"));
  mkdirSync(join(root, "templates"));
  copyFileSync(
    join(realTemplates, "riddles-in-the-dark.json"),
    join(root, "templates", "riddles-in-the-dark.json"),
  );
});
afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function call(method: "GET" | "POST", url: string, payload?: object) {
  const res = await (app as FastifyInstance).inject({
    method,
    url: `/api${url}`,
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}

describe("character prompts never leak non-visible facts (AC7, real Riddles template)", () => {
  test("Gollum's system and user prompts, across two dialogues", async () => {
    const llm = new CapturingAdapter();
    app = await buildApp({
      dataDir: join(root, "data"),
      templatesDir: join(root, "templates"),
      buildDir: join(root, "build"),
      llm,
    });
    const game = (await call("POST", "/games", { templateId: "riddles_in_the_dark" }))
      .body as GameState;
    const base = `/games/${game.id}/dialogues`;

    const d1 = (await call("POST", base, { characterId: "gollum" })).body as Dialogue;
    expect(d1.turns).toHaveLength(1); // opening line
    expect((await call("POST", `${base}/${d1.id}/turns`, { text: "What has roots?" })).status).toBe(
      200,
    );
    expect(
      (await call("POST", `${base}/${d1.id}/turns`, { text: "Time to think about it." })).status,
    ).toBe(200);
    const ended = await call("POST", `${base}/${d1.id}/end`);
    expect(ended.status).toBe(200);
    expect(ended.body.status).toBe("resolved");

    const d2 = (await call("POST", base, { characterId: "gollum" })).body as Dialogue;
    expect((await call("POST", `${base}/${d2.id}/turns`, { text: "Another one?" })).status).toBe(
      200,
    );

    // 2 turns in dialogue 1 + 1 in dialogue 2
    expect(llm.characterCtxs).toHaveLength(3);
    expect(llm.tagCtxs).toHaveLength(1);

    const descriptionOf = (id: string) =>
      game.inspector.facts.find((f) => f.propositionId === id)?.description as string;
    const ringDesc = descriptionOf("bilbo_has_ring");
    const gollumRingDesc = descriptionOf("gollum_has_ring");
    const hungryDesc = descriptionOf("gollum_is_hungry");
    expect(ringDesc).toContain("ring of power");

    for (const ctx of llm.characterCtxs) {
      expect(ctx.character.id).toBe("gollum");
      // structured guard: only propositions Gollum can see appear as known facts
      const visible = new Set([
        "gollum_is_hungry",
        "bilbo_won_riddle_game",
        "gollum_attacks_bilbo",
      ]);
      expect(ctx.knownFacts.length).toBeGreaterThan(0);
      for (const f of ctx.knownFacts) expect(visible.has(f.propositionId)).toBe(true);
      expect(ctx.knownFacts.map((f) => f.propositionId)).toContain("gollum_is_hungry");
      expect(ctx.knownFacts.map((f) => f.propositionId)).not.toContain("bilbo_has_ring");
      expect(ctx.beliefs.map((b) => b.propositionId)).not.toContain("bilbo_has_ring");

      const system = buildCharacterSystemPrompt(ctx);
      const user = buildCharacterUserPrompt(ctx);
      for (const prompt of [system, user]) {
        expect(prompt).not.toContain("ring of power");
        expect(prompt).not.toContain("bilbo_has_ring");
        expect(prompt).not.toContain(ringDesc);
      }
      // facts section holds only what Gollum knows
      const factsSection = system.split("\n\n").find((s) => s.startsWith("FACTS YOU KNOW")) ?? "";
      expect(factsSection).toContain(hungryDesc);
      expect(factsSection).not.toContain(gollumRingDesc);
      expect(factsSection).not.toContain(ringDesc);
      // held belief about his own ring is phrased as a belief, not a fact
      expect(system).toContain(`You believe: ${gollumRingDesc}.`);
      expect(system).toContain(hungryDesc);
    }

    // transcript is complete and ordered in the last captured context
    const last = llm.characterCtxs[2] as CharacterTurnContext;
    expect(last.transcript.map((t) => t.speakerId)).toEqual(["gollum", "bilbo"]);
    expect(last.transcript[1]?.text).toBe("Another one?");
  });
});
