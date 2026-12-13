import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Removes the temp data dir that playwright.config.ts created for this run.
// Refuses to delete anything that is not a dialectic-e2e-* directory under os.tmpdir().
export default function globalTeardown(): void {
  const dir = process.env.DIALECTIC_E2E_DATA_DIR;
  if (!dir) return;
  const resolved = path.resolve(dir);
  const tmp = path.resolve(os.tmpdir());
  const underTmp = resolved.startsWith(tmp + path.sep);
  if (!underTmp || !path.basename(resolved).startsWith("dialectic-e2e-")) {
    throw new Error(`refusing to remove ${resolved}: not a dialectic-e2e temp dir under ${tmp}`);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
}
