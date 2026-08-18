import {
  AgentSchema,
  SkillSchema,
  TeamSchema,
  type Agent,
  type Skill,
  type Team,
} from "@agent-os/domain";

import { DEMO_OWNER_ID } from "./auth";
import { isDemoMode } from "./demo-mode";
import { createClient } from "./supabase/server";

export interface AgentDefinitionRepository {
  findById(ownerId: string, id: string): Promise<Agent | null>;
  list(ownerId: string, archived: boolean): Promise<Agent[]>;
  save(agent: Agent, expectedVersion: number | null): Promise<Agent>;
}

export interface SkillDefinitionRepository {
  findById(ownerId: string, id: string): Promise<Skill | null>;
  list(ownerId: string, archived: boolean): Promise<Skill[]>;
  save(skill: Skill, expectedVersion: number | null): Promise<Skill>;
}

export interface TeamDefinitionRepository {
  findById(ownerId: string, id: string): Promise<Team | null>;
  list(ownerId: string, archived: boolean): Promise<Team[]>;
  save(team: Team, expectedVersion: number | null): Promise<Team>;
}

type AgentRow = {
  id: string;
  owner_id: string;
  name: string;
  avatar: string | null;
  description: string;
  system_prompt: string;
  model_config: unknown;
  memory_policy: unknown;
  archived_at: string | null;
  version: number;
  agent_skills?: { skill_id: string; position: number }[];
};

type SkillRow = {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  instructions: string;
  tags: string[];
  version: number;
  archived_at: string | null;
};

type TeamRow = {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  instructions: string;
  coordinator_agent_id: string;
  memory_budget_percent: number;
  archived_at: string | null;
  version: number;
  team_members?: {
    agent_id: string;
    responsibility: string;
    position: number;
    can_receive_delegation: boolean;
  }[];
};

function mapAgent(row: AgentRow) {
  return AgentSchema.parse({
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    avatar: row.avatar,
    description: row.description,
    systemPrompt: row.system_prompt,
    model: row.model_config,
    memoryPolicy: row.memory_policy,
    skillLinks: (row.agent_skills ?? []).map((link) => ({
      skillId: link.skill_id,
      position: link.position,
    })),
    version: row.version,
    archivedAt: row.archived_at,
  });
}

function mapSkill(row: SkillRow) {
  return SkillSchema.parse({
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    tags: row.tags,
    version: row.version,
    archivedAt: row.archived_at,
  });
}

function mapTeam(row: TeamRow) {
  return TeamSchema.parse({
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    description: row.description,
    instructions: row.instructions,
    coordinatorAgentId: row.coordinator_agent_id,
    memoryBudgetPercent: row.memory_budget_percent,
    members: (row.team_members ?? []).map((member) => ({
      agentId: member.agent_id,
      responsibility: member.responsibility,
      position: member.position,
      canReceiveDelegation: member.can_receive_delegation,
    })),
    version: row.version,
    archivedAt: row.archived_at,
  });
}

function throwIfError(error: { message: string } | null) {
  if (error) throw new Error(error.message);
}

class SupabaseAgentRepository implements AgentDefinitionRepository {
  constructor(
    private readonly client: Awaited<ReturnType<typeof createClient>>,
  ) {}

  async findById(ownerId: string, id: string) {
    const { data, error } = await this.client
      .from("agents")
      .select("*, agent_skills(skill_id, position)")
      .eq("owner_id", ownerId)
      .eq("id", id)
      .maybeSingle();
    throwIfError(error);
    return data ? mapAgent(data as AgentRow) : null;
  }

  async list(ownerId: string, archived: boolean) {
    let query = this.client
      .from("agents")
      .select("*, agent_skills(skill_id, position)")
      .eq("owner_id", ownerId);
    query = archived
      ? query.not("archived_at", "is", null)
      : query.is("archived_at", null);
    const { data, error } = await query.order("name");
    throwIfError(error);
    return (data ?? []).map((row) => mapAgent(row as AgentRow));
  }

