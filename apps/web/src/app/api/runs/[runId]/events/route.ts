import { NextResponse } from "next/server";

import { IdSchema } from "@agent-os/domain";
import { requireOwnerId } from "@/lib/auth";
import { loadRunActivity } from "@/lib/run-data";

function cursorFrom(url: URL, name: string) {
  const value = Number(url.searchParams.get(name) ?? 0);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  try {
    const [ownerId, { runId }] = await Promise.all([requireOwnerId(), params]);
    const url = new URL(request.url);
    const activity = await loadRunActivity(
      ownerId,
      IdSchema.parse(runId),
      cursorFrom(url, "eventCursor"),
      cursorFrom(url, "messageCursor"),
    );
    if (!activity) throw new Error("Run not found");
    return NextResponse.json(activity);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
}
