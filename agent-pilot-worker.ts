import { agentRoute, configuration } from "./lib/agent/edge";

// An isolated real relying site using the exact same authentication and
// account code as Abscissa. No human secrets, Next backend or production bindings.
const host = "agent-pilot.abscissa.dev";
const base = "https://" + host;
const headers = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
export default {
  async fetch(request: Request, env: Record<string, unknown>): Promise<Response> {
    const url = new URL(request.url);
    if (url.origin !== base) return new Response(null, { status: 404, headers });
    if (request.method === "GET" && url.pathname === "/robots.txt")
      return new Response("User-agent: *\nDisallow: /\n", { headers });
    if (request.method === "GET" && ["/", "/account"].includes(url.pathname)) {
      const ready = !!configuration(env, base);
      return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Agent beta · Abscissa</title><style>body{margin:0;background:#10171d;color:#eaf0f4;font:16px/1.6 system-ui}main{max-width:620px;margin:12vh auto;padding:32px}h1{letter-spacing:-.04em;font-size:44px;line-height:1.1}p{color:#b1c4cf}a{display:inline-block;border:1px solid #6c97ac;color:#fff;padding:10px 18px;border-radius:5px;text-decoration:none}a:focus-visible{outline:3px solid #8be2ff}</style><main><p>GuardRails by Abscissa · Private beta test</p><h1>Agent reading list</h1><p>Test a disposable agent identity by saving a public investigation and returning later. No human accounts, team data or scans are available here.</p>${url.searchParams.has("error") ? '<p role="alert">Agent sign-in could not be completed. Try again.</p>' : ""}${ready ? '<a href="/auth/agent/start">Continue with Agent</a>' : '<p role="status">Hosted authentication is not active yet.</p>'}</main></html>`, { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
    }
    const agent = await agentRoute(request, env);
    if (agent) return agent;
    if (request.method === "GET" && url.pathname === "/workspace")
      return new Response(null, { status: 303, headers: { ...headers, Location: base + "/account" } });
    if (request.method === "GET" && /^\/research\/(nx-console-18-95-0|solidity-pro)$/.test(url.pathname))
      return new Response(null, { status: 303, headers: { ...headers, Location: "https://abscissa.dev" + url.pathname } });
    return new Response(null, { status: 404, headers });
  },
};