  async save(agent: Agent, expectedVersion: number | null) {
    const record = AgentSchema.parse(agent);
    const { error } = await this.client.rpc("save_agent_definition", {
      p_agent: {
        id: record.id,
        ownerId: record.ownerId,
        name: record.name,
        avatar: record.avatar,
        description: record.description,
        systemPrompt: record.systemPrompt,
        model: record.model,
        memoryPolicy: record.memoryPolicy,
        archivedAt: record.archivedAt,
      },
      p_skills: record.skillLinks,
      p_expected_version: expectedVersion,
    });
    throwIfError(error);
    return record;
  }
}

class SupabaseSkillRepository implements SkillDefinitionRepository {
  constructor(
    private readonly client: Awaited<ReturnType<typeof createClient>>,
  ) {}

  async findById(ownerId: string, id: string) {
    const { data, error } = await this.client
      .from("skills")
      .select("*")
      .eq("owner_id", ownerId)
      .eq("id", id)
      .maybeSingle();
    throwIfError(error);
    return data ? mapSkill(data as SkillRow) : null;
  }

  async list(ownerId: string, archived: boolean) {
    let query = this.client.from("skills").select("*").eq("owner_id", ownerId);
    query = archived
      ? query.not("archived_at", "is", null)
      : query.is("archived_at", null);
    const { data, error } = await query.order("name");
    throwIfError(error);
    return (data ?? []).map((row) => mapSkill(row as SkillRow));
  }

  async save(skill: Skill, expectedVersion: number | null) {
    const record = SkillSchema.parse(skill);
    const values = {
      id: record.id,
      owner_id: record.ownerId,
      name: record.name,
      description: record.description,
      instructions: record.instructions,
      tags: record.tags,
      version: record.version,
      archived_at: record.archivedAt,
      updated_at: new Date().toISOString(),
    };
    const result =
      expectedVersion === null
        ? await this.client.from("skills").insert(values)
        : await this.client
            .from("skills")
            .update(values)
            .eq("owner_id", record.ownerId)
            .eq("id", record.id)
            .eq("version", expectedVersion)
            .select("id")
            .maybeSingle();
    const { error } = result;
    throwIfError(error);
    if (expectedVersion !== null && !result.data)
      throw new Error("skill version mismatch");
    return record;
  }
}

class SupabaseTeamRepository implements TeamDefinitionRepository {
  constructor(
    private readonly client: Awaited<ReturnType<typeof createClient>>,
  ) {}

  async findById(ownerId: string, id: string) {
    const { data, error } = await this.client
      .from("teams")
      .select(
        "*, team_members(agent_id, responsibility, position, can_receive_delegation)",
      )
      .eq("owner_id", ownerId)
      .eq("id", id)
      .maybeSingle();
    throwIfError(error);
    return data ? mapTeam(data as TeamRow) : null;
  }

  async list(ownerId: string, archived: boolean) {
    let query = this.client
      .from("teams")
      .select(
        "*, team_members(agent_id, responsibility, position, can_receive_delegation)",
      )
      .eq("owner_id", ownerId);
    query = archived
      ? query.not("archived_at", "is", null)
      : query.is("archived_at", null);
    const { data, error } = await query.order("name");
    throwIfError(error);
    return (data ?? []).map((row) => mapTeam(row as TeamRow));
  }

  async save(team: Team, expectedVersion: number | null) {
    const record = TeamSchema.parse(team);
    const { error } = await this.client.rpc("save_team_definition", {
      p_team: {
        id: record.id,
        ownerId: record.ownerId,
        name: record.name,
        description: record.description,
        instructions: record.instructions,
        coordinatorAgentId: record.coordinatorAgentId,
        memoryBudgetPercent: record.memoryBudgetPercent,
        archivedAt: record.archivedAt,
      },
      p_members: record.members,
      p_expected_version: expectedVersion,
    });
    throwIfError(error);
    return record;
  }
}

