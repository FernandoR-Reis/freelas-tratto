import webpush from 'web-push';

export function pushConfigured() {
  return !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

/** Contact sent to push services: VAPID_SUBJECT (mailto: or https:), else the app URL. */
export function vapidSubject() {
  return process.env.VAPID_SUBJECT || (process.env.APP_URL || 'https://freelas-tratto.vercel.app').replace(/\/+$/, '');
}

export function configurePush() {
  webpush.setVapidDetails(vapidSubject(), process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
}

/**
 * Records an alert for a company and pushes it to every device of its members that
 * turned notifications on. `key` makes it idempotent: an alert already recorded is
 * not sent again. Returns { sent, duplicate }.
 */
export async function notifyCompany(admin, { key, companyId, kind, escalaIds = [], title, body, url = '/', excludeUserId = null }) {
  const { error: insertError } = await admin.from('tratto_notifications')
    .insert({ key, company_id: companyId, kind, escala_ids: escalaIds, title, body });
  if (insertError) {
    if (insertError.code === '23505') return { sent: 0, duplicate: true };
    throw insertError;
  }
  if (!pushConfigured()) return { sent: 0, duplicate: false };

  const { data: members, error: membersError } = await admin.from('tratto_members')
    .select('user_id').eq('company_id', companyId);
  if (membersError) throw membersError;
  const userIds = members.map(m => m.user_id).filter(id => id !== excludeUserId);
  if (!userIds.length) return { sent: 0, duplicate: false };

  const { data: subs, error: subsError } = await admin.from('tratto_push_subscriptions')
    .select('endpoint, p256dh, auth').in('user_id', userIds);
  if (subsError) throw subsError;

  configurePush();
  const payload = JSON.stringify({ title, body, url, tag: key, kind });
  let sent = 0;
  const gone = [];
  await Promise.all(subs.map(async sub => {
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload, { TTL: 6 * 3600, urgency: kind === 'confirmed' ? 'normal' : 'high' });
      sent++;
    } catch (error) {
      // 404/410: the browser dropped this subscription (notifications turned off, app removed).
      if (error && (error.statusCode === 404 || error.statusCode === 410)) gone.push(sub.endpoint);
      else console.error('Push failed:', error && (error.statusCode || error.message));
    }
  }));
  if (gone.length) await admin.from('tratto_push_subscriptions').delete().in('endpoint', gone);
  return { sent, duplicate: false };
}

/** Link that opens the app on the right company and shift. */
export function shiftUrl(companyId, escalaId) {
  const params = new URLSearchParams({ empresa: companyId });
  if (escalaId) params.set('escala', escalaId);
  return `/?${params}`;
}
