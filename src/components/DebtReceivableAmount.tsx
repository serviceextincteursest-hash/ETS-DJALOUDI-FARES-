import React from 'react';
import type { Lang } from '../i18n';
import { formatCentimesFr } from '../lib/invoiceMath';

interface DebtReceivableAmountProps {
  knownTotalCentimes: number;
  unpricedItemsCount: number;
  itemsCount: number;
  lang: Lang;
  className?: string;
}

/**
 * Renders monetary DZD totals safely inside RTL Arabic or LTR French interfaces
 * using strict `<bdi dir="ltr">` Unicode isolation so thousands separators never
 * reverse (`DZD 200,00 7` -> `7 200,00 DZD`).
 */
export const DebtReceivableAmount: React.FC<DebtReceivableAmountProps> = ({
  knownTotalCentimes,
  unpricedItemsCount,
  itemsCount,
  lang,
  className = 'font-bold text-emerald-400',
}) => {
  const isAr = lang === 'ar';

  if (itemsCount > 0 && unpricedItemsCount >= itemsCount) {
    return (
      <span className={className}>
        {isAr ? 'الأسعار غير محددة' : 'Prix non définis'}
      </span>
    );
  }

  return (
    <span className={`inline-flex flex-wrap items-center gap-1.5 ${className}`.trim()}>
      <bdi dir="ltr" className="bidi-ltr-isolate font-mono-tabular whitespace-nowrap">
        {formatCentimesFr(knownTotalCentimes)} DZD
      </bdi>
      {unpricedItemsCount > 0 && (
        <span className="text-zinc-400 font-normal text-[11px]">
          {isAr
            ? `(+ ${unpricedItemsCount} بدون سعر)`
            : `(+ ${unpricedItemsCount} sans prix)`}
        </span>
      )}
    </span>
  );
};
