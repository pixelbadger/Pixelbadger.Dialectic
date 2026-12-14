import type { Dialogue, GameState } from "@dialectic/shared";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "./App.tsx";
import {
  apiError,
  type Call,
  type Handler,
  makeDialogue,
  makeGame,
  mockFetch,
  type Reply,
  resolutionFixture,
} from "./testUtils.ts";

beforeEach(() => {
  window.location.hash = "#/games/g1";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A tiny stateful fake server; `routes` may override any request by returning a Reply. */
function server(
  init: { game?: Partial<GameState>; dialogue?: Dialogue },
  routes: Handler = () => undefined as unknown as Reply,
) {
  const s = {
    dialogue: init.dialogue,
    game: makeGame(init.game),
  };
  const sync = () => {
    s.game.openDialogueId = s.dialogue && s.dialogue.status !== "resolved" ? s.dialogue.id : null;
    s.game.dialogues = s.dialogue
      ? [
          {
            id: s.dialogue.id,
            characterId: s.dialogue.characterId,
            status: s.dialogue.status,
            endReason: s.dialogue.endReason,
            turnCount: s.dialogue.turns.length,
          },
        ]
      : [];
  };
  const calls = mockFetch(async (c: Call) => {
    const overridden = await routes(c);
    if (overridden) return overridden;
    sync();
    if (c.method === "GET" && c.path === "/api/games/g1") return { status: 200, json: s.game };
    if (c.method === "GET" && c.path === "/api/games/g1/dialogues/1")
      return { status: 200, json: s.dialogue };
    if (c.method === "POST" && c.path === "/api/games/g1/dialogues") {
      s.dialogue = makeDialogue();
      return { status: 201, json: s.dialogue };
    }
    return apiError(404, "not_found", `unhandled ${c.method} ${c.path}`);
  });
  return { s, calls };
}

const turnsOf = () =>
  within(screen.getByRole("list", { name: "Transcript" })).getAllByRole("listitem");

test("talk -> send -> reply renders the transcript; thinking indicator and disabled controls while pending", async () => {
  const user = userEvent.setup();
  let release: (r: Reply) => void = () => {};
  const { s, calls } = server({}, (c) => {
    if (c.method === "POST" && c.path.endsWith("/turns"))
      return new Promise<Reply>((res) => {
        release = res;
      });
    return undefined as unknown as Reply;
  });
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Riddles in the Dark" })).toBeTruthy();
  expect(screen.getByText("Status: active")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Transcript" })).toBeNull();

  await user.click(screen.getByRole("button", { name: "Talk to Gollum" }));
  expect(await screen.findByRole("list", { name: "Transcript" })).toBeTruthy();
  expect(turnsOf()[0]?.textContent).toContain("Gollum");
  expect(turnsOf()[0]?.textContent).toContain("Riddle me, precious.");
  expect(
    (screen.getByRole("button", { name: "Talk to Gollum" }) as HTMLButtonElement).disabled,
  ).toBe(true);

  await user.type(screen.getByRole("textbox", { name: "Your line" }), "What has roots?{Enter}");
  // pending: the line is shown at once, the indicator is visible, controls are disabled
  expect(await screen.findByText("Gollum is thinking…")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Gollum is thinking…");
  expect(turnsOf().at(-1)?.textContent).toContain("What has roots?");
  expect((screen.getByRole("textbox", { name: "Your line" }) as HTMLInputElement).disabled).toBe(
    true,
  );
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "End dialogue" }) as HTMLButtonElement).disabled).toBe(
    true,
  );

  s.dialogue = makeDialogue({
    turns: [
      { seq: 1, speakerId: "gollum", text: "Riddle me, precious." },
      { seq: 2, speakerId: "bilbo", text: "What has roots?" },
      { seq: 3, speakerId: "gollum", text: "Gollum hears: What has roots?" },
    ],
  });
  release({ status: 200, json: s.dialogue });
  await waitFor(() => expect(screen.queryByText("Gollum is thinking…")).toBeNull());
  const items = turnsOf();
  expect(items).toHaveLength(3);
  expect(items[1]?.className).toContain("turn-player");
  expect(items[2]?.className).toContain("turn-character");
  expect(items[2]?.textContent).toContain("Gollum hears: What has roots?");
  expect(calls.find((c) => c.path.endsWith("/turns"))?.body).toEqual({ text: "What has roots?" });
  expect((screen.getByRole("textbox", { name: "Your line" }) as HTMLInputElement).value).toBe("");
});

