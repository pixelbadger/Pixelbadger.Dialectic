import { type Condition, type EngineState, stanceOf } from "@dialectic/shared";

/** True when every condition holds (conjunctive; an empty list is true). Pure. */
export function evaluateConditions(state: EngineState, when: Condition[]): boolean {
  return when.every((c) => {
    if (c.type === "fact") {
      const value = Object.hasOwn(state.facts, c.propositionId)
        ? state.facts[c.propositionId]
        : null;
      return value === c.value;
    }
    const score = state.beliefs[c.characterId]?.[c.propositionId] ?? 0;
    return stanceOf(score) === c.stance;
  });
}
