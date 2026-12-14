import { ChevronLeft, ChevronRight } from 'lucide-react';
import React from 'react';
import type { Lang } from '../i18n';
import type { PaginationMeta } from '../lib/api';

interface PaginationControlsProps {
  pagination: PaginationMeta;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: 20 | 50 | 100) => void;
  lang: Lang;
  disabled?: boolean;
}

const PAGE_SIZE_OPTIONS: ReadonlyArray<20 | 50 | 100> = [20, 50, 100];

export const PaginationControls: React.FC<PaginationControlsProps> = ({
  pagination,
  onPageChange,
  onPageSizeChange,
  lang,
  disabled = false,
}) => {
  const { page, pageSize, total, totalPages } = pagination;
  if (total === 0) return null;

  const startItem = (page - 1) * pageSize + 1;
  const endItem = Math.min(total, page * pageSize);

  return (
    <div className="rounded-2xl border border-zinc-800 bg-[#121216] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-3 text-zinc-400">
        <span className="font-mono-tabular">
          {lang === 'ar'
            ? `عرض ${startItem}–${endItem} من أصل ${total}`
            : `Affichage ${startItem}–${endItem} sur ${total}`}
        </span>

        <label className="inline-flex items-center gap-2">
          <span>{lang === 'ar' ? 'عدد السجلات:' : 'Par page :'}</span>
          <select
            value={pageSize}
            disabled={disabled}
            onChange={(e) => onPageSizeChange(Number(e.target.value) as 20 | 50 | 100)}
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[34px] disabled:opacity-50"
          >
            {PAGE_SIZE_OPTIONS.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={disabled || page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
          className="inline-flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 disabled:pointer-events-none min-h-[36px]"
        >
          {lang === 'ar' ? (
            <ChevronRight className="h-3.5 w-3.5" />
          ) : (
            <ChevronLeft className="h-3.5 w-3.5" />
          )}
          <span>{lang === 'ar' ? 'السابق' : 'Précédent'}</span>
        </button>

        <span className="px-2 font-mono-tabular font-semibold text-white">
          {page} / {totalPages}
        </span>

        <button
          type="button"
          disabled={disabled || page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          className="inline-flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 disabled:pointer-events-none min-h-[36px]"
        >
          <span>{lang === 'ar' ? 'التالي' : 'Suivant'}</span>
          {lang === 'ar' ? (
            <ChevronLeft className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
        </button>
      </div>
    </div>
  );
};
