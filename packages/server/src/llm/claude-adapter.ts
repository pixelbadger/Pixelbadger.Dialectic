import { query } from "@anthropic-ai/claude-agent-sdk";
import {
  type CharacterReply,
  CharacterReplySchema,
  type CharacterTurnContext,
  type EvidenceTag,
  type LlmAdapter,
  type LlmCallMeta,
  LlmError,
  MAX_EVIDENCE_TAGS,
  type TagContext,
} from "@dialectic/shared";
import {
  buildCharacterSystemPrompt,
  buildCharacterUserPrompt,
  buildTagSystemPrompt,
  buildTagUserPrompt,
} from "./prompts.ts";

const EVIDENCE_KINDS = [
  "asserted_true",
  "asserted_false",
  "demonstrated_true",
  "demonstrated_false",
] as const;

export interface ClaudeAdapterOptions {
  characterModel: string;
  taggerModel: string;
  timeoutMs?: number;
  queryFn?: typeof query;
}

const CHARACTER_SCHEMA = {
  type: "object",
  properties: {
    line: { type: "string" },
    ends_dialogue: { type: "boolean" },
  },
  required: ["line", "ends_dialogue"],
  additionalProperties: false,
} as const;

function tagSchema(ctx: TagContext) {
  return {
    type: "object",
    properties: {
      evidence: {
        type: "array",
        maxItems: MAX_EVIDENCE_TAGS,
        items: {
          type: "object",
          properties: {
            proposition_id: { type: "string", enum: ctx.propositions.map((p) => p.id) },
            kind: { type: "string", enum: [...EVIDENCE_KINDS] },
            speaker_id: { type: "string", enum: ctx.characters.map((c) => c.id) },
          },
          required: ["proposition_id", "kind", "speaker_id"],
          additionalProperties: false,
        },
      },
    },
    required: ["evidence"],
    additionalProperties: false,
  } as const;
}

/** Claude Agent SDK adapter: one stateless query() per call. */
export class ClaudeAdapter implements LlmAdapter {
  readonly characterModel: string;
  readonly taggerModel: string;
  readonly timeoutMs: number;
  private queryFn: typeof query;

  constructor(opts: ClaudeAdapterOptions) {
    this.characterModel = opts.characterModel;
    this.taggerModel = opts.taggerModel;
    this.timeoutMs = opts.timeoutMs ?? 90_000;
    this.queryFn = opts.queryFn ?? query;
  }

  async characterTurn(
    ctx: CharacterTurnContext,
  ): Promise<{ reply: CharacterReply; meta: LlmCallMeta }> {
    const { output, meta } = await this.run(
      "turn",
      this.characterModel,
      buildCharacterSystemPrompt(ctx),
      buildCharacterUserPrompt(ctx),
      CHARACTER_SCHEMA,
      (raw) => {
        const o = raw as { line?: unknown; ends_dialogue?: unknown } | null;
        const parsed = CharacterReplySchema.safeParse({
          line: typeof o?.line === "string" ? o.line.trim() : o?.line,
          endsDialogue: o?.ends_dialogue,
        });
        if (!parsed.success) throw new Error(`invalid structured_output: ${parsed.error.message}`);
        return parsed.data;
      },
    );
    return { reply: output, meta };
  }

  async tagEvidence(ctx: TagContext): Promise<{ tags: EvidenceTag[]; meta: LlmCallMeta }> {
    const propIds = new Set(ctx.propositions.map((p) => p.id));
    const charIds = new Set(ctx.characters.map((c) => c.id));
    const { output, meta } = await this.run(
      "tag",
      this.taggerModel,
      buildTagSystemPrompt(ctx),
      buildTagUserPrompt(ctx),
      tagSchema(ctx),
      (raw) => {
        const list = (raw as { evidence?: unknown } | null)?.evidence;
        if (!Array.isArray(list) || list.length > MAX_EVIDENCE_TAGS) {
          throw new Error("invalid structured_output: evidence must be an array within limit");
        }
        return list.map((item): EvidenceTag => {
          const e = item as { proposition_id?: unknown; kind?: unknown; speaker_id?: unknown };
          if (
            typeof e?.proposition_id !== "string" ||
            !propIds.has(e.proposition_id) ||
            typeof e.speaker_id !== "string" ||
            !charIds.has(e.speaker_id) ||
            !(EVIDENCE_KINDS as readonly unknown[]).includes(e.kind)
          ) {
            throw new Error("invalid structured_output: bad evidence item");
          }
          return {
            propositionId: e.proposition_id,
            kind: e.kind as EvidenceTag["kind"],
            speakerId: e.speaker_id,
          };
        });
      },
    );
    return { tags: output, meta };
  }

  private async run<T>(
    kind: "turn" | "tag",
    model: string,
    systemPrompt: string,
    prompt: string,
    schema: Record<string, unknown>,
    parse: (raw: unknown) => T,
  ): Promise<{ output: T; meta: LlmCallMeta }> {
    const started = Date.now();
    const abortController = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abortController.abort();
    }, this.timeoutMs);
    let costUsd: number | null = null;
    let q: ReturnType<typeof query> | undefined;
    const fail = (message: string, cause?: unknown): LlmError =>
      new LlmError(
        message,
        { kind, model, ok: false, error: message, costUsd, durationMs: Date.now() - started },
        cause === undefined ? undefined : { cause },
      );

    try {
      q = this.queryFn({
        prompt,
        options: {
          systemPrompt,
          tools: [],
          settingSources: [],
          persistSession: false,
          maxTurns: 3,
          model,
          outputFormat: { type: "json_schema", schema },
          abortController,
        },
      });
      let result: Record<string, unknown> | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        abortController.signal.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        });
      });
      const consume = async () => {
        for await (const msg of q as AsyncIterable<{ type: string }>) {
          if (msg.type === "result") {
            result = msg as unknown as Record<string, unknown>;
            return;
          }
        }
      };
      await Promise.race([consume(), timeoutPromise]);

      if (!result) throw fail("no result message from Claude");
      if (typeof result.total_cost_usd === "number") costUsd = result.total_cost_usd;
      if (result.subtype !== "success") {
        throw fail(`Claude result was not success: ${String(result.subtype)}`);
      }
      if (result.structured_output === undefined || result.structured_output === null) {
        throw fail("missing structured_output");
      }
      let output: T;
      try {
        output = parse(result.structured_output);
      } catch (e) {
        throw fail(e instanceof Error ? e.message : String(e), e);
      }
      return {
        output,
        meta: { kind, model, ok: true, error: null, costUsd, durationMs: Date.now() - started },
      };
    } catch (e) {
      if (e instanceof LlmError) throw e;
      if (timedOut) throw fail(`Claude call timeout after ${this.timeoutMs} ms`, e);
      throw fail(e instanceof Error ? e.message : String(e), e);
    } finally {
      clearTimeout(timer);
      try {
        q?.close?.();
      } catch {
        // ignore close failures
      }
      try {
        void (q as { return?: () => Promise<unknown> } | undefined)?.return?.()?.catch?.(() => {});
      } catch {
        // ignore
      }
    }
  }
}
