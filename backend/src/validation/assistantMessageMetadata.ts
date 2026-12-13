import { z } from "zod";

export const MAX_ASSISTANT_METADATA_SOURCES = 5;
export const MAX_ASSISTANT_METADATA_TOOLS = 1;
export const MAX_ASSISTANT_METADATA_EXCERPT_CODE_POINTS = 400;
export const MAX_ASSISTANT_METADATA_BYTES = 16_384;

const requiredString = z.string().refine((value) => value.trim().length > 0);

const assistantMessageMetadataV1Schema = z
  .object({
    version: z.literal(1),
    provider: requiredString,
    model: requiredString,
    knowledge: z
      .object({
        status: z.enum(["skipped", "retrieved", "no-match", "unavailable"]),
        sources: z
          .array(
            z
              .object({
                documentId: requiredString,
                chunkId: requiredString,
                title: requiredString,
                gameSlug: requiredString,
                category: z.string().optional(),
                score: z.number().finite(),
                chunkIndex: z.number().int().nonnegative(),
                excerpt: z.string(),
              })
              .strict()
          )
          .max(MAX_ASSISTANT_METADATA_SOURCES),
      })
      .strict(),
    toolsUsed: z
      .array(
        z
          .object({
            name: requiredString,
            succeeded: z.boolean(),
          })
          .strict()
      )
      .max(MAX_ASSISTANT_METADATA_TOOLS),
  })
  .strict();

export type AssistantMessageMetadataV1 = z.infer<
  typeof assistantMessageMetadataV1Schema
>;

export class InvalidAssistantMessageMetadataError extends Error {
  readonly code = "INVALID_ASSISTANT_MESSAGE_METADATA";

  constructor() {
    super("Assistant message provenance metadata is invalid.");
    this.name = "InvalidAssistantMessageMetadataError";
  }
}

export class OversizedAssistantMessageMetadataError extends Error {
  readonly code = "ASSISTANT_MESSAGE_METADATA_TOO_LARGE";

  constructor(readonly serializedBytes: number) {
    super(
      `Assistant message provenance metadata exceeds ${MAX_ASSISTANT_METADATA_BYTES} UTF-8 bytes.`
    );
    this.name = "OversizedAssistantMessageMetadataError";
  }
}

export function normalizeAssistantMessageMetadata(
  value: unknown
): AssistantMessageMetadataV1 {
  const parsed = assistantMessageMetadataV1Schema.safeParse(value);
  if (!parsed.success) {
    throw new InvalidAssistantMessageMetadataError();
  }

  const metadata: AssistantMessageMetadataV1 = {
    version: 1,
    provider: parsed.data.provider,
    model: parsed.data.model,
    knowledge: {
      status: parsed.data.knowledge.status,
      sources: parsed.data.knowledge.sources.map((source) => ({
        documentId: source.documentId,
        chunkId: source.chunkId,
        title: source.title,
        gameSlug: source.gameSlug,
        ...(source.category === undefined ? {} : { category: source.category }),
        score: source.score,
        chunkIndex: source.chunkIndex,
        excerpt: truncateCodePoints(
          source.excerpt,
          MAX_ASSISTANT_METADATA_EXCERPT_CODE_POINTS
        ),
      })),
    },
    toolsUsed: parsed.data.toolsUsed.map((tool) => ({
      name: tool.name,
      succeeded: tool.succeeded,
    })),
  };

  const serialized = JSON.stringify(metadata);
  const serializedBytes = Buffer.byteLength(serialized, "utf8");
  if (serializedBytes > MAX_ASSISTANT_METADATA_BYTES) {
    throw new OversizedAssistantMessageMetadataError(serializedBytes);
  }

  return metadata;
}

function truncateCodePoints(value: string, maximum: number): string {
  const codePoints = Array.from(value);
  return codePoints.length > maximum
    ? codePoints.slice(0, maximum).join("")
    : value;
}
