import { join } from "node:path";
import { ensureTemplatesBuilt } from "./build.ts";
import { TemplateError } from "./compile.ts";

const root = join(import.meta.dirname, "..", "..", "..", "..");
try {
  const summaries = ensureTemplatesBuilt(join(root, "templates"), join(root, "templates", "build"));
  for (const s of summaries) console.log(`${s.id}: ${s.title}`);
  if (summaries.length === 0) console.log("no templates found");
} catch (e) {
  if (e instanceof TemplateError) {
    console.error(e.message);
    process.exit(1);
  }
  throw e;
}
