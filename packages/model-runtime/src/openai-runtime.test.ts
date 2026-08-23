import { APIConnectionError, APIUserAbortError } from "openai";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { RuntimeError } from "./errors.js";
import {
  OpenAIRuntime,
  type OpenAIResponse,
  type OpenAIResponsesClient,
} from "./openai-runtime.js";

const ResultSchema = z.object({ answer: z.string() });

type UsageFixture = {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
};

function response(
  outputText: string,
  usage: UsageFixture | "missing" = {
    inputTokens: 42,
    cachedTokens: 12,
    outputTokens: 9,
  },
): OpenAIResponse {
  return {
    output_text: outputText,
    incomplete_details: null,
    output: [],
    ...(usage === "missing"
      ? {}
      : {
          usage: {
            input_tokens: usage.inputTokens,
            input_tokens_details: {
              cached_tokens: usage.cachedTokens,
              cache_write_tokens: 0,
            },
            output_tokens: usage.outputTokens,
            output_tokens_details: { reasoning_tokens: 0 },
            total_tokens: usage.inputTokens + usage.outputTokens,
          },
        }),
  };
}

class ScriptedClient implements OpenAIResponsesClient {
  readonly requests: Array<{
    body: Parameters<OpenAIResponsesClient["create"]>[0];
    options: Parameters<OpenAIResponsesClient["create"]>[1];
  }> = [];

  constructor(private readonly script: Array<OpenAIResponse | Error>) {}

  async create(
    body: Parameters<OpenAIResponsesClient["create"]>[0],
    options?: Parameters<OpenAIResponsesClient["create"]>[1],
  ): Promise<OpenAIResponse> {
    this.requests.push({ body, options });
    const next = this.script.shift();
    if (next === undefined) throw new Error("No scripted OpenAI response");
    if (next instanceof Error) throw next;
    return next;
  }
}

function generate(runtime: OpenAIRuntime, signal?: AbortSignal) {
  return runtime.generate({
    purpose: "execution",
    model: "gpt-5",
    messages: [
      { role: "system", content: "Return a concise answer." },
      { role: "user", content: "What is durable execution?" },
    ],
    schema: ResultSchema,
    ...(signal === undefined ? {} : { signal }),
  });
}

function providerError(status: number | undefined, message: string): Error {
  return Object.assign(new Error(message), { status });
}

