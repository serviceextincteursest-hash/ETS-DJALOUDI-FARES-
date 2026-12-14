import { Download } from 'lucide-react';
import React from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import type { Lang } from '../i18n';

export const PWAInstallButton: React.FC<{ lang: Lang }> = ({ lang }) => {
  const { isInstallable, isInstalled, install } = usePWAInstall();

  if (isInstalled || !isInstallable) return null;

  return (
    <button
      type="button"
      onClick={install}
      className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-100 hover:border-red-600/60 hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
    >
      <Download className="h-3.5 w-3.5 text-red-500" />
      <span>{lang === 'ar' ? 'تثبيت التطبيق' : 'Installer l’app'}</span>
    </button>
  );
};
