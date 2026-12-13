import { performance } from "node:perf_hooks";
import { GoogleGenAI } from "@google/genai";
import { logger } from "../../utils/logger";
import { withStageTiming } from "../../utils/stageTiming";
import { withAbortableTimeout, TimeoutError } from "../../utils/withTimeout";
import {
  GenerateReplyInput,
  GenerateReplyResult,
  LLMProvider,
  LLMProviderError,
} from "./llmProvider";

// Timeout guard: the Gemini SDK does not enforce one itself, so a hung
// request would otherwise hang the whole HTTP request indefinitely.
const REQUEST_TIMEOUT_MS = 30_000;

interface StreamTiming {
  sdkStreamReturnDurationMs: number | null;
  timeToFirstTextChunkMs: number | null;
  generationDurationMs: number | null;
  nonEmptyChunkCount: number;
  success: boolean;
}

export class GeminiProvider implements LLMProvider {
  public readonly name = "gemini";

  private readonly client: GoogleGenAI;
  private readonly model: string;

  constructor(apiKey: string, model: string) {
    this.client = new GoogleGenAI({ apiKey });
    this.model = model;
  }

  async generateReply(
    input: GenerateReplyInput,
    signal?: AbortSignal
  ): Promise<GenerateReplyResult> {
    return withStageTiming("gemini_generation", async () => {
      try {
        const response = await withAbortableTimeout(
          (abortSignal) =>
            this.client.models.generateContent(this.createRequest(input, abortSignal)),
          REQUEST_TIMEOUT_MS,
          signal
        );

        const text = response.text;
        if (!text) {
          throw new LLMProviderError(
            "The AI provider returned an empty response."
          );
        }

        return { content: text, model: this.model };
      } catch (err) {
        if (err instanceof LLMProviderError) throw err;
        if (signal?.aborted) throw err;

        if (err instanceof TimeoutError) {
          throw new LLMProviderError(
            "The AI provider took too long to respond. Please try again.",
            504
          );
        }

        // Never forward the raw SDK error (could contain request details)
        // to the client — just a generic, safe message.
        throw new LLMProviderError(
          "The AI provider is currently unavailable. Please try again shortly."
        );
      }
    });
  }

  async generateReplyStream(
    input: GenerateReplyInput,
    onChunk: (chunk: string) => void | Promise<void>,
    signal?: AbortSignal
  ): Promise<GenerateReplyResult> {
    return withStageTiming("gemini_generation", async () => {
      const timing: StreamTiming = {
        sdkStreamReturnDurationMs: null,
        timeToFirstTextChunkMs: null,
        generationDurationMs: null,
        nonEmptyChunkCount: 0,
        success: false,
      };
      let requestStartedAt: number | undefined;

      try {
        const text = await withAbortableTimeout(
          async (abortSignal) => {
            const startedAt = performance.now();
            requestStartedAt = startedAt;
            const stream = await this.client.models.generateContentStream(
              this.createRequest(input, abortSignal)
            );
            timing.sdkStreamReturnDurationMs = elapsedMs(
              startedAt,
              performance.now()
            );
            let completeText = "";

            for await (const response of stream) {
              const chunk = response.text;
              if (!chunk) continue;
              if (timing.timeToFirstTextChunkMs === null) {
                timing.timeToFirstTextChunkMs = elapsedMs(
                  startedAt,
                  performance.now()
                );
              }
              timing.nonEmptyChunkCount += 1;
              completeText += chunk;
              await onChunk(chunk);
            }

            return completeText;
          },
          REQUEST_TIMEOUT_MS,
          signal
        );

        if (!text) {
          throw new LLMProviderError(
            "The AI provider returned an empty response."
          );
        }

        timing.success = true;
        return { content: text, model: this.model };
      } catch (err) {
        if (err instanceof LLMProviderError) throw err;
        if (signal?.aborted) throw err;

        if (err instanceof TimeoutError) {
          throw new LLMProviderError(
            "The AI provider took too long to respond. Please try again.",
            504
          );
        }

        // Never forward the raw SDK error (could contain request details)
        // to the client — just a generic, safe message.
        throw new LLMProviderError(
          "The AI provider is currently unavailable. Please try again shortly."
        );
      } finally {
        if (requestStartedAt !== undefined) {
          timing.generationDurationMs = elapsedMs(
            requestStartedAt,
            performance.now()
          );
        }
        logStreamTimingSafely(timing);
      }
    });
  }

  private createRequest(input: GenerateReplyInput, abortSignal: AbortSignal) {
    // The static persona/system prompt (input.systemPrompt) is sent via
    // Gemini's systemInstruction config and never changes per-request.
    // Dynamic RAG context, when present, rides along with just this turn's
    // message instead — it's specific to this one question, not a
    // standing instruction, and doing it this way means it's never
    // accidentally persisted into conversation history either (the
    // caller only stores input.message, not this combined text).
    const finalMessageText = input.context
      ? `${input.context}\n\nUSER QUESTION:\n${input.message}`
      : input.message;

    const contents = [
      ...input.history.map((turn) => ({
        role: turn.role === "assistant" ? "model" : "user",
        parts: [{ text: turn.content }],
      })),
      { role: "user", parts: [{ text: finalMessageText }] },
    ];

    return {
      model: this.model,
      contents,
      config: {
        systemInstruction: input.systemPrompt,
        abortSignal,
      },
    };
  }
}

function elapsedMs(startedAt: number, endedAt: number): number {
  return Math.max(0, Math.round(endedAt - startedAt));
}

function logStreamTimingSafely(timing: StreamTiming): void {
  try {
    logger.info("Gemini stream timing", timing);
  } catch {
    // Diagnostic logging must not change the provider result.
  }
}
