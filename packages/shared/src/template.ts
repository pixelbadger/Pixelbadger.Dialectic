import { z } from "zod";
import { ConditionSchema, type Stance } from "./conditions.ts";
import { EvidenceKindSchema } from "./evidence.ts";
import { IdSchema } from "./ids.ts";

/** Evidence weights used when a character defines none. */
export const DEFAULT_EVIDENCE_WEIGHTS = { asserted: 20, demonstrated: 100 } as const;
/** Absolute score at or above which a belief has a definite stance. */
export const STANCE_THRESHOLD = 50;
/** Minimum belief score. */
export const SCORE_MIN = -100;
/** Maximum belief score. */
export const SCORE_MAX = 100;
/** Game DB schema version. */
export const SCHEMA_VERSION = 1;
/** Player turn count that ends a dialogue (after the reply). */
export const MAX_PLAYER_TURNS = 30;
/** Maximum player turn length in characters (after trimming). */
export const PLAYER_TEXT_MAX = 1000;
/** Maximum character reply length in characters. */
export const CHARACTER_LINE_MAX = 2000;
/** Maximum number of evidence tags per dialogue. */
export const MAX_EVIDENCE_TAGS = 50;

/** Derives the stance of a belief score: >= 50 true, <= -50 false, else unknown. */
export function stanceOf(score: number): Stance {
  if (score >= STANCE_THRESHOLD) return "true";
  if (score <= -STANCE_THRESHOLD) return "false";
  return "unknown";
}

/** Integer belief score in [-100, 100]. */
export const ScoreSchema = z.number().int().min(SCORE_MIN).max(SCORE_MAX);

/** Per-character evidence weights. */
export const EvidenceWeightsSchema = z.object({
  asserted: z.number().int(),
  demonstrated: z.number().int(),
});
export type EvidenceWeights = z.infer<typeof EvidenceWeightsSchema>;

/** A proposition: the closed vocabulary facts, beliefs, evidence, rules and objectives refer to. */
export const PropositionSchema = z.object({ id: IdSchema, description: z.string().min(1) });
export type Proposition = z.infer<typeof PropositionSchema>;

/** A template character. Referential and cardinality checks (one player) belong to the compiler. */
export const TemplateCharacterSchema = z.object({
  id: IdSchema,
  name: z.string().min(1),
  persona: z.string(),
  isPlayer: z.boolean(),
  openingLine: z.string().min(1).optional(),
  evidenceWeights: EvidenceWeightsSchema.optional(),
});
export type TemplateCharacter = z.infer<typeof TemplateCharacterSchema>;

/** Ground-truth value of a proposition at game start. */
export const TemplateFactSchema = z.object({ propositionId: IdSchema, value: z.boolean() });
export type TemplateFact = z.infer<typeof TemplateFactSchema>;

/** The character knows the proposition's true value (if a fact is set). */
export const VisibilitySchema = z.object({ characterId: IdSchema, propositionId: IdSchema });
export type Visibility = z.infer<typeof VisibilitySchema>;

/** Initial belief score of a character for a proposition (default 0 when absent). */
export const InitialBeliefSchema = z.object({
  characterId: IdSchema,
  propositionId: IdSchema,
  score: ScoreSchema,
});
export type InitialBelief = z.infer<typeof InitialBeliefSchema>;

/** Overrides the weight-derived delta; speaker-specific rules beat any-speaker rules. */
export const BeliefRuleSchema = z.object({
  characterId: IdSchema,
  propositionId: IdSchema,
  kind: EvidenceKindSchema,
  speakerId: IdSchema.optional(),
  delta: z.number().int(),
});
export type BeliefRule = z.infer<typeof BeliefRuleSchema>;

/** Sets a fact when its conditions hold. */
export const FactRuleSchema = z.object({
  id: IdSchema,
  priority: z.number().int(),
  when: z.array(ConditionSchema),
  set: z.object({ propositionId: IdSchema, value: z.boolean() }),
});
export type FactRule = z.infer<typeof FactRuleSchema>;

/** Win/lose objective. Conditions may reference facts only (checked by the compiler). */
export const ObjectiveSchema = z.object({
  id: IdSchema,
  outcome: z.enum(["win", "lose"]),
  priority: z.number().int(),
  description: z.string().min(1),
  when: z.array(ConditionSchema),
});
export type Objective = z.infer<typeof ObjectiveSchema>;

/** Template source format (structural validation only; referential checks are the compiler's). */
export const TemplateSchema = z.object({
  id: IdSchema,
  title: z.string().min(1),
  description: z.string(),
  propositions: z.array(PropositionSchema),
  characters: z.array(TemplateCharacterSchema),
  facts: z.array(TemplateFactSchema),
  visibility: z.array(VisibilitySchema),
  initialBeliefs: z.array(InitialBeliefSchema),
  beliefRules: z.array(BeliefRuleSchema),
  factRules: z.array(FactRuleSchema),
  objectives: z.array(ObjectiveSchema),
});
export type Template = z.infer<typeof TemplateSchema>;
