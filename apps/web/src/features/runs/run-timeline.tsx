export type TimelineEvent = {
  sequence: number;
  eventType: string;
  createdAt: string;
  payload: Record<string, unknown>;
};

export type TimelineStep = {
  id: string;
  position: number;
  objective: string;
  status:
    | "pending"
    | "leased"
    | "running"
    | "retry_wait"
    | "completed"
    | "failed"
    | "skipped"
    | "cancelled";
  output: string | null;
  assigneeName: string | null;
  attemptCount: number;
};

const EVENT_LABELS: Record<string, string> = {
  task_queued: "Queued",
  planning_started: "Planning started",
  plan_ready: "Plan ready",
  run_started: "Run started",
  synthesis_started: "Synthesizing",
  run_completed: "Completed",
  run_failed: "Failed",
  run_cancelled: "Cancelled",
};

const STEP_LABELS: Record<TimelineStep["status"], string> = {
  pending: "Pending",
  leased: "Leased",
  running: "Running",
  retry_wait: "Retrying",
  completed: "Completed",
  failed: "Failed",
  skipped: "Skipped",
  cancelled: "Cancelled",
};

function eventMessage(event: TimelineEvent) {
  const payloadMessage = event.payload.message;
  return typeof payloadMessage === "string" && payloadMessage.length > 0
    ? payloadMessage
    : (EVENT_LABELS[event.eventType] ?? event.eventType.replaceAll("_", " "));
}

export function formatEventTime(createdAt: string) {
  return `${new Date(createdAt).toISOString().slice(11, 16)} UTC`;
}

export function RunTimeline({
  events,
  steps,
}: {
  events: TimelineEvent[];
  steps: TimelineStep[];
}) {
  return (
    <section aria-label="Run timeline" className="run-timeline">
      <div className="section-heading">
        <h2>Timeline</h2>
        <span className="count">{events.length} events</span>
      </div>
      <ol className="timeline-events">
        {events
          .toSorted((left, right) => left.sequence - right.sequence)
          .map((event) => (
            <li data-testid="run-event" key={event.sequence}>
              <span aria-hidden="true" className="timeline-marker" />
              <div>
                <strong>{eventMessage(event)}</strong>
                <time dateTime={event.createdAt}>
                  {formatEventTime(event.createdAt)}
                </time>
              </div>
            </li>
          ))}
      </ol>
      <div className="run-steps">
        {steps
          .toSorted((left, right) => left.position - right.position)
          .map((step) => (
            <article className="run-step" key={step.id}>
              <div>
                <span className={`step-status step-status-${step.status}`}>
                  {STEP_LABELS[step.status]}
                </span>
                <strong>{step.objective}</strong>
              </div>
              <p className="step-meta">
                {step.assigneeName ?? "Unassigned"} · {step.attemptCount}{" "}
                attempt{step.attemptCount === 1 ? "" : "s"}
              </p>
              {step.output ? <p>{step.output}</p> : null}
            </article>
          ))}
      </div>
    </section>
  );
}
