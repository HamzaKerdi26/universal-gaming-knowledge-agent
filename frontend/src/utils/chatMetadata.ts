import type {
  ChatKnowledge,
  ChatMessage,
  ChatToolUse,
  KnowledgeSearchStatus,
} from "../types/chat";

const KNOWLEDGE_STATUSES = new Set<KnowledgeSearchStatus>([
  "skipped",
  "retrieved",
  "no-match",
  "unavailable",
]);

type RestoredMetadata = Pick<
  ChatMessage,
  "provider" | "model" | "knowledge" | "toolsUsed"
>;

export function restoreAssistantMetadata(value: unknown): RestoredMetadata {
  if (!isRecord(value) || value.version !== 1) return {};

  const provider = nonEmptyString(value.provider);
  const model = nonEmptyString(value.model);
  const knowledge = restoreKnowledge(value.knowledge);
  const toolsUsed = restoreTools(value.toolsUsed);

  return {
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(knowledge ? { knowledge } : {}),
    ...(toolsUsed ? { toolsUsed } : {}),
  };
}

function restoreKnowledge(value: unknown): ChatKnowledge | undefined {
  if (!isRecord(value) || !KNOWLEDGE_STATUSES.has(value.status as KnowledgeSearchStatus)) {
    return undefined;
  }

  const sources = Array.isArray(value.sources)
    ? value.sources.slice(0, 5).flatMap((source) => {
        if (!isRecord(source)) return [];
        const title = nonEmptyString(source.title);
        const gameSlug = nonEmptyString(source.gameSlug);
        const content =
          typeof source.excerpt === "string"
            ? source.excerpt
            : typeof source.content === "string"
              ? source.content
              : undefined;
        if (
          !title ||
          !gameSlug ||
          content === undefined ||
          typeof source.score !== "number" ||
          !Number.isFinite(source.score) ||
          typeof source.chunkIndex !== "number" ||
          !Number.isInteger(source.chunkIndex) ||
          source.chunkIndex < 0
        ) {
          return [];
        }
        return [
          {
            title,
            gameSlug,
            ...(typeof source.category === "string" && source.category.length > 0
              ? { category: source.category }
              : {}),
            content,
            score: source.score,
            chunkIndex: source.chunkIndex,
          },
        ];
      })
    : [];

  return { status: value.status as KnowledgeSearchStatus, sources };
}

function restoreTools(value: unknown): ChatToolUse[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, 1).flatMap((tool) => {
    const name = isRecord(tool) ? nonEmptyString(tool.name) : undefined;
    if (
      !isRecord(tool) ||
      !name ||
      typeof tool.succeeded !== "boolean"
    ) {
      return [];
    }
    return [{ name, succeeded: tool.succeeded }];
  });
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
