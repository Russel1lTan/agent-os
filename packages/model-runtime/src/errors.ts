export type RuntimeErrorCode =
  | "rate_limited"
  | "transient_network"
  | "invalid_request"
  | "authentication"
  | "policy"
  | "cancelled"
  | "invalid_output";

const RETRYABLE_CODES = new Set<RuntimeErrorCode>([
  "rate_limited",
  "transient_network",
]);

export class RuntimeError extends Error {
  readonly retryable: boolean;

  constructor(readonly code: RuntimeErrorCode) {
    super(`OpenAI runtime error: ${code}`);
    this.name = "RuntimeError";
    this.retryable = RETRYABLE_CODES.has(code);
  }
}

type ProviderErrorShape = {
  name?: unknown;
  status?: unknown;
  code?: unknown;
};

export function classifyOpenAIError(caught: unknown): RuntimeError {
  if (caught instanceof RuntimeError) {
    return caught;
  }

  const error =
    caught !== null && typeof caught === "object"
      ? (caught as ProviderErrorShape)
      : {};
  const name = typeof error.name === "string" ? error.name : "";
  const status = typeof error.status === "number" ? error.status : undefined;
  const providerCode = typeof error.code === "string" ? error.code : "";

  if (caught instanceof APIUserAbortError || name === "AbortError") {
    return new RuntimeError("cancelled");
  }
  if (
    name === "ContentFilterFinishReasonError" ||
    providerCode === "content_filter" ||
    status === 403
  ) {
    return new RuntimeError("policy");
  }
  if (status === 401) {
    return new RuntimeError("authentication");
  }
  if (status === 429) {
    return new RuntimeError("rate_limited");
  }
  if (
    caught instanceof APIConnectionError ||
    status === 408 ||
    status === 409 ||
    (status !== undefined && status >= 500)
  ) {
    return new RuntimeError("transient_network");
  }
  return new RuntimeError("invalid_request");
}
import { APIConnectionError, APIUserAbortError } from "openai";
