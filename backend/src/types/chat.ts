import { z } from "zod";

export const chatRequestSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "message is required")
    .max(4000, "message must be 4000 characters or fewer"),
  conversationId: z
    .string()
    .uuid("conversationId must be a valid UUID")
    .transform((value) => value.toLowerCase())
    .optional(),
});

export type ChatRequestInput = z.infer<typeof chatRequestSchema>;

export type KnowledgeSearchStatus =
  | "skipped"
  | "retrieved"
  | "no-match"
  | "unavailable";

export interface ChatKnowledgeSource {
  title: string;
  gameSlug: string;
  category?: string;
  content: string;
  score: number;
  chunkIndex: number;
}

export interface ChatKnowledge {
  status: KnowledgeSearchStatus;
  sources: ChatKnowledgeSource[];
}

export interface ChatToolUse {
  name: string;
  succeeded: boolean;
}

export interface ChatResponseData {
  message: string;
  model: string;
  provider: string;
  conversationId: string;
  knowledge: ChatKnowledge;
  toolsUsed: ChatToolUse[];
}
