import PhoneInput, { eventoTelefono } from '../../components/ui/PhoneInput';
import React, { useState, useEffect } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { useTranslation } from '../../hooks/useTranslation';
import { getUserCreditBalance, getCreditTransactions, getCreditiVincolati, nomeServizioWallet, type CreditoVincolato } from '../../utils/creditWallet';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../../supabaseClient';
import type { CreditTransaction } from '../../utils/creditWallet';
import { splitWalletBalance } from '../../utils/walletCredit';
import { loadCentralinaConfigOnce } from '../../utils/siteCopy';
import { fidelityLavaggioDaConfig, FIDELITY_LAVAGGIO_DEFAULT, euroFidelity, riempiFidelity, type FidelityLavaggioConfig } from '../../utils/fidelityLavaggioRules';
import CalcolaCFButton from '../../components/ui/CalcolaCFButton';
import { datiPatenteScheda, luogoNascitaScheda } from '../../utils/datiPatenteScheda';
import {
    clientStatusClasses,
    fetchClientStatusDefsFresh,
    fetchClientStatusKey,
    isDistinctClientStatus,
    loadClientStatusDefs,
    publicClientStatus,
    resolveClientStatusKey,
    type ClientStatusDef,
} from '../../utils/clientStatus';

interface CustomerExtended {
    id: string;
    user_id?: string | null;
    tipo_cliente: 'persona_fisica' | 'azienda' | 'pubblica_amministrazione';
    nome?: string;
    cognome?: string;
    denominazione?: string;
    codice_fiscale?: string;
    partita_iva?: string;
    indirizzo?: string;
    telefono?: string;
    email?: string;
    pec?: string;
    nazione?: string;
    // Persona Fisica
    sesso?: string;
    data_nascita?: string;
    citta_nascita?: string;
    provincia_nascita?: string;
    citta_residenza?: string;
    provincia_residenza?: string;
    codice_postale?: string;
    numero_civico?: string;
    // Azienda
    codice_destinatario?: string; // SDI
    rappresentante_nome?: string;
    rappresentante_cognome?: string;
    rappresentante_cf?: string;
    rappresentante_ruolo?: string;
    sede_operativa?: string;

    // Status assegnato dall'admin. Testo libero: oltre ai 4 di sistema puo'
    // essere una chiave creata in Centralina Pro > Status Clienti.
    // Due colonne parallele per ragioni storiche, vedi resolveClientStatusKey.
    status?: string | null;
    status_cliente?: string | null;
    metadata?: any;
    // Fidelity Card — accumulates points from car wash bookings.
    // Rules (EUR per point, threshold, reward, validity) come from admin >
    // Centralina Pro > Fidelity Lavaggio; the database computes the points.
    fidelity_points?: number;
    fidelity_lifetime_points?: number;
}

const sanitizeDate = (dateString: string | undefined | null): string | null => {
    if (!dateString) return null;
    const trimmed = dateString.trim();
    return trimmed === '' ? null : trimmed;
};

