"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { createClient } from "@/lib/supabase/client";
import { RunTimeline, type TimelineEvent, type TimelineStep } from "./run-timeline";

type EventRow = { sequence: number; event_type: string; created_at: string; payload: Record<string, unknown> };
export function RunEventStream({ initialEvents, runId, steps }: { initialEvents: TimelineEvent[]; runId: string; steps: TimelineStep[] }) {
  const router = useRouter(); const [events, setEvents] = useState(initialEvents); const cursor = useRef(initialEvents.at(-1)?.sequence ?? 0); const inFlight = useRef(false);
  useEffect(() => {
    let polling: ReturnType<typeof setInterval> | undefined;
    const fetchAfterCursor = async () => { if (inFlight.current) return; inFlight.current = true; try { const response = await fetch(`/api/runs/${runId}/events?cursor=${cursor.current}`, { cache: "no-store" }); if (!response.ok) return; const body = await response.json() as { events: EventRow[] }; if (!body.events.length) return; cursor.current = Math.max(cursor.current, ...body.events.map((event) => event.sequence)); setEvents((current) => [...new Map([...current, ...body.events.map((event) => ({ sequence: event.sequence, eventType: event.event_type, createdAt: event.created_at, payload: event.payload }))].map((event) => [event.sequence, event])).values()].toSorted((left, right) => left.sequence - right.sequence)); router.refresh(); } finally { inFlight.current = false; } };
    const client = createClient();
    if (!client) { polling = setInterval(fetchAfterCursor, 4_000); return () => { if (polling) clearInterval(polling); }; }
    const channel = client.channel(`run-events:${runId}`).on("postgres_changes", { event: "INSERT", schema: "public", table: "run_events", filter: `run_id=eq.${runId}` }, fetchAfterCursor).subscribe((status) => { if (status === "SUBSCRIBED") { if (polling) clearInterval(polling); } else if (!polling) polling = setInterval(fetchAfterCursor, 4_000); });
    return () => { if (polling) clearInterval(polling); void channel.unsubscribe(); };
  }, [router, runId]);
  return <RunTimeline events={events} steps={steps} />;
}
