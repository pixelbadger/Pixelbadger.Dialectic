import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SCHEMA_VERSION, type Template, type TemplateSummary } from "@dialectic/shared";
import { DDL } from "../db/schema.ts";
import { compileTemplate, TemplateError } from "./compile.ts";

/** Writes a fresh template database (DDL, rows, meta) to `outPath`. The file must not exist. */
export function writeTemplateDb(
  template: Template,
  sourceSha256: string,
  outPath: string,
  buildKey?: string,
): void {
  const db = new DatabaseSync(outPath);
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(DDL);
    db.exec("BEGIN");
    try {
      const run = (sql: string, ...params: (string | number | null)[]) =>
        db.prepare(sql).run(...params);
      const meta: [string, string][] = [
        ["schema_version", String(SCHEMA_VERSION)],
        ["template_id", template.id],
        ["template_title", template.title],
        ["template_description", template.description],
        ["source_sha256", sourceSha256],
        ["game_status", "active"],
      ];
      if (buildKey !== undefined) meta.push(["build_key", buildKey]);
      for (const [k, v] of meta) run("INSERT INTO meta (key, value) VALUES (?, ?)", k, v);
      template.propositions.forEach((p, i) => {
        run(
          "INSERT INTO propositions (id, description, position) VALUES (?, ?, ?)",
          p.id,
          p.description,
          i,
        );
      });
      template.characters.forEach((c, i) => {
        run(
          "INSERT INTO characters (id, name, persona, is_player, opening_line, weight_asserted, weight_demonstrated, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          c.id,
          c.name,
          c.persona,
          c.isPlayer ? 1 : 0,
          c.openingLine ?? null,
          c.evidenceWeights?.asserted ?? 20,
          c.evidenceWeights?.demonstrated ?? 100,
          i,
        );
      });
      for (const f of template.facts)
        run(
          "INSERT INTO facts (proposition_id, value, source) VALUES (?, ?, 'template')",
          f.propositionId,
          f.value ? 1 : 0,
        );
      template.visibility.forEach((v, i) => {
        run(
          "INSERT INTO visibility (character_id, proposition_id, position) VALUES (?, ?, ?)",
          v.characterId,
          v.propositionId,
          i,
        );
      });
      for (const b of template.initialBeliefs)
        run(
          "INSERT INTO beliefs (character_id, proposition_id, score) VALUES (?, ?, ?)",
          b.characterId,
          b.propositionId,
          b.score,
        );
      for (const r of template.beliefRules)
        run(
          "INSERT INTO belief_rules (character_id, proposition_id, kind, speaker_id, delta) VALUES (?, ?, ?, ?, ?)",
          r.characterId,
          r.propositionId,
          r.kind,
          r.speakerId ?? null,
          r.delta,
        );
      template.factRules.forEach((r, i) => {
        run(
          "INSERT INTO fact_rules (id, priority, when_json, set_proposition_id, set_value, position) VALUES (?, ?, ?, ?, ?, ?)",
          r.id,
          r.priority,
          JSON.stringify(r.when),
          r.set.propositionId,
          r.set.value ? 1 : 0,
          i,
        );
      });
      template.objectives.forEach((o, i) => {
        run(
          "INSERT INTO objectives (id, outcome, priority, description, when_json, position) VALUES (?, ?, ?, ?, ?, ?)",
          o.id,
          o.outcome,
          o.priority,
          o.description,
          JSON.stringify(o.when),
          i,
        );
      });
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  } finally {
    db.close();
  }
}

/** Staleness key of a template build: source bytes + DDL + schema version, so schema changes force a rebuild. */
export function templateBuildKey(sourceBytes: Buffer | string): string {
  return createHash("sha256")
    .update(sourceBytes)
    .update("\n")
    .update(DDL)
    .update("\n")
    .update(String(SCHEMA_VERSION))
    .digest("hex");
}

function builtKey(path: string): string | null {
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = 'build_key'").get() as
        | { value: string }
        | undefined;
      return row?.value ?? null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** Builds (or rebuilds when missing or stale) a database per templates/*.json. Returns summaries sorted by id. */
export function ensureTemplatesBuilt(templatesDir: string, buildDir: string): TemplateSummary[] {
  mkdirSync(buildDir, { recursive: true });
  const files = (existsSync(templatesDir) ? readdirSync(templatesDir) : [])
    .filter((f) => f.endsWith(".json"))
    .sort();
  const summaries: TemplateSummary[] = [];
  for (const file of files) {
    const bytes = readFileSync(join(templatesDir, file));
    const sha = createHash("sha256").update(bytes).digest("hex");
    let template: Template;
    try {
      template = compileTemplate(JSON.parse(bytes.toString("utf8")));
    } catch (e) {
      if (e instanceof TemplateError)
        throw new TemplateError(e.issues, `invalid template ${file}:`);
      if (e instanceof SyntaxError)
        throw new TemplateError(
          [{ path: "(root)", message: `invalid JSON: ${e.message}` }],
          `invalid template ${file}:`,
        );
      throw e;
    }
    const out = join(buildDir, `${template.id}.sqlite`);
    const key = templateBuildKey(bytes);
    if (builtKey(out) !== key) {
      const tmp = `${out}.${process.pid}.tmp`;
      rmSync(tmp, { force: true });
      try {
        writeTemplateDb(template, sha, tmp, key);
        renameSync(tmp, out);
      } finally {
        rmSync(tmp, { force: true });
      }
    }
    summaries.push({ id: template.id, title: template.title, description: template.description });
  }
  return summaries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
