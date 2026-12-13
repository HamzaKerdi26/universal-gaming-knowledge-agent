import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { ChatPage } from "../pages/ChatPage";

const mocks = vi.hoisted(() => ({
  sendMessageStream: vi.fn(),
  listConversations: vi.fn(),
  createConversation: vi.fn(),
  getConversation: vi.fn(),
  getMessages: vi.fn(),
}));

vi.mock("../services/chatService", () => ({
  chatService: { sendMessageStream: mocks.sendMessageStream },
  createChatIdempotencyKey: () => globalThis.crypto.randomUUID(),
  ChatRequestError: class extends Error {
    constructor(message: string, readonly kind: string) {
      super(message);
    }
  },
}));

vi.mock("../services/conversationService", () => ({
  conversationService: {
    list: mocks.listConversations,
    create: mocks.createConversation,
    getById: mocks.getConversation,
    getMessages: mocks.getMessages,
  },
}));

const conversation = {
  id: "conversation-1",
  userId: "user-1",
  title: "Combat mechanics",
  createdAt: "2025-01-01T00:00:00.000Z",
  updatedAt: "2025-01-01T00:00:00.000Z",
};

function completedResult(
  message = "Combat uses stamina.",
  replayed = false
) {
  return {
    status: "completed" as const,
    replayed,
    response: {
      message,
      model: "gemini-3.5-flash-lite",
      provider: "gemini",
      conversationId: conversation.id,
      knowledge: {
        status: "retrieved" as const,
        sources: [
          {
            title: "Elden Ring Combat",
            gameSlug: "elden-ring",
            category: "combat",
            content: "Attacks and rolls consume stamina.",
            score: 0.91,
            chunkIndex: 2,
          },
        ],
      },
      toolsUsed: [{ name: "get_game_info", succeeded: true }],
    },
  };
}

