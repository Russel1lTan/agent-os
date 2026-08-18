import { NextResponse } from "next/server";

import { IdSchema } from "@agent-os/domain";
import { requireOwnerId } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  try {
    const [ownerId, { runId }] = await Promise.all([requireOwnerId(), params]);
    const cursor = Math.max(
      0,
      Number(new URL(request.url).searchParams.get("cursor") ?? 0),
    );
    const client = await createClient();
    const { data, error } = await client
      .from("run_events")
      .select("sequence, event_type, created_at, payload")
      .eq("owner_id", ownerId)
      .eq("run_id", IdSchema.parse(runId))
      .gt("sequence", cursor)
      .order("sequence")
      .limit(100);
    if (error) throw error;
    return NextResponse.json({ events: data ?? [] });
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}
