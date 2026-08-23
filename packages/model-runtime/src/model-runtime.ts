import type { ZodType } from "zod";

export type ModelMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type GenerateRequest<T> = {
  purpose: "planning" | "execution" | "synthesis" | "repair" | "review";
  model: string;
  temperature?: number;
  maxOutputTokens?: number;
  messages: ModelMessage[];
  schema: ZodType<T>;
  signal?: AbortSignal;
  onAttempt?: (attempt: ModelAttempt) => Promise<void> | void;
};

export type ModelUsage = {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
};

export type ModelAttempt = {
  attemptIndex: number;
  requestClass: "planning" | "execution" | "synthesis" | "repair" | "review";
  outcome: "succeeded" | "schema_invalid" | "policy" | "provider_error";
  usage: ModelUsage;
};

export type GenerateResult<T> = {
  value: T;
  usage: ModelUsage;
};

export interface ModelRuntime {
  generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>>;
}
