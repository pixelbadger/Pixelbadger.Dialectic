import type { DatabaseSync } from "node:sqlite";
import type {
  Condition,
  DialogueStatus,
  EndReason,
  EngineState,
  EvidenceTag,
  GameStatus,
  LlmCallMeta,
  Outcome,
  ResolutionInput,
  ResolutionReport,
  ResolutionResult,
  Turn,
} from "@dialectic/shared";

export type Clock = () => string;
export const isoClock: Clock = () => new Date().toISOString();

export interface GameMeta {
  schemaVersion: number;
  templateId: string;
  templateTitle: string;
  gameStatus: GameStatus;
  outcome: Outcome | null;
  createdAt: string;
}

export interface CharacterRow {
  id: string;
  name: string;
  persona: string;
  isPlayer: boolean;
  openingLine: string | null;
}

export interface DialogueRow {
  id: number;
  characterId: string;
  status: DialogueStatus;
  endReason: Exclude<EndReason, null> | null;
  lastError: string | null;
  startedAt: string;
  endedAt: string | null;
}

type Row = Record<string, string | number | null>;

/** Typed access to one game database. All multi-statement writes run in transactions. */
export class GameDb {
  readonly db: DatabaseSync;
  private clock: Clock;

  constructor(db: DatabaseSync, clock: Clock = isoClock) {
    this.db = db;
    this.clock = clock;
  }

  close(): void {
    this.db.close();
  }

