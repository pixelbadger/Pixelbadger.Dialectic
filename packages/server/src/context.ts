import {
  type CharacterTurnContext,
  type EngineState,
  stanceOf,
  type TagContext,
  type TranscriptLine,
  type Turn,
} from "@dialectic/shared";
import type { CharacterRow } from "./db/game-db.ts";

interface PropositionRow {
  id: string;
  description: string;
}

function transcriptOf(characters: { id: string; name: string }[], turns: Turn[]): TranscriptLine[] {
  const names = new Map(characters.map((c) => [c.id, c.name]));
  return [...turns]
    .sort((a, b) => a.seq - b.seq)
    .map((t) => ({
      speakerId: t.speakerId,
      speakerName: names.get(t.speakerId) ?? t.speakerId,
      text: t.text,
    }));
}

/**
 * Builds the prompt input for a character turn. Leak guard: only facts visible to the character
 * (with a set value) and belief rows the character actually holds are included; a proposition
 * with no belief row is never mentioned, not even as "unsure".
 */
export function buildCharacterContext(
  state: EngineState,
  characters: CharacterRow[],
  propositions: PropositionRow[],
  characterId: string,
  turns: Turn[],
): CharacterTurnContext {
  const character = characters.find((c) => c.id === characterId);
  const player = characters.find((c) => c.isPlayer);
  if (!character) throw new Error(`unknown character "${characterId}"`);
  if (!player) throw new Error("no player character");

  const visible = new Set(
    state.visibility.filter((v) => v.characterId === characterId).map((v) => v.propositionId),
  );
  const knownFacts = propositions
    .filter((p) => visible.has(p.id) && p.id in state.facts)
    .map((p) => ({
      propositionId: p.id,
      description: p.description,
      value: state.facts[p.id] as boolean,
    }));
  const knownIds = new Set(knownFacts.map((f) => f.propositionId));
  const held = state.beliefs[characterId] ?? {};
  const beliefs = propositions
    .filter((p) => Object.hasOwn(held, p.id) && !knownIds.has(p.id))
    .map((p) => ({
      propositionId: p.id,
      description: p.description,
      stance: stanceOf(held[p.id] as number),
    }));

  return {
    character: { id: character.id, name: character.name, persona: character.persona },
    player: { id: player.id, name: player.name },
    knownFacts,
    beliefs,
    transcript: transcriptOf(characters, turns),
  };
}

/** Builds the tagging input: the player and the dialogue's character only. */
export function buildTagContext(
  propositions: PropositionRow[],
  characters: { id: string; name: string; isPlayer: boolean }[],
  turns: Turn[],
): TagContext {
  return {
    propositions: propositions.map((p) => ({ id: p.id, description: p.description })),
    characters: characters.map((c) => ({ id: c.id, name: c.name, isPlayer: c.isPlayer })),
    transcript: transcriptOf(characters, turns),
  };
}
