import { z } from "zod";

export type DefinitionActionState = {
  ok: boolean;
  fieldErrors: Record<string, string[]>;
  formError: string | null;
};

export const EMPTY_ACTION_STATE: DefinitionActionState = {
  ok: false,
  fieldErrors: {},
  formError: null,
};

export const SUCCESS_ACTION_STATE: DefinitionActionState = {
  ok: true,
  fieldErrors: {},
  formError: null,
};

export function validationState(error: z.ZodError): DefinitionActionState {
  const fieldErrors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? "form");
    fieldErrors[field] = [...(fieldErrors[field] ?? []), issue.message];
  }
  return {
    ok: false,
    fieldErrors,
    formError: null,
  };
}

export function failureState(message: string): DefinitionActionState {
  return { ok: false, fieldErrors: {}, formError: message };
}
