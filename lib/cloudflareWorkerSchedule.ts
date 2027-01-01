import { freshScanDispatchBlocked } from "./freshScanDispatchGuard";
import { runScheduledScanMaintenance } from "./cloudflareScheduledScan";
import { reconcileCloudflareBadgeHealth } from "./cloudflareBadgeHealth";
import { deliverCloudflareNotifications } from "./cloudflareNotificationQueue";
import { publishScheduledPosts } from "./admin/publishingWorker";
import { evaluateAdminHealth } from "./admin/healthWorker";
import { cleanupAnalytics } from "./admin/retention";
import type { PrivateDatabase } from "./cloudflarePrivate";

type WorkerScheduleEnvironment = Record<string, unknown> & {
  ABSCISSA_REGISTRY?: D1Database;
  ABSCISSA_SCAN_DATA?: D1Database;
};

// The actual Worker scheduled handler is exported separately so its orchestration
// can be exercised without the generated OpenNext Worker or live bindings.
export async function runCloudflareWorkerSchedule(
  controller: { scheduledTime: number; cron?: string },
  env: WorkerScheduleEnvironment,
): Promise<void> {
  // Fresh staging's physical bindings and notification/publishing destinations
  // are not authorized or rehearsed for ANY scheduled task. Quarantine the
  // entire handler before choosing a binding, mutating data or sending work.
  if (freshScanDispatchBlocked(env)) return;
  const scanData = env.ABSCISSA_SCAN_DATA || env.ABSCISSA_REGISTRY;
  if (!scanData) return;
  const notificationEncryptionKey = typeof env.MONITORING_ENCRYPTION_KEY === "string" ? env.MONITORING_ENCRYPTION_KEY : "";
  if (controller.cron === "*/5 * * * *") {
    await runScheduledScanMaintenance(env, scanData as unknown as PrivateDatabase, new Date(controller.scheduledTime));
    try {
      await deliverCloudflareNotifications(scanData as unknown as PrivateDatabase, undefined, undefined, notificationEncryptionKey);
    } catch {
      console.error("[scheduled-notifications] delivery failed or encryption unavailable");
    }
    try { await publishScheduledPosts(scanData as unknown as PrivateDatabase, env); } catch { console.error("[admin-publishing] scheduled operation failed"); }
    try { await evaluateAdminHealth(scanData as unknown as PrivateDatabase, env); } catch { console.error("[admin-health] evaluation failed"); }
    return;
  }
  try { await cleanupAnalytics(scanData as unknown as PrivateDatabase); }
  catch { console.error("[scheduled-analytics] retention cleanup failed"); }
  try { await reconcileCloudflareBadgeHealth(scanData, undefined, notificationEncryptionKey); }
  catch { throw new Error("[scheduled-badge-health] reconciliation failed"); }
}
