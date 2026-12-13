import { performance } from "node:perf_hooks";
import { logger } from "./logger";

export async function withStageTiming<T>(
  stage: string,
  operation: () => T | Promise<T>,
  now: () => number = () => performance.now()
): Promise<T> {
  const startedAt = now();

  let result: T;
  try {
    result = await operation();
  } catch (error) {
    logStageDurationSafely(stage, startedAt, now, false);
    throw error;
  }

  logStageDurationSafely(stage, startedAt, now, true);
  return result;
}

function logStageDurationSafely(
  stage: string,
  startedAt: number,
  now: () => number,
  success: boolean
): void {
  try {
    logStageDuration(stage, startedAt, now, success);
  } catch {
    // Timing logs must not change the operation's result or error.
  }
}

function logStageDuration(
  stage: string,
  startedAt: number,
  now: () => number,
  success: boolean
): void {
  const durationMs = Math.max(0, Math.round(now() - startedAt));
  const metadata = { stage, durationMs, success };

  if (success) {
    logger.info("Pipeline stage completed", metadata);
  } else {
    logger.warn("Pipeline stage completed", metadata);
  }
}
