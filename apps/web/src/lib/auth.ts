import { IdSchema } from "@agent-os/domain";
import { headers } from "next/headers";

import { createClient } from "./supabase/server";
import { isDemoMode } from "./demo-mode";

export { isDemoMode } from "./demo-mode";

export const DEMO_OWNER_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DEMO_OWNER_HEADER = "x-agent-os-demo-owner";

export function resolveDemoOwnerId(value: string | null | undefined) {
  const parsed = IdSchema.safeParse(value);
  return parsed.success ? parsed.data : DEMO_OWNER_ID;
}

export async function requireOwnerId() {
  if (isDemoMode()) {
    return resolveDemoOwnerId((await headers()).get(DEMO_OWNER_HEADER));
  }

  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const subject = data?.claims?.sub;
  if (error || !subject) throw new Error("Authentication required");
  return IdSchema.parse(subject);
}
