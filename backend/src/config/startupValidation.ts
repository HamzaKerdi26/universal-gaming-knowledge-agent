import { env } from "./env";
import { isIP } from "node:net";

function ipv6Groups(hostname: string): number[] | undefined {
  let address = hostname.replace(/^\[|\]$/g, "");
  if (isIP(address) !== 6) return undefined;

  if (address.includes(".")) {
    const lastColon = address.lastIndexOf(":");
    const ipv4Address = address.slice(lastColon + 1);
    if (isIP(ipv4Address) !== 4) return undefined;
    const octets = ipv4Address.split(".").map(Number);
    const upperGroup = ((octets[0] << 8) | octets[1]).toString(16);
    const lowerGroup = ((octets[2] << 8) | octets[3]).toString(16);
    address = `${address.slice(0, lastColon + 1)}${upperGroup}:${lowerGroup}`;
  }

  const sections = address.split("::");
  if (sections.length > 2) return undefined;
  const left = sections[0] ? sections[0].split(":") : [];
  const right =
    sections.length === 2 && sections[1] ? sections[1].split(":") : [];
  const missingGroups = 8 - left.length - right.length;
  if (
    (sections.length === 1 && missingGroups !== 0) ||
    (sections.length === 2 && missingGroups < 1)
  ) {
    return undefined;
  }

  const groups = [
    ...left,
    ...Array(missingGroups).fill("0"),
    ...right,
  ];
  if (
    groups.length !== 8 ||
    groups.some((group) => !/^[\da-f]{1,4}$/i.test(group))
  ) {
    return undefined;
  }
  return groups.map((group) => Number.parseInt(group, 16));
}

function isUnsafeMappedIpv4(hostname: string): boolean {
  const groups = ipv6Groups(hostname);
  if (
    !groups ||
    groups.slice(0, 5).some((group) => group !== 0) ||
    groups[5] !== 0xffff
  ) {
    return false;
  }

  const firstIpv4Octet = groups[6] >> 8;
  const isUnspecifiedIpv4 = groups[6] === 0 && groups[7] === 0;
  return firstIpv4Octet === 127 || isUnspecifiedIpv4;
}

