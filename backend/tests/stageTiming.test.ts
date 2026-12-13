import { logger } from "../src/utils/logger";
import { withStageTiming } from "../src/utils/stageTiming";

describe("withStageTiming", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("logs elapsed time and returns the operation result on success", async () => {
    const infoSpy = jest.spyOn(logger, "info").mockImplementation(() => undefined);
    const now = jest.fn().mockReturnValueOnce(100).mockReturnValueOnce(123.4);

    await expect(withStageTiming("test_stage", () => "done", now)).resolves.toBe("done");

    expect(infoSpy).toHaveBeenCalledWith("Pipeline stage completed", {
      stage: "test_stage",
      durationMs: 23,
      success: true,
    });
  });

  it("returns the operation result when the info logger throws", async () => {
    jest.spyOn(logger, "info").mockImplementation(() => {
      throw new Error("logger failure");
    });

    await expect(withStageTiming("test_stage", () => "done")).resolves.toBe("done");
  });

  it("logs failure without logging error details and preserves the original error", async () => {
    const warningSpy = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
    const failure = new Error("sensitive prompt and credential marker");
    const now = jest.fn().mockReturnValueOnce(10).mockReturnValueOnce(17.6);

    await expect(
      withStageTiming("test_stage", () => Promise.reject(failure), now)
    ).rejects.toBe(failure);

    expect(warningSpy).toHaveBeenCalledWith("Pipeline stage completed", {
      stage: "test_stage",
      durationMs: 8,
      success: false,
    });
    expect(JSON.stringify(warningSpy.mock.calls)).not.toContain(failure.message);
  });

  it("rethrows the original error when the warning logger throws", async () => {
    jest.spyOn(logger, "warn").mockImplementation(() => {
      throw new Error("logger failure");
    });
    const failure = new Error("original operation failure");

    await expect(
      withStageTiming("test_stage", () => Promise.reject(failure))
    ).rejects.toBe(failure);
  });
});
