"use server";

import { revalidatePath } from "next/cache";

import { requireOwnerId } from "@/lib/auth";
import {
  createAgentDefinitionRepository,
  createTeamDefinitionRepository,
} from "@/lib/definition-repositories";
import {
  failureState,
  type DefinitionActionState,
} from "../definitions/action-state";
import { createTeamMutations } from "./actions-core";

async function mutations() {
  const [repository, agentRepository] = await Promise.all([
    createTeamDefinitionRepository(),
    createAgentDefinitionRepository(),
  ]);
  return createTeamMutations({
    getOwnerId: requireOwnerId,
    repository,
    agentRepository,
    createId: () => crypto.randomUUID(),
    now: () => new Date().toISOString(),
  });
}

async function safely(operation: () => Promise<DefinitionActionState>) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof Error && error.message.includes("version mismatch"))
      return failureState(
        "This team changed in another session. Reload before saving again.",
      );
    return failureState("The team could not be saved. Try again.");
  }
}

export async function createTeamAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () => (await mutations()).create(formData));
  if (result.ok) revalidatePath("/teams");
  return result;
}

export async function updateTeamAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () => (await mutations()).update(formData));
  if (result.ok) revalidatePath("/teams");
  return result;
}

export async function duplicateTeamAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () =>
    (await mutations()).duplicate(String(formData.get("id") ?? "")),
  );
  if (result.ok) revalidatePath("/teams");
  return result;
}

export async function archiveTeamAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () =>
    (await mutations()).archive(String(formData.get("id") ?? "")),
  );
  if (result.ok) revalidatePath("/teams");
  return result;
}

export async function restoreTeamAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () =>
    (await mutations()).restore(String(formData.get("id") ?? "")),
  );
  if (result.ok) revalidatePath("/teams");
  return result;
}
