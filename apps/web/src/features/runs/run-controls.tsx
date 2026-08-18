"use client";

import type { RunStatus } from "@agent-os/domain";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

export type RunControlResult = {
  ok: boolean;
  stale: boolean;
  message?: string;
};
export type RunControl = "pause" | "resume" | "cancel";

type RunControlsProps = {
  runId: string;
  status: RunStatus;
  version: number;
  onControl: (
    runId: string,
    action: RunControl,
    version: number,
  ) => Promise<RunControlResult>;
};

const PAUSEABLE: RunStatus[] = ["planning", "ready", "running"];
const CANCELLABLE: RunStatus[] = [
  "queued",
  "planning",
  "ready",
  "running",
  "paused",
];

export function RunControls({
  onControl,
  runId,
  status,
  version,
}: RunControlsProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);

  function submit(action: RunControl) {
    startTransition(async () => {
      const result = await onControl(runId, action, version);
      if (result.stale) {
        setMessage(
          "This run changed in another session. Reloading the latest state.",
        );
        router.refresh();
        return;
      }
      setMessage(
        result.message ??
          (result.ok ? null : "The run control could not be applied."),
      );
      if (result.ok) router.refresh();
    });
  }

  const canPause = PAUSEABLE.includes(status);
  const canResume = status === "paused";
  const canCancel = CANCELLABLE.includes(status);

  return (
    <section aria-label="Run controls" className="run-controls">
      <div>
        <span className={`run-status run-status-${status}`}>
          {status.replaceAll("_", " ")}
        </span>
        <span className="version-label">v{version}</span>
      </div>
      <div className="run-control-buttons">
        <button
          disabled={pending || !canPause}
          onClick={() => submit("pause")}
          type="button"
        >
          Pause
        </button>
        <button
          disabled={pending || !canResume}
          onClick={() => submit("resume")}
          type="button"
        >
          Resume
        </button>
        <button
          className="danger-button"
          disabled={pending || !canCancel}
          onClick={() => submit("cancel")}
          type="button"
        >
          Cancel
        </button>
      </div>
      {message ? (
        <p aria-live="polite" className="field-hint">
          {message}
        </p>
      ) : null}
    </section>
  );
}
