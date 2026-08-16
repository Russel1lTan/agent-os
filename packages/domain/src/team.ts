import { z } from "zod";

import { AgentSchema, IdSchema, type Agent } from "./agent.js";

export const TeamMemberSchema = z.object({
  agentId: IdSchema,
  responsibility: z.string().trim().min(1),
  position: z.number().int().nonnegative(),
  canReceiveDelegation: z.boolean(),
});

export const TeamSchema = z.object({
  id: IdSchema,
  ownerId: IdSchema,
  name: z.string().trim().min(1),
  description: z.string().trim(),
  instructions: z.string().trim().min(1),
  coordinatorAgentId: IdSchema,
  memoryBudgetPercent: z.number().int().min(0).max(50),
  members: z.array(TeamMemberSchema).min(1),
  version: z.number().int().positive().default(1),
  archivedAt: z.string().datetime().nullable(),
});

export type TeamMember = z.infer<typeof TeamMemberSchema>;
export type Team = z.infer<typeof TeamSchema>;

export function validateTeam(teamInput: Team, agentInputs: Agent[]): Team {
  const team = TeamSchema.parse(teamInput);
  const agents = agentInputs.map((agent) => AgentSchema.parse(agent));
  const agentsById = new Map(agents.map((agent) => [agent.id, agent]));

  for (const member of team.members) {
    const agent = agentsById.get(member.agentId);

    if (agent?.ownerId !== team.ownerId || agent.archivedAt !== null) {
      throw new Error(`Agent ${member.agentId} is not available to this owner`);
    }
  }

  const coordinator = team.members.find(
    (member) => member.agentId === team.coordinatorAgentId,
  );

  if (!coordinator?.canReceiveDelegation) {
    throw new Error("Coordinator must be an eligible team member");
  }

  return team;
}
