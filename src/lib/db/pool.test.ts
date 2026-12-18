import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const poolConstructor = vi.hoisted(() => vi.fn());

vi.mock("pg", () => ({ Pool: poolConstructor }));

import { Pool } from "pg";
import { getPool } from "./pool";

describe("getPool", () => {
  beforeEach(() => {
    Reflect.deleteProperty(globalThis, "routeBookPool");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "postgres://routebook@example.invalid/routebook");
    vi.stubEnv("DATABASE_SSL_CA", "-----BEGIN CERTIFICATE-----\ncertificate\n-----END CERTIFICATE-----");
    vi.mocked(Pool).mockClear();
  });

  afterEach(() => {
    Reflect.deleteProperty(globalThis, "routeBookPool");
    vi.unstubAllEnvs();
  });

  it("uses the supplied CA with certificate verification enabled in production", () => {
    getPool();

    expect(Pool).toHaveBeenCalledWith({
      connectionString: "postgres://routebook@example.invalid/routebook",
      max: 1,
      ssl: {
        rejectUnauthorized: true,
        ca: "-----BEGIN CERTIFICATE-----\ncertificate\n-----END CERTIFICATE-----",
      },
    });
  });

  it("refuses production connections without the database CA certificate", () => {
    vi.stubEnv("DATABASE_SSL_CA", "");

    expect(() => getPool()).toThrow(
      "DATABASE_SSL_CA is required for verified PostgreSQL TLS in production.",
    );
    expect(Pool).not.toHaveBeenCalled();
  });

  it("does not enable TLS for local development", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DATABASE_SSL_CA", "");

    getPool();

    expect(Pool).toHaveBeenCalledWith({
      connectionString: "postgres://routebook@example.invalid/routebook",
      max: 1,
      ssl: undefined,
    });
  });
});
