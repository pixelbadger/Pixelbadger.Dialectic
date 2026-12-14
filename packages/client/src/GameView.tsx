import { type Dialogue, type GameState, PLAYER_TEXT_MAX } from "@dialectic/shared";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  endDialogue,
  getDialogue,
  getGame,
  resolveDialogue,
  retryTurn,
  sendTurn,
  startDialogue,
} from "./api.ts";
import { toUiError, type UiError } from "./errors.ts";

const POLL_INTERVAL_MS = 2000;
const POLL_MAX_MS = 100_000;

interface Pending {
  characterName: string;
  text?: string;
}

export function GameView({ gameId }: { gameId: string }) {
  const [game, setGame] = useState<GameState | null>(null);
  const [dialogue, setDialogue] = useState<Dialogue | null>(null);
  const [loadError, setLoadError] = useState<UiError | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [draft, setDraft] = useState("");
  const currentId = useRef<number | null>(null);
  const mounted = useRef(true);
  const transcriptRef = useRef<HTMLOListElement | null>(null);
  const [pollExpired, setPollExpired] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** Refetch the game and the dialogue worth showing (open one, else the latest). */
  const refresh = useCallback(async () => {
    const g = await getGame(gameId);
    const latestResolved = g.dialogues
      .filter((d) => d.status === "resolved")
      .reduce<number | null>((acc, d) => (acc === null || d.id > acc ? d.id : acc), null);
    const target = g.openDialogueId ?? currentId.current ?? latestResolved;
    const d = target === null ? null : await getDialogue(gameId, target);
    if (!mounted.current) return null;
    currentId.current = d ? d.id : null;
    setGame(g);
    setDialogue(d);
    return { game: g, dialogue: d };
  }, [gameId]);

  useEffect(() => {
    refresh().catch((e) => {
      if (mounted.current) setLoadError(toUiError(e));
    });
  }, [refresh]);

  // Reply pending on the server with no request from this page (e.g. after a reload).
  const watched = dialogue && dialogue.status === "open" ? dialogue : null;
  const watchedLast = watched?.turns[watched.turns.length - 1];
  const waitingKey =
    watched && watchedLast && watchedLast.speakerId !== watched.characterId && !watched.lastError
      ? `${watched.id}:${watchedLast.seq}`
      : null;
  const polling = waitingKey !== null && pending === null && !error && !pollExpired;

  // biome-ignore lint/correctness/useExhaustiveDependencies: restart the poll budget per awaited turn
  useEffect(() => {
    setPollExpired(false);
  }, [waitingKey]);

  useEffect(() => {
    if (!polling) return;
    const started = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - started >= POLL_MAX_MS) {
        clearInterval(timer);
        if (mounted.current) setPollExpired(true);
        return;
      }
      refresh().catch(() => {});
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [polling, refresh]);

  // Keep the newest transcript item in view.
  const turnCount = dialogue?.turns.length ?? 0;
  const pendingText = pending?.text;
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run whenever the transcript changes
  useEffect(() => {
    const el = transcriptRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    const last = el.lastElementChild as HTMLElement | null;
    if (last && typeof last.scrollIntoView === "function")
      last.scrollIntoView({ block: "nearest" });
  }, [dialogue?.id, turnCount, pendingText]);

  /** Run a mutating request, then always refetch. */
  async function mutate(
    p: Pending,
    action: () => Promise<Dialogue>,
    restoreDraft?: string,
  ): Promise<void> {
    setPending(p);
    setError(null);
    const turnsBefore = dialogue?.turns.length ?? 0;
    let failed = false;
    try {
      const d = await action();
      if (mounted.current) {
        currentId.current = d.id;
        setDialogue(d);
      }
    } catch (e) {
      failed = true;
      if (mounted.current) setError(toUiError(e));
    }
    try {
      const fresh = await refresh();
      // The player's line was not persisted (for example a 409): give it back to the user.
      if (failed && restoreDraft !== undefined && fresh && mounted.current) {
        if ((fresh.dialogue?.turns.length ?? 0) <= turnsBefore) setDraft(restoreDraft);
      }
    } catch (e) {
      if (mounted.current) setError((prev) => prev ?? toUiError(e));
    }
    if (mounted.current) setPending(null);
  }

  if (loadError && !game) {
    return (
      <div className="game">
        <a href="#/">All games</a>
        <div role="alert" className="alert">
          <span>{loadError.message}</span>
        </div>
      </div>
    );
  }
  if (!game) {
    return (
      <div className="game">
        <a href="#/">All games</a>
        <p role="status">Loading…</p>
      </div>
    );
  }

  const names = new Map<string, string>([[game.player.id, game.player.name]]);
  for (const c of game.characters) names.set(c.id, c.name);
  const nameOf = (id: string) => names.get(id) ?? id;
  const npcs = game.characters.filter((c) => c.id !== game.player.id);
  const live = dialogue && dialogue.status !== "resolved" ? dialogue : null;
  const resolved = dialogue && dialogue.status === "resolved" ? dialogue : null;
  const busy = pending !== null;
  const gameOver = game.status !== "active";
  const dialogueCharName = live ? nameOf(live.characterId) : "";
  const lastTurn = live?.turns[live.turns.length - 1];
  const awaitingReply = live?.status === "open" && lastTurn?.speakerId === game.player.id;
  const resolving = live?.status === "resolving";
  const composerLocked = busy || resolving || polling;

  // The alert to show: a client-side error wins, otherwise one derived from server state.
  let alert: UiError | null = error;
  if (!alert && !busy && live) {
    if (live.status === "resolving") {
      alert = { code: "llm_error", message: "Dialogue resolution did not finish." };
    } else if (awaitingReply && !polling && (live.lastError !== null || pollExpired)) {
      alert = { code: "llm_error", message: live.lastError ?? "The reply is still pending." };
    }
  }

  function retry() {
    if (!live) return;
    const id = live.id;
    const isResolving = live.status === "resolving";
    void mutate({ characterName: dialogueCharName }, () =>
      isResolving ? resolveDialogue(gameId, id) : retryTurn(gameId, id),
    );
  }

  function onSend(e: FormEvent) {
    e.preventDefault();
    const text = draft.trim();
    if (!live || busy || text === "") return;
    const id = live.id;
    setDraft("");
    void mutate({ characterName: dialogueCharName, text }, () => sendTurn(gameId, id, text), draft);
  }

  function onEnd() {
    if (!live || busy || resolving) return;
    const id = live.id;
    void mutate({ characterName: dialogueCharName }, () => endDialogue(gameId, id));
  }

  function onTalk(characterId: string, name: string) {
    void mutate({ characterName: name }, () => startDialogue(gameId, characterId));
  }

  return (
    <div className="game">
      <a href="#/">All games</a>
      <h1>{game.templateTitle}</h1>
      <p className="game-status">Status: {game.status}</p>

      {game.outcome && (
        <section aria-label="Outcome" className={`outcome outcome-${game.outcome.outcome}`}>
          <h2>{game.outcome.outcome === "win" ? "You won" : "You lost"}</h2>
          <p>{game.outcome.description}</p>
        </section>
      )}

      <section aria-labelledby="characters-heading">
        <h2 id="characters-heading">Characters</h2>
        <ul className="characters">
          {npcs.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                disabled={busy || gameOver || live !== null}
                onClick={() => onTalk(c.id, c.name)}
              >
                Talk to {c.name}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {live && (
        <section aria-labelledby="dialogue-heading" className="dialogue">
          <h2 id="dialogue-heading">Dialogue with {dialogueCharName}</h2>
          <ol aria-label="Transcript" className="transcript" ref={transcriptRef}>
            {live.turns.map((t) => (
              <li
                key={t.seq}
                className={
                  t.speakerId === game.player.id ? "turn turn-player" : "turn turn-character"
                }
              >
                <span className="speaker">{nameOf(t.speakerId)}</span>
                <span className="text">{t.text}</span>
              </li>
            ))}
            {pending?.text !== undefined && (
              <li className="turn turn-player turn-pending">
                <span className="speaker">{game.player.name}</span>
                <span className="text">{pending.text}</span>
              </li>
            )}
          </ol>
          {(pending || polling) && (
            <p role="status" className="thinking">
              {pending?.characterName ?? dialogueCharName} is thinking…
            </p>
          )}
          {alert && (
            <div role="alert" className="alert">
              <span>{alert.message}</span>
              {alert.code === "llm_error" || resolving ? (
                <button type="button" disabled={busy} onClick={retry}>
                  Retry
                </button>
              ) : (
                <button type="button" onClick={() => setError(null)}>
                  Dismiss
                </button>
              )}
            </div>
          )}
          <form className="composer" onSubmit={onSend}>
            <label htmlFor="player-line">Your line</label>
            <input
              id="player-line"
              type="text"
              value={draft}
              maxLength={PLAYER_TEXT_MAX}
              disabled={composerLocked}
              autoComplete="off"
              onChange={(e) => setDraft(e.target.value)}
            />
            <button type="submit" disabled={composerLocked}>
              Send
            </button>
            <button type="button" disabled={composerLocked} onClick={onEnd}>
              End dialogue
            </button>
          </form>
        </section>
      )}

      {!live && (busy || alert) && (
        <>
          {pending && (
            <p role="status" className="thinking">
              {pending.characterName} is thinking…
            </p>
          )}
          {alert && (
            <div role="alert" className="alert">
              <span>{alert.message}</span>
              <button type="button" onClick={() => setError(null)}>
                Dismiss
              </button>
            </div>
          )}
        </>
      )}

      {resolved?.resolution && (
        <section aria-labelledby="changed-heading" className="changed">
          <h2 id="changed-heading">What changed</h2>
          {resolved.resolution.beliefChanges.length === 0 &&
          resolved.resolution.factChanges.length === 0 ? (
            <p>No changes</p>
          ) : (
            <ul>
              {resolved.resolution.beliefChanges.map((b) => (
                <li key={`b-${b.characterId}-${b.propositionId}`}>
                  {b.description}: {b.beforeStance} ({b.before}) → {b.afterStance} ({b.after})
                </li>
              ))}
              {resolved.resolution.factChanges.map((f) => (
                <li key={`f-${f.propositionId}-${f.ruleId}`}>
                  {f.description}: {f.before === null ? "unset" : String(f.before)} →{" "}
                  {String(f.after)}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <details className="inspector">
        <summary>Inspector</summary>
        <h3>Facts</h3>
        <ul>
          {game.inspector.facts.map((f) => (
            <li key={f.propositionId}>
              {f.description}: {f.value === null ? "unset" : String(f.value)}
            </li>
          ))}
        </ul>
        {npcs.map((c) => (
          <div key={c.id}>
            <h3>{c.name}'s beliefs</h3>
            <ul>
              {(game.inspector.beliefs[c.id] ?? []).map((b) => (
                <li key={b.propositionId}>
                  {b.description}: {b.stance} ({b.score})
                </li>
              ))}
            </ul>
          </div>
        ))}
      </details>
    </div>
  );
}
