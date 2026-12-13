const mockFindSubmission = jest.fn();
const mockCreateSubmission = jest.fn();
const mockMarkExpired = jest.fn();
const mockMarkIncomplete = jest.fn();
const mockCompleteSubmission = jest.fn();
const mockFindConversation = jest.fn();
const mockFindRecent = jest.fn();
const mockAgentRun = jest.fn();
const mockAgentRunStreaming = jest.fn();
const MockDuplicateChatSubmissionError = class extends Error {};

jest.mock("../src/repositories/chatSubmission.repository", () => ({
  chatSubmissionRepository: {
    findByUserAndIdempotencyKey: (...args: unknown[]) => mockFindSubmission(...args),
    createPendingWithUserMessage: (...args: unknown[]) => mockCreateSubmission(...args),
    markExpiredIncomplete: (...args: unknown[]) => mockMarkExpired(...args),
    markIncomplete: (...args: unknown[]) => mockMarkIncomplete(...args),
    completePendingSubmission: (...args: unknown[]) => mockCompleteSubmission(...args),
  },
  DuplicateChatSubmissionError: MockDuplicateChatSubmissionError,
}));

jest.mock("../src/repositories/conversation.repository", () => ({
  conversationRepository: {
    findByIdForUser: (...args: unknown[]) => mockFindConversation(...args),
  },
}));

jest.mock("../src/repositories/message.repository", () => ({
  messageRepository: {
    findRecentByConversationId: (...args: unknown[]) => mockFindRecent(...args),
  },
}));

jest.mock("../src/agent/agent.service", () => ({
  agentService: {
    run: (...args: unknown[]) => mockAgentRun(...args),
    runStreaming: (...args: unknown[]) => mockAgentRunStreaming(...args),
  },
}));

import { createHash } from "node:crypto";
import {
  ChatServiceError,
  chatService,
} from "../src/services/chat.service";
import type { ChatSubmissionWithRelations } from "../src/repositories/chatSubmission.repository";
import { NotFoundError } from "../src/utils/AppError";

const USER_ID = "user-owner";
const CONVERSATION_ID = "10000000-0000-4000-8000-000000000001";
const SUBMISSION_ID = "20000000-0000-4000-8000-000000000001";
const KEY = "30000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-13T13:28:00.000Z");

function requestHash(message: string, conversationId?: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ message, conversationId: conversationId ?? null }))
    .digest("hex");
}

function makeSubmission(
  status: "pending" | "completed" | "incomplete" = "pending",
  options: {
    hash?: string;
    key?: string;
    leaseExpiresAt?: Date;
    content?: string;
    metadata?: unknown;
  } = {}
): ChatSubmissionWithRelations {
  const createdAt = new Date(NOW);
  const conversation = {
    id: CONVERSATION_ID,
    userId: USER_ID,
    title: null,
    createdAt,
    updatedAt: createdAt,
  };
  const userMessage = {
    id: "40000000-0000-4000-8000-000000000001",
    conversationId: CONVERSATION_ID,
    role: "user" as const,
    content: "How does combat work?",
    metadata: null,
    createdAt,
  };
  const assistantMessage =
    status === "completed"
      ? {
          id: "50000000-0000-4000-8000-000000000001",
          conversationId: CONVERSATION_ID,
          role: "assistant" as const,
          content: options.content ?? "A stored answer.",
          metadata:
            options.metadata ??
            {
              version: 1,
              provider: "gemini",
              model: "gemini-test",
              knowledge: { status: "skipped", sources: [] },
              toolsUsed: [],
            },
          createdAt,
        }
      : null;

  return {
    id: SUBMISSION_ID,
    userId: USER_ID,
    idempotencyKey: options.key ?? KEY,
    requestHash: options.hash ?? requestHash("How does combat work?"),
    conversationId: CONVERSATION_ID,
    userMessageId: userMessage.id,
    assistantMessageId: assistantMessage?.id ?? null,
    status,
    leaseExpiresAt: options.leaseExpiresAt ?? new Date(NOW.getTime() + 60_000),
    createdAt,
    updatedAt: createdAt,
    conversation,
    userMessage,
    assistantMessage,
  } as ChatSubmissionWithRelations;
}

function makeAgentResult(overrides: Record<string, unknown> = {}) {
  return {
    message: "A grounded reply.",
    model: "gemini-test",
    provider: "gemini",
    context: {
      decision: { capabilities: [], reason: "n/a" },
      capabilityResults: [],
    },
    ...overrides,
  };
}

