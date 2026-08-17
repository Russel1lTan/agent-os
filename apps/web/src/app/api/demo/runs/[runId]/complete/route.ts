import { NextResponse } from "next/server";

import { isDemoMode } from "@/lib/auth";
import { completeDemoRun } from "@/lib/run-data";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ runId: string }> },
) {
  if (!isDemoMode() || process.env.NODE_ENV === "production")
    return new NextResponse(null, { status: 404 });
  try {
    await completeDemoRun(
      (await params).runId,
      new URL(request.url).searchParams.get("mode") === "recovery"
        ? "recovery"
        : "normal",
    );
    return new NextResponse(null, { status: 204 });
  } catch {
    return new NextResponse(null, { status: 404 });
  }
}
