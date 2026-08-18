"use server";

import type { SaveMemoryInput, SaveMemoryResult } from "./save-memory-dialog";
import { requireOwnerId } from "@/lib/auth";
import { saveMemory } from "@/lib/memory-data";

export async function saveMemoryAction(
  input: SaveMemoryInput,
): Promise<SaveMemoryResult> {
  try {
    await saveMemory(await requireOwnerId(), input);
    return { ok: true };
  } catch {
    return {
      ok: false,
      message: "Memory could not be saved. Review the source run and scope.",
    };
  }
}
