import PhoneInput, { eventoTelefono } from './PhoneInput';
import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { tipoDaEtichetta } from '../../utils/tipoCategoria';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from '../../hooks/useTranslation';
import { Link } from 'react-router-dom';
import { useCurrency } from '../../contexts/CurrencyContext';
import { calculateMultiDayPrice, calculateIncludedKmFromConfig } from '../../utils/multiDayPricing';
import { invalidateVehicleCache } from '../../hooks/useVehicles';
import { useAuth } from '../../hooks/useAuth';
import { useCarrello } from '../../hooks/useCarrello';
import { useBooking } from '../../hooks/useBooking';
import { supabase } from '../../supabaseClient';
import { PICKUP_LOCATIONS as DEFAULT_PICKUP_LOCATIONS, RETURN_LOCATIONS as DEFAULT_RETURN_LOCATIONS } from '../../constants';
import { dateLocale } from '../../utils/i18nDate';

const LOYAL_CUSTOMER_THRESHOLD = 3;
import { getPickupLocations, getReturnLocations } from '../../utils/getLocations';
import type { Booking, RentalItem, DriverTier, TierClassification, PaymentMode } from '../../types';
import { classifyDriverTier } from '../../utils/tierClassification';
import { calcolaCodiceFiscale } from '../../utils/codiceFiscale';
import DocumentUploader from './DocumentUploader';
import CompilaButton from './CompilaButton';
import AddressAutocomplete from './AddressAutocomplete';
import { cercaLuoghiSito, dettaglioLuogoSito } from '../../utils/ricercaLuoghi';
import { preparaFileDocumento } from '../../utils/immagineDocumento';
import CalendarioGiornoOrario from './CalendarioGiornoOrario';
import {
  getUnlimitedKmOptions,
  calculateUnlimitedKmPrice,
  recommendKmPackage,
  isPremiumVehicle,
  isDucatoVehicle,
  isUrbanVehicle
} from '../../data/kmPricingData';
import { checkVehicleAvailability, checkVehiclePartialUnavailability, checkGroupedVehicleAvailability, safeDate, getLateReturnGraceMinutes } from '../../utils/bookingValidation';
import { getSaldoSpendibile, deductCredits, hasSufficientBalance } from '../../utils/creditWallet';
import { calculateDiscountedPrice, getMembershipTierName } from '../../utils/membershipDiscounts';
import { CLUB_PLANS, getClubPlans, getClubTiers } from '../../utils/dr7club';
import { getDr7ClubPlanCopy } from '../../utils/siteCopy';
import { roundToTwoDecimals, eurosToCents } from '../../utils/pricing';
import { fetchWithTimeout } from '../../utils/fetchWithTimeout';
import { useCarWashServices } from '../../hooks/useCarWashServices';
import type { WashService } from '../../pages/CarWashServicesPage';
import { classifyVehicle as classifyWashVehicle } from '../../utils/classifyWashVehicle';
import { lookupTarga, isValidItalianPlate, normalizePlate, type TargaResult } from '../../utils/lookupTarga';
import CalcolaCFButton from './CalcolaCFButton';
import RiquadroCatalogo from './RiquadroCatalogo';
import { useCentralinaProOverlay } from '../../hooks/useCentralinaProConfig';
import { getPickupTimesForDateString, getReturnTimesForDateString } from '../../utils/noleggioHours';
import {
  getMiePrevendite, prevenditeSpendibili, verificaPrevendita,
  utilizziResidui, type PrevenditaCliente,
} from '../../utils/prevendite';
import {
  getPromozione,
  verificaPromozione,
  dateDentroFinestra,
  dettagliPromo as calcolaDettagliPromo,
  noleggioPromoCents,
  dataIt,
  type Promozione,
} from '../../utils/promozioni';
import { useTestiCarrello } from '../../hooks/useTestiCarrello';
import { datiPatenteScheda, luogoNascitaScheda } from '../../utils/datiPatenteScheda';
import { useAspetto } from '../../hooks/useAspetto';
import { useStatoServizi } from '../../hooks/useStatoServizi';
import AvvisoServizioSospeso from './AvvisoServizioSospeso';
import { testoPrenotazioniSospese } from '../../utils/statoServizi';
import { percorsoStorage } from '../../utils/nomeFileSicuro';
import { preavvisoInsufficiente, etichettaPreavviso } from '../../utils/preavvisoServizi';

// Filter out dummy/placeholder names from auth profiles (e.g. "No Name", "User", "Test")
const DUMMY_NAMES = ['no name', 'no-name', 'noname', 'user', 'test', 'unknown', 'n/a', 'none', 'cliente'];
const isRealName = (name: string | null | undefined): string => {
  if (!name) return '';
  const trimmed = name.trim();
  if (!trimmed) return '';
  if (DUMMY_NAMES.includes(trimmed.toLowerCase())) return '';
  return trimmed;
};

// UPSELL_EXTRAS now derived inside the component from the live DB catalog
// (see `upsellExtras` in the component body). Cortesia is excluded as before.

const FUNCTIONS_BASE =
  import.meta.env.VITE_FUNCTIONS_BASE ??
  (location.hostname === 'localhost' || location.hostname === '127.0.0.1'
    ? 'http://localhost:8888'
    : window.location.origin);

// Nexi payment integration

// L'id di un'assicurazione e' il codice che le da' Centralina Pro
// (es. "xtfcs9w3"): non esiste piu' un elenco di nomi fissi.
type KaskoTier = string;

// Helper function to determine vehicle type
// Helper function to determine vehicle type
// Map vehicle type → deposit category key as stored in
// configOverlay.depositOptions.byCategory. The hook keys these by Pro names
// ('supercars' / 'urban' / 'aziendali'), so we return those — and also try
// the legacy DB names ('exotic') as a fallback inside pickDepositOptions.
function vTypeToDepositCategory(vType: 'UTILITARIA' | 'FURGONE' | 'V_CLASS' | 'SUPERCAR'): string {
  if (vType === 'SUPERCAR') return 'supercars'
  if (vType === 'UTILITARIA') return 'urban'
  return 'aziendali' // FURGONE / V_CLASS
}

// Pick deposit options for a vehicle: prefer the per-category set from
// admin Centralina, fall back to the legacy flat tier keys when the
// category override isn't configured.
//
// 2026-05-14: aggiunto rawCategory come PRIMA priorita\'. Senza, le
// categorie nuove create dall'admin in Centralina Pro (es. "Hypercar
// Elite", "Suv Luxury", ecc.) fallivano lookup perche\' getVehicleType
// le bucketizza in 4 tipi fissi -> sempre SUPERCAR/cauzione esotic.
// Ora si controlla direttamente l'id categoria DB; se non c'e\' override
// specifico, fallback al vType legacy.
/**
 * 2026-05-17: Centralized pacchetti KM lookup. Resolves the pacchetti list
 * for a vehicle category with full fallback chain:
 *   1) raw vehicle category id
 *   2) supercars <-> exotic alias (legacy DB mapping)
 *   3) any non-empty pacchetti list (universal fallback so a single
 *      Centralina Pro setup applies to ALL premium cars without per-category
 *      duplication — Porsche 911 etc. were silently missing pacchetti when
 *      their category id didn't match the Pro key).
 *
 * Returns [] when no pacchetti are configured anywhere in Centralina Pro.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function resolvePacchetti(rawCat: string | undefined | null, byCat: Record<string, any[]> | undefined | null): any[] {
  if (!byCat) return []
  const cat = String(rawCat || '').toLowerCase().trim()
  // 2026-05-22 FIX: STRICT — solo alias supercars<->exotic. Niente
  // fallback a categorie diverse. Prima un Fiat Panda (urban) senza
  // pacchetti km configurati cadeva sul primo array non vuoto
  // (supercars) → mostrava i pacchetti supercar a €720/€1262/€42598
  // sulla scheda Panda. Adesso: se la categoria del veicolo non ha
  // pacchetti configurati in Centralina Pro, ritorna [] e l'UI
  // semplicemente non mostra l'opzione pacchetti km.
  const aliases = (cat === 'supercars' || cat === 'supercar') ? ['supercars', 'exotic', 'supercar']
                : cat === 'exotic' ? ['exotic', 'supercars', 'supercar']
                : cat ? [cat]
                : []
  for (const k of aliases) {
    const v = byCat[k]
    if (Array.isArray(v) && v.length > 0) return v
  }
  return []
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function pickDepositOptions(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  configOverlay: any,
  vType: 'UTILITARIA' | 'FURGONE' | 'V_CLASS' | 'SUPERCAR' | undefined,
  depKey: 'TIER_1_RESIDENT' | 'TIER_2_RESIDENT' | 'TIER_1_NON_RESIDENT' | 'TIER_2_NON_RESIDENT',
  rawCategory?: string | null,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): any[] {
  const dOpts = configOverlay?.depositOptions
  if (!dOpts) return []

  const lookup = (key: string): any[] => {
    // PRIORITY 1: raw category id from the vehicle's DB row. Catches
    // categorie create dall'admin in Centralina Pro che non sono nei
    // 4 bucket legacy.
    if (rawCategory && typeof rawCategory === 'string') {
      const id = rawCategory.toLowerCase().trim()
      if (id) {
        // Alias supercars<->exotic per coerenza con configLookup.
        const aliases = (id === 'supercars' || id === 'supercar') ? ['supercars', 'exotic', 'supercar']
                      : id === 'exotic' ? ['exotic', 'supercars', 'supercar']
                      : (id === 'supercar' ? ['supercar', 'supercars', 'exotic'] : [id])
        for (const k of aliases) {
          const byCat = dOpts.byCategory?.[k]
          const fromCat = byCat?.[key]
          if (Array.isArray(fromCat) && fromCat.length > 0) return fromCat
        }
      }
    }

    // PRIORITY 2: bucketed vType (legacy 4-way mapping). Mantiene il
    // comportamento storico per veicoli senza categoria DB.
    if (vType) {
      const cat = vTypeToDepositCategory(vType)
      const candidates = [cat]
      if (cat === 'supercars') candidates.push('exotic')
      if (cat === 'aziendali') candidates.push('furgone')
      for (const k of candidates) {
        const byCat = dOpts.byCategory?.[k]
        const fromCat = byCat?.[key]
        if (Array.isArray(fromCat) && fromCat.length > 0) return fromCat
      }
    }

    // PRIORITY 3: flat tier key (legacy default)
    return dOpts[key] || []
  }

  const primary = lookup(depKey)
  // SAFETY: se la cauzione non-residente non è configurata in Centralina Pro
  // (lista vuota), ripiega su quella residente così la prenotazione non si
  // rompe (mostra le opzioni residente invece di un elenco vuoto). L'admin può
  // poi configurare le opzioni non-residente in Centralina Pro > Cauzioni.
  if ((!primary || primary.length === 0) && depKey.includes('NON_RESIDENT')) {
    return lookup(depKey.replace('NON_RESIDENT', 'RESIDENT'))
  }
  return primary || []
}

/**
 * 20/09/2026 (direzione): il tipo di veicolo si legge dall'ETICHETTA della
 * categoria scritta in Centralina Pro, non dal suo id.
 *
 * Gli id sono storici e non dicono piu' quello che contengono: `urban` e'
 * etichettato "Hypercar" (M8 800cv, GLE 63, SL55, Macan GTS), `aziendali` e'
 * "Supercar" (RS3, A45S, Cayenne S), `scooter` e' "Urban" (Ypsilon, Yaris).
 * Leggendo l'id, una RS3 passava per furgone e una M8 per utilitaria.
 *
 * Non si rinomina nulla: la Centralina e la tab Veicoli restano come sono, e'
 * il codice che smette di indovinare. Etichetta sconosciuta o categorie non
 * ancora caricate = si ricade esattamente sul comportamento di prima.
 */
let ETICHETTE_CATEGORIA: Record<string, string> = {};
function impostaEtichetteCategoria(cats: Array<{ id: string; label: string }> | undefined) {
  if (!cats || cats.length === 0) return;
  const nuove: Record<string, string> = {};
  for (const c of cats) {
    if (c && c.id) nuove[String(c.id).toLowerCase().trim()] = String(c.label ?? '');
  }
  ETICHETTE_CATEGORIA = nuove;
}
function getVehicleType(item: RentalItem, categoryContext?: string): 'UTILITARIA' | 'FURGONE' | 'V_CLASS' | 'SUPERCAR' {
  if (!item || !item.name) return 'SUPERCAR';

  // Robust Context-Based Classification
  if (categoryContext === 'urban-cars') return 'UTILITARIA';
  if (categoryContext === 'corporate-fleet') {
    const name = item.name.toLowerCase();
    if (name.includes('ducato') || name.includes('furgone')) return 'FURGONE';
    if (name.includes('vito') || name.includes('v class') || name.includes('v-class') || name.includes('classe v')) return 'V_CLASS';
    return 'UTILITARIA'; // Fallback for corporate fleet
  }

  // PRIMARY signal: vehicle.category from DB (set by admin in Centralina Pro
  // Categorie & Veicoli). This bypasses brittle name parsing — if the admin
  // tags a vehicle as 'aziendali', it's aziendali regardless of its name.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dbCat = String(((item as any).category ?? '')).toLowerCase().trim();

  // Prima l'etichetta della categoria: e' quella che l'operatore vede e
  // mantiene nella tab Veicoli, ed e' l'unica che dice davvero cos'e'.
  const tipoEtichetta = tipoDaEtichetta(ETICHETTE_CATEGORIA[dbCat] || '');
  if (tipoEtichetta === 'FURGONE') {
    const n = item.name.toLowerCase();
    if (n.includes('vito') || n.includes('v class') || n.includes('v-class') || n.includes('classe v')) return 'V_CLASS';
    return 'FURGONE';
  }
  if (tipoEtichetta) return tipoEtichetta;

  // Senza etichetta utile si resta sul vecchio riconoscimento per id.
  if (dbCat === 'aziendali' || dbCat === 'furgone') {
    const n = item.name.toLowerCase();
    if (n.includes('vito') || n.includes('v class') || n.includes('v-class') || n.includes('classe v')) return 'V_CLASS';
    return 'FURGONE';
  }
  if (dbCat === 'urban' || dbCat === 'utilitaria') return 'UTILITARIA';
  if (dbCat === 'exotic' || dbCat === 'supercar' || dbCat === 'supercars') return 'SUPERCAR';

  // Name-based fallback only when DB category is missing.
  const name = item.name.toLowerCase();
  const id = item.id ? item.id.toLowerCase() : '';

  if (id.startsWith('urban-car-') || name.includes('polo') || name.includes('utilitaria') || name.includes('clio') || name.includes('captur') || name.includes('panda') || name.includes('500') || name.includes('smart') || name.includes('twingo') || name.includes('ypsilon')) return 'UTILITARIA';
  if (name.includes('ducato') || name.includes('furgone')) return 'FURGONE';
  if (name.includes('vito') || name.includes('v class') || name.includes('v-class') || name.includes('classe v')) return 'V_CLASS';
  return 'SUPERCAR'; // Default to supercar for luxury cars
}

const calculateAgeFromDDMMYYYY = (dateString: string): number => {
  if (!dateString) return 0;

  // Support both YYYY-MM-DD (date input) and DD/MM/YYYY (legacy)
  let birthDate: Date;
  if (dateString.includes('/')) {
    // DD/MM/YYYY format
    if (!/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(dateString)) return 0;
    const [d, m, y] = dateString.split('/');
    const day = parseInt(d, 10);
    const month = parseInt(m, 10) - 1;
    const year = parseInt(y, 10);
    if (isNaN(day) || isNaN(month) || isNaN(year)) return 0;
    birthDate = new Date(year, month, day);
    if (birthDate.getFullYear() !== year || birthDate.getMonth() !== month || birthDate.getDate() !== day) return 0;
  } else {
    // YYYY-MM-DD format (from date input)
    birthDate = safeDate(dateString);
    if (isNaN(birthDate.getTime())) return 0;
  }

  const today = new Date();
  let age = today.getFullYear() - birthDate.getFullYear();
  const diffM = today.getMonth() - birthDate.getMonth();
  if (diffM < 0 || (diffM === 0 && today.getDate() < birthDate.getDate())) age--;
  return age < 0 ? 0 : age;
};

const calculateYearsSince = (dateString: string): number => {
  if (!dateString) return 0;
  const sinceDate = safeDate(dateString);
  if (isNaN(sinceDate.getTime())) return 0;

  const today = new Date();
  let years = today.getFullYear() - sinceDate.getFullYear();
  const diffM = today.getMonth() - sinceDate.getMonth();
  if (diffM < 0 || (diffM === 0 && today.getDate() < sinceDate.getDate())) years--;
  return years < 0 ? 0 : years;
};

/**
 * Le date che il sistema legge dai documenti arrivano in YYYY-MM-DD; a
 * schermo si mostrano sempre in gg/mm/aaaa.
 */
const dataItaliana = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const [anno, mese, giorno] = String(iso).split('-');
  if (!anno || !mese || !giorno) return String(iso);
  return `${giorno}/${mese}/${anno}`;
};

const createItalyDateTime = (dateStr: string, timeStr: string) => {
  if (!dateStr || !timeStr) return new Date();
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hours, minutes] = (timeStr || '10:30').split(':').map(Number);
  if (isNaN(year) || isNaN(month) || isNaN(day) || isNaN(hours) || isNaN(minutes)) return new Date();
  const checkDate = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  const italyFormatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome',
    hour: '2-digit',
    hour12: false
  });
  const italyNoonHour = parseInt(italyFormatter.format(checkDate));
  const italyOffset = italyNoonHour - 12;
  return new Date(Date.UTC(year, month - 1, day, hours - italyOffset, minutes, 0, 0));
};

// === Km inclusi per durata ===
// 1gg=100, 2gg=180, 3gg=240, 4gg=280, 5gg=300, dal 5° giorno in poi +60/giorno
// calculateIncludedKm is now driven by admin config via calculateIncludedKmFromConfig.
// The inline wrapper is kept for backward compat; receives config at call site.
const calculateIncludedKm = (days: number, kmConfig?: { table: Record<string, number>; extra_per_day: number } | null) => {
  return calculateIncludedKmFromConfig(days, kmConfig);
};

interface CarBookingWizardProps {
  item: RentalItem;
  categoryContext?: string;
  onBookingComplete: (booking: Booking) => void;
  onClose: () => void;
}

const CarBookingWizard: React.FC<CarBookingWizardProps> = ({ item, categoryContext, onBookingComplete, onClose }) => {
  const aspetto = useAspetto();
  const { t, lang, getTranslated } = useTranslation();
  // Il testo del pulsante arriva dal gestionale (Sito > Lavaggio > Carrello):
  // una casella sola per tutti i punti in cui si aggiunge qualcosa.
  const testiCarrello = useTestiCarrello();
  const { currency } = useCurrency();
  const { user, loading: authLoading } = useAuth();
  // Carrello: il noleggio configurato si puo' pagare subito oppure mettere
  // da parte e pagare insieme a lavaggi, tour e resto dell'ordine.
  const { aggiungi: aggiungiArticolo } = useCarrello();
  const { initialSearchDates } = useBooking();
  const [pickupLocs, setPickupLocs] = useState(DEFAULT_PICKUP_LOCATIONS);
  const [returnLocs, setReturnLocs] = useState(DEFAULT_RETURN_LOCATIONS);
  useEffect(() => {
    let c = false;
    Promise.all([getPickupLocations(), getReturnLocations()]).then(([p, r]) => {
      if (c) return;
      setPickupLocs(p);
      setReturnLocs(r);
    });
    return () => { c = true; };
  }, []);

  // --- Centralina Pro is the ONLY pricing source ---
  // No legacy fallback: every price comes from the admin Centralina Pro tab.
  // 20/09/2026: la lettura sta QUI, prima di `vehicleType`, perche' il tipo di
  // veicolo si ricava dall'etichetta della categoria. Piu' in basso sarebbe
  // usata prima di esistere e il wizard non aprirebbe.
  const { overlay: configOverlay, snapshot: proSnapshot } = useCentralinaProOverlay();
  // Le etichette delle categorie servono a getVehicleType, che sta fuori dal
  // componente: si passano appena la Centralina e' caricata.
  impostaEtichetteCategoria(proSnapshot?.categories);

  // Determine vehicle type
  const vehicleType = useMemo(() => getVehicleType(item, categoryContext), [item, categoryContext, proSnapshot]);
  const isUrbanOrCorporate = vehicleType === 'UTILITARIA' || vehicleType === 'FURGONE' || vehicleType === 'V_CLASS';

  // Urban/Corporate fleet availability deadline (removed — no longer restricted)
  const UTILITARIE_MAX_DATE = '2027-12-31';
  const isUtilitaria = vehicleType === 'UTILITARIA';
  const [showMaxDatePopup, setShowMaxDatePopup] = useState(false);

  // Check if booking was initiated from search (Prenota Ora)
  const isFromSearch = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return !!(params.get('pickup') && params.get('return'));
  }, []);

  const [step, setStep] = useState(1);
  // 26/10/2026 (direzione): a ogni cambio di passo si riparte dall'inizio
  // della pagina. Il wizard scorre dentro il proprio overlay, che restava
  // fermo in fondo dove si era cliccato "Continua".
  const contenitoreWizardRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    contenitoreWizardRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [step]);

  // ─── PREVENDITE (14/09/2026) ────────────────────────────────────────────
  // Se il cliente ha gia' pagato un pacchetto di utilizzi valido per questa
  // auto, all'apertura gli si chiede COME vuole prenotare: pagare normalmente
  // oppure spendere una prevendita. Se ne ha piu' di una valida le vede tutte
  // e sceglie quale usare. Scelta la prevendita, noleggio, km del pacchetto e
  // assicurazione prevista valgono zero: paga solo gli extra che aggiunge.
  const [prevenditeDisponibili, setPrevenditeDisponibili] = useState<PrevenditaCliente[]>([]);
  const [prevenditaScelta, setPrevenditaScelta] = useState<PrevenditaCliente | null>(null);
  // Finche' e' false compare il bivio "Come vuoi prenotare?".
  const [modalitaDecisa, setModalitaDecisa] = useState(false);
  // Errore dei VINCOLI (giorni consecutivi, utilizzi al mese, scadenza):
  // arriva dal database, non da un controllo scritto qui.
  const [prevenditaErrore, setPrevenditaErrore] = useState<string | null>(null);
  const [prevenditaInVerifica, setPrevenditaInVerifica] = useState(false);

  // ─── PROMOZIONE (26/09/2026) ────────────────────────────────────────────
  // Aperto da una card promozione: prezzo al giorno della promo sui soli
  // giorni di noleggio; cauzione, assicurazione, km ed extra come sempre.
  // Il verdetto (date, veicolo, giorni, posti, prezzo) e' del database.
  const [promoScelta, setPromoScelta] = useState<Promozione | null>(null);
  const [promoErrore, setPromoErrore] = useState<string | null>(null);
  const [promoInVerifica, setPromoInVerifica] = useState(false);

  const [isProcessing, setIsProcessing] = useState(false);
  const [isSavingPreventivo, setIsSavingPreventivo] = useState(false);
  const [preventivoSaved, setPreventivoSaved] = useState(false);
  const [showNoCauzionePopup, setShowNoCauzionePopup] = useState(false);
  // 26/10/2026 (direzione): chi chiude il popup No Cauzione senza aver inserito
  // un codice (Annulla o clic fuori) rischia di perdere il codice esclusivo.
  // Prima di uscire si chiede sempre conferma (RIMANI IN CHAT / Esci comunque).
  const [confermaUscitaNoCauzione, setConfermaUscitaNoCauzione] = useState(false);
  const [noCauzioneRequested, setNoCauzioneRequested] = useState(false);
  const [noCauzioneSending, setNoCauzioneSending] = useState(false);
  const [noCauzioneSaved, setNoCauzioneSaved] = useState(false);
  // Codice "No Cauzione" di Valerio, verificato: con questo si prenota e si
  // paga normalmente senza cauzione, come i clienti fedeli.
  const [noCauzioneCodice, setNoCauzioneCodice] = useState('');
  const [codiceNcInput, setCodiceNcInput] = useState('');
  const [codiceNcErrore, setCodiceNcErrore] = useState<string | null>(null);
  const [codiceNcVerifica, setCodiceNcVerifica] = useState(false);
  const [showVehicleDepositPopup, setShowVehicleDepositPopup] = useState(false);
  const [vehicleDepositLibretto, setVehicleDepositLibretto] = useState<File | null>(null);
  const [vehicleDepositLibrettoVerso, setVehicleDepositLibrettoVerso] = useState<File | null>(null);
  const [vehicleDepositTarga, setVehicleDepositTarga] = useState('');
  const [vehicleDepositLoading, setVehicleDepositLoading] = useState(false);
  const [vehicleDepositError, setVehicleDepositError] = useState<string | null>(null);
  const [vehicleDepositVerified, setVehicleDepositVerified] = useState(false);
  const [vehicleDepositInfo, setVehicleDepositInfo] = useState<string | null>(null);
  const [vehicleDepositIsOwner, setVehicleDepositIsOwner] = useState(true);
  const [vehicleDepositOwner, setVehicleDepositOwner] = useState({
    nome: '', cognome: '', codiceFiscale: '', dataNascita: '', luogoNascita: '',
    indirizzo: '', citta: '', cap: '', provincia: '', telefono: '', email: '',
  });
  // Provincia di residenza del cliente loggato (da customers_extended via
  // getResidencyZone). Serve a determinare la cauzione residente/non-residente:
  // residente SOLO se provincia CA o SU (come admin getResidenceStatus); tutto
  // il resto (altre province IT, estero 'EE') = non residente. Vuoto = residente
  // (default sicuro, non sovra-addebita chi non ha la provincia in profilo).
  const [customerProvinciaResidenza, setCustomerProvinciaResidenza] = useState<string>('');
  // ISO country code (lowercase) dell'indirizzo di residenza scelto dall'elenco.
  // Serve SOLO a non bloccare i clienti esteri (il CAP italiano a 5 cifre non si
  // applica fuori dall'Italia). NON cambia la cauzione: quella resta gestita da
  // Centralina Pro / provincia profilo come prima.
  const [residenzaCountryCode, setResidenzaCountryCode] = useState<string>('');
  const today = useMemo(() => {
    // Get today's date in Italy timezone (Europe/Rome)
    const italyDate = new Date().toLocaleString('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' });
    return italyDate.split(',')[0]; // Returns YYYY-MM-DD format
  }, []);

  const [formData, setFormData] = useState(() => {
    // Read pre-filled values from URL params (set by Prenota Ora popup)
    const urlParams = new URLSearchParams(window.location.search);
    const hasSearchParams = !!(urlParams.get('pickup') && urlParams.get('return'));
    const prefillPickup = urlParams.get('pickup') || today;
    // 2026-09-12 (direzione): senza date in arrivo dalla ricerca, ritiro e
    // riconsegna partono dallo STESSO giorno — il noleggio in giornata si paga
    // comunque una giornata intera. L'ora di riconsegna viene poi allineata
    // all'ultima fascia utile dall'effetto piu' sotto.
    const prefillReturn = urlParams.get('return') || prefillPickup;
    const prefillPickupTime = urlParams.get('pickupTime') || '10:30';
    const prefillReturnTime = urlParams.get('returnTime') || '09:00';
    // 19/09/2026 (direzione): si parte su DR7 Cagliari — senza una scelta non si
    // puo' avanzare, quindi il caso normale e' gia' pronto e chi consegna a
    // domicilio cambia. La validazione piu' sotto resta: se dalla ricerca arriva
    // un id che non esiste fra le due opzioni, il cliente deve sceglierne una.
    const prefillPickupLoc = urlParams.get('pickupLoc') || DEFAULT_PICKUP_LOCATIONS[0].id;
    const prefillReturnLoc = urlParams.get('returnLoc') || DEFAULT_RETURN_LOCATIONS[0].id;
    const prefillPickupLocLabel = urlParams.get('pickupLocLabel') || '';
    const prefillReturnLocLabel = urlParams.get('returnLocLabel') || '';

    return {
      // Step 1
      pickupLocation: prefillPickupLoc,
      returnLocation: prefillReturnLoc,
      pickupDate: prefillPickup,
      pickupTime: prefillPickupTime,
      returnDate: prefillReturn,
      returnTime: prefillReturnTime,

      // Step 2
      firstName: '',
      lastName: '',
      email: '',
      phone: '',
      birthDate: '',
      sesso: '',
      luogoNascita: '',
      provinciaNascita: '',
      codiceFiscale: '',
      residenza: '',
      licenseNumber: '',
      licenseIssueDate: '',
      licenseImage: null, // File or dataURL
      // 09/09/2026 — fronte E retro di tutti e tre i documenti, come per il
      // secondo conducente e come nella sezione Documenti dell'account: il
      // retro della patente porta la data reale di conseguimento (colonna
      // 10, categoria B) e il retro della tessera sanitaria il codice a
      // barre. Con il solo fronte l'anzianita' di guida usciva sbagliata.
      licenseImageBack: null as File | string | null,
      idImage: null,
      idImageBack: null as File | string | null,
      cfImage: null as File | string | null,
      cfImageBack: null as File | string | null,
      address: '',
      city: '',
      confirmsInformation: false,

      addSecondDriver: false,
      secondDriver: {
        firstName: '',
        lastName: '',
        email: '',
        phone: '',
        birthDate: '',
        licenseNumber: '',
        licenseIssueDate: '',
        licenseExpiryDate: '',
        countryOfIssue: '',
        // Anche il secondo conducente ha codice fiscale: finisce sul
        // contratto come il primo, e senza restava da scrivere a mano in
        // ufficio.
        codiceFiscale: '',
        sesso: '' as 'M' | 'F' | '',
        luogoNascita: '',
        provinciaNascita: '',
        licenseImage: null as File | string | null,
        // Il retro della patente porta la data REALE di conseguimento
        // (colonna 10, categoria B): senza, l'anzianita' di guida si legge
        // dalla data di rilascio del duplicato ed e' sbagliata.
        licenseImageBack: null as File | string | null,
        idImage: null as File | string | null,
        idImageBack: null as File | string | null,
        cfImage: null as File | string | null,
        cfImageBack: null as File | string | null,
      },

      // Step 3
      insuranceOption: '', // La sceglie la Centralina Pro quando si conosce il veicolo
      depositOption: '' as string, // deposit option id from configOverlay.depositOptions
      extras: [] as string[],
      // 2026-05-16: aggiunto valore dinamico `pacchetto:${id}` per i
      // pacchetti KM extra acquistabili (configurati in Centralina Pro
      // per categoria). String dinamica → tipo widened a `string` per
      // accettare l'id del pacchetto runtime.
      kmPackageType: 'none' as 'none' | 'unlimited' | '50km' | string,
      // 2026-05-16: pacchetti KM CUMULATIVI. Mappa pkgId → quantita'.
      // Quando >= 1 entry ha qty > 0, kmPackageType e' implicito 'none'
      // (i pacchetti NON sostituiscono i km inclusi: si SOMMANO). E'
      // mutuamente esclusivo con kmPackageType='unlimited' (illimitati).
      kmPackages: {} as Record<string, number>,
      kmPackageDistance: 100,
      expectedKm: 0,
      usageZone: '' as 'CAGLIARI_SUD' | 'FUORI_ZONA' | '',
      // New tier-based fields
      selectedExperiences: {} as Record<string, number>, // { serviceId: quantity }
      dr7Flex: false,
      paymentMode: 'full' as PaymentMode,

      // Delivery — structured address fields
      deliveryAddress: '', // legacy
      deliveryPickupVia: '', deliveryPickupNumero: '', deliveryPickupCap: '', deliveryPickupCitta: '', deliveryPickupProvincia: '', deliveryPickupKm: 0,
      deliveryReturnVia: '', deliveryReturnNumero: '', deliveryReturnCap: '', deliveryReturnCitta: '', deliveryReturnProvincia: '', deliveryReturnKm: 0,

      // Vehicle assignment (set by availability check)
      selectedVehicleId: '' as string,

      // Step 4
      paymentMethod: 'nexi' as 'nexi' | 'credit',
      // 22/09/2026 (direzione): le tre Conferme Finali arrivano gia'
      // spuntate; il cliente puo' sempre toglierle.
      agreesToTerms: true,
      agreesToPrivacy: true,
      confirmsDocuments: true,
    };
  });

  // Apply URL-derived search dates on first mount + auto-adjust for availableFrom
  useEffect(() => {
    if (!initialSearchDates) return;

    // Calculate adjusted pickup time from availableFrom
    let adjustedPickupTime = initialSearchDates.pickupTime;
    const availFrom = (item as any)?._availableFrom;
    if (availFrom && typeof availFrom === 'string') {
      try {
        const availDate = new Date(availFrom);
        const availTime = availDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' });
        const [h, m] = availTime.split(':').map(Number);
        const roundedMin = m <= 0 ? '00' : m <= 30 ? '30' : '00';
        const roundedHour = m > 30 ? h + 1 : h;
        const roundedTime = `${String(roundedHour).padStart(2, '0')}:${roundedMin}`;
        if (roundedTime > adjustedPickupTime) {
          adjustedPickupTime = roundedTime;
          console.log(`[availableFrom] Auto-adjusted pickup time: ${initialSearchDates.pickupTime} → ${roundedTime}`);
        }
      } catch { /* ignore parse errors */ }
    }

    setFormData(prev => ({
      ...prev,
      pickupDate: initialSearchDates.pickupDate,
      pickupTime: adjustedPickupTime,
      returnDate: initialSearchDates.returnDate,
      returnTime: initialSearchDates.returnTime,
      pickupLocation: initialSearchDates.pickupLocation,
      returnLocation: initialSearchDates.returnLocation,
      // Pre-fill from preventivo
      ...(initialSearchDates.insuranceOption ? { insuranceOption: initialSearchDates.insuranceOption } : {}),
      ...(initialSearchDates.depositOption ? { depositOption: initialSearchDates.depositOption } : {}),
      ...(initialSearchDates.unlimitedKm ? { kmPackageType: 'unlimited' as const } : {}),
      // Pacchetti KM ripristinati dal preventivo. Se kmPackages e' un oggetto
      // con almeno una qty > 0, il wizard pre-seleziona quei pacchetti (es.
      // Pacchetto 300 km). kmPackageType viene allineato a 'none' quando ci
      // sono pacchetti specifici (mutuamente esclusivo con 'unlimited').
      ...(initialSearchDates.kmPackages && Object.values(initialSearchDates.kmPackages).some(q => (q || 0) > 0)
        ? { kmPackages: initialSearchDates.kmPackages, kmPackageType: 'none' as const }
        : {}),
      ...(initialSearchDates.kmPackageType && !initialSearchDates.unlimitedKm
        ? { kmPackageType: initialSearchDates.kmPackageType }
        : {}),
      ...(initialSearchDates.dr7Flex ? { dr7Flex: true } : {}),
      ...(initialSearchDates.secondDriver ? { addSecondDriver: true } : {}),
      ...(initialSearchDates.experienceServices ? { selectedExperiences: initialSearchDates.experienceServices } : {}),
      // 2026-07-12: indirizzo + km consegna/ritiro inseriti nella barra di
      // ricerca (Consegna a domicilio). Prefilla i campi del wizard cosi' il
      // costo consegna (km × €/km) è già calcolato senza reinserirli.
      ...(initialSearchDates.deliveryPickupVia !== undefined ? { deliveryPickupVia: initialSearchDates.deliveryPickupVia } : {}),
      ...(initialSearchDates.deliveryPickupNumero !== undefined ? { deliveryPickupNumero: initialSearchDates.deliveryPickupNumero } : {}),
      ...(initialSearchDates.deliveryPickupCap !== undefined ? { deliveryPickupCap: initialSearchDates.deliveryPickupCap } : {}),
      ...(initialSearchDates.deliveryPickupCitta !== undefined ? { deliveryPickupCitta: initialSearchDates.deliveryPickupCitta } : {}),
      ...(initialSearchDates.deliveryPickupProvincia !== undefined ? { deliveryPickupProvincia: initialSearchDates.deliveryPickupProvincia } : {}),
      ...(initialSearchDates.deliveryPickupKm ? { deliveryPickupKm: initialSearchDates.deliveryPickupKm } : {}),
      ...(initialSearchDates.deliveryReturnVia !== undefined ? { deliveryReturnVia: initialSearchDates.deliveryReturnVia } : {}),
      ...(initialSearchDates.deliveryReturnNumero !== undefined ? { deliveryReturnNumero: initialSearchDates.deliveryReturnNumero } : {}),
      ...(initialSearchDates.deliveryReturnCap !== undefined ? { deliveryReturnCap: initialSearchDates.deliveryReturnCap } : {}),
      ...(initialSearchDates.deliveryReturnCitta !== undefined ? { deliveryReturnCitta: initialSearchDates.deliveryReturnCitta } : {}),
      ...(initialSearchDates.deliveryReturnProvincia !== undefined ? { deliveryReturnProvincia: initialSearchDates.deliveryReturnProvincia } : {}),
      ...(initialSearchDates.deliveryReturnKm ? { deliveryReturnKm: initialSearchDates.deliveryReturnKm } : {}),
    }));
    // Set noCauzioneRequested if preventivo was a no_deposit request
    if (initialSearchDates.depositOption === 'no_deposit') {
      setNoCauzioneRequested(true);
    }
    // Auto-fill discount code from preventivo link (e.g. refused No Cauzione with 5% code)
    // Con una promozione il codice sconto non si somma (prezzo gia' promozionale).
    if (initialSearchDates.discountCode && !initialSearchDates.promoId) {
      setDiscountCode(initialSearchDates.discountCode);
      // Auto-validate after a short delay to let form state settle
      setTimeout(async () => {
        try {
          const { data: { session } } = await supabase.auth.getSession();
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (session?.access_token) headers['Authorization'] = `Bearer ${session.access_token}`;
          // Resolve serviceType from the page's category context, NOT a hardcoded
          // 'noleggio'. Otherwise codes restricted to a single sub-category
          // (e.g. scope=['supercar']) would slip through under the broader
          // 'noleggio' label and silently apply on Utilitarie / Aziendali.
          const autoServiceType = categoryContext === 'cars' ? 'supercar'
            : categoryContext === 'urban-cars' ? 'utilitarie'
            : categoryContext === 'corporate-fleet' ? 'aziendali'
            : 'noleggio';
          const response = await fetch('/.netlify/functions/validate-discount-code', {
            method: 'POST',
            headers,
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            body: JSON.stringify({ code: initialSearchDates.discountCode, serviceType: autoServiceType, vehicleCategory: (item as any).category || '', vehicleId: item.id, vehicleName: item.name })
          });
          const result = await response.json();
          if (response.ok && result.valid) {
            const data = { ...result, ...(result.discountCode || {}) };
            const amt = data.value_amount ?? data.discount_amount ?? data.rental_credit ?? 0;
            const type = (data.value_type === 'percentage' || data.discount_type === 'percentage') ? 'percentage' as const : 'fixed' as const;
            setAppliedDiscount({ code: initialSearchDates.discountCode!.toUpperCase(), amount: amt, type, code_type: data.code_type || 'marketing' });
            setDiscountCodeValid(true);
          }
        } catch { /* validation will happen when user reaches step 4 */ }
      }, 500);
    }
    // If coming from a preventivo, skip directly to checkout (Step 4).
    // 2026-05-21: when in EDIT mode (customer pressed "Modifica" on
    // MyPreventivi), stay on step 1 so they can change dates/insurance/
    // packages from the start. Otherwise default behavior (jump to step 4
    // = "Prenota Ora" flow).
    if (initialSearchDates.preventivoId && !initialSearchDates.editMode) {
      setTimeout(() => setStep(2), 100);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // intentionally runs once on mount only

  // Auto-adjust pickup time from availableFrom (works even without initialSearchDates)
  useEffect(() => {
    const availFrom = (item as any)?._availableFrom;
    if (!availFrom || typeof availFrom !== 'string') return;
    try {
      const availDate = new Date(availFrom);
      const availTime = availDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' });
      const [h, m] = availTime.split(':').map(Number);
      const rMin = m <= 0 ? '00' : m <= 30 ? '30' : '00';
      const rHour = m > 30 ? h + 1 : h;
      const adjusted = `${String(rHour).padStart(2, '0')}:${rMin}`;
      // Use setTimeout to run after initialSearchDates useEffect
      setTimeout(() => {
        setFormData(prev => {
          if (adjusted > prev.pickupTime) {
            console.log(`[availableFrom] Adjusted pickup: ${prev.pickupTime} → ${adjusted}`);
            return { ...prev, pickupTime: adjusted };
          }
          return prev;
        });
      }, 200);
    } catch { /* ignore */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tier classification state
  const [driverTierInfo, setDriverTierInfo] = useState<TierClassification | null>(null);
  // 20/09/2026 (direzione): al primo passo il cliente dichiara la fascia d'eta'
  // e la residenza, cosi' i prezzi sono giusti prima ancora di avere i
  // documenti. E' una dichiarazione, non un dato: appena i documenti (o la
  // scheda cliente) dicono altro, vince il dato vero e il prezzo si ricalcola.
  const [fasciaDichiarata, setFasciaDichiarata] = useState<DriverTier | null>(null);
  const [residenzaDichiarata, setResidenzaDichiarata] = useState<'RESIDENT' | 'NON_RESIDENT' | null>(null);
  const driverTier: DriverTier | null = driverTierInfo?.tier || fasciaDichiarata;
  /** I documenti dicono una fascia diversa da quella dichiarata al passo 1. */
  const fasciaSmentita = !!fasciaDichiarata && !!driverTierInfo?.tier && driverTierInfo.tier !== fasciaDichiarata;


  // ──────────────────────────────────────────────────────────────────
  // Every pricing value below comes STRICTLY from Centralina Pro.
  // No hardcoded fallback: if a field is empty in Pro, the wizard
  // shows 0 / empty list so the gap is visible and the admin can fix it.
  // Aziendali category in Pro drives both Furgone (Ducato) and NCC (V_CLASS).
  // ──────────────────────────────────────────────────────────────────
  const ACTIVE_INSURANCE_BY_TIER = useMemo(() => {
    return {
      TIER_1: configOverlay?.insuranceTier1 ?? [],
      TIER_2: configOverlay?.insuranceTier2 ?? [],
    };
  }, [configOverlay]);

  const getInsuranceForVehicle = useMemo(() => {
    return (vType: string, _tier: string) => {
      // PRIORITY 1: per-category insurance from admin Centralina Pro.
      // Catches ogni categoria nuova creata dall'admin (Hypercar Elite,
      // Suv Luxury, ecc.) — il bucket nuovo viene caricato in
      // configOverlay.insuranceByCategory[catId].
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rawCat = String(((item as any).category ?? '')).toLowerCase().trim()
      if (rawCat && configOverlay?.insuranceByCategory) {
        const aliases = (rawCat === 'supercars' || rawCat === 'supercar') ? ['supercars', 'exotic', 'supercar']
                      : rawCat === 'exotic' ? ['exotic', 'supercars', 'supercar']
                      : (rawCat === 'supercar' ? ['supercar', 'supercars', 'exotic'] : [rawCat])
        for (const k of aliases) {
          const bucket = configOverlay.insuranceByCategory[k]
          if (!bucket) continue
          const tierOpts = bucket[_tier as 'TIER_1' | 'TIER_2']
          if (Array.isArray(tierOpts) && tierOpts.length > 0) return tierOpts
          if (Array.isArray(bucket._all_tiers) && bucket._all_tiers.length > 0) return bucket._all_tiers
        }
      }
      // PRIORITY 2: legacy bucketed lookup
      const urbanOpts = configOverlay?.urbanInsurance ?? [];
      const furgoneOpts = configOverlay?.furgoneInsurance ?? [];
      if (vType === 'UTILITARIA') return urbanOpts;
      if (vType === 'FURGONE' || vType === 'V_CLASS') return furgoneOpts;
      return ACTIVE_INSURANCE_BY_TIER[_tier as 'TIER_1' | 'TIER_2'] || [];
    };
  }, [configOverlay, ACTIVE_INSURANCE_BY_TIER, item]);

  // Un'opzione "senza Kasko" si riconosce dal NOME che le ha dato la
  // direzione in Centralina Pro (comincia per RCA). Nessun id fisso: gli id
  // in Centralina sono codici generati, e il vecchio confronto con 'RCA'
  // non corrispondeva piu' a nulla.
  const isRcaOpt = (o: { name?: string } | undefined | null) => /^\s*rca\b|\b(no|senza)[\s-]*kasko\b/i.test(String(o?.name ?? ''));
  const isRcaSelected = (opts: { id?: string; name?: string }[], id: string) =>
    isRcaOpt(opts.find(o => o.id === id));

  // La prevendita salva il NOME dell'assicurazione compresa (scelto dalla
  // Centralina Pro nel gestionale). Gli id, invece, cambiano da una categoria
  // all'altra: un pacchetto valido su piu' auto non potrebbe averne uno solo.
  // Il confronto si fa sul nome ripulito, come nei contratti.
  const nomeAssicurazioneNormalizzato = (n: string | null | undefined) =>
    String(n ?? '')
      .toLowerCase()
      .replace(/\([^)]*\)/g, ' ')      // "RCA Compresa (no Kasko)" e "RCA" sono la stessa cosa
      .replace(/\b(no|senza)[\s-]*kasko\b|kasko|formula|compresa|inclusa/g, ' ')
      .replace(/[^a-z0-9]/g, '');
  const stessaAssicurazione = (a: string | null | undefined, b: string | null | undefined) => {
    const x = nomeAssicurazioneNormalizzato(a);
    const y = nomeAssicurazioneNormalizzato(b);
    return x !== '' && x === y;
  };

  // L'assicurazione selezionata deve sempre essere una di quelle che
  // Centralina Pro elenca per la categoria del veicolo: se non lo e' (o non
  // c'e' ancora), si prende la prima valida — l'RCA se la categoria ce l'ha.
  // Tutto da Centralina Pro: nessun nome forzato dal codice.
  useEffect(() => {
    const activeTier = (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2';
    const opts = getInsuranceForVehicle(vehicleType, activeTier);
    if (!Array.isArray(opts) || opts.length === 0) return;
    const valid = opts.some((o: { id?: string }) => o.id === formData.insuranceOption);
    if (!valid) {
      const fallback = opts.find((o: { id?: string; name?: string }) => isRcaOpt(o))?.id || opts[0]?.id;
      if (fallback) setFormData(prev => ({ ...prev, insuranceOption: fallback }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vehicleType, driverTier, configOverlay, formData.insuranceOption]);

  // Se la prevendita comprende un'assicurazione, il wizard seleziona quella:
  // e' gia' pagata col pacchetto e il cliente deve vederla a zero senza doverla
  // cercare. Resta libero di cambiarla — allora paga la differenza.
  useEffect(() => {
    const inclusa = prevenditaScelta?.assicurazione_inclusa;
    if (!inclusa) return;
    const activeTier = (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2';
    const opts = getInsuranceForVehicle(vehicleType, activeTier);
    const compresa = opts.find((o: { id?: string; name?: string }) => stessaAssicurazione(o.name, inclusa));
    if (compresa?.id) {
      setFormData(prev => (prev.insuranceOption === compresa.id ? prev : { ...prev, insuranceOption: compresa.id as string }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prevenditaScelta, vehicleType, driverTier, configOverlay]);

  const ACTIVE_TIER_PRICING = useMemo(() => {
    return configOverlay?.tierPricing ?? {
      TIER_1: { unlimitedKmPerDay: 0, secondDriverPerDay: 0, lavaggio: 0 },
      TIER_2: { unlimitedKmPerDay: 0, secondDriverPerDay: 0, lavaggio: 0 },
    };
  }, [configOverlay]);

  // Cauzione residente vs non-residente (dipende dall'indirizzo del cliente).
  // 26/11/2026 (direzione): residente = TUTTA la Sardegna, come la scheda
  // prenotazione del gestionale (ReservationsTab, SARDEGNA_PROVINCES). Prima
  // qui valevano solo CA e SU: un cliente di Nuoro vedeva la cauzione da non
  // residente (Becconi, Macan: 8.000 invece di 4.000). Fuori Sardegna o
  // l'estero ('EE') = non residente → cauzione non-residente di Centralina Pro.
  // Provincia vuota/ignota = residente (default, come prima).
  const RESIDENT_PROVINCE_CODES = ['CA', 'NU', 'OR', 'SS', 'SU', 'OG', 'OT', 'CI', 'VS'];
  const isNonResidentCustomer = (() => {
    const prov = (customerProvinciaResidenza || '').toUpperCase().trim();
    if (prov) return !RESIDENT_PROVINCE_CODES.includes(prov);
    // 20/09/2026: senza provincia in scheda vale quanto dichiarato al passo 1.
    if (residenzaDichiarata) return residenzaDichiarata === 'NON_RESIDENT';
    return false;
  })();
  /** La scheda cliente dice una residenza diversa da quella dichiarata. */
  const residenzaSmentita = !!residenzaDichiarata
    && !!(customerProvinciaResidenza || '').trim()
    && ((residenzaDichiarata === 'NON_RESIDENT') !== isNonResidentCustomer);
  const residencySuffix: 'RESIDENT' | 'NON_RESIDENT' = isNonResidentCustomer ? 'NON_RESIDENT' : 'RESIDENT';

  // Read the no_deposit surcharge per day from Centralina Pro. The Pro overlay stores
  // it per deposit option (surchargePerDay), NOT as a global field. Look it up from the
  // active tier's deposit list (Fascia A or B, resident).
  // Source of truth: Centralina Pro. NO hardcoded fallbacks.
  // If Pro doesn't define no_deposit, the popup shows 0 — the admin must add the option.
  const supplementoNoCauzionePerFascia = (activeTier: 'TIER_1' | 'TIER_2'): number => {
    const depKey = `${activeTier}_${residencySuffix}` as 'TIER_1_RESIDENT' | 'TIER_2_RESIDENT' | 'TIER_1_NON_RESIDENT' | 'TIER_2_NON_RESIDENT';
    const pools = [
      pickDepositOptions(configOverlay, vehicleType, depKey, (item as any).category),
      pickDepositOptions(configOverlay, vehicleType, 'TIER_2_RESIDENT', (item as any).category),
      pickDepositOptions(configOverlay, vehicleType, 'TIER_1_RESIDENT', (item as any).category),
    ].filter(arr => Array.isArray(arr) && arr.length > 0) as Array<Array<{ id?: string; surchargePerDay?: number }>>;
    for (const pool of pools) {
      const hit = pool.find(o => o?.id === 'no_deposit');
      if (typeof hit?.surchargePerDay === 'number' && hit.surchargePerDay > 0) return hit.surchargePerDay;
    }
    return configOverlay?.noDepositSurchargePerDay ?? 0;
  };
  const ACTIVE_NO_DEPOSIT_SURCHARGE = supplementoNoCauzionePerFascia((driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2');
  // €/km consegna a domicilio: prezzo PER CATEGORIA dalla Centralina Pro
  // (delivery.by_category), non più il flat. Alias supercars<->exotic.
  // Fallback al flat solo se la categoria non è configurata.
  const ACTIVE_DELIVERY_PRICE_PER_KM = (() => {
    const cat = String((item as { category?: string }).category || '').toLowerCase().trim();
    const byCat = configOverlay?.deliveryPriceByCategory || {};
    const aliases = cat === 'supercars' ? ['supercars', 'exotic']
      : cat === 'exotic' ? ['exotic', 'supercars']
      : cat ? [cat] : [];
    for (const k of aliases) {
      if (typeof byCat[k] === 'number' && byCat[k] > 0) return byCat[k];
    }
    return configOverlay?.deliveryPricePerKm ?? 0;
  })();
  // ACTIVE_DR7_FLEX rimosso — DR7 Flex ora è in EXPERIENCE_SERVICES.
  const ACTIVE_EXPERIENCE_SERVICES = configOverlay?.experienceServices ?? [];

  // 19/11/2026: preavviso minimo (Centralina Pro) per servizi extra e
  // consegna/ritiro a domicilio. Un cliente prenotava il ritiro fra un'ora
  // con il bouquet di rose: non c'era il tempo di prepararlo.
  const ACTIVE_DELIVERY_PREAVVISO_ORE = Number((configOverlay as { deliveryPreavvisoOre?: number } | null)?.deliveryPreavvisoOre) || 0;
  const ritiroPreavvisoAt = useMemo(() => {
    if (!formData.pickupDate || !formData.pickupTime) return null;
    try { return createItalyDateTime(formData.pickupDate, formData.pickupTime); } catch { return null; }
  }, [formData.pickupDate, formData.pickupTime]);
  const riconsegnaPreavvisoAt = useMemo(() => {
    if (!formData.returnDate || !formData.returnTime) return null;
    try { return createItalyDateTime(formData.returnDate, formData.returnTime); } catch { return null; }
  }, [formData.returnDate, formData.returnTime]);
  const servizioTroppoVicino = useCallback(
    (svc: { preavvisoOre?: number }) => preavvisoInsufficiente(svc?.preavvisoOre, ritiroPreavvisoAt),
    [ritiroPreavvisoAt],
  );
  // Se il cliente cambia data/ora e un servizio gia' scelto non e' piu'
  // prenotabile, lo si toglie: non deve arrivare al pagamento.
  useEffect(() => {
    const scelti = formData.selectedExperiences || {};
    const daTogliere = Object.entries(scelti).filter(([id, q]) => {
      if (!(Number(q) > 0)) return false;
      const svc = ACTIVE_EXPERIENCE_SERVICES.find(x => x.id === id);
      return !!svc && servizioTroppoVicino(svc);
    }).map(([id]) => id);
    if (!daTogliere.length) return;
    setFormData(prev => {
      const next = { ...(prev.selectedExperiences || {}) };
      for (const id of daTogliere) next[id] = 0;
      return { ...prev, selectedExperiences: next };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [servizioTroppoVicino, ACTIVE_EXPERIENCE_SERVICES]);

  // DR7 FLEX (noleggio): cancellazione fino al giorno stesso del servizio, 90% in
  // DR7 Wallet, 1 spostamento gratuito. Da quando DR7 Flex è un Experience
  // Service (id Centralina, spesso NON contiene "dr7flex"), il booking salvava
  // dr7_flex=false e in "Le mie prenotazioni" il pulsante "Cancella" non
  // compariva. Qui rileviamo il Flex tra gli experience selezionati per ID O
  // NOME e salviamo un booleano affidabile su booking_details.dr7_flex.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const isDr7FlexService = (svc: any): boolean => {
    const hay = `${svc?.id || ''} ${svc?.name || ''}`.toLowerCase();
    return hay.includes('dr7 flex') || hay.includes('dr7flex') || hay.includes('dr7-flex') || (hay.includes('dr7') && hay.includes('flex'));
  };
  const dr7FlexEffective = useMemo(() => {
    if (formData.dr7Flex) return true;
    return Object.entries(formData.selectedExperiences || {}).some(([svcId, qty]) => {
      if (!(Number(qty) > 0)) return false;
      const svc = (ACTIVE_EXPERIENCE_SERVICES as Array<{ id: string; name?: string }>).find(s => s.id === svcId);
      return isDr7FlexService(svc || { id: svcId });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formData.dr7Flex, formData.selectedExperiences, ACTIVE_EXPERIENCE_SERVICES]);
  // Utilitaria/Aziendali deposit displayed in riepilogo — first real (non-zero)
  // amount from Pro's urban deposit options. Falls back to 0 if Pro empty.
  const ACTIVE_UTILITARIA_DEPOSIT = (() => {
    const activeTier = (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2';
    const depKey = `${activeTier}_${residencySuffix}` as 'TIER_1_RESIDENT' | 'TIER_2_RESIDENT' | 'TIER_1_NON_RESIDENT' | 'TIER_2_NON_RESIDENT';
    const opts = pickDepositOptions(configOverlay, 'UTILITARIA', depKey) as Array<{ amount?: number }>;
    const real = opts.find(o => typeof o.amount === 'number' && o.amount > 0);
    return real?.amount ?? 0;
  })();

  // Live Prime Wash catalog from admin (car_wash_services). Replaces the
  // old hardcoded URBAN_SERVICES/MAXI_SERVICES/EXTRA_CARE_SERVICES/
  // EXPERIENCE_SERVICES imports. Single source of truth = Catalogo Lavaggio.
  const washServices = useCarWashServices();
  const upsellUrbanServices = useMemo(
    () => washServices.filter(s => s.category === 'urban'),
    [washServices]
  );
  const upsellMaxiServices = useMemo(
    () => washServices.filter(s => s.category === 'maxi'),
    [washServices]
  );
  const upsellExtras = useMemo(
    () => washServices.filter(s =>
      (s.category === 'extra' || s.category === 'experience') && s.id !== 'extra-courtesy'
    ),
    [washServices]
  );

  const ACTIVE_RENTAL_DAY_RATES = configOverlay?.rentalDayRates ?? null;
  const ACTIVE_KM_INCLUDED = configOverlay?.kmIncluded ?? null;
  const ACTIVE_KM_INCLUDED_AZIENDALI = configOverlay?.kmIncludedAziendali ?? null;
  // Per-category lookup helpers. Read by raw vehicle.category id from
  // Centralina Pro (Hypercar / Suv Luxury / new categories included);
  // fall back to bucketed legacy maps and finally the _global default.
  const getKmIncludedForVehicle = (rawCategory: string | null | undefined, vType: 'UTILITARIA' | 'FURGONE' | 'V_CLASS' | 'SUPERCAR' | undefined) => {
    const byCat = configOverlay?.kmIncludedByCategory
    if (rawCategory && byCat) {
      const id = String(rawCategory).toLowerCase().trim()
      if (id) {
        const aliases = (id === 'supercars' || id === 'supercar') ? ['supercars', 'exotic', 'supercar']
                      : id === 'exotic' ? ['exotic', 'supercars', 'supercar']
                      : (id === 'supercar' ? ['supercar', 'supercars', 'exotic'] : [id])
        for (const k of aliases) {
          const hit = byCat[k]
          if (!hit) continue
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          if ((hit as any).unlimited === true) return null
          return hit as { table: Record<string, number>; extra_per_day: number }
        }
      }
    }
    if (vType === 'FURGONE' || vType === 'V_CLASS') {
      return ACTIVE_KM_INCLUDED_AZIENDALI || ACTIVE_KM_INCLUDED
    }
    return ACTIVE_KM_INCLUDED
  }
  const getSforoForVehicle = (rawCategory: string | null | undefined): number => {
    const byCat = configOverlay?.sforoByCategory
    if (rawCategory && byCat) {
      const id = String(rawCategory).toLowerCase().trim()
      if (id) {
        const aliases = (id === 'supercars' || id === 'supercar') ? ['supercars', 'exotic', 'supercar']
                      : id === 'exotic' ? ['exotic', 'supercars', 'supercar']
                      : (id === 'supercar' ? ['supercar', 'supercars', 'exotic'] : [id])
        for (const k of aliases) {
          const v = byCat[k]
          if (typeof v === 'number' && v > 0) return v
        }
      }
    }
    return configOverlay?.sforoPerKm ?? 0
  }
  const ACTIVE_SFORO_PER_KM = getSforoForVehicle((item as any).category);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [expandedInsurance, setExpandedInsurance] = useState<string | null>(null);
  const [isCheckingAvailability, setIsCheckingAvailability] = useState(false);
  const [availabilityError, setAvailabilityError] = useState<string | null>(null);
  const [partialUnavailabilityWarning, setPartialUnavailabilityWarning] = useState<string | null>(null);
  const [shortSlotWarning, setShortSlotWarning] = useState<string | null>(null); // Warning for short availability slots
  const [availableVehicleName, setAvailableVehicleName] = useState<string | null>(null);
  const [usageZoneError, setUsageZoneError] = useState<string | null>(null);


  // Wash upsell state
  const [showWashUpsell, setShowWashUpsell] = useState(false);
  const [selectedUpsellWash, setSelectedUpsellWash] = useState<WashService | null>(null);
  const [selectedUpsellExtras, setSelectedUpsellExtras] = useState<WashService[]>([]);
  const [upsellCarInput, setUpsellCarInput] = useState('');
  const [upsellCarCategory, setUpsellCarCategory] = useState<'urban' | 'maxi' | null>(null);
  const [upsellCarModel, setUpsellCarModel] = useState<string | null>(null);

  // Subscription upsell state
  const [showSubscriptionUpsell, setShowSubscriptionUpsell] = useState(false);
  // Chi ha lasciato il DR7 Club non puo' piu' rientrare: l'offerta di
  // iscrizione non gli va nemmeno proposta (il popup di uscita glielo ha
  // promesso). Il controllo sta nel database, vedi isClubBloccato().
  const [clubBloccato, setClubBloccato] = useState(false);
  // Prezzi, vantaggi e percentuale del DR7 Club: si leggono da Centralina Pro,
  // gli stessi che la pagina /membership mostra al pubblico. Prima erano
  // scritti dentro questo popup e vendevano l'abbonamento a un prezzo diverso
  // da quello esposto sul sito.
  const [clubPlans, setClubPlans] = useState<{ monthly: number; annual: number }>({
    monthly: CLUB_PLANS.monthly.price,
    annual: CLUB_PLANS.annual.price,
  });
  const [clubFeatures, setClubFeatures] = useState<{ it: string[]; en: string[] }>({ it: [], en: [] });
  const [clubBaseRate, setClubBaseRate] = useState(2);
  // La percentuale piu' alta dei livelli attivi: serve per dire al cliente
  // fin dove arriva il cashback, invece di promettergli il massimo subito.
  const [clubMaxRate, setClubMaxRate] = useState(2);
  const [selectedSubscription, setSelectedSubscription] = useState<'monthly' | 'annual' | null>(null);

  // Wash upsell targa state
  const [upsellTargaInput, setUpsellTargaInput] = useState('');
  const [upsellTargaLoading, setUpsellTargaLoading] = useState(false);
  const [upsellTargaError, setUpsellTargaError] = useState<string | null>(null);
  const [upsellTargaResult, setUpsellTargaResult] = useState<TargaResult | null>(null);
  const [upsellTargaManualCategory, setUpsellTargaManualCategory] = useState<'urban' | 'maxi' | null>(null);

  // Single source of truth for availability
  const [earliestAvailability, setEarliestAvailability] = useState<{
    isAvailable: boolean;
    earliestAvailableDate?: string;
    earliestAvailableTime?: string;
    earliestAvailableDatetime?: string;
  } | null>(null);


  // Availability windows for gap detection
  interface AvailabilityWindow {
    start: string; // ISO timestamp
    end: string;
  }
  const [availabilityWindows, setAvailabilityWindows] = useState<AvailabilityWindow[]>([]);
  const [selectedWindow, setSelectedWindow] = useState<AvailabilityWindow | null>(null);
  const [isLoadingWindows, setIsLoadingWindows] = useState(false);
  const [hasBusyPeriods, setHasBusyPeriods] = useState(false); // Track if there are actual bookings

  // Delivery distance calculation
  const [deliveryInfo, setDeliveryInfo] = useState<{
    distanceKm: number
    roundTripKm: number
    deliveryFee: number
    durationText: string
    destinationAddress: string
  } | null>(null)
  const [isCalculatingDelivery, setIsCalculatingDelivery] = useState(false)
  const [deliveryError, setDeliveryError] = useState<string | null>(null)

  /**
   * Ricerca del posto sopra i campi indirizzo di consegna e riconsegna
   * (03/09/2026). Il testo scritto qui non e' un dato della prenotazione:
   * serve solo a trovare il posto. Quello che conta resta nei campi via /
   * civico / CAP / citta' / provincia / km, che restano modificabili.
   */
  const [ricercaConsegna, setRicercaConsegna] = useState('')
  const [ricercaRiconsegna, setRicercaRiconsegna] = useState('')

  /**
   * Riempie i campi dell'indirizzo scelto e, con le coordinate, chiede i km
   * su strada alla funzione che li calcola gia' per il resto del sito.
   *
   * Se i km non arrivano NON si azzera quello che c'e': meglio il valore
   * scritto dal cliente che uno zero silenzioso, visto che da li' esce il
   * costo della consegna.
   */
  const applicaLuogoConsegna = async (
    quale: 'Pickup' | 'Return',
    d: {
      value: string
      parti?: { via: string; civico: string; cap: string; comune: string; provincia: string; paese?: string }
      lat?: number
      lon?: number
    },
  ) => {
    const p = d.parti
    setFormData(prev => ({
      ...prev,
      [`delivery${quale}Via`]: p?.via || prev[`delivery${quale}Via` as keyof typeof prev] || '',
      [`delivery${quale}Numero`]: p?.civico || prev[`delivery${quale}Numero` as keyof typeof prev] || '',
      [`delivery${quale}Cap`]: p?.cap || prev[`delivery${quale}Cap` as keyof typeof prev] || '',
      [`delivery${quale}Citta`]: p?.comune || prev[`delivery${quale}Citta` as keyof typeof prev] || '',
      [`delivery${quale}Provincia`]: p?.provincia || prev[`delivery${quale}Provincia` as keyof typeof prev] || '',
    }))

    if (!Number.isFinite(d.lat) || !Number.isFinite(d.lon)) return
    try {
      const categoria = String((item as { category?: string }).category || '').toLowerCase().trim() || undefined
      const res = await fetchWithTimeout('/.netlify/functions/calculate-delivery-distance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat: d.lat, lon: d.lon, category: categoria }),
      }, 10000)
      if (!res.ok) return
      const dati = await res.json() as { distanceKm?: number }
      const km = Number(dati.distanceKm)
      if (Number.isFinite(km) && km > 0) {
        setFormData(prev => ({ ...prev, [`delivery${quale}Km`]: km }))
      }
    } catch {
      // Km non calcolati: restano quelli scritti a mano.
    }
  }

  // Dynamic pricing from revenue_config (admin-controlled)
  const [dynamicPricing, setDynamicPricing] = useState<{
    enabled: boolean
    mode?: string
    finalDailyRateEur?: number
    finalTotalEur?: number
    rentalDays?: number
    selectedBaseRateEur?: number
    breakdown?: { label: string; coeff: number; description: string }[]
    minPrice?: number | null
    maxPrice?: number | null
  } | null>(null)

  // Compute max bookable pickup date from availability windows
  // If there's a block (e.g., vehicle unavailable from March 16), the last free window's end becomes the max date
  const maxBookableDate = useMemo(() => {
    if (availabilityWindows.length === 0 || !hasBusyPeriods) return undefined;
    // Find the last free window — its end is the latest possible return
    const lastWindow = availabilityWindows[availabilityWindows.length - 1];
    const lastEnd = new Date(lastWindow.end);
    // Max pickup = lastEnd - 1 day (minimum 1-day rental)
    const maxPickup = new Date(lastEnd);
    maxPickup.setDate(maxPickup.getDate() - 1);
    return maxPickup.toISOString().split('T')[0];
  }, [availabilityWindows, hasBusyPeriods]);

  // Max return date from availability windows
  const maxReturnDate = useMemo(() => {
    if (availabilityWindows.length === 0 || !hasBusyPeriods) return undefined;
    const lastWindow = availabilityWindows[availabilityWindows.length - 1];
    return new Date(lastWindow.end).toISOString().split('T')[0];
  }, [availabilityWindows, hasBusyPeriods]);

  // Credit wallet state
  const [creditBalance, setCreditBalance] = useState<number>(0);
  const [isLoadingBalance, setIsLoadingBalance] = useState(true);

  // Customer loyalty state (for deposit calculation)
  const [customerRentalCount, setCustomerRentalCount] = useState<number>(0);
  const [isLoyalCustomer, setIsLoyalCustomer] = useState<boolean>(false);
  // Coefficient breakdown toggle for the recap — same UX pattern as admin's
  // ReservationsTab "Mostra dettagli" link.
  const [coeffExpanded, setCoeffExpanded] = useState<boolean>(false);

  // Nexi payment state
  const [paymentError, setPaymentError] = useState<string | null>(null);
  // Interruttore System Control: prenotazioni dal sito sospese per il noleggio.
  const statoServizi = useStatoServizi('terra');
  // FIX 5: WhatsApp fallback URL — shown as button if popup is blocked
  const [whatsAppFallbackUrl, setWhatsAppFallbackUrl] = useState<string | null>(null);
  const openWhatsApp = (url: string) => {
    const win = window.open(url, '_blank');
    if (!win || win.closed || typeof win.closed === 'undefined') {
      // Popup was blocked — store URL for fallback button
      setWhatsAppFallbackUrl(url);
    }
  };

  // Birthday discount code state
  const [discountCode, setDiscountCode] = useState<string>('');
  const [discountCodeError, setDiscountCodeError] = useState<string | null>(null);
  const [discountCodeValid, setDiscountCodeValid] = useState<boolean>(false);
  const [isValidatingCode, setIsValidatingCode] = useState<boolean>(false);
  const [appliedDiscount, setAppliedDiscount] = useState<{
    code: string;
    amount: number;
    type: 'rental' | 'car_wash' | 'fixed' | 'percentage';
    code_type?: 'birthday' | 'marketing' | 'codice_sconto' | 'gift_card';
  } | null>(null);

  // Camera
  // 09/09/2026 — data e ora del noleggio si scelgono nel calendario del sito
  // (stesso di Mare e Casa): prima il giorno, poi gli orari liberi di quel
  // giorno. Prima erano un `input type=date` di sistema piu' una tendina.
  const [calendarioAperto, setCalendarioAperto] = useState<null | 'ritiro' | 'riconsegna'>(null);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isSubmittingRef = useRef(false);
  // FIX 6: Anti-race ref for availability checks — only the latest request updates state
  const availabilityRequestIdRef = useRef(0);


  useEffect(() => {
    let annullato = false;
    if (!user?.id) { setClubBloccato(false); return; }
    import('../../utils/dr7club')
      .then(m => m.isClubBloccato())
      .then(b => { if (!annullato) setClubBloccato(b); })
      .catch(() => { if (!annullato) setClubBloccato(false); });
    return () => { annullato = true; };
  }, [user?.id]);
  useEffect(() => {
    let annullato = false;
    (async () => {
      try {
        const [piani, copia, livelli] = await Promise.all([
          getClubPlans(),
          getDr7ClubPlanCopy(),
          getClubTiers(),
        ]);
        if (annullato) return;
        setClubPlans({ monthly: piani.monthly.price, annual: piani.annual.price });
        setClubFeatures({ it: copia.features_it || [], en: copia.features_en || [] });
        // La percentuale di partenza e' quella del livello piu' basso attivo:
        // e' quella che un nuovo iscritto incassa davvero.
        const ordinati = [...livelli].sort((a, b) => a.min - b.min);
        const base = ordinati[0];
        if (base && Number.isFinite(base.rewardPercent)) setClubBaseRate(base.rewardPercent);
        const massimo = ordinati.reduce(
          (piu, l) => (Number.isFinite(l.rewardPercent) && l.rewardPercent > piu ? l.rewardPercent : piu),
          base && Number.isFinite(base.rewardPercent) ? base.rewardPercent : 0,
        );
        if (massimo > 0) setClubMaxRate(massimo);
      } catch (err) {
        console.error('[DR7 Club] lettura piano/vantaggi fallita, uso i default:', err);
      }
    })();
    return () => { annullato = true; };
  }, []);
  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      e.preventDefault();
      if (step > 1) {
        setStep(step - 1);
        window.history.pushState(null, '', window.location.href);
      } else {
        onClose();
      }
    };

    // Push initial state to enable back button handling
    window.history.pushState(null, '', window.location.href);
    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, [step, onClose]);

  // Auto-set km package based on vehicle type — only if not pre-set from preventivo
  useEffect(() => {
    setFormData(prev => {
      // Don't override if already set from preventivo (e.g., 'unlimited' from saved quote)
      if (prev.kmPackageType === 'unlimited' || prev.kmPackageType === '50km') return prev;
      const vType = getVehicleType(item, categoryContext);
      if (vType === 'SUPERCAR') {
        return { ...prev, kmPackageType: 'none' };
      } else {
        const isUrban = isUrbanVehicle(item.name);
        return { ...prev, kmPackageType: isUrban ? 'unlimited' : 'none' };
      }
    });
  }, [item.name, categoryContext]);

  // Health ping (helps detect wrong FUNCTIONS_BASE early)
  useEffect(() => {
    (async () => {
      try {
        const res = await fetchWithTimeout(`${FUNCTIONS_BASE}/.netlify/functions/health`, { method: 'GET' });
        if (!res.ok) console.warn('Functions health not OK:', res.status, res.statusText);
        else console.log('Functions health: OK');
      } catch (e) {
        console.error('Functions not reachable at', FUNCTIONS_BASE, e);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fetch availability windows for gap detection
  useEffect(() => {
    const fetchAvailabilityWindows = async () => {
      // Only fetch if we have vehicle IDs
      const vehicleIds = item.vehicleIds || (item.id ? [item.id.replace('car-', '')] : []);
      if (vehicleIds.length === 0) return;

      setIsLoadingWindows(true);
      try {
        const response = await fetchWithTimeout(`${FUNCTIONS_BASE}/.netlify/functions/getAvailabilityWindows`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            vehicleIds,
            vehiclePlates: (item as any).plates || [],
            startDate: new Date().toISOString(),
            endDate: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString()
          })
        });

        if (response.ok) {
          const data = await response.json();

          // Filter out same-day availability windows that start after office hours
          const now = new Date();
          const filteredWindows = (data.freeWindows || []).filter(window => {
            const windowStart = new Date(window.start);

            // Check if window starts today
            const isToday = windowStart.toDateString() === now.toDateString();

            if (!isToday) {
              // Future dates are always valid
              return true;
            }

            // For same-day windows, check if start time is after office hours
            const hour = windowStart.getHours();
            const minute = windowStart.getMinutes();
            const timeInMinutes = hour * 60 + minute;

            // Office closing time: 19:00 (last pickup time)
            const officeClosingTime = 19 * 60; // 19:00

            // If same-day availability starts after office hours, exclude it
            // (it will show as next-day availability instead)
            if (timeInMinutes > officeClosingTime) {
              return false;
            }

            return true;
          });

          setAvailabilityWindows(filteredWindows);
          // Only show blue box if there are actual busy periods (not just "fully available")
          const busyIntervals = data.busyIntervals || [];
          setHasBusyPeriods(busyIntervals.length > 0);
          console.log('Fetched availability windows:', data);
          console.log('Filtered windows (excluded after-hours same-day):', filteredWindows);
          console.log('Has busy periods:', busyIntervals.length > 0);
        } else {
          console.error('Failed to fetch availability windows:', response.status);
        }
      } catch (error) {
        console.error('Error fetching availability windows:', error);
      } finally {
        setIsLoadingWindows(false);
      }
    };

    fetchAvailabilityWindows();
  }, [item.id, item.vehicleIds]);

  // Fetch dynamic pricing from revenue_config when dates change
  useEffect(() => {
    const fetchDynamicPrice = async () => {
      if (!formData.pickupDate || !formData.returnDate) return;

      // Get the vehicle ID to query (use selectedVehicleId, or first of vehicleIds, or derive from item.id)
      const vehicleId = formData.selectedVehicleId
        || (item.vehicleIds && item.vehicleIds[0])
        || item.id?.replace('car-', '');

      if (!vehicleId) return;

      const pickupISO = `${formData.pickupDate}T${formData.pickupTime || '10:00'}`;
      const dropoffISO = `${formData.returnDate}T${formData.returnTime || '10:00'}`;

      try {
        const res = await fetchWithTimeout('/.netlify/functions/calculate-dynamic-price', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            vehicle_id: vehicleId,
            pickup_date: pickupISO,
            dropoff_date: dropoffISO,
          }),
        }, 8000);

        if (res.ok) {
          const data = await res.json();
          setDynamicPricing(data);
        } else {
          setDynamicPricing(null);
        }
      } catch (err) {
        console.warn('Dynamic pricing fetch failed, using fallback:', err);
        setDynamicPricing(null);
      }
    };

    const timeoutId = setTimeout(fetchDynamicPrice, 300);
    return () => clearTimeout(timeoutId);
  }, [formData.pickupDate, formData.returnDate, formData.pickupTime, formData.returnTime, formData.selectedVehicleId, item.id, item.vehicleIds]);

  // Calculate delivery distance when address changes
  useEffect(() => {
    const isDeliveryPickup = formData.pickupLocation === 'home_delivery';
    const isDeliveryReturn = formData.returnLocation === 'home_delivery';

    if (!isDeliveryPickup && !isDeliveryReturn) {
      setDeliveryInfo(null);
      setDeliveryError(null);
      return;
    }

    const address = formData.deliveryAddress?.trim();
    if (!address || address.length < 5) {
      setDeliveryInfo(null);
      return;
    }

    setIsCalculatingDelivery(true);
    setDeliveryError(null);

    const timeoutId = setTimeout(async () => {
      try {
        // 2026-05-29: passa la category del veicolo cosi' la fn legge
        // delivery.by_category[<category>] (prezzo €/km dedicato per
        // questa categoria). Fallback al flat se non configurato.
        const itemCategory = String((item as { category?: string }).category || '').toLowerCase().trim() || undefined
        const res = await fetchWithTimeout('/.netlify/functions/calculate-delivery-distance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ address, category: itemCategory }),
        }, 10000);

        if (res.ok) {
          const data = await res.json();
          // If only one direction is delivery, halve the round-trip (one-way delivery)
          const bothDirections = isDeliveryPickup && isDeliveryReturn;
          const adjustedFee = bothDirections ? data.deliveryFee : Math.ceil(data.deliveryFee / 2);
          const adjustedKm = bothDirections ? data.roundTripKm : data.distanceKm;
          setDeliveryInfo({
            ...data,
            roundTripKm: adjustedKm,
            deliveryFee: adjustedFee,
          });
          setDeliveryError(null);
        } else {
          const err = await res.json();
          setDeliveryError(err.error || t({ it: 'Errore nel calcolo della distanza', en: 'Error calculating the distance' }));
          setDeliveryInfo(null);
        }
      } catch (err) {
        console.warn('Delivery distance calculation failed:', err);
        setDeliveryError(t({ it: 'Impossibile calcolare la distanza. Riprova.', en: 'Unable to calculate the distance. Please try again.' }));
        setDeliveryInfo(null);
      } finally {
        setIsCalculatingDelivery(false);
      }
    }, 800); // Debounce 800ms for address typing

    return () => clearTimeout(timeoutId);
  }, [formData.deliveryAddress, formData.pickupLocation, formData.returnLocation]);

  // Fetch credit balance with safe fallback
  useEffect(() => {
    const fetchBalance = async () => {
      if (!user?.id) {
        // 21/09/2026: senza utente l'effetto usciva lasciando isLoadingBalance
        // a true (valore iniziale): il pannello del Credit Wallet restava con
        // la rotellina e il saldo non compariva mai.
        setCreditBalance(0);
        setIsLoadingBalance(false);
        return;
      }
      if (user?.id) {
        setIsLoadingBalance(true);
        try {
          // Saldo + credito vincolato valido sul noleggio: book_with_credits
          // lo spende per primo, quindi va mostrato.
          const balance = await getSaldoSpendibile(user.id, 'car_rental', (item as any).category || null);
          setCreditBalance(balance);
        } catch (error) {
          // Enhanced error logging with full diagnostics
          const ua = navigator.userAgent;
          const isChrome = /Chrome/.test(ua) && /Google Inc/.test(navigator.vendor);
          const isSafari = /Safari/.test(ua) && /Apple Computer/.test(navigator.vendor);

          console.error('Error fetching credit balance (detailed diagnostics):', {
            // Request info
            requestUrl: '[credit balance endpoint]',
            userId: user.id,

            // Error details
            errorMessage: (error as Error).message,
            errorName: (error as Error).name,
            errorStack: (error as Error).stack,

            // Network info
            networkOnline: navigator.onLine,

            // Browser info
            browser: isChrome ? 'Chrome' : isSafari ? 'Safari' : 'Other',
            userAgent: ua,

            // Timestamp
            timestamp: new Date().toISOString(),

            // Error type indicators
            possibleHTTP2Error: (error as Error).message?.includes('HTTP2') || (error as Error).message?.includes('ERR_'),
          });
          // Safe default: set balance to 0 if fetch fails
          setCreditBalance(0);
        } finally {
          setIsLoadingBalance(false);
        }
      }
    };

    fetchBalance();
  }, [user]);

  // Fetch customer rental count for loyalty determination
  useEffect(() => {
    const fetchRentalCount = async () => {
      const email = user?.email || formData.email;
      if (!email) {
        return;
      }

      try {
        // Count completed car rentals for loyalty deposit waiver
        const { count, error } = await supabase
          .from('bookings')
          .select('*', { count: 'exact', head: true })
          .eq('customer_email', email)
          .eq('status', 'completed')
          .eq('vehicle_type', 'car');

        if (!error && count !== null) {
          setCustomerRentalCount(count);
          setIsLoyalCustomer(count >= LOYAL_CUSTOMER_THRESHOLD);
        }

        // Also check admin-set status from customers_extended
        if (user?.id) {
          const { data: custExt } = await supabase
            .from('customers_extended')
            .select('status')
            .eq('user_id', user.id)
            .maybeSingle();
          if (custExt?.status === 'elite' || custExt?.status === 'member') {
            setIsLoyalCustomer(true);
          }
        }
      } catch (error) {
        console.error('Error fetching rental count:', error);
        setCustomerRentalCount(0);
        setIsLoyalCustomer(false);
      }
    };

    fetchRentalCount();
  }, [user?.email, formData.email]);

  // Usage zone validation removed - pricing is now based on usage zone selection only
  // Users can freely select CAGLIARI_SUD (resident pricing) or FUORI_ZONA (non-resident pricing)



  // Helper function to get day of week without timezone issues

  // Initialize dates from first availability window
  // DISABLED - was auto-resetting dates, confusing users
  /*
  useEffect(() => {
    if (availabilityWindows.length > 0) {
      const firstWindow = availabilityWindows[0];
      const start = new Date(firstWindow.start);
      const end = new Date(Math.min(
        new Date(firstWindow.end).getTime(),
        start.getTime() + 24 * 60 * 60 * 1000 // Default to +1 day
      ));

      // Only set if not already set or if current dates are invalid
      if (!formData.pickupDate || formData.pickupDate < start.toISOString().split('T')[0]) {
        setFormData(prev => ({
          ...prev,
          pickupDate: start.toISOString().split('T')[0],
          pickupTime: start.toTimeString().slice(0, 5),
          returnDate: end.toISOString().split('T')[0],
          returnTime: end.toTimeString().slice(0, 5)
        }));
      }
    }
  }, [availabilityWindows]);
  */

  // Validate return date is after pickup date
  // DISABLED - was auto-adjusting, confusing users
  /*
  useEffect(() => {
    if (formData.pickupDate && formData.returnDate && formData.pickupTime && formData.returnTime) {
      const pickup = new Date(`${formData.pickupDate}T${formData.pickupTime}`);
      const returnDt = new Date(`${formData.returnDate}T${formData.returnTime}`);

      if (returnDt <= pickup) {
        // Auto-fix: set return to pickup + 1 day
        const nextDay = new Date(pickup);
        nextDay.setDate(nextDay.getDate() + 1);
        setFormData(prev => ({
          ...prev,
          returnDate: nextDay.toISOString().split('T')[0],
          returnTime: formData.pickupTime
        }));
      }
    }
  }, [formData.pickupDate, formData.pickupTime, formData.returnDate, formData.returnTime]);
  */

  // Validate dates are within availability windows
  // DISABLED - was auto-adjusting dates, confusing users
  /*
  useEffect(() => {
    if (availabilityWindows.length === 0) return;
    if (!formData.pickupDate || !formData.returnDate) return;

    const pickup = new Date(`${formData.pickupDate}T${formData.pickupTime || '10:00'}`);
    const returnDt = new Date(`${formData.returnDate}T${formData.returnTime || '10:00'}`);

    // Find window that contains pickup
    const window = availabilityWindows.find(w => {
      const start = new Date(w.start);
      const end = new Date(w.end);
      return pickup >= start && pickup <= end;
    });

    if (!window) {
      // Pickup is outside all windows - auto-adjust to first window
      const firstWindow = availabilityWindows[0];
      const windowStart = new Date(firstWindow.start);
      setFormData(prev => ({
        ...prev,
        pickupDate: windowStart.toISOString().split('T')[0],
        pickupTime: windowStart.toTimeString().slice(0, 5)
      }));
      return;
    }

    // Check if return is in same window
    const windowEnd = new Date(window.end);
    if (returnDt > windowEnd) {
      // Return exceeds window - cap it at window end
      setFormData(prev => ({
        ...prev,
        returnDate: windowEnd.toISOString().split('T')[0],
        returnTime: windowEnd.toTimeString().slice(0, 5)
      }));
    }
  }, [formData.pickupDate, formData.pickupTime, formData.returnDate, formData.returnTime, availabilityWindows]);
  */

  const getDayOfWeek = (dateString: string): number => {
    const [year, month, day] = dateString.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return date.getDay();
  };

  // === Horaires de retrait admissibles (pas de dimanche) ===

  // === HOLIDAY LOGIC ===
  const ITALIAN_HOLIDAYS = [
    '01-01', '06-01', '25-04', '01-05', '02-06', '15-08', '01-11', '08-12', '25-12', '26-12', // Fixed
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

  /** 'lun 15 settembre' — come si legge la data scelta sul pulsante. */
  const etichettaGiorno = (ymd: string): string =>
    new Date(`${ymd}T12:00:00`).toLocaleDateString(lang === 'it' ? 'it-IT' : 'en-GB', { weekday: 'short', day: '2-digit', month: 'long' });

  const getValidPickupTimes = (date: string): string[] => {
    if (isHoliday(date)) return []; // Block Holidays
    // Office-hour windows + slot granularity come from Centralina Pro
    // (Orari Noleggio); helper closes Sundays via config (default Dom CHIUSO).
    const times: string[] = getPickupTimesForDateString(date);
    if (times.length === 0) return [];

    const selectedDate = safeDate(date);
    const now = new Date();
    const isToday = selectedDate.toDateString() === now.toDateString();

    let filteredTimes = times;
    if (isToday) {
      const currentTimeInMinutes = now.getHours() * 60 + now.getMinutes();
      const minTimeInMinutes = currentTimeInMinutes + 60; // 1 hour buffer
      filteredTimes = times.filter(time => {
        const [hours, minutes] = time.split(':').map(Number);
        return (hours * 60 + minutes) >= minTimeInMinutes;
      });
    }

    return filteredTimes;
  };

  // 2026-09-12 (direzione): il noleggio in giornata e' ammesso — si puo'
  // riconsegnare poche ore dopo il ritiro e si paga comunque una giornata
  // intera. La funzione prende ritiro e ora esplicitamente cosi' puo' essere
  // chiamata anche mentre il ritiro sta cambiando (calendario del ritiro),
  // quando formData e' ancora quello vecchio.
  const computeValidReturnTimes = (date: string, pickupDate: string, pickupTime: string): string[] => {
    if (isHoliday(date)) return []; // Block Holidays
    // Office-hour windows + slot granularity come from Centralina Pro
    // (Orari Noleggio); helper closes Sundays via config (default Dom CHIUSO).
    const times: string[] = getReturnTimesForDateString(date);
    if (times.length === 0) return [];

    // Filter out past times if today
    const selectedDate = safeDate(date);
    const now = new Date();
    const isToday = selectedDate.toDateString() === now.toDateString();

    let filteredTimes = times;
    if (isToday) {
      const currentTimeInMinutes = now.getHours() * 60 + now.getMinutes();
      filteredTimes = times.filter(time => {
        const [hours, minutes] = time.split(':').map(Number);
        return (hours * 60 + minutes) >= currentTimeInMinutes;
      });
    }

    // If no pickup date/time set, return empty array
    // User must select pickup before selecting return
    if (!pickupDate || !pickupTime) {
      return [];
    }

    // Server-side conflict check (checkVehicleAvailability) handles real conflicts
    // Allow all valid return times based on office hours
    const pickup = new Date(`${pickupDate}T${pickupTime}`);

    // 1 rental day = 22h30 → return time capped at pickupTime - 1h30
    // EXCEPTION: Saturday returns (Friday pickup) — Saturday has limited hours,
    // so allow all available Saturday return times even if < 22h30
    const returnDayOfWeek = getDayOfWeek(date);
    const isSaturdayReturn = returnDayOfWeek === 6;

    const [pickupH, pickupM] = pickupTime.split(':').map(Number);
    const maxReturnMinutes = (pickupH * 60 + pickupM) - 90; // pickup time - 1h30

    // Check if this is a single-day rental (return = pickup + 1 day)
    const pickupDateObj = new Date(pickupDate);
    const returnDateObj = new Date(date);
    pickupDateObj.setHours(0, 0, 0, 0);
    returnDateObj.setHours(0, 0, 0, 0);
    const daysDiff = Math.round((returnDateObj.getTime() - pickupDateObj.getTime()) / (1000 * 60 * 60 * 24));
    // Riconsegna nello stesso giorno: nessun tetto "ritiro - 1h30", basta che
    // l'ora sia dopo il ritiro (il prezzo resta di una giornata).
    const isSameDayReturn = daysDiff === 0;
    const isMinimumRental = daysDiff === 1;

    return filteredTimes.filter(time => {
      const [hours, minutes] = time.split(':').map(Number);
      const returnDt = new Date(date);
      returnDt.setHours(hours, minutes, 0, 0);
      const timeInMinutes = hours * 60 + minutes;

      // Must be after pickup datetime
      if (returnDt <= pickup) return false;

      // Noleggio in giornata: ogni orario di apertura dopo il ritiro va bene
      if (isSameDayReturn) return true;

      // Saturday return: allow all office-hour times (no 22h30 restriction)
      if (isSaturdayReturn) return true;

      // Only apply the 22h30 cap (pickupTime - 1h30) for minimum 1-day rentals
      // For multi-day rentals, allow any valid office-hour return time
      if (isMinimumRental) {
        return maxReturnMinutes < 0 || timeInMinutes <= maxReturnMinutes;
      }

      return true;
    });
  };

  const getValidReturnTimes = (date: string): string[] =>
    computeValidReturnTimes(date, formData.pickupDate, formData.pickupTime);

  const [hasStoredDocs, setHasStoredDocs] = useState<{ licensePath: string | null; idPath: string | null; cfPath: string | null }>({ licensePath: null, idPath: null, cfPath: null });
  const [percorsiPatente, setPercorsiPatente] = useState<string[]>([]);
  const [urlPatenteArchivio, setUrlPatenteArchivio] = useState<string[]>([]);
  const letturaArchivioFatta = useRef(false);
  // 21/09/2026 (direzione): con i documenti gia' in archivio i dati devono
  // comparire da soli. Fino a oggi si rileggeva SOLO la patente: chi aveva la
  // scheda cliente incompleta si ritrovava codice fiscale, data e luogo di
  // nascita vuoti pur avendo tessera sanitaria e carta d'identita' caricate.
  const [urlIdentitaArchivio, setUrlIdentitaArchivio] = useState<string[]>([]);
  const [urlCfArchivio, setUrlCfArchivio] = useState<string[]>([]);
  const letturaAnagraficaFatta = useRef(false);
  // Data di conseguimento presa dalla scheda cliente (non letta ora dai
  // documenti): se la scheda ha la data di emissione della tessera invece
  // di quella del retro, la patente risulta piu' giovane del vero e va
  // riletta dall'archivio.
  const dataPatenteDallaScheda = useRef(false);
  // Dati letti dai documenti che il form non mostra (scadenza e ente della
  // patente, documento d'identita'): finiscono nella scheda cliente.
  const datiLettiDocumenti = useRef<Record<string, string>>({});
  const [checkingDocs, setCheckingDocs] = useState(false);

  // 20/09/2026 (direzione): a documenti gia' in archivio non si richiede nulla.
  // Eta' e residenza si leggono da patente, documento e scheda cliente — la
  // rilettura della patente qui sotto riempie `licenseIssueDate`, e da li'
  // esce la fascia. Le due domande del passo 1 servono solo a chi prenota
  // senza documenti caricati: senza di loro i prezzi di kasko, km e cauzione
  // sarebbero calcolati alla cieca.
  const documentiInArchivio = !!hasStoredDocs.licensePath && !!hasStoredDocs.idPath;
  /** Sappiamo gia' la fascia: non la chiediamo. */
  const fasciaNota = !!driverTierInfo?.tier || documentiInArchivio || checkingDocs;
  /** Sappiamo gia' la residenza: non la chiediamo. */
  const residenzaNota = !!(customerProvinciaResidenza || '').trim() || documentiInArchivio || checkingDocs;

  // 20/09/2026 (direzione): il codice fiscale serve alla FATTURA, e chi non e'
  // italiano non ce l'ha. Nell'ultimo passo c'e' una spunta "Non sono
  // italiano": chi la mette non si vede chiedere la tessera sanitaria.
  // La spunta compare SOLO se non lo sappiamo gia': con il codice fiscale in
  // scheda, un paese di residenza noto, la provincia italiana o i documenti in
  // archivio, la domanda non si fa — la risposta ce l'abbiamo.
  const [nonItaliano, setNonItaliano] = useState(false);
  const nazionalitaNota = !!String(formData.codiceFiscale || '').trim()
    || !!residenzaCountryCode
    || !!(customerProvinciaResidenza || '').trim()
    || documentiInArchivio
    || checkingDocs;
  /** Niente codice fiscale: o l'ha dichiarato, o la residenza e' fuori Italia. */
  const senzaCodiceFiscale = (!nazionalitaNota && nonItaliano)
    || (!!residenzaCountryCode && residenzaCountryCode !== 'it');

  /**
   * La patente e' gia' in archivio ma la data di conseguimento (categoria B)
   * non e' mai stata salvata: senza quella data la prenotazione richiedeva
   * di nuovo tutte le foto. Qui si rilegge il file gia' caricato con un link
   * firmato, cosi' il cliente non ricarica niente.
   */
  useEffect(() => {
    if (letturaArchivioFatta.current) return;
    if (!percorsiPatente.length) return;
    const daVerificare = dataPatenteDallaScheda.current && calculateYearsSince(formData.licenseIssueDate) < 5;
    if (formData.licenseIssueDate && !daVerificare) return;
    letturaArchivioFatta.current = true;
    (async () => {
      const daLeggere = urlPatenteArchivio.length > 0
        ? urlPatenteArchivio
        : (await Promise.all(percorsiPatente.map(async (percorso) => {
            const { data: firmato } = await supabase.storage
              .from('driver-licenses')
              .createSignedUrl(percorso, 300);
            return firmato?.signedUrl || null;
          }))).filter(Boolean) as string[];

      // 21/09/2026: si leggevano le immagini una alla volta e ci si fermava
      // alla PRIMA che dava una data. Se in archivio il fronte viene prima, la
      // data presa era quella del campo 4a — che sulla patente italiana e' la
      // categoria piu' recente (A2 il 30/08/2024), non la B. Risultato: tre
      // anni di patente in meno, e quindi la fascia e il prezzo sbagliati.
      // Ora si leggono TUTTE le facce e si sceglie: prima chi ha visto la
      // tabella delle categorie sul retro, poi la data piu' VECCHIA.
      const letture: { conseguimento: string; dalRetro: boolean; dati: Record<string, string> }[] = [];
      for (const url of daLeggere) {
        try {
          const res = await fetch(`${FUNCTIONS_BASE}/.netlify/functions/extract-document-data`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageUrl: url }),
          });
          if (!res.ok) continue;
          const json = await res.json();
          const dati = json.data || json.extractedData;
          if (!dati) continue;
          const conseguimento = dati.patente_conseguimento || dati.patente_rilascio;
          if (conseguimento) {
            letture.push({ conseguimento, dalRetro: dati.patente_date_dal_retro === true, dati });
          }
        } catch (err) {
          console.warn('Rilettura patente in archivio non riuscita:', err);
        }
      }
      if (letture.length === 0) return;
      const dalRetro = letture.filter(l => l.dalRetro);
      const candidate = dalRetro.length > 0 ? dalRetro : letture;
      const scelta = candidate.reduce((piuVecchia, l) => l.conseguimento < piuVecchia.conseguimento ? l : piuVecchia);
      console.info('[patente archivio] conseguimento scelto:', scelta.conseguimento,
        scelta.dalRetro ? '(dal retro)' : '(dal fronte)', 'fra', letture.map(l => l.conseguimento).join(', '));
      setFormData(prev => ({
        ...prev,
        licenseIssueDate: !prev.licenseIssueDate || (dataPatenteDallaScheda.current && scelta.conseguimento < prev.licenseIssueDate)
          ? scelta.conseguimento
          : prev.licenseIssueDate,
        licenseNumber: prev.licenseNumber || letture.map(l => l.dati.patente_numero).find(Boolean) || '',
      }));
      const conScadenza = letture.map(l => l.dati).find(d => d.patente_scadenza);
      if (conScadenza?.patente_scadenza) datiLettiDocumenti.current.patenteScadenza = conScadenza.patente_scadenza;
      const conEnte = letture.map(l => l.dati).find(d => d.patente_ente);
      if (conEnte?.patente_ente) datiLettiDocumenti.current.patenteEnte = conEnte.patente_ente;
      const conTipo = letture.map(l => l.dati).find(d => d.patente_tipo);
      if (conTipo?.patente_tipo) datiLettiDocumenti.current.patenteTipo = conTipo.patente_tipo;
    })();
  }, [percorsiPatente, urlPatenteArchivio, formData.licenseIssueDate]);

  // Anagrafica dai documenti in archivio: codice fiscale, data e luogo di
  // nascita, sesso, residenza. Si legge una volta sola e SOLO cio' che manca:
  // quello che la scheda cliente ha gia' non si tocca.
  useEffect(() => {
    if (letturaAnagraficaFatta.current) return;
    const daLeggere = [...urlCfArchivio, ...urlIdentitaArchivio].filter(Boolean);
    if (daLeggere.length === 0) return;
    const manca = (v: unknown) => !String(v ?? '').trim();
    if (!manca(formData.codiceFiscale) && !manca(formData.birthDate) && !manca(formData.luogoNascita)) return;
    letturaAnagraficaFatta.current = true;
    (async () => {
      for (const url of daLeggere) {
        try {
          const res = await fetch(`${FUNCTIONS_BASE}/.netlify/functions/extract-document-data`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageUrl: url }),
          });
          if (!res.ok) continue;
          const json = await res.json();
          const dati = json.data || json.extractedData;
          if (!dati) continue;
          const indirizzoLetto = [
            [dati.indirizzo, dati.numero_civico].filter(Boolean).join(' ').trim(),
            [dati.codice_postale, dati.citta_residenza, dati.provincia_residenza].filter(Boolean).join(' ').trim(),
          ].filter(Boolean).join(', ');
          setFormData(prev => ({
            ...prev,
            codiceFiscale: prev.codiceFiscale || (dati.codice_fiscale || '').toUpperCase(),
            birthDate: prev.birthDate || dati.data_nascita || '',
            sesso: prev.sesso || dati.sesso || '',
            luogoNascita: prev.luogoNascita || dati.luogo_nascita || '',
            provinciaNascita: prev.provinciaNascita || String(dati.provincia_nascita || '').toUpperCase(),
            residenza: prev.residenza || indirizzoLetto,
          }));
        } catch (err) {
          console.warn('Rilettura anagrafica dall\'archivio non riuscita:', err);
        }
      }
    })();
  }, [urlCfArchivio, urlIdentitaArchivio, formData.codiceFiscale, formData.birthDate, formData.luogoNascita]);

  // Indirizzo di residenza in una riga sola, dalla scheda cliente.
  const indirizzoCompleto = (c: Record<string, any>): string => {
    const via = [c.indirizzo, c.numero_civico].filter(Boolean).join(' ').trim();
    const citta = [c.codice_postale, c.citta_residenza || c.citta, c.provincia_residenza || c.provincia]
      .filter(Boolean).join(' ').trim();
    return [via, citta].filter(Boolean).join(', ');
  };

  /**
   * L'indirizzo letto dai documenti spesso non ha il CAP (sulla carta
   * d'identita' non c'e') e a volte nemmeno il comune. Qui si completa
   * cercando il posto: se la ricerca trova via, civico, CAP, comune e
   * provincia, l'indirizzo torna intero come serve alla fattura.
   */
  const completaIndirizzoLetto = async (grezzo: string): Promise<string | null> => {
    const testo = grezzo.trim();
    if (!testo) return null;
    try {
      const sessione = `ocr-${Date.now()}`;
      const risultati = await cercaLuoghiSito(testo, sessione);
      const primo = risultati && risultati[0];
      if (!primo) return null;
      const pieno = await dettaglioLuogoSito(primo, sessione) || primo;
      const p = pieno.parti;
      if (!p || !p.cap || !p.comune) return pieno.indirizzoCompleto || null;
      const via = [p.via, p.civico].filter(Boolean).join(' ').trim();
      const citta = [p.cap, p.comune, p.provincia].filter(Boolean).join(' ').trim();
      return [via, citta].filter(Boolean).join(', ');
    } catch (err) {
      console.warn('Completamento indirizzo non riuscito:', err);
      return null;
    }
  };

  // Check for existing documents in storage
  useEffect(() => {
    const checkDocs = async () => {
      if (!user?.id) return;
      setCheckingDocs(true);
      try {
        // Prima si chiede al server: guarda sotto l'identificativo
        // dell'account E sotto quello della scheda cliente, cosi' vale anche
        // quello che ha caricato l'ufficio dal gestionale. Dal browser le
        // policy mostrano solo la cartella dell'account.
        try {
          const { data: { session } } = await supabase.auth.getSession();
          if (session?.access_token) {
            const res = await fetch(`${FUNCTIONS_BASE}/.netlify/functions/documenti-cliente`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
            });
            if (res.ok) {
              const j = await res.json();
              const primo = (a: any[]) => (a && a.length > 0 ? a[0].percorso : null);
              if (j?.ok && (j.patente?.length || j.identita?.length || j.codiceFiscale?.length)) {
                setHasStoredDocs({
                  licensePath: primo(j.patente),
                  idPath: primo(j.identita),
                  cfPath: primo(j.codiceFiscale),
                });
                setUrlPatenteArchivio((j.patente || []).map((d: any) => d.url).filter(Boolean));
                setPercorsiPatente((j.patente || []).map((d: any) => d.percorso));
                setUrlIdentitaArchivio((j.identita || []).map((d: any) => d.url).filter(Boolean));
                setUrlCfArchivio((j.codiceFiscale || []).map((d: any) => d.url).filter(Boolean));
                setCheckingDocs(false);
                return;
              }
            }
          }
        } catch (errServer) {
          console.warn('Lettura documenti dal server non riuscita, si prova dal browser:', errServer);
        }

        // Check License bucket: driver-licenses
        // List files in the user folder
        const { data: licenseFiles } = await supabase.storage.from('driver-licenses').list(user.id);
        const validLicense = licenseFiles && licenseFiles.length > 0 ? licenseFiles.find(f => f.name !== '.emptyFolderPlaceholder') : null;
        const licensePath = validLicense ? `${user.id}/${validLicense.name}` : null;
        // Tutti i file della patente: servono per rileggere la data di
        // conseguimento senza richiedere di nuovo la foto.
        setPercorsiPatente((licenseFiles || [])
          .filter(f => f.name !== '.emptyFolderPlaceholder')
          .map(f => `${user.id}/${f.name}`));

        // Check ID bucket: carta-identita
        const { data: idFiles } = await supabase.storage.from('carta-identita').list(user.id);
        const validId = idFiles && idFiles.length > 0 ? idFiles.find(f => f.name !== '.emptyFolderPlaceholder') : null;
        const idPath = validId ? `${user.id}/${validId.name}` : null;

        // Il codice fiscale ha un bucket suo, come nella sezione Documenti
        // dell'account: senza questo controllo veniva richiesto anche a chi
        // l'aveva gia' caricato.
        const { data: cfFiles } = await supabase.storage.from('codice-fiscale').list(user.id);
        const validCf = cfFiles && cfFiles.length > 0 ? cfFiles.find(f => f.name !== '.emptyFolderPlaceholder') : null;
        const cfPath = validCf ? `${user.id}/${validCf.name}` : null;

        setHasStoredDocs({ licensePath, idPath, cfPath });
        console.log('Document check:', { licensePath, idPath, cfPath });
      } catch (err) {
        console.error('Error checking documents:', err);
      } finally {
        setCheckingDocs(false);
      }
    };

    checkDocs();
  }, [user?.id]);

  // AUTOFILL USER DATA FROM PROFILE with safe fallback
  useEffect(() => {
    const fetchUserData = async () => {
      if (!user?.id) return;

      try {
        // Fetch customer data via Netlify Function (with auth token)
        const { data: { session: authSession } } = await supabase.auth.getSession();
        const fetchHeaders: Record<string, string> = {};
        if (authSession?.access_token) {
          fetchHeaders['Authorization'] = `Bearer ${authSession.access_token}`;
        }
        const response = await fetch(`/.netlify/functions/getResidencyZone?user_id=${user.id}`, { headers: fetchHeaders });
        const customerData = response.ok ? await response.json() : null;
        const error = !response.ok ? new Error(`HTTP ${response.status}`) : null;

        if (error || !customerData) {
          if (error) {
            // Enhanced error logging with full diagnostics
            const ua = navigator.userAgent;
            const isChrome = /Chrome/.test(ua) && /Google Inc/.test(navigator.vendor);
            const isSafari = /Safari/.test(ua) && /Apple Computer/.test(navigator.vendor);

            console.warn('Unable to fetch customer data from customers_extended (detailed diagnostics):', {
              // Request info
              requestUrl: '[customers_extended endpoint]',
              userId: user.id,

              // Error details
              errorMessage: error.message,
              errorName: error.name,
              errorCode: error.code,
              errorDetails: error.details,
              errorHint: error.hint,
              errorStack: error.stack,

              // Network info
              networkOnline: navigator.onLine,

              // Browser info
              browser: isChrome ? 'Chrome' : isSafari ? 'Safari' : 'Other',
              userAgent: ua,

              // Timestamp
              timestamp: new Date().toISOString(),

              // Error type indicators
              possibleHTTP2Error: error.message?.includes('HTTP2') || error.message?.includes('ERR_'),
              possibleCORS: error.message?.includes('CORS') || error.message?.includes('blocked'),
            });
          }
          // If no extended profile, at least try to fill basic info from Auth Context if available
          const realName1 = isRealName(user.fullName);
          setFormData(prev => ({
            ...prev,
            firstName: prev.firstName || (realName1 ? realName1.split(' ')[0] : ''),
            lastName: prev.lastName || (realName1 ? realName1.split(' ').slice(1).join(' ') : ''),
            email: prev.email || user.email || '',
            phone: prev.phone || user.phone || ''
          }));
          return;
        }

        // Autofill form with extended data
        const realName2 = isRealName(user.fullName);
        const patenteScheda = datiPatenteScheda(customerData);
        if (patenteScheda.rilascio) dataPatenteDallaScheda.current = true;
        setFormData(prev => ({
          ...prev,
          firstName: customerData.nome || prev.firstName || (realName2 ? realName2.split(' ')[0] : ''),
          lastName: customerData.cognome || prev.lastName || (realName2 ? realName2.split(' ').slice(1).join(' ') : ''),
          email: customerData.email || prev.email || user.email || '',
          phone: customerData.telefono || prev.phone || user.phone || '',
          birthDate: customerData.data_nascita || prev.birthDate,
          // 12/09/2026 — sesso, luogo e provincia di nascita mancavano dal
          // riempimento: erano gia' sulla scheda cliente ma la prenotazione
          // li richiedeva a ogni giro.
          sesso: customerData.sesso || prev.sesso,
          luogoNascita: luogoNascitaScheda(customerData) || prev.luogoNascita,
          provinciaNascita: String(customerData.provincia_nascita || prev.provinciaNascita || '').toUpperCase(),
          codiceFiscale: customerData.codice_fiscale || prev.codiceFiscale,
          // Indirizzo completo, non la sola via: civico, CAP, citta' e
          // provincia servono alla fattura e alla cauzione.
          residenza: indirizzoCompleto(customerData) || prev.residenza,
          // Patente: colonne del gestionale, metadata.patente o chiavi piatte
          // del sito, dovunque sia stata salvata.
          licenseNumber: patenteScheda.numero || prev.licenseNumber,
          licenseIssueDate: patenteScheda.rilascio || prev.licenseIssueDate,
        }));

        // Cattura la provincia di residenza dal profilo per determinare la
        // cauzione residente/non-residente (residente solo se CA o SU).
        setCustomerProvinciaResidenza(
          String(customerData.provincia_residenza || customerData.provincia || '').toUpperCase().trim()
        );

        console.log('Autofilled form with user profile data');

      } catch (err) {
        // Enhanced error logging with full diagnostics
        const ua = navigator.userAgent;
        const isChrome = /Chrome/.test(ua) && /Google Inc/.test(navigator.vendor);
        const isSafari = /Safari/.test(ua) && /Apple Computer/.test(navigator.vendor);

        console.error('Error autofilling user data (detailed diagnostics):', {
          // Request info
          requestUrl: '[customers_extended endpoint]',
          userId: user.id,

          // Error details
          errorMessage: (err as Error).message,
          errorName: (err as Error).name,
          errorStack: (err as Error).stack,

          // Network info
          networkOnline: navigator.onLine,

          // Browser info
          browser: isChrome ? 'Chrome' : isSafari ? 'Safari' : 'Other',
          userAgent: ua,

          // Timestamp
          timestamp: new Date().toISOString(),

          // Error type indicators
          possibleHTTP2Error: (err as Error).message?.includes('HTTP2') || (err as Error).message?.includes('ERR_'),
        });
        // Continue with basic auth data even if extended profile fails
        const realName3 = isRealName(user.fullName);
        setFormData(prev => ({
          ...prev,
          firstName: prev.firstName || (realName3 ? realName3.split(' ')[0] : ''),
          lastName: prev.lastName || (realName3 ? realName3.split(' ').slice(1).join(' ') : ''),
          email: prev.email || user.email || '',
          phone: prev.phone || user.phone || ''
        }));
      }
    };

    fetchUserData();
  }, [user?.id, user?.email, user?.fullName, user?.phone]);


  // Nexi initialization not needed here

  // Camera stream binding
  useEffect(() => {
    if (isCameraOpen && cameraStream && videoRef.current) {
      videoRef.current.srcObject = cameraStream;
    }
  }, [isCameraOpen, cameraStream]);

  // Return time auto-calculation: default to pickupTime - 1h30 (22h30 = 1 day)
  // Snaps to nearest valid return slot if calculated time is outside valid slots
  useEffect(() => {
    // 22/09/2026: tutto dentro l'aggiornamento, sullo stato vero. Prima i
    // conti si facevano su formData del disegno precedente e l'effetto
    // sovrascriveva la riconsegna scelta nel calendario disponibilita'.
    // Si propone "ritiro - 1h30" solo se l'ora attuale non e' piu' valida:
    // l'ora che il cliente ha scelto (ed e' prenotabile) resta la sua.
    setFormData(prev => {
      if (!prev.pickupTime || !prev.pickupDate || !prev.returnDate) return prev;
      const validTimes = computeValidReturnTimes(prev.returnDate, prev.pickupDate, prev.pickupTime);
      if (validTimes.length === 0) {
        return prev.returnTime ? { ...prev, returnTime: '' } : prev;
      }
      if (validTimes.includes(prev.returnTime)) return prev;

      // Noleggio in giornata (2026-09-12): l'ora ideale "ritiro - 1h30"
      // cadrebbe PRIMA del ritiro: si prende l'ultima fascia utile della
      // giornata.
      if (prev.returnDate === prev.pickupDate) {
        return { ...prev, returnTime: validTimes[validTimes.length - 1] };
      }

      // Ora ideale: ritiro - 1h30; se non e' prenotabile, la fascia valida
      // piu' vicina che non la supera, altrimenti la prima disponibile.
      const [hours, minutes] = prev.pickupTime.split(':').map(Number);
      const idealMinutes = hours * 60 + minutes - 90;
      const idealReturn = `${String(Math.floor(((idealMinutes % 1440) + 1440) % 1440 / 60)).padStart(2, '0')}:${String((((idealMinutes % 60) + 60) % 60)).padStart(2, '0')}`;
      if (validTimes.includes(idealReturn)) return { ...prev, returnTime: idealReturn };
      const closest = validTimes.reduce((best, time) => {
        const [h, m] = time.split(':').map(Number);
        const tMin = h * 60 + m;
        const [bh, bm] = best.split(':').map(Number);
        const bMin = bh * 60 + bm;
        if (tMin <= idealMinutes && (bMin > idealMinutes || tMin > bMin)) return time;
        if (bMin > idealMinutes && tMin < bMin) return time;
        return best;
      }, validTimes[0]);
      return { ...prev, returnTime: closest };
    });
  }, [formData.pickupTime, formData.pickupDate, formData.returnDate, availabilityWindows]);

  // Classify driver tier when age/license changes
  useEffect(() => {
    if (formData.birthDate && formData.licenseIssueDate) {
      const age = calculateAgeFromDDMMYYYY(formData.birthDate);
      const years = calculateYearsSince(formData.licenseIssueDate);
      if (age > 0 && years >= 0) {
        const classification = classifyDriverTier(age, years);
        // 20/09/2026: i documenti ora si caricano all'ULTIMO passo, a scelte
        // gia' fatte. Azzerare assicurazione e cauzione a ogni rilettura
        // svuotava il carrello sotto gli occhi del cliente: si azzerano solo
        // se la fascia cambia davvero, perche' in quel caso i prezzi e le
        // opzioni disponibili sono altri.
        const fasciaCambiata = driverTierInfo?.tier !== classification.tier;
        setDriverTierInfo(classification);
        if (fasciaCambiata) {
          // 26/11/2026: se il cliente e' gia' al pagamento, torna subito alle
          // opzioni a riscegliere la cauzione (prima restava vuota in silenzio).
          if (step >= 2) {
            setStep(1);
            setErrors(prev => ({ ...prev, depositOption: t({ it: "Le opzioni sono cambiate in base alla tua patente: scegli di nuovo la cauzione.", en: "The options changed based on your driving licence: choose the deposit again." }) }));
          }
          setFormData(prev => ({
            ...prev,
            insuranceOption: '',
            depositOption: '',
            // DR7 Flex available for both Fascia A and Fascia B (admin
            // confirmed the option must be visible for TIER_1 too).
          }));
        }
      }
    }
  }, [formData.birthDate, formData.licenseIssueDate]);

  // Check vehicle availability when dates change
  useEffect(() => {
    const checkAvailability = async () => {
      // 2026-05-17 BUG FIX: prima saltavamo la check quando isFromSearch=true
      // assumendo che la homepage avesse gia' verificato. MA: la homepage
      // poteva avere dati stale (admin crea booking fra la search e il
      // click "Prenota Ora") e SOPRATTUTTO la homepage non sempre catch
      // bookings admin (vehicle_id null / plate diverso). Risultato:
      // wizard mostrava Step 1 vuoto, cliente cliccava Continua, finiva
      // a Step 4 e poteva prenotare auto gia' occupata. Ora ricontrolliamo
      // SEMPRE qui — failed-CLOSED garantito.
      // FIX 6: Anti-race — each invocation gets a unique ID; only the latest updates state
      const requestId = ++availabilityRequestIdRef.current;
      const isStale = () => requestId !== availabilityRequestIdRef.current;
      if (!item || !formData.pickupDate || !formData.returnDate || !formData.pickupTime || !formData.returnTime) {
        setAvailabilityError(null);
        setPartialUnavailabilityWarning(null);
        setShortSlotWarning(null);
        return;
      }

      setIsCheckingAvailability(true);
      setAvailabilityError(null);
      setPartialUnavailabilityWarning(null);
      setShortSlotWarning(null);

      try {
        const pickupDateTime = createItalyDateTime(formData.pickupDate, formData.pickupTime).toISOString();
        const dropoffDateTime = createItalyDateTime(formData.returnDate, formData.returnTime).toISOString();

        // Check if this is a grouped vehicle (multiple vehicles displayed as one)
        const isGroupedVehicle = item.displayNames && item.displayNames.length > 1;
        let conflicts: any[] = [];
        let availableVehicle: string | undefined;

        if (isGroupedVehicle) {
          // Construct array of vehicle objects {name, id} from the item's stored IDs and displayNames
          // We assume item.vehicleIds and item.displayNames are aligned by index
          const vehicleObjects = (item.vehicleIds || []).map((id: string, index: number) => ({
            id,
            name: item.displayNames?.[index] || item.name, // fallback to main name if specific name missing
            plate: (item as any).plates?.[index] || undefined // targa for precise matching
          }));

          // Check availability for all vehicles in the group
          const groupResult = await checkGroupedVehicleAvailability(
            vehicleObjects,
            pickupDateTime,
            dropoffDateTime
          );

          if (groupResult.isAvailable) {
            // Store the available vehicle name AND ID for booking creation
            availableVehicle = groupResult.availableVehicleName;
            setAvailableVehicleName(availableVehicle || null);
            // We also need to store the available vehicle ID to use in the booking!
            // We'll store it in a state or ref.
            // Since availableVehicleName is used in the hook, let's update how we store "availableVehicle"
            // For now, we'll just ensure we can access it later during handleBooking
            // We can store it in a hidden form field or state
            if (groupResult.availableVehicleId) {
              setFormData(prev => ({ ...prev, selectedVehicleId: groupResult.availableVehicleId }));
            }
            conflicts = [];
          } else {
            conflicts = groupResult.conflicts || [];
          }
        } else {
          // Regular single vehicle check
          // Extract ID from item.id (format "car-UUID")
          const specificId = item.id.replace('car-', '');
          conflicts = await checkVehicleAvailability(item.name, pickupDateTime, dropoffDateTime, specificId);
          setAvailableVehicleName(null);
          setFormData(prev => ({ ...prev, selectedVehicleId: specificId }));
        }


        // FIX 6: Ignore stale responses
        if (isStale()) return;

        if (conflicts.length > 0) {
          const conflictEnd = new Date(conflicts[0].dropoff_date);
          const availableFromStr = conflicts[0]._availableFrom;

          if (availableFromStr) {
            // Same-day return — auto-adjust pickup time and show info
            const availFrom = new Date(availableFromStr);
            const availTimeFormatted = availFrom.toLocaleTimeString('it-IT', {
              hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome'
            });
            // Round up to next 30-min slot
            const [ah, am] = availTimeFormatted.split(':').map(Number);
            const rMin = am <= 0 ? '00' : am <= 30 ? '30' : '00';
            const rHour = am > 30 ? ah + 1 : ah;
            const adjustedTime = `${String(rHour).padStart(2, '0')}:${rMin}`;

            // Auto-set pickup time
            setFormData(prev => ({ ...prev, pickupTime: adjustedTime }));
            setAvailabilityError(null);
            setPartialUnavailabilityWarning(
              `${t({ it: 'Questo veicolo sarà disponibile dalle', en: 'This vehicle will be available from' })} ${adjustedTime}. ${t({ it: "L'orario di ritiro è stato aggiornato automaticamente.", en: 'The pick-up time has been updated automatically.' })}`
            );
          } else {
            const conflictEndFormatted = conflictEnd.toLocaleDateString('it-IT', {
              day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Rome'
            });
            const conflictTimeFormatted = conflictEnd.toLocaleTimeString('it-IT', {
              hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome'
            });
            setAvailabilityError(
              `${t({ it: 'Veicolo non disponibile per le date selezionate. Già prenotato fino al', en: 'Vehicle not available for the selected dates. Already booked until' })} ${conflictEndFormatted} ${t({ it: 'alle', en: 'at' })} ${conflictTimeFormatted}.`
            );
            setIsCheckingAvailability(false);
            return;
          }
        }

        // Check for partial-day unavailability (e.g., at mechanic)
        const vehicleNameToCheck = availableVehicle || item.name;
        const partialInfo = await checkVehiclePartialUnavailability(
          vehicleNameToCheck,
          formData.pickupDate,
          formData.pickupTime
        );

        if (partialInfo.isPartiallyUnavailable && partialInfo.availableAfter) {
          setPartialUnavailabilityWarning(
            `${t({ it: 'Attenzione: questo veicolo sara disponibile dopo le', en: 'Note: this vehicle will be available after' })} ${partialInfo.availableAfter}.`
          );
        }

        // Check for next booking — "must return by" message
        const nextStart = (conflicts as any)?._nextBookingStart;
        if (nextStart && !partialUnavailabilityWarning) {
          const mustReturnBy = new Date(nextStart);
          const mustReturnDate = mustReturnBy.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', timeZone: 'Europe/Rome' });
          const mustReturnTime = mustReturnBy.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' });
          // Only show if the next booking is within 3 days of requested return
          const daysDiff = (mustReturnBy.getTime() - new Date(dropoffDateTime).getTime()) / (1000 * 60 * 60 * 24);
          if (daysDiff < 3) {
            setPartialUnavailabilityWarning(
              `${t({ it: 'Questo veicolo ha una prenotazione successiva. Riconsegna entro il', en: 'This vehicle has a following booking. Return by' })} ${mustReturnDate} ${t({ it: 'alle', en: 'at' })} ${mustReturnTime} ${t({ it: 'o prima.', en: 'or earlier.' })}`
            );
          }
        }

      } catch (error) {
        console.error('Error checking availability:', error);
        // Don't block the user if there's an error checking availability
      } finally {
        setIsCheckingAvailability(false);
      }
    };

    // Debounce the availability check
    const timeoutId = setTimeout(checkAvailability, 500);
    return () => clearTimeout(timeoutId);
  }, [item, formData.pickupDate, formData.returnDate, formData.pickupTime, formData.returnTime]);

  // ─── PREVENDITE: quali pacchetti valgono per QUESTA auto ────────────────
  // Gli id del veicolo: quello scelto, quelli del gruppo (le auto uguali sul
  // sito stanno insieme) e l'id della scheda. La prevendita salva vehicles.id,
  // quindi si confronta con tutti.
  const vehicleIdsPrevendita = useMemo(() => {
    const ids = [
      formData.selectedVehicleId,
      ...((item?.vehicleIds as string[] | undefined) || []),
      item?.id ? String(item.id).replace('car-', '') : '',
    ].filter(Boolean) as string[];
    return [...new Set(ids)];
  }, [formData.selectedVehicleId, item]);

  useEffect(() => {
    let annullato = false;
    if (!user?.id) { setPrevenditeDisponibili([]); return; }
    getMiePrevendite(user.id, user.email).then(tutte => {
      if (annullato) return;
      setPrevenditeDisponibili(prevenditeSpendibili(tutte, vehicleIdsPrevendita, item?.name));
    });
    return () => { annullato = true; };
  }, [user?.id, user?.email, vehicleIdsPrevendita, item?.name]);

  // Arrivo da "Usufruisci adesso" (Le mie prevendite): la prevendita e' gia'
  // scelta, niente domanda "Come vuoi prenotare?".
  useEffect(() => {
    const pid = (item as any)?._prevenditaId;
    if (!pid || modalitaDecisa) return;
    const pc = prevenditeDisponibili.find(p => p.id === pid);
    if (!pc) return;
    setPrevenditaScelta(pc);
    setModalitaDecisa(true);
  }, [item, prevenditeDisponibili, modalitaDecisa]);

  // Vincoli: li decide il database. Ogni volta che cambiano le date (o la
  // prevendita scelta) si richiede il verdetto e lo si mostra subito, prima
  // che il cliente arrivi al pagamento.
  useEffect(() => {
    let annullato = false;
    if (!prevenditaScelta || !formData.pickupDate || !formData.returnDate) {
      setPrevenditaErrore(null);
      return;
    }
    setPrevenditaInVerifica(true);
    verificaPrevendita(
      prevenditaScelta.id,
      formData.pickupDate,
      formData.returnDate,
      vehicleIdsPrevendita[0] || null,
      item?.name || null,
    ).then(esito => {
      if (annullato) return;
      setPrevenditaErrore(esito.ok ? null : (esito.errore || t({ it: 'Prevendita non utilizzabile per queste date', en: 'Pre-sale not usable for these dates' })));
      setPrevenditaInVerifica(false);
    });
    return () => { annullato = true; };
  }, [prevenditaScelta, formData.pickupDate, formData.returnDate, vehicleIdsPrevendita]);

  // ─── PROMOZIONE: caricamento ─────────────────────────────────────────────
  // Arriva da setInitialSearchDates({ promoId }). Una promozione esclude la
  // prevendita (sono due modi diversi di pagare il noleggio): niente bivio.
  useEffect(() => {
    const promoId = initialSearchDates?.promoId;
    if (!promoId) { setPromoScelta(null); return; }
    let annullato = false;
    getPromozione(promoId).then(p => {
      if (annullato) return;
      if (!p || !p.attiva) {
        setPromoScelta(null);
        setPromoErrore(t({ it: 'Questa promozione non e piu disponibile.', en: 'This promotion is no longer available.' }));
        return;
      }
      setPromoScelta(p);
      setPrevenditaScelta(null);
      setModalitaDecisa(true);
      setAppliedDiscount(null);
      setDiscountCode('');
    });
    return () => { annullato = true; };
  }, [initialSearchDates?.promoId]);

  // === Calculs tarifaires / durée / km inclus ===
  const {
    duration, rentalCost, prevenditaCopertura, promoGiorni, insuranceCost, extrasCost, kmPackageCost, pickupFee, dropoffFee, subtotal, taxes, total, includedKm,
    driverAge, licenseYears, youngDriverFee, recentLicenseFee, secondDriverFee, recommendedKm,
    membershipDiscount, membershipTier, originalTotal, finalTotal,
    carWashFee, noDepositSurcharge,
    effectivePricePerDay,
    lavaggioFee, experienceCost, flexCost, supercarDepositSurcharge, deliveryFee,
    extraDayApplied,
    listSubtotal, hasDynamicDiscount, dynamicDiscountPct,
    uncappedSubtotal, clampHit, clampLimitDaily, clampLimitTotal, combinedCoeff
  } = useMemo(() => {
    const zero = {
      duration: { days: 0, hours: 0 }, rentalCost: 0, prevenditaCopertura: 0, promoGiorni: 0, insuranceCost: 0, extrasCost: 0, kmPackageCost: 0, pickupFee: 0, dropoffFee: 0, subtotal: 0, taxes: 0, total: 0, includedKm: 0, driverAge: 0, licenseYears: 0, youngDriverFee: 0, recentLicenseFee: 0, secondDriverFee: 0, recommendedKm: null, membershipDiscount: 0, membershipTier: null, originalTotal: 0, finalTotal: 0,
      carWashFee: 0, noDepositSurcharge: 0,
      effectivePricePerDay: 0,
      lavaggioFee: 0, experienceCost: 0, flexCost: 0, supercarDepositSurcharge: 0, deliveryFee: 0,
      extraDayApplied: false,
      listSubtotal: 0, hasDynamicDiscount: false, dynamicDiscountPct: 0,
      uncappedSubtotal: 0, clampHit: null as 'min' | 'max' | null, clampLimitDaily: null as number | null, clampLimitTotal: null as number | null
    };
    if (!item) return zero;

    const pricePerDay = item.pricePerDay?.[currency] || 0;

    let billingDays = 0;
    let days = 0;
    let hours = 0;
    let extraDay = false;
    if (formData.pickupDate && formData.returnDate) {
      const pickup = safeDate(`${formData.pickupDate}T${formData.pickupTime || '10:30'}`);
      const ret = safeDate(`${formData.returnDate}T${formData.returnTime || '09:00'}`);
      if (!isNaN(pickup.getTime()) && !isNaN(ret.getTime()) && pickup < ret) {
        // Updated Logic: User requested "Dal 6 al 8 sono 2 giorni... even if it is 22:30"
        // This implies strict calendar day difference: (Return Date - Pickup Date) in days.
        // We calculate this by normalizing both to midnight or simply taking the difference in days.

        const diffTime = Math.abs(ret.getTime() - pickup.getTime());
        const standardHours = diffTime / (1000 * 60 * 60);

        // Calendar Day Logic (Midnight to Midnight)
        const pDate = new Date(pickup); pDate.setHours(0, 0, 0, 0);
        const rDate = new Date(ret); rDate.setHours(0, 0, 0, 0);
        const diffDaysCalendar = Math.round((rDate.getTime() - pDate.getTime()) / (1000 * 60 * 60 * 24));

        // Unified Duration & Billing Logic
        // Ensures that if price is for 4 days, display says "4 days"
        billingDays = Math.max(1, diffDaysCalendar);

        // BUSINESS RULE — late-return grace before pickup time:
        // l'auto deve rientrare almeno X minuti prima dell'orario di ritiro
        // sul giorno di riconsegna; altrimenti +1 giorno di addebito.
        // X e' configurabile in admin > Centralina Pro > Automazioni > Grace
        // ritardo riconsegna (default 90 = 1h30).
        const pickupMinutes = pickup.getHours() * 60 + pickup.getMinutes();
        const returnMinutes = ret.getHours() * 60 + ret.getMinutes();
        const graceThreshold = pickupMinutes - getLateReturnGraceMinutes();
        if (diffDaysCalendar > 0 && returnMinutes > graceThreshold) {
          billingDays += 1;
          extraDay = true;
        }

        days = billingDays;
        hours = Math.floor(standardHours % 24);

        if (billingDays < 1) billingDays = 1;
      }
    }


    const billingDaysCalc = billingDays < 1 ? 1 : billingDays;

    // --- RENTAL COST ---
    let calculatedRentalCost = billingDays * pricePerDay;

    // 2026-05-17: il sito applica il base price dinamico ogniqualvolta il
    // revenue engine e' enabled (no piu' requirement su mode='auto_apply').
    // Mode 'suggestion' era pensato per dare al PREVENTIVI ADMIN una vista
    // suggerita senza auto-applicare, ma sul sito coefficienti vanno sempre
    // applicati altrimenti i prezzi mostrati al cliente sono fuori sync con
    // la Centralina Pro.
    if (dynamicPricing?.enabled && dynamicPricing.selectedBaseRateEur) {
      // Dynamic pricing: use base rate here, coefficient applied to FULL TOTAL later
      calculatedRentalCost = dynamicPricing.selectedBaseRateEur * billingDaysCalc;
    } else {
      // Centralina Pro per-vehicle override wins over category multi-day table
      const rawVehicleId = (item as any).vehicleIds?.[0] || (item.id ? String(item.id).replace('car-', '') : '');
      const perVehiclePrices = (proSnapshot as any)?.prezzoDinamico?.dynamic?.base_prices || {};
      const rawOverride = perVehiclePrices[rawVehicleId];
      const overridePrice = typeof rawOverride === 'number' ? rawOverride
        : typeof rawOverride === 'string' ? parseFloat(rawOverride) : NaN;
      if (!isNaN(overridePrice) && overridePrice > 0) {
        calculatedRentalCost = billingDaysCalc * overridePrice;
      } else {
        const vType = getVehicleType(item, categoryContext);
        calculatedRentalCost = calculateMultiDayPrice(vType, billingDaysCalc, pricePerDay, undefined, ACTIVE_RENTAL_DAY_RATES);
      }
    }


    // --- INSURANCE COST (tier-conditional) ---
    const vType = getVehicleType(item, categoryContext);
    const activeTierForCalc: 'TIER_1' | 'TIER_2' = (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2';
    const tierPricingForCalc = ACTIVE_TIER_PRICING[activeTierForCalc];

    // Find selected insurance option from Centralina (category-specific)
    const allInsuranceOpts = getInsuranceForVehicle(vType, activeTierForCalc);
    const selectedInsOpt = allInsuranceOpts.find(o => o.id === formData.insuranceOption);
    const insuranceDailyPrice = selectedInsOpt?.dailyPrice || 0;
    let calculatedInsuranceCost = roundToTwoDecimals(insuranceDailyPrice * billingDaysCalc);

    // Extras list (formData.extras) only carries DR7 Club subscription ids today,
    // which are billed separately. No per-day extras to sum here.
    const calculatedExtrasCost = 0;

    const calculatedDriverAge = calculateAgeFromDDMMYYYY(formData.birthDate);
    const calculatedLicenseYears = calculateYearsSince(formData.licenseIssueDate);

    // --- SECOND DRIVER FEE (tier-conditional) ---
    // 2026-05-23: modalita' admin-editabile da Centralina Pro > Servizi.
    // 'flat' (default) = una tantum, 'per_day' = × giorni di noleggio.
    // Fix 2026-05-25: il nome reale dello snapshot Centralina Pro in
    // questo componente e' `proSnapshot` (vedi useCentralinaProOverlay
    // a riga ~563), non `rentalConfig`. La typo causava ReferenceError
    // dentro la useMemo del riepilogo prezzo, bloccando l'apertura del
    // wizard di prenotazione su tutto il sito.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sdMode = ((proSnapshot as any)?.servizi?.second_driver_billing as 'flat' | 'per_day' | undefined) || 'flat';
    const calculatedSecondDriverFee = formData.addSecondDriver
      ? (sdMode === 'flat'
          ? roundToTwoDecimals(tierPricingForCalc.secondDriverPerDay)
          : roundToTwoDecimals(tierPricingForCalc.secondDriverPerDay * billingDaysCalc))
      : 0;

    // Young driver / recent license fees removed (handled by tier pricing)
    const calculatedYoungDriverFee = 0;
    const calculatedRecentLicenseFee = 0;

    // --- LAVAGGIO (pulizia finale) — price from Centralina Pro (servizi.lavaggio.fee)
    let calculatedLavaggioFee = tierPricingForCalc.lavaggio;

    // --- KM PACKAGE ---
    let calculatedKmPackageCost = 0;
    let calculatedIncludedKm: number;
    // Km dei pacchetti comprati a parte: restano in piedi anche con una
    // prevendita, che sostituisce solo i km inclusi di listino.
    let kmAcquistatiExtra = 0;
    if (formData.kmPackageType === 'unlimited') {
      calculatedIncludedKm = 9999;
      // PRIORITY: prezzo km illimitati per categoria raw (Hypercar Elite,
      // Suv Luxury, ecc.) da Centralina Pro. Cade su bucket legacy
      // (SUPERCAR/FURGONE/URBAN) solo se mancante.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rawCat = String(((item as any).category ?? '')).toLowerCase().trim()
      const byCatPrice = (() => {
        const byCat = configOverlay?.unlimitedKmByCategory
        if (!rawCat || !byCat) return 0
        const aliases = (rawCat === 'supercars' || rawCat === 'supercar') ? ['supercars', 'exotic', 'supercar']
                      : rawCat === 'exotic' ? ['exotic', 'supercars', 'supercar']
                      : (rawCat === 'supercar' ? ['supercar', 'supercars', 'exotic'] : [rawCat])
        const tier = activeTierForCalc
        for (const k of aliases) {
          const v = byCat[k]?.[tier]
          if (typeof v === 'number' && v > 0) return v
        }
        return 0
      })()
      if (byCatPrice > 0) {
        calculatedKmPackageCost = roundToTwoDecimals(byCatPrice * billingDaysCalc);
      } else if (vType === 'SUPERCAR') {
        calculatedKmPackageCost = roundToTwoDecimals(tierPricingForCalc.unlimitedKmPerDay * billingDaysCalc);
      } else if (isUrbanVehicle(item.name)) {
        const urbanPrice = configOverlay?.kmPackagePrices?.unlimitedUrbanPerDay ?? 0;
        if (urbanPrice > 0) {
          calculatedKmPackageCost = roundToTwoDecimals(urbanPrice * billingDaysCalc);
        }
      } else if (vType === 'FURGONE' || vType === 'V_CLASS') {
        const aziendaliPrice = configOverlay?.kmPackagePrices?.unlimitedFurgonePerDay ?? 0;
        calculatedKmPackageCost = roundToTwoDecimals(aziendaliPrice * billingDaysCalc);
      } else {
        const aziendaliPrice = configOverlay?.kmPackagePrices?.unlimitedFurgonePerDay ?? 0;
        calculatedKmPackageCost = roundToTwoDecimals(aziendaliPrice * billingDaysCalc);
      }
    } else if (formData.kmPackages && Object.values(formData.kmPackages).some(q => (q || 0) > 0)) {
      // 2026-05-17: Pacchetti KM cumulativi via helper centralizzato
      // resolvePacchetti — risolve la categoria del veicolo con alias
      // supercars/exotic/supercar e fallback universale (cosi' Porsche
      // 911 & co. con categoria custom prendono comunque i pacchetti
      // configurati per la categoria principale).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rawCat = String(((item as any).category ?? '')).toLowerCase().trim()
      const pkgs = resolvePacchetti(rawCat, configOverlay?.pacchettiByCategory)
      let pkgKmTotal = 0
      let pkgCostTotal = 0
      for (const pkg of pkgs) {
        const qty = formData.kmPackages?.[pkg.id] || 0
        if (qty <= 0) continue
        const cap = pkg.is_quantity_buyable ? Math.max(1, Number(pkg.max_quantity) || 2) : 1
        const q = Math.max(0, Math.min(cap, qty))
        pkgKmTotal += pkg.km * q
        pkgCostTotal += pkg.price * q
      }
      kmAcquistatiExtra = pkgKmTotal
      const kmTable = getKmIncludedForVehicle((item as any).category, vType);
      // 2026-05-22: se kmTable === null la categoria ha km_included.unlimited=true
      // → la base e' illimitata (9999), i pacchetti vengono solo aggiunti come pricing.
      calculatedIncludedKm = kmTable === null ? 9999 : calculateIncludedKm(billingDaysCalc, kmTable) + pkgKmTotal;
      calculatedKmPackageCost = roundToTwoDecimals(pkgCostTotal);
    } else {
      // Default "km inclusi": legge da Centralina Pro per categoria raw
      // (Hypercar / Suv Luxury / nuove categorie incluse). Cade su
      // bucket legacy (Aziendali / Supercars) e poi _global.
      const kmTable = getKmIncludedForVehicle((item as any).category, vType);
      // 2026-05-22: kmTable === null = categoria con km_included.unlimited=true
      // (urban). includedKm deve restare 9999 anche con kmPackageType='none'
      // altrimenti l'etichetta "Illimitati" sparisce al primo click.
      calculatedIncludedKm = kmTable === null ? 9999 : calculateIncludedKm(billingDaysCalc, kmTable);
    }

    const calculatedRecommendedKm = recommendKmPackage(formData.expectedKm, item.name, billingDays);
    // --- DELIVERY FEE (consegna a domicilio) — separate pickup + return ---
    const isDeliveryPickup = formData.pickupLocation === 'home_delivery';
    const isDeliveryReturn = formData.returnLocation === 'home_delivery';
    // Each direction = one-way fee (km × €/km). No ×2 — DR7 already travels for the rental.
    const pickupDeliveryFee = isDeliveryPickup && formData.deliveryPickupKm > 0
      ? roundToTwoDecimals(formData.deliveryPickupKm * ACTIVE_DELIVERY_PRICE_PER_KM) : 0;
    const returnDeliveryFee = isDeliveryReturn && formData.deliveryReturnKm > 0
      ? roundToTwoDecimals(formData.deliveryReturnKm * ACTIVE_DELIVERY_PRICE_PER_KM) : 0;
    const calculatedDeliveryFee = pickupDeliveryFee + returnDeliveryFee;

    const calculatedPickupFee = 0;
    const calculatedDropoffFee = 0;

    // --- EXPERIENCE SERVICES ---
    let calculatedExperienceCost = 0;
    for (const [svcId, qty] of Object.entries(formData.selectedExperiences)) {
      if (qty <= 0) continue;
      const svc = ACTIVE_EXPERIENCE_SERVICES.find(s => s.id === svcId);
      if (!svc) continue;
      if (svc.unit === 'per_day') {
        calculatedExperienceCost += roundToTwoDecimals(svc.price * billingDaysCalc * qty);
      } else {
        calculatedExperienceCost += roundToTwoDecimals(svc.price * qty);
      }
    }

    // --- DR7 FLEX ---
    // DR7 Flex addon rimosso — il costo viene ora applicato come servizio
    // dentro experienceCost. Manteniamo flexCost = 0 per compat con i tipi
    // di state esistenti, da rimuovere completamente in un prossimo passo.
    const calculatedFlexCost = 0;

    // Car wash included in price - no additional fee
    let carWashFee = 0;

    // --- PREVENDITA: cio' che il cliente ha gia' pagato vale zero ---------
    // Il noleggio e' gia' pagato col pacchetto; i km inclusi diventano quelli
    // della prevendita (piu' gli eventuali pacchetti km comprati adesso);
    // l'assicurazione cade a zero solo se il pacchetto la comprende; il
    // lavaggio (pulizia finale) e' sempre incluso (19/10/2026). Tutto il
    // resto — extra, secondo conducente, consegna, upgrade — si paga normalmente.
    const prevenditaAttiva = prevenditaScelta;
    let prevenditaCopertura = 0;
    if (prevenditaAttiva) {
      prevenditaCopertura += calculatedRentalCost;
      calculatedRentalCost = 0;
      prevenditaCopertura += calculatedLavaggioFee;
      calculatedLavaggioFee = 0;
      if (prevenditaAttiva.assicurazione_inclusa) {
        // Compresa e' UNA assicurazione precisa, quella scritta nel pacchetto.
        // Se il cliente sceglie quella, non paga niente; se ne sceglie una piu'
        // cara, paga la differenza; se la Centralina non ha piu' quel nome, non
        // c'e' niente da coprire e si vede subito.
        const inclusa = allInsuranceOpts.find(o => stessaAssicurazione(o.name, prevenditaAttiva.assicurazione_inclusa));
        const copertura = Math.min(
          calculatedInsuranceCost,
          roundToTwoDecimals((inclusa?.dailyPrice || 0) * billingDaysCalc),
        );
        prevenditaCopertura += copertura;
        calculatedInsuranceCost = roundToTwoDecimals(calculatedInsuranceCost - copertura);
      }
      const kmPacchetto = Number(prevenditaAttiva.km_inclusi) || 0;
      if (kmPacchetto >= 9999) {
        // Pacchetto con km illimitati (9999, stessa convenzione del resto del
        // wizard): gia' pagati, un pacchetto km scelto adesso non si paga.
        calculatedIncludedKm = 9999;
        prevenditaCopertura += calculatedKmPackageCost;
        calculatedKmPackageCost = 0;
      } else if (kmPacchetto > 0 && calculatedIncludedKm !== 9999) {
        calculatedIncludedKm = kmPacchetto + kmAcquistatiExtra;
      }
    }

    // --- PROMOZIONE: prezzo al giorno della promo sui giorni di noleggio ----
    // Solo la riga noleggio cambia; e' fuori dai coefficienti dinamici, dal
    // minimo/massimo della Centralina e dagli sconti membership (il prezzo e'
    // gia' quello promozionale). Stessa formula del database, al centesimo.
    const promoAttiva = promoScelta && !prevenditaAttiva ? promoScelta : null;
    let promoNoleggio = 0;
    if (promoAttiva) {
      promoNoleggio = noleggioPromoCents(promoAttiva.prezzo_giorno, billingDaysCalc) / 100;
      calculatedRentalCost = promoNoleggio;
    }

    let calculatedSubtotal = calculatedRentalCost + calculatedInsuranceCost + calculatedExtrasCost +
      calculatedKmPackageCost + calculatedSecondDriverFee + calculatedLavaggioFee +
      calculatedExperienceCost + calculatedFlexCost +
      calculatedPickupFee + calculatedDropoffFee + calculatedDeliveryFee + carWashFee;

    // --- DEPOSIT SURCHARGES ---
    const vTypeForDeposit = getVehicleType(item, categoryContext);
    const isUrbanForDeposit = vTypeForDeposit === 'UTILITARIA' || vTypeForDeposit === 'FURGONE' || vTypeForDeposit === 'V_CLASS';

    const urbanNoDepositSurcharge = 0; // Micro Cauzione removed

    // Deposit surcharges from Centralina (no_deposit = €49/day, vehicle_deposit = €20/day, etc.)
    let supercarDepositSurcharge = 0;
    if (formData.depositOption) {
      const depositCfgKey = `${activeTierForCalc}_${residencySuffix}` as 'TIER_1_RESIDENT' | 'TIER_2_RESIDENT' | 'TIER_1_NON_RESIDENT' | 'TIER_2_NON_RESIDENT';
      const depOpts = pickDepositOptions(configOverlay, getVehicleType(item, categoryContext), depositCfgKey, (item as any).category);
      const selectedDep = depOpts.find((d: { id: string }) => d.id === formData.depositOption);
      if (selectedDep?.surchargePerDay) {
        supercarDepositSurcharge = roundToTwoDecimals(selectedDep.surchargePerDay * billingDaysCalc);
      }
    }

    const calculatedNoDepositSurcharge = urbanNoDepositSurcharge + supercarDepositSurcharge;
    calculatedSubtotal = calculatedSubtotal + calculatedNoDepositSurcharge;

    // --- DYNAMIC PRICING: apply combined coefficient to FULL TOTAL ---
    // Experience services AND location fees (consegna a domicilio + pickup
    // surcharge) are EXCLUDED from the coefficient and the per-vehicle min/max
    // clamp. Location fees cover km/transport costs that don't scale with
    // demand — they pass through at list price, same rule as Experience.
    // 2026-05-18: anche No Cauzione / deposit surcharge passa a listino —
    // e' un supplemento fisso per la scelta della cauzione, non deve scalare
    // col coefficiente dinamico ne' essere mangiato dal clamp max (prima
    // aggiungeva solo pochi euro invece dei €49 × giorni attesi).
    const listSubtotal = calculatedSubtotal; // total before coefficients
    const locationFees = calculatedDeliveryFee + calculatedPickupFee + calculatedDropoffFee;
    // 2026-05-25: TUTTI i toggle di Centralina Pro > Automazioni >
    // Inclusione coefficiente ora rispettati. Prima 4 toggle su 7
    // erano hardcoded a false e ignorati — l'admin si lamentava che
    // "il toggle non fa niente". Adesso ogni toggle si comporta
    // davvero: ON = voce dentro al subtotale clamp-eligible (×
    // coefficiente), OFF = voce sommata a listino dopo.
    // Note:
    //  - dr7_flex: calculatedFlexCost = 0 sul sito (DR7 Flex e\' in
    //    experience_services), quindi il toggle e\' un no-op tecnico
    //    ma rispettato per coerenza
    //  - cauzione_veicoli: nessuna fee separata sul sito (la
    //    cauzione e\' un deposito, non un addebito), niente da
    //    includere/escludere — toggle no-op ma rispettato
    //  - unlimited_km: usato quando kmPackageType === 'unlimited'
    //    (cliente sceglie KM Illimitati). I pacchetti acquistati a
    //    pacchetto seguono coefficient_km_packages.
    const ci = configOverlay?.coefficientInclusion;
    const includeInsurance     = ci?.insurance        ?? true;
    const includeLavaggio      = ci?.lavaggio         ?? true;
    const includeNoCauzione    = ci?.no_cauzione      ?? true;
    const includeSecondDriver  = ci?.second_driver    ?? true;
    const includeDr7Flex       = ci?.dr7_flex         ?? true;
    // 2026-05-27: km_packages e unlimited_km ora hanno toggle separati.
    // calculatedKmPackageCost contiene il costo per ENTRAMBI i casi
    // (unlimited oppure pacchetti) ma a runtime solo uno e' attivo,
    // quindi scegliamo il flag in base a kmPackageType.
    const includeKmPackages    = ci?.km_packages      ?? false;
    const includeUnlimitedKm   = ci?.unlimited_km     ?? false;
    const includeKmAmount      = formData.kmPackageType === 'unlimited' ? includeUnlimitedKm : includeKmPackages;
    // 2026-05-27: nuovi toggle (default false = sempre a listino come storico).
    const includeExperience    = ci?.experience       ?? false;
    const includeDelivery      = ci?.delivery         ?? false;
    const includePickup        = ci?.pickup           ?? false;
    // Costruisce il "subtotale clamp-eligible" sommando SOLO le voci
    // che il toggle dice di includere nel coefficiente. Le altre
    // vengono aggiunte dopo, intatte.
    // rental SEMPRE sotto coefficiente — tranne la promozione, che ha gia' il
    // suo prezzo e passa a listino (passThroughExtras).
    let subtotalForCoeff = promoAttiva ? 0 : calculatedRentalCost;
    if (includeInsurance)    subtotalForCoeff += calculatedInsuranceCost;
    if (includeLavaggio)     subtotalForCoeff += calculatedLavaggioFee;
    if (includeNoCauzione)   subtotalForCoeff += calculatedNoDepositSurcharge;
    if (includeSecondDriver) subtotalForCoeff += calculatedSecondDriverFee;
    if (includeDr7Flex)      subtotalForCoeff += calculatedFlexCost;
    if (includeKmAmount)     subtotalForCoeff += calculatedKmPackageCost;
    // 2026-05-27: experience/consegna/ritiro ora toggle-driven.
    if (includeExperience)   subtotalForCoeff += calculatedExperienceCost;
    if (includeDelivery)     subtotalForCoeff += calculatedDeliveryFee;
    if (includePickup)       subtotalForCoeff += (calculatedPickupFee + calculatedDropoffFee);
    subtotalForCoeff += calculatedExtrasCost; // extras generici inclusi
    const passThroughExtras = calculatedSubtotal - subtotalForCoeff;
    // Compatibilita\' con il resto del codice qui sotto (clamp + uncapped + hard floor)
    const subtotalNoExperience = subtotalForCoeff;
    // 2026-05-17: applica coefficienti dinamici quando l'engine e' enabled,
    // indipendentemente da mode. La mode 'suggestion' resta per la Preventivi
    // Admin (mostra il suggerimento senza forzarlo) ma sul sito coefficienti
    // si applicano sempre — altrimenti il cliente vede il listino raw e
    // direzione lamenta che "i coefficienti non funzionano".
    const hasDynamicCoeffs = dynamicPricing?.enabled && dynamicPricing.breakdown && dynamicPricing.breakdown.length > 0;
    const combinedCoeff = hasDynamicCoeffs
      ? (dynamicPricing!.breakdown!.reduce((acc, b) => acc * b.coeff, 1))
      : 1;
    const hasDynamicDiscount = hasDynamicCoeffs && Math.abs(combinedCoeff - 1) > 0.001;

    // Uncapped subtotal after coefficients (used for the "real price" display).
    // Pass-through extras (km/cauzione/dr7-flex disabilitati dal toggle,
    // Experience, location fees) restano a listino.
    const uncappedSubtotal = roundToTwoDecimals(subtotalNoExperience * combinedCoeff + passThroughExtras);
    let clampHit: 'min' | 'max' | null = null;
    let clampLimitDaily: number | null = null;

    // Applica il coefficient + clamp min/max al subtotale clamp-eligible.
    // BUG FIX 2026-05-15: usa ELSE IF cosi' UNA SOLA clamp fa fire per render.
    // Prima entrambe giravano in sequenza: max abbassava sotto min, poi min
    // rialzava → clampHit finiva 'min' (LABEL SBAGLIATA: messaggio "Min
    // Raggiunto" mentre in realta' era max ad aver tagliato il prezzo).
    // Adesso: solo una clamp/banner, label corretta.
    const minDaily = typeof dynamicPricing?.minPrice === 'number' ? dynamicPricing.minPrice : null;
    const maxDaily = typeof dynamicPricing?.maxPrice === 'number' ? dynamicPricing.maxPrice : null;
    const daysForClamp = Math.max(1, billingDaysCalc);
    const maxTotal = maxDaily != null ? maxDaily * daysForClamp : null;
    const minTotal = minDaily != null ? minDaily * daysForClamp : null;
    let afterCoeffNoExp = subtotalNoExperience * combinedCoeff;
    // Con una prevendita il clamp NON si applica: il minimo giornaliero
    // rimetterebbe in conto proprio il noleggio gia' pagato col pacchetto.
    if (prevenditaAttiva || promoAttiva) {
      // nessun clamp
    } else if (maxTotal != null && afterCoeffNoExp > maxTotal + 0.5) {
      afterCoeffNoExp = maxTotal;
      clampHit = 'max';
      clampLimitDaily = maxDaily;
    } else if (minTotal != null && afterCoeffNoExp < minTotal - 0.5) {
      afterCoeffNoExp = minTotal;
      clampHit = 'min';
      clampLimitDaily = minDaily;
    }
    // 2026-05-18: HARD FLOOR rimosso. Era pensato come rete di
    // sicurezza quando Centralina min_price era vuoto, ma scavalcava
    // anche quando l'admin aveva configurato un min_daily corretto
    // (caso A45S: min €389/g configurato → admin clampava a €389,
    // sito clampava al floor €433.42, disallineamento). Il min_total
    // del clamp Centralina (sopra) e\' l'unica protezione: se admin
    // non lo configura, il sito puo\' scendere — e\' una scelta business.
    calculatedSubtotal = roundToTwoDecimals(afterCoeffNoExp + passThroughExtras);

    const calculatedTaxes = 0;
    const calculatedTotal = calculatedSubtotal;

    // Lo sconto membership vale sul resto, non sul noleggio in promozione.
    const discountInfoBase = calculateDiscountedPrice(calculatedTotal - promoNoleggio, user, 'car_rental');
    const discountInfo = promoAttiva
      ? {
          ...discountInfoBase,
          originalPrice: discountInfoBase.originalPrice + promoNoleggio,
          finalPrice: discountInfoBase.finalPrice + promoNoleggio,
        }
      : discountInfoBase;
    const membershipTierName = getMembershipTierName(user);

    return {
      duration: { days, hours },
      rentalCost: calculatedRentalCost,
      prevenditaCopertura,
      promoGiorni: promoAttiva ? billingDaysCalc : 0,
      insuranceCost: calculatedInsuranceCost,
      extrasCost: calculatedExtrasCost,
      kmPackageCost: calculatedKmPackageCost,
      pickupFee: calculatedPickupFee,
      dropoffFee: calculatedDropoffFee,
      subtotal: calculatedSubtotal,
      taxes: calculatedTaxes,
      total: calculatedTotal,
      includedKm: calculatedIncludedKm,
      driverAge: calculatedDriverAge,
      licenseYears: calculatedLicenseYears,
      youngDriverFee: calculatedYoungDriverFee,
      recentLicenseFee: calculatedRecentLicenseFee,
      secondDriverFee: calculatedSecondDriverFee,
      recommendedKm: calculatedRecommendedKm,
      membershipDiscount: discountInfo.discountAmount,
      membershipTier: membershipTierName,
      originalTotal: discountInfo.originalPrice,
      finalTotal: discountInfo.finalPrice,
      carWashFee,
      noDepositSurcharge: calculatedNoDepositSurcharge,
      effectivePricePerDay: pricePerDay,
      // New fields
      lavaggioFee: calculatedLavaggioFee,
      experienceCost: calculatedExperienceCost,
      flexCost: calculatedFlexCost,
      supercarDepositSurcharge,
      deliveryFee: calculatedDeliveryFee,
      extraDayApplied: extraDay,
      // Prezzo barrato (DoYouItaly style)
      listSubtotal,
      combinedCoeff,
      hasDynamicDiscount,
      dynamicDiscountPct: hasDynamicDiscount ? Math.round((1 - combinedCoeff) * 100) : 0,
      // Clamp indicators for the price summary UI
      uncappedSubtotal,
      clampHit,
      clampLimitDaily,
      clampLimitTotal: clampLimitDaily != null ? clampLimitDaily * Math.max(1, billingDaysCalc) : null,
    };
  }, [
    formData.pickupDate, formData.pickupTime, formData.returnDate, formData.returnTime,
    formData.insuranceOption, formData.extras, formData.birthDate, formData.licenseIssueDate, formData.addSecondDriver,
    formData.kmPackageType, formData.kmPackageDistance, formData.expectedKm,
    formData.email, formData.usageZone, formData.depositOption,
    formData.selectedExperiences, formData.dr7Flex, formData.pickupLocation, formData.returnLocation,
    formData.deliveryPickupKm, formData.deliveryReturnKm,
    item, currency, user, isUrbanOrCorporate, categoryContext, driverTier, dynamicPricing, prevenditaScelta, promoScelta,
    ACTIVE_RENTAL_DAY_RATES, ACTIVE_KM_INCLUDED, ACTIVE_KM_INCLUDED_AZIENDALI, configOverlay,
    residencySuffix
  ]);

  /**
   * Quello che la prenotazione porta con se' quando si usa una prevendita.
   * `prevendita_cliente_id` non e' decorativo: e' il campo che legge il
   * trigger del database per scalare l'utilizzo alla conferma. Una regola
   * sola, valida per ogni strada — sito, gestionale, callback Nexi — come
   * per le cauzioni, che sono tornate quattro volte proprio perche' la
   * pulizia era scritta dentro i singoli percorsi.
   */
  const dettagliPrevendita = useMemo(() => (prevenditaScelta ? {
    prevendita_cliente_id: prevenditaScelta.id,
    prevendita_nome: prevenditaScelta.nome,
    prevendita_km_inclusi: prevenditaScelta.km_inclusi,
    prevendita_assicurazione: prevenditaScelta.assicurazione_inclusa || null,
    prevendita_copertura_eur: prevenditaCopertura,
  } : {}), [prevenditaScelta, prevenditaCopertura]);

  /**
   * Quello che la prenotazione porta con se' quando usa una promozione.
   * Il trigger trg_01_promozione_valida ricontrolla promo_id, promo_giorni e
   * promo_noleggio_cents: se non tornano la prenotazione viene rifiutata.
   */
  const dettagliPromo = useMemo(
    () => (promoScelta && promoGiorni > 0 ? calcolaDettagliPromo(promoScelta, promoGiorni) : {}),
    [promoScelta, promoGiorni],
  );

  // Verdetto del database su date, veicolo, giorni e posti: si mostra subito,
  // prima del pagamento. Prima un controllo locale per la finestra di date.
  useEffect(() => {
    let annullato = false;
    if (!promoScelta || !formData.pickupDate || !formData.returnDate) {
      if (promoScelta) setPromoErrore(null);
      return;
    }
    if (!dateDentroFinestra(promoScelta, formData.pickupDate, formData.returnDate)) {
      setPromoErrore(t({
        it: `La promozione vale per noleggi dal ${dataIt(promoScelta.noleggio_dal)} al ${dataIt(promoScelta.noleggio_al)}.`,
        en: `The promotion is valid for rentals from ${dataIt(promoScelta.noleggio_dal)} to ${dataIt(promoScelta.noleggio_al)}.`,
      }));
      return;
    }
    const idsPromo = promoScelta.veicoli.map(v => v.id);
    const veicolo = formData.selectedVehicleId && idsPromo.includes(formData.selectedVehicleId)
      ? formData.selectedVehicleId
      : null;
    if (formData.selectedVehicleId && !veicolo) {
      setPromoErrore(t({ it: 'La promozione non vale per questo veicolo.', en: 'The promotion is not valid for this vehicle.' }));
      return;
    }
    if (!veicolo || promoGiorni <= 0) return;
    setPromoInVerifica(true);
    verificaPromozione(
      promoScelta.id,
      veicolo,
      createItalyDateTime(formData.pickupDate, formData.pickupTime || '10:30').toISOString(),
      createItalyDateTime(formData.returnDate, formData.returnTime || '09:00').toISOString(),
      promoGiorni,
    ).then(esito => {
      if (annullato) return;
      setPromoErrore(esito.ok ? null : (esito.errore || t({ it: 'Promozione non valida per queste date.', en: 'Promotion not valid for these dates.' })));
      setPromoInVerifica(false);
    });
    return () => { annullato = true; };
  }, [promoScelta, formData.pickupDate, formData.returnDate, formData.pickupTime, formData.returnTime, formData.selectedVehicleId, promoGiorni]);

  // Online booking discount REMOVED — no automatic discount
  const onlineDiscountAmount = 0;
  const finalTotalWithOnlineDiscount = finalTotal;

  // Calculate discount code amount
  const discountAmount = useMemo(() => {
    // Promozione: prezzo gia' promozionale, nessun codice sconto sopra.
    if (!appliedDiscount || promoScelta) return 0;

    if (appliedDiscount.type === 'percentage') {
      return Math.min(finalTotal * (appliedDiscount.amount / 100), finalTotal);
    } else {
      // Fixed amount: €150 means €150, capped at subtotal only
      return Math.min(appliedDiscount.amount, finalTotal);
    }
  }, [appliedDiscount, finalTotal, vehicleType, promoScelta]);

  const finalPriceWithBirthdayDiscount = Math.max(0, finalTotalWithOnlineDiscount - discountAmount);

  // Wash upsell cost (-10% on selected wash service + extras)
  const washUpsellCost = selectedUpsellWash ? roundToTwoDecimals(selectedUpsellWash.price * 0.90) : 0;
  const extrasUpsellCost = selectedUpsellExtras.reduce((sum, svc) => sum + roundToTwoDecimals(svc.price * 0.90), 0);
  const totalWashUpsellCost = roundToTwoDecimals(washUpsellCost + extrasUpsellCost);
  const grandTotal = finalPriceWithBirthdayDiscount + totalWashUpsellCost;

  // 23/12/2026 (Urus di Runchina, 1.264,41 invece di circa 2.000): la
  // prenotazione dal sito non diceva come si arrivava al totale — niente
  // noleggio, coefficienti, minimo, codice sconto. Adesso ogni prenotazione
  // porta con se' il conto completo, cosi' un prezzo strano si spiega subito.
  const dettaglioPrezzo = useMemo(() => ({
    calcolato_il: new Date().toISOString(),
    giorni: duration?.days ?? null,
    noleggio: roundToTwoDecimals(rentalCost || 0),
    prezzo_base_giorno: dynamicPricing?.selectedBaseRateEur ?? effectivePricePerDay ?? null,
    coefficiente: typeof combinedCoeff === 'number' ? Math.round(combinedCoeff * 10000) / 10000 : null,
    coefficienti: dynamicPricing?.breakdown?.map(b => ({ voce: b.label, coeff: b.coeff })) ?? null,
    minimo_giorno: dynamicPricing?.minPrice ?? null,
    massimo_giorno: dynamicPricing?.maxPrice ?? null,
    limite_applicato: clampHit ?? null,
    prezzo_dinamico_ok: !!dynamicPricing?.enabled,
    assicurazione: roundToTwoDecimals(insuranceCost || 0),
    km: roundToTwoDecimals(kmPackageCost || 0),
    lavaggio: roundToTwoDecimals(lavaggioFee || 0),
    experience: roundToTwoDecimals(experienceCost || 0),
    consegna_ritiro: roundToTwoDecimals((deliveryFee || 0) + (pickupFee || 0) + (dropoffFee || 0)),
    extra: roundToTwoDecimals(extrasCost || 0),
    secondo_conducente: roundToTwoDecimals(secondDriverFee || 0),
    prevendita_copertura: roundToTwoDecimals(prevenditaCopertura || 0),
    subtotale_dopo_coefficienti: roundToTwoDecimals(subtotal || 0),
    sconto_membership: roundToTwoDecimals(membershipDiscount || 0),
    codice_sconto: appliedDiscount?.code ?? null,
    codice_sconto_tipo: appliedDiscount ? `${appliedDiscount.type} ${appliedDiscount.amount}` : null,
    sconto_codice: roundToTwoDecimals(discountAmount || 0),
    lavaggi_aggiunti: roundToTwoDecimals(totalWashUpsellCost || 0),
    totale: roundToTwoDecimals(grandTotal || 0),
  }), [duration, rentalCost, dynamicPricing, effectivePricePerDay, combinedCoeff, clampHit, insuranceCost, kmPackageCost,
    lavaggioFee, experienceCost, deliveryFee, pickupFee, dropoffFee, extrasCost, secondDriverFee, prevenditaCopertura,
    subtotal, membershipDiscount, appliedDiscount, discountAmount, totalWashUpsellCost, grandTotal]);
  /** Credit Wallet scelto ma saldo sotto l'importo da pagare davvero. */
  const creditoNonBasta = formData.paymentMethod === 'credit' && !isLoadingBalance && creditBalance < grandTotal;

  // Calculate dynamic wallet credit for subscription upsell
  // Based on ~8-12% of booking total, rounded to look natural (not generic)
  const subscriptionWalletCredit = useMemo(() => {
    const base = grandTotal || finalTotal || 0;
    return Math.round(base * (clubBaseRate / 100) * 100) / 100;
  }, [finalTotal, grandTotal, clubBaseRate]);

  // Etichette prezzo del Club: una sola formattazione per popup, avviso
  // pagamento e riepilogo, cosi' non possono piu' divergere fra loro.
  const fmtClubPrice = (n: number) =>
    n.toLocaleString(lang === 'it' ? 'it-IT' : 'en-US', {
      minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
      maximumFractionDigits: 2,
    });
  const clubMonthlyLabel = `€${fmtClubPrice(clubPlans.monthly)}`;
  const clubAnnualLabel = `€${fmtClubPrice(clubPlans.annual)}`;
  const clubAnnualFullLabel = `€${fmtClubPrice(roundToTwoDecimals(clubPlans.monthly * 12))}`;
  const clubMesiGratis = clubPlans.monthly > 0
    ? Math.max(0, Math.round(12 - clubPlans.annual / clubPlans.monthly))
    : 0;
  const clubPianoAnnuale = formData.extras.includes('subscription_annual');
  const clubPrezzoScelto = clubPianoAnnuale
    ? `${clubAnnualLabel}${t({ it: '/anno', en: '/year' })}`
    : `${clubMonthlyLabel}${t({ it: '/mese', en: '/month' })}`;

  // Forcer horaires valides et pas de dimanche
  // 22/09/2026: il controllo si fa dentro l'aggiornamento, sullo stato vero.
  // Prima leggeva formData del primo disegno (data di oggi, 10:30): aprendo il
  // wizard dal calendario disponibilita', questo effetto girava DOPO quello
  // che mette le date scelte e le sovrascriveva col primo orario libero di
  // OGGI (ora attuale + 1h). Ritiro 17:00 diventava 16:45 o 18:30 a seconda
  // dell'ora, e la riconsegna seguiva (ritiro - 1h30).
  useEffect(() => {
    setFormData(prev => {
      const validTimes = getValidPickupTimes(prev.pickupDate);
      if (validTimes.length > 0 && !validTimes.includes(prev.pickupTime)) {
        return { ...prev, pickupTime: validTimes[0] };
      }
      if (validTimes.length === 0 && prev.pickupTime) {
        return { ...prev, pickupTime: '' };
      }
      return prev;
    });
  }, [formData.pickupDate]);


  // Auto-set usage zone based on vehicle type
  useEffect(() => {
    const vType = getVehicleType(item, categoryContext);
    if (vType !== 'SUPERCAR' || formData.kmPackageType === '50km') {
      if (formData.usageZone !== 'FUORI_ZONA') {
        setFormData(prev => ({ ...prev, usageZone: 'FUORI_ZONA' }));
      }
    }
  }, [formData.usageZone, formData.kmPackageType, item, categoryContext]);

  // Pre-fill Personal Data for logged-in users
  useEffect(() => {
    let updates: any = {};

    // 1. Pre-fill Personal Data (Fast Track) for ANY logged-in user
    if (user && !formData.firstName && !formData.lastName) {
      const realName = isRealName(user.fullName);
      const nameParts = realName ? realName.split(' ') : [];
      const first = nameParts.length > 0 ? nameParts[0] : '';
      const last = nameParts.length > 1 ? nameParts.slice(1).join(' ') : '';

      updates.firstName = first;
      updates.lastName = last;
      updates.phone = user.phone || '';
      updates.email = user.email || '';
    }

    // Apply updates if any
    if (Object.keys(updates).length > 0) {
      setFormData(prev => ({ ...prev, ...updates }));
    }
  }, [user, formData.firstName, formData.lastName, formData.email, formData.insuranceOption, formData.kmPackageType, formData.usageZone]);




  const formatPrice = (price: number) =>
    new Intl.NumberFormat(currency === 'eur' ? 'it-IT' : 'en-US', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: 2
    }).format(price);

  const formatDeposit = (price: number) =>
    new Intl.NumberFormat(currency === 'eur' ? 'it-IT' : 'en-US', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: 0,
      maximumFractionDigits: 0
    }).format(price).replace(/\./g, ' ');

  // Calculate deposit based on customer loyalty, license years, age, residency, and vehicle type
  const getDeposit = () => {
    // No deposit option = always €0
    if (formData.depositOption === 'no_deposit') return 0;

    const vType = getVehicleType(item, categoryContext);
    const isUtilitaria = vType === 'UTILITARIA' || vType === 'FURGONE' || vType === 'V_CLASS';

    // Special client = always €0
    

    // Utilitaria/Furgone: use same tier-based deposit as supercars
    // All deposit options from Centralina now (no more hardcoded with_deposit)
    //
    // No membership-based €0 override — DR7 has never had a "cauzione gratis
    // per cliente fidelizzato / Gold / Platinum" policy. The customer always
    // pays the cauzione they pick. Removed the previous code that returned 0
    // for memberTier='gold'/'platinum' and isLoyalCustomer.

    // Supercars: use tier-based deposit options (always RESIDENT since distinction removed).
    // Centralina Pro stores options under `${tier}_RESIDENT` (e.g. 'TIER_2_RESIDENT'),
    // so without the suffix the lookup returned [] and getDeposit silently
    // fell through to the DEFAULT card amount — meaning the customer's actual
    // pick (card €2000, cash €4999, vehicle deposit, etc.) was thrown away
    // before being shown in the riepilogo or written to the booking.
    const activeTier = (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2';
    const depositKey = `${activeTier}_${residencySuffix}`;
    const depOptions = pickDepositOptions(configOverlay, getVehicleType(item, categoryContext), depositKey as 'TIER_1_RESIDENT' | 'TIER_2_RESIDENT' | 'TIER_1_NON_RESIDENT' | 'TIER_2_NON_RESIDENT', (item as any).category);
    const selectedDep = depOptions.find(d => d.id === formData.depositOption);

    if (selectedDep) {
      return selectedDep.amount; // The fixed deposit amount (€0 for no_deposit/vehicle, €1000/€2000 for card, €4999 for cash)
    }

    // Fallback: if no deposit option selected yet, show Pro's first option for this tier.
    return depOptions[0]?.amount ?? 0;
  };

  // Handlers
  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value, type } = e.target;
    const isCheckbox = type === 'checkbox';
    const isFile = type === 'file';

    if (name === 'pickupDate') {
      const currentDate = new Date().toISOString().split('T')[0];
      if (value < currentDate) {
        setErrors(prev => ({ ...prev, pickupDate: t({ it: "Non puoi selezionare una data passata.", en: "You cannot select a past date." }) }));
        return; // Don't update the form data
      }
      const dayOfWeek = getDayOfWeek(value);
      if (dayOfWeek === 0) {
        setErrors(prev => ({ ...prev, pickupDate: t({ it: "Siamo chiusi la domenica. Seleziona un altro giorno per il ritiro.", en: "We are closed on Sundays. Please select another day for pick-up." }) }));
      } else {
        setErrors(prev => ({ ...prev, pickupDate: "" }));
      }
    }

    const [, secondDriverField] = name.split('.');
    if (secondDriverField) {
      setFormData(prev => ({
        ...prev,
        secondDriver: {
          ...prev.secondDriver,
          [secondDriverField]: isFile ? (e.target as HTMLInputElement).files?.[0] || null : (isCheckbox ? (e.target as HTMLInputElement).checked : value),
        }
      }));
      // Clear second driver field error
      const errorKey = `secondDriver.${secondDriverField}`;
      if (errors[errorKey]) setErrors(prev => ({ ...prev, [errorKey]: '' }));
    } else {
      setFormData(prev => ({
        ...prev,
        [name]: isCheckbox ? (e.target as HTMLInputElement).checked : (isFile ? (e.target as HTMLInputElement).files?.[0] || null : value)
      }));
    }
    if (errors[name]) setErrors(prev => ({ ...prev, [name]: '' }));

    // When pickup time changes, auto-set return time to pickup time - 1h30
    if (name === 'pickupTime') {
      const [h, m] = value.split(':').map(Number);
      const retMinutes = Math.max(0, (h * 60 + m) - 90);
      const retH = String(Math.floor(retMinutes / 60)).padStart(2, '0');
      const retM = String(retMinutes % 60).padStart(2, '0');
      setFormData(prev => ({ ...prev, returnTime: `${retH}:${retM}` }));
    }

    // Immediate Sunday check when return date is selected
    if (name === 'returnDate' && value) {
      const dayOfWeek = getDayOfWeek(value);
      if (dayOfWeek === 0) {
        setErrors(prev => ({ ...prev, returnDate: t({ it: "Siamo chiusi la domenica. Seleziona un altro giorno per la riconsegna.", en: "We are closed on Sundays. Please select another day for drop-off." }) }));
      } else {
        setErrors(prev => ({ ...prev, returnDate: '' }));
      }
    }

    // Clear generic date error (duration, min rental) if any date/time field changes
    if (['pickupDate', 'pickupTime', 'returnDate', 'returnTime'].includes(name) && errors.date) {
      setErrors(prev => ({ ...prev, date: '' }));
    }
  };

  // Camera helpers
  const handleUseCameraClick = async () => {
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: true });
        setCameraStream(stream);
        setIsCameraOpen(true);
      } catch (err) {
        console.error("Camera access denied:", err);
        alert(t({ it: "Accesso alla fotocamera negato. Controlla le impostazioni del browser.", en: "Camera access denied. Check your browser settings." }));
      }
    } else {
      alert(t({ it: "Il tuo browser non supporta l'accesso alla fotocamera.", en: "Your browser does not support camera access." }));
    }
  };
  const handleCloseCamera = () => {
    if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
    setCameraStream(null);
    setIsCameraOpen(false);
  };
  const handleTakePhoto = () => {
    if (videoRef.current && canvasRef.current) {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg');
        setFormData(prev => ({ ...prev, licenseImage: dataUrl }));
        setErrors(prev => ({ ...prev, licenseImage: '' }));
      }
      handleCloseCamera();
    }
  };

  // ---------- Pure dataURL → Blob (no fetch on data URLs) ----------
  const dataURLToBlob = (dataUrl: string): Blob => {
    const parts = dataUrl.split(',');
    if (parts.length !== 2) throw new Error('Invalid data URL.');
    const mime = parts[0].match(/data:(.*?);base64/)?.[1] || 'image/jpeg';
    const binary = atob(parts[1]);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  };

  /**
   * Porta nella scheda cliente quello che la prenotazione sa del
   * conducente, patente compresa, cosi' la prossima volta non si richiede
   * niente. Scrive solo i campi vuoti e non blocca mai la prenotazione.
   */
  const salvaSchedaCliente = async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) return;
      const letti = datiLettiDocumenti.current;
      const dati: Record<string, string> = {
        nome: formData.firstName,
        cognome: formData.lastName,
        telefono: formData.phone,
        codiceFiscale: formData.codiceFiscale,
        dataNascita: formData.birthDate,
        sesso: formData.sesso,
        luogoNascita: formData.luogoNascita,
        provinciaNascita: formData.provinciaNascita,
        patenteNumero: formData.licenseNumber,
        patenteRilascio: formData.licenseIssueDate,
        ...letti,
      };
      // L'indirizzo letto dal documento arriva a pezzi; se manca si usa la
      // riga intera scelta nel form.
      if (!letti.indirizzo && formData.residenza) dati.indirizzo = formData.residenza;
      await fetch(`${FUNCTIONS_BASE}/.netlify/functions/completa-scheda-cliente`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ dati }),
      });
    } catch (err) {
      console.warn('[booking] scheda cliente non completata:', err);
    }
  };

  // 21/09/2026 (direzione): la scheda cliente si completa appena i documenti
  // sono stati letti, non solo a prenotazione andata a buon fine. Prima la
  // chiamata stava solo in fondo ai due rami che salvano: se la prenotazione
  // si fermava per strada — o se il cliente sceglieva "No Cauzione" o metteva
  // nel carrello — i dati letti dai documenti restavano nella pagina e il
  // profilo del cliente restava vuoto. Quello che il cliente da' una volta,
  // in qualunque punto, deve arrivare alla sua scheda.
  const firmaSchedaSalvata = useRef('');
  useEffect(() => {
    if (!user?.id) return;
    const campi = [
      formData.codiceFiscale, formData.birthDate, formData.licenseNumber,
      formData.licenseIssueDate, formData.residenza, formData.luogoNascita,
      formData.provinciaNascita, formData.sesso,
    ];
    if (campi.every(v => !String(v ?? '').trim())) return;
    const firma = campi.join('|');
    if (firma === firmaSchedaSalvata.current) return;
    // Si aspetta che la lettura abbia finito di riempire i campi, per non
    // mandare la scheda a meta' a ogni tasto premuto.
    const attesa = setTimeout(() => {
      firmaSchedaSalvata.current = firma;
      void salvaSchedaCliente();
    }, 2500);
    return () => clearTimeout(attesa);
  }, [
    user?.id, formData.codiceFiscale, formData.birthDate, formData.licenseNumber,
    formData.licenseIssueDate, formData.residenza, formData.luogoNascita,
    formData.provinciaNascita, formData.sesso,
  ]);

  // Upload (File or dataURL) via Netlify function to handle CORS
  const uploadToBucket = async (bucket: string, userId: string, fileOrDataUrl: File | string | null, prefix: string): Promise<string> => {
    if (!fileOrDataUrl) {
      throw new Error(t({ it: "Nessun file fornito per il caricamento.", en: "No file provided for upload." }));
    }

    try {
      let fileToUpload: Blob;
      let fileName: string;

      if (typeof fileOrDataUrl === 'string') {
        fileToUpload = dataURLToBlob(fileOrDataUrl);
        fileName = `${prefix}_${Date.now()}.jpg`;
      } else {
        fileToUpload = fileOrDataUrl;
        fileName = fileOrDataUrl.name;
      }

      // HEIC dell'iPhone, webp o foto troppo pesanti: il bucket le rifiuta.
      // Qui diventano un JPEG sotto soglia prima di partire.
      if (fileToUpload instanceof Blob) {
        const comeFile = fileToUpload instanceof File
          ? fileToUpload
          : new File([fileToUpload], fileName, { type: fileToUpload.type || 'image/jpeg' });
        const pronto = await preparaFileDocumento(comeFile);
        fileToUpload = pronto;
        fileName = pronto.name;
      }

      const body = new FormData();
      body.append('file', fileToUpload, fileName);
      body.append('bucket', bucket);
      body.append('userId', userId);
      body.append('prefix', prefix);
      // Senza email e nome la riga in "Verifica Documenti" arriva anonima e
      // l'ufficio non sa a chi appartiene il documento.
      const emailCliente = formData.email || user?.email || '';
      const nomeCliente = [formData.firstName, formData.lastName].filter(Boolean).join(' ').trim() || user?.fullName || '';
      if (emailCliente) body.append('userEmail', emailCliente);
      if (nomeCliente) body.append('userFullName', nomeCliente);

      // Get auth token for authenticated upload
      const { data: { session } } = await supabase.auth.getSession();
      const uploadHeaders: Record<string, string> = {};
      if (session?.access_token) {
        uploadHeaders['Authorization'] = `Bearer ${session.access_token}`;
      }

      let uploadPath: string | null = null;

      // Try Netlify function first
      try {
        const response = await fetchWithTimeout(`${FUNCTIONS_BASE}/.netlify/functions/upload-file`, {
          method: 'POST',
          headers: uploadHeaders,
          body,
        });

        if (response.ok) {
          const result = await response.json();
          if (result.path) {
            uploadPath = result.path;
          }
        } else {
          const errorData = await response.json().catch(() => ({ error: `Server error: ${response.status}` }));
          console.warn('Netlify upload failed, trying direct Supabase upload:', errorData);
        }
      } catch (netlifyErr) {
        console.warn('Netlify upload error, trying direct Supabase upload:', netlifyErr);
      }

      // Fallback: upload directly via Supabase client
      if (!uploadPath) {
        const directPath = percorsoStorage(userId, `${prefix}_${Date.now()}.${fileName.split('.').pop() || 'jpg'}`);
        const { error: directErr } = await supabase.storage
          .from(bucket)
          .upload(directPath, fileToUpload, {
            contentType: fileToUpload.type || 'image/jpeg',
            upsert: true,
          });

        if (directErr) {
          console.error('Direct Supabase upload also failed:', directErr);
          throw new Error(directErr.message || 'Upload failed');
        }
        uploadPath = directPath;
        console.log('Direct Supabase upload succeeded:', directPath);

        // Il file c'e' ma la funzione non ha potuto scrivere la riga: senza
        // questa registrazione il documento resta invisibile in "Verifica
        // Documenti" anche se in archivio esiste.
        const { error: regErr } = await supabase.from('user_documents').insert({
          user_id: userId,
          user_email: emailCliente || null,
          user_full_name: nomeCliente || null,
          document_type: prefix,
          file_path: directPath,
          bucket,
          upload_date: new Date().toISOString(),
          status: 'pending_verification',
        });
        if (regErr) console.error('Registrazione documento non riuscita:', regErr);
      }

      return uploadPath;

    } catch (e: any) {
      console.error(`Upload failed for ${prefix}:`, e);
      throw new Error(e.message || 'Unknown upload error');
    }
  };

  /**
   * Retro della patente, codice fiscale (fronte e retro) e retro del
   * documento: si caricano nei bucket loro, gli stessi della sezione
   * Documenti dell'account. Una foto che non sale non ferma la
   * prenotazione — resta null e l'ufficio la richiede.
   */
  const caricaDocumentiExtra = async (userId: string) => {
    const percorsi = {
      licenseBack: null as string | null,
      idBack: null as string | null,
      cf: null as string | null,
      cfBack: null as string | null,
    };
    const da: Array<[keyof typeof percorsi, string, File | string | null, string]> = [
      ['licenseBack', 'driver-licenses', formData.licenseImageBack, 'license_back'],
      ['idBack', 'carta-identita', formData.idImageBack, 'id_back'],
      ['cf', 'codice-fiscale', formData.cfImage, 'cf'],
      ['cfBack', 'codice-fiscale', formData.cfImageBack, 'cf_back'],
    ];
    for (const [chiave, bucket, file, prefisso] of da) {
      if (!file) continue;
      try {
        percorsi[chiave] = await uploadToBucket(bucket, userId, file, prefisso);
      } catch (err) {
        console.warn(`Caricamento ${prefisso} non riuscito:`, err);
      }
    }
    return percorsi;
  };

  // 26/11/2026 (video di Valerio, cliente Becconi): la cauzione manca se non
  // e' scelta e l'RCA non ne impone una. Serve anche al pagamento: la fascia
  // del conducente si calcola quando arriva la data della patente (scheda o
  // rilettura del documento, anche a passo 2 gia' aperto) e il cambio di
  // fascia azzera la cauzione. L'assicurazione si riprende da sola, la
  // cauzione no: la prenotazione partiva pagata e senza cauzione.
  const cauzioneDaScegliere = () => {
    const membershipTier = getMembershipTierName(user);
    if (membershipTier === 'gold' || membershipTier === 'platinum') return false;
    if (formData.depositOption) return false;
    const vTypeForDep = getVehicleType(item, categoryContext);
    const activeTierForDep = driverTier || 'TIER_2';
    const insOpts = getInsuranceForVehicle(vTypeForDep, activeTierForDep);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rcaOpt = insOpts.find((o: any) => isRcaOpt(o));
    const insIsRCA = isRcaSelected(insOpts, formData.insuranceOption);
    const mandatoryRcaDeposit = insIsRCA && (rcaOpt?.mandatoryDeposit || 0) > 0;
    return !mandatoryRcaDeposit;
  };

  const validateStep = () => {
    const newErrors: Record<string, string> = {};
    if (step === 1) {
      // 19/09/2026 (direzione): ritiro e riconsegna vanno SCELTI, DR7 o
      // domicilio. Il controllo sta prima dello sconto "arrivo dalla ricerca":
      // le barre di ricerca usano nomi/id loro (Cagliari Centro, dr7_office...)
      // che non sono gli id di questa schermata, quindi non valgono come
      // scelta — si accetta solo un id presente fra le opzioni mostrate.
      if (!pickupLocs.some(l => l.id === formData.pickupLocation)) {
        newErrors.pickupLocation = t({ it: "Scegli il luogo di ritiro: DR7 Cagliari o domicilio.", en: "Choose the pick-up location: DR7 Cagliari or your address." });
      }
      if (!returnLocs.some(l => l.id === formData.returnLocation)) {
        newErrors.returnLocation = t({ it: "Scegli il luogo di riconsegna: DR7 Cagliari o domicilio.", en: "Choose the drop-off location: DR7 Cagliari or your address." });
      }
      // 20/09/2026: fascia d'eta' e residenza servono per calcolare kasko e
      // cauzione. Si chiedono solo a chi non le ha gia' in scheda cliente.
      if (!fasciaNota && !fasciaDichiarata) {
        newErrors.fasciaDichiarata = t({ it: "Indica l'età del conducente.", en: "Enter the driver's age." });
      }
      if (!residenzaNota && !residenzaDichiarata) {
        newErrors.residenzaDichiarata = t({ it: "Indica la residenza del conducente.", en: "Enter the driver's residence." });
      }
      // When coming from search, dates are already validated — skip the rest
      if (isFromSearch) {
        setErrors(newErrors);
        return Object.keys(newErrors).length === 0;
      }
      if (!formData.pickupDate || formData.pickupDate.trim() === '') {
        newErrors.pickupDate = t({ it: "La data di ritiro è obbligatoria.", en: "The pick-up date is required." });
      }
      if (!formData.returnDate || formData.returnDate.trim() === '') {
        newErrors.returnDate = t({ it: "La data di riconsegna è obbligatoria.", en: "The drop-off date is required." });
      }
      // Block urban/corporate vehicles after March 25
      if (isUtilitaria && formData.returnDate > UTILITARIE_MAX_DATE) {
        setShowMaxDatePopup(true);
        return false;
      }
      if (isUtilitaria && formData.pickupDate > UTILITARIE_MAX_DATE) {
        setShowMaxDatePopup(true);
        return false;
      }

      if (formData.pickupDate && formData.returnDate) {
        const pickup = new Date(`${formData.pickupDate}T${formData.pickupTime}`);
        const returnD = new Date(`${formData.returnDate}T${formData.returnTime}`);
        const diffMs = returnD.getTime() - pickup.getTime();
        const diffHours = diffMs / (1000 * 60 * 60);

        // 1 rental day = 22h30 (22.5 hours)
        // EXCEPTION 1: Friday pickup → Saturday return is always valid
        //   (Saturday has limited hours, so rental will naturally be < 22h30)
        // EXCEPTION 2: Same-day booking (e.g. 10:30 → 16:30) is allowed
        //   and billed as 1 day. Customers can rent for a few hours within
        //   the same calendar day.
        const dayLength = 22.5;
        const rentalDays = diffHours / dayLength;
        const pickupDayOfWeek = getDayOfWeek(formData.pickupDate);
        const returnDayOfWeek = getDayOfWeek(formData.returnDate);
        const isFridayToSaturday = pickupDayOfWeek === 5 && returnDayOfWeek === 6;
        const isSameDay = formData.returnDate === formData.pickupDate;

        // Reject only when the return is strictly BEFORE the pickup date,
        // or when chronologically the return time is at/before pickup time.
        if (formData.returnDate < formData.pickupDate) {
          newErrors.date = t({ it: "La data di riconsegna non può essere precedente al ritiro.", en: "The drop-off date cannot be before the pick-up." });
        } else if (diffMs <= 0) {
          newErrors.date = t({ it: "L'ora di riconsegna deve essere successiva al ritiro.", en: "The drop-off time must be after the pick-up." });
        } else if (rentalDays < 0.99 && !isFridayToSaturday && !isSameDay) {
          // Check if this is a constrained availability window
          let isConstrainedSlot = false;

          if (availabilityWindows.length > 0 && hasBusyPeriods) {
            const pickupWindow = availabilityWindows.find(w => {
              const start = new Date(w.start);
              const end = new Date(w.end);
              return pickup >= start && pickup <= end;
            });

            if (pickupWindow) {
              const windowStart = new Date(pickupWindow.start);
              const windowEnd = new Date(pickupWindow.end);
              const windowDurationHours = (windowEnd.getTime() - windowStart.getTime()) / (1000 * 60 * 60);

              if (windowDurationHours < 24) {
                isConstrainedSlot = true;
                const startStr = windowStart.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
                const endStr = windowEnd.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
                const startDateStr = windowStart.toLocaleDateString(dateLocale(lang), { day: 'numeric', month: 'short' });
                const endDateStr = windowEnd.toLocaleDateString(dateLocale(lang), { day: 'numeric', month: 'short' });
                setShortSlotWarning(
                  `${t({ it: 'Attenzione: questo veicolo è disponibile solo per questo slot ridotto', en: 'Note: this vehicle is only available for this shorter slot' })} (${startDateStr} ${startStr} → ${endDateStr} ${endStr}).`
                );
              }
            }
          }

          if (!isConstrainedSlot) {
            newErrors.date = t({ it: "Il noleggio minimo è di 1 giorno (22h30).", en: "The minimum rental is 1 day (22h30)." });
            setShortSlotWarning(null);
          }
        } else {
          setShortSlotWarning(null);
        }

        // Check minimum rental duration of 2 hours for airport drop-offs
        const isAirportDropoff = formData.returnLocation === 'cagliari_airport';
        if (isAirportDropoff && diffHours < 2) {
          newErrors.returnTime = t({ it: "Per la riconsegna in aeroporto, la durata minima del noleggio è di 2 ore.", en: "For airport drop-off, the minimum rental duration is 2 hours." });
        }

        // Check Sunday drop-off (CLOSED)
        // returnDayOfWeek already declared above
        if (returnDayOfWeek === 0) { // Sunday = 0
          newErrors.returnDate = t({ it: "Siamo chiusi la domenica. Seleziona un altro giorno per la riconsegna.", en: "We are closed on Sundays. Please select another day for drop-off." });
        }

        // Check Saturday drop-off time limits
        if (returnDayOfWeek === 6) { // Saturday = 6
          const returnHour = parseInt(formData.returnTime.split(':')[0]);
          const returnMinutes = parseInt(formData.returnTime.split(':')[1]);
          const returnTimeInMinutes = returnHour * 60 + returnMinutes;

          if (isAirportDropoff) {
            // Airport: maximum 11:00
            if (returnTimeInMinutes > 11 * 60) {
              newErrors.returnTime = t({ it: "Il sabato, la riconsegna in aeroporto deve essere entro le 11:00.", en: "On Saturdays, airport drop-off must be by 11:00." });
            }
          } else {
            // 28/10/2026: orari dell'ufficio da Centralina Pro > Orari, come il
            // calendario. Qui c'era 09:00-15:00 scritto a mano: il calendario
            // proponeva le 17:30 di sabato e questo passo le rifiutava.
            const orariUfficio = getReturnTimesForDateString(formData.returnDate);
            if (orariUfficio.length > 0 && !orariUfficio.includes(formData.returnTime)) {
              newErrors.returnTime = t({ it: `Il sabato, la riconsegna in ufficio è dalle ${orariUfficio[0]} alle ${orariUfficio[orariUfficio.length - 1]}.`, en: `On Saturdays, office drop-off is from ${orariUfficio[0]} to ${orariUfficio[orariUfficio.length - 1]}.` });
            }
          }
        }

        // Server-side availability check (checkVehicleAvailability) handles conflict detection
      }
      if (formData.pickupDate && getDayOfWeek(formData.pickupDate) === 0) {
        newErrors.pickupDate = t({ it: "Siamo chiusi la domenica. Seleziona un altro giorno per il ritiro.", en: "We are closed on Sundays. Please select another day for pick-up." });
      }

      // Availability error is shown as a warning near date inputs (line ~3966).
      // Do NOT hard-block here — the user can still see the warning and decide.

      // 19/11/2026: preavviso minimo per consegna/ritiro a domicilio (Centralina Pro).
      if (formData.pickupLocation === 'home_delivery' && preavvisoInsufficiente(ACTIVE_DELIVERY_PREAVVISO_ORE, ritiroPreavvisoAt)) {
        newErrors.pickupLocation = t({
          it: `La consegna a domicilio va prenotata con almeno ${etichettaPreavviso(ACTIVE_DELIVERY_PREAVVISO_ORE, 'it')} di preavviso. Scegli un ritiro in sede o un orario piu' avanti.`,
          en: `Home delivery must be booked at least ${etichettaPreavviso(ACTIVE_DELIVERY_PREAVVISO_ORE, 'en')} in advance. Choose pick-up at our office or a later time.`,
        });
      }
      if (formData.returnLocation === 'home_delivery' && preavvisoInsufficiente(ACTIVE_DELIVERY_PREAVVISO_ORE, riconsegnaPreavvisoAt)) {
        newErrors.returnLocation = t({
          it: `Il ritiro a domicilio va prenotato con almeno ${etichettaPreavviso(ACTIVE_DELIVERY_PREAVVISO_ORE, 'it')} di preavviso. Scegli la riconsegna in sede o un orario piu' avanti.`,
          en: `Home collection must be booked at least ${etichettaPreavviso(ACTIVE_DELIVERY_PREAVVISO_ORE, 'en')} in advance. Choose drop-off at our office or a later time.`,
        });
      }

      // Delivery address validation
      if (formData.pickupLocation === 'home_delivery') {
        if (!formData.deliveryPickupVia?.trim()) newErrors.deliveryPickupVia = t({ it: "Via obbligatoria.", en: "Street is required." });
        if (!formData.deliveryPickupNumero?.trim()) newErrors.deliveryPickupNumero = t({ it: "Numero civico obbligatorio.", en: "House number is required." });
        if (!formData.deliveryPickupCap?.trim()) newErrors.deliveryPickupCap = t({ it: "CAP obbligatorio.", en: "Postcode is required." });
        if (!formData.deliveryPickupCitta?.trim()) newErrors.deliveryPickupCitta = t({ it: "Città obbligatoria.", en: "City is required." });
        if (!formData.deliveryPickupProvincia?.trim()) newErrors.deliveryPickupProvincia = t({ it: "Provincia obbligatoria.", en: "Province is required." });
        if (!formData.deliveryPickupKm || formData.deliveryPickupKm <= 0) newErrors.deliveryPickupKm = t({ it: "Inserisci la distanza in km.", en: "Enter the distance in km." });
      }
      if (formData.returnLocation === 'home_delivery') {
        if (!formData.deliveryReturnVia?.trim()) newErrors.deliveryReturnVia = t({ it: "Via obbligatoria.", en: "Street is required." });
        if (!formData.deliveryReturnNumero?.trim()) newErrors.deliveryReturnNumero = t({ it: "Numero civico obbligatorio.", en: "House number is required." });
        if (!formData.deliveryReturnCap?.trim()) newErrors.deliveryReturnCap = t({ it: "CAP obbligatorio.", en: "Postcode is required." });
        if (!formData.deliveryReturnCitta?.trim()) newErrors.deliveryReturnCitta = t({ it: "Città obbligatoria.", en: "City is required." });
        if (!formData.deliveryReturnProvincia?.trim()) newErrors.deliveryReturnProvincia = t({ it: "Provincia obbligatoria.", en: "Province is required." });
        if (!formData.deliveryReturnKm || formData.deliveryReturnKm <= 0) newErrors.deliveryReturnKm = t({ it: "Inserisci la distanza in km.", en: "Enter the distance in km." });
      }
    }
    // 20/09/2026: la validazione del conducente stava qui. Il passo e' stato
    // tolto: nome, contatti, codice fiscale, residenza e documenti arrivano
    // dalla scheda del cliente loggato e si correggono dal profilo.
    // 20/09/2026: la cauzione si sceglie nel passo 1 insieme alle opzioni.
    if (step === 1) {
      const membershipTier = getMembershipTierName(user);
      const skipsCauzione = membershipTier === 'gold' || membershipTier === 'platinum';
      if (!skipsCauzione) {
        if (cauzioneDaScegliere()) {
          newErrors.depositOption = t({ it: "Seleziona un'opzione per la cauzione.", en: "Select a deposit option." });
        }
        // 26/10/2026 (direzione): senza cauzione si va avanti SOLO col codice
        // di Valerio verificato (o da Elite/Member). Prima bastava chiudere il
        // popup per proseguire con "Nessuna cauzione" scelta.
        if (formData.depositOption === 'no_deposit' && !isLoyalCustomer && !noCauzioneCodice) {
          newErrors.depositOption = t({ it: "Per proseguire senza cauzione inserisci il codice No Cauzione ricevuto dal team DR7.", en: "To continue with no deposit, enter the No-Deposit code you received from the DR7 team." });
        }
      }
    }
    if (step === 2) {
      // 20/09/2026 (direzione): i documenti sono obbligatori e si caricano in
      // questo ultimo passo. Fronte e retro di patente, identita' e codice
      // fiscale — chi li ha gia' in archivio non li ricarica.
      if (!formData.licenseImage && !hasStoredDocs.licensePath) {
        newErrors.licenseImage = t({ it: "La foto della patente (fronte) è obbligatoria.", en: "A photo of the driving licence (front) is required." });
      }
      if (!formData.licenseImageBack && !hasStoredDocs.licensePath) {
        newErrors.licenseImageBack = t({ it: "La foto della patente (retro) è obbligatoria.", en: "A photo of the driving licence (back) is required." });
      }
      if (!formData.idImage && !hasStoredDocs.idPath) {
        newErrors.idImage = t({ it: "La foto del documento d'identità (fronte) è obbligatoria.", en: "A photo of the ID document (front) is required." });
      }
      if (!formData.idImageBack && !hasStoredDocs.idPath) {
        newErrors.idImageBack = t({ it: "La foto del documento d'identità (retro) è obbligatoria.", en: "A photo of the ID document (back) is required." });
      }
      // 20/09/2026 (direzione): il codice fiscale e' obbligatorio per chi e'
      // italiano — serve alla fattura. Chi ha spuntato "Non sono italiano" (o
      // ha la residenza fuori Italia) non se lo vede nemmeno chiedere.
      if (!senzaCodiceFiscale) {
        if (!formData.cfImage && !hasStoredDocs.cfPath) {
          newErrors.cfImage = t({ it: "La foto del codice fiscale (fronte) è obbligatoria.", en: "A photo of the tax code card (front) is required." });
        }
        if (!formData.cfImageBack && !hasStoredDocs.cfPath) {
          newErrors.cfImageBack = t({ it: "La foto del codice fiscale (retro) è obbligatoria.", en: "A photo of the tax code card (back) is required." });
        }
      }
      // 20/09/2026: il secondo conducente si compila in questo passo, quindi
      // qui si controlla. Regole invariate, comprese le patenti senza scadenza.
      const isBMW_M4 = item.name?.includes('BMW M4') || item.name?.includes('M4 Competition');
      const requiredYears = isBMW_M4 ? 5 : 3;
      if (formData.addSecondDriver) {
        const sd = formData.secondDriver;
        if (!sd.firstName.trim()) newErrors['secondDriver.firstName'] = t({ it: "Nome obbligatorio.", en: "First name is required." });
        if (!sd.lastName.trim()) newErrors['secondDriver.lastName'] = t({ it: "Cognome obbligatorio.", en: "Last name is required." });
        if (!sd.email.trim()) newErrors['secondDriver.email'] = t({ it: "Email obbligatoria.", en: "Email is required." });
        if (!sd.phone.trim()) newErrors['secondDriver.phone'] = t({ it: "Telefono obbligatorio.", en: "Phone is required." });
        if (!sd.birthDate) {
          newErrors['secondDriver.birthDate'] = t({ it: "Data di nascita obbligatoria.", en: "Date of birth is required." });
        } else {
          const sdAge = calculateAgeFromDDMMYYYY(sd.birthDate);
          if (sdAge < 18) newErrors['secondDriver.birthDate'] = t({ it: "Il secondo conducente deve avere almeno 18 anni.", en: "The second driver must be at least 18 years old." });
        }
        if (!sd.licenseNumber.trim()) newErrors['secondDriver.licenseNumber'] = t({ it: "Numero patente obbligatorio.", en: "Licence number is required." });
        if (!sd.licenseIssueDate) {
          newErrors['secondDriver.licenseIssueDate'] = t({ it: "Data rilascio patente obbligatoria.", en: "Licence issue date is required." });
        } else {
          const sdLicenseYears = calculateYearsSince(sd.licenseIssueDate);
          if (sdLicenseYears < requiredYears) {
            newErrors['secondDriver.licenseIssueDate'] = isBMW_M4
              ? t({ it: "Per la BMW M4 è richiesta una patente con almeno 5 anni di anzianità.", en: "The BMW M4 requires a licence held for at least 5 years." })
              : t({ it: "È richiesta una patente con almeno 3 anni di anzianità.", en: "A licence held for at least 3 years is required." });
          }
        }
        // La scadenza NON e' obbligatoria: le patenti francesi (modello
        // cartaceo rosa) non riportano nessuna data di scadenza, quindi il
        // campo vuoto non deve bloccare. Si controlla solo se c'e'.
        if (sd.licenseExpiryDate) {
          const today = new Date().toISOString().split('T')[0];
          if (sd.licenseExpiryDate < today) {
            newErrors['secondDriver.licenseExpiryDate'] = t({ it: "La patente è scaduta.", en: "The licence has expired." });
          }
        }
        if (!sd.countryOfIssue) newErrors['secondDriver.countryOfIssue'] = t({ it: "Il paese di rilascio è obbligatorio.", en: "The country of issue is required." });
        if (!sd.licenseImage) newErrors['secondDriver.licenseImage'] = t({ it: "Patente (fronte) obbligatoria.", en: "Licence (front) is required." });
        if (!sd.licenseImageBack) newErrors['secondDriver.licenseImageBack'] = t({ it: "Patente (retro) obbligatoria.", en: "Licence (back) is required." });
        if (!sd.idImage) newErrors['secondDriver.idImage'] = t({ it: "Documento (fronte) obbligatorio.", en: "ID document (front) is required." });
        if (!sd.idImageBack) newErrors['secondDriver.idImageBack'] = t({ it: "Documento (retro) obbligatorio.", en: "ID document (back) is required." });
        // 20/09/2026 (direzione): stessa regola del primo conducente — se e'
        // italiano il codice fiscale serve, altrimenti non si chiede.
        if (!senzaCodiceFiscale) {
          if (!sd.cfImage) newErrors['secondDriver.cfImage'] = t({ it: "Codice fiscale (fronte) obbligatorio.", en: "Tax code card (front) is required." });
          if (!sd.cfImageBack) newErrors['secondDriver.cfImageBack'] = t({ it: "Codice fiscale (retro) obbligatorio.", en: "Tax code card (back) is required." });
          if (!String(sd.codiceFiscale || '').trim()) newErrors['secondDriver.codiceFiscale'] = t({ it: "Codice fiscale obbligatorio.", en: "Tax code is required." });
        }
      }
      if (!formData.confirmsDocuments) {
        newErrors.confirmsDocuments = t({ it: "Devi confermare che i documenti sono corretti.", en: "You must confirm that the documents are correct." });
      }
      if (!formData.agreesToTerms) {
        newErrors.agreesToTerms = t({ it: "Devi accettare i termini e le condizioni.", en: "You must accept the terms and conditions." });
      }
      if (!formData.agreesToPrivacy) {
        newErrors.agreesToPrivacy = t({ it: "Devi accettare l'informativa sulla privacy.", en: "You must accept the privacy policy." });
      }
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  /**
   * FIX 3: finalizeBooking is the CANONICAL booking insert path (Stripe/card flow).
   * The credit wallet path in handleSubmit replicates this payload intentionally
   * because it needs atomic RPC. Both paths must stay in sync.
   * TODO: extract buildBookingPayload() helper when wizard is refactored.
   */
  const finalizeBooking = async (paymentIntentId?: string) => {
    if (!user) {
      setErrors(prev => ({ ...prev, form: t({ it: "You must be logged in to book.", en: "You must be logged in to book." }) }));
      setIsProcessing(false);
      return;
    }

    if (!formData.pickupDate || !formData.returnDate) {
      setErrors(prev => ({ ...prev, form: t({ it: "Pickup and return dates are required.", en: "Pickup and return dates are required." }) }));
      setIsProcessing(false);
      return;
    }

    // FIX 4: Re-check availability immediately before insert to close the race window
    // 2026-05-17 BUG FIX: failed-closed. Se checkVehicleAvailability ritorna
    // un sentinel _checkFailed=true (function 500 / timeout / network)
    // BLOCCHIAMO il booking invece di proseguire — altrimenti il cliente
    // poteva prenotare un'auto gia' occupata quando la verifica falliva.
    try {
      const pickupDT = createItalyDateTime(formData.pickupDate, formData.pickupTime).toISOString();
      const dropoffDT = createItalyDateTime(formData.returnDate, formData.returnTime).toISOString();
      const specificId = formData.selectedVehicleId || item.id.replace('car-', '');
      const preInsertConflicts = await checkVehicleAvailability(item.name, pickupDT, dropoffDT, specificId);
      if (preInsertConflicts.length > 0) {
        const first = preInsertConflicts[0] as { _checkFailed?: boolean; availableFrom?: string; _availableFrom?: string }
        if (first?._checkFailed) {
          setErrors(prev => ({ ...prev, form: t({ it: 'Impossibile verificare la disponibilità in questo momento. Riprova fra qualche secondo.', en: 'Unable to check availability right now. Please try again in a few seconds.' }) }));
          setIsProcessing(false);
          return;
        }
        // Check if there's an availableFrom time we can suggest
        const availFrom = first?.availableFrom || first?._availableFrom;
        if (availFrom) {
          const availTime = new Date(availFrom).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' });
          setErrors(prev => ({ ...prev, form: `${t({ it: "Il veicolo non è disponibile a quest'orario. Disponibile dalle", en: 'The vehicle is not available at this time. Available from' })} ${availTime}.` }));
        } else {
          setErrors(prev => ({ ...prev, form: t({ it: 'Il veicolo è stato appena prenotato da un altro utente. Seleziona date diverse.', en: 'The vehicle has just been booked by another user. Please select different dates.' }) }));
        }
        setIsProcessing(false);
        return;
      }
    } catch (e) {
      // Anche un'eccezione qui blocca il booking: meglio errore inviato al
      // cliente che booking-fantasma su auto gia' occupata.
      console.warn('[finalizeBooking] Pre-insert availability re-check failed:', e);
      setErrors(prev => ({ ...prev, form: t({ it: 'Impossibile verificare la disponibilità. Riprova fra qualche secondo.', en: 'Unable to check availability. Please try again in a few seconds.' }) }));
      setIsProcessing(false);
      return;
    }

    try {
      // Upload secure documents or use existing — non-blocking fallback to stored docs
      let licenseImageUrl = null;
      let idImageUrl = null;

      // License Logic
      if (formData.licenseImage) {
        try {
          licenseImageUrl = await uploadToBucket('driver-licenses', user.id, formData.licenseImage, 'license');
        } catch (uploadErr) {
          console.warn('License upload failed, using stored path:', uploadErr);
          licenseImageUrl = hasStoredDocs.licensePath || 'upload_pending';
        }
      } else if (hasStoredDocs.licensePath) {
        licenseImageUrl = hasStoredDocs.licensePath;
      }

      // ID Logic
      if (formData.idImage) {
        try {
        idImageUrl = await uploadToBucket('carta-identita', user.id, formData.idImage, 'id'); // Note: changed bucket from 'driver-ids' to 'carta-identita' to match AdminPage?
        } catch (uploadErr) {
          console.warn('ID upload failed, using stored path:', uploadErr);
          idImageUrl = hasStoredDocs.idPath || 'upload_pending';
        }
      } else if (hasStoredDocs.idPath) {
        idImageUrl = hasStoredDocs.idPath;
      }

      // Retro patente, codice fiscale fronte/retro e retro documento.
      const documentiExtra = await caricaDocumentiExtra(user.id);

      // Fallback? If null, backend might reject or just store null.
      // Validation ensures we have one or the other.

      const { days, hours } = duration;

      console.log('FormData dates:', {
        pickup_date: formData.pickupDate,
        pickup_time: formData.pickupTime,
        dropoff_date: formData.returnDate,
        dropoff_time: formData.returnTime,
      });

      // Ensure dates are valid before creating booking
      if (!formData.pickupDate || !formData.returnDate) {
        throw new Error(t({ it: 'Date non valide. Seleziona le date di ritiro e riconsegna.', en: 'Invalid dates. Please select the pick-up and drop-off dates.' }));
      }

      console.log('DEBUG - Form data before booking:', {
        pickupDate: formData.pickupDate,
        pickupTime: formData.pickupTime,
        returnDate: formData.returnDate,
        returnTime: formData.returnTime
      });

      // Create pickup and dropoff dates in Europe/Rome timezone
      const pickupDateTime = createItalyDateTime(formData.pickupDate, formData.pickupTime);
      const dropoffDateTime = createItalyDateTime(formData.returnDate, formData.returnTime);

      // Resolve customer data with fallback to user object
      const rFirstName = formData.firstName || (user.fullName?.split(' ')[0]) || '';
      const rLastName = formData.lastName || (user.fullName?.split(' ').slice(1).join(' ')) || '';
      const rFullName = `${rFirstName} ${rLastName}`.trim() || user.fullName || 'Cliente';
      const rEmail = formData.email || user.email || '';
      const rPhone = formData.phone || (user as any).phone || '';

      const bookingData = {
        user_id: user.id,
        vehicle_type: item.type || 'car',
        vehicle_name: availableVehicleName || item.name, // Use specific vehicle from group if available
        vehicle_image_url: item.image,
        pickup_date: pickupDateTime.toISOString(),
        dropoff_date: dropoffDateTime.toISOString(),
        pickup_location: formData.pickupLocation,
        dropoff_location: formData.returnLocation,
        delivery_address: formData.deliveryAddress || null,
        // 21/09/2026: `delivery_distance_km` NON esiste nella tabella bookings —
        // PostgREST rifiutava l'INTERA prenotazione con "Could not find the
        // 'delivery_distance_km' column of 'bookings' in the schema cache". I
        // chilometri della consegna viaggiano in booking_details, dove sta gia'
        // il resto dei dati della consegna.
        delivery_fee: deliveryFee || 0, // NOT NULL a database: 0, mai null
        price_total: eurosToCents(grandTotal),
        currency: currency.toUpperCase(),
        status: 'pending',
        payment_status: paymentIntentId || formData.paymentMethod === 'credit' ? 'succeeded' : 'pending',
        payment_method: formData.paymentMethod,
        stripe_payment_intent_id: paymentIntentId || null,
        booked_at: new Date().toISOString(),
        booking_usage_zone: formData.usageZone || null,
        vehicle_id: formData.selectedVehicleId || item.vehicleIds?.[0] || item.id?.replace('car-', '') || null,
        vehicle_plate: (() => {
          // Try selected vehicle first
          if (formData.selectedVehicleId && item.vehicleIds && Array.isArray((item as any).plates)) {
            const idx = item.vehicleIds.indexOf(formData.selectedVehicleId);
            if (idx >= 0 && (item as any).plates[idx]) return (item as any).plates[idx];
          }
          // Fallback: first plate or item-level plate
          if ((item as any).plates?.[0]) return (item as any).plates[0];
          if ((item as any).plate) return (item as any).plate;
          return null;
        })(),
        deposit_amount: getDeposit(),
        // insurance_option stored in booking_details.insuranceOption (not a top-level column)
        customer_name: rFullName,
        customer_email: rEmail,
        customer_phone: rPhone,
        booking_details: {
          dettaglio_prezzo: dettaglioPrezzo,
          ...dettagliPrevendita,
            ...dettagliPromo,
          // I chilometri della consegna stanno qui: in `bookings` non c'e' una
          // colonna per loro (vedi la nota sopra su delivery_distance_km).
          ...(deliveryInfo?.roundTripKm ? { delivery_distance_km: deliveryInfo.roundTripKm } : {}),
          customer: {
            fullName: rFullName,
            firstName: rFirstName,
            lastName: rLastName,
            email: rEmail,
            phone: rPhone,
            birthDate: formData.birthDate,
            age: driverAge,
            codiceFiscale: formData.codiceFiscale,
            sesso: formData.sesso,
            luogoNascita: formData.luogoNascita,
            provinciaNascita: formData.provinciaNascita,
            residenza: formData.residenza,
            licenseNumber: formData.licenseNumber,
            licenseIssueDate: formData.licenseIssueDate,
            licenseYears: licenseYears,
            address: formData.address,
          },
          secondDriver: formData.addSecondDriver ? {
            fullName: `${formData.secondDriver.firstName} ${formData.secondDriver.lastName}`,
            firstName: formData.secondDriver.firstName,
            lastName: formData.secondDriver.lastName,
            email: formData.secondDriver.email,
            phone: formData.secondDriver.phone,
            birthDate: formData.secondDriver.birthDate,
            licenseNumber: formData.secondDriver.licenseNumber,
            licenseIssueDate: formData.secondDriver.licenseIssueDate,
            licenseExpiryDate: formData.secondDriver.licenseExpiryDate,
            countryOfIssue: formData.secondDriver.countryOfIssue,
          } : null,
          duration: `${days} days`,
          insuranceOption: formData.insuranceOption,
          insuranceLabel: (() => { const opts = getInsuranceForVehicle(getVehicleType(item, categoryContext), (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2'); return opts.find(o => o.id === formData.insuranceOption)?.name || ''; })(),
          extras: formData.extras,
          kmPackage: {
            type: includedKm >= 9999 ? 'unlimited' : (formData.kmPackageType === 'unlimited' ? 'unlimited' : 'included'),
            distance: (formData.kmPackageType === 'unlimited' || includedKm >= 9999) ? 'unlimited' : `${includedKm} km`,
            cost: kmPackageCost,
            includedKm: includedKm,
            isPremium: isPremiumVehicle(item.name)
          },
          depositOption: formData.depositOption,
          noDepositSurcharge: noDepositSurcharge,
          ...(formData.depositOption === 'vehicle_deposit' ? {
            vehicleDeposit: {
              targa: vehicleDepositTarga,
              vehicleInfo: vehicleDepositInfo,
              isOwner: vehicleDepositIsOwner,
              ...(!vehicleDepositIsOwner ? { owner: vehicleDepositOwner } : {}),
            }
          } : {}),
          // Tier-based booking fields
          driver_tier: driverTier,
          insurance_cost: insuranceCost,
          second_driver_fee: secondDriverFee,
          lavaggio_fee: lavaggioFee,
          km_cost: kmPackageCost,
          experience_services: formData.selectedExperiences,
          experience_cost: experienceCost,
          dr7_flex: dr7FlexEffective,
          flex_cost: flexCost,
          deposit_surcharge: noDepositSurcharge,
          vehicle_id: formData.selectedVehicleId,
          driverLicenseImage: licenseImageUrl,
          driverIdImage: idImageUrl,
          driverLicenseImageBack: documentiExtra.licenseBack,
          driverIdImageBack: documentiExtra.idBack,
          driverCfImage: documentiExtra.cf,
          driverCfImageBack: documentiExtra.cfBack,
          ...(selectedUpsellWash || selectedUpsellExtras.length > 0 ? { washUpsell: {
            ...(selectedUpsellWash ? {
              serviceId: selectedUpsellWash.id,
              serviceName: selectedUpsellWash.name,
              originalPrice: selectedUpsellWash.price,
              discountedPrice: washUpsellCost,
            } : {}),
            discountPercent: 10,
            customerCarModel: upsellCarInput,
            carCategory: upsellCarCategory,
            ...(upsellTargaResult ? { customerPlate: upsellTargaResult.plate } : {}),
            washUpsellExtras: selectedUpsellExtras.map(svc => ({
              serviceId: svc.id, serviceName: svc.name,
              originalPrice: svc.price, discountedPrice: roundToTwoDecimals(svc.price * 0.90),
            })),
            totalCost: totalWashUpsellCost,
          }} : {}),
        }
      };

      const { data, error } = await supabase.from('bookings').insert(bookingData).select().single();

      if (error) {
        console.error('DB insert error details:', error);
        throw new Error(`DB insert failed: ${error.message}`);
      }

      if (data) {
        // La scheda cliente si completa dal server: solo i campi vuoti,
        // agganciando anche la scheda creata dall'ufficio con la stessa email.
        if (user?.id) void salvaSchedaCliente();

        // Sync cauzione record so the deposit lands in Cauzioni → Da
        // Incassare. Mirrors the wallet path; runs for any non-zero
        // deposit regardless of payment method.
        const insertDeposit = Number(data.deposit_amount || bookingData.deposit_amount || 0);
        if (insertDeposit > 0) {
          fetchWithTimeout(`${FUNCTIONS_BASE}/.netlify/functions/sync-booking-cauzione`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              bookingId: data.id,
              customerId: data.user_id,
              vehicleId: data.vehicle_id,
              returnDate: data.dropoff_date,
              depositAmount: insertDeposit,
              paymentMethod: data.payment_method || bookingData.payment_method || 'carta',
              depositPaid: data.payment_status === 'paid' || data.payment_status === 'succeeded',
              depositStatus: 'da_incassare',
            }),
          }).catch(cauzErr => console.error('[booking] Cauzione sync error:', cauzErr));
        }

        // Send email confirmation
        fetchWithTimeout(`${FUNCTIONS_BASE}/.netlify/functions/send-booking-confirmation`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ booking: data }),
        }).catch(emailError => console.error('Failed to send confirmation email:', emailError));

        // Send WhatsApp notification to admin
        fetchWithTimeout(`${FUNCTIONS_BASE}/.netlify/functions/send-whatsapp-notification`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ booking: data }),
        }).catch(whatsappError => console.error('Failed to send WhatsApp notification:', whatsappError));

        // Send WhatsApp confirmation to CUSTOMER (uses system_messages template)
        const custPhone = formData.phone || data.customer_phone;
        if (custPhone) {
          fetchWithTimeout(`${FUNCTIONS_BASE}/.netlify/functions/send-whatsapp-notification`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ booking: { ...data, payment_status: data.payment_status || 'succeeded' }, customPhone: custPhone }),
          }).catch(e => console.error('Failed to send customer WhatsApp:', e));
        }

        // Note: Google Calendar event is created automatically by send-booking-confirmation function

        // Generate WhatsApp prefilled message for customer
        const bookingId = data.id.substring(0, 8).toUpperCase();
        const vehicleName = data.vehicle_name;
        const pickupDate = new Date(data.pickup_date);
        const dropoffDate = new Date(data.dropoff_date);
        const customerName = `${formData.firstName} ${formData.lastName}`;
        const customerPhone = formData.phone;
        const totalPrice = (data.price_total / 100).toFixed(2);
        const insuranceOption = data.insurance_option || data.booking_details?.insuranceOption || 'Nessuna';

        const whatsappMessage = `Ciao! Ho appena completato una prenotazione sul vostro sito.\n\n` +
          `*Dettagli Prenotazione*\n` +
          `*ID:* DR7-${bookingId}\n` +
          `*Nome:* ${customerName}\n` +
          `*Telefono:* ${customerPhone}\n` +
          `*Veicolo:* ${vehicleName}\n` +
          `*Data Ritiro:* ${pickupDate.toLocaleDateString('it-IT')} alle ${pickupDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}\n` +
          `*Data Riconsegna:* ${dropoffDate.toLocaleDateString('it-IT')} alle ${dropoffDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}\n` +
          `*Luogo Ritiro:* ${data.pickup_location}\n` +
          `*Assicurazione:* ${insuranceOption}\n` +
          (selectedUpsellWash ? `*Lavaggio Auto:* ${selectedUpsellWash.name} (€${washUpsellCost.toFixed(2)}) - ${upsellCarInput}\n` : '') +
          (selectedUpsellExtras.length > 0 ? `*Servizi Aggiuntivi:* ${selectedUpsellExtras.map(s => `${s.name} (€${roundToTwoDecimals(s.price * 0.90).toFixed(2)})`).join(', ')}\n` : '') +
          `*Totale:* €${totalPrice}\n\n` +
          `Grazie!`;

        // WhatsApp sent automatically via Netlify functions — no manual window needed
      }

      // Auto-generate contract + fattura via admin webhook (bypasses auth)
      fetchWithTimeout('https://platform.dr7ai.com/.netlify/functions/post-booking-webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookingId: data.id }),
      }).then(res => res.ok ? console.log('[booking] Contract + fattura webhook OK') : console.error('[booking] Webhook failed:', res.status))
        .catch(e => console.error('[booking] Webhook error:', e));

      // Mark birthday discount code as used
      if (appliedDiscount && data.id) {
        await markDiscountCodeAsUsed(data.id);
      }

      // DR7 Club cashback is granted server-side by nexi-callback.js once
      // the Nexi payment is actually confirmed. Tier-based % is read from
      // Centralina Pro (centralina_pro_config.dr7_club.tiers). Don't
      // duplicate the logic here — premature client-side grant would
      // award cashback for payments that may fail or be abandoned.

      // DR7 Club subscription — activate after card payment (fee is included in total)
      const hasClubSubNexi = formData.extras.some(e => e.startsWith('subscription_'));
      if (hasClubSubNexi && user?.id) {
        const isAnnual = formData.extras.includes('subscription_annual');
        const clubPrice = isAnnual ? clubPlans.annual : clubPlans.monthly;
        const expiresAt = new Date();
        if (isAnnual) expiresAt.setFullYear(expiresAt.getFullYear() + 1);
        else expiresAt.setMonth(expiresAt.getMonth() + 1);
        try {
          await supabase.from('dr7_club_subscriptions').insert({
            user_id: user.id, plan: isAnnual ? 'annual' : 'monthly',
            status: 'active', price: clubPrice,
            started_at: new Date().toISOString(), expires_at: expiresAt.toISOString(),
          });
          // 29/09/2026: il bonus lo accredita il server (una volta per account,
          // solo con DR7 Club attivo), non piu' add_credits dal browser.
          const { data: sessioneClub } = await supabase.auth.getSession();
          await fetch('/.netlify/functions/wallet-bonus-club', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${sessioneClub?.session?.access_token || ''}` },
            body: '{}',
          });
          console.log(`[DR7 Club] Activated after Nexi payment for ${user.email}`);
        } catch (clubErr) {
          console.error('[DR7 Club] Activation error (non-blocking):', clubErr);
        }
      }

      // FIX 2: Invalidate vehicle cache so availability is fresh after booking
      invalidateVehicleCache();

      onBookingComplete(data);
      setIsProcessing(false);

    } catch (e: any) {
      // 07/11/2026: blocco EMTN / prenotazioni sospese = testo per il cliente.
      setErrors(prev => ({ ...prev, form: testoPrenotazioniSospese(e) || `${t({ it: 'Booking failed:', en: 'Booking failed:' })} ${e.message}` }));
      setIsProcessing(false);
    }
  };

  // Validate discount code (supports both birthday codes and marketing codes)
  const validateDiscountCode = async () => {
    if (promoScelta) return;
    if (!discountCode.trim()) {
      setDiscountCodeError(t({ it: 'Inserisci un codice sconto', en: 'Enter a discount code' }));
      return;
    }

    // Check if user is logged in
    if (!user) {
      setDiscountCodeError(t({ it: 'Devi effettuare il login per utilizzare un codice sconto', en: 'You must log in to use a discount code' }));
      return;
    }

    setIsValidatingCode(true);
    setDiscountCodeError(null);

    // Determine service type for scope validation
    let serviceType = 'noleggio';
    if (categoryContext === 'cars') {
      serviceType = 'supercar';
    } else if (categoryContext === 'urban-cars') {
      serviceType = 'utilitarie';
    } else if (categoryContext === 'corporate-fleet') {
      serviceType = 'aziendali';
    }

    try {
      // Call the admin API to validate the code with service context
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (session?.access_token) headers['Authorization'] = `Bearer ${session.access_token}`;
      const response = await fetch('/.netlify/functions/validate-discount-code', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'validate',
          code: discountCode.trim().toUpperCase(),
          serviceType: serviceType,
          // 25/11/2026: categoria vera del veicolo per i codici 'cat:<id>'.
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          vehicleCategory: (item as any).category || '',
          vehicleId: item.id,
          vehicleName: item.name,
          orderTotal: Math.round(finalTotalWithOnlineDiscount * 100)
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

      // Check if rental credit is already used (for birthday codes)
      if (result.code_type === 'birthday' && result.rental_used) {
        setDiscountCodeError(t({ it: 'Il credito noleggio di questo codice è già stato utilizzato', en: 'The rental credit of this code has already been used' }));
        setDiscountCodeValid(false);
        setAppliedDiscount(null);
        return;
      }

      // For birthday codes ONLY: verify the logged-in user matches the code's customer
      // Marketing codes (from admin generator) can be used by anyone
      // Skip check if no customer_email/customer_phone is set on the code (admin didn't restrict it)
      if (result.code_type === 'birthday' && (result.customer_email || result.customer_phone)) {
        const userEmail = user.email?.toLowerCase().trim();
        const userPhone = user.phone?.replace(/[\s\-\+]/g, '');
        const codeCustomerPhone = result.customer_phone?.replace(/[\s\-\+]/g, '');

        // Check if user's email or phone matches the code's customer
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

      // Code is valid - apply the discount
      // Use value_type/value_amount for all codes, with rental_credit as fallback for birthday codes
      let discountAmount = 0;
      let discountType: 'fixed' | 'percentage' | 'rental' = 'fixed';

      if (result.value_type && result.value_amount != null) {
        // Prefer explicit value_type and value_amount (works for all code types).
        // Postgres NUMERIC arrives as string from supabase-js — coerce to Number
        // so the math + the message text both render predictably.
        discountType = result.value_type; // 'fixed' or 'percentage'
        discountAmount = Number(result.value_amount) || 0;
      } else if (result.rental_credit) {
        // Fallback for birthday codes that only have rental_credit
        discountType = 'fixed';
        discountAmount = Number(result.rental_credit) || 0;
      }

      setDiscountCodeValid(true);
      setAppliedDiscount({
        code: result.code,
        amount: discountAmount,
        type: discountType,
        code_type: result.code_type || 'marketing'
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

  // Remove applied discount
  const removeDiscount = () => {
    setDiscountCode('');
    setDiscountCodeValid(false);
    setAppliedDiscount(null);
    setDiscountCodeError(null);
  };

  // Richiesta No Cauzione: parte subito, dal popup o dal riepilogo. Il codice
  // va solo a Valerio; qui il cliente vede che la richiesta e' partita.
  const inviaRichiestaNoCauzione = async () => {
    if (noCauzioneSending || noCauzioneSaved) return;
    setNoCauzioneSending(true);
    try {
      const pDate = formData.pickupDate || new Date().toISOString().split('T')[0];
      const rDate = formData.returnDate || pDate;
      const pTime = formData.pickupTime || '10:30';
      const rTime = formData.returnTime || '09:00';
      const giorno = (ymd: string) => ymd.split('-').reverse().join('/');
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error(t({ it: "Accedi al tuo account per inviare la richiesta.", en: "Sign in to send the request." }));
      }
      // 25/10/2026: la richiesta non crea piu' una prenotazione
      // 'pending' (si annullava da sola dopo un'ora). Nasce un
      // codice che va solo a Valerio: se approva lo gira al
      // cliente, che lo inserisce qui e prenota normalmente.
      // 26/10/2026 (direzione): Valerio deve vedere cosa ha scelto il cliente
      // (assicurazione, pacchetti km, lavaggio, servizi), come nel riepilogo.
      const dettagli: string[] = [];
      const nomeAssicurazione = (() => { const opts = getInsuranceForVehicle(vehicleType, (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2'); return opts.find(o => o.id === formData.insuranceOption)?.name || ''; })();
      if (nomeAssicurazione || insuranceCost > 0) dettagli.push(`Assicurazione: ${nomeAssicurazione || formData.insuranceOption || '—'}${insuranceCost > 0 ? ` (${formatPrice(insuranceCost)})` : ''}`);
      if (formData.kmPackageType === 'unlimited' && kmPackageCost > 0) {
        dettagli.push(`Km illimitati (${formatPrice(kmPackageCost)})`);
      } else {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const rawCat = String((item as any)?.category ?? '').toLowerCase().trim();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const pacchetti = resolvePacchetti(rawCat, (configOverlay as any)?.pacchettiByCategory)
          .map(pkg => ({ pkg, qty: formData.kmPackages?.[pkg.id] || 0 }))
          .filter(x => x.qty > 0);
        const kmPacchetti = pacchetti.reduce((tot, x) => tot + x.pkg.km * x.qty, 0);
        const kmBase = Math.max(0, includedKm - kmPacchetti);
        dettagli.push(`Chilometri: ${kmBase >= 9999 ? 'illimitati inclusi' : `${kmBase} km inclusi`}`);
        for (const { pkg, qty } of pacchetti) dettagli.push(`Pacchetto ${qty > 1 ? `${pkg.label} x ${qty} (${pkg.km * qty} km)` : `${pkg.label} (${pkg.km} km)`}: ${formatPrice(pkg.price * qty)}`);
      }
      if (lavaggioFee > 0) dettagli.push(`Lavaggio: ${formatPrice(lavaggioFee)}`);
      for (const [svcId, qty] of Object.entries(formData.selectedExperiences || {})) {
        if (!qty || qty <= 0) continue;
        const svc = (ACTIVE_EXPERIENCE_SERVICES as Array<{ id: string; name?: string; unit?: string; price?: number }>).find(x => x.id === svcId);
        // 12/11/2026 (direzione): quantita' e prezzo accanto a ogni servizio,
        // come le altre righe. Prima "Bouquet di rose" arrivava senza dire
        // quante rose, e nessun servizio diceva quanto costava. Stesso conto
        // del riepilogo: i servizi a giorno si moltiplicano per i giorni.
        const prezzoUnita = Number(svc?.price) || 0;
        const aGiorno = svc?.unit === 'per_day';
        const giorniServizio = Math.max(1, duration.days);
        const costoRiga = aGiorno ? prezzoUnita * giorniServizio * qty : prezzoUnita * qty;
        const quanti = aGiorno
          ? `x ${qty}, ${giorniServizio} gg a ${formatPrice(prezzoUnita)}/giorno`
          : `x ${qty}${qty > 1 ? ` a ${formatPrice(prezzoUnita)} cad.` : ''}`;
        dettagli.push(`Servizio: ${String(svc?.name || svcId).trim()} ${quanti}: ${formatPrice(costoRiga)}`);
      }
      if (formData.addSecondDriver) dettagli.push('Secondo guidatore');
      const res = await fetch('/.netlify/functions/richiesta-no-cauzione', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({
          nome: `${formData.firstName} ${formData.lastName}`.trim(),
          telefono: formData.phone,
          veicolo: item?.name || '',
          ritiro: `${giorno(pDate)} ${pTime}`,
          riconsegna: `${giorno(rDate)} ${rTime}`,
          totale: grandTotal,
          supplementoGiorno: ACTIVE_NO_DEPOSIT_SURCHARGE,
          // 12/11/2026: a Valerio arrivava "€50/giorno" per un cliente di
          // Fascia B (75). Quando la fascia non viene ancora dai documenti il
          // prezzo e' quello della fascia dichiarata, o della A se non se ne
          // sa nulla: ora il messaggio lo dice e riporta entrambe le cifre.
          fascia: driverTier === 'TIER_1' ? 'B' : driverTier === 'TIER_2' ? 'A' : '',
          fasciaOrigine: driverTierInfo?.tier ? 'documenti' : fasciaDichiarata ? 'dichiarata' : 'ignota',
          supplementoFasciaA: supplementoNoCauzionePerFascia('TIER_2'),
          supplementoFasciaB: supplementoNoCauzionePerFascia('TIER_1'),
          dettagli,
        }),
      });
      const esitoRichiesta = await res.json().catch(() => ({}));
      if (!res.ok || !esitoRichiesta.ok) {
        throw new Error(esitoRichiesta.error || t({ it: "Richiesta non inviata, riprova più tardi.", en: "Request not sent, please try again later." }));
      }
      if (user?.id) void salvaSchedaCliente();

      // 12/11/2026 (direzione): la richiesta deve comparire anche nel
      // gestionale, tab Preventivi > Dal sito, dove si apre, si modifica e si
      // accetta. Dal 25/10 partiva solo il WhatsApp. Gli avvisi li ha gia'
      // mandati la richiesta qui sopra: il preventivo nasce in silenzio. Se
      // manca l'assicurazione (richiesta dal popup prima delle opzioni) il
      // gestionale lo rifiuterebbe: in quel caso resta il solo WhatsApp.
      if (item && formData.insuranceOption && formData.pickupDate && formData.returnDate) {
        try {
          await fetch('/.netlify/functions/create-website-preventivo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
            body: JSON.stringify({ ...costruisciPreventivo(true), senza_avvisi: true }),
          });
        } catch (e) {
          console.error('[no-cauzione] preventivo non creato (non bloccante):', e);
        }
      }

      // Send confirmation to customer
      const customerPhone = formData.phone?.replace(/[\s\-\+()]/g, '') || '';
      if (customerPhone) {
        // 23/09/2026 (direzione): il messaggio al cliente si
        // riscrive da Sito > Testi. Parte uguale nelle due lingue
        // (com'era: sempre in italiano); {nome} lo riempie il form.
        const customerMsg = t({
          it: "Gentile {nome},\n\nabbiamo ricevuto la sua richiesta per la formula senza cauzione.\n\nIl nostro team sta effettuando una verifica rapida per confermarne l'idoneità.\n\nRiceverà a breve un aggiornamento con l'esito e, in caso di approvazione, un codice da inserire sul sito nella scelta \"No Cauzione\" per completare la prenotazione.\n\nRestiamo a disposizione.\n\nCordiali saluti,\nDR7",
          en: "Gentile {nome},\n\nabbiamo ricevuto la sua richiesta per la formula senza cauzione.\n\nIl nostro team sta effettuando una verifica rapida per confermarne l'idoneità.\n\nRiceverà a breve un aggiornamento con l'esito e, in caso di approvazione, un codice da inserire sul sito nella scelta \"No Cauzione\" per completare la prenotazione.\n\nRestiamo a disposizione.\n\nCordiali saluti,\nDR7",
        }).split('{nome}').join(formData.firstName || '');
        await fetch('/.netlify/functions/send-whatsapp-notification', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ customMessage: customerMsg, customPhone: customerPhone }),
        }).catch(() => {});
      }

      setNoCauzioneSaved(true);
    } catch (err: any) {
      setPaymentError(testoPrenotazioniSospese(err) || err.message || t({ it: 'Errore salvataggio preventivo', en: 'Error saving the quote' }));
    } finally {
      setNoCauzioneSending(false);
    }
  };

  // Codice No Cauzione ricevuto da Valerio: verificato dal server, legato
  // all'account. Valido -> si sceglie No Cauzione e si paga normalmente.
  const verificaCodiceNoCauzione = async () => {
    const codice = codiceNcInput.trim();
    if (!codice) { setCodiceNcErrore(t({ it: 'Inserisci il codice.', en: 'Enter the code.' })); return; }
    setCodiceNcVerifica(true);
    setCodiceNcErrore(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session?.access_token) { setCodiceNcErrore(t({ it: 'Accedi al tuo account per usare il codice.', en: 'Sign in to use the code.' })); return; }
      const res = await fetch('/.netlify/functions/verifica-codice-no-cauzione', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ codice, action: 'verifica' }),
      });
      const esito = await res.json().catch(() => ({}));
      if (!esito.ok) { setCodiceNcErrore(esito.errore || t({ it: 'Codice non valido.', en: 'Invalid code.' })); return; }
      setNoCauzioneCodice(esito.codice || codice.toUpperCase());
      setNoCauzioneRequested(false);
      setFormData(prev => ({ ...prev, depositOption: 'no_deposit' }));
      setShowNoCauzionePopup(false);
    } catch {
      setCodiceNcErrore(t({ it: 'Codice non verificabile in questo momento.', en: 'Code cannot be checked right now.' }));
    } finally {
      setCodiceNcVerifica(false);
    }
  };

  // Mark discount code as used after successful booking
  const markDiscountCodeAsUsed = async (bookingId: string) => {
    if (!appliedDiscount?.code) return;

    // Determine service type
    let serviceType = 'noleggio';
    if (categoryContext === 'cars') {
      serviceType = 'supercar';
    } else if (categoryContext === 'urban-cars') {
      serviceType = 'utilitarie';
    }

    try {
      const { data: { session } } = await supabase.auth.getSession();
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (session?.access_token) headers['Authorization'] = `Bearer ${session.access_token}`;
      await fetch('/.netlify/functions/validate-discount-code', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: 'apply_rental',
          code: appliedDiscount.code,
          booking_id: bookingId,
          service_type: serviceType
        })
      });
      console.log('Discount code marked as used:', appliedDiscount.code);
    } catch (error) {
      console.error('Error marking discount code as used:', error);
    }
  };

  // Il preventivo cosi' come lo legge il gestionale (tab Preventivi). Lo usano
  // "Salva preventivo" e, dal 12/11/2026, la richiesta No Cauzione.
  const costruisciPreventivo = (richiestaNoCauzione: boolean) => {
      const pickupISO = `${formData.pickupDate}T${formData.pickupTime || '10:30'}:00`;
      const dropoffISO = `${formData.returnDate}T${formData.returnTime || '09:00'}:00`;

      const resolvedVehicleId = formData.selectedVehicleId || item.vehicleIds?.[0] || item.id.replace('car-', '');
      // Risolvi label assicurazione al salvataggio cosi' MyPreventivi
      // non deve piu' indovinarla via overlay (e funziona anche per categorie
      // custom).
      const insOptId = formData.insuranceOption
      const insLabel = (() => {
        const vType = getVehicleType(item, categoryContext)
        const activeTier = (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2'
        const opts = getInsuranceForVehicle(vType, activeTier)
        return opts.find((o: { id?: string; name?: string }) => o.id === insOptId)?.name || ''
      })()
      return {
        vehicle_id: resolvedVehicleId,
        vehicle_name: item.name,
        vehicle_plate: (item as any).plate || '',
        vehicle_category: (item as any).category || 'exotic',
        pickup_date: pickupISO,
        dropoff_date: dropoffISO,
        rental_days: duration.days,
        pickup_location: formData.pickupLocation || 'dr7_office',
        dropoff_location: formData.returnLocation || formData.pickupLocation || 'dr7_office',
        base_daily_rate: effectivePricePerDay,
        insurance_option: insOptId,
        insurance_label: insLabel,
        insurance_daily_price: insuranceCost / Math.max(duration.days, 1),
        insurance_total: insuranceCost,
        km_limit: (() => {
          // When customer picked the "unlimited" option, store the canonical sentinel
          // so admin summary and edit modal both agree.
          if (formData.kmPackageType === 'unlimited') return 'Illimitati';
          // 2026-05-21 BUG FIX: includedKm gia' INCLUDE pkgKmTotal (cfr.
          // pricing useMemo line ~1945: calculatedIncludedKm = base + pkgKmTotal).
          // Prima qui sommavamo i pacchetti UN'ALTRA VOLTA → km_limit
          // doppio-conteggiato (Massimo: includedKm=300=100+200 day 2, +200
          // extra dei pacchetti = 500 salvato invece di 300 reale).
          // Adesso usiamo direttamente includedKm che riflette gia' il
          // recap "Totale KM" visibile al cliente.
          return Number(formData.kmLimit) || Number(includedKm) || 0;
        })(),
        unlimited_km: formData.kmPackageType === 'unlimited',
        km_overage_fee: ACTIVE_SFORO_PER_KM,
        unlimited_km_daily: formData.kmPackageType === 'unlimited' ? (kmPackageCost / Math.max(duration.days, 1)) : 0,
        unlimited_km_total: formData.kmPackageType === 'unlimited' ? kmPackageCost : 0,
        // 2026-05-16: Pacchetti KM acquistati (lista cumulativa).
        // Persistito su booking_details così contratto + fattura + email
        // hanno l'elenco completo. Backward-compat: se UN solo pacchetto
        // selezionato, popoliamo anche `km_package` (singolare) col primo
        // elemento per i lettori che leggevano il vecchio campo.
        km_packages: (() => {
          if (!formData.kmPackages || Object.keys(formData.kmPackages).length === 0) return []
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const rawCat = String(((item as any).category ?? '')).toLowerCase().trim()
          const pkgs = resolvePacchetti(rawCat, configOverlay?.pacchettiByCategory)
          const out: Array<{ id: string; label: string; km: number; sconto_pct: number; price: number; quantity: number; total_km: number; total_price: number }> = []
          for (const pkg of pkgs) {
            const qty = formData.kmPackages?.[pkg.id] || 0
            if (qty <= 0) continue
            const cap = pkg.is_quantity_buyable ? Math.max(1, Number(pkg.max_quantity) || 2) : 1
            const q = Math.max(0, Math.min(cap, qty))
            if (q > 0) {
              out.push({
                id: pkg.id,
                label: pkg.label,
                km: pkg.km,
                sconto_pct: pkg.sconto_pct,
                price: pkg.price,
                quantity: q,
                total_km: pkg.km * q,
                total_price: Math.round(pkg.price * q * 100) / 100,
              })
            }
          }
          return out
        })(),
        // Backward-compat field (singolare): primo pacchetto selezionato,
        // o null se nessuno/multipli.
        km_package: (() => {
          const list = formData.kmPackages
          if (!list) return null
          const ids = Object.keys(list).filter(id => (list[id] || 0) > 0)
          if (ids.length !== 1) return null
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const rawCat = String(((item as any).category ?? '')).toLowerCase().trim()
          const pkgs = resolvePacchetti(rawCat, configOverlay?.pacchettiByCategory)
          const found = pkgs.find(p => p.id === ids[0])
          if (!found) return null
          const qty = list[ids[0]]
          return {
            id: found.id, label: found.label, km: found.km, sconto_pct: found.sconto_pct,
            price: found.price, quantity: qty, total_km: found.km * qty, total_price: Math.round(found.price * qty * 100) / 100,
          }
        })(),
        second_driver_daily: secondDriverFee / Math.max(duration.days, 1),
        second_driver_total: secondDriverFee,
        no_cauzione_daily: richiestaNoCauzione ? ACTIVE_NO_DEPOSIT_SURCHARGE : noDepositSurcharge,
        no_cauzione_total: richiestaNoCauzione ? ACTIVE_NO_DEPOSIT_SURCHARGE * Math.max(1, duration.days) : noDepositSurcharge * duration.days,
        lavaggio_fee: lavaggioFee,
        delivery_fee: deliveryFee || 0, // NOT NULL: mai undefined/null
        pickup_fee: pickupFee,
        subtotal: grandTotal,
        sconto: membershipDiscount,
        sconto_note: membershipTier ? `Sconto ${membershipTier}` : '',
        total_final: grandTotal,
        deposit_amount: getDeposit(),
        driver_tier: driverTier || 'TIER_2',
        customer_name: `${formData.firstName} ${formData.lastName}`.trim(),
        customer_phone: formData.phone,
        extras_detail: {
          // 12/11/2026: qui si leggeva `formData.experienceServices`, che non
          // esiste: i servizi scelti (bouquet, casco...) non arrivavano mai nel
          // preventivo del gestionale.
          experience_services: formData.selectedExperiences,
          flex: formData.dr7Flex,
          wash_upsell: formData.washUpsellAccepted,
          // Salviamo la scelta esatta dei pacchetti km (es. Pacchetto 300 km)
          // cosi' su Prenota Ora il wizard la ripristina E l'admin la vede
          // nella legenda del preventivo. Snake_case per essere consistenti
          // con il resto dello schema admin (extras.km_packages e' la chiave
          // letta da PreventiviTab + dai template Pro {km_package}).
          km_package_type: formData.kmPackageType,
          km_packages: formData.kmPackages,
          // Alias camelCase per backwards compat — i preventivi vecchi salvati
          // con questi nomi continuano a essere letti.
          kmPackageType: formData.kmPackageType,
          kmPackages: formData.kmPackages,
        },
        notes: (richiestaNoCauzione || noCauzioneRequested) ? 'Richiesta formula senza cauzione' : '',
        no_cauzione_request: richiestaNoCauzione || (noCauzioneRequested && formData.depositOption === 'no_deposit'),
      };
  };

  // ── SAVE PREVENTIVO (quote) instead of booking ──
  const handleSavePreventivo = async () => {
    if (!user || !item || isSavingPreventivo) return;
    // Guard: bloccare il save se nessuna assicurazione e' selezionata
    // (cosi' non finisce nessun preventivo con "N/A" salvato). Il wizard
    // parte senza assicurazione: la prima valida arriva dalla Centralina Pro
    // appena si conosce la categoria del veicolo.
    if (!formData.insuranceOption) {
      alert(t({ it: "Seleziona un'assicurazione prima di salvare il preventivo.", en: "Select an insurance option before saving the quote." }));
      return;
    }
    setIsSavingPreventivo(true);
    try {
      const payload = costruisciPreventivo(false);

      // 2026-05-21: in edit mode, tell the backend to UPDATE the existing
      // preventivo instead of creating a new one. replacePreventivoId is
      // honored only if the row is owned by the current user AND not yet
      // converted to a booking (server-side checks).
      const payloadWithReplace = (initialSearchDates?.editMode && initialSearchDates?.preventivoId)
        ? { ...payload, replacePreventivoId: initialSearchDates.preventivoId }
        : payload;

      const res = await fetch('/.netlify/functions/create-website-preventivo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${(await supabase.auth.getSession()).data.session?.access_token}`,
        },
        body: JSON.stringify(payloadWithReplace),
      });

      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error || t({ it: 'Errore salvataggio preventivo', en: 'Error saving the quote' }));
      }

      setPreventivoSaved(true);
    } catch (err: any) {
      console.error('Preventivo save error:', err);
      alert(t({ it: 'Errore: ', en: 'Error: ' }) + (err.message || t({ it: 'Riprova', en: 'Please try again' })));
    } finally {
      setIsSavingPreventivo(false);
    }
  };

  // `alCarrello`: stesso identico percorso di una conferma normale
  // (validazioni, disponibilita', documenti, calcolo prezzo), ma alla fine il
  // noleggio viene messo nel carrello invece che pagato. Il metodo e' sempre
  // carta: chi mette da parte paga dopo, insieme al resto.
  const handleSubmit = async (e: React.FormEvent, opzioni?: { alCarrello?: boolean }) => {
    e.preventDefault();
    setPaymentError(null);
    if (!statoServizi.prenotazioni.attiva) {
      setPaymentError(statoServizi.prenotazioni.messaggio || t({ it: "Prenotazioni online momentaneamente sospese.", en: "Online bookings are temporarily suspended." }));
      return;
    }
    // Promozione non valida per queste date / questo veicolo: il database la
    // rifiuterebbe comunque, meglio dirlo prima di aprire il pagamento.
    if (promoScelta && (promoErrore || promoInVerifica || promoGiorni <= 0)) {
      setPaymentError(promoErrore || t({ it: 'Attendi il controllo della promozione.', en: 'Please wait for the promotion check.' }));
      return;
    }
    console.log("handleSubmit called", { paymentMethod: formData.paymentMethod, step, userId: user?.id });
    // 26/10/2026: nessuna prenotazione senza cauzione senza codice verificato,
    // da qualunque passo si arrivi al pagamento.
    if (formData.depositOption === 'no_deposit' && !isLoyalCustomer && !noCauzioneCodice) {
      setPaymentError(t({ it: "Per prenotare senza cauzione serve il codice No Cauzione ricevuto dal team DR7.", en: "To book with no deposit you need the No-Deposit code from the DR7 team." }));
      setShowNoCauzionePopup(true);
      return;
    }
    // 26/11/2026: cauzione mai scelta (o azzerata da un cambio di fascia):
    // si torna alle opzioni, nessun pagamento parte.
    if (cauzioneDaScegliere()) {
      setErrors(prev => ({ ...prev, depositOption: t({ it: "Seleziona un'opzione per la cauzione.", en: "Select a deposit option." }) }));
      setPaymentError(t({ it: "Scegli la cauzione prima di pagare: le opzioni sono state aggiornate in base alla tua patente.", en: "Choose the deposit before paying: the options were updated based on your driving licence." }));
      setStep(1);
      return;
    }
    if (!validateStep() || !item) return;

    // Ref-based guard: prevents double-tap/double-click even if state hasn't updated yet
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsProcessing(true);

    // Safety timeout: auto-reset after 120 seconds (enough for slow networks + Nexi redirect)
    const safetyTimer = setTimeout(() => {
      isSubmittingRef.current = false;
      setIsProcessing(false);
      setPaymentError(t({ it: "Timeout — riprova il pagamento.", en: "Timeout — please retry the payment." }));
    }, 120000);

    try {

    // Normalize paymentMethod — guard against null/undefined/unsupported values
    // Default declared in formData initializer is 'nexi'; fallback to it if corrupted
    const SUPPORTED_PAYMENT_METHODS = ['credit', 'nexi'] as const;
    type SupportedPaymentMethod = typeof SUPPORTED_PAYMENT_METHODS[number];
    const rawPaymentMethod = formData.paymentMethod;
    const normalizedPaymentMethod: SupportedPaymentMethod = opzioni?.alCarrello
      ? 'nexi'
      : SUPPORTED_PAYMENT_METHODS.includes(rawPaymentMethod as SupportedPaymentMethod)
        ? (rawPaymentMethod as SupportedPaymentMethod)
        : 'nexi';

    if (!SUPPORTED_PAYMENT_METHODS.includes(rawPaymentMethod as SupportedPaymentMethod)) {
      console.warn('[handleSubmit] paymentMethod non supportato:', rawPaymentMethod, '— fallback a nexi');
    }

    // SAFETY NET: Re-validate critical customer fields before ANY booking
    const customerName = `${formData.firstName} ${formData.lastName}`.trim();
    if (!customerName || !formData.firstName.trim() || !formData.lastName.trim()) {
      clearTimeout(safetyTimer);
      setPaymentError(t({ it: "Nome e cognome sono obbligatori. Torna allo Step 2 e compila i campi.", en: "First and last name are required. Go back to Step 2 and fill in the fields." }));
      isSubmittingRef.current = false;
      setIsProcessing(false);
      return;
    }
    if (!formData.email.trim()) {
      clearTimeout(safetyTimer);
      setPaymentError(t({ it: "Email obbligatoria. Torna allo Step 2 e compila il campo.", en: "Email is required. Go back to Step 2 and fill in the field." }));
      isSubmittingRef.current = false;
      setIsProcessing(false);
      return;
    }

    // CRITICAL: block booking if Centralina config hasn't loaded.
    // Without tierPricing, extras (km illimitati, secondo guidatore, lavaggio)
    // silently fall back to €0 → sotto-prezzo del booking. Meglio bloccare
    // che fatturare meno.
    if (!configOverlay?.tierPricing) {
      clearTimeout(safetyTimer);
      setPaymentError(t({ it: "Configurazione prezzi non ancora caricata. Ricarica la pagina e riprova.", en: "Pricing configuration not loaded yet. Reload the page and try again." }));
      console.error('[handleSubmit] BLOCKED: configOverlay.tierPricing missing — refuse to book to avoid underpricing');
      isSubmittingRef.current = false;
      setIsProcessing(false);
      return;
    }

    // Credit wallet requires login
    if (normalizedPaymentMethod === 'credit' && !user?.id) {
      clearTimeout(safetyTimer);
      setPaymentError(t({ it: 'Devi effettuare il login per procedere.', en: 'You must log in to continue.' }));
      isSubmittingRef.current = false;
      setIsProcessing(false);
      return;
    }

    // Check sufficient balance only for credit wallet payments
    // Note: DR7 Club subscription is NOT included in grandTotal — it's charged separately
    if (normalizedPaymentMethod === 'credit') {
      const hasBalance = await hasSufficientBalance(user.id, grandTotal, 'car_rental', (item as any).category || null);
      if (!hasBalance) {
        clearTimeout(safetyTimer);
        setPaymentError(`${t({ it: 'Credito insufficiente. Saldo attuale:', en: 'Insufficient credit. Current balance:' })} €${creditBalance.toFixed(2)}, ${t({ it: 'Richiesto:', en: 'Required:' })} €${grandTotal.toFixed(2)}`);
        isSubmittingRef.current = false;
        setIsProcessing(false);
        return;
      }
    }

    if (normalizedPaymentMethod === 'credit') {
      try {
        // 0. Ensure vehicle ID and plate are resolved
        if (!formData.selectedVehicleId && item.vehicleIds?.length) {
          setFormData(prev => ({ ...prev, selectedVehicleId: item.vehicleIds![0] }));
          formData.selectedVehicleId = item.vehicleIds[0];
        }

        // 1. Prepare Documents (Upload if needed — non-blocking fallback)
        let licenseImageUrl = null;
        let idImageUrl = null;

        if (formData.licenseImage) {
          try { licenseImageUrl = await uploadToBucket('driver-licenses', user.id, formData.licenseImage, 'license'); }
          catch { licenseImageUrl = hasStoredDocs.licensePath || 'upload_pending'; }
        } else if (hasStoredDocs.licensePath) {
          licenseImageUrl = hasStoredDocs.licensePath;
        }

        if (formData.idImage) {
          try { idImageUrl = await uploadToBucket('carta-identita', user.id, formData.idImage, 'id'); }
          catch { idImageUrl = hasStoredDocs.idPath || 'upload_pending'; }
        } else if (hasStoredDocs.idPath) {
          idImageUrl = hasStoredDocs.idPath;
        }

        const documentiExtra = await caricaDocumentiExtra(user.id);

        // 2. Prepare Payload (Replicating finalizeBooking logic)
        const pickupDateTime = createItalyDateTime(formData.pickupDate, formData.pickupTime);
        const dropoffDateTime = createItalyDateTime(formData.returnDate, formData.returnTime);
        const { days } = duration;

        const bookingPayload = {
          user_id: user.id,
          vehicle_type: item.type || 'car',
          vehicle_name: availableVehicleName || item.name,
          vehicle_image_url: item.image,
          pickup_date: pickupDateTime.toISOString(),
          dropoff_date: dropoffDateTime.toISOString(),
          pickup_location: formData.pickupLocation,
          dropoff_location: formData.returnLocation,
          delivery_address: formData.deliveryAddress || null,
          delivery_fee: deliveryFee || 0, // NOT NULL a database: 0, mai null
          price_total: eurosToCents(grandTotal),
          currency: currency.toUpperCase(),
          booking_source: 'website',
          customer_name: `${formData.firstName} ${formData.lastName}`,
          customer_email: formData.email,
          customer_phone: formData.phone,
          deposit_amount: getDeposit(),
          vehicle_id: formData.selectedVehicleId || item.vehicleIds?.[0] || item.id?.replace('car-', '') || null,
          vehicle_plate: (() => {
          const vid = formData.selectedVehicleId || item.vehicleIds?.[0] || '';
          if (!vid || !item.vehicleIds || !Array.isArray((item as any).plates)) return (item as any).plates?.[0] || null;
          const idx = item.vehicleIds.indexOf(vid);
          return idx >= 0 ? (item as any).plates[idx] || null : (item as any).plates?.[0] || null;
        })(),
          service_type: 'car_rental',
          booking_usage_zone: formData.usageZone || null,
          booking_details: {
            dettaglio_prezzo: dettaglioPrezzo,
            ...dettagliPrevendita,
            ...dettagliPromo,
            customer: {
              fullName: `${formData.firstName} ${formData.lastName}`,
              firstName: formData.firstName,
              lastName: formData.lastName,
              email: formData.email,
              phone: formData.phone,
              birthDate: formData.birthDate,
              age: driverAge,
              codiceFiscale: formData.codiceFiscale,
              residenza: formData.residenza,
              licenseNumber: formData.licenseNumber,
              licenseIssueDate: formData.licenseIssueDate,
              licenseYears: licenseYears,
              address: formData.address,
              },
            secondDriver: formData.addSecondDriver ? {
              fullName: `${formData.secondDriver.firstName} ${formData.secondDriver.lastName}`,
              firstName: formData.secondDriver.firstName,
              lastName: formData.secondDriver.lastName,
              email: formData.secondDriver.email,
              phone: formData.secondDriver.phone,
              birthDate: formData.secondDriver.birthDate,
              licenseNumber: formData.secondDriver.licenseNumber,
              licenseIssueDate: formData.secondDriver.licenseIssueDate,
              licenseExpiryDate: formData.secondDriver.licenseExpiryDate,
              countryOfIssue: formData.secondDriver.countryOfIssue,
            } : null,
            duration: `${days} days`,
            insuranceOption: formData.insuranceOption,
            insuranceLabel: (() => { const opts = getInsuranceForVehicle(getVehicleType(item, categoryContext), (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2'); return opts.find(o => o.id === formData.insuranceOption)?.name || ''; })(),
            extras: formData.extras,
            kmPackage: {
              type: (formData.kmPackageType === 'unlimited' || includedKm >= 9999) ? 'unlimited' : 'included',
              distance: (formData.kmPackageType === 'unlimited' || includedKm >= 9999) ? 'unlimited' : `${includedKm} km`,
              cost: kmPackageCost,
              includedKm: includedKm,
              isPremium: isPremiumVehicle(item.name)
            },
            depositOption: formData.depositOption,
            ...(noCauzioneCodice && formData.depositOption === 'no_deposit' ? { no_cauzione_codice: noCauzioneCodice } : {}),
            noDepositSurcharge: noDepositSurcharge,
            driver_tier: driverTier,
            insurance_cost: insuranceCost,
            second_driver_fee: secondDriverFee,
            lavaggio_fee: lavaggioFee,
            km_cost: kmPackageCost,
            experience_services: formData.selectedExperiences,
            experience_cost: experienceCost,
            dr7_flex: dr7FlexEffective,
            flex_cost: flexCost,
            driverLicenseImage: licenseImageUrl,
            driverLicenseImageBack: documentiExtra.licenseBack,
            driverIdImageBack: documentiExtra.idBack,
            driverCfImage: documentiExtra.cf,
            driverCfImageBack: documentiExtra.cfBack,
            driverIdImage: idImageUrl,
            ...(selectedUpsellWash || selectedUpsellExtras.length > 0 ? { washUpsell: {
              ...(selectedUpsellWash ? {
                serviceId: selectedUpsellWash.id,
                serviceName: selectedUpsellWash.name,
                originalPrice: selectedUpsellWash.price,
                discountedPrice: washUpsellCost,
              } : {}),
              discountPercent: 10,
              customerCarModel: upsellCarInput,
              carCategory: upsellCarCategory,
              washUpsellExtras: selectedUpsellExtras.map(svc => ({
                serviceId: svc.id, serviceName: svc.name,
                originalPrice: svc.price, discountedPrice: roundToTwoDecimals(svc.price * 0.90),
              })),
              totalCost: totalWashUpsellCost,
            }} : {}),
          }
        };

        // 3. Call Atomic RPC
        console.log("Starting credit booking RPC call...", { user: user.id, amount: Math.round(grandTotal * 100), vehicle: item.name });
        const { data, error } = await supabase.rpc('book_with_credits', {
          p_user_id: user.id,
          p_amount_cents: eurosToCents(grandTotal),
          p_vehicle_name: item.name,
          p_booking_payload: bookingPayload
        });
        console.log("RPC returned:", { data, error });

        if (error) {
          console.error("RPC Error:", error);
          setPaymentError(error.message);
          setIsProcessing(false);
          // Attempt Refund logic if needed? 
          // RPC handles rollback internally, so no manual refund needed!
          return;
        }

        if (data && data.success) {
          console.log("Booking successful! Payload:", data);
          // 4. Success Notifications
          // We need a 'full' booking object for the notification functions, similar to what 'insert' returns.
          // The RPC returns { success: true, booking_id: '...', new_balance: ... }
          // We can reconstruct the necessary fields or better yet, fetch the booking?
          // Fetching adds latency but ensures accuracy.
          // OR we just use the payload + id.

          const bookingData = {
            id: data.booking_id,
            created_at: new Date().toISOString(),
            ...bookingPayload,
            booking_details: bookingPayload.booking_details, // ensure accessible
            // Flat fields for notification scripts might be expected
            pickup_location: bookingPayload.pickup_location,
            vehicle_name: bookingPayload.vehicle_name,
            price_total: bookingPayload.price_total,
            pickup_date: bookingPayload.pickup_date,
            dropoff_date: bookingPayload.dropoff_date
          };

          // Construct the full booking object with the ID from RPC
          const finalBookingData = {
            ...bookingPayload,
            id: data.booking_id, // Important: Use ID from RPC response
            created_at: new Date().toISOString(),
            status: 'confirmed',
            payment_status: 'succeeded'
          };

          console.log("Calling onBookingComplete...", finalBookingData);

          if (user?.id) void salvaSchedaCliente();

          // Sync cauzione record so the deposit lands in Cauzioni → Da
          // Incassare. Wallet bookings still need a cauzione tracked for
          // the return-of-vehicle flow even though the rental itself
          // was paid from credits.
          const walletDeposit = Number(bookingPayload.deposit_amount || 0);
          if (walletDeposit > 0) {
            fetch(`${FUNCTIONS_BASE}/.netlify/functions/sync-booking-cauzione`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                bookingId: data.booking_id,
                customerId: bookingPayload.user_id,
                vehicleId: bookingPayload.vehicle_id,
                returnDate: bookingPayload.dropoff_date,
                depositAmount: walletDeposit,
                paymentMethod: 'credit_wallet',
                depositPaid: false,
                depositStatus: 'da_incassare',
              }),
            }).catch(e => console.error('[credit-booking] Cauzione sync error:', e));
          }

          // Fire-and-forget notifications (no abort signal — page may navigate away)
          fetch(`${FUNCTIONS_BASE}/.netlify/functions/send-booking-confirmation`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ booking: finalBookingData }),
          }).catch(e => console.error('Email error', e));

          fetch(`${FUNCTIONS_BASE}/.netlify/functions/send-whatsapp-notification`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ booking: finalBookingData }),
          }).catch(e => console.error('WhatsApp admin error', e));

          const custPhone = formData.phone?.replace(/[\s\-\+()]/g, '') || '';
          if (custPhone) {
            fetch(`${FUNCTIONS_BASE}/.netlify/functions/send-whatsapp-notification`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ booking: finalBookingData, customPhone: custPhone }),
            }).catch(e => console.error('WhatsApp customer error', e));
          }

          fetch('https://platform.dr7ai.com/.netlify/functions/post-booking-webhook', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ bookingId: data.booking_id }),
          }).then(res => res.ok ? console.log('[credit-booking] Webhook OK') : console.error('[credit-booking] Webhook failed:', res.status))
            .catch(e => console.error('[credit-booking] Webhook error:', e));

          // NB: no cashback on wallet-credit bookings — cashback is card-only.

          // DR7 Club subscription — activate + send payment link
          const hasClubSub = formData.extras.some(e => e.startsWith('subscription_'));
          if (hasClubSub && user?.id) {
            const isAnnual = formData.extras.includes('subscription_annual');
            const clubPrice = isAnnual ? clubPlans.annual : clubPlans.monthly;
            const clubLabel = isAnnual ? 'DR7 Club Annuale' : 'DR7 Club Mensile';
            const expiresAt = new Date();
            if (isAnnual) expiresAt.setFullYear(expiresAt.getFullYear() + 1);
            else expiresAt.setMonth(expiresAt.getMonth() + 1);
            try {
              // Activate subscription
              await supabase.from('dr7_club_subscriptions').insert({
                user_id: user.id, plan: isAnnual ? 'annual' : 'monthly',
                status: 'active', price: clubPrice,
                started_at: new Date().toISOString(), expires_at: expiresAt.toISOString(),
              });
              // Signup bonus €10
              // 29/09/2026: il bonus lo accredita il server (una volta per account,
              // solo con DR7 Club attivo), non piu' add_credits dal browser.
              const { data: sessioneClub2 } = await supabase.auth.getSession();
              await fetch('/.netlify/functions/wallet-bonus-club', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${sessioneClub2?.session?.access_token || ''}` },
                body: '{}',
              });
              // Send Nexi payment link for the Club fee
              await fetch('https://platform.dr7ai.com/.netlify/functions/nexi-pay-by-link', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  amount: clubPrice,
                  description: `${clubLabel} — ${formData.firstName} ${formData.lastName}`,
                  customerEmail: user.email || formData.email,
                  expirationHours: 48,
                }),
              });
              console.log(`[DR7 Club] Activated + Nexi link sent for ${user.email}`);
            } catch (clubErr) {
              console.error('[DR7 Club] Activation error (non-blocking):', clubErr);
            }
          }

          // Mark birthday discount code as used
          if (appliedDiscount) {
            try {
              await markDiscountCodeAsUsed(data.booking_id);
            } catch (discountErr) {
              console.error('Failed to mark discount code as used:', discountErr);
            }
          }

          // FIX 2: Invalidate vehicle cache after successful booking
          invalidateVehicleCache();
          // Completed - Pass the full object with ID so UI can redirect
          onBookingComplete(finalBookingData);

          // WhatsApp Customer Message
          const bookingId = data.booking_id.substring(0, 8).toUpperCase();
          const customerName = `${formData.firstName} ${formData.lastName}`;
          const customerPhone = formData.phone;
          const totalPrice = grandTotal.toFixed(2);

          const whatsappMessage = `Ciao! Ho appena completato una prenotazione con Credito DR7.\n\n` +
            `*Dettagli Prenotazione*\n` +
            `*ID:* DR7-${bookingId}\n` +
            `*Nome:* ${customerName}\n` +
            `*Telefono:* ${customerPhone}\n` +
            `*Veicolo:* ${item.name}\n` +
            `*Ritiro:* ${formData.pickupDate} ${formData.pickupTime}\n` +
            (selectedUpsellWash ? `*Lavaggio Auto:* ${selectedUpsellWash.name} (€${washUpsellCost.toFixed(2)}) - ${upsellCarInput}\n` : '') +
          (selectedUpsellExtras.length > 0 ? `*Servizi Aggiuntivi:* ${selectedUpsellExtras.map(s => `${s.name} (€${roundToTwoDecimals(s.price * 0.90).toFixed(2)})`).join(', ')}\n` : '') +
            `*Totale:* €${totalPrice}\n\n` +
            `Grazie!`;

          // WhatsApp sent automatically via Netlify functions — no manual window needed

          // CRITICAL: Reset processing state after successful booking
          console.log("Resetting processing state to false");
          setIsProcessing(false);
        } else {
          // RPC returned but success was not true
          console.warn("RPC returned success: false", data);
          setPaymentError(testoPrenotazioniSospese(data?.message) || data?.message || t({ it: "Prenotazione fallita. Riprova o contatta il supporto.", en: "Booking failed. Please try again or contact support." }));
          setIsProcessing(false);
        }

      } catch (err: any) {
        console.error("Catch Error during booking:", err);
        setPaymentError(testoPrenotazioniSospese(err) || err.message || t({ it: "Errore sconosciuto durante la prenotazione.", en: "Unknown error during booking." }));
        setIsProcessing(false);
      }
    } else if (normalizedPaymentMethod === 'nexi') {
      setPaymentError(null);
      setIsProcessing(true);

      try {
        // user.id is preferred but not strictly required for Nexi (booking data has customer info)

        // 1. Prepare standardized booking payload
        const { days } = duration;

        // Ensure dates are parsed as Italy/Europe time
        const pickupDateTime = createItalyDateTime(formData.pickupDate, formData.pickupTime);
        const dropoffDateTime = createItalyDateTime(formData.returnDate, formData.returnTime);

        // 2026-05-17 BIG BUG FIX: prima il ramo Nexi NON faceva il re-check
        // di disponibilita' immediatamente prima dell'insert (a differenza
        // del ramo Credit Wallet / finalizeBooking). Risultato: il cliente
        // che pagava con carta poteva prenotare un'auto gia' presa, anche
        // se la check del wizard l'aveva marcata non disponibile.
        // Replichiamo qui lo stesso gate failed-CLOSED del finalizeBooking.
        try {
          const pickupDT = pickupDateTime.toISOString();
          const dropoffDT = dropoffDateTime.toISOString();
          const specificId = formData.selectedVehicleId || item.id.replace('car-', '');
          const preNexiConflicts = await checkVehicleAvailability(item.name, pickupDT, dropoffDT, specificId);
          if (preNexiConflicts.length > 0) {
            const first = preNexiConflicts[0] as { _checkFailed?: boolean; availableFrom?: string; _availableFrom?: string }
            if (first?._checkFailed) {
              setPaymentError(t({ it: "Impossibile verificare la disponibilità in questo momento. Riprova fra qualche secondo.", en: "Unable to check availability right now. Please try again in a few seconds." }))
              setIsProcessing(false)
              return
            }
            const availFrom = first?.availableFrom || first?._availableFrom
            if (availFrom) {
              const availTime = new Date(availFrom).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Rome' })
              setPaymentError(`${t({ it: "Il veicolo non è disponibile a quest'orario. Disponibile dalle", en: 'The vehicle is not available at this time. Available from' })} ${availTime}.`)
            } else {
              setPaymentError(t({ it: 'Il veicolo è stato appena prenotato da un altro utente. Seleziona date diverse.', en: 'The vehicle has just been booked by another user. Please select different dates.' }))
            }
            setIsProcessing(false)
            return
          }
        } catch (e) {
          console.warn('[Nexi flow] Pre-insert availability re-check failed:', e)
          setPaymentError(t({ it: "Impossibile verificare la disponibilità. Riprova fra qualche secondo.", en: "Unable to check availability. Please try again in a few seconds." }))
          setIsProcessing(false)
          return
        }

        // Upload documents if needed (reusing logic from standard flow if separated, 
        // but here we might need to duplicate or extract upload logic. 
        // For safety, let's assume images are already uploaded or we call a helper.
        // Actually, the main handleBooking function logic above handles uploads.
        // But wait, the original code had `finalizeBooking` separate from `handleBooking`?
        // No, `handleBooking` called `stripe.confirmCardPayment` then `finalizeBooking`.
        // We need to SAVE the booking as 'pending' first, then redirect.

        // Let's implement the "Save Pending Record" pattern directly here.

        // 1a. Upload Images (non-blocking fallback if upload fails)
        let licenseImageUrl = null;
        let idImageUrl = null;
        const userId = user?.id || 'guest';
        if (formData.licenseImage) {
          try { licenseImageUrl = await uploadToBucket('driver-licenses', userId, formData.licenseImage, 'license'); }
          catch { licenseImageUrl = hasStoredDocs.licensePath || 'upload_pending'; }
        } else if (hasStoredDocs.licensePath) {
          licenseImageUrl = hasStoredDocs.licensePath;
        }
        if (formData.idImage) {
          try { idImageUrl = await uploadToBucket('carta-identita', userId, formData.idImage, 'id'); }
          catch { idImageUrl = hasStoredDocs.idPath || 'upload_pending'; }
        } else if (hasStoredDocs.idPath) {
          idImageUrl = hasStoredDocs.idPath;
        }

        const documentiExtra = await caricaDocumentiExtra(userId);

        const vehicleName = availableVehicleName || item.name;

        // 2. Generate Nexi Order ID BEFORE insert
        const nexiOrderId = `DR7${Date.now()}${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

        // 3. Resolve customer data with fallback to user object
        const nFirstName = formData.firstName || (user?.fullName?.split(' ')[0]) || '';
        const nLastName = formData.lastName || (user?.fullName?.split(' ').slice(1).join(' ')) || '';
        const nFullName = `${nFirstName} ${nLastName}`.trim() || user?.fullName || 'Cliente';
        const nEmail = formData.email || user?.email || '';
        const nPhone = formData.phone || (user as any)?.phone || '';

        // 4. Insert Pending Booking (only confirmed columns + extras in booking_details JSONB)
        const bookingData: Record<string, any> = {
          user_id: user?.id || null,
          vehicle_type: item.type || 'car',
          vehicle_name: vehicleName,
          pickup_date: pickupDateTime.toISOString(),
          dropoff_date: dropoffDateTime.toISOString(),
          pickup_location: formData.pickupLocation,
          dropoff_location: formData.returnLocation,
          delivery_address: formData.deliveryAddress || null,
          delivery_fee: deliveryFee || 0, // NOT NULL a database: 0, mai null
          price_total: eurosToCents(grandTotal), // Store in cents
          currency: 'EUR',
          status: 'pending',
          payment_status: 'pending',
          payment_method: 'nexi',
          booked_at: new Date().toISOString(),
          vehicle_id: formData.selectedVehicleId || null,
          vehicle_plate: (() => {
          if (!formData.selectedVehicleId || !item.vehicleIds || !Array.isArray((item as any).plates)) return null;
          const idx = item.vehicleIds.indexOf(formData.selectedVehicleId);
          return idx >= 0 ? (item as any).plates[idx] || null : null;
        })(),
          customer_name: nFullName,
          customer_email: nEmail,
          customer_phone: nPhone,
          booking_details: {
            dettaglio_prezzo: dettaglioPrezzo,
            ...dettagliPrevendita,
            ...dettagliPromo,
            nexi_order_id: nexiOrderId,
            vehicle_image_url: item.image,
            vehicle_id: formData.selectedVehicleId || null,
            vehicle_plate: (() => {
          if (!formData.selectedVehicleId || !item.vehicleIds || !Array.isArray((item as any).plates)) return null;
          const idx = item.vehicleIds.indexOf(formData.selectedVehicleId);
          return idx >= 0 ? (item as any).plates[idx] || null : null;
        })(),
            // insurance_option stored in booking_details.insuranceOption (not a top-level column)
            deposit_amount: getDeposit(),
            booking_usage_zone: formData.usageZone || null,
            customer: {
              fullName: nFullName,
              firstName: nFirstName,
              lastName: nLastName,
              email: nEmail,
              phone: nPhone,
              birthDate: formData.birthDate,
              age: driverAge,
              codiceFiscale: formData.codiceFiscale,
              residenza: formData.residenza,
              licenseNumber: formData.licenseNumber,
              licenseIssueDate: formData.licenseIssueDate,
              licenseYears: licenseYears,
              address: formData.address,
              },
            secondDriver: formData.addSecondDriver ? {
              fullName: `${formData.secondDriver.firstName} ${formData.secondDriver.lastName}`,
              firstName: formData.secondDriver.firstName,
              lastName: formData.secondDriver.lastName,
              email: formData.secondDriver.email,
              phone: formData.secondDriver.phone,
              birthDate: formData.secondDriver.birthDate,
              licenseNumber: formData.secondDriver.licenseNumber,
              licenseIssueDate: formData.secondDriver.licenseIssueDate,
              licenseExpiryDate: formData.secondDriver.licenseExpiryDate,
              countryOfIssue: formData.secondDriver.countryOfIssue,
            } : null,
            duration: `${days} days`,
            insuranceOption: formData.insuranceOption,
            insuranceLabel: (() => { const opts = getInsuranceForVehicle(getVehicleType(item, categoryContext), (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2'); return opts.find(o => o.id === formData.insuranceOption)?.name || ''; })(),
            extras: formData.extras,
            kmPackage: {
              type: (formData.kmPackageType === 'unlimited' || includedKm >= 9999) ? 'unlimited' : recommendedKm.type,
              distance: (formData.kmPackageType === 'unlimited' || includedKm >= 9999) ? 'unlimited' : recommendedKm.value || `${includedKm} km`,
              cost: kmPackageCost,
              includedKm: includedKm,
              isPremium: isPremiumVehicle(item.name)
            },
            depositOption: formData.depositOption,
            ...(noCauzioneCodice && formData.depositOption === 'no_deposit' ? { no_cauzione_codice: noCauzioneCodice } : {}),
            noDepositSurcharge: noDepositSurcharge,
            driver_tier: driverTier,
            insurance_cost: insuranceCost,
            second_driver_fee: secondDriverFee,
            lavaggio_fee: lavaggioFee,
            km_cost: kmPackageCost,
            experience_services: formData.selectedExperiences,
            experience_cost: experienceCost,
            dr7_flex: dr7FlexEffective,
            flex_cost: flexCost,
            driverLicenseImage: licenseImageUrl,
            driverLicenseImageBack: documentiExtra.licenseBack,
            driverIdImageBack: documentiExtra.idBack,
            driverCfImage: documentiExtra.cf,
            driverCfImageBack: documentiExtra.cfBack,
            driverIdImage: idImageUrl,
            ...(selectedUpsellWash || selectedUpsellExtras.length > 0 ? { washUpsell: {
              ...(selectedUpsellWash ? {
                serviceId: selectedUpsellWash.id,
                serviceName: selectedUpsellWash.name,
                originalPrice: selectedUpsellWash.price,
                discountedPrice: washUpsellCost,
              } : {}),
              discountPercent: 10,
              customerCarModel: upsellCarInput,
              carCategory: upsellCarCategory,
              washUpsellExtras: selectedUpsellExtras.map(svc => ({
                serviceId: svc.id, serviceName: svc.name,
                originalPrice: svc.price, discountedPrice: roundToTwoDecimals(svc.price * 0.90),
              })),
              totalCost: totalWashUpsellCost,
            }} : {}),
          }
        };

        console.log("Booking amount:", { nexiOrderId, amount: bookingData.price_total });

        // ── CARRELLO ────────────────────────────────────────────────────
        // Qui la prenotazione e' pronta ma non e' ancora stata scritta da
        // nessuna parte: e' il punto giusto per metterla da parte. A creare
        // la riga e a bloccare il mezzo sara' il checkout, come fa adesso
        // questo stesso codice qualche riga piu' sotto.
        if (opzioni?.alCarrello) {
          if (Math.round(grandTotal * 100) <= 0) {
            clearTimeout(safetyTimer);
            setPaymentError(t({ it: "Con lo sconto il totale e' zero: conferma subito la prenotazione, non serve il carrello.", en: "With the discount the total is zero: confirm the booking now, no need for the cart." }));
            isSubmittingRef.current = false;
            setIsProcessing(false);
            return;
          }
          bookingData.vehicle_image_url = item.image;
          bookingData.vehicle_id = formData.selectedVehicleId || null;
          bookingData.deposit_amount = getDeposit();
          bookingData.booking_usage_zone = formData.usageZone || null;
          await aggiungiArticolo({
            tipo: 'noleggio',
            titolo: vehicleName,
            sottotitolo: `${formData.pickupDate} ${formData.pickupTime} → ${formData.returnDate} ${formData.returnTime}`,
            immagine: item.image,
            prezzoCents: eurosToCents(grandTotal),
            dati: { booking: bookingData },
          });
          clearTimeout(safetyTimer);
          isSubmittingRef.current = false;
          setIsProcessing(false);
          onClose();
          return;
        }

        // CHECK: If discount covers full amount (€0 total), skip Nexi and book directly
        // 14/09/2026: capita anche con una PREVENDITA senza extra — noleggio,
        // km e assicurazione sono gia' pagati col pacchetto, quindi non resta
        // niente da incassare. Il metodo va scritto giusto: 'discount_code'
        // su una prenotazione da prevendita manda fuori strada i report.
        if (Math.round(grandTotal * 100) <= 0) {
          console.log("Zero-total booking: skipping Nexi payment", { prevendita: !!prevenditaScelta });

          // Insert directly into bookings table (no payment needed)
          bookingData.status = 'confirmed';
          bookingData.payment_status = 'succeeded';
          bookingData.payment_method = prevenditaScelta ? 'prevendita' : 'discount_code';
          bookingData.vehicle_image_url = item.image;
          bookingData.vehicle_id = formData.selectedVehicleId || null;
          bookingData.deposit_amount = getDeposit();
          // insurance_option is in booking_details.insuranceOption, not a top-level column
          bookingData.booking_usage_zone = formData.usageZone || null;

          const { data: insertedBooking, error: insertError } = await supabase
            .from('bookings')
            .insert(bookingData)
            .select()
            .single();

          if (insertError) {
            console.error("Booking INSERT failed:", insertError);
            throw new Error(`${t({ it: 'Errore salvataggio prenotazione:', en: 'Error saving the booking:' })} ${insertError.message}`);
          }

          console.log("Zero-total booking created:", insertedBooking.id);

          // Send email confirmation
          fetchWithTimeout(`${FUNCTIONS_BASE}/.netlify/functions/send-booking-confirmation`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ booking: insertedBooking }),
          }).catch(e => console.error('Email error', e));

          // Send WhatsApp admin notification
          fetchWithTimeout(`${FUNCTIONS_BASE}/.netlify/functions/send-whatsapp-notification`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ booking: insertedBooking }),
          }).catch(e => console.error('WhatsApp error', e));

          // Codice No Cauzione: vale una prenotazione.
          if (noCauzioneCodice && formData.depositOption === 'no_deposit') {
            void (async () => {
              const { data: { session } } = await supabase.auth.getSession();
              await fetch('/.netlify/functions/verifica-codice-no-cauzione', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
                body: JSON.stringify({ codice: noCauzioneCodice, action: 'usa', bookingId: insertedBooking.id }),
              }).catch(() => {});
            })();
          }

          // Mark discount code as used
          if (appliedDiscount) {
            try {
              await markDiscountCodeAsUsed(insertedBooking.id);
            } catch (discountErr) {
              console.error('Failed to mark discount code as used:', discountErr);
            }
          }

          // Redeem discount code
          if (appliedDiscount?.code) {
            (async () => {
              const { data: { session } } = await supabase.auth.getSession();
              const headers: Record<string, string> = { 'Content-Type': 'application/json' };
              if (session?.access_token) headers['Authorization'] = `Bearer ${session.access_token}`;
              fetch('/.netlify/functions/redeem-discount-code', {
                method: 'POST',
                headers,
                body: JSON.stringify({
                  code: appliedDiscount.code,
                  bookingId: insertedBooking.id,
                  customerName: nFullName,
                  serviceType: categoryContext === 'cars' ? 'supercar'
                    : categoryContext === 'urban-cars' ? 'utilitarie'
                    : categoryContext === 'corporate-fleet' ? 'aziendali'
                    : 'noleggio',
                  discountApplied: Math.round(discountAmount * 100),
                })
              }).catch(e => console.error('Redeem discount error', e));
            })();
          }

          // FIX 2: Invalidate vehicle cache after successful booking
          invalidateVehicleCache();

          onBookingComplete(insertedBooking);

          // WhatsApp customer message
          const bookingId = insertedBooking.id.substring(0, 8).toUpperCase();
          const whatsappMessage = `Ciao! Ho appena completato una prenotazione con codice sconto.\n\n` +
            `*Dettagli Prenotazione*\n` +
            `*ID:* DR7-${bookingId}\n` +
            `*Nome:* ${nFullName}\n` +
            `*Telefono:* ${nPhone}\n` +
            `*Veicolo:* ${vehicleName}\n` +
            `*Ritiro:* ${formData.pickupDate} ${formData.pickupTime}\n` +
            (selectedUpsellWash ? `*Lavaggio Auto:* ${selectedUpsellWash.name} (€${washUpsellCost.toFixed(2)}) - ${upsellCarInput}\n` : '') +
          (selectedUpsellExtras.length > 0 ? `*Servizi Aggiuntivi:* ${selectedUpsellExtras.map(s => `${s.name} (€${roundToTwoDecimals(s.price * 0.90).toFixed(2)})`).join(', ')}\n` : '') +
            `*Totale:* €0.00 (coperto da codice sconto)\n\n` +
            `Grazie!`;
          // WhatsApp sent automatically via Netlify functions — no manual window needed

          isSubmittingRef.current = false;
          setIsProcessing(false);
          return;
        }

        // Normal Nexi flow: amount > 0
        // 14/10/2026: una prenotazione dal sito esiste SOLO se pagata (Nexi o
        // Credit Wallet). Prima qui si scriveva la riga in `bookings` come
        // "unpaid" per bloccare il mezzo: chi abbandonava il pagamento
        // lasciava una prenotazione da pagare per un'ora, con Lavaggio
        // Rientro e cauzione creati dai trigger (Roberto Piras, 14/10).
        // Ora la prenotazione sta solo in pending_nexi_bookings e la crea
        // nexi-callback quando Nexi conferma il pagamento.
        bookingData.status = 'pending';
        bookingData.payment_status = 'unpaid';
        bookingData.vehicle_image_url = item.image;
        bookingData.vehicle_id = formData.selectedVehicleId || null;
        bookingData.deposit_amount = getDeposit();
        // insurance_option is in booking_details.insuranceOption, not a top-level column
        bookingData.booking_usage_zone = formData.usageZone || null;
        bookingData.booking_details = {
          ...bookingData.booking_details,
          nexi_order_id: nexiOrderId,
          payment_link_created_at: new Date().toISOString(),
          payment_link_expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        };

        // I controlli del database (prenotazioni sospese, promozione valida,
        // mezzo gia' occupato) devono dire di no PRIMA del pagamento: prova
        // a vuoto, il database annulla sempre e non resta nessuna riga.
        const { data: erroreVerifica, error: verificaRpcError } = await supabase
          .rpc('verifica_prenotazione_sito', { p_booking: bookingData });
        if (verificaRpcError) {
          console.error("Booking check failed:", verificaRpcError);
          throw new Error(`${t({ it: 'Errore salvataggio prenotazione:', en: 'Error saving the booking:' })} ${verificaRpcError.message}`);
        }
        if (erroreVerifica) {
          console.error("Booking rejected by database:", erroreVerifica);
          if (String(erroreVerifica).includes('CONFLICT_DOUBLE_BOOKING')) {
            throw new Error(t({ it: 'Il veicolo non e piu disponibile nelle date scelte. Scegli altre date o un altro veicolo.', en: 'The vehicle is no longer available for the selected dates. Choose other dates or another vehicle.' }));
          }
          throw new Error(testoPrenotazioniSospese(erroreVerifica) || `${t({ it: 'Errore salvataggio prenotazione:', en: 'Error saving the booking:' })} ${erroreVerifica}`);
        }

        // Unico posto dove la prenotazione esiste prima del pagamento: senza
        // questa riga nexi-callback non saprebbe cosa creare, quindi se non
        // si scrive non si va a pagare.
        const { error: erroreAttesa } = await supabase
          .from('pending_nexi_bookings')
          .insert({ nexi_order_id: nexiOrderId, booking_data: bookingData });
        if (erroreAttesa) {
          console.error("pending_nexi_bookings INSERT failed:", erroreAttesa);
          throw new Error(`${t({ it: 'Errore salvataggio prenotazione:', en: 'Error saving the booking:' })} ${erroreAttesa.message}`);
        }

        // 4. Validate amount before calling Nexi
        const amountCents = eurosToCents(grandTotal);
        if (!amountCents || isNaN(amountCents) || amountCents <= 0) {
          console.error('Invalid payment amount:', { grandTotal, amountCents });
          throw new Error(t({ it: "Importo non valido per il pagamento. Controlla i dati della prenotazione.", en: "Invalid payment amount. Check the booking details." }));
        }

        // 5. Initiate Nexi Payment
        const nexiResponse = await fetch('/.netlify/functions/create-nexi-payment', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orderId: nexiOrderId,
            amount: amountCents,
            currency: 'EUR',
            description: `Noleggio ${vehicleName} - ${days} giorni`,
            customerEmail: nEmail,
            customerName: nFullName
          })
        });

        const nexiData = await nexiResponse.json();

        if (!nexiResponse.ok) {
          throw new Error(nexiData.error || t({ it: "Errore durante l'inizializzazione del pagamento", en: "Error initialising the payment" }));
        }

        if (!nexiData.paymentUrl) {
          throw new Error(t({ it: "URL di pagamento non ricevuto da Nexi", en: "No payment URL received from Nexi" }));
        }

        // 5. Store orderId in sessionStorage as fallback for PaymentSuccessPage
        try {
          sessionStorage.setItem('dr7_pending_order', nexiOrderId);
          sessionStorage.setItem('dr7_pending_type', 'booking');
        } catch (e) { /* sessionStorage may be unavailable */ }

        // 6. Redirect to Nexi HPP
        console.log("Redirecting to Nexi:", nexiData.paymentUrl);
        window.location.href = nexiData.paymentUrl;

      } catch (err: any) {
        console.error("Booking Error:", err.message || err, { code: err?.code, details: err?.details, hint: err?.hint });
        setPaymentError(testoPrenotazioniSospese(err) || err.message || t({ it: "Si è verificato un errore durante la prenotazione.", en: "An error occurred during the booking." }));
        isSubmittingRef.current = false;
        setIsProcessing(false);
      }
    } else {
      // Fallback: should never reach here after normalization, but guard against it explicitly
      console.error('[handleSubmit] Ramo non raggiungibile — paymentMethod:', rawPaymentMethod, 'normalized:', normalizedPaymentMethod);
      clearTimeout(safetyTimer);
      setPaymentError(t({ it: "Metodo di pagamento non riconosciuto. Ricarica la pagina e riprova.", en: "Payment method not recognised. Reload the page and try again." }));
      isSubmittingRef.current = false;
      setIsProcessing(false);
    }

    } catch (outerErr: any) {
      // Catch-all safety net for any unhandled errors
      console.error("Unhandled booking error:", outerErr);
      setPaymentError(t({ it: "Errore imprevisto. Riprova.", en: "Unexpected error. Please try again." }));
      isSubmittingRef.current = false;
      setIsProcessing(false);
    } finally {
      clearTimeout(safetyTimer);
    }
  };

  const handleNext = () => {
    if (!validateStep()) return;

    // Upsell lavaggio al passaggio Opzioni → Pagamento (ora 1 → 2)
    if (step === 1) {
      setShowWashUpsell(true);
      return;
    }

    setStep(s => s + 1);
  };

  const handleWashUpsellAccept = () => {
    setShowWashUpsell(false);
    if (clubBloccato) { setStep(2); return; }
    setShowSubscriptionUpsell(true);
  };

  const handleWashUpsellDecline = () => {
    setSelectedUpsellWash(null);
    setSelectedUpsellExtras([]);
    setUpsellCarInput('');
    setUpsellCarCategory(null);
    setUpsellCarModel(null);
    setUpsellTargaInput('');
    setUpsellTargaError(null);
    setUpsellTargaResult(null);
    setUpsellTargaLoading(false);
    setUpsellTargaManualCategory(null);
    setShowWashUpsell(false);
    if (clubBloccato) { setStep(2); return; }
    setShowSubscriptionUpsell(true);
  };

  const handleSubscriptionAccept = () => {
    setShowSubscriptionUpsell(false);
    if (selectedSubscription) {
      const subExtra = selectedSubscription === 'monthly' ? 'subscription_monthly' : 'subscription_annual';
      setFormData(prev => ({
        ...prev,
        extras: [...prev.extras.filter(e => !e.startsWith('subscription_')), subExtra]
      }));
    }
    setStep(2);
  };

  const handleSubscriptionDecline = () => {
    setShowSubscriptionUpsell(false);
    setSelectedSubscription(null);
    setFormData(prev => ({
      ...prev,
      extras: prev.extras.filter(e => !e.startsWith('subscription_'))
    }));
    setStep(2);
  };

  const handleUpsellTargaSearch = async () => {
    const plate = normalizePlate(upsellTargaInput);
    if (!isValidItalianPlate(plate)) {
      setUpsellTargaError(t({ it: 'Targa non valida. Inserisci una targa italiana (es. EX117YA).', en: 'Invalid plate. Enter an Italian plate (e.g. EX117YA).' }));
      return;
    }
    setUpsellTargaLoading(true);
    setUpsellTargaError(null);
    setUpsellTargaResult(null);
    setUpsellTargaManualCategory(null);
    setUpsellCarCategory(null);
    setUpsellCarModel(null);
    setSelectedUpsellWash(null);
    try {
      const result = await lookupTarga(plate);
      setUpsellTargaResult(result);
      const makeModel = `${result.carMake} ${result.carModel}`.trim();
      setUpsellCarInput(makeModel);
      const washClass = classifyWashVehicle({
        brand: result.carMake,
        model: result.carModel,
        version: result.version || result.description,
        bodyType: result.bodyType,
      });
      setUpsellCarCategory(washClass.toLowerCase() as 'urban' | 'maxi');
      setUpsellCarModel(makeModel || null);
    } catch (err: any) {
      setUpsellTargaError(err.message || t({ it: 'Errore nella ricerca.', en: 'Search error.' }));
    } finally {
      setUpsellTargaLoading(false);
    }
  };

  const handleBack = () => setStep(s => s - 1);

  /**
   * Riga di riepilogo della prevendita. Va messa ovunque compaia il totale:
   * senza, il cliente vede un prezzo bassissimo e non capisce perche'.
   * Non e' uno sconto — il noleggio l'ha gia' pagato mesi fa.
   */
  const RigaPrevendita = () => {
    if (!prevenditaScelta) return null;
    const coperto = [
      t({ it: 'Noleggio auto', en: 'Car rental' }),
      prevenditaScelta.km_inclusi >= 9999 ? t({ it: 'Km illimitati', en: 'Unlimited km' })
        : prevenditaScelta.km_inclusi > 0 ? `${prevenditaScelta.km_inclusi} km` : null,
      prevenditaScelta.assicurazione_inclusa || null,
    ].filter(Boolean).join(' · ');
    return (
      <div className="py-2 border-t border-gray-700/50">
        <div className="flex justify-between text-sm font-semibold text-emerald-400">
          <span>{prevenditaScelta.nome}</span>
          <span>{t({ it: 'GIA’ PAGATO', en: 'ALREADY PAID' })}</span>
        </div>
        <div className="flex justify-between text-xs text-gray-500 mt-0.5">
          <span>{coperto}</span>
          <span>{t({ it: 'inclusi', en: 'included' })}</span>
        </div>
      </div>
    );
  };

  // 20/09/2026 (direzione): via il passo "Informazioni Conducente". I dati del
  // conducente e i documenti arrivano dalla scheda del cliente loggato: chi
  // prenota li ha gia' dati una volta e non li ridigita a ogni noleggio. Il
  // percorso resta di tre passi.
  const steps = [
    { id: 1, name: t({ it: 'STEP 1: Date, Località e Opzioni', en: 'STEP 1: Dates, Location and Options' }) },
    { id: 2, name: t({ it: 'STEP 2: Pagamento e Conferma', en: 'STEP 2: Payment and Confirmation' }) }
  ];

  // 20/09/2026: questi due vivevano dentro il passo "Informazioni Conducente",
  // che non esiste piu'. Servono ancora al modulo del SECONDO conducente, che
  // ora sta nell'ultimo passo insieme ai documenti.
        const scriviCampo = (driverType: 'main' | 'second', campo: string, valore: string) => {
          setFormData(prev => driverType === 'main'
            ? { ...prev, [campo]: valore }
            : { ...prev, secondDriver: { ...prev.secondDriver, [campo]: valore } });
        };

        const renderDriverForm = (driverType: 'main' | 'second') => {
          const driverData = driverType === 'main' ? formData : formData.secondDriver;
          const prefix = driverType === 'main' ? '' : 'secondDriver.';

          // 12/09/2026 — i dati del conducente arrivano dai documenti del
          // punto A: quello che il sistema ha letto non si corregge a mano,
          // altrimenti tanto valeva non chiedere le foto. Restano liberi
          // email e telefono (su nessun documento) e i campi che la lettura
          // non e' riuscita a riempire, cosi' nessuno resta bloccato.
          const daDocumenti = driverType === 'main';
          const letto = (v: unknown) => daDocumenti && !!String(v ?? '').trim();
          const classeCampo = (bloccato: boolean, compatto = false) => {
            const pad = compatto ? 'px-3 py-1.5' : 'px-3 py-2.5 min-h-[44px]';
            return bloccato
              ? `w-full bg-gray-900 border border-gray-700 rounded-md ${pad} mt-1 text-gray-300 text-sm cursor-not-allowed`
              : `w-full bg-gray-800 border-gray-700 rounded-md ${pad} mt-1 text-white text-sm`;
          };

          return (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div><label className="text-sm text-gray-400">{t({ it: "Nome *", en: "First name *" })}</label><input type="text" name={`${prefix}firstName`} value={(driverData as any).firstName} onChange={handleChange} readOnly={letto((driverData as any).firstName)} aria-readonly={letto((driverData as any).firstName)} autoComplete="given-name" className={classeCampo(letto((driverData as any).firstName))} style={{ colorScheme: 'dark' }} />{errors[`${prefix}firstName`] && <p className="text-xs text-red-400 mt-1">{errors[`${prefix}firstName`]}</p>}</div>
              <div><label className="text-sm text-gray-400">{t({ it: "Cognome *", en: "Last name *" })}</label><input type="text" name={`${prefix}lastName`} value={(driverData as any).lastName} onChange={handleChange} readOnly={letto((driverData as any).lastName)} aria-readonly={letto((driverData as any).lastName)} autoComplete="family-name" className={classeCampo(letto((driverData as any).lastName))} style={{ colorScheme: 'dark' }} />{errors[`${prefix}lastName`] && <p className="text-xs text-red-400 mt-1">{errors[`${prefix}lastName`]}</p>}</div>
              <div><label className="text-sm text-gray-400">{t({ it: "Email *", en: "Email *" })}</label><input type="email" name={`${prefix}email`} value={(driverData as any).email} onChange={handleChange} autoComplete="email" className="w-full bg-gray-800 border-gray-700 rounded-md px-3 py-2.5 mt-1 text-white text-sm min-h-[44px]" style={{ colorScheme: 'dark' }} />{errors[`${prefix}email`] && <p className="text-xs text-red-400 mt-1">{errors[`${prefix}email`]}</p>}</div>
              <div><label className="text-sm text-gray-400">{t({ it: "Telefono *", en: "Phone *" })}</label><div className="mt-1"><PhoneInput value={(driverData as any).phone || ''} onChange={v => handleChange(eventoTelefono(`${prefix}phone`, v))} /></div>{errors[`${prefix}phone`] && <p className="text-xs text-red-400 mt-1">{errors[`${prefix}phone`]}</p>}</div>
              {/* Codice fiscale, sesso e nascita: uguali per tutti e due i
                  conducenti. Prima erano riservati al primo, e il codice
                  fiscale del secondo lo ricopiava l'ufficio a mano sul
                  contratto. `scriviCampo` scrive nella scheda giusta. */}
              <>
                <div>
                  <label className="text-sm text-gray-400">{t({ it: "Codice Fiscale *", en: "Tax code *" })}</label>
                  <div className="flex gap-2 mt-1">
                    <input type="text" name={`${prefix}codiceFiscale`} value={(driverData as any).codiceFiscale || ''} onChange={handleChange} readOnly={letto((driverData as any).codiceFiscale)} aria-readonly={letto((driverData as any).codiceFiscale)} placeholder={t({ it: "es. RSSMRA85M01H501Z", en: "e.g. RSSMRA85M01H501Z" })} className={`flex-1 uppercase ${letto((driverData as any).codiceFiscale) ? 'bg-gray-900 border border-gray-700 rounded-md px-3 py-1.5 text-gray-300 text-sm cursor-not-allowed' : 'bg-gray-800 border-gray-700 rounded-md px-3 py-1.5 text-white text-sm'}`} />
                    {!letto((driverData as any).codiceFiscale) && <CalcolaCFButton
                      className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium whitespace-nowrap transition-colors"
                      config={{
                        getCognome: () => (driverData as any).lastName,
                        getNome: () => (driverData as any).firstName,
                        getDataNascita: () => (driverData as any).birthDate,
                        getSesso: () => (driverData as any).sesso,
                        getLuogoNascita: () => (driverData as any).luogoNascita,
                        getCodiceFiscale: () => (driverData as any).codiceFiscale,
                        setCodiceFiscale: (v) => scriviCampo(driverType, 'codiceFiscale', v),
                        setSesso: (v) => scriviCampo(driverType, 'sesso', v),
                        setDataNascita: (v) => scriviCampo(driverType, 'birthDate', v),
                        setLuogoNascita: (v) => scriviCampo(driverType, 'luogoNascita', v),
                        setProvinciaNascita: (v) => scriviCampo(driverType, 'provinciaNascita', v),
                      }}
                    />}
                  </div>
                  {errors[`${prefix}codiceFiscale`] && <p className="text-xs text-red-400 mt-1">{errors[`${prefix}codiceFiscale`]}</p>}
                </div>
                <div>
                  <label className="text-sm text-gray-400">{t({ it: "Sesso", en: "Gender" })}</label>
                  <select name={`${prefix}sesso`} value={(driverData as any).sesso || ''} onChange={handleChange} disabled={letto((driverData as any).sesso)} className={classeCampo(letto((driverData as any).sesso), true)}>
                    <option value="">{t({ it: "Seleziona...", en: "Select..." })}</option>
                    <option value="M">{t({ it: "Maschio", en: "Male" })}</option>
                    <option value="F">{t({ it: "Femmina", en: "Female" })}</option>
                  </select>
                </div>
                <div><label className="text-sm text-gray-400">{t({ it: "Luogo di nascita", en: "Place of birth" })}</label><input type="text" name={`${prefix}luogoNascita`} value={(driverData as any).luogoNascita || ''} onChange={handleChange} readOnly={letto((driverData as any).luogoNascita)} aria-readonly={letto((driverData as any).luogoNascita)} placeholder={t({ it: "es. Cagliari", en: "e.g. Cagliari" })} className={classeCampo(letto((driverData as any).luogoNascita), true)} /></div>
                <div><label className="text-sm text-gray-400">{t({ it: "Provincia di nascita", en: "Province of birth" })}</label><input type="text" value={(driverData as any).provinciaNascita || ''} onChange={(e) => scriviCampo(driverType, 'provinciaNascita', e.target.value.toUpperCase())} readOnly={letto((driverData as any).provinciaNascita)} aria-readonly={letto((driverData as any).provinciaNascita)} placeholder={t({ it: "es. CA", en: "e.g. CA" })} maxLength={2} className={`${classeCampo(letto((driverData as any).provinciaNascita), true)} uppercase`} /></div>
              </>
              <div><label className="text-sm text-gray-400">{t({ it: "Data di nascita *", en: "Date of birth *" })}</label><input type="date" name={`${prefix}birthDate`} value={(driverData as any).birthDate} onChange={handleChange} readOnly={letto((driverData as any).birthDate)} aria-readonly={letto((driverData as any).birthDate)} max={new Date().toISOString().split('T')[0]} className={classeCampo(letto((driverData as any).birthDate))} style={{ colorScheme: 'dark' }} />{errors[`${prefix}birthDate`] && <p className="text-xs text-red-400 mt-1">{errors[`${prefix}birthDate`]}</p>}</div>
              <div><label className="text-sm text-gray-400">{t({ it: "Numero patente *", en: "Driving licence number *" })}</label><input type="text" name={`${prefix}licenseNumber`} value={(driverData as any).licenseNumber} onChange={handleChange} readOnly={letto((driverData as any).licenseNumber)} aria-readonly={letto((driverData as any).licenseNumber)} className={classeCampo(letto((driverData as any).licenseNumber))} style={{ colorScheme: 'dark' }} />{errors[`${prefix}licenseNumber`] && <p className="text-xs text-red-400 mt-1">{errors[`${prefix}licenseNumber`]}</p>}</div>
              {/* 12/09/2026 — la data della patente non si sceglie piu' a
                  mano: la legge il sistema dal RETRO della patente (tabella
                  categorie, riga B, colonna 10). Scritta a mano passava
                  un'anzianita' inventata alla fascia A/B. */}
              <div>
                <label className="text-sm text-gray-400">{t({ it: "Data conseguimento patente B *", en: "Category B licence date *" })}</label>
                <input
                  type="text"
                  readOnly
                  aria-readonly="true"
                  value={dataItaliana((driverData as any).licenseIssueDate)}
                  placeholder={t({ it: "Si compila da sola", en: "Filled automatically" })}
                  className="w-full bg-gray-900 border border-gray-700 rounded-md px-3 py-2.5 mt-1 text-gray-300 text-sm min-h-[44px] cursor-not-allowed"
                />
                <p className="text-[11px] text-gray-500 mt-1">
                  {(driverData as any).licenseIssueDate
                    ? t({ it: "Letta dal retro della patente (categoria B).", en: "Read from the back of the licence (category B)." })
                    : t({ it: "Carica il RETRO della patente: la data si compila da sola.", en: "Upload the BACK of the licence: the date fills in on its own." })}
                </p>
                {errors[`${prefix}licenseIssueDate`] && <p className="text-xs text-red-400 mt-1">{errors[`${prefix}licenseIssueDate`]}</p>}
              </div>
              {driverType === 'main' && (
                <div className="md:col-span-2">
                  <label className="text-sm text-gray-400">{t({ it: "Indirizzo di residenza *", en: "Residential address *" })}</label>
                  {/* Mirror the typed value into BOTH `address` (autocomplete UI
                      state) and `residenza` (the field the validator and the
                      cauzione/pricing logic actually read). Previously the
                      input only wrote to `address`; validation checked
                      `residenza` which was either empty or auto-filled from
                      the saved profile, so customers could click Avanti
                      without entering a real address even though it changes
                      the cauzione price. */}
                  <AddressAutocomplete
                    value={formData.address || formData.residenza}
                    onChange={(val) => {
                      // Digitazione libera: l'eventuale paese di una selezione
                      // precedente non vale più finché non si sceglie dall'elenco.
                      setResidenzaCountryCode('');
                      setFormData(prev => ({ ...prev, address: val, residenza: val }));
                    }}
                    onSelect={(d) => setResidenzaCountryCode((d.countryCode || '').toLowerCase())}
                    className="w-full bg-gray-800 border-gray-700 rounded-md px-3 py-1.5 mt-1 text-white text-sm"
                    placeholder={t({ it: "Via Roma 10, 09100 Cagliari", en: "Via Roma 10, 09100 Cagliari" })}
                  />
                  {/* 21/09/2026 (direzione): l'avviso era sempre acceso, anche
                      con l'indirizzo gia' scritto per intero — sembrava un
                      errore quando non c'era niente da correggere. Ora compare
                      solo se manca davvero quello che serve alla fattura: CAP,
                      via e una lunghezza sensata. Stessa regola del controllo
                      che blocca il salvataggio. */}
                  {(() => {
                    const r = String(formData.residenza || formData.address || '').trim();
                    const estero = !!residenzaCountryCode && residenzaCountryCode !== 'it';
                    const incompleto = !r || r.length < 10
                      || (!estero && !/\b\d{5}\b/.test(r))
                      || !/[A-Za-zÀ-ÿ]{3,}/.test(r);
                    if (!incompleto) return null;
                    return (
                      <p className="text-[11px] text-red-400 mt-1">
                        {t({ it: "Seleziona l'indirizzo dall'elenco (anche estero) — necessario per la fattura.", en: "Select the address from the list (including abroad) — required for the invoice." })}
                      </p>
                    );
                  })()}
                  {(errors.residenza || errors.address) && <p className="text-xs text-red-400 mt-1">{errors.residenza || errors.address}</p>}
                </div>
              )}
              {driverType === 'second' && (
                <>
                  <div>
                    <label className="text-sm text-gray-400">{t({ it: "Data scadenza patente", en: "Licence expiry date" })}</label>
                    <input
                      type="text"
                      readOnly
                      aria-readonly="true"
                      value={dataItaliana((driverData as any).licenseExpiryDate)}
                      placeholder={t({ it: "Si compila da sola", en: "Filled automatically" })}
                      className="w-full bg-gray-900 border border-gray-700 rounded-md px-3 py-2.5 mt-1 text-gray-300 text-sm min-h-[44px] cursor-not-allowed"
                    />
                    <p className="text-[11px] text-gray-500 mt-1">
                      {t({ it: "Letta dal retro della patente (categoria B). Le patenti francesi non hanno scadenza: resta vuota.", en: "Read from the back of the licence (category B). French licences have no expiry date: it stays empty." })}
                    </p>
                    {errors[`${prefix}licenseExpiryDate`] && <p className="text-xs text-red-400 mt-1">{errors[`${prefix}licenseExpiryDate`]}</p>}
                  </div>
                  <div><label className="text-sm text-gray-400">{t({ it: "Paese di rilascio *", en: "Country of issue *" })}</label><input type="text" name={`${prefix}countryOfIssue`} value={(driverData as any).countryOfIssue} onChange={handleChange} placeholder={t({ it: "es. Italia", en: "e.g. Italy" })} className="w-full bg-gray-800 border-gray-700 rounded-md px-3 py-2.5 mt-1 text-white text-sm min-h-[44px]" style={{ colorScheme: 'dark' }} />{errors[`${prefix}countryOfIssue`] && <p className="text-xs text-red-400 mt-1">{errors[`${prefix}countryOfIssue`]}</p>}</div>
                </>
              )}
            </div>
          );
        };

  const renderStepContent = () => {
    // Insurance is now automatic (KASKO included) - no selection UI needed


    switch (step) {
      // 20/09/2026 (direzione): date, luoghi e opzioni stanno su un passo
      // solo. Il percorso e' due passi: cosa prenoti, poi come paghi.
      case 1: {
        const unlimitedOptions = getUnlimitedKmOptions(item.name);
        const isPremium = isPremiumVehicle(item.name);
        const displayVehicleType = getVehicleType(item);
        const activeTier = driverTier || 'TIER_2'; // fallback
        const tierPricing = ACTIVE_TIER_PRICING[activeTier] || ACTIVE_TIER_PRICING.TIER_2;
        // Insurance options from Centralina per vehicle category
        const insuranceOptions = getInsuranceForVehicle(displayVehicleType, activeTier);
        // Deposit options from Centralina Pro (per-category). RESIDENT o NON_RESIDENT
        // a seconda dell'indirizzo del cliente (provincia CA/SU = residente).
        const depositKey = `${activeTier}_${residencySuffix}` as 'TIER_1_RESIDENT' | 'TIER_2_RESIDENT' | 'TIER_1_NON_RESIDENT' | 'TIER_2_NON_RESIDENT';
        const rawDepositOptions = pickDepositOptions(configOverlay, displayVehicleType, depositKey, (item as any).category);
        // Ensure "Nessuna cauzione" is always offered as a request for Fascia B as well —
        // Centralina Pro only lists no_deposit for Fascia A, but Fascia B must still be
        // able to submit a request. Borrow the Fascia A config when missing.
        // NB: i clienti NON residenti NON hanno mai l'opzione "Nessuna cauzione"
        // (cauzione non-residente = solo carta), quindi non la prendiamo in prestito.
        const depositOptions = (() => {
          const hasNoDeposit = rawDepositOptions.some((o: { id: string }) => o.id === 'no_deposit');
          if (hasNoDeposit || isNonResidentCustomer) return rawDepositOptions;
          // If Centralina Pro defines no_deposit on Fascia A, mirror that exact entry to
          // Fascia B (so Fascia B can also request it). NO hardcoded fallback — if Pro
          // hasn't configured it anywhere, the option simply isn't offered and the admin
          // must add it via Centralina Pro > Cauzioni.
          const fasciaA = pickDepositOptions(configOverlay, displayVehicleType, 'TIER_2_RESIDENT', (item as any).category);
          const fasciaAnoDep = fasciaA.find((o: { id: string }) => o.id === 'no_deposit');
          if (!fasciaAnoDep) return rawDepositOptions;
          return [fasciaAnoDep, ...rawDepositOptions];
        })();
        const experienceServices = ACTIVE_EXPERIENCE_SERVICES.filter(s => !s.tierOnly || s.tierOnly === activeTier);

        // Check if "no deposit" requires Kasko (cannot select no_deposit with RCA only)
        const selectedInsuranceIsRCA = isRcaSelected(insuranceOptions, formData.insuranceOption);
        const noDepositRequiresKasko = formData.depositOption === 'no_deposit' && selectedInsuranceIsRCA;

        // VIP view removed — all customers use standard flow
        return (
          <div className="space-y-10">
          <div className="space-y-6">
            {/* ── Promozione in uso ─────────────────────────────────────────
                Visibile per tutto lo step 1: prezzo, finestra di date e cosa
                resta come una prenotazione normale. Gli errori del database
                (date, posti, veicolo) compaiono qui, non al pagamento. */}
            {promoScelta && (
              <div className="border border-white/30 bg-white/5 rounded-lg p-4">
                <p className="text-xs text-gray-400 uppercase tracking-wider">
                  {t({ it: 'Stai prenotando una promozione', en: 'You are booking a promotion' })}
                </p>
                <p className="text-white font-bold mt-1">
                  {(lang === 'en' && promoScelta.titolo_en) || promoScelta.titolo}
                </p>
                <p className="text-sm text-white mt-1">
                  €{promoScelta.prezzo_giorno.toFixed(2)} {t({ it: 'al giorno', en: 'per day' })}
                  {promoScelta.prezzo_listino_giorno && promoScelta.prezzo_listino_giorno > promoScelta.prezzo_giorno && (
                    <span className="text-gray-500 line-through ml-2">€{promoScelta.prezzo_listino_giorno.toFixed(2)}</span>
                  )}
                </p>
                <p className="text-xs text-gray-400 mt-1">
                  {t({ it: 'Noleggi dal', en: 'Rentals from' })} {dataIt(promoScelta.noleggio_dal)} {t({ it: 'al', en: 'to' })} {dataIt(promoScelta.noleggio_al)}
                  {promoScelta.min_giorni ? ` · ${t({ it: 'minimo', en: 'min' })} ${promoScelta.min_giorni} ${t({ it: 'giorni', en: 'days' })}` : ''}
                  {promoScelta.max_giorni ? ` · ${t({ it: 'massimo', en: 'max' })} ${promoScelta.max_giorni} ${t({ it: 'giorni', en: 'days' })}` : ''}
                </p>
                <p className="text-xs text-gray-500 mt-2">
                  {t({ it: 'Cauzione, assicurazione e km come una normale prenotazione.', en: 'Deposit, insurance and km as in a normal booking.' })}
                </p>
                {promoInVerifica && (
                  <p className="text-xs text-gray-500 mt-3">
                    {t({ it: 'Controllo della promozione in corso...', en: 'Checking the promotion...' })}
                  </p>
                )}
                {promoErrore && (
                  <div className="mt-3 p-3 bg-red-900/30 border border-red-500 rounded-lg">
                    <p className="text-red-300 text-sm font-semibold">{promoErrore}</p>
                  </div>
                )}
              </div>
            )}

            {/* ── Prevendita in uso ──────────────────────────────────────────
                Resta visibile per tutto lo step 1: il cliente deve sapere che
                sta spendendo un utilizzo, e poter tornare indietro. I vincoli
                che non tornano compaiono qui, non al pagamento. */}
            {prevenditaScelta && (
              <div className="border border-white/30 bg-white/5 rounded-lg p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-xs text-gray-400 uppercase tracking-wider">
                      {t({ it: 'Stai usando una prevendita', en: 'You are using a pre-sale' })}
                    </p>
                    <p className="text-white font-bold mt-1">{prevenditaScelta.nome}</p>
                    <p className="text-xs text-gray-400 mt-1">
                      {utilizziResidui(prevenditaScelta)} {t({ it: 'utilizzi disponibili', en: 'uses available' })}
                      {prevenditaScelta.km_inclusi >= 9999 ? ` · ${t({ it: 'Km illimitati', en: 'Unlimited km' })}`
                        : prevenditaScelta.km_inclusi > 0 && ` · ${prevenditaScelta.km_inclusi} km ${t({ it: 'inclusi', en: 'included' })}`}
                      {prevenditaScelta.assicurazione_inclusa && ` · ${prevenditaScelta.assicurazione_inclusa}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setPrevenditaScelta(null); setModalitaDecisa(false); }}
                    className="text-xs text-gray-400 hover:text-white underline whitespace-nowrap"
                  >
                    {t({ it: 'Cambia', en: 'Change' })}
                  </button>
                </div>
                {prevenditaInVerifica && (
                  <p className="text-xs text-gray-500 mt-3">
                    {t({ it: 'Controllo delle condizioni in corso...', en: 'Checking the conditions...' })}
                  </p>
                )}
                {prevenditaErrore && (
                  <div className="mt-3 p-3 bg-red-900/30 border border-red-500 rounded-lg">
                    <p className="text-red-300 text-sm font-semibold">{prevenditaErrore}</p>
                    <p className="text-red-300/80 text-xs mt-1">
                      {t({
                        it: 'Cambia le date, oppure torna indietro e paga normalmente.',
                        en: 'Change the dates, or go back and pay as usual.',
                      })}
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Car Image Preview */}
            <div className="mb-6">
              <img
                src={item.image}
                alt={item.name}
                className="w-full h-48 object-contain rounded-lg border border-gray-700 bg-gray-800/30"
              />
              <h2 className="text-2xl font-bold text-white mt-3">{item.name}</h2>
              {/* Prezzo base nascosto */}
            </div>

            {/* Tariffa warning — show when return time is 30+ min after default (pickupTime - 1h30) */}
            {(() => {
              if (!formData.pickupTime || !formData.returnTime) return null;
              const [pH, pM] = formData.pickupTime.split(':').map(Number);
              const [rH, rM] = formData.returnTime.split(':').map(Number);
              const defaultReturnMin = pH * 60 + pM - 90; // pickupTime - 1h30
              const returnMin = rH * 60 + rM;
              if (returnMin >= defaultReturnMin + 30) return (
                <div className="p-3 bg-red-900/30 border border-red-500 rounded-lg">
                  <p className="text-red-300 font-semibold text-sm">{t({ it: "La tariffa può subire variazioni", en: "The rate may change" })}</p>
                  <p className="text-red-300/80 text-xs mt-1">{t({ it: "La restituzione del veicolo è prevista entro 1 ora e 30 minuti prima dell'orario di uscita, al fine di evitare eventuali variazioni.", en: "The vehicle must be returned within 1 hour and 30 minutes before the pick-up time, to avoid any changes." })}</p>
                </div>
              );
              return null;
            })()}

            {isFromSearch ? (
              /* Read-only summary when coming from Prenota Ora search */
              <div className="p-4 rounded-lg border border-gray-700 bg-gray-800/30 space-y-2">
                <h3 className="text-sm font-semibold text-gray-400 uppercase tracking-wider mb-3">{t({ it: "Riepilogo Prenotazione", en: "Booking Summary" })}</h3>
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <span className="text-gray-500 block text-xs">{t({ it: "Ritiro", en: "Pick-up" })}</span>
                    <span className="text-white">{new Date(formData.pickupDate).toLocaleDateString(dateLocale(lang), { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' })}</span>
                    <span className="text-gray-400 ml-1">{formData.pickupTime}</span>
                  </div>
                  <div>
                    <span className="text-gray-500 block text-xs">{t({ it: "Restituzione", en: "Return" })}</span>
                    <span className="text-white">{new Date(formData.returnDate).toLocaleDateString(dateLocale(lang), { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' })}</span>
                    <span className="text-gray-400 ml-1">{formData.returnTime}</span>
                  </div>
                  <div className="col-span-2">
                    <span className="text-gray-500 block text-xs">{t({ it: "Luogo", en: "Location" })}</span>
                    <span className="text-white">{
                      pickupLocs.find(l => l.id === formData.pickupLocation)?.label?.it
                      || (formData.pickupLocation === 'dr7-cagliari' ? t({ it: "DR7 Cagliari — Viale Marconi 229, 09131", en: "DR7 Cagliari — Viale Marconi 229, 09131" }) : null)
                      || new URLSearchParams(window.location.search).get('pickupLocLabel')
                      || formData.pickupLocation
                    }</span>
                  </div>
                </div>
              </div>
            ) : (
            <>
            <div>
              <h3 className="text-lg font-semibold text-white mb-2">{t({ it: 'SELEZIONE LUOGO', en: 'LOCATION SELECTION' })}</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="text-sm text-gray-400 font-semibold mb-2 block">{t({ it: "Luogo di ritiro *", en: "Pick-up location *" })}</label>
                  {pickupLocs.map(loc => (
                    <div key={loc.id} className="flex items-start mt-2 p-2 rounded hover:bg-gray-800/30 transition-colors">
                      <input type="radio" id={`pickup-${loc.id}`} name="pickupLocation" value={loc.id} checked={formData.pickupLocation === loc.id} onChange={handleChange} className="w-4 h-4 mt-1 text-white bg-gray-700 border-gray-600 focus:ring-white" />
                      <label htmlFor={`pickup-${loc.id}`} className="ml-2 text-white flex-1">
                        {getTranslated(loc.label)}
                      </label>
                    </div>
                  ))}
                  {errors.pickupLocation && <p className="text-xs text-red-400 mt-2">{errors.pickupLocation}</p>}
                </div>
                <div>
                  <label className="text-sm text-gray-400 font-semibold mb-2 block">{t({ it: "Luogo di riconsegna *", en: "Drop-off location *" })}</label>
                  {returnLocs.map(loc => (
                    <div key={loc.id} className="flex items-start mt-2 p-2 rounded hover:bg-gray-800/30 transition-colors">
                      <input type="radio" id={`return-${loc.id}`} name="returnLocation" value={loc.id} checked={formData.returnLocation === loc.id} onChange={handleChange} className="w-4 h-4 mt-1 text-white bg-gray-700 border-gray-600 focus:ring-white" />
                      <label htmlFor={`return-${loc.id}`} className="ml-2 text-white flex-1">
                        {getTranslated(loc.label)}
                      </label>
                    </div>
                  ))}
                  {errors.returnLocation && <p className="text-xs text-red-400 mt-2">{errors.returnLocation}</p>}
                </div>
              </div>

              {/* Cerca il posto invece di scriverlo (03/09/2026).

                  Qui il cliente doveva battere via, civico, CAP, citta',
                  provincia E i chilometri dalla sede: sei campi, e i km li
                  tirava a indovinare. Ora scrive il nome del posto (o la
                  via), sceglie dalla tendina e i campi si riempiono da soli,
                  km compresi. Restano modificabili a mano: se la ricerca non
                  trova il posto, il modulo funziona esattamente come prima. */}
              {/* Delivery address — PICKUP domicilio */}
              {formData.pickupLocation === 'home_delivery' && (
                <div className="mt-4 p-4 rounded-lg border border-gray-700 bg-gray-800/40">
                  <label className="text-sm text-white font-semibold mb-3 block">{t({ it: "Indirizzo consegna veicolo *", en: "Vehicle delivery address *" })}</label>
                  <div className="mb-3">
                    <AddressAutocomplete
                      value={ricercaConsegna}
                      onChange={setRicercaConsegna}
                      onSelect={(d) => void applicaLuogoConsegna('Pickup', d)}
                      placeholder={t({ it: "Cerca il posto: hotel, aeroporto, via…", en: "Search the place: hotel, airport, street…" })}
                      className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none"
                    />
                    <p className="text-xs text-gray-500 mt-1">{t({ it: "Scegli dalla tendina e i campi qui sotto si riempiono da soli, chilometri compresi.", en: "Pick from the list and the fields below fill in on their own, distance included." })}</p>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2 sm:col-span-1">
                      <input type="text" placeholder={t({ it: "Via *", en: "Street *" })} value={formData.deliveryPickupVia || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryPickupVia: e.target.value }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    </div>
                    <div className="col-span-2 sm:col-span-1">
                      <input type="text" placeholder={t({ it: "N. civico *", en: "House no. *" })} value={formData.deliveryPickupNumero || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryPickupNumero: e.target.value }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    </div>
                    <input type="text" placeholder={t({ it: "CAP *", en: "Postcode *" })} value={formData.deliveryPickupCap || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryPickupCap: e.target.value }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    <input type="text" placeholder={t({ it: "Città *", en: "City *" })} value={formData.deliveryPickupCitta || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryPickupCitta: e.target.value }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    <input type="text" placeholder={t({ it: "Provincia *", en: "Province *" })} value={formData.deliveryPickupProvincia || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryPickupProvincia: e.target.value }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    <div>
                      <input type="number" min="1" placeholder={t({ it: "Km dalla sede *", en: "Km from our office *" })} value={formData.deliveryPickupKm || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryPickupKm: parseInt(e.target.value) || 0 }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    </div>
                  </div>
                  {formData.deliveryPickupKm > 0 && (
                    <p className="text-sm text-white mt-3 font-semibold">
                      {t({ it: "Costo consegna:", en: "Delivery cost:" })} {formData.deliveryPickupKm} km × €{ACTIVE_DELIVERY_PRICE_PER_KM} = €{(formData.deliveryPickupKm * ACTIVE_DELIVERY_PRICE_PER_KM).toFixed(2)}
                    </p>
                  )}
                  <p className="text-xs text-gray-500 mt-2">{t({ it: "La distanza sarà verificata da DR7. In caso di discrepanza, verrà applicata la distanza reale.", en: "The distance will be verified by DR7. If it differs, the actual distance will be applied." })}</p>
                </div>
              )}

              {/* Delivery address — RETURN domicilio */}
              {formData.returnLocation === 'home_delivery' && (
                <div className="mt-4 p-4 rounded-lg border border-gray-700 bg-gray-800/40">
                  <label className="text-sm text-white font-semibold mb-3 block">{t({ it: "Indirizzo ritiro/riconsegna veicolo *", en: "Vehicle pick-up/drop-off address *" })}</label>
                  <div className="mb-3">
                    <AddressAutocomplete
                      value={ricercaRiconsegna}
                      onChange={setRicercaRiconsegna}
                      onSelect={(d) => void applicaLuogoConsegna('Return', d)}
                      placeholder={t({ it: "Cerca il posto: hotel, aeroporto, via…", en: "Search the place: hotel, airport, street…" })}
                      className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none"
                    />
                    <p className="text-xs text-gray-500 mt-1">{t({ it: "Scegli dalla tendina e i campi qui sotto si riempiono da soli, chilometri compresi.", en: "Pick from the list and the fields below fill in on their own, distance included." })}</p>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="col-span-2 sm:col-span-1">
                      <input type="text" placeholder={t({ it: "Via *", en: "Street *" })} value={formData.deliveryReturnVia || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryReturnVia: e.target.value }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    </div>
                    <div className="col-span-2 sm:col-span-1">
                      <input type="text" placeholder={t({ it: "N. civico *", en: "House no. *" })} value={formData.deliveryReturnNumero || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryReturnNumero: e.target.value }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    </div>
                    <input type="text" placeholder={t({ it: "CAP *", en: "Postcode *" })} value={formData.deliveryReturnCap || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryReturnCap: e.target.value }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    <input type="text" placeholder={t({ it: "Città *", en: "City *" })} value={formData.deliveryReturnCitta || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryReturnCitta: e.target.value }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    <input type="text" placeholder={t({ it: "Provincia *", en: "Province *" })} value={formData.deliveryReturnProvincia || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryReturnProvincia: e.target.value }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    <div>
                      <input type="number" min="1" placeholder={t({ it: "Km dalla sede *", en: "Km from our office *" })} value={formData.deliveryReturnKm || ''} onChange={(e) => setFormData(prev => ({ ...prev, deliveryReturnKm: parseInt(e.target.value) || 0 }))} className="w-full px-3 py-2 rounded bg-gray-900 border border-gray-600 text-white text-sm placeholder-gray-500 focus:border-white focus:outline-none" />
                    </div>
                  </div>
                  {formData.deliveryReturnKm > 0 && (
                    <p className="text-sm text-white mt-3 font-semibold">
                      {t({ it: "Costo riconsegna:", en: "Collection cost:" })} {formData.deliveryReturnKm} km × €{ACTIVE_DELIVERY_PRICE_PER_KM} = €{(formData.deliveryReturnKm * ACTIVE_DELIVERY_PRICE_PER_KM).toFixed(2)}
                    </p>
                  )}
                  <p className="text-xs text-gray-500 mt-2">{t({ it: "La distanza sarà verificata da DR7. In caso di discrepanza, verrà applicata la distanza reale.", en: "The distance will be verified by DR7. If it differs, the actual distance will be applied." })}</p>
                </div>
              )}

              {/* Legacy delivery info removed — replaced by structured address fields above */}
            </div>


            {/* Utilitarie deadline - calendar max date handles blocking, no message needed */}

            {/* Availability is handled directly by date picker validation — no separate box needed */}

            <div>
              <h3 className="text-lg font-semibold text-white mb-4">{t({ it: 'SELEZIONE DATA E ORA', en: 'DATE AND TIME SELECTION' })}</h3>
              <div className="space-y-4">
                {/* Ritiro: prima il giorno, poi gli orari liberi di quel giorno */}
                <div className="p-4 rounded-lg border border-gray-700 bg-gray-800/30">
                  <h4 className="text-white font-semibold mb-3">{t({ it: 'Ritiro del veicolo', en: 'Vehicle pick-up' })}</h4>
                  <button
                    type="button"
                    onClick={() => setCalendarioAperto('ritiro')}
                    className={`w-full bg-gray-800 rounded-md px-3 py-2.5 text-left text-white text-sm border-2 transition-colors min-h-[44px] ${errors.pickupDate || (formData.pickupDate && availabilityError)
                      ? 'border-red-500'
                      : formData.pickupDate && formData.pickupTime
                        ? 'border-green-500'
                        : 'border-gray-700 hover:border-white'
                      }`}
                  >
                    {formData.pickupDate
                      ? `${etichettaGiorno(formData.pickupDate)}${formData.pickupTime ? ` · ${formData.pickupTime}` : ''}`
                      : t({ it: 'Scegli giorno e ora di ritiro', en: 'Choose pick-up day and time' })}
                  </button>
                  {errors.pickupDate && (
                    <p className="text-xs text-red-400 mt-1">{errors.pickupDate}</p>
                  )}
                </div>

                {/* Riconsegna */}
                <div className="p-4 rounded-lg border border-gray-700 bg-gray-800/30">
                  <h4 className="text-white font-semibold mb-3">{t({ it: 'Riconsegna del veicolo', en: 'Vehicle drop-off' })}</h4>
                  <button
                    type="button"
                    disabled={!formData.pickupDate || !formData.pickupTime}
                    onClick={() => setCalendarioAperto('riconsegna')}
                    className={`w-full bg-gray-800 rounded-md px-3 py-2.5 text-left text-white text-sm border-2 transition-colors min-h-[44px] ${!formData.pickupDate || !formData.pickupTime
                      ? 'border-gray-700 opacity-50 cursor-not-allowed'
                      : errors.returnDate || errors.date || (formData.returnDate && availabilityError)
                        ? 'border-red-500'
                        : formData.returnDate && formData.returnTime
                          ? 'border-green-500'
                          : 'border-gray-700 hover:border-white'
                      }`}
                  >
                    {formData.returnDate
                      ? `${etichettaGiorno(formData.returnDate)}${formData.returnTime ? ` · ${formData.returnTime}` : ''}`
                      : t({ it: 'Scegli giorno e ora di riconsegna', en: 'Choose drop-off day and time' })}
                  </button>
                  {(errors.returnDate || errors.date) && (
                    <p className="text-xs text-red-400 mt-1">{errors.returnDate || errors.date}</p>
                  )}
                  {!formData.pickupDate && (
                    <p className="text-xs text-gray-400 mt-1">{t({ it: "Seleziona prima la data di ritiro", en: "Select the pick-up date first" })}</p>
                  )}
                  {formData.pickupDate && !formData.pickupTime && (
                    <p className="text-xs text-gray-400 mt-1">{t({ it: "Seleziona prima l'ora di ritiro", en: "Select the pick-up time first" })}</p>
                  )}
                  <p className="text-xs text-gray-400 mt-1">{formData.pickupDate && formData.returnDate === formData.pickupDate
                    ? t({ it: "Riconsegna in giornata: si paga comunque una giornata intera. L'ora resta modificabile", en: "Same-day drop-off: still billed as one full day. The time stays editable" })
                    : t({ it: "L'ora si propone da sola (ritiro - 1h30) e resta modificabile", en: "The time is proposed automatically (pick-up - 1h30) and stays editable" })}</p>

                  <CalendarioGiornoOrario
                    aperto={calendarioAperto === 'ritiro'}
                    onClose={() => setCalendarioAperto(null)}
                    minDate={earliestAvailability?.earliestAvailableDate && earliestAvailability.earliestAvailableDate > today
                      ? earliestAvailability.earliestAvailableDate
                      : today}
                    maxDate={isUtilitaria ? UTILITARIE_MAX_DATE : maxBookableDate}
                    orariDelGiorno={getValidPickupTimes}
                    dataIniziale={formData.pickupDate}
                    oraIniziale={formData.pickupTime}
                    titolo={t({ it: 'Ritiro: scegli il giorno', en: 'Pick-up: choose the day' })}
                    onConferma={(data, ora) => {
                      // 2026-09-12 (direzione): scegliendo il giorno di ritiro
                      // la riconsegna si propone nello STESSO giorno — si puo'
                      // noleggiare anche per poche ore e si paga comunque una
                      // giornata intera. Si prende l'ultima fascia di
                      // riconsegna utile dopo il ritiro; se quel giorno non ne
                      // ha nessuna si torna al giorno dopo con ritiro - 1h30,
                      // come faceva la vecchia tendina.
                      const [y, m, g] = data.split('-').map(Number);
                      const dopo = new Date(y, m - 1, g + 1);
                      const giornoDopo = `${dopo.getFullYear()}-${String(dopo.getMonth() + 1).padStart(2, '0')}-${String(dopo.getDate()).padStart(2, '0')}`;
                      const retMin = Math.max(0, Number(ora.split(':')[0]) * 60 + Number(ora.split(':')[1]) - 90);
                      const oraRiconsegna = `${String(Math.floor(retMin / 60)).padStart(2, '0')}:${String(retMin % 60).padStart(2, '0')}`;
                      const orariStessoGiorno = computeValidReturnTimes(data, data, ora);
                      const ultimaStessoGiorno = orariStessoGiorno.length > 0
                        ? orariStessoGiorno[orariStessoGiorno.length - 1]
                        : null;
                      setFormData(prev => ({
                        ...prev,
                        pickupDate: data,
                        pickupTime: ora,
                        returnDate: ultimaStessoGiorno ? data : giornoDopo,
                        returnTime: ultimaStessoGiorno || oraRiconsegna,
                      }));
                      setErrors(prev => ({ ...prev, pickupDate: '', pickupTime: '', date: '' }));
                    }}
                  />

                  <CalendarioGiornoOrario
                    aperto={calendarioAperto === 'riconsegna'}
                    onClose={() => setCalendarioAperto(null)}
                    // Stesso giorno del ritiro ammesso: il noleggio a ore si
                    // paga come una giornata intera.
                    minDate={formData.pickupDate || today}
                    maxDate={isUtilitaria ? UTILITARIE_MAX_DATE : maxReturnDate}
                    orariDelGiorno={getValidReturnTimes}
                    dataIniziale={formData.returnDate}
                    oraIniziale={formData.returnTime}
                    titolo={t({ it: 'Riconsegna: scegli il giorno', en: 'Drop-off: choose the day' })}
                    onConferma={(data, ora) => {
                      setFormData(prev => ({ ...prev, returnDate: data, returnTime: ora }));
                      setErrors(prev => ({ ...prev, returnDate: '', returnTime: '', date: '' }));
                    }}
                  />

                  {/* Vehicle Availability Check */}
                  {isCheckingAvailability && (
                    <div className="mt-4 p-3 bg-blue-900/20 border border-blue-600 rounded-lg">
                      <p className="text-blue-300 text-sm">{t({ it: "Verifica disponibilità veicolo...", en: "Checking vehicle availability..." })}</p>
                    </div>
                  )}
                  {availabilityError && (
                    <div className="mt-4 p-4 bg-red-900/30 border-2 border-red-500 rounded-lg">
                      <p className="text-red-300 font-semibold">{availabilityError}</p>
                    </div>
                  )}
                  {partialUnavailabilityWarning && !availabilityError && (
                    <div className="mt-4 p-4 bg-gray-800/50 border-2 border-white/40 rounded-lg">
                      <p className="text-white font-semibold">{partialUnavailabilityWarning}</p>
                    </div>
                  )}
                  {shortSlotWarning && !availabilityError && (
                    <div className="mt-4 p-4 bg-amber-900/30 border-2 border-amber-500 rounded-lg">
                      <p className="text-amber-200 font-semibold">{shortSlotWarning}</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Info message about KM */}
              <div className="mt-6 p-3 bg-gray-800/50 border border-gray-700 rounded-lg">
                <p className="text-gray-400 text-xs text-center">
                  {t({ it: "La tariffa finale può subire variazioni in base a orari, disponibilità e durata effettiva del noleggio.", en: "The final rate may vary depending on times, availability and the actual rental duration." })}
                </p>
              </div>
            </div>

            {/* 20/09/2026 (direzione): chi guida e dove abita decidono kasko,
                km, secondo guidatore e cauzione. Si chiede qui, al primo passo,
                cosi' i prezzi del passo Opzioni sono gia' quelli giusti. Resta
                una dichiarazione: i documenti caricati alla fine hanno l'ultima
                parola e fanno ricalcolare il totale. */}
            {(!fasciaNota || !residenzaNota) && (
            <div>
              <h3 className="text-lg font-semibold text-white mb-4">{t({ it: 'CHI GUIDA', en: 'WHO IS DRIVING' })}</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {!fasciaNota && (
                <div>
                  <p className="text-sm text-gray-400 font-semibold mb-2">{t({ it: "Età del conducente *", en: "Driver's age *" })}</p>
                  {([
                    { id: 'TIER_2' as DriverTier, label: t({ it: '26 anni o più', en: '26 or over' }) },
                    { id: 'TIER_1' as DriverTier, label: t({ it: 'Meno di 26 anni', en: 'Under 26' }) },
                  ]).map(opzione => (
                    <div key={opzione.id} className="flex items-start mt-2 p-2 rounded hover:bg-gray-800/30 transition-colors">
                      <input
                        type="radio"
                        id={`fascia-${opzione.id}`}
                        name="fasciaDichiarata"
                        checked={(driverTierInfo?.tier || fasciaDichiarata) === opzione.id}
                        onChange={() => setFasciaDichiarata(opzione.id)}
                        disabled={!!driverTierInfo?.tier}
                        className="h-4 w-4 mt-1 text-white bg-gray-700 border-gray-600 focus:ring-white disabled:opacity-60"
                      />
                      <label htmlFor={`fascia-${opzione.id}`} className="ml-2 text-white flex-1">{opzione.label}</label>
                    </div>
                  ))}
                </div>
                )}
                {!residenzaNota && (
                <div>
                  <p className="text-sm text-gray-400 font-semibold mb-2">{t({ it: "Residenza *", en: "Residence *" })}</p>
                  {([
                    { id: 'RESIDENT' as const, label: t({ it: 'Residente in Sardegna', en: 'Resident in Sardinia' }) },
                    { id: 'NON_RESIDENT' as const, label: t({ it: 'Fuori dalla Sardegna o estero', en: 'Outside Sardinia or abroad' }) },
                  ]).map(opzione => (
                    <div key={opzione.id} className="flex items-start mt-2 p-2 rounded hover:bg-gray-800/30 transition-colors">
                      <input
                        type="radio"
                        id={`residenza-${opzione.id}`}
                        name="residenzaDichiarata"
                        checked={((customerProvinciaResidenza || '').trim()
                          ? (isNonResidentCustomer ? 'NON_RESIDENT' : 'RESIDENT')
                          : residenzaDichiarata) === opzione.id}
                        onChange={() => setResidenzaDichiarata(opzione.id)}
                        disabled={!!(customerProvinciaResidenza || '').trim()}
                        className="h-4 w-4 mt-1 text-white bg-gray-700 border-gray-600 focus:ring-white disabled:opacity-60"
                      />
                      <label htmlFor={`residenza-${opzione.id}`} className="ml-2 text-white flex-1">{opzione.label}</label>
                    </div>
                  ))}
                </div>
                )}
              </div>
              <p className="text-xs text-gray-500 mt-2">
                {t({
                  it: 'Servono a calcolare assicurazione, chilometri e cauzione. I documenti caricati alla fine confermano il dato.',
                  en: 'Used to work out insurance, mileage and deposit. The documents uploaded at the end confirm it.',
                })}
              </p>
              {errors.fasciaDichiarata && <p className="text-xs text-red-400 mt-2">{errors.fasciaDichiarata}</p>}
              {errors.residenzaDichiarata && <p className="text-xs text-red-400 mt-1">{errors.residenzaDichiarata}</p>}
            </div>
            )}
            </>
            )}
          </div>
          <div className="space-y-8">
            {/* === A. ASSICURAZIONE (tier-conditional) === */}
            <section>
              <h3 className="text-lg font-bold text-white mb-4">{t({ it: "A. COPERTURA ASSICURATIVA", en: "A. INSURANCE COVER" })}</h3>
              <p className="text-sm text-gray-400 mb-4">{t({ it: "Seleziona il livello di protezione desiderato.", en: "Choose the level of protection you want." })}</p>
              <div className="space-y-3">
                {insuranceOptions.map(opt => {
                  const isSelected = formData.insuranceOption === opt.id;
                  const isRCA = isRcaOpt(opt);
                  return (
                    <div
                      key={opt.id}
                      className={`p-4 rounded-lg border-2 cursor-pointer transition-colors ${isSelected
                        ? isRCA ? 'border-red-500 bg-red-500/10' : 'border-green-500 bg-green-500/10'
                        : 'border-gray-600 hover:border-gray-500'}`}
                      onClick={() => {
                        setFormData(prev => ({
                          ...prev,
                          insuranceOption: opt.id,
                          // If selecting RCA, force credit_card deposit (mandatory)
                          depositOption: isRcaOpt(opt) ? 'credit_card' : (prev.depositOption === 'no_deposit' ? '' : prev.depositOption),
                        }));
                      }}
                    >
                      <div className="flex items-center">
                        <input
                          type="radio"
                          name="insuranceOption"
                          value={opt.id}
                          checked={isSelected}
                          onChange={() => {}}
                          className="w-4 h-4 flex-shrink-0"
                        />
                        <div className="ml-3 flex-1">
                          <div className="flex justify-between items-center">
                            <span className="font-bold text-white">{opt.name}</span>
                            <span className={`font-bold ${isRCA ? 'text-gray-400' : 'text-white'}`}>
                              {opt.dailyPrice > 0 ? `€${opt.dailyPrice}${t({ it: '/giorno', en: '/day' })}` : t({ it: 'Inclusa', en: 'Included' })}
                            </span>
                          </div>
                          {!isRCA && (
                            <p className="text-xs text-gray-400 mt-1">{opt.coverage}</p>
                          )}
                          <p className="text-xs mt-1 text-gray-300">
                            {t({ it: "Da risarcire:", en: "Excess:" })} {opt.deductible}
                          </p>
                          {isRCA && isSelected && opt.mandatoryDeposit && (
                            <div className="mt-2 p-2 bg-red-900/30 border border-red-500/50 rounded">
                              <p className="text-red-300 text-xs font-semibold">
                                {t({ it: "ATTENZIONE: Senza Kasko è richiesta una cauzione obbligatoria di", en: "WARNING: Without Kasko cover a mandatory deposit is required of" })} €{opt.mandatoryDeposit.toLocaleString()}
                              </p>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* === B. CHILOMETRI === */}
            <section className="border-t border-gray-700 pt-6">
              <h3 className="text-lg font-bold text-white mb-4">{t({ it: "B. CHILOMETRI", en: "B. MILEAGE" })}</h3>
              {/* 2026-05-16: rendering unificato del blocco Km per TUTTI i veicoli.
                  Prima esisteva un branch separato "non-SUPERCAR" che mostrava
                  pacchetti come selezione singola (no + buttons, no qty),
                  perdendo i pacchetti cumulativi per Porsche 911 / categorie
                  custom (Hypercar, Suv Luxury). Forziamo sempre il branch nuovo
                  cosi' la stessa UI vale per ogni categoria con pacchetti
                  configurati in Centralina Pro. */}
              {true ? (
                <div className="space-y-3">
                  {/* KM inclusi (auto-calcolati da Centralina) */}
                  <div
                    className={`p-4 rounded-lg border-2 cursor-pointer transition-colors ${(formData.kmPackageType === 'none' && Object.values(formData.kmPackages || {}).every(q => !q))
                      ? 'border-green-500 bg-green-500/10'
                      : 'border-gray-600 hover:border-gray-500'}`}
                    onClick={() => setFormData(prev => ({ ...prev, kmPackageType: 'none' as any, kmPackages: {} }))}
                  >
                    <div className="flex justify-between items-center">
                      <div>
                        <span className="font-bold text-white">{includedKm >= 9999 ? t({ it: 'Illimitati', en: 'Unlimited' }) : includedKm > 0 ? `${includedKm} ${t({ it: 'km inclusi', en: 'km included' })}` : t({ it: 'KM inclusi nel noleggio', en: 'KM included in the rental' })}</span>
                        <p className="text-sm text-gray-400">{t({ it: "Calcolati in base alla durata del noleggio", en: "Calculated on the rental duration" })}</p>
                      </div>
                      <span className="font-bold text-green-400">{t({ it: "Inclusi", en: "Included" })}</span>
                    </div>
                  </div>
                  {/* === PACCHETTI KM (2026-05-16) ===
                      Pacchetti KM extra acquistabili (es. Pacchetto 100 km a
                      sconto). Letti da Centralina Pro per categoria.
                      Mostrati fra "Km inclusi" e "Km illimitati". */}
                  {(() => {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    const rawCat = String(((item as any).category ?? '')).toLowerCase().trim()
                    const pkgs = resolvePacchetti(rawCat, configOverlay?.pacchettiByCategory)
                    if (pkgs.length === 0) return null
                    return pkgs.map((pkg: any) => {
                      // 2026-05-16: pacchetti CUMULATIVI con qty per ciascuno.
                      // Sempre visibile selettore − qty +. max = 1 (toggle) per
                      // pacchetti non quantity-buyable, max = max_quantity
                      // altrimenti (default 2). qty=0 → non selezionato.
                      const isQtyBuyable = !!pkg.is_quantity_buyable
                      const maxQty = isQtyBuyable ? Math.max(1, Number(pkg.max_quantity) || 2) : 1
                      const qty = formData.kmPackages?.[pkg.id] || 0
                      const isSelected = qty > 0
                      const isUnlimitedActive = formData.kmPackageType === 'unlimited'
                      const setQty = (q: number) => {
                        const clamped = Math.max(0, Math.min(maxQty, q))
                        setFormData(prev => {
                          const next = { ...(prev.kmPackages || {}) }
                          if (clamped === 0) delete next[pkg.id]
                          else next[pkg.id] = clamped
                          // Selezionando un pacchetto disattiva automaticamente "illimitati"
                          const nextType = clamped > 0 && prev.kmPackageType === 'unlimited'
                            ? 'none' as any
                            : prev.kmPackageType
                          return { ...prev, kmPackages: next, kmPackageType: nextType }
                        })
                      }
                      return (
                        <div key={pkg.id}
                          className={`p-4 rounded-lg border-2 transition-colors ${
                            isUnlimitedActive ? 'opacity-50 border-gray-700'
                            : isSelected ? 'border-dr7-gold bg-dr7-gold/10'
                            : 'border-gray-600 hover:border-gray-500 cursor-pointer'
                          }`}
                          onClick={() => { if (!isSelected && !isUnlimitedActive) setQty(1) }}
                        >
                          <div className="flex justify-between items-center gap-3">
                            <div className="flex-1 min-w-0">
                              <span className="font-bold text-white">{pkg.label} ({pkg.km} km)</span>
                              <p className="text-sm text-gray-400">
                                {pkg.sconto_pct > 0
                                  ? `${t({ it: 'Sconto', en: 'Discount' })} ${pkg.sconto_pct}% ${t({ it: 'sul sforo', en: 'on excess mileage' })} (${pkg.km} ${t({ it: 'km a prezzo agevolato', en: 'km at a reduced price' })})`
                                  : `${pkg.km} ${t({ it: 'km extra inclusi nel pacchetto', en: 'extra km included in the package' })}`}
                                {isQtyBuyable && !isSelected && (
                                  <span className="block text-xs text-dr7-gold mt-1">{t({ it: "+ Aggiungi più volte (max", en: "+ Add more than once (max" })} {maxQty})</span>
                                )}
                              </p>
                              {isSelected && qty > 1 && (
                                <p className="text-xs text-dr7-gold font-semibold mt-1">{t({ it: "Totale:", en: "Total:" })} {qty * pkg.km} km · {formatPrice(pkg.price * qty)}</p>
                              )}
                            </div>
                            {isSelected ? (
                              <div className="flex items-center gap-2">
                                <button type="button" disabled={isUnlimitedActive} onClick={(e) => { e.stopPropagation(); setQty(qty - 1) }}
                                  className="w-8 h-8 bg-gray-700 text-white text-xl font-bold leading-none flex items-center justify-center hover:bg-gray-600 disabled:opacity-50">−</button>
                                <span className="text-white font-bold min-w-[1.5rem] text-center">{qty}</span>
                                <button type="button" disabled={isUnlimitedActive || qty >= maxQty} onClick={(e) => { e.stopPropagation(); setQty(qty + 1) }}
                                  className="w-8 h-8 bg-white text-black text-xl font-bold leading-none flex items-center justify-center hover:bg-gray-200 disabled:opacity-50" title={t({ it: "Aggiungi pacchetto", en: "Add package" })}>+</button>
                                <span className="font-bold text-dr7-gold ml-2">+{formatPrice(pkg.price * qty)}</span>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-dr7-gold">+{formatPrice(pkg.price)}</span>
                                <button type="button" disabled={isUnlimitedActive} onClick={(e) => { e.stopPropagation(); setQty(1) }}
                                  className="w-8 h-8 bg-white text-black text-xl font-bold leading-none flex items-center justify-center hover:bg-gray-200 disabled:opacity-50" title={t({ it: "Aggiungi pacchetto", en: "Add package" })}>+</button>
                              </div>
                            )}
                          </div>
                        </div>
                      )
                    })
                  })()}
                  {/* KM illimitati (supplemento) — SOLO se prezzo > 0
                      (l'opzione viene nascosta dall'admin via toggle OFF
                      o se semplicemente il prezzo non e' configurato).
                      BUG FIX 2026-05-16: prima l'opzione veniva sempre mostrata
                      anche con prezzo 0 → cliente prenotava km illimitati a €0
                      (revenue loss). */}
                  {(() => {
                    const tier = (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2'
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    const rawCat = String(((item as any).category ?? '')).toLowerCase().trim()
                    const byCat = configOverlay?.unlimitedKmByCategory
                    // 2026-05-22: distingui "configurato a 0" da "non configurato".
                    // Admin puo' attivare Km illimitati con prezzo 0 (gratis/incluso)
                    // → l'opzione DEVE mostrarsi come "Incluso".
                    // Se invece la categoria NON ha unlimitedKmByCategory[cat][tier]
                    // (undefined), l'opzione resta nascosta.
                    let unlimitedPrice: number | null = null
                    if (rawCat && byCat) {
                      const aliases = (rawCat === 'supercars' || rawCat === 'supercar') ? ['supercars', 'exotic', 'supercar']
                                    : rawCat === 'exotic' ? ['exotic', 'supercars', 'supercar']
                                    : [rawCat]
                      for (const k of aliases) {
                        const v = byCat[k]?.[tier]
                        if (typeof v === 'number') { unlimitedPrice = v; break }
                      }
                    }
                    if (unlimitedPrice === null) return null
                    // 2026-05-22: se la categoria ha km_included.unlimited=true
                    // (urban) la card standard mostra gia' "Illimitati - Inclusi".
                    // Niente duplicato. Controllo sulla CONFIG (statica), non
                    // su includedKm dinamico — altrimenti al click si vedeva
                    // riapparire la card duplicata.
                    if (getKmIncludedForVehicle((item as any).category, vehicleType) === null) return null
                    return (
                      <div
                        className={`p-4 rounded-lg border-2 cursor-pointer transition-colors ${formData.kmPackageType === 'unlimited'
                          ? 'border-white/40 bg-white/10'
                          : 'border-gray-600 hover:border-gray-500'}`}
                        onClick={() => setFormData(prev => ({ ...prev, kmPackageType: 'unlimited' as any }))}
                      >
                        <div className="flex justify-between items-center">
                          <div>
                            <span className="font-bold text-white">{t({ it: "Km illimitati", en: "Unlimited km" })}</span>
                            <p className="text-sm text-gray-400">{t({ it: "Senza limiti di percorrenza", en: "Unlimited mileage" })}</p>
                          </div>
                          <span className="font-bold text-white">{unlimitedPrice > 0 ? `+€${unlimitedPrice}${t({ it: '/giorno', en: '/day' })}` : t({ it: 'Incluso', en: 'Included' })}</span>
                        </div>
                      </div>
                    )
                  })()}
                </div>
              ) : (
                // Non-supercar km selection
                <div className="space-y-3">
                  {/* Standard auto-calculated km option */}
                  <div
                    className={`p-4 rounded-lg border-2 cursor-pointer transition-colors ${(formData.kmPackageType === 'none' && Object.values(formData.kmPackages || {}).every(q => !q))
                      ? 'border-green-500 bg-green-500/10'
                      : 'border-gray-600 hover:border-gray-500'}`}
                    onClick={() => setFormData(prev => ({ ...prev, kmPackageType: 'none' as any, kmPackages: {} }))}
                  >
                    <div className="flex justify-between items-center">
                      <div>
                        <span className="font-bold text-white">{calculateIncludedKm(duration.days || 1, getKmIncludedForVehicle((item as any).category, vehicleType)) || 0} {t({ it: 'km inclusi', en: 'km included' })}</span>
                        <p className="text-sm text-gray-400">{t({ it: "Calcolati sulla durata del noleggio (", en: "Calculated on the rental duration (" })}{duration.days || 1} {(duration.days || 1) === 1 ? t({ it: 'giorno', en: 'day' }) : t({ it: 'giorni', en: 'days' })})</p>
                      </div>
                      <span className="font-bold text-green-400">{t({ it: "Incluso", en: "Included" })}</span>
                    </div>
                  </div>
                  {/* === PACCHETTI KM (2026-05-16) === stesso meccanismo
                      del branch supercar — mostrati fra Inclusi e Illimitati. */}
                  {(() => {
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    const rawCat = String(((item as any).category ?? '')).toLowerCase().trim()
                    const pkgs = resolvePacchetti(rawCat, configOverlay?.pacchettiByCategory) as Array<{ id: string; km: number; sconto_pct: number; price: number; label: string }>
                    if (pkgs.length === 0) return null
                    return pkgs.map(pkg => {
                      const selKey = `pacchetto:${pkg.id}`
                      const isSelected = (formData.kmPackageType as string) === selKey
                      return (
                        <div key={pkg.id}
                          className={`p-4 rounded-lg border-2 cursor-pointer transition-colors ${isSelected ? 'border-dr7-gold bg-dr7-gold/10' : 'border-gray-600 hover:border-gray-500'}`}
                          onClick={() => setFormData(prev => ({ ...prev, kmPackageType: selKey as any }))}
                        >
                          <div className="flex justify-between items-center">
                            <div>
                              <span className="font-bold text-white">{pkg.label} ({pkg.km} km)</span>
                              <p className="text-sm text-gray-400">
                                {pkg.sconto_pct > 0
                                  ? `${t({ it: 'Sconto', en: 'Discount' })} ${pkg.sconto_pct}% ${t({ it: 'sul sforo', en: 'on excess mileage' })}`
                                  : `${pkg.km} ${t({ it: 'km extra inclusi', en: 'extra km included' })}`}
                              </p>
                            </div>
                            <span className="font-bold text-dr7-gold">+{formatPrice(pkg.price)}</span>
                          </div>
                        </div>
                      )
                    })
                  })()}
                  {/* Unlimited km option — solo se prezzo > 0.
                      BUG FIX 2026-05-16: nascondi l'opzione quando l'admin
                      ha disattivato Km Illimitati (unlimitedKm_enabled=false)
                      o quando il prezzo non e' configurato. Prima si vedeva
                      "Gratis" e il cliente prenotava km illimitati a €0. */}
                  {(() => {
                    const days = duration.days || 1;
                    const tier = (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2';
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    const rawCat = String(((item as any).category ?? '')).toLowerCase().trim()
                    const byCat = configOverlay?.unlimitedKmByCategory
                    // 2026-05-22: legge la categoria del veicolo da Centralina Pro.
                    // Entry assente = toggle OFF (opzione nascosta).
                    // Entry presente con 0 = toggle ON gratis ("Incluso").
                    let perDay: number | null = null
                    if (rawCat && byCat) {
                      const aliases = (rawCat === 'supercars' || rawCat === 'supercar') ? ['supercars', 'exotic', 'supercar']
                                    : rawCat === 'exotic' ? ['exotic', 'supercars', 'supercar']
                                    : [rawCat]
                      for (const k of aliases) {
                        const v = byCat[k]?.[tier]
                        if (typeof v === 'number') { perDay = v; break }
                      }
                    }
                    if (perDay === null) return null
                    return (
                      <div
                        className={`p-4 rounded-lg border-2 cursor-pointer transition-colors ${formData.kmPackageType === 'unlimited'
                          ? 'border-green-500 bg-green-500/10'
                          : 'border-gray-600 hover:border-gray-500'}`}
                        onClick={() => setFormData(prev => ({ ...prev, kmPackageType: 'unlimited' as any }))}
                      >
                        <div className="flex justify-between items-center">
                          <div>
                            <span className="font-bold text-white">{t({ it: "Km illimitati", en: "Unlimited km" })}</span>
                            <p className="text-sm text-gray-400">{t({ it: "Senza limiti di percorrenza", en: "Unlimited mileage" })}</p>
                          </div>
                          <span className="font-bold text-white">
                            {perDay > 0 ? formatPrice(perDay * days) : t({ it: 'Incluso', en: 'Included' })}
                          </span>
                        </div>
                      </div>
                    )
                  })()}
                </div>
              )}
            </section>

            {/* === C. SERVIZI AGGIUNTIVI (tier-conditional prices) ===
                BUG FIX 2026-05-16: nascondi opzioni con prezzo <= 0. Stesso
                rischio di Km Illimitati: admin disattiva un servizio in
                Centralina Pro (o non lo configura), il cliente lo selezione
                a €0 e prenota gratis. Adesso se prezzo non valido → opzione
                non appare. */}
            {(tierPricing.lavaggio > 0 || tierPricing.secondDriverPerDay > 0) && (
            <section className="border-t border-gray-700 pt-6">
              {/* 20/09/2026 (direzione): i servizi si aprono con la freccia. Il
                  passo 1 ora porta date, luoghi e opzioni: chiusi, si vede
                  tutto senza scorrere mezzo schermo. */}
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
                  <h3 className="text-lg font-bold text-white">{t({ it: "C. SERVIZI AGGIUNTIVI", en: "C. ADDITIONAL SERVICES" })}</h3>
                  <svg className="w-5 h-5 shrink-0 text-gray-400 transition-transform duration-200 group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" /></svg>
                </summary>
              <div className="space-y-3 mt-4">
                {/* Lavaggio finale — solo se prezzo > 0 */}
                {tierPricing.lavaggio > 0 && (
                <div className={`flex items-center p-3 rounded-md border ${'bg-gray-800/50 border-gray-700'}`}>
                  <input type="checkbox" checked disabled className="h-4 w-4" />
                  <span className="ml-3 text-white">{t({ it: "Pulizia finale", en: "Final cleaning" })}</span>
                  <span className={`ml-auto font-semibold ${prevenditaScelta ? 'text-green-400' : 'text-white'}`}>
                    {prevenditaScelta
                      ? t({ it: 'Incluso nella prevendita', en: 'Included in pre-sale' })
                      : `€${tierPricing.lavaggio.toFixed(2)}`}
                  </span>
                </div>
                )}

                {/* Second driver with tier price — solo se prezzo > 0 */}
                {tierPricing.secondDriverPerDay > 0 && (
                <div
                  className={`p-3 rounded-md border cursor-pointer transition-all ${formData.addSecondDriver
                    ? 'border-white bg-white/5' : 'border-gray-700 hover:border-gray-500'}`}
                  onClick={() => setFormData(prev => ({ ...prev, addSecondDriver: !prev.addSecondDriver }))}
                >
                  <div className="flex items-center">
                    <input type="checkbox" checked={formData.addSecondDriver} onChange={() => {}} className="h-4 w-4" />
                    <span className="ml-3 text-white">{t({ it: "Secondo guidatore", en: "Second driver" })}</span>
                    <span className="ml-auto font-semibold text-white">€{tierPricing.secondDriverPerDay}{t({ it: '/giorno', en: '/day' })}</span>
                  </div>
                </div>
                )}
              </div>
              </details>
            </section>
            )}

            {/* === D. CAUZIONE — from Centralina for ALL vehicles === */}
            {getMembershipTierName(user) !== 'gold' && getMembershipTierName(user) !== 'platinum' ? (
              /* Supercar: tier-based deposit options */
              <section className="border-t border-gray-700 pt-6">
                <h3 className="text-lg font-bold text-white mb-2">{t({ it: "D. CAUZIONE", en: "D. DEPOSIT" })}</h3>
                <p className="text-sm text-gray-400 mb-4">{t({ it: "Scegli come gestire la cauzione.", en: "Choose how to handle the deposit." })}</p>
                {(() => {
                  const rcaOpt = insuranceOptions.find((o: any) => isRcaOpt(o));
                  const mandatoryAmount = rcaOpt?.mandatoryDeposit || 0;
                  if (selectedInsuranceIsRCA && mandatoryAmount > 0) {
                    return (
                      <div className="p-4 rounded-lg border-2 border-red-500/50 bg-red-500/10">
                        <div className="flex justify-between items-center">
                          <span className="font-bold text-white">{t({ it: "Cauzione obbligatoria (solo RCA)", en: "Deposit required (third-party cover only)" })}</span>
                          <span className="font-bold text-red-400">€{mandatoryAmount.toLocaleString()}</span>
                        </div>
                        <p className="text-sm text-gray-400 mt-1">{t({ it: "Senza Kasko è richiesta una cauzione di", en: "Without Kasko cover a deposit is required of" })} €{mandatoryAmount.toLocaleString()} {t({ it: "su carta di credito.", en: "on a credit card." })}</p>
                      </div>
                    );
                  }
                  return null;
                })()}
                {!selectedInsuranceIsRCA && <div className="space-y-3">
                  {depositOptions.map(opt => {
                    const isSelected = formData.depositOption === opt.id;
                    // no_deposit: disabled only if insurance is RCA (Kasko required).
                    // Both Fascia A and Fascia B can request approval via the popup.
                    const isDisabled = opt.id === 'no_deposit' && selectedInsuranceIsRCA;
                    return (
                      <div
                        key={opt.id}
                        className={`p-4 rounded-lg border-2 transition-colors ${isDisabled
                          ? 'border-gray-700 opacity-50 cursor-not-allowed'
                          : isSelected
                            ? 'border-green-500 bg-green-500/10 cursor-pointer'
                            : 'border-gray-600 hover:border-gray-500 cursor-pointer'}`}
                        onClick={() => {
                          if (opt.id === 'no_deposit') {
                            // Elite/Member, o codice di Valerio gia' verificato: si sceglie e basta
                            if (isLoyalCustomer || noCauzioneCodice) {
                              setFormData(prev => ({ ...prev, depositOption: 'no_deposit' }));
                              return;
                            }
                            // Non-loyal: reflect the choice in the wizard immediately
                            // (recap + price update) and open the approval popup.
                            // Without this, the riepilogo still shows "Cauzione €2000"
                            // because formData.depositOption stays on the previous pick.
                            setFormData(prev => ({ ...prev, depositOption: 'no_deposit' }));
                            setShowNoCauzionePopup(true);
                            return;
                          }
                          if (isDisabled) return;
                          if (opt.id === 'vehicle_deposit') {
                            // Don't set depositOption yet — wait for popup confirmation
                            setShowVehicleDepositPopup(true);
                            return;
                          }
                          setFormData(prev => ({ ...prev, depositOption: opt.id }));
                        }}
                      >
                        <div className="flex items-center">
                          <input type="radio" name="depositOption" checked={isSelected} disabled={isDisabled} onChange={() => {}} className="w-4 h-4" />
                          <div className="ml-3 flex-1">
                            <div className="flex justify-between items-center">
                              <span className="font-bold text-white">{opt.label}</span>
                              <span className="font-bold text-white">
                                {opt.surchargePerDay ? `€${opt.surchargePerDay}${t({ it: '/giorno', en: '/day' })}` : opt.amount > 0 ? `€${opt.amount.toLocaleString()}` : ''}
                              </span>
                            </div>
                            <p className="text-sm text-gray-400 mt-1">{opt.description}</p>
                            {isDisabled && (
                              <p className="text-xs text-red-400 mt-1">{t({ it: "Disponibile solo con acquisto Kasko", en: "Available only with Kasko cover" })}</p>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>}
                {noCauzioneCodice && formData.depositOption === 'no_deposit' && (
                  <div className="mt-3 p-3 bg-green-500/10 border border-green-500/30 rounded-lg">
                    <p className="text-green-400 text-sm font-medium">{t({ it: "Codice No Cauzione attivo", en: "No-Deposit code active" })} ({noCauzioneCodice}). {t({ it: "Puoi completare la prenotazione senza cauzione.", en: "You can complete the booking with no deposit." })}</p>
                  </div>
                )}
                {noCauzioneRequested && formData.depositOption === 'no_deposit' && (
                  <div className="mt-3 p-3 bg-green-500/10 border border-green-500/30 rounded-lg">
                    <p className="text-green-400 text-sm font-medium">{t({ it: "Richiesta No Cauzione inviata! Sarai contattato per conferma.", en: "No-Deposit request sent. We will contact you to confirm." })}</p>
                  </div>
                )}
                {errors.depositOption && <p className="text-xs text-red-400 mt-2">{errors.depositOption}</p>}
              </section>
            ) : null}

            {/* No Cauzione Request Popup */}
            {showNoCauzionePopup && (
              <div className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => { if (!noCauzioneCodice) setConfermaUscitaNoCauzione(true); else setShowNoCauzionePopup(false); }}>
                <div className="relative bg-gray-900 border border-gray-700 rounded-t-2xl sm:rounded-2xl p-6 max-w-md w-full max-h-[90dvh] overflow-y-auto overscroll-contain" onClick={e => e.stopPropagation()}>
                  {confermaUscitaNoCauzione && (
                    <div className="absolute inset-0 z-10 bg-gray-900/95 rounded-t-2xl sm:rounded-2xl p-6 flex flex-col justify-center text-center">
                      <p className="text-red-400 text-lg font-bold mb-3">{t({ it: "ATTENZIONE!", en: "WARNING!" })}</p>
                      <p className="text-white text-sm leading-relaxed mb-3">{t({ it: "Chiudendo questa schermata potresti perdere il codice esclusivo per noleggiare senza cauzione!", en: "If you close this screen you may lose your exclusive code to rent with no deposit!" })}</p>
                      <p className="text-gray-300 text-sm mb-6">{t({ it: "Il team DR7 sta per risponderti.", en: "The DR7 team is about to reply." })}</p>
                      <button
                        onClick={() => setConfermaUscitaNoCauzione(false)}
                        className="w-full py-3 bg-white text-black font-bold text-sm hover:bg-gray-200 transition-colors mb-3"
                      >
                        {t({ it: "RIMANI IN CHAT", en: "STAY IN CHAT" })}
                      </button>
                      <button
                        onClick={() => {
                          setConfermaUscitaNoCauzione(false); setShowNoCauzionePopup(false);
                          // Uscita senza codice: "Nessuna cauzione" non resta scelta.
                          if (!isLoyalCustomer && !noCauzioneCodice) setFormData(prev => ({ ...prev, depositOption: prev.depositOption === 'no_deposit' ? '' : prev.depositOption }));
                        }}
                        className="w-full py-2 text-gray-400 text-sm underline hover:text-white transition-colors"
                      >
                        {t({ it: "Esci comunque", en: "Leave anyway" })}
                      </button>
                    </div>
                  )}
                  <h3 className="text-lg font-bold text-white mb-3">{t({ it: "Richiesta No Cauzione", en: "No-Deposit Request" })}</h3>
                  <p className="text-gray-400 text-sm mb-4">
                    {t({ it: "L'opzione \"Nessuna Cauzione\" richiede l'approvazione del team DR7. Invieremo la tua richiesta e sarai contattato per conferma.", en: "The \"No Deposit\" option requires approval from the DR7 team. We will send your request and contact you to confirm." })}
                  </p>
                  <p className="text-white text-sm mb-1">{t({ it: "Supplemento:", en: "Surcharge:" })} <span className="font-bold text-white">€{ACTIVE_NO_DEPOSIT_SURCHARGE}{t({ it: '/giorno', en: '/day' })}</span></p>
                  <p className="text-gray-500 text-xs mb-4">{t({ it: "Richiede Kasko attiva. Soggetto a verifica e approvazione del team DR7.", en: "Requires active Kasko cover. Subject to review and approval by the DR7 team." })}</p>
                  <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-lg mb-4">
                    <p className="text-red-400 text-xs font-bold mb-1">{t({ it: "ATTENZIONE", en: "WARNING" })}</p>
                    <p className="text-gray-300 text-xs leading-relaxed">
                      {t({ it: "Il pagamento con carta prepagata comporta l'obbligo di cauzione secondo modalità standard. Senza cauzione, il veicolo non verrà consegnato. Procedendo, il cliente accetta integralmente tale condizione.", en: "Paying with a prepaid card requires a deposit under the standard terms. Without a deposit, the vehicle will not be handed over. By proceeding, the customer fully accepts this condition." })}
                    </p>
                  </div>
                  <div className="mb-4">
                    <p className="text-white text-sm font-semibold mb-2">{t({ it: "Hai già il codice No Cauzione?", en: "Already have a No-Deposit code?" })}</p>
                    <div className="flex gap-2">
                      <input
                        value={codiceNcInput}
                        onChange={e => { setCodiceNcInput(e.target.value.toUpperCase()); setCodiceNcErrore(null); }}
                        onKeyDown={e => { if (e.key === 'Enter') void verificaCodiceNoCauzione(); }}
                        placeholder="12345678"
                        className="flex-1 min-w-0 bg-black border border-gray-600 px-3 py-2 text-white text-sm uppercase tracking-wider outline-none focus:border-white"
                      />
                      <button
                        type="button"
                        onClick={() => void verificaCodiceNoCauzione()}
                        disabled={codiceNcVerifica}
                        className="px-4 py-2 border border-white text-white text-sm font-bold hover:bg-white hover:text-black transition-colors disabled:opacity-50"
                      >
                        {codiceNcVerifica ? '...' : t({ it: 'USA CODICE', en: 'USE CODE' })}
                      </button>
                    </div>
                    {codiceNcErrore && <p className="text-xs text-red-400 mt-2">{codiceNcErrore}</p>}
                    {noCauzioneSaved && (
                      <p className="text-xs text-green-400 mt-2">{t({ it: "Richiesta inviata! Se approvata, il team DR7 ti manda il codice su WhatsApp: inseriscilo qui sopra e prenota.", en: "Request sent. If approved, the DR7 team sends you the code on WhatsApp: enter it above and book." })}</p>
                    )}
                    {!noCauzioneSaved && paymentError && showNoCauzionePopup && <p className="text-xs text-red-400 mt-2">{paymentError}</p>}
                    <p className="text-gray-500 text-xs mt-2">{t({ it: "Non hai un codice? Invia la richiesta: se approvata, il team DR7 ti manda il codice su WhatsApp.", en: "No code yet? Send the request: if approved, the DR7 team sends you the code on WhatsApp." })}</p>
                  </div>
                  <div className="flex gap-3">
                    <button
                      onClick={() => { if (!noCauzioneCodice) setConfermaUscitaNoCauzione(true); else setShowNoCauzionePopup(false); }}
                      className="flex-1 py-3 border border-gray-600 text-white font-semibold text-sm hover:bg-gray-800 transition-colors"
                    >
                      {t({ it: "Annulla", en: "Cancel" })}
                    </button>
                    <button
                      onClick={() => {
                        setFormData(prev => ({ ...prev, depositOption: 'no_deposit' }));
                        setNoCauzioneRequested(true);
                        void inviaRichiestaNoCauzione();
                      }}
                      disabled={noCauzioneSending || noCauzioneSaved}
                      className="flex-1 py-3 bg-white text-black font-bold text-sm hover:bg-gray-200 transition-colors disabled:opacity-50"
                    >
                      {noCauzioneSending ? t({ it: 'Invio...', en: 'Sending...' }) : noCauzioneSaved ? t({ it: 'Richiesta inviata', en: 'Request sent' }) : t({ it: 'Invia Richiesta', en: 'Send Request' })}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Vehicle Deposit Popup — Targa check + Upload libretto + reminder */}
            {showVehicleDepositPopup && (
              <div className="fixed inset-0 z-[200] bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => { setShowVehicleDepositPopup(false); if (!vehicleDepositVerified) setFormData(prev => ({ ...prev, depositOption: '' })); }}>
                <div className="bg-gray-900 border border-gray-700 rounded-t-2xl sm:rounded-2xl p-6 max-w-md w-full max-h-[90dvh] overflow-y-auto overscroll-contain" onClick={e => e.stopPropagation()}>
                  <h3 className="text-lg font-bold text-white mb-3">{t({ it: "Cauzione con Veicolo", en: "Vehicle as Deposit" })}</h3>
                  <p className="text-gray-400 text-sm mb-4">
                    {t({ it: "Il veicolo deve essere di proprietà e immatricolato dal", en: "The vehicle must be owned by you and registered from" })} <strong className="text-white">{t({ it: "2020 in poi", en: "2020 or newer" })}</strong>{t({ it: ". Supplemento:", en: ". Surcharge:" })} <span className="font-bold text-white">{t({ it: "€20/giorno", en: "€20/day" })}</span>.
                  </p>

                  {/* Step 1: Enter targa */}
                  {!vehicleDepositVerified && (
                    <>
                      <div className="mb-4">
                        <label className="block text-sm font-semibold text-white mb-2">{t({ it: "Inserisci la Targa del tuo veicolo", en: "Enter your vehicle's number plate" })}</label>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={vehicleDepositTarga}
                            onChange={e => { setVehicleDepositTarga(e.target.value.toUpperCase()); setVehicleDepositError(null); }}
                            placeholder={t({ it: "es. AB123CD", en: "e.g. AB123CD" })}
                            maxLength={8}
                            className="flex-1 px-3 py-2.5 bg-gray-800 border border-gray-600 rounded-lg text-white uppercase text-center font-bold text-lg tracking-widest"
                          />
                          <button
                            onClick={async () => {
                              if (!vehicleDepositTarga || vehicleDepositTarga.length < 5) {
                                setVehicleDepositError(t({ it: 'Inserisci una targa valida', en: 'Enter a valid number plate' }));
                                return;
                              }
                              setVehicleDepositLoading(true);
                              setVehicleDepositError(null);
                              try {
                                const res = await fetch(`/.netlify/functions/lookupTarga?plate=${encodeURIComponent(vehicleDepositTarga)}`);
                                const data = await res.json();
                                if (!res.ok) throw new Error(data.error || t({ it: 'Targa non trovata', en: 'Number plate not found' }));
                                const year = parseInt(data.registrationYear);
                                if (isNaN(year) || year < 2020) {
                                  setVehicleDepositError(`${t({ it: 'Veicolo immatricolato nel', en: 'Vehicle registered in' })} ${data.registrationYear || '?'} — ${t({ it: "deve essere dal 2020 in poi. Scegli un'altra opzione di cauzione.", en: 'it must be from 2020 onwards. Choose another deposit option.' })}`);
                                  setVehicleDepositInfo(`${data.carMake} ${data.carModel} (${data.registrationYear})`);
                                } else {
                                  setVehicleDepositVerified(true);
                                  setVehicleDepositInfo(`${data.carMake} ${data.carModel} (${data.registrationYear})`);
                                  setVehicleDepositError(null);
                                }
                              } catch (err: any) {
                                setVehicleDepositError(err.message || t({ it: 'Errore verifica targa', en: 'Error verifying the number plate' }));
                              } finally {
                                setVehicleDepositLoading(false);
                              }
                            }}
                            disabled={vehicleDepositLoading || vehicleDepositTarga.length < 5}
                            className="px-4 py-2.5 bg-white text-black font-bold hover:bg-gray-200 disabled:opacity-50 text-sm"
                          >
                            {vehicleDepositLoading ? '...' : t({ it: 'Verifica', en: 'Verify' })}
                          </button>
                        </div>
                        {vehicleDepositInfo && !vehicleDepositVerified && (
                          <p className="text-gray-400 text-xs mt-1">{vehicleDepositInfo}</p>
                        )}
                        {vehicleDepositError && (
                          <p className="text-red-400 text-sm mt-2">{vehicleDepositError}</p>
                        )}
                      </div>
                      <div className="flex gap-3">
                        <button
                          onClick={() => {
                            setFormData(prev => ({ ...prev, depositOption: '' }));
                            setShowVehicleDepositPopup(false);
                            setVehicleDepositTarga('');
                            setVehicleDepositError(null);
                            setVehicleDepositInfo(null);
                          }}
                          className="flex-1 py-3 border border-gray-600 text-white font-semibold text-sm hover:bg-gray-800 transition-colors"
                        >
                          {t({ it: "Annulla", en: "Cancel" })}
                        </button>
                      </div>
                    </>
                  )}

                  {/* Step 2: Verified — owner check + upload libretto + reminder */}
                  {vehicleDepositVerified && (
                    <>
                      <div className="p-3 bg-green-900/20 border border-green-500/50 rounded-lg mb-4">
                        <p className="text-green-400 text-sm font-semibold">{t({ it: "✓ Veicolo verificato:", en: "✓ Vehicle verified:" })} {vehicleDepositInfo}</p>
                        <p className="text-green-300 text-xs mt-1">{t({ it: "Targa:", en: "Plate:" })} {vehicleDepositTarga}</p>
                      </div>

                      {/* Owner check */}
                      <div className="mb-4">
                        <label className="flex items-center gap-3 cursor-pointer p-3 rounded-lg border border-gray-600 hover:border-gray-500 transition-colors">
                          <input
                            type="checkbox"
                            checked={vehicleDepositIsOwner}
                            onChange={e => setVehicleDepositIsOwner(e.target.checked)}
                            className="w-5 h-5 rounded"
                          />
                          <span className="text-white font-semibold text-sm">{t({ it: "Sono il proprietario del veicolo", en: "I am the owner of the vehicle" })}</span>
                        </label>
                      </div>

                      {/* Different owner form */}
                      {!vehicleDepositIsOwner && (
                        <div className="mb-4 p-4 bg-gray-800/50 border border-gray-600 rounded-lg space-y-3">
                          <p className="text-white font-semibold text-sm mb-2">{t({ it: "Dati del Proprietario del Veicolo", en: "Vehicle Owner's Details" })}</p>
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <label className="text-xs text-gray-400 mb-1 block">{t({ it: "Nome *", en: "First name *" })}</label>
                              <input type="text" value={vehicleDepositOwner.nome} onChange={e => setVehicleDepositOwner(p => ({ ...p, nome: e.target.value }))} className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm" placeholder={t({ it: "Nome", en: "First name" })} />
                            </div>
                            <div>
                              <label className="text-xs text-gray-400 mb-1 block">{t({ it: "Cognome *", en: "Last name *" })}</label>
                              <input type="text" value={vehicleDepositOwner.cognome} onChange={e => setVehicleDepositOwner(p => ({ ...p, cognome: e.target.value }))} className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm" placeholder={t({ it: "Cognome", en: "Last name" })} />
                            </div>
                          </div>
                          <div>
                            <label className="text-xs text-gray-400 mb-1 block">{t({ it: "Codice Fiscale *", en: "Tax code *" })}</label>
                            <input type="text" value={vehicleDepositOwner.codiceFiscale} onChange={e => setVehicleDepositOwner(p => ({ ...p, codiceFiscale: e.target.value.toUpperCase() }))} maxLength={16} className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm uppercase" placeholder={t({ it: "RSSMRA85M01H501Z", en: "RSSMRA85M01H501Z" })} />
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <label className="text-xs text-gray-400 mb-1 block">{t({ it: "Data di Nascita *", en: "Date of birth *" })}</label>
                              <input type="date" value={vehicleDepositOwner.dataNascita} onChange={e => setVehicleDepositOwner(p => ({ ...p, dataNascita: e.target.value }))} className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm" />
                            </div>
                            <div>
                              <label className="text-xs text-gray-400 mb-1 block">{t({ it: "Luogo di Nascita *", en: "Place of birth *" })}</label>
                              <input type="text" value={vehicleDepositOwner.luogoNascita} onChange={e => setVehicleDepositOwner(p => ({ ...p, luogoNascita: e.target.value }))} className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm" placeholder={t({ it: "Cagliari", en: "Cagliari" })} />
                            </div>
                          </div>
                          <div>
                            <label className="text-xs text-gray-400 mb-1 block">{t({ it: "Indirizzo *", en: "Address *" })}</label>
                            <input type="text" value={vehicleDepositOwner.indirizzo} onChange={e => setVehicleDepositOwner(p => ({ ...p, indirizzo: e.target.value }))} className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm" placeholder={t({ it: "Via Roma 1", en: "Via Roma 1" })} />
                          </div>
                          <div className="grid grid-cols-3 gap-3">
                            <div>
                              <label className="text-xs text-gray-400 mb-1 block">{t({ it: "Città *", en: "City *" })}</label>
                              <input type="text" value={vehicleDepositOwner.citta} onChange={e => setVehicleDepositOwner(p => ({ ...p, citta: e.target.value }))} className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm" placeholder={t({ it: "Cagliari", en: "Cagliari" })} />
                            </div>
                            <div>
                              <label className="text-xs text-gray-400 mb-1 block">{t({ it: "CAP *", en: "Postcode *" })}</label>
                              <input type="text" value={vehicleDepositOwner.cap} onChange={e => setVehicleDepositOwner(p => ({ ...p, cap: e.target.value }))} maxLength={5} className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm" placeholder="09100" />
                            </div>
                            <div>
                              <label className="text-xs text-gray-400 mb-1 block">{t({ it: "Provincia", en: "Province" })}</label>
                              <input type="text" value={vehicleDepositOwner.provincia} onChange={e => setVehicleDepositOwner(p => ({ ...p, provincia: e.target.value.toUpperCase() }))} maxLength={2} className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm uppercase" placeholder="CA" />
                            </div>
                          </div>
                          <div className="grid grid-cols-2 gap-3">
                            <div>
                              <label className="text-xs text-gray-400 mb-1 block">{t({ it: "Telefono *", en: "Phone *" })}</label>
                              <PhoneInput value={vehicleDepositOwner.telefono} onChange={v => setVehicleDepositOwner(p => ({ ...p, telefono: v }))} />
                            </div>
                            <div>
                              <label className="text-xs text-gray-400 mb-1 block">{t({ it: 'Email', en: 'Email' })}</label>
                              <input type="email" value={vehicleDepositOwner.email} onChange={e => setVehicleDepositOwner(p => ({ ...p, email: e.target.value }))} className="w-full px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white text-sm" placeholder={t({ it: "email@esempio.it", en: "email@example.com" })} />
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Upload libretto fronte */}
                      <div className="mb-3">
                        <label className="block text-sm font-semibold text-white mb-2">{t({ it: "Libretto di Circolazione — Fronte *", en: "Vehicle registration document — Front *" })}</label>
                        <input
                          type="file"
                          accept="image/*,.pdf"
                          onChange={(e) => setVehicleDepositLibretto(e.target.files?.[0] || null)}
                          className="w-full text-sm text-gray-400 file:mr-4 file:py-2 file:px-4 file:border-0 file:text-sm file:font-semibold file:bg-white file:text-black hover:file:bg-gray-200"
                        />
                        {vehicleDepositLibretto && (
                          <p className="text-green-400 text-xs mt-1">✓ {vehicleDepositLibretto.name}</p>
                        )}
                      </div>

                      {/* Upload libretto verso */}
                      <div className="mb-4">
                        <label className="block text-sm font-semibold text-white mb-2">{t({ it: "Libretto di Circolazione — Verso", en: "Vehicle registration document — Back" })} <span className="text-gray-400 font-normal">{t({ it: "(opzionale)", en: "(optional)" })}</span></label>
                        <input
                          type="file"
                          accept="image/*,.pdf"
                          onChange={(e) => setVehicleDepositLibrettoVerso(e.target.files?.[0] || null)}
                          className="w-full text-sm text-gray-400 file:mr-4 file:py-2 file:px-4 file:border-0 file:text-sm file:font-semibold file:bg-white file:text-black hover:file:bg-gray-200"
                        />
                        {vehicleDepositLibrettoVerso && (
                          <p className="text-green-400 text-xs mt-1">✓ {vehicleDepositLibrettoVerso.name}</p>
                        )}
                      </div>

                      {!vehicleDepositLibretto && (
                        <p className="text-red-400 text-xs mb-3">{t({ it: "* Il caricamento del Libretto di Circolazione (fronte) è obbligatorio per procedere", en: "* Uploading the vehicle registration document (front) is required to continue" })}</p>
                      )}

                      {/* Reminder */}
                      <div className="p-3 bg-gray-800/40 border border-white/30 rounded-lg mb-6">
                        <p className="text-white text-sm font-semibold">{t({ it: "Ricordati di portare al ritiro:", en: "Remember to bring at pick-up:" })}</p>
                        <ul className="mt-2 space-y-1 text-white text-sm">
                          <li>{t({ it: "• Libretto di Circolazione originale", en: "• The original vehicle registration document" })}</li>
                          <li>{t({ it: "• Chiave del veicolo", en: "• The vehicle key" })}</li>
                          <li>{t({ it: "• Veicolo (la macchina deve essere presente al ritiro)", en: "• The vehicle (the car must be present at pick-up)" })}</li>
                        </ul>
                      </div>

                      <div className="flex gap-3">
                        <button
                          onClick={() => {
                            setFormData(prev => ({ ...prev, depositOption: '' }));
                            setShowVehicleDepositPopup(false);
                            setVehicleDepositVerified(false);
                            setVehicleDepositTarga('');
                            setVehicleDepositInfo(null);
                            setVehicleDepositIsOwner(true);
                          }}
                          className="flex-1 py-3 border border-gray-600 text-white font-semibold text-sm hover:bg-gray-800 transition-colors"
                        >
                          {t({ it: "Annulla", en: "Cancel" })}
                        </button>
                        <button
                          disabled={
                            !vehicleDepositLibretto || !vehicleDepositVerified ||
                            (!vehicleDepositIsOwner && (!vehicleDepositOwner.nome || !vehicleDepositOwner.cognome || !vehicleDepositOwner.codiceFiscale || !vehicleDepositOwner.telefono))
                          }
                          onClick={async () => {
                            // Upload libretto fronte
                            if (vehicleDepositLibretto && user?.id) {
                              try {
                                const ext = vehicleDepositLibretto.name.split('.').pop();
                                const path = percorsoStorage(user.id, `libretto_fronte_${Date.now()}.${ext}`);
                                await supabase.storage.from('driver-licenses').upload(path, vehicleDepositLibretto);
                              } catch (e) {
                                console.error('Libretto fronte upload error:', e);
                              }
                            }
                            // Upload libretto verso
                            if (vehicleDepositLibrettoVerso && user?.id) {
                              try {
                                const ext = vehicleDepositLibrettoVerso.name.split('.').pop();
                                const path = percorsoStorage(user.id, `libretto_verso_${Date.now()}.${ext}`);
                                await supabase.storage.from('driver-licenses').upload(path, vehicleDepositLibrettoVerso);
                              } catch (e) {
                                console.error('Libretto verso upload error:', e);
                              }
                            }
                            // Set depositOption NOW that all data is confirmed
                            setFormData(prev => ({ ...prev, depositOption: 'vehicle_deposit' }));
                            setShowVehicleDepositPopup(false);
                          }}
                          className="flex-1 py-3 bg-white text-black font-bold text-sm hover:bg-gray-200 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {t({ it: "Conferma", en: "Confirm" })}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}


            {/* === F. SERVIZI EXPERIENCE (hidden for VIP) === */}
            <section className="border-t border-gray-700 pt-6">
              <details className="group">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-bold text-white">{t({ it: "F. SERVIZI EXPERIENCE", en: "F. EXPERIENCE SERVICES" })}</h3>
                    <p className="text-sm text-gray-400">{t({ it: "Personalizza la tua esperienza con servizi esclusivi.", en: "Personalise your experience with exclusive services." })}</p>
                  </div>
                  <svg className="w-5 h-5 shrink-0 text-gray-400 transition-transform duration-200 group-open:rotate-180" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" /></svg>
                </summary>
              <div className="space-y-3 mt-4">
                {experienceServices.map(svc => {
                  const qty = formData.selectedExperiences[svc.id] || 0;
                  const isSelected = qty > 0;
                  // 19/11/2026: ritiro troppo vicino = servizio non selezionabile.
                  const troppoVicino = servizioTroppoVicino(svc);
                  const unitLabel = svc.unit === 'per_day' ? t({ it: '/giorno', en: '/day' }) : svc.unit === 'per_hour' ? t({ it: '/ora', en: '/hour' }) : svc.unit === 'per_item' ? t({ it: '/unità', en: '/unit' }) : '';
                  return (
                    <div
                      key={svc.id}
                      className={`p-3 rounded-md border transition-all ${troppoVicino
                        ? 'border-gray-800 opacity-60' : isSelected
                        ? 'border-white bg-white/5' : 'border-gray-700 hover:border-gray-500'}`}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex-1">
                          <span className="text-white font-medium">{svc.name}</span>
                          <p className="text-xs text-gray-400 mt-0.5">{svc.description}</p>
                          {troppoVicino && (
                            <p className="text-xs text-red-400 mt-1">
                              {t({
                                it: `Disponibile solo con almeno ${etichettaPreavviso(svc.preavvisoOre, 'it')} di preavviso sul ritiro.`,
                                en: `Available only with at least ${etichettaPreavviso(svc.preavvisoOre, 'en')} notice before pick-up.`,
                              })}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 ml-4">
                          <span className="font-semibold text-white text-sm whitespace-nowrap">€{svc.price.toFixed(2)}{unitLabel}</span>
                          {troppoVicino ? (
                            <span className="px-3 py-1 text-sm font-bold bg-gray-800 text-gray-500 cursor-not-allowed">{t({ it: 'Non disponibile', en: 'Unavailable' })}</span>
                          ) : (svc.unit === 'per_item' || svc.unit === 'per_hour') ? (
                            <div className="flex items-center gap-1">
                              <button type="button" className="w-7 h-7 bg-gray-700 text-white font-bold hover:bg-gray-600"
                                onClick={() => setFormData(prev => ({
                                  ...prev,
                                  selectedExperiences: { ...prev.selectedExperiences, [svc.id]: Math.max(0, qty - 1) }
                                }))}>-</button>
                              <span className="w-6 text-center text-white text-sm">{qty}</span>
                              <button type="button" className="w-7 h-7 bg-gray-700 text-white font-bold hover:bg-gray-600"
                                onClick={() => setFormData(prev => ({
                                  ...prev,
                                  selectedExperiences: { ...prev.selectedExperiences, [svc.id]: qty + 1 }
                                }))}>+</button>
                            </div>
                          ) : (
                            <button type="button"
                              className={`px-3 py-1 text-sm font-bold ${isSelected ? 'bg-white text-black' : 'bg-gray-700 text-white hover:bg-gray-600'}`}
                              onClick={() => setFormData(prev => ({
                                ...prev,
                                selectedExperiences: { ...prev.selectedExperiences, [svc.id]: isSelected ? 0 : 1 }
                              }))}
                            >
                              {isSelected ? t({ it: 'Aggiunto', en: 'Added' }) : svc.unit === 'per_day' ? t({ it: 'Aggiungi', en: 'Add' }) : t({ it: 'Aggiungi', en: 'Add' })}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              </details>
            </section>

            {/* DR7 FLEX rimosso come addon dedicato — ora è un servizio
                 in EXPERIENCE_SERVICES via Centralina Pro. */}
          </div>
          </div>
        );
      }
      case 2:
        // No Cauzione flow: save as preventivo (except Elite/Member who pay directly)
        if (formData.depositOption === 'no_deposit' && !isLoyalCustomer && !noCauzioneCodice) {
          if (noCauzioneSaved) {
            return (
              <div className="space-y-6 text-center py-8">
                <div className="inline-flex items-center justify-center w-20 h-20 bg-green-500/20 rounded-full mb-4">
                  <svg className="w-10 h-10 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                  </svg>
                </div>
                <h2 className="text-2xl font-bold text-white">{t({ it: "Richiesta Inviata!", en: "Request sent." })}</h2>
                <p className="text-gray-400 max-w-md mx-auto">
                  {t({ it: "La tua richiesta per la formula senza cauzione è stata inviata. Il team DR7 ti risponderà su WhatsApp: se approvata, riceverai un codice. Torna sul veicolo, scegli \"No Cauzione\", inserisci il codice e prenota.", en: "Your request for the no-deposit option has been sent. The DR7 team will reply on WhatsApp: if approved, you will receive a code. Come back to the vehicle, choose \"No Deposit\", enter the code and book." })}
                </p>
                <button
                  type="button"
                  onClick={() => window.location.href = '/'}
                  className="mt-4 px-8 py-3 bg-white text-black font-bold hover:bg-gray-200 transition-colors"
                >
                  {t({ it: "Torna alla Home", en: "Back to Home" })}
                </button>
              </div>
            );
          }
          return (
            <div className="space-y-6">
              <div className="bg-gray-800/50 border border-gray-700 rounded-2xl p-6 text-center">
                <div className="inline-flex items-center justify-center w-16 h-16 bg-green-500/20 rounded-full mb-4">
                  <svg className="w-8 h-8 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                  </svg>
                </div>
                <h3 className="text-xl font-bold text-white mb-2">{t({ it: "Riepilogo Preventivo", en: "Quote Summary" })}</h3>
                <p className="text-gray-400 text-sm mb-6">
                  {t({ it: "Cliccando \"Invia richiesta\" la richiesta va al team DR7. Se approvata, riceverai su WhatsApp un codice per prenotare senza cauzione.", en: "By clicking \"Send request\" your request goes to the DR7 team. If approved, you will receive a code on WhatsApp to book with no deposit." })}
                </p>
              </div>

              <div className="bg-gray-800/50 border border-gray-700 rounded-2xl p-6 space-y-3 text-sm">
                <div className="flex justify-between"><span className="text-gray-400">{t({ it: "Veicolo", en: "Vehicle" })}</span><span className="text-white font-semibold">{item.name}</span></div>
                <div className="flex justify-between"><span className="text-gray-400">{t({ it: "Ritiro", en: "Pick-up" })}</span><span className="text-white">{formData.pickupDate ? new Date(formData.pickupDate).toLocaleDateString(dateLocale(lang), { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' }) : '—'} — {formData.pickupTime || '—'}</span></div>
                <div className="flex justify-between"><span className="text-gray-400">{t({ it: "Riconsegna", en: "Drop-off" })}</span><span className="text-white">{formData.returnDate ? new Date(formData.returnDate).toLocaleDateString(dateLocale(lang), { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' }) : '—'} — {formData.returnTime || '—'}</span></div>
                <div className="flex justify-between"><span className="text-gray-400">{t({ it: "Durata", en: "Duration" })}</span><span className="text-white">{Math.max(1, duration.days)} {Math.max(1, duration.days) === 1 ? t({ it: 'giorno', en: 'day' }) : t({ it: 'giorni', en: 'days' })}</span></div>
                <hr className="border-gray-600 my-1" />
                <div className="flex justify-between"><span className="text-gray-400">{promoScelta ? t({ it: "Noleggio in promozione", en: "Promotional rental" }) : t({ it: "Noleggio", en: "Rental" })} {item.name}</span><span className="text-white">{formatPrice(rentalCost)}</span></div>
                {insuranceCost > 0 && <div className="flex justify-between"><span className="text-gray-400">{t({ it: "Assicurazione", en: "Insurance" })} {(() => { const opts = getInsuranceForVehicle(vehicleType, (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2'); return opts.find(o => o.id === formData.insuranceOption)?.name || ''; })()}</span><span className="text-white">{formatPrice(insuranceCost)}</span></div>}
                {lavaggioFee > 0 && <div className="flex justify-between"><span className="text-gray-400">{t({ it: "Lavaggio", en: "Car wash" })}</span><span className="text-white">{formatPrice(lavaggioFee)}</span></div>}
                {/* 2026-05-16: Quando il cliente sceglie un pacchetto, mostriamo
                    SIA la riga "X km inclusi" (totale post-somma con il pacchetto)
                    SIA la riga del pacchetto col prezzo. Per Km illimitati si
                    mostra solo "Km illimitati". Per la scelta di default ("none"),
                    solo "X km inclusi" senza riga di costo. */}
                {(() => {
                  // 2026-05-16: pacchetti CUMULATIVI. Render:
                  //   - "Chilometri: X km inclusi" (base, sempre tranne Illimitati)
                  //   - una riga per ciascun pacchetto selezionato
                  //   - oppure "Km illimitati" se attivo
                  const isIllimitati = formData.kmPackageType === 'unlimited'
                  if (isIllimitati && kmPackageCost > 0) {
                    return <div className="flex justify-between"><span className="text-gray-400">{t({ it: "Km illimitati", en: "Unlimited km" })}</span><span className="text-white">{formatPrice(kmPackageCost)}</span></div>
                  }
                  const rawCat = String((item as any).category ?? '').toLowerCase().trim()
                  const pkgsList = resolvePacchetti(rawCat, configOverlay?.pacchettiByCategory)
                  const selectedPkgs = pkgsList
                    .map(pkg => ({ pkg, qty: formData.kmPackages?.[pkg.id] || 0 }))
                    .filter(x => x.qty > 0)
                  const pkgKmSum = selectedPkgs.reduce((s, x) => s + x.pkg.km * x.qty, 0)
                  const baseKm = Math.max(0, includedKm - pkgKmSum)
                  return (
                    <>
                      <div className="flex justify-between">
                        <span className="text-gray-400">{t({ it: "Chilometri", en: "Mileage" })}</span>
                        <span className="text-white">{baseKm >= 9999 ? t({ it: 'Illimitati inclusi', en: 'Unlimited included' }) : `${baseKm} ${t({ it: 'km inclusi', en: 'km included' })}`}</span>
                      </div>
                      {selectedPkgs.map(({ pkg, qty }) => (
                        <div key={pkg.id} className="flex justify-between">
                          <span className="text-gray-400">
                            {qty > 1 ? `${pkg.label} × ${qty} (${pkg.km * qty} km)` : `${pkg.label} (${pkg.km} km)`}
                          </span>
                          <span className="text-white">{formatPrice(pkg.price * qty)}</span>
                        </div>
                      ))}
                    </>
                  )
                })()}
                <div className="flex justify-between"><span className="text-green-400">{t({ it: "Supplemento No Cauzione", en: "No-Deposit surcharge" })}</span><span className="text-green-400">{formatPrice(noDepositSurcharge)}</span></div>
                {hasDynamicDiscount && <div className="flex justify-between text-blue-400"><span>{t({ it: "Sconto Revenue (", en: "Revenue discount (" })}{dynamicDiscountPct}%)</span><span>-{formatPrice(listSubtotal - subtotal)}</span></div>}
                <RigaPrevendita />
                <hr className="border-gray-600 my-1" />
                <div className="flex justify-between text-lg font-bold"><span className="text-white">{t({ it: "TOTALE", en: "TOTAL" })}</span><span className="text-white">{formatPrice(grandTotal)}</span></div>
              </div>

              <button
                type="button"
                disabled={noCauzioneSending}
                onClick={() => void inviaRichiestaNoCauzione()}
                className="w-full py-4 bg-white text-black font-bold text-lg hover:bg-gray-200 transition-colors disabled:opacity-50"
              >
                {noCauzioneSending ? t({ it: 'Invio...', en: 'Sending...' }) : t({ it: 'INVIA RICHIESTA', en: 'SEND REQUEST' })}
              </button>
              {paymentError && <p className="text-red-400 text-sm text-center">{paymentError}</p>}
            </div>
          );
        }

        return (
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(300px,380px)] gap-6 lg:gap-8 items-start">
            {/* 19/09/2026 (direzione): ultimo passo su due colonne. A sinistra
                come si paga e le tre spunte, a destra il riepilogo che resta
                sotto gli occhi mentre si scorre. Solo impaginazione: importi,
                controlli e invii sono gli stessi di prima. */}
            <div className="space-y-8 min-w-0 order-2 lg:order-1">
            <section>
              <h3 className="text-lg font-bold text-white mb-4">{t({ it: "METODO DI PAGAMENTO", en: "PAYMENT METHOD" })}</h3>
              {/* 20/09/2026 (direzione): due schede al posto delle linguette,
                  come nel carrello. Stessa scelta, stesso stato, solo leggibile:
                  icona, nome, una riga di spiegazione e la spunta a destra. */}
              <p className="text-sm text-gray-400 mb-4">{t({ it: 'Scegli come desideri effettuare il pagamento', en: 'Choose how you want to pay' })}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-6">
                <button
                  type="button"
                  onClick={() => setFormData(prev => ({ ...prev, paymentMethod: 'credit' }))}
                  className={`relative flex flex-col text-left p-5 sm:p-6 min-h-[150px] sm:min-h-[170px] rounded-lg border transition-colors ${formData.paymentMethod === 'credit' ? 'border-dr7-gold-soft bg-white/[0.03]' : 'border-gray-700 hover:border-gray-500'}`}
                >
                  <span className={`absolute top-3 right-3 w-5 h-5 rounded-full border flex items-center justify-center ${formData.paymentMethod === 'credit' ? 'border-dr7-gold-soft bg-dr7-gold-soft' : 'border-gray-600'}`}>
                    {formData.paymentMethod === 'credit' && (
                      <svg className="w-3 h-3 text-black" fill="none" stroke="currentColor" strokeWidth={3} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                    )}
                  </span>
                  <svg className={`w-8 h-8 mb-auto ${formData.paymentMethod === 'credit' ? 'text-white' : 'text-gray-500'}`} fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24"><path d="M3 7a2 2 0 012-2h12a2 2 0 012 2v1h1a2 2 0 012 2v6a2 2 0 01-2 2h-1v1a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" /><circle cx="17" cy="13" r="1" /></svg>
                  <span className={`block text-base font-bold mt-4 ${formData.paymentMethod === 'credit' ? 'text-white' : 'text-gray-300'}`}>{t({ it: "Credit Wallet", en: "Credit Wallet" })}</span>
                  <span className="block text-xs text-gray-500 mt-1.5">
                    {t({ it: 'Usa il tuo credito disponibile nel wallet DR7', en: 'Use the credit available in your DR7 wallet' })}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setFormData(prev => ({ ...prev, paymentMethod: 'nexi' }))}
                  className={`relative flex flex-col text-left p-5 sm:p-6 min-h-[150px] sm:min-h-[170px] rounded-lg border transition-colors ${formData.paymentMethod === 'nexi' ? 'border-dr7-gold-soft bg-white/[0.03]' : 'border-gray-700 hover:border-gray-500'}`}
                >
                  <span className={`absolute top-3 right-3 w-5 h-5 rounded-full border flex items-center justify-center ${formData.paymentMethod === 'nexi' ? 'border-dr7-gold-soft bg-dr7-gold-soft' : 'border-gray-600'}`}>
                    {formData.paymentMethod === 'nexi' && (
                      <svg className="w-3 h-3 text-black" fill="none" stroke="currentColor" strokeWidth={3} viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                    )}
                  </span>
                  <svg className={`w-8 h-8 mb-auto ${formData.paymentMethod === 'nexi' ? 'text-white' : 'text-gray-500'}`} fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24"><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></svg>
                  <span className={`block text-base font-bold mt-4 ${formData.paymentMethod === 'nexi' ? 'text-white' : 'text-gray-300'}`}>
                    {t({ it: 'Carta di credito/debito', en: 'Credit/debit card' })}
                  </span>
                  <span className="block text-xs text-gray-500 mt-1.5">
                    {t({ it: 'Paga in modo sicuro con la tua carta', en: 'Pay securely with your card' })}
                  </span>
                </button>
              </div>
              {/* DR7 Club separate payment notice */}
              {formData.extras.some(e => e.startsWith('subscription_')) && (
                <div className="mb-4 p-3 bg-white/10 border border-white/20 rounded-lg text-sm">
                  <p className="text-white font-semibold">{t({ it: "DR7 Club — Pagamento separato", en: "DR7 Club — Separate payment" })}</p>
                  <p className="text-white/70 text-xs mt-1">
                    {formData.paymentMethod === 'credit'
                      ? `${t({ it: 'Il noleggio sarà pagato con il wallet. Riceverai un link separato per il pagamento DR7 Club', en: 'The rental will be paid with your wallet. You will receive a separate link to pay for DR7 Club' })} (${clubPrezzoScelto}) ${t({ it: 'con carta.', en: 'by card.' })}`
                      : `${t({ it: 'Il noleggio e DR7 Club', en: 'The rental and DR7 Club' })} (${clubPrezzoScelto}) ${t({ it: 'saranno pagati insieme con carta.', en: 'will be paid together by card.' })}`}
                  </p>
                </div>
              )}

              {
                formData.paymentMethod === 'credit' ? (
                  <div className="text-center py-6">
                    {isLoadingBalance ? (
                      <div className="flex items-center justify-center">
                        <div className="w-8 h-8 border-2 border-t-white border-gray-600 rounded-full animate-spin"></div>
                      </div>
                    ) : (
                      <>
                        <p className="text-sm text-gray-400 mb-2">{t({ it: "Saldo Disponibile", en: "Available Balance" })}</p>
                        <p className="text-4xl font-bold text-white mb-4">€{creditBalance.toFixed(2)}</p>
                        {/* 21/09/2026: confrontava il saldo con `total`, cioe'
                            l'importo PRIMA di sconti, sconto compleanno e
                            lavaggio aggiunto. Il debito vero e' grandTotal, lo
                            stesso che controlla il salvataggio: il pannello
                            poteva dire "saldo sufficiente" e poi rifiutare. */}
                        {creditoNonBasta ? (
                          <p className="text-sm text-red-400">{t({ it: "Credito insufficiente. Richiesto:", en: "Insufficient credit. Required:" })} €{grandTotal.toFixed(2)}</p>
                        ) : (
                          <p className="text-sm text-green-400">{t({ it: "✓ Saldo sufficiente", en: "✓ Sufficient balance" })}</p>
                        )}
                      </>
                    )}
                    {paymentError && (
                      <div className="mt-4 p-3 bg-red-500/10 border border-red-500/50 rounded-lg">
                        <p className="text-sm text-red-400 text-center">{paymentError}</p>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {/* 20/09/2026: si chiamava "METODO DI PAGAMENTO" come il
                        titolo sopra, e il titolo compariva due volte di fila. */}
                    <h4 className="text-base font-semibold text-white mb-3">{t({ it: "DETTAGLI PAGAMENTO", en: "PAYMENT DETAILS" })}</h4>
                    <div>
                      <div className="flex flex-wrap items-center justify-center gap-4 mb-4">
                        {/* 20/09/2026 (direzione): i marchi esatti mandati dalla
                            direzione — Mastercard, Visa, American Express. Niente
                            PayPal: non si accetta. */}
                        <svg viewBox="0 0 131.39 86.9" className="h-7" aria-label="Mastercard" role="img"><rect width="131.39" height="86.9" rx="8" fill="#000"/><circle cx="48.37" cy="43.45" r="27.5" fill="#eb001b"/><circle cx="83.02" cy="43.45" r="27.5" fill="#f79e1b"/><path d="M65.7 20.8a27.4 27.4 0 0 0-10.2 21.4c0 8.6 3.9 16.3 10.2 21.4a27.4 27.4 0 0 0 10.2-21.4c0-8.6-3.9-16.3-10.2-21.4Z" fill="#ff5f00"/></svg>
                        <svg viewBox="0 0 780 500" className="h-7" aria-label="Visa" role="img"><path d="M293.2 348.7l33.4-195.8h53.4l-33.4 195.8zM541.4 157.6a131.8 131.8 0 0 0-48.4-8.8c-53.2 0-90.7 27-91 65.7-.3 28.6 26.8 44.6 47.2 54.1 21 9.7 28 16 27.9 24.7-.1 13.3-16.7 19.4-32.2 19.4-21.5 0-32.9-3-50.6-10.4l-6.9-3.2-7.5 44.5c12.6 5.5 35.8 10.3 59.9 10.6 56.6 0 93.3-26.7 93.7-68 .2-22.7-14.2-40-45.3-54.2-18.9-9.2-30.4-15.4-30.3-24.7 0-8.3 9.8-17.2 30.9-17.2 17.6-.3 30.4 3.6 40.4 7.6l4.8 2.3 7.3-42.4z" fill="#1434cb"/><path d="M630.6 152.9h-41.6c-12.9 0-22.5 3.5-28.2 16.5l-79.9 182.3h56.5s9.2-24.5 11.3-29.9h69.1c1.6 7 6.5 29.9 6.5 29.9h50l-43.6-198.8zm-66.4 128.3c4.5-11.5 21.5-55.8 21.5-55.8-.3.5 4.4-11.5 7.1-19l3.6 17.2s10.3 47.6 12.5 57.6h-44.7zM232.8 152.9l-52.8 133.5-5.6-27.5c-9.8-31.5-40.2-65.7-74.3-82.8l48.2 172.4 57 0 84.7-195.8h-57.2z" fill="#1434cb"/><path d="M131.9 152.9H46.5l-.7 3.8c67.6 16.5 112.3 56.3 130.9 104.2l-18.9-91.6c-3.2-12.5-12.8-16-25.9-16.4z" fill="#f7a600"/></svg>
                        <svg viewBox="0 0 60 40" className="h-7" aria-label="American Express" role="img"><rect width="60" height="40" rx="5" fill="#1F72CD"/><rect x="8" y="12.5" width="44" height="15" rx="2" fill="none" stroke="#fff" strokeWidth="1.5"/><text x="30" y="23.6" textAnchor="middle" fontFamily="Helvetica, Arial, sans-serif" fontSize="9" fontWeight="bold" letterSpacing="0.6" fill="#fff">AMEX</text></svg>
                      </div>
                      <p className="text-gray-400 text-sm text-center">
                        {t({ it: "Sarai reindirizzato a una pagina di pagamento sicura per completare la transazione.", en: "You will be redirected to a secure payment page to complete the transaction." })}
                      </p>
                    </div>
                  </>
                )
              }
            </section >

            {/* 20/09/2026 (direzione): i documenti si caricano QUI, in fondo,
                dopo aver visto il totale. Se patente e documento dicono un'eta'
                o una residenza diversa da quella dichiarata al passo 1, vincono
                loro: fascia e cauzione si ricalcolano e il totale si aggiorna
                da solo, con l'avviso qui sotto. */}
            <section className="border-t border-gray-700 pt-6">
              {(fasciaSmentita || residenzaSmentita) && (
                <div className="mb-4 p-3 bg-amber-900/30 border border-amber-500/50 rounded">
                  <p className="text-amber-300 text-sm font-semibold">
                    {t({
                      it: 'I documenti caricati non corrispondono a quanto dichiarato all\'inizio: il prezzo è stato ricalcolato.',
                      en: 'The uploaded documents do not match what you declared at the start: the price has been recalculated.',
                    })}
                  </p>
                  {fasciaSmentita && (
                    <p className="text-amber-200 text-xs mt-1">
                      {t({ it: 'Età del conducente', en: 'Driver age' })}: {driverTierInfo?.tier === 'TIER_1'
                        ? t({ it: 'meno di 26 anni', en: 'under 26' })
                        : t({ it: '26 anni o più', en: '26 or over' })}
                    </p>
                  )}
                  {residenzaSmentita && (
                    <p className="text-amber-200 text-xs mt-1">
                      {t({ it: 'Residenza', en: 'Residence' })}: {isNonResidentCustomer
                        ? t({ it: 'fuori dalla Sardegna', en: 'outside Sardinia' })
                        : t({ it: 'in Sardegna', en: 'in Sardinia' })}
                    </p>
                  )}
                </div>
              )}
              <h3 className="text-lg font-bold text-white mb-2 flex items-center gap-2">
                {t({ it: "CARICA DOCUMENTI", en: "UPLOAD DOCUMENTS" })}
                <span className="text-xs font-bold bg-red-600 text-white px-2 py-0.5">{t({ it: "OBBLIGATORIO", en: "REQUIRED" })}</span>
              </h3>
              <p className="text-sm text-gray-400 mb-4">
                {t({ it: "Per noleggiare un veicolo è", en: "To rent a vehicle it is" })} <strong className="text-red-400">{t({ it: "obbligatorio", en: "required" })}</strong> {t({ it: "caricare patente di guida e documento d'identità (o passaporto). Senza questi documenti non è possibile proseguire con la prenotazione.", en: "to upload your driving licence and ID document (or passport). Without these documents you cannot continue with the booking." })}
              </p>

              {!nazionalitaNota && (
                <div className="mb-4 flex items-start">
                  <input
                    type="checkbox"
                    id="non-sono-italiano"
                    checked={nonItaliano}
                    onChange={(e) => setNonItaliano(e.target.checked)}
                    className="h-4 w-4 mt-1 rounded border-gray-600 bg-gray-700 text-white focus:ring-white"
                  />
                  <label htmlFor="non-sono-italiano" className="ml-3 text-sm text-white">
                    {t({ it: 'Non sono italiano', en: 'I am not Italian' })}
                    <span className="block text-xs text-gray-500 mt-0.5">
                      {t({
                        it: 'Il codice fiscale serve solo per la fattura: se non ce l\'hai, non te lo chiediamo.',
                        en: 'The Italian tax code is only needed for the invoice: if you do not have one, we will not ask for it.',
                      })}
                    </span>
                  </label>
                </div>
              )}

              {/* Documenti gia' in archivio: chi li ha caricati una volta non
                  li ricarica a ogni prenotazione. Servono tutti e tre. */}
              {/* 12/09/2026 — l'archivio basta SOLO se da li' e' gia' uscita
                  la data della categoria B. Senza quella data il campo e' di
                  sola lettura e il cliente resterebbe bloccato: in quel caso
                  gli si richiede la patente, fronte e retro. */}
              {(hasStoredDocs.licensePath && hasStoredDocs.idPath && hasStoredDocs.cfPath && !!formData.licenseIssueDate) ? (
                <div className="bg-green-900/20 border border-green-600/50 rounded-lg p-4 flex items-center mb-4">
                  <div className="mr-3 bg-green-500/20 p-2 rounded-full">
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                    </svg>
                  </div>
                  <div>
                    <p className="text-green-400 font-semibold">{t({ it: "Documenti già presenti in archivio", en: "Documents already on file" })}</p>
                    <p className="text-sm text-gray-400">{t({ it: "Non è necessario caricare nuovamente i documenti.", en: "You do not need to upload the documents again." })}</p>
                  </div>
                </div>
              ) : (
                <>
                  {(hasStoredDocs.licensePath && hasStoredDocs.idPath && hasStoredDocs.cfPath && !formData.licenseIssueDate) && (
                    <div className="bg-gray-800/60 border border-white/30 rounded-lg p-4 mb-4">
                      <p className="text-white font-semibold">{t({ it: 'I tuoi documenti sono già in archivio', en: 'Your documents are already on file' })}</p>
                      <p className="text-sm text-gray-400 mt-1">
                        {t({
                          it: 'Stiamo rileggendo la patente per la data di conseguimento. Se resta vuota, carica solo il RETRO della patente.',
                          en: 'We are re-reading your licence for the date obtained. If it stays empty, upload just the BACK of the licence.',
                        })}
                      </p>
                    </div>
                  )}
                  {/* 09/09/2026 — fronte E retro di patente, codice fiscale e
                      carta d'identita', esattamente come si chiedono al
                      secondo conducente e nella sezione Documenti
                      dell'account. Il retro non e' un di piu': sulla patente
                      porta la data reale di conseguimento (colonna 10,
                      categoria B), sulla tessera sanitaria il codice a
                      barre. */}
                  {!!hasStoredDocs.licensePath && !formData.licenseIssueDate && (
                    <p className="mb-4 text-xs text-amber-300">
                      {t({
                        it: "Dalla patente in archivio non si è letta la data di conseguimento: la trovi nel campo qui sotto, puoi scriverla a mano.",
                        en: "The issue date could not be read from the licence on file: you can type it in the field below.",
                      })}
                    </p>
                  )}
                  {/* 21/09/2026 (direzione): niente numeri davanti ai titoli.
                      Con "Non sono italiano" le due caselle del codice fiscale
                      spariscono e restavano 1, 2, 5, 6 — sembrava mancasse
                      qualcosa. */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    {([
                      { campo: 'licenseImage', archivio: !!hasStoredDocs.licensePath, titolo: t({ it: "PATENTE — FRONTE *", en: "LICENCE — FRONT *" }), righe: [t({ it: "Foto chiara e leggibile", en: "Clear, readable photo" }), "JPG, PNG, PDF (max 5MB)"] },
                      // 21/09/2026 (direzione): il retro era considerato "da
                      // caricare" finche' non ne usciva la DATA. Se la lettura
                      // non la trovava, il riquadro tornava a chiederlo a ogni
                      // giro — all'infinito, con il file gia' in archivio. Il
                      // documento c'e' o non c'e': se c'e', non si richiede. La
                      // data mancante si segnala sotto, una volta sola.
                      { campo: 'licenseImageBack', archivio: !!hasStoredDocs.licensePath, titolo: t({ it: "PATENTE — RETRO *", en: "LICENCE — BACK *" }), righe: [t({ it: "Da qui leggiamo la data di conseguimento", en: "This is where the real issue date is" }), "JPG, PNG, PDF (max 5MB)"] },
                      { campo: 'cfImage', archivio: hasStoredDocs.cfPath, titolo: t({ it: "CODICE FISCALE — FRONTE *", en: "TAX CODE CARD — FRONT *" }), righe: [t({ it: "Tessera sanitaria", en: "Health insurance card" }), "JPG, PNG, PDF (max 5MB)"] },
                      { campo: 'cfImageBack', archivio: hasStoredDocs.cfPath, titolo: t({ it: "CODICE FISCALE — RETRO *", en: "TAX CODE CARD — BACK *" }), righe: [t({ it: "Tessera sanitaria", en: "Health insurance card" }), "JPG, PNG, PDF (max 5MB)"] },
                      { campo: 'idImage', archivio: hasStoredDocs.idPath, titolo: t({ it: "CARTA D'IDENTITÀ / PASSAPORTO — FRONTE *", en: "ID CARD / PASSPORT — FRONT *" }), righe: [t({ it: "Documento valido", en: "Valid document" }), "JPG, PNG, PDF (max 5MB)"] },
                      { campo: 'idImageBack', archivio: hasStoredDocs.idPath, titolo: t({ it: "CARTA D'IDENTITÀ / PASSAPORTO — RETRO *", en: "ID CARD / PASSPORT — BACK *" }), righe: [t({ it: "Per il passaporto: la pagina dei dati", en: "For a passport: the data page" }), "JPG, PNG, PDF (max 5MB)"] },
                    ] as const)
                      // Senza codice fiscale non si chiede la tessera sanitaria.
                      .filter(({ campo }) => !(senzaCodiceFiscale && (campo === 'cfImage' || campo === 'cfImageBack')))
                      .map(({ campo, archivio, titolo, righe }) => (
                      archivio ? (
                        <div key={campo} className="bg-gray-800 border border-gray-700 rounded-lg p-4 opacity-75">
                          <p className="text-green-400 text-sm font-medium mb-1">✓ {titolo.replace(' *', '')}</p>
                          <p className="text-xs text-gray-500">{t({ it: "Già in archivio", en: "Already on file" })}</p>
                        </div>
                      ) : (
                        <div key={campo}>
                          <DocumentUploader
                            title={titolo}
                            details={[...righe, t({ it: "Campo obbligatorio", en: "Required" })]}
                            onFileChange={(file) => setFormData(prev => ({ ...prev, [campo]: file }))}
                          />
                          {errors[campo] && <p className="text-xs text-red-400 mt-1 font-semibold">⚠ {errors[campo]}</p>}
                        </div>
                      )
                    ))}
                  </div>

                  {/* La lettura parte DA SOLA appena una foto e' caricata: i
                      campi qui sotto si riempiono senza premere niente. Il
                      bottone resta per rileggere i documenti a mano. */}
                  {[formData.licenseImage, formData.licenseImageBack, formData.cfImage, formData.cfImageBack, formData.idImage, formData.idImageBack].some(Boolean) && (
                    <div className="mt-4">
                      <CompilaButton
                        auto
                        tone="rosso"
                        documents={[
                          { file: formData.licenseImage, label: t({ it: 'Patente (fronte)', en: 'Licence (front)' }) },
                          { file: formData.licenseImageBack, label: t({ it: 'Patente (retro)', en: 'Licence (back)' }) },
                          { file: formData.cfImage, label: t({ it: 'Codice Fiscale (fronte)', en: 'Tax code (front)' }) },
                          { file: formData.cfImageBack, label: t({ it: 'Codice Fiscale (retro)', en: 'Tax code (back)' }) },
                          { file: formData.idImage, label: t({ it: 'Documento Identità (fronte)', en: 'ID document (front)' }) },
                          { file: formData.idImageBack, label: t({ it: 'Documento Identità (retro)', en: 'ID document (back)' }) },
                        ]}
                        currentData={{
                          nome: formData.firstName,
                          cognome: formData.lastName,
                          data_nascita: formData.birthDate,
                          codice_fiscale: formData.codiceFiscale,
                          patente_numero: formData.licenseNumber,
                          // patente_rilascio NON va qui: il campo e' di sola
                          // lettura, quindi ogni rilettura dei documenti deve
                          // poterlo ricorreggere invece di essere scartata
                          // perche' "gia' compilato".
                        }}
                        onDataExtracted={(data) => {
                          setFormData(prev => {
                            const agg: Record<string, unknown> = {};
                            if (data.nome && !prev.firstName) agg.firstName = data.nome;
                            if (data.cognome && !prev.lastName) agg.lastName = data.cognome;
                            if (data.data_nascita && !prev.birthDate) agg.birthDate = data.data_nascita;
                            if (data.sesso && !prev.sesso) agg.sesso = data.sesso;
                            if (data.luogo_nascita && !prev.luogoNascita) agg.luogoNascita = data.luogo_nascita;
                            if (data.provincia_nascita && !prev.provinciaNascita) agg.provinciaNascita = data.provincia_nascita;
                            if (data.codice_fiscale && !prev.codiceFiscale) agg.codiceFiscale = data.codice_fiscale.toUpperCase();
                            if (data.indirizzo && !prev.residenza) {
                              const via = `${data.indirizzo}${data.numero_civico ? ' ' + data.numero_civico : ''}`.trim();
                              const citta = [data.codice_postale, data.citta_residenza, data.provincia_residenza].filter(Boolean).join(' ').trim();
                              agg.residenza = [via, citta].filter(Boolean).join(', ');
                              agg.address = agg.residenza;
                              // Senza CAP o senza comune l'indirizzo non basta
                              // per la fattura: lo si completa cercando il posto.
                              if (!data.codice_postale || !data.citta_residenza) {
                                const cercato = [via, data.citta_residenza || '', data.provincia_residenza || ''].filter(Boolean).join(' ').trim();
                                void completaIndirizzoLetto(cercato).then(intero => {
                                  if (intero) setFormData(p => ({ ...p, residenza: intero, address: intero }));
                                });
                              }
                            }
                            if (data.patente_numero && !prev.licenseNumber) agg.licenseNumber = data.patente_numero;
                            // Anzianità patente: la data REALE di conseguimento sta sul
                            // RETRO (colonna 10, categoria B). La 4a del fronte e' solo
                            // l'emissione della tessera: si usa se il retro non si legge.
                            const conseguimento = data.patente_conseguimento || data.patente_rilascio;
                            if (conseguimento) {
                              agg.licenseIssueDate = conseguimento;
                              dataPatenteDallaScheda.current = false;
                            }
                            const letti = datiLettiDocumenti.current;
                            if (data.patente_scadenza) letti.patenteScadenza = data.patente_scadenza;
                            if (data.patente_ente) letti.patenteEnte = data.patente_ente;
                            if (data.patente_tipo) letti.patenteTipo = data.patente_tipo;
                            if (data.documento_tipo) letti.documentoTipo = data.documento_tipo;
                            if (data.documento_numero) letti.documentoNumero = data.documento_numero;
                            if (data.documento_rilascio) letti.documentoRilascio = data.documento_rilascio;
                            if (data.numero_civico) letti.numeroCivico = data.numero_civico;
                            if (data.codice_postale) letti.codicePostale = data.codice_postale;
                            if (data.citta_residenza) letti.cittaResidenza = data.citta_residenza;
                            if (data.provincia_residenza) letti.provinciaResidenza = data.provincia_residenza;
                            if (data.indirizzo) letti.indirizzo = data.indirizzo;
                            // Nessun codice fiscale sui documenti ma i dati per
                            // calcolarlo si': meglio calcolarlo che lasciarlo vuoto.
                            const cognome = (agg.lastName as string) || prev.lastName;
                            const nome = (agg.firstName as string) || prev.firstName;
                            const nascita = (agg.birthDate as string) || prev.birthDate;
                            const sesso = (agg.sesso as string) || prev.sesso;
                            const luogo = (agg.luogoNascita as string) || prev.luogoNascita;
                            if (!prev.codiceFiscale && !agg.codiceFiscale && cognome && nome && nascita && sesso && luogo) {
                              const calcolato = calcolaCodiceFiscale({
                                cognome, nome, data_nascita: nascita,
                                sesso: sesso as 'M' | 'F', luogo_nascita: luogo,
                              });
                              if (calcolato.codice_fiscale) agg.codiceFiscale = calcolato.codice_fiscale;
                            }
                            return { ...prev, ...agg };
                          });
                        }}
                        onError={(err) => console.error('Compila error:', err)}
                      />
                    </div>
                  )}
                </>
              )}
            </section>

            {/* 21/09/2026: i dati del conducente tornano visibili QUI, sotto i
                documenti che li riempiono. Tolto il passo "Informazioni
                Conducente", la lettura dei documenti non aveva piu' dove
                mostrarsi: si caricavano patente e carta d'identita', si
                premeva Compila e non succedeva niente sotto gli occhi del
                cliente. I campi letti restano bloccati, quelli vuoti si
                completano a mano — senza, contratto e fattura partono con i
                buchi. */}
            <section className="border-t border-gray-700 pt-6">
              <h3 className="text-lg font-bold text-white mb-2">{t({ it: "DATI DEL CONDUCENTE", en: "DRIVER DETAILS" })}</h3>
              <p className="text-sm text-gray-400 mb-4">
                {t({
                  it: "Letti dai documenti caricati qui sopra e dalla tua scheda cliente. Quelli gia’compilati non si modificano: restano da completare solo gli eventuali campi vuoti.",
                  en: 'Read from the documents above and from your customer profile. Filled fields are locked: only the empty ones are left to complete.',
                })}
              </p>
              {renderDriverForm('main')}
            </section>

            <section className="border-t border-gray-700 pt-6">
              <h3 className="text-lg font-bold text-white mb-4">{t({ it: "SECONDO CONDUCENTE (OPZIONALE)", en: "SECOND DRIVER (OPTIONAL)" })}</h3>
              <div className="flex items-start mb-4">
                <input
                  type="checkbox"
                  name="addSecondDriver"
                  checked={formData.addSecondDriver}
                  onChange={handleChange}
                  id="add-second-driver"
                  className="h-4 w-4 mt-1 text-white bg-gray-700 border-gray-600 rounded focus:ring-white"
                />
                <label htmlFor="add-second-driver" className="ml-2 text-white">
                  {t({ it: "Aggiungi un secondo conducente autorizzato", en: "Add an authorised second driver" })}
                </label>
              </div>

              <AnimatePresence>
              {formData.addSecondDriver && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.3 }}
                  className="overflow-hidden"
                >
                <div className="mt-4 p-4 bg-gray-800/30 rounded-lg border border-gray-700 space-y-4">
                  <p className="text-sm text-amber-300">{t({ it: "Tutti i campi sono obbligatori per il secondo conducente.", en: "All fields are required for the second driver." })}</p>

                  {/* Documenti del secondo conducente.
                      07/09/2026 - stanno PRIMA dei campi: si caricano le
                      foto, si preme "Compila automaticamente" e il resto si
                      riempie da solo. Chiedere prima i dati a mano e poi le
                      foto voleva dire farli scrivere due volte.
                      Fronte E retro per tutti e tre: il retro della patente
                      porta la data reale di conseguimento (colonna 10), e
                      il retro della tessera sanitaria il codice a barre. */}
                  <div>
                    <p className="text-sm font-semibold text-white mb-3 flex items-center gap-2">
                      {t({ it: "Documenti secondo conducente", en: "Second driver documents" })}
                      <span className="text-xs font-bold bg-red-600 text-white px-2 py-0.5">{t({ it: "OBBLIGATORIO", en: "REQUIRED" })}</span>
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      {([
                        { campo: 'licenseImage', titolo: t({ it: "PATENTE — FRONTE *", en: "LICENCE — FRONT *" }), righe: [t({ it: "Foto chiara e leggibile", en: "Clear, readable photo" }), t({ it: "Formati: JPG, PNG, PDF (max 5MB)", en: "Formats: JPG, PNG, PDF (max 5MB)" })] },
                        { campo: 'licenseImageBack', titolo: t({ it: "PATENTE — RETRO *", en: "LICENCE — BACK *" }), righe: [t({ it: "Da qui leggiamo la data di conseguimento", en: "This is where the real issue date is" }), t({ it: "Formati: JPG, PNG, PDF (max 5MB)", en: "Formats: JPG, PNG, PDF (max 5MB)" })] },
                        { campo: 'idImage', titolo: t({ it: "CARTA D'IDENTITÀ / PASSAPORTO — FRONTE *", en: "ID CARD / PASSPORT — FRONT *" }), righe: [t({ it: "Documento valido", en: "Valid document" }), t({ it: "Formati: JPG, PNG, PDF (max 5MB)", en: "Formats: JPG, PNG, PDF (max 5MB)" })] },
                        { campo: 'idImageBack', titolo: t({ it: "CARTA D'IDENTITÀ / PASSAPORTO — RETRO *", en: "ID CARD / PASSPORT — BACK *" }), righe: [t({ it: "Per il passaporto: la pagina dei dati", en: "For a passport: the data page" }), t({ it: "Formati: JPG, PNG, PDF (max 5MB)", en: "Formats: JPG, PNG, PDF (max 5MB)" })] },
                        { campo: 'cfImage', titolo: t({ it: "CODICE FISCALE — FRONTE *", en: "TAX CODE CARD — FRONT *" }), righe: [t({ it: "Tessera sanitaria", en: "Health insurance card" }), t({ it: "Formati: JPG, PNG, PDF (max 5MB)", en: "Formats: JPG, PNG, PDF (max 5MB)" })] },
                        { campo: 'cfImageBack', titolo: t({ it: "CODICE FISCALE — RETRO *", en: "TAX CODE CARD — BACK *" }), righe: [t({ it: "Tessera sanitaria", en: "Health insurance card" }), t({ it: "Formati: JPG, PNG, PDF (max 5MB)", en: "Formats: JPG, PNG, PDF (max 5MB)" })] },
                      ] as const)
                        // Stessa regola del primo conducente: niente tessera
                        // sanitaria a chi non ha il codice fiscale.
                        .filter(({ campo }) => !(senzaCodiceFiscale && (campo === 'cfImage' || campo === 'cfImageBack')))
                        .map(({ campo, titolo, righe }) => (
                        <div key={campo}>
                          <DocumentUploader
                            title={titolo}
                            details={[...righe, t({ it: "Campo obbligatorio", en: "Required" })]}
                            onFileChange={(file) => setFormData(prev => ({
                              ...prev,
                              secondDriver: { ...prev.secondDriver, [campo]: file },
                            }))}
                          />
                          {errors[`secondDriver.${campo}`] && <p className="text-xs text-red-400 mt-1 font-semibold">⚠ {errors[`secondDriver.${campo}`]}</p>}
                        </div>
                      ))}
                    </div>

                    {/* Come per il primo conducente la lettura parte DA
                        SOLA: le due date patente sono di sola lettura, quindi
                        aspettare un click avrebbe lasciato il form bloccato. */}
                    {([formData.secondDriver.licenseImage, formData.secondDriver.licenseImageBack, formData.secondDriver.idImage, formData.secondDriver.idImageBack, formData.secondDriver.cfImage, formData.secondDriver.cfImageBack].some(f => f instanceof File)) && (
                      <div className="mt-4">
                        <CompilaButton
                          auto
                          tone="rosso"
                          documents={[
                            { file: formData.secondDriver.licenseImage instanceof File ? formData.secondDriver.licenseImage : null, label: t({ it: 'Patente Secondo Conducente (fronte)', en: 'Second Driver Licence (front)' }) },
                            { file: formData.secondDriver.licenseImageBack instanceof File ? formData.secondDriver.licenseImageBack : null, label: t({ it: 'Patente Secondo Conducente (retro)', en: 'Second Driver Licence (back)' }) },
                            { file: formData.secondDriver.idImage instanceof File ? formData.secondDriver.idImage : null, label: t({ it: 'Documento Secondo Conducente (fronte)', en: 'Second Driver ID Document (front)' }) },
                            { file: formData.secondDriver.idImageBack instanceof File ? formData.secondDriver.idImageBack : null, label: t({ it: 'Documento Secondo Conducente (retro)', en: 'Second Driver ID Document (back)' }) },
                            { file: formData.secondDriver.cfImage instanceof File ? formData.secondDriver.cfImage : null, label: t({ it: 'Codice Fiscale Secondo Conducente (fronte)', en: 'Second Driver Tax Code (front)' }) },
                            { file: formData.secondDriver.cfImageBack instanceof File ? formData.secondDriver.cfImageBack : null, label: t({ it: 'Codice Fiscale Secondo Conducente (retro)', en: 'Second Driver Tax Code (back)' }) },
                          ]}
                          currentData={{
                            nome: formData.secondDriver.firstName,
                            cognome: formData.secondDriver.lastName,
                            data_nascita: formData.secondDriver.birthDate,
                            codice_fiscale: formData.secondDriver.codiceFiscale,
                            patente_numero: formData.secondDriver.licenseNumber,
                            // Le due date patente sono di sola lettura: si
                            // lasciano fuori da currentData cosi' una nuova
                            // lettura del retro puo' sempre correggerle.
                          }}
                          onDataExtracted={(data) => {
                            setFormData(prev => {
                              const sd = { ...prev.secondDriver };
                              if (data.nome && !sd.firstName) sd.firstName = data.nome;
                              if (data.cognome && !sd.lastName) sd.lastName = data.cognome;
                              if (data.data_nascita && !sd.birthDate) sd.birthDate = data.data_nascita;
                              if (data.sesso && !sd.sesso) sd.sesso = data.sesso;
                              if (data.luogo_nascita && !sd.luogoNascita) sd.luogoNascita = data.luogo_nascita;
                              if (data.codice_fiscale && !sd.codiceFiscale) sd.codiceFiscale = data.codice_fiscale.toUpperCase();
                              if (data.patente_numero && !sd.licenseNumber) sd.licenseNumber = data.patente_numero;
                              // Anzianita' di guida dalla data REALE di
                              // conseguimento (retro, col.10 cat.B), non da
                              // quella del duplicato.
                              const conseguimento = data.patente_conseguimento || data.patente_rilascio;
                              if (conseguimento) sd.licenseIssueDate = conseguimento;
                              if (data.patente_scadenza) sd.licenseExpiryDate = data.patente_scadenza;
                              if (data.patente_ente && !sd.countryOfIssue) sd.countryOfIssue = data.patente_ente;
                              // Nessun codice fiscale sui documenti ma i dati
                              // per calcolarlo si': lo si calcola invece di
                              // lasciarlo vuoto.
                              if (!sd.codiceFiscale && sd.lastName && sd.firstName && sd.birthDate && sd.sesso && sd.luogoNascita) {
                                const calcolato = calcolaCodiceFiscale({
                                  cognome: sd.lastName,
                                  nome: sd.firstName,
                                  data_nascita: sd.birthDate,
                                  sesso: sd.sesso as 'M' | 'F',
                                  luogo_nascita: sd.luogoNascita,
                                });
                                if (calcolato.codice_fiscale) sd.codiceFiscale = calcolato.codice_fiscale;
                              }
                              return { ...prev, secondDriver: sd };
                            });
                          }}
                          onError={(err) => console.error('Compila second-driver error:', err)}
                        />
                      </div>
                    )}
                  </div>

                  {/* 21/09/2026 (direzione): il modulo del secondo conducente
                      RESTA. Si riempie da solo: il bottone Compila qui sopra
                      e' in modalita' `auto`, quindi appena si caricano i suoi
                      documenti i campi si popolano e si bloccano. Quello che
                      non si e' letto resta scrivibile. */}
                  {renderDriverForm('second')}
                </div>
                </motion.div>
              )}
              </AnimatePresence>
            </section>
            <section className="border-t border-gray-700 pt-6">
              <h3 className="text-lg font-bold text-white mb-4 uppercase">{t({ it: "Conferme Finali", en: "Final confirmations" })}</h3>
              <div className="space-y-4">
                <div>
                  <div className="flex items-start">
                    <input id="confirms-documents" name="confirmsDocuments" type="checkbox" checked={formData.confirmsDocuments} onChange={handleChange} className="h-4 w-4 mt-1 rounded border-gray-600 bg-gray-700 text-white focus:ring-white" />
                    <label htmlFor="confirms-documents" className="ml-3 block text-sm font-medium text-white">
                      {t({ it: "Confermo che i documenti caricati sono corretti e appartengono al conducente principale.", en: "I confirm that the uploaded documents are correct and belong to the main driver." })}
                    </label>
                  </div>
                  {errors.confirmsDocuments && <p className="text-xs text-red-400 mt-1 pl-7">{errors.confirmsDocuments}</p>}
                </div>
                <div>
                  <div className="flex items-start">
                    <input id="agrees-to-terms" name="agreesToTerms" type="checkbox" checked={formData.agreesToTerms} onChange={handleChange} className="h-4 w-4 mt-1 rounded border-gray-600 bg-gray-700 text-white focus:ring-white" />
                    <label htmlFor="agrees-to-terms" className="ml-3 block text-sm font-medium text-white">
                      {t({ it: "Ho letto e accetto i", en: "I have read and accept the" })} <Link to="/rental-agreement" target="_blank" className="underline hover:text-white">{t({ it: "termini e le condizioni di noleggio", en: "rental terms and conditions" })}</Link>.
                    </label>
                  </div>
                  {errors.agreesToTerms && <p className="text-xs text-red-400 mt-1 pl-7">{errors.agreesToTerms}</p>}
                </div>
                <div>
                  <div className="flex items-start">
                    <input id="agrees-to-privacy" name="agreesToPrivacy" type="checkbox" checked={formData.agreesToPrivacy} onChange={handleChange} className="h-4 w-4 mt-1 rounded border-gray-600 bg-gray-700 text-white focus:ring-white" />
                    <label htmlFor="agrees-to-privacy" className="ml-3 block text-sm font-medium text-white">
                      {t({ it: "Ho letto e accetto l'", en: "I have read and accept the " })}<Link to="/privacy-policy" target="_blank" className="underline hover:text-white">{t({ it: "informativa sulla privacy", en: "privacy policy" })}</Link>.
                    </label>
                  </div>
                  {errors.agreesToPrivacy && <p className="text-xs text-red-400 mt-1 pl-7">{errors.agreesToPrivacy}</p>}
                </div>
              </div>
            </section>
            </div>

            <aside className="min-w-0 order-1 lg:order-2 lg:sticky lg:top-4">
              <div className="rounded-2xl border border-gray-700 bg-gray-900/70 overflow-hidden">
                {item.image && (
                  <div className="aspect-[16/9] bg-black/60">
                    <img src={item.image} alt={item.name} className="w-full h-full object-contain" loading="lazy" />
                  </div>
                )}
                <div className="p-4 sm:p-5 border-b border-gray-800">
                  <p className="text-base font-bold text-white leading-snug">{item.name}</p>
                  <p className="text-xs uppercase tracking-wider text-gray-500 mt-1">{t({ it: "Riepilogo prenotazione", en: "Booking summary" })}</p>
                </div>
                <div className="p-4 sm:p-5 space-y-5 text-sm">
                {/* Il nome del veicolo e' gia' nell'intestazione della scheda,
                    sotto la foto: qui non si ripete. */}
                <div>
                  <p className="font-bold text-base text-white mb-2">{t({ it: "DATE E LOCALITÀ", en: "DATES AND LOCATIONS" })}</p>
                  <hr className="border-gray-600 mb-2" />
                  <p>{t({ it: "Ritiro:", en: "Pick-up:" })} {formData.pickupDate ? new Date(formData.pickupDate).toLocaleDateString(dateLocale(lang), { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' }) : '—'} {t({ it: "alle", en: "at" })} {formData.pickupTime || '—'} - {pickupLocs.find(l => l.id === formData.pickupLocation)?.label?.it || formData.pickupLocation}</p>
                  <p>{t({ it: "Riconsegna:", en: "Drop-off:" })} {formData.returnDate ? new Date(formData.returnDate).toLocaleDateString(dateLocale(lang), { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Europe/Rome' }) : '—'} {t({ it: "alle", en: "at" })} {formData.returnTime || '—'} - {returnLocs.find(l => l.id === formData.returnLocation)?.label?.it || formData.returnLocation}</p>
                  <p>{t({ it: "Durata:", en: "Duration:" })} {Math.max(1, duration.days)} {Math.max(1, duration.days) === 1 ? t({ it: 'giorno', en: 'day' }) : t({ it: 'giorni', en: 'days' })}</p>
                  {extraDayApplied && (
                    <div className="mt-1 p-2 bg-amber-900/30 border border-amber-500/50 rounded">
                      <p className="text-amber-300 text-xs font-semibold">{t({ it: "L'orario di riconsegna supera il margine di 1h30 prima del ritiro: viene conteggiato 1 giorno aggiuntivo.", en: "The drop-off time exceeds the 1h30 margin before pick-up: one extra day is charged." })}</p>
                    </div>
                  )}
                  <p>{t({ it: "Pacchetto km:", en: "Km package:" })} {(formData.kmPackageType === 'unlimited' || includedKm >= 9999) ? t({ it: 'ILLIMITATI', en: 'UNLIMITED' }) : `${includedKm} km`}</p>
                </div>

                <div>
                  <p className="font-bold text-base text-white mb-2">{t({ it: "CONDUCENTE/I", en: "DRIVER(S)" })}</p>
                  <hr className="border-gray-600 mb-2" />
                  <p>{t({ it: "Principale:", en: "Main:" })} {formData.firstName} {formData.lastName}</p>
                  <p className="text-xs text-gray-400">{formData.email} - {formData.phone}</p>
                  <p className="text-xs text-gray-400">{driverAge} {t({ it: "anni", en: "years" })} - {t({ it: "Patente:", en: "Licence:" })} {licenseYears} {t({ it: "anni", en: "years" })}</p>
                  {(formData.licenseImage || formData.idImage) && <p className="text-xs text-green-400">{t({ it: "Documenti caricati", en: "Documents uploaded" })}</p>}
                  {formData.addSecondDriver && (
                    <div className="mt-2">
                      <p>{t({ it: "Secondo:", en: "Second:" })} {formData.secondDriver.firstName} {formData.secondDriver.lastName}</p>
                      <p className="text-xs text-gray-400">{formData.secondDriver.email} - {formData.secondDriver.phone}</p>
                      <p className="text-xs text-gray-400">{t({ it: "Patente:", en: "Licence:" })} {formData.secondDriver.licenseNumber} - {t({ it: "Rilascio:", en: "Issued:" })} {formData.secondDriver.licenseIssueDate} - {t({ it: "Scadenza:", en: "Expiry:" })} {formData.secondDriver.licenseExpiryDate}</p>
                      <p className="text-xs text-gray-400">{t({ it: "Paese di rilascio:", en: "Country of issue:" })} {formData.secondDriver.countryOfIssue}</p>
                    </div>
                  )}
                </div>

                {/* DETTAGLIO COSTI — Full itemized breakdown */}
                <div>
                  <p className="font-bold text-base text-white mb-2">{t({ it: "DETTAGLIO COSTI", en: "COST BREAKDOWN" })}</p>
                  <hr className="border-gray-600 mb-2" />

                  {/* 21/09/2026 (direzione): la fascia che ha fatto il prezzo,
                      scritta accanto ai costi. Kasko, km, secondo guidatore e
                      cauzione cambiano con l'eta' del conducente: se i
                      documenti la correggono, qui si vede subito con quale
                      fascia e' stato calcolato il totale. */}
                  {driverTier && (
                    <div className="flex justify-between text-xs text-gray-400 mb-1">
                      <span>{t({ it: 'Prezzi per conducente', en: 'Priced for driver' })}</span>
                      <span className={driverTierInfo?.tier ? 'text-gray-300' : 'text-amber-300'}>
                        {driverTier === 'TIER_1'
                          ? t({ it: 'meno di 26 anni o patente recente', en: 'under 26 or recent licence' })
                          : t({ it: '26 anni o più', en: '26 or over' })}
                        {!driverTierInfo?.tier && ` — ${t({ it: 'dichiarato', en: 'declared' })}`}
                      </span>
                    </div>
                  )}

                  {/* Noleggio base */}
                  <div className="flex justify-between">
                    <span>
                      {promoScelta && promoGiorni > 0
                        ? <>{t({ it: "Noleggio in promozione (", en: "Promotional rental (" })}{promoGiorni} {t({ it: "gg", en: "days" })} × {formatPrice(promoScelta.prezzo_giorno)})</>
                        : <>{t({ it: "Noleggio (", en: "Rental (" })}{Math.max(1, duration.days)} {t({ it: "gg", en: "days" })} × {effectivePricePerDay ? formatPrice(effectivePricePerDay) : '€0'})</>}
                    </span>
                    <span>{formatPrice(rentalCost)}</span>
                  </div>

                  {/* Assicurazione */}
                  {insuranceCost > 0 && (
                    <div className="flex justify-between">
                      <span>{t({ it: "Assicurazione", en: "Insurance" })} {(() => {
                        const vType = getVehicleType(item);
                        const activeTier = (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2';
                        const allOpts = getInsuranceForVehicle(vType, activeTier);
                        const opt = allOpts.find(o => o.id === formData.insuranceOption);
                        return opt?.name || '';
                      })()} ({Math.max(1, duration.days)} {t({ it: "gg", en: "days" })} × €{(() => {
                        const vType = getVehicleType(item);
                        const activeTier = (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2';
                        const allOpts = getInsuranceForVehicle(vType, activeTier);
                        const opt = allOpts.find(o => o.id === formData.insuranceOption);
                        return opt?.dailyPrice || 0;
                      })()})</span>
                      <span>{formatPrice(insuranceCost)}</span>
                    </div>
                  )}
                  {insuranceCost === 0 && (
                    <div className="flex justify-between text-gray-400">
                      <span>{t({ it: "Assicurazione (", en: "Insurance (" })}{(() => {
                        const vType = getVehicleType(item);
                        const activeTier = (driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2';
                        return getInsuranceForVehicle(vType, activeTier).find(o => o.id === formData.insuranceOption)?.name || ''
                      })()})</span>
                      <span>€0,00</span>
                    </div>
                  )}

                  {/* KM — show inclusi line + pacchetto/illimitati line */}
                  {(() => {
                    const isIllimitati = formData.kmPackageType === 'unlimited'
                    if (isIllimitati && kmPackageCost > 0) {
                      return (
                        <div className="flex justify-between">
                          <span>{t({ it: "Km illimitati (", en: "Unlimited km (" })}{Math.max(1, duration.days)} {t({ it: "gg", en: "days" })} × €{(kmPackageCost / Math.max(1, duration.days)).toFixed(2)})</span>
                          <span>{formatPrice(kmPackageCost)}</span>
                        </div>
                      )
                    }
                    // Pacchetti cumulativi
                    const rawCat = String((item as any).category ?? '').toLowerCase().trim()
                    const pkgsList = resolvePacchetti(rawCat, configOverlay?.pacchettiByCategory)
                    const selectedPkgs = pkgsList
                      .map(pkg => ({ pkg, qty: formData.kmPackages?.[pkg.id] || 0 }))
                      .filter(x => x.qty > 0)
                    const pkgKmSum = selectedPkgs.reduce((s, x) => s + x.pkg.km * x.qty, 0)
                    const baseKm = Math.max(0, includedKm - pkgKmSum)
                    return (
                      <>
                        <div className="flex justify-between">
                          <span>{t({ it: "Km inclusi nel noleggio", en: "Km included in the rental" })}</span>
                          <span>{baseKm} km</span>
                        </div>
                        {selectedPkgs.map(({ pkg, qty }) => (
                          <div key={pkg.id} className="flex justify-between">
                            <span>{qty > 1 ? `${pkg.label} × ${qty}` : pkg.label}{qty > 1 ? <span className="text-gray-400"> (+{pkg.km * qty} km)</span> : <span className="text-gray-400"> (+{pkg.km} km)</span>}</span>
                            <span>{formatPrice(pkg.price * qty)}</span>
                          </div>
                        ))}
                        {selectedPkgs.length > 0 && (
                          <div className="flex justify-between pt-1 mt-1 border-t border-gray-700/60 font-semibold">
                            <span className="text-dr7-gold">{t({ it: "Totale km disponibili", en: "Total km available" })}</span>
                            <span className="text-dr7-gold">{baseKm + pkgKmSum} km</span>
                          </div>
                        )}
                      </>
                    )
                  })()}
                  {formData.kmPackageType === '50km' && (
                    <div className="flex justify-between text-gray-400"><span>{t({ it: "Pacchetto km (50 km/giorno)", en: "Km package (50 km/day)" })}</span> <span>{t({ it: "Incluso nel noleggio", en: "Included in the rental" })}</span></div>
                  )}

                  {/* Secondo guidatore */}
                  {secondDriverFee > 0 && (
                    <div className="flex justify-between">
                      <span>{t({ it: "Secondo guidatore (", en: "Second driver (" })}{Math.max(1, duration.days)} {t({ it: "gg", en: "days" })} × €{(driverTier === 'TIER_1' || driverTier === 'TIER_2') ? ACTIVE_TIER_PRICING[driverTier].secondDriverPerDay : ACTIVE_TIER_PRICING.TIER_2.secondDriverPerDay})</span>
                      <span>{formatPrice(secondDriverFee)}</span>
                    </div>
                  )}

                  {/* Lavaggio / pulizia finale */}
                  {lavaggioFee > 0 && (
                    <div className="flex justify-between">
                      <span>{t({ it: "Pulizia finale", en: "Final cleaning" })}</span>
                      <span>{formatPrice(lavaggioFee)}</span>
                    </div>
                  )}

                  {/* Experience services */}
                  {experienceCost > 0 && Object.entries(formData.selectedExperiences).filter(([_, qty]) => qty > 0).map(([svcId, qty]) => {
                    const svc = ACTIVE_EXPERIENCE_SERVICES.find(s => s.id === svcId);
                    if (!svc) return null;
                    const unitLabel = svc.unit === 'per_day' ? `${Math.max(1, duration.days)} ${t({ it: 'gg', en: 'days' })}` : `${qty}x`;
                    const lineCost = svc.unit === 'per_day' ? svc.price * duration.days * qty : svc.price * qty;
                    return (
                      <div key={svcId} className="flex justify-between">
                        <span>{svc.name} ({unitLabel} × €{svc.price.toFixed(2)})</span>
                        <span>{formatPrice(lineCost)}</span>
                      </div>
                    );
                  })}

                  {/* DR7 Flex addon rimosso — ora è un servizio in EXPERIENCE_SERVICES */}

                  {/* Deposit surcharges */}
                  {noDepositSurcharge > 0 && (
                    <div className="flex justify-between text-white">
                      <span>{`${t({ it: 'Supplemento cauzione', en: 'Deposit surcharge' })} (${(() => {
                        const days = Math.max(1, duration.days);
                        const depositKey = `${(driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2'}_${residencySuffix}` as 'TIER_1_RESIDENT' | 'TIER_2_RESIDENT' | 'TIER_1_NON_RESIDENT' | 'TIER_2_NON_RESIDENT';
                        const depOpts = pickDepositOptions(configOverlay, vehicleType, depositKey, (item as any).category);
                        const selectedDep = depOpts.find((d: { id: string }) => d.id === formData.depositOption);
                        const perDay = selectedDep?.surchargePerDay || 0;
                        return perDay > 0 ? `${days} ${t({ it: 'gg', en: 'days' })} × €${perDay}` : `${days} ${t({ it: 'gg', en: 'days' })}`;
                      })()})`}</span>
                      <span>{formatPrice(noDepositSurcharge)}</span>
                    </div>
                  )}

                  {/* Additional surcharges from ours */}
                  {youngDriverFee > 0 && <div className="flex justify-between"><span>{t({ it: "Supplemento sotto i 25 anni (", en: "Under-25 surcharge (" })}{Math.max(1, duration.days)} {t({ it: "gg", en: "days" })} × €10)</span> <span>{formatPrice(youngDriverFee)}</span></div>}
                  {recentLicenseFee > 0 && <div className="flex justify-between"><span>{t({ it: "Supplemento patente recente (", en: "Recent licence surcharge (" })}{Math.max(1, duration.days)} {t({ it: "gg", en: "days" })} × €20)</span> <span>{formatPrice(recentLicenseFee)}</span></div>}

                  <hr className="border-gray-500 my-2" />

                  {/* Subtotal, discounts, total */}
                  {hasDynamicDiscount && (
                    <>
                      <div className="flex justify-between text-gray-500 text-sm">
                        <span>{t({ it: "Prezzo listino", en: "List price" })}</span>
                        <span className="line-through">{formatPrice(listSubtotal)}</span>
                      </div>
                      <div className="flex justify-between text-green-400 text-sm">
                        <span className="flex items-center gap-1">
                          {t({ it: "Prezzo dinamico", en: "Dynamic price" })}
                          <span className={`text-xs px-1 py-0.5 font-semibold ${dynamicDiscountPct > 0 ? 'bg-green-500/20' : 'bg-red-500/20 text-red-400'}`}>
                            {dynamicDiscountPct > 0 ? `-${dynamicDiscountPct}%` : `+${Math.abs(dynamicDiscountPct)}%`}
                          </span>
                        </span>
                        <span className="font-semibold">{formatPrice(uncappedSubtotal)}</span>
                      </div>
                    </>
                  )}
                  {!hasDynamicDiscount && (
                    <div className="flex justify-between text-gray-400"><span>{t({ it: "Subtotale", en: "Subtotal" })}</span> <span>{formatPrice(uncappedSubtotal || finalTotal)}</span></div>
                  )}

                  {/* Coefficient breakdown — toggle reveals each coefficient
                      from Centralina Pro (occupazione flotta, occupazione
                      veicolo, anticipo, durata, stagione, gap, tipo giorno,
                      promo). Same UX as admin's ReservationsTab. */}
                  {dynamicPricing?.breakdown && dynamicPricing.breakdown.length > 0 && (
                    <div className="text-xs">
                      <button
                        type="button"
                        onClick={() => setCoeffExpanded(!coeffExpanded)}
                        className="text-blue-400 hover:text-blue-300 underline"
                      >
                        {coeffExpanded ? t({ it: 'Nascondi dettagli coefficienti', en: 'Hide coefficient details' }) : t({ it: 'Mostra dettagli coefficienti', en: 'Show coefficient details' })}
                      </button>
                      {coeffExpanded && (
                        <div className="space-y-1 pt-2 mt-1 border-t border-gray-700">
                          {dynamicPricing.selectedBaseRateEur != null && (
                            <div className="flex justify-between">
                              <span className="text-gray-400">{t({ it: "Base selezionata", en: "Selected base" })}</span>
                              <span className="text-white">€{dynamicPricing.selectedBaseRateEur.toFixed(2)}/g</span>
                            </div>
                          )}
                          {dynamicPricing.breakdown.map((item, i) => (
                            <div key={i} className="flex justify-between">
                              <span className="text-gray-400">{item.label} <span className="text-gray-500">({item.description})</span></span>
                              <span className={`font-mono ${item.coeff > 1 ? 'text-red-400' : item.coeff < 1 ? 'text-green-400' : 'text-white'}`}>
                                ×{item.coeff.toFixed(2)}
                              </span>
                            </div>
                          ))}
                          <div className="flex justify-between pt-1 border-t border-gray-700/50">
                            <span className="text-gray-400">{t({ it: "Coefficiente combinato", en: "Combined coefficient" })}</span>
                            <span className="font-mono text-white">
                              ×{(dynamicPricing.breakdown.reduce((acc, b) => acc * b.coeff, 1)).toFixed(3)}
                            </span>
                          </div>
                          {/* 2026-05-27: mirror del riepilogo admin Preventivi.
                              Mostra ESATTAMENTE quali voci sono entrate nel
                              calcolo del coefficiente e quali sono rimaste a
                              listino. I flag arrivano da Centralina Pro >
                              Automazioni > Inclusione coefficiente. Stesso
                              default-fallback del calcolo (vedi useMemo sopra). */}
                          {(() => {
                            const ci = configOverlay?.coefficientInclusion
                            // 2026-05-27: mostra TUTTE le voci toggle-driven anche
                            // se l'importo e' 0 (il cliente non ha aggiunto
                            // quell'opzione). Cosi' direzione/cliente vede sempre
                            // lo stato corrente di ogni toggle Centralina Pro.
                            const items: { label: string; on: boolean }[] = [
                              { label: t({ it: 'Assicurazione', en: 'Insurance' }),        on: ci?.insurance        ?? true  },
                              { label: t({ it: 'Lavaggio', en: 'Car wash' }),             on: ci?.lavaggio         ?? true  },
                              { label: t({ it: 'No Cauzione', en: 'No Deposit' }),          on: ci?.no_cauzione      ?? true  },
                              { label: t({ it: 'Cauzione veicoli', en: 'Vehicle deposit' }),     on: ci?.cauzione_veicoli ?? true  },
                              { label: t({ it: 'Secondo guidatore', en: 'Second driver' }),    on: ci?.second_driver    ?? true  },
                              { label: 'DR7 FLEX',             on: ci?.dr7_flex         ?? true  },
                              { label: t({ it: 'KM Illimitati', en: 'Unlimited KM' }),        on: ci?.unlimited_km     ?? false },
                              { label: t({ it: 'Pacchetti KM', en: 'KM packages' }),         on: ci?.km_packages      ?? false },
                              { label: t({ it: 'Servizi Experience', en: 'Experience services' }),   on: ci?.experience       ?? false },
                              { label: t({ it: 'Consegna a domicilio', en: 'Home delivery' }), on: ci?.delivery         ?? false },
                              { label: t({ it: 'Ritiro a domicilio', en: 'Home collection' }),   on: ci?.pickup           ?? false },
                            ]
                            const inList = items.filter(i => i.on).map(i => i.label)
                            const outList = items.filter(i => !i.on).map(i => i.label)
                            return (
                              <div className="pt-2 mt-1 border-t border-gray-700/50 space-y-0.5">
                                <div className="text-[11px] text-gray-400">
                                  <span className="text-emerald-400">{t({ it: "Incluse nel coefficiente:", en: "Included in the coefficient:" })}</span> {t({ it: "Noleggio", en: "Rental" })}{inList.length > 0 ? `, ${inList.join(', ')}` : ''}
                                </div>
                                <div className="text-[11px] text-gray-400">
                                  <span className="text-rose-400">{t({ it: "Escluse (a listino):", en: "Excluded (list price):" })}</span> {outList.length > 0 ? outList.join(', ') : '—'}
                                </div>
                              </div>
                            )
                          })()}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Min/Max clamp indicator (Prezzi Base in Centralina Pro).
                      Shown only when the uncapped price was clipped. Experience
                      services are excluded from the clamp — they're added on
                      top of the "Nuovo totale". */}
                  {clampHit && (
                    <>
                      <div className="flex justify-between text-yellow-400 text-sm">
                        <span className="flex items-center gap-1">
                          {t({ it: "⚠️ Limite", en: "⚠️ Limit" })} {clampHit === 'max' ? 'Max' : 'Min'} {t({ it: "Raggiunto", en: "Reached" })}
                          {clampLimitDaily != null && (
                            <span className="text-gray-400 text-xs">({formatPrice(clampLimitDaily)}/g × {Math.max(1, duration.days)}{t({ it: "gg, escl. experience", en: "d, excl. experience" })})</span>
                          )}
                        </span>
                      </div>
                      <div className="flex justify-between text-white font-semibold">
                        <span>{t({ it: "Nuovo totale", en: "New total" })}</span>
                        <span>{formatPrice(subtotal)}</span>
                      </div>
                    </>
                  )}

                  {membershipDiscount > 0 && (
                    <div className="flex justify-between text-green-400 text-sm">
                      <span>{t({ it: "Sconto", en: "Discount" })} {membershipTier} ({(membershipDiscount / originalTotal * 100).toFixed(0)}%)</span>
                      <span>-{formatPrice(membershipDiscount)}</span>
                    </div>
                  )}
                  {onlineDiscountAmount > 0 && (
                    <div className="flex justify-between text-green-400 text-sm">
                      <span>{t({ it: "Sconto Online -5%", en: "Online discount -5%" })}</span>
                      <span>-{formatPrice(onlineDiscountAmount)}</span>
                    </div>
                  )}
                  {discountAmount > 0 && (
                    <div className="flex justify-between text-white text-sm">
                      <span>{t({ it: "Codice Sconto (", en: "Discount Code (" })}{appliedDiscount?.code})</span>
                      <span>-{formatPrice(discountAmount)}</span>
                    </div>
                  )}
                  {selectedUpsellWash && (
                    <div className="flex justify-between text-blue-400 text-sm">
                      <span>{t({ it: "Lavaggio", en: "Car wash" })} {selectedUpsellWash.name} (-10%)</span>
                      <span>+{formatPrice(washUpsellCost)}</span>
                    </div>
                  )}

                  <RigaPrevendita />
                  <hr className="border-gray-500 my-2" />
                  <div className="flex justify-between font-bold text-lg text-white"><span>{t({ it: "TOTALE", en: "TOTAL" })}</span> <span>{formatPrice(grandTotal)}</span></div>

                  {/* DR7 Club reward preview */}
                  {grandTotal > 0 && (
                    <div className="flex justify-between text-green-400 text-sm mt-1">
                      <span>{t({ it: "Guadagna fino al 4% in credito wallet con DR7 Club", en: "Earn up to 4% in wallet credit with DR7 Club" })}</span>
                      <span>{t({ it: "fino a", en: "up to" })} +€{(Math.floor(grandTotal * 4) / 100).toFixed(2)}</span>
                    </div>
                  )}

                  {/* Cauzione info */}
                  {(() => {
                    if (formData.depositOption === 'no_deposit') {
                      return (
                        <div className="mt-3 p-3 bg-green-900/30 border border-green-500/30 rounded-lg">
                          <p className="text-sm font-semibold text-green-400">{t({ it: "NESSUNA CAUZIONE", en: "NO DEPOSIT" })}</p>
                          <p className="text-sm text-white mt-1">{t({ it: "Supplemento:", en: "Surcharge:" })} €{ACTIVE_NO_DEPOSIT_SURCHARGE}{t({ it: '/giorno', en: '/day' })} ({Math.max(1, duration.days)} {t({ it: "gg", en: "days" })} = {formatPrice(noDepositSurcharge)})</p>
                          <p className="text-xs text-gray-500 mt-1">{t({ it: "Richiede approvazione DR7", en: "Requires DR7 approval" })}</p>
                        </div>
                      );
                    }
                    // Read the amount + label DIRECTLY from the chosen option in
                    // configOverlay, not via getDeposit(). getDeposit returns €0
                    // for Gold/Platinum members and Loyal customers, which used
                    // to hide the amount line entirely from the recap. The
                    // customer still picked an explicit option (€1000 / €2000 /
                    // €4999) and expects to see what they chose.
                    // 21/09/2026: la riga compariva SOLO con un'opzione scelta.
                    // Su una categoria con cauzione unica (o quando l'elenco si
                    // ricarica e la scelta non si ritrova) il riepilogo non
                    // diceva piu' quanto si lascia al ritiro. Ora basta che una
                    // cauzione ci sia.
                    const cauzioneEffettiva = Number(getDeposit() || 0);
                    if (formData.depositOption || cauzioneEffettiva > 0) {
                      const depKey = `${(driverTier === 'TIER_1' || driverTier === 'TIER_2') ? driverTier : 'TIER_2'}_${residencySuffix}` as 'TIER_1_RESIDENT' | 'TIER_2_RESIDENT' | 'TIER_1_NON_RESIDENT' | 'TIER_2_NON_RESIDENT';
                      const opts = pickDepositOptions(configOverlay, vehicleType, depKey, (item as any).category);
                      const opt = opts.find((d: { id: string }) => d.id === formData.depositOption);
                      // 21/09/2026: se l'opzione non si ritrova nell'elenco
                      // corrente (id di una categoria diversa, elenco
                      // ricaricato) l'importo restava 0 e la riga spariva: nel
                      // riepilogo non c'era piu' scritto quanto si lascia al
                      // ritiro. Si ripiega sulla cauzione effettiva, la stessa
                      // che usava la colonna tolta il 20/09.
                      const optAmount = Number(opt?.amount || 0) || cauzioneEffettiva;
                      const optLabel = opt?.label || formData.depositOption;
                      return (
                        <div className="mt-3 p-3 bg-gray-700/50 rounded-lg">
                          <p className="text-sm font-semibold text-white">{t({ it: "CAUZIONE AL RITIRO", en: "DEPOSIT AT PICK-UP" })}</p>
                          {optAmount > 0 ? (
                            <>
                              <p className="text-sm text-gray-300 mt-1">{t({ it: "Importo:", en: "Amount:" })} €{optAmount.toLocaleString('it-IT')}</p>
                              <p className="text-xs text-gray-500 mt-1">{t({ it: "Restituita dopo la riconsegna", en: "Refunded after drop-off" })}</p>
                            </>
                          ) : (
                            <p className="text-sm text-gray-400 mt-1">{t({ it: "Importo da confermare", en: "Amount to be confirmed" })}</p>
                          )}
                          {!isUrbanOrCorporate && optLabel && (
                            <p className="text-sm text-gray-400 mt-1">{t({ it: "Tipo:", en: "Type:" })} {optLabel}</p>
                          )}
                        </div>
                      );
                    }
                    return null;
                  })()}
                </div>

                {/* Codice Sconto - Available for ALL customers */}
                <div className="border-t border-gray-600 pt-4">
                  <p className="font-bold text-base text-white mb-3">{t({ it: "CODICE SCONTO", en: "DISCOUNT CODE" })}</p>
                  {promoScelta ? (
                    <p className="text-sm text-gray-400">
                      {t({ it: 'Stai prenotando una promozione: il prezzo e gia scontato e non si somma ad altri codici.', en: 'You are booking a promotion: the price is already discounted and cannot be combined with other codes.' })}
                    </p>
                  ) : appliedDiscount ? (
                    <div className="flex items-center justify-between p-3 bg-green-900/30 border border-green-500/50 rounded-lg">
                      <div>
                        <p className="text-green-400 font-bold">{appliedDiscount.code}</p>
                        <p className="text-green-300 text-sm">
                          {appliedDiscount.type === 'percentage'
                            ? `${t({ it: 'Sconto del', en: 'Discount of' })} ${Math.round(Number(appliedDiscount.amount))}% ${t({ it: 'applicato', en: 'applied' })} (-€${discountAmount.toFixed(2)})`
                            : `${t({ it: 'Sconto di', en: 'Discount of' })} €${Number(appliedDiscount.amount).toFixed(2)} ${t({ it: 'applicato', en: 'applied' })}`}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={removeDiscount}
                        className="text-red-400 hover:text-red-300 text-sm underline"
                      >
                        {t({ it: "Rimuovi", en: "Remove" })}
                      </button>
                    </div>
                  ) : (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={discountCode}
                        onChange={(e) => setDiscountCode(e.target.value.toUpperCase())}
                        placeholder={t({ it: "Inserisci codice (es. 12345678)", en: "Enter code (e.g. 12345678)" })}
                        className="flex-1 px-3 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white placeholder-gray-400 text-sm uppercase"
                      />
                      <button
                        type="button"
                        onClick={validateDiscountCode}
                        disabled={isValidatingCode || !discountCode.trim()}
                        className="px-4 py-2 bg-white text-black font-bold hover:bg-gray-200 disabled:opacity-50 disabled:cursor-not-allowed text-sm"
                      >
                        {isValidatingCode ? t({ it: 'Verifica...', en: 'Checking...' }) : t({ it: 'Applica', en: 'Apply' })}
                      </button>
                    </div>
                  )}
                  {discountCodeError && (
                    <p className="text-red-400 text-sm mt-2">{discountCodeError}</p>
                  )}
                </div>

                {/* Maggiori informazioni */}
                <div className="border-t border-gray-600 pt-3">
                  <details className="group">
                    <summary className="cursor-pointer text-sm text-gray-300 hover:text-white flex items-center gap-2 font-semibold">
                      <span className="group-open:rotate-90 transition-transform inline-block">▶</span>
                      {t({ it: "Maggiori informazioni", en: "More information" })}
                    </summary>
                    <div className="mt-3 pl-4 space-y-3 border-l-2 border-gray-600">
                      {/* 21/09/2026 (direzione): leggeva driverTierInfo, cioe' la
                          fascia ricavata dai DOCUMENTI. Senza documenti letti era
                          nulla e il ternario cadeva su "Tier 2": chi dichiarava
                          "meno di 26 anni" si vedeva scritto Tier 2 mentre il
                          prezzo — giustamente — usava la fascia dichiarata. Ora
                          si legge driverTier, la stessa che fa kasko, km,
                          secondo guidatore e cauzione. */}
                      <p className="text-sm text-gray-300">
                        {t({ it: "Profilo conducente:", en: "Driver profile:" })} {driverTier === 'TIER_1'
                          ? t({ it: 'Tier 1 (21-25 anni o patente 3-4 anni)', en: 'Tier 1 (21-25 years old or licence held 3-4 years)' })
                          : driverTier === 'TIER_2'
                            ? t({ it: 'Tier 2 (26-69 anni, patente 5+ anni)', en: 'Tier 2 (26-69 years old, licence held 5+ years)' })
                            : t({ it: 'da confermare dai documenti', en: 'to be confirmed by the documents' })}
                        {driverTier && !driverTierInfo?.tier && t({ it: ' — dichiarato, in attesa dei documenti', en: ' — declared, awaiting documents' })}
                      </p>
                      <p className="text-sm text-gray-300">
                        {t({ it: "Prenotazione soggetta a verifica documenti. Se i documenti non sono validi, la prenotazione potrà essere annullata.", en: "Booking subject to document verification. If the documents are not valid, the booking may be cancelled." })}
                      </p>
                    </div>
                  </details>
                </div>
                </div>
                <div className="px-4 sm:px-5 py-4 border-t border-gray-800 flex items-start gap-2">
                  <svg className="w-4 h-4 mt-0.5 text-dr7-gold shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" /></svg>
                  <div>
                    <p className="text-xs font-semibold text-white">{t({ it: "Cancellazione gratuita", en: "Free cancellation" })}</p>
                    <p className="text-[11px] text-gray-500">{t({ it: "secondo i termini e le condizioni", en: "according to the terms and conditions" })}</p>
                  </div>
                </div>
              </div>
            </aside>
          </div>
        );
      default:
        return null;
    }
  };

  if (authLoading) {
    return (
      <div className="bg-gray-900/50 p-8 rounded-lg border border-gray-800 relative text-center">
        <h2 className="text-2xl font-bold text-white mb-4">{t('Loading')}</h2>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="bg-gray-900/50 p-8 rounded-lg border border-gray-800 relative text-center">
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 text-gray-400 hover:text-white transition-colors z-10"
          aria-label={t({ it: "Chiudi", en: "Close" })}
        >
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
        <h2 className="text-2xl font-bold text-white mb-4">{t({ it: "Accesso Richiesto", en: "Sign-in required" })}</h2>
        <p className="text-gray-300 mb-6">{t({ it: "Devi effettuare l'accesso o registrarti per poter completare una prenotazione.", en: "You must sign in or create an account to complete a booking." })}</p>
        <div className="flex justify-center space-x-4">
          <Link to="/signin" onClick={onClose} className="px-8 py-3 bg-white text-black font-bold hover:bg-gray-200 transition-colors">{t({ it: "Accedi", en: "Sign in" })}</Link>
          <Link to="/signup" onClick={onClose} className="px-8 py-3 bg-gray-700 text-white font-bold hover:bg-gray-600 transition-colors">{t({ it: "Registrati", en: "Create account" })}</Link>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Full-screen modal overlay */}
      <div ref={contenitoreWizardRef} className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-black/95">
        <div className="min-h-dvh px-2 sm:px-4 py-4 sm:py-8">
          <div className="max-w-6xl mx-auto">
            {!statoServizi.prenotazioni.attiva && (
              <AvvisoServizioSospeso messaggio={statoServizi.prenotazioni.messaggio || 'Le prenotazioni online sono momentaneamente sospese.'} />
            )}

            <AnimatePresence>
              {isCameraOpen && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm flex flex-col items-center justify-center p-4"
                >
                  <video ref={videoRef} autoPlay playsInline className="max-w-full max-h-[70vh] rounded-lg mb-4" style={{ transform: 'scaleX(-1)' }}></video>
                  <div className="flex space-x-4">
                    <button type="button" onClick={handleTakePhoto} className="px-6 py-2 bg-white text-black font-bold hover:bg-gray-200 transition-colors">
                      {t('Take_Photo')}
                    </button>
                    <button type="button" onClick={handleCloseCamera} className="px-6 py-2 bg-gray-700 text-white font-bold hover:bg-gray-600 transition-colors">
                      {t('Close')}
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <AnimatePresence>
              {/* Wash Upsell Modal */}
              {showWashUpsell && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
                  onClick={handleWashUpsellDecline}
                >
                  <motion.div
                    initial={{ scale: 0.9, opacity: 0, y: 20 }}
                    animate={{ scale: 1, opacity: 1, y: 0 }}
                    exit={{ scale: 0.9, opacity: 0, y: 20 }}
                    className="bg-gray-900 border border-gray-700 rounded-t-2xl sm:rounded-2xl p-5 sm:p-8 max-w-2xl w-full max-h-[90dvh] overflow-y-auto overscroll-contain"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* Header image */}
                    <img
                      src={aspetto.img_lavaggio_testata}
                      alt={t({ it: "Lavaggio & Meccanica", en: "Car Wash & Mechanics" })}
                      className="w-full h-48 sm:h-56 object-cover rounded-xl mb-5"
                    />

                    {/* Header */}
                    <div className="text-center mb-5 sm:mb-6">
                      <h3 className="text-xl sm:text-2xl font-bold text-white tracking-wide mb-1">
                        {t({ it: "APPROFITTA SUBITO", en: "TAKE ADVANTAGE NOW" })}
                      </h3>
                      <div className="w-12 h-0.5 bg-white/30 mx-auto mb-4"></div>
                      <p className="text-gray-300 text-sm sm:text-base leading-relaxed max-w-md mx-auto">
                        {t({ it: "Grazie per aver prenotato il tuo noleggio.", en: "Thank you for booking your rental." })}
                      </p>
                      <p className="text-gray-300 text-sm sm:text-base leading-relaxed max-w-md mx-auto mt-1">
                        {t({ it: "Mentre ti godi la tua", en: "While you enjoy your" })} {categoryContext === 'urban-cars' || categoryContext === 'corporate-fleet' ? t({ it: 'utilitaria', en: 'city car' }) : t({ it: 'supercar', en: 'supercar' })}{t({ it: ", lascia a noi la cura della", en: ", let us take care of" })} <strong className="text-white">{t({ it: "tua auto", en: "your car" })}</strong>.
                      </p>
                      <p className="text-white font-semibold text-base sm:text-lg mt-3">
                        {t({ it: "Solo per i clienti noleggio:", en: "Rental customers only:" })} <span className="text-green-400">–10%</span> {t({ it: "su qualsiasi servizio lavaggio.", en: "on any car wash service." })}
                      </p>
                    </div>

                    {/* Targa Search */}
                    <div className="mb-5">
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={upsellTargaInput}
                          onChange={(e) => setUpsellTargaInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8))}
                          onKeyDown={(e) => { if (e.key === 'Enter' && isValidItalianPlate(upsellTargaInput)) handleUpsellTargaSearch(); }}
                          placeholder={t({ it: "es. EX117YA", en: "e.g. EX117YA" })}
                          className="flex-1 bg-gray-800/80 border border-gray-600 rounded-xl px-4 py-3 text-white placeholder-gray-500 focus:outline-none focus:border-white/50 transition-colors font-mono tracking-widest uppercase text-center"
                          maxLength={8}
                        />
                        <button
                          type="button"
                          onClick={handleUpsellTargaSearch}
                          disabled={!isValidItalianPlate(upsellTargaInput) || upsellTargaLoading}
                          className={`px-5 py-3 font-bold text-sm transition-all duration-200 ${
                            isValidItalianPlate(upsellTargaInput) && !upsellTargaLoading
                              ? 'bg-white text-black hover:bg-gray-200'
                              : 'bg-gray-700 text-gray-500 cursor-not-allowed'
                          }`}
                        >
                          {upsellTargaLoading ? '...' : t({ it: 'Cerca', en: 'Search' })}
                        </button>
                      </div>
                      {upsellTargaError && (
                        <div className="mt-3 text-center">
                          <p className="text-red-400 text-sm mb-2">{upsellTargaError}</p>
                          <p className="text-gray-400 text-xs mb-2">{t({ it: "Seleziona manualmente la categoria del tuo veicolo:", en: "Select your vehicle category manually:" })}</p>
                          <div className="flex justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => { setUpsellTargaManualCategory('urban'); setUpsellCarCategory('urban'); setUpsellCarInput('Veicolo cliente'); }}
                              className={`px-4 py-1.5 text-xs font-bold transition-all ${
                                upsellTargaManualCategory === 'urban'
                                  ? 'bg-emerald-600/20 text-emerald-400 border-2 border-emerald-500'
                                  : 'bg-gray-800 text-gray-300 border border-gray-600 hover:border-emerald-500'
                              }`}
                            >
                              URBAN
                            </button>
                            <button
                              type="button"
                              onClick={() => { setUpsellTargaManualCategory('maxi'); setUpsellCarCategory('maxi'); setUpsellCarInput('Veicolo cliente'); }}
                              className={`px-4 py-1.5 text-xs font-bold transition-all ${
                                upsellTargaManualCategory === 'maxi'
                                  ? 'bg-amber-600/20 text-amber-400 border-2 border-amber-500'
                                  : 'bg-gray-800 text-gray-300 border border-gray-600 hover:border-amber-500'
                              }`}
                            >
                              MAXI
                            </button>
                          </div>
                        </div>
                      )}
                      {/* Always-available manual category override. The auto-
                          detected tier is preselected, but the customer can
                          retap Urban/Maxi to override what drives the wash
                          price grid and what is saved (carCategory). */}
                      {upsellTargaResult && (
                        <div className="mt-3 text-center">
                          <div className="flex flex-wrap items-center justify-center gap-2 mb-2">
                            <span className="inline-block px-2.5 py-1 text-xs font-bold bg-gray-700/60 text-white border border-gray-600">
                              {upsellTargaResult.plate}
                            </span>
                            {upsellCarModel && (
                              <span className="text-gray-400 text-xs">{upsellCarModel}</span>
                            )}
                          </div>
                          <p className="text-gray-400 text-xs mb-2">{t({ it: "Seleziona manualmente la categoria:", en: "Select the category manually:" })}</p>
                          <div className="flex justify-center gap-2">
                            <button
                              type="button"
                              onClick={() => { setUpsellTargaManualCategory('urban'); setUpsellCarCategory('urban'); setSelectedUpsellWash(null); }}
                              className={`px-4 py-1.5 text-xs font-bold transition-all ${
                                upsellCarCategory === 'urban'
                                  ? 'bg-emerald-600/20 text-emerald-400 border-2 border-emerald-500'
                                  : 'bg-gray-800 text-gray-300 border border-gray-600 hover:border-emerald-500'
                              }`}
                            >
                              URBAN
                            </button>
                            <button
                              type="button"
                              onClick={() => { setUpsellTargaManualCategory('maxi'); setUpsellCarCategory('maxi'); setSelectedUpsellWash(null); }}
                              className={`px-4 py-1.5 text-xs font-bold transition-all ${
                                upsellCarCategory === 'maxi'
                                  ? 'bg-amber-600/20 text-amber-400 border-2 border-amber-500'
                                  : 'bg-gray-800 text-gray-300 border border-gray-600 hover:border-amber-500'
                              }`}
                            >
                              MAXI
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Service grid — card design with images */}
                    {upsellCarCategory && (
                      <div className="grid grid-cols-2 gap-3 mb-5">
                        {(upsellCarCategory === 'urban' ? upsellUrbanServices : upsellMaxiServices).map((svc) => {
                          const discountedPrice = roundToTwoDecimals(svc.price * 0.90);
                          const isSelected = selectedUpsellWash?.id === svc.id;
                          return (
                            <button
                              key={svc.id}
                              type="button"
                              onClick={() => setSelectedUpsellWash(isSelected ? null : svc)}
                              className={`text-left border overflow-hidden transition-all ${
                                isSelected
                                  ? 'border-white ring-2 ring-white/50'
                                  : 'border-gray-700 hover:border-gray-500'
                              }`}
                            >
                              <RiquadroCatalogo
                                src={svc.image}
                                fallback={aspetto.img_lavaggio_ripiego}
                                larghezza={400}
                                alt={svc.name}
                              />
                              <div className="p-2.5">
                                <div className="flex items-baseline gap-1.5">
                                  <span className="text-gray-500 line-through text-xs">€{svc.price % 1 === 0 ? svc.price : svc.price.toFixed(2)}</span>
                                  <span className="text-white font-bold text-sm">€{discountedPrice % 1 === 0 ? discountedPrice : discountedPrice.toFixed(2)}</span>
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* Servizi Aggiuntivi — multi-select extras */}
                    {upsellCarCategory && (
                      <div className="mb-5">
                        <h4 className="text-white font-bold text-sm tracking-widest mb-3">{t({ it: "SERVIZI AGGIUNTIVI", en: "ADDITIONAL SERVICES" })}</h4>
                        <div className="grid grid-cols-2 gap-3">
                          {upsellExtras.map((svc) => {
                            const discountedPrice = roundToTwoDecimals(svc.price * 0.90);
                            const isSelected = selectedUpsellExtras.some(s => s.id === svc.id);
                            return (
                              <button
                                key={svc.id}
                                type="button"
                                onClick={() => setSelectedUpsellExtras(prev =>
                                  isSelected ? prev.filter(s => s.id !== svc.id) : [...prev, svc]
                                )}
                                className={`text-left border overflow-hidden transition-all ${
                                  isSelected
                                    ? 'border-blue-400 ring-2 ring-blue-400/50'
                                    : 'border-gray-700 hover:border-gray-500'
                                }`}
                              >
                                <RiquadroCatalogo
                                  src={svc.image}
                                  fallback={aspetto.img_lavaggio_ripiego}
                                  larghezza={400}
                                  alt={svc.name}
                                />
                                <div className="p-2.5">
                                  <p className="text-white text-[11px] font-semibold leading-tight mb-1">{svc.name}</p>
                                  <div className="flex items-baseline gap-1.5">
                                    <span className="text-gray-500 line-through text-xs">€{svc.price % 1 === 0 ? svc.price : svc.price.toFixed(2)}</span>
                                    <span className="text-white font-bold text-sm">€{discountedPrice % 1 === 0 ? discountedPrice : discountedPrice.toFixed(2)}</span>
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Action buttons */}
                    <div className="flex flex-col gap-3">
                      <button
                        type="button"
                        onClick={handleWashUpsellAccept}
                        disabled={!selectedUpsellWash && selectedUpsellExtras.length === 0}
                        className={`w-full py-3.5 font-bold text-sm sm:text-base transition-all ${
                          selectedUpsellWash || selectedUpsellExtras.length > 0
                            ? 'bg-white text-black hover:bg-gray-100'
                            : 'bg-gray-700 text-gray-500 cursor-not-allowed'
                        }`}
                      >
                        {selectedUpsellWash || selectedUpsellExtras.length > 0
                          ? `${t({ it: 'Aggiungi servizi', en: 'Add services' })} – €${totalWashUpsellCost % 1 === 0 ? totalWashUpsellCost : totalWashUpsellCost.toFixed(2)}`
                          : t({ it: 'Seleziona un servizio', en: 'Select a service' })}
                      </button>
                      <button
                        type="button"
                        onClick={handleWashUpsellDecline}
                        className="w-full py-3 text-gray-400 hover:text-white text-sm transition-colors"
                      >
                        {t({ it: "No, grazie", en: "No, thanks" })}
                      </button>
                    </div>
                  </motion.div>
                </motion.div>
              )}
              {/* Subscription Upsell Popup */}
              {showSubscriptionUpsell && (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
                  onClick={handleSubscriptionDecline}
                >
                  <motion.div
                    initial={{ scale: 0.9, opacity: 0, y: 20 }}
                    animate={{ scale: 1, opacity: 1, y: 0 }}
                    exit={{ scale: 0.9, opacity: 0, y: 20 }}
                    className="bg-gray-900 border border-gray-700 rounded-t-2xl sm:rounded-2xl p-5 sm:p-8 max-w-lg w-full max-h-[90dvh] overflow-y-auto overscroll-contain"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* Animated gift icon */}
                    <div className="text-center mb-4">
                      <motion.div
                        initial={{ scale: 0 }}
                        animate={{ scale: 1 }}
                        transition={{ type: 'spring', stiffness: 200, delay: 0.2 }}
                        className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-gradient-to-br from-white/10 to-white/20 border border-white/20 mb-3"
                      >
                        <span className="text-3xl">🎁</span>
                      </motion.div>
                      <motion.h3
                        initial={{ opacity: 0, y: 10 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.3 }}
                        className="text-xl sm:text-2xl font-bold text-white"
                      >
                        {t({ it: 'Ricevi', en: 'Get' })} <span className="text-green-400">+€{subscriptionWalletCredit.toFixed(2)}</span> {t({ it: 'di credito wallet', en: 'of wallet credit' })}
                      </motion.h3>
                      <div className="w-12 h-0.5 bg-white/30 mx-auto my-3"></div>
                      <p className="text-gray-400 text-sm">
                        {/* Il cashback di un nuovo iscritto e' quello del primo
                            livello: si dice quello, e si dice fin dove sale.
                            "Fino al 31%" da solo prometteva la cifra piu' alta
                            a chi incassa la piu' bassa. */}
                        <>
                          {t({ it: "Attiva DR7 Club e ricevi", en: "Activate DR7 Club and get" })} <strong className="text-white">€{subscriptionWalletCredit.toFixed(2)}</strong> {t({ it: "di credito wallet", en: "of wallet credit" })}
                          {' '}({clubBaseRate}% {t({ it: "del totale", en: "of the total" })}{clubMaxRate > clubBaseRate ? `, ${t({ it: 'fino al', en: 'up to' })} ${clubMaxRate}% ${t({ it: 'con la spesa annua', en: 'as your yearly spend grows' })}` : ''}),
                          {' '}{t({ it: "utilizzabile per il prossimo noleggio o servizio lavaggio.", en: "to use on your next rental or wash service." })}
                        </>
                      </p>
                    </div>

                    {/* Subscription options */}
                    <div className="space-y-3 mb-5">
                      {/* Monthly */}
                      <button
                        type="button"
                        onClick={() => setSelectedSubscription('monthly')}
                        className={`w-full text-left p-4 border-2 transition-all ${
                          selectedSubscription === 'monthly'
                            ? 'border-white bg-white/5'
                            : 'border-gray-700 hover:border-gray-500'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="text-white font-bold text-base">{t({ it: "Mensile", en: "Monthly" })}</p>
                            <p className="text-gray-400 text-xs mt-0.5">{t({ it: "Cancella quando vuoi, senza vincoli", en: "Cancel whenever you like, no commitment" })}</p>
                          </div>
                          <div className="text-right">
                            <p className="text-white font-bold text-lg">{clubMonthlyLabel}<span className="text-gray-400 text-xs font-normal">{t({ it: "/mese", en: "/month" })}</span></p>
                          </div>
                        </div>
                      </button>

                      {/* Annual */}
                      <button
                        type="button"
                        onClick={() => setSelectedSubscription('annual')}
                        className={`w-full text-left p-4 border-2 transition-all relative overflow-hidden ${
                          selectedSubscription === 'annual'
                            ? 'border-green-400 bg-green-400/5'
                            : 'border-gray-700 hover:border-gray-500'
                        }`}
                      >
                        {clubMesiGratis > 0 && (
                          <div className="absolute top-0 right-0 bg-green-500 text-black text-[10px] font-bold px-2 py-0.5">
                            {clubMesiGratis} {t({ it: 'MESI GRATIS', en: 'MONTHS FREE' })}
                          </div>
                        )}
                        <div className="flex items-center justify-between">
                          <div>
                            <p className="text-white font-bold text-base">{t({ it: "Annuale", en: "Annual" })}</p>
                            <p className="text-gray-400 text-xs mt-0.5">{clubMesiGratis > 0
                              ? `${t({ it: 'Paga', en: 'Pay' })} ${12 - clubMesiGratis} ${t({ it: 'mesi, ricevi 12 — il piano migliore', en: 'months, get 12 — the best plan' })}`
                              : t({ it: "Il piano migliore", en: "The best plan" })}</p>
                          </div>
                          <div className="text-right">
                            <p className="text-white font-bold text-lg">{clubAnnualLabel}<span className="text-gray-400 text-xs font-normal">{t({ it: "/anno", en: "/year" })}</span></p>
                            {clubMesiGratis > 0 && (
                              <p className="text-gray-500 line-through text-xs">{clubAnnualFullLabel}{t({ it: "/anno", en: "/year" })}</p>
                            )}
                          </div>
                        </div>
                      </button>
                    </div>

                    {/* What you get */}
                    <div className="bg-gray-800/50 rounded-xl p-4 mb-5 text-sm">
                      <p className="text-white font-semibold mb-2">{t({ it: "Con DR7 Club ottieni:", en: "With DR7 Club you get:" })}</p>
                      {/* I vantaggi sono quelli di Centralina Pro, gli stessi
                          della pagina /membership: qui non si riscrivono. */}
                      <ul className="space-y-1.5 text-gray-300">
                        {clubFeatures[lang].map((vantaggio, i) => (
                          <li key={i} className="flex items-start gap-2"><span className="text-green-400 mt-0.5">✓</span> {vantaggio}</li>
                        ))}
                      </ul>
                    </div>

                    {/* Actions */}
                    <div className="flex flex-col gap-3">
                      <button
                        type="button"
                        onClick={handleSubscriptionAccept}
                        disabled={!selectedSubscription}
                        className={`w-full py-3.5 font-bold text-sm sm:text-base transition-all ${
                          selectedSubscription
                            ? 'bg-white text-black hover:bg-gray-100'
                            : 'bg-gray-700 text-gray-500 cursor-not-allowed'
                        }`}
                      >
                        {selectedSubscription
                          ? `${t({ it: 'Attiva DR7 Club', en: 'Activate DR7 Club' })} — ${selectedSubscription === 'monthly' ? `${clubMonthlyLabel}${t({ it: '/mese', en: '/month' })}` : `${clubAnnualLabel}${t({ it: '/anno', en: '/year' })}`}`
                          : t({ it: 'Seleziona un piano', en: 'Select a plan' })}
                      </button>
                      <button
                        type="button"
                        onClick={handleSubscriptionDecline}
                        className="w-full py-3 text-gray-400 hover:text-white text-sm transition-colors"
                      >
                        {t({ it: 'No, grazie', en: 'No, thanks' })}
                      </button>
                    </div>
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* ── COME VUOI PRENOTARE? (prevendite, 14/09/2026) ──────────────
                Compare solo a chi ha almeno una prevendita valida per questa
                auto. Se ne ha piu' d'una le vede tutte e sceglie quale
                spendere: utilizzi residui, km inclusi e vincoli in chiaro. */}
            {!modalitaDecisa && prevenditeDisponibili.length > 0 && (
              <div className="fixed inset-0 z-[210] bg-black/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
                <div className="bg-gray-950 border border-gray-800 w-full max-w-lg sm:rounded-2xl my-0 sm:my-8">
                  <div className="p-6 sm:p-8 space-y-6">
                    <div className="text-center">
                      <h3 className="text-xl sm:text-2xl font-bold text-white tracking-widest">
                        {t({ it: 'COME VUOI PRENOTARE?', en: 'HOW DO YOU WANT TO BOOK?' })}
                      </h3>
                      <p className="text-sm text-gray-400 mt-2">
                        {t({
                          it: 'Hai una prevendita valida per questa auto.',
                          en: 'You have a pre-sale valid for this car.',
                        })}
                      </p>
                    </div>

                    <div className="space-y-3">
                      {prevenditeDisponibili.map(pc => (
                        <button
                          key={pc.id}
                          type="button"
                          onClick={() => { setPrevenditaScelta(pc); setModalitaDecisa(true); }}
                          className="w-full text-left border border-gray-700 hover:border-white rounded-xl p-4 transition-colors"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <span className="font-bold text-white">{pc.nome}</span>
                            <span className="text-xs font-bold text-black bg-white px-2 py-0.5 rounded-full whitespace-nowrap">
                              {utilizziResidui(pc)} {t({ it: 'disponibili', en: 'left' })}
                            </span>
                          </div>
                          <div className="text-xs text-gray-400 mt-2 space-y-0.5">
                            {pc.km_inclusi >= 9999 ? (
                              <div>{t({ it: 'Km illimitati', en: 'Unlimited km' })}</div>
                            ) : pc.km_inclusi > 0 && (
                              <div>{pc.km_inclusi} km {t({ it: 'inclusi per utilizzo', en: 'included per use' })}</div>
                            )}
                            {pc.assicurazione_inclusa && (
                              <div>{t({ it: 'Assicurazione inclusa', en: 'Insurance included' })}: {pc.assicurazione_inclusa}</div>
                            )}
                            {pc.max_giorni_consecutivi != null && (
                              <div>{t({ it: 'Massimo', en: 'Max' })} {pc.max_giorni_consecutivi} {t({ it: 'giorni consecutivi', en: 'consecutive days' })}</div>
                            )}
                            {pc.max_utilizzi_mese != null && (
                              <div>{t({ it: 'Massimo', en: 'Max' })} {pc.max_utilizzi_mese} {t({ it: 'utilizzi al mese', en: 'uses per month' })}</div>
                            )}
                            {pc.data_scadenza && (
                              <div>
                                {t({ it: 'Scade il', en: 'Expires on' })}{' '}
                                {new Date(pc.data_scadenza).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Rome' })}
                              </div>
                            )}
                          </div>
                          <div className="mt-3 text-sm font-bold text-white">
                            {t({ it: 'USA QUESTA PREVENDITA', en: 'USE THIS PRE-SALE' })}
                          </div>
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => { setPrevenditaScelta(null); setModalitaDecisa(true); }}
                      className="w-full border border-gray-700 text-gray-300 py-3 font-semibold text-sm hover:bg-gray-900 transition-colors"
                    >
                      {t({ it: 'PAGA NORMALMENTE', en: 'PAY AS USUAL' })}
                    </button>

                    <p className="text-xs text-gray-600 text-center">
                      {t({
                        it: 'Anche con la prevendita puoi aggiungere qualsiasi extra: paghi solo quelli.',
                        en: 'Even with a pre-sale you can add any extra: you only pay for those.',
                      })}
                    </p>
                  </div>
                </div>
              </div>
            )}

            <canvas ref={canvasRef} className="hidden"></canvas>

            <div className="w-full max-w-4xl mx-auto mb-6 sm:mb-12 px-2 sm:px-4">
              <div className="flex items-center justify-between">
                {steps.map((s, index) => (
                  <React.Fragment key={s.id}>
                    <div className="flex flex-col items-center text-center flex-shrink-0">
                      <div className={`w-8 h-8 sm:w-10 sm:h-10 rounded-full flex items-center justify-center border-2 text-sm sm:text-base transition-all duration-300 ${step >= s.id ? 'bg-white border-white text-black' : 'border-gray-600 text-gray-400'}`}>{s.id}</div>
                      <p className={`mt-1 sm:mt-2 text-[10px] sm:text-xs font-semibold max-w-[60px] sm:max-w-none leading-tight ${step >= s.id ? 'text-white' : 'text-gray-500'}`}>{s.name}</p>
                    </div>
                    {index < steps.length - 1 && <div className={`flex-1 h-0.5 mx-1 sm:mx-4 transition-colors duration-300 ${step > s.id ? 'bg-white' : 'bg-gray-700'}`}></div>}
                  </React.Fragment>
                ))}
              </div>
            </div>

            <div className="px-2 sm:px-4">
            {/* 20/09/2026 (direzione): la colonna "RIEPILOGO COSTI" a sinistra
                e' stata tolta. Dal 19/09 l'ultimo passo ha gia' la sua scheda
                di riepilogo a destra, con le stesse voci: erano due riepiloghi
                affiancati sulla stessa schermata. */}
              <main>
                <form onSubmit={handleSubmit}>
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={step}
                      initial={{ opacity: 0, x: 50 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -50 }}
                      transition={{ duration: 0.3 }}
                      className="bg-gray-900/50 p-3 sm:p-6 md:p-8 rounded-lg border border-gray-800 relative"
                    >
                      {/* 2026-05-17: X chiudi SEMPRE visibile in top-right.
                          Prima a Step 2+ il pulsante mostrava la freccia
                          back (←) e cliente non aveva modo di chiudere il
                          wizard senza terminare il flusso. Ora due bottoni:
                          freccia back (solo se step > 1) + X chiudi. */}
                      {step > 1 && (
                        <button
                          type="button"
                          onClick={handleBack}
                          className="absolute top-2 right-12 sm:top-4 sm:right-14 text-gray-400 hover:text-white transition-colors z-10 p-2"
                          aria-label={t({ it: "Indietro", en: "Back" })}
                        >
                          <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                          </svg>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={onClose}
                        className="absolute top-2 right-2 sm:top-4 sm:right-4 text-gray-400 hover:text-white transition-colors z-10 p-2"
                        aria-label={t({ it: "Chiudi", en: "Close" })}
                      >
                        <svg className="w-5 h-5 sm:w-6 sm:h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                      {renderStepContent()}
                    </motion.div>
                  </AnimatePresence>

                  {errors.form && (
                    <div className="mt-4 text-center p-3 rounded-md border border-red-500 bg-red-500/10 text-red-400">
                      <p>{errors.form}</p>
                    </div>
                  )}

                  {/* Show payment error near the button so it's visible on all devices */}
                  {paymentError && step === steps.length && (
                    <div className="mt-4 p-3 bg-red-500/10 border border-red-500/50 rounded-lg">
                      <p className="text-sm text-red-400 text-center">{paymentError}</p>
                    </div>
                  )}
                  {/* FIX 5: WhatsApp fallback button if popup was blocked after successful booking */}
                  {whatsAppFallbackUrl && (
                    <div className="mt-4 p-4 bg-green-900/20 border border-green-500/50 rounded-lg text-center">
                      <p className="text-green-300 text-sm font-semibold mb-2">{t({ it: "Prenotazione completata ✓", en: "Booking completed ✓" })}</p>
                      <p className="text-gray-400 text-xs mb-3">{t({ it: "Il popup WhatsApp è stato bloccato dal browser.", en: "The WhatsApp pop-up was blocked by your browser." })}</p>
                      <a
                        href={whatsAppFallbackUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-block px-6 py-2 bg-green-600 text-white font-bold hover:bg-green-500 transition-colors text-sm"
                      >
                        {t({ it: "Apri WhatsApp", en: "Open WhatsApp" })}
                      </a>
                    </div>
                  )}

                  {/* Show validation errors near the button so user always sees them */}
                  {Object.keys(errors).length > 0 && (
                    <div className="mt-4 p-3 bg-red-900/30 border border-red-500 rounded-lg">
                      {Object.values(errors).map((err, i) => (
                        <p key={i} className="text-red-300 text-sm font-medium">{err as string}</p>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row justify-between gap-3 sm:gap-4 mt-6 sm:mt-8">
                    <button type="button" onClick={handleBack} disabled={step === 1} className="w-full sm:w-auto px-6 sm:px-8 py-3 bg-gray-700 text-white text-sm sm:text-base font-bold hover:bg-gray-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed">{t('Back')}</button>
                    {step < steps.length ? (
                      <button
                        type="button"
                        onClick={handleNext}
                        className="w-full sm:w-auto px-6 sm:px-8 py-3 bg-white text-black text-sm sm:text-base font-bold hover:bg-gray-200 transition-colors disabled:bg-gray-600 disabled:text-gray-400 disabled:cursor-not-allowed disabled:opacity-50"
                        // 20/09/2026: tolti i blocchi legati al passo del
                        // conducente (anzianita' patente, conferma dati,
                        // residenza): quel passo non esiste piu'.
                        disabled={(step === 1 && !isFromSearch && isCheckingAvailability) || (step === 1 && !!availabilityError) || (!!prevenditaScelta && (!!prevenditaErrore || prevenditaInVerifica)) || (!!promoScelta && (!!promoErrore || promoInVerifica))}
                      >
                        {t({ it: "Continua", en: "Continue" })}
                      </button>
                    ) : (
                      <>
                        {extraDayApplied && (
                          <div className="w-full mb-4 p-3 bg-amber-900/30 border border-amber-500/50 rounded-lg">
                            <p className="text-amber-300 text-sm font-semibold">{t({ it: "Attenzione: l'orario di riconsegna selezionato supera il margine di 1h30 prima dell'orario di ritiro. Viene conteggiato 1 giorno aggiuntivo (", en: "Note: the selected drop-off time exceeds the 1h30 margin before the pick-up time. One extra day is charged (" })}{duration.days} {t({ it: "giorni totali invece di", en: "days in total instead of" })} {duration.days - 1}).</p>
                          </div>
                        )}
                        {/* Hide CONFERMA/RICHIEDI when No Cauzione flow (SALVA PREVENTIVO is in step 4 content) */}
                        {noCauzioneRequested && formData.depositOption === 'no_deposit' ? null : preventivoSaved ? (
                          <div className="w-full flex flex-col gap-3">
                            <div className="text-center py-4 bg-green-500/10 border border-green-500/30 rounded-2xl">
                              <p className="text-green-400 font-bold text-base">{t({ it: "Preventivo salvato!", en: "Quote saved." })}</p>
                              <p className="text-gray-400 text-sm mt-1">{t({ it: 'Puoi trovarlo nel tuo account in "I Miei Preventivi"', en: 'You can find it in your account under "My Quotes"' })}</p>
                            </div>
                            <button
                              type="button"
                              onClick={onClose}
                              className="w-full px-6 py-3 bg-white text-black text-sm sm:text-base font-bold hover:bg-gray-200 transition-colors"
                              style={{ touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent' }}
                            >
                              {t({ it: "Chiudi", en: "Close" })}
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-col sm:flex-row gap-3 w-full">
                            <button
                              type="submit"
                              // 21/09/2026: col Credit Wallet senza saldo il tasto
                              // restava attivo e l'errore arrivava solo dopo il
                              // tentativo di salvataggio.
                              disabled={isProcessing || !formData.agreesToTerms || !formData.agreesToPrivacy || !formData.confirmsDocuments || creditoNonBasta}
                              className="flex-1 px-6 sm:px-8 py-3 bg-white text-black text-sm sm:text-base font-bold hover:bg-gray-200 transition-colors flex items-center justify-center disabled:bg-gray-600 disabled:cursor-not-allowed"
                              style={{ touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent' }}
                            >
                              {isProcessing ? t({ it: 'Elaborazione in corso...', en: 'Processing...' }) : t({ it: 'CONFERMA PRENOTAZIONE', en: 'CONFIRM BOOKING' })}
                            </button>
                            {creditoNonBasta && (
                              <p className="w-full text-xs text-red-400 text-center sm:text-left">
                                {t({ it: 'Credito insufficiente per questa prenotazione: scegli la carta o ricarica il wallet.', en: 'Not enough credit for this booking: pay by card or top up your wallet.' })}
                              </p>
                            )}
                            {/* Stesso noleggio, pagato dopo insieme al resto
                                del carrello. Non blocca il mezzo: il mezzo si
                                blocca quando si paga. */}
                            <button
                              type="button"
                              onClick={(e) => handleSubmit(e, { alCarrello: true })}
                              disabled={isProcessing || !formData.agreesToTerms || !formData.agreesToPrivacy || !formData.confirmsDocuments}
                              className="flex-1 px-6 sm:px-8 py-3 border border-white text-white text-sm sm:text-base font-bold hover:bg-white hover:text-black transition-colors flex items-center justify-center disabled:border-gray-600 disabled:text-gray-600 disabled:cursor-not-allowed"
                              style={{ touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent' }}
                            >
                              {testiCarrello.aggiungi.toUpperCase()}
                            </button>
                            <button
                              type="button"
                              onClick={handleSavePreventivo}
                              disabled={isSavingPreventivo || !formData.agreesToTerms || !formData.agreesToPrivacy}
                              className="flex-1 px-6 sm:px-8 py-3 border border-white text-white text-sm sm:text-base font-bold hover:bg-white hover:text-black transition-colors flex items-center justify-center disabled:border-gray-600 disabled:text-gray-600 disabled:cursor-not-allowed"
                              style={{ touchAction: 'manipulation', WebkitTapHighlightColor: 'transparent' }}
                            >
                              {/* 19/09/2026 (direzione): "SALVA", non "RICHIEDI" — il
                                  preventivo lo salva il cliente, non lo chiede. */}
                              {isSavingPreventivo ? t({ it: 'Salvataggio...', en: 'Saving...' }) : t({ it: 'SALVA PREVENTIVO', en: 'SAVE QUOTE' })}
                            </button>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </form>
              </main>
            </div>
          </div>
        </div>
      </div>

      {/* Popup: Urban/Corporate vehicles blocked after March 25 — Apple style */}
      {showMaxDatePopup && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/60 backdrop-blur-md p-4"
          onClick={() => setShowMaxDatePopup(false)}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={{ type: 'spring', damping: 25, stiffness: 300 }}
            className="bg-[#1c1c1e] border border-white/10 rounded-2xl max-w-sm w-full overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 pt-8 pb-5 text-center">
              <div className="w-12 h-12 bg-orange-500/15 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg className="w-6 h-6 text-orange-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <h3 className="text-[17px] font-semibold text-white mb-2">{t({ it: "Veicolo non disponibile", en: "Vehicle not available" })}</h3>
              <p className="text-[13px] text-gray-400 leading-relaxed">
                {t({ it: "I veicoli della categoria Urban & Utilitarie non sono disponibili oltre il", en: "Urban & Utility vehicles are not available beyond" })} <span className="text-white">{t({ it: "25 marzo 2026", en: "25 March 2026" })}</span>.
              </p>
              <p className="text-[13px] text-gray-400 leading-relaxed mt-2">
                {t({ it: "L'ultimo check-out disponibile è il", en: "The last available check-out is" })} <span className="text-white font-medium">{t({ it: "25/03/2026", en: "25/03/2026" })}</span>.
              </p>
            </div>
            <div className="border-t border-white/10">
              <button
                onClick={() => setShowMaxDatePopup(false)}
                className="w-full py-3.5 text-[17px] font-medium text-blue-400 hover:bg-white/5 transition-colors"
              >
                {t({ it: "OK", en: "OK" })}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </>
  );
};

export default CarBookingWizard;

