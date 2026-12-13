import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EvidenceTag } from "@dialectic/shared";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { fixtureTemplate } from "../__fixtures__/fixture-template.ts";
import { replay } from "../engine/replay.ts";
import { resolve } from "../engine/resolve.ts";
import { writeTemplateDb } from "../templates/build.ts";
import { templateToEngineState } from "../templates/compile.ts";
import { GameNotFoundError, IncompatibleGameError, TemplateNotFoundError } from "./errors.ts";
import type { GameDb } from "./game-db.ts";
import { GameStore } from "./game-store.ts";

let root: string;
let store: GameStore;
let tick = 0;
const clock = () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)).toISOString();

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dialectic-db-"));
  tick = 0;
  writeTemplateDb(fixtureTemplate(), "sha", join(root, "fixture.sqlite"));
  store = new GameStore({ dataDir: join(root, "data"), buildDir: root, clock });
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const tag = (
  propositionId: string,
  kind: EvidenceTag["kind"],
  speakerId = "hero",
): EvidenceTag => ({
  propositionId,
  kind,
  speakerId,
});

/** Runs the engine for a fresh dialogue with `characterId` and persists it. */
function playDialogue(
  game: GameDb,
  characterId: string,
  tags: EvidenceTag[],
  opts?: { faultInjection?: () => void },
) {
  const id = game.createDialogue(characterId);
  game.markResolving(id, "player");
  const input = {
    state: game.readEngineState(),
    characterId,
    participantIds: ["hero", characterId],
    tags,
  };
  const result = resolve(input);
  game.applyResolution(id, input, result, opts);
  return { id, result };
}

