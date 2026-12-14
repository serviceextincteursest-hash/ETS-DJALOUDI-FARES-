export interface WilayaInfo {
  code: string;
  nameAr: string;
  nameFr: string;
  isEasternPrimary: boolean;
  estimatedDaysAr: string;
  estimatedDaysFr: string;
  distanceNoteAr: string;
  distanceNoteFr: string;
}

export const CONSTANTINE_WILAYA_CODE = '25';

// 7 officially approved wilayas currently covered
export const WILAYAS: WilayaInfo[] = [
  {
    code: '25',
    nameAr: '25 - قسنطينة',
    nameFr: '25 - Constantine',
    isEasternPrimary: true,
    estimatedDaysAr: '24 إلى 48 ساعة (مقر الشركة)',
    estimatedDaysFr: '24 à 48 heures (Siège social)',
    distanceNoteAr: 'داخل ولاية قسنطينة — لا يوجد حد أدنى لعدد القارورات',
    distanceNoteFr: 'Wilaya de Constantine — Aucun minimum de bouteilles requis',
  },
  {
    code: '18',
    nameAr: '18 - جيجل',
    nameFr: '18 - Jijel',
    isEasternPrimary: true,
    estimatedDaysAr: '72 ساعة',
    estimatedDaysFr: '72 heures',
    distanceNoteAr: 'الشرق الجزائري — الحد الأدنى 25 قارورة',
    distanceNoteFr: 'Est Algérien — Minimum 25 extincteurs',
  },
  {
    code: '04',
    nameAr: '04 - أم البواقي',
    nameFr: '04 - Oum El Bouaghi',
    isEasternPrimary: true,
    estimatedDaysAr: '48 إلى 72 ساعة',
    estimatedDaysFr: '48 à 72 heures',
    distanceNoteAr: 'الشرق الجزائري — الحد الأدنى 25 قارورة',
    distanceNoteFr: 'Est Algérien — Minimum 25 extincteurs',
  },
  {
    code: '21',
    nameAr: '21 - سكيكدة',
    nameFr: '21 - Skikda',
    isEasternPrimary: true,
    estimatedDaysAr: '48 إلى 72 ساعة',
    estimatedDaysFr: '48 à 72 heures',
    distanceNoteAr: 'الشرق الجزائري — الحد الأدنى 25 قارورة',
    distanceNoteFr: 'Est Algérien — Minimum 25 extincteurs',
  },
  {
    code: '23',
    nameAr: '23 - عنابة',
    nameFr: '23 - Annaba',
    isEasternPrimary: true,
    estimatedDaysAr: '72 ساعة',
    estimatedDaysFr: '72 heures',
    distanceNoteAr: 'الشرق الجزائري — الحد الأدنى 25 قارورة',
    distanceNoteFr: 'Est Algérien — Minimum 25 extincteurs',
  },
  {
    code: '24',
    nameAr: '24 - قالمة',
    nameFr: '24 - Guelma',
    isEasternPrimary: true,
    estimatedDaysAr: '48 إلى 72 ساعة',
    estimatedDaysFr: '48 à 72 heures',
    distanceNoteAr: 'الشرق الجزائري — الحد الأدنى 25 قارورة',
    distanceNoteFr: 'Est Algérien — Minimum 25 extincteurs',
  },
  {
    code: '43',
    nameAr: '43 - ميلة',
    nameFr: '43 - Mila',
    isEasternPrimary: true,
    estimatedDaysAr: '48 ساعة',
    estimatedDaysFr: '48 heures',
    distanceNoteAr: 'قريبة من مقر قسنطينة — الحد الأدنى 25 قارورة',
    distanceNoteFr: 'Proche de Constantine — Minimum 25 extincteurs',
  },
];

export function findWilaya(codeOrName: string): WilayaInfo | undefined {
  return WILAYAS.find(
    (w) => w.code === codeOrName || w.nameAr === codeOrName || w.nameFr === codeOrName
  );
}

export function isConstantineWilaya(codeOrName: string): boolean {
  const found = findWilaya(codeOrName);
  return found ? found.code === CONSTANTINE_WILAYA_CODE : codeOrName === CONSTANTINE_WILAYA_CODE;
}
