"use client";

import type { CollaborationMessage } from "./collaboration-chat";
import { RunActivity } from "./run-activity";
import type { TimelineEvent, TimelineStep } from "./run-timeline";

export function RunEventStream({
  initialEvents,
  initialMessages = [],
  runId,
  steps,
}: {
  initialEvents: TimelineEvent[];
  initialMessages?: CollaborationMessage[];
  runId: string;
  steps: TimelineStep[];
}) {
  return (
    <RunActivity
      initialEvents={initialEvents}
      initialMessages={initialMessages}
      runId={runId}
      steps={steps}
    />
  );
}
