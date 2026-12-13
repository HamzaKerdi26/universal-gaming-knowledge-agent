import { NextFunction, Request, Response } from "express";
import {
  ChatServiceOutcome,
  chatService,
} from "../services/chat.service";
import { asyncHandler } from "../utils/asyncHandler";
import { AppError } from "../utils/AppError";

type SseEvent = "accepted" | "delta" | "done" | "error";
const SSE_WRITE_TIMEOUT_MS = 5_000;

function startEventStream(res: Response): void {
  res.status(200).set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
}

function writeEvent(
  res: Response,
  event: SseEvent,
  data: unknown,
  signal: AbortSignal
): Promise<void> {
  if (signal.aborted || res.destroyed || res.writableEnded) {
    return Promise.reject(signal.reason ?? new Error("Client disconnected"));
  }

  if (res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("SSE response write timed out"));
    }, SSE_WRITE_TIMEOUT_MS);
    const cleanup = () => {
      clearTimeout(timer);
      res.off("drain", onDrain);
      res.off("close", onClose);
      signal.removeEventListener("abort", onAbort);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error("Client disconnected"));
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new Error("Client disconnected"));
    };

    res.once("drain", onDrain);
    res.once("close", onClose);
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted || res.destroyed) onAbort();
  });
}

function sendNonCompletedOutcome(
  res: Response,
  outcome: Exclude<ChatServiceOutcome, { kind: "completed" }>
): void {
  if (outcome.kind === "in_progress") {
    res.status(202).json({
      success: true,
      data: {
        status: "in_progress",
        submissionId: outcome.submissionId,
        conversationId: outcome.conversationId,
      },
    });
    return;
  }

  res.status(409).json({
    success: false,
    error: {
      message: "This chat submission is incomplete and will not be regenerated.",
      code: "CHAT_SUBMISSION_INCOMPLETE",
    },
  });
}

function getErrorCode(error: unknown): string | undefined {
  return error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}

function getPublicErrorMessage(error: unknown): string {
  return error instanceof AppError
    ? error.message
    : "The chat request could not be completed.";
}

export const chatController = {
  sendMessage: asyncHandler(async (req: Request, res: Response) => {
    const abortController = new AbortController();
    const abortForDisconnect = () => {
      if (!res.writableEnded) abortController.abort(new Error("Client disconnected"));
    };
    const abortForRequest = () => abortController.abort(new Error("Client disconnected"));
    req.once("aborted", abortForRequest);
    res.once("close", abortForDisconnect);

    try {
      const outcome = await chatService.sendMessage(req.body, req.auth!.userId, {
        idempotencyKey: req.get("Idempotency-Key"),
        signal: abortController.signal,
      });
      if (abortController.signal.aborted || res.destroyed) return;
      if (outcome.kind === "completed") {
        res.status(200).json({ success: true, data: outcome.data });
      } else {
        sendNonCompletedOutcome(res, outcome);
      }
    } finally {
      req.off("aborted", abortForRequest);
      res.off("close", abortForDisconnect);
    }
  }),

  streamMessage: asyncHandler(
    async (req: Request, res: Response, next: NextFunction) => {
      const abortController = new AbortController();
      let responseStarted = false;
      const abortForDisconnect = () => {
        if (!res.writableEnded) {
          abortController.abort(new Error("Client disconnected"));
        }
      };
      const abortForRequest = () => {
        abortController.abort(new Error("Client disconnected"));
      };

      req.once("aborted", abortForRequest);
      res.once("close", abortForDisconnect);

      try {
        const outcome = await chatService.sendMessage(
          req.body,
          req.auth!.userId,
          {
            idempotencyKey: req.get("Idempotency-Key"),
            signal: abortController.signal,
            streaming: {
              onAccepted: async (conversationId) => {
                startEventStream(res);
                responseStarted = true;
                await writeEvent(
                  res,
                  "accepted",
                  { conversationId },
                  abortController.signal
                );
              },
              onChunk: (text) =>
                writeEvent(res, "delta", { text }, abortController.signal),
            },
          }
        );

        if (outcome.kind !== "completed") {
          if (!responseStarted) {
            sendNonCompletedOutcome(res, outcome);
            return;
          }
          await writeEvent(
            res,
            "error",
            {
              message:
                "This chat submission is incomplete and will not be regenerated.",
              code: "CHAT_SUBMISSION_INCOMPLETE",
            },
            abortController.signal
          );
          res.end();
          return;
        }

        if (outcome.replayed && outcome.data.message) {
          await writeEvent(
            res,
            "delta",
            { text: outcome.data.message },
            abortController.signal
          );
        }
        await writeEvent(
          res,
          "done",
          {
            model: outcome.data.model,
            provider: outcome.data.provider,
            conversationId: outcome.data.conversationId,
            knowledge: outcome.data.knowledge,
            toolsUsed: outcome.data.toolsUsed,
            replayed: outcome.replayed,
          },
          abortController.signal
        );
        res.end();
      } catch (error) {
        if (abortController.signal.aborted || res.destroyed) return;
        if (!responseStarted) {
          next(error as Error);
          return;
        }

        try {
          await writeEvent(
            res,
            "error",
            {
              message: getPublicErrorMessage(error),
              ...(getErrorCode(error) ? { code: getErrorCode(error) } : {}),
            },
            abortController.signal
          );
          res.end();
        } catch {
          if (!res.destroyed && !res.writableEnded) res.end();
        }
      } finally {
        req.off("aborted", abortForRequest);
        res.off("close", abortForDisconnect);
      }
    }
  ),
};
