import { describe, expect, it } from "vitest";

import { transitionRun, type RunState } from "./run.js";

describe("transitionRun", () => {
  it("moves a queued run through the successful path", () => {
    let run: RunState = { status: "queued", version: 0 };

    run = transitionRun(run, { type: "START_PLANNING" });
    run = transitionRun(run, { type: "PLAN_READY" });
    run = transitionRun(run, { type: "START_RUNNING" });
    run = transitionRun(run, { type: "START_SYNTHESIS" });
    run = transitionRun(run, { type: "COMPLETE" });

    expect(run).toEqual({ status: "completed", version: 5 });
  });

  it("rejects completing a run that is still queued", () => {
    expect(() =>
      transitionRun(
        { status: "queued", version: 2 },
        { type: "COMPLETE" },
      ),
    ).toThrow("Cannot COMPLETE from queued");
  });
});
