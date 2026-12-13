import { apiClient } from "./api";
import {
  clearAuthToken,
  getAuthToken,
  notifyAuthSessionExpired,
} from "./authTokenStorage";
import type {
  ChatRequestInput,
  ChatResponseData,
  ChatSubmissionResult,
} from "../types";
import { createChatRequestTimer } from "../utils/chatTiming";
import { restoreAssistantMetadata } from "../utils/chatMetadata";

export interface ChatStreamHandlers {
  onAccepted: (conversationId: string) => void;
  onChunk: (text: string) => void;
}

export type ChatRequestFailureKind = "rejected" | "uncertain" | "incomplete";

export class ChatRequestError extends Error {
  readonly kind: ChatRequestFailureKind;
  readonly code?: string;

  constructor(
    message: string,
    kind: ChatRequestFailureKind,
    code?: string
  ) {
    super(message);
    this.name = "ChatRequestError";
    this.kind = kind;
    this.code = code;
  }
}

type ChatStreamCompletion = Omit<ChatResponseData, "message"> & {
  replayed?: boolean;
};

export const chatService = {
  async sendMessage(
    input: ChatRequestInput,
    idempotencyKey = createChatIdempotencyKey()
  ): Promise<ChatSubmissionResult> {
    const timing = createChatRequestTimer("json");
    let success = false;
    try {
      const res = await apiClient.post<unknown>("/chat", input, {
        headers: { "Idempotency-Key": idempotencyKey },
      });
      const result = parseJsonOutcome(res.data, res.status);
      if (!result) {
        throw new ChatRequestError(
          "The chat server returned an invalid response.",
          "uncertain"
        );
      }
      success = true;
      return result;
    } catch (error) {
      const httpError = getHttpError(error);
      if (httpError) {
        const result = parseJsonOutcome(httpError.data, httpError.status);
        if (result) {
          success = true;
          return result;
        }
        throw classifyHttpFailure(httpError.status, httpError.data, error);
      }
      throw asUncertainFailure(error);
    } finally {
      timing.finish(success);
    }
  },

  async sendMessageStream(
    input: ChatRequestInput,
    handlers: ChatStreamHandlers,
    signal?: AbortSignal,
    idempotencyKey = createChatIdempotencyKey()
  ): Promise<ChatSubmissionResult> {
    const timing = createChatRequestTimer("sse");
    let success = false;

    try {
      const token = getAuthToken();
      const response = await fetch(apiClient.getUri({ url: "/chat/stream" }), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          "Idempotency-Key": idempotencyKey,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(input),
        signal,
      });

      if (response.status === 401 && token) {
        clearAuthToken();
        notifyAuthSessionExpired();
      }
      if (response.status === 202 || response.status === 409) {
        const result = parseJsonOutcome(await response.json(), response.status);
        if (result) {
          success = true;
          return result;
        }
        throw classifyHttpFailure(response.status, undefined);
      }
      if (!response.ok) {
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          body = undefined;
        }
        throw classifyHttpFailure(response.status, body);
      }

      if (!response.headers.get("content-type")?.toLowerCase().includes("text/event-stream")) {
        throw new ChatRequestError(
          "The server returned an invalid chat stream.",
          "uncertain"
        );
      }
      if (!response.body) {
        throw new ChatRequestError(
          "The server did not provide a chat response stream.",
          "uncertain"
        );
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let responseText = "";
      let accepted = false;
      let completion: ChatStreamCompletion | undefined;

      const handleBlock = (block: string) => {
        const event = parseEventBlock(block);
        if (!event) return;
        timing.markResponseEvent();
        const payload = parseEventData(event.data);

        if (event.name === "accepted") {
          if (
            !payload ||
            typeof payload !== "object" ||
            typeof (payload as { conversationId?: unknown }).conversationId !== "string"
          ) {
            throw new ChatRequestError(
              "The chat stream returned an invalid acceptance event.",
              "uncertain"
            );
          }
          accepted = true;
          handlers.onAccepted((payload as { conversationId: string }).conversationId);
        } else if (event.name === "delta") {
          if (
            !payload ||
            typeof payload !== "object" ||
            typeof (payload as { text?: unknown }).text !== "string"
          ) {
            throw new ChatRequestError(
              "The chat stream returned an invalid text event.",
              "uncertain"
            );
          }
          timing.markTextDelta();
          const text = (payload as { text: string }).text;
          responseText += text;
          handlers.onChunk(text);
        } else if (event.name === "done") {
          const parsedCompletion = parseStreamCompletion(payload);
          if (!parsedCompletion) {
            throw new ChatRequestError(
              "The chat stream returned an invalid completion event.",
              "uncertain"
            );
          }
          timing.markCompleted();
          completion = parsedCompletion;
        } else if (event.name === "error") {
          const errorPayload =
            payload && typeof payload === "object"
              ? (payload as { message?: unknown; code?: unknown })
              : {};
          const message =
            typeof errorPayload.message === "string"
              ? errorPayload.message
              : "The chat response could not be completed.";
          const code = typeof errorPayload.code === "string" ? errorPayload.code : undefined;
          throw new ChatRequestError(
            message,
            code === "CHAT_SUBMISSION_INCOMPLETE"
              ? "incomplete"
              : code === "CHAT_IDEMPOTENCY_CONFLICT"
                ? "rejected"
                : "uncertain",
            code
          );
        }
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          let boundary = buffer.match(/\r\n\r\n|\n\n|\r\r/);
          while (boundary?.index !== undefined) {
            handleBlock(buffer.slice(0, boundary.index));
            buffer = buffer.slice(boundary.index + boundary[0].length);
            boundary = buffer.match(/\r\n\r\n|\n\n|\r\r/);
          }
        }

        buffer += decoder.decode();
        if (buffer.trim()) handleBlock(buffer);
      } catch (error) {
        try {
          await reader.cancel();
        } catch {
          // Preserve the original stream error if cancellation also fails.
        }
        throw error;
      } finally {
        reader.releaseLock();
      }

      if (!accepted || !completion) {
        throw new ChatRequestError(
          "The chat response stream ended before completion.",
          "uncertain"
        );
      }

      success = true;
      const { replayed, ...responseData } = completion;
      return {
        status: "completed",
        replayed: replayed === true,
        response: { ...responseData, message: responseText },
      };
    } catch (error) {
      if (error instanceof ChatRequestError) throw error;
      if (signal?.aborted) throw error;
      throw asUncertainFailure(error);
    } finally {
      timing.finish(success);
    }
  },
};

