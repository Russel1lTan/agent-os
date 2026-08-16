import { IdSchema } from "@agent-os/domain";

import { createClient } from "./supabase/server";

export const DEMO_OWNER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

export function isDemoMode() {
  return process.env.AGENT_OS_DEMO_MODE === "1";
}

export async function requireOwnerId() {
  if (isDemoMode() && process.env.NODE_ENV !== "production") {
    return DEMO_OWNER_ID;
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const subject = data?.claims?.sub;
  if (error || !subject) throw new Error("Authentication required");
  return IdSchema.parse(subject);
}
