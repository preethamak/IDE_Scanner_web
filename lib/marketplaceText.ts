import { isTrustedExtensionIconUrl } from "@/lib/extensionIconUrl";

const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

export async function readMarketplaceText(url: URL, maxBytes: number) {
  const signal = AbortSignal.timeout(3500);
  for (let redirects = 0; redirects <= 2; redirects += 1) {
    if (!isTrustedExtensionIconUrl(url) || url.username || url.password || url.port) return null;
    const response = await fetch(url, { redirect: "manual", signal });
    if (REDIRECT_STATUSES.includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) return null;
      url = new URL(location, url);
      continue;
    }
    if (!response.ok || !response.body) return null;
    const contentType = response.headers.get("content-type")?.split(";")[0];
    if (contentType === "text/html" || Number(response.headers.get("content-length")) > maxBytes) {
      await response.body.cancel();
      return null;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let content = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return content + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      content += decoder.decode(value, { stream: true });
    }
  }
  return null;
}
