export type CollaborationIdentity = Readonly<{
  id: string | null;
  name: string;
  avatar: string;
}>;

export type CollaborationMessage = Readonly<{
  sequence: number;
  messageKey: string;
  stepId: string | null;
  sender: CollaborationIdentity & {
    kind: "coordinator" | "agent" | "system";
  };
  recipients: readonly CollaborationIdentity[];
  messageType:
    | "planning"
    | "delegation"
    | "result"
    | "review"
    | "revision"
    | "handoff"
    | "synthesis"
    | "final";
  content: string;
  summary: string;
  metadata: Readonly<Record<string, unknown>>;
  createdAt: string;
}>;

const MESSAGE_LABELS: Record<CollaborationMessage["messageType"], string> = {
  planning: "Planning",
  delegation: "Delegation",
  result: "Result",
  review: "Review",
  revision: "Revision",
  handoff: "Handoff",
  synthesis: "Synthesis",
  final: "Final answer",
};

function formatMessageTime(createdAt: string) {
  return `${new Date(createdAt).toISOString().slice(11, 16)} UTC`;
}

export function CollaborationChat({
  messages,
}: {
  messages: readonly CollaborationMessage[];
}) {
  const ordered = messages.toSorted(
    (left, right) => left.sequence - right.sequence,
  );

  return (
    <section aria-label="Agent collaboration" className="collaboration-chat">
      <div className="section-heading">
        <h2>Collaboration</h2>
        <span className="count">{ordered.length} messages</span>
      </div>
      {ordered.length === 0 ? (
        <p className="collaboration-empty">
          Agent collaboration will appear here when execution starts.
        </p>
      ) : (
        <ol
          aria-label="Collaboration messages"
          className="collaboration-messages"
        >
          {ordered.map((message) => (
            <li
              className={`collaboration-message message-${message.messageType}`}
              data-message-type={message.messageType}
              key={`${message.sequence}:${message.messageKey}`}
            >
              <span aria-hidden="true" className="collaboration-avatar">
                {message.sender.avatar}
              </span>
              <article>
                <header className="collaboration-message-header">
                  <div>
                    <strong>{message.sender.name}</strong>
                    <span className="message-role">
                      {message.sender.kind === "coordinator"
                        ? "Coordinator"
                        : message.sender.kind === "agent"
                          ? "Agent"
                          : "System"}
                    </span>
                  </div>
                  <time dateTime={message.createdAt}>
                    {formatMessageTime(message.createdAt)}
                  </time>
                </header>
                <div className="collaboration-message-meta">
                  <span className="message-type">
                    {MESSAGE_LABELS[message.messageType]}
                  </span>
                  {message.recipients.length > 0 ? (
                    <span>
                      To{" "}
                      {message.recipients
                        .map((recipient) => recipient.name)
                        .join(", ")}
                    </span>
                  ) : null}
                </div>
                <p className="message-summary">{message.summary}</p>
                <details className="message-content">
                  <summary>Full message</summary>
                  <p>{message.content}</p>
                </details>
              </article>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
