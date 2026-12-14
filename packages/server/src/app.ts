import { existsSync } from "node:fs";
import type { LlmAdapter } from "@dialectic/shared";
import {
  type ApiError,
  CreateGameBodySchema,
  PlayerTurnBodySchema,
  StartDialogueBodySchema,
} from "@dialectic/shared";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import type { z } from "zod";
import { GameNotFoundError, IncompatibleGameError, TemplateNotFoundError } from "./db/errors.ts";
import { GameStore } from "./db/game-store.ts";
import { badRequest, HttpError, notFound } from "./http-errors.ts";
import { GameService } from "./service.ts";
import { ensureTemplatesBuilt } from "./templates/build.ts";

export interface AppOptions {
  dataDir: string;
  templatesDir: string;
  buildDir: string;
  llm: LlmAdapter;
  clock?: () => string;
  clientDist?: string | null;
  /** Test seam: passed to applyResolution; runs inside the resolution transaction. */
  faultInjection?: () => void;
  logger?: boolean;
}

function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const r = schema.safeParse(value);
  if (!r.success) {
    const msg = r.error.issues
      .map((i) => `${i.path.join(".") || "(body)"}: ${i.message}`)
      .join("; ");
    throw badRequest(msg);
  }
  return r.data;
}

function dialogueIdOf(raw: string): number {
  if (!/^\d+$/.test(raw)) throw notFound(`dialogue "${raw}" not found`);
  return Number(raw);
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const templates = ensureTemplatesBuilt(opts.templatesDir, opts.buildDir);
  const store = new GameStore({
    dataDir: opts.dataDir,
    buildDir: opts.buildDir,
    ...(opts.clock ? { clock: opts.clock } : {}),
  });
  const service = new GameService({
    store,
    llm: opts.llm,
    ...(opts.faultInjection ? { faultInjection: opts.faultInjection } : {}),
  });
  const app = Fastify({ logger: opts.logger ?? false });
  app.addHook("onClose", async () => {
    store.close();
  });

  // Bodiless routes must accept an empty body even when content-type is application/json.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
    const text = (body as string).trim();
    if (text === "") return done(null, undefined);
    try {
      done(null, JSON.parse(text));
    } catch (e) {
      done(
        badRequest(`invalid JSON body: ${e instanceof Error ? e.message : String(e)}`),
        undefined,
      );
    }
  });

  const allowedHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
  app.addHook("onRequest", async (req, reply) => {
    const host = req.headers.host;
    let hostname = "";
    if (host) {
      try {
        hostname = new URL(`http://${host}`).hostname.toLowerCase();
      } catch {
        hostname = "";
      }
    }
    if (!allowedHosts.has(hostname))
      return reply
        .status(403)
        .send({ error: { code: "invalid_request", message: "forbidden host" } });
  });

  const send = (status: number, body: ApiError) => ({ status, body });
  app.setErrorHandler((err: unknown, req, reply) => {
    let out: { status: number; body: ApiError };
    if (err instanceof HttpError) out = send(err.status, err.toBody());
    else if (err instanceof GameNotFoundError || err instanceof TemplateNotFoundError)
      out = send(404, { error: { code: "not_found", message: err.message } });
    else if (err instanceof IncompatibleGameError)
      out = send(409, { error: { code: "incompatible_game", message: err.message } });
    else {
      const status = (err as { statusCode?: number }).statusCode;
      const message = err instanceof Error ? err.message : String(err);
      if (typeof status === "number" && status >= 400 && status < 500) {
        out = send(status, { error: { code: "invalid_request", message } });
      } else {
        req.log.error({ err }, "unhandled error");
        out = send(500, { error: { code: "invalid_request", message: "internal server error" } });
      }
    }
    return reply.status(out.status).send(out.body);
  });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith("/api"))
      return reply.status(404).send({ error: { code: "not_found", message: "no such route" } });
    return reply.status(404).send({ error: { code: "not_found", message: "not found" } });
  });

  if (opts.clientDist && existsSync(opts.clientDist)) {
    await app.register(fastifyStatic, { root: opts.clientDist, prefix: "/" });
  }

  await app.register(
    async (api) => {
      api.get("/templates", async () => templates);
      api.get("/games", async () => service.listGames());
      api.post("/games", async (req, reply) => {
        const body = parse(CreateGameBodySchema, req.body);
        return reply.status(201).send(service.createGame(body.templateId));
      });
      api.get<{ Params: { id: string } }>("/games/:id", async (req) =>
        service.gameState(req.params.id),
      );
      api.delete<{ Params: { id: string } }>("/games/:id", async (req, reply) => {
        await service.exclusive(req.params.id, () => service.deleteGame(req.params.id));
        return reply.status(204).send();
      });
      api.post<{ Params: { id: string } }>("/games/:id/dialogues", async (req, reply) => {
        const body = parse(StartDialogueBodySchema, req.body);
        const d = await service.exclusive(req.params.id, () =>
          service.startDialogue(req.params.id, body.characterId),
        );
        return reply.status(201).send(d);
      });
      api.get<{ Params: { id: string; did: string } }>("/games/:id/dialogues/:did", async (req) =>
        service.getDialogue(req.params.id, dialogueIdOf(req.params.did)),
      );
      api.post<{ Params: { id: string; did: string } }>(
        "/games/:id/dialogues/:did/turns",
        async (req) => {
          const body = parse(PlayerTurnBodySchema, req.body);
          const did = dialogueIdOf(req.params.did);
          return service.exclusive(req.params.id, () =>
            service.playerTurn(req.params.id, did, body.text),
          );
        },
      );
      for (const action of ["retry", "end", "resolve"] as const) {
        api.post<{ Params: { id: string; did: string } }>(
          `/games/:id/dialogues/:did/${action}`,
          async (req) => {
            const did = dialogueIdOf(req.params.did);
            return service.exclusive(req.params.id, () => service[action](req.params.id, did));
          },
        );
      }
    },
    { prefix: "/api" },
  );

  return app;
}
