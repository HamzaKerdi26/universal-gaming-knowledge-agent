import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatService } from "../services/chatService";

const mocks = vi.hoisted(() => ({
  getUri: vi.fn(),
  post: vi.fn(),
  getAuthToken: vi.fn(),
  clearAuthToken: vi.fn(),
  notifyAuthSessionExpired: vi.fn(),
}));

vi.mock("../services/api", () => ({
  apiClient: { getUri: mocks.getUri, post: mocks.post },
}));

vi.mock("../services/authTokenStorage", () => ({
  getAuthToken: mocks.getAuthToken,
  clearAuthToken: mocks.clearAuthToken,
  notifyAuthSessionExpired: mocks.notifyAuthSessionExpired,
}));

describe("chatService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUri.mockReturnValue("/api/chat/stream");
    mocks.getAuthToken.mockReturnValue("access-token");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("sends the idempotency key with JSON chat and preserves the response contract", async () => {
    const message = "private question";
    const data = {
      message: "private answer",
      model: "gemini-mock",
      provider: "gemini",
      conversationId: "conversation-1",
      knowledge: { status: "skipped" as const, sources: [] },
      toolsUsed: [],
    };
    mocks.post.mockResolvedValue({
      status: 200,
      data: { success: true, data },
    });
    const timingLog = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(performance, "now")
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(145);

    await expect(chatService.sendMessage({ message }, "key-json")).resolves.toEqual({
      status: "completed",
      response: data,
      replayed: false,
    });

    expect(mocks.post).toHaveBeenCalledWith("/chat", { message }, {
      headers: { "Idempotency-Key": "key-json" },
    });
    expect(timingLog).toHaveBeenCalledWith("chat_request_timing", {
      transport: "json",
      totalDurationMs: 45,
      success: true,
    });
    expect(JSON.stringify(timingLog.mock.calls)).not.toContain(message);
    expect(JSON.stringify(timingLog.mock.calls)).not.toContain(data.message);
  });

  it("parses SSE events and delivers text before the stream completes", async () => {
    const encoder = new TextEncoder();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream; charset=utf-8" },
      body,
    });
    vi.stubGlobal("fetch", fetchMock);
    const onAccepted = vi.fn();
    const onChunk = vi.fn();
    const timingLog = vi.spyOn(console, "info").mockImplementation(() => {});
    const idempotencyKey = "key-sse";

    const result = chatService.sendMessageStream(
      { message: "How does combat work?" },
      { onAccepted, onChunk },
      undefined,
      idempotencyKey
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/chat/stream",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Accept: "text/event-stream",
          Authorization: "Bearer access-token",
          "Idempotency-Key": idempotencyKey,
        }),
      })
    );

    streamController.enqueue(
      encoder.encode(
        'event: accepted\r\ndata: {"conversationId":"conversation-1"}\r\n\r\n' +
          'event: del'
      )
    );
    streamController.enqueue(encoder.encode('ta\r\ndata: {"text":"Combat "}\r\n\r\n'));

    await vi.waitFor(() => expect(onChunk).toHaveBeenCalledWith("Combat "));
    expect(onAccepted).toHaveBeenCalledWith("conversation-1");

    streamController.enqueue(
      encoder.encode(
        'event: delta\ndata: {"text":"uses stamina."}\n\n' +
          'event: done\ndata: {"model":"gemini-3.5-flash-lite","provider":"gemini",' +
          '"conversationId":"conversation-1","knowledge":{"status":"no-match","sources":[]},' +
          '"toolsUsed":[],"replayed":false}\n\n'
      )
    );
    streamController.close();

    await expect(result).resolves.toEqual({
      status: "completed",
      replayed: false,
      response: {
        message: "Combat uses stamina.",
        model: "gemini-3.5-flash-lite",
        provider: "gemini",
        conversationId: "conversation-1",
        knowledge: { status: "no-match", sources: [] },
        toolsUsed: [],
      },
    });
    expect(timingLog).toHaveBeenCalledWith(
      "chat_request_timing",
      expect.objectContaining({
        transport: "sse",
        success: true,
        totalDurationMs: expect.any(Number),
        timeToFirstEventMs: expect.any(Number),
        timeToFirstTextDeltaMs: expect.any(Number),
        timeToCompletionMs: expect.any(Number),
      })
    );
    expect(JSON.stringify(timingLog.mock.calls)).not.toContain("How does combat work?");
    expect(JSON.stringify(timingLog.mock.calls)).not.toContain("Combat uses stamina.");
  });

  it("treats a stream ending before done as an uncertain delivery", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            'event: accepted\ndata: {"conversationId":"conversation-1"}\n\n' +
              'event: delta\ndata: {"text":"Partial"}\n\n'
          )
        );
        controller.close();
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: { get: () => "text/event-stream" },
        body,
      })
    );

    await expect(
      chatService.sendMessageStream(
        { message: "Hello" },
        { onAccepted: vi.fn(), onChunk: vi.fn() },
        undefined,
        "key-incomplete"
      )
    ).rejects.toMatchObject({
      message: "The chat response stream ended before completion.",
      kind: "uncertain",
    });
  });

  it("returns an explicit in-progress outcome from the pre-stream response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 202,
        headers: { get: () => "application/json" },
        json: async () => ({
          success: true,
          data: {
            status: "in_progress",
            submissionId: "submission-1",
            conversationId: "conversation-1",
          },
        }),
      })
    );

    await expect(
      chatService.sendMessageStream(
        { message: "Hello" },
        { onAccepted: vi.fn(), onChunk: vi.fn() },
        undefined,
        "key-pending"
      )
    ).resolves.toEqual({
      status: "in_progress",
      submissionId: "submission-1",
      conversationId: "conversation-1",
    });
  });

  it("returns an explicit incomplete outcome from the pre-stream response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        headers: { get: () => "application/json" },
        json: async () => ({
          success: false,
          error: {
            message: "Submission incomplete",
            code: "CHAT_SUBMISSION_INCOMPLETE",
          },
        }),
      })
    );

    await expect(
      chatService.sendMessageStream(
        { message: "Hello" },
        { onAccepted: vi.fn(), onChunk: vi.fn() },
        undefined,
        "key-incomplete"
      )
    ).resolves.toEqual({ status: "incomplete" });
  });
});
