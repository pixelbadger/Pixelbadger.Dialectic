import {
  type Dialogue,
  type EndReason,
  type GameState,
  type GameSummary,
  type LlmAdapter,
  LlmError,
  MAX_PLAYER_TURNS,
  type Resolution,
  type ResolutionReport,
  stanceOf,
} from "@dialectic/shared";
import { buildCharacterContext, buildTagContext } from "./context.ts";
import { IncompatibleGameError } from "./db/errors.ts";
import type { DialogueRow, GameDb } from "./db/game-db.ts";
import type { GameStore } from "./db/game-store.ts";
import { resolve } from "./engine/resolve.ts";
import { badRequest, conflict, HttpError, notFound } from "./http-errors.ts";

export interface ServiceOptions {
  store: GameStore;
  llm: LlmAdapter;
  faultInjection?: () => void;
}

type ClosedReason = Exclude<EndReason, null>;

/** Orchestrates GameStore/GameDb, the LLM adapter and the engine. */
export class GameService {
  private store: GameStore;
  private llm: LlmAdapter;
  private faultInjection: (() => void) | undefined;
  private busy = new Set<string>();

  constructor(opts: ServiceOptions) {
    this.store = opts.store;
    this.llm = opts.llm;
    this.faultInjection = opts.faultInjection;
  }

  /** Runs a mutating operation under the per-game mutex (409 busy when one is in flight). */
  async exclusive<T>(gameId: string, fn: () => Promise<T> | T): Promise<T> {
    if (this.busy.has(gameId)) throw conflict("busy", `game "${gameId}" is busy`);
    this.busy.add(gameId);
    try {
      return await fn();
    } finally {
      this.busy.delete(gameId);
    }
  }

  private open(gameId: string): GameDb {
    try {
      return this.store.openGame(gameId);
    } catch (e) {
      if (e instanceof IncompatibleGameError) throw conflict("incompatible_game", e.message);
      throw e;
    }
  }

  // ---- games ----

  listGames(): GameSummary[] {
    return this.store.listGames();
  }

  createGame(templateId: string): GameState {
    const id = this.store.createGame(templateId);
    return this.gameState(id);
  }

  deleteGame(gameId: string): void {
    this.store.deleteGame(gameId);
  }

  gameState(gameId: string): GameState {
    const game = this.open(gameId);
    const meta = game.getMeta();
    const characters = game.getCharacters();
    const player = characters.find((c) => c.isPlayer);
    if (!player) throw new Error("game has no player character");
    const propositions = game.getPropositions();
    const state = game.readEngineState();
    const dialogues = game.listDialogues();
    const open = dialogues.find((d) => d.status === "open" || d.status === "resolving");
    const beliefs: GameState["inspector"]["beliefs"] = {};
    for (const c of characters) {
      if (c.isPlayer) continue;
      const held = state.beliefs[c.id] ?? {};
      beliefs[c.id] = propositions.map((p) => {
        const score = held[p.id] ?? 0;
        return { propositionId: p.id, description: p.description, score, stance: stanceOf(score) };
      });
    }
    return {
      id: gameId,
      templateTitle: meta.templateTitle,
      status: meta.gameStatus,
      ...(meta.gameStatus !== "active" && meta.outcome ? { outcome: meta.outcome } : {}),
      player: { id: player.id, name: player.name },
      characters: characters.filter((c) => !c.isPlayer).map((c) => ({ id: c.id, name: c.name })),
      openDialogueId: open?.id ?? null,
      dialogues: dialogues.map((d) => ({
        id: d.id,
        characterId: d.characterId,
        status: d.status,
        endReason: d.endReason,
        turnCount: game.getTurns(d.id).length,
      })),
      inspector: {
        facts: propositions.map((p) => ({
          propositionId: p.id,
          description: p.description,
          value: p.id in state.facts ? (state.facts[p.id] as boolean) : null,
        })),
        beliefs,
      },
    };
  }

  // ---- dialogues ----

  private dialogueOrThrow(game: GameDb, dialogueId: number): DialogueRow {
    const d = game.getDialogue(dialogueId);
    if (!d) throw notFound(`dialogue ${dialogueId} not found`);
    return d;
  }

  private toDialogue(game: GameDb, d: DialogueRow): Dialogue {
    const out: Dialogue = {
      id: d.id,
      characterId: d.characterId,
      status: d.status,
      endReason: d.endReason,
      lastError: d.lastError,
      turns: game.getTurns(d.id),
    };
    if (d.status === "resolved") {
      const report = game.getStoredResolution(d.id);
      if (report) out.resolution = this.toResolutionDto(game, report);
    }
    return out;
  }

  private toResolutionDto(game: GameDb, report: ResolutionReport): Resolution {
    const desc = new Map(game.getPropositions().map((p) => [p.id, p.description]));
    const d = (id: string) => desc.get(id) ?? id;
    return {
      evidence: report.evidence,
      beliefChanges: report.beliefChanges.map((b) => ({
        ...b,
        description: d(b.propositionId),
        beforeStance: stanceOf(b.before),
        afterStance: stanceOf(b.after),
      })),
      factChanges: report.factChanges.map((f) => ({ ...f, description: d(f.propositionId) })),
      gameStatus: report.gameStatus,
      outcome: report.outcome,
    };
  }

  getDialogue(gameId: string, dialogueId: number): Dialogue {
    const game = this.open(gameId);
    return this.toDialogue(game, this.dialogueOrThrow(game, dialogueId));
  }

