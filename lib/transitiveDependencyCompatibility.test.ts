import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const fromProject = createRequire(import.meta.url);

describe("critical transitive dependencies remain compatible with their existing callers", () => {
  it("keeps ordinary process arguments intact through ESLint's cross-spawn dependency", () => {
    const fromEslint = createRequire(fromProject.resolve("eslint/package.json"));
    const spawn = fromEslint("cross-spawn");
    const result = spawn.sync(process.execPath, ["-e", "process.stdout.write(process.argv[1])", "fixture argument with spaces"], { encoding: "utf8" });
    expect(result.error ?? null).toBeNull();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("fixture argument with spaces");
  });

  it("keeps IPv4 and IPv6 trust subnets distinct through Express's proxy-addr dependency", () => {
    const fromExpress = createRequire(fromProject.resolve("express/package.json"));
    const proxyAddr = fromExpress("proxy-addr");
    const ipv6 = proxyAddr.compile("::/1");
    expect(ipv6("2001:db8::1")).toBe(true);
    expect(ipv6("203.0.113.25")).toBe(false);
    const mapped = proxyAddr.compile("::ffff:10.0.0.0/104");
    expect(mapped("10.1.2.3")).toBe(true);
    expect(mapped("203.0.113.25")).toBe(false);
  });
});