test("empty or whitespace lines are not sent", async () => {
  const user = userEvent.setup();
  const { calls } = server({ dialogue: makeDialogue(), game: { openDialogueId: 1 } });
  render(<App />);
  const box = await screen.findByRole("textbox", { name: "Your line" });
  expect(box.getAttribute("maxlength")).toBe("1000");
  await user.type(box, "   {Enter}");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(calls.some((c) => c.method === "POST")).toBe(false);
});

test("llm_error shows an alert; Retry calls retry (not send) and leaves no duplicate player line", async () => {
  const user = userEvent.setup();
  const { s, calls } = server({ dialogue: makeDialogue() }, (c) => {
    if (c.path.endsWith("/turns")) {
      s.dialogue = makeDialogue({
        lastError: "model timed out",
        turns: [
          { seq: 1, speakerId: "gollum", text: "Riddle me, precious." },
          { seq: 2, speakerId: "bilbo", text: "hello #fail-turn" },
        ],
      });
      return apiError(502, "llm_error", "model timed out");
    }
    if (c.path.endsWith("/retry")) {
      s.dialogue = makeDialogue({
        turns: [
          { seq: 1, speakerId: "gollum", text: "Riddle me, precious." },
          { seq: 2, speakerId: "bilbo", text: "hello #fail-turn" },
          { seq: 3, speakerId: "gollum", text: "Gollum hears: hello" },
        ],
      });
      return { status: 200, json: s.dialogue };
    }
    return undefined as unknown as Reply;
  });
  render(<App />);
  await user.type(
    await screen.findByRole("textbox", { name: "Your line" }),
    "hello #fail-turn{Enter}",
  );
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("model timed out");
  expect(turnsOf().filter((li) => li.textContent?.includes("hello #fail-turn"))).toHaveLength(1);

  await user.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(calls.some((c) => c.path.endsWith("/retry"))).toBe(true);
  expect(calls.filter((c) => c.path.endsWith("/turns"))).toHaveLength(1);
  expect(turnsOf()).toHaveLength(3);
  expect(turnsOf().filter((li) => li.textContent?.includes("hello #fail-turn"))).toHaveLength(1);
});

