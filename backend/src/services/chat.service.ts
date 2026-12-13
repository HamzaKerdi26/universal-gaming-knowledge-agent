import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { agentService } from "../agent/agent.service";
import {
  chatSubmissionRepository,
  ChatSubmissionWithRelations,
  DuplicateChatSubmissionError,
} from "../repositories/chatSubmission.repository";
import { conversationRepository } from "../repositories/conversation.repository";
import { messageRepository } from "../repositories/message.repository";
import { ChatTurn } from "./ai/llmProvider";
import { AppError, NotFoundError, ValidationError } from "../utils/AppError";
import {
  chatRequestSchema,
  ChatRequestInput,
  ChatResponseData,
} from "../types/chat";
import {
  AssistantMessageMetadataV1,
  normalizeAssistantMessageMetadata,
} from "../validation/assistantMessageMetadata";
import { withAbortableTimeout } from "../utils/withTimeout";
import { logger } from "../utils/logger";

const CHAT_EXECUTION_BUDGET_MS = 60_000;
const CHAT_SUBMISSION_LEASE_MS = 90_000;
const idempotencyKeySchema = z.string().uuid();

export interface ChatStreamingCallbacks {
  onAccepted: (conversationId: string) => void | Promise<void>;
  onChunk: (chunk: string) => void | Promise<void>;
}

export interface ChatRequestOptions {
  idempotencyKey?: string;
  signal?: AbortSignal;
  streaming?: ChatStreamingCallbacks;
}

export type ChatServiceOutcome =
  | { kind: "completed"; data: ChatResponseData; replayed: boolean }
  | { kind: "in_progress"; submissionId: string; conversationId: string }
  | { kind: "incomplete"; submissionId: string; conversationId: string };

export class ChatServiceError extends AppError {
  constructor(
    message: string,
    statusCode: number,
    readonly code: string
  ) {
    super(message, statusCode);
  }
}

export const chatService = {
  async sendMessage(
    input: ChatRequestInput,
    userId: string,
    options: ChatRequestOptions = {}
  ): Promise<ChatServiceOutcome> {
    const request = parseRequest(input);
    const idempotencyKey = normalizeIdempotencyKey(options.idempotencyKey);
    const requestHash = hashRequest(request);
    const now = new Date();

    throwIfAborted(options.signal);
    const existing = await chatSubmissionRepository.findByUserAndIdempotencyKey(
      userId,
      idempotencyKey
    );
    if (existing) {
      return handleExistingSubmission(
        existing,
        requestHash,
        userId,
        idempotencyKey,
        now,
        options
      );
    }

    const conversation = request.conversationId
      ? await resolveConversation(request.conversationId, userId)
      : null;
    const priorMessages = conversation
      ? await messageRepository.findRecentByConversationId(conversation.id)
      : [];
    throwIfAborted(options.signal);

    const history: ChatTurn[] = priorMessages
      .filter((message) => message.role === "user" || message.role === "assistant")
      .map((message) => ({
        role: message.role as "user" | "assistant",
        content: message.content,
      }));

    let submission: ChatSubmissionWithRelations;
    try {
      submission = await chatSubmissionRepository.createPendingWithUserMessage({
        userId,
        idempotencyKey,
        ...(conversation ? { conversationId: conversation.id } : {}),
        userMessageContent: request.message,
        requestHash,
        leaseExpiresAt: new Date(now.getTime() + CHAT_SUBMISSION_LEASE_MS),
      });
    } catch (error) {
      if (!(error instanceof DuplicateChatSubmissionError)) throw error;

      const racedSubmission =
        await chatSubmissionRepository.findByUserAndIdempotencyKey(
          userId,
          idempotencyKey
        );
      if (!racedSubmission) {
        throw persistenceError("The chat submission could not be resolved.");
      }
      return handleExistingSubmission(
        racedSubmission,
        requestHash,
        userId,
        idempotencyKey,
        new Date(),
        options
      );
    }

    const conversationId = submission.conversationId;
    try {
      if (options.streaming) {
        await options.streaming.onAccepted(conversationId);
      }

      const agentInput = { message: request.message, history };
      const agentResult = await withAbortableTimeout(
        (signal) =>
          options.streaming
            ? agentService.runStreaming(
                agentInput,
                options.streaming.onChunk,
                signal
              )
            : agentService.run(agentInput, signal),
        CHAT_EXECUTION_BUDGET_MS,
        options.signal
      );

      const metadata = buildAssistantMetadata(agentResult);
      const completion =
        await chatSubmissionRepository.completePendingSubmission({
          userId,
          submissionId: submission.id,
          assistantContent: agentResult.message,
          metadata,
          completedAt: new Date(),
        });

      if (completion.kind === "completed") {
        return {
          kind: "completed",
          data: responseFromStoredSubmission(completion.submission),
          replayed: false,
        };
      }

      if (completion.kind === "already-completed") {
        return replayAfterCompletionRace(userId, idempotencyKey, requestHash, options);
      }

      if (completion.kind === "expired") {
        return markExpiredAndReturn(userId, idempotencyKey, submission, options);
      }

      if (completion.kind === "incomplete") {
        return { kind: "incomplete", submissionId: submission.id, conversationId };
      }

      throw persistenceError("The assistant response could not be persisted.");
    } catch (error) {
      return markFailedSubmission(
        userId,
        idempotencyKey,
        submission,
        error,
        options
      );
    }
  },
};

