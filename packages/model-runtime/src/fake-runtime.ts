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
      await request.onAttempt?.({
        attemptIndex: 0,
        requestClass: request.purpose,
        outcome: "provider_error",
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      });
      throw new Error(`No fake response configured for ${request.purpose}`);
    }

    const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
    let value: T;
    try {
      value = request.schema.parse(response);
    } catch (caught) {
      await request.onAttempt?.({
        attemptIndex: 0,
        requestClass: request.purpose,
        outcome: "schema_invalid",
        usage,
      });
      throw caught;
    }
    await request.onAttempt?.({
      attemptIndex: 0,
      requestClass: request.purpose,
      outcome: "succeeded",
      usage,
    });

    return {
      value,
      usage,
    };
  }
}
