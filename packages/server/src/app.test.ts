import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type CharacterReply,
  type CharacterTurnContext,
  type Dialogue,
  type EvidenceTag,
  type GameState,
  type LlmAdapter,
  type LlmCallMeta,
  MAX_PLAYER_TURNS,
  type TagContext,
} from "@dialectic/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { fixtureTemplate } from "./__fixtures__/fixture-template.ts";
import { buildApp } from "./app.ts";
import { FakeAdapter } from "./llm/fake-adapter.ts";
import { TemplateError } from "./templates/compile.ts";

let root: string;
let apps: FastifyInstance[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dialectic-app-"));
  mkdirSync(join(root, "templates"));
  writeFileSync(join(root, "templates", "fixture.json"), JSON.stringify(fixtureTemplate()));
});

afterEach(async () => {
  for (const a of apps) await a.close().catch(() => {});
  apps = [];
  rmSync(root, { recursive: true, force: true });
});

async function makeApp(
  extra: Partial<Parameters<typeof buildApp>[0]> = {},
): Promise<FastifyInstance> {
  const app = await buildApp({
    dataDir: join(root, "data"),
    templatesDir: join(root, "templates"),
    buildDir: join(root, "build"),
    llm: new FakeAdapter(),
    ...extra,
  });
  apps.push(app);
  return app;
}

async function call(
  app: FastifyInstance,
  method: "GET" | "POST" | "DELETE",
  url: string,
  payload?: unknown,
) {
  const res = await app.inject({
    method,
    url: `/api${url}`,
    ...(payload ? { payload: payload as object } : {}),
  });
  const text = res.body;
  return { status: res.statusCode, body: text ? JSON.parse(text) : null };
}

async function newGame(app: FastifyInstance): Promise<GameState> {
  const r = await call(app, "POST", "/games", { templateId: "fixture" });
  expect(r.status).toBe(201);
  return r.body;
}

async function startDialogue(app: FastifyInstance, gid: string, characterId = "guard") {
  return call(app, "POST", `/games/${gid}/dialogues`, { characterId });
}

const turn = (app: FastifyInstance, gid: string, did: number, text: string) =>
  call(app, "POST", `/games/${gid}/dialogues/${did}/turns`, { text });

function sqliteOf(gid: string): DatabaseSync {
  return new DatabaseSync(join(root, "data", "games", `${gid}.sqlite`));
}

describe("templates and games", () => {
  test("GET /templates", async () => {
    const app = await makeApp();
    const r = await call(app, "GET", "/templates");
    expect(r.status).toBe(200);
    expect(r.body).toEqual([
      { id: "fixture", title: "Fixture", description: "A fixture template" },
    ]);
  });

  test("POST /games creates a game with the expected GameState", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    expect(g.status).toBe("active");
    expect(g.templateTitle).toBe("Fixture");
    expect(g.player).toEqual({ id: "hero", name: "Hero" });
    expect(g.characters).toEqual([
      { id: "guard", name: "Guard" },
      { id: "cook", name: "Cook" },
    ]);
    expect(g.openDialogueId).toBeNull();
    expect(g.outcome).toBeUndefined();
    expect(g.inspector.facts).toHaveLength(6);
    expect(g.inspector.facts.find((f) => f.propositionId === "door_is_open")?.value).toBe(false);
    expect(g.inspector.facts.find((f) => f.propositionId === "guard_is_asleep")?.value).toBeNull();
    expect(Object.keys(g.inspector.beliefs).sort()).toEqual(["cook", "guard"]);
    const asleep = g.inspector.beliefs.guard?.find((b) => b.propositionId === "guard_is_asleep");
    expect(asleep).toMatchObject({ score: -100, stance: "false" });
    expect(g.inspector.beliefs.cook?.every((b) => b.score === 0 && b.stance === "unknown")).toBe(
      true,
    );
  });

  test("POST /games: unknown template 404, bad body 400", async () => {
    const app = await makeApp();
    expect((await call(app, "POST", "/games", { templateId: "nope" })).status).toBe(404);
    const bad = await call(app, "POST", "/games", { templateId: 5 });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("invalid_request");
    expect((await call(app, "POST", "/games", { templateId: "Bad Id" })).body.error.code).toBe(
      "invalid_request",
    );
  });

  test("GET /games lists, GET /games/:id, DELETE, 404s", async () => {
    const app = await makeApp();
    expect((await call(app, "GET", "/games")).body).toEqual([]);
    const g = await newGame(app);
    const list = await call(app, "GET", "/games");
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({
      id: g.id,
      templateTitle: "Fixture",
      status: "active",
      dialogueCount: 0,
    });
    expect((await call(app, "GET", `/games/${g.id}`)).body).toEqual(g);
    const del = await call(app, "DELETE", `/games/${g.id}`);
    expect(del.status).toBe(204);
    expect((await call(app, "GET", `/games/${g.id}`)).status).toBe(404);
    expect((await call(app, "DELETE", `/games/${g.id}`)).status).toBe(404);
    expect((await call(app, "GET", "/games/not-a-uuid")).status).toBe(404);
    const unknown = await call(app, "GET", "/games/00000000-0000-4000-8000-000000000000");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("not_found");
    expect((await call(app, "GET", "/nothing")).status).toBe(404);
  });
});

