import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Template } from "@dialectic/shared";
import { afterEach, describe, expect, test } from "vitest";
import { fixtureTemplate } from "../__fixtures__/fixture-template.ts";
import { GameDb } from "../db/game-db.ts";
import { GameStore } from "../db/game-store.ts";
import { ensureTemplatesBuilt, templateBuildKey, writeTemplateDb } from "./build.ts";
import { compileTemplate, TemplateError, templateToEngineState } from "./compile.ts";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "dialectic-tpl-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function issuesOf(mutate: (t: Template) => void): { path: string; message: string }[] {
  const t = structuredClone(fixtureTemplate());
  mutate(t);
  try {
    compileTemplate(t);
  } catch (e) {
    expect(e).toBeInstanceOf(TemplateError);
    return (e as TemplateError).issues;
  }
  throw new Error("expected compile to fail");
}

describe("compileTemplate (AC2)", () => {
  test("accepts the fixture", () => {
    expect(compileTemplate(fixtureTemplate()).id).toBe("fixture");
  });

  test("structural errors carry the zod path", () => {
    const issues = issuesOf((t) => {
      (t.factRules[1] as { priority: unknown }).priority = "high";
    });
    expect(issues[0]?.path).toBe("factRules[1].priority");
  });

  test("unknown proposition references, with paths, everywhere", () => {
    const issues = issuesOf((t) => {
      t.facts[0].propositionId = "x_fact";
      t.visibility[0].propositionId = "x_vis";
      t.initialBeliefs[0].propositionId = "x_init";
      t.beliefRules[0].propositionId = "x_brule";
      t.factRules[2].when[0] = { type: "fact", propositionId: "x_when", value: true };
      t.factRules[2].set.propositionId = "x_set";
      t.objectives[0].when[0] = { type: "fact", propositionId: "x_obj", value: true };
    });
    const byPath = Object.fromEntries(issues.map((i) => [i.path, i.message]));
    expect(byPath["facts[0].propositionId"]).toBe('unknown proposition "x_fact"');
    expect(byPath["visibility[0].propositionId"]).toBe('unknown proposition "x_vis"');
    expect(byPath["initialBeliefs[0].propositionId"]).toBe('unknown proposition "x_init"');
    expect(byPath["beliefRules[0].propositionId"]).toBe('unknown proposition "x_brule"');
    expect(byPath["factRules[2].when[0].propositionId"]).toBe('unknown proposition "x_when"');
    expect(byPath["factRules[2].set.propositionId"]).toBe('unknown proposition "x_set"');
    expect(byPath["objectives[0].when[0].propositionId"]).toBe('unknown proposition "x_obj"');
  });

  test("unknown character references", () => {
    const issues = issuesOf((t) => {
      t.visibility[0].characterId = "x_char";
      t.beliefRules[1].speakerId = "x_speaker";
      t.factRules[0].when[0] = {
        type: "belief",
        characterId: "x_bel",
        propositionId: "door_is_open",
        stance: "true",
      };
    });
    const paths = issues.map((i) => i.path);
    expect(paths).toContain("visibility[0].characterId");
    expect(paths).toContain("beliefRules[1].speakerId");
    expect(paths).toContain("factRules[0].when[0].characterId");
    const msg = (path: string) => issues.find((i) => i.path === path)?.message;
    expect(msg("visibility[0].characterId")).toBe('unknown character "x_char"');
    expect(msg("beliefRules[1].speakerId")).toBe('unknown character "x_speaker"');
    expect(msg("factRules[0].when[0].characterId")).toBe('unknown character "x_bel"');
  });

  test("player count must be exactly 1, and at least one non-player", () => {
    expect(
      issuesOf((t) => {
        t.characters[1].isPlayer = true;
      }).map((i) => i.message),
    ).toContain("expected exactly 1 player character, found 2");
    expect(
      issuesOf((t) => {
        t.characters[0].isPlayer = false;
      }).map((i) => i.message),
    ).toContain("expected exactly 1 player character, found 0");
    const only = issuesOf((t) => {
      t.characters = [t.characters[0]];
      t.visibility = [];
      t.initialBeliefs = [];
      t.beliefRules = [];
      t.factRules = t.factRules.map((r) => ({ ...r, when: [] }));
    });
    expect(only).toEqual([
      { path: "characters", message: "expected at least 1 non-player character" },
    ]);
  });

  test("objectives may not reference beliefs", () => {
    const issues = issuesOf((t) => {
      t.objectives[1].when.push({
        type: "belief",
        characterId: "guard",
        propositionId: "door_is_open",
        stance: "true",
      });
    });
    expect(issues).toEqual([
      {
        path: "objectives[1].when[1].type",
        message: "objectives may only reference facts, not beliefs",
      },
    ]);
  });

  test("duplicate ids", () => {
    const issues = issuesOf((t) => {
      t.propositions.push({ ...t.propositions[0] });
      t.characters.push({ ...t.characters[1] });
      t.factRules.push({ ...t.factRules[0] });
      t.objectives.push({ ...t.objectives[0] });
    });
    const paths = issues.map((i) => i.path);
    for (const p of [
      "propositions[6].id",
      "characters[3].id",
      "factRules[3].id",
      "objectives[2].id",
    ])
      expect(paths).toContain(p);
    const msg = (path: string) => issues.find((i) => i.path === path)?.message;
    expect(msg("propositions[6].id")).toBe('duplicate id "door_is_open"');
    expect(msg("characters[3].id")).toBe('duplicate id "guard"');
    expect(msg("factRules[3].id")).toMatch(/^duplicate id "[a-z_]+"$/);
    expect(msg("objectives[2].id")).toMatch(/^duplicate id "[a-z_]+"$/);
  });

  test("objective with an empty when is rejected; a fact rule with an empty when is allowed (D3)", () => {
    const issues = issuesOf((t) => {
      t.objectives[1].when = [];
    });
    expect(issues).toEqual([
      { path: "objectives[1].when", message: "objective must have at least one condition" },
    ]);
    const t = structuredClone(fixtureTemplate());
    t.factRules[0].when = [];
    expect(() => compileTemplate(t)).not.toThrow();
  });

  test("player may not hold beliefs or belief rules; one fact per proposition", () => {
    const issues = issuesOf((t) => {
      t.initialBeliefs.push({ characterId: "hero", propositionId: "door_is_open", score: 1 });
      t.beliefRules.push({
        characterId: "hero",
        propositionId: "door_is_open",
        kind: "asserted_true",
        delta: 1,
      });
      t.facts.push({ propositionId: "door_is_open", value: true });
    });
    const paths = issues.map((i) => i.path);
    expect(paths).toContain("initialBeliefs[1].characterId");
    expect(paths).toContain("beliefRules[2].characterId");
    expect(paths).toContain("facts[2].propositionId");
  });
});