function parseRequest(input: ChatRequestInput): ChatRequestInput {
  const parsed = chatRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError("The chat request is invalid.", parsed.error.flatten());
  }
  return parsed.data;
}

function normalizeIdempotencyKey(value: string | undefined): string {
  if (value === undefined) return randomUUID();
  const parsed = idempotencyKeySchema.safeParse(value.trim());
  if (!parsed.success) {
    throw new ValidationError("Idempotency-Key must be a UUID.");
  }
  return parsed.data.toLowerCase();
}

function hashRequest(request: ChatRequestInput): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        message: request.message,
        conversationId: request.conversationId ?? null,
      })
    )
    .digest("hex");
}

async function handleExistingSubmission(
  submission: ChatSubmissionWithRelations,
  requestHash: string,
  userId: string,
  idempotencyKey: string,
  now: Date,
  options: ChatRequestOptions
): Promise<ChatServiceOutcome> {
  if (submission.requestHash !== requestHash) {
    throw new ChatServiceError(
      "Idempotency-Key was already used for a different chat request.",
      409,
      "CHAT_IDEMPOTENCY_CONFLICT"
    );
  }

  if (submission.status === "completed") {
    if (options.streaming) {
      await options.streaming.onAccepted(submission.conversationId);
    }
    return {
      kind: "completed",
      data: responseFromStoredSubmission(submission),
      replayed: true,
    };
  }

  if (submission.status === "incomplete") {
    return {
      kind: "incomplete",
      submissionId: submission.id,
      conversationId: submission.conversationId,
    };
  }

  if (submission.leaseExpiresAt.getTime() > now.getTime()) {
    return {
      kind: "in_progress",
      submissionId: submission.id,
      conversationId: submission.conversationId,
    };
  }

  const transitioned = await chatSubmissionRepository.markExpiredIncomplete(
    userId,
    idempotencyKey,
    now
  );
  const refreshed = await chatSubmissionRepository.findByUserAndIdempotencyKey(
    userId,
    idempotencyKey
  );
  if (!refreshed) {
    throw persistenceError("The expired chat submission could not be resolved.");
  }
  if (refreshed.status === "completed") {
    if (options.streaming) {
      await options.streaming.onAccepted(refreshed.conversationId);
    }
    return {
      kind: "completed",
      data: responseFromStoredSubmission(refreshed),
      replayed: true,
    };
  }
  if (refreshed.status === "incomplete") {
    return {
      kind: "incomplete",
      submissionId: refreshed.id,
      conversationId: refreshed.conversationId,
    };
  }
  if (!transitioned) {
    throw persistenceError("The expired chat submission could not be finalized.");
  }
  return {
    kind: "incomplete",
    submissionId: refreshed.id,
    conversationId: refreshed.conversationId,
  };
}

async function replayAfterCompletionRace(
  userId: string,
  idempotencyKey: string,
  requestHash: string,
  options: ChatRequestOptions
): Promise<ChatServiceOutcome> {
  const submission = await chatSubmissionRepository.findByUserAndIdempotencyKey(
    userId,
    idempotencyKey
  );
  if (
    !submission ||
    submission.requestHash !== requestHash ||
    submission.status !== "completed"
  ) {
    throw persistenceError("The completed chat submission could not be resolved.");
  }
  if (options.streaming) {
    await options.streaming.onAccepted(submission.conversationId);
  }
  return {
    kind: "completed",
    data: responseFromStoredSubmission(submission),
    replayed: true,
  };
}

async function markExpiredAndReturn(
  userId: string,
  idempotencyKey: string,
  submission: ChatSubmissionWithRelations,
  options: ChatRequestOptions
): Promise<ChatServiceOutcome> {
  return handleExistingSubmission(
    submission,
    submission.requestHash,
    userId,
    idempotencyKey,
    new Date(),
    options
  );
}