describe("chat submission lifecycle", () => {
  let currentSubmission: ChatSubmissionWithRelations | null;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    currentSubmission = null;
    mockFindSubmission.mockImplementation(async () => currentSubmission);
    mockCreateSubmission.mockImplementation(async (input) => {
      currentSubmission = makeSubmission("pending", {
        hash: input.requestHash,
        key: input.idempotencyKey,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      return currentSubmission;
    });
    mockMarkExpired.mockImplementation(async () => {
      if (currentSubmission) {
        currentSubmission = {
          ...currentSubmission,
          status: "incomplete",
        };
        return true;
      }
      return false;
    });
    mockMarkIncomplete.mockImplementation(async () => {
      if (currentSubmission) {
        currentSubmission = {
          ...currentSubmission,
          status: "incomplete",
          assistantMessageId: null,
          assistantMessage: null,
        };
        return true;
      }
      return false;
    });
    mockCompleteSubmission.mockImplementation(async (input) => {
      const pending = currentSubmission ?? makeSubmission();
      const completed = {
        ...pending,
        status: "completed" as const,
        assistantMessageId: "50000000-0000-4000-8000-000000000001",
        assistantMessage: {
          id: "50000000-0000-4000-8000-000000000001",
          conversationId: pending.conversationId,
          role: "assistant" as const,
          content: input.assistantContent,
          metadata: input.metadata,
          createdAt: input.completedAt,
        },
      } as ChatSubmissionWithRelations;
      currentSubmission = completed;
      return { kind: "completed", submission: completed };
    });
    mockFindConversation.mockImplementation(async (id, userId) =>
      id === CONVERSATION_ID && userId === USER_ID
        ? makeSubmission().conversation
        : null
    );
    mockFindRecent.mockResolvedValue([]);
    mockAgentRun.mockResolvedValue(makeAgentResult());
    mockAgentRunStreaming.mockImplementation(async (_input, onChunk) => {
      await onChunk("A grounded reply.");
      return makeAgentResult();
    });
  });

  it("creates a normalized pending submission and persists assistant provenance atomically", async () => {
    const upperConversationId = CONVERSATION_ID.toUpperCase();
    const outcome = await chatService.sendMessage(
      { message: "  How does combat work?  ", conversationId: upperConversationId },
      USER_ID,
      { idempotencyKey: KEY }
    );

    expect(mockCreateSubmission).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        idempotencyKey: KEY,
        conversationId: CONVERSATION_ID,
        userMessageContent: "How does combat work?",
        requestHash: requestHash("How does combat work?", CONVERSATION_ID),
      })
    );
    expect(mockAgentRun).toHaveBeenCalledWith(
      { message: "How does combat work?", history: [] },
      expect.any(AbortSignal)
    );
    expect(mockCompleteSubmission).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: USER_ID,
        submissionId: SUBMISSION_ID,
        assistantContent: "A grounded reply.",
        metadata: expect.objectContaining({
          version: 1,
          provider: "gemini",
          model: "gemini-test",
          knowledge: { status: "skipped", sources: [] },
          toolsUsed: [],
        }),
      })
    );
    expect(outcome).toMatchObject({
      kind: "completed",
      replayed: false,
      data: {
        message: "A grounded reply.",
        conversationId: CONVERSATION_ID,
      },
    });
  });

  it("keeps document and chunk identifiers in persisted provenance and bounds the response excerpt", async () => {
    mockAgentRun.mockResolvedValue(
      makeAgentResult({
        context: {
          decision: { capabilities: ["rag-search"], reason: "knowledge question" },
          capabilityResults: [
            {
              capability: "rag-search",
              succeeded: true,
              sources: [
                {
                  documentId: "elden-ring-combat",
                  chunkId: "combat-chunk-3",
                  title: "Combat",
                  gameSlug: "elden-ring",
                  category: "combat",
                  score: 0.91,
                  chunkIndex: 3,
                  content: "x".repeat(450),
                },
              ],
            },
          ],
        },
      })
    );

    const outcome = await chatService.sendMessage(
      { message: "How does combat work?" },
      USER_ID,
      { idempotencyKey: KEY }
    );

    const persistedMetadata = mockCompleteSubmission.mock.calls[0][0].metadata;
    expect(persistedMetadata.knowledge.sources[0]).toMatchObject({
      documentId: "elden-ring-combat",
      chunkId: "combat-chunk-3",
      excerpt: "x".repeat(400),
    });
    expect(outcome).toMatchObject({
      kind: "completed",
      data: {
        knowledge: {
          status: "retrieved",
          sources: [{ content: "x".repeat(400), chunkIndex: 3 }],
        },
      },
    });
  });

  it("replays a completed submission without calling the agent again", async () => {
    currentSubmission = makeSubmission("completed", {
      hash: requestHash("How does combat work?"),
    });

    const outcome = await chatService.sendMessage(
      { message: "How does combat work?" },
      USER_ID,
      { idempotencyKey: KEY }
    );

    expect(outcome).toMatchObject({
      kind: "completed",
      replayed: true,
      data: { message: "A stored answer." },
    });
    expect(mockCreateSubmission).not.toHaveBeenCalled();
    expect(mockAgentRun).not.toHaveBeenCalled();
  });

  it("rejects reuse of a key when normalized request content differs", async () => {
    currentSubmission = makeSubmission("completed", {
      hash: requestHash("How does combat work?"),
    });

    await expect(
      chatService.sendMessage(
        { message: "A different question" },
        USER_ID,
        { idempotencyKey: KEY }
      )
    ).rejects.toMatchObject({
      code: "CHAT_IDEMPOTENCY_CONFLICT",
      statusCode: 409,
    });
    expect(mockAgentRun).not.toHaveBeenCalled();
  });

  it("allows only one generation for concurrent duplicate requests", async () => {
    let creates = 0;
    let lookups = 0;
    mockFindSubmission.mockImplementation(async () => {
      lookups += 1;
      return lookups <= 2 ? null : currentSubmission;
    });
    mockCreateSubmission.mockImplementation(async (input) => {
      creates += 1;
      if (creates > 1) throw new MockDuplicateChatSubmissionError();
      currentSubmission = makeSubmission("pending", {
        hash: input.requestHash,
        key: input.idempotencyKey,
        leaseExpiresAt: input.leaseExpiresAt,
      });
      return currentSubmission;
    });

    const outcomes = await Promise.all([
      chatService.sendMessage(
        { message: "How does combat work?" },
        USER_ID,
        { idempotencyKey: KEY }
      ),
      chatService.sendMessage(
        { message: "How does combat work?" },
        USER_ID,
        { idempotencyKey: KEY }
      ),
    ]);

    expect(mockAgentRun).toHaveBeenCalledTimes(1);
    expect(mockCreateSubmission).toHaveBeenCalledTimes(2);
    expect(outcomes.every((outcome) => outcome.kind === "completed" || outcome.kind === "in_progress"))
      .toBe(true);
  });

  it("returns an explicit in-progress outcome for a live pending submission", async () => {
    currentSubmission = makeSubmission("pending", {
      hash: requestHash("How does combat work?"),
      leaseExpiresAt: new Date(Date.now() + 30_000),
    });

    await expect(
      chatService.sendMessage(
        { message: "How does combat work?" },
        USER_ID,
        { idempotencyKey: KEY }
      )
    ).resolves.toMatchObject({
      kind: "in_progress",
      submissionId: SUBMISSION_ID,
      conversationId: CONVERSATION_ID,
    });
    expect(mockAgentRun).not.toHaveBeenCalled();
  });

  it("conditionally marks an expired pending submission incomplete", async () => {
    currentSubmission = makeSubmission("pending", {
      hash: requestHash("How does combat work?"),
      leaseExpiresAt: new Date(Date.now() - 1_000),
    });

    await expect(
      chatService.sendMessage(
        { message: "How does combat work?" },
        USER_ID,
        { idempotencyKey: KEY }
      )
    ).resolves.toMatchObject({ kind: "incomplete" });
    expect(mockMarkExpired).toHaveBeenCalledWith(
      USER_ID,
      KEY,
      expect.any(Date)
    );
    expect(mockAgentRun).not.toHaveBeenCalled();
  });

  it("returns incomplete for an existing terminal submission", async () => {
    currentSubmission = makeSubmission("incomplete", {
      hash: requestHash("How does combat work?"),
    });

    await expect(
      chatService.sendMessage(
        { message: "How does combat work?" },
        USER_ID,
        { idempotencyKey: KEY }
      )
    ).resolves.toMatchObject({ kind: "incomplete" });
    expect(mockAgentRun).not.toHaveBeenCalled();
  });

  it("preserves authenticated ownership scoping on submission lookup", async () => {
    currentSubmission = null;
    await chatService.sendMessage(
      { message: "How does combat work?" },
      "different-user",
      { idempotencyKey: KEY }
    );
    expect(mockFindSubmission).toHaveBeenCalledWith("different-user", KEY);
    expect(mockCreateSubmission).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "different-user" })
    );
  });

  it("uses the same lifecycle for SSE and emits accepted/chunks only for new work", async () => {
    const onAccepted = jest.fn();
    const onChunk = jest.fn();
    const outcome = await chatService.sendMessage(
      { message: "How does combat work?" },
      USER_ID,
      {
        idempotencyKey: KEY,
        signal: new AbortController().signal,
        streaming: { onAccepted, onChunk },
      }
    );

    expect(onAccepted).toHaveBeenCalledWith(CONVERSATION_ID);
    expect(onChunk).toHaveBeenCalledWith("A grounded reply.");
    expect(outcome).toMatchObject({ kind: "completed", replayed: false });
    expect(mockCompleteSubmission).toHaveBeenCalledTimes(1);
  });

  it("returns stored content through SSE replay without invoking the agent", async () => {
    currentSubmission = makeSubmission("completed", {
      hash: requestHash("How does combat work?"),
    });
    const onAccepted = jest.fn();

    const outcome = await chatService.sendMessage(
      { message: "How does combat work?" },
      USER_ID,
      { idempotencyKey: KEY, streaming: { onAccepted, onChunk: jest.fn() } }
    );

    expect(onAccepted).toHaveBeenCalledWith(CONVERSATION_ID);
    expect(outcome).toMatchObject({ kind: "completed", replayed: true });
    expect(mockAgentRunStreaming).not.toHaveBeenCalled();
  });

  it("marks a submission incomplete when persistence fails after generation", async () => {
    mockCompleteSubmission.mockRejectedValue(new Error("transaction failed"));
    mockMarkIncomplete.mockImplementation(async () => {
      currentSubmission = makeSubmission("incomplete", {
        hash: requestHash("How does combat work?"),
      });
      return true;
    });

    await expect(
      chatService.sendMessage(
        { message: "How does combat work?" },
        USER_ID,
        { idempotencyKey: KEY }
      )
    ).rejects.toMatchObject({
      code: "CHAT_SUBMISSION_INCOMPLETE",
    });
    expect(mockMarkIncomplete).toHaveBeenCalledWith(
      USER_ID,
      SUBMISSION_ID,
      expect.any(Date)
    );
  });

  it("does not persist invalid provenance and returns a controlled incomplete error", async () => {
    mockAgentRun.mockResolvedValue(
      makeAgentResult({
        context: {
          decision: { capabilities: ["rag-search"], reason: "retrieval" },
          capabilityResults: [
            {
              capability: "rag-search",
              succeeded: true,
              sources: [
                {
                  documentId: "doc",
                  chunkId: "chunk",
                  title: "Title",
                  gameSlug: "slug",
                  score: Number.NaN,
                  chunkIndex: 0,
                  content: "excerpt",
                },
              ],
            },
          ],
        },
      })
    );

    await expect(
      chatService.sendMessage(
        { message: "How does combat work?" },
        USER_ID,
        { idempotencyKey: KEY }
      )
    ).rejects.toMatchObject({ code: "CHAT_SUBMISSION_INCOMPLETE" });
    expect(mockCompleteSubmission).not.toHaveBeenCalled();
    expect(mockMarkIncomplete).toHaveBeenCalledTimes(1);
  });

  it("aborts agent execution at the request budget and never completes the submission", async () => {
    jest.useFakeTimers();
    let agentStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      agentStarted = resolve;
    });
    mockAgentRun.mockImplementation((_input, signal: AbortSignal) =>
      {
        agentStarted();
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
    );
    mockMarkIncomplete.mockImplementation(async () => {
      currentSubmission = makeSubmission("incomplete", {
        hash: requestHash("How does combat work?"),
      });
      return true;
    });

    const pending = chatService.sendMessage(
      { message: "How does combat work?" },
      USER_ID,
      { idempotencyKey: KEY }
    );
    const assertion = expect(pending).rejects.toMatchObject({
      code: "CHAT_SUBMISSION_INCOMPLETE",
    });
    await started;
    await jest.advanceTimersByTimeAsync(60_000);

    await assertion;
    expect(mockCompleteSubmission).not.toHaveBeenCalled();
    expect(mockMarkIncomplete).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it("does not create a submission for a conversation owned by another user", async () => {
    mockFindConversation.mockResolvedValue(null);

    await expect(
      chatService.sendMessage(
        { message: "Private follow-up", conversationId: CONVERSATION_ID },
        "different-user",
        { idempotencyKey: KEY }
      )
    ).rejects.toBeInstanceOf(NotFoundError);

    expect(mockFindRecent).not.toHaveBeenCalled();
    expect(mockCreateSubmission).not.toHaveBeenCalled();
    expect(mockAgentRun).not.toHaveBeenCalled();
  });

  it("reports a typed error when failure state cannot be persisted", async () => {
    mockAgentRun.mockRejectedValue(new Error("provider failure"));
    mockMarkIncomplete.mockRejectedValue(new Error("database failure"));

    await expect(
      chatService.sendMessage(
        { message: "How does combat work?" },
        USER_ID,
        { idempotencyKey: KEY }
      )
    ).rejects.toBeInstanceOf(ChatServiceError);
    await expect(
      chatService.sendMessage(
        { message: "A separate question" },
        USER_ID,
        { idempotencyKey: KEY }
      )
    ).rejects.toMatchObject({ code: "CHAT_IDEMPOTENCY_CONFLICT" });
  });
});
