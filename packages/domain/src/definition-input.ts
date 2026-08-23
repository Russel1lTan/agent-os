import { z } from "zod";

import {
  AgentSkillLinkSchema,
  IdSchema,
  MAX_MODEL_OUTPUT_TOKENS,
  MemoryScopeSchema,
} from "./agent.js";
import { TeamMemberSchema } from "./team.js";

export const AgentDefinitionInputSchema = z.object({
  name: z.string().trim().min(1, "Enter an agent name"),
  avatar: z.string().trim(),
  description: z.string().trim(),
  systemPrompt: z.string().trim().min(1, "Enter system instructions"),
  model: z.string().trim().min(1, "Choose an OpenAI model"),
  temperature: z.coerce.number().min(0).max(2),
  maxOutputTokens: z.coerce
    .number()
    .int()
    .positive()
    .max(MAX_MODEL_OUTPUT_TOKENS),
  memoryBudgetPercent: z.coerce.number().int().min(0).max(50),
  allowedScopes: z.string().transform((value, context) => {
    const result = z.array(MemoryScopeSchema).safeParse(
      value
        .split(",")
        .map((scope) => scope.trim())
        .filter(Boolean),
    );
    if (result.success) return result.data;
    context.addIssue({ code: "custom", message: "Choose valid memory scopes" });
    return z.NEVER;
  }),
  skillLinks: z.string().transform((value, context) => {
    try {
      const result = z.array(AgentSkillLinkSchema).safeParse(JSON.parse(value));
      if (result.success) return result.data;
    } catch {
      // A single stable field error covers malformed and invalid JSON.
    }
    context.addIssue({ code: "custom", message: "Choose valid skills" });
    return z.NEVER;
  }),
});

export const SkillDefinitionInputSchema = z.object({
  name: z.string().trim().min(1, "Enter a skill name"),
  description: z.string().trim(),
  instructions: z.string().trim().min(1, "Enter skill instructions"),
  tags: z.string().transform((value) => [
    ...new Set(
      value
        .split(",")
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean),
    ),
  ]),
});

export const TeamDefinitionInputSchema = z.object({
  name: z.string().trim().min(1, "Enter a team name"),
  description: z.string().trim(),
  instructions: z.string().trim().min(1, "Enter team instructions"),
  coordinatorAgentId: IdSchema,
  memoryBudgetPercent: z.coerce.number().int().min(0).max(50),
  members: z.string().transform((value, context) => {
    try {
      const result = z
        .array(TeamMemberSchema)
        .min(1, "Choose at least one member")
        .safeParse(JSON.parse(value));
      if (result.success)
        return result.data.toSorted(
          (left, right) => left.position - right.position,
        );
      for (const issue of result.error.issues)
        context.addIssue({ code: "custom", message: issue.message });
    } catch {
      context.addIssue({
        code: "custom",
        message: "Choose valid team members",
      });
    }
    return z.NEVER;
  }),
});

export type AgentDefinitionInput = z.infer<typeof AgentDefinitionInputSchema>;
export type SkillDefinitionInput = z.infer<typeof SkillDefinitionInputSchema>;
export type TeamDefinitionInput = z.infer<typeof TeamDefinitionInputSchema>;