describe("dialogue lifecycle", () => {
  test("start: opening line, 409 dialogue_open, 404, 400 player, GameState", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const r = await startDialogue(app, g.id);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      characterId: "guard",
      status: "open",
      endReason: null,
      lastError: null,
      turns: [{ seq: 1, speakerId: "guard", text: "Halt! Who goes there?" }],
    });
    expect(r.body.resolution).toBeUndefined();
    const again = await startDialogue(app, g.id, "cook");
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("dialogue_open");
    const state = (await call(app, "GET", `/games/${g.id}`)).body as GameState;
    expect(state.openDialogueId).toBe(r.body.id);
    expect(state.dialogues).toEqual([
      { id: r.body.id, characterId: "guard", status: "open", endReason: null, turnCount: 1 },
    ]);

    const g2 = await newGame(app);
    expect((await startDialogue(app, g2.id, "nobody")).status).toBe(404);
    const p = await startDialogue(app, g2.id, "hero");
    expect(p.status).toBe(400);
    expect(p.body.error.code).toBe("player_character");
    expect((await call(app, "POST", `/games/${g2.id}/dialogues`, {})).status).toBe(400);
    expect((await startDialogue(app, "00000000-0000-4000-8000-000000000000")).status).toBe(404);
  });

  test("GET dialogue and 404s", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const d = (await startDialogue(app, g.id, "cook")).body as Dialogue;
    expect(d.turns).toEqual([]);
    expect((await call(app, "GET", `/games/${g.id}/dialogues/${d.id}`)).body).toEqual(d);
    expect((await call(app, "GET", `/games/${g.id}/dialogues/999`)).status).toBe(404);
    expect((await call(app, "GET", `/games/${g.id}/dialogues/abc`)).status).toBe(404);
  });

  test("turn: persists player turn then reply; validation; trimming", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    const r = await turn(app, g.id, d.id, "  hello there  ");
    expect(r.status).toBe(200);
    expect(r.body.turns).toEqual([
      { seq: 1, speakerId: "guard", text: "Halt! Who goes there?" },
      { seq: 2, speakerId: "hero", text: "hello there" },
      { seq: 3, speakerId: "guard", text: "Guard hears: hello there" },
    ]);
    expect(r.body.status).toBe("open");
    expect((await turn(app, g.id, d.id, "   ")).status).toBe(400);
    expect((await turn(app, g.id, d.id, "x".repeat(1001))).status).toBe(400);
    expect((await turn(app, g.id, d.id, "x".repeat(1000))).status).toBe(200);
    expect((await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/turns`, {})).status).toBe(
      400,
    );
    expect((await turn(app, g.id, 999, "hi")).status).toBe(404);
  });

  test("turn: 502 on #fail-turn keeps one player turn, 409 awaiting_reply, retry recovers", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    const nothing = await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/retry`);
    expect(nothing.status).toBe(409);
    expect(nothing.body.error.code).toBe("nothing_to_retry");

    const fail = await turn(app, g.id, d.id, "hi #fail-turn");
    expect(fail.status).toBe(502);
    expect(fail.body.error.code).toBe("llm_error");
    expect(fail.body.error.message).toBe("fake failure");
    let cur = (await call(app, "GET", `/games/${g.id}/dialogues/${d.id}`)).body as Dialogue;
    expect(cur.lastError).toBe("fake failure");
    expect(cur.turns.filter((t) => t.speakerId === "hero")).toHaveLength(1);

    const waiting = await turn(app, g.id, d.id, "again");
    expect(waiting.status).toBe(409);
    expect(waiting.body.error.code).toBe("awaiting_reply");

    const retry = await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/retry`);
    expect(retry.status).toBe(200);
    cur = retry.body;
    expect(cur.lastError).toBeNull();
    expect(cur.turns.map((t) => t.speakerId)).toEqual(["guard", "hero", "guard"]);

    const db = sqliteOf(g.id);
    const rows = db.prepare("SELECT kind, ok, error, model FROM llm_calls ORDER BY id").all();
    db.close();
    expect(rows).toEqual([
      { kind: "turn", ok: 0, error: "fake failure", model: "fake" },
      { kind: "turn", ok: 1, error: null, model: "fake" },
    ]);
  });

  test("end by character (#end) auto-resolves with a win", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    const r = await turn(
      app,
      g.id,
      d.id,
      "#tag(asserted_true,player_is_honest) #tag(demonstrated_true,player_has_key) #end",
    );
    expect(r.status).toBe(200);
    const dlg = r.body as Dialogue;
    expect(dlg.status).toBe("resolved");
    expect(dlg.endReason).toBe("character");
    expect(dlg.resolution?.evidence.map((e) => e.disposition)).toEqual(["applied", "applied"]);
    expect(dlg.resolution?.beliefChanges[0]).toMatchObject({
      characterId: "guard",
      propositionId: "player_is_honest",
      description: "The player is honest",
      before: 0,
      after: 60,
      beforeStance: "unknown",
      afterStance: "true",
    });
    expect(dlg.resolution?.factChanges.map((f) => [f.propositionId, f.before, f.after])).toEqual([
      ["guard_lets_pass", null, true],
      ["door_is_open", false, true],
    ]);
    expect(dlg.resolution?.factChanges[1]?.description).toBe("The door is open");
    expect(dlg.resolution?.gameStatus).toBe("won");
    expect(dlg.resolution?.outcome).toEqual({
      objectiveId: "win_door",
      outcome: "win",
      description: "The door is open",
    });
    const state = (await call(app, "GET", `/games/${g.id}`)).body as GameState;
    expect(state.status).toBe("won");
    expect(state.outcome).toMatchObject({ objectiveId: "win_door" });
    expect(state.openDialogueId).toBeNull();
    expect(state.inspector.facts.find((f) => f.propositionId === "door_is_open")?.value).toBe(true);

    // game over / closed dialogue
    const over = await startDialogue(app, g.id);
    expect(over.status).toBe(409);
    expect(over.body.error.code).toBe("game_over");
    const closed = await turn(app, g.id, d.id, "more");
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe("dialogue_closed");
    // /end on a resolved dialogue is idempotent: 200 with the stored resolution (same as /resolve)
    const endAgain = await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/end`);
    expect(endAgain.status).toBe(200);
    expect(endAgain.body).toEqual(dlg);
    expect((await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/resolve`)).body).toEqual(dlg);
    expect(
      (await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/retry`)).body.error.code,
    ).toBe("nothing_to_retry");
    // GET returns the stored resolution
    expect((await call(app, "GET", `/games/${g.id}/dialogues/${d.id}`)).body).toEqual(dlg);
  });

  test("end by player (also while awaiting a reply); lost path", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    // alarm path: asserted_false honest => rule alarm via belief false needs <= -50 => demonstrated_false (-100)
    await turn(app, g.id, d.id, "#tag(demonstrated_false,player_is_honest)");
    const failing = await turn(app, g.id, d.id, "pending #fail-turn");
    expect(failing.status).toBe(502);
    const ended = await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/end`);
    expect(ended.status).toBe(200);
    expect(ended.body.status).toBe("resolved");
    expect(ended.body.endReason).toBe("player");
    expect(ended.body.resolution.gameStatus).toBe("lost");
    expect(ended.body.resolution.outcome.outcome).toBe("lose");
    const state = (await call(app, "GET", `/games/${g.id}`)).body as GameState;
    expect(state.status).toBe("lost");
    expect(state.outcome?.objectiveId).toBe("lose_alarm");
  });

  test("turn cap resolves with end reason turn_cap after the reply", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    let last: { status: number; body: Dialogue } | undefined;
    for (let i = 1; i <= MAX_PLAYER_TURNS; i++) {
      last = await turn(app, g.id, d.id, `line ${i}`);
      expect(last.status).toBe(200);
      if (i < MAX_PLAYER_TURNS) expect(last.body.status).toBe("open");
    }
    expect(last?.body.status).toBe("resolved");
    expect(last?.body.endReason).toBe("turn_cap");
    const turns = last?.body.turns ?? [];
    expect(turns.filter((t) => t.speakerId === "hero")).toHaveLength(MAX_PLAYER_TURNS);
    expect(turns[turns.length - 1]?.speakerId).toBe("guard");
  });

  test("resolve: not_resolving while open; tagging failure keeps resolving; resolve recovers; idempotent", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    const early = await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/resolve`);
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe("not_resolving");

    const fail = await turn(app, g.id, d.id, "#tag(asserted_true,player_is_honest) #fail-tag #end");
    expect(fail.status).toBe(502);
    expect(fail.body.error.code).toBe("llm_error");
    let cur = (await call(app, "GET", `/games/${g.id}/dialogues/${d.id}`)).body as Dialogue;
    expect(cur.status).toBe("resolving");
    expect(cur.endReason).toBe("character");
    expect(cur.lastError).toBe("fake failure");
    expect(cur.resolution).toBeUndefined();
    const st = (await call(app, "GET", `/games/${g.id}`)).body as GameState;
    expect(st.openDialogueId).toBe(d.id);
    expect((await startDialogue(app, g.id, "cook")).body.error.code).toBe("dialogue_open");
    expect((await turn(app, g.id, d.id, "x")).body.error.code).toBe("dialogue_closed");

    const ok = await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/resolve`);
    expect(ok.status).toBe(200);
    cur = ok.body;
    expect(cur.status).toBe("resolved");
    expect(cur.lastError).toBeNull();
    expect(cur.resolution?.beliefChanges[0]?.after).toBe(60);
    const again = await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/resolve`);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(cur);

    const db = sqliteOf(g.id);
    const calls = db.prepare("SELECT kind, ok FROM llm_calls ORDER BY id").all();
    const evidenceCount = db.prepare("SELECT COUNT(*) AS n FROM evidence").get();
    db.close();
    expect(calls).toEqual([
      { kind: "turn", ok: 1 },
      { kind: "tag", ok: 0 },
      { kind: "tag", ok: 1 },
    ]);
    expect(evidenceCount).toEqual({ n: 1 });
  });

  test("end while resolving behaves like resolve", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    expect((await turn(app, g.id, d.id, "#fail-tag #end")).status).toBe(502);
    const r = await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/end`);
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("resolved");
    expect(r.body.endReason).toBe("character");
  });
});

describe("atomicity and recovery", () => {
  test("a fault inside the resolution transaction leaves no partial writes", async () => {
    let armed = true;
    const app = await makeApp({
      faultInjection: () => {
        if (armed) throw new Error("injected failure");
      },
    });
    const g = await newGame(app);
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    const r = await turn(
      app,
      g.id,
      d.id,
      "#tag(asserted_true,player_is_honest) #tag(demonstrated_true,player_has_key) #end",
    );
    expect(r.status).toBe(500);
    expect(r.body.error.message).not.toContain("injected");
    const db = sqliteOf(g.id);
    const count = (t: string) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    expect(count("evidence")).toBe(0);
    expect(count("belief_changes")).toBe(0);
    expect(count("fact_changes")).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM beliefs").get()).toEqual({ n: 1 });
    expect(
      db.prepare("SELECT value FROM facts WHERE proposition_id = 'door_is_open'").get(),
    ).toEqual({
      value: 0,
    });
    expect(db.prepare("SELECT value FROM meta WHERE key = 'game_status'").get()).toEqual({
      value: "active",
    });
    expect(db.prepare("SELECT status FROM dialogues").get()).toEqual({ status: "resolving" });
    // the dialogue's end-of-resolution fields are untouched by the rolled-back transaction
    expect(
      db
        .prepare(
          "SELECT ended_at, resolved_game_status, resolved_outcome_objective_id FROM dialogues",
        )
        .get(),
    ).toEqual({ ended_at: null, resolved_game_status: null, resolved_outcome_objective_id: null });
    expect(db.prepare("SELECT value FROM meta WHERE key = 'outcome_objective_id'").get()).toBe(
      undefined,
    );
    db.close();

    armed = false;
    // a second app (no fault) on the same data dir resolves it
    await app.close();
    const app2 = await makeApp();
    const ok = await call(app2, "POST", `/games/${g.id}/dialogues/${d.id}/resolve`);
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("resolved");
    expect(ok.body.resolution.gameStatus).toBe("won");
  });

  test("restart recovery: open dialogue continues, resolving dialogue resolves", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    await turn(app, g.id, d.id, "first");
    await app.close();

    const app2 = await makeApp();
    const state = (await call(app2, "GET", `/games/${g.id}`)).body as GameState;
    expect(state.openDialogueId).toBe(d.id);
    const cont = await turn(
      app2,
      g.id,
      d.id,
      "second #tag(demonstrated_false,player_is_honest) #fail-tag #end",
    );
    expect(cont.status).toBe(502);
    expect(cont.body.error.code).toBe("llm_error");
    await app2.close();

    const app3 = await makeApp();
    const cur = (await call(app3, "GET", `/games/${g.id}/dialogues/${d.id}`)).body as Dialogue;
    expect(cur.status).toBe("resolving");
    expect(cur.turns).toHaveLength(5);
    // a fresh FakeAdapter fails the first #fail-tag tagging again, then succeeds
    const first = await call(app3, "POST", `/games/${g.id}/dialogues/${d.id}/resolve`);
    expect(first.status).toBe(502);
    const ok = await call(app3, "POST", `/games/${g.id}/dialogues/${d.id}/resolve`);
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("resolved");
    expect(ok.body.resolution.gameStatus).toBe("lost");
  });

  test("incompatible schema: GET 409, list shows incompatible, DELETE 204", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    await app.close();
    const db = sqliteOf(g.id);
    db.prepare("UPDATE meta SET value = '99' WHERE key = 'schema_version'").run();
    db.close();

    const app2 = await makeApp();
    const get = await call(app2, "GET", `/games/${g.id}`);
    expect(get.status).toBe(409);
    expect(get.body.error.code).toBe("incompatible_game");
    expect((await startDialogue(app2, g.id)).body.error.code).toBe("incompatible_game");
    const list = await call(app2, "GET", "/games");
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ id: g.id, status: "incompatible" });
    expect((await call(app2, "DELETE", `/games/${g.id}`)).status).toBe(204);
    expect((await call(app2, "GET", "/games")).body).toEqual([]);
  });
});

class DeferredAdapter implements LlmAdapter {
  release!: () => void;
  entered!: () => void;
  enteredPromise = new Promise<void>((r) => {
    this.entered = r;
  });
  private gate = new Promise<void>((r) => {
    this.release = r;
  });
  private inner = new FakeAdapter();
  async characterTurn(
    ctx: CharacterTurnContext,
  ): Promise<{ reply: CharacterReply; meta: LlmCallMeta }> {
    this.entered();
    await this.gate;
    return this.inner.characterTurn(ctx);
  }
  tagEvidence(ctx: TagContext): Promise<{ tags: EvidenceTag[]; meta: LlmCallMeta }> {
    return this.inner.tagEvidence(ctx);
  }
}

describe("busy mutex", () => {
  test("a concurrent mutating request on the same game gets 409 busy; GETs are not blocked", async () => {
    const llm = new DeferredAdapter();
    const app = await makeApp({ llm });
    const g = await newGame(app);
    const other = await newGame(app);
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    const inflight = turn(app, g.id, d.id, "slow");
    await llm.enteredPromise;

    const second = await turn(app, g.id, d.id, "second");
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("busy");
    expect((await call(app, "DELETE", `/games/${g.id}`)).body.error.code).toBe("busy");
    for (const path of [
      `/games/${g.id}/dialogues`,
      `/games/${g.id}/dialogues/${d.id}/retry`,
      `/games/${g.id}/dialogues/${d.id}/end`,
      `/games/${g.id}/dialogues/${d.id}/resolve`,
    ]) {
      const r = await call(
        app,
        "POST",
        path,
        path.endsWith("dialogues") ? { characterId: "guard" } : undefined,
      );
      expect([path, r.status, r.body.error.code]).toEqual([path, 409, "busy"]);
    }
    expect((await call(app, "GET", `/games/${g.id}`)).status).toBe(200);
    expect((await call(app, "GET", `/games/${g.id}/dialogues/${d.id}`)).status).toBe(200);
    // other games are unaffected
    expect((await startDialogue(app, other.id)).status).toBe(201);

    llm.release();
    const done = await inflight;
    expect(done.status).toBe(200);
    // released afterwards
    expect((await turn(app, g.id, d.id, "third")).status).toBe(200);
  });
});

describe("startup and static serving", () => {
  test("an invalid template makes startup fail naming the file and path", async () => {
    writeFileSync(
      join(root, "templates", "broken.json"),
      JSON.stringify({ ...fixtureTemplate(), id: "broken", characters: [] }),
    );
    await expect(makeApp()).rejects.toThrow(TemplateError);
    await expect(makeApp()).rejects.toThrow(/broken\.json/);
  });

  test("serves index.html at / when clientDist is given", async () => {
    const dist = join(root, "dist");
    mkdirSync(dist);
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>spa</title>");
    const app = await makeApp({ clientDist: dist });
    const res = await app.inject({ method: "GET", url: "/" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("<title>spa</title>");
    expect((await app.inject({ method: "GET", url: "/api/templates" })).statusCode).toBe(200);
  });

  test("without clientDist, / is 404", async () => {
    const app = await makeApp({ clientDist: null });
    expect((await app.inject({ method: "GET", url: "/" })).statusCode).toBe(404);
  });
});

describe("POST /end tagging failure", () => {
  test("502 llm_error, dialogue stays resolving, resolve then succeeds", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    expect((await turn(app, g.id, d.id, "hello #fail-tag")).status).toBe(200);
    const end = await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/end`);
    expect(end.status).toBe(502);
    expect(end.body.error.code).toBe("llm_error");
    const cur = (await call(app, "GET", `/games/${g.id}/dialogues/${d.id}`)).body as Dialogue;
    expect(cur.status).toBe("resolving");
    expect(cur.endReason).toBe("player");
    expect(cur.lastError).toBeTruthy();
    const ok = await call(app, "POST", `/games/${g.id}/dialogues/${d.id}/resolve`);
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("resolved");
  });
});

