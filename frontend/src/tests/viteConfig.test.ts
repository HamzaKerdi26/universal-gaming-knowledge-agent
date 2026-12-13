import { validateApiBaseUrl } from "../../vite.config";

describe("production VITE_API_BASE_URL validation", () => {
  it("rejects a missing or empty URL", () => {
    expect(() => validateApiBaseUrl(undefined)).toThrow(/requires VITE_API_BASE_URL/);
    expect(() => validateApiBaseUrl("  ")).toThrow(/requires VITE_API_BASE_URL/);
  });

  it("rejects malformed URLs", () => {
    expect(() => validateApiBaseUrl("not a URL")).toThrow(/valid absolute http\(s\) URL/);
  });

  it("rejects unsupported protocols", () => {
    expect(() => validateApiBaseUrl("ftp://api.example.test")).toThrow(/must use http or https/);
  });

  it("rejects URLs without the required /api suffix", () => {
    expect(() => validateApiBaseUrl("https://api.example.test")).toThrow(/must end in \/api/);
  });

  it.each([
    "http://localhost:5000/api",
    "https://127.0.0.1/api",
    "http://127.40.2.3:5000/api",
    "https://[::1]:5000/api",
    "http://[0:0:0:0:0:0:0:1]:5000/api",
    "http://0.0.0.0:5000/api",
    "http://[::]:5000/api",
    "http://[::ffff:127.0.0.1]:5000/api",
    "http://[::ffff:7f00:1]:5000/api",
    "http://[::ffff:127.40.2.3]:5000/api",
    "http://[::ffff:127.255.255.255]:5000/api",
    "http://[::ffff:0.0.0.0]:5000/api",
    "http://[::ffff:0:0]:5000/api",
  ])("rejects local URL %s", (url) => {
    expect(() => validateApiBaseUrl(url)).toThrow(/must not point to localhost/);
  });

  it.each([
    "https://api.example.test/api",
    "https://[::ffff:808:808]/api",
  ])("accepts valid remote URL %s", (url) => {
    expect(() => validateApiBaseUrl(url)).not.toThrow();
  });

  it.each([
    "http://api.example.test:5000/api",
    "http://[::ffff:8.8.8.8]/api",
  ])("rejects insecure production URL %s", (url) => {
    expect(() => validateApiBaseUrl(url)).toThrow(/must use HTTPS in production/);
  });

  it("allows localhost HTTP when validating a development URL", () => {
    expect(() =>
      validateApiBaseUrl("http://localhost:5000/api", false),
    ).not.toThrow();
  });
});
