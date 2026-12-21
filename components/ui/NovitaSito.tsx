/**
 * 22/12/2026 (direzione, vocale 21/12 21:10): "il sito deve funzionare come
 * un'app". Appena entra, il cliente vede le novita' che non ha ancora visto
 * (auto nuove, promo, prezzi scesi, notizie della direzione) con "Attiva
 * notifiche"; poi, ogni tanto, un piccolo avviso di urgenza preso dal
 * calendario vero ("appena prenotata", "restano 2 giorni", "buco di 2 giorni").
 * Interruttori in Centralina Pro > Notifiche sito. Fuori dalle pagine di
 * pagamento, firma e account, e solo dopo la scelta sui cookie.
 */
import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from '../../hooks/useTranslation';
import {
  attivaNotifiche,
  leggiInterruttori,
  leggiNovita,
  leggiPrenotazioniRecenti,
  leggiUrgenze,
  messaggiUrgenza,
  notificheGiaAttive,
  novitaViste,
  pushSupportato,
  segnaViste,
  serveSchermataHome,
  type InterruttoriNotifiche,
  type MessaggioUrgenza,
  type NovitaSito as Novita,
} from '../../utils/novitaSito';

const PAGINE_ESCLUSE = /^\/(checkout|payment|pagamento|firma|dr7trust|account|signin|signup|sign-in|sign-up|auth|registrazione|reset-password|forgot-password|partner|investitori)/i;
const MAX_AVVISI_SESSIONE = 3;
const PRIMO_AVVISO_MS = 20_000;
const OGNI_AVVISO_MS = 45_000;
const DURATA_AVVISO_MS = 9_000;

function sceltaCookieFatta(): boolean {
  try { return localStorage.getItem('dr7-cookie-consent') !== null; } catch { return true; }
}

