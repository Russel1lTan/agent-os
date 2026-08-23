import { z } from "zod";

export const MAX_COLLABORATION_MESSAGE_CONTENT_LENGTH = 100_000;
export const MAX_COLLABORATION_MESSAGE_KEY_LENGTH = 200;
export const MAX_COLLABORATION_SUMMARY_LENGTH = 2_000;
export const MAX_MODEL_OUTPUT_TOKENS = 25_000;

export const IdSchema = z.string().uuid();

export const ModelConfigSchema = z.object({
  provider: z.literal("openai"),
  model: z.string().trim().min(1),
  temperature: z.number().min(0).max(2),
  maxOutputTokens: z.number().int().positive().max(MAX_MODEL_OUTPUT_TOKENS),
});

export const MemoryScopeSchema = z.enum(["global", "agent", "team"]);

export const MemoryPolicySchema = z.object({
  allowedScopes: z.array(MemoryScopeSchema),
  budgetPercent: z.number().int().min(0).max(50),
});

export const AgentSkillLinkSchema = z.object({
  skillId: IdSchema,
  position: z.number().int().nonnegative(),
});

export const AgentSchema = z.object({
  id: IdSchema,
  ownerId: IdSchema,
  name: z.string().trim().min(1),
  avatar: z.string().trim().min(1).nullable(),
  description: z.string().trim(),
  systemPrompt: z.string().trim().min(1),
  model: ModelConfigSchema,
  memoryPolicy: MemoryPolicySchema,
  skillLinks: z.array(AgentSkillLinkSchema),
  version: z.number().int().positive().default(1),
  archivedAt: z.string().datetime().nullable(),
});

export const SkillSchema = z.object({
  id: IdSchema,
  ownerId: IdSchema,
  name: z.string().trim().min(1),
  description: z.string().trim(),
  instructions: z.string().trim().min(1),
  tags: z.array(z.string().trim().min(1)),
  version: z.number().int().positive(),
  archivedAt: z.string().datetime().nullable(),
});

export type ModelConfig = z.infer<typeof ModelConfigSchema>;
export type MemoryScope = z.infer<typeof MemoryScopeSchema>;
export type MemoryPolicy = z.infer<typeof MemoryPolicySchema>;
export type AgentSkillLink = z.infer<typeof AgentSkillLinkSchema>;
export type Agent = z.infer<typeof AgentSchema>;
export type Skill = z.infer<typeof SkillSchema>;
