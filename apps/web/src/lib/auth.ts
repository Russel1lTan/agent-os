import { IdSchema } from "@agent-os/domain";
import { headers } from "next/headers";

import { createClient } from "./supabase/server";

export const DEMO_OWNER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DEMO_OWNER_HEADER = "x-agent-os-demo-owner";

export function isDemoMode() {
  return process.env.AGENT_OS_DEMO_MODE === "1";
}

export function resolveDemoOwnerId(value: string | null | undefined) {
  const parsed = IdSchema.safeParse(value);
  return parsed.success ? parsed.data : DEMO_OWNER_ID;
}

export async function requireOwnerId() {
  if (isDemoMode() && process.env.NODE_ENV !== "production") {
    return resolveDemoOwnerId((await headers()).get(DEMO_OWNER_HEADER));
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const subject = data?.claims?.sub;
  if (error || !subject) throw new Error("Authentication required");
  return IdSchema.parse(subject);
}
