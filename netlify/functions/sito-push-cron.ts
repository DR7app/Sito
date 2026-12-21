/**
 * 22/12/2026 (direzione, vocale 21/12 21:10): "chi e' iscritto al sito deve
 * ricevere subito la notifica: guarda la nuova auto, la promo, il prezzo e'
 * sceso". Ogni 10 minuti: le novita' nuove (tabella sito_novita, create dai
 * trigger su veicoli e promozioni o a mano da Centralina Pro > Notifiche sito)
 * partono come notifica a:
 *   - chi ha premuto "Attiva le notifiche" sul sito (Web Push, browser);
 *   - chi ha l'app DR7 sul telefono (utils/appPush: APNs e FCM).
 * Una novita' parte una volta sola (push_inviata_il). Interruttori in
 * centralina_pro_config.config.notifiche_sito: tipo spento = non parte.
 * Chiavi VAPID: create qui al primo giro e salvate in sito_push_chiavi
 * (leggibile solo dal server), nessuna variabile d'ambiente da impostare.
 */
import { schedule } from '@netlify/functions';
import { createClient } from '@supabase/supabase-js';
import webpush from 'web-push';
import { sendAppPush } from './utils/appPush';

const SB_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const CONTATTO = 'mailto:info@dr7.app';

const URL_APP: Record<string, string> = {
  promo: '/app/prevendite',
  prevendita: '/app/prevendite',
};

const giro = async () => {
  if (!SB_URL || !SB_KEY) return { statusCode: 500, body: 'Supabase non configurato' };
  const sb = createClient(SB_URL, SB_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

  // Chiavi VAPID: si creano una volta.
  let { data: chiavi } = await sb.from('sito_push_chiavi').select('pubblica, privata').eq('id', 'main').maybeSingle();
  if (!chiavi) {
    const nuove = webpush.generateVAPIDKeys();
    const ins = await sb.from('sito_push_chiavi')
      .insert({ id: 'main', pubblica: nuove.publicKey, privata: nuove.privateKey })
      .select('pubblica, privata').maybeSingle();
    if (ins.error) {
      // Tabella assente (migrazione non eseguita) o creata da un altro giro.
      const r = await sb.from('sito_push_chiavi').select('pubblica, privata').eq('id', 'main').maybeSingle();
      if (!r.data) return { statusCode: 200, body: JSON.stringify({ inviate: 0, motivo: ins.error.message }) };
      chiavi = r.data;
    } else {
      chiavi = ins.data;
    }
  }
  if (!chiavi) return { statusCode: 200, body: JSON.stringify({ inviate: 0 }) };
  webpush.setVapidDetails(CONTATTO, chiavi.pubblica, chiavi.privata);

  const { data: cfg } = await sb.from('centralina_pro_config').select('notifiche:config->notifiche_sito').eq('id', 'main').maybeSingle();
  const interruttori = ((cfg as { notifiche?: Record<string, unknown> } | null)?.notifiche || {}) as Record<string, unknown>;
  if (interruttori.push === false || interruttori.novita === false) {
    return { statusCode: 200, body: JSON.stringify({ inviate: 0, motivo: 'notifiche spente' }) };
  }

  const { data: novita } = await sb.from('sito_novita')
    .select('id, tipo, titolo, testo, link, immagine')
    .is('push_inviata_il', null)
    .eq('attiva', true)
    .gte('creata_il', new Date(Date.now() - 24 * 3600_000).toISOString())
    .order('creata_il', { ascending: true })
    .limit(3);
  if (!novita || novita.length === 0) return { statusCode: 200, body: JSON.stringify({ inviate: 0 }) };

  const { data: iscritti } = await sb.from('sito_push_iscrizioni').select('endpoint, p256dh, auth').limit(20000);
  let inviate = 0;
  for (const n of novita) {
    // Prima si prende la novita' (una sola volta anche con due giri insieme).
    const { data: presa } = await sb.from('sito_novita')
      .update({ push_inviata_il: new Date().toISOString() })
      .eq('id', n.id).is('push_inviata_il', null).select('id');
    if (!presa || presa.length === 0) continue;
    if (interruttori[n.tipo] === false) {
      await sb.from('sito_novita').update({ push_esito: 'tipo spento' }).eq('id', n.id);
      continue;
    }
    const payload = JSON.stringify({ titolo: n.titolo, testo: n.testo || '', link: n.link || '/', immagine: n.immagine || undefined, tag: `novita-${n.id}` });
    let ok = 0, ko = 0;
    const scadute: string[] = [];
    for (const s of iscritti || []) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 24 * 3600 });
        ok++;
      } catch (e) {
        ko++;
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) scadute.push(s.endpoint);
      }
    }
    if (scadute.length) await sb.from('sito_push_iscrizioni').delete().in('endpoint', scadute);
    let app = { sent: 0, failed: 0 };
    try {
      const r = await sendAppPush({ all: true }, { title: n.titolo.slice(0, 80), body: (n.testo || '').slice(0, 240), url: URL_APP[n.tipo] || '/app' });
      app = { sent: Number((r as { sent?: number }).sent || 0), failed: Number((r as { failed?: number }).failed || 0) };
    } catch { /* app non configurata: il resto parte lo stesso */ }
    await sb.from('sito_novita').update({ push_esito: `sito ${ok} ok, ${ko} ko; app ${app.sent} ok, ${app.failed} ko` }).eq('id', n.id);
    inviate += ok + app.sent;
  }
  return { statusCode: 200, body: JSON.stringify({ inviate }) };
};

export const handler = schedule('*/10 * * * *', giro);
