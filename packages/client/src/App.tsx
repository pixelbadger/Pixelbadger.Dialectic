import { useEffect, useState } from "react";
import { GameView } from "./GameView.tsx";
import { Home } from "./Home.tsx";
import { parseRoute } from "./router.ts";

export function App() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  const route = parseRoute(hash);
  return (
    <main className="app">
      {route.name === "game" ? <GameView key={route.id} gameId={route.id} /> : <Home />}
    </main>
  );
}
