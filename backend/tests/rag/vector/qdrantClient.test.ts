jest.mock("@qdrant/js-client-rest", () => ({
  QdrantClient: jest.fn().mockImplementation((options: object) => ({ options })),
}));

jest.mock("../../../src/config/env", () => ({
  env: {
    vector: {
      qdrantUrl: "https://qdrant.example.test:6333",
      qdrantApiKey: "test-only-qdrant-api-key",
    },
  },
}));

import { QdrantClient } from "@qdrant/js-client-rest";
import {
  getQdrantClient,
  setQdrantClientForTesting,
} from "../../../src/rag/vector/qdrantClient";

describe("getQdrantClient", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setQdrantClientForTesting(null);
  });

  it("initializes the Qdrant client with the configured API key", () => {
    getQdrantClient();

    expect(QdrantClient).toHaveBeenCalledWith({
      url: "https://qdrant.example.test:6333",
      apiKey: "test-only-qdrant-api-key",
      timeout: 8,
    });
  });
});
