import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildApp } from "./app.ts";
import { createLlmAdapter } from "./llm/index.ts";

const repoRoot = resolve(import.meta.dirname, "../../..");
const port = Number(process.env.PORT ?? 5174);
const host = "127.0.0.1";
const dataDir = process.env.DIALECTIC_DATA_DIR
  ? resolve(process.env.DIALECTIC_DATA_DIR)
  : join(repoRoot, "data");
const clientDist = join(repoRoot, "packages/client/dist");
if (!existsSync(clientDist)) {
  console.warn(`warning: ${clientDist} not found; serving the API only (run pnpm build)`);
}

const app = await buildApp({
  dataDir,
  templatesDir: join(repoRoot, "templates"),
  buildDir: join(repoRoot, "templates/build"),
  llm: createLlmAdapter(process.env),
  clientDist: existsSync(clientDist) ? clientDist : null,
  logger: true,
});

let closing = false;
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    if (closing) return;
    closing = true;
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

await app.listen({ port, host });
console.log(
  `Dialectic listening on http://${host}:${port} (llm: ${process.env.DIALECTIC_LLM === "fake" ? "fake" : "claude"})`,
);