describe("GameStore", () => {
  test("create, list (newest first), open, delete", () => {
    const a = store.createGame("fixture");
    const b = store.createGame("fixture");
    expect(existsSync(join(root, "data", "games", `${a}.sqlite`))).toBe(true);
    const list = store.listGames();
    expect(list.map((g) => g.id)).toEqual([b, a]);
    expect(list[0]).toEqual({
      id: b,
      templateTitle: "Fixture",
      status: "active",
      createdAt: "2026-01-01T00:00:01.000Z",
      dialogueCount: 0,
    });
    const game = store.openGame(a);
    expect(store.openGame(a)).toBe(game); // cached
    expect(game.getMeta()).toMatchObject({
      templateId: "fixture",
      gameStatus: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    store.deleteGame(a);
    expect(existsSync(join(root, "data", "games", `${a}.sqlite`))).toBe(false);
    expect(store.listGames().map((g) => g.id)).toEqual([b]);
    expect(() => store.openGame(a)).toThrow(GameNotFoundError);
    expect(() => store.deleteGame(a)).toThrow(GameNotFoundError);
  });

  test("games are independent copies of the template", () => {
    const a = store.createGame("fixture");
    const b = store.createGame("fixture");
    playDialogue(store.openGame(a), "guard", [tag("player_is_honest", "asserted_true")]);
    expect(store.openGame(a).getMeta().gameStatus).toBe("won");
    expect(store.openGame(b).getMeta().gameStatus).toBe("active");
    expect(store.openGame(b).listDialogues()).toEqual([]);
    expect(store.listGames().find((g) => g.id === a)).toMatchObject({
      status: "won",
      dialogueCount: 1,
    });
  });

  test("unknown template and unknown/invalid ids", () => {
    expect(() => store.createGame("nope")).toThrow(TemplateNotFoundError);
    expect(() => store.createGame("../fixture")).toThrow(TemplateNotFoundError);
    expect(() => store.openGame("00000000-0000-4000-8000-000000000000")).toThrow(GameNotFoundError);
    expect(() => store.openGame("../../etc/passwd")).toThrow(GameNotFoundError);
  });

  test("schema_version mismatch is incompatible: listed, cannot be opened, can be deleted", () => {
    const id = store.createGame("fixture");
    store.close();
    const path = join(root, "data", "games", `${id}.sqlite`);
    const raw = new DatabaseSync(path);
    raw.exec("UPDATE meta SET value='99' WHERE key='schema_version'");
    raw.close();
    store = new GameStore({ dataDir: join(root, "data"), buildDir: root, clock });
    expect(store.listGames()).toEqual([
      { id, templateTitle: "", status: "incompatible", createdAt: "", dialogueCount: 0 },
    ]);
    expect(() => store.openGame(id)).toThrow(IncompatibleGameError);
    store.deleteGame(id);
    expect(store.listGames()).toEqual([]);
  });

  test("an unreadable file is listed as incompatible", () => {
    const id = store.createGame("fixture");
    store.close();
    const raw = new DatabaseSync(join(root, "data", "games", `${id}.sqlite`));
    raw.exec("DROP TABLE meta");
    raw.close();
    store = new GameStore({ dataDir: join(root, "data"), buildDir: root, clock });
    expect(store.listGames()[0]?.status).toBe("incompatible");
  });

  test("state persists across a new store instance on the same data dir", () => {
    const id = store.createGame("fixture");
    playDialogue(store.openGame(id), "guard", [tag("player_has_key", "asserted_true")]);
    store.close();
    store = new GameStore({ dataDir: join(root, "data"), buildDir: root, clock });
    expect(store.openGame(id).readEngineState().beliefs.guard?.player_has_key).toBe(20);
  });
});

describe("GameDb dialogues", () => {
  test("createDialogue inserts the opening line as turn 1; turns append in order", () => {
    const game = store.openGame(store.createGame("fixture"));
    const id = game.createDialogue("guard");
    expect(game.getTurns(id)).toEqual([
      { seq: 1, speakerId: "guard", text: "Halt! Who goes there?" },
    ]);
    expect(game.appendTurn(id, "hero", "Hello")).toBe(2);
    expect(game.appendTurn(id, "guard", "Go on")).toBe(3);
    expect(game.getTurns(id).map((t) => t.seq)).toEqual([1, 2, 3]);
    expect(game.getDialogue(id)).toMatchObject({
      characterId: "guard",
      status: "open",
      endReason: null,
      lastError: null,
      endedAt: null,
    });
    expect(game.getOpenDialogue()?.id).toBe(id);
    game.setLastError(id, "boom");
    expect(game.getDialogue(id)?.lastError).toBe("boom");
    game.setLastError(id, null);
    game.markResolving(id, "turn_cap");
    expect(game.getDialogue(id)).toMatchObject({ status: "resolving", endReason: "turn_cap" });
    expect(game.getOpenDialogue()?.id).toBe(id);
    const cook = game.createDialogue("cook");
    expect(game.getTurns(cook)).toEqual([]);
    expect(game.appendTurn(cook, "hero", "hi")).toBe(1);
  });

  test("createDialogue rejects unknown and player characters", () => {
    const game = store.openGame(store.createGame("fixture"));
    expect(() => game.createDialogue("nobody")).toThrow();
    expect(() => game.createDialogue("hero")).toThrow();
  });

  test("llm calls are recorded and summed", () => {
    const game = store.openGame(store.createGame("fixture"));
    const id = game.createDialogue("guard");
    game.recordLlmCall(id, {
      kind: "turn",
      model: "m1",
      ok: true,
      error: null,
      costUsd: 0.01,
      durationMs: 1200.4,
    });
    game.recordLlmCall(id, {
      kind: "tag",
      model: "m2",
      ok: false,
      error: "timeout",
      costUsd: null,
      durationMs: 90000,
    });
    game.recordLlmCall(id, {
      kind: "tag",
      model: "m2",
      ok: true,
      error: null,
      costUsd: 0.005,
      durationMs: 800,
    });
    expect(game.llmSpendUsd()).toBeCloseTo(0.015, 10);
    expect(
      game.db.prepare("SELECT model, ok, error, duration_ms FROM llm_calls ORDER BY id").all(),
    ).toEqual([
      { model: "m1", ok: 1, error: null, duration_ms: 1200 },
      { model: "m2", ok: 0, error: "timeout", duration_ms: 90000 },
      { model: "m2", ok: 1, error: null, duration_ms: 800 },
    ]);
  });
});

describe("applyResolution", () => {
  test("persists evidence, changes, beliefs, facts, status and game outcome", () => {
    const game = store.openGame(store.createGame("fixture"));
    const { id, result } = playDialogue(game, "guard", [
      tag("player_is_honest", "asserted_true"),
      tag("player_is_honest", "asserted_true"),
      tag("door_is_open", "demonstrated_true"),
    ]);
    expect(game.getDialogue(id)).toMatchObject({ status: "resolved", endReason: "player" });
    expect(game.getDialogue(id)?.endedAt).not.toBeNull();
    expect(game.getMeta()).toMatchObject({
      gameStatus: "won",
      outcome: { objectiveId: "win_door", outcome: "win", description: "The door is open" },
    });
    expect(game.getStoredResolution(id)).toEqual(result.report);
    expect(game.getStoredResolution(id)?.evidence.map((e) => e.disposition)).toEqual([
      "applied",
      "duplicate",
      "rejected_by_fact",
    ]);
    expect(game.readEngineState()).toEqual(result.state);
    expect(
      game.db.prepare("SELECT value, source FROM facts WHERE proposition_id='door_is_open'").get(),
    ).toEqual({ value: 1, source: "rule:open_rule" });
    expect(
      game.db
        .prepare("SELECT value, source FROM facts WHERE proposition_id='player_has_key'")
        .get(),
    ).toEqual({ value: 1, source: "template" });
  });

  test("getStoredResolution is null for unresolved or unknown dialogues", () => {
    const game = store.openGame(store.createGame("fixture"));
    const id = game.createDialogue("guard");
    expect(game.getStoredResolution(id)).toBeNull();
    expect(game.getStoredResolution(999)).toBeNull();
  });

  test("atomicity: an injected failure leaves no partial writes", () => {
    const game = store.openGame(store.createGame("fixture"));
    const id = game.createDialogue("guard");
    game.markResolving(id, "player");
    const before = game.readEngineState();
    const input = {
      state: before,
      characterId: "guard",
      participantIds: ["hero", "guard"],
      tags: [tag("player_is_honest", "asserted_true")],
    };
    const result = resolve(input);
    expect(result.report.factChanges.length).toBeGreaterThan(0);
    let ran = false;
    expect(() =>
      game.applyResolution(id, input, result, {
        faultInjection: () => {
          // writes have already happened inside the transaction
          expect(game.db.prepare("SELECT COUNT(*) AS n FROM evidence").get()).toEqual({ n: 1 });
          ran = true;
          throw new Error("injected");
        },
      }),
    ).toThrow("injected");
    expect(ran).toBe(true);
    for (const t of ["evidence", "belief_changes", "fact_changes"])
      expect(game.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
    expect(game.readEngineState()).toEqual(before);
    expect(game.getMeta().gameStatus).toBe("active");
    expect(game.getDialogue(id)).toMatchObject({ status: "resolving", endedAt: null });
    // and the same resolution can then be applied cleanly
    game.applyResolution(id, input, result);
    expect(game.getDialogue(id)?.status).toBe("resolved");
    expect(game.readEngineState()).toEqual(result.state);
  });
});

describe("replay invariant (AC4)", () => {
  test("replaying stored evidence over the template state reproduces beliefs and facts exactly", () => {
    const game = store.openGame(store.createGame("fixture"));
    playDialogue(game, "cook", [
      tag("player_has_key", "asserted_true"),
      tag("player_is_honest", "demonstrated_false"),
      tag("bogus", "asserted_true"),
    ]);
    playDialogue(game, "guard", [
      tag("player_is_honest", "asserted_true", "hero"),
      tag("door_is_open", "demonstrated_true"),
      tag("player_has_key", "asserted_true"),
      tag("player_has_key", "asserted_true"),
    ]);
    playDialogue(game, "cook", [
      tag("player_has_key", "asserted_false"),
      tag("guard_is_asleep", "asserted_true", "guard"),
    ]);
    expect(game.listDialogues()).toHaveLength(3);

    const dialogues = game.getResolvedDialogueTags();
    expect(dialogues.map((d) => d.characterId)).toEqual(["cook", "guard", "cook"]);
    expect(dialogues[0]?.tags.map((t) => t.propositionId)).toEqual([
      "player_has_key",
      "player_is_honest",
      "bogus",
    ]);
    const replayed = replay(templateToEngineState(fixtureTemplate()), dialogues);
    const live = game.readEngineState();
    expect(replayed).toEqual(live);
    // non-trivial: state actually moved away from the template
    expect(live).not.toEqual(templateToEngineState(fixtureTemplate()));
    expect(live.gameStatus).toBe("won");
    expect(live.beliefs.cook).toBeDefined();
  });

  test("unresolved dialogues are excluded from replay tags", () => {
    const game = store.openGame(store.createGame("fixture"));
    game.createDialogue("guard");
    expect(game.getResolvedDialogueTags()).toEqual([]);
  });
});