async function markFailedSubmission(
  userId: string,
  idempotencyKey: string,
  submission: ChatSubmissionWithRelations,
  cause: unknown,
  options: ChatRequestOptions
): Promise<ChatServiceOutcome> {
  try {
    await chatSubmissionRepository.markIncomplete(userId, submission.id, new Date());
    const current = await chatSubmissionRepository.findByUserAndIdempotencyKey(
      userId,
      idempotencyKey
    );
    if (current?.status === "completed") {
      if (options.streaming && !options.signal?.aborted) {
        await options.streaming.onAccepted(current.conversationId);
      }
      return {
        kind: "completed",
        data: responseFromStoredSubmission(current),
        replayed: true,
      };
    }
    if (current?.status === "incomplete") {
      throw incompleteError(cause);
    }
  } catch (error) {
    if (error instanceof ChatServiceError) throw error;
    logger.error("Could not mark chat submission incomplete", {
      submissionId: submission.id,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
  }

  throw persistenceError("The chat response could not be safely finalized.");
}

function incompleteError(cause: unknown): ChatServiceError {
  const statusCode = cause instanceof AppError ? cause.statusCode : 502;
  const message =
    cause instanceof AppError
      ? cause.message
      : "The chat request could not be completed. Retry using the same idempotency key.";
  return new ChatServiceError(message, statusCode, "CHAT_SUBMISSION_INCOMPLETE");
}

function persistenceError(message: string): ChatServiceError {
  return new ChatServiceError(message, 500, "CHAT_SUBMISSION_PERSISTENCE_FAILED");
}

function responseFromStoredSubmission(
  submission: ChatSubmissionWithRelations
): ChatResponseData {
  const assistantMessage = submission.assistantMessage;
  if (
    submission.status !== "completed" ||
    submission.userId !== submission.conversation.userId ||
    submission.conversation.id !== submission.conversationId ||
    !submission.userMessage ||
    submission.userMessageId !== submission.userMessage.id ||
    submission.userMessage.conversationId !== submission.conversationId ||
    submission.userMessage.role !== "user" ||
    !assistantMessage ||
    submission.assistantMessageId !== assistantMessage.id ||
    assistantMessage.role !== "assistant" ||
    assistantMessage.conversationId !== submission.conversationId
  ) {
    throw new ChatServiceError(
      "The stored assistant response is incomplete.",
      500,
      "CHAT_SUBMISSION_DATA_INVALID"
    );
  }

  let metadata: AssistantMessageMetadataV1;
  try {
    metadata = normalizeAssistantMessageMetadata(assistantMessage.metadata);
  } catch {
    throw new ChatServiceError(
      "The stored assistant provenance is invalid.",
      500,
      "CHAT_SUBMISSION_DATA_INVALID"
    );
  }

  return responseFromMetadata(
    assistantMessage.content,
    submission.conversationId,
    metadata
  );
}

function responseFromMetadata(
  message: string,
  conversationId: string,
  metadata: AssistantMessageMetadataV1
): ChatResponseData {
  return {
    message,
    model: metadata.model,
    provider: metadata.provider,
    conversationId,
    knowledge: {
      status: metadata.knowledge.status,
      sources: metadata.knowledge.sources.map((source) => ({
        title: source.title,
        gameSlug: source.gameSlug,
        ...(source.category === undefined ? {} : { category: source.category }),
        content: source.excerpt,
        score: source.score,
        chunkIndex: source.chunkIndex,
      })),
    },
    toolsUsed: metadata.toolsUsed.map((tool) => ({
      name: tool.name,
      succeeded: tool.succeeded,
    })),
  };
}

function buildAssistantMetadata(
  result: Awaited<ReturnType<typeof agentService.run>>
): AssistantMessageMetadataV1 {
  const { decision, capabilityResults } = result.context;
  const ragResult = capabilityResults.find(
    (capability) => capability.capability === "rag-search"
  );
  const sources = ragResult?.succeeded ? ragResult.sources ?? [] : [];
  const knowledgeStatus = !decision.capabilities.includes("rag-search")
    ? "skipped"
    : ragResult?.succeeded !== true
      ? "unavailable"
      : sources.length > 0
        ? "retrieved"
        : "no-match";

  return normalizeAssistantMessageMetadata({
    version: 1,
    provider: result.provider,
    model: result.model,
    knowledge: {
      status: knowledgeStatus,
      sources: sources.map((source) => ({
        documentId: source.documentId,
        chunkId: source.chunkId,
        title: source.title,
        gameSlug: source.gameSlug,
        ...(source.category === undefined ? {} : { category: source.category }),
        score: source.score,
        chunkIndex: source.chunkIndex,
        excerpt: source.content,
      })),
    },
    toolsUsed: capabilityResults.flatMap((capability) =>
      capability.tool ? [capability.tool] : []
    ),
  });
}

async function resolveConversation(conversationId: string, userId: string) {
  const existing = await conversationRepository.findByIdForUser(conversationId, userId);
  if (!existing) {
    throw new NotFoundError("Conversation not found");
  }
  return existing;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason ?? new Error("Request aborted");
  }
}
