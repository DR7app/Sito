/**
 * 22/12/2026 (direzione, vocale 21/12 21:10): "il sito deve funzionare come
 * un'app". Chi entra vede subito le novita' (auto nuove, promo, prezzi scesi,
 * notizie scritte dalla direzione) e messaggi di urgenza presi dal calendario
 * vero ("appena prenotata", "ultimi giorni liberi", "buco di 2 giorni").
 * Chi accetta riceve anche le notifiche sul telefono (Web Push).
 *
 * Tutto nasce dal database (migrazione 20261222_novita_sito.sql). Interruttori
 * in Centralina Pro > Notifiche sito (config.notifiche_sito).
 */
import { supabase } from '../supabaseClient';

export interface NovitaSito {
  id: string;
  tipo: 'auto_nuova' | 'promo' | 'prezzo_giu' | 'prevendita' | 'manuale';
  titolo: string;
  testo: string | null;
  link: string | null;
  immagine: string | null;
  creata_il: string;
}

export interface Urgenza { auto: string; tipo: 'quasi_pieno' | 'buco'; giorni: number; dal: string; al: string }
export interface PrenotazioneRecente { auto: string; quando: string }

export interface InterruttoriNotifiche {
  novita: boolean;
  auto_nuova: boolean;
  promo: boolean;
  prezzo_giu: boolean;
  manuale: boolean;
  appena_prenotato: boolean;
  urgenze: boolean;
  push: boolean;
}

export const INTERRUTTORI_BASE: InterruttoriNotifiche = {
  novita: true, auto_nuova: true, promo: true, prezzo_giu: true, manuale: true,
  appena_prenotato: true, urgenze: true, push: true,
};

export async function leggiInterruttori(): Promise<InterruttoriNotifiche> {
  const { data, error } = await supabase
    .from('centralina_pro_config')
    .select('notifiche:config->notifiche_sito')
    .eq('id', 'main')
    .maybeSingle();
  if (error) return INTERRUTTORI_BASE;
  const o = ((data as { notifiche?: unknown } | null)?.notifiche || {}) as Record<string, unknown>;
  const out = { ...INTERRUTTORI_BASE };
  for (const k of Object.keys(out) as (keyof InterruttoriNotifiche)[]) {
    if (typeof o[k] === 'boolean') out[k] = o[k] as boolean;
  }
  return out;
}

export async function leggiNovita(): Promise<NovitaSito[]> {
  const { data, error } = await supabase
    .from('sito_novita')
    .select('id, tipo, titolo, testo, link, immagine, creata_il')
    .order('creata_il', { ascending: false })
    .limit(10);
  if (error) return [];
  return (data || []) as NovitaSito[];
}

export async function leggiUrgenze(): Promise<Urgenza[]> {
  const { data, error } = await supabase.rpc('sito_urgenze');
  if (error) return [];
  return (data || []) as Urgenza[];
}

export async function leggiPrenotazioniRecenti(): Promise<PrenotazioneRecente[]> {
  const { data, error } = await supabase.rpc('sito_prenotazioni_recenti');
  if (error) return [];
  // Una riga per auto: la piu' recente.
  const viste = new Set<string>();
  return ((data || []) as PrenotazioneRecente[]).filter(r => {
    const k = r.auto.trim().toLowerCase();
    if (viste.has(k)) return false;
    viste.add(k);
    return true;
  });
}

// ── Novita' gia' viste (su questo dispositivo) ────────────────────────────
const CHIAVE_VISTE = 'dr7-novita-viste';

export function novitaViste(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(CHIAVE_VISTE) || '[]');
    return new Set(Array.isArray(v) ? v.map(String) : []);
  } catch {
    return new Set();
  }
}

export function segnaViste(ids: string[]): void {
  try {
    const tutte = [...new Set([...novitaViste(), ...ids])].slice(-100);
    localStorage.setItem(CHIAVE_VISTE, JSON.stringify(tutte));
  } catch { /* storage pieno o bloccato: pazienza */ }
}

