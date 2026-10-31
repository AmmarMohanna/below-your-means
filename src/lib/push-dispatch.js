import { getPushAuthVersion, getPushConfig } from './push-config.js';
import { sendWebPush } from './web-push.js';

const LEASE_MS = 60000;
// Keep database operations and provider requests below the free-plan request limit.
const MAX_DELIVERIES = 8;
const CONCURRENCY = 4;
const MAX_ATTEMPTS = 6;
const HISTORY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const RETRYABLE_SQL = '(last_status IS NULL OR last_status IN (0, 408, 425, 429) OR last_status >= 500)';

function isRetryable(status) {
  return status === 0 || [408, 425, 429].includes(status) || status >= 500;
}

function retryDelayMs(attempts, retryAfterSeconds) {
  const backoff = Math.min(60 * 2 ** Math.min(Math.max(attempts - 1, 0), 10), 3600);
  const requested = Number.isFinite(retryAfterSeconds) ? Math.max(0, Math.min(retryAfterSeconds, 86400)) : 0;
  return Math.max(backoff, requested) * 1000;
}

/** Run from the scheduled Worker. A database lease protects each device/occurrence. */
export async function dispatchReminders(env, { now, fetchImpl = fetch, sendPush = sendWebPush } = {}) {
  const stats = { enabled: false, claimed: 0, sent: 0, retried: 0, removed: 0, failed: 0, skipped: 0 };
  if (!getPushConfig(env).enabled) return stats;
  const authVersion = await getPushAuthVersion(env);
  if (!authVersion) return stats;
  stats.enabled = true;
  const db = env.DB;
  const clock = () => {
    const value = typeof now === 'function' ? now() : now ?? Date.now();
    const timestamp = value instanceof Date ? value.getTime() : Number(value);
    if (!Number.isFinite(timestamp)) throw new TypeError('A valid dispatch time is required.');
    return timestamp;
  };
  const startedAt = clock();

  // Password, session-secret, or VAPID rotation invalidates old device subscriptions.
  await db.prepare('DELETE FROM push_subscriptions WHERE auth_version <> ?').bind(authVersion).run();
  // Keep the current occurrence, even if very old, so cleanup cannot alert it again.
  await db.prepare(`DELETE FROM push_deliveries WHERE rowid IN (
    SELECT d.rowid FROM push_deliveries d
    WHERE julianday(d.due_at) < julianday(?) AND d.lease_until <= ?
      AND NOT EXISTS (SELECT 1 FROM reminders r WHERE r.id = d.reminder_id AND r.next_due_at = d.due_at)
    LIMIT 100
  )`).bind(new Date(startedAt - HISTORY_RETENTION_MS).toISOString(), startedAt).run();
  const candidates = await db.prepare(`
    SELECT s.id AS subscription_id, r.id AS reminder_id, r.next_due_at AS due_at
    FROM reminders r
    CROSS JOIN push_subscriptions s
    LEFT JOIN push_deliveries d
      ON d.subscription_id = s.id AND d.reminder_id = r.id AND d.due_at = r.next_due_at
    WHERE r.is_active = 1 AND julianday(r.next_due_at) <= julianday(?)
      AND s.auth_version = ? AND d.sent_at IS NULL
      AND COALESCE(d.lease_until, 0) <= ? AND COALESCE(d.next_attempt_at, 0) <= ?
      AND COALESCE(d.attempts, 0) < ?
      AND ${RETRYABLE_SQL}
    ORDER BY r.next_due_at, r.id, s.id
    LIMIT ?
  `).bind(new Date(startedAt).toISOString(), authVersion, startedAt, startedAt, MAX_ATTEMPTS, MAX_DELIVERIES).all();

  const deliver = async (candidate) => {
    const claimTime = clock();
    const claimToken = crypto.randomUUID();
    const claim = await db.prepare(`
      INSERT INTO push_deliveries
        (subscription_id, reminder_id, due_at, attempts, lease_until, claim_token)
      SELECT s.id, r.id, r.next_due_at, 1, ?, ?
      FROM push_subscriptions s CROSS JOIN reminders r
      WHERE s.id = ? AND r.id = ? AND s.auth_version = ? AND r.is_active = 1
        AND r.next_due_at = ? AND julianday(r.next_due_at) <= julianday(?)
      ON CONFLICT(subscription_id, reminder_id, due_at) DO UPDATE SET
        attempts = push_deliveries.attempts + 1,
        lease_until = excluded.lease_until,
        claim_token = excluded.claim_token
      WHERE push_deliveries.sent_at IS NULL
        AND push_deliveries.lease_until <= ? AND push_deliveries.next_attempt_at <= ?
        AND push_deliveries.attempts < ?
        AND ${RETRYABLE_SQL}
    `).bind(claimTime + LEASE_MS, claimToken, candidate.subscription_id, candidate.reminder_id,
      authVersion, candidate.due_at, new Date(claimTime).toISOString(), claimTime, claimTime, MAX_ATTEMPTS).run();
    if (!claim.meta?.changes) { stats.skipped++; return; }
    stats.claimed++;

    // Re-read after claiming. A completion, pause, deletion, or reschedule cancels this occurrence.
    const current = await db.prepare(`
      SELECT s.id AS subscription_id, s.endpoint, s.p256dh, s.auth, s.auth_version,
        r.id AS reminder_id, r.title, r.next_due_at AS due_at, d.attempts
      FROM push_deliveries d
      JOIN reminders r ON r.id = d.reminder_id AND r.next_due_at = d.due_at
      JOIN push_subscriptions s ON s.id = d.subscription_id
      WHERE d.subscription_id = ? AND d.reminder_id = ? AND d.due_at = ?
        AND d.claim_token = ? AND d.sent_at IS NULL AND r.is_active = 1
        AND s.auth_version = ? AND julianday(r.next_due_at) <= julianday(?)
    `).bind(candidate.subscription_id, candidate.reminder_id, candidate.due_at,
      claimToken, authVersion, new Date(clock()).toISOString()).first();
    if (!current) {
      await db.prepare(`UPDATE push_deliveries SET lease_until = 0, claim_token = NULL
        WHERE subscription_id = ? AND reminder_id = ? AND due_at = ? AND claim_token = ?`)
        .bind(candidate.subscription_id, candidate.reminder_id, candidate.due_at, claimToken).run();
      stats.skipped++;
      return;
    }

    const payload = {
      type: 'reminder', title: 'Below Your Means', body: current.title.slice(0, 500),
      tag: `bym-reminder-${current.reminder_id}-${current.due_at}`,
      reminderId: current.reminder_id, dueAt: current.due_at, url: '/lifestyle',
    };
    let result;
    try {
      result = await sendPush({ endpoint: current.endpoint, expirationTime: null,
        keys: { p256dh: current.p256dh, auth: current.auth } }, payload, env, { fetchImpl });
    } catch {
      result = { ok: false, status: 0 };
    }
    const finishedAt = clock();
    const status = Number.isInteger(result?.status) ? result.status : 0;
    if (status === 404 || status === 410) {
      // A refreshed subscription must survive an old in-flight response.
      const removed = await db.prepare(`DELETE FROM push_subscriptions
        WHERE id = ? AND auth_version = ? AND endpoint = ? AND p256dh = ? AND auth = ?`)
        .bind(current.subscription_id, authVersion, current.endpoint, current.p256dh, current.auth).run();
      stats.removed += removed.meta?.changes || 0;
      return;
    }

    const sent = result?.ok === true && status >= 200 && status < 300;
    const retry = !sent && isRetryable(status) && current.attempts < MAX_ATTEMPTS;
    const nextAttempt = retry ? finishedAt + retryDelayMs(current.attempts, result?.retryAfterSeconds) : 0;
    const updated = await db.prepare(`UPDATE push_deliveries
      SET sent_at = ?, next_attempt_at = ?, lease_until = 0, claim_token = NULL, last_status = ?
      WHERE subscription_id = ? AND reminder_id = ? AND due_at = ? AND claim_token = ?`)
      .bind(sent ? new Date(finishedAt).toISOString() : null, nextAttempt, status,
        current.subscription_id, current.reminder_id, current.due_at, claimToken).run();
    if (updated.meta?.changes) {
      if (sent) stats.sent++;
      else if (retry) stats.retried++;
      else stats.failed++;
    }
  };

  const queue = [...(candidates.results || [])];
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    while (queue.length) await deliver(queue.shift());
  }));
  return stats;
}
