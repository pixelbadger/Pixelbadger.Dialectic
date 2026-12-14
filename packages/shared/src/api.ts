import { z } from "zod";
import { StanceSchema } from "./conditions.ts";
import { GameStatusSchema, OutcomeSchema, ReportEvidenceSchema } from "./engine.ts";
import { IdSchema } from "./ids.ts";
import { PLAYER_TEXT_MAX } from "./template.ts";

/** Machine-readable API error codes. */
export const ErrorCodeSchema = z.enum([
  "not_found",
  "invalid_request",
  "dialogue_open",
  "game_over",
  "awaiting_reply",
  "dialogue_closed",
  "nothing_to_retry",
  "not_resolving",
  "llm_error",
  "busy",
  "incompatible_game",
  "player_character",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

/** Error response body. */
export const ApiErrorSchema = z.object({
  error: z.object({ code: ErrorCodeSchema, message: z.string() }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

/** `GET /templates` item. */
export const TemplateSummarySchema = z.object({
  id: IdSchema,
  title: z.string(),
  description: z.string(),
});
export type TemplateSummary = z.infer<typeof TemplateSummarySchema>;

/** Status shown in the games list; includes `incompatible`. */
export const GameListStatusSchema = z.enum(["active", "won", "lost", "incompatible"]);
export type GameListStatus = z.infer<typeof GameListStatusSchema>;

/** `GET /games` item. */
export const GameSummarySchema = z.object({
  id: z.string(),
  templateTitle: z.string(),
  status: GameListStatusSchema,
  /** ISO-8601 timestamp. */
  createdAt: z.string(),
  dialogueCount: z.number().int().nonnegative(),
});
export type GameSummary = z.infer<typeof GameSummarySchema>;

export const DialogueStatusSchema = z.enum(["open", "resolving", "resolved"]);
export type DialogueStatus = z.infer<typeof DialogueStatusSchema>;

export const EndReasonSchema = z.enum(["player", "character", "turn_cap"]).nullable();
export type EndReason = z.infer<typeof EndReasonSchema>;

/** One dialogue turn. */
export const TurnSchema = z.object({
  seq: z.number().int(),
  speakerId: IdSchema,
  text: z.string(),
});
export type Turn = z.infer<typeof TurnSchema>;

/** Belief change as shown to the client. */
export const BeliefChangeDtoSchema = z.object({
  characterId: IdSchema,
  propositionId: IdSchema,
  description: z.string(),
  before: z.number().int(),
  after: z.number().int(),
  beforeStance: StanceSchema,
  afterStance: StanceSchema,
});
export type BeliefChangeDto = z.infer<typeof BeliefChangeDtoSchema>;

/** Fact change as shown to the client. */
export const FactChangeDtoSchema = z.object({
  propositionId: IdSchema,
  description: z.string(),
  before: z.boolean().nullable(),
  after: z.boolean(),
  ruleId: IdSchema,
});
export type FactChangeDto = z.infer<typeof FactChangeDtoSchema>;

/** Resolution DTO: the report with described, stance-annotated changes. */
export const ResolutionSchema = z.object({
  evidence: z.array(ReportEvidenceSchema),
  beliefChanges: z.array(BeliefChangeDtoSchema),
  factChanges: z.array(FactChangeDtoSchema),
  gameStatus: GameStatusSchema,
  outcome: OutcomeSchema.nullable(),
});
export type Resolution = z.infer<typeof ResolutionSchema>;

/** Dialogue DTO. `resolution` is present once resolved. */
export const DialogueSchema = z.object({
  id: z.number().int(),
  characterId: IdSchema,
  status: DialogueStatusSchema,
  endReason: EndReasonSchema,
  lastError: z.string().nullable(),
  turns: z.array(TurnSchema),
  resolution: ResolutionSchema.optional(),
});
export type Dialogue = z.infer<typeof DialogueSchema>;

/** Dialogue entry in GameState. */
export const DialogueSummarySchema = z.object({
  id: z.number().int(),
  characterId: IdSchema,
  status: DialogueStatusSchema,
  endReason: EndReasonSchema,
  turnCount: z.number().int().nonnegative(),
});
export type DialogueSummary = z.infer<typeof DialogueSummarySchema>;

export const InspectorFactSchema = z.object({
  propositionId: IdSchema,
  description: z.string(),
  value: z.boolean().nullable(),
});
export type InspectorFact = z.infer<typeof InspectorFactSchema>;

export const InspectorBeliefSchema = z.object({
  propositionId: IdSchema,
  description: z.string(),
  score: z.number().int(),
  stance: StanceSchema,
});
export type InspectorBelief = z.infer<typeof InspectorBeliefSchema>;

/** `GET /games/:id` and `POST /games` response. */
export const GameStateSchema = z.object({
  id: z.string(),
  templateTitle: z.string(),
  status: GameStatusSchema,
  outcome: OutcomeSchema.optional(),
  player: z.object({ id: IdSchema, name: z.string() }),
  characters: z.array(z.object({ id: IdSchema, name: z.string() })),
  openDialogueId: z.number().int().nullable(),
  dialogues: z.array(DialogueSummarySchema),
  inspector: z.object({
    facts: z.array(InspectorFactSchema),
    beliefs: z.record(z.string(), z.array(InspectorBeliefSchema)),
  }),
});
export type GameState = z.infer<typeof GameStateSchema>;

/** `POST /games` body. */
export const CreateGameBodySchema = z.object({ templateId: IdSchema });
export type CreateGameBody = z.infer<typeof CreateGameBodySchema>;

/** `POST /games/:id/dialogues` body. */
export const StartDialogueBodySchema = z.object({ characterId: IdSchema });
export type StartDialogueBody = z.infer<typeof StartDialogueBodySchema>;

/** `POST .../turns` body; text is trimmed, then 1..1000 chars. */
export const PlayerTurnBodySchema = z.object({
  text: z.string().trim().min(1).max(PLAYER_TEXT_MAX),
});
export type PlayerTurnBody = z.infer<typeof PlayerTurnBodySchema>;
