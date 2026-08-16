import type { ZodType } from "zod";

export type ModelMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type GenerateRequest<T> = {
  purpose: "planning" | "execution" | "synthesis" | "repair";
  model: string;
  messages: ModelMessage[];
  schema: ZodType<T>;
  signal?: AbortSignal;
};

export type ModelUsage = {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
};

export type GenerateResult<T> = {
  value: T;
  usage: ModelUsage;
};

export interface ModelRuntime {
  generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>>;
}

