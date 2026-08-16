import type {
  GenerateRequest,
  GenerateResult,
  ModelRuntime,
} from "./model-runtime.js";

export class FakeRuntime implements ModelRuntime {
  readonly #responses: unknown[];
  #requestCount = 0;

  constructor(responses: unknown[]) {
    this.#responses = [...responses];
  }

  get requestCount(): number {
    return this.#requestCount;
  }

  async generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>> {
    this.#requestCount += 1;
    const response = this.#responses.shift();

    if (response === undefined) {
      throw new Error(`No fake response configured for ${request.purpose}`);
    }

    return {
      value: request.schema.parse(response),
      usage: {
        inputTokens: 0,
        cachedInputTokens: 0,
        outputTokens: 0,
      },
    };
  }
}

