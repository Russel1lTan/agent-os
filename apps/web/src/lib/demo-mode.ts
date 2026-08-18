export function isDemoMode(): boolean {
  return (
    process.env.AGENT_OS_DEMO_MODE === "1" &&
    process.env.NODE_ENV !== "production"
  );
}
