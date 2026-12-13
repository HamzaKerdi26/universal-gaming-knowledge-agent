export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  pending?: boolean;
  failed?: boolean;
  incomplete?: boolean;
  model?: string;
  provider?: string;
  knowledge?: ChatKnowledge;
  toolsUsed?: ChatToolUse[];
}

export interface ChatRequestInput {
  message: string;
  conversationId?: string;
}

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

export type ChatSubmissionResult =
  | {
      status: "completed";
      response: ChatResponseData;
      replayed: boolean;
    }
  | {
      status: "in_progress";
      submissionId: string;
      conversationId: string;
    }
  | {
      status: "incomplete";
      submissionId?: string;
      conversationId?: string;
    };
