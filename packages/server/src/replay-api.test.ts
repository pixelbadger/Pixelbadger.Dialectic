import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Dialogue, GameState } from "@dialectic/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { buildApp } from "./app.ts";
import { GameStore } from "./db/game-store.ts";
import { replay } from "./engine/replay.ts";
import { FakeAdapter } from "./llm/fake-adapter.ts";
import { compileTemplate, templateToEngineState } from "./templates/compile.ts";

const realTemplates = join(import.meta.dirname, "../../../templates");
const riddlesFile = join(realTemplates, "riddles-in-the-dark.json");

let root: string;
let app: FastifyInstance | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dialectic-replay-"));
  mkdirSync(join(root, "templates"));
  copyFileSync(riddlesFile, join(root, "templates", "riddles-in-the-dark.json"));
});
afterEach(async () => {
  await app?.close().catch(() => {});
  app = undefined;
  rmSync(root, { recursive: true, force: true });
});

async function call(method: "GET" | "POST", url: string, payload?: object) {
  const res = await (app as FastifyInstance).inject({
    method,
    url: `/api${url}`,
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
}

describe("replay invariant through the HTTP API (AC4)", () => {
  test("replaying stored evidence of 4 Riddles dialogues reproduces beliefs, facts and status", async () => {
    const dataDir = join(root, "data");
    const buildDir = join(root, "build");
    app = await buildApp({
      dataDir,
      templatesDir: join(root, "templates"),
      buildDir,
      llm: new FakeAdapter(),
    });
    const game = (await call("POST", "/games", { templateId: "riddles_in_the_dark" }))
      .body as GameState;
    const base = `/games/${game.id}/dialogues`;

    const plays = [
      // asserted tags, one rejected_by_fact (bilbo is armed, so demonstrated_false is rejected)
      "#tag(asserted_true,bilbo_answered_riddles) #tag(asserted_true,bilbo_stumped_gollum) #tag(demonstrated_false,bilbo_is_armed) #tag(asserted_true,riddle_game_was_fair) #end",
      "#tag(asserted_true,bilbo_answered_riddles) #tag(asserted_true,bilbo_answered_riddles) #tag(asserted_false,bilbo_failed_riddle) #end",
      "#tag(asserted_true,bilbo_answered_riddles) #tag(asserted_true,bogus_proposition) #end",
      // completes the win
      "#tag(demonstrated_true,bilbo_stumped_gollum) #end",
    ];
    const resolutions: Dialogue[] = [];
    for (const [i, text] of plays.entries()) {
      const d = (await call("POST", base, { characterId: "gollum" })).body as Dialogue;
      const r = await call("POST", `${base}/${d.id}/turns`, { text });
      expect(r.status).toBe(200);
      const dlg = r.body as Dialogue;
      expect(dlg.status).toBe("resolved");
      expect(dlg.resolution?.gameStatus).toBe(i === plays.length - 1 ? "won" : "active");
      resolutions.push(dlg);
    }
    const dispositions = resolutions[0]?.resolution?.evidence.map((e) => e.disposition);
    expect(dispositions).toEqual(["applied", "applied", "rejected_by_fact", "applied"]);
    expect(resolutions[1]?.resolution?.evidence.map((e) => e.disposition)).toContain("duplicate");
    expect(resolutions[2]?.resolution?.evidence.map((e) => e.disposition)).toContain("invalid");
    await app.close();
    app = undefined;

    const store = new GameStore({ dataDir, buildDir });
    try {
      const db = store.openGame(game.id);
      const tagged = db.getResolvedDialogueTags();
      expect(tagged).toHaveLength(4);
      const initial = templateToEngineState(
        compileTemplate(JSON.parse(readFileSync(riddlesFile, "utf8"))),
      );
      const replayed = replay(initial, tagged);
      const live = db.readEngineState();
      expect(replayed).toEqual(live);
      // non-trivial: it moved, and ended in a win
      expect(live).not.toEqual(initial);
      expect(live.gameStatus).toBe("won");
      expect(live.facts.bilbo_won_riddle_game).toBe(true);
      expect(live.beliefs.gollum?.bilbo_answered_riddles).toBeGreaterThanOrEqual(50);
    } finally {
      store.close();
    }
  });
});
