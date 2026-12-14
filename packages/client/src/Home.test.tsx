import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App.tsx";
import { apiError, type Call, makeGame, mockFetch } from "./testUtils.ts";

const games = [
  {
    id: "g1",
    templateTitle: "Riddles in the Dark",
    status: "won",
    createdAt: "2026-01-02T03:04:05.000Z",
    dialogueCount: 2,
  },
  {
    id: "g2",
    templateTitle: "Old Game",
    status: "incompatible",
    createdAt: "2026-01-01T00:00:00.000Z",
    dialogueCount: 0,
  },
];

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(initialGames: unknown[] = games) {
  let current = initialGames;
  const calls = mockFetch((c: Call) => {
    if (c.method === "GET" && c.path === "/api/templates")
      return {
        status: 200,
        json: [{ id: "riddles", title: "Riddles in the Dark", description: "Play Bilbo." }],
      };
    if (c.method === "GET" && c.path === "/api/games") return { status: 200, json: current };
    if (c.method === "POST" && c.path === "/api/games")
      return { status: 201, json: makeGame({ id: "new1" }) };
    if (c.method === "DELETE" && c.path === "/api/games/g1") {
      current = current.filter((g) => (g as { id: string }).id !== "g1");
      return { status: 204 };
    }
    if (c.method === "GET" && c.path === "/api/games/new1")
      return { status: 200, json: makeGame({ id: "new1" }) };
    return apiError(404, "not_found", "nope");
  });
  render(<App />);
  return calls;
}

test("lists templates and saved games; incompatible games only offer Delete", async () => {
  setup();
  expect(screen.getByRole("heading", { name: "Dialectic" })).toBeTruthy();
  const templates = within(await screen.findByRole("region", { name: "Templates" }));
  expect(templates.getByText("Play Bilbo.")).toBeTruthy();
  const saved = within(screen.getByRole("region", { name: "Saved games" }));
  const items = await saved.findAllByRole("listitem");
  expect(items).toHaveLength(2);
  expect(within(items[0] as HTMLElement).getByText("won")).toBeTruthy();
  expect(within(items[0] as HTMLElement).getByRole("button", { name: /Resume/ })).toBeTruthy();
  expect(within(items[1] as HTMLElement).queryByRole("button", { name: /Resume/ })).toBeNull();
  expect(within(items[1] as HTMLElement).getByText("incompatible")).toBeTruthy();
  expect(within(items[1] as HTMLElement).getByRole("button", { name: /Delete/ })).toBeTruthy();
});

test("shows 'No saved games' when empty", async () => {
  setup([]);
  expect(await screen.findByText("No saved games")).toBeTruthy();
});

test("New game posts the template and navigates to the game", async () => {
  const user = userEvent.setup();
  const calls = setup();
  await user.click(await screen.findByRole("button", { name: "New game" }));
  await waitFor(() => expect(window.location.hash).toBe("#/games/new1"));
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({ templateId: "riddles" });
  expect(await screen.findByRole("heading", { name: "Riddles in the Dark" })).toBeTruthy();
  expect(await screen.findByText("Status: active")).toBeTruthy();
});

test("Resume navigates to the game", async () => {
  const user = userEvent.setup();
  setup();
  const first = (await screen.findAllByRole("button", { name: /Resume/ }))[0] as HTMLElement;
  await user.click(first);
  expect(window.location.hash).toBe("#/games/g1");
});

test("Delete asks for confirmation, Cancel does nothing, Confirm deletes and refreshes", async () => {
  const user = userEvent.setup();
  const calls = setup();
  const deleteButtons = await screen.findAllByRole("button", { name: /Delete/ });
  await user.click(deleteButtons[0] as HTMLElement);
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(calls.some((c) => c.method === "DELETE")).toBe(false);

  await user.click((await screen.findAllByRole("button", { name: /Delete/ }))[0] as HTMLElement);
  await user.click(screen.getByRole("button", { name: "Confirm delete" }));
  await waitFor(() =>
    expect(calls.some((c) => c.method === "DELETE" && c.path === "/api/games/g1")).toBe(true),
  );
  await waitFor(() => expect(screen.queryByText("won")).toBeNull());
  expect(screen.getByText("Old Game")).toBeTruthy();
});

test("a failed list request shows an alert", async () => {
  mockFetch(() => apiError(500, "invalid_request", "boom"));
  render(<App />);
  expect((await screen.findByRole("alert")).textContent).toContain("boom");
});
