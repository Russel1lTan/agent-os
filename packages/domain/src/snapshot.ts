import {
  AgentSchema,
  SkillSchema,
  type Agent,
  type Skill,
} from "./agent.js";
import { validateTeam, type Team } from "./team.js";

export type RunSnapshot = {
  schemaVersion: 1;
  team: Team;
  agents: Agent[];
  skills: Skill[];
};

export type CreateRunSnapshotInput = {
  team: Team;
  agents: Agent[];
  skills: Skill[];
};

function deepFreeze<T>(value: T): Readonly<T> {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
    Object.freeze(value);
  }

  return value;
}

export function createRunSnapshot(
  input: CreateRunSnapshotInput,
): Readonly<RunSnapshot> {
  const agents = input.agents.map((agent) => AgentSchema.parse(agent));
  const team = validateTeam(input.team, agents);
  const skills = input.skills.map((skill) => SkillSchema.parse(skill));
  const snapshot = structuredClone({
    schemaVersion: 1 as const,
    team,
    agents,
    skills,
  });

  snapshot.team.members.sort((left, right) => left.position - right.position);
  for (const agent of snapshot.agents) {
    agent.skillLinks.sort((left, right) => left.position - right.position);
  }

  return deepFreeze(snapshot);
}
