import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma";
import { normalizeAssistantMessageMetadata } from "../validation/assistantMessageMetadata";
import type { AssistantMessageMetadataV1 } from "../validation/assistantMessageMetadata";

const CHAT_DB_MAX_WAIT_MS = 2_000;
const CHAT_DB_TRANSACTION_TIMEOUT_MS = 10_000;

const submissionRelations = {
  conversation: true,
  userMessage: true,
  assistantMessage: true,
} satisfies Prisma.ChatSubmissionInclude;

export type ChatSubmissionWithRelations = Prisma.ChatSubmissionGetPayload<{
  include: typeof submissionRelations;
}>;

export interface CreatePendingChatSubmissionInput {
  userId: string;
  idempotencyKey: string;
  conversationId?: string;
  userMessageContent: string;
  requestHash: string;
  leaseExpiresAt: Date;
}

export interface CompletePendingChatSubmissionInput {
  userId: string;
  submissionId: string;
  assistantContent: string;
  metadata: unknown;
  completedAt: Date;
}

export type CompleteChatSubmissionOutcome =
  | { kind: "completed"; submission: ChatSubmissionWithRelations }
  | { kind: "missing" }
  | { kind: "expired" }
  | { kind: "incomplete" }
  | { kind: "already-completed" }
  | { kind: "conflict" };

export class DuplicateChatSubmissionError extends Error {
  constructor() {
    super("A chat submission already exists for this user and idempotency key.");
    this.name = "DuplicateChatSubmissionError";
  }
}

export class InvalidChatSubmissionCompletionInputError extends Error {
  constructor() {
    super("Assistant completion input is invalid.");
    this.name = "InvalidChatSubmissionCompletionInputError";
  }
}

class CompletionClaimLostError extends Error {}

export const chatSubmissionRepository = {
  findByUserAndIdempotencyKey(
    userId: string,
    idempotencyKey: string
  ): Promise<ChatSubmissionWithRelations | null> {
    return prisma.$transaction(
      (transaction) =>
        transaction.chatSubmission.findUnique({
          where: {
            userId_idempotencyKey: { userId, idempotencyKey },
          },
          include: submissionRelations,
        }),
      { maxWait: CHAT_DB_MAX_WAIT_MS, timeout: CHAT_DB_TRANSACTION_TIMEOUT_MS }
    );
  },

  async createPendingWithUserMessage(
    input: CreatePendingChatSubmissionInput
  ): Promise<ChatSubmissionWithRelations> {
    try {
      return await prisma.$transaction(async (transaction) => {
        const conversationId =
          input.conversationId ??
          (
            await transaction.conversation.create({
              data: { userId: input.userId },
            })
          ).id;
        const userMessage = await transaction.message.create({
          data: {
            conversationId,
            role: "user",
            content: input.userMessageContent,
          },
        });

        const submission = await transaction.chatSubmission.create({
          data: {
            userId: input.userId,
            idempotencyKey: input.idempotencyKey,
            conversationId,
            userMessageId: userMessage.id,
            requestHash: input.requestHash,
            leaseExpiresAt: input.leaseExpiresAt,
          },
          include: submissionRelations,
        });

        await transaction.conversation.update({
          where: { id: conversationId },
          data: { updatedAt: new Date() },
        });

        return submission;
      }, { maxWait: CHAT_DB_MAX_WAIT_MS, timeout: CHAT_DB_TRANSACTION_TIMEOUT_MS });
    } catch (error) {
      if (isIdempotencyKeyConflict(error)) {
        throw new DuplicateChatSubmissionError();
      }
      throw error;
    }
  },

  async markExpiredIncomplete(
    userId: string,
    idempotencyKey: string,
    now: Date
  ): Promise<boolean> {
    const result = await prisma.$transaction(
      (transaction) =>
        transaction.chatSubmission.updateMany({
          where: {
            userId,
            idempotencyKey,
            status: "pending",
            leaseExpiresAt: { lte: now },
          },
          data: {
            status: "incomplete",
            updatedAt: now,
          },
        }),
      { maxWait: CHAT_DB_MAX_WAIT_MS, timeout: CHAT_DB_TRANSACTION_TIMEOUT_MS }
    );

    return result.count === 1;
  },

  async markIncomplete(
    userId: string,
    submissionId: string,
    now: Date
  ): Promise<boolean> {
    const result = await prisma.$transaction(
      (transaction) =>
        transaction.chatSubmission.updateMany({
          where: {
            id: submissionId,
            userId,
            status: "pending",
          },
          data: {
            status: "incomplete",
            updatedAt: now,
          },
        }),
      { maxWait: CHAT_DB_MAX_WAIT_MS, timeout: CHAT_DB_TRANSACTION_TIMEOUT_MS }
    );

    return result.count === 1;
  },

  async completePendingSubmission(
    input: CompletePendingChatSubmissionInput
  ): Promise<CompleteChatSubmissionOutcome> {
    const metadata: AssistantMessageMetadataV1 =
      normalizeAssistantMessageMetadata(input.metadata);
    if (
      typeof input.assistantContent !== "string" ||
      !(input.completedAt instanceof Date) ||
      !Number.isFinite(input.completedAt.getTime())
    ) {
      throw new InvalidChatSubmissionCompletionInputError();
    }

    try {
      return await prisma.$transaction(async (transaction) => {
        const submission = await transaction.chatSubmission.findFirst({
          where: { id: input.submissionId, userId: input.userId },
          include: submissionRelations,
        });

        if (!submission) return { kind: "missing" };

        const terminalOutcome = getTerminalOutcome(
          submission,
          input.completedAt
        );
        if (terminalOutcome) return terminalOutcome;

        if (!hasValidCompletionRelations(submission, input.userId)) {
          return { kind: "conflict" };
        }

        const assistantMessage = await transaction.message.create({
          data: {
            conversationId: submission.conversationId,
            role: "assistant",
            content: input.assistantContent,
            metadata,
            createdAt: input.completedAt,
          },
        });

        const submissionUpdate = await transaction.chatSubmission.updateMany({
            where: {
              id: input.submissionId,
              userId: input.userId,
              status: "pending",
              leaseExpiresAt: { gt: input.completedAt },
              conversationId: submission.conversationId,
              userMessageId: submission.userMessageId,
              assistantMessageId: null,
            },
            data: {
              assistantMessageId: assistantMessage.id,
              status: "completed",
              updatedAt: input.completedAt,
            },
          });
        if (submissionUpdate.count !== 1) {
          throw new CompletionClaimLostError();
        }

        const conversationUpdate =
          await transaction.conversation.updateMany({
            where: {
              id: submission.conversationId,
              userId: input.userId,
            },
            data: { updatedAt: input.completedAt },
          });
        if (conversationUpdate.count !== 1) {
          throw new CompletionClaimLostError();
        }

        const completedSubmission =
          await transaction.chatSubmission.findFirst({
            where: { id: input.submissionId, userId: input.userId },
            include: submissionRelations,
          });
        if (!completedSubmission) {
          throw new Error("Completed chat submission disappeared in transaction.");
        }

        return { kind: "completed", submission: completedSubmission };
      }, { maxWait: CHAT_DB_MAX_WAIT_MS, timeout: CHAT_DB_TRANSACTION_TIMEOUT_MS });
    } catch (error) {
      if (!(error instanceof CompletionClaimLostError)) {
        throw error;
      }

      return resolveCompletionRace(
        input.userId,
        input.submissionId,
        input.completedAt
      );
    }
  },
};