const demoAgents = new Map<string, Agent>([
  [
    "11111111-1111-4111-8111-111111111111",
    AgentSchema.parse({
      id: "11111111-1111-4111-8111-111111111111",
      ownerId: DEMO_OWNER_ID,
      name: "Research lead",
      avatar: "RL",
      description: "Plans research and checks source quality.",
      systemPrompt: "Plan evidence-led research and cite reliable sources.",
      model: {
        provider: "openai",
        model: "gpt-5.4-mini",
        temperature: 0.2,
        maxOutputTokens: 2200,
      },
      memoryPolicy: { allowedScopes: ["agent", "team"], budgetPercent: 15 },
      skillLinks: [],
      archivedAt: null,
    }),
  ],
  [
    "22222222-2222-4222-8222-222222222222",
    AgentSchema.parse({
      id: "22222222-2222-4222-8222-222222222222",
      ownerId: DEMO_OWNER_ID,
      name: "Editor",
      avatar: "ED",
      description: "Turns evidence into a concise final answer.",
      systemPrompt: "Synthesize work into clear, accurate prose.",
      model: {
        provider: "openai",
        model: "gpt-5.4-mini",
        temperature: 0.3,
        maxOutputTokens: 1800,
      },
      memoryPolicy: { allowedScopes: ["team"], budgetPercent: 10 },
      skillLinks: [],
      archivedAt: null,
    }),
  ],
]);

const demoSkills = new Map<string, Skill>([
  [
    "33333333-3333-4333-8333-333333333333",
    SkillSchema.parse({
      id: "33333333-3333-4333-8333-333333333333",
      ownerId: DEMO_OWNER_ID,
      name: "Evidence review",
      description: "Assess source recency, authority, and agreement.",
      instructions: "Prefer primary sources and surface material disagreement.",
      tags: ["research", "quality"],
      version: 1,
      archivedAt: null,
    }),
  ],
]);

const demoTeams = new Map<string, Team>([
  [
    "44444444-4444-4444-8444-444444444444",
    TeamSchema.parse({
      id: "44444444-4444-4444-8444-444444444444",
      ownerId: DEMO_OWNER_ID,
      name: "Briefing desk",
      description: "Research and editorial agents working in sequence.",
      instructions: "Plan first, then research, then synthesize.",
      coordinatorAgentId: "11111111-1111-4111-8111-111111111111",
      memoryBudgetPercent: 15,
      members: [
        {
          agentId: "11111111-1111-4111-8111-111111111111",
          responsibility: "Coordinate and research",
          position: 0,
          canReceiveDelegation: true,
        },
        {
          agentId: "22222222-2222-4222-8222-222222222222",
          responsibility: "Edit final answer",
          position: 1,
          canReceiveDelegation: true,
        },
      ],
      archivedAt: null,
    }),
  ],
]);

class DemoRepository<
  T extends { id: string; ownerId: string; archivedAt: string | null },
> {
  constructor(private readonly records: Map<string, T>) {}
  async findById(ownerId: string, id: string) {
    const record = this.records.get(id);
    return record ? structuredClone({ ...record, ownerId }) : null;
  }
  async list(ownerId: string, archived: boolean) {
    return [...this.records.values()]
      .filter((record) => Boolean(record.archivedAt) === archived)
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map((record) => structuredClone({ ...record, ownerId }));
  }
  async save(record: T & { version: number }, expectedVersion: number | null) {
    const current = this.records.get(record.id) as
      | (T & { version: number })
      | undefined;
    if (expectedVersion === null && current)
      throw new Error("definition already exists");
    if (expectedVersion !== null && current?.version !== expectedVersion)
      throw new Error("definition version mismatch");
    this.records.set(record.id, structuredClone(record));
    return structuredClone(record);
  }
}

export async function createAgentDefinitionRepository(): Promise<AgentDefinitionRepository> {
  return isDemoMode()
    ? new DemoRepository(demoAgents)
    : new SupabaseAgentRepository(await createClient());
}

export async function createSkillDefinitionRepository(): Promise<SkillDefinitionRepository> {
  return isDemoMode()
    ? new DemoRepository(demoSkills)
    : new SupabaseSkillRepository(await createClient());
}

export async function createTeamDefinitionRepository(): Promise<TeamDefinitionRepository> {
  return isDemoMode()
    ? new DemoRepository(demoTeams)
    : new SupabaseTeamRepository(await createClient());
}
