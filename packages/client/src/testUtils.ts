import type { Dialogue, GameState, Resolution } from "@dialectic/shared";
import { vi } from "vitest";

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

export type Reply = { status: number; json?: unknown };
export type Handler = (call: Call) => Reply | Promise<Reply>;

/** Replace global fetch with a handler; returns the recorded calls. */
export function mockFetch(handler: Handler): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const call: Call = {
        method: init?.method ?? "GET",
        path: String(input),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const r = await handler(call);
      return new Response(r.json === undefined ? null : JSON.stringify(r.json), {
        status: r.status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}

export const apiError = (status: number, code: string, message: string): Reply => ({
  status,
  json: { error: { code, message } },
});

export function makeGame(over: Partial<GameState> = {}): GameState {
  return {
    id: "g1",
    templateTitle: "Riddles in the Dark",
    status: "active",
    player: { id: "bilbo", name: "Bilbo" },
    characters: [
      { id: "bilbo", name: "Bilbo" },
      { id: "gollum", name: "Gollum" },
    ],
    openDialogueId: null,
    dialogues: [],
    inspector: {
      facts: [
        { propositionId: "gollum_is_hungry", description: "Gollum is hungry", value: true },
        { propositionId: "bilbo_won_riddle_game", description: "Bilbo won", value: null },
      ],
      beliefs: {
        gollum: [
          {
            propositionId: "gollum_has_ring",
            description: "Gollum has the ring",
            score: 100,
            stance: "true",
          },
        ],
      },
    },
    ...over,
  };
}

export function makeDialogue(over: Partial<Dialogue> = {}): Dialogue {
  return {
    id: 1,
    characterId: "gollum",
    status: "open",
    endReason: null,
    lastError: null,
    turns: [{ seq: 1, speakerId: "gollum", text: "Riddle me, precious." }],
    ...over,
  };
}

export const resolutionFixture: Resolution = {
  evidence: [],
  beliefChanges: [
    {
      characterId: "gollum",
      propositionId: "bilbo_answered_riddles",
      description: "Bilbo answered the riddles",
      before: 0,
      after: 100,
      beforeStance: "unknown",
      afterStance: "true",
    },
  ],
  factChanges: [
    {
      propositionId: "bilbo_won_riddle_game",
      description: "Bilbo won the riddle game",
      before: null,
      after: true,
      ruleId: "win_rule",
    },
  ],
  gameStatus: "won",
  outcome: {
    objectiveId: "win",
    outcome: "win",
    description: "Gollum is bound to show Bilbo the way out",
  },
};
