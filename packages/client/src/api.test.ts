import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiRequestError, deleteGame, getGame, listTemplates, sendTurn } from "./api.ts";
import { apiError, makeGame, mockFetch } from "./testUtils.ts";

afterEach(() => vi.unstubAllGlobals());

describe("api", () => {
  test("parses responses and sends JSON bodies under /api", async () => {
    const calls = mockFetch((c) =>
      c.path === "/api/templates"
        ? { status: 200, json: [{ id: "riddles", title: "R", description: "d" }] }
        : { status: 200, json: makeGame() },
    );
    expect(await listTemplates()).toEqual([{ id: "riddles", title: "R", description: "d" }]);
    expect((await getGame("g 1")).id).toBe("g1");
    expect(calls[1]?.path).toBe("/api/games/g%201");
  });

  test("non-2xx becomes ApiRequestError with the server code", async () => {
    mockFetch(() => apiError(409, "awaiting_reply", "Waiting"));
    const err = await sendTurn("g1", 1, "hi").catch((e) => e);
    expect(err).toBeInstanceOf(ApiRequestError);
    expect(err).toMatchObject({ status: 409, code: "awaiting_reply", message: "Waiting" });
  });

  test("falls back to invalid_request when the body is not an ApiError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("oops", { status: 500, statusText: "Server Error" })),
    );
    const err = await getGame("g1").catch((e) => e);
    expect(err).toMatchObject({ status: 500, code: "invalid_request", message: "Server Error" });
  });

  test("delete resolves on 204 without parsing a body", async () => {
    const calls = mockFetch(() => ({ status: 204 }));
    await expect(deleteGame("g1")).resolves.toBeUndefined();
    expect(calls[0]).toMatchObject({ method: "DELETE", path: "/api/games/g1" });
  });
});
