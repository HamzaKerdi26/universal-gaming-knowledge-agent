const mockSendMessage = jest.fn();

jest.mock("../src/services/chat.service", () => ({
  chatService: { sendMessage: (...args: unknown[]) => mockSendMessage(...args) },
}));

import type { Request, Response, NextFunction } from "express";
import type { ChatServiceOutcome } from "../src/services/chat.service";
import { chatController } from "../src/controllers/chat.controller";

function makeRequest(): Request {
  return {
    body: { message: "Hello" },
    auth: { userId: "user-1" },
    get: jest.fn(() => "30000000-0000-4000-8000-000000000001"),
    once: jest.fn(),
    off: jest.fn(),
  } as unknown as Request;
}

function makeResponse() {
  const events: string[] = [];
  const response = {
    statusCode: 0,
    body: undefined as unknown,
    writableEnded: false,
    destroyed: false,
    status(statusCode: number) {
      this.statusCode = statusCode;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      this.writableEnded = true;
      return this;
    },
    set() {
      return this;
    },
    flushHeaders: jest.fn(),
    write(chunk: string) {
      events.push(chunk);
      return true;
    },
    end() {
      this.writableEnded = true;
    },
    once: jest.fn(),
    off: jest.fn(),
  };
  return { response: response as unknown as Response, events, state: response };
}

async function settleController(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("chat controller submission outcomes", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("passes the idempotency key and returns the legacy JSON response on completion", async () => {
    const data = {
      message: "Stored reply.",
      model: "gemini-test",
      provider: "gemini",
      conversationId: "conversation-1",
      knowledge: { status: "skipped" as const, sources: [] },
      toolsUsed: [],
    };
    mockSendMessage.mockResolvedValue({
      kind: "completed",
      data,
      replayed: true,
    } satisfies ChatServiceOutcome);
    const req = makeRequest();
    const { response, state } = makeResponse();
    const next = jest.fn() as NextFunction;

    chatController.sendMessage(req, response, next);
    await settleController();

    expect(mockSendMessage).toHaveBeenCalledWith(
      req.body,
      "user-1",
      expect.objectContaining({
        idempotencyKey: "30000000-0000-4000-8000-000000000001",
        signal: expect.any(AbortSignal),
      })
    );
    expect(state.statusCode).toBe(200);
    expect(state.body).toEqual({ success: true, data });
    expect(next).not.toHaveBeenCalled();
  });

  it("replays stored content through the established SSE event order", async () => {
    const data = {
      message: "Stored reply.",
      model: "gemini-test",
      provider: "gemini",
      conversationId: "conversation-1",
      knowledge: { status: "skipped" as const, sources: [] },
      toolsUsed: [],
    };
    mockSendMessage.mockImplementation(
      async (_body: unknown, _userId: string, options: {
        streaming: { onAccepted: (id: string) => Promise<void> };
      }) => {
        await options.streaming.onAccepted("conversation-1");
        return { kind: "completed", data, replayed: true } satisfies ChatServiceOutcome;
      }
    );
    const { response, events, state } = makeResponse();
    const next = jest.fn() as NextFunction;

    chatController.streamMessage(makeRequest(), response, next);
    await settleController();

    expect(events.map((event) => event.split("\n")[0])).toEqual([
      "event: accepted",
      "event: delta",
      "event: done",
    ]);
    expect(events[1]).toContain('"text":"Stored reply."');
    expect(events[2]).toContain('"replayed":true');
    expect(state.writableEnded).toBe(true);
    expect(next).not.toHaveBeenCalled();
  });

  it("returns an explicit HTTP in-progress result before starting SSE headers", async () => {
    mockSendMessage.mockResolvedValue({
      kind: "in_progress",
      submissionId: "submission-1",
      conversationId: "conversation-1",
    } satisfies ChatServiceOutcome);
    const { response, events, state } = makeResponse();

    chatController.streamMessage(makeRequest(), response, jest.fn() as NextFunction);
    await settleController();

    expect(state.statusCode).toBe(202);
    expect(state.body).toEqual({
      success: true,
      data: {
        status: "in_progress",
        submissionId: "submission-1",
        conversationId: "conversation-1",
      },
    });
    expect(events).toHaveLength(0);
  });

  it("returns an explicit incomplete HTTP result before starting SSE headers", async () => {
    mockSendMessage.mockResolvedValue({
      kind: "incomplete",
      submissionId: "submission-1",
      conversationId: "conversation-1",
    } satisfies ChatServiceOutcome);
    const { response, events, state } = makeResponse();

    chatController.streamMessage(makeRequest(), response, jest.fn() as NextFunction);
    await settleController();

    expect(state.statusCode).toBe(409);
    expect(state.body).toEqual({
      success: false,
      error: {
        message: "This chat submission is incomplete and will not be regenerated.",
        code: "CHAT_SUBMISSION_INCOMPLETE",
      },
    });
    expect(events).toHaveLength(0);
  });

  it("sends an SSE error event for failures after streaming starts", async () => {
    mockSendMessage.mockImplementation(
      async (_body: unknown, _userId: string, options: {
        streaming: { onAccepted: (id: string) => Promise<void> };
      }) => {
        await options.streaming.onAccepted("conversation-1");
        const error = new Error("The response could not be persisted.") as Error & {
          code: string;
        };
        error.code = "CHAT_SUBMISSION_PERSISTENCE_FAILED";
        throw error;
      }
    );
    const { response, events, state } = makeResponse();
    const next = jest.fn() as NextFunction;

    chatController.streamMessage(makeRequest(), response, next);
    await settleController();

    expect(events.map((event) => event.split("\n")[0])).toEqual([
      "event: accepted",
      "event: error",
    ]);
    expect(events[1]).toContain('"code":"CHAT_SUBMISSION_PERSISTENCE_FAILED"');
    expect(state.writableEnded).toBe(true);
    expect(next).not.toHaveBeenCalled();
  });
});