describe("writeTemplateDb round trip (AC2)", () => {
  test("DB rows equal the source", () => {
    const t = fixtureTemplate();
    const out = join(tmp(), "t.sqlite");
    writeTemplateDb(t, "abc", out);
    const raw = new DatabaseSync(out);
    const game = new GameDb(raw);
    try {
      expect(game.readEngineState()).toEqual(templateToEngineState(t));
      const meta = game.getMeta();
      expect(meta).toMatchObject({
        schemaVersion: 1,
        templateId: "fixture",
        templateTitle: "Fixture",
        gameStatus: "active",
        outcome: null,
      });
      expect(raw.prepare("SELECT value FROM meta WHERE key='source_sha256'").get()).toEqual({
        value: "abc",
      });
      expect(raw.prepare("SELECT value FROM meta WHERE key='template_description'").get()).toEqual({
        value: "A fixture template",
      });
      expect(game.getCharacters()).toEqual([
        { id: "hero", name: "Hero", persona: "The player.", isPlayer: true, openingLine: null },
        {
          id: "guard",
          name: "Guard",
          persona: "A suspicious guard.",
          isPlayer: false,
          openingLine: "Halt! Who goes there?",
        },
        { id: "cook", name: "Cook", persona: "A chatty cook.", isPlayer: false, openingLine: null },
      ]);
      expect(game.getPropositions()).toEqual(t.propositions);
      expect(
        raw
          .prepare("SELECT proposition_id, value, source FROM facts ORDER BY proposition_id")
          .all(),
      ).toEqual([
        { proposition_id: "door_is_open", value: 0, source: "template" },
        { proposition_id: "player_has_key", value: 1, source: "template" },
      ]);
      expect(raw.prepare("SELECT COUNT(*) AS n FROM belief_rules").get()).toEqual({ n: 2 });
      expect(raw.prepare("SELECT COUNT(*) AS n FROM fact_rules").get()).toEqual({ n: 3 });
      expect(raw.prepare("SELECT COUNT(*) AS n FROM objectives").get()).toEqual({ n: 2 });
    } finally {
      game.close();
    }
  });
});

