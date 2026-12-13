import { describe, expect, it } from "vitest";
import { restoreAssistantMetadata } from "../utils/chatMetadata";

describe("restoreAssistantMetadata", () => {
  it("restores supported version-1 provenance and maps excerpts to renderer content", () => {
    expect(
      restoreAssistantMetadata({
        version: 1,
        provider: "gemini",
        model: "gemini-test",
        knowledge: {
          status: "retrieved",
          sources: [
            {
              documentId: "doc-1",
              chunkId: "chunk-1",
              title: "Combat",
              gameSlug: "elden-ring",
              score: 0.9,
              chunkIndex: 2,
              excerpt: "Stamina governs attacks.",
            },
          ],
        },
        toolsUsed: [{ name: "get_game_info", succeeded: true }],
      })
    ).toEqual({
      provider: "gemini",
      model: "gemini-test",
      knowledge: {
        status: "retrieved",
        sources: [
          {
            title: "Combat",
            gameSlug: "elden-ring",
            content: "Stamina governs attacks.",
            score: 0.9,
            chunkIndex: 2,
          },
        ],
      },
      toolsUsed: [{ name: "get_game_info", succeeded: true }],
    });
  });

  it("ignores null, legacy, and unknown metadata versions", () => {
    expect(restoreAssistantMetadata(null)).toEqual({});
    expect(restoreAssistantMetadata(undefined)).toEqual({});
    expect(restoreAssistantMetadata({ version: 2, provider: "future" })).toEqual({});
    expect(restoreAssistantMetadata({ provider: "legacy" })).toEqual({});
  });

  it("tolerates optional provenance fields missing from version-1 records", () => {
    expect(
      restoreAssistantMetadata({
        version: 1,
        provider: "gemini",
        model: "gemini-test",
        knowledge: {
          status: "retrieved",
          sources: [
            {
              title: "Combat",
              gameSlug: "elden-ring",
              excerpt: "Passage",
              score: 0.8,
              chunkIndex: 0,
            },
          ],
        },
      })
    ).toEqual({
      provider: "gemini",
      model: "gemini-test",
      knowledge: {
        status: "retrieved",
        sources: [
          {
            title: "Combat",
            gameSlug: "elden-ring",
            content: "Passage",
            score: 0.8,
            chunkIndex: 0,
          },
        ],
      },
    });
  });
});
