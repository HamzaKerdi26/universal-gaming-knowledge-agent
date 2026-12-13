import { GeminiProvider } from "../src/services/ai/geminiProvider";
import { LLMProviderError } from "../src/services/ai/llmProvider";
import { logger } from "../src/utils/logger";
import { performance } from "node:perf_hooks";

const mockGenerateContent = jest.fn();
const mockGenerateContentStream = jest.fn();

jest.mock("@google/genai", () => ({
  GoogleGenAI: jest.fn().mockImplementation(() => ({
    models: {
      generateContent: mockGenerateContent,
      generateContentStream: mockGenerateContentStream,
    },
  })),
}));

describe("GeminiProvider", () => {
  beforeEach(() => {
    mockGenerateContent.mockReset();
    mockGenerateContentStream.mockReset();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("sends system prompt and mapped history, returns the model's text", async () => {
    mockGenerateContent.mockResolvedValue({ text: "Elden Ring is an action RPG." });

    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");
    const result = await provider.generateReply({
      systemPrompt: "You are a gaming assistant.",
      history: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello! How can I help?" },
      ],
      message: "What is Elden Ring?",
    });

    expect(result).toEqual({
      content: "Elden Ring is an action RPG.",
      model: "gemini-3.5-flash-lite",
    });

    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    const call = mockGenerateContent.mock.calls[0][0];
    expect(call.model).toBe("gemini-3.5-flash-lite");
    expect(call.config.systemInstruction).toBe("You are a gaming assistant.");
    expect(call.contents).toEqual([
      { role: "user", parts: [{ text: "Hi" }] },
      { role: "model", parts: [{ text: "Hello! How can I help?" }] },
      { role: "user", parts: [{ text: "What is Elden Ring?" }] },
    ]);
  });

  it("throws a safe LLMProviderError when the SDK call rejects", async () => {
    mockGenerateContent.mockRejectedValue(new Error("upstream 500 from Gemini, key=SECRET123"));
    const warningSpy = jest.spyOn(logger, "warn").mockImplementation(() => undefined);

    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");
    await expect(
      provider.generateReply({
        systemPrompt: "private-system-prompt",
        history: [],
        message: "private-user-message",
      })
    ).rejects.toMatchObject({
      statusCode: 502,
      message: "The AI provider is currently unavailable. Please try again shortly.",
    });

    const logOutput = JSON.stringify(warningSpy.mock.calls);
    expect(logOutput).not.toContain("SECRET123");
    expect(logOutput).not.toContain("private-system-prompt");
    expect(logOutput).not.toContain("private-user-message");
  });

  it("records successful generation timing without logging prompt content", async () => {
    mockGenerateContent.mockResolvedValue({ text: "A reply." });
    const infoSpy = jest.spyOn(logger, "info").mockImplementation(() => undefined);
    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");

    await provider.generateReply({
      systemPrompt: "private-system-prompt",
      history: [],
      message: "private-user-message",
    });

    expect(infoSpy).toHaveBeenCalledWith(
      "Pipeline stage completed",
      expect.objectContaining({
        stage: "gemini_generation",
        durationMs: expect.any(Number),
        success: true,
      })
    );
    const logOutput = JSON.stringify(infoSpy.mock.calls);
    expect(logOutput).not.toContain("private-system-prompt");
    expect(logOutput).not.toContain("private-user-message");
  });

  it("maps the application timeout to 504 and logs a failed generation stage", async () => {
    jest.useFakeTimers();
    mockGenerateContent.mockImplementation(() => new Promise(() => {}));
    const warningSpy = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");
    const result = provider.generateReply({
      systemPrompt: "private-system-prompt",
      history: [],
      message: "private-user-message",
    });
    const rejection = expect(result).rejects.toMatchObject({ statusCode: 504 });

    await jest.advanceTimersByTimeAsync(30_000);
    await rejection;

    expect(warningSpy).toHaveBeenCalledWith(
      "Pipeline stage completed",
      expect.objectContaining({
        stage: "gemini_generation",
        durationMs: expect.any(Number),
        success: false,
      })
    );
    const logOutput = JSON.stringify(warningSpy.mock.calls);
    expect(logOutput).not.toContain("private-system-prompt");
    expect(logOutput).not.toContain("private-user-message");
  });

  it("cancels non-streaming SDK generation when the caller disconnects", async () => {
    const parent = new AbortController();
    const reason = new Error("client disconnected");
    mockGenerateContent.mockImplementation((request) =>
      new Promise((_resolve, reject) => {
        request.config.abortSignal.addEventListener(
          "abort",
          () => reject(request.config.abortSignal.reason),
          { once: true }
        );
      })
    );
    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");
    const result = provider.generateReply(
      { systemPrompt: "x", history: [], message: "Hello" },
      parent.signal
    );
    parent.abort(reason);

    await expect(result).rejects.toBe(reason);
    expect(mockGenerateContent.mock.calls[0][0].config.abortSignal.aborted).toBe(true);
  });

  it("throws an LLMProviderError when the response has no text", async () => {
    mockGenerateContent.mockResolvedValue({ text: "" });

    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");

    await expect(
      provider.generateReply({ systemPrompt: "x", history: [], message: "Hello" })
    ).rejects.toBeInstanceOf(LLMProviderError);
  });

  it("streams text chunks using the same prompt and history configuration", async () => {
    mockGenerateContentStream.mockResolvedValue(
      (async function* () {
        yield { text: "Elden Ring " };
        yield { text: "is an action RPG." };
      })()
    );
    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");
    const chunks: string[] = [];

    const result = await provider.generateReplyStream(
      {
        systemPrompt: "You are a gaming assistant.",
        history: [{ role: "assistant", content: "Hello!" }],
        message: "What is Elden Ring?",
        context: "Retrieved facts.",
      },
      (chunk) => {
        chunks.push(chunk);
      }
    );

    expect(chunks).toEqual(["Elden Ring ", "is an action RPG."]);
    expect(result).toEqual({
      content: "Elden Ring is an action RPG.",
      model: "gemini-3.5-flash-lite",
    });
    expect(mockGenerateContent).not.toHaveBeenCalled();
    expect(mockGenerateContentStream).toHaveBeenCalledTimes(1);
    const call = mockGenerateContentStream.mock.calls[0][0];
    expect(call.model).toBe("gemini-3.5-flash-lite");
    expect(call.config.systemInstruction).toBe("You are a gaming assistant.");
    expect(call.config.abortSignal).toBeInstanceOf(AbortSignal);
    expect(call.contents).toEqual([
      { role: "model", parts: [{ text: "Hello!" }] },
      {
        role: "user",
        parts: [{ text: "Retrieved facts.\n\nUSER QUESTION:\nWhat is Elden Ring?" }],
      },
    ]);
  });

  it("logs monotonic stream timing and nonempty chunk counts without content", async () => {
    mockGenerateContentStream.mockResolvedValue(
      (async function* () {
        yield { text: "" };
        yield { text: "first chunk" };
        yield { text: "second chunk" };
      })()
    );
    const infoSpy = jest.spyOn(logger, "info").mockImplementation(() => undefined);
    jest
      .spyOn(performance, "now")
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(101)
      .mockReturnValueOnce(105)
      .mockReturnValueOnce(109)
      .mockReturnValueOnce(150)
      .mockReturnValueOnce(151);
    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");

    await provider.generateReplyStream(
      {
        systemPrompt: "private-system-prompt",
        history: [{ role: "user", content: "private-history" }],
        message: "private-user-message",
        context: "private-retrieved-context",
      },
      () => undefined
    );

    expect(infoSpy).toHaveBeenCalledWith("Gemini stream timing", {
      sdkStreamReturnDurationMs: 4,
      timeToFirstTextChunkMs: 8,
      generationDurationMs: 49,
      nonEmptyChunkCount: 2,
      success: true,
    });
    const logOutput = JSON.stringify(infoSpy.mock.calls);
    expect(logOutput).not.toContain("private-system-prompt");
    expect(logOutput).not.toContain("private-history");
    expect(logOutput).not.toContain("private-user-message");
    expect(logOutput).not.toContain("private-retrieved-context");
  });

  it("logs failed stream timing without changing provider errors", async () => {
    mockGenerateContentStream.mockResolvedValue(
      (async function* () {
        yield { text: "partial" };
        throw new Error("private provider error");
      })()
    );
    const infoSpy = jest.spyOn(logger, "info").mockImplementation(() => undefined);
    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");

    await expect(
      provider.generateReplyStream(
        {
          systemPrompt: "private-system-prompt",
          history: [],
          message: "private-user-message",
        },
        () => undefined
      )
    ).rejects.toMatchObject({
      message: "The AI provider is currently unavailable. Please try again shortly.",
    });

    expect(infoSpy).toHaveBeenCalledWith(
      "Gemini stream timing",
      expect.objectContaining({
        sdkStreamReturnDurationMs: expect.any(Number),
        timeToFirstTextChunkMs: expect.any(Number),
        generationDurationMs: expect.any(Number),
        nonEmptyChunkCount: 1,
        success: false,
      })
    );
    const logOutput = JSON.stringify(infoSpy.mock.calls);
    expect(logOutput).not.toContain("private-system-prompt");
    expect(logOutput).not.toContain("private-user-message");
    expect(logOutput).not.toContain("private provider error");
  });

  it("does not change stream success if timing logging throws", async () => {
    mockGenerateContentStream.mockResolvedValue(
      (async function* () {
        yield { text: "reply" };
      })()
    );
    jest.spyOn(logger, "info").mockImplementation((message) => {
      if (message === "Gemini stream timing") throw new Error("logger failure");
    });
    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");

    await expect(
      provider.generateReplyStream(
        { systemPrompt: "x", history: [], message: "Hello" },
        () => undefined
      )
    ).resolves.toMatchObject({ content: "reply" });
  });

  it("maps a stream timeout to 504", async () => {
    jest.useFakeTimers();
    mockGenerateContentStream.mockImplementation(() => new Promise(() => {}));
    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");
    const result = provider.generateReplyStream(
      { systemPrompt: "x", history: [], message: "Hello" },
      () => undefined
    );
    const rejection = expect(result).rejects.toMatchObject({ statusCode: 504 });

    await jest.advanceTimersByTimeAsync(30_000);
    await rejection;
  });

  it("cancels the SDK stream when the caller disconnects", async () => {
    const parent = new AbortController();
    const reason = new Error("client disconnected");
    mockGenerateContentStream.mockImplementation((request) =>
      new Promise((_resolve, reject) => {
        request.config.abortSignal.addEventListener(
          "abort",
          () => reject(request.config.abortSignal.reason),
          { once: true }
        );
      })
    );
    const provider = new GeminiProvider("fake-key", "gemini-3.5-flash-lite");

    const result = provider.generateReplyStream(
      { systemPrompt: "x", history: [], message: "Hello" },
      () => undefined,
      parent.signal
    );
    parent.abort(reason);

    await expect(result).rejects.toBe(reason);
    const call = mockGenerateContentStream.mock.calls[0][0];
    expect(call.config.abortSignal.aborted).toBe(true);
  });
});
