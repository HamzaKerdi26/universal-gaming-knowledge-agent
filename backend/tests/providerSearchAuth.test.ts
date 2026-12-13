import request from "supertest";
import { createApp } from "../src/app";

const app = createApp();

describe("provider-backed search routes", () => {
  it("requires authentication before RAG search can request an embedding", async () => {
    const response = await request(app)
      .post("/api/rag/search")
      .send({ query: "Elden Ring combat" });

    expect(response.status).toBe(401);
  });

  it("requires authentication before a data-source search can call its provider", async () => {
    const response = await request(app).get(
      "/api/sources/wikipedia/search?q=Elden%20Ring",
    );

    expect(response.status).toBe(401);
  });

  it("keeps the local source registry listing public", async () => {
    const response = await request(app).get("/api/sources");

    expect(response.status).toBe(200);
  });
});
