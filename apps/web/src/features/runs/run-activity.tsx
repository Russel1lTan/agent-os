"use client";

import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { createClient } from "../../lib/supabase/client";
import {
  CollaborationChat,
  type CollaborationMessage,
} from "./collaboration-chat";
import {
  RunTimeline,
  type TimelineEvent,
  type TimelineStep,
} from "./run-timeline";

export type RunActivityPage = Readonly<{
  events: readonly TimelineEvent[];
  messages: readonly CollaborationMessage[];
  eventCursor: number;
  messageCursor: number;
}>;

const PAGE_SIZE = 100;
const POLL_INTERVAL_MS = 4_000;

function mergeBySequence<T extends { sequence: number }>(
  current: readonly T[],
  incoming: readonly T[],
) {
  return [
    ...new Map(
      [...current, ...incoming].map((item) => [item.sequence, item]),
    ).values(),
  ].toSorted((left, right) => left.sequence - right.sequence);
}

export function mergeRunActivity(
  current: RunActivityPage,
  incoming: RunActivityPage,
): RunActivityPage {
  return {
    events: mergeBySequence(current.events, incoming.events),
    messages: mergeBySequence(current.messages, incoming.messages),
    eventCursor: Math.max(current.eventCursor, incoming.eventCursor),
    messageCursor: Math.max(current.messageCursor, incoming.messageCursor),
  };
}

export function RunActivity({
  initialEvents,
  initialMessages,
  runId,
  steps,
}: {
  initialEvents: readonly TimelineEvent[];
  initialMessages: readonly CollaborationMessage[];
  runId: string;
  steps: TimelineStep[];
}) {
  const router = useRouter();
  const refresh = useRef(router.refresh);
  useEffect(() => {
    refresh.current = router.refresh;
  }, [router.refresh]);
  const [activeView, setActiveView] = useState<"collaboration" | "timeline">(
    "collaboration",
  );
  const tabRefs = useRef<
    Record<"collaboration" | "timeline", HTMLButtonElement | null>
  >({ collaboration: null, timeline: null });
  const [activity, setActivity] = useState<RunActivityPage>(() => ({
    events: [...initialEvents],
    messages: [...initialMessages],
    eventCursor: initialEvents.at(-1)?.sequence ?? 0,
    messageCursor: initialMessages.at(-1)?.sequence ?? 0,
  }));
  const cursors = useRef({
    event: initialEvents.at(-1)?.sequence ?? 0,
    message: initialMessages.at(-1)?.sequence ?? 0,
  });
  const inFlight = useRef(false);
  const pending = useRef(false);

  useEffect(() => {
    let polling: ReturnType<typeof setInterval> | undefined;
    let disposed = false;
    let subscribed = false;

    const fetchAfterCursors = async () => {
      if (disposed) return false;
      if (inFlight.current) {
        pending.current = true;
        return false;
      }
      inFlight.current = true;
      try {
        do {
          pending.current = false;
          const query = new URLSearchParams({
            eventCursor: String(cursors.current.event),
            messageCursor: String(cursors.current.message),
          });
          const response = await fetch(`/api/runs/${runId}/events?${query}`, {
            cache: "no-store",
          });
          if (!response.ok || disposed) return false;
          const page = (await response.json()) as RunActivityPage;
          const changed = page.events.length > 0 || page.messages.length > 0;
          cursors.current = {
            event: Math.max(cursors.current.event, page.eventCursor),
            message: Math.max(cursors.current.message, page.messageCursor),
          };
          if (changed) {
            setActivity((current) => mergeRunActivity(current, page));
            refresh.current();
          }
          if (
            ((page.events.length < PAGE_SIZE &&
              page.messages.length < PAGE_SIZE) ||
              !changed) &&
            !pending.current
          ) {
            break;
          }
        } while (!disposed);
        return !disposed;
      } catch {
        return false;
      } finally {
        inFlight.current = false;
      }
    };
    const stopPolling = () => {
      if (polling) {
        clearInterval(polling);
        polling = undefined;
      }
    };
    function catchUp() {
      void fetchAfterCursors().then((successful) => {
        if (disposed) return;
        if (successful && subscribed) stopPolling();
        else startPolling();
      });
    }
    function startPolling() {
      if (!polling) polling = setInterval(catchUp, POLL_INTERVAL_MS);
    }

    startPolling();
    catchUp();
    const client = createClient();
    if (!client) {
      return () => {
        disposed = true;
        stopPolling();
      };
    }

    const channel = client
      .channel(`run-activity:${runId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "run_events",
          filter: `run_id=eq.${runId}`,
        },
        catchUp,
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "run_messages",
          filter: `run_id=eq.${runId}`,
        },
        catchUp,
      )
      .subscribe((status) => {
        if (disposed) return;
        subscribed = status === "SUBSCRIBED";
        if (subscribed) catchUp();
        else startPolling();
      });

    return () => {
      disposed = true;
      subscribed = false;
      stopPolling();
      void channel.unsubscribe();
    };
  }, [runId]);
  const selectTab = (next: "collaboration" | "timeline") => {
    setActiveView(next);
    tabRefs.current[next]?.focus();
  };
  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next =
      event.key === "Home"
        ? "collaboration"
        : event.key === "End"
          ? "timeline"
          : event.key === "ArrowRight"
            ? activeView === "collaboration"
              ? "timeline"
              : "collaboration"
            : event.key === "ArrowLeft"
              ? activeView === "timeline"
                ? "collaboration"
                : "timeline"
              : null;
    if (next === null) return;
    event.preventDefault();
    selectTab(next);
  };

  return (
    <div className="run-activity">
      <div
        aria-label="Run activity views"
        className="run-activity-tabs"
        role="tablist"
      >
        <button
          aria-controls="collaboration-panel"
          aria-selected={activeView === "collaboration"}
          id="collaboration-tab"
          onClick={() => setActiveView("collaboration")}
          onKeyDown={handleTabKeyDown}
          ref={(node) => {
            tabRefs.current.collaboration = node;
          }}
          role="tab"
          tabIndex={activeView === "collaboration" ? 0 : -1}
          type="button"
        >
          Collaboration
        </button>
        <button
          aria-controls="timeline-panel"
          aria-selected={activeView === "timeline"}
          id="timeline-tab"
          onClick={() => setActiveView("timeline")}
          onKeyDown={handleTabKeyDown}
          ref={(node) => {
            tabRefs.current.timeline = node;
          }}
          role="tab"
          tabIndex={activeView === "timeline" ? 0 : -1}
          type="button"
        >
          Timeline
        </button>
      </div>
      {activeView === "collaboration" ? (
        <div
          aria-labelledby="collaboration-tab"
          id="collaboration-panel"
          role="tabpanel"
        >
          <CollaborationChat messages={activity.messages} />
        </div>
      ) : (
        <div aria-labelledby="timeline-tab" id="timeline-panel" role="tabpanel">
          <RunTimeline events={[...activity.events]} steps={steps} />
        </div>
      )}
    </div>
  );
}
