"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { createClient } from "@/lib/supabase/client";
import {
  RunTimeline,
  type TimelineEvent,
  type TimelineStep,
} from "./run-timeline";

type EventRow = {
  sequence: number;
  event_type: string;
  created_at: string;
  payload: Record<string, unknown>;
};
const PAGE_SIZE = 100;
export function RunEventStream({
  initialEvents,
  runId,
  steps,
}: {
  initialEvents: TimelineEvent[];
  runId: string;
  steps: TimelineStep[];
}) {
  const router = useRouter();
  const [events, setEvents] = useState(initialEvents);
  const cursor = useRef(initialEvents.at(-1)?.sequence ?? 0);
  const inFlight = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    let polling: ReturnType<typeof setInterval> | undefined;
    let disposed = false;
    let subscribed = false;
    const stopPolling = () => {
      if (polling) {
        clearInterval(polling);
        polling = undefined;
      }
    };
    const startPolling = () => {
      if (!polling) polling = setInterval(fetchAfterCursor, 4_000);
    };
    const fetchAfterCursor = async () => {
      if (disposed) return;
      if (inFlight.current) {
        pending.current = true;
        return;
      }
      inFlight.current = true;
      try {
        do {
          pending.current = false;
          const response = await fetch(
            `/api/runs/${runId}/events?cursor=${cursor.current}`,
            { cache: "no-store" },
          );
          if (!response.ok || disposed) return;
          const body = (await response.json()) as { events: EventRow[] };
          if (!body.events.length) break;
          cursor.current = Math.max(
            cursor.current,
            ...body.events.map((event) => event.sequence),
          );
          setEvents((current) =>
            [
              ...new Map(
                [
                  ...current,
                  ...body.events.map((event) => ({
                    sequence: event.sequence,
                    eventType: event.event_type,
                    createdAt: event.created_at,
                    payload: event.payload,
                  })),
                ].map((event) => [event.sequence, event]),
              ).values(),
            ].toSorted((left, right) => left.sequence - right.sequence),
          );
          router.refresh();
          if (body.events.length < PAGE_SIZE && !pending.current) break;
        } while (true);
      } finally {
        inFlight.current = false;
        if (pending.current && !disposed) void fetchAfterCursor();
      }
    };
    const client = createClient();
    if (!client) {
      startPolling();
      return () => {
        disposed = true;
        stopPolling();
      };
    }
    const channel = client
      .channel(`run-events:${runId}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "run_events",
          filter: `run_id=eq.${runId}`,
        },
        fetchAfterCursor,
      )
      .subscribe((status) => {
        if (disposed) return;
        subscribed = status === "SUBSCRIBED";
        if (subscribed) {
          void fetchAfterCursor().finally(() => {
            if (subscribed && !disposed) stopPolling();
          });
        } else startPolling();
      });
    return () => {
      disposed = true;
      stopPolling();
      void channel.unsubscribe();
    };
  }, [router, runId]);
  return <RunTimeline events={events} steps={steps} />;
}