describe("per-dialogue stored resolution (D12)", () => {
  test("an earlier dialogue keeps reporting the game status as at its own resolution", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    const d1 = (await startDialogue(app, g.id)).body as Dialogue;
    const r1 = (await turn(app, g.id, d1.id, "nothing much #end")).body as Dialogue;
    expect(r1.resolution?.gameStatus).toBe("active");
    const d2 = (await startDialogue(app, g.id)).body as Dialogue;
    const r2 = (
      await turn(
        app,
        g.id,
        d2.id,
        "#tag(asserted_true,player_is_honest) #tag(demonstrated_true,player_has_key) #end",
      )
    ).body as Dialogue;
    expect(r2.resolution?.gameStatus).toBe("won");
    expect(r2.resolution?.outcome?.objectiveId).toBe("win_door");
    expect(((await call(app, "GET", `/games/${g.id}`)).body as GameState).status).toBe("won");

    const again = (await call(app, "GET", `/games/${g.id}/dialogues/${d1.id}`)).body as Dialogue;
    expect(again.resolution?.gameStatus).toBe("active");
    expect(again.resolution?.outcome).toBeNull();
    expect(again).toEqual(r1);
    const again2 = (await call(app, "GET", `/games/${g.id}/dialogues/${d2.id}`)).body as Dialogue;
    expect(again2.resolution?.gameStatus).toBe("won");
    expect(again2.resolution?.outcome?.objectiveId).toBe("win_door");
  });
});