export function validateStartupConfig(config: typeof env = env): void {
  const validNodeEnvironments = ["development", "test", "production"];
  if (!config.nodeEnvWasExplicitlySet) {
    throw new Error(
      "NODE_ENV must be explicitly set; use npm run dev for local development."
    );
  }
  if (!validNodeEnvironments.includes(config.nodeEnv)) {
    throw new Error("NODE_ENV must be development, test, or production.");
  }
  if (config.isProduction !== (config.nodeEnv === "production")) {
    throw new Error("NODE_ENV and production mode configuration do not match.");
  }
  if (
    process.env.npm_lifecycle_event === "start" &&
    config.nodeEnv !== "production"
  ) {
    throw new Error("NODE_ENV must be production when starting the production server.");
  }

  if (!Number.isSafeInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  if (config.isProduction && config.host !== "127.0.0.1") {
    throw new Error("HOST must be 127.0.0.1 in production so the API remains behind the local reverse proxy.");
  }
  if (!config.databaseUrl.trim()) {
    throw new Error("DATABASE_URL must be configured.");
  }
  if (!config.auth.jwtSecret || config.auth.jwtSecret.trim().length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters.");
  }
  if (config.isProduction && isPlaceholderJwtSecret(config.auth.jwtSecret)) {
    throw new Error("JWT_SECRET must not use a known example or placeholder value.");
  }

  if (!Number.isSafeInteger(config.auth.jwtExpiresInSeconds) || config.auth.jwtExpiresInSeconds <= 0) {
    throw new Error("JWT_EXPIRES_IN_SECONDS must be a positive integer.");
  }

  if (config.cors.allowedOrigins.includes("*")) {
    throw new Error("FRONTEND_ORIGINS must list explicit origins; wildcard origins are not allowed.");
  }

  if (config.isProduction && config.cors.allowedOrigins.length === 0) {
    throw new Error("FRONTEND_ORIGINS must be configured in production.");
  }

  for (const origin of config.cors.allowedOrigins) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error("FRONTEND_ORIGINS contains an invalid origin.");
    }
    const protocolIsAllowed = config.isProduction
      ? parsed.protocol === "https:"
      : parsed.protocol === "http:" || parsed.protocol === "https:";
    if (!protocolIsAllowed || parsed.origin !== origin) {
      throw new Error(
        config.isProduction
          ? "FRONTEND_ORIGINS must contain only HTTPS origins without paths."
          : "FRONTEND_ORIGINS must contain only HTTP(S) origins without paths."
      );
    }
  }

  // --- Production-only validation for external service configuration ---
  if (config.isProduction) {
    if (config.ai.provider !== "gemini") {
      throw new Error("AI_PROVIDER must be gemini in production.");
    }
    if (config.embedding.provider !== "gemini") {
      throw new Error("EMBEDDING_PROVIDER must be gemini in production.");
    }

    // Gemini is the required AI provider for chat and embeddings.
    if (
      (config.ai.provider === "gemini" || config.embedding.provider === "gemini") &&
      !config.ai.geminiApiKey?.trim()
    ) {
      throw new Error(
        "GEMINI_API_KEY must be configured in production when the AI or embedding provider is Gemini."
      );
    }

    if (!config.vector.qdrantApiKey?.trim()) {
      throw new Error("QDRANT_API_KEY must be configured in production.");
    }

    let qdrantUrl: URL;
    try {
      qdrantUrl = new URL(config.vector.qdrantUrl);
    } catch {
      throw new Error("QDRANT_URL is not a valid URL.");
    }

    const hostname = qdrantUrl.hostname
      .toLowerCase()
      .replace(/^\[|\]$/g, "")
      .replace(/\.$/, "");
    const isLocalQdrantEndpoint =
      qdrantUrl.protocol === "http:" &&
      qdrantUrl.hostname === "127.0.0.1" &&
      qdrantUrl.port === "6333" &&
      !qdrantUrl.username &&
      !qdrantUrl.password &&
      qdrantUrl.pathname === "/" &&
      !qdrantUrl.search &&
      !qdrantUrl.hash;
    const isLoopbackOrUnspecified =
      hostname === "localhost" ||
      hostname === "0.0.0.0" ||
      hostname === "::" ||
      hostname === "::1" ||
      (isIP(hostname) === 4 && Number(hostname.split(".")[0]) === 127) ||
      isUnsafeMappedIpv4(hostname);

    if (isLoopbackOrUnspecified && !isLocalQdrantEndpoint) {
      throw new Error(
        "QDRANT_URL must use http://127.0.0.1:6333 for local production Qdrant or a remote HTTPS endpoint."
      );
    }

    if (!isLocalQdrantEndpoint && qdrantUrl.protocol !== "https:") {
      throw new Error(
        "QDRANT_URL must use HTTPS in production unless it is http://127.0.0.1:6333."
      );
    }
  }

  const rateLimits = [
    config.rateLimit.windowMs,
    config.rateLimit.authRegisterLimit,
    config.rateLimit.authLoginLimit,
    config.rateLimit.chatLimit,
    config.rateLimit.ragIngestLimit,
    config.rateLimit.sourceImportLimit,
    config.rateLimit.ragSearchLimit,
    config.rateLimit.sourceSearchLimit,
  ];
  if (rateLimits.some((value) => !Number.isSafeInteger(value) || value <= 0)) {
    throw new Error("Rate-limit settings must be positive integers.");
  }
}

function isPlaceholderJwtSecret(secret: string): boolean {
  const normalized = secret.trim().toLowerCase();
  return new Set([
    "replace-with-a-random-secret-of-at-least-32-characters",
    "your-jwt-secret",
    "your-secret-key",
    "change-me",
    "changeme",
    "placeholder",
    "example",
  ]).has(normalized);
}