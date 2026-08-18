"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";

import { createTaskAction, type TaskActionState } from "./actions";

const INITIAL: TaskActionState = {
  ok: false,
  fieldErrors: {},
  formError: null,
};
export function TaskForm({
  teams,
}: {
  teams: { id: string; name: string; memoryBudgetPercent: number }[];
}) {
  const router = useRouter();
  const [state, action, pending] = useActionState(createTaskAction, INITIAL);
  const [memoryPercent, setMemoryPercent] = useState(15);
  const [selectedTeamId, setSelectedTeamId] = useState("");
  const selectedTeam = teams.find((team) => team.id === selectedTeamId);
  useEffect(() => {
    if (state.runId) router.push(`/runs/${state.runId}`);
  }, [router, state.runId]);
  return (
    <form action={action} className="builder-form">
      <div className="field-group">
        <label htmlFor="task-team">Team</label>
        <select
          aria-describedby={
            state.fieldErrors.teamId ? "task-team-error" : undefined
          }
          aria-invalid={Boolean(state.fieldErrors.teamId)}
          id="task-team"
          name="teamId"
          onChange={(event) => {
            setSelectedTeamId(event.target.value);
            const team = teams.find(
              (candidate) => candidate.id === event.target.value,
            );
            if (team) setMemoryPercent(team.memoryBudgetPercent);
          }}
          required
          value={selectedTeamId}
        >
          <option disabled value="">
            Choose a team
          </option>
          {teams.map((team) => (
            <option key={team.id} value={team.id}>
              {team.name}
            </option>
          ))}
        </select>
        {state.fieldErrors.teamId?.[0] ? (
          <p className="field-error" id="task-team-error">
            {state.fieldErrors.teamId[0]}
          </p>
        ) : null}
      </div>
      <div className="field-group">
        <label htmlFor="task-goal">Goal</label>
        <textarea
          aria-describedby={
            state.fieldErrors.goal ? "task-goal-error" : undefined
          }
          aria-invalid={Boolean(state.fieldErrors.goal)}
          id="task-goal"
          name="goal"
          required
          rows={6}
        />
        {state.fieldErrors.goal?.[0] ? (
          <p className="field-error" id="task-goal-error">
            {state.fieldErrors.goal[0]}
          </p>
        ) : null}
      </div>
      <div className="check-grid">
        <div className="field-group">
          <label htmlFor="task-budget">Input token budget</label>
          <input
            aria-describedby={
              state.fieldErrors.inputTokenBudget
                ? "task-budget-error"
                : undefined
            }
            aria-invalid={Boolean(state.fieldErrors.inputTokenBudget)}
            defaultValue={16000}
            id="task-budget"
            min={1}
            name="inputTokenBudget"
            type="number"
          />
          {state.fieldErrors.inputTokenBudget?.[0] ? (
            <p className="field-error" id="task-budget-error">
              {state.fieldErrors.inputTokenBudget[0]}
            </p>
          ) : null}
        </div>
        <div className="field-group budget-field">
          <label htmlFor="task-memory">Memory/history</label>
          <div>
            <input
              aria-describedby={
                state.fieldErrors.memoryBudgetPercent
                  ? "task-memory-error"
                  : undefined
              }
              aria-invalid={Boolean(state.fieldErrors.memoryBudgetPercent)}
              id="task-memory"
              max={50}
              min={0}
              name="memoryBudgetPercent"
              onChange={(event) => setMemoryPercent(Number(event.target.value))}
              type="number"
              value={memoryPercent}
            />
            <span>%</span>
          </div>
          <p className="field-hint">
            {selectedTeam
              ? `${selectedTeam.name} allows ${selectedTeam.memoryBudgetPercent}%; 15% is the default.`
              : "15% by default; the remainder is reserved for the task."}
          </p>
          {state.fieldErrors.memoryBudgetPercent?.[0] ? (
            <p className="field-error" id="task-memory-error">
              {state.fieldErrors.memoryBudgetPercent[0]}
            </p>
          ) : null}
          {memoryPercent > 15 ? (
            <p className="field-error">
              This leaves less input budget for the task.
            </p>
          ) : null}
        </div>
      </div>
      {state.formError ? <p className="form-error">{state.formError}</p> : null}
      <button
        className="primary-button"
        disabled={pending || teams.length === 0}
        type="submit"
      >
        {pending ? "Queueing…" : "Queue task"}
      </button>
    </form>
  );
}