// ── Testi di urgenza ─────────────────────────────────────────────────────
function dataBreve(d: string, lang: 'it' | 'en'): string {
  const x = new Date(String(d).slice(0, 10) + 'T12:00:00Z');
  return x.toLocaleDateString(lang === 'en' ? 'en-GB' : 'it-IT', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
}

export function minutiFa(quando: string): number {
  return Math.max(1, Math.round((Date.now() - new Date(quando).getTime()) / 60000));
}

function tempoFa(quando: string, lang: 'it' | 'en'): string {
  const m = minutiFa(quando);
  if (m < 60) return lang === 'en' ? `${m} min ago` : `${m} min fa`;
  const h = Math.round(m / 60);
  return lang === 'en' ? `${h} h ago` : `${h} ${h === 1 ? 'ora' : 'ore'} fa`;
}

export interface MessaggioUrgenza { chiave: string; titolo: string; testo: string; link: string }

export function messaggiUrgenza(
  recenti: PrenotazioneRecente[],
  urgenze: Urgenza[],
  interruttori: InterruttoriNotifiche,
  lang: 'it' | 'en',
): MessaggioUrgenza[] {
  const out: MessaggioUrgenza[] = [];
  if (interruttori.appena_prenotato) {
    for (const r of recenti.slice(0, 4)) {
      out.push({
        chiave: `pren:${r.auto}:${r.quando}`,
        titolo: lang === 'en' ? 'Just booked' : 'Appena prenotata',
        testo: lang === 'en'
          ? `Someone just booked the ${r.auto} · ${tempoFa(r.quando, lang)}`
          : `Qualcuno ha appena prenotato ${r.auto} · ${tempoFa(r.quando, lang)}`,
        link: '/supercar-luxury',
      });
    }
  }
  if (interruttori.urgenze) {
    for (const u of urgenze) {
      if (u.tipo === 'quasi_pieno') {
        out.push({
          chiave: `pieno:${u.auto}`,
          titolo: lang === 'en' ? 'Almost fully booked' : 'Quasi tutto prenotato',
          testo: lang === 'en'
            ? `${u.auto}: only ${u.giorni} ${u.giorni === 1 ? 'day' : 'days'} left in the next 45 days. Hurry.`
            : `${u.auto}: ${u.giorni === 1 ? 'resta solo 1 giorno libero' : `restano solo ${u.giorni} giorni liberi`} nei prossimi 45 giorni. Affrettati.`,
          link: '/supercar-luxury',
        });
      } else {
        const periodo = u.giorni === 1
          ? (lang === 'en' ? `on ${dataBreve(u.dal, lang)}` : `il ${dataBreve(u.dal, lang)}`)
          : (lang === 'en' ? `from ${dataBreve(u.dal, lang)} to ${dataBreve(u.al, lang)}` : `dal ${dataBreve(u.dal, lang)} al ${dataBreve(u.al, lang)}`);
        out.push({
          chiave: `buco:${u.auto}:${u.dal}`,
          titolo: lang === 'en' ? 'Last free window' : 'Ultimo spazio libero',
          testo: lang === 'en'
            ? `${u.auto} is free only ${periodo}, booked before and after.`
            : `${u.auto} e' libera solo ${periodo}: prima e dopo e' gia' prenotata.`,
          link: '/supercar-luxury',
        });
      }
    }
  }
  return out;
}

// ── Notifiche sul telefono (Web Push) ─────────────────────────────────────
export function pushSupportato(): boolean {
  return typeof window !== 'undefined'
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && 'Notification' in window;
}

/** iPhone/iPad fuori dalla schermata Home: Apple non permette le notifiche. */
export function serveSchermataHome(): boolean {
  if (typeof window === 'undefined') return false;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches
    || (navigator as unknown as { standalone?: boolean }).standalone === true;
  return ios && !standalone;
}

function chiaveDaBase64(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function attivaNotifiche(lang: 'it' | 'en'): Promise<'ok' | 'negato' | 'non_supportato' | 'errore'> {
  if (!pushSupportato()) return 'non_supportato';
  try {
    const permesso = await Notification.requestPermission();
    if (permesso !== 'granted') return 'negato';
    const { data: chiave, error } = await supabase.rpc('sito_push_chiave_pubblica');
    if (error || !chiave) return 'errore';
    const reg = await navigator.serviceWorker.register('/sw-notifiche.js', { scope: '/' });
    await navigator.serviceWorker.ready;
    const iscr = (await reg.pushManager.getSubscription())
      || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chiaveDaBase64(String(chiave)) }));
    const j = iscr.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    if (!j.endpoint || !j.keys?.p256dh || !j.keys?.auth) return 'errore';
    const r = await supabase.rpc('sito_push_iscrivi', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_lingua: lang });
    if (r.error) return 'errore';
    try { localStorage.setItem('dr7-notifiche-attive', '1'); } catch { /* ignora */ }
    return 'ok';
  } catch {
    return 'errore';
  }
}

export function notificheGiaAttive(): boolean {
  try {
    return typeof Notification !== 'undefined' && Notification.permission === 'granted'
      && localStorage.getItem('dr7-notifiche-attive') === '1';
  } catch {
    return false;
  }
}
