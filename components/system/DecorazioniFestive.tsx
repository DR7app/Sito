import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { supabase } from '../../supabaseClient';
import {
  creaDecoratore, normalizzaConfig, temaAttivo, tuttiITemi, type ConfigTemaFestivo, type DefTema,
} from '../../utils/temaFestivo';

/**
 * Theme Manager (23/12/2026): decorazioni delle feste sopra il sito.
 * Centralina Pro > Tema del sito. Un canvas fisso che non si tocca
 * (pointer-events: none): il sito sotto resta identico e cliccabile.
 * Mai nelle pagine di pagamento, firma e account.
 *
 * Anteprima: ?tema=<id> nell'indirizzo mostra quel tema solo a chi apre il
 * link (resta per la visita); ?tema=off la toglie.
 */
const PAGINE_ESCLUSE = /^\/(checkout|payment|pagamento|firma|dr7trust|account|signin|signup|sign-in|sign-up|auth|registrazione|reset-password|forgot-password)/i;
const CHIAVE_ANTEPRIMA = 'dr7-tema-anteprima';

function anteprima(): string | null {
  try {
    const q = new URLSearchParams(window.location.search).get('tema');
    if (q === 'off') { sessionStorage.removeItem(CHIAVE_ANTEPRIMA); return null; }
    if (q) { sessionStorage.setItem(CHIAVE_ANTEPRIMA, q); return q; }
    return sessionStorage.getItem(CHIAVE_ANTEPRIMA);
  } catch {
    return null;
  }
}

const DecorazioniFestive = () => {
  const location = useLocation();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [cfg, setCfg] = useState<ConfigTemaFestivo | null>(null);
  const [orologio, setOrologio] = useState(0);
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768);

  useEffect(() => {
    let annullato = false;
    const leggi = async () => {
      const { data, error } = await supabase.from('centralina_pro_config')
        .select('tema:config->tema_festivo').eq('id', 'main').maybeSingle();
      if (!annullato && !error) setCfg(normalizzaConfig((data as { tema?: unknown } | null)?.tema));
    };
    void leggi();
    // Ogni minuto si rivaluta la programmazione; ogni 10 si rilegge la configurazione.
    let giri = 0;
    const id = window.setInterval(() => {
      giri++;
      setOrologio(giri);
      if (giri % 10 === 0) void leggi();
    }, 60000);
    const ridim = () => setMobile(window.innerWidth < 768);
    window.addEventListener('resize', ridim);
    return () => { annullato = true; window.clearInterval(id); window.removeEventListener('resize', ridim); };
  }, []);

  const esclusa = PAGINE_ESCLUSE.test(location.pathname);
  const forzato = anteprima();
  let tema: DefTema | undefined;
  if (cfg) {
    const id = forzato || temaAttivo(cfg).tema;
    tema = tuttiITemi(cfg).find(t => t.id === id);
  }
  const ridotto = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const visibile = !!cfg && !!tema && tema.effetti.length > 0 && !esclusa && (forzato || !mobile || cfg.su_telefono);
  const animato = !!cfg && cfg.animazioni && !ridotto;
  const chiave = visibile ? `${tema!.id}|${cfg!.intensita}|${animato}|${JSON.stringify(tema!.effetti)}|${tema!.colori.join(',')}` : '';
  void orologio;

  useEffect(() => {
    const c = canvasRef.current;
    if (!chiave || !c || !tema || !cfg) return;
    const d = creaDecoratore(c, tema, cfg.intensita, animato);
    d.avvia();
    let t = 0;
    const ridim = () => { window.clearTimeout(t); t = window.setTimeout(() => d.ridimensiona(), 150); };
    window.addEventListener('resize', ridim);
    return () => { window.removeEventListener('resize', ridim); window.clearTimeout(t); d.ferma(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chiave]);

  if (!visibile) return null;
  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', pointerEvents: 'none', zIndex: 45 }}
    />
  );
};

export default DecorazioniFestive;
