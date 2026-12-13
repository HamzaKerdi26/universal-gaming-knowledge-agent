import express from "express";
import request from "supertest";
import { env } from "../src/config/env";
import { createApp } from "../src/app";
import { createRateLimiter } from "../src/middleware/rateLimits";

describe("Caddy proxy trust", () => {
  const originalProductionMode = env.isProduction;

  afterEach(() => {
    env.isProduction = originalProductionMode;
  });

  it("does not enable proxy trust outside production", () => {
    env.isProduction = false;

    expect(createApp().get("trust proxy")).toBe(false);
  });

  it("trusts only the loopback Caddy proxy in production", () => {
    env.isProduction = true;

    expect(createApp().get("trust proxy")).toBe("127.0.0.1");
  });

  it("uses the forwarded client IP for rate limiting behind the trusted proxy", async () => {
    env.isProduction = true;
    const app = express();
    app.set("trust proxy", createApp().get("trust proxy"));
    app.get("/", createRateLimiter({ limit: 1 }), (_req, res) => res.sendStatus(200));

    const clientOne = "203.0.113.10";
    const clientTwo = "203.0.113.11";
    expect((await request(app).get("/").set("X-Forwarded-For", clientOne)).status).toBe(200);
    expect((await request(app).get("/").set("X-Forwarded-For", clientOne)).status).toBe(429);
    expect((await request(app).get("/").set("X-Forwarded-For", clientTwo)).status).toBe(200);
  });
});