describe("ensureTemplatesBuilt", () => {
  const setup = () => {
    const root = tmp();
    const templates = join(root, "templates");
    mkdirSync(templates);
    return { templates, build: join(root, "build") };
  };

  test("no templates: empty result", () => {
    const { templates, build } = setup();
    expect(ensureTemplatesBuilt(templates, build)).toEqual([]);
  });

  test("builds, returns sorted summaries, rebuilds only when stale", () => {
    const { templates, build } = setup();
    const a = { ...fixtureTemplate(), id: "zeta", title: "Zeta" };
    const b = { ...fixtureTemplate(), id: "alpha", title: "Alpha" };
    writeFileSync(join(templates, "zeta.json"), JSON.stringify(a));
    writeFileSync(join(templates, "alpha.json"), JSON.stringify(b));
    writeFileSync(join(templates, "notes.txt"), "ignored");
    const summaries = ensureTemplatesBuilt(templates, build);
    expect(summaries.map((s) => s.id)).toEqual(["alpha", "zeta"]);
    expect(summaries[0]).toEqual({
      id: "alpha",
      title: "Alpha",
      description: "A fixture template",
    });

    const marker = (id: string) => {
      const db = new DatabaseSync(join(build, `${id}.sqlite`));
      try {
        return db.prepare("SELECT value FROM meta WHERE key='source_sha256'").get() as {
          value: string;
        };
      } finally {
        db.close();
      }
    };
    const first = marker("alpha").value;
    expect(first).toMatch(/^[0-9a-f]{64}$/);

    // unchanged: not rebuilt (tamper with the build, keeping the hash)
    const db = new DatabaseSync(join(build, "alpha.sqlite"));
    db.exec("UPDATE meta SET value='Tampered' WHERE key='template_title'");
    db.close();
    ensureTemplatesBuilt(templates, build);
    const check = new DatabaseSync(join(build, "alpha.sqlite"));
    expect(check.prepare("SELECT value FROM meta WHERE key='template_title'").get()).toEqual({
      value: "Tampered",
    });
    check.close();

    // changed source: rebuilt
    writeFileSync(join(templates, "alpha.json"), JSON.stringify({ ...b, title: "Alpha 2" }));
    const again = ensureTemplatesBuilt(templates, build);
    expect(again[0]?.title).toBe("Alpha 2");
    expect(marker("alpha").value).not.toBe(first);
    const after = new DatabaseSync(join(build, "alpha.sqlite"));
    expect(after.prepare("SELECT value FROM meta WHERE key='template_title'").get()).toEqual({
      value: "Alpha 2",
    });
    after.close();
    expect(readFileSync(join(templates, "alpha.json"), "utf8")).toContain("Alpha 2");
  });

  describe("build_key staleness (D19)", () => {
    const prep = () => {
      const { templates, build } = setup();
      const src = JSON.stringify({ ...fixtureTemplate(), id: "alpha", title: "Alpha" });
      writeFileSync(join(templates, "alpha.json"), src);
      ensureTemplatesBuilt(templates, build);
      const path = join(build, "alpha.sqlite");
      const edit = (sql: string) => {
        const db = new DatabaseSync(path);
        db.exec(sql);
        db.close();
      };
      const key = () => {
        const db = new DatabaseSync(path);
        try {
          return (
            db.prepare("SELECT value FROM meta WHERE key='build_key'").get() as
              | { value: string }
              | undefined
          )?.value;
        } finally {
          db.close();
        }
      };
      return { templates, build, src, path, edit, key };
    };

    test("build stores build_key = templateBuildKey(source) next to source_sha256", () => {
      const { src, key } = prep();
      expect(key()).toBe(templateBuildKey(src));
      expect(key()).toMatch(/^[0-9a-f]{64}$/);
    });

    test("a build lacking build_key is rebuilt", () => {
      const { templates, build, src, edit, key } = prep();
      edit("DELETE FROM meta WHERE key='build_key'");
      expect(key()).toBeUndefined();
      ensureTemplatesBuilt(templates, build);
      expect(key()).toBe(templateBuildKey(src));
    });

    test("a build with a different build_key is rebuilt", () => {
      const { templates, build, src, edit, key } = prep();
      edit("UPDATE meta SET value='old' WHERE key='build_key'");
      ensureTemplatesBuilt(templates, build);
      expect(key()).toBe(templateBuildKey(src));
    });

    test("an up-to-date build is not rewritten", () => {
      const { templates, build, path } = prep();
      const before = statSync(path, { bigint: true });
      ensureTemplatesBuilt(templates, build);
      const after = statSync(path, { bigint: true });
      expect(after.ino).toBe(before.ino);
      expect(after.mtimeNs).toBe(before.mtimeNs);
    });

    test("a game created after a forced rebuild has the current dialogues columns", () => {
      const { templates, build, edit } = prep();
      edit("UPDATE meta SET value='old' WHERE key='build_key'");
      ensureTemplatesBuilt(templates, build);
      const store = new GameStore({ dataDir: join(build, "..", "data"), buildDir: build });
      const id = store.createGame("alpha");
      const db = new DatabaseSync(join(build, "..", "data", "games", `${id}.sqlite`));
      try {
        const cols = (db.prepare("PRAGMA table_info(dialogues)").all() as { name: string }[]).map(
          (c) => c.name,
        );
        expect(cols).toContain("resolved_game_status");
        expect(cols).toContain("resolved_outcome_objective_id");
      } finally {
        db.close();
      }
    });
  });

  test("invalid template throws a TemplateError naming the file and path", () => {
    const { templates, build } = setup();
    const bad = fixtureTemplate();
    bad.factRules[0].set.propositionId = "ghost";
    writeFileSync(join(templates, "bad.json"), JSON.stringify(bad));
    expect(() => ensureTemplatesBuilt(templates, build)).toThrow(TemplateError);
    expect(() => ensureTemplatesBuilt(templates, build)).toThrow(
      /bad\.json[\s\S]*factRules\[0\]\.set\.propositionId: unknown proposition "ghost"/,
    );
  });

  test("invalid JSON throws a TemplateError naming the file", () => {
    const { templates, build } = setup();
    writeFileSync(join(templates, "broken.json"), "{nope");
    expect(() => ensureTemplatesBuilt(templates, build)).toThrow(/broken\.json/);
  });
});
