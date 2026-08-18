"use client";

import type { Skill } from "@agent-os/domain";
import { useActionState } from "react";

import {
  EMPTY_ACTION_STATE,
  type DefinitionActionState,
} from "../definitions/action-state";

type SkillFormProps = {
  initial?: Skill | undefined;
  formAction: (
    state: DefinitionActionState,
    formData: FormData,
  ) => Promise<DefinitionActionState>;
};

export function SkillForm({ initial, formAction }: SkillFormProps) {
  const [state, action, pending] = useActionState(
    formAction,
    EMPTY_ACTION_STATE,
  );
  return (
    <form action={action} className="builder-form">
      {initial ? <input name="id" type="hidden" value={initial.id} /> : null}
      <div className="field-group">
        <label htmlFor="skill-name">Name</label>
        <input
          aria-describedby={
            state.fieldErrors.name ? "skill-name-error" : undefined
          }
          aria-invalid={Boolean(state.fieldErrors.name)}
          defaultValue={initial?.name}
          id="skill-name"
          name="name"
          required
        />
        {state.fieldErrors.name?.[0] ? (
          <p className="field-error" id="skill-name-error">
            {state.fieldErrors.name[0]}
          </p>
        ) : null}
      </div>
      <div className="field-group">
        <label htmlFor="skill-description">Description</label>
        <textarea
          defaultValue={initial?.description}
          id="skill-description"
          name="description"
          rows={3}
        />
      </div>
      <div className="field-group">
        <label htmlFor="skill-instructions">Instructions</label>
        <textarea
          aria-describedby={
            state.fieldErrors.instructions
              ? "skill-instructions-error"
              : undefined
          }
          aria-invalid={Boolean(state.fieldErrors.instructions)}
          defaultValue={initial?.instructions}
          id="skill-instructions"
          name="instructions"
          required
          rows={8}
        />
        {state.fieldErrors.instructions?.[0] ? (
          <p className="field-error" id="skill-instructions-error">
            {state.fieldErrors.instructions[0]}
          </p>
        ) : null}
      </div>
      <div className="field-group">
        <label htmlFor="skill-tags">Tags</label>
        <input
          aria-describedby={
            state.fieldErrors.tags ? "skill-tags-error" : undefined
          }
          aria-invalid={Boolean(state.fieldErrors.tags)}
          defaultValue={initial?.tags.join(", ")}
          id="skill-tags"
          name="tags"
          placeholder="research, quality"
        />
        {state.fieldErrors.tags?.[0] ? (
          <p className="field-error" id="skill-tags-error">
            {state.fieldErrors.tags[0]}
          </p>
        ) : null}
        <p className="field-hint">
          Comma separated. Tags are normalized and deduplicated.
        </p>
      </div>
      {state.formError ? <p className="form-error">{state.formError}</p> : null}
      <button className="primary-button" disabled={pending} type="submit">
        {pending ? "Saving…" : initial ? "Update skill" : "Create skill"}
      </button>
    </form>
  );
}
