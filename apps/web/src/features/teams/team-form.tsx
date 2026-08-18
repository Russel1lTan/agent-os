"use client";

import type { Team } from "@agent-os/domain";
import { useActionState, useState, type FormEvent } from "react";

import {
  EMPTY_ACTION_STATE,
  type DefinitionActionState,
} from "../definitions/action-state";

export type FormActionState = DefinitionActionState;

type AgentOption = {
  id: string;
  name: string;
};

type EditableMember = AgentOption & {
  selected: boolean;
  responsibility: string;
  canReceiveDelegation: boolean;
};

type TeamFormProps = {
  agents: AgentOption[];
  initial?: Team | undefined;
  state?: FormActionState;
  formAction?: (
    state: DefinitionActionState,
    formData: FormData,
  ) => Promise<DefinitionActionState>;
  onSubmit?: (formData: FormData) => void;
};

async function noAction(state: DefinitionActionState) {
  return state;
}

export function TeamForm({
  agents,
  initial,
  state = EMPTY_ACTION_STATE,
  formAction = noAction,
  onSubmit,
}: TeamFormProps) {
  const [actionState, action, pending] = useActionState(formAction, state);
  const [members, setMembers] = useState<EditableMember[]>(() =>
    agents
      .map((agent) => {
        const member = initial?.members.find(
          (candidate) => candidate.agentId === agent.id,
        );
        return {
          ...agent,
          selected: Boolean(member),
          responsibility: member?.responsibility ?? "",
          canReceiveDelegation: member?.canReceiveDelegation ?? false,
          position: member?.position ?? Number.MAX_SAFE_INTEGER,
        };
      })
      .toSorted((left, right) => left.position - right.position),
  );

  const selectedMembers = members.filter((member) => member.selected);
  const eligibleMembers = selectedMembers.filter(
    (member) => member.canReceiveDelegation,
  );
  const serializedMembers = JSON.stringify(
    selectedMembers.map((member, position) => ({
      agentId: member.id,
      responsibility: member.responsibility || "Team member",
      position,
      canReceiveDelegation: member.canReceiveDelegation,
    })),
  );
  const coordinatorError = actionState.fieldErrors.coordinatorAgentId?.[0];

  function updateMember(id: string, update: Partial<EditableMember>) {
    setMembers((current) =>
      current.map((member) =>
        member.id === id ? { ...member, ...update } : member,
      ),
    );
  }

  function moveMember(id: string, direction: -1 | 1) {
    setMembers((current) => {
      const selected = current.filter((member) => member.selected);
      const unselected = current.filter((member) => !member.selected);
      const index = selected.findIndex((member) => member.id === id);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= selected.length) {
        return current;
      }
      const next = [...selected];
      const currentMember = next[index];
      const targetMember = next[nextIndex];
      if (!currentMember || !targetMember) return current;
      next[index] = targetMember;
      next[nextIndex] = currentMember;
      return [...next, ...unselected];
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    if (!onSubmit) return;
    event.preventDefault();
    onSubmit(new FormData(event.currentTarget));
  }

  return (
    <form action={action} className="builder-form" onSubmit={handleSubmit}>
      {initial ? <input name="id" type="hidden" value={initial.id} /> : null}
      <div className="field-group">
        <label htmlFor="team-name">Name</label>
        <input
          aria-describedby={
            actionState.fieldErrors.name ? "team-name-error" : undefined
          }
          aria-invalid={Boolean(actionState.fieldErrors.name)}
          defaultValue={initial?.name}
          id="team-name"
          name="name"
          required
        />
        {actionState.fieldErrors.name?.[0] ? (
          <p className="field-error" id="team-name-error">
            {actionState.fieldErrors.name[0]}
          </p>
        ) : null}
      </div>

      <div className="field-group">
        <label htmlFor="team-description">Description</label>
        <textarea
          defaultValue={initial?.description}
          id="team-description"
          name="description"
          rows={3}
        />
      </div>

      <div className="field-group">
        <label htmlFor="team-instructions">Team instructions</label>
        <textarea
          aria-describedby={
            actionState.fieldErrors.instructions
              ? "team-instructions-error"
              : undefined
          }
          aria-invalid={Boolean(actionState.fieldErrors.instructions)}
          defaultValue={initial?.instructions}
          id="team-instructions"
          name="instructions"
          required
          rows={5}
        />
        {actionState.fieldErrors.instructions?.[0] ? (
          <p className="field-error" id="team-instructions-error">
            {actionState.fieldErrors.instructions[0]}
          </p>
        ) : null}
      </div>

      <fieldset className="member-builder">
        <legend>Members</legend>
        {members.map((member) => (
          <div className="member-row" key={member.id}>
            <label>
              <input
                aria-label={`Add ${member.name}`}
                checked={member.selected}
                onChange={(event) =>
                  updateMember(member.id, {
                    selected: event.target.checked,
                    canReceiveDelegation: event.target.checked
                      ? member.canReceiveDelegation
                      : false,
                  })
                }
                type="checkbox"
              />
              <span>{member.name}</span>
            </label>

            {member.selected ? (
              <div className="member-details">
                <input
                  aria-label={`${member.name} responsibility`}
                  onChange={(event) =>
                    updateMember(member.id, {
                      responsibility: event.target.value,
                    })
                  }
                  placeholder="Responsibility"
                  value={member.responsibility}
                />
                <label>
                  <input
                    aria-label={`${member.name} can receive delegation`}
                    checked={member.canReceiveDelegation}
                    onChange={(event) =>
                      updateMember(member.id, {
                        canReceiveDelegation: event.target.checked,
                      })
                    }
                    type="checkbox"
                  />
                  Delegation eligible
                </label>
                <div className="order-controls">
                  <button
                    aria-label={`Move ${member.name} up`}
                    onClick={() => moveMember(member.id, -1)}
                    type="button"
                  >
                    ↑
                  </button>
                  <button
                    aria-label={`Move ${member.name} down`}
                    onClick={() => moveMember(member.id, 1)}
                    type="button"
                  >
                    ↓
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ))}
      </fieldset>
      {actionState.fieldErrors.members?.[0] ? (
        <p className="field-error" id="team-members-error">
          {actionState.fieldErrors.members[0]}
        </p>
      ) : null}

      <div className="field-group">
        <label htmlFor="team-coordinator">Coordinator</label>
        <select
          aria-describedby={coordinatorError ? "coordinator-error" : undefined}
          aria-invalid={Boolean(coordinatorError)}
          defaultValue={initial?.coordinatorAgentId ?? ""}
          id="team-coordinator"
          name="coordinatorAgentId"
        >
          <option value="">Choose a coordinator</option>
          {eligibleMembers.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
        {coordinatorError ? (
          <p className="field-error" id="coordinator-error">
            {coordinatorError}
          </p>
        ) : null}
      </div>

      <div className="field-group budget-field">
        <label htmlFor="team-memory-budget">Memory budget</label>
        <div>
          <input
            aria-describedby={
              actionState.fieldErrors.memoryBudgetPercent
                ? "team-budget-error"
                : undefined
            }
            aria-invalid={Boolean(actionState.fieldErrors.memoryBudgetPercent)}
            defaultValue={initial?.memoryBudgetPercent ?? 15}
            id="team-memory-budget"
            max="50"
            min="0"
            name="memoryBudgetPercent"
            type="number"
          />
          <span>% of input tokens</span>
        </div>
        {actionState.fieldErrors.memoryBudgetPercent?.[0] ? (
          <p className="field-error" id="team-budget-error">
            {actionState.fieldErrors.memoryBudgetPercent[0]}
          </p>
        ) : null}
        <p className="field-hint">
          15% keeps most of the context window available for the task.
        </p>
      </div>

      <input name="members" type="hidden" value={serializedMembers} />
      {actionState.formError ? (
        <p className="form-error">{actionState.formError}</p>
      ) : null}
      <button className="primary-button" disabled={pending} type="submit">
        {pending ? "Saving…" : initial ? "Update team" : "Save team"}
      </button>
    </form>
  );
}
