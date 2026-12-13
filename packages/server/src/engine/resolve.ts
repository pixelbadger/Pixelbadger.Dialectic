import {
  type BeliefChange,
  type BeliefRule,
  type EngineState,
  type EvidenceTag,
  type FactChange,
  type FactRule,
  type Outcome,
  type ReportEvidence,
  type ResolutionInput,
  type ResolutionResult,
  SCORE_MAX,
  SCORE_MIN,
} from "@dialectic/shared";
import { evaluateConditions } from "./conditions.ts";

function clamp(n: number): number {
  return Math.min(SCORE_MAX, Math.max(SCORE_MIN, n));
}

function byPriorityThenId<T extends { priority: number; id: string }>(a: T, b: T): number {
  if (a.priority !== b.priority) return a.priority - b.priority;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function factOf(state: EngineState, propositionId: string): boolean | null {
  return Object.hasOwn(state.facts, propositionId) ? (state.facts[propositionId] as boolean) : null;
}

/** Delta for a tag: most specific matching belief rule (speaker beats any-speaker, first in array order), else weight. */
function deltaFor(state: EngineState, characterId: string, tag: EvidenceTag): number {
  const matching = state.beliefRules.filter(
    (r: BeliefRule) =>
      r.characterId === characterId && r.propositionId === tag.propositionId && r.kind === tag.kind,
  );
  const rule =
    matching.find((r) => r.speakerId === tag.speakerId) ??
    matching.find((r) => r.speakerId === undefined);
  if (rule) return rule.delta;
  const character = state.characters.find((c) => c.id === characterId);
  const weights = character?.evidenceWeights ?? { asserted: 0, demonstrated: 0 };
  const weight = tag.kind.startsWith("asserted") ? weights.asserted : weights.demonstrated;
  return tag.kind.endsWith("_true") ? weight : -weight;
}

/**
 * Pure, deterministic resolution (spec section 5). Never mutates its input.
 * Tag validation precedence: invalid, then self (the speaker is the dialogue's own
 * character, whose words are not evidence to itself; reported but not applied, and a repeat is
 * still `self`), then duplicate, then rejected_by_fact.
 */
export function resolve(input: ResolutionInput): ResolutionResult {
  const state: EngineState = structuredClone(input.state);
  const characterId = input.characterId;
  if (!state.characters.some((c) => c.id === characterId)) {
    throw new Error(`resolve: unknown character "${characterId}"`);
  }

  const propositionIds = new Set(state.propositions.map((p) => p.id));
  const characterIds = new Set(state.characters.map((c) => c.id));
  const participants = new Set(input.participantIds);

  // Step 1: validate tags in order.
  const evidence: ReportEvidence[] = [];
  const seen = new Set<string>();
  for (const tag of input.tags) {
    const key = JSON.stringify([tag.propositionId, tag.kind, tag.speakerId]);
    let disposition: ReportEvidence["disposition"];
    if (
      !propositionIds.has(tag.propositionId) ||
      !characterIds.has(tag.speakerId) ||
      !participants.has(tag.speakerId)
    ) {
      disposition = "invalid";
    } else if (tag.speakerId === characterId) {
      disposition = "self";
    } else if (seen.has(key)) {
      disposition = "duplicate";
    } else {
      const fact = factOf(state, tag.propositionId);
      const claimed =
        tag.kind === "demonstrated_true" ? true : tag.kind === "demonstrated_false" ? false : null;
      disposition =
        claimed !== null && fact !== null && fact !== claimed ? "rejected_by_fact" : "applied";
    }
    seen.add(key);
    evidence.push({
      propositionId: tag.propositionId,
      kind: tag.kind,
      speakerId: tag.speakerId,
      disposition,
    });
  }

  const hadBeliefs = Object.hasOwn(state.beliefs, characterId);
  const beliefs: Record<string, number> = state.beliefs[characterId] ?? {};
  state.beliefs[characterId] = beliefs;
  const touched = new Map<string, number>(); // propositionId -> score before resolution (insertion order)
  const touch = (propositionId: string) => {
    if (!touched.has(propositionId)) touched.set(propositionId, beliefs[propositionId] ?? 0);
  };

  // Step 2: beliefs.
  for (const [i, tag] of input.tags.entries()) {
    if (evidence[i]?.disposition !== "applied") continue;
    touch(tag.propositionId);
    beliefs[tag.propositionId] = clamp(
      (beliefs[tag.propositionId] ?? 0) + deltaFor(state, characterId, tag),
    );
  }

  // Steps 3 and 5: visible-fact clamp.
  const visibleClamp = () => {
    for (const v of state.visibility) {
      if (v.characterId !== characterId) continue;
      const fact = factOf(state, v.propositionId);
      if (fact === null) continue;
      touch(v.propositionId);
      beliefs[v.propositionId] = fact ? SCORE_MAX : SCORE_MIN;
    }
  };
  visibleClamp();

  // Step 4: fact rules to fixpoint.
  const rules: FactRule[] = [...state.factRules].sort(byPriorityThenId);
  const fired = new Set<string>();
  const factChanges: FactChange[] = [];
  for (let progress = true; progress; ) {
    progress = false;
    for (const rule of rules) {
      if (fired.has(rule.id)) continue;
      if (!evaluateConditions(state, rule.when)) continue;
      const before = factOf(state, rule.set.propositionId);
      if (before === rule.set.value) continue;
      state.facts[rule.set.propositionId] = rule.set.value;
      fired.add(rule.id);
      factChanges.push({
        propositionId: rule.set.propositionId,
        before,
        after: rule.set.value,
        ruleId: rule.id,
      });
      progress = true;
      break;
    }
  }

  // Step 5.
  visibleClamp();

  // Step 6: objectives.
  let outcome: Outcome | null = null;
  for (const o of [...state.objectives].sort(byPriorityThenId)) {
    if (evaluateConditions(state, o.when)) {
      outcome = { objectiveId: o.id, outcome: o.outcome, description: o.description };
      state.gameStatus = o.outcome === "win" ? "won" : "lost";
      break;
    }
  }

  if (!hadBeliefs && Object.keys(beliefs).length === 0) delete state.beliefs[characterId];

  const beliefChanges: BeliefChange[] = [];
  for (const [propositionId, before] of touched) {
    const after = beliefs[propositionId] as number;
    if (after !== before) beliefChanges.push({ characterId, propositionId, before, after });
  }

  return {
    state,
    report: { evidence, beliefChanges, factChanges, gameStatus: state.gameStatus, outcome },
  };
}