describe("ChatPage submission lifecycle", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("crypto", {
      randomUUID: vi.fn().mockReturnValue("stable-idempotency-key"),
    });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    mocks.listConversations.mockResolvedValue([]);
    mocks.createConversation.mockResolvedValue(conversation);
    mocks.getConversation.mockResolvedValue(conversation);
    mocks.getMessages.mockResolvedValue([]);
    mocks.sendMessageStream.mockImplementation(async (_input, handlers) => {
      handlers.onAccepted(conversation.id);
      handlers.onChunk("Combat uses stamina.");
      return completedResult();
    });
  });

  it("shows persisted-style response metadata and sends one stable idempotency key", async () => {
    render(<ChatPage />);
    await screen.findByText("What would you like to know?");

    fireEvent.change(screen.getByRole("textbox", { name: "Chat message" }), {
      target: { value: "How does combat work?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("Combat uses stamina.")).toBeInTheDocument();
    expect(screen.getByText("gemini · gemini-3.5-flash-lite")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Retrieved Passages"));
    expect(await screen.findByText("Elden Ring Combat")).toBeInTheDocument();
    expect(screen.getByText("Attacks and rolls consume stamina.")).toBeInTheDocument();
    expect(screen.getByText("Similarity 0.91")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Tools used"));
    expect(screen.getByText("get_game_info")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    await waitFor(() => expect(mocks.sendMessageStream).toHaveBeenCalledTimes(1));
    expect(mocks.sendMessageStream.mock.calls[0][3]).toBe(
      "stable-idempotency-key"
    );
    expect(mocks.createConversation).not.toHaveBeenCalled();
  });

  it("renders generated text before the stream completes", async () => {
    let continueStream!: () => void;
    const streamPaused = new Promise<void>((resolve) => {
      continueStream = resolve;
    });
    mocks.sendMessageStream.mockImplementation(async (_input, handlers) => {
      handlers.onAccepted(conversation.id);
      handlers.onChunk("Combat");
      await streamPaused;
      handlers.onChunk(" uses stamina.");
      return completedResult();
    });

    render(<ChatPage />);
    await screen.findByText("What would you like to know?");
    fireEvent.change(screen.getByRole("textbox", { name: "Chat message" }), {
      target: { value: "How does combat work?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("Combat")).toBeInTheDocument();
    expect(screen.getByText("Streaming response")).toBeInTheDocument();
    continueStream();
    expect(await screen.findByText("Combat uses stamina.")).toBeInTheDocument();
  });

  it("retries uncertain delivery with the same key and local message IDs", async () => {
    mocks.sendMessageStream
      .mockImplementationOnce(async (_input, handlers) => {
        handlers.onAccepted(conversation.id);
        handlers.onChunk("Unpersisted partial text");
        throw new Error("Connection dropped");
      })
      .mockImplementationOnce(async (_input, handlers) => {
        handlers.onAccepted(conversation.id);
        handlers.onChunk("Combat uses stamina.");
        return completedResult("Combat uses stamina.", true);
      });

    render(<ChatPage />);
    await screen.findByText("What would you like to know?");
    fireEvent.change(screen.getByRole("textbox", { name: "Chat message" }), {
      target: { value: "How does combat work?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByRole("button", { name: "Retry safely" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Connection dropped");
    fireEvent.click(screen.getByRole("button", { name: "Retry safely" }));

    expect(await screen.findByText("Combat uses stamina.")).toBeInTheDocument();
    expect(mocks.sendMessageStream).toHaveBeenCalledTimes(2);
    expect(mocks.sendMessageStream.mock.calls[0][3]).toBe(
      mocks.sendMessageStream.mock.calls[1][3]
    );
    expect(
      screen.getAllByText("How does combat work?").filter((element) =>
        element.classList.contains("chat-bubble")
      )
    ).toHaveLength(1);
    expect(screen.queryByText("Unpersisted partial text")).not.toBeInTheDocument();
  });

  it("keeps the key while in progress and resolves a later completed replay", async () => {
    mocks.sendMessageStream
      .mockResolvedValueOnce({
        status: "in_progress",
        submissionId: "submission-1",
        conversationId: conversation.id,
      })
      .mockImplementationOnce(async (_input, handlers) => {
        handlers.onAccepted(conversation.id);
        handlers.onChunk("Combat uses stamina.");
        return completedResult("Combat uses stamina.", true);
      });

    render(<ChatPage />);
    await screen.findByText("What would you like to know?");
    fireEvent.change(screen.getByRole("textbox", { name: "Chat message" }), {
      target: { value: "How does combat work?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByRole("button", { name: "Check status" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check status" }));
    expect(await screen.findByText("Combat uses stamina.")).toBeInTheDocument();
    expect(mocks.sendMessageStream.mock.calls[0][3]).toBe(
      mocks.sendMessageStream.mock.calls[1][3]
    );
  });

  it("marks an explicitly incomplete submission and allows a new logical request", async () => {
    mocks.sendMessageStream.mockResolvedValueOnce({ status: "incomplete" });

    render(<ChatPage />);
    await screen.findByText("What would you like to know?");
    fireEvent.change(screen.getByRole("textbox", { name: "Chat message" }), {
      target: { value: "How does combat work?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("Response incomplete")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("will not be regenerated");
    expect(screen.getByRole("textbox", { name: "Chat message" })).toBeEnabled();
  });

  it("restores version-1 provenance from history and keeps legacy messages readable", async () => {
    mocks.listConversations.mockResolvedValue([conversation]);
    mocks.getMessages.mockResolvedValue([
      {
        id: "assistant-v1",
        conversationId: conversation.id,
        role: "assistant",
        content: "Stored answer.",
        createdAt: "2025-01-01T00:00:00.000Z",
        metadata: {
          version: 1,
          provider: "gemini",
          model: "gemini-stored",
          knowledge: {
            status: "retrieved",
            sources: [
              {
                documentId: "doc-1",
                chunkId: "chunk-1",
                title: "Stored passage",
                gameSlug: "elden-ring",
                score: 0.88,
                chunkIndex: 1,
                excerpt: "Stored excerpt.",
              },
            ],
          },
          toolsUsed: [],
        },
      },
      {
        id: "assistant-legacy",
        conversationId: conversation.id,
        role: "assistant",
        content: "Legacy answer.",
        createdAt: "2025-01-01T00:00:00.000Z",
        metadata: null,
      },
      {
        id: "assistant-future",
        conversationId: conversation.id,
        role: "assistant",
        content: "Future answer.",
        createdAt: "2025-01-01T00:00:00.000Z",
        metadata: { version: 8, provider: "future" },
      },
    ]);

    render(<ChatPage />);
    fireEvent.click(await screen.findByRole("button", { name: /Combat mechanics/ }));

    expect(await screen.findByText("Stored answer.")).toBeInTheDocument();
    expect(screen.getByText("gemini · gemini-stored")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Retrieved Passages"));
    expect(await screen.findByText("Stored excerpt.")).toBeInTheDocument();
    expect(screen.getByText("Legacy answer.")).toBeInTheDocument();
    expect(screen.getByText("Future answer.")).toBeInTheDocument();
  });

  it("prevents a second logical submission while the first request is active", async () => {
    let finish!: () => void;
    mocks.sendMessageStream.mockImplementation(async (_input, handlers) => {
      handlers.onAccepted(conversation.id);
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return completedResult();
    });

    render(<ChatPage />);
    await screen.findByText("What would you like to know?");
    fireEvent.change(screen.getByRole("textbox", { name: "Chat message" }), {
      target: { value: "How does combat work?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.click(screen.getByRole("button", { name: "Sending..." }));
    expect(mocks.sendMessageStream).toHaveBeenCalledTimes(1);
    finish();
    await screen.findByText("Combat uses stamina.");
  });
});
