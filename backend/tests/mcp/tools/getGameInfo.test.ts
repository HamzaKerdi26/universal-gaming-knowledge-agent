const mockFindBySlugForMcp = jest.fn();
const mockFindByTitleForMcp = jest.fn();

jest.mock("../../../src/repositories/game.repository", () => ({
  gameRepository: {
    findBySlugForMcp: (...args: unknown[]) => mockFindBySlugForMcp(...args),
    findByTitleForMcp: (...args: unknown[]) => mockFindByTitleForMcp(...args),
  },
}));

import { getGameInfoTool } from "../../../src/mcp/tools/getGameInfo.tool";

const sampleGame = {
  id: "game-1",
  title: "Elden Ring",
  slug: "elden-ring",
  description: "An open-world action RPG.",
  releaseDate: new Date("2022-02-25T00:00:00.000Z"),
  developer: "FromSoftware",
  publisher: "Bandai Namco Entertainment",
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("getGameInfoTool", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("has the expected name/description and a Zod input schema", () => {
    expect(getGameInfoTool.name).toBe("get_game_info");
    expect(getGameInfoTool.description).toEqual(expect.any(String));
    expect(typeof getGameInfoTool.inputSchema.safeParse).toBe("function");
  });

  it("rejects input with neither slug nor title", () => {
    const result = getGameInfoTool.inputSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it("accepts input with only a slug", () => {
    const result = getGameInfoTool.inputSchema.safeParse({ slug: "elden-ring" });
    expect(result.success).toBe(true);
  });

  it("accepts input with only a title", () => {
    const result = getGameInfoTool.inputSchema.safeParse({ title: "Elden Ring" });
    expect(result.success).toBe(true);
  });

  it("looks up by slug using the bounded MCP repository method", async () => {
    mockFindBySlugForMcp.mockResolvedValue(sampleGame);

    const result = await getGameInfoTool.execute({ slug: "elden-ring" });

    expect(mockFindBySlugForMcp).toHaveBeenCalledWith("elden-ring");
    expect(mockFindByTitleForMcp).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
  });

  it("looks up by title using the bounded MCP repository method", async () => {
    mockFindByTitleForMcp.mockResolvedValue(sampleGame);

    const result = await getGameInfoTool.execute({ title: "Elden Ring" });

    expect(mockFindByTitleForMcp).toHaveBeenCalledWith("Elden Ring");
    expect(mockFindBySlugForMcp).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
  });

  it("propagates cancellation to the bounded MCP lookup", async () => {
    const signal = new AbortController().signal;
    mockFindByTitleForMcp.mockResolvedValue(sampleGame);

    await getGameInfoTool.execute({ title: "Elden Ring" }, signal);

    expect(mockFindByTitleForMcp).toHaveBeenCalledWith("Elden Ring", signal);
  });

  it("returns structured data matching the found game, without inventing fields", async () => {
    mockFindByTitleForMcp.mockResolvedValue(sampleGame);

    const result = await getGameInfoTool.execute({ title: "Elden Ring" });

    expect(result.data).toEqual({
      id: "game-1",
      title: "Elden Ring",
      slug: "elden-ring",
      description: "An open-world action RPG.",
      releaseDate: sampleGame.releaseDate,
      developer: "FromSoftware",
      publisher: "Bandai Namco Entertainment",
    });
  });

  it("handles game-not-found cleanly (no throw, structured failure)", async () => {
    mockFindByTitleForMcp.mockResolvedValue(null);

    const result = await getGameInfoTool.execute({ title: "Some Unknown Game" });

    expect(result.success).toBe(false);
    expect(result.data).toBeUndefined();
    expect(result.error).toContain("Some Unknown Game");
  });
});
