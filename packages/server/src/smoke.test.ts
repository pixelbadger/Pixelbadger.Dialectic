import { SCHEMA_VERSION } from "@dialectic/shared";
import { expect, test } from "vitest";

test("server can import the shared package across the workspace symlink", () => {
  expect(SCHEMA_VERSION).toBe(1);
});