describe("bodiless routes and body parsing (D4)", () => {
  async function raw(
    app: FastifyInstance,
    method: "POST" | "DELETE",
    url: string,
    payload: string | undefined,
    json: boolean,
  ) {
    const res = await app.inject({
      method,
      url: `/api${url}`,
      headers: json ? { "content-type": "application/json" } : {},
      ...(payload !== undefined ? { payload } : {}),
    });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  }

  for (const [label, payload, json] of [
    ["no body, no content-type", undefined, false],
    ["empty body with content-type json", "", true],
    ["no body with content-type json", undefined, true],
    ["{} with content-type json", "{}", true],
  ] as const) {
    test(`retry/end/resolve/DELETE accept ${label}`, async () => {
      const app = await makeApp();
      const g = await newGame(app);
      const base = `/games/${g.id}/dialogues`;

      // retry: nothing pending -> 409 nothing_to_retry (not 400)
      const d = (await startDialogue(app, g.id)).body as Dialogue;
      const retry = await raw(app, "POST", `${base}/${d.id}/retry`, payload, json);
      expect([retry.status, retry.body.error.code]).toEqual([409, "nothing_to_retry"]);
      // resolve while open -> 409 not_resolving
      const res = await raw(app, "POST", `${base}/${d.id}/resolve`, payload, json);
      expect([res.status, res.body.error.code]).toEqual([409, "not_resolving"]);
      // end -> 200
      const end = await raw(app, "POST", `${base}/${d.id}/end`, payload, json);
      expect(end.status).toBe(200);
      expect(end.body.status).toBe("resolved");
      // resolve (idempotent) -> 200
      expect((await raw(app, "POST", `${base}/${d.id}/resolve`, payload, json)).status).toBe(200);
      // delete -> 204
      expect((await raw(app, "DELETE", `/games/${g.id}`, payload, json)).status).toBe(204);
    });
  }

  test("routes with bodies still 400 on empty or malformed JSON, in the ApiError shape", async () => {
    const app = await makeApp();
    const g = await newGame(app);
    for (const [url, payload] of [
      ["/games", ""],
      ["/games", "{not json"],
      ["/games", "[1,"],
      [`/games/${g.id}/dialogues`, ""],
      [`/games/${g.id}/dialogues`, "{"],
    ] as const) {
      const r = await raw(app, "POST", url, payload, true);
      expect([url, payload, r.status, r.body.error.code]).toEqual([
        url,
        payload,
        400,
        "invalid_request",
      ]);
      expect(typeof r.body.error.message).toBe("string");
    }
    const d = (await startDialogue(app, g.id)).body as Dialogue;
    for (const payload of ["", "{bad"]) {
      const r = await raw(app, "POST", `/games/${g.id}/dialogues/${d.id}/turns`, payload, true);
      expect([r.status, r.body.error.code]).toEqual([400, "invalid_request"]);
    }
  });
});

