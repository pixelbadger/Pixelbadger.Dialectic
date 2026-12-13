import type { query } from "@anthropic-ai/claude-agent-sdk";
import type { CharacterTurnContext, TagContext } from "@dialectic/shared";
import { expect, test, vi } from "vitest";
import { ClaudeAdapter } from "./claude-adapter.ts";

type QueryFn = typeof query;
type Params = Parameters<QueryFn>[0];

const turnCtx: CharacterTurnContext = {
  character: { id: "gollum", name: "Gollum", persona: "p" },
  player: { id: "bilbo", name: "Bilbo" },
  knownFacts: [],
  beliefs: [],
  transcript: [{ speakerId: "bilbo", speakerName: "Bilbo", text: "hi" }],
};
const tagCtx: TagContext = {
  propositions: [{ id: "bilbo_is_armed", description: "Bilbo is armed" }],
  characters: [
    { id: "bilbo", name: "Bilbo", isPlayer: true },
    { id: "gollum", name: "Gollum", isPlayer: false },
  ],
  transcript: turnCtx.transcript,
};

function mock(messages: unknown[], opts: { throwAfter?: Error } = {}) {
  const calls: Params[] = [];
  const close = vi.fn();
  const queryFn = ((p: Params) => {
    calls.push(p);
    const gen = (async function* () {
      yield { type: "system", subtype: "init" };
      for (const m of messages) yield m;
      if (opts.throwAfter) throw opts.throwAfter;
    })();
    return Object.assign(gen, { close });
  }) as unknown as QueryFn;
  return { queryFn, calls, close };
}

const ok = (structured_output: unknown, cost = 0.01) => ({
  type: "result",
  subtype: "success",
  total_cost_usd: cost,
  structured_output,
});

const mk = (queryFn: QueryFn, timeoutMs?: number) =>
  new ClaudeAdapter({ characterModel: "char-model", taggerModel: "tag-model", queryFn, timeoutMs });

test("characterTurn maps success, trims line, passes options", async () => {
  const m = mock([ok({ line: "  Yesss, precious.  ", ends_dialogue: true }, 0.05)]);
  const r = await mk(m.queryFn).characterTurn(turnCtx);
  expect(r.reply).toEqual({ line: "Yesss, precious.", endsDialogue: true });
  expect(r.meta).toMatchObject({
    kind: "turn",
    model: "char-model",
    ok: true,
    error: null,
    costUsd: 0.05,
  });
  expect(r.meta.durationMs).toBeGreaterThanOrEqual(0);
  const o = m.calls[0]?.options as Record<string, unknown>;
  expect(m.calls[0]?.prompt).toContain("Reply as Gollum to Bilbo's last line.");
  expect(o).toMatchObject({
    tools: [],
    settingSources: [],
    persistSession: false,
    maxTurns: 3,
    model: "char-model",
    outputFormat: {
      type: "json_schema",
      schema: {
        required: ["line", "ends_dialogue"],
        additionalProperties: false,
      },
    },
  });
  expect(typeof o.systemPrompt).toBe("string");
  expect(o.systemPrompt).toContain("You are Gollum.");
  expect(o.abortController).toBeInstanceOf(AbortController);
  expect(m.close).toHaveBeenCalled();
});

test("tagEvidence maps to camelCase and builds enums from ctx", async () => {
  const m = mock([
    ok({
      evidence: [
        { proposition_id: "bilbo_is_armed", kind: "demonstrated_true", speaker_id: "bilbo" },
      ],
    }),
  ]);
  const r = await mk(m.queryFn).tagEvidence(tagCtx);
  expect(r.tags).toEqual([
    { propositionId: "bilbo_is_armed", kind: "demonstrated_true", speakerId: "bilbo" },
  ]);
  expect(r.meta).toMatchObject({ kind: "tag", model: "tag-model", ok: true, costUsd: 0.01 });
  // biome-ignore lint/suspicious/noExplicitAny: test inspects an arbitrary JSON schema
  const o = m.calls[0]?.options as { model: string; outputFormat: { schema: Record<string, any> } };
  expect(o.model).toBe("tag-model");
  const item = o.outputFormat.schema.properties.evidence.items.properties;
  expect(o.outputFormat.schema.properties.evidence.maxItems).toBe(50);
  expect(item.proposition_id.enum).toEqual(["bilbo_is_armed"]);
  expect(item.speaker_id.enum).toEqual(["bilbo", "gollum"]);
  expect(item.kind.enum).toHaveLength(4);
});

test("tagEvidence accepts an empty list; rejects ids outside ctx", async () => {
  expect((await mk(mock([ok({ evidence: [] })]).queryFn).tagEvidence(tagCtx)).tags).toEqual([]);
  const bad = mock([
    ok({ evidence: [{ proposition_id: "nope", kind: "asserted_true", speaker_id: "bilbo" }] }),
  ]);
  await expect(mk(bad.queryFn).tagEvidence(tagCtx)).rejects.toMatchObject({ name: "LlmError" });
});

test("non-success subtype is an LlmError with meta", async () => {
  const m = mock([{ type: "result", subtype: "error_max_turns", total_cost_usd: 0.02 }]);
  const err = await mk(m.queryFn)
    .characterTurn(turnCtx)
    .catch((e) => e);
  expect(err.name).toBe("LlmError");
  expect(err.meta).toMatchObject({ ok: false, kind: "turn", model: "char-model", costUsd: 0.02 });
  expect(err.meta.error).toContain("error_max_turns");
});

test("missing structured_output", async () => {
  const m = mock([{ type: "result", subtype: "success", total_cost_usd: 0.01 }]);
  await expect(mk(m.queryFn).characterTurn(turnCtx)).rejects.toThrow(/structured_output/);
});

test("invalid structured_output", async () => {
  for (const bad of [
    { line: "", ends_dialogue: false },
    { line: "x" },
    { line: 3, ends_dialogue: true },
    "str",
  ]) {
    await expect(mk(mock([ok(bad)]).queryFn).characterTurn(turnCtx)).rejects.toMatchObject({
      name: "LlmError",
      meta: { ok: false },
    });
  }
});

test("no result message", async () => {
  await expect(mk(mock([]).queryFn).characterTurn(turnCtx)).rejects.toThrow(/no result/);
});

test("thrown error becomes LlmError", async () => {
  const m = mock([], { throwAfter: new Error("boom") });
  const err = await mk(m.queryFn)
    .tagEvidence(tagCtx)
    .catch((e) => e);
  expect(err.name).toBe("LlmError");
  expect(err.message).toBe("boom");
  expect(err.meta).toMatchObject({ ok: false, kind: "tag", model: "tag-model" });
});

test("timeout aborts and reports timeout", async () => {
  let signal: AbortSignal | undefined;
  const close = vi.fn();
  const queryFn = ((p: Params) => {
    signal = p.options?.abortController?.signal;
    const gen = (async function* () {
      await new Promise(() => {});
      yield undefined;
    })();
    return Object.assign(gen, { close });
  }) as unknown as QueryFn;
  const err = await mk(queryFn, 30)
    .characterTurn(turnCtx)
    .catch((e) => e);
  expect(err.name).toBe("LlmError");
  expect(err.message).toContain("timeout");
  expect(err.meta.error).toContain("timeout");
  expect(signal?.aborted).toBe(true);
  expect(close).toHaveBeenCalled();
});
