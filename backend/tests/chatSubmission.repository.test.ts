import { Prisma } from "@prisma/client";

const mockFindUnique = jest.fn();
const mockFindFirst = jest.fn();
const mockUpdateMany = jest.fn();
const mockSubmissionUpdateMany = jest.fn();
const mockTransaction = jest.fn();
const mockMessageCreate = jest.fn();
const mockSubmissionCreate = jest.fn();
const mockConversationCreate = jest.fn();
const mockConversationUpdate = jest.fn();
const mockConversationUpdateMany = jest.fn();

jest.mock("../src/config/prisma", () => ({
  prisma: {
    chatSubmission: {
      findUnique: (...args: unknown[]) => mockFindUnique(...args),
      findFirst: (...args: unknown[]) => mockFindFirst(...args),
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
    },
    $transaction: (...args: unknown[]) => mockTransaction(...args),
  },
}));

import {
  chatSubmissionRepository,
  DuplicateChatSubmissionError,
  InvalidChatSubmissionCompletionInputError,
} from "../src/repositories/chatSubmission.repository";

type MockSubmission = {
  id: string;
  userId: string;
  conversationId: string;
  userMessageId: string | null;
  assistantMessageId: string | null;
  status: "pending" | "completed" | "incomplete";
  leaseExpiresAt: Date;
  conversation: { id: string; userId: string | null };
  userMessage: {
    id: string;
    conversationId: string;
    role: "user";
  } | null;
  assistantMessage: { id: string } | null;
};

const mockState = {
  messages: [] as unknown[],
  submissions: [] as unknown[],
  conversations: [] as unknown[],
  conversationUpdates: 0,
  completionSubmission: null as MockSubmission | null,
};

const mockTransactionClient = {
  message: {
    create: (...args: unknown[]) => mockMessageCreate(...args),
  },
  chatSubmission: {
    create: (...args: unknown[]) => mockSubmissionCreate(...args),
    findUnique: (...args: unknown[]) => mockFindUnique(...args),
    findFirst: (...args: unknown[]) => mockFindFirst(...args),
    updateMany: (...args: unknown[]) => {
      const argsObject = args[0] as { where?: Record<string, unknown> };
      return argsObject.where && "assistantMessageId" in argsObject.where
        ? mockSubmissionUpdateMany(...args)
        : mockUpdateMany(...args);
    },
  },
  conversation: {
    create: (...args: unknown[]) => mockConversationCreate(...args),
    update: (...args: unknown[]) => mockConversationUpdate(...args),
    updateMany: (...args: unknown[]) => mockConversationUpdateMany(...args),
  },
};

const input = {
  userId: "user-1",
  idempotencyKey: "11111111-1111-4111-8111-111111111111",
  conversationId: "conversation-1",
  userMessageContent: "How does combat work?",
  requestHash: "a".repeat(64),
  leaseExpiresAt: new Date("2026-12-13T13:20:00.000Z"),
};

const metadata = {
  version: 1 as const,
  provider: "gemini",
  model: "gemini-2.5-flash",
  knowledge: {
    status: "retrieved" as const,
    sources: [
      {
        documentId: "document-1",
        chunkId: "document-1-chunk-0",
        title: "Test game",
        gameSlug: "test-game",
        score: 0.91,
        chunkIndex: 0,
        excerpt: "Retrieved passage.",
      },
    ],
  },
  toolsUsed: [{ name: "get_game_info", succeeded: true }],
};

const completionInput = {
  userId: "user-1",
  submissionId: "submission-1",
  assistantContent: "Here is the answer.",
  metadata,
  completedAt: new Date("2026-12-13T13:30:00.000Z"),
};

function knownRequestError(
  target: string | string[]
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "7.10.0",
    meta: { target },
  });
}

