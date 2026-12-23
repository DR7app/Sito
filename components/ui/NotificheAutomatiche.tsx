import { useEffect } from 'react';
import { useAuth } from '../../hooks/useAuth';
import { useTranslation } from '../../hooks/useTranslation';
import { attivaNotifiche, leggiInterruttori, notificheGiaAttive, pushSupportato, serveSchermataHome } from '../../utils/novitaSito';

/**
 * 23/12/2026 (direzione): per chi e' iscritto al sito le notifiche devono essere
 * gia' attive, senza bottone da premere. Chi non le vuole non si iscrive.
 *
 * Il browser pero' non lascia accendere le notifiche senza la sua finestrella
 * di permesso, e la apre solo dopo un tocco della persona. Quindi: cliente
 * collegato, permesso mai chiesto -> al primo tocco sulla pagina parte la
 * richiesta. Permesso gia' dato (anche prima di un logout) -> si iscrive da
 * solo, senza chiedere niente. Su iPhone serve DR7 sulla schermata Home (Apple).
 */
const NotificheAutomatiche = () => {
  const { user } = useAuth();
  const { lang } = useTranslation();
  const lingua: 'it' | 'en' = lang === 'en' ? 'en' : 'it';

  useEffect(() => {
    if (!user || !pushSupportato() || serveSchermataHome() || notificheGiaAttive()) return;
    let annullato = false;
    let tocco: (() => void) | null = null;
    leggiInterruttori().then((i) => {
      if (annullato || !i.push) return;
      if (Notification.permission === 'granted') { void attivaNotifiche(lingua); return; }
      if (Notification.permission !== 'default') return;
      tocco = () => {
        if (tocco) window.removeEventListener('pointerup', tocco, true);
        tocco = null;
        void attivaNotifiche(lingua);
      };
      window.addEventListener('pointerup', tocco, true);
    });
    return () => {
      annullato = true;
      if (tocco) window.removeEventListener('pointerup', tocco, true);
    };
  }, [user, lingua]);

  return null;
};

export default NotificheAutomatiche;
