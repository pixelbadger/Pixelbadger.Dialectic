export type Route = { name: "home" } | { name: "game"; id: string };

export function parseRoute(hash: string): Route {
  const m = /^#\/games\/([^/?#]+)\/?$/.exec(hash);
  if (m?.[1]) return { name: "game", id: decodeURIComponent(m[1]) };
  return { name: "home" };
}

export function navigate(path: string): void {
  window.location.hash = path;
}
