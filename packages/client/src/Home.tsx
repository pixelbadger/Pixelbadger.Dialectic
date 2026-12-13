import type { GameSummary, TemplateSummary } from "@dialectic/shared";
import { useCallback, useEffect, useState } from "react";
import { createGame, deleteGame, listGames, listTemplates } from "./api.ts";
import { toUiError, type UiError } from "./errors.ts";
import { navigate } from "./router.ts";

export function Home() {
  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null);
  const [games, setGames] = useState<GameSummary[] | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshGames = useCallback(async () => {
    setGames(await listGames());
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([listTemplates(), listGames()])
      .then(([t, g]) => {
        if (cancelled) return;
        setTemplates(t);
        setGames(g);
      })
      .catch((e) => {
        if (!cancelled) setError(toUiError(e));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function onNew(templateId: string) {
    setBusy(true);
    setError(null);
    try {
      const game = await createGame(templateId);
      navigate(`/games/${encodeURIComponent(game.id)}`);
    } catch (e) {
      setError(toUiError(e));
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(id: string) {
    setBusy(true);
    setError(null);
    try {
      await deleteGame(id);
      setConfirmId(null);
      await refreshGames();
    } catch (e) {
      setError(toUiError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="home">
      <h1>Dialectic</h1>
      {error && (
        <div role="alert" className="alert">
          <span>{error.message}</span>
          <button type="button" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}
      <section aria-labelledby="templates-heading">
        <h2 id="templates-heading">Templates</h2>
        {templates && templates.length === 0 && <p>No templates</p>}
        <ul className="cards">
          {templates?.map((t) => (
            <li key={t.id}>
              <h3 id={`tpl-${t.id}`}>{t.title}</h3>
              <p>{t.description}</p>
              <button
                type="button"
                disabled={busy}
                aria-describedby={`tpl-${t.id}`}
                onClick={() => onNew(t.id)}
              >
                New game
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section aria-labelledby="games-heading">
        <h2 id="games-heading">Saved games</h2>
        {games && games.length === 0 && <p>No saved games</p>}
        <ul className="cards">
          {games?.map((g) => (
            <li key={g.id}>
              <h3 id={`game-${g.id}`}>{g.templateTitle}</h3>
              <p>
                <span className={`status status-${g.status}`}>{g.status}</span>
                {" · "}
                <time dateTime={g.createdAt}>{formatDate(g.createdAt)}</time>
              </p>
              {confirmId === g.id ? (
                <div className="confirm">
                  <span>Delete this game?</span>
                  <button type="button" disabled={busy} onClick={() => onDelete(g.id)}>
                    Confirm delete
                  </button>
                  <button type="button" onClick={() => setConfirmId(null)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="actions">
                  {g.status !== "incompatible" && (
                    <button
                      type="button"
                      aria-describedby={`game-${g.id}`}
                      onClick={() => navigate(`/games/${encodeURIComponent(g.id)}`)}
                    >
                      Resume
                    </button>
                  )}
                  <button
                    type="button"
                    aria-describedby={`game-${g.id}`}
                    onClick={() => setConfirmId(g.id)}
                  >
                    Delete
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}
