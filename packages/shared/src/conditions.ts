import { z } from "zod";
import { IdSchema } from "./ids.ts";

/** Derived belief stance: `true` if score >= 50, `false` if score <= -50, else `unknown`. */
export const StanceSchema = z.enum(["true", "false", "unknown"]);
export type Stance = z.infer<typeof StanceSchema>;

/** Condition on a fact. `value: null` means the fact is unset. */
export const FactConditionSchema = z.object({
  type: z.literal("fact"),
  propositionId: IdSchema,
  value: z.boolean().nullable(),
});
export type FactCondition = z.infer<typeof FactConditionSchema>;

/** Condition on a character's belief stance about a proposition. */
export const BeliefConditionSchema = z.object({
  type: z.literal("belief"),
  characterId: IdSchema,
  propositionId: IdSchema,
  stance: StanceSchema,
});
export type BeliefCondition = z.infer<typeof BeliefConditionSchema>;

/** A single condition; conditions are combined conjunctively in arrays. */
export const ConditionSchema = z.discriminatedUnion("type", [
  FactConditionSchema,
  BeliefConditionSchema,
]);
export type Condition = z.infer<typeof ConditionSchema>;
