import {
  type Condition,
  DEFAULT_EVIDENCE_WEIGHTS,
  type EngineState,
  type Template,
  TemplateSchema,
} from "@dialectic/shared";

export interface TemplateIssue {
  path: string;
  message: string;
}

/** Thrown when a template fails structural or referential validation. */
export class TemplateError extends Error {
  issues: TemplateIssue[];

  constructor(issues: TemplateIssue[], prefix?: string) {
    const lines = issues.map((i) => `${i.path}: ${i.message}`).join("\n");
    super(prefix ? `${prefix}\n${lines}` : lines);
    this.name = "TemplateError";
    this.issues = issues;
  }
}

function zodPath(path: PropertyKey[]): string {
  let out = "";
  for (const seg of path) {
    out += typeof seg === "number" ? `[${seg}]` : out ? `.${String(seg)}` : String(seg);
  }
  return out || "(root)";
}

/** Parses and referentially checks a template. Throws TemplateError with path-specific issues. */
export function compileTemplate(json: unknown): Template {
  const parsed = TemplateSchema.safeParse(json);
  if (!parsed.success) {
    throw new TemplateError(
      parsed.error.issues.map((i) => ({ path: zodPath(i.path), message: i.message })),
    );
  }
  const t = parsed.data;
  const issues: TemplateIssue[] = [];
  const add = (path: string, message: string) => issues.push({ path, message });

  const checkDuplicates = (list: { id: string }[], name: string) => {
    const seen = new Set<string>();
    list.forEach((item, i) => {
      if (seen.has(item.id)) add(`${name}[${i}].id`, `duplicate id "${item.id}"`);
      seen.add(item.id);
    });
  };
  checkDuplicates(t.propositions, "propositions");
  checkDuplicates(t.characters, "characters");
  checkDuplicates(t.factRules, "factRules");
  checkDuplicates(t.objectives, "objectives");

  const props = new Set(t.propositions.map((p) => p.id));
  const chars = new Map(t.characters.map((c) => [c.id, c]));

  const checkProp = (path: string, id: string) => {
    if (!props.has(id)) add(path, `unknown proposition "${id}"`);
  };
  const checkChar = (path: string, id: string) => {
    if (!chars.has(id)) add(path, `unknown character "${id}"`);
  };
  const checkNpc = (path: string, id: string) => {
    const c = chars.get(id);
    if (!c) add(path, `unknown character "${id}"`);
    else if (c.isPlayer)
      add(
        path,
        `character "${id}" is the player character; only non-player characters may be used here`,
      );
  };

  const players = t.characters.filter((c) => c.isPlayer).length;
  if (players !== 1) add("characters", `expected exactly 1 player character, found ${players}`);
  if (t.characters.length - players < 1)
    add("characters", "expected at least 1 non-player character");

  const checkConditions = (base: string, when: Condition[], factsOnly: boolean) => {
    when.forEach((c, i) => {
      const p = `${base}[${i}]`;
      checkProp(`${p}.propositionId`, c.propositionId);
      if (c.type === "belief") {
        if (factsOnly) add(`${p}.type`, "objectives may only reference facts, not beliefs");
        checkChar(`${p}.characterId`, c.characterId);
      }
    });
  };

  const factSeen = new Set<string>();
  t.facts.forEach((f, i) => {
    checkProp(`facts[${i}].propositionId`, f.propositionId);
    if (factSeen.has(f.propositionId))
      add(`facts[${i}].propositionId`, `duplicate fact for proposition "${f.propositionId}"`);
    factSeen.add(f.propositionId);
  });
  const visSeen = new Set<string>();
  t.visibility.forEach((v, i) => {
    checkChar(`visibility[${i}].characterId`, v.characterId);
    checkProp(`visibility[${i}].propositionId`, v.propositionId);
    const key = `${v.characterId}\u0000${v.propositionId}`;
    if (visSeen.has(key))
      add(`visibility[${i}]`, `duplicate visibility for "${v.characterId}" / "${v.propositionId}"`);
    visSeen.add(key);
  });
  const beliefSeen = new Set<string>();
  t.initialBeliefs.forEach((b, i) => {
    checkNpc(`initialBeliefs[${i}].characterId`, b.characterId);
    checkProp(`initialBeliefs[${i}].propositionId`, b.propositionId);
    const key = `${b.characterId}\u0000${b.propositionId}`;
    if (beliefSeen.has(key))
      add(
        `initialBeliefs[${i}]`,
        `duplicate initial belief for "${b.characterId}" / "${b.propositionId}"`,
      );
    beliefSeen.add(key);
  });
  t.beliefRules.forEach((r, i) => {
    checkNpc(`beliefRules[${i}].characterId`, r.characterId);
    checkProp(`beliefRules[${i}].propositionId`, r.propositionId);
    if (r.speakerId !== undefined) checkChar(`beliefRules[${i}].speakerId`, r.speakerId);
  });
  t.factRules.forEach((r, i) => {
    checkConditions(`factRules[${i}].when`, r.when, false);
    checkProp(`factRules[${i}].set.propositionId`, r.set.propositionId);
  });
  t.objectives.forEach((o, i) => {
    if (o.when.length === 0)
      add(`objectives[${i}].when`, "objective must have at least one condition");
    checkConditions(`objectives[${i}].when`, o.when, true);
  });

  if (issues.length > 0) throw new TemplateError(issues);
  return t;
}

/** Initial engine state of a compiled template. */
export function templateToEngineState(t: Template): EngineState {
  const facts: Record<string, boolean> = {};
  for (const f of t.facts) facts[f.propositionId] = f.value;
  const beliefs: Record<string, Record<string, number>> = {};
  for (const b of t.initialBeliefs) {
    const row = beliefs[b.characterId] ?? {};
    row[b.propositionId] = b.score;
    beliefs[b.characterId] = row;
  }
  const state: EngineState = {
    gameStatus: "active",
    propositions: t.propositions,
    characters: t.characters.map((c) => ({
      id: c.id,
      name: c.name,
      isPlayer: c.isPlayer,
      evidenceWeights: c.evidenceWeights ?? { ...DEFAULT_EVIDENCE_WEIGHTS },
    })),
    facts,
    visibility: t.visibility,
    beliefs,
    beliefRules: t.beliefRules,
    factRules: t.factRules,
    objectives: t.objectives,
  };
  return structuredClone(state);
}
