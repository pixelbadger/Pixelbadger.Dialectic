import { z } from "zod";
import { DispositionSchema, EvidenceTagSchema } from "./evidence.ts";
import { IdSchema } from "./ids.ts";
import {
  BeliefRuleSchema,
  EvidenceWeightsSchema,
  FactRuleSchema,
  ObjectiveSchema,
  PropositionSchema,
  VisibilitySchema,
} from "./template.ts";

/** Game status. */
export const GameStatusSchema = z.enum(["active", "won", "lost"]);
export type GameStatus = z.infer<typeof GameStatusSchema>;

/** Character as seen by the engine. */
export const EngineCharacterSchema = z.object({
  id: IdSchema,
  name: z.string(),
  isPlayer: z.boolean(),
  evidenceWeights: EvidenceWeightsSchema,
});
export type EngineCharacter = z.infer<typeof EngineCharacterSchema>;

/** Complete input state of the pure resolution function. */
export const EngineStateSchema = z.object({
  gameStatus: GameStatusSchema,
  propositions: z.array(PropositionSchema),
  characters: z.array(EngineCharacterSchema),
  /** propositionId -> value; an absent key means the fact is unset. */
  facts: z.record(z.string(), z.boolean()),
  visibility: z.array(VisibilitySchema),
  /** characterId -> propositionId -> score; an absent score means 0. */
  beliefs: z.record(z.string(), z.record(z.string(), z.number().int())),
  beliefRules: z.array(BeliefRuleSchema),
  factRules: z.array(FactRuleSchema),
  objectives: z.array(ObjectiveSchema),
});
export type EngineState = z.infer<typeof EngineStateSchema>;

/** Input to `resolve`. */
export const ResolutionInputSchema = z.object({
  state: EngineStateSchema,
  /** The dialogue's non-player character. */
  characterId: IdSchema,
  /** Characters taking part in the dialogue (valid tag speakers). */
  participantIds: z.array(IdSchema),
  tags: z.array(EvidenceTagSchema),
});
export type ResolutionInput = z.infer<typeof ResolutionInputSchema>;

/** A tag together with what resolution did with it. */
export const ReportEvidenceSchema = EvidenceTagSchema.extend({ disposition: DispositionSchema });
export type ReportEvidence = z.infer<typeof ReportEvidenceSchema>;

/** A belief score change (only changed scores are reported, in first-change order). */
export const BeliefChangeSchema = z.object({
  characterId: IdSchema,
  propositionId: IdSchema,
  before: z.number().int(),
  after: z.number().int(),
});
export type BeliefChange = z.infer<typeof BeliefChangeSchema>;

/** A fact set by a fact rule; `before` is null when the fact was unset. */
export const FactChangeSchema = z.object({
  propositionId: IdSchema,
  before: z.boolean().nullable(),
  after: z.boolean(),
  ruleId: IdSchema,
});
export type FactChange = z.infer<typeof FactChangeSchema>;

/** The objective that ended the game. */
export const OutcomeSchema = z.object({
  objectiveId: IdSchema,
  outcome: z.enum(["win", "lose"]),
  description: z.string(),
});
export type Outcome = z.infer<typeof OutcomeSchema>;

/** What a resolution did. */
export const ResolutionReportSchema = z.object({
  evidence: z.array(ReportEvidenceSchema),
  beliefChanges: z.array(BeliefChangeSchema),
  factChanges: z.array(FactChangeSchema),
  gameStatus: GameStatusSchema,
  outcome: OutcomeSchema.nullable(),
});
export type ResolutionReport = z.infer<typeof ResolutionReportSchema>;

/** Output of `resolve`. */
export const ResolutionResultSchema = z.object({
  state: EngineStateSchema,
  report: ResolutionReportSchema,
});
export type ResolutionResult = z.infer<typeof ResolutionResultSchema>;
