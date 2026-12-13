import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type GameSummary, SCHEMA_VERSION } from "@dialectic/shared";
import { GameNotFoundError, IncompatibleGameError, TemplateNotFoundError } from "./errors.ts";
import { type Clock, GameDb, isoClock } from "./game-db.ts";

export interface GameStoreOptions {
  dataDir: string;
  buildDir: string;
  clock?: Clock;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One SQLite file per game under `<dataDir>/games`. */
export class GameStore {
  private gamesDir: string;
  private buildDir: string;
  private clock: Clock;
  private open = new Map<string, GameDb>();

  constructor(opts: GameStoreOptions) {
    this.gamesDir = join(opts.dataDir, "games");
    this.buildDir = opts.buildDir;
    this.clock = opts.clock ?? isoClock;
    mkdirSync(this.gamesDir, { recursive: true });
  }

  private pathOf(id: string): string {
    if (!UUID_RE.test(id)) throw new GameNotFoundError(id);
    return join(this.gamesDir, `${id}.sqlite`);
  }

  createGame(templateId: string): string {
    if (!/^[a-z][a-z0-9_]*$/.test(templateId)) throw new TemplateNotFoundError(templateId);
    const src = join(this.buildDir, `${templateId}.sqlite`);
    if (!existsSync(src)) throw new TemplateNotFoundError(templateId);
    const id = randomUUID();
    const dest = this.pathOf(id);
    copyFileSync(src, dest);
    try {
      const db = new DatabaseSync(dest);
      try {
        db.prepare(
          "INSERT INTO meta (key, value) VALUES ('created_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        ).run(this.clock());
      } finally {
        db.close();
      }
    } catch (e) {
      rmSync(dest, { force: true });
      throw e;
    }
    return id;
  }

  /** Newest first. Unreadable files and schema_version mismatches are reported as `incompatible`. */
  listGames(): GameSummary[] {
    const out: GameSummary[] = [];
    for (const file of readdirSync(this.gamesDir)) {
      if (!file.endsWith(".sqlite")) continue;
      const id = file.slice(0, -".sqlite".length);
      if (!UUID_RE.test(id)) continue;
      out.push(this.summarise(id));
    }
    return out.sort((a, b) =>
      a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? 1 : -1,
    );
  }

  private summarise(id: string): GameSummary {
    const incompatible: GameSummary = {
      id,
      templateTitle: "",
      status: "incompatible",
      createdAt: "",
      dialogueCount: 0,
    };
    try {
      const cached = this.open.get(id);
      const db = cached ?? this.openGame(id);
      const meta = db.getMeta();
      return {
        id,
        templateTitle: meta.templateTitle,
        status: meta.gameStatus,
        createdAt: meta.createdAt,
        dialogueCount: db.listDialogues().length,
      };
    } catch {
      return incompatible;
    }
  }

  /** Opens (and caches) a game. Throws GameNotFoundError or IncompatibleGameError. */
  openGame(id: string): GameDb {
    const cached = this.open.get(id);
    if (cached) return cached;
    const path = this.pathOf(id);
    if (!existsSync(path)) throw new GameNotFoundError(id);
    let raw: DatabaseSync | undefined;
    try {
      raw = new DatabaseSync(path);
      raw.exec("PRAGMA foreign_keys = ON");
      const row = raw.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
        | { value: string }
        | undefined;
      if (Number(row?.value) !== SCHEMA_VERSION) {
        throw new Error(`schema_version ${row?.value ?? "missing"} (expected ${SCHEMA_VERSION})`);
      }
    } catch (e) {
      raw?.close();
      throw new IncompatibleGameError(id, e instanceof Error ? e.message : String(e));
    }
    const game = new GameDb(raw, this.clock);
    this.open.set(id, game);
    return game;
  }

  deleteGame(id: string): void {
    const path = this.pathOf(id);
    if (!existsSync(path)) throw new GameNotFoundError(id);
    this.open.get(id)?.close();
    this.open.delete(id);
    for (const suffix of ["", "-wal", "-shm", "-journal"]) rmSync(path + suffix, { force: true });
  }

  close(): void {
    for (const g of this.open.values()) g.close();
    this.open.clear();
  }
}
