import { describe, expect, it } from "vitest";
import { z } from "zod";

import { FakeRuntime } from "./fake-runtime.js";

describe("FakeRuntime", () => {
  it("emits one successful provider-attempt audit for deterministic responses", async () => {
    const attempts: unknown[] = [];
    const result = await new FakeRuntime([{ answer: "Done" }]).generate({
      purpose: "planning",
      model: "demo",
      messages: [],
      schema: z.object({ answer: z.string() }),
      onAttempt: (attempt) => {
        attempts.push(attempt);
      },
    });

    expect(result.value).toEqual({ answer: "Done" });
    expect(attempts).toEqual([
      {
        attemptIndex: 0,
        requestClass: "planning",
        outcome: "succeeded",
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 },
      },
    ]);
  });
  it("records review as the request class for coordinator reviews", async () => {
    const attempts: unknown[] = [];
    await new FakeRuntime([
      { decision: "accept", feedback: "Looks good", summary: "Complete" },
    ]).generate({
      purpose: "review",
      model: "demo",
      messages: [],
      schema: z.object({
        decision: z.literal("accept"),
        feedback: z.string(),
        summary: z.string(),
      }),
      onAttempt: (attempt) => {
        attempts.push(attempt);
      },
    });

    expect(attempts).toMatchObject([{ requestClass: "review" }]);
  });
});