  private all(sql: string, ...params: (string | number | null)[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }

  private get(sql: string, ...params: (string | number | null)[]): Row | undefined {
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }

  private run(sql: string, ...params: (string | number | null)[]): void {
    this.db.prepare(sql).run(...params);
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private metaValue(key: string): string | null {
    const row = this.get("SELECT value FROM meta WHERE key = ?", key);
    return row ? (row.value as string) : null;
  }

  private setMeta(key: string, value: string | null): void {
    if (value === null) this.run("DELETE FROM meta WHERE key = ?", key);
    else
      this.run(
        "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        key,
        value,
      );
  }

  setCreatedAt(iso: string): void {
    this.setMeta("created_at", iso);
  }

  getMeta(): GameMeta {
    const objectiveId = this.metaValue("outcome_objective_id");
    let outcome: Outcome | null = null;
    if (objectiveId !== null) {
      const o = this.get(
        "SELECT id, outcome, description FROM objectives WHERE id = ?",
        objectiveId,
      );
      if (o) {
        outcome = {
          objectiveId: o.id as string,
          outcome: o.outcome as "win" | "lose",
          description: o.description as string,
        };
      }
    }
    return {
      schemaVersion: Number(this.metaValue("schema_version")),
      templateId: this.metaValue("template_id") ?? "",
      templateTitle: this.metaValue("template_title") ?? "",
      gameStatus: (this.metaValue("game_status") ?? "active") as GameStatus,
      outcome,
      createdAt: this.metaValue("created_at") ?? "",
    };
  }

  getCharacters(): CharacterRow[] {
    return this.all("SELECT * FROM characters ORDER BY position").map((r) => ({
      id: r.id as string,
      name: r.name as string,
      persona: r.persona as string,
      isPlayer: r.is_player === 1,
      openingLine: (r.opening_line as string | null) ?? null,
    }));
  }

  getPropositions(): { id: string; description: string }[] {
    return this.all("SELECT id, description FROM propositions ORDER BY position").map((r) => ({
      id: r.id as string,
      description: r.description as string,
    }));
  }

  /** Reads the full engine state (same shape and ordering as `templateToEngineState`). */
  readEngineState(): EngineState {
    const facts: Record<string, boolean> = {};
    for (const r of this.all("SELECT proposition_id, value FROM facts ORDER BY proposition_id"))
      facts[r.proposition_id as string] = r.value === 1;
    const beliefs: Record<string, Record<string, number>> = {};
    for (const r of this.all(
      "SELECT character_id, proposition_id, score FROM beliefs ORDER BY character_id, proposition_id",
    )) {
      const row = beliefs[r.character_id as string] ?? {};
      row[r.proposition_id as string] = r.score as number;
      beliefs[r.character_id as string] = row;
    }
    const whenOf = (r: Row) => JSON.parse(r.when_json as string) as Condition[];
    return {
      gameStatus: this.getMeta().gameStatus,
      propositions: this.getPropositions(),
      characters: this.all("SELECT * FROM characters ORDER BY position").map((r) => ({
        id: r.id as string,
        name: r.name as string,
        isPlayer: r.is_player === 1,
        evidenceWeights: {
          asserted: r.weight_asserted as number,
          demonstrated: r.weight_demonstrated as number,
        },
      })),
      facts,
      visibility: this.all(
        "SELECT character_id, proposition_id FROM visibility ORDER BY position",
      ).map((r) => ({
        characterId: r.character_id as string,
        propositionId: r.proposition_id as string,
      })),
      beliefs,
      beliefRules: this.all("SELECT * FROM belief_rules ORDER BY id").map((r) => ({
        characterId: r.character_id as string,
        propositionId: r.proposition_id as string,
        kind: r.kind as EvidenceTag["kind"],
        ...(r.speaker_id !== null ? { speakerId: r.speaker_id as string } : {}),
        delta: r.delta as number,
      })),
      factRules: this.all("SELECT * FROM fact_rules ORDER BY position").map((r) => ({
        id: r.id as string,
        priority: r.priority as number,
        when: whenOf(r),
        set: { propositionId: r.set_proposition_id as string, value: r.set_value === 1 },
      })),
      objectives: this.all("SELECT * FROM objectives ORDER BY position").map((r) => ({
        id: r.id as string,
        outcome: r.outcome as "win" | "lose",
        priority: r.priority as number,
        description: r.description as string,
        when: whenOf(r),
      })),
    };
  }

  private dialogueRow(r: Row): DialogueRow {
    return {
      id: r.id as number,
      characterId: r.character_id as string,
      status: r.status as DialogueStatus,
      endReason: (r.end_reason as DialogueRow["endReason"]) ?? null,
      lastError: (r.last_error as string | null) ?? null,
      startedAt: r.started_at as string,
      endedAt: (r.ended_at as string | null) ?? null,
    };
  }

  /** Creates an open dialogue; the character's opening line (if any) becomes turn 1. */
  createDialogue(characterId: string): number {
    const character = this.getCharacters().find((c) => c.id === characterId);
    if (!character) throw new Error(`unknown character "${characterId}"`);
    if (character.isPlayer) throw new Error(`character "${characterId}" is the player character`);
    return this.transaction(() => {
      const now = this.clock();
      const res = this.db
        .prepare("INSERT INTO dialogues (character_id, status, started_at) VALUES (?, 'open', ?)")
        .run(characterId, now);
      const id = Number(res.lastInsertRowid);
      if (character.openingLine !== null) {
        this.run(
          "INSERT INTO turns (dialogue_id, seq, speaker_id, text, created_at) VALUES (?, 1, ?, ?, ?)",
          id,
          characterId,
          character.openingLine,
          now,
        );
      }
      return id;
    });
  }

  getDialogue(id: number): DialogueRow | null {
    const r = this.get("SELECT * FROM dialogues WHERE id = ?", id);
    return r ? this.dialogueRow(r) : null;
  }

  listDialogues(): DialogueRow[] {
    return this.all("SELECT * FROM dialogues ORDER BY id").map((r) => this.dialogueRow(r));
  }

  /** The dialogue that is open or resolving, if any. */
  getOpenDialogue(): DialogueRow | null {
    const r = this.get(
      "SELECT * FROM dialogues WHERE status IN ('open', 'resolving') ORDER BY id LIMIT 1",
    );
    return r ? this.dialogueRow(r) : null;
  }

  getTurns(dialogueId: number): Turn[] {
    return this.all(
      "SELECT seq, speaker_id, text FROM turns WHERE dialogue_id = ? ORDER BY seq",
      dialogueId,
    ).map((r) => ({
      seq: r.seq as number,
      speakerId: r.speaker_id as string,
      text: r.text as string,
    }));
  }

  /** Appends a turn and returns its seq. */
  appendTurn(dialogueId: number, speakerId: string, text: string): number {
    return this.transaction(() => {
      const row = this.get(
        "SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM turns WHERE dialogue_id = ?",
        dialogueId,
      );
      const seq = row?.next as number;
      this.run(
        "INSERT INTO turns (dialogue_id, seq, speaker_id, text, created_at) VALUES (?, ?, ?, ?, ?)",
        dialogueId,
        seq,
        speakerId,
        text,
        this.clock(),
      );
      return seq;
    });
  }

  setLastError(dialogueId: number, message: string | null): void {
    this.run("UPDATE dialogues SET last_error = ? WHERE id = ?", message, dialogueId);
  }

  markResolving(dialogueId: number, endReason: Exclude<EndReason, null>): void {
    this.run(
      "UPDATE dialogues SET status = 'resolving', end_reason = ? WHERE id = ?",
      endReason,
      dialogueId,
    );
  }

  recordLlmCall(dialogueId: number | null, meta: LlmCallMeta): void {
    this.run(
      "INSERT INTO llm_calls (dialogue_id, kind, model, ok, error, cost_usd, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      dialogueId,
      meta.kind,
      meta.model,
      meta.ok ? 1 : 0,
      meta.error,
      meta.costUsd,
      Math.round(meta.durationMs),
      this.clock(),
    );
  }

  llmSpendUsd(): number {
    const r = this.get("SELECT COALESCE(SUM(cost_usd), 0) AS total FROM llm_calls");
    return r?.total as number;
  }

  /**
   * Persists a resolution in ONE transaction. `opts.faultInjection` runs after ALL writes and
   * immediately before commit (test seam); if it throws, everything rolls back and the error propagates.
   */
  applyResolution(
    dialogueId: number,
    _input: ResolutionInput,
    result: ResolutionResult,
    opts?: { faultInjection?: () => void },
  ): void {
    const { report, state } = result;
    this.transaction(() => {
      const dialogue = this.getDialogue(dialogueId);
      if (!dialogue) throw new Error(`unknown dialogue ${dialogueId}`);
      report.evidence.forEach((e, i) => {
        this.run(
          "INSERT INTO evidence (dialogue_id, seq, proposition_id, kind, speaker_id, disposition) VALUES (?, ?, ?, ?, ?, ?)",
          dialogueId,
          i + 1,
          e.propositionId,
          e.kind,
          e.speakerId,
          e.disposition,
        );
      });
      for (const b of report.beliefChanges)
        this.run(
          "INSERT INTO belief_changes (dialogue_id, character_id, proposition_id, before, after) VALUES (?, ?, ?, ?, ?)",
          dialogueId,
          b.characterId,
          b.propositionId,
          b.before,
          b.after,
        );
      for (const f of report.factChanges) {
        this.run(
          "INSERT INTO fact_changes (dialogue_id, proposition_id, before, after, rule_id) VALUES (?, ?, ?, ?, ?)",
          dialogueId,
          f.propositionId,
          f.before === null ? null : f.before ? 1 : 0,
          f.after ? 1 : 0,
          f.ruleId,
        );
        this.run(
          "INSERT INTO facts (proposition_id, value, source) VALUES (?, ?, ?) ON CONFLICT(proposition_id) DO UPDATE SET value = excluded.value, source = excluded.source",
          f.propositionId,
          f.after ? 1 : 0,
          `rule:${f.ruleId}`,
        );
      }
      for (const [characterId, scores] of Object.entries(state.beliefs))
        for (const [propositionId, score] of Object.entries(scores))
          this.run(
            "INSERT INTO beliefs (character_id, proposition_id, score) VALUES (?, ?, ?) ON CONFLICT(character_id, proposition_id) DO UPDATE SET score = excluded.score",
            characterId,
            propositionId,
            score,
          );

      this.setMeta("game_status", report.gameStatus);
      this.setMeta("outcome_objective_id", report.outcome?.objectiveId ?? null);
      this.run(
        "UPDATE dialogues SET status = 'resolved', ended_at = ?, last_error = NULL, resolved_game_status = ?, resolved_outcome_objective_id = ? WHERE id = ?",
        this.clock(),
        report.gameStatus,
        report.outcome?.objectiveId ?? null,
        dialogueId,
      );

      // Test seam: must stay the last statement so a failure here proves every write rolls back.
      opts?.faultInjection?.();
    });
  }

  /** The stored resolution of a resolved dialogue, or null. gameStatus/outcome are as at that dialogue's resolution. */
  getStoredResolution(dialogueId: number): ResolutionReport | null {
    const d = this.getDialogue(dialogueId);
    if (d?.status !== "resolved") return null;
    const row = this.get(
      "SELECT resolved_game_status, resolved_outcome_objective_id FROM dialogues WHERE id = ?",
      dialogueId,
    );
    const status = ((row?.resolved_game_status as string | null) ?? "active") as GameStatus;
    const objectiveId = (row?.resolved_outcome_objective_id as string | null) ?? null;
    let outcome: Outcome | null = null;
    if (objectiveId !== null) {
      const o = this.get(
        "SELECT id, outcome, description FROM objectives WHERE id = ?",
        objectiveId,
      );
      if (o)
        outcome = {
          objectiveId: o.id as string,
          outcome: o.outcome as "win" | "lose",
          description: o.description as string,
        };
    }
    return {
      evidence: this.all(
        "SELECT * FROM evidence WHERE dialogue_id = ? ORDER BY seq",
        dialogueId,
      ).map((r) => ({
        propositionId: r.proposition_id as string,
        kind: r.kind as EvidenceTag["kind"],
        speakerId: r.speaker_id as string,
        disposition: r.disposition as ResolutionReport["evidence"][number]["disposition"],
      })),
      beliefChanges: this.all(
        "SELECT * FROM belief_changes WHERE dialogue_id = ? ORDER BY id",
        dialogueId,
      ).map((r) => ({
        characterId: r.character_id as string,
        propositionId: r.proposition_id as string,
        before: r.before as number,
        after: r.after as number,
      })),
      factChanges: this.all(
        "SELECT * FROM fact_changes WHERE dialogue_id = ? ORDER BY id",
        dialogueId,
      ).map((r) => ({
        propositionId: r.proposition_id as string,
        before: r.before === null ? null : r.before === 1,
        after: r.after === 1,
        ruleId: r.rule_id as string,
      })),
      gameStatus: status,
      outcome,
    };
  }

  /** Stored evidence of resolved dialogues in dialogue order, for replay. Participants are the player and the NPC. */
  getResolvedDialogueTags(): {
    characterId: string;
    participantIds: string[];
    tags: EvidenceTag[];
  }[] {
    const player = this.getCharacters().find((c) => c.isPlayer);
    return this.all(
      "SELECT id, character_id FROM dialogues WHERE status = 'resolved' ORDER BY id",
    ).map((d) => ({
      characterId: d.character_id as string,
      participantIds: player ? [player.id, d.character_id as string] : [d.character_id as string],
      tags: this.all(
        "SELECT proposition_id, kind, speaker_id FROM evidence WHERE dialogue_id = ? ORDER BY seq",
        d.id as number,
      ).map((r) => ({
        propositionId: r.proposition_id as string,
        kind: r.kind as EvidenceTag["kind"],
        speakerId: r.speaker_id as string,
      })),
    }));
  }
}
