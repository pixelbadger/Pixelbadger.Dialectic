import type { ApiError, ErrorCode } from "@dialectic/shared";

/** An error that maps directly to an HTTP status and an API error code. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: ErrorCode;

  constructor(status: number, code: ErrorCode, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }

  toBody(): ApiError {
    return { error: { code: this.code, message: this.message } };
  }
}

export const notFound = (message: string) => new HttpError(404, "not_found", message);
export const badRequest = (message: string) => new HttpError(400, "invalid_request", message);
export const conflict = (
  code: Extract<
    ErrorCode,
    | "dialogue_open"
    | "game_over"
    | "awaiting_reply"
    | "dialogue_closed"
    | "nothing_to_retry"
    | "not_resolving"
    | "busy"
    | "incompatible_game"
  >,
  message: string,
) => new HttpError(409, code, message);
