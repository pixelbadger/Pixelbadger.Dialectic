import { type ChildProcess, spawn } from "node:child_process";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const children: ChildProcess[] = [
  spawn("node", ["--watch", "packages/server/src/main.ts"], { cwd: root, stdio: "inherit" }),
  spawn("pnpm", ["--filter", "@dialectic/client", "exec", "vite"], { cwd: root, stdio: "inherit" }),
];

let exiting = false;
function shutdown(code: number): void {
  if (exiting) return;
  exiting = true;
  for (const c of children) if (c.exitCode === null) c.kill("SIGTERM");
  setTimeout(() => process.exit(code), 500).unref();
}
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => shutdown(0));
for (const c of children) {
  c.on("exit", (code) => shutdown(code ?? 0));
  c.on("error", () => shutdown(1));
}
