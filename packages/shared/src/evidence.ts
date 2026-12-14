import { z } from "zod";
import { IdSchema } from "./ids.ts";

/** Kind of evidence a speaker offered for a proposition. */
export const EvidenceKindSchema = z.enum([
  "asserted_true",
  "asserted_false",
  "demonstrated_true",
  "demonstrated_false",
]);
export type EvidenceKind = z.infer<typeof EvidenceKindSchema>;

/** An evidence tag produced at dialogue end. */
export const EvidenceTagSchema = z.object({
  propositionId: IdSchema,
  kind: EvidenceKindSchema,
  speakerId: IdSchema,
});
export type EvidenceTag = z.infer<typeof EvidenceTagSchema>;

/** What resolution did with a tag. `self`: the speaker is the dialogue's own NPC, so the tag is reported but not applied. */
export const DispositionSchema = z.enum([
  "applied",
  "rejected_by_fact",
  "invalid",
  "duplicate",
  "self",
]);
export type Disposition = z.infer<typeof DispositionSchema>;
