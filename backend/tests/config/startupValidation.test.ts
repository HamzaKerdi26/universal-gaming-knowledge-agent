import { env } from "../../src/config/env";
import { validateStartupConfig } from "../../src/config/startupValidation";

const validProductionConfig = {
  ...env,
  port: 5000,
  host: "127.0.0.1",
  nodeEnv: "production",
  nodeEnvWasExplicitlySet: true,
  isProduction: true,
  databaseUrl: "postgresql://test:test@db.example.test:5432/uga",
  auth: {
    ...env.auth,
    jwtSecret: "a-valid-random-production-secret-with-more-than-32-characters",
    jwtExpiresInSeconds: 3600,
  },
  cors: { allowedOrigins: ["https://frontend.example.test"] },
  ai: { ...env.ai, provider: "gemini", geminiApiKey: "test-only-key" },
  embedding: { ...env.embedding, provider: "gemini" },
  vector: {
    ...env.vector,
    qdrantUrl: "https://qdrant.example.test:6333",
    qdrantApiKey: "test-only-qdrant-api-key",
  },
};

describe("validateStartupConfig production environment", () => {
  it("rejects a missing NODE_ENV instead of treating it as production-ready", () => {
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        nodeEnv: "development",
        nodeEnvWasExplicitlySet: false,
        isProduction: false,
      })
    ).toThrow(/NODE_ENV must be explicitly set/);
  });

  it("rejects invalid NODE_ENV values", () => {
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        nodeEnv: "prod",
        isProduction: false,
      })
    ).toThrow(/NODE_ENV must be development, test, or production/);
  });

  it("rejects a production npm start unless NODE_ENV is production", () => {
    const previousLifecycle = process.env.npm_lifecycle_event;
    process.env.npm_lifecycle_event = "start";
    try {
      expect(() =>
        validateStartupConfig({
          ...validProductionConfig,
          nodeEnv: "development",
          isProduction: false,
        })
      ).toThrow(/NODE_ENV must be production when starting/);
    } finally {
      if (previousLifecycle === undefined) delete process.env.npm_lifecycle_event;
      else process.env.npm_lifecycle_event = previousLifecycle;
    }
  });

  it.each(["development", "test"])("continues to accept %s configuration", (nodeEnv) => {
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        nodeEnv,
        nodeEnvWasExplicitlySet: true,
        isProduction: false,
        cors: { allowedOrigins: ["http://localhost:5173"] },
        vector: {
          ...env.vector,
          qdrantUrl: "http://localhost:6333",
          qdrantApiKey: undefined,
        },
      })
    ).not.toThrow();
  });

  it("rejects the production template JWT placeholder without echoing it", () => {
    const placeholder =
      "replace-with-a-random-secret-of-at-least-32-characters";
    let errorMessage = "";
    try {
      validateStartupConfig({
        ...validProductionConfig,
        auth: { ...validProductionConfig.auth, jwtSecret: placeholder },
      });
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : "";
    }

    expect(errorMessage).toMatch(/known example or placeholder/);
    expect(errorMessage).not.toContain(placeholder);
  });

  it("accepts a valid production JWT secret", () => {
    expect(() => validateStartupConfig(validProductionConfig)).not.toThrow();
  });

  it("requires HTTPS production origins while continuing to allow development HTTP origins", () => {
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        cors: { allowedOrigins: ["http://frontend.example.test"] },
      })
    ).toThrow(/FRONTEND_ORIGINS must contain only HTTPS/);

    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        cors: { allowedOrigins: ["*"] },
      })
    ).toThrow(/wildcard origins are not allowed/);

    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        nodeEnv: "development",
        isProduction: false,
        cors: { allowedOrigins: ["http://localhost:5173"] },
      })
    ).not.toThrow();
  });

  it("rejects invalid ports, blank database URLs, and whitespace-only JWT secrets", () => {
    expect(() =>
      validateStartupConfig({ ...validProductionConfig, port: 0 })
    ).toThrow(/PORT must be an integer/);
    expect(() =>
      validateStartupConfig({ ...validProductionConfig, databaseUrl: "  " })
    ).toThrow(/DATABASE_URL must be configured/);
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        auth: { ...validProductionConfig.auth, jwtSecret: " ".repeat(40) },
      })
    ).toThrow(/JWT_SECRET/);
  });

  it("requires production to bind only to the loopback interface", () => {
    expect(() =>
      validateStartupConfig({ ...validProductionConfig, host: "0.0.0.0" })
    ).toThrow(/HOST must be 127\.0\.0\.1 in production/);
    expect(() => validateStartupConfig(validProductionConfig)).not.toThrow();
  });

  it("defaults production to loopback and preserves the development bind default", () => {
    const previousNodeEnv = process.env.NODE_ENV;
    const previousHost = process.env.HOST;
    try {
      process.env.HOST = "";
      process.env.NODE_ENV = "development";
      jest.isolateModules(() => {
        const { env: developmentEnv } = require("../../src/config/env") as typeof import("../../src/config/env");
        expect(developmentEnv.host).toBeUndefined();
      });

      process.env.HOST = "127.0.0.1";
      jest.isolateModules(() => {
        const { env: configuredEnv } = require("../../src/config/env") as typeof import("../../src/config/env");
        expect(configuredEnv.host).toBe("127.0.0.1");
      });

      process.env.HOST = "";
      process.env.NODE_ENV = "production";
      jest.isolateModules(() => {
        const { env: productionEnv } = require("../../src/config/env") as typeof import("../../src/config/env");
        expect(productionEnv.host).toBe("127.0.0.1");
      });
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
      if (previousHost === undefined) delete process.env.HOST;
      else process.env.HOST = previousHost;
    }
  });

  it("rejects malformed PORT environment values", () => {
    const previousPort = process.env.PORT;
    process.env.PORT = "5000invalid";
    try {
      jest.isolateModules(() => {
        const { env: isolatedEnv } = require("../../src/config/env") as typeof import("../../src/config/env");
        const { validateStartupConfig: validate } = require("../../src/config/startupValidation") as typeof import("../../src/config/startupValidation");

        expect(Number.isNaN(isolatedEnv.port)).toBe(true);
        expect(() => validate(isolatedEnv)).toThrow(/PORT must be an integer/);
      });
    } finally {
      if (previousPort === undefined) delete process.env.PORT;
      else process.env.PORT = previousPort;
    }
  });

  it("rejects unsupported production AI providers and blank Gemini keys", () => {
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        ai: { ...validProductionConfig.ai, provider: "unsupported" },
      })
    ).toThrow(/AI_PROVIDER must be gemini/);
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        ai: { ...validProductionConfig.ai, geminiApiKey: "   " },
      })
    ).toThrow(/GEMINI_API_KEY/);

    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        embedding: { ...validProductionConfig.embedding, provider: "unsupported" },
      })
    ).toThrow(/EMBEDDING_PROVIDER must be gemini/);
  });

  it("preserves development use of the example JWT placeholder", () => {
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        nodeEnv: "development",
        nodeEnvWasExplicitlySet: true,
        isProduction: false,
        auth: {
          ...validProductionConfig.auth,
          jwtSecret: "replace-with-a-random-secret-of-at-least-32-characters",
        },
        cors: { allowedOrigins: ["http://localhost:5173"] },
        vector: {
          ...env.vector,
          qdrantUrl: "http://localhost:6333",
          qdrantApiKey: undefined,
        },
      })
    ).not.toThrow();
  });
});

