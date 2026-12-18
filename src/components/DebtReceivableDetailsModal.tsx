import {
  ArrowDownLeft,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Lock,
  Package,
  Pencil,
  User,
  X,
} from 'lucide-react';
import React from 'react';
import type { Lang } from '../i18n';
import type { DebtReceivableRecord } from '../lib/debtReceivable';
import { formatCentimesFr } from '../lib/invoiceMath';
import { BidiText } from './BidiText';
import { DebtReceivableAmount } from './DebtReceivableAmount';

interface DebtReceivableDetailsModalProps {
  lang: Lang;
  record: DebtReceivableRecord;
  onClose: () => void;
  onEdit: (record: DebtReceivableRecord) => void;
}

function formatIsoToAlgeriaDateTime(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 16).replace('T', ' ');
  const dz = new Date(dt.getTime() + 60 * 60 * 1000);
  const dd = String(dz.getUTCDate()).padStart(2, '0');
  const mm = String(dz.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = dz.getUTCFullYear();
  const hh = String(dz.getUTCHours()).padStart(2, '0');
  const min = String(dz.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} · ${hh}:${min}`;
}

export const DebtReceivableDetailsModal: React.FC<DebtReceivableDetailsModalProps> = ({
  lang,
  record,
  onClose,
  onEdit,
}) => {
  const isAr = lang === 'ar';
  const isDebt = record.entry_type === 'debt';
  const isSettled = record.status === 'settled';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className={`w-full max-w-3xl rounded-2xl border bg-[#121216] shadow-2xl overflow-hidden flex flex-col max-h-[92vh] ${
          isSettled
            ? isDebt
              ? 'border-red-500/60'
              : 'border-emerald-600/50'
            : isDebt
            ? 'border-red-600/35'
            : 'border-emerald-600/35'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-zinc-800 bg-zinc-950/75 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 border ${
                isDebt
                  ? 'bg-red-600/15 border-red-600/40 text-red-400'
                  : 'bg-emerald-600/15 border-emerald-600/40 text-emerald-400'
              }`}
            >
              {isSettled ? (
                <CheckCircle2 className="h-5 w-5" />
              ) : isDebt ? (
                <ArrowUpRight className="h-5 w-5" />
              ) : (
                <ArrowDownLeft className="h-5 w-5" />
              )}
            </div>
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                <span
                  className={`font-bold ${
                    isDebt ? 'text-red-400' : 'text-emerald-400'
                  }`}
                >
                  {isDebt
                    ? isAr
                      ? 'ديون'
                      : 'Dette'
                    : isAr
                    ? 'مستحقات'
                    : 'Créance'}
                </span>
                <span aria-hidden="true">·</span>
                <span dir="ltr" className="font-mono-tabular text-zinc-200 font-semibold">
                  {record.entry_date_dmy}
                </span>
                {record.is_edited && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-bold text-sky-400">
                      {isAr ? 'معدّلة' : 'Modifiée'}
                    </span>
                  </>
                )}
              </div>

              <h2 className="font-display text-base sm:text-lg font-bold text-white truncate">
                <BidiText text={record.party_name} />
              </h2>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={isAr ? 'إغلاق' : 'Fermer'}
            className="h-9 w-9 rounded-xl border border-zinc-800 bg-zinc-950 flex items-center justify-center text-zinc-400 hover:text-white hover:border-zinc-700 transition-colors shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {/* Metadata Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                <User className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {isDebt
                    ? isAr
                      ? 'المورّد (الدائن)'
                      : 'Fournisseur (créditeur)'
                    : isAr
                    ? 'المدين (الآخذ للسلعة)'
                    : 'Débiteur (client)'}
                </span>
              </div>
              <div className="text-sm font-bold text-white break-words">
                <BidiText text={record.party_name} />
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                <Calendar className="h-3.5 w-3.5 shrink-0" />
                <span>{isAr ? 'تاريخ العملية' : 'Date de l’opération'}</span>
              </div>
              <div dir="ltr" className="text-sm font-bold font-mono-tabular text-white">
                {record.entry_date_dmy}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 space-y-1">
              <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                <Package className="h-3.5 w-3.5 shrink-0" />
                <span>{isAr ? 'الإجمالي المسعّر' : 'Montant chiffré'}</span>
              </div>
              <DebtReceivableAmount
                knownTotalCentimes={record.known_total_centimes}
                unpricedItemsCount={record.unpriced_items_count}
                itemsCount={record.items_count}
                lang={lang}
                className="text-sm font-bold text-emerald-400"
              />
            </div>
          </div>

          {/* Settled Audit Banner (when settled) */}
          {isSettled && (
            <div
              className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs ${
                isDebt
                  ? 'border-red-500/50 bg-red-600/10'
                  : 'border-emerald-500/45 bg-emerald-600/10'
              }`}
            >
              <div
                className={`flex items-center gap-2 font-bold ${
                  isDebt ? 'text-red-300' : 'text-emerald-300'
                }`}
              >
                <CheckCircle2
                  className={`h-4 w-4 shrink-0 ${
                    isDebt ? 'text-red-400' : 'text-emerald-400'
                  }`}
                />
                <span>
                  {isDebt
                    ? isAr
                      ? 'تم الدفع — هذا الدين مسدّد ومقفل نهائياً للعرض فقط'
                      : 'Payée — Cette dette est soldée et verrouillée en lecture seule'
                    : isAr
                    ? 'تم التحصيل — هذا المستحق محصّل ومقفل نهائياً للعرض فقط'
                    : 'Encaissée — Cette créance est soldée et verrouillée en lecture seule'}
                </span>
              </div>
              <div className="flex items-center gap-2 text-zinc-300 font-mono-tabular">
                <Lock
                  className={`h-3.5 w-3.5 shrink-0 ${
                    isDebt ? 'text-red-400' : 'text-emerald-400'
                  }`}
                />
                <span>{formatIsoToAlgeriaDateTime(record.settled_at)}</span>
              </div>
            </div>
          )}

          {/* Products Table */}
          <div className="rounded-xl border border-zinc-800 overflow-hidden bg-zinc-950/60">
            <div className="overflow-x-auto">
              <table className="w-full text-xs sm:text-sm">
                <thead className="bg-zinc-900/80 border-b border-zinc-800 text-zinc-400">
                  <tr>
                    <th className="py-2.5 px-3 text-start font-semibold w-10">#</th>
                    <th className="py-2.5 px-3 text-start font-semibold">
                      {isAr ? 'المنتج' : 'Produit'}
                    </th>
                    <th className="py-2.5 px-3 text-center font-semibold">
                      {isAr ? 'الكمية' : 'Quantité'}
                    </th>
                    <th className="py-2.5 px-3 text-end font-semibold">
                      {isAr ? 'سعر الوحدة' : 'Prix unitaire'}
                    </th>
                    <th className="py-2.5 px-3 text-end font-semibold">
                      {isAr ? 'المجموع' : 'Total'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/80">
                  {record.items.map((item, idx) => (
                    <tr key={item.uid || idx} className="hover:bg-zinc-900/40 transition-colors">
                      <td className="py-2.5 px-3 font-mono-tabular text-zinc-500">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-white">
                        <BidiText text={item.name} />
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono-tabular font-bold text-zinc-200">
                        {item.quantity}
                      </td>
                      <td className="py-2.5 px-3 text-end text-zinc-300">
                        {item.unitPriceCentimes !== null ? (
                          <bdi
                            dir="ltr"
                            className="bidi-ltr-isolate font-mono-tabular whitespace-nowrap"
                          >
                            {formatCentimesFr(item.unitPriceCentimes)} DZD
                          </bdi>
                        ) : (
                          <span className="text-zinc-500">
                            {isAr ? 'غير محدد' : 'Non défini'}
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-end font-bold">
                        {item.lineTotalCentimes !== null ? (
                          <bdi
                            dir="ltr"
                            className="bidi-ltr-isolate font-mono-tabular text-emerald-400 whitespace-nowrap"
                          >
                            {formatCentimesFr(item.lineTotalCentimes)} DZD
                          </bdi>
                        ) : (
                          <span className="text-zinc-500 font-normal">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Footer: Small "تعديل" Button at Bottom (ONLY when NOT settled!) + Close */}
        <div className="px-5 py-3.5 border-t border-zinc-800 bg-zinc-950/75 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div>
            {!isSettled && (
              <button
                type="button"
                onClick={() => onEdit(record)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/45 bg-sky-500/10 px-3.5 py-2 text-xs font-bold text-sky-300 hover:bg-sky-500/20 hover:text-white transition-colors"
              >
                <Pencil className="h-3.5 w-3.5" />
                <span>{isAr ? 'تعديل' : 'Modifier'}</span>
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-[#121216] px-4 py-2 text-xs font-semibold text-zinc-200 hover:text-white transition-colors"
          >
            <span>{isAr ? 'إغلاق' : 'Fermer'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
