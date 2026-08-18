import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const { createServerClient, getClaims } = vi.hoisted(() => {
  const getClaims = vi.fn(async () => ({ data: { claims: {} }, error: null }));
  return {
    getClaims,
    createServerClient: vi.fn(() => ({ auth: { getClaims } })),
  };
});

vi.mock("@supabase/ssr", () => ({ createServerClient }));

import { updateSession } from "./proxy";

describe("auth proxy demo boundary", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("does not bypass Supabase when the demo flag is present in production", async () => {
    vi.stubEnv("AGENT_OS_DEMO_MODE", "1");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://project.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");

    await updateSession(new NextRequest("https://agent-os.example/dashboard"));

    expect(createServerClient).toHaveBeenCalledOnce();
    expect(getClaims).toHaveBeenCalledOnce();
  });
});
