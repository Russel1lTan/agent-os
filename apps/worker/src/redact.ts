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

const JWT_PATTERN =
  /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,8192}\.[A-Za-z0-9_-]{1,4096}(?![A-Za-z0-9_-])/g;
const MAX_JWT_PAYLOAD_BYTES = 8_192;

function hasServiceRoleClaim(token: string): boolean {
  const payload = token.split(".", 3)[1];
  if (payload === undefined || payload.length > MAX_JWT_PAYLOAD_BYTES) {
    return false;
  }

  try {
    const decoded = Buffer.from(payload, "base64url");
    if (decoded.byteLength > MAX_JWT_PAYLOAD_BYTES) return false;
    const claims: unknown = JSON.parse(decoded.toString("utf8"));
    return (
      typeof claims === "object" &&
      claims !== null &&
      !Array.isArray(claims) &&
      "role" in claims &&
      claims.role === "service_role"
    );
  } catch {
    return false;
  }
}

function redactServiceRoleJwts(input: string): string {
  return input.replace(JWT_PATTERN, (token) =>
    hasServiceRoleClaim(token) ? "[REDACTED]" : token,
  );
}

export function redactSecrets(input: string): string {
  return redactServiceRoleJwts(input)
    .replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, "[REDACTED]")
    .replace(/\b(sb_secret_[A-Za-z0-9_-]{8,})\b/g, "[REDACTED]")
    .replace(
      /(\b(?:Supabase[\s_-]+)?service(?:[\s_-]+role)?[\s_-]+key\s*(?:[=:]\s*)?)[^\s,;]+/gi,
      "$1[REDACTED]",
    )
    .replace(
      /\b((?:OPENAI_[A-Z0-9_]*KEY|SUPABASE_(?:SECRET|SERVICE(?:_ROLE)?)_KEY)\s*[=:]\s*)[^\s,;]+/gi,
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