test("a resolving dialogue with a tagging error: Retry calls resolve", async () => {
  const user = userEvent.setup();
  const { s, calls } = server({ dialogue: makeDialogue() }, (c) => {
    if (c.path.endsWith("/end")) {
      s.dialogue = makeDialogue({
        status: "resolving",
        endReason: "player",
        lastError: "tagger failed",
      });
      return apiError(502, "llm_error", "tagger failed");
    }
    if (c.path.endsWith("/resolve")) {
      s.dialogue = makeDialogue({
        status: "resolved",
        endReason: "player",
        resolution: {
          ...resolutionFixture,
          beliefChanges: [],
          factChanges: [],
          gameStatus: "active",
          outcome: null,
        },
      });
      return { status: 200, json: s.dialogue };
    }
    return undefined as unknown as Reply;
  });
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "End dialogue" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("tagger failed");
  await user.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(calls.some((c) => c.path.endsWith("/resolve"))).toBe(true));
  expect(calls.some((c) => c.path.endsWith("/retry"))).toBe(false);
  expect(await screen.findByText("No changes")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("other errors show an alert with Dismiss and restore the unsent line", async () => {
  const user = userEvent.setup();
  server({ dialogue: makeDialogue() }, (c) =>
    c.path.endsWith("/turns")
      ? apiError(409, "busy", "Game is busy")
      : (undefined as unknown as Reply),
  );
  render(<App />);
  await user.type(await screen.findByRole("textbox", { name: "Your line" }), "again{Enter}");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Game is busy");
  expect(within(alert).queryByRole("button", { name: "Retry" })).toBeNull();
  expect((screen.getByRole("textbox", { name: "Your line" }) as HTMLInputElement).value).toBe(
    "again",
  );
  await user.click(within(alert).getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("ending a dialogue shows 'What changed' and the win banner", async () => {
  const user = userEvent.setup();
  const { s } = server({ dialogue: makeDialogue() }, (c) => {
    if (c.path.endsWith("/end")) {
      s.dialogue = makeDialogue({
        status: "resolved",
        endReason: "player",
        resolution: resolutionFixture,
      });
      s.game.status = "won";
      s.game.outcome = resolutionFixture.outcome ?? undefined;
      return { status: 200, json: s.dialogue };
    }
    return undefined as unknown as Reply;
  });
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "End dialogue" }));
  const changed = await screen.findByRole("region", { name: "What changed" });
  const lines = within(changed)
    .getAllByRole("listitem")
    .map((li) => li.textContent);
  expect(lines).toEqual([
    "Bilbo answered the riddles: unknown (0) → true (100)",
    "Bilbo won the riddle game: unset → true",
  ]);
  const outcome = screen.getByRole("region", { name: "Outcome" });
  expect(within(outcome).getByRole("heading", { name: "You won" })).toBeTruthy();
  expect(outcome.textContent).toContain("Gollum is bound to show Bilbo the way out");
  expect(screen.getByText("Status: won")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Transcript" })).toBeNull();
  expect(
    (screen.getByRole("button", { name: "Talk to Gollum" }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

test("lose outcome banner; Talk is disabled when the game is over", async () => {
  server({
    game: {
      status: "lost",
      outcome: { objectiveId: "lose", outcome: "lose", description: "Gollum eats Bilbo" },
    },
  });
  render(<App />);
  const outcome = await screen.findByRole("region", { name: "Outcome" });
  expect(within(outcome).getByRole("heading", { name: "You lost" })).toBeTruthy();
  expect(outcome.textContent).toContain("Gollum eats Bilbo");
  expect(
    (screen.getByRole("button", { name: "Talk to Gollum" }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

test("no outcome banner while the game is active", async () => {
  server({});
  render(<App />);
  await screen.findByRole("button", { name: "Talk to Gollum" });
  expect(screen.queryByRole("region", { name: "Outcome" })).toBeNull();
  expect(
    (screen.getByRole("button", { name: "Talk to Gollum" }) as HTMLButtonElement).disabled,
  ).toBe(false);
});

test("reload with an open dialogue restores the transcript", async () => {
  const d = makeDialogue({
    turns: [
      { seq: 1, speakerId: "gollum", text: "Riddle me, precious." },
      { seq: 2, speakerId: "bilbo", text: "Easy." },
      { seq: 3, speakerId: "gollum", text: "Hmm." },
    ],
  });
  server({ dialogue: d });
  render(<App />);
  await screen.findByRole("list", { name: "Transcript" });
  expect(turnsOf().map((li) => li.textContent)).toEqual([
    "GollumRiddle me, precious.",
    "BilboEasy.",
    "GollumHmm.",
  ]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    (screen.getByRole("button", { name: "Talk to Gollum" }) as HTMLButtonElement).disabled,
  ).toBe(true);
});

test("reload with a resolving dialogue shows the unfinished alert and Retry resolves", async () => {
  const user = userEvent.setup();
  const { s, calls } = server(
    { dialogue: makeDialogue({ status: "resolving", endReason: "player" }) },
    (c) => {
      if (c.path.endsWith("/resolve")) {
        s.dialogue = makeDialogue({
          status: "resolved",
          endReason: "player",
          resolution: resolutionFixture,
        });
        return { status: 200, json: s.dialogue };
      }
      return undefined as unknown as Reply;
    },
  );
  render(<App />);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Dialogue resolution did not finish.");
  await user.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("region", { name: "What changed" })).toBeTruthy();
  expect(calls.some((c) => c.path.endsWith("/resolve"))).toBe(true);
});

test("reload after resolution shows What changed for the latest resolved dialogue", async () => {
  server({
    dialogue: makeDialogue({
      status: "resolved",
      endReason: "character",
      resolution: resolutionFixture,
    }),
  });
  render(<App />);
  const changed = await screen.findByRole("region", { name: "What changed" });
  expect(changed.textContent).toContain("Bilbo won the riddle game: unset → true");
  expect(screen.queryByRole("list", { name: "Transcript" })).toBeNull();
});

test("inspector is collapsed by default and lists facts and beliefs", async () => {
  const user = userEvent.setup();
  server({});
  render(<App />);
  await screen.findByRole("button", { name: "Talk to Gollum" });
  const details = screen.getByText("Inspector").closest("details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  await user.click(screen.getByText("Inspector"));
  expect(details.open).toBe(true);
  const text = details.textContent ?? "";
  expect(text).toContain("Gollum is hungry: true");
  expect(text).toContain("Bilbo won: unset");
  expect(text).toContain("Gollum has the ring: true (100)");
});

test("the 'All games' link goes home", async () => {
  mockFetch((c) =>
    c.path === "/api/games/g1" ? { status: 200, json: makeGame() } : { status: 200, json: [] },
  );
  render(<App />);
  const link = await screen.findByRole("link", { name: "All games" });
  expect(link.getAttribute("href")).toBe("#/");
});

const pendingTurns = [
  { seq: 1, speakerId: "gollum", text: "Riddle me, precious." },
  { seq: 2, speakerId: "bilbo", text: "Easy." },
];

test("D13: a 500 from /end on a resolving dialogue still offers Retry, which resolves", async () => {
  const user = userEvent.setup();
  const { s, calls } = server({ dialogue: makeDialogue() }, (c) => {
    if (c.path.endsWith("/end")) {
      s.dialogue = makeDialogue({ status: "resolving", endReason: "player" });
      return apiError(500, "invalid_request", "boom");
    }
    if (c.path.endsWith("/resolve")) {
      s.dialogue = makeDialogue({
        status: "resolved",
        endReason: "player",
        resolution: resolutionFixture,
      });
      return { status: 200, json: s.dialogue };
    }
    return undefined as unknown as Reply;
  });
  render(<App />);
  await user.click(await screen.findByRole("button", { name: "End dialogue" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("boom");
  expect(within(alert).queryByRole("button", { name: "Dismiss" })).toBeNull();
  await user.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("region", { name: "What changed" })).toBeTruthy();
  expect(calls.some((c) => c.path.endsWith("/resolve"))).toBe(true);
});

test("D14: composer and End dialogue are disabled while the dialogue is resolving", async () => {
  server({ dialogue: makeDialogue({ status: "resolving", endReason: "player" }) });
  render(<App />);
  await screen.findByRole("alert");
  expect((screen.getByRole("textbox", { name: "Your line" }) as HTMLInputElement).disabled).toBe(
    true,
  );
  expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "End dialogue" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("D17: reload mid-reply shows thinking (no Retry) and polls until the reply appears", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { s, calls } = server({ dialogue: makeDialogue({ turns: pendingTurns }) });
    render(<App />);
    expect(await screen.findByText("Gollum is thinking…")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    const dialogueGets = () => calls.filter((c) => c.path === "/api/games/g1/dialogues/1").length;
    const before = dialogueGets();
    await vi.advanceTimersByTimeAsync(2100);
    expect(dialogueGets()).toBeGreaterThan(before);

    s.dialogue = makeDialogue({
      turns: [...pendingTurns, { seq: 3, speakerId: "gollum", text: "Hmm." }],
    });
    await vi.advanceTimersByTimeAsync(2100);
    await waitFor(() => expect(turnsOf()).toHaveLength(3));
    expect(screen.queryByRole("status")).toBeNull();
    const settled = dialogueGets();
    await vi.advanceTimersByTimeAsync(6000);
    expect(dialogueGets()).toBe(settled);
  } finally {
    vi.useRealTimers();
  }
});

test("D17: lastError appearing while polling swaps thinking for the Retry alert", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { s } = server({ dialogue: makeDialogue({ turns: pendingTurns }) });
    render(<App />);
    await screen.findByText("Gollum is thinking…");
    s.dialogue = makeDialogue({ turns: pendingTurns, lastError: "model timed out" });
    await vi.advanceTimersByTimeAsync(2100);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("model timed out");
    expect(within(alert).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("Gollum is thinking…")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("D17: polling stops after 100 s and Retry is offered", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { calls } = server({ dialogue: makeDialogue({ turns: pendingTurns }) });
    render(<App />);
    await screen.findByText("Gollum is thinking…");
    await vi.advanceTimersByTimeAsync(102_000);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("button", { name: "Retry" })).toBeTruthy();
    const n = calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.length).toBe(n);
  } finally {
    vi.useRealTimers();
  }
});

test("D5: the transcript scrolls to the newest turn after a reply", async () => {
  const user = userEvent.setup();
  const heightSpy = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(777);
  try {
    const { s } = server({ dialogue: makeDialogue() }, (c) => {
      if (c.path.endsWith("/turns")) {
        s.dialogue = makeDialogue({
          turns: [...pendingTurns, { seq: 3, speakerId: "gollum", text: "Hmm." }],
        });
        return { status: 200, json: s.dialogue };
      }
      return undefined as unknown as Reply;
    });
    render(<App />);
    const list = await screen.findByRole("list", { name: "Transcript" });
    list.scrollTop = 0;
    await user.type(screen.getByRole("textbox", { name: "Your line" }), "Easy.{Enter}");
    await waitFor(() => expect(turnsOf()).toHaveLength(3));
    expect(list.scrollTop).toBe(777);
  } finally {
    heightSpy.mockRestore();
  }
});
