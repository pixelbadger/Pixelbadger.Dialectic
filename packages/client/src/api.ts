import {
  type ApiError,
  ApiErrorSchema,
  type CreateGameBody,
  type Dialogue,
  DialogueSchema,
  type ErrorCode,
  type GameState,
  GameStateSchema,
  type GameSummary,
  GameSummarySchema,
  type PlayerTurnBody,
  type StartDialogueBody,
  type TemplateSummary,
  TemplateSummarySchema,
} from "@dialectic/shared";

const BASE = "/api";

/** Thrown for every failed request (non-2xx, network failure or an unparsable body). */
export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: ErrorCode;

  constructor(status: number, code: ErrorCode, message: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

async function request(method: string, path: string, body?: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    throw new ApiRequestError(
      0,
      "invalid_request",
      e instanceof Error ? e.message : "Network error",
    );
  }
  if (res.ok) return res;
  let parsed: ApiError | null = null;
  try {
    const result = ApiErrorSchema.safeParse(await res.json());
    if (result.success) parsed = result.data;
  } catch {
    // body was not JSON; fall through to the status text
  }
  if (parsed) throw new ApiRequestError(res.status, parsed.error.code, parsed.error.message);
  throw new ApiRequestError(res.status, "invalid_request", res.statusText || `HTTP ${res.status}`);
}

/** Structural subset of a zod schema (zod itself is not a direct dependency of the client). */
interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

async function requestJson<T>(
  schema: Parser<T>,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await request(method, path, body);
  const parsed = schema.safeParse(await res.json().catch(() => undefined));
  if (!parsed.success) {
    throw new ApiRequestError(res.status, "invalid_request", "Unexpected response from the server");
  }
  return parsed.data;
}

const dlg = (gameId: string, dialogueId: number) =>
  `/games/${encodeURIComponent(gameId)}/dialogues/${dialogueId}`;

export const listTemplates = (): Promise<TemplateSummary[]> =>
  requestJson(TemplateSummarySchema.array(), "GET", "/templates");

export const listGames = (): Promise<GameSummary[]> =>
  requestJson(GameSummarySchema.array(), "GET", "/games");

export const createGame = (templateId: string): Promise<GameState> => {
  const body: CreateGameBody = { templateId };
  return requestJson(GameStateSchema, "POST", "/games", body);
};

export const getGame = (gameId: string): Promise<GameState> =>
  requestJson(GameStateSchema, "GET", `/games/${encodeURIComponent(gameId)}`);

export async function deleteGame(gameId: string): Promise<void> {
  await request("DELETE", `/games/${encodeURIComponent(gameId)}`);
}

export const startDialogue = (gameId: string, characterId: string): Promise<Dialogue> => {
  const body: StartDialogueBody = { characterId };
  return requestJson(
    DialogueSchema,
    "POST",
    `/games/${encodeURIComponent(gameId)}/dialogues`,
    body,
  );
};

export const getDialogue = (gameId: string, dialogueId: number): Promise<Dialogue> =>
  requestJson(DialogueSchema, "GET", dlg(gameId, dialogueId));

export const sendTurn = (gameId: string, dialogueId: number, text: string): Promise<Dialogue> => {
  const body: PlayerTurnBody = { text };
  return requestJson(DialogueSchema, "POST", `${dlg(gameId, dialogueId)}/turns`, body);
};

export const retryTurn = (gameId: string, dialogueId: number): Promise<Dialogue> =>
  requestJson(DialogueSchema, "POST", `${dlg(gameId, dialogueId)}/retry`);

export const endDialogue = (gameId: string, dialogueId: number): Promise<Dialogue> =>
  requestJson(DialogueSchema, "POST", `${dlg(gameId, dialogueId)}/end`);

export const resolveDialogue = (gameId: string, dialogueId: number): Promise<Dialogue> =>
  requestJson(DialogueSchema, "POST", `${dlg(gameId, dialogueId)}/resolve`);
