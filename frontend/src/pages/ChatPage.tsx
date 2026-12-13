import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  ChatRequestError,
  chatService,
  createChatIdempotencyKey,
} from "../services/chatService";
import { conversationService } from "../services/conversationService";
import { getErrorMessage } from "../utils/errors";
import type { ChatMessage } from "../types";
import type { ChatKnowledge, ChatSubmissionResult } from "../types/chat";
import type { Conversation } from "../types/conversation";
import { restoreAssistantMetadata } from "../utils/chatMetadata";

let localIdCounter = 0;
function nextLocalId(): string {
  localIdCounter += 1;
  return `local-${localIdCounter}`;
}

interface ActiveChatSubmission {
  idempotencyKey: string;
  message: string;
  conversationId?: string;
  userMessageId: string;
  assistantMessageId: string;
}

type RetryState = "uncertain" | "in_progress" | null;

export function ChatPage() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedConversation, setSelectedConversation] = useState<Conversation | null>(null);
  const [conversationLoading, setConversationLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [creatingConversation, setCreatingConversation] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<RetryState>(null);

  const scrollAnchorRef = useRef<HTMLDivElement | null>(null);
  const selectionRequestRef = useRef(0);
  const streamAbortRef = useRef<AbortController | null>(null);
  const activeSubmissionRef = useRef<ActiveChatSubmission | null>(null);

  useEffect(() => {
    let active = true;
    conversationService
      .list()
      .then((items) => {
        if (active) setConversations(items);
      })
      .catch((requestError) => {
        if (active) setHistoryError(getErrorMessage(requestError));
      })
      .finally(() => {
        if (active) setConversationLoading(false);
      });

    return () => {
      active = false;
      streamAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    scrollAnchorRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function selectConversation(conversation: Conversation) {
    if (activeSubmissionRef.current) return;
    const requestId = ++selectionRequestRef.current;
    setSelectedConversation(conversation);
    setMessages([]);
    setHistoryLoading(true);
    setHistoryError(null);
    setError(null);

    try {
      const [details, history] = await Promise.all([
        conversationService.getById(conversation.id),
        conversationService.getMessages(conversation.id),
      ]);
      if (requestId !== selectionRequestRef.current) return;
      setSelectedConversation(details);
      setMessages(
        history
          .filter((message) => message.role === "user" || message.role === "assistant")
          .map((message) => ({
            id: message.id,
            role: message.role as "user" | "assistant",
            content: message.content,
            ...(message.role === "assistant"
              ? restoreAssistantMetadata(message.metadata)
              : {}),
          }))
      );
    } catch (requestError) {
      if (requestId === selectionRequestRef.current) {
        setHistoryError(getErrorMessage(requestError));
        setSelectedConversation(null);
      }
    } finally {
      if (requestId === selectionRequestRef.current) setHistoryLoading(false);
    }
  }

  async function startNewConversation() {
    if (activeSubmissionRef.current) return;
    ++selectionRequestRef.current;
    setHistoryLoading(false);
    setCreatingConversation(true);
    setHistoryError(null);
    setError(null);
    try {
      const conversation = await conversationService.create();
      setConversations((current) => [
        conversation,
        ...current.filter((item) => item.id !== conversation.id),
      ]);
      setSelectedConversation(conversation);
      setMessages([]);
      setHistoryLoading(false);
    } catch (requestError) {
      setHistoryError(getErrorMessage(requestError));
    } finally {
      setCreatingConversation(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending || activeSubmissionRef.current) return;

    const submission: ActiveChatSubmission = {
      idempotencyKey: createChatIdempotencyKey(),
      message: trimmed,
      ...(selectedConversation ? { conversationId: selectedConversation.id } : {}),
      userMessageId: nextLocalId(),
      assistantMessageId: nextLocalId(),
    };
    activeSubmissionRef.current = submission;
    await runSubmission(submission, true);
  }

  async function retryActiveSubmission() {
    const submission = activeSubmissionRef.current;
    if (!submission || sending) return;
    await runSubmission(submission, false);
  }

  async function runSubmission(
    submission: ActiveChatSubmission,
    addUserMessage: boolean
  ) {
    setInput("");
    setSending(true);
    setRetryState(null);
    setError(null);
    setMessages((current) => {
      const withUser = addUserMessage
        ? [
            ...current,
            {
              id: submission.userMessageId,
              role: "user" as const,
              content: submission.message,
            },
          ]
        : current;
      return withUser.map((message) =>
        message.id === submission.assistantMessageId
          ? { ...message, content: "", pending: true, incomplete: false }
          : message
      );
    });

    const abortController = new AbortController();
    streamAbortRef.current = abortController;
    let assistantText = "";

    try {
      const result = await chatService.sendMessageStream(
        {
          message: submission.message,
          ...(submission.conversationId
            ? { conversationId: submission.conversationId }
            : {}),
        },
        {
          onAccepted: (conversationId) => {
            submission.conversationId = conversationId;
            setMessages((prev) => {
              const exists = prev.some(
                (message) => message.id === submission.assistantMessageId
              );
              const updated = prev.map((message) =>
                message.id === submission.assistantMessageId
                  ? { ...message, content: "", pending: true, incomplete: false }
                  : message
              );
              return exists
                ? updated
                : [
                    ...updated,
                    {
                      id: submission.assistantMessageId,
                      role: "assistant",
                      content: "",
                      pending: true,
                    },
                  ];
            });
            if (selectedConversation?.id !== conversationId) {
              void rememberConversation(conversationId);
            }
          },
          onChunk: (chunk) => {
            assistantText += chunk;
            setMessages((prev) =>
              prev.map((message) =>
                message.id === submission.assistantMessageId
                  ? { ...message, content: assistantText }
                  : message
              )
            );
          },
        },
        abortController.signal,
        submission.idempotencyKey
      );
      handleSubmissionResult(submission, result);
    } catch (err) {
      if (abortController.signal.aborted) return;

      const failure =
        err instanceof ChatRequestError
          ? err
          : new ChatRequestError(getErrorMessage(err), "uncertain");
      setError(failure.message);

      if (failure.kind === "incomplete") {
        markAssistantIncomplete(submission);
        activeSubmissionRef.current = null;
        setRetryState(null);
      } else if (failure.kind === "rejected") {
        setMessages((current) =>
          current.map((message) =>
            message.id === submission.userMessageId
              ? { ...message, failed: true }
              : message.id === submission.assistantMessageId
                ? { ...message, content: "", pending: false }
                : message
          )
        );
        activeSubmissionRef.current = null;
        setRetryState(null);
      } else {
        setMessages((current) =>
          current.map((message) =>
            message.id === submission.assistantMessageId
              ? { ...message, content: "", pending: false }
              : message
          )
        );
        setRetryState("uncertain");
      }
    } finally {
      if (streamAbortRef.current === abortController) {
        streamAbortRef.current = null;
      }
      if (!abortController.signal.aborted) setSending(false);
    }

  }

  function handleSubmissionResult(
    submission: ActiveChatSubmission,
    result: ChatSubmissionResult
  ) {
    if (result.status === "completed") {
      const response = result.response;
      submission.conversationId = response.conversationId;
      setMessages((current) => {
        const exists = current.some(
          (message) => message.id === submission.assistantMessageId
        );
        const updated = current.map((message) =>
          message.id === submission.assistantMessageId
            ? {
                ...message,
                content: response.message,
                pending: false,
                incomplete: false,
                model: response.model,
                provider: response.provider,
                knowledge: response.knowledge,
                toolsUsed: response.toolsUsed,
              }
            : message
        );
        return exists
          ? updated
          : [
              ...updated,
              {
                id: submission.assistantMessageId,
                role: "assistant",
                content: response.message,
                model: response.model,
                provider: response.provider,
                knowledge: response.knowledge,
                toolsUsed: response.toolsUsed,
              },
            ];
      });
      activeSubmissionRef.current = null;
      setRetryState(null);
      setError(null);
      return;
    }

    if (result.status === "in_progress") {
      submission.conversationId = result.conversationId;
      setRetryState("in_progress");
      setMessages((current) => ensureAssistantMessage(current, submission, false));
      if (selectedConversation?.id !== result.conversationId) {
        void rememberConversation(result.conversationId);
      }
      return;
    }

    submission.conversationId = result.conversationId ?? submission.conversationId;
    markAssistantIncomplete(submission);
    activeSubmissionRef.current = null;
    setRetryState(null);
    setError("This submission is incomplete. It will not be regenerated; send a new message to try again.");
    if (submission.conversationId) {
      void rememberConversation(submission.conversationId);
    }
  }

  function markAssistantIncomplete(submission: ActiveChatSubmission) {
    setMessages((current) => ensureAssistantMessage(current, submission, true));
  }

  function ensureAssistantMessage(
    current: ChatMessage[],
    submission: ActiveChatSubmission,
    incomplete: boolean
  ): ChatMessage[] {
    if (current.some((message) => message.id === submission.assistantMessageId)) {
      return current.map((message) =>
        message.id === submission.assistantMessageId
          ? { ...message, content: "", pending: false, incomplete }
          : message
      );
    }
    return [
      ...current,
      {
        id: submission.assistantMessageId,
        role: "assistant",
        content: "",
        pending: false,
        incomplete,
      },
    ];
  }

  async function rememberConversation(conversationId: string) {
    try {
      const conversation = await conversationService.getById(conversationId);
      setConversations((current) => [
        conversation,
        ...current.filter((item) => item.id !== conversation.id),
      ]);
      setSelectedConversation(conversation);
    } catch (requestError) {
      setHistoryError(getErrorMessage(requestError));
    }
  }

  return (
    <div className="page chat-page">
      <div className="page-header">
        <div>
          <p className="eyebrow">UNIVERSAL GAMING KNOWLEDGE AGENT</p>
          <h1>Agent</h1>
          <p className="page-intro">
            Ask about game worlds, mechanics, and the details behind them.
          </p>
        </div>
      </div>

      <div className="chat-workspace">
        <aside className="conversation-sidebar" aria-label="Conversation history">
          <div className="conversation-sidebar-header">
            <div>
              <p className="eyebrow">YOUR ATLAS</p>
              <h2>Conversations</h2>
            </div>
            <button
              type="button"
              className="btn btn-secondary conversation-new-button"
              onClick={startNewConversation}
              disabled={
                conversationLoading ||
                creatingConversation ||
                sending ||
                retryState !== null
              }
            >
              {creatingConversation ? "Creating..." : "New"}
            </button>
          </div>

          {historyError && (
            <div className="form-api-error conversation-error" role="alert">
              {historyError}
            </div>
          )}
          {conversationLoading ? (
            <p className="muted conversation-status">Loading conversations...</p>
          ) : conversations.length === 0 ? (
            <p className="muted conversation-status">No conversations yet.</p>
          ) : (
            <ul className="conversation-list">
              {conversations.map((conversation) => (
                <li key={conversation.id}>
                  <button
                    type="button"
                    className={`conversation-item${selectedConversation?.id === conversation.id ? " conversation-item-active" : ""}`}
                    onClick={() => void selectConversation(conversation)}
                    disabled={historyLoading || sending || retryState !== null}
                    aria-current={selectedConversation?.id === conversation.id ? "page" : undefined}
                  >
                    <span className="conversation-item-title">
                      {conversation.title || "Conversation"}
                    </span>
                    <time dateTime={conversation.createdAt}>
                      {new Date(conversation.createdAt).toLocaleDateString()}
                    </time>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <div className="chat-panel">
          <div className="chat-panel-header">
            <div className="chat-panel-title">
              <span className="agent-mark" aria-hidden="true">UGA</span>
              <div>
                <h2>{selectedConversation?.title || "New conversation"}</h2>
                <span className="chat-panel-subtitle">Gaming knowledge assistant</span>
              </div>
            </div>
            {historyLoading && <span className="muted chat-loading-label">Loading messages...</span>}
          </div>

          <div className="chat-messages" aria-live="polite">
            {messages.length === 0 && (
              <div className="state-panel empty-state chat-empty">
                <span className="empty-compass" aria-hidden="true">UGA</span>
                <p className="eyebrow">START EXPLORING</p>
                <h3>What would you like to know?</h3>
                <p>
                  Ask a question about a game. When relevant, UGA searches its
                  indexed gaming knowledge and game records.
                </p>
              </div>
            )}

            {messages.map((m) => (
              <div
                key={m.id}
                className={`chat-message-group chat-message-group-${m.role}`}
              >
                <span className="chat-message-author">
                  {m.role === "user" ? "You" : "UGA"}
                </span>
                <div
                  className={`chat-bubble chat-bubble-${m.role}${
                    m.failed ? " chat-bubble-failed" : ""
                  }`}
                >
                  {m.content}
                  {m.failed && (
                    <span className="chat-bubble-failed-tag">
                      Not delivered
                    </span>
                  )}
                  {m.incomplete && (
                    <span className="chat-bubble-failed-tag">
                      Response incomplete
                    </span>
                  )}
                </div>
                {m.role === "assistant" && <AssistantMetadata message={m} />}
              </div>
            ))}

            {sending && (
              <div className="agent-activity" role="status" aria-live="polite">
                <span className="activity-indicator" aria-hidden="true">
                  <span />
                </span>
                <span>
                  {messages.some((message) => message.pending)
                    ? "Streaming response"
                    : "Working on your question"}
                </span>
              </div>
            )}

            <div ref={scrollAnchorRef} />
          </div>

        {error && (
          <div className="form-api-error chat-error" role="alert">
            {error}
          </div>
        )}

        {retryState && (
          <div className="form-api-error chat-error" role="status">
            <p>
              {retryState === "in_progress"
                ? "This request is still in progress. Checking again uses the same submission key."
                : "Delivery is uncertain. Retrying safely reuses the same submission key."}
            </p>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void retryActiveSubmission()}
              disabled={sending}
            >
              {sending
                ? "Checking..."
                : retryState === "in_progress"
                  ? "Check status"
                  : "Retry safely"}
            </button>
          </div>
        )}

        <form className="chat-input-row" onSubmit={handleSubmit}>
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask UGA about a game..."
            disabled={
              conversationLoading ||
              sending ||
              retryState !== null ||
              historyLoading ||
              creatingConversation
            }
            aria-label="Chat message"
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={
              conversationLoading ||
              sending ||
              retryState !== null ||
              historyLoading ||
              creatingConversation ||
              !input.trim()
            }
          >
            {sending ? "Sending..." : "Send"}
          </button>
        </form>
      </div>
      </div>
    </div>
  );
}

function AssistantMetadata({ message }: { message: ChatMessage }) {
  const hasModel = message.provider || message.model;
  const knowledge = message.knowledge;

  if (!hasModel && !knowledge && !message.toolsUsed?.length) return null;

  return (
    <div className="assistant-metadata">
      {hasModel && (
        <p className="model-label">
          {[message.provider, message.model].filter(Boolean).join(" · ")}
        </p>
      )}

      {knowledge && (
        <details className="knowledge-details">
          <summary>
            <span>Retrieved Passages</span>
            <span className="knowledge-summary">{knowledgeSummary(knowledge)}</span>
          </summary>
          <div className="knowledge-content">
            {knowledge.status === "retrieved" &&
              knowledge.sources.map((source, sourceIndex) => (
                <article
                  className="knowledge-source"
                  key={`${source.gameSlug}-${source.category ?? "general"}-${source.chunkIndex}-${sourceIndex}`}
                >
                  <div className="knowledge-source-heading">
                    <div>
                      <h4>{source.title}</h4>
                      <p>
                        {source.gameSlug}
                        {source.category ? ` · ${source.category}` : ""}
                        {` · Passage ${source.chunkIndex + 1}`}
                      </p>
                    </div>
                    <span className="source-score">
                      Similarity {source.score.toFixed(2)}
                    </span>
                  </div>
                  <p className="knowledge-passage">{source.content}</p>
                </article>
              ))}
            {knowledge.status === "no-match" && (
              <p className="knowledge-note">
                Search completed; no matching passages were returned.
              </p>
            )}
            {knowledge.status === "unavailable" && (
              <p className="knowledge-note">
                Knowledge search was unavailable for this reply.
              </p>
            )}
            {knowledge.status === "skipped" && (
              <p className="knowledge-note">
                No knowledge search was run for this message.
              </p>
            )}
          </div>
        </details>
      )}

      {message.toolsUsed && message.toolsUsed.length > 0 && (
        <details className="knowledge-details tool-details">
          <summary>
            <span>Tools used</span>
            <span className="knowledge-summary">{message.toolsUsed.length}</span>
          </summary>
          <ul className="tool-use-list">
            {message.toolsUsed.map((tool) => (
              <li key={tool.name}>
                <code>{tool.name}</code>
                <span>{tool.succeeded ? "Completed" : "Did not complete"}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function knowledgeSummary(knowledge: ChatKnowledge): string {
  switch (knowledge.status) {
    case "retrieved":
      return `${knowledge.sources.length} passage${knowledge.sources.length === 1 ? "" : "s"} retrieved`;
    case "no-match":
      return "No matching passages";
    case "unavailable":
      return "Search unavailable";
    case "skipped":
      return "Not needed";
  }
}