  startDialogue(gameId: string, characterId: string): Dialogue {
    const game = this.open(gameId);
    if (game.getMeta().gameStatus !== "active") throw conflict("game_over", "the game is over");
    const character = game.getCharacters().find((c) => c.id === characterId);
    if (!character) throw notFound(`character "${characterId}" not found`);
    if (character.isPlayer)
      throw new HttpError(400, "player_character", "cannot start a dialogue with the player");
    if (game.getOpenDialogue()) throw conflict("dialogue_open", "a dialogue is already open");
    const id = game.createDialogue(characterId);
    return this.toDialogue(game, this.dialogueOrThrow(game, id));
  }

  async playerTurn(gameId: string, dialogueId: number, rawText: string): Promise<Dialogue> {
    const game = this.open(gameId);
    const d = this.dialogueOrThrow(game, dialogueId);
    if (d.status !== "open") throw conflict("dialogue_closed", "the dialogue is not open");
    const player = this.playerOf(game);
    const turns = game.getTurns(d.id);
    if (turns[turns.length - 1]?.speakerId === player)
      throw conflict("awaiting_reply", "waiting for the character's reply; retry instead");
    const text = rawText.trim();
    if (text.length < 1) throw badRequest("text must not be empty");
    game.appendTurn(d.id, player, text);
    return this.requestReply(game, d);
  }

  async retry(gameId: string, dialogueId: number): Promise<Dialogue> {
    const game = this.open(gameId);
    const d = this.dialogueOrThrow(game, dialogueId);
    const turns = game.getTurns(d.id);
    if (d.status !== "open" || turns[turns.length - 1]?.speakerId !== this.playerOf(game))
      throw conflict("nothing_to_retry", "there is no pending player turn to retry");
    return this.requestReply(game, d);
  }

  async end(gameId: string, dialogueId: number): Promise<Dialogue> {
    const game = this.open(gameId);
    const d = this.dialogueOrThrow(game, dialogueId);
    if (d.status === "resolved") throw conflict("dialogue_closed", "the dialogue is already over");
    if (d.status === "open") game.markResolving(d.id, "player");
    return this.resolveDialogue(game, d.id);
  }

  async resolve(gameId: string, dialogueId: number): Promise<Dialogue> {
    const game = this.open(gameId);
    const d = this.dialogueOrThrow(game, dialogueId);
    if (d.status === "open") throw conflict("not_resolving", "the dialogue is still open");
    return this.resolveDialogue(game, d.id);
  }

  // ---- internals ----

  private playerOf(game: GameDb): string {
    const p = game.getCharacters().find((c) => c.isPlayer);
    if (!p) throw new Error("game has no player character");
    return p.id;
  }

  private llmFailure(game: GameDb, dialogueId: number, e: LlmError): HttpError {
    game.recordLlmCall(dialogueId, e.meta);
    game.setLastError(dialogueId, e.message);
    return new HttpError(502, "llm_error", e.message);
  }

  private async requestReply(game: GameDb, d: DialogueRow): Promise<Dialogue> {
    const characters = game.getCharacters();
    const ctx = buildCharacterContext(
      game.readEngineState(),
      characters,
      game.getPropositions(),
      d.characterId,
      game.getTurns(d.id),
    );
    let result: Awaited<ReturnType<LlmAdapter["characterTurn"]>>;
    try {
      result = await this.llm.characterTurn(ctx);
    } catch (e) {
      if (e instanceof LlmError) throw this.llmFailure(game, d.id, e);
      throw e;
    }
    game.recordLlmCall(d.id, result.meta);
    game.appendTurn(d.id, d.characterId, result.reply.line);
    game.setLastError(d.id, null);

    const playerId = this.playerOf(game);
    const playerTurns = game.getTurns(d.id).filter((t) => t.speakerId === playerId).length;
    let reason: ClosedReason | null = null;
    if (result.reply.endsDialogue) reason = "character";
    else if (playerTurns >= MAX_PLAYER_TURNS) reason = "turn_cap";
    if (reason === null) return this.toDialogue(game, this.dialogueOrThrow(game, d.id));
    game.markResolving(d.id, reason);
    return this.resolveDialogue(game, d.id);
  }

  private async resolveDialogue(game: GameDb, dialogueId: number): Promise<Dialogue> {
    const d = this.dialogueOrThrow(game, dialogueId);
    if (d.status === "resolved") return this.toDialogue(game, d);
    if (d.status !== "resolving") throw conflict("not_resolving", "the dialogue is not resolving");
    const characters = game.getCharacters();
    const playerId = this.playerOf(game);
    const participants = characters.filter((c) => c.id === playerId || c.id === d.characterId);
    const tagCtx = buildTagContext(game.getPropositions(), participants, game.getTurns(d.id));
    let tagged: Awaited<ReturnType<LlmAdapter["tagEvidence"]>>;
    try {
      tagged = await this.llm.tagEvidence(tagCtx);
    } catch (e) {
      if (e instanceof LlmError) throw this.llmFailure(game, d.id, e);
      throw e;
    }
    game.recordLlmCall(d.id, tagged.meta);
    const input = {
      state: game.readEngineState(),
      characterId: d.characterId,
      participantIds: [playerId, d.characterId],
      tags: tagged.tags,
    };
    const result = resolve(input);
    try {
      game.applyResolution(
        d.id,
        input,
        result,
        this.faultInjection ? { faultInjection: this.faultInjection } : undefined,
      );
    } catch (e) {
      game.setLastError(d.id, e instanceof Error ? e.message : String(e));
      throw e;
    }
    return this.toDialogue(game, this.dialogueOrThrow(game, d.id));
  }
}
