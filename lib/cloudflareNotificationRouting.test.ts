import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
import { deliverCloudflareNotifications } from "./cloudflareNotificationQueue";

const notificationKey = "fake-routing-test-key";

type SqlValue = string | number | null;
type Statement = {
  run: (...args: SqlValue[]) => unknown;
  all: (...args: SqlValue[]) => unknown[];
  get: (...args: SqlValue[]) => unknown;
};
type Sqlite = { exec: (sql: string) => void; prepare: (sql: string) => Statement; close: () => void };
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Sqlite };

afterEach(() => vi.unstubAllGlobals());

it("leaves email and Jira for authenticated delivery without blocking a due webhook", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec(`CREATE TABLE app_notification_deliveries (
      id TEXT PRIMARY KEY, kind TEXT, target TEXT, payload_json TEXT, attempts INTEGER,
      status TEXT, next_attempt_at TEXT, created_at TEXT, delivered_at TEXT, last_error TEXT
    )`);
    const add = sqlite.prepare("INSERT INTO app_notification_deliveries VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)");
    const due = "2026-12-13T05:00:00.000Z";
    const now = "2026-12-13T06:00:00.000Z";
    add.run("jira", "jira_cloud", '{"site":"https://example.atlassian.net"}', "{}", 2, "failed", due, due);
    add.run("legacy", "generic_webhook", "https://sink.example.test/legacy", '{"provider":"jira_cloud"}', 0, "pending", due, due);
    for (let n = 0; n < 50; n++)
      add.run(`email-${n}`, "email_resend", "test@example.test", "{}", 0, "pending", due, due);
    add.run("webhook", "generic_webhook", "https://sink.example.test/webhook", "{}", 0, "pending", due, now);
    const db = {
      prepare(query: string) {
        const statement = sqlite.prepare(query);
        return { bind: (...args: SqlValue[]) => ({
          all: async () => ({ results: statement.all(...args) }),
          run: async () => statement.run(...args),
        }) };
      },
    };
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    const state = sqlite.prepare("SELECT status, attempts FROM app_notification_deliveries WHERE id=?");

    await expect(deliverCloudflareNotifications(db as never, now, undefined, notificationKey)).resolves.toEqual({
      attempted: 1, sent: 1, failed: 0, dead_lettered: 0, deferred: 0,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith("https://sink.example.test/webhook", expect.any(Object));
    expect(state.get("jira")).toMatchObject({ status: "failed", attempts: 2 });
    expect(state.get("legacy")).toMatchObject({ status: "pending", attempts: 0 });
    expect(state.get("email-0")).toMatchObject({ status: "pending", attempts: 0 });
    expect(state.get("webhook")).toMatchObject({ status: "sent", attempts: 1 });

    const authenticatedRequest = vi.fn(() => ({
      destination: "https://sink.example.test/authenticated", payload: {}, headers: {},
    }));
    await expect(deliverCloudflareNotifications(db as never, now, authenticatedRequest, notificationKey)).resolves.toMatchObject({ sent: 50, failed: 0 });
    expect(authenticatedRequest).toHaveBeenCalledWith("jira_cloud", '{"site":"https://example.atlassian.net"}', {});
    expect(authenticatedRequest).toHaveBeenCalledWith("email_resend", "test@example.test", {});
    const sent = sqlite.prepare("SELECT COUNT(*) AS count FROM app_notification_deliveries WHERE status='sent'");
    expect(sent.get()).toMatchObject({ count: 51 });
  } finally {
    sqlite.close();
  }
});
