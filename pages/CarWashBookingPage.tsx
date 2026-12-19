import React, { useState, useEffect, useRef, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from '../hooks/useTranslation';
import { useNavigate, useLocation } from 'react-router-dom';
import { svuotaIstantaneaLavaggio } from './CarWashServicesPage';
import { useCarrello } from '../hooks/useCarrello';
import { useAuth } from '../hooks/useAuth';
import { supabase } from '../supabaseClient';
import { caricaDatiFatturaCliente } from '../utils/datiFatturaCliente';
import type { Service } from './CarWashServicesPage';
import { useCarWashServices } from '../hooks/useCarWashServices';
import { seatListLabel } from '../utils/seatPlan';
import { generateLavaggioSlotsForDate, canFitWithinWindowsForDate, orariLavaggioPronti, riassuntoSettimana } from '../utils/lavaggioHours';
import CalendarioLavaggio from '../components/ui/CalendarioLavaggio';
import { useCarWashAvailability } from '../hooks/useRealtimeBookings';
import { getSaldoSpendibile, hasSufficientBalance } from '../utils/creditWallet';
import { dataRoma } from '../utils/oraRoma';
import { normalizePlate } from '../utils/lookupTarga';
import { useTestiCarrello } from '../hooks/useTestiCarrello';
import { useStatoServizi } from '../hooks/useStatoServizi';
import AvvisoServizioSospeso from '../components/ui/AvvisoServizioSospeso';
import { testoPrenotazioniSospese } from '../utils/statoServizi';
import { resolveFlottaCategories } from '../utils/flottaConfig';
import { categoriaPerEsperienza, type CategoriaFlotta } from '../utils/esperienzaFlotta';

interface CartItem {
  serviceId: string;
  serviceName: string;
  price: number;
  quantity: number;
  option?: string;
  /** Sigle dei sedili scelti sulla pianta, per i servizi venduti a sedile.
   *  Arrivano in `booking_details.cartItems[].seats` e servono a chi lavora
   *  il veicolo: la quantita' da sola non dice QUALI sedili trattare. */
  seats?: string[];
}

/** "PRIME SEAT CLEAN (Guidatore, Posteriore destro)" per i messaggi. */
function serviceNameWithSeats(item: CartItem, lang: string): string {
  const seats = seatListLabel(item.seats || [], lang);
  return seats ? `${item.serviceName} (${seats})` : item.serviceName;
}

interface CarWashBookingPageProps {
  /** I servizi scelti: di solito arrivano da navigate(state), ma quando la
   *  prenotazione si apre come finestra sopra il catalogo glieli passa il
   *  catalogo stesso, senza cambiare pagina. */
  datiIniziali?: any;
  /** Finestra sopra il catalogo invece di pagina intera. */
  inModale?: boolean;
  /** Chiudi la finestra e torna ai servizi. */
  onChiudi?: () => void;
  /** Servizio messo nel carrello del sito: il catalogo si svuota. */
  onConclusa?: () => void;
}

const CarWashBookingPage: React.FC<CarWashBookingPageProps> = ({
  datiIniziali,
  inModale = false,
  onChiudi,
  onConclusa,
}) => {
  const { t, lang } = useTranslation();
  // Il testo del pulsante arriva dal gestionale (Sito > Lavaggio > Carrello):
  // una casella sola per tutti i punti in cui si aggiunge qualcosa.
  const testiCarrello = useTestiCarrello();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, loading } = useAuth();

  /** In finestra non serve ne' l'altezza piena ne' lo spazio per la barra
   *  in alto: a incorniciare ci pensa la finestra. */
  const classiGuscio = inModale
    ? 'px-6 py-8'
    : 'min-h-screen bg-black pt-32 pb-16 px-6';

  // Existing clients state
  const [existingClients, setExistingClients] = useState<any[]>([]);
  const [clientSearchQuery, setClientSearchQuery] = useState('');
  const [showClientDropdown, setShowClientDropdown] = useState(false);

  // Support both single serviceId (legacy) and cartItems (new multi-service)
  const locationState = datiIniziali ?? (location.state as any);
  // Gli orari veri arrivano dal database poco dopo il primo disegno. Senza
  // questo stato la pagina resterebbe sui default del codice (9-13 / 15-19)
  // e mostrerebbe orari che in Centralina Pro non esistono piu'.
  const [orariPronti, setOrariPronti] = useState(false);
  const [calendarioAperto, setCalendarioAperto] = useState(false);
  useEffect(() => {
    let vivo = true;
    orariLavaggioPronti().then(() => { if (vivo) setOrariPronti(true); });
    return () => { vivo = false; };
  }, []);
  /**
   * Modifica di un lavaggio gia' messo nel carrello.
   *
   * La riga torna qui dentro con i servizi, il mezzo e l'orario che aveva; al
   * salvataggio SOSTITUISCE quella vecchia invece di aggiungerne una seconda
   * (carrello: `aggiungi(..., { sostituisce })`). Finche' non si risalva, la
   * riga vecchia resta nel carrello: chi cambia idea non perde niente.
   */
  const articoloDaModificare = locationState?.modificaArticolo as
    | { id: string; dati?: { booking?: any } }
    | undefined;
  const prenotazioneDaModificare = articoloDaModificare?.dati?.booking;

  // 25/11/2026: carrello e totale come arrivano dalla pagina dei servizi.
  // Piu' sotto `cartItems` e `cartTotal` tengono conto delle ore dell'auto di
  // cortesia scelte DOPO l'auto (vedi oraScelta).
  const cartItemsBase: CartItem[] = locationState?.cartItems
    || prenotazioneDaModificare?.booking_details?.cartItems
    || [];
  const cartTotalBase: number = locationState?.total
    ?? (prenotazioneDaModificare ? (Number(prenotazioneDaModificare.price_total) || 0) / 100 : 0);
  const customerVehicle = locationState?.customerVehicle
    || prenotazioneDaModificare?.booking_details?.customerVehicle
    || null;

  // Legacy single service support
  const serviceId = locationState?.serviceId;
  const washServices = useCarWashServices();
  const selectedService = serviceId ? washServices.find(s => s.id === serviceId) : null;

  // Determine if we have valid booking data
  const hasCartItems = cartItemsBase.length > 0;
  const hasSelectedService = !!selectedService;
  const hasValidBooking = hasCartItems || hasSelectedService;

  // Debug logging
  useEffect(() => {
    console.log('CarWashBookingPage - cartItems:', cartItemsBase);
    console.log('CarWashBookingPage - cartTotal:', cartTotalBase);
    console.log('CarWashBookingPage - serviceId:', serviceId);
    console.log('CarWashBookingPage - selectedService:', selectedService);
  }, [cartItemsBase, cartTotalBase, serviceId, selectedService]);

  // Get today's date in YYYY-MM-DD format - always get fresh current date
  const getTodayDate = () => {
    // Always use Europe/Rome timezone
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Rome' });
  };

  const getNowRomeMinutes = () => {
    const romeTime = new Date().toLocaleTimeString('en-GB', { timeZone: 'Europe/Rome', hour12: false, hour: '2-digit', minute: '2-digit' });
    const [h, m] = romeTime.split(':').map(Number);
    return h * 60 + m;
  };

  const isTodayRome = (dateStr: string) => {
    return dateStr === getTodayDate();
  };

  // 2026-06-30: rimosso il blocco hardcoded "fino al 6/07" — i lavaggi sono
  // prenotabili DA OGGI (stesso giorno). Eventuali chiusure/blocchi si
  // gestiscono da Centralina Pro > Automazioni > Blocco prenotazioni lavaggio.
  const minDate = getTodayDate();

  // === HOLIDAY LOGIC ===
  const ITALIAN_HOLIDAYS = [
    '01-01', '06-01', '25-04', '01-05', '02-06', '15-08', '01-11', '08-12', '25-12', '26-12',
    '2024-03-31', '2024-04-01', // Easter 2024
    '2025-04-20', '2025-04-21', // Easter 2025
    '2026-04-05', '2026-04-06', // Easter 2026
    '2026-01-02', '2026-01-03', // Office Closed for New Year 2026
  ];

  const isHoliday = (dateString: string): boolean => {
    if (!dateString) return false;
    const [year, month, day] = dateString.split('-');
    const formattedDate = `${day}-${month}`;
    const fullDate = dateString; // YYYY-MM-DD
    return ITALIAN_HOLIDAYS.includes(formattedDate) || ITALIAN_HOLIDAYS.includes(fullDate);
  };

  const [formData, setFormData] = useState({
    fullName: '',
    email: '',
    phone: '',
    codiceFiscale: '',
    indirizzo: '',
    numeroCivico: '',
    cittaResidenza: '',
    codicePostale: '',
    provinciaResidenza: '',
    appointmentDate: prenotazioneDaModificare?.appointment_date
      ? String(prenotazioneDaModificare.appointment_date).slice(0, 10)
      : '',
    appointmentTime: prenotazioneDaModificare?.appointment_time || '',
    notes: prenotazioneDaModificare?.booking_details?.notes || ''
  });

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  // 26/09/2026: la targa e' obbligatoria (dice quale lavaggio e' e quale
  // auto arriva). Arriva dalla pagina dei servizi; se li' la ricerca non ha
  // risposto e il cliente ha scelto la categoria a mano, la targa non
  // arrivava e la prenotazione nasceva senza (Pamela Cau 26/09 e altri 4
  // lavaggi in tre settimane). Ora, se manca, la si chiede qui e senza non
  // si paga.
  const [targaManuale, setTargaManuale] = useState('');
  const targaCliente: string = (customerVehicle?.plate ? String(customerVehicle.plate) : '') || normalizePlate(targaManuale);

  // ─── Supercar / Icon Experience: vehicle picker ──────────────────
  // When the cart contains a Supercar or Icon Experience extra (with a
  // duration option), show a picker of supercars/hypercars filtered by
  // availability for the chosen appointment date+time + duration.
  // The picked vehicle is persisted on booking_details.supercar_experience
  // and a shadow rental row is created server-side at submit-time so
  // the car is blocked on the calendar / from other bookings.
  interface FleetVehicleAvailability {
    id: string
    display_name: string
    plate: string | null
    category: string | null
    available: boolean
    reason: string | null
    /** 23/11/2026: da che ora l'auto e' libera (ISO) e per quante ore. */
    libera_da?: string | null
    ore_max?: number
  }
  // 04/11/2026 — ogni scheda di "Vivi l'attesa in grande stile" (servizi
  // `experience` del Catalogo Lavaggio) mostra SOLO i veicoli della sua
  // categoria di Centralina Pro, abbinata per etichetta (vedi
  // utils/esperienzaFlotta.ts). Prima: solo supercar/exotic e con un
  // filtro `%supercar%` che tirava dentro anche Ducato e Vito.
  const [categorieFlotta, setCategorieFlotta] = useState<CategoriaFlotta[]>([]);
  useEffect(() => {
    let cancelled = false;
    resolveFlottaCategories().then((res) => {
      if (!cancelled) setCategorieFlotta(res.allCategories);
    });
    return () => { cancelled = true };
  }, []);
  const experienceItemBase = cartItemsBase.find(item =>
    washServices.some(s => s.id === item.serviceId && s.category === 'experience'),
  );
  // 25/11/2026 (direzione): prima si sceglie l'auto, poi le ore. Le ore
  // possibili sono le opzioni del servizio nel Catalogo Lavaggio, fino a
  // quante ne ha libere l'auto scelta; il prezzo e' quello dell'opzione.
  const experienceService = experienceItemBase ? washServices.find(s => s.id === experienceItemBase.serviceId) : undefined;
  const opzioniOre = ((experienceService as { priceOptions?: { label: string; price: number }[] } | undefined)?.priceOptions || [])
    .map(o => ({ label: o.label, price: Number(o.price) || 0, ore: parseInt(String(o.label).match(/(\d+)/)?.[1] || '1', 10) }))
    .sort((a, b) => a.ore - b.ore);
  const [oraScelta, setOraScelta] = useState<{ label: string; price: number } | null>(null);
  const experienceItem: CartItem | undefined = experienceItemBase && oraScelta
    ? { ...experienceItemBase, option: oraScelta.label, price: oraScelta.price }
    : experienceItemBase;
  const cartItems: CartItem[] = experienceItemBase && oraScelta
    ? cartItemsBase.map(i => (i === experienceItemBase ? (experienceItem as CartItem) : i))
    : cartItemsBase;
  const cartTotal: number = experienceItemBase && oraScelta
    ? Math.round((cartTotalBase + (oraScelta.price - experienceItemBase.price) * (experienceItemBase.quantity || 1)) * 100) / 100
    : cartTotalBase;
  const experienceCategory: CategoriaFlotta | null = experienceItem
    ? categoriaPerEsperienza(washServices.find(s => s.id === experienceItem.serviceId), categorieFlotta)
    : null;
  // Id della categoria flotta: salvato anche in booking_details (campo `tier`).
  const experienceTier: string | null = experienceCategory?.id ?? null;
  // Parse "1 ora" / "2 ore" / "4+ ore" → minutes (default 60).
  const experienceDurationMin = (() => {
    if (!experienceItem?.option) return 0;
    const m = String(experienceItem.option).match(/(\d+)/);
    if (!m) return 60;
    return parseInt(m[1], 10) * 60;
  })();
  const experienceWindow = (() => {
    if (!experienceItem || !experienceDurationMin) return null;
    if (!formData.appointmentDate || !formData.appointmentTime) return null;
    const [y, mo, d] = formData.appointmentDate.split('-').map(Number);
    const [h, m] = formData.appointmentTime.split(':').map(Number);
    const start = new Date(y, mo - 1, d, h, m, 0);
    if (isNaN(start.getTime())) return null;
    const end = new Date(start.getTime() + experienceDurationMin * 60_000);
    return { start, end };
  })();
  const [supercarFleet, setSupercarFleet] = useState<FleetVehicleAvailability[]>([]);
  const [fleetLoading, setFleetLoading] = useState(false);
  const [chosenSupercar, setChosenSupercar] = useState<FleetVehicleAvailability | null>(null);

  // Fetch fleet+availability when the experience window is ready.
  useEffect(() => {
    if (!experienceTier || !experienceWindow) {
      setSupercarFleet([]);
      return;
    }
    let cancelled = false;
    setFleetLoading(true);
    // 25/11/2026: si cerca con la durata piu' corta, cosi' ogni auto con
    // almeno un'ora libera si puo' scegliere; le ore si scelgono dopo.
    const oreMinime = opzioniOre[0]?.ore || 1;
    const fineRicerca = new Date(experienceWindow.start.getTime() + oreMinime * 3_600_000);
    const url = `/.netlify/functions/get-supercar-experience-fleet?category=${encodeURIComponent(experienceTier)}&start=${encodeURIComponent(experienceWindow.start.toISOString())}&end=${encodeURIComponent(fineRicerca.toISOString())}`;
    fetch(url)
      .then((r) => r.json())
      .then((json) => {
        if (cancelled) return;
        if (Array.isArray(json?.fleet)) {
          setSupercarFleet(json.fleet as FleetVehicleAvailability[]);
        } else {
          setSupercarFleet([]);
        }
      })
      .catch((err) => {
        console.error('[CarWashBookingPage] fleet fetch failed', err);
        if (!cancelled) setSupercarFleet([]);
      })
      .finally(() => {
        if (!cancelled) setFleetLoading(false);
      });
    return () => { cancelled = true };
  }, [experienceTier, experienceWindow?.start.getTime(), opzioniOre[0]?.ore]); // eslint-disable-line react-hooks/exhaustive-deps

  // 23/11/2026: l'auto parte quando e' libera (all'ora del lavaggio o piu'
  // tardi, se e' ancora fuori). Questa e' la finestra che si blocca.
  const finestraAuto = (() => {
    if (!experienceWindow) return null;
    const da = chosenSupercar?.libera_da ? new Date(chosenSupercar.libera_da) : experienceWindow.start;
    if (isNaN(da.getTime())) return experienceWindow;
    return { start: da, end: new Date(da.getTime() + experienceDurationMin * 60_000) };
  })();

  const oraRomaBreve = (d: Date) => new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  const etichettaAutoCortesia = (v: FleetVehicleAvailability): string => {
    const nome = v.plate ? `${v.display_name} (${v.plate})` : v.display_name;
    const ore = v.ore_max ?? 0;
    if (!v.libera_da || ore < 1) return `${nome} · ${t({ it: 'non disponibile', en: 'not available' })}`;
    const da = new Date(v.libera_da);
    const subito = experienceWindow ? da.getTime() <= experienceWindow.start.getTime() : true;
    const quando = subito
      ? `${t({ it: 'libera', en: 'free' })} ${ore}h`
      : `${t({ it: 'libera dalle', en: 'free from' })} ${oraRomaBreve(da)} ${t({ it: 'per', en: 'for' })} ${ore}h`;
    return v.available ? `${nome} · ${quando}` : `${nome} · ${quando} (${t({ it: 'non basta', en: 'not enough' })})`;
  };

  // Elenco ricaricato (altra data/ora): l'auto scelta si aggiorna, o si
  // toglie se non copre piu' le ore.
  useEffect(() => {
    if (!chosenSupercar) return;
    const fresca = supercarFleet.find(v => v.id === chosenSupercar.id);
    if (!fresca || !fresca.available) setChosenSupercar(null);
    else if (fresca.libera_da !== chosenSupercar.libera_da) setChosenSupercar(fresca);
  }, [supercarFleet]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset chosen car if the experience extra is removed or duration changes
  // (the previously-picked car may now be busy for the new window).
  useEffect(() => {
    if (!experienceTier || !experienceItemBase?.option) {
      if (chosenSupercar) setChosenSupercar(null);
    }
  }, [experienceTier, experienceItemBase?.option]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto scelta con meno ore libere di quelle in carrello: si scende all'opzione
  // piu' lunga che l'auto copre (mai di piu' di quanto e' libera).
  useEffect(() => {
    if (!chosenSupercar || opzioniOre.length === 0) return;
    const max = chosenSupercar.ore_max ?? 0;
    const attuali = parseInt(String(experienceItem?.option || '').match(/(\d+)/)?.[1] || '0', 10);
    if (attuali > 0 && attuali <= max) return;
    const ok = opzioniOre.filter(o => o.ore <= max);
    const scelta = ok[ok.length - 1];
    if (scelta) setOraScelta({ label: scelta.label, price: scelta.price });
  }, [chosenSupercar?.id, chosenSupercar?.ore_max]); // eslint-disable-line react-hooks/exhaustive-deps

  // Insert the shadow rental row that blocks the chosen supercar for the
  // experience window. Called after the parent carwash booking row is
  // created, in every payment branch (credit wallet + online/Nexi). The
  // row is service_type='rental' so existing isVehicleAvailable checks
  // (admin calendar + website availability) treat the supercar as busy.
  // Failures are non-fatal: the carwash booking is already saved, but a
  // missing shadow will let the car be double-booked. Logged for follow-up.
  async function createSupercarShadowRow(carwashBooking: { id: string; customer_name?: string | null; customer_email?: string | null; customer_phone?: string | null }): Promise<void> {
    if (!chosenSupercar || !experienceTier || !finestraAuto || !experienceItem) return;
    try {
      const shadowPayload = {
        service_type: 'rental',
        service_name: `${experienceItem.serviceName} (${experienceItem.option || ''})`,
        vehicle_id: chosenSupercar.id,
        vehicle_name: chosenSupercar.display_name,
        vehicle_plate: chosenSupercar.plate || null,
        customer_name: carwashBooking.customer_name || formData.fullName,
        customer_email: carwashBooking.customer_email || formData.email,
        customer_phone: carwashBooking.customer_phone || formData.phone,
        guest_name: carwashBooking.customer_name || formData.fullName,
        guest_email: carwashBooking.customer_email || formData.email,
        guest_phone: carwashBooking.customer_phone || formData.phone,
        pickup_date: finestraAuto.start.toISOString(),
        dropoff_date: finestraAuto.end.toISOString(),
        pickup_location: 'DR7 - Supercar Experience',
        dropoff_location: 'DR7 - Supercar Experience',
        // Price 0: cost lives on parent. Status 'confirmed' so isVehicleAvailable
        // includes it (the filter excludes cancelled/completed only).
        price_total: 0,
        currency: 'EUR',
        status: 'confirmed',
        payment_status: 'paid',
        payment_method: 'Supercar Experience (Prime Wash)',
        booking_details: {
          is_supercar_experience_block: true,
          parent_carwash_booking_id: carwashBooking.id,
          experience_label: experienceItem.option || null,
          experience_service_id: experienceItem.serviceId,
          experience_service_name: experienceItem.serviceName,
          experience_tier: experienceTier,
          duration_minutes: experienceDurationMin,
          createdBy: 'website_carwash_booking',
        },
      };
      const { data: shadowRow, error: shadowErr } = await supabase
        .from('bookings')
        .insert(shadowPayload)
        .select('id')
        .single();
      if (shadowErr) {
        console.error('[CarWashBookingPage] failed to insert supercar shadow row:', shadowErr);
        return;
      }
      // Persist the shadow id on the parent for cascade lookups.
      try {
        const { data: parent } = await supabase
          .from('bookings')
          .select('booking_details')
          .eq('id', carwashBooking.id)
          .single();
        const nextDetails = {
          ...((parent?.booking_details as Record<string, unknown>) || {}),
          supercar_experience: {
            vehicle_id: chosenSupercar.id,
            vehicle_name: chosenSupercar.display_name,
            vehicle_plate: chosenSupercar.plate || null,
            tier: experienceTier,
            duration_label: experienceItem.option || null,
            duration_minutes: experienceDurationMin,
            window_start: finestraAuto.start.toISOString(),
            window_end: finestraAuto.end.toISOString(),
            shadow_booking_id: shadowRow.id,
          },
        };
        await supabase.from('bookings').update({ booking_details: nextDetails }).eq('id', carwashBooking.id);
        // 25/11/2026: lavaggio gia' pagato (Credit Wallet) = contratto
        // dell'auto di cortesia e firma al cliente subito. Il server controlla
        // che sia pagato; col pagamento Nexi lo fa nexi-callback.
        fetch('/.netlify/functions/contratto-auto-cortesia', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parentBookingId: carwashBooking.id }),
        }).catch(e => console.warn('[CarWashBookingPage] contratto auto di cortesia non partito (non bloccante):', e));
      } catch (linkErr) {
        console.warn('[CarWashBookingPage] failed to link shadow id on parent (non-fatal):', linkErr);
      }
      console.log('[CarWashBookingPage] supercar shadow created:', shadowRow.id, 'for', chosenSupercar.display_name);
    } catch (err) {
      console.error('[CarWashBookingPage] supercar shadow exception:', err);
    }
  }

  // Payment state
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  // Interruttore System Control: prenotazioni dal sito sospese (lavaggi = business lavaggio).
  const statoServizi = useStatoServizi('lavaggio');
  const prenotazioniSospese = !statoServizi.prenotazioni.attiva
    ? (statoServizi.prenotazioni.messaggio || 'Le prenotazioni online sono momentaneamente sospese.')
    : null;
  const [isProcessing, setIsProcessing] = useState(false);
  const isSubmittingRef = useRef(false);
  const [pendingBookingData, setPendingBookingData] = useState<any>(null);

  // Prime Flex (cancellation protection for car wash). Price is editable
  // by admin from Catalogo Prime Wash and stored in
  // centralina_pro_config.config.servizi.prime_flex.price. We fall back to
  // 4.90 so that the option keeps working if the row is missing or the
  // fetch fails. The state default 4.90 also avoids any flash before the
  // remote value lands (it's the same value the admin starts from).
  const [primeFlexSelected, setPrimeFlexSelected] = useState(false);
  const [PRIME_FLEX_PRICE, setPrimeFlexPrice] = useState<number>(4.90);
  // Periodi in cui le prenotazioni lavaggio sono BLOCCATE (Centralina Pro >
  // Automazioni > Blocco prenotazioni lavaggio): le date Dal–Al incluse non
  // sono prenotabili.
  const [blockRanges, setBlockRanges] = useState<{ from: string; to: string; message?: string; weekdays?: number[] }[]>([]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // 2026-10-05: i blocchi si salvano nella riga del business aperto in
        // Centralina Pro (business_lavaggio). Leggendo solo `main` i giorni
        // SOLD OUT impostati dal Lavaggio non venivano mai applicati. Come
        // utils/lavaggioHours.ts: prima business_lavaggio, poi main.
        const { data: righe } = await supabase
          .from('centralina_pro_config')
          .select('id, config')
          .in('id', ['business_lavaggio', 'main']);
        if (cancelled) return;
        const cfgDi = (id: string) => ((righe || []).find((r: { id: string }) => r.id === id)?.config || null) as Record<string, unknown> | null;
        const cfgLav = cfgDi('business_lavaggio');
        const cfgMain = cfgDi('main');
        const cfg = (cfgMain || {}) as Record<string, unknown>;
        const servizi = (cfg.servizi || {}) as Record<string, unknown>;
        const pf = (servizi.prime_flex || {}) as Record<string, unknown>;
        const raw = typeof pf.price === 'number' ? pf.price : Number(pf.price);
        if (Number.isFinite(raw) && raw >= 0) setPrimeFlexPrice(raw);
        const rangesDi = (c: Record<string, unknown> | null) => {
          const a = (c?.automations || {}) as Record<string, unknown>;
          return Array.isArray(a.carwash_block_ranges) ? a.carwash_block_ranges : null;
        };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const ranges = (rangesDi(cfgLav) ?? rangesDi(cfgMain) ?? []) as any[];
        setBlockRanges(ranges.filter(r => r && r.from && r.to).map(r => ({
          from: String(r.from), to: String(r.to), message: r.message ? String(r.message) : undefined,
          weekdays: Array.isArray(r.weekdays) ? r.weekdays.map(Number).filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 6) : [],
        })));
      } catch (e) {
        console.warn('[CarWashBookingPage] Prime Flex price fetch failed, using fallback 4.90:', e);
      }
    })();
    return () => { cancelled = true; };
  }, []);
  // Periodo di blocco che copre la data (o null).
  // 19/12/2026 (direzione): un periodo puo' bloccare solo alcuni giorni della
  // settimana (0=Dom..6=Sab, es. ogni lunedi' per un anno). Vuoto = tutti i giorni.
  const giornoSettimana = (dateStr: string) => { const [y, m, d] = dateStr.split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1).getDay(); };
  const blockedRangeFor = (dateStr: string) => blockRanges.find(r =>
    dateStr >= r.from && dateStr <= r.to
    && (!r.weekdays || r.weekdays.length === 0 || r.weekdays.includes(giornoSettimana(dateStr)))
  ) || null;

  // Credit wallet state
  const [paymentMethod, setPaymentMethod] = useState<'nexi' | 'credit'>('nexi');
  const [creditBalance, setCreditBalance] = useState<number>(0);
  const [isLoadingBalance, setIsLoadingBalance] = useState(true);

  // Birthday discount code state
  const [discountCode, setDiscountCode] = useState<string>('');
  const [discountCodeError, setDiscountCodeError] = useState<string | null>(null);
  const [discountCodeValid, setDiscountCodeValid] = useState<boolean>(false);
  const [isValidatingCode, setIsValidatingCode] = useState<boolean>(false);
  const [appliedDiscount, setAppliedDiscount] = useState<{
    code: string;
    amount: number;
    type: 'rental' | 'car_wash';
  } | null>(null);

  // Use the real-time hook for bookings
  const { bookings: existingBookings, loading: bookingsLoading } = useCarWashAvailability(formData.appointmentDate);

  // Build duration map from the live wash catalog (admin Catalogo Lavaggio).
  // Parses duration strings like '10 min', '90 min', '120 min' into hours.
  const SERVICE_DURATION_MAP: Record<string, number> = useMemo(() => {
    const map: Record<string, number> = {};
    for (const svc of washServices) {
      if (svc.duration && svc.duration !== '-') {
        const minutes = parseInt(svc.duration, 10);
        if (!isNaN(minutes)) {
          map[svc.id] = minutes / 60;
        }
      }
    }
    return map;
  }, [washServices]);

  // Real working durations for admin calendar (not shown to customers)
  // Urban = lower value, Maxi = higher value
  const CALENDAR_DURATION_MAP: Record<string, number> = {
    'urban-interior': 40,
    'urban-exterior': 30,
    'urban-full': 80,
    'urban-full-n2': 80,
    'urban-top-shine': 120,
    'urban-vip': 140,
    'urban-luxury': 220,
    'maxi-interior': 45,
    'maxi-exterior': 40,
    'maxi-full': 90,
    'maxi-full-n2': 90,
    'maxi-top-shine': 130,
    'maxi-vip': 150,
    'maxi-luxury': 280,
  };

  // Get calendar duration in minutes for a service (for admin calendar + slot blocking)
  const getCalendarDurationMinutes = (serviceId: string): number => {
    return CALENDAR_DURATION_MAP[serviceId] || (SERVICE_DURATION_MAP[serviceId] ? SERVICE_DURATION_MAP[serviceId] * 60 : 15);
  };

  // Get duration by service ID (accurate), with price-based fallback for DB bookings
  const getServiceDurationById = (serviceId: string): number => {
    // Use calendar duration (real working time) for slot calculations
    if (CALENDAR_DURATION_MAP[serviceId]) {
      return CALENDAR_DURATION_MAP[serviceId] / 60; // convert minutes to hours
    }
    return SERVICE_DURATION_MAP[serviceId] || 0.25; // default 15 min if unknown
  };

  const getServiceDurationByPrice = (price: number): number => {
    // Fallback for existing DB bookings that only have price_total
    if (price <= 10) return 0.25;
    if (price <= 15) return 0.25;
    if (price <= 20) return 0.5;
    if (price <= 25) return 0.75;
    if (price <= 49) return 1.5;
    if (price <= 75) return 2;
    return 2.5;
  };

  // Log bookings for debugging
  useEffect(() => {
    console.log('Existing bookings from hook:', existingBookings);
    console.log('Selected date:', formData.appointmentDate);
  }, [existingBookings, formData.appointmentDate]);

  // Enforce min date on mount and update for mobile browsers
  useEffect(() => {
    const dateInput = document.querySelector('input[name="appointmentDate"]') as HTMLInputElement;
    if (dateInput) {
      dateInput.setAttribute('min', getTodayDate());
    }
  }, []);

  // Removed Stripe initialization - now using Nexi

  useEffect(() => {
    if (hasValidBooking) return;
    // In finestra il catalogo e' gia' sotto: si chiude, non si naviga.
    if (inModale) { onChiudi?.(); return; }
    navigate('/car-wash-services');
  }, [hasValidBooking, navigate, inModale, onChiudi]);

  // 09/09/2026 — come nel noleggio Terra, dove scelta l'auto si apre subito il
  // calendario delle date: qui, scelto il lavaggio, si apre da solo il
  // calendario degli orari. Prima bisognava scorrere fino in fondo al modulo
  // e accorgersi del bottone "Scegli orario e giorno".
  // Si apre una volta sola (`calendarioAutoApertoRef`): se il cliente lo
  // chiude senza scegliere non deve ricomparire a ogni ridisegno.
  const calendarioAutoApertoRef = useRef(false);
  useEffect(() => {
    if (calendarioAutoApertoRef.current) return;
    if (!hasValidBooking || !orariPronti) return;
    if (formData.appointmentDate && formData.appointmentTime) return;
    calendarioAutoApertoRef.current = true;
    setCalendarioAperto(true);
  }, [hasValidBooking, orariPronti, formData.appointmentDate, formData.appointmentTime]);

  useEffect(() => {
    if (!user) return;

    // First set basic auth profile data
    setFormData(prev => ({
      ...prev,
      fullName: user.fullName || '',
      email: user.email || '',
      phone: user.phone || ''
    }));

    // Precompila i dati fattura: scheda cliente del gestionale e, in riserva,
    // i metadati dell'iscrizione al sito (utils/datiFatturaCliente.ts). Chi ha
    // gia' dato CF e indirizzo non se li vede richiedere una seconda volta.
    let annullato = false;
    (async () => {
      const dati = await caricaDatiFatturaCliente(user.id);
      if (annullato) return;
      setFormData(prev => ({
        ...prev,
        fullName: dati.fullName || prev.fullName,
        email: dati.email || prev.email,
        phone: dati.phone || prev.phone,
        codiceFiscale: dati.codiceFiscale || prev.codiceFiscale,
        indirizzo: dati.indirizzo || prev.indirizzo,
        numeroCivico: dati.numeroCivico || prev.numeroCivico,
        cittaResidenza: dati.cittaResidenza || prev.cittaResidenza,
        codicePostale: dati.codicePostale || prev.codicePostale,
        provinciaResidenza: dati.provinciaResidenza || prev.provinciaResidenza,
      }));
    })();

    return () => { annullato = true; };
  }, [user]);

  // Fetch existing clients for selection
  useEffect(() => {
    const fetchClients = async () => {
      try {
        const { data, error } = await supabase
          .from('customers_extended')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(100);

        if (error) throw error;
        setExistingClients(data || []);
      } catch (error) {
        console.error('Error fetching clients:', error);
      }
    };

    fetchClients();
  }, []);

  // Filter clients based on search query
  const filteredClients = useMemo(() => {
    if (!clientSearchQuery) return [];

    const query = clientSearchQuery.toLowerCase();
    return existingClients.filter(client => {
      const searchText = [
        client.nome,
        client.cognome,
        client.denominazione,
        client.ragione_sociale,
        client.email,
        client.codice_fiscale,
        client.telefono
      ].filter(Boolean).join(' ').toLowerCase();

      return searchText.includes(query);
    }).slice(0, 10); // Limit to 10 results
  }, [clientSearchQuery, existingClients]);

  // Handle client selection
  const handleClientSelect = (client: any) => {
    console.log('Selected client:', client);

    // Build full name based on client type
    let fullName = '';
    if (client.tipo_cliente === 'persona_fisica') {
      fullName = `${client.nome || ''} ${client.cognome || ''}`.trim();
    } else if (client.tipo_cliente === 'azienda') {
      fullName = client.denominazione || client.ragione_sociale || '';
    } else if (client.tipo_cliente === 'pubblica_amministrazione') {
      fullName = client.denominazione || client.ente_ufficio || '';
    }

    // Auto-fill form with client data
    setFormData(prev => ({
      ...prev,
      fullName: fullName,
      email: client.email || '',
      phone: client.telefono || '',
      codiceFiscale: client.codice_fiscale || '',
      indirizzo: client.indirizzo || '',
      cittaResidenza: client.citta || '',
      codicePostale: client.codice_postale || '',
      provinciaResidenza: client.provincia || '',
    }));

    // Close dropdown and clear search
    setClientSearchQuery('');
    setShowClientDropdown(false);
  };

  // Fetch credit balance
  useEffect(() => {
    const fetchBalance = async () => {
      if (user?.id) {
        setIsLoadingBalance(true);
        try {
          // Saldo + credito vincolato valido sul lavaggio.
          const balance = await getSaldoSpendibile(user.id, 'car_wash');
          setCreditBalance(balance);
        } catch (error) {
          console.error('Error fetching credit balance:', error);
        } finally {
          setIsLoadingBalance(false);
        }
      }
    };

    fetchBalance();
  }, [user]);

  // Cambiando giorno, l'orario scelto prima puo' non esistere piu': si
  // cancella. Ma non mentre le prenotazioni del giorno sono ancora in
  // lettura, e non se la lista degli orari torna vuota: "non lo so ancora"
  // non e' "e' occupato", e cancellare li' significava buttare via l'orario
  // appena scelto nel calendario.
  useEffect(() => {
    if (bookingsLoading) return;
    if (formData.appointmentDate && formData.appointmentTime) {
      const availableSlots = getAvailableTimeSlots();
      if (availableSlots.length > 0 && !availableSlots.includes(formData.appointmentTime)) {
        setFormData(prev => ({ ...prev, appointmentTime: '' }));
      }
    }
  }, [formData.appointmentDate, bookingsLoading]);

  // Removed Stripe payment intent and card element mounting - now using Nexi redirect

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    let newValue = value;

    // Auto-uppercase for specific fields
    if (name === 'codiceFiscale' || name === 'provinciaResidenza') {
      newValue = value.toUpperCase();
    }

    // Block past dates immediately when date field changes
    if (name === 'appointmentDate' && value) {
      if (value < minDate) {
        setErrors(prev => ({
          ...prev,
          appointmentDate: t({ it: 'Non puoi selezionare date passate. Seleziona da oggi in poi.', en: 'You cannot select past dates. Select from today onwards.' })
        }));
        setFormData(prev => ({ ...prev, appointmentDate: '' }));
        return;
      }

      // Block Holidays
      if (['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04'].includes(value)) {
        setErrors(prev => ({
          ...prev,
          appointmentDate: t({ it: 'Siamo chiusi per ferie. Riapriremo il 5 Gennaio 2026.', en: 'We are closed for holidays. We will reopen on January 5th, 2026.' })
        }));
        setFormData(prev => ({ ...prev, appointmentDate: '' }));
        return;
      }

      if (isHoliday(value)) {
        setErrors(prev => ({
          ...prev,
          appointmentDate: t({ it: 'Non puoi prenotare nei giorni festivi. Siamo chiusi.', en: 'You cannot book on holidays. We are closed.' })
        }));
        setFormData(prev => ({ ...prev, appointmentDate: '' }));
        return;
      }

      // Block Sundays
      const [y, m, d] = value.split('-').map(Number);
      if (new Date(y, m - 1, d).getDay() === 0) {
        setErrors(prev => ({
          ...prev,
          appointmentDate: t({ it: 'Siamo chiusi la domenica. Seleziona un altro giorno.', en: 'We are closed on Sundays. Please select another day.' })
        }));
        setFormData(prev => ({ ...prev, appointmentDate: '' }));
        return;
      }

      // Blocco prenotazioni lavaggio per periodo (Centralina Pro > Automazioni)
      const blk = blockedRangeFor(value);
      if (blk) {
        setErrors(prev => ({
          ...prev,
          appointmentDate: blk.message || t({ it: 'Prenotazioni non disponibili in questa data.', en: 'Bookings are not available on this date.' })
        }));
        setFormData(prev => ({ ...prev, appointmentDate: '' }));
        return;
      }
    }

    setFormData(prev => ({ ...prev, [name]: newValue }));
    if (errors[name]) {
      setErrors(prev => ({ ...prev, [name]: '' }));
    }
  };

  const handleDateBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    const value = e.target.value;
    // Double-check on blur in case mobile browser allows past dates
    if (value && value < minDate) {
      setErrors(prev => ({
        ...prev,
        appointmentDate: t({ it: 'Non puoi selezionare date passate. Seleziona da oggi in poi.', en: 'You cannot select past dates. Select from today onwards.' })
      }));
      setFormData(prev => ({ ...prev, appointmentDate: '' }));
    }
  };

  /** Durata totale di quello che si sta prenotando, in minuti. */
  const durataTotaleMinuti = Math.round(60 * (hasCartItems
    ? cartItems.reduce((total, item) => total + getServiceDurationById(item.serviceId) * item.quantity, 0)
    : getServiceDurationById(selectedService?.id || '')));

  const getAllTimeSlotsWithAvailability = () => {
    if ((!selectedService && !hasCartItems) || !formData.appointmentDate) return [];

    // For cart items, sum individual durations by service ID; for single service, look up by ID
    const serviceDuration = hasCartItems
      ? cartItems.reduce((total, item) => total + getServiceDurationById(item.serviceId) * item.quantity, 0)
      : getServiceDurationById(selectedService?.id || '');

    // Slot dinamici da Centralina Pro > Orari Lavaggio
    // (centralina_pro_config.config.lavaggio_hours)
    const [year, month, day] = formData.appointmentDate.split('-').map(Number);
    const dateObj = new Date(year, month - 1, day);
    const isSaturday = dateObj.getDay() === 6;
    // Letto solo per legare questo calcolo all'arrivo della configurazione:
    // quando `orariPronti` passa a true la pagina si ridisegna e gli slot si
    // rifanno con gli orari veri invece che con i default del codice.
    void orariPronti;
    const allTimeSlots = generateLavaggioSlotsForDate(dateObj);

    // Check if selected date is today in Rome timezone
    const isToday = isTodayRome(formData.appointmentDate);

    // Helper to convert time string to minutes
    const timeToMinutes = (time: string) => {
      const [h, m] = time.split(':').map(Number);
      return h * 60 + m;
    };

    // Helper to check if a time range overlaps with existing bookings
    // Only 1 booking per slot — no double bookings
    const MAX_CONCURRENT_WASHES = 1;

    // 09/09/2026 — `existingBookings` sono le prenotazioni del giorno scelto,
    // ma finche' la lettura del nuovo giorno non torna resta in mano la lista
    // di prima: senza data, il hook le legge TUTTE. Confrontare quelle con gli
    // orari di oggi faceva risultare occupato mezzo calendario e cancellava
    // l'orario appena scelto. Si guarda solo il giorno che si sta prenotando.
    const prenotazioniDelGiorno = existingBookings.filter(
      b => String(b.appointment_date || '').slice(0, 10) === formData.appointmentDate,
    );

    const hasOverlap = (startTime: string, durationHours: number) => {
      const startMinutes = timeToMinutes(startTime);
      const endMinutes = startMinutes + (durationHours * 60);

      let overlappingCount = 0;
      for (const booking of prenotazioniDelGiorno) {
        if (!booking.appointment_time) continue;
        const bookingStart = timeToMinutes(booking.appointment_time);
        const bookingDuration = getServiceDurationByPrice(booking.price_total / 100);
        const bookingEnd = bookingStart + (bookingDuration * 60);

        if (startMinutes < bookingEnd && endMinutes > bookingStart) {
          overlappingCount++;
        }
      }

      return overlappingCount >= MAX_CONCURRENT_WASHES;
    };

    // Verifica se il servizio (start + durata) entra in una delle finestre
    // configurate per il giorno scelto (Centralina Pro > Orari Lavaggio).
    const canFitInRange = (startTime: string, durationHours: number) => {
      return canFitWithinWindowsForDate(dateObj, startTime, Math.round(durationHours * 60));
    };

    return allTimeSlots.map(slot => {
      let reason = '';
      let available = true;

      if (!canFitInRange(slot, serviceDuration)) {
        reason = 'Service too long';
        available = false;
      } else if (isToday) {
        const currentMinutes = getNowRomeMinutes();
        const slotMinutes = timeToMinutes(slot);
        if (slotMinutes < currentMinutes + 120) {
          reason = 'Too soon';
          available = false;
        }
      }

      if (available && hasOverlap(slot, serviceDuration)) {
        reason = 'Already booked';
        available = false;
      }

      return { time: slot, available, reason };
    });
  };

  const getAvailableTimeSlots = () => {
    // Blocco lavaggi: nessuno slot per date passate (< min) o dentro un periodo
    // di blocco impostato da Centralina Pro > Automazioni.
    if (formData.appointmentDate && (formData.appointmentDate < minDate || blockedRangeFor(formData.appointmentDate))) return [];
    return getAllTimeSlotsWithAvailability()
      .filter(slot => slot.available)
      .map(slot => slot.time);
  };

  const isValidAppointmentTime = (date: string, time: string) => {
    if (!date || !time || !hasValidBooking) return false;

    // Parse date string as local date to avoid timezone issues
    const [year, month, day] = date.split('-').map(Number);
    const appointmentDate = new Date(year, month - 1, day);
    const dayOfWeek = appointmentDate.getDay();

    // Sunday = 0 - closed on Sundays
    if (dayOfWeek === 0) return false;

    // Closed on Holidays
    if (isHoliday(date)) return false;

    // Check if the selected time is in the available slots
    const availableSlots = getAvailableTimeSlots();
    return availableSlots.includes(time);
  };

  const validate = () => {
    const newErrors: Record<string, string> = {};
    // 12/09/2026 — Anagrafica e dati fattura NON fermano piu' la
    // prenotazione. Erano obbligatori qui perche' il modulo li chiedeva; il
    // modulo non c'e' piu' (li ha gia' dati all'iscrizione) e un campo
    // rimasto vuoto nel profilo bloccava il cliente su un pulsante che
    // sembrava rotto. Quello che manca si completa dal gestionale, come
    // gia' avviene per la ricarica del Credit Wallet.
    if (!formData.appointmentDate) newErrors.appointmentDate = t({ it: 'La data è obbligatoria', en: 'Date is required' });
    if (!formData.appointmentTime) newErrors.appointmentTime = t({ it: 'L\'ora è obbligatoria', en: 'Time is required' });

    // Validate date is not in the past (strict comparison with today's date string)
    if (formData.appointmentDate) {
      if (formData.appointmentDate < minDate) {
        newErrors.appointmentDate = t({ it: 'La data non può essere nel passato. Seleziona da oggi in poi.', en: 'Date cannot be in the past. Select from today onwards.' });
      } else {
        const blk = blockedRangeFor(formData.appointmentDate);
        if (blk) newErrors.appointmentDate = blk.message || (t({ it: 'Prenotazioni non disponibili in questa data.', en: 'Bookings are not available on this date.' }));
      }
    }

    // Validate working hours
    if (formData.appointmentDate && formData.appointmentTime && !newErrors.appointmentDate) {
      if (!isValidAppointmentTime(formData.appointmentDate, formData.appointmentTime)) {
        // Parse date string as local date to avoid timezone issues
        const [year, month, day] = formData.appointmentDate.split('-').map(Number);
        const dayOfWeek = new Date(year, month - 1, day).getDay();
        if (dayOfWeek === 0) {
          newErrors.appointmentDate = t({ it: 'Siamo chiusi la domenica', en: 'We are closed on Sundays' });
        } else if (isHoliday(formData.appointmentDate)) {
          newErrors.appointmentDate = t({ it: 'Siamo chiusi nei giorni festivi', en: 'We are closed on holidays' });
        } else {
          newErrors.appointmentTime = t({ it: 'Orario disponibile: Lun-Ven 9:00-13:00 / 15:00-19:00, Sabato 9:00-17:00 (minimo 2 ore in anticipo)', en: 'Available hours: Mon-Fri 9:00-1:00 PM / 3:00-7:00 PM, Saturday 9:00-5:00 PM (minimum 2 hours in advance)' });
        }
      }
    }

    if (targaCliente.length < 5) {
      newErrors.targa = t({ it: 'Inserisci la targa del veicolo da lavare.', en: 'Enter the plate of the vehicle to be washed.' });
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  // Resolve the active discount amount in EUR for a given base price.
  // Handles three types written by the validator:
  //   - 'car_wash'   → flat amount (legacy birthday codes)
  //   - 'fixed'      → flat amount (admin-created codes)
  //   - 'percentage' → amount × basePrice / 100 (admin-created codes)
  // Previously only 'car_wash' was honoured, so admin-created codes for
  // lavaggio said "applicato" but the total stayed unchanged.
  const computeDiscountAmount = (basePrice: number) => {
    if (!appliedDiscount) return 0;
    const t = appliedDiscount.type;
    if (t === 'percentage') {
      return Math.min(basePrice, basePrice * (appliedDiscount.amount / 100));
    }
    if (t === 'car_wash' || t === 'fixed') {
      return Math.min(appliedDiscount.amount, basePrice);
    }
    return 0;
  };

  const calculateTotal = () => {
    const basePrice = hasCartItems ? cartTotal : (selectedService?.price || 0);
    const discount = computeDiscountAmount(basePrice);
    const flexFee = primeFlexSelected ? PRIME_FLEX_PRICE : 0;
    return Math.max(0, basePrice - discount + flexFee);
  };

  const getBasePrice = () => {
    return hasCartItems ? cartTotal : (selectedService?.price || 0);
  };

  const onlineDiscountAmount = 0;

  const birthdayDiscountAmount = computeDiscountAmount(getBasePrice());

  // Validate birthday discount code
  const validateDiscountCode = async () => {
    if (!discountCode.trim()) {
      setDiscountCodeError(t({ it: 'Inserisci un codice sconto', en: 'Enter a discount code' }));
      return;
    }

    // Block scooter wash from using birthday discount
    if (serviceId === 'scooter-wash') {
      setDiscountCodeError(t({ it: 'Il codice sconto compleanno non è applicabile al lavaggio scooter', en: 'The birthday discount code does not apply to scooter washes' }));
      return;
    }

    // Check if user is logged in
    if (!user) {
      setDiscountCodeError(t({ it: 'Devi effettuare il login per utilizzare un codice sconto', en: 'You must log in to use a discount code' }));
      return;
    }

    setIsValidatingCode(true);
    setDiscountCodeError(null);

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (session?.access_token) headers['Authorization'] = `Bearer ${session.access_token}`;
      const response = await fetch('/.netlify/functions/validate-discount-code', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'validate',
          code: discountCode.trim().toUpperCase(),
          serviceType: 'lavaggi',
          service_type: 'lavaggi',
          orderTotal: Math.round(calculateTotal() * 100),
          order_total: Math.round(calculateTotal() * 100)
        })
      });

      const rawResult = await response.json();

      if (!response.ok || !rawResult.valid) {
        setDiscountCodeError(rawResult.message || rawResult.error || t({ it: 'Codice non valido', en: 'Invalid code' }));
        setDiscountCodeValid(false);
        setAppliedDiscount(null);
        return;
      }

      // The API may return discount data nested in discountCode or at top level
      const result = { ...rawResult, ...(rawResult.discountCode || {}) };

      if (result.car_wash_used) {
        setDiscountCodeError(t({ it: 'Lo sconto lavaggio di questo codice è già stato utilizzato', en: 'The car wash discount of this code has already been used' }));
        setDiscountCodeValid(false);
        setAppliedDiscount(null);
        return;
      }

      // For birthday codes ONLY: verify the logged-in user matches the code's customer
      // Marketing codes can be used by anyone
      // Skip check if no customer_email/customer_phone is set on the code
      if (result.code_type === 'birthday' && (result.customer_email || result.customer_phone)) {
        const userEmail = user.email?.toLowerCase().trim();
        const userPhone = user.phone?.replace(/[\s\-\+]/g, '');
        const codeCustomerPhone = result.customer_phone?.replace(/[\s\-\+]/g, '');

        const emailMatch = userEmail && result.customer_email && userEmail === result.customer_email.toLowerCase().trim();
        const phoneMatch = userPhone && codeCustomerPhone && (
          userPhone === codeCustomerPhone ||
          userPhone.endsWith(codeCustomerPhone.slice(-9)) ||
          codeCustomerPhone.endsWith(userPhone.slice(-9))
        );

        if (!emailMatch && !phoneMatch) {
          setDiscountCodeError(t({ it: 'Questo codice sconto è riservato a un altro cliente. Verifica di aver effettuato il login con lo stesso account.', en: 'This discount code is reserved for another customer. Make sure you are logged in with the same account.' }));
          setDiscountCodeValid(false);
          setAppliedDiscount(null);
          return;
        }
      }

      // Apply discount based on code type. Postgres NUMERIC arrives as string
      // from supabase-js — coerce so the math + the message render predictably.
      let discountAmount = Number(result.car_wash_discount) || 0;
      let discountType: string = 'car_wash';

      if (result.code_type !== 'birthday' && result.value_type) {
        discountType = result.value_type; // 'fixed' or 'percentage'
        discountAmount = Number(result.value_amount) || 0;
      }

      setDiscountCodeValid(true);
      setAppliedDiscount({
        code: result.code,
        amount: discountAmount || 10,
        type: discountType
      });
      setDiscountCodeError(null);

    } catch (error: any) {
      console.error('Error validating discount code:', error);
      setDiscountCodeError(t({ it: 'Errore nella verifica del codice', en: 'Error verifying the code' }));
      setDiscountCodeValid(false);
    } finally {
      setIsValidatingCode(false);
    }
  };

  const removeDiscount = () => {
    setDiscountCode('');
    setDiscountCodeValid(false);
    setAppliedDiscount(null);
    setDiscountCodeError(null);
  };

  const markDiscountCodeAsUsed = async (bookingId: string) => {
    if (!appliedDiscount?.code) return;

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (session?.access_token) headers['Authorization'] = `Bearer ${session.access_token}`;
      // Use the redeem endpoint, NOT validate. validate-discount-code does
      // not have an "apply_car_wash" handler — calling it here used to
      // silently no-op, leaving birthday / fidelity / admin codes reusable
      // forever after a car wash booking.
      // redeem-discount-code handles BOTH discount_codes (sets status
      // 'deactivated' + writes to discount_code_usages) and the legacy
      // birthday_discount_codes table (sets car_wash_used = true).
      const discountAppliedCents = Math.round(birthdayDiscountAmount * 100);
      await fetch('/.netlify/functions/redeem-discount-code', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          code: appliedDiscount.code,
          bookingId,
          customerName: formData.fullName || formData.email || 'Cliente',
          serviceType: 'lavaggi',
          discountApplied: discountAppliedCents,
        })
      });
      console.log('Discount code redeemed:', appliedDiscount.code);
    } catch (error) {
      console.error('Error redeeming discount code:', error);
    }
  };

  // `alCarrello`: stesse verifiche e stessi dati di una prenotazione
  // normale, ma alla fine il lavaggio finisce nel carrello del sito invece
  // che nella finestra di pagamento.
  const handleSubmit = async (e: React.FormEvent, opzioni?: { alCarrello?: boolean }) => {
    e.preventDefault();
    if (prenotazioniSospese) { setPaymentError(prenotazioniSospese); return; }
    console.log('handleSubmit called');
    console.log('selectedService:', selectedService);
    console.log('validation result:', validate());

    if (!validate() || !hasValidBooking) {
      console.log('Validation failed or no valid booking data');
      if (targaCliente.length < 5) {
        const campo = document.querySelector('input[name="targa"]');
        if (campo && 'scrollIntoView' in campo) (campo as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      return;
    }

    // Supercar / Icon Experience guard: only enforce the pick when at
    // least one car is actually available in the fleet. If the fleet is
    // empty (DB has no vehicles in the right category yet, or all are
    // booked for the chosen window), payment proceeds and admin will
    // manually assign the car after — no shadow row in that case. The
    // customer is never blocked from paying.
    const hasAvailableCar = supercarFleet.some(v => v.available);
    if (experienceTier && experienceItem && hasAvailableCar && !chosenSupercar) {
      setErrors(prev => ({
        ...prev,
        chosenSupercar: t({ it: 'Seleziona il veicolo per completare la prenotazione.', en: 'Pick the vehicle to complete the booking.' }),
      }));
      // Scroll the picker into view
      const picker = document.querySelector('[data-supercar-picker]');
      if (picker && 'scrollIntoView' in picker) (picker as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    // Prepare booking data and open payment modal
    console.log('User object:', user);
    console.log('User ID:', user?.id);

    // L'appuntamento e' sempre ora di ROMA, qualunque fuso abbia il browser
    // del cliente. 31/08/2026: il calcolo dell'offset (corretto) stava qui in
    // copia; ora e' in utils/oraRoma, uno solo per tutto il sito.
    const adjustedDateTime = dataRoma(formData.appointmentDate, formData.appointmentTime);

    // Build service name and ID based on cart items or single service
    const getServiceNames = () => {
      if (hasCartItems) {
        return cartItems.map(item => {
          const name = item.serviceName;
          const qty = item.quantity > 1 ? ` x${item.quantity}` : '';
          const opt = item.option ? ` (${item.option})` : '';
          // I sedili scelti finiscono nel nome del servizio: e' il campo che
          // arriva su WhatsApp, in calendario e sul contratto, dove sapere
          // QUALI sedili trattare conta quanto quanti.
          const seatNames = seatListLabel(item.seats || [], lang);
          const seats = seatNames ? ` [${seatNames}]` : '';
          return `${name}${qty}${opt}${seats}`;
        }).join(', ');
      }
      return lang === 'it' ? selectedService!.name : selectedService!.nameEn;
    };

    const getServiceIds = () => {
      if (hasCartItems) {
        return cartItems.map(item => item.serviceId).join(',');
      }
      return selectedService!.id;
    };

    // Calculate total calendar duration (real working time for admin calendar)
    const totalDurationMinutes = hasCartItems
      ? cartItems.reduce((total, item) => total + getCalendarDurationMinutes(item.serviceId) * item.quantity, 0)
      : getCalendarDurationMinutes(selectedService?.id || '');

    // 2026-05-29: ESPONI auto e targa del CLIENTE come campi top-level
    // sul booking row (e replica in booking_details.vehicleMakeModel /
    // .vehiclePlate) cosi' l'admin (CarWashBookingsTab, CarWashCalendarTab,
    // CalendarTab) li mostra senza dover scavare dentro booking_details.customerVehicle.
    // Prima vehicle_name era hardcoded 'Car Wash Service' e vehicle_plate
    // non veniva mai settato -> targa e auto del cliente sparivano in admin.
    const customerVehicleMakeModel = customerVehicle
      ? [customerVehicle.carMake, customerVehicle.carModel].filter(Boolean).join(' ').trim()
      : '';
    const bookingData = {
      user_id: user?.id || null,
      vehicle_type: 'car',
      vehicle_name: customerVehicleMakeModel || 'Car Wash Service',
      vehicle_plate: targaCliente || null,
      service_type: 'car_wash',
      service_name: getServiceNames(),
      service_id: getServiceIds(),
      duration: `${totalDurationMinutes} min`,
      price_total: Math.round(calculateTotal() * 100), // in cents
      currency: 'EUR',
      customer_name: formData.fullName,
      customer_email: formData.email,
      customer_phone: formData.phone,
      appointment_date: adjustedDateTime.toISOString(),
      appointment_time: formData.appointmentTime,
      booking_details: {
        customer: {
          fullName: formData.fullName,
          email: formData.email,
          phone: formData.phone,
          codiceFiscale: formData.codiceFiscale,
          indirizzo: formData.indirizzo,
          numeroCivico: formData.numeroCivico,
          cittaResidenza: formData.cittaResidenza,
          codicePostale: formData.codicePostale,
          provinciaResidenza: formData.provinciaResidenza,
        },
        notes: formData.notes,
        // `cartItems` e non `cart_items`: e' la chiave che il gestionale
        // legge (scheda prenotazione, modifica, report). Scritta col nome
        // sbagliato, il dettaglio dei servizi scelti sul sito non arrivava
        // in admin: si vedeva solo la riga `service_name`.
        ...(hasCartItems ? { cartItems } : {}),
        ...(customerVehicle || targaCliente ? {
          customerVehicle: { ...(customerVehicle || {}), plate: targaCliente || null },
          // Field aliases che l'admin CarWash modal legge direttamente.
          vehicleMakeModel: customerVehicleMakeModel || null,
          vehiclePlate: targaCliente || null,
          vehicleCategory: customerVehicle?.category || null,
        } : {}),
        ...(primeFlexSelected ? { prime_flex: true, prime_flex_price: PRIME_FLEX_PRICE } : {}),
        // Supercar / Icon Experience: chosen vehicle + window. Used by
        // the credit-wallet branch (createSupercarShadowRow runs client-
        // side immediately after the carwash insert) and by the Nexi
        // callback (which finalizes the booking server-side after
        // payment succeeds and reads this to create the shadow row).
        ...(chosenSupercar && experienceTier && finestraAuto && experienceItem ? {
          supercar_experience: {
            vehicle_id: chosenSupercar.id,
            vehicle_name: chosenSupercar.display_name,
            vehicle_plate: chosenSupercar.plate || null,
            tier: experienceTier,
            duration_label: experienceItem.option || null,
            duration_minutes: experienceDurationMin,
            window_start: finestraAuto.start.toISOString(),
            window_end: finestraAuto.end.toISOString(),
            service_id: experienceItem.serviceId,
            service_name: experienceItem.serviceName,
          },
        } : {}),
      },
      status: 'confirmed',
      payment_status: 'pending',
      payment_method: 'online',
      booked_at: new Date().toISOString()
    };

    console.log('Complete booking data being prepared:', JSON.stringify(bookingData, null, 2));

    // 26/08/2026 — I dati compilati qui finivano SOLO dentro la prenotazione:
    // la scheda cliente restava vuota, e un cliente poteva iscriversi, pagare
    // un lavaggio e comparire in anagrafica come "Cliente" senza telefono ne'
    // codice fiscale. Ora completano anche la sua scheda (solo i campi vuoti).
    // Non si aspetta l'esito e non si blocca nulla: la prenotazione viene
    // prima di tutto.
    if (user?.id) {
      void (async () => {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          if (!session?.access_token) return;
          await fetch('/.netlify/functions/completa-scheda-cliente', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${session.access_token}`,
            },
            body: JSON.stringify({
              dati: {
                fullName: formData.fullName,
                telefono: formData.phone,
                codiceFiscale: formData.codiceFiscale,
                indirizzo: formData.indirizzo,
                numeroCivico: formData.numeroCivico,
                cittaResidenza: formData.cittaResidenza,
                codicePostale: formData.codicePostale,
                provinciaResidenza: formData.provinciaResidenza,
              },
            }),
          });
        } catch (e) {
          console.warn('[carwash] scheda cliente non completata (non blocca la prenotazione):', e);
        }
      })();
    }

    if (opzioni?.alCarrello) {
      await aggiungiAlCarrello(bookingData);
      return;
    }

    console.log('Setting pending booking data and opening modal');
    setPendingBookingData(bookingData);
    setShowPaymentModal(true);
  };

  // Carrello: lo stesso lavaggio che si puo' pagare subito si puo' anche
  // mettere da parte e pagare insieme a un noleggio o a un tour. Cambia solo
  // quando si paga: i dati della prenotazione sono gia' pronti qui.
  const { aggiungi: aggiungiArticolo } = useCarrello();
  const [aggiungendoAlCarrello, setAggiungendoAlCarrello] = useState(false);

  /**
   * `prenotazione` arriva solo da chi ha gia' i dati pronti. Il bottone del
   * modale la chiama senza argomenti: se ci finisse dentro l'evento del
   * click, il carrello proverebbe a salvare un oggetto che rimanda a se
   * stesso e JSON.stringify fallirebbe ("cyclic structures").
   */
  const aggiungiAlCarrello = async (prenotazione?: any) => {
    const passata = prenotazione && typeof prenotazione === 'object' && !('nativeEvent' in prenotazione)
      ? prenotazione
      : null;
    const dati = passata || pendingBookingData;
    if (!dati || aggiungendoAlCarrello) return;
    setAggiungendoAlCarrello(true);
    setPaymentError(null);
    try {
      const quando = formData.appointmentDate && formData.appointmentTime
        ? `${formData.appointmentDate.split('-').reverse().join('/')} ${formData.appointmentTime}`
        : '';
      await aggiungiArticolo({
        tipo: 'lavaggio',
        titolo: dati.service_name || t({ it: 'Lavaggio', en: 'Car wash' }),
        sottotitolo: [quando, dati.vehicle_name, dati.vehicle_plate].filter(Boolean).join(' · '),
        prezzoCents: dati.price_total,
        dati: { booking: dati },
      }, articoloDaModificare ? { sostituisce: articoloDaModificare.id } : undefined);
      setShowPaymentModal(false);
      svuotaIstantaneaLavaggio();
      // In finestra siamo gia' sul catalogo: si chiude e basta, cambiare
      // pagina qui vorrebbe dire ricaricare quella su cui siamo.
      if (inModale) { onConclusa?.(); return; }
      navigate('/prime-wash');
    } catch (e: any) {
      setPaymentError(e?.message || t({ it: 'Non riesco ad aggiungere al carrello.', en: 'Could not add to the cart.' }));
    } finally {
      setAggiungendoAlCarrello(false);
    }
  };

  const handlePayment = async () => {
    if (prenotazioniSospese) { setPaymentError(prenotazioniSospese); return; }
    console.log('handlePayment called with method:', paymentMethod);
    if (!pendingBookingData) {
      console.log('Missing pending booking data');
      return;
    }

    // Ref-based guard: prevents double-tap/double-click even if state hasn't updated yet
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsProcessing(true);
    setPaymentError(null);

    // Track whether we're redirecting to Nexi (don't reset button state during redirect)
    let isRedirecting = false;

    // Safety timeout: auto-reset after 120 seconds (enough for slow networks + Nexi redirect)
    const safetyTimer = setTimeout(() => {
      if (!isRedirecting) {
        isSubmittingRef.current = false;
        setIsProcessing(false);
        setPaymentError(t({ it: "Timeout — riprova il pagamento.", en: "Timeout — please retry the payment." }));
      }
    }, 120000);

    try {
      let bookingDataWithPayment;

      if (paymentMethod === 'credit') {
        // Credit wallet payment requires login
        if (!user?.id) {
          clearTimeout(safetyTimer);
          throw new Error(t({ it: "Devi accedere per procedere.", en: "You must sign in to continue." }));
        }

        const totalAmount = calculateTotal();

        // Check sufficient balance
        const hasBalance = await hasSufficientBalance(user.id, totalAmount, 'car_wash');
        if (!hasBalance) {
          clearTimeout(safetyTimer);
          setPaymentError(t({ it: 'Credito insufficiente', en: 'Insufficient credit' }));
          isSubmittingRef.current = false;
          setIsProcessing(false);
          return;
        }

        // 29/09/2026: niente addebito da qui. Lo fa il database quando la
        // prenotazione viene salvata (trg_dr7_wallet_sync_prenotazione):
        // addebito e prenotazione riescono o falliscono insieme, e se il
        // credito non basta il salvataggio viene rifiutato. Prima si
        // addebitava dal browser e, se l'inserimento falliva, si
        // "rimborsava" con add_credits dal browser.

        // Create booking data for credit payment
        bookingDataWithPayment = {
          ...pendingBookingData,
          payment_status: 'succeeded',
          payment_method: 'credit_wallet'
        };

        // Create booking in database (the DB trigger charges the wallet on insert)
        const { data, error } = await supabase
          .from('bookings')
          .insert(bookingDataWithPayment)
          .select()
          .single();

        if (error) {
          console.error('Database error:', error);
          throw error;
        }

        console.log('Booking created successfully:', data);

        // Supercar / Icon Experience: block the chosen vehicle by inserting
        // a shadow rental row. Non-blocking — logs on failure.
        await createSupercarShadowRow(data);

        // Fire-and-forget: email + WhatsApp (don't block the UI)
        fetch('/.netlify/functions/send-booking-confirmation', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ booking: data })
        }).catch(e => console.error('Email error:', e));

        // Admin WhatsApp
        fetch('/.netlify/functions/send-whatsapp-notification', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ booking: data })
        }).catch(e => console.error('Admin WhatsApp error:', e));

        // Customer WhatsApp via system_messages template
        const custPhone = data.customer_phone || formData.phone;
        if (custPhone) {
          fetch('/.netlify/functions/send-whatsapp-notification', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ booking: data, customPhone: custPhone })
          }).catch(e => console.error('Customer WhatsApp error:', e));
        }

        // Fidelity Card — award points on the wallet-paid car wash booking too.
        // The Nexi callback path covers card payments separately. Idempotent
        // server-side via fidelity_point_awards.booking_id UNIQUE.
        // `keepalive`: subito dopo si va alla pagina di conferma e senza
        // questo il browser puo' annullare la richiesta a meta', lasciando il
        // lavaggio senza punti.
        fetch('/.netlify/functions/award-fidelity-points', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bookingId: data.id }),
          keepalive: true
        }).catch(e => console.error('Fidelity Card award error (non-blocking):', e));

        const emailSent = true;
        const whatsappSent = true;

        // Generate fattura (non-blocking) — skip for Wallet/Gift Card payments
        const skipFatturaForMethod = bookingDataWithPayment.payment_method === 'credit_wallet' || bookingDataWithPayment.payment_method === 'gift_card';
        if (!skipFatturaForMethod) {
          try {
            console.log('Triggering fattura for car wash booking:', data.id);
            fetch('/.netlify/functions/generate-fattura', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ bookingId: data.id, includeIVA: true })
            }).then(res => {
              if (res.ok) console.log('Fattura generated successfully');
              else console.warn('Fattura generation failed:', res.status);
            }).catch(err => console.warn('Fattura generation error (non-blocking):', err));
          } catch (fatturaError) {
            console.warn('Fattura trigger error (non-blocking):', fatturaError);
          }
        } else {
          console.log('Skipping fattura for Wallet/Gift Card payment');
        }

        // Log notification status for debugging
        console.log('Notification status:', { emailSent, whatsappSent, bookingId: data.id });

        // Show warning if emails failed (but don't block the success flow)
        if (!emailSent) {
          console.warn('Booking saved but email notification failed. Webhook backup will send notifications.');
        }

        // Generate WhatsApp prefilled message for customer
        const bookingId = data.id.substring(0, 8).toUpperCase();
        const whatsappServiceName = data.service_name;
        const appointmentDate = new Date(data.appointment_date);
        const customerName = formData.fullName;
        const customerPhone = formData.phone;
        const totalPrice = (data.price_total / 100).toFixed(2);
        const notes = data.booking_details?.notes || '';

        // Format date in Europe/Rome timezone
        const dateOptions: Intl.DateTimeFormatOptions = {
          weekday: 'long',
          day: '2-digit',
          month: 'long',
          year: 'numeric',
          timeZone: 'Europe/Rome'
        };
        const formattedDate = appointmentDate.toLocaleDateString('it-IT', dateOptions);
        // Use the appointment_time field directly (e.g., "16:30") as it's the source of truth
        const formattedTime = data.appointment_time;

        let whatsappMessage = `Ciao! Ho appena completato una prenotazione autolavaggio sul vostro sito.\n\n` +
          `*Dettagli Prenotazione*\n` +
          `*ID:* DR7-${bookingId}\n` +
          `*Nome:* ${customerName}\n` +
          `*Email:* ${formData.email}\n` +
          `*Telefono:* ${customerPhone}\n`;

        whatsappMessage += `\n*Servizio:* ${whatsappServiceName}\n` +
          `*Data e Ora:* ${formattedDate} alle ${formattedTime}\n` +
          `*Pagamento:* Credit Wallet\n`;

        if (notes) {
          whatsappMessage += `*Note:* ${notes}\n`;
        }

        if (appliedDiscount) {
          whatsappMessage += `*Sconto:* ${appliedDiscount.code} (-€${birthdayDiscountAmount})\n`;
        }

        whatsappMessage += `*Totale:* €${totalPrice}\n\n` +
          `Grazie!`;

        // WhatsApp is sent server-side via send-whatsapp-notification, no browser tab needed

        // Mark birthday discount code as used
        if (appliedDiscount && data.id) {
          await markDiscountCodeAsUsed(data.id);
        }

        // Navigate to success page
        navigate('/booking-success', { state: { booking: data } });

      } else {
        // Nexi card payment - redirect to Nexi
        console.log('Creating Nexi payment...');

        // Generate Nexi Order ID BEFORE storing pending data
        const timestamp = Date.now().toString().substring(5);
        const random = Math.floor(100 + Math.random() * 900).toString();
        const nexiOrderId = `${timestamp}${random}`;

        console.log('Generated Nexi orderId:', nexiOrderId, 'Length:', nexiOrderId.length);

        // Prepare booking data with Nexi-specific fields
        const nexiBookingData = {
          ...pendingBookingData,
          payment_status: 'pending',
          payment_method: 'nexi',
          booking_details: {
            ...pendingBookingData.booking_details,
            nexi_order_id: nexiOrderId
          }
        };

        // Store in pending_nexi_bookings (NOT in bookings table)
        // The real booking will only be created AFTER payment succeeds via nexi-callback
        console.log('Storing pending booking...');
        const { error: pendingError } = await supabase
          .from('pending_nexi_bookings')
          .insert({
            nexi_order_id: nexiOrderId,
            booking_data: nexiBookingData
          });

        if (pendingError) {
          console.error('Database error:', pendingError);
          clearTimeout(safetyTimer);
          setPaymentError(
            testoPrenotazioniSospese(pendingError) || `${t({ it: 'Errore database:', en: 'Database error:' })} ${pendingError.message}`
          );
          isSubmittingRef.current = false;
          setIsProcessing(false);
          return;
        }

        console.log('Pending booking stored with nexiOrderId:', nexiOrderId);

        const nexiServiceName = hasCartItems
          ? cartItems.map(i => serviceNameWithSeats(i, lang)).join(', ')
          : (lang === 'it' ? selectedService?.name : selectedService?.nameEn);

        const nexiResponse = await fetch('/.netlify/functions/create-nexi-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            amount: Math.round(calculateTotal() * 100),
            currency: 'EUR',
            orderId: nexiOrderId,
            description: `Lavaggio ${nexiServiceName}`,
            customerEmail: formData.email,
            customerName: formData.fullName
          })
        });

        const nexiData = await nexiResponse.json();
        console.log('Nexi response:', nexiData);

        if (nexiData.success && nexiData.paymentUrl) {
          console.log('Redirecting to Nexi:', nexiData.paymentUrl);
          isRedirecting = true;
          try {
            sessionStorage.setItem('dr7_pending_order', nexiOrderId);
            sessionStorage.setItem('dr7_pending_type', 'booking');
          } catch (e) { /* sessionStorage may be unavailable */ }
          // Prenotazione partita: il carrello tenuto da parte per la freccia
          // "indietro" non serve piu' e non deve riapparire alla visita dopo.
          svuotaIstantaneaLavaggio();
          window.location.href = nexiData.paymentUrl;
          return;
        } else {
          console.error('Nexi payment creation failed:', nexiData);
          setPaymentError(nexiData.error || 'Failed to create Nexi payment');
          isSubmittingRef.current = false;
          setIsProcessing(false);
        }
      }
    } catch (error: any) {
      console.error('Payment error:', error);
      setPaymentError(
        testoPrenotazioniSospese(error) || (error instanceof Error ? error.message : t('Unexpected_error'))
      );
      isSubmittingRef.current = false;
      setIsProcessing(false);
    } finally {
      clearTimeout(safetyTimer);
      // Don't reset isProcessing here — Nexi redirect keeps the page alive briefly
      // and resetting would re-enable the button, allowing double-clicks.
      // Each exit path (success/error) handles its own reset above.
    }
  };

  const handleCloseModal = () => {
    setShowPaymentModal(false);
    setPaymentError(null);
    setPendingBookingData(null);
  };

  if (!hasValidBooking) {
    return (
      <div className={`${classiGuscio} flex items-center justify-center`}>
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-white mx-auto mb-4"></div>
          <p className="text-white">{t({ it: 'Caricamento...', en: 'Loading...' })}</p>
        </div>
      </div>
    );
  }

  // Show loading while checking authentication
  if (loading) {
    return (
      <div className={classiGuscio}>
        <div className="container mx-auto max-w-4xl flex items-center justify-center min-h-[60vh]">
          <div className="text-center">
            <div className="animate-spin rounded-full h-16 w-16 border-b-2 border-dr7-gold mx-auto mb-4"></div>
            <p className="text-white text-lg">{t({ it: 'Caricamento...', en: 'Loading...' })}</p>
          </div>
        </div>
      </div>
    );
  }

  // Require authentication for booking
  if (!user) {
    return (
      <div className={classiGuscio}>
        <div className="container mx-auto max-w-2xl">
          <div className="bg-gray-900 border border-gray-700 rounded-lg p-8 text-center">
            <div className="mb-6">
              <svg className="w-20 h-20 mx-auto text-dr7-gold" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
              </svg>
            </div>
            <h2 className="text-3xl font-bold text-white mb-4">
              {t({ it: 'Accesso Richiesto', en: 'Login Required' })}
            </h2>
            <p className="text-gray-400 mb-8">
              {t({ it: 'Devi essere registrato e aver effettuato l\'accesso per prenotare questo servizio.', en: 'You must be registered and logged in to book this service.' })}
            </p>
            <div className="flex flex-col sm:flex-row gap-4 justify-center">
              <button
                onClick={() => navigate('/signin', { state: { from: location.pathname } })}
                className="px-8 py-3 bg-dr7-gold text-black font-bold hover:bg-dr7-gold/90 transition-colors"
              >
                {t({ it: 'Accedi', en: 'Login' })}
              </button>
              <button
                onClick={() => navigate('/signup', { state: { from: location.pathname } })}
                className="px-8 py-3 bg-gray-700 text-white font-bold hover:bg-gray-600 transition-colors"
              >
                {t({ it: 'Registrati', en: 'Sign Up' })}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={classiGuscio}>
      <div className="container mx-auto max-w-4xl">
        {prenotazioniSospese && <AvvisoServizioSospeso messaggio={prenotazioniSospese} />}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6 }}
        >
          <div className="flex items-center gap-4 mb-2">
            <button
              onClick={() => { if (inModale) { onChiudi?.(); return; } navigate('/car-wash-services'); }}
              className="w-10 h-10 flex items-center justify-center border border-gray-700 text-gray-400 hover:text-white hover:border-white transition-all"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <h1 className="text-4xl font-bold text-white">
              {t({ it: 'Prenota il Servizio', en: 'Book Service' })}
            </h1>
          </div>
          {hasCartItems ? (
            <div className="mb-8">
              {/* Non e' un carrello: sono i servizi di QUESTO appuntamento.
                  Il carrello del sito e' uno solo, quello del chariot in alto
                  (2026-09-12). */}
              <p className="text-gray-400 mb-3">{t({ it: 'I tuoi servizi:', en: 'Your services:' })}</p>
              <div className="bg-gray-900/50 border border-gray-800 rounded-lg p-4 space-y-2">
                {cartItems.map((item, index) => (
                  <div key={index} className="flex justify-between items-center text-white">
                    <span>
                      {item.serviceName}
                      {item.option && <span className="text-gray-400 text-sm ml-2">({item.option})</span>}
                      {item.quantity > 1 && <span className="text-gray-400 text-sm ml-2">x{item.quantity}</span>}
                      {item.seats && item.seats.length > 0 && (
                        <span className="block text-gray-400 text-xs">
                          {seatListLabel(item.seats, lang, ' · ')}
                        </span>
                      )}
                    </span>
                    <span className="font-bold">€{(item.price * item.quantity).toFixed(2)}</span>
                  </div>
                ))}
                <div className="border-t border-gray-700 pt-2 mt-2 flex justify-between items-center">
                  <span className="text-white font-bold">{t({ it: 'Totale', en: 'Total' })}</span>
                  <span className="text-white font-bold text-xl">€{cartTotal.toFixed(2)}</span>
                </div>
              </div>
            </div>
          ) : selectedService ? (
            <p className="text-gray-400 mb-8">
              {lang === 'it' ? selectedService.name : selectedService.nameEn} - €{selectedService.price}
            </p>
          ) : null}

          <form onSubmit={handleSubmit} className="space-y-8">
            {/* 12/09/2026 — Niente piu' "Informazioni Cliente" qui.
                Nome, telefono, codice fiscale e indirizzo sono gia' stati
                dati all'iscrizione: richiederli a ogni prenotazione era un
                doppione. Si leggono in silenzio dal profilo
                (utils/datiFatturaCliente.ts) e viaggiano con la
                prenotazione; se manca qualcosa si completa dal gestionale,
                senza mai fermare il cliente. Stessa regola gia' in vigore
                sulla ricarica del Credit Wallet. */}

            {/* Appointment */}
            <div className="bg-gray-900/50 border border-gray-800 rounded-lg p-8">
              <h2 className="text-2xl font-bold text-white mb-4">
                {t({ it: 'Data e Ora Appuntamento', en: 'Appointment Date & Time' })}
              </h2>
              {/* Gli orari erano scritti qui a mano ("Lun-Ven 9-13 / 15-19")
                  e restavano quelli anche dopo averli cambiati in Centralina.
                  Ora la riga si compone dalla configurazione. */}
              <div className="mb-4 p-3 bg-gray-800/50 rounded-md border border-gray-700">
                <p className="text-sm text-gray-300">
                  <span className="font-semibold text-white">
                    {t({ it: 'Orari di apertura:', en: 'Opening hours:' })}
                  </span>
                  {' '}
                  {orariPronti ? riassuntoSettimana(lang === 'it' ? 'it' : 'en') : '…'}
                </p>
              </div>
              {/* Stesso calendario di Terra, Mare e Casa: prima il giorno,
                  poi gli orari che in quel giorno sono davvero liberi. */}
              <button
                type="button"
                onClick={() => setCalendarioAperto(true)}
                className="w-full border border-gray-700 bg-gray-800 p-4 text-left transition-colors hover:border-white"
              >
                {formData.appointmentDate && formData.appointmentTime ? (
                  <>
                    <span className="block text-white capitalize">
                      {new Date(`${formData.appointmentDate}T12:00:00`).toLocaleDateString(lang === 'it' ? 'it-IT' : 'en-GB', { weekday: 'long', day: '2-digit', month: 'long' })}
                      {' · '}{formData.appointmentTime}
                    </span>
                    <span className="mt-1 block text-xs text-gray-400">
                      {t({ it: 'Tocca per cambiare', en: 'Tap to change' })}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="block text-white">{t({ it: 'Scegli giorno e orario *', en: 'Pick day and time *' })}</span>
                    <span className="mt-1 block text-xs text-gray-400">
                      {t({ it: 'Prima il giorno, poi gli orari liberi di quel giorno', en: 'Day first, then the times free on that day' })}
                    </span>
                  </>
                )}
              </button>
              {(errors.appointmentDate || errors.appointmentTime) && (
                <p className="text-xs text-red-400 mt-2 font-semibold">{errors.appointmentDate || errors.appointmentTime}</p>
              )}
            </div>

            {/* ─── Supercar / Icon Experience: vehicle picker ──────────
                Visible when the cart contains a supercar/icon experience
                with a duration option. Cards are loaded from the fleet
                netlify function and filtered for availability against the
                chosen appointment window. */}
            {experienceTier && experienceItem && experienceItem.option && (
              <div className="bg-gray-900/50 border border-yellow-500/40 rounded-lg p-8" data-supercar-picker>
                <h2 className="text-2xl font-bold text-white mb-2">
                  {t({ it: 'Scegli il tuo veicolo', en: 'Choose your vehicle' })} · {experienceItem.serviceName}
                </h2>
                <p className="text-sm text-gray-400 mb-6">
                  {t({ it: 'Scegli prima l\'auto, poi per quante ore. Accanto a ogni auto vedi da che ora e per quante ore e\' libera.', en: 'Choose the car first, then for how many hours. Next to each car you see from what time and for how many hours it is free.' })}
                </p>

                {!formData.appointmentDate || !formData.appointmentTime ? (
                  <div className="p-4 rounded-lg border border-amber-500/30 bg-amber-500/10 text-sm text-amber-300">
                    {t({ it: 'Seleziona prima la data e l\'orario sopra per vedere le auto disponibili.', en: 'Pick a date and time above first to see available cars.' })}
                  </div>
                ) : fleetLoading ? (
                  <div className="text-sm text-gray-400">{t({ it: 'Caricamento flotta...', en: 'Loading fleet...' })}</div>
                ) : supercarFleet.length === 0 ? (
                  <div className="p-4 rounded-lg border border-amber-500/30 bg-amber-500/10 text-sm text-amber-300 space-y-1">
                    <p>
                      {t({ it: 'Nessun veicolo di questa categoria disponibile in flotta al momento.', en: 'No vehicle of this category available in the fleet right now.' })}
                    </p>
                    <p className="text-xs text-amber-300/80">
                      {t({ it: 'Puoi comunque prenotare l\'esperienza: il nostro team ti contatterà per assegnarti il veicolo.', en: 'You can still book the experience: our team will contact you to assign the vehicle.' })}
                    </p>
                  </div>
                ) : !supercarFleet.some(v => v.available) ? (
                  <div className="p-4 rounded-lg border border-amber-500/30 bg-amber-500/10 text-sm text-amber-300 space-y-1">
                    <p>
                      {t({ it: 'Tutti i veicoli sono occupati nella finestra scelta.', en: 'All vehicles are busy in the chosen window.' })}
                    </p>
                    <p className="text-xs text-amber-300/80">
                      {t({ it: 'Prova a cambiare orario, oppure prenota comunque: il nostro team ti contatterà per riassegnarti l\'orario.', en: 'Try a different time, or book anyway: our team will reach out to reschedule.' })}
                    </p>
                  </div>
                ) : (
                  // 23/11/2026: elenco a tendina come il noleggio. Accanto a ogni
                  // auto: da che ora e per quante ore e' libera (stesso calcolo
                  // del gestionale, sul calendario vero).
                  <div className="space-y-3">
                    <select
                      value={chosenSupercar?.id || ''}
                      onChange={(e) => setChosenSupercar(supercarFleet.find(v => v.id === e.target.value && v.available) || null)}
                      className="w-full bg-gray-800 border border-gray-700 text-white p-3 text-sm focus:border-yellow-400 focus:outline-none"
                    >
                      <option value="">{t({ it: '— Scegli l\'auto —', en: '— Choose the car —' })}</option>
                      {supercarFleet.map((vehicle) => (
                        <option key={vehicle.id} value={vehicle.id} disabled={!vehicle.available}>
                          {etichettaAutoCortesia(vehicle)}
                        </option>
                      ))}
                    </select>
                    {chosenSupercar && opzioniOre.length > 0 && (
                      <div>
                        <div className="text-sm text-gray-300 mb-2">{t({ it: 'Per quante ore?', en: 'For how many hours?' })}</div>
                        <div className="flex flex-wrap gap-2">
                          {opzioniOre.map(o => {
                            const possibile = o.ore <= (chosenSupercar.ore_max ?? 0);
                            const attiva = experienceItem?.option === o.label;
                            return (
                              <button
                                key={o.label}
                                type="button"
                                disabled={!possibile}
                                onClick={() => setOraScelta({ label: o.label, price: o.price })}
                                className={`px-3 py-2 text-sm border transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${attiva ? 'border-yellow-400 bg-yellow-400/15 text-yellow-300' : 'border-gray-700 bg-gray-800 text-white hover:border-yellow-400/60'}`}
                              >
                                {o.label} · €{o.price % 1 === 0 ? o.price : o.price.toFixed(2)}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                    {chosenSupercar && finestraAuto && (
                      <p className="text-sm text-yellow-300">
                        {t({ it: 'Auto dalle', en: 'Car from' })} {oraRomaBreve(finestraAuto.start)} {t({ it: 'alle', en: 'to' })} {oraRomaBreve(finestraAuto.end)}
                        {experienceWindow && finestraAuto.start.getTime() > experienceWindow.start.getTime()
                          ? ` · ${t({ it: 'si libera dopo l\'inizio del lavaggio', en: 'it becomes free after your wash starts' })}`
                          : ''}
                      </p>
                    )}
                  </div>
                )}

                {experienceTier && formData.appointmentDate && formData.appointmentTime && supercarFleet.length > 0 && !chosenSupercar && (
                  <p className="text-xs text-amber-400 mt-3">
                    {t({ it: 'Seleziona un veicolo per completare la prenotazione.', en: 'Select a vehicle to complete the booking.' })}
                  </p>
                )}
                {errors.chosenSupercar && (
                  <p className="text-xs text-red-400 mt-2 font-semibold">{errors.chosenSupercar}</p>
                )}
              </div>
            )}

            {/* Targa: solo se non e' arrivata dalla pagina dei servizi */}
            {!customerVehicle?.plate && (
              <div className="bg-gray-900/50 border border-gray-800 rounded-lg p-8">
                <h2 className="text-2xl font-bold text-white mb-6">
                  {t({ it: 'Targa del veicolo', en: 'Vehicle plate' })}
                </h2>
                <input
                  type="text"
                  name="targa"
                  value={targaManuale}
                  onChange={(e) => {
                    setTargaManuale(e.target.value.toUpperCase());
                    if (errors.targa) setErrors(prev => { const n = { ...prev }; delete n.targa; return n; });
                  }}
                  autoCapitalize="characters"
                  placeholder={t({ it: 'Es. EX117YA', en: 'E.g. EX117YA' })}
                  className="w-full bg-gray-800 border-gray-700 rounded-md p-3 text-white font-mono uppercase"
                />
                {errors.targa && (
                  <p className="text-xs text-red-400 mt-2 font-semibold">{errors.targa}</p>
                )}
              </div>
            )}

            {/* Notes */}
            <div className="bg-gray-900/50 border border-gray-800 rounded-lg p-8">
              <h2 className="text-2xl font-bold text-white mb-6">
                {t({ it: 'Note Aggiuntive', en: 'Additional Notes' })}
              </h2>
              <textarea
                name="notes"
                value={formData.notes}
                onChange={handleChange}
                rows={4}
                placeholder={t({ it: 'Richieste speciali o note...', en: 'Special requests or notes...' })}
                className="w-full bg-gray-800 border-gray-700 rounded-md p-3 text-white"
              />
            </div>

            {/* Prime Flex — Cancellation protection */}
            <div className="bg-gray-900/50 border border-gray-800 rounded-lg p-8">
              <div
                className={`p-4 border-2 cursor-pointer transition-colors ${primeFlexSelected
                  ? 'border-green-500 bg-green-500/10' : 'border-gray-600 hover:border-gray-500'}`}
                onClick={() => setPrimeFlexSelected(!primeFlexSelected)}
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex items-start gap-3 min-w-0">
                    <input type="checkbox" checked={primeFlexSelected} onChange={() => {}} className="h-5 w-5 mt-0.5 flex-shrink-0" />
                    <div className="min-w-0">
                      <span className="font-bold text-white">{t({ it: 'DR7 FLEX', en: 'DR7 FLEX' })}</span>
                      <ul className="text-sm text-gray-400 mt-2 space-y-1 list-disc list-inside marker:text-yellow-400">
                        <li>{t({ it: "Cancellazione consentita fino al giorno stesso del servizio.", en: "Cancellation allowed up to the day of the service." })}</li>
                        <li>{t({ it: "Rimborso del 90% in credito DR7 Wallet per utilizzi futuri.", en: "90% refunded as DR7 Wallet credit for future use." })}</li>
                        <li>{t({ it: "È possibile 1 solo spostamento gratuito, salvo eventuale differenza di prezzo.", en: "One free reschedule is allowed, subject to any price difference." })}</li>
                        <li>{t({ it: "Nessuna perdita totale dell'importo, salvo promozioni non rimborsabili o mancata presentazione.", en: "No total loss of the amount, except for non-refundable promotions or no-shows." })}</li>
                      </ul>
                    </div>
                  </div>
                  <span className="font-bold text-yellow-400 whitespace-nowrap ml-4 mt-0.5 flex-shrink-0">€{PRIME_FLEX_PRICE.toFixed(2)}</span>
                </div>
              </div>
            </div>

            {/* Codice Sconto - Hidden for scooter wash */}
            {serviceId !== 'scooter-wash' && (
            <div className="bg-gray-900/50 border border-gray-800 rounded-lg p-8">
              <h2 className="text-2xl font-bold text-white mb-6">
                {t({ it: 'Codice Sconto', en: 'Discount Code' })}
              </h2>
              {appliedDiscount ? (
                <div className="flex items-center justify-between p-4 bg-green-900/30 border border-green-500/50 rounded-lg">
                  <div>
                    <p className="text-green-400 font-bold">{appliedDiscount.code}</p>
                    <p className="text-green-300 text-sm">
                      {appliedDiscount.type === 'percentage'
                        ? <>{t({ it: 'Sconto del', en: 'Discount of' })} {Math.round(Number(appliedDiscount.amount))}% {t({ it: 'applicato', en: 'applied' })} (-€{birthdayDiscountAmount.toFixed(2)})</>
                        : <>{t({ it: 'Sconto di', en: 'Discount of' })} €{Number(appliedDiscount.amount).toFixed(2)} {t({ it: 'applicato', en: 'applied' })}</>}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={removeDiscount}
                    className="text-red-400 hover:text-red-300 text-sm underline"
                  >
                    {t({ it: 'Rimuovi', en: 'Remove' })}
                  </button>
                </div>
              ) : (
                <div className="flex gap-3">
                  <input
                    type="text"
                    value={discountCode}
                    onChange={(e) => setDiscountCode(e.target.value.toUpperCase())}
                    placeholder={t({ it: "Inserisci codice (es. BDAY-XXXX-XXXX)", en: "Enter code (e.g. BDAY-XXXX-XXXX)" })}
                    className="flex-1 px-4 py-3 bg-gray-800 border border-gray-700 rounded-lg text-white placeholder-gray-400 uppercase"
                  />
                  <button
                    type="button"
                    onClick={validateDiscountCode}
                    disabled={isValidatingCode || !discountCode.trim()}
                    className="px-6 py-3 bg-white text-black font-bold hover:bg-gray-200 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {isValidatingCode ? t({ it: 'Verifica...', en: 'Checking...' }) : t({ it: 'Applica', en: 'Apply' })}
                  </button>
                </div>
              )}
              {discountCodeError && (
                <p className="text-red-400 text-sm mt-3">{discountCodeError}</p>
              )}
            </div>
            )}

            {/* Total & Submit */}
            <div className="bg-gray-900/50 border border-gray-800 rounded-lg p-8">
              <div className="flex justify-between items-center mb-3 text-gray-400">
                <span>{t({ it: 'Subtotale', en: 'Subtotal' })}</span>
                <span>€{getBasePrice().toFixed(2)}</span>
              </div>
              {primeFlexSelected && (
                <div className="flex justify-between items-center mb-3 text-green-400">
                  <span>{t({ it: 'DR7 Flex', en: 'DR7 Flex' })}</span>
                  <span>+€{PRIME_FLEX_PRICE.toFixed(2)}</span>
                </div>
              )}
              {birthdayDiscountAmount > 0 && (
                <div className="flex justify-between items-center mb-3 text-yellow-400">
                  <span>{t({ it: 'Sconto', en: 'Discount' })} ({appliedDiscount?.code})</span>
                  <span>-€{birthdayDiscountAmount.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between items-center mb-6">
                <span className="text-2xl font-bold text-white">
                  {t({ it: 'Totale', en: 'Total' })}
                </span>
                <span className="text-4xl font-bold text-white">€{calculateTotal().toFixed(2)}</span>
              </div>

              {errors.form && (
                <p className="text-sm text-red-400 bg-red-900/20 border border-red-800 rounded p-3 mb-4">
                  {errors.form}
                </p>
              )}

              {/* L'errore del carrello si vedeva solo dentro la finestra di
                  pagamento: da qui il pulsante sembrava non fare niente. */}
              {paymentError && !showPaymentModal && (
                <p className="text-sm text-red-400 bg-red-900/20 border border-red-800 rounded p-3 mb-4">
                  {paymentError}
                </p>
              )}

              {/* Due strade sole, come su qualunque negozio: PRENOTA ORA paga
                  subito questo lavaggio, Aggiungi al carrello lo mette da
                  parte per pagarlo insieme al resto. */}
              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full bg-white text-black font-bold py-4 px-6 hover:bg-gray-200 transition-colors disabled:opacity-60"
              >
                {t({ it: 'PRENOTA ORA', en: 'BOOK NOW' })}
              </button>

              {/* Stesso lavaggio, pagato dopo insieme al resto del carrello
                  del sito (il chariot in alto a destra). */}
              <button
                type="button"
                onClick={(e) => handleSubmit(e, { alCarrello: true })}
                disabled={isSubmitting || aggiungendoAlCarrello}
                className="w-full mt-3 border border-gray-600 text-white font-bold py-4 px-6 text-sm uppercase tracking-[0.18em] hover:bg-gray-800 transition-colors disabled:opacity-60"
              >
                {aggiungendoAlCarrello
                  ? t({ it: 'Aggiungo…', en: 'Adding…' })
                  : testiCarrello.aggiungi}
              </button>
            </div>
          </form>
        </motion.div>
      </div>

      {/* Payment Modal */}
      <AnimatePresence>
        {showPaymentModal && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-50 p-4"
            onClick={handleCloseModal}
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="bg-gray-900 border border-gray-700 rounded-lg p-6 md:p-8 max-w-md w-full"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-2xl font-bold text-white">
                  {t({ it: 'Completa il Pagamento', en: 'Complete Payment' })}
                </h2>
                <button
                  onClick={handleCloseModal}
                  className="text-gray-400 hover:text-white text-2xl"
                >
                  ✕
                </button>
              </div>

              <div className="mb-6 p-4 bg-gray-800 rounded-lg">
                {hasCartItems ? (
                  <>
                    <div className="text-sm text-gray-300 mb-2">{t({ it: 'Servizi:', en: 'Services:' })}</div>
                    <div className="space-y-1 mb-3">
                      {cartItems.map((item, index) => (
                        <div key={index} className="flex justify-between text-sm">
                          <span className="text-white">
                            {item.serviceName}
                            {item.option && <span className="text-gray-400 ml-1">({item.option})</span>}
                            {item.quantity > 1 && <span className="text-gray-400 ml-1">x{item.quantity}</span>}
                            {item.seats && item.seats.length > 0 && (
                              <span className="block text-gray-400 text-xs">
                                {seatListLabel(item.seats, lang, ' · ')}
                              </span>
                            )}
                          </span>
                          <span className="text-white">€{(item.price * item.quantity).toFixed(2)}</span>
                        </div>
                      ))}
                    </div>
                  </>
                ) : (
                  <div className="flex justify-between text-sm text-gray-300 mb-2">
                    <span>{t({ it: 'Servizio', en: 'Service' })}:</span>
                    <span className="text-white font-semibold">
                      {lang === 'it' ? selectedService?.name : selectedService?.nameEn}
                    </span>
                  </div>
                )}
                <div className="border-t border-gray-700 my-3"></div>
                <div className="flex justify-between text-sm text-gray-300 mb-1">
                  <span>{t({ it: 'Subtotale:', en: 'Subtotal:' })}</span>
                  <span>€{getBasePrice().toFixed(2)}</span>
                </div>
                {primeFlexSelected && (
                  <div className="flex justify-between text-sm text-green-400 mb-1">
                    <span>{t({ it: 'DR7 Flex:', en: 'DR7 Flex:' })}</span>
                    <span>+€{PRIME_FLEX_PRICE.toFixed(2)}</span>
                  </div>
                )}
                {birthdayDiscountAmount > 0 && (
                  <div className="flex justify-between text-sm text-yellow-400 mb-1">
                    <span>{t({ it: 'Sconto', en: 'Discount' })} ({appliedDiscount?.code}):</span>
                    <span>-€{birthdayDiscountAmount.toFixed(2)}</span>
                  </div>
                )}
                <div className="flex justify-between text-lg font-bold text-white">
                  <span>{t({ it: 'Totale', en: 'Total' })}:</span>
                  <span>€{calculateTotal().toFixed(2)}</span>
                </div>
              </div>

              {/* Payment Method Selector */}
              <div className="mb-6">
                <label className="block text-sm font-medium text-gray-300 mb-3">
                  {t({ it: 'Metodo di Pagamento', en: 'Payment Method' })}
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('credit')}
                    className={`p-4 border-2 transition-all ${paymentMethod === 'credit'
                      ? 'border-white bg-white/10'
                      : 'border-gray-700 bg-gray-800 hover:border-gray-600'
                      }`}
                  >
                    <div className="text-center">
                      <div className="text-sm font-semibold text-white mb-1">
                        {t({ it: 'Credit Wallet', en: 'Credit Wallet' })}
                      </div>
                      {!isLoadingBalance && (
                        <div className="text-xs text-gray-400">
                          {t({ it: 'Saldo: ', en: 'Balance: ' })}€{creditBalance.toFixed(2)}
                        </div>
                      )}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMethod('nexi')}
                    className={`p-4 border-2 transition-all ${paymentMethod === 'nexi'
                      ? 'border-white bg-white/10'
                      : 'border-gray-700 bg-gray-800 hover:border-gray-600'
                      }`}
                  >
                    <div className="text-center">
                      <div className="text-sm font-semibold text-white mb-1">
                        {t({ it: 'Carta', en: 'Card' })}
                      </div>
                      <div className="text-xs text-gray-400">{t({ it: 'Visa, Mastercard', en: 'Visa, Mastercard' })}</div>
                    </div>
                  </button>
                </div>
              </div>

              {paymentMethod === 'nexi' ? (
                <>
                  <div className="mb-6 p-4 bg-blue-900/20 border border-blue-500/30 rounded-lg">
                    <div className="flex items-start gap-3">
                      <svg className="w-6 h-6 text-blue-400 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                      </svg>
                      <div>
                        <h3 className="text-white font-semibold mb-1">
                          {t({ it: 'Pagamento Sicuro con Nexi', en: 'Secure Payment with Nexi' })}
                        </h3>
                        <p className="text-gray-400 text-sm">
                          {t({ it: 'Sarai reindirizzato alla pagina di pagamento sicura di Nexi per completare la prenotazione.', en: 'You will be redirected to Nexi\'s secure payment page to complete your booking.' })}
                        </p>
                      </div>
                    </div>
                  </div>

                  {paymentError && (
                    <div className="mb-4 p-3 bg-red-900/20 border border-red-800 rounded text-sm text-red-400">
                      {paymentError}
                    </div>
                  )}

                  <button
                    onClick={handlePayment}
                    disabled={isProcessing}
                    className="w-full bg-white text-black font-bold py-3 px-6 hover:bg-gray-200 transition-colors disabled:opacity-60"
                    style={{ touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent' }}
                  >
                    {isProcessing
                      ? (t({ it: 'Reindirizzamento...', en: 'Redirecting...' }))
                      : (<>{t({ it: 'Procedi al Pagamento', en: 'Proceed to Payment' })} €{calculateTotal()}</>)}
                  </button>

                  <p className="text-xs text-gray-400 text-center mt-4">
                    {t({ it: 'Pagamento sicuro elaborato da Nexi', en: 'Secure payment processed by Nexi' })}
                  </p>
                </>
              ) : paymentMethod === 'credit' ? (
                <>
                  <div className="mb-6 p-4 bg-gray-800 rounded-lg">
                    <div className="flex justify-between items-center mb-3">
                      <span className="text-sm text-gray-300">
                        {t({ it: 'Saldo Disponibile', en: 'Available Balance' })}:
                      </span>
                      <span className="text-lg font-bold text-white">€{creditBalance.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-gray-300">
                        {t({ it: 'Costo Servizio', en: 'Service Cost' })}:
                      </span>
                      <span className="text-lg font-bold text-white">€{calculateTotal().toFixed(2)}</span>
                    </div>
                    <div className="border-t border-gray-700 my-3"></div>
                    <div className="flex justify-between items-center">
                      <span className="text-sm text-white font-semibold">
                        {t({ it: 'Saldo Dopo', en: 'Balance After' })}:
                      </span>
                      <span className={`text-lg font-bold ${creditBalance >= calculateTotal() ? 'text-green-400' : 'text-red-400'
                        }`}>
                        €{(creditBalance - calculateTotal()).toFixed(2)}
                      </span>
                    </div>
                  </div>

                  {paymentError && (
                    <div className="mb-4 p-3 bg-red-900/20 border border-red-800 rounded text-sm text-red-400">
                      {paymentError}
                    </div>
                  )}

                  <button
                    onClick={handlePayment}
                    disabled={isProcessing || creditBalance < calculateTotal()}
                    className="w-full bg-white text-black font-bold py-3 px-6 hover:bg-gray-200 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                    style={{ touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent' }}
                  >
                    {isProcessing
                      ? (t({ it: 'Elaborazione...', en: 'Processing...' }))
                      : creditBalance < calculateTotal()
                        ? (t({ it: 'Credito Insufficiente', en: 'Insufficient Credit' }))
                        : t({ it: 'Paga con Credit Wallet', en: 'Pay with Credit Wallet' })}
                  </button>

                  {creditBalance < calculateTotal() && (
                    <p className="text-xs text-gray-400 text-center mt-4">
                      {t({ it: 'Ricarica il tuo Credit Wallet per completare questa prenotazione', en: 'Recharge your Credit Wallet to complete this booking' })}
                    </p>
                  )}
                </>
              ) : null}

              {/* Non e' un secondo modo di pagare: e' lo stesso servizio messo
                  da parte, per pagarlo insieme al resto del carrello. */}
              <button
                onClick={() => { void aggiungiAlCarrello(); }}
                disabled={isProcessing || aggiungendoAlCarrello}
                className="w-full mt-4 border border-gray-600 text-white font-bold py-3 px-6 text-sm uppercase tracking-[0.18em] hover:bg-gray-800 transition-colors disabled:opacity-60"
              >
                {aggiungendoAlCarrello
                  ? t({ it: 'Aggiungo…', en: 'Adding…' })
                  : testiCarrello.aggiungi}
              </button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <CalendarioLavaggio
        aperto={calendarioAperto}
        onClose={() => setCalendarioAperto(false)}
        durataMinuti={durataTotaleMinuti}
        minDate={minDate}
        bloccato={(ymd) => !!blockedRangeFor(ymd)}
        dataIniziale={formData.appointmentDate}
        oraIniziale={formData.appointmentTime}
        onConferma={(data, ora) => {
          setFormData(prev => ({ ...prev, appointmentDate: data, appointmentTime: ora }));
          setErrors(prev => ({ ...prev, appointmentDate: '', appointmentTime: '' }));
        }}
      />
    </div>
  );
};

export default CarWashBookingPage;