function parseJsonOutcome(body: unknown, status: number): ChatSubmissionResult | undefined {
  if (!isRecord(body)) return undefined;
  const data = isRecord(body.data) ? body.data : undefined;
  if (data?.status === "in_progress") {
    if (
      typeof data.submissionId === "string" &&
      typeof data.conversationId === "string"
    ) {
      return {
        status: "in_progress",
        submissionId: data.submissionId,
        conversationId: data.conversationId,
      };
    }
    return undefined;
  }
  if (data?.status === "incomplete") {
    return {
      status: "incomplete",
      ...(typeof data.submissionId === "string"
        ? { submissionId: data.submissionId }
        : {}),
      ...(typeof data.conversationId === "string"
        ? { conversationId: data.conversationId }
        : {}),
    };
  }
  if (
    body.success === true &&
    data &&
    typeof data.message === "string" &&
    typeof data.model === "string" &&
    typeof data.provider === "string" &&
    typeof data.conversationId === "string"
  ) {
    const metadata = restoreAssistantMetadata({
      version: 1,
      provider: data.provider,
      model: data.model,
      knowledge: data.knowledge,
      toolsUsed: data.toolsUsed,
    });
    if (!metadata.knowledge) return undefined;
    return {
      status: "completed",
      response: {
        message: data.message,
        model: data.model,
        provider: data.provider,
        conversationId: data.conversationId,
        knowledge: metadata.knowledge,
        toolsUsed: metadata.toolsUsed ?? [],
      },
      replayed: false,
    };
  }

  if (
    status === 409 &&
    isRecord(body.error) &&
    body.error.code === "CHAT_SUBMISSION_INCOMPLETE"
  ) {
    return { status: "incomplete" };
  }
  return undefined;
}

function classifyHttpFailure(
  status: number,
  body: unknown,
  originalError?: unknown
): ChatRequestError {
  const errorBody = isRecord(body) && isRecord(body.error) ? body.error : undefined;
  const message =
    typeof errorBody?.message === "string"
      ? errorBody.message
      : originalError instanceof Error
        ? originalError.message
        : `Request failed with status ${status}`;
  const code = typeof errorBody?.code === "string" ? errorBody.code : undefined;
  const kind: ChatRequestFailureKind =
    code === "CHAT_SUBMISSION_INCOMPLETE"
      ? "incomplete"
      : status >= 500 || status === 408 || status === 429
        ? "uncertain"
        : "rejected";
  return new ChatRequestError(message, kind, code);
}

function asUncertainFailure(error: unknown): ChatRequestError {
  return new ChatRequestError(
    error instanceof Error ? error.message : "The chat delivery outcome is uncertain.",
    "uncertain"
  );
}

function getHttpError(
  error: unknown
): { status: number; data: unknown } | undefined {
  if (
    !isRecord(error) ||
    !isRecord(error.response) ||
    typeof error.response.status !== "number"
  ) {
    return undefined;
  }
  return { status: error.response.status, data: error.response.data };
}

export function createChatIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID !== "function") {
    throw new Error("Secure UUID generation is not available in this browser.");
  }
  return globalThis.crypto.randomUUID();
}

function parseStreamCompletion(value: unknown): ChatStreamCompletion | undefined {
  if (
    !isRecord(value) ||
    typeof value.model !== "string" ||
    typeof value.provider !== "string" ||
    typeof value.conversationId !== "string"
  ) {
    return undefined;
  }
  const metadata = restoreAssistantMetadata({
    version: 1,
    provider: value.provider,
    model: value.model,
    knowledge: value.knowledge,
    toolsUsed: value.toolsUsed,
  });
  if (!metadata.knowledge) return undefined;
  return {
    model: value.model,
    provider: value.provider,
    conversationId: value.conversationId,
    knowledge: metadata.knowledge,
    toolsUsed: metadata.toolsUsed ?? [],
    ...(typeof value.replayed === "boolean" ? { replayed: value.replayed } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEventBlock(block: string): { name: string; data: string } | undefined {
  let name = "message";
  const data: string[] = [];

  for (const line of block.split(/\r\n|\n|\r/)) {
    if (!line || line.startsWith(":")) continue;
    const separator = line.indexOf(":");
    const field = separator === -1 ? line : line.slice(0, separator);
    const value = separator === -1 ? "" : line.slice(separator + 1).replace(/^ /, "");
    if (field === "event") name = value;
    if (field === "data") data.push(value);
  }

  return data.length ? { name, data: data.join("\n") } : undefined;
}

function parseEventData(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    throw new ChatRequestError(
      "The chat stream returned invalid event data.",
      "uncertain"
    );
  }
}
