import { adminClient, requirePost, requireSignedIn } from './_lib/auth.js';
import { configurePush, pushConfigured } from './_lib/push.js';
import webpush from 'web-push';

// Turns push notifications on or off for one device of the signed-in person.
//   key:         public VAPID key the browser needs to subscribe
//   subscribe:   saves the browser subscription (endpoint + keys)
//   unsubscribe: removes it
//   test:        sends a test notification to this device
const MAX_DEVICES_PER_USER = 10;
const isPushEndpoint = value => typeof value === 'string' && value.length <= 1000 && /^https:\/\/[^\s]+$/.test(value);
const isKey = value => typeof value === 'string' && value.length >= 16 && value.length <= 200 && /^[A-Za-z0-9_\-=]+$/.test(value);

export default async function handler(req, res) {
  if (!requirePost(req, res)) return;
  const session = await requireSignedIn(req, res);
  if (!session) return;
  if (!pushConfigured()) return res.status(503).json({ error: 'As notificações ainda não estão configuradas no servidor.' });
  const admin = adminClient();
  if (!admin) return res.status(503).json({ error: 'O servidor não está configurado.' });

  const { action, subscription, endpoint } = req.body || {};
  const userId = session.user.id;

  if (action === 'key') return res.status(200).json({ publicKey: process.env.VAPID_PUBLIC_KEY });

  if (action === 'subscribe') {
    const keys = subscription && subscription.keys;
    if (!subscription || !isPushEndpoint(subscription.endpoint) || !keys || !isKey(keys.p256dh) || !isKey(keys.auth)) {
      return res.status(400).json({ error: 'Inscrição de notificação inválida.' });
    }
    const { error } = await admin.from('tratto_push_subscriptions').upsert({
      endpoint: subscription.endpoint, user_id: userId, p256dh: keys.p256dh, auth: keys.auth,
      user_agent: String(req.headers['user-agent'] || '').slice(0, 300)
    }, { onConflict: 'endpoint' });
    if (error) {
      console.error('Saving push subscription failed:', error.message);
      return res.status(503).json({ error: 'Não foi possível ativar as notificações.' });
    }
    // Keep only the most recent devices of this person.
    const { data: rows } = await admin.from('tratto_push_subscriptions').select('endpoint')
      .eq('user_id', userId).order('created_at', { ascending: false });
    const extra = (rows || []).slice(MAX_DEVICES_PER_USER).map(r => r.endpoint);
    if (extra.length) await admin.from('tratto_push_subscriptions').delete().in('endpoint', extra);
    return res.status(200).json({ ok: true });
  }

  if (!isPushEndpoint(endpoint)) return res.status(400).json({ error: 'Aparelho não informado.' });

  if (action === 'unsubscribe') {
    await admin.from('tratto_push_subscriptions').delete().eq('endpoint', endpoint).eq('user_id', userId);
    return res.status(200).json({ ok: true });
  }

  if (action === 'test') {
    const { data: sub } = await admin.from('tratto_push_subscriptions').select('endpoint, p256dh, auth')
      .eq('endpoint', endpoint).eq('user_id', userId).maybeSingle();
    if (!sub) return res.status(404).json({ error: 'Este aparelho não está com as notificações ativas.' });
    configurePush();
    try {
      await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify({ title: '🔔 Notificações ativas', body: 'Você vai receber aqui as confirmações e recusas dos freelas.', url: '/', tag: 'test' }),
        { TTL: 300 });
      return res.status(200).json({ ok: true });
    } catch (error) {
      if (error && (error.statusCode === 404 || error.statusCode === 410)) {
        await admin.from('tratto_push_subscriptions').delete().eq('endpoint', endpoint);
        return res.status(410).json({ error: 'O navegador desativou as notificações. Ative de novo.' });
      }
      console.error('Test push failed:', error && (error.statusCode || error.message));
      return res.status(502).json({ error: 'Não foi possível enviar a notificação de teste.' });
    }
  }

  return res.status(400).json({ error: 'Ação inválida.' });
}
