import {
  InvalidAssistantMessageMetadataError,
  MAX_ASSISTANT_METADATA_BYTES,
  MAX_ASSISTANT_METADATA_EXCERPT_CODE_POINTS,
  normalizeAssistantMessageMetadata,
  OversizedAssistantMessageMetadataError,
} from "../src/validation/assistantMessageMetadata";
import type { AssistantMessageMetadataV1 } from "../src/validation/assistantMessageMetadata";

const source = {
  documentId: "document-1",
  chunkId: "document-1-chunk-0",
  title: "Test game",
  gameSlug: "test-game",
  score: 0.91,
  chunkIndex: 0,
  excerpt: "A retrieved passage.",
};

const metadata: AssistantMessageMetadataV1 = {
  version: 1,
  provider: "gemini",
  model: "gemini-2.5-flash",
  knowledge: {
    status: "retrieved",
    sources: [source],
  },
  toolsUsed: [{ name: "get_game_info", succeeded: true }],
};

describe("normalizeAssistantMessageMetadata", () => {
  it("preserves provenance fields and truncates only excerpts by code point", () => {
    const longExcerpt = "🧭".repeat(
      MAX_ASSISTANT_METADATA_EXCERPT_CODE_POINTS + 1
    );

    const normalized = normalizeAssistantMessageMetadata({
      ...metadata,
      provider: "provider-kept",
      model: "model-kept",
      knowledge: {
        status: "retrieved",
        sources: [{ ...source, excerpt: longExcerpt }],
      },
      toolsUsed: [{ name: "tool-kept", succeeded: false }],
    });

    expect(normalized.provider).toBe("provider-kept");
    expect(normalized.model).toBe("model-kept");
    expect(normalized.knowledge.status).toBe("retrieved");
    expect(normalized.knowledge.sources[0]).toMatchObject({
      documentId: source.documentId,
      chunkId: source.chunkId,
      title: source.title,
      gameSlug: source.gameSlug,
      score: source.score,
      chunkIndex: source.chunkIndex,
      excerpt: "🧭".repeat(MAX_ASSISTANT_METADATA_EXCERPT_CODE_POINTS),
    });
    expect(
      Array.from(normalized.knowledge.sources[0].excerpt)
    ).toHaveLength(MAX_ASSISTANT_METADATA_EXCERPT_CODE_POINTS);
    expect(normalized.toolsUsed).toEqual([
      { name: "tool-kept", succeeded: false },
    ]);
  });

  it("omits an absent optional category", () => {
    const normalized = normalizeAssistantMessageMetadata({
      ...metadata,
      knowledge: {
        status: "retrieved",
        sources: [{ ...source, category: undefined }],
      },
    });

    expect(normalized.knowledge.sources[0]).not.toHaveProperty("category");
  });

  it("rejects invalid metadata without stripping unknown provenance fields", () => {
    const invalidValues: unknown[] = [
      { ...metadata, version: 2 },
      { ...metadata, provider: " " },
      {
        ...metadata,
        knowledge: { ...metadata.knowledge, status: "failed" },
      },
      {
        ...metadata,
        knowledge: {
          status: "retrieved",
          sources: Array.from({ length: 6 }, (_, index) => ({
            ...source,
            documentId: `document-${index}`,
          })),
        },
      },
      { ...metadata, toolsUsed: [...metadata.toolsUsed, ...metadata.toolsUsed] },
      {
        ...metadata,
        knowledge: {
          status: "retrieved",
          sources: [{ ...source, score: Number.POSITIVE_INFINITY }],
        },
      },
      {
        ...metadata,
        knowledge: {
          status: "retrieved",
          sources: [{ ...source, chunkIndex: -1 }],
        },
      },
      {
        ...metadata,
        knowledge: {
          status: "retrieved",
          sources: [{ ...source, category: null }],
        },
      },
      { ...metadata, unexpected: "must not be discarded" },
    ];

    for (const value of invalidValues) {
      expect(() => normalizeAssistantMessageMetadata(value)).toThrow(
        InvalidAssistantMessageMetadataError
      );
    }
  });

  it("enforces the serialized UTF-8 byte limit for multibyte characters", () => {
    const oversized = {
      ...metadata,
      provider: "é".repeat(8_200),
    };
    const expectedNormalized = {
      version: 1,
      provider: oversized.provider,
      model: metadata.model,
      knowledge: {
        status: metadata.knowledge.status,
        sources: [
          {
            documentId: source.documentId,
            chunkId: source.chunkId,
            title: source.title,
            gameSlug: source.gameSlug,
            score: source.score,
            chunkIndex: source.chunkIndex,
            excerpt: source.excerpt,
          },
        ],
      },
      toolsUsed: metadata.toolsUsed,
    };

    expect(oversized.provider.length).toBeLessThan(MAX_ASSISTANT_METADATA_BYTES);
    try {
      normalizeAssistantMessageMetadata(oversized);
      throw new Error("Expected oversized metadata to be rejected.");
    } catch (error) {
      expect(error).toBeInstanceOf(OversizedAssistantMessageMetadataError);
      expect(
        (error as OversizedAssistantMessageMetadataError).serializedBytes
      ).toBeGreaterThan(MAX_ASSISTANT_METADATA_BYTES);
      expect(
        (error as OversizedAssistantMessageMetadataError).serializedBytes
      ).toBe(Buffer.byteLength(JSON.stringify(expectedNormalized), "utf8"));
    }
  });

  it("reports an oversized contract rather than dropping fields after excerpt truncation", () => {
    const oversized = {
      ...metadata,
      model: "model-kept-" + "x".repeat(MAX_ASSISTANT_METADATA_BYTES),
      knowledge: {
        status: "retrieved",
        sources: [{ ...source, excerpt: "🧭".repeat(1_000) }],
      },
    };

    expect(() => normalizeAssistantMessageMetadata(oversized)).toThrow(
      OversizedAssistantMessageMetadataError
    );
  });
});