describe("Host header check (D16)", () => {
  test("rejects unknown hosts with 403 on API and static routes; allows loopback names", async () => {
    const dist = join(root, "dist");
    mkdirSync(dist);
    writeFileSync(join(dist, "index.html"), "<html>hi</html>");
    const app = await makeApp({ clientDist: dist });
    const get = (url: string, host?: string) =>
      app.inject({ method: "GET", url, ...(host ? { headers: { host } } : {}) });
    for (const url of ["/api/templates", "/"]) {
      const bad = await get(url, "evil.example");
      expect(bad.statusCode).toBe(403);
      expect(JSON.parse(bad.body)).toEqual({
        error: { code: "invalid_request", message: "forbidden host" },
      });
    }
    for (const host of [
      "evil.example:5174",
      "127.0.0.1.evil.example",
      "localhost.evil.example",
      "10.0.0.5:5174",
    ])
      expect((await get("/api/templates", host)).statusCode).toBe(403);
    for (const host of [
      "localhost:5173",
      "localhost",
      "127.0.0.1:5174",
      "127.0.0.1",
      "[::1]:5174",
      "[::1]",
      "LOCALHOST:80",
    ])
      expect([host, (await get("/api/templates", host)).statusCode]).toEqual([host, 200]);
    expect((await get("/", "localhost:5174")).statusCode).toBe(200);
    // default inject host
    expect((await app.inject({ method: "GET", url: "/api/templates" })).statusCode).toBe(200);
  });
});
