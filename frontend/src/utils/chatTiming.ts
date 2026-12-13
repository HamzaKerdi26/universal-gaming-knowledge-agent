export type ChatTransport = "json" | "sse";

export interface ChatRequestTiming {
  transport: ChatTransport;
  totalDurationMs: number;
  success: boolean;
  timeToFirstEventMs?: number | null;
  timeToFirstTextDeltaMs?: number | null;
  timeToCompletionMs?: number | null;
}

type TimingLogger = (event: string, measurement: ChatRequestTiming) => void;

export function createChatRequestTimer(
  transport: ChatTransport,
  now: () => number = () => performance.now(),
  log: TimingLogger = (event, measurement) => console.info(event, measurement)
) {
  const startedAt = now();
  let firstEventAt: number | undefined;
  let firstTextDeltaAt: number | undefined;
  let completedAt: number | undefined;
  let finishedMeasurement: ChatRequestTiming | undefined;

  const elapsed = (at: number) => Math.max(0, Math.round(at - startedAt));

  return {
    markResponseEvent() {
      if (firstEventAt === undefined) firstEventAt = now();
    },
    markTextDelta() {
      if (firstTextDeltaAt === undefined) firstTextDeltaAt = now();
    },
    markCompleted() {
      if (completedAt === undefined) completedAt = now();
    },
    finish(success: boolean): ChatRequestTiming {
      if (finishedMeasurement) return finishedMeasurement;

      const measurement: ChatRequestTiming = {
        transport,
        totalDurationMs: elapsed(now()),
        success,
      };
      if (transport === "sse") {
        measurement.timeToFirstEventMs =
          firstEventAt === undefined ? null : elapsed(firstEventAt);
        measurement.timeToFirstTextDeltaMs =
          firstTextDeltaAt === undefined ? null : elapsed(firstTextDeltaAt);
        measurement.timeToCompletionMs =
          completedAt === undefined ? null : elapsed(completedAt);
      }

      finishedMeasurement = measurement;
      try {
        log("chat_request_timing", measurement);
      } catch {
        // Diagnostic logging must not change chat request behavior.
      }
      return measurement;
    },
  };
}
