"use server";

import { revalidatePath } from "next/cache";

import { requireOwnerId } from "@/lib/auth";
import { createSkillDefinitionRepository } from "@/lib/definition-repositories";
import {
  failureState,
  type DefinitionActionState,
} from "../definitions/action-state";
import { createSkillMutations } from "./actions-core";

async function mutations() {
  return createSkillMutations({
    getOwnerId: requireOwnerId,
    repository: await createSkillDefinitionRepository(),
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
        "This skill changed in another session. Reload before saving again.",
      );
    if (
      error instanceof Error &&
      error.message.includes("cannot archive skill")
    )
      return failureState(
        "Archive or update the active agents using this skill first.",
      );
    return failureState("The skill could not be saved. Try again.");
  }
}

export async function createSkillAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () => (await mutations()).create(formData));
  if (result.ok) revalidatePath("/skills");
  return result;
}

export async function updateSkillAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () => (await mutations()).update(formData));
  if (result.ok) revalidatePath("/skills");
  return result;
}

export async function duplicateSkillAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () =>
    (await mutations()).duplicate(String(formData.get("id") ?? "")),
  );
  if (result.ok) revalidatePath("/skills");
  return result;
}

export async function archiveSkillAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () =>
    (await mutations()).archive(String(formData.get("id") ?? "")),
  );
  if (result.ok) revalidatePath("/skills");
  return result;
}

export async function restoreSkillAction(
  _previous: DefinitionActionState,
  formData: FormData,
) {
  const result = await safely(async () =>
    (await mutations()).restore(String(formData.get("id") ?? "")),
  );
  if (result.ok) revalidatePath("/skills");
  return result;
}
