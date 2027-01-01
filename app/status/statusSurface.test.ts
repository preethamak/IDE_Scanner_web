import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
describe("public status surface", () => {
  it("uses real aggregated service health", () => {
    const page = read("./page.tsx");
    expect(page).toContain("getPublicStatus");
    expect(page).toContain("status.services.map");
    expect(page).toContain("<small>{service.detail}</small>");
    expect(page).toContain("status.incidents.map");
    expect(page).toContain('href="/api/status"');
  });
  it("keeps status in server-rendered HTML and has an honest error state", () => {
    expect(existsSync(new URL("./loading.tsx", import.meta.url))).toBe(false);
    expect(read("./page.tsx")).toContain("An unavailable signal is shown as unknown.");
    expect(read("./error.tsx")).toContain("This is not reported as");
  });
  it("uses a warm light motion-safe design", () => {
    const css = read("./status.module.css");
    expect(css).toContain("#f4dce6");
    expect(css).not.toContain("#2f6fdd");
    expect(css).toContain("prefers-reduced-motion");
  });
});
