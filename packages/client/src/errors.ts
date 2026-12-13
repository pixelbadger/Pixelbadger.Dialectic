import { ApiRequestError } from "./api.ts";

export interface UiError {
  code: string;
  message: string;
}

export function toUiError(e: unknown): UiError {
  if (e instanceof ApiRequestError) return { code: e.code, message: e.message };
  return { code: "unknown", message: e instanceof Error ? e.message : "Something went wrong" };
}
