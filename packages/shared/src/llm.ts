import { z } from "zod";
import { StanceSchema } from "./conditions.ts";
import type { EvidenceTag } from "./evidence.ts";
import { IdSchema } from "./ids.ts";
import { CHARACTER_LINE_MAX } from "./template.ts";

/** One labelled transcript line. */
export const TranscriptLineSchema = z.object({
  speakerId: IdSchema,
  speakerName: z.string(),
  text: z.string(),
});
export type TranscriptLine = z.infer<typeof TranscriptLineSchema>;

/** Input to `LlmAdapter.characterTurn`. `knownFacts` holds only facts visible to the character. */
export const CharacterTurnContextSchema = z.object({
  character: z.object({ id: IdSchema, name: z.string(), persona: z.string() }),
  player: z.object({ id: IdSchema, name: z.string() }),
  knownFacts: z.array(
    z.object({ propositionId: IdSchema, description: z.string(), value: z.boolean() }),
  ),
  beliefs: z.array(
    z.object({ propositionId: IdSchema, description: z.string(), stance: StanceSchema }),
  ),
  transcript: z.array(TranscriptLineSchema),
});
export type CharacterTurnContext = z.infer<typeof CharacterTurnContextSchema>;

/** The character's reply. */
export const CharacterReplySchema = z.object({
  line: z.string().min(1).max(CHARACTER_LINE_MAX),
  endsDialogue: z.boolean(),
});
export type CharacterReply = z.infer<typeof CharacterReplySchema>;

/** Input to `LlmAdapter.tagEvidence`. */
export const TagContextSchema = z.object({
  propositions: z.array(z.object({ id: IdSchema, description: z.string() })),
  characters: z.array(z.object({ id: IdSchema, name: z.string(), isPlayer: z.boolean() })),
  transcript: z.array(TranscriptLineSchema),
});
export type TagContext = z.infer<typeof TagContextSchema>;

/** Metadata recorded for each LLM call (becomes an `llm_calls` row). */
export const LlmCallMetaSchema = z.object({
  kind: z.enum(["turn", "tag"]),
  model: z.string(),
  ok: z.boolean(),
  error: z.string().nullable(),
  costUsd: z.number().nullable(),
  durationMs: z.number(),
});
export type LlmCallMeta = z.infer<typeof LlmCallMetaSchema>;

/** Adapter over the model that plays characters and tags evidence. */
export interface LlmAdapter {
  characterTurn(ctx: CharacterTurnContext): Promise<{ reply: CharacterReply; meta: LlmCallMeta }>;
  tagEvidence(ctx: TagContext): Promise<{ tags: EvidenceTag[]; meta: LlmCallMeta }>;
}

/** Thrown by adapters on a non-success result, schema mismatch, timeout or other failure. */
export class LlmError extends Error {
  meta: LlmCallMeta;

  constructor(message: string, meta: LlmCallMeta, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "LlmError";
    this.meta = meta;
  }
}
