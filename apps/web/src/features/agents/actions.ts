"use server";

import { revalidatePath } from "next/cache";

import { createAgentDefinitionRepository } from "@/lib/definition-repositories";
import { requireOwnerId } from "@/lib/auth";
import {
  failureState,
  type DefinitionActionState,
} from "../definitions/action-state";
import { createAgentMutations } from "./actions-core";

async function mutations() {
  return createAgentMutations({
    getOwnerId: requireOwnerId,
    repository: await createAgentDefinitionRepository(),
    createId: () => crypto.randomUUID(),
    now: () => new Date().toISOString(),
  });
}

async function safely(operation: () => Promise<DefinitionActionState>) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof Error && error.message.includes("version mismatch")) {
      return failureState(
        "This agent changed in another session. Reload before saving again.",
      );
    }
    if (
      error instanceof Error &&
      error.message.includes("cannot archive agent")
    )
      return failureState("Archive the active teams using this agent first.");
    return failureState("The agent could not be saved. Try again.");
  }
}

export async function createAgentAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () => (await mutations()).create(formData));
  if (result.ok) revalidatePath("/agents");
  return result;
}

export async function updateAgentAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () => (await mutations()).update(formData));
  if (result.ok) revalidatePath("/agents");
  return result;
}

export async function duplicateAgentAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () =>
    (await mutations()).duplicate(String(formData.get("id") ?? "")),
  );
  if (result.ok) revalidatePath("/agents");
  return result;
}

export async function archiveAgentAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () =>
    (await mutations()).archive(String(formData.get("id") ?? "")),
  );
  if (result.ok) revalidatePath("/agents");
  return result;
}

export async function restoreAgentAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () =>
    (await mutations()).restore(String(formData.get("id") ?? "")),
  );
  if (result.ok) revalidatePath("/agents");
  return result;
}
