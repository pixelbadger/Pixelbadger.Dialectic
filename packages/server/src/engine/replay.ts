import type { EngineState, EvidenceTag } from "@dialectic/shared";
import { resolve } from "./resolve.ts";

/** Folds `resolve` over resolved dialogues' stored evidence, starting from `initial`. */
export function replay(
  initial: EngineState,
  dialogues: { characterId: string; participantIds: string[]; tags: EvidenceTag[] }[],
): EngineState {
  let state = initial;
  for (const d of dialogues) {
    state = resolve({
      state,
      characterId: d.characterId,
      participantIds: d.participantIds,
      tags: d.tags,
    }).state;
  }
  return state;
}
