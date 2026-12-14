import { z } from "zod";

/** Pattern every identifier (proposition, character, rule, objective, template) must match. */
export const ID_PATTERN = /^[a-z][a-z0-9_]*$/;

/** A snake_case identifier string. */
export const IdSchema = z.string().regex(ID_PATTERN, "must be snake_case: /^[a-z][a-z0-9_]*$/");
export type Id = z.infer<typeof IdSchema>;
