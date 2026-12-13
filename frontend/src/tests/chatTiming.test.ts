import { describe, expect, it, vi } from "vitest";
import { createChatRequestTimer } from "../utils/chatTiming";

describe("chat request timing", () => {
  it("calculates stream milestones and emits one content-free structured log", () => {
    let now = 100;
    const log = vi.fn();
    const timer = createChatRequestTimer("sse", () => now, log);

    now = 112;
    timer.markResponseEvent();
    now = 129;
    timer.markTextDelta();
    now = 180;
    timer.markCompleted();
    now = 190;
    const measurement = timer.finish(true);

    expect(measurement).toEqual({
      transport: "sse",
      totalDurationMs: 90,
      success: true,
      timeToFirstEventMs: 12,
      timeToFirstTextDeltaMs: 29,
      timeToCompletionMs: 80,
    });
    expect(log).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith("chat_request_timing", measurement);
    expect(JSON.stringify(log.mock.calls)).not.toContain("prompt");
  });

  it("logs JSON total duration and does not let logger failures affect the request", () => {
    let now = 20;
    const timer = createChatRequestTimer("json", () => now, () => {
      throw new Error("logging unavailable");
    });

    now = 45;
    expect(timer.finish(false)).toEqual({
      transport: "json",
      totalDurationMs: 25,
      success: false,
    });
  });
});
