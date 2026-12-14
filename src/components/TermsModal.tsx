import React, { useEffect, useRef } from 'react';
import type { Lang } from '../i18n';
import { BrandLogoMark } from './BrandLockup';

interface TermsModalProps {
  lang: Lang;
  onClose: () => void;
}

const TERMS_CONTENT = {
  ar: {
    title: 'شروط الاستخدام وضمانات الخدمة',
    brand: 'ETS DJALOUDI FARES',
    intro: 'مرحباً بكم في منصتنا الرقمية. باستخدامكم للمنصة، فإنكم توافقون على الشروط التالية:',
    items: [
      {
        title: '1. نطاق الخدمة',
        body: 'تختص المنصة بتنظيم ومتابعة خدمات فحص وصيانة معدات مكافحة الحرائق وإدارة ملفات المؤسسات والعمليات المرتبطة بها.',
      },
      {
        title: '2. التغطية الجغرافية',
        body: 'تتوفر خدماتنا حالياً في الولايات التالية فقط: قسنطينة، جيجل، أم البواقي، سكيكدة، عنابة، قالمة وميلة.',
      },
      {
        title: '3. الحسابات والمعلومات',
        body: 'يلتزم المستخدم بتقديم معلومات صحيحة، والمحافظة على سرية بيانات الدخول وعدم مشاركتها مع الغير.',
      },
      {
        title: '4. دقة السجلات',
        body: 'تُسجّل العمليات والمعلومات وفق البيانات المتوفرة لدى المؤسسة، مع ضرورة التحقق من المعلومات الفنية عند الحاجة.',
      },
      {
        title: '5. حماية البيانات',
        body: 'نلتزم باتخاذ التدابير المناسبة للحفاظ على سرية بيانات المؤسسات والمستخدمين، وعدم إتاحتها لغير المخولين.',
      },
      {
        title: '6. توفر الخدمة',
        body: 'نسعى إلى ضمان استقرار المنصة واستمرارية خدماتها، مع إمكانية حدوث توقفات مؤقتة لأسباب تقنية أو لأعمال الصيانة.',
      },
      {
        title: '7. الاستخدام المسؤول',
        body: 'يُمنع إساءة استخدام المنصة أو محاولة الوصول غير المصرح به إلى بياناتها ووظائفها.',
      },
      {
        title: '8. التحديثات',
        body: 'تحتفظ إدارة المنصة بحق تحسين وتطوير الخدمات والوظائف بما يخدم جودة الأداء.',
      },
    ],
    footerBrand: 'ETS DJALOUDI FARES · service extincteurs est',
    footerTagline: 'الاحترافية في الخدمة، والدقة في المتابعة، والثقة في التعامل.',
    closeBtn: 'إغلاق',
  },
  fr: {
    title: 'Conditions d’utilisation et garanties de service',
    brand: 'ETS DJALOUDI FARES',
    intro:
      'Bienvenue sur notre plateforme numérique. En utilisant la plateforme, vous acceptez les conditions suivantes :',
    items: [
      {
        title: '1. Périmètre du service',
        body: 'La plateforme est dédiée à l’organisation et au suivi des services d’inspection et de maintenance des équipements de lutte contre l’incendie ainsi qu’à la gestion des dossiers des établissements et des opérations associées.',
      },
      {
        title: '2. Couverture géographique',
        body: 'Nos services sont actuellement disponibles uniquement dans les wilayas suivantes : Constantine, Jijel, Oum El Bouaghi, Skikda, Annaba, Guelma et Mila.',
      },
      {
        title: '3. Comptes et informations',
        body: 'L’utilisateur s’engage à fournir des informations exactes, à préserver la confidentialité de ses identifiants de connexion et à ne pas les partager avec des tiers.',
      },
      {
        title: '4. Exactitude des dossiers',
        body: 'Les opérations et informations sont enregistrées selon les données disponibles auprès de l’établissement, avec vérification des informations techniques si nécessaire.',
      },
      {
        title: '5. Protection des données',
        body: 'Nous nous engageons à prendre les mesures appropriées pour préserver la confidentialité des données des établissements et des utilisateurs et ne pas les rendre accessibles aux personnes non autorisées.',
      },
      {
        title: '6. Disponibilité du service',
        body: 'Nous veillons à assurer la stabilité de la plateforme et la continuité de ses services, avec possibilité d’interruptions temporaires pour des raisons techniques ou de maintenance.',
      },
      {
        title: '7. Utilisation responsable',
        body: 'Il est interdit de faire un usage abusif de la plateforme ou de tenter un accès non autorisé à ses données et fonctionnalités.',
      },
      {
        title: '8. Mises à jour',
        body: 'La direction de la plateforme se réserve le droit d’améliorer et de développer les services et fonctionnalités afin d’optimiser la qualité de performance.',
      },
    ],
    footerBrand: 'ETS DJALOUDI FARES · service extincteurs est',
    footerTagline: 'Professionnalisme dans le service, précision dans le suivi et confiance dans les échanges.',
    closeBtn: 'Fermer',
  },
} as const;

export const TermsModal: React.FC<TermsModalProps> = ({ lang, onClose }) => {
  const c = TERMS_CONTENT[lang];
  const scrollBodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="terms-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-3 sm:p-4 touch-none overscroll-none"
    >
      <div className="animate-surface-in w-full max-w-2xl rounded-2xl border border-zinc-800 bg-[#121216] shadow-2xl flex flex-col max-h-[86dvh] overflow-hidden">
        <div className="flex items-center gap-3 border-b border-zinc-800 px-5 sm:px-6 py-4 shrink-0 touch-none select-none">
          <BrandLogoMark size="sm" showLabel />
          <div className="min-w-0">
            <h3 id="terms-modal-title" className="text-base sm:text-lg font-bold text-white leading-snug">
              {c.title}
            </h3>
            <p dir="ltr" className="text-xs font-semibold text-red-500 tracking-wide text-start">{c.brand}</p>
          </div>
        </div>

        <div
          ref={scrollBodyRef}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain touch-pan-y [-webkit-overflow-scrolling:touch] px-5 sm:px-6 py-5 space-y-4"
        >
          <p className="text-sm text-zinc-200 leading-relaxed font-medium">{c.intro}</p>

          <div className="space-y-3">
            {c.items.map((item) => (
              <div
                key={item.title}
                className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-4 space-y-1.5"
              >
                <h4 className="text-sm font-bold text-white">{item.title}</h4>
                <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">{item.body}</p>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 text-center space-y-1">
            <div className="text-xs font-bold tracking-wider text-red-500">{c.footerBrand}</div>
            <p className="text-xs sm:text-sm font-medium text-zinc-200">{c.footerTagline}</p>
          </div>
        </div>

        <div className="border-t border-zinc-800 px-5 sm:px-6 py-3.5 flex justify-end shrink-0 touch-none">
          <button
            type="button"
            onClick={onClose}
            className="w-full sm:w-auto rounded-xl bg-red-600 px-6 py-2.5 text-sm font-semibold text-white hover:bg-red-700 min-h-[44px]"
          >
            {c.closeBtn}
          </button>
        </div>
      </div>
    </div>
  );
};
