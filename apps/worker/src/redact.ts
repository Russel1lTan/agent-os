import { RuntimeError, type RuntimeErrorCode } from "@agent-os/model-runtime";

export type TerminalError = Readonly<{
  code: RuntimeErrorCode | "worker_failure";
  userSummary: string;
  diagnostic: string;
}>;

const USER_SUMMARIES: Record<TerminalError["code"], string> = {
  authentication:
    "The model credentials were rejected. Check the server-side runtime configuration.",
  cancelled: "The model request was cancelled before it completed.",
  invalid_output:
    "The model returned an unusable response. Retry the run or adjust its instructions.",
  invalid_request:
    "The model request could not be completed. Review the run configuration.",
  policy:
    "The model request was blocked by a safety policy. Review the task instructions.",
  rate_limited:
    "The model is temporarily rate limited. The run can be retried.",
  transient_network:
    "The model service is temporarily unavailable. The run can be retried.",
  worker_failure:
    "The run could not be completed. Review the safe diagnostic code and retry if appropriate.",
};

export function redactSecrets(input: string): string {
  return input
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, "[REDACTED]")
    .replace(/\b(sb_secret_[A-Za-z0-9_-]{8,})\b/g, "[REDACTED]")
    .replace(
      /\beyJ[A-Za-z0-9_-]*\.eyJ[A-Za-z0-9_-]*c2VydmljZV9yb2xl[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\b/g,
      "[REDACTED]",
    )
    .replace(
      /\b((?:OPENAI|SUPABASE)_[A-Z0-9_]*KEY\s*[=:]\s*)[^\s,;]+/gi,
      "$1[REDACTED]",
    )
    .replace(/\b(Bearer\s+)[^\s,;]+/gi, "$1[REDACTED]");
}

export function describeTerminalError(error: unknown): TerminalError {
  const code = error instanceof RuntimeError ? error.code : "worker_failure";
  const diagnostic = redactSecrets(
    error instanceof Error ? error.message : String(error),
  );
  return { code, userSummary: USER_SUMMARIES[code], diagnostic };
}
