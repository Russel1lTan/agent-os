import { MemoryList } from "@/features/memory/memory-list";
import { requireOwnerId } from "@/lib/auth";
import { loadMemoryAudit } from "@/lib/memory-data";

export const dynamic = "force-dynamic";

export default async function MemoryPage() {
  const audit = await loadMemoryAudit(await requireOwnerId());
  return (
    <div className="page-frame">
      <header className="page-header">
        <div>
          <h1>Memory</h1>
          <p>
            Reviewed long-term context and the retrieval audit for every model
            request.
          </p>
        </div>
      </header>
      <MemoryList audit={audit} />
    </div>
  );
}