const NovitaSitoWidget: React.FC = () => {
  const { lang } = useTranslation();
  const lingua: 'it' | 'en' = lang === 'en' ? 'en' : 'it';
  const location = useLocation();
  const esclusa = PAGINE_ESCLUSE.test(location.pathname);

  const [pronto, setPronto] = useState(false);
  const [interruttori, setInterruttori] = useState<InterruttoriNotifiche | null>(null);
  const [novita, setNovita] = useState<Novita[]>([]);
  const [pannello, setPannello] = useState(false);
  const [avvisi, setAvvisi] = useState<MessaggioUrgenza[]>([]);
  const [avviso, setAvviso] = useState<MessaggioUrgenza | null>(null);
  const [esitoPush, setEsitoPush] = useState<string | null>(null);
  const [attivando, setAttivando] = useState(false);
  const indice = useRef(0);

  // Si parte dopo la scelta sui cookie (il banner e' centrale) e qualche secondo.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const prova = () => {
      if (sceltaCookieFatta()) t = setTimeout(() => setPronto(true), 5000);
      else t = setTimeout(prova, 2000);
    };
    prova();
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    if (!pronto) return;
    let annullato = false;
    void (async () => {
      const i = await leggiInterruttori();
      if (annullato) return;
      setInterruttori(i);
      const [lista, recenti, urgenze] = await Promise.all([
        i.novita ? leggiNovita() : Promise.resolve([] as Novita[]),
        i.appena_prenotato ? leggiPrenotazioniRecenti() : Promise.resolve([]),
        i.urgenze ? leggiUrgenze() : Promise.resolve([]),
      ]);
      if (annullato) return;
      const viste = novitaViste();
      const nuove = lista.filter(n => !viste.has(n.id) && i[n.tipo as keyof InterruttoriNotifiche] !== false).slice(0, 3);
      setNovita(nuove);
      if (nuove.length > 0) setPannello(true);
      // Ordine misto: un "appena prenotata", un'urgenza, e cosi' via.
      const tutti = messaggiUrgenza(recenti, urgenze, i, lingua);
      const pren = tutti.filter(m => m.chiave.startsWith('pren:'));
      const altri = tutti.filter(m => !m.chiave.startsWith('pren:'));
      const misti: MessaggioUrgenza[] = [];
      for (let k = 0; k < Math.max(pren.length, altri.length); k++) {
        if (altri[k]) misti.push(altri[k]);
        if (pren[k]) misti.push(pren[k]);
      }
      setAvvisi(misti);
    })();
    return () => { annullato = true; };
  }, [pronto, lingua]);

  // Avvisi di urgenza: uno alla volta, pochi per visita, mai sopra il pannello.
  useEffect(() => {
    if (esclusa || pannello || avvisi.length === 0) return;
    let mostrati = 0;
    try { mostrati = Number(sessionStorage.getItem('dr7-avvisi-mostrati') || '0'); } catch { /* ignora */ }
    if (mostrati >= MAX_AVVISI_SESSIONE) return;
    let chiudi: ReturnType<typeof setTimeout> | undefined;
    const mostra = () => {
      let n = 0;
      try { n = Number(sessionStorage.getItem('dr7-avvisi-mostrati') || '0'); } catch { /* ignora */ }
      if (n >= MAX_AVVISI_SESSIONE) return;
      const m = avvisi[indice.current % avvisi.length];
      indice.current += 1;
      setAvviso(m);
      try { sessionStorage.setItem('dr7-avvisi-mostrati', String(n + 1)); } catch { /* ignora */ }
      chiudi = setTimeout(() => setAvviso(null), DURATA_AVVISO_MS);
    };
    const primo = setTimeout(mostra, PRIMO_AVVISO_MS);
    const giro = setInterval(mostra, OGNI_AVVISO_MS);
    return () => { clearTimeout(primo); clearInterval(giro); if (chiudi) clearTimeout(chiudi); };
  }, [esclusa, pannello, avvisi]);

  const chiudiPannello = () => {
    segnaViste(novita.map(n => n.id));
    setPannello(false);
  };

  const fermaAvvisi = () => {
    setAvviso(null);
    try { sessionStorage.setItem('dr7-avvisi-mostrati', String(MAX_AVVISI_SESSIONE)); } catch { /* ignora */ }
  };

  const attiva = async () => {
    setAttivando(true);
    const r = await attivaNotifiche(lingua);
    setAttivando(false);
    setEsitoPush(r === 'ok'
      ? (lingua === 'en' ? 'Notifications on. We will let you know first.' : 'Notifiche attive: sarai il primo a saperlo.')
      : r === 'negato'
        ? (lingua === 'en' ? 'Notifications blocked in the browser settings.' : 'Notifiche bloccate nelle impostazioni del browser.')
        : (lingua === 'en' ? 'Notifications are not available on this device.' : 'Notifiche non disponibili su questo dispositivo.'));
  };

  if (esclusa || !interruttori) return null;

  const mostraPush = interruttori.push && pushSupportato() && !notificheGiaAttive();
  const iphoneSenzaHome = interruttori.push && serveSchermataHome();

  return (
    <>
      <AnimatePresence>
        {pannello && novita.length > 0 && (
          <motion.div
            key="novita"
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 24 }}
            transition={{ duration: 0.35, ease: 'easeOut' }}
            className="fixed bottom-4 left-4 right-4 sm:right-auto sm:w-[380px] z-[55]"
            role="dialog"
            aria-label={lingua === 'en' ? 'News' : 'Novita'}
          >
            <div className="bg-[#181818] border border-white/10 shadow-2xl">
              <div className="flex items-center justify-between px-5 pt-4 pb-2">
                <span className="text-[11px] tracking-[0.25em] uppercase text-white/60">{lingua === 'en' ? 'New at DR7' : 'Novita DR7'}</span>
                <button onClick={chiudiPannello} className="text-white/50 hover:text-white text-sm" aria-label={lingua === 'en' ? 'Close' : 'Chiudi'}><svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg></button>
              </div>
              <div className="divide-y divide-white/10 max-h-[60vh] overflow-y-auto">
                {novita.map(n => (
                  <Link key={n.id} to={n.link || '/'} onClick={chiudiPannello} className="flex gap-3 px-5 py-3 hover:bg-white/5 transition-colors">
                    {n.immagine && (
                      <img src={n.immagine} alt="" className="w-16 h-16 object-cover flex-shrink-0" loading="lazy" />
                    )}
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white leading-snug">{n.titolo}</p>
                      {n.testo && <p className="text-xs text-white/60 mt-1 line-clamp-2">{n.testo}</p>}
                      <span className="inline-block mt-1 text-[11px] uppercase tracking-wider text-white underline underline-offset-4">
                        {lingua === 'en' ? 'Take a look' : 'Guarda subito'}
                      </span>
                    </div>
                  </Link>
                ))}
              </div>
              {(mostraPush || iphoneSenzaHome || esitoPush) && (
                <div className="px-5 py-3 border-t border-white/10 space-y-2">
                  {esitoPush ? (
                    <p className="text-xs text-white/70">{esitoPush}</p>
                  ) : iphoneSenzaHome ? (
                    <p className="text-xs text-white/60">
                      {lingua === 'en'
                        ? 'Want notifications on iPhone? Tap Share, then "Add to Home Screen", and open DR7 from there.'
                        : 'Vuoi le notifiche su iPhone? Tocca Condividi, poi "Aggiungi a Home", e apri DR7 da li.'}
                    </p>
                  ) : (
                    <button onClick={attiva} disabled={attivando}
                      className="w-full py-2.5 bg-white text-black text-xs font-semibold uppercase tracking-wider hover:bg-white/90 disabled:opacity-60">
                      {attivando ? '...' : (lingua === 'en' ? 'Turn on notifications' : 'Attiva le notifiche')}
                    </button>
                  )}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {!pannello && avviso && (
          <motion.div
            key={avviso.chiave}
            initial={{ opacity: 0, x: -24 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -24 }}
            transition={{ duration: 0.3, ease: 'easeOut' }}
            className="fixed bottom-4 left-4 right-4 sm:right-auto sm:w-[340px] z-[55]"
            role="status"
          >
            <div className="bg-[#181818] border border-white/10 shadow-2xl flex items-start gap-3 px-4 py-3">
              <span className="mt-1.5 w-2 h-2 rounded-full bg-red-500 animate-pulse flex-shrink-0" aria-hidden />
              <Link to={avviso.link} onClick={() => setAvviso(null)} className="min-w-0 flex-1">
                <p className="text-[11px] uppercase tracking-wider text-white/60">{avviso.titolo}</p>
                <p className="text-sm text-white leading-snug mt-0.5">{avviso.testo}</p>
              </Link>
              <button onClick={fermaAvvisi} className="text-white/40 hover:text-white text-xs" aria-label={lingua === 'en' ? 'Close' : 'Chiudi'}><svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg></button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};

export default NovitaSitoWidget;