describe("validateStartupConfig Qdrant API key", () => {
  it("rejects a missing production API key", () => {
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        vector: { ...validProductionConfig.vector, qdrantApiKey: undefined },
      })
    ).toThrow(/QDRANT_API_KEY must be configured in production/);
  });

  it("rejects a blank production API key", () => {
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        vector: { ...validProductionConfig.vector, qdrantApiKey: "  " },
      })
    ).toThrow(/QDRANT_API_KEY must be configured in production/);
  });

  it("accepts a configured production API key", () => {
    expect(() => validateStartupConfig(validProductionConfig)).not.toThrow();
  });
});

describe("validateStartupConfig Qdrant URL", () => {
  it("accepts the exact local HTTP endpoint while retaining production API-key validation", () => {
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        vector: {
          ...validProductionConfig.vector,
          qdrantUrl: "http://127.0.0.1:6333",
        },
      })
    ).not.toThrow();
  });

  it.each([
    "https://qdrant.example.test:6333",
    "https://[::ffff:8.8.8.8]:6333",
    "https://[::ffff:808:808]:6333",
  ])(
    "accepts a remote %s endpoint",
    (qdrantUrl) => {
      expect(() =>
        validateStartupConfig({
          ...validProductionConfig,
          vector: { ...validProductionConfig.vector, qdrantUrl },
        })
      ).not.toThrow();
    }
  );

  it("rejects HTTP even when the production Qdrant host is remote", () => {
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        vector: {
          ...validProductionConfig.vector,
          qdrantUrl: "http://qdrant.example.test:6333",
        },
      })
    ).toThrow(/QDRANT_URL must use HTTPS in production/);
  });

  it.each([
    "http://localhost:6333",
    "http://127.0.0.1:6334",
    "http://127.0.0.1:6333/collections",
    "https://127.0.0.1:6333",
    "http://[::1]:6333",
    "ftp://qdrant.example.test:6333",
    "file://qdrant.example.test",
    "https://localhost:6333",
    "https://127.0.0.1:6333",
    "https://127.20.30.40:6333",
    "https://[::1]:6333",
    "https://[0:0:0:0:0:0:0:1]:6333",
    "https://0.0.0.0:6333",
    "https://[::]:6333",
    "https://[::ffff:127.0.0.1]:6333",
    "https://[::ffff:7f00:1]:6333",
    "https://[::ffff:127.20.30.40]:6333",
    "https://[::ffff:127.255.255.255]:6333",
    "https://[::ffff:0.0.0.0]:6333",
    "https://[::ffff:0:0]:6333",
  ])("rejects unsafe production Qdrant URL %s", (qdrantUrl) => {
    expect(() =>
      validateStartupConfig({
        ...validProductionConfig,
        vector: { ...validProductionConfig.vector, qdrantUrl },
      })
    ).toThrow(/QDRANT_URL/);
  });
});
