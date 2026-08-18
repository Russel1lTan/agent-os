import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import {
  formatEventTime,
  RunTimeline,
  type TimelineEvent,
  type TimelineStep,
} from "./run-timeline";
import { RunControls } from "./run-controls";

const steps: TimelineStep[] = [
  {
    id: "step-1",
    position: 0,
    objective: "Gather evidence",
    status: "completed",
    output: "Sources checked",
    assigneeName: "Research lead",
    attemptCount: 1,
  },
  {
    id: "step-2",
    position: 1,
    objective: "Write brief",
    status: "retry_wait",
    output: null,
    assigneeName: "Editor",
    attemptCount: 2,
  },
];

const events: TimelineEvent[] = [
  {
    sequence: 1,
    eventType: "task_queued",
    createdAt: "2026-08-17T00:00:00.000Z",
    payload: {},
  },
  {
    sequence: 2,
    eventType: "step_completed",
    createdAt: "2026-08-17T00:01:00.000Z",
    payload: { message: "Evidence complete" },
  },
];

describe("RunTimeline", () => {
  it("formats event timestamps deterministically for server hydration", () => {
    expect(formatEventTime("2026-08-17T03:45:20.903Z")).toBe("03:45 UTC");
  });

  it("renders durable events in sequence and keeps retry distinct from failure", () => {
    render(<RunTimeline events={events} steps={steps} />);

    expect(
      screen.getAllByTestId("run-event").map((event) => event.textContent),
    ).toEqual([
      expect.stringContaining("Queued"),
      expect.stringContaining("Evidence complete"),
    ]);
    expect(screen.getByText("Retrying")).toBeInTheDocument();
    expect(screen.queryByText("Failed")).not.toBeInTheDocument();
    expect(screen.getByText("Sources checked")).toBeInTheDocument();
    expect(screen.getByText("Research lead · 1 attempt")).toBeInTheDocument();
    expect(screen.getByText("Editor · 2 attempts")).toBeInTheDocument();
  });

  it("disables controls that cannot transition from a paused run", () => {
    render(
      <RunControls
        onControl={async () => ({ ok: true, stale: false })}
        runId="run-1"
        status="paused"
        version={3}
      />,
    );

    expect(screen.getByRole("button", { name: "Resume" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Pause" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("reloads the page when a control version is stale", async () => {
    const user = (await import("@testing-library/user-event")).default.setup();
    render(
      <RunControls
        onControl={async () => ({ ok: false, stale: true })}
        runId="run-1"
        status="running"
        version={3}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Pause" }));
    expect(
      await screen.findByText(
        "This run changed in another session. Reloading the latest state.",
      ),
    ).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });
});