const ProfileSettings = () => {
    const { user, updateUser } = useAuth();
    const { t, lang } = useTranslation();
    const navigate = useNavigate();

    // 06/11/2026: regole della Fidelity Card da Centralina Pro (riga 'main',
    // lettura condivisa e in cache). Lettura fallita = regole di sempre.
    const [fidelityCfg, setFidelityCfg] = useState<FidelityLavaggioConfig>(FIDELITY_LAVAGGIO_DEFAULT);
    useEffect(() => {
        let vivo = true;
        loadCentralinaConfigOnce()
            .then(({ config, ok }) => { if (vivo && ok) setFidelityCfg(fidelityLavaggioDaConfig(config)); })
            .catch(() => { /* restano i default */ });
        return () => { vivo = false; };
    }, []);

    const [formData, setFormData] = useState({
        // Basic
        fullName: '',
        email: '',
        phone: '',
        // Persona Fisica
        firstName: '',
        lastName: '',
        sesso: '',
        dataNascita: '',
        cittaNascita: '',
        provinciaNascita: '',
        codiceFiscale: '',
        // Address
        indirizzo: '',
        numeroCivico: '',
        cittaResidenza: '',
        provinciaResidenza: '',
        codicePostale: '',
        // License
        tipoPatente: '',
        numeroPatente: '',
        patenteEmessaDa: '',
        patenteDataRilascio: '',
        patenteScadenza: ''
    });
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [successMessage, setSuccessMessage] = useState('');
    const [successError, setSuccessError] = useState(false);
    const [creditBalance, setCreditBalance] = useState<number>(0);
    const [bonusTotal, setBonusTotal] = useState<number>(0);
    const [bonusBreakdown, setBonusBreakdown] = useState<Array<{ source: string; amount: number; count: number }>>([]);
    const [showBonusBreakdown, setShowBonusBreakdown] = useState(false);
    // Credito vincolato (bonus a scadenza su certi servizi): non sta nel saldo,
    // ma e' del cliente e deve vederlo. Prima qui mancava e il gestionale
    // mostrava 50 EUR in piu' di quelli che il cliente vedeva.
    const [crediti, setCrediti] = useState<CreditoVincolato[]>([]);
    const [showVincolati, setShowVincolati] = useState(false);
    const [recentTransactions, setRecentTransactions] = useState<CreditTransaction[]>([]);
    const [allTransactions, setAllTransactions] = useState<CreditTransaction[] | null>(null);
    const [showAllTransactions, setShowAllTransactions] = useState(false);
    const [loadingAllTx, setLoadingAllTx] = useState(false);
    const [isLoadingCredits, setIsLoadingCredits] = useState(true);
    const [extendedProfile, setExtendedProfile] = useState<CustomerExtended | null>(null);
    const [isLoadingProfile, setIsLoadingProfile] = useState(true);

    // Status cliente: nome e colore arrivano da Centralina Pro, non piu' da un
    // elenco scritto qui dentro (prima si vedevano solo 'elite' e 'member').
    const [statusDef, setStatusDef] = useState<ClientStatusDef | null>(null);
    const [clubPlan, setClubPlan] = useState<string | null>(null);

    useEffect(() => {
        if (user) {
            setFormData(prev => ({
                ...prev,
                fullName: prev.fullName || user.fullName || '',
                email: prev.email || user.email || '',
                phone: prev.phone || user.phone || ''
            }));
        }
    }, [user]);

    // Fetch credit balance and profile data
    const loadData = async () => {
        if (user?.id) {
            setIsLoadingCredits(true);
            setIsLoadingProfile(true);
            try {
                // Fetch Credits
                const [balance, transactions, lotti] = await Promise.all([
                    getUserCreditBalance(user.id),
                    getCreditTransactions(user.id, 5),
                    getCreditiVincolati(user.id),
                ]);
                setCreditBalance(balance);
                setCrediti(lotti);
                setRecentTransactions(transactions);

                // 2026-08-08: la classificazione credito reale / bonus vive in
                // UN SOLO posto (utils/walletCredit.ts), mirrorato lato admin in
                // netlify/functions/utils/walletCredit.ts. Prima questa lista era
                // ricopiata qui a mano e non coincideva con quella del cron
                // interessi: mancava 'wallet_package_bonus' (il bonus pacchetto
                // finiva nel credito reale) mentre 'admin_manual' era sempre
                // bonus (una ricarica reale registrata a mano finiva nel bonus).
                // Da qui l'inversione ricarica/bonus vista sul profilo.
                const { data: allTxs } = await supabase
                    .from('credit_transactions')
                    .select('amount, transaction_type, reference_type, description, created_at')
                    .eq('user_id', user.id);
                const split = splitWalletBalance(balance, allTxs);
                setBonusTotal(split.bonusEur);
                setBonusBreakdown(split.bonusBreakdown.map(b => ({
                    source: b.label,
                    amount: b.amount,
                    count: b.count,
                })));

                // Fetch Extended Profile
                const { data: perAccount, error } = await supabase
                    .from('customers_extended')
                    .select('*')
                    .eq('user_id', user.id)
                    .maybeSingle();

                if (error) {
                    console.error('Error fetching extended profile:', error);
                }

                // Scheda creata dall'ufficio senza legame con l'account: la
                // si trova per email, altrimenti la pagina mostrava campi
                // vuoti e al salvataggio ne creava un doppione.
                let data = perAccount;
                if (!data && user.email) {
                    const { data: perEmail } = await supabase
                        .from('customers_extended')
                        .select('*')
                        .ilike('email', user.email)
                        .order('codice_fiscale', { ascending: false, nullsFirst: false })
                        .limit(1);
                    data = perEmail?.[0] || null;
                }

                if (data) {
                    setExtendedProfile(data);
                    const patente = datiPatenteScheda(data);
                    // Update form data from extended profile
                    const isAzienda = data.tipo_cliente === 'azienda';
                    setFormData(prev => ({
                        ...prev,
                        fullName: isAzienda ? data.denominazione : `${data.nome || ''} ${data.cognome || ''}`.trim() || user.fullName || '',
                        phone: data.telefono || user.phone || '',
                        email: data.email || user.email || '',
                        // Persona Fisica fields
                        firstName: data.nome || '',
                        lastName: data.cognome || '',
                        codiceFiscale: data.codice_fiscale || '',
                        sesso: data.sesso || '',
                        dataNascita: data.data_nascita || '',
                        cittaNascita: luogoNascitaScheda(data),
                        provinciaNascita: data.provincia_nascita || '',
                        // Address
                        indirizzo: data.indirizzo || '',
                        numeroCivico: data.numero_civico || '',
                        cittaResidenza: data.citta_residenza || '',
                        provinciaResidenza: data.provincia_residenza || '',
                        codicePostale: data.codice_postale || '',
                        // Patente: colonne del gestionale, metadata.patente o
                        // chiavi piatte, dovunque sia stata salvata.
                        tipoPatente: patente.tipo,
                        numeroPatente: patente.numero,
                        patenteEmessaDa: patente.ente,
                        patenteDataRilascio: patente.rilascio,
                        patenteScadenza: patente.scadenza
                    }));
                } else {
                    // No profile found - we set null to trigger the fallback UI
                    // But we don't set a dummy object anymore to ensure we know it's missing
                    setExtendedProfile(null);
                }

                // --- Status cliente: quello assegnato dall'admin, con nome e
                // colore configurati in Centralina Pro > Status Clienti.
                // La chiave arriva dal server (client-status): la scheda che
                // l'ufficio modifica non e' sempre quella agganciata
                // all'account, e dal browser le RLS non la mostrerebbero.
                // La riga letta qui resta come ripiego se la funzione non
                // risponde. La blacklist non arriva mai al cliente.
                const [defs, statusKey] = await Promise.all([
                    loadClientStatusDefs(),
                    fetchClientStatusKey(),
                ]);
                setStatusDef(publicClientStatus(defs, statusKey ?? resolveClientStatusKey(data)));

                // 3. Check DR7 Club subscription
                const { data: clubSub } = await supabase
                    .from('dr7_club_subscriptions')
                    .select('plan, status')
                    .eq('user_id', user.id)
                    .eq('status', 'active')
                    .maybeSingle();
                if (clubSub) {
                    setClubPlan(clubSub.plan === 'annual' ? 'Annuale' : 'Mensile');
                }

            } catch (error) {
                console.error('Error fetching data:', error);
            } finally {
                setIsLoadingCredits(false);
                setIsLoadingProfile(false);
            }
        }
    };

    useEffect(() => {
        loadData();
    }, [user]);

    // Lo status cambia dall'admin, non da qui: se restasse quello letto
    // all'apertura della pagina il cliente vedrebbe il vecchio badge finche'
    // non ricarica. Si rilegge quando il gestionale tocca la scheda (realtime)
    // e quando il cliente torna sulla scheda del browser — cosi' anche una
    // rinomina fatta in Centralina si vede senza ricaricare.
    useEffect(() => {
        if (!user?.id) return;
        let alive = true;

        const refreshStatus = async () => {
            try {
                const [statusKey, defs] = await Promise.all([
                    fetchClientStatusKey(),
                    fetchClientStatusDefsFresh(),
                ]);
                if (!alive || statusKey === null) return;
                setStatusDef(publicClientStatus(defs, statusKey));
            } catch (err) {
                console.warn('[ProfileSettings] refresh status cliente fallito:', err);
            }
        };

        const onVisible = () => { if (document.visibilityState === 'visible') refreshStatus(); };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', refreshStatus);

        const channel = supabase
            .channel(`client-status-${user.id}`)
            .on('postgres_changes', {
                event: 'UPDATE',
                schema: 'public',
                table: 'customers_extended',
                filter: `user_id=eq.${user.id}`,
            }, refreshStatus)
            .subscribe();

        return () => {
            alive = false;
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('focus', refreshStatus);
            supabase.removeChannel(channel);
        };
    }, [user?.id]);

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const { name, value } = e.target;
        setFormData(prev => ({ ...prev, [name]: value }));
        if (successMessage) setSuccessMessage('');
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setIsSubmitting(true);
        setSuccessMessage('');
        try {
            // Update or Create in customers_extended table
            const nameParts = formData.fullName.trim().split(' ');
            const lastName = nameParts.length > 1 ? nameParts.pop() : '';
            const firstName = nameParts.join(' ');

            const commonData = {
                telefono: formData.phone,
                // If creating new or fallback, these might be useful defaults
                email: formData.email,
            };

            if (extendedProfile && extendedProfile.id) {
                // Update existing profile
                const updateData: any = { ...commonData };

                // For persona_fisica, update personal fields
                if (extendedProfile.tipo_cliente === 'persona_fisica') {
                    updateData.nome = formData.firstName;
                    updateData.cognome = formData.lastName;
                    updateData.codice_fiscale = formData.codiceFiscale?.toUpperCase().trim() || null;
                    updateData.sesso = formData.sesso;
                    updateData.data_nascita = sanitizeDate(formData.dataNascita);
                    updateData.citta_nascita = formData.cittaNascita;
                    // Il gestionale legge il luogo di nascita da questa colonna.
                    updateData.luogo_nascita = formData.cittaNascita;
                    updateData.provincia_nascita = formData.provinciaNascita;
                    updateData.indirizzo = formData.indirizzo;
                    updateData.numero_civico = formData.numeroCivico;
                    updateData.citta_residenza = formData.cittaResidenza;
                    updateData.provincia_residenza = formData.provinciaResidenza;
                    updateData.codice_postale = formData.codicePostale;

                    // Patente nelle colonne che legge il gestionale (scheda
                    // cliente, contratto, CARGOS) e nel metadata, in
                    // entrambe le forme. Un campo lasciato vuoto non cancella
                    // quello che l'ufficio ha gia' inserito.
                    const numeroPatente = formData.numeroPatente?.trim().toUpperCase() || '';
                    const rilascio = sanitizeDate(formData.patenteDataRilascio);
                    const scadenza = sanitizeDate(formData.patenteScadenza);
                    if (numeroPatente) { updateData.numero_patente = numeroPatente; updateData.patente = numeroPatente; }
                    // La colonna accetta 10 caratteri: oltre, l'intero salvataggio fallirebbe.
                    if (formData.tipoPatente && formData.tipoPatente.length <= 10) updateData.tipo_patente = formData.tipoPatente;
                    if (formData.patenteEmessaDa) updateData.emessa_da = formData.patenteEmessaDa;
                    if (rilascio) updateData.data_rilascio_patente = rilascio;
                    if (scadenza) updateData.scadenza_patente = scadenza;
                    const metaAttuale = extendedProfile.metadata || {};
                    const patenteAttuale = metaAttuale.patente || {};
                    updateData.metadata = {
                        ...metaAttuale,
                        tipo_patente: formData.tipoPatente,
                        numero_patente: numeroPatente,
                        patente_emessa_da: formData.patenteEmessaDa,
                        patente_data_rilascio: rilascio,
                        patente_scadenza: scadenza,
                        patente: {
                            ...patenteAttuale,
                            ...(numeroPatente ? { numero: numeroPatente } : {}),
                            ...(formData.tipoPatente ? { tipo: formData.tipoPatente } : {}),
                            ...(formData.patenteEmessaDa ? { ente: formData.patenteEmessaDa } : {}),
                            ...(rilascio ? { rilascio } : {}),
                            ...(scadenza ? { scadenza } : {}),
                        },
                    };
                }
                if (!extendedProfile.user_id) {
                    updateData.user_id = user!.id;
                }

                const { error } = await supabase
                    .from('customers_extended')
                    .update(updateData)
                    .eq('id', extendedProfile.id);

                if (error) throw error;
            } else {
                // INSERT NEW PROFILE
                // We default to persona_fisica and parse the fullName from the basic form
                const insertData = {
                    user_id: user!.id,
                    tipo_cliente: 'persona_fisica',
                    nome: firstName,
                    cognome: lastName,
                    codice_fiscale: formData.codiceFiscale?.toUpperCase() || null,
                    email: formData.email,
                    telefono: formData.phone,
                    nazione: 'Italia', // Default
                    metadata: {}
                };

                const { error } = await supabase
                    .from('customers_extended')
                    .insert([insertData]);

                if (error) throw error;
            }

            // Reload data to reflect changes
            await loadData();

            // Also update auth user metadata for consistency
            try {
                await updateUser({
                    fullName: formData.fullName || `${formData.firstName} ${formData.lastName}`.trim(),
                    phone: formData.phone
                });
            } catch (authError) {
                console.error("Failed to update auth metadata:", authError);
            }

            setSuccessMessage(t({ it: 'Modifiche salvate con successo!', en: 'Changes saved successfully!' }));
            setSuccessError(false);
            setTimeout(() => setSuccessMessage(''), 3000);
        } catch (error: any) {
            console.error("Failed to update profile", error);
            setSuccessMessage(error?.message || t({ it: 'Errore nel salvare le modifiche', en: 'Error saving the changes' }));
            setSuccessError(true);
        } finally {
            setIsSubmitting(false);
        }
    };

    const vincolatoTotale = crediti.reduce((somma, l) => somma + l.residuo, 0);

    return (
        <div className="space-y-6">
            {/* Credit Wallet Card */}
            <div className="bg-gradient-to-br from-gray-900 to-black border border-gray-800 rounded-lg overflow-hidden">
                <div className="p-4 md:p-6 border-b border-gray-800">
                    <h2 className="text-xl font-bold text-white">{t({ it: "DR7 Credit Wallet", en: "DR7 Credit Wallet" })}</h2>
                    <p className="text-sm text-gray-400 mt-1">{t({ it: "I tuoi crediti disponibili per i servizi DR7", en: "Your available credits for DR7 services" })}</p>
                </div>
                <div className="p-4 md:p-6">
                    {isLoadingCredits ? (
                        <div className="flex items-center justify-center py-8">
                            <div className="w-8 h-8 border-2 border-t-white border-gray-600 rounded-full animate-spin"></div>
                        </div>
                    ) : (
                        <>
                            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6">
                                <div className="space-y-2 w-full sm:w-auto">
                                    {/* Card-paid portion (earns 0,1%/giorno for DR7 CLUB PRIVILEGE) */}
                                    <div className="flex items-baseline gap-3">
                                        <p className="text-sm text-gray-400 w-40">{t({ it: 'Credit Wallet', en: 'Credit Wallet' })}</p>
                                        <p className="text-xl font-semibold text-white">€{Math.max(0, creditBalance - bonusTotal).toFixed(2)}</p>
                                    </div>
                                    {/* Bonus — clickable to reveal where it came from */}
                                    <div>
                                        <button
                                            type="button"
                                            onClick={() => setShowBonusBreakdown(v => !v)}
                                            disabled={bonusBreakdown.length === 0}
                                            className="flex items-baseline gap-3 group disabled:cursor-default"
                                        >
                                            <span className="text-sm text-gray-400 w-40 text-left flex items-center gap-1">
                                                {t({ it: 'Bonus', en: 'Bonus' })}
                                                {bonusBreakdown.length > 0 && (
                                                    <span className={`text-yellow-400 transition-transform inline-block ${showBonusBreakdown ? 'rotate-90' : ''}`}>›</span>
                                                )}
                                            </span>
                                            <span className="text-xl font-semibold text-yellow-400 group-hover:text-yellow-300">€{bonusTotal.toFixed(2)}</span>
                                        </button>
                                        {showBonusBreakdown && bonusBreakdown.length > 0 && (
                                            <div className="ml-3 mt-2 pl-3 border-l-2 border-yellow-500/30 space-y-1.5">
                                                {bonusBreakdown.map(b => (
                                                    <div key={b.source} className="flex items-baseline justify-between gap-4 text-xs">
                                                        <span className="text-gray-400">
                                                            {b.source}
                                                            {b.count > 1 && <span className="text-gray-600 ml-1">× {b.count}</span>}
                                                        </span>
                                                        <span className="font-medium text-yellow-300">+€{b.amount.toFixed(2)}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                    {crediti.length > 0 && (
                                        <div>
                                            <button
                                                type="button"
                                                onClick={() => setShowVincolati(v => !v)}
                                                className="flex items-baseline gap-3 group"
                                            >
                                                <span className="text-sm text-gray-400 w-40 text-left flex items-center gap-1">
                                                    {t({ it: 'Credito vincolato', en: 'Restricted credit' })}
                                                    <span className={`text-emerald-400 transition-transform inline-block ${showVincolati ? 'rotate-90' : ''}`}>›</span>
                                                </span>
                                                <span className="text-xl font-semibold text-emerald-400 group-hover:text-emerald-300">€{vincolatoTotale.toFixed(2)}</span>
                                            </button>
                                            {showVincolati && (
                                                <div className="ml-3 mt-2 pl-3 border-l-2 border-emerald-500/30 space-y-1.5">
                                                    {crediti.map(l => (
                                                        <div key={l.id} className="flex items-baseline justify-between gap-4 text-xs">
                                                            <span className="text-gray-400">
                                                                {!l.servizi || l.servizi.length === 0
                                                                    ? t({ it: 'Tutti i servizi', en: 'All services' })
                                                                    : l.servizi.map(x => t({ it: nomeServizioWallet(x, 'it'), en: nomeServizioWallet(x, 'en') })).join(' · ')}
                                                                {l.scadenza && (
                                                                    <span className="text-gray-600 ml-1">
                                                                        {t({ it: 'fino al', en: 'until' })} {new Date(l.scadenza).toLocaleDateString('it-IT')}
                                                                    </span>
                                                                )}
                                                            </span>
                                                            <span className="font-medium text-emerald-300">€{l.residuo.toFixed(2)}</span>
                                                        </div>
                                                    ))}
                                                    <p className="text-[11px] text-gray-500 pt-1">
                                                        {t({ it: 'Si usa da solo, prima del saldo, quando prenoti il servizio indicato.', en: 'Used automatically, before your balance, when you book the service shown.' })}
                                                    </p>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                    <div className="border-t border-gray-700 pt-2 flex items-baseline gap-3">
                                        <p className="text-sm text-gray-400 w-40">{t({ it: "Saldo Disponibile", en: "Available Balance" })}</p>
                                        <p className="text-4xl font-bold text-white">€{(creditBalance + vincolatoTotale).toFixed(2)}</p>
                                    </div>
                                </div>
                                <div className="flex items-center gap-3">
                                    {/* Stato cliente. Cornice squadrata e sottile,
                                        la stessa della barra in alto del sito: qui
                                        erano pastiglie piene e stonavano. Il colore
                                        del livello resta, ma sul bordo e sul testo. */}
                                    <div className={`flex items-center gap-2 border px-5 py-3 text-[11px] font-medium uppercase tracking-[0.2em] ${clientStatusClasses(statusDef?.colore)}`}>
                                        {/* Le icone restano legate alle due chiavi storiche: il
                                            nome e il colore invece seguono la Centralina. */}
                                        {statusDef?.key === 'elite' && (
                                            <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                                                <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                                            </svg>
                                        )}
                                        {statusDef?.key === 'member' && (
                                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                                            </svg>
                                        )}
                                        {statusDef?.label || t({ it: 'New Entry', en: 'New Entry' })}
                                    </div>
                                    {clubPlan && (
                                        <div className="flex items-center gap-2 border border-[#2d8a7e]/40 px-4 py-3 text-[11px] font-medium uppercase tracking-[0.2em] text-emerald-300">
                                            <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20">
                                                <path fillRule="evenodd" d="M6.267 3.455a3.066 3.066 0 001.745-.723 3.066 3.066 0 013.976 0 3.066 3.066 0 001.745.723 3.066 3.066 0 012.812 2.812c.051.643.304 1.254.723 1.745a3.066 3.066 0 010 3.976 3.066 3.066 0 00-.723 1.745 3.066 3.066 0 01-2.812 2.812 3.066 3.066 0 00-1.745.723 3.066 3.066 0 01-3.976 0 3.066 3.066 0 00-1.745-.723 3.066 3.066 0 01-2.812-2.812 3.066 3.066 0 00-.723-1.745 3.066 3.066 0 010-3.976 3.066 3.066 0 00.723-1.745 3.066 3.066 0 012.812-2.812zm7.44 5.252a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                                            </svg>
                                            DR7 Club {clubPlan}
                                        </div>
                                    )}
                                    {/* Ricarica Button */}
                                    <button
                                        onClick={() => navigate('/credit-wallet')}
                                        className="border border-white bg-white px-6 py-3 text-[11px] font-medium uppercase tracking-[0.2em] text-black transition-colors duration-500 ease-editorial hover:bg-transparent hover:text-white"
                                    >
                                        {t({ it: 'Ricarica', en: 'Top up' })}
                                    </button>
                                </div>
                            </div>

                            {/* Transactions — show last 5 by default, "Mostra tutte" expands to full history */}
                            {recentTransactions.length > 0 && (() => {
                                const txList = (showAllTransactions && allTransactions) ? allTransactions : recentTransactions;
                                return (
                                    <div>
                                        <div className="flex items-center justify-between mb-3">
                                            <h3 className="text-sm font-semibold text-gray-300">
                                                {showAllTransactions ? t({ it: 'Tutte le Transazioni', en: 'All Transactions' }) : t({ it: 'Ultime Transazioni', en: 'Recent Transactions' })}
                                                {showAllTransactions && allTransactions && (
                                                    <span className="text-gray-500 font-normal ml-2">({allTransactions.length})</span>
                                                )}
                                            </h3>
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    if (showAllTransactions) {
                                                        setShowAllTransactions(false);
                                                        return;
                                                    }
                                                    if (!allTransactions && user?.id) {
                                                        setLoadingAllTx(true);
                                                        try {
                                                            const all = await getCreditTransactions(user.id, 500);
                                                            setAllTransactions(all);
                                                        } finally {
                                                            setLoadingAllTx(false);
                                                        }
                                                    }
                                                    setShowAllTransactions(true);
                                                }}
                                                disabled={loadingAllTx}
                                                className="text-xs font-semibold text-white/70 hover:text-white transition-colors"
                                            >
                                                {loadingAllTx ? t({ it: 'Caricamento…', en: 'Loading…' }) : showAllTransactions ? t({ it: 'Mostra solo ultime ▲', en: 'Show recent only ▲' }) : t({ it: 'Mostra tutte ▼', en: 'Show all ▼' })}
                                            </button>
                                        </div>
                                        <div className={`space-y-2 ${showAllTransactions ? 'max-h-96 overflow-y-auto pr-2' : ''}`}>
                                            {txList.map((transaction) => (
                                                <div
                                                    key={transaction.id}
                                                    className="flex items-center justify-between py-2 px-3 bg-gray-800/50 rounded-md"
                                                >
                                                    <div className="flex-1">
                                                        <p className="text-sm text-white">{transaction.description}</p>
                                                        <p className="text-xs text-gray-500">
                                                            {new Date(transaction.created_at).toLocaleDateString('it-IT', {
                                                                day: '2-digit',
                                                                month: '2-digit',
                                                                year: 'numeric',
                                                                hour: '2-digit',
                                                                minute: '2-digit'
                                                            })}
                                                        </p>
                                                    </div>
                                                    <div className="text-right">
                                                        <p className={`text-sm font-bold ${transaction.transaction_type === 'credit'
                                                            ? 'text-green-400'
                                                            : 'text-red-400'
                                                            }`}>
                                                            {transaction.transaction_type === 'credit' ? '+' : '-'}€{transaction.amount.toFixed(2)}
                                                        </p>
                                                        <p className="text-xs text-gray-500">
                                                            {t({ it: 'Saldo:', en: 'Balance:' })} €{transaction.balance_after.toFixed(2)}
                                                        </p>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                );
                            })()}
                        </>
                    )}
                </div>
            </div>

            {/* Fidelity Card — X € spesi al lavaggio = 1 punto, a N punti un premio.
                06/11/2026: soglia, valore del punto, importo, validita' e tipo
                di premio vengono da Centralina Pro > Fidelity Lavaggio; con il
                programma spento la carta non si mostra. I punti li calcola il
                database dalle prenotazioni lavaggio pagate (sito e negozio,
                migrazioni DR7-AI 20261104 / 20261106) e li scrive su ogni
                scheda dell'account. Qui si legge soltanto. */}
            {fidelityCfg.attivo && (() => {
                const FIDELITY_MAX = fidelityCfg.soglia_punti
                const points = Math.min(Number(extendedProfile?.fidelity_points || 0), FIDELITY_MAX)
                const lifetime = Number(extendedProfile?.fidelity_lifetime_points || 0)
                const pct = (points / FIDELITY_MAX) * 100
                const valori = {
                    euro: euroFidelity(fidelityCfg.euro_per_punto, lang === 'en' ? 'en' : 'it'),
                    soglia: fidelityCfg.soglia_punti,
                    importo: euroFidelity(fidelityCfg.importo_premio, lang === 'en' ? 'en' : 'it'),
                    giorni: fidelityCfg.validita_giorni,
                }
                const regola = fidelityCfg.tipo_premio === 'codice_sconto'
                    ? t({ it: "{euro} € spesi al lavaggio = 1 punto · A {soglia} punti ricevi un buono sconto lavaggio di €{importo}, valido {giorni} giorni", en: "€{euro} spent on a wash = 1 point · At {soglia} points you get a €{importo} car wash voucher, valid {giorni} days" })
                    : t({ it: "{euro} € spesi al lavaggio = 1 punto · A {soglia} punti ricevi €{importo} di credito lavaggio nel Credit Wallet, valido {giorni} giorni", en: "€{euro} spent on a wash = 1 point · At {soglia} points you get €{importo} of car wash credit in your Credit Wallet, valid {giorni} days" })
                return (
                    <div className="bg-gradient-to-br from-[#1a2332] to-black border border-[#2d8a7e]/40 rounded-lg overflow-hidden">
                        <div className="p-4 md:p-6 border-b border-gray-800 flex items-center justify-between gap-4">
                            <div className="flex items-center gap-3">
                                <span className="border border-[#2d8a7e]/40 px-3 py-1.5 text-[10px] font-medium uppercase tracking-[0.2em] text-emerald-300">
                                    {t({ it: 'Fidelity Card', en: 'Fidelity Card' })}
                                </span>
                                <div>
                                    <p className="text-white font-bold">{t({ it: "Programma Fedeltà Lavaggio", en: "Car Wash Loyalty Programme" })}</p>
                                    <p className="text-gray-400 text-xs">{riempiFidelity(regola, valori)}</p>
                                </div>
                            </div>
                            <div className="text-right">
                                <p className="text-gray-400 text-xs">{t({ it: "Punti accumulati", en: "Points earned" })}</p>
                                <p className="text-white font-bold text-2xl tabular-nums">
                                    {points}<span className="text-gray-500 text-lg"> / {FIDELITY_MAX}</span>
                                </p>
                            </div>
                        </div>
                        <div className="p-4 md:p-6">
                            <div className="w-full h-3 bg-gray-800 rounded-full overflow-hidden">
                                <div
                                    className="h-full bg-gradient-to-r from-[#2d8a7e] to-[#3aada0] transition-all duration-500"
                                    style={{ width: `${pct}%` }}
                                />
                            </div>
                            <div className="flex items-center justify-between mt-3 text-xs">
                                <span className="text-gray-400">
                                    {t({ it: 'Mancano', en: 'Another' })} <span className="text-white font-semibold">{Math.max(0, FIDELITY_MAX - points)}</span> {t({ it: 'punti al prossimo buono', en: 'points to your next voucher' })}
                                </span>
                                {lifetime > 0 && (
                                    <span className="text-gray-500">
                                        {t({ it: 'Totale punti guadagnati:', en: 'Total points earned:' })} <span className="text-gray-300 font-semibold">{lifetime}</span>
                                    </span>
                                )}
                            </div>
                        </div>
                    </div>
                )
            })()}

            {/* Profile Form */}
            <form onSubmit={handleSubmit} className="bg-gray-900/50 border border-gray-800 rounded-lg">
                <div className="p-4 md:p-6 border-b border-gray-800">
                    <h2 className="text-xl font-bold text-white">{t('Profile_Details')}</h2>
                    <p className="text-sm text-gray-400 mt-1">{t('Update_your_information')}</p>
                </div>
                <div className="p-4 md:p-6 space-y-6">

                    {isLoadingProfile ? (
                        <div className="text-center py-4 text-gray-400">{t({ it: "Caricamento dati profilo...", en: "Loading profile data..." })}</div>
                    ) : extendedProfile ? (
                        <>
                            {/* --- Status assegnato dall'admin (qualsiasi, non solo Member/Elite) --- */}
                            {statusDef && isDistinctClientStatus(statusDef) && (
                                <div className="mb-4">
                                    <span className={`inline-block border px-3 py-1.5 text-[11px] font-medium uppercase tracking-[0.2em] ${clientStatusClasses(statusDef.colore)}`}>
                                        {statusDef.label}
                                    </span>
                                </div>
                            )}

                            {/* --- Basic Info Section --- */}
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                <div>
                                    <label className="block text-sm font-medium text-gray-400">{t({ it: "Tipo Cliente", en: "Customer Type" })}</label>
                                    <p className="mt-1 text-white font-semibold capitalize">{extendedProfile.tipo_cliente?.replace('_', ' ')}</p>
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-400">{t({ it: "Nazione", en: "Country" })}</label>
                                    <p className="mt-1 text-white">{extendedProfile.nazione || '-'}</p>
                                </div>
                            </div>

                            {/* --- Personal / Company Details --- */}
                            {extendedProfile.tipo_cliente === 'persona_fisica' && (
                                <div className="border-t border-gray-800 pt-4">
                                    <h3 className="text-lg font-semibold text-white mb-4">{t({ it: "Dati Personali", en: "Personal Details" })}</h3>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <div><label className="text-sm text-gray-400">{t({ it: "Nome", en: "First name" })}</label><input type="text" value={formData.firstName} onChange={(e) => setFormData({ ...formData, firstName: e.target.value })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Cognome", en: "Last name" })}</label><input type="text" value={formData.lastName} onChange={(e) => setFormData({ ...formData, lastName: e.target.value })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                        <div className="md:col-span-2"><label className="text-sm text-gray-400">{t({ it: "Codice Fiscale", en: "Tax Code" })}</label><div className="flex flex-col sm:flex-row gap-2 mt-1"><input type="text" value={formData.codiceFiscale} onChange={handleChange} name="codiceFiscale" className="flex-1 bg-gray-800 border-gray-700 rounded-md text-white p-2 font-mono uppercase min-h-[44px]" maxLength={16} /><CalcolaCFButton className="px-3 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium rounded-md whitespace-nowrap transition-colors" config={{ getCognome: () => formData.lastName, getNome: () => formData.firstName, getDataNascita: () => formData.dataNascita, getSesso: () => formData.sesso, getLuogoNascita: () => formData.cittaNascita, getCodiceFiscale: () => formData.codiceFiscale, setCodiceFiscale: (v) => setFormData(p => ({ ...p, codiceFiscale: v })), setSesso: (v) => setFormData(p => ({ ...p, sesso: v })), setDataNascita: (v) => setFormData(p => ({ ...p, dataNascita: v })), setLuogoNascita: (v) => setFormData(p => ({ ...p, cittaNascita: v })), setProvinciaNascita: (v) => setFormData(p => ({ ...p, provinciaNascita: v })), }} /></div></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Sesso", en: "Gender" })}</label><select value={formData.sesso} onChange={(e) => setFormData({ ...formData, sesso: e.target.value })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]"><option value="">{t({ it: "Seleziona...", en: "Select..." })}</option><option value="M">{t({ it: "Maschio", en: "Male" })}</option><option value="F">{t({ it: "Femmina", en: "Female" })}</option></select></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Data di Nascita", en: "Date of Birth" })}</label><input type="date" value={formData.dataNascita} onChange={(e) => setFormData({ ...formData, dataNascita: e.target.value })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Città di Nascita", en: "Place of Birth" })}</label><input type="text" value={formData.cittaNascita} onChange={(e) => setFormData({ ...formData, cittaNascita: e.target.value })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Provincia di Nascita", en: "Province of Birth" })}</label><input type="text" value={formData.provinciaNascita} onChange={(e) => setFormData({ ...formData, provinciaNascita: e.target.value })} maxLength={2} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 uppercase" /></div>
                                    </div>

                                    <h3 className="text-lg font-semibold text-white mt-6 mb-4">{t({ it: "Residenza", en: "Residence" })}</h3>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <div><label className="text-sm text-gray-400">{t({ it: "Indirizzo", en: "Address" })}</label><input type="text" value={formData.indirizzo} onChange={(e) => setFormData({ ...formData, indirizzo: e.target.value })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Numero Civico", en: "Street number" })}</label><input type="text" value={formData.numeroCivico} onChange={(e) => setFormData({ ...formData, numeroCivico: e.target.value })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Città", en: "City" })}</label><input type="text" value={formData.cittaResidenza} onChange={(e) => setFormData({ ...formData, cittaResidenza: e.target.value })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Provincia", en: "Province" })}</label><input type="text" value={formData.provinciaResidenza} onChange={(e) => setFormData({ ...formData, provinciaResidenza: e.target.value })} maxLength={2} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 uppercase" /></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "CAP", en: "Postcode" })}</label><input type="text" value={formData.codicePostale} onChange={(e) => setFormData({ ...formData, codicePostale: e.target.value })} maxLength={5} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                    </div>

                                    <h3 className="text-lg font-semibold text-white mt-6 mb-4">{t({ it: "Patente di Guida", en: "Driving Licence" })}</h3>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <div><label className="text-sm text-gray-400">{t({ it: "Tipo Patente", en: "Licence type" })}</label><input type="text" value={formData.tipoPatente} onChange={(e) => setFormData({ ...formData, tipoPatente: e.target.value })} placeholder={t({ it: "es. B", en: "e.g. B" })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Numero", en: "Number" })}</label><input type="text" value={formData.numeroPatente} onChange={(e) => setFormData({ ...formData, numeroPatente: e.target.value })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 font-mono" /></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Rilasciata da", en: "Issued by" })}</label><input type="text" value={formData.patenteEmessaDa} onChange={(e) => setFormData({ ...formData, patenteEmessaDa: e.target.value })} placeholder={t({ it: "es. MIT", en: "e.g. MIT" })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Data Rilascio", en: "Issue date" })}</label><input type="date" value={formData.patenteDataRilascio} onChange={(e) => setFormData({ ...formData, patenteDataRilascio: e.target.value })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Scadenza", en: "Expiry" })}</label><input type="date" value={formData.patenteScadenza} onChange={(e) => setFormData({ ...formData, patenteScadenza: e.target.value })} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md text-white p-2 min-h-[44px]" style={{ colorScheme: 'dark' }} /></div>
                                    </div>
                                </div>
                            )}

                            {extendedProfile.tipo_cliente === 'azienda' && (
                                <div className="border-t border-gray-800 pt-4">
                                    <h3 className="text-lg font-semibold text-white mb-4">{t({ it: "Dati Aziendali", en: "Company Details" })}</h3>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <div className="md:col-span-2"><label className="text-sm text-gray-400">{t({ it: "Ragione Sociale", en: "Company name" })}</label><p className="text-white">{extendedProfile.denominazione}</p></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Partita IVA", en: "VAT number" })}</label><p className="text-white font-mono">{extendedProfile.partita_iva}</p></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Codice Fiscale", en: "Tax Code" })}</label><p className="text-white font-mono">{extendedProfile.codice_fiscale}</p></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Codice SDI", en: "SDI code" })}</label><p className="text-white font-mono">{extendedProfile.codice_destinatario}</p></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: 'PEC', en: 'PEC' })}</label><p className="text-white">{extendedProfile.pec || '-'}</p></div>
                                    </div>

                                    <h3 className="text-lg font-semibold text-white mt-6 mb-4">{t({ it: "Sede Legale & Operativa", en: "Registered & Operating Office" })}</h3>
                                    <div className="space-y-4">
                                        <div><label className="text-sm text-gray-400">{t({ it: "Sede Legale", en: "Registered office" })}</label><p className="text-white">{extendedProfile.indirizzo}</p></div>
                                        {extendedProfile.sede_operativa && <div><label className="text-sm text-gray-400">{t({ it: "Sede Operativa", en: "Operating office" })}</label><p className="text-white">{extendedProfile.sede_operativa}</p></div>}
                                    </div>

                                    <h3 className="text-lg font-semibold text-white mt-6 mb-4">{t({ it: "Rappresentante Legale", en: "Legal Representative" })}</h3>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                        <div><label className="text-sm text-gray-400">{t({ it: "Nome", en: "First name" })}</label><p className="text-white">{extendedProfile.rappresentante_nome} {extendedProfile.rappresentante_cognome}</p></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Codice Fiscale", en: "Tax Code" })}</label><p className="text-white font-mono">{extendedProfile.rappresentante_cf}</p></div>
                                        <div><label className="text-sm text-gray-400">{t({ it: "Ruolo", en: "Role" })}</label><p className="text-white">{extendedProfile.rappresentante_ruolo}</p></div>
                                    </div>
                                </div>
                            )}

                            {/* --- Contact Info (Editable) --- */}
                            <div className="border-t border-gray-800 pt-6 mt-6">
                                <h3 className="text-lg font-semibold text-white mb-4">{t({ it: "Informazioni di Contatto (Modificabili)", en: "Contact Information (Editable)" })}</h3>
                                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                                    <div>
                                        <label htmlFor="email" className="block text-sm font-medium text-gray-300">{t('Email_Address')}</label>
                                        <input type="email" name="email" id="email" value={formData.email} readOnly className="mt-1 block w-full bg-gray-800/50 border-gray-700 rounded-md shadow-sm text-gray-400 cursor-not-allowed" />
                                    </div>
                                    <div>
                                        <label htmlFor="phone" className="block text-sm font-medium text-gray-300">{t('Phone_Number')}</label>
                                        <div className="mt-1"><PhoneInput value={formData.phone} onChange={v => handleChange(eventoTelefono('phone', v))} /></div>
                                    </div>
                                </div>
                            </div>
                        </>
                    ) : (
                        <div className="space-y-4">
                            {/* Fallback to basic form if no extended profile found */}
                            <div>
                                <label htmlFor="fullName" className="block text-sm font-medium text-gray-300">{t('Full_Name')}</label>
                                <input type="text" name="fullName" id="fullName" value={formData.fullName} onChange={handleChange} className="mt-1 block w-full bg-gray-800 border-gray-700 rounded-md shadow-sm text-white focus:ring-white focus:border-white" />
                            </div>
                            <div>
                                <label htmlFor="email" className="block text-sm font-medium text-gray-300">{t('Email_Address')}</label>
                                <input type="email" name="email" id="email" value={formData.email} readOnly className="mt-1 block w-full bg-gray-800/50 border-gray-700 rounded-md shadow-sm text-gray-400 cursor-not-allowed" />
                            </div>
                            <div>
                                <label htmlFor="phone" className="block text-sm font-medium text-gray-300">{t('Phone_Number')}</label>
                                <div className="mt-1"><PhoneInput value={formData.phone} onChange={v => handleChange(eventoTelefono('phone', v))} /></div>
                            </div>
                        </div>
                    )}
                </div>
                <div className="p-4 md:p-6 bg-gray-900 flex flex-col sm:flex-row items-center justify-end gap-3 rounded-b-lg">
                    {successMessage && <span className={`text-sm ${successError ? 'text-red-400' : 'text-green-400'}`}>{successMessage}</span>}
                    <button type="submit" disabled={isSubmitting} className="border border-white bg-white px-6 py-2.5 text-[11px] font-medium uppercase tracking-[0.2em] text-black transition-colors duration-500 ease-editorial hover:bg-transparent hover:text-white disabled:opacity-60">
                        {isSubmitting ? t('Please_wait') : t('Save_Changes')}
                    </button>
                </div>
            </form>
        </div>
    );
};

export default ProfileSettings;