const mockSendMessage = jest.fn();

jest.mock("dotenv", () => ({
  __esModule: true,
  default: { config: jest.fn() },
}));

jest.mock("../src/services/chat.service", () => ({
  chatService: { sendMessage: (...args: unknown[]) => mockSendMessage(...args) },
}));

import request from "supertest";
import { createApp } from "../src/app";

describe("chat transport headers and authentication", () => {
  const app = createApp();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("allows Idempotency-Key in CORS preflight responses", async () => {
    const response = await request(app)
      .options("/api/chat")
      .set("Origin", "http://localhost:5173")
      .set("Access-Control-Request-Method", "POST")
      .set(
        "Access-Control-Request-Headers",
        "content-type,authorization,idempotency-key"
      );

    expect(response.status).toBe(204);
    expect(response.headers["access-control-allow-headers"].toLowerCase()).toContain(
      "idempotency-key"
    );
  });

  it("rejects unauthenticated JSON and SSE requests before chat service execution", async () => {
    const jsonResponse = await request(app)
      .post("/api/chat")
      .set("Idempotency-Key", "30000000-0000-4000-8000-000000000001")
      .send({ message: "Hello" });
    const streamResponse = await request(app)
      .post("/api/chat/stream")
      .set("Idempotency-Key", "30000000-0000-4000-8000-000000000002")
      .send({ message: "Hello" });

    expect(jsonResponse.status).toBe(401);
    expect(streamResponse.status).toBe(401);
    expect(mockSendMessage).not.toHaveBeenCalled();
  });
});
