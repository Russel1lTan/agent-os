export type RunStatus =
  | "queued"
  | "planning"
  | "ready"
  | "running"
  | "synthesizing"
  | "pause_requested"
  | "paused"
  | "cancel_requested"
  | "waiting_for_approval"
  | "completed"
  | "failed"
  | "cancelled";

export type RunAction =
  | { type: "START_PLANNING" }
  | { type: "PLAN_READY" }
  | { type: "START_RUNNING" }
  | { type: "START_SYNTHESIS" }
  | { type: "REQUEST_PAUSE" }
  | { type: "PAUSE" }
  | { type: "RESUME" }
  | { type: "REQUEST_CANCEL" }
  | { type: "CANCEL" }
  | { type: "REQUEST_APPROVAL" }
  | { type: "APPROVE" }
  | { type: "COMPLETE" }
  | { type: "FAIL" };

export type RunState = Readonly<{
  status: RunStatus;
  version: number;
}>;

type Transition = Readonly<{
  from: readonly RunStatus[];
  to: RunStatus;
}>;

const transitions: Record<RunAction["type"], Transition> = {
  START_PLANNING: { from: ["queued"], to: "planning" },
  PLAN_READY: { from: ["planning"], to: "ready" },
  START_RUNNING: { from: ["ready"], to: "running" },
  START_SYNTHESIS: { from: ["running"], to: "synthesizing" },
  REQUEST_PAUSE: {
    from: ["planning", "ready", "running"],
    to: "pause_requested",
  },
  PAUSE: { from: ["pause_requested"], to: "paused" },
  RESUME: { from: ["paused"], to: "queued" },
  REQUEST_CANCEL: {
    from: ["queued", "planning", "ready", "running", "paused"],
    to: "cancel_requested",
  },
  CANCEL: { from: ["cancel_requested"], to: "cancelled" },
  REQUEST_APPROVAL: {
    from: ["planning", "running"],
    to: "waiting_for_approval",
  },
  APPROVE: { from: ["waiting_for_approval"], to: "queued" },
  COMPLETE: { from: ["synthesizing"], to: "completed" },
  FAIL: {
    from: [
      "planning",
      "ready",
      "running",
      "synthesizing",
      "waiting_for_approval",
    ],
    to: "failed",
  },
};

export function transitionRun(state: RunState, action: RunAction): RunState {
  const transition = transitions[action.type];

  if (!transition.from.includes(state.status)) {
    throw new Error(`Cannot ${action.type} from ${state.status}`);
  }

  return {
    status: transition.to,
    version: state.version + 1,
  };
}
