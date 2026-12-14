import { WifiOff } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import type { Lang } from '../i18n';

export const OfflineIndicator: React.FC<{ lang: Lang }> = ({ lang }) => {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (isOnline) return null;

  return (
    <div className="fixed bottom-20 left-4 right-4 md:left-auto md:right-6 md:bottom-6 z-50 flex items-center gap-2.5 rounded-lg border border-amber-500/40 bg-zinc-950/98 px-4 py-2.5 text-xs font-medium text-amber-300 shadow-xl">
      <WifiOff className="h-4 w-4 shrink-0 text-amber-400" />
      <span>
        {lang === 'ar'
          ? 'وضع عدم الاتصال — يتم استخدام البيانات المخزنة مؤقتاً.'
          : 'Mode hors ligne — Données en cache affichées.'}
      </span>
    </div>
  );
};
