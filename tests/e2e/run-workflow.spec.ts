import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import { RunTimeline } from "../../apps/web/src/features/runs/run-timeline";
import { createDeterministicWorkflow } from "./fake-workflow";

describe("durable run workflow", () => {
  it("retains completed steps after a browser refresh without calling OpenAI", async () => {
    const workflow = createDeterministicWorkflow();
    const run = await workflow.submit({ goal: "Prepare a product brief" });
    await workflow.process(run.id);

    const refreshed = await workflow.refresh(run.id);
    render(createElement(RunTimeline, { events: refreshed.events, steps: refreshed.steps }));

    expect(refreshed).toMatchObject({
      taskCount: 1,
      runCount: 1,
      queueItemCount: 1,
      snapshotCount: 1,
    });
    expect(screen.getAllByText("Completed")).toHaveLength(2);
    expect(screen.getByText("Deterministic brief")).toBeInTheDocument();
  });
});
