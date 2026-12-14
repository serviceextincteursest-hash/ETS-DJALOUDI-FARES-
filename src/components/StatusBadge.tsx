import {
  CheckCircle2,
  Clock,
  PackageCheck,
  PhoneCall,
  Truck,
  Wrench,
  AlertCircle,
} from 'lucide-react';
import React from 'react';
import { ORDER_STATUS_SEQUENCE, STATUS_LABELS, type Lang, type OrderStatus } from '../i18n';

export const StatusLabel: React.FC<{ status: OrderStatus; lang: Lang }> = ({ status, lang }) => {
  const iconMap: Record<OrderStatus, React.ReactNode> = {
    awaiting_confirmation: <PhoneCall className="h-3.5 w-3.5 text-amber-400 shrink-0" />,
    awaiting_collection: <Truck className="h-3.5 w-3.5 text-sky-400 shrink-0" />,
    collected: <PackageCheck className="h-3.5 w-3.5 text-indigo-400 shrink-0" />,
    in_maintenance: <Wrench className="h-3.5 w-3.5 text-red-400 shrink-0" />,
    maintenance_completed: <Clock className="h-3.5 w-3.5 text-emerald-400 shrink-0" />,
    delivered: <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />,
  };

  const colorMap: Record<OrderStatus, string> = {
    awaiting_confirmation: 'text-amber-300',
    awaiting_collection: 'text-sky-300',
    collected: 'text-indigo-300',
    in_maintenance: 'text-red-300',
    maintenance_completed: 'text-emerald-300',
    delivered: 'text-emerald-400',
  };

  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${colorMap[status]}`}>
      {iconMap[status]}
      <span>{STATUS_LABELS[status][lang]}</span>
    </span>
  );
};

export const PaymentStatusText: React.FC<{ status: 'paid' | 'unpaid'; lang: Lang }> = ({
  status,
  lang,
}) => {
  if (status === 'paid') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400">
        <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
        <span>{lang === 'ar' ? 'تم الدفع' : 'Payé'}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-400">
      <AlertCircle className="h-4 w-4 shrink-0 text-red-500" />
      <span>{lang === 'ar' ? 'لم يتم الدفع' : 'Non payé'}</span>
    </span>
  );
};

export interface WorkflowStageStep {
  id: string;
  labelAr: string;
  labelFr: string;
  state: 'completed' | 'active' | 'pending' | 'warning';
}

export const WorkflowStageRail: React.FC<{
  steps: WorkflowStageStep[];
  lang: Lang;
  compact?: boolean;
  className?: string;
}> = ({ steps, lang, compact = false, className = '' }) => {
  const total = steps.length;
  if (total === 0) return null;

  const activeIndex = steps.findIndex((s) => s.state === 'active' || s.state === 'warning');
  const lastCompletedIndex = (() => {
    let last = -1;
    for (let i = 0; i < total; i++) {
      if (steps[i].state === 'completed') last = i;
    }
    return last;
  })();

  const currentIdx =
    activeIndex !== -1 ? activeIndex : lastCompletedIndex !== -1 ? lastCompletedIndex : 0;
  const allCompleted = steps.every((s) => s.state === 'completed');
  const pct =
    total <= 1 ? 100 : allCompleted ? 100 : Math.max(0, Math.min(100, (currentIdx / (total - 1)) * 100));
  const currentStep = steps[currentIdx] ?? steps[0];
  const isWarning = currentStep?.state === 'warning';

  return (
    <div className={`space-y-2.5 ${className}`}>
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono-tabular font-bold text-zinc-400 shrink-0">
            {String(currentIdx + 1).padStart(2, '0')}/{String(total).padStart(2, '0')}
          </span>
          <span
            className={`font-semibold truncate ${
              isWarning
                ? 'text-red-400'
                : allCompleted
                ? 'text-emerald-400'
                : 'text-zinc-200'
            }`}
          >
            {lang === 'ar' ? currentStep.labelAr : currentStep.labelFr}
          </span>
        </div>
        <span
          className={`font-mono-tabular font-semibold shrink-0 ${
            allCompleted ? 'text-emerald-400' : isWarning ? 'text-red-400' : 'text-zinc-400'
          }`}
        >
          {Math.round(pct)}%
        </span>
      </div>

      {/* Animated Track + Stage Nodes */}
      <div className="relative flex items-center justify-between">
        <div
          aria-hidden="true"
          className="absolute start-3 end-3 top-1/2 -translate-y-1/2 h-1 rounded-full bg-zinc-800 overflow-hidden"
        >
          <div
            className={`h-full rounded-full transition-[width,background-color] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
              isWarning
                ? 'bg-red-500'
                : allCompleted
                ? 'bg-emerald-500'
                : 'bg-gradient-to-l from-red-500 to-emerald-500'
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>

        {steps.map((st, idx) => {
          const done = st.state === 'completed';
          const active = st.state === 'active';
          const warn = st.state === 'warning';
          return (
            <div
              key={st.id}
              title={lang === 'ar' ? st.labelAr : st.labelFr}
              className={`relative z-10 flex items-center justify-center rounded-lg border font-mono-tabular font-bold transition-all duration-300 ease-out motion-reduce:transition-none ${
                compact ? 'h-6 w-6 text-[11px]' : 'h-7 w-7 text-xs'
              } ${
                warn
                  ? 'border-red-500 bg-red-600 text-white scale-110 shadow-sm shadow-red-950/50'
                  : active
                  ? 'border-red-500 bg-red-600 text-white scale-110 shadow-sm shadow-red-950/50'
                  : done
                  ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-400'
                  : 'border-zinc-800 bg-[#121216] text-zinc-500'
              }`}
            >
              {idx + 1}
            </div>
          );
        })}
      </div>

      {/* Labels row on sm+ viewports */}
      <div
        className="hidden sm:grid gap-1 text-center"
        style={{ gridTemplateColumns: `repeat(${total}, minmax(0, 1fr))` }}
      >
        {steps.map((st) => {
          const done = st.state === 'completed';
          const active = st.state === 'active';
          const warn = st.state === 'warning';
          return (
            <div
              key={`${st.id}-lbl`}
              className={`text-[10px] leading-tight truncate px-0.5 transition-colors duration-300 ${
                warn
                  ? 'text-red-400 font-bold'
                  : active
                  ? 'text-white font-bold'
                  : done
                  ? 'text-emerald-400 font-medium'
                  : 'text-zinc-500'
              }`}
            >
              {lang === 'ar' ? st.labelAr : st.labelFr}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const OrderStatusStepper: React.FC<{ currentStatus: OrderStatus; lang: Lang }> = ({
  currentStatus,
  lang,
}) => {
  const currentIdx = ORDER_STATUS_SEQUENCE.indexOf(currentStatus);

  return (
    <div className="space-y-3">
      {ORDER_STATUS_SEQUENCE.map((step, index) => {
        const isCompleted = index < currentIdx || (currentStatus === 'delivered' && index === 5);
        const isCurrent = index === currentIdx && currentStatus !== 'delivered';

        return (
          <div key={step} className="flex items-start gap-3">
            <div className="flex flex-col items-center">
              <div
                className={`flex h-7 w-7 items-center justify-center rounded-lg border text-xs font-mono-tabular font-semibold transition-all duration-300 ease-out motion-reduce:transition-none ${
                  isCompleted
                    ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-400'
                    : isCurrent
                    ? 'border-red-500 bg-red-600 text-white scale-105 shadow-sm shadow-red-950/50'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-500'
                }`}
              >
                {index + 1}
              </div>
              {index < ORDER_STATUS_SEQUENCE.length - 1 && (
                <div
                  className={`mt-1 h-4 w-px transition-colors duration-500 ease-out motion-reduce:transition-none ${
                    index < currentIdx ? 'bg-emerald-500/70' : 'bg-zinc-800'
                  }`}
                />
              )}
            </div>
            <div className="pt-1 flex-1 flex items-center justify-between gap-2">
              <span
                className={`text-sm transition-colors duration-300 ${
                  isCompleted
                    ? 'text-zinc-200 font-medium'
                    : isCurrent
                    ? 'text-white font-semibold'
                    : 'text-zinc-500'
                }`}
              >
                {STATUS_LABELS[step][lang]}
              </span>
              {isCurrent && (
                <span className="text-[11px] font-medium text-red-400">
                  {lang === 'ar' ? 'المرحلة الحالية' : 'En cours'}
                </span>
              )}
              {isCompleted && (
                <span className="text-[11px] font-medium text-emerald-400">
                  {lang === 'ar' ? 'مكتمل' : 'Validé'}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
};