function getTerminalOutcome(
  submission: ChatSubmissionWithRelations,
  completedAt: Date
): CompleteChatSubmissionOutcome | null {
  if (submission.status === "completed") {
    return { kind: "already-completed" };
  }
  if (submission.status === "incomplete") {
    return { kind: "incomplete" };
  }
  if (submission.leaseExpiresAt.getTime() <= completedAt.getTime()) {
    return { kind: "expired" };
  }
  return null;
}

function hasValidCompletionRelations(
  submission: ChatSubmissionWithRelations,
  userId: string
): boolean {
  return (
    submission.userId === userId &&
    submission.conversation.id === submission.conversationId &&
    submission.conversation.userId === userId &&
    submission.userMessage !== null &&
    submission.userMessageId === submission.userMessage.id &&
    submission.userMessage.conversationId === submission.conversationId &&
    submission.userMessage.role === "user" &&
    submission.assistantMessageId === null &&
    submission.assistantMessage === null
  );
}

async function resolveCompletionRace(
  userId: string,
  submissionId: string,
  completedAt: Date
): Promise<CompleteChatSubmissionOutcome> {
  const submission = await prisma.$transaction(
    (transaction) =>
      transaction.chatSubmission.findFirst({
        where: { id: submissionId, userId },
        include: submissionRelations,
      }),
    { maxWait: CHAT_DB_MAX_WAIT_MS, timeout: CHAT_DB_TRANSACTION_TIMEOUT_MS }
  );
  if (!submission) return { kind: "missing" };

  const terminalOutcome = getTerminalOutcome(submission, completedAt);
  return terminalOutcome ?? { kind: "conflict" };
}

function isIdempotencyKeyConflict(error: unknown): error is Prisma.PrismaClientKnownRequestError {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== "P2002"
  ) {
    return false;
  }

  const target = error.meta?.target;
  if (Array.isArray(target)) {
    return (
      target.length === 2 &&
      target.includes("userId") &&
      target.includes("idempotencyKey")
    );
  }

  return target === "chat_submissions_userId_idempotencyKey_key";
}
