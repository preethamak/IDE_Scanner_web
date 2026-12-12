import { afterEach, expect, it, vi } from "vitest";
import { readMarketplaceText } from "@/lib/marketplaceText";

afterEach(() => vi.unstubAllGlobals());

it("follows the Open VSX CDN and rejects redirects outside marketplace hosts", async () => {
  const initial = new URL("https://open-vsx.org/api/example/tool/1.0.0/file/readme.md");
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.redirect("https://openvsx.eclipsecontent.org/example/tool/1.0.0/readme.md"))
    .mockResolvedValueOnce(new Response("# Exact release documentation"))
    .mockResolvedValueOnce(Response.redirect("https://other.example/readme"));
  vi.stubGlobal("fetch", fetch);
  await expect(readMarketplaceText(initial, 256)).resolves.toBe("# Exact release documentation");
  await expect(readMarketplaceText(initial, 256)).resolves.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("discards an oversized response even when there is no content length", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("too much text")));
  await expect(readMarketplaceText(new URL("https://open-vsx.org/readme"), 5)).resolves.toBeNull();
});
