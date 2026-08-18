import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type {
  Response,
  ResponseCreateParamsNonStreaming,
} from "openai/resources/responses/responses";

import { RuntimeError, classifyOpenAIError } from "./errors.js";
import type {
  GenerateRequest,
  GenerateResult,
  ModelRuntime,
  ModelUsage,
} from "./model-runtime.js";

export type OpenAIResponse = Pick<
  Response,
  "output_text" | "usage" | "incomplete_details" | "output"
>;

type OpenAIRequestOptions = Parameters<OpenAI["responses"]["create"]>[1];

export interface OpenAIResponsesClient {
  create(
    body: ResponseCreateParamsNonStreaming,
    options?: OpenAIRequestOptions,
  ): Promise<OpenAIResponse>;
}

function emptyUsage(): ModelUsage {
  return {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
  };
}

function addUsage(total: ModelUsage, response: OpenAIResponse): ModelUsage {
  const usage = response.usage;
  if (usage === undefined) {
    return total;
  }
  return {
    inputTokens: total.inputTokens + usage.input_tokens,
    cachedInputTokens:
      total.cachedInputTokens + usage.input_tokens_details.cached_tokens,
    outputTokens: total.outputTokens + usage.output_tokens,
  };
}

function usageFor(response: OpenAIResponse): ModelUsage {
  return addUsage(emptyUsage(), response);
}

async function emitAttempt<T>(
  request: GenerateRequest<T>,
  attempt: Parameters<NonNullable<GenerateRequest<T>["onAttempt"]>>[0],
): Promise<void> {
  await request.onAttempt?.(attempt);
}

function responseName(purpose: GenerateRequest<unknown>["purpose"]): string {
  return `agent_os_${purpose}`;
}

function invalidRuntimeParameter(parameter: "temperature" | "maxOutputTokens") {
  return Object.assign(new RuntimeError("invalid_request"), { parameter });
}

function validateRuntimeParameters(request: GenerateRequest<unknown>): void {
  if (
    request.temperature !== undefined &&
    (!Number.isFinite(request.temperature) ||
      request.temperature < 0 ||
      request.temperature > 2)
  ) {
    throw invalidRuntimeParameter("temperature");
  }
  if (
    request.maxOutputTokens !== undefined &&
    (!Number.isInteger(request.maxOutputTokens) || request.maxOutputTokens <= 0)
  ) {
    throw invalidRuntimeParameter("maxOutputTokens");
  }
}

function supportsTemperature(model: string): boolean {
  const normalized = model.toLocaleLowerCase();
  return !(
    /^o(?:1|3|4)(?:-|$)/u.test(normalized) ||
    /^gpt-5(?:$|-(?:mini|nano)(?:$|-\d{4}-\d{2}-\d{2}$)|-\d{4}-\d{2}-\d{2}$)/u.test(
      normalized,
    ) ||
    normalized.endsWith("-pro")
  );
}

export class OpenAIRuntime implements ModelRuntime {
  constructor(private readonly client: OpenAIResponsesClient) {}

  async generate<T>(request: GenerateRequest<T>): Promise<GenerateResult<T>> {
    validateRuntimeParameters(request);
    let usage = emptyUsage();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const repairMessage =
        attempt === 0
          ? []
          : [
              {
                role: "user" as const,
                content:
                  "The previous result did not match the required schema. Return a corrected result only.",
              },
            ];
      let response: OpenAIResponse;

      try {
        response = await this.client.create(
          {
            model: request.model,
            ...(request.maxOutputTokens === undefined
              ? {}
              : { max_output_tokens: request.maxOutputTokens }),
            ...(request.temperature === undefined ||
            !supportsTemperature(request.model)
              ? {}
              : { temperature: request.temperature }),
            input: [...request.messages, ...repairMessage],
            text: {
              format: zodTextFormat(
                request.schema,
                responseName(request.purpose),
              ),
            },
          },
          { signal: request.signal ?? null },
        );
      } catch (caught) {
        await emitAttempt(request, {
          requestClass: attempt === 0 ? request.purpose : "repair",
          attemptIndex: attempt,
          outcome: "provider_error",
          usage: emptyUsage(),
        });
        throw classifyOpenAIError(caught);
      }

      const attemptUsage = usageFor(response);
      usage = addUsage(usage, response);
      if (
        response.incomplete_details?.reason === "content_filter" ||
        response.output.some(
          (item) =>
            item.type === "message" &&
            item.content.some((part) => part.type === "refusal"),
        )
      ) {
        await emitAttempt(request, {
          requestClass: attempt === 0 ? request.purpose : "repair",
          attemptIndex: attempt,
          outcome: "policy",
          usage: attemptUsage,
        });
        throw new RuntimeError("policy");
      }

      let decoded: unknown;
      try {
        decoded = JSON.parse(response.output_text) as unknown;
      } catch {
        await emitAttempt(request, {
          requestClass: attempt === 0 ? request.purpose : "repair",
          attemptIndex: attempt,
          outcome: "schema_invalid",
          usage: attemptUsage,
        });
        if (attempt === 0) {
          continue;
        }
        throw new RuntimeError("invalid_output");
      }

      const parsed = request.schema.safeParse(decoded);
      if (parsed.success) {
        await emitAttempt(request, {
          requestClass: attempt === 0 ? request.purpose : "repair",
          attemptIndex: attempt,
          outcome: "succeeded",
          usage: attemptUsage,
        });
        return { value: parsed.data, usage };
      }
      await emitAttempt(request, {
        requestClass: attempt === 0 ? request.purpose : "repair",
        attemptIndex: attempt,
        outcome: "schema_invalid",
        usage: attemptUsage,
      });
    }

    throw new RuntimeError("invalid_output");
  }
}

export function createOpenAIRuntime(apiKey: string): OpenAIRuntime {
  const sdk = new OpenAI({ apiKey });
  return new OpenAIRuntime({
    async create(body, options) {
      return sdk.responses.create(body, options);
    },
  });
}