describe("OpenAIRuntime", () => {
  it("forwards layered messages and returns parsed output with normalized usage", async () => {
    const client = new ScriptedClient([
      response(JSON.stringify({ answer: "Persist progress." })),
    ]);
    const runtime = new OpenAIRuntime(client);

    const result = await generate(runtime);

    expect(result).toEqual({
      value: { answer: "Persist progress." },
      usage: { inputTokens: 42, cachedInputTokens: 12, outputTokens: 9 },
    });
    expect(client.requests[0]?.body).toMatchObject({
      model: "gpt-5",
      input: [
        { role: "system", content: "Return a concise answer." },
        { role: "user", content: "What is durable execution?" },
      ],
      text: {
        format: {
          type: "json_schema",
          name: "agent_os_execution",
          strict: true,
        },
      },
    });
  });

  it("maps validated sampling and output limits for a temperature-capable model", async () => {
    const client = new ScriptedClient([
      response(JSON.stringify({ answer: "Bounded" })),
    ]);

    await new OpenAIRuntime(client).generate({
      purpose: "execution",
      model: "gpt-4.1",
      temperature: 0.35,
      maxOutputTokens: 777,
      messages: [],
      schema: ResultSchema,
    });

    expect(client.requests[0]?.body).toMatchObject({
      temperature: 0.35,
      max_output_tokens: 777,
    });
  });

  it("omits unsupported temperature while preserving the output limit for a reasoning model", async () => {
    const client = new ScriptedClient([
      response(JSON.stringify({ answer: "Bounded" })),
    ]);

    await new OpenAIRuntime(client).generate({
      purpose: "execution",
      model: "gpt-5",
      temperature: 0.35,
      maxOutputTokens: 888,
      messages: [],
      schema: ResultSchema,
    });

    expect(client.requests[0]?.body).toMatchObject({
      max_output_tokens: 888,
    });
    expect(client.requests[0]?.body).not.toHaveProperty("temperature");
  });

  it.each([
    ["gpt-4.1", true],
    ["gpt-4.1-mini-2025-04-14", true],
    ["gpt-4o", true],
    ["gpt-4o-mini-2024-07-18", true],
    ["gpt-5.6", false],
    ["gpt-5.6-sol", false],
    ["gpt-5.3-codex", false],
    ["o4-mini", false],
    ["future-openai-model", false],
  ] as const)(
    "applies fail-closed temperature capability for %s",
    async (model, supported) => {
      const client = new ScriptedClient([
        response(JSON.stringify({ answer: "Bounded" })),
      ]);

      await new OpenAIRuntime(client).generate({
        purpose: "execution",
        model,
        temperature: 0.35,
        maxOutputTokens: 777,
        messages: [],
        schema: ResultSchema,
      });

      expect(client.requests[0]?.body).toMatchObject({
        max_output_tokens: 777,
      });
      if (supported) {
        expect(client.requests[0]?.body).toMatchObject({ temperature: 0.35 });
      } else {
        expect(client.requests[0]?.body).not.toHaveProperty("temperature");
      }
    },
  );

  it.each([
    [{ temperature: -0.1 }, "temperature"],
    [{ temperature: 2.1 }, "temperature"],
    [{ maxOutputTokens: 0 }, "maxOutputTokens"],
    [{ maxOutputTokens: 1.5 }, "maxOutputTokens"],
  ] as const)(
    "rejects invalid runtime parameter %s before contacting OpenAI",
    async (parameters, field) => {
      const client = new ScriptedClient([]);

      const error = await new OpenAIRuntime(client)
        .generate({
          purpose: "execution",
          model: "gpt-4.1",
          ...parameters,
          messages: [],
          schema: ResultSchema,
        })
        .catch((caught: unknown) => caught);

      expect(error).toMatchObject({
        code: "invalid_request",
        parameter: field,
      });
      expect(client.requests).toHaveLength(0);
    },
  );

  it("propagates the caller abort signal to the SDK request", async () => {
    const controller = new AbortController();
    const client = new ScriptedClient([
      response(JSON.stringify({ answer: "Done" })),
    ]);

    await generate(new OpenAIRuntime(client), controller.signal);

    expect(client.requests[0]?.options?.signal).toBe(controller.signal);
  });

  it("allows one malformed-output repair and accounts for both responses", async () => {
    const client = new ScriptedClient([
      response("not json", {
        inputTokens: 30,
        cachedTokens: 10,
        outputTokens: 4,
      }),
      response(JSON.stringify({ answer: "Repaired" }), {
        inputTokens: 20,
        cachedTokens: 5,
        outputTokens: 3,
      }),
    ]);

    const result = await generate(new OpenAIRuntime(client));

    expect(result).toEqual({
      value: { answer: "Repaired" },
      usage: { inputTokens: 50, cachedInputTokens: 15, outputTokens: 7 },
    });
    expect(client.requests).toHaveLength(2);
  });

  it("emits an audit attempt for both the initial provider request and its repair", async () => {
    const attempts: unknown[] = [];
    const runtime = new OpenAIRuntime(
      new ScriptedClient([
        response("not json", {
          inputTokens: 30,
          cachedTokens: 10,
          outputTokens: 4,
        }),
        response(JSON.stringify({ answer: "Repaired" }), {
          inputTokens: 20,
          cachedTokens: 5,
          outputTokens: 3,
        }),
      ]),
    );

    await runtime.generate({
      purpose: "execution",
      model: "gpt-5",
      messages: [],
      schema: ResultSchema,
      onAttempt: (attempt) => {
        attempts.push(attempt);
      },
    });

    expect(attempts).toEqual([
      {
        attemptIndex: 0,
        requestClass: "execution",
        outcome: "schema_invalid",
        usage: { inputTokens: 30, cachedInputTokens: 10, outputTokens: 4 },
      },
      {
        attemptIndex: 1,
        requestClass: "repair",
        outcome: "succeeded",
        usage: { inputTokens: 20, cachedInputTokens: 5, outputTokens: 3 },
      },
    ]);
  });

  it("emits a zero-usage attempt when the provider request fails", async () => {
    const attempts: unknown[] = [];
    const runtime = new OpenAIRuntime(
      new ScriptedClient([providerError(500, "provider failure")]),
    );

    await runtime
      .generate({
        purpose: "execution",
        model: "gpt-5",
        messages: [],
        schema: ResultSchema,
        onAttempt: (attempt) => {
          attempts.push(attempt);
        },
      })
      .catch(() => undefined);

    expect(attempts).toEqual([
      {
        attemptIndex: 0,
        requestClass: "execution",
        outcome: "provider_error",
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      },
    ]);
  });

  it("stops after one failed schema repair and reports invalid output", async () => {
    const client = new ScriptedClient([
      response(JSON.stringify({ wrong: true })),
      response(JSON.stringify({ stillWrong: true })),
    ]);

    const error = await generate(new OpenAIRuntime(client)).catch(
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(RuntimeError);
    expect(error).toMatchObject({ code: "invalid_output", retryable: false });
    expect(client.requests).toHaveLength(2);
  });

  it("treats missing provider usage as zero instead of throwing", async () => {
    const runtime = new OpenAIRuntime(
      new ScriptedClient([
        response(JSON.stringify({ answer: "Done" }), "missing"),
      ]),
    );

    await expect(generate(runtime)).resolves.toMatchObject({
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
    });
  });

  it.each([
    [429, "rate_limited", true],
    [500, "transient_network", true],
    [400, "invalid_request", false],
    [401, "authentication", false],
    [403, "policy", false],
  ] as const)(
    "classifies provider status %s as %s",
    async (status, code, retryable) => {
      const runtime = new OpenAIRuntime(
        new ScriptedClient([providerError(status, "provider failure")]),
      );
      const error = await generate(runtime).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(RuntimeError);
      expect(error).toMatchObject({ code, retryable });
    },
  );

  it("classifies a real SDK connection failure as retryable", async () => {
    const runtime = new OpenAIRuntime(
      new ScriptedClient([new APIConnectionError({ message: "socket reset" })]),
    );
    const error = await generate(runtime).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "transient_network", retryable: true });
  });

  it("classifies a real SDK abort as cancellation", async () => {
    const runtime = new OpenAIRuntime(
      new ScriptedClient([new APIUserAbortError()]),
    );
    const error = await generate(runtime).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "cancelled", retryable: false });
  });

  it("classifies an incomplete content-filter response as policy", async () => {
    const filtered: OpenAIResponse = {
      ...response(""),
      incomplete_details: { reason: "content_filter" },
    };
    const error = await generate(
      new OpenAIRuntime(new ScriptedClient([filtered])),
    ).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "policy", retryable: false });
  });

  it("emits the provider usage before surfacing a policy outcome", async () => {
    const attempts: unknown[] = [];
    const filtered: OpenAIResponse = {
      ...response("", { inputTokens: 4, cachedTokens: 1, outputTokens: 0 }),
      incomplete_details: { reason: "content_filter" },
    };

    await new OpenAIRuntime(new ScriptedClient([filtered]))
      .generate({
        purpose: "synthesis",
        model: "gpt-5",
        messages: [],
        schema: ResultSchema,
        onAttempt: (attempt) => {
          attempts.push(attempt);
        },
      })
      .catch(() => undefined);

    expect(attempts).toEqual([
      {
        attemptIndex: 0,
        requestClass: "synthesis",
        outcome: "policy",
        usage: { inputTokens: 4, cachedInputTokens: 1, outputTokens: 0 },
      },
    ]);
  });

  it("classifies a model refusal as policy without a repair call", async () => {
    const refusal: OpenAIResponse = {
      ...response(""),
      output: [
        {
          id: "message-1",
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "refusal", refusal: "I cannot help with that." }],
        },
      ],
    };
    const client = new ScriptedClient([refusal]);
    const error = await generate(new OpenAIRuntime(client)).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ code: "policy", retryable: false });
    expect(client.requests).toHaveLength(1);
  });

  it("does not copy an API key from provider diagnostics", async () => {
    const secret = "sk-project-do-not-leak";
    const runtime = new OpenAIRuntime(
      new ScriptedClient([providerError(401, `Invalid API key: ${secret}`)]),
    );
    const error = await generate(runtime).catch((caught: unknown) => caught);
    const diagnostics = `${String(error)} ${JSON.stringify(error)}`;
    expect(diagnostics).not.toContain(secret);
    expect(diagnostics).toContain("authentication");
  });
});