function makeCompletionSubmission(
  overrides: Partial<MockSubmission> = {}
): MockSubmission {
  return {
    id: completionInput.submissionId,
    userId: completionInput.userId,
    conversationId: input.conversationId,
    userMessageId: "user-message-1",
    assistantMessageId: null,
    status: "pending",
    leaseExpiresAt: new Date("2026-12-13T14:00:00.000Z"),
    conversation: {
      id: input.conversationId,
      userId: completionInput.userId,
    },
    userMessage: {
      id: "user-message-1",
      conversationId: input.conversationId,
      role: "user",
    },
    assistantMessage: null,
    ...overrides,
  };
}

function cloneSubmission(
  submission: MockSubmission | null
): MockSubmission | null {
  if (!submission) return null;
  return {
    ...submission,
    leaseExpiresAt: new Date(submission.leaseExpiresAt),
    conversation: { ...submission.conversation },
    userMessage: submission.userMessage
      ? { ...submission.userMessage }
      : null,
    assistantMessage: submission.assistantMessage
      ? { ...submission.assistantMessage }
      : null,
  };
}

describe("chatSubmissionRepository", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockState.messages = [];
    mockState.submissions = [];
    mockState.conversations = [];
    mockState.conversationUpdates = 0;
    mockState.completionSubmission = null;
    mockFindUnique.mockResolvedValue(null);
    mockUpdateMany.mockResolvedValue({ count: 0 });

    let assistantMessageCount = 0;
    mockMessageCreate.mockImplementation(
      async (args: {
        data: {
          conversationId: string;
          role: "user" | "assistant";
          content: string;
          metadata?: unknown;
          createdAt?: Date;
        };
      }) => {
        const id =
          args.data.role === "assistant"
            ? `assistant-message-${++assistantMessageCount}`
            : "message-1";
        const message = { id, ...args.data };
        mockState.messages.push(message);
        return message;
      }
    );
    mockConversationCreate.mockImplementation(
      async (args: { data: { userId: string } }) => {
        const conversation = {
          id: "created-conversation",
          userId: args.data.userId,
        };
        mockState.conversations.push(conversation);
        return conversation;
      }
    );
    mockSubmissionCreate.mockImplementation(
      async (args: {
        data: {
          userId: string;
          idempotencyKey: string;
          conversationId: string;
          userMessageId: string;
          requestHash: string;
          leaseExpiresAt: Date;
        };
      }) => {
        const submission = {
          id: "submission-1",
          ...args.data,
          status: "pending",
        };
        mockState.submissions.push(submission);
        return submission;
      }
    );
    mockConversationUpdate.mockImplementation(async () => {
      mockState.conversationUpdates += 1;
      return {};
    });
    mockFindFirst.mockImplementation(
      async (args: { where: { id: string; userId: string } }) => {
        const submission = mockState.completionSubmission;
        return submission?.id === args.where.id &&
          submission.userId === args.where.userId
          ? submission
          : null;
      }
    );
    mockSubmissionUpdateMany.mockImplementation(
      async (args: {
        where: {
          id: string;
          userId: string;
          status: "pending";
          leaseExpiresAt: { gt: Date };
          conversationId: string;
          userMessageId: string | null;
          assistantMessageId: null;
        };
        data: {
          assistantMessageId: string;
          status: "completed";
          updatedAt: Date;
        };
      }) => {
        const submission = mockState.completionSubmission;
        if (
          !submission ||
          submission.id !== args.where.id ||
          submission.userId !== args.where.userId ||
          submission.status !== "pending" ||
          submission.leaseExpiresAt <= args.where.leaseExpiresAt.gt ||
          submission.conversationId !== args.where.conversationId ||
          submission.userMessageId !== args.where.userMessageId ||
          submission.assistantMessageId !== args.where.assistantMessageId
        ) {
          return { count: 0 };
        }

        Object.assign(submission, args.data);
        const assistantMessage = mockState.messages.find(
          (message) =>
            (message as { id?: string }).id === args.data.assistantMessageId
        );
        submission.assistantMessage = assistantMessage
          ? { id: args.data.assistantMessageId }
          : null;
        return { count: 1 };
      }
    );
    mockConversationUpdateMany.mockImplementation(
      async (args: { where: { id: string; userId: string } }) => {
        const submission = mockState.completionSubmission;
        if (
          !submission ||
          submission.conversation.id !== args.where.id ||
          submission.conversation.userId !== args.where.userId
        ) {
          return { count: 0 };
        }
        mockState.conversationUpdates += 1;
        return { count: 1 };
      }
    );
    mockTransaction.mockImplementation(
      async (callback: (transaction: typeof mockTransactionClient) => Promise<unknown>) => {
        const priorMessages = [...mockState.messages];
        const priorSubmissions = [...mockState.submissions];
        const priorConversations = [...mockState.conversations];
        const priorUpdates = mockState.conversationUpdates;
        const priorCompletionSubmission = cloneSubmission(
          mockState.completionSubmission
        );

        try {
          return await callback(mockTransactionClient);
        } catch (error) {
          mockState.messages = priorMessages;
          mockState.submissions = priorSubmissions;
          mockState.conversations = priorConversations;
          mockState.conversationUpdates = priorUpdates;
          mockState.completionSubmission = priorCompletionSubmission;
          throw error;
        }
      }
    );
  });

  it("creates the user message and pending submission in one transaction", async () => {
    const result = await chatSubmissionRepository.createPendingWithUserMessage(input);

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockMessageCreate).toHaveBeenCalledWith({
      data: {
        conversationId: input.conversationId,
        role: "user",
        content: input.userMessageContent,
      },
    });

    expect(mockSubmissionCreate).toHaveBeenCalledWith({
      data: {
        userId: input.userId,
        idempotencyKey: input.idempotencyKey,
        conversationId: input.conversationId,
        userMessageId: "message-1",
        requestHash: input.requestHash,
        leaseExpiresAt: input.leaseExpiresAt,
      },
      include: {
        conversation: true,
        userMessage: true,
        assistantMessage: true,
      },
    });
    expect(mockConversationUpdate).toHaveBeenCalledWith({
      where: { id: input.conversationId },
      data: { updatedAt: expect.any(Date) },
    });
    expect(result.id).toBe("submission-1");
    expect(mockState.messages).toHaveLength(1);
    expect(mockState.submissions).toHaveLength(1);
    expect(mockState.conversationUpdates).toBe(1);
  });

  it("creates a new conversation in the same transaction when omitted", async () => {
    const newConversationInput = {
      userId: input.userId,
      idempotencyKey: input.idempotencyKey,
      userMessageContent: input.userMessageContent,
      requestHash: input.requestHash,
      leaseExpiresAt: input.leaseExpiresAt,
    };

    await chatSubmissionRepository.createPendingWithUserMessage(newConversationInput);

    expect(mockConversationCreate).toHaveBeenCalledWith({
      data: { userId: input.userId },
    });
    expect(mockMessageCreate).toHaveBeenCalledWith({
      data: {
        conversationId: "created-conversation",
        role: "user",
        content: input.userMessageContent,
      },
    });
    expect(mockSubmissionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          conversationId: "created-conversation",
        }),
      })
    );
    expect(mockState.conversations).toHaveLength(1);
  });

  it("rolls back a newly created conversation when the idempotency key conflicts", async () => {
    const newConversationInput = {
      userId: input.userId,
      idempotencyKey: input.idempotencyKey,
      userMessageContent: input.userMessageContent,
      requestHash: input.requestHash,
      leaseExpiresAt: input.leaseExpiresAt,
    };
    mockSubmissionCreate.mockRejectedValueOnce(
      knownRequestError(["userId", "idempotencyKey"])
    );

    await expect(
      chatSubmissionRepository.createPendingWithUserMessage(newConversationInput)
    ).rejects.toBeInstanceOf(DuplicateChatSubmissionError);

    expect(mockState.conversations).toHaveLength(0);
    expect(mockState.messages).toHaveLength(0);
    expect(mockState.submissions).toHaveLength(0);
  });

  it("finds a submission by its authenticated user and idempotency key with relations", async () => {
    const submission = { id: "submission-1" };
    mockFindUnique.mockResolvedValue(submission);

    await expect(
      chatSubmissionRepository.findByUserAndIdempotencyKey(
        input.userId,
        input.idempotencyKey
      )
    ).resolves.toBe(submission);

    expect(mockFindUnique).toHaveBeenCalledWith({
      where: {
        userId_idempotencyKey: {
          userId: input.userId,
          idempotencyKey: input.idempotencyKey,
        },
      },
      include: {
        conversation: true,
        userMessage: true,
        assistantMessage: true,
      },
    });
  });

  it("does not return a submission owned by a different user", async () => {
    mockFindUnique.mockResolvedValue(null);

    await expect(
      chatSubmissionRepository.findByUserAndIdempotencyKey(
        "different-user",
        input.idempotencyKey
      )
    ).resolves.toBeNull();

    expect(mockFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId_idempotencyKey: {
            userId: "different-user",
            idempotencyKey: input.idempotencyKey,
          },
        },
      })
    );
  });

  it("maps only the idempotency unique conflict to a duplicate-submission error", async () => {
    mockSubmissionCreate.mockRejectedValueOnce(
      knownRequestError(["userId", "idempotencyKey"])
    );

    await expect(
      chatSubmissionRepository.createPendingWithUserMessage(input)
    ).rejects.toBeInstanceOf(DuplicateChatSubmissionError);
    expect(mockState.messages).toHaveLength(0);
    expect(mockState.submissions).toHaveLength(0);

    const unrelatedConflict = knownRequestError(["username"]);
    mockSubmissionCreate.mockRejectedValueOnce(unrelatedConflict);
    await expect(
      chatSubmissionRepository.createPendingWithUserMessage(input)
    ).rejects.toBe(unrelatedConflict);
  });

  it("marks only an expired pending submission incomplete", async () => {
    const now = new Date("2026-12-13T13:30:00.000Z");
    mockUpdateMany.mockResolvedValue({ count: 1 });

    await expect(
      chatSubmissionRepository.markExpiredIncomplete(
        input.userId,
        input.idempotencyKey,
        now
      )
    ).resolves.toBe(true);

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: {
        userId: input.userId,
        idempotencyKey: input.idempotencyKey,
        status: "pending",
        leaseExpiresAt: { lte: now },
      },
      data: { status: "incomplete", updatedAt: now },
    });

    mockUpdateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      chatSubmissionRepository.markExpiredIncomplete(
        input.userId,
        input.idempotencyKey,
        now
      )
    ).resolves.toBe(false);
  });

  it("marks only a pending submission owned by the authenticated user incomplete", async () => {
    mockUpdateMany.mockResolvedValueOnce({ count: 1 });
    const now = new Date("2026-12-13T13:30:00.000Z");

    await expect(
      chatSubmissionRepository.markIncomplete(
        input.userId,
        "submission-1",
        now
      )
    ).resolves.toBe(true);

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "submission-1",
        userId: input.userId,
        status: "pending",
      },
      data: { status: "incomplete", updatedAt: now },
    });
  });

  it("rolls back when creating the user message fails", async () => {
    const failure = new Error("message insert failed");
    mockMessageCreate.mockRejectedValueOnce(failure);

    await expect(
      chatSubmissionRepository.createPendingWithUserMessage(input)
    ).rejects.toBe(failure);

    expect(mockSubmissionCreate).not.toHaveBeenCalled();
    expect(mockState.messages).toHaveLength(0);
    expect(mockState.submissions).toHaveLength(0);
    expect(mockState.conversationUpdates).toBe(0);
  });

  it("rolls back the user message when creating the submission fails", async () => {
    const failure = new Error("submission insert failed");
    mockSubmissionCreate.mockRejectedValueOnce(failure);

    await expect(
      chatSubmissionRepository.createPendingWithUserMessage(input)
    ).rejects.toBe(failure);

    expect(mockState.messages).toHaveLength(0);
    expect(mockState.submissions).toHaveLength(0);
    expect(mockState.conversationUpdates).toBe(0);
  });

  it("completes a pending submission atomically with assistant metadata", async () => {
    mockState.completionSubmission = makeCompletionSubmission();

    const result =
      await chatSubmissionRepository.completePendingSubmission(completionInput);

    expect(result.kind).toBe("completed");
    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockMessageCreate).toHaveBeenCalledWith({
      data: {
        conversationId: input.conversationId,
        role: "assistant",
        content: completionInput.assistantContent,
        metadata,
        createdAt: completionInput.completedAt,
      },
    });
    expect(mockSubmissionUpdateMany).toHaveBeenCalledWith({
      where: {
        id: completionInput.submissionId,
        userId: completionInput.userId,
        status: "pending",
        leaseExpiresAt: { gt: completionInput.completedAt },
        conversationId: input.conversationId,
        userMessageId: "user-message-1",
        assistantMessageId: null,
      },
      data: {
        assistantMessageId: "assistant-message-1",
        status: "completed",
        updatedAt: completionInput.completedAt,
      },
    });
    expect(mockConversationUpdateMany).toHaveBeenCalledWith({
      where: { id: input.conversationId, userId: completionInput.userId },
      data: { updatedAt: completionInput.completedAt },
    });
    expect(mockState.completionSubmission).toMatchObject({
      status: "completed",
      assistantMessageId: "assistant-message-1",
      assistantMessage: { id: "assistant-message-1" },
    });
    expect(mockState.messages).toHaveLength(1);
    expect(mockState.conversationUpdates).toBe(1);
  });

  it("returns typed outcomes without writes for missing, expired, incomplete, completed, and conflicting submissions", async () => {
    await expect(
      chatSubmissionRepository.completePendingSubmission(completionInput)
    ).resolves.toEqual({ kind: "missing" });

    mockState.completionSubmission = makeCompletionSubmission({
      leaseExpiresAt: new Date("2026-12-13T13:29:59.999Z"),
    });
    await expect(
      chatSubmissionRepository.completePendingSubmission(completionInput)
    ).resolves.toEqual({ kind: "expired" });

    mockState.completionSubmission = makeCompletionSubmission({
      status: "incomplete",
    });
    await expect(
      chatSubmissionRepository.completePendingSubmission(completionInput)
    ).resolves.toEqual({ kind: "incomplete" });

    mockState.completionSubmission = makeCompletionSubmission({
      status: "completed",
      assistantMessageId: "existing-assistant-message",
      assistantMessage: { id: "existing-assistant-message" },
    });
    await expect(
      chatSubmissionRepository.completePendingSubmission(completionInput)
    ).resolves.toEqual({ kind: "already-completed" });

    mockState.completionSubmission = makeCompletionSubmission({
      userMessage: {
        id: "user-message-1",
        conversationId: "another-conversation",
        role: "user",
      },
    });
    await expect(
      chatSubmissionRepository.completePendingSubmission(completionInput)
    ).resolves.toEqual({ kind: "conflict" });

    expect(mockMessageCreate).not.toHaveBeenCalled();
    expect(mockSubmissionUpdateMany).not.toHaveBeenCalled();
    expect(mockConversationUpdateMany).not.toHaveBeenCalled();
  });

  it("scopes completion to the authenticated user", async () => {
    mockState.completionSubmission = makeCompletionSubmission();

    const result = await chatSubmissionRepository.completePendingSubmission({
      ...completionInput,
      userId: "another-user",
    });

    expect(result).toEqual({ kind: "missing" });
    expect(mockFindFirst).toHaveBeenCalledWith({
      where: {
        id: completionInput.submissionId,
        userId: "another-user",
      },
      include: {
        conversation: true,
        userMessage: true,
        assistantMessage: true,
      },
    });
    expect(mockMessageCreate).not.toHaveBeenCalled();
  });

  it("rejects invalid completion timestamps before opening a transaction", async () => {
    await expect(
      chatSubmissionRepository.completePendingSubmission({
        ...completionInput,
        completedAt: new Date(Number.NaN),
      })
    ).rejects.toBeInstanceOf(InvalidChatSubmissionCompletionInputError);

    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("returns already-completed when another completion wins the conditional update", async () => {
    mockState.completionSubmission = makeCompletionSubmission();
    let initialReads = 0;
    let releaseReads: () => void = () => undefined;
    const bothReadsComplete = new Promise<void>((resolve) => {
      releaseReads = resolve;
    });

    mockFindFirst.mockImplementation(
      async (args: { where: { id: string; userId: string } }) => {
        const snapshot = cloneSubmission(mockState.completionSubmission);
        if (initialReads < 2) {
          initialReads += 1;
          if (initialReads === 2) releaseReads();
          await bothReadsComplete;
          return snapshot;
        }

        return snapshot?.id === args.where.id &&
          snapshot.userId === args.where.userId
          ? snapshot
          : null;
      }
    );
    mockTransaction.mockImplementation(
      async (
        callback: (transaction: typeof mockTransactionClient) => Promise<unknown>
      ) => callback(mockTransactionClient)
    );
    let assistantMessageCount = 0;
    mockMessageCreate.mockImplementation(async (args: {
      data: {
        conversationId: string;
        role: "user" | "assistant";
        content: string;
        metadata?: unknown;
        createdAt?: Date;
      };
    }) => ({
      id: `concurrent-assistant-${++assistantMessageCount}`,
      ...args.data,
    }));

    const outcomes = await Promise.all([
      chatSubmissionRepository.completePendingSubmission(completionInput),
      chatSubmissionRepository.completePendingSubmission(completionInput),
    ]);

    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual([
      "already-completed",
      "completed",
    ]);
    expect(mockSubmissionUpdateMany).toHaveBeenCalledTimes(2);
    expect(mockConversationUpdateMany).toHaveBeenCalledTimes(1);
    expect(mockState.completionSubmission?.status).toBe("completed");
  });

  it("rolls back assistant creation when persisting its metadata fails", async () => {
    mockState.completionSubmission = makeCompletionSubmission();
    const failure = new Error("metadata persistence failed");
    mockMessageCreate.mockRejectedValueOnce(failure);

    await expect(
      chatSubmissionRepository.completePendingSubmission(completionInput)
    ).rejects.toBe(failure);

    expect(mockState.messages).toHaveLength(0);
    expect(mockState.completionSubmission?.status).toBe("pending");
    expect(mockState.completionSubmission?.assistantMessageId).toBeNull();
    expect(mockState.conversationUpdates).toBe(0);
  });

  it("rolls back the assistant message when the conditional submission update fails", async () => {
    mockState.completionSubmission = makeCompletionSubmission();
    const failure = new Error("submission update failed");
    mockSubmissionUpdateMany.mockRejectedValueOnce(failure);

    await expect(
      chatSubmissionRepository.completePendingSubmission(completionInput)
    ).rejects.toBe(failure);

    expect(mockState.messages).toHaveLength(0);
    expect(mockState.completionSubmission?.status).toBe("pending");
    expect(mockState.completionSubmission?.assistantMessageId).toBeNull();
    expect(mockState.conversationUpdates).toBe(0);
  });

  it("rolls back completion when the conversation timestamp update fails", async () => {
    mockState.completionSubmission = makeCompletionSubmission();
    const failure = new Error("conversation update failed");
    mockConversationUpdateMany.mockRejectedValueOnce(failure);

    await expect(
      chatSubmissionRepository.completePendingSubmission(completionInput)
    ).rejects.toBe(failure);

    expect(mockState.messages).toHaveLength(0);
    expect(mockState.completionSubmission?.status).toBe("pending");
    expect(mockState.completionSubmission?.assistantMessageId).toBeNull();
    expect(mockState.conversationUpdates).toBe(0);
  });
});
