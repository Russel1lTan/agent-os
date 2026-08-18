"use client";

import type { Agent } from "@agent-os/domain";
import { useActionState, useState } from "react";

import {
  EMPTY_ACTION_STATE,
  type DefinitionActionState,
} from "../definitions/action-state";

type SkillOption = { id: string; name: string };
type AgentFormProps = {
  initial?: Agent | undefined;
  skills: SkillOption[];
  formAction: (
    state: DefinitionActionState,
    formData: FormData,
  ) => Promise<DefinitionActionState>;
};

function ErrorText({
  messages,
  id,
}: {
  messages?: string[] | undefined;
  id: string;
}) {
  return messages?.[0] ? (
    <p className="field-error" id={id}>
      {messages[0]}
    </p>
  ) : null;
}

export function AgentForm({ initial, skills, formAction }: AgentFormProps) {
  const [state, action, pending] = useActionState(
    formAction,
    EMPTY_ACTION_STATE,
  );
  const [scopeIds, setScopeIds] = useState(
    () => initial?.memoryPolicy.allowedScopes ?? ["agent", "team"],
  );
  const [skillIds, setSkillIds] = useState(
    () =>
      initial?.skillLinks
        .toSorted((a, b) => a.position - b.position)
        .map((link) => link.skillId) ?? [],
  );

  function toggle(
    value: string,
    selected: string[],
    update: (next: string[]) => void,
  ) {
    update(
      selected.includes(value)
        ? selected.filter((item) => item !== value)
        : [...selected, value],
    );
  }

  return (
    <form action={action} className="builder-form">
      {initial ? <input name="id" type="hidden" value={initial.id} /> : null}
      <div className="field-group">
        <label htmlFor="agent-name">Name</label>
        <input
          aria-describedby={
            state.fieldErrors.name ? "agent-name-error" : undefined
          }
          aria-invalid={Boolean(state.fieldErrors.name)}
          defaultValue={initial?.name}
          id="agent-name"
          name="name"
          required
        />
        <ErrorText id="agent-name-error" messages={state.fieldErrors.name} />
      </div>
      <div className="field-group">
        <label htmlFor="agent-avatar">Avatar text</label>
        <input
          defaultValue={initial?.avatar ?? ""}
          id="agent-avatar"
          maxLength={8}
          name="avatar"
          placeholder="RL"
        />
      </div>
      <div className="field-group">
        <label htmlFor="agent-description">Description</label>
        <textarea
          defaultValue={initial?.description}
          id="agent-description"
          name="description"
          rows={3}
        />
      </div>
      <div className="field-group">
        <label htmlFor="agent-prompt">System instructions</label>
        <textarea
          aria-describedby={
            state.fieldErrors.systemPrompt ? "agent-prompt-error" : undefined
          }
          aria-invalid={Boolean(state.fieldErrors.systemPrompt)}
          defaultValue={initial?.systemPrompt}
          id="agent-prompt"
          name="systemPrompt"
          required
          rows={7}
        />
        <ErrorText
          id="agent-prompt-error"
          messages={state.fieldErrors.systemPrompt}
        />
      </div>
      <div className="field-group">
        <label htmlFor="agent-model">OpenAI model</label>
        <input
          aria-describedby={
            state.fieldErrors.model ? "agent-model-error" : undefined
          }
          aria-invalid={Boolean(state.fieldErrors.model)}
          defaultValue={initial?.model.model ?? "gpt-5.4-mini"}
          id="agent-model"
          name="model"
          required
        />
        <ErrorText id="agent-model-error" messages={state.fieldErrors.model} />
      </div>
      <div className="check-grid">
        <div className="field-group">
          <label htmlFor="agent-temperature">Temperature</label>
          <input
            aria-describedby={
              state.fieldErrors.temperature
                ? "agent-temperature-error"
                : undefined
            }
            aria-invalid={Boolean(state.fieldErrors.temperature)}
            defaultValue={initial?.model.temperature ?? 0.2}
            id="agent-temperature"
            max="2"
            min="0"
            name="temperature"
            step="0.1"
            type="number"
          />
          <ErrorText
            id="agent-temperature-error"
            messages={state.fieldErrors.temperature}
          />
        </div>
        <div className="field-group">
          <label htmlFor="agent-output">Max output tokens</label>
          <input
            aria-describedby={
              state.fieldErrors.maxOutputTokens
                ? "agent-output-error"
                : undefined
            }
            aria-invalid={Boolean(state.fieldErrors.maxOutputTokens)}
            defaultValue={initial?.model.maxOutputTokens ?? 2000}
            id="agent-output"
            min="1"
            name="maxOutputTokens"
            type="number"
          />
          <ErrorText
            id="agent-output-error"
            messages={state.fieldErrors.maxOutputTokens}
          />
        </div>
      </div>
      <fieldset className="member-builder">
        <legend>Skills</legend>
        <div className="check-grid">
          {skills.length ? (
            skills.map((skill) => (
              <label className="check-row" key={skill.id}>
                <input
                  checked={skillIds.includes(skill.id)}
                  onChange={() => toggle(skill.id, skillIds, setSkillIds)}
                  type="checkbox"
                />
                {skill.name}
              </label>
            ))
          ) : (
            <p className="field-hint">
              Create skills first, then attach them here.
            </p>
          )}
        </div>
      </fieldset>
      <ErrorText
        id="agent-skills-error"
        messages={state.fieldErrors.skillLinks}
      />
      <fieldset className="member-builder">
        <legend>Memory scope</legend>
        <div className="check-grid">
          {[
            { id: "global", label: "Global" },
            { id: "agent", label: "This agent" },
            { id: "team", label: "Assigned team" },
          ].map((scope) => (
            <label className="check-row" key={scope.id}>
              <input
                checked={scopeIds.includes(scope.id as never)}
                onChange={() => toggle(scope.id, scopeIds, setScopeIds)}
                type="checkbox"
              />
              {scope.label}
            </label>
          ))}
        </div>
      </fieldset>
      <ErrorText
        id="agent-scopes-error"
        messages={state.fieldErrors.allowedScopes}
      />
      <div className="field-group budget-field">
        <label htmlFor="agent-memory-budget">Memory budget</label>
        <div>
          <input
            aria-describedby={
              state.fieldErrors.memoryBudgetPercent
                ? "agent-budget-error"
                : undefined
            }
            aria-invalid={Boolean(state.fieldErrors.memoryBudgetPercent)}
            defaultValue={initial?.memoryPolicy.budgetPercent ?? 15}
            id="agent-memory-budget"
            max="50"
            min="0"
            name="memoryBudgetPercent"
            type="number"
          />
          <span>% of input tokens</span>
        </div>
        <ErrorText
          id="agent-budget-error"
          messages={state.fieldErrors.memoryBudgetPercent}
        />
        <p className="field-hint">
          Default 15% reserves most tokens for reasoning and task output.
        </p>
      </div>
      <input name="allowedScopes" type="hidden" value={scopeIds.join(",")} />
      <input
        name="skillLinks"
        type="hidden"
        value={JSON.stringify(
          skillIds.map((skillId, position) => ({ skillId, position })),
        )}
      />
      {state.formError ? <p className="form-error">{state.formError}</p> : null}
      <button className="primary-button" disabled={pending} type="submit">
        {pending ? "Saving…" : initial ? "Update agent" : "Create agent"}
      </button>
    </form>
  );
}
