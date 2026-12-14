import {
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  HardHat,
  Mail,
  PackagePlus,
  Play,
  RotateCcw,
  Trash2,
  Truck,
  Wrench,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ORDER_STATUS_SEQUENCE,
  STATUS_LABELS,
  translations,
  type Lang,
  type OrderStatus,
  type WilayaClientInfo,
} from '../i18n';
import {
  apiFetch,
  createClientError,
  getSafeErrorMessage,
  isValidBusinessPhone,
  normalizeAlgerianPhone,
  sanitizeDigitsOnly,
} from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import { OrderedStagePanel } from '../lib/stageMotion';
import { BidiText } from './BidiText';
import type { TruckOptionRecord } from './AdminTrucksTab';
import { ExpiryDateInput, type ExpiryDateValidationState } from './ExpiryDateInput';
import { SuccessNoticeBanner } from './SuccessNoticeBanner';

const TEST_WIZARD_STEP_ORDER = [1, 2, 3, 4, 5] as const;

interface EmployeeOption {
  id: string;
  full_name: string;
  is_active: number;
}

interface CatalogItem {
  code: string;
  name_ar: string;
  name_fr: string;
  unit_price_dzd: number;
  is_active: number;
}

interface SimMaintenanceOrder {
  id: string;
  serial_number: string;
  approximate_count: number;
  actual_count: number | null;
  status: OrderStatus;
  payment_status: 'paid' | 'unpaid';
  amount_dzd: number | null;
  assigned_employee_id: string | null;
  assigned_employee_name: string | null;
  truck_number: string | null;
  periodic_due_date: string | null;
}

type CylinderDeliveryProgress = 'preparing' | 'out_for_delivery' | 'delivered' | 'delivery_failed';

interface SimCylinderOrder {
  id: string;
  serial_number: string;
  status: 'pending' | 'confirmed' | 'rejected';
  delivery_status: 'not_delivered' | 'delivered';
  delivery_progress: CylinderDeliveryProgress;
  delivery_note: string | null;
  delivery_worker_id: string | null;
  delivery_worker_name: string | null;
  payment_status: 'paid' | 'unpaid';
  total_quantity: number;
  total_amount_dzd: number;
  updated_at: string;
}

interface SimEventLog {
  id: string;
  time: string;
  actor: 'company' | 'admin' | 'employee';
  textAr: string;
  textFr: string;
}

export type TestWizardCloseTarget = 'orders' | 'cylinder_sales' | null;

interface AdminTestWizardModalProps {
  lang: Lang;
  wilayas: WilayaClientInfo[];
  employeeOptions: EmployeeOption[];
  truckOptions: TruckOptionRecord[];
  onClose: (targetTab?: TestWizardCloseTarget) => Promise<void>;
  onDataChanged: () => Promise<void>;
}

const DELIVERY_PROGRESS_LABELS: Record<CylinderDeliveryProgress, { ar: string; fr: string }> = {
  preparing: { ar: 'قيد التجهيز', fr: 'En préparation' },
  out_for_delivery: { ar: 'خرج للتوصيل', fr: 'En cours de livraison' },
  delivered: { ar: 'تم التسليم', fr: 'Livrée' },
  delivery_failed: { ar: 'تعذر التسليم / مؤجلة', fr: 'Livraison reportée' },
};

export const AdminTestWizardModal: React.FC<AdminTestWizardModalProps> = ({
  lang,
  wilayas,
  employeeOptions,
  truckOptions,
  onClose,
  onDataChanged,
}) => {
  const t = translations[lang];
  const currencyLabel = lang === 'ar' ? 'دج' : 'DZD';
  const activeEmployees = employeeOptions.filter((e) => e.is_active === 1);
  const activeTrucks = truckOptions;

  const [testStep, setTestStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [testBusy, setTestBusy] = useState(false);
  const [noticeTick, setNoticeTick] = useState(0);
  const [testError, _setTestError] = useState<string | null>(null);
  const setTestError = useCallback((msg: string | null) => {
    _setTestError(msg);
    if (msg) setNoticeTick((n) => n + 1);
  }, []);
  const [testNotice, _setTestNotice] = useState<string | null>(null);
  const setTestNotice = useCallback((msg: string | null) => {
    _setTestNotice(msg);
    if (msg) setNoticeTick((n) => n + 1);
  }, []);

  // Step 1: Register test company
  const [testRegType, setTestRegType] = useState<'public' | 'private'>('private');
  const [testRegName, setTestRegName] = useState('');
  const [testRegNis, setTestRegNis] = useState('');
  const [testRegManager, setTestRegManager] = useState('');
  const [testRegPhone, setTestRegPhone] = useState('');
  const [testRegPhoneTouched, setTestRegPhoneTouched] = useState(false);
  const [testRegEmail, setTestRegEmail] = useState('');
  const [testRegWilaya, setTestRegWilaya] = useState('25');
  const [testRegTier, setTestRegTier] = useState<'25_plus' | 'under_25'>('25_plus');
  const [testRegAddress, setTestRegAddress] = useState('');

  const [testCreatedCompany, setTestCreatedCompany] = useState<{
    id: string;
    name: string;
    email: string;
    wilayaCode: string;
  } | null>(null);

  // Step 2: Admin approve + Gmail
  const [testApprovedCreds, setTestApprovedCreds] = useState<{
    username: string;
    password: string;
    deliveryMode: string;
    emailStatus: string;
  } | null>(null);

  // Step 3: Isolated Company login
  const [testLoginUser, setTestLoginUser] = useState('');
  const [testLoginPass, setTestLoginPass] = useState('');
  const [testCompanyToken, setTestCompanyToken] = useState<string | null>(null);

  // Step 4: Company portal simulation (Maintenance + New Cylinders)
  const [testApproxCount, setTestApproxCount] = useState('30');
  const [testExpiryDate, setTestExpiryDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 30);
    return d.toISOString().slice(0, 10);
  });
  const [testExpiryValidation, setTestExpiryValidation] = useState<ExpiryDateValidationState>({
    isEmpty: false,
    isComplete: true,
    isValid: true,
    errorMessage: null,
  });
  const [simMaintOrder, setSimMaintOrder] = useState<SimMaintenanceOrder | null>(null);

  const [cylinderServiceEnabled, setCylinderServiceEnabled] = useState(true);
  const [cylinderCatalog, setCylinderCatalog] = useState<CatalogItem[]>([]);
  const [cylinderQuantities, setCylinderQuantities] = useState<Record<string, number>>({});
  const [simCylinderOrder, setSimCylinderOrder] = useState<SimCylinderOrder | null>(null);

  // Step 5: Live Workflow Synchronization controls
  const [selectedWorkerId, setSelectedWorkerId] = useState<string>(activeEmployees[0]?.id ?? '');
  const [selectedTruck, setSelectedTruck] = useState<string>(activeTrucks[0]?.truck_number ?? '');
  const [maintActualCountInput, setMaintActualCountInput] = useState<string>('15');
  const [maintAmountInput, setMaintAmountInput] = useState<string>('45000');
  const [eventLog, setEventLog] = useState<SimEventLog[]>([]);

  const pushLog = (actor: 'company' | 'admin' | 'employee', textAr: string, textFr: string) => {
    const now = new Date();
    const time = now.toTimeString().slice(0, 8);
    setEventLog((prev) => [
      { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, time, actor, textAr, textFr },
      ...prev,
    ]);
  };

  useEffect(() => {
    if (!selectedWorkerId && activeEmployees.length > 0) {
      setSelectedWorkerId(activeEmployees[0].id);
    }
  }, [activeEmployees, selectedWorkerId]);

  useEffect(() => {
    if (!selectedTruck && activeTrucks.length > 0) {
      setSelectedTruck(activeTrucks[0].truck_number);
    }
  }, [activeTrucks, selectedTruck]);

  const logoutCompanySession = async (tokenToClear: string | null) => {
    if (!tokenToClear) return;
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'omit',
      headers: {
        Authorization: `Bearer ${tokenToClear}`,
        'X-Requested-With': 'SEE-Client',
      },
    }).catch(() => {});
  };

  const handleClose = async (targetTab: TestWizardCloseTarget = null) => {
    if (testCompanyToken) {
      await logoutCompanySession(testCompanyToken);
      setTestCompanyToken(null);
    }
    await onClose(targetTab);
  };

  const loadCompanyCylinderCatalog = async (token: string) => {
    try {
      const res = await fetch('/api/company/cylinders/state', {
        credentials: 'omit',
        headers: {
          Authorization: `Bearer ${token}`,
          'X-Requested-With': 'SEE-Client',
        },
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        serviceEnabled?: boolean;
        catalog?: CatalogItem[];
      };
      setCylinderServiceEnabled(data.serviceEnabled !== false);
      const activeItems = (data.catalog ?? []).filter((c) => c.is_active === 1);
      setCylinderCatalog(activeItems);
      if (activeItems.length > 0) {
        setCylinderQuantities({ [activeItems[0].code]: 2 });
      }
    } catch {
      // Ignore catalog preview failure
    }
  };

  // STEP 1: Register test company
  const handleTestStep1Register = async (e: React.FormEvent) => {
    e.preventDefault();
    setTestError(null);
    setTestNotice(null);
    if (!isValidBusinessPhone(testRegPhone)) {
      setTestRegPhoneTouched(true);
      setTestError(t.phoneFormatError);
      return;
    }
    if (testRegWilaya !== '25' && testRegTier !== '25_plus') {
      setTestError(
        lang === 'ar'
          ? 'يجب أن يكون عدد القارورات 25 أو أكثر للمؤسسات خارج ولاية قسنطينة.'
          : '25 extincteurs minimum requis hors Constantine.'
      );
      return;
    }
    setTestBusy(true);
    try {
      const res = await apiFetch<{
        companyId: string;
        companyName: string;
        email: string;
        wilayaCode: string;
      }>('/api/admin/test-companies/register', {
        method: 'POST',
        body: JSON.stringify({
          companyType: testRegType,
          name: testRegName,
          nisNumber: testRegNis,
          managerName: testRegManager,
          phone: normalizeAlgerianPhone(testRegPhone),
          email: testRegEmail,
          wilayaCode: testRegWilaya,
          extinguisherTier: testRegWilaya === '25' ? 'constantine' : testRegTier,
          address: testRegAddress,
        }),
      });
      setTestCreatedCompany({
        id: res.companyId,
        name: res.companyName,
        email: res.email,
        wilayaCode: res.wilayaCode,
      });
      pushLog(
        'company',
        `تسجيل حساب مؤسسة تجريبي: ${res.companyName}`,
        `Inscription du compte test : ${res.companyName}`
      );
      setTestStep(2);
      await onDataChanged();
    } catch (err) {
      setTestError(
        getSafeErrorMessage(err, lang, 'فشل تسجيل الحساب التجريبي', 'Erreur lors de l’inscription')
      );
    } finally {
      setTestBusy(false);
    }
  };

  // STEP 2: Admin Approve + Gmail
  const handleTestStep2ApproveAndSendGmail = async () => {
    if (!testCreatedCompany) return;
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      const res = await apiFetch<{
        credentials?: { username?: string; password?: string };
        emailDelivery?: { deliveryMode?: string; status?: string };
      }>(`/api/admin/company-requests/${testCreatedCompany.id}/approve`, {
        method: 'POST',
      });
      const username = res?.credentials?.username;
      const password = res?.credentials?.password;
      if (!username || !password) {
        throw createClientError(
          'INVALID_SERVER_RESPONSE',
          'تعذر استلام بيانات الدخول الجديدة من الخادم. يرجى المحاولة مجدداً.',
          'Impossible de récupérer les identifiants depuis le serveur.'
        );
      }
      setTestApprovedCreds({
        username,
        password,
        deliveryMode: res.emailDelivery?.deliveryMode || 'log',
        emailStatus: res.emailDelivery?.status || 'sent',
      });
      pushLog(
        'admin',
        `قبول الحساب وتوليد بيانات الدخول (${username})`,
        `Compte approuvé et identifiants générés (${username})`
      );
      await onDataChanged();
    } catch (err) {
      setTestError(
        getSafeErrorMessage(err, lang, 'تعذر تفعيل الحساب', 'Erreur lors de l’activation')
      );
    } finally {
      setTestBusy(false);
    }
  };

  // STEP 3: Company Login
  const handleTestStep3CompanyLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setTestError(null);
    setTestNotice(null);
    if (!testLoginUser.trim() || !testLoginPass) {
      setTestError(
        lang === 'ar'
          ? 'يرجى إدخال اسم المستخدم وكلمة المرور المرسلة إلى Gmail.'
          : 'Veuillez saisir les identifiants reçus par Gmail.'
      );
      return;
    }
    setTestBusy(true);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'omit',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'SEE-Client',
        },
        body: JSON.stringify({
          username: testLoginUser.trim(),
          password: testLoginPass,
          expectedRole: 'company',
        }),
      });
      const data = (await res.json()) as {
        token?: string;
        messageAr?: string;
        messageFr?: string;
      };
      if (!res.ok || !data.token) {
        throw {
          messageAr: data.messageAr || 'بيانات الدخول غير صحيحة.',
          messageFr: data.messageFr || 'Identifiants invalides.',
        };
      }
      setTestCompanyToken(data.token);
      const defaultCount = testCreatedCompany?.wilayaCode === '25' ? '15' : '30';
      setTestApproxCount(defaultCount);
      setMaintActualCountInput(defaultCount);
      await loadCompanyCylinderCatalog(data.token);
      pushLog(
        'company',
        'تسجيل دخول المؤسسة بنجاح في جلسة معزولة',
        'Connexion entreprise réussie (session isolée)'
      );
      setTestStep(4);
    } catch (err) {
      setTestError(
        getSafeErrorMessage(err, lang, 'فشل تسجيل الدخول', 'Échec de connexion')
      );
    } finally {
      setTestBusy(false);
    }
  };

  // STEP 4A: Submit Maintenance Order as Company
  const handleCreateMaintenanceOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testCompanyToken) return;
    setTestError(null);
    setTestNotice(null);
    const count = Number(testApproxCount);
    if (!Number.isInteger(count) || count < 1) {
      setTestError(lang === 'ar' ? 'يرجى إدخال عدد صحيح.' : 'Nombre invalide.');
      return;
    }
    if (testCreatedCompany && testCreatedCompany.wilayaCode !== '25' && count < 25) {
      setTestError(
        lang === 'ar'
          ? 'خارج قسنطينة يشترط 25 قارورة فأكثر.'
          : 'Minimum 25 extincteurs requis hors Constantine.'
      );
      return;
    }
    if (!testExpiryDate || !testExpiryValidation.isValid) {
      setTestError(
        testExpiryValidation.errorMessage ||
          (lang === 'ar'
            ? 'يرجى كتابة يوم انتهاء الصلاحية بصيغة يوم / شهر / سنة.'
            : 'Veuillez saisir la date d’expiration au format Jour / Mois / Année.')
      );
      return;
    }
    setTestBusy(true);
    try {
      const res = await fetch('/api/company/orders', {
        method: 'POST',
        credentials: 'omit',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testCompanyToken}`,
          'X-Requested-With': 'SEE-Client',
        },
        body: JSON.stringify({
          approximateCount: count,
          nearestExpiryDate: testExpiryDate,
        }),
      });
      const data = (await res.json()) as {
        order?: {
          id: string;
          serial_number: string;
          approximate_count: number;
          status: OrderStatus;
          payment_status: 'paid' | 'unpaid';
        };
        messageAr?: string;
        messageFr?: string;
      };
      if (!res.ok || !data.order) {
        throw {
          messageAr: data.messageAr || 'تعذر إنشاء طلب الصيانة التجريبي.',
          messageFr: data.messageFr || 'Erreur création demande.',
        };
      }
      setSimMaintOrder({
        id: data.order.id,
        serial_number: data.order.serial_number,
        approximate_count: data.order.approximate_count,
        actual_count: null,
        status: data.order.status,
        payment_status: data.order.payment_status,
        amount_dzd: null,
        assigned_employee_id: null,
        assigned_employee_name: null,
        truck_number: null,
        periodic_due_date: null,
      });
      setMaintActualCountInput(String(data.order.approximate_count));
      pushLog(
        'company',
        `تقديم طلب صيانة جديد (${data.order.serial_number} · ${data.order.approximate_count} قارورة)`,
        `Demande de maintenance créée (${data.order.serial_number} · ${data.order.approximate_count})`
      );
      await onDataChanged();
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang));
    } finally {
      setTestBusy(false);
    }
  };

  // STEP 4A-Cancel: Company discreet cancel before confirmation
  const handleCompanyCancelMaintenance = async () => {
    if (!testCompanyToken || !simMaintOrder) return;
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      const res = await fetch(`/api/company/orders/${simMaintOrder.id}/cancel`, {
        method: 'POST',
        credentials: 'omit',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testCompanyToken}`,
          'X-Requested-With': 'SEE-Client',
        },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { messageAr?: string; messageFr?: string };
      if (!res.ok) {
        throw {
          messageAr: data.messageAr || 'تعذر إلغاء طلب الصيانة.',
          messageFr: data.messageFr || 'Annulation impossible.',
        };
      }
      const serial = simMaintOrder.serial_number;
      setSimMaintOrder(null);
      setTestNotice(
        lang === 'ar'
          ? `تمت محاكاة إلغاء الزبون قبل التأكيد بنجاح (${serial}). يمكنك إنشاء طلب صيانة جديد.`
          : `Annulation client avant confirmation réussie (${serial}).`
      );
      pushLog(
        'company',
        `إلغاء طلب الصيانة قبل تأكيد الإدارة (${serial})`,
        `Annulation demande de maintenance avant confirmation (${serial})`
      );
      await onDataChanged();
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang));
    } finally {
      setTestBusy(false);
    }
  };

  // STEP 4B: Submit New Cylinder Order as Company
  const selectedCylinderItems = cylinderCatalog
    .map((c) => ({ code: c.code, quantity: cylinderQuantities[c.code] ?? 0, price: c.unit_price_dzd }))
    .filter((i) => i.quantity > 0);
  const selectedCylinderTotal = selectedCylinderItems.reduce(
    (sum, i) => sum + i.quantity * i.price,
    0
  );

  const handleCreateCylinderOrder = async () => {
    if (!testCompanyToken) return;
    if (selectedCylinderItems.length === 0) {
      setTestError(
        lang === 'ar'
          ? 'يرجى تحديد كمية قارورة واحدة على الأقل من الكتالوج.'
          : 'Veuillez sélectionner au moins une quantité dans le catalogue.'
      );
      return;
    }
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      const res = await fetch('/api/company/cylinders/orders', {
        method: 'POST',
        credentials: 'omit',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testCompanyToken}`,
          'X-Requested-With': 'SEE-Client',
        },
        body: JSON.stringify({
          items: selectedCylinderItems.map((i) => ({ code: i.code, quantity: i.quantity })),
        }),
      });
      const data = (await res.json()) as {
        order?: {
          id: string;
          serial_number: string;
          status: 'pending' | 'confirmed' | 'rejected';
          delivery_status: 'not_delivered' | 'delivered';
          delivery_progress?: CylinderDeliveryProgress;
          payment_status: 'paid' | 'unpaid';
          total_quantity: number;
          total_amount_dzd: number;
          updated_at: string;
        };
        messageAr?: string;
        messageFr?: string;
      };
      if (!res.ok || !data.order) {
        throw {
          messageAr: data.messageAr || 'تعذر إنشاء طلبية القارورات الجديدة.',
          messageFr: data.messageFr || 'Erreur création commande extincteurs neufs.',
        };
      }
      setSimCylinderOrder({
        id: data.order.id,
        serial_number: data.order.serial_number,
        status: data.order.status,
        delivery_status: data.order.delivery_status,
        delivery_progress: data.order.delivery_progress ?? 'preparing',
        delivery_note: null,
        delivery_worker_id: null,
        delivery_worker_name: null,
        payment_status: data.order.payment_status,
        total_quantity: data.order.total_quantity,
        total_amount_dzd: data.order.total_amount_dzd,
        updated_at: data.order.updated_at,
      });
      pushLog(
        'company',
        `تقديم طلبية قارورات جديدة (${data.order.serial_number} · ${data.order.total_quantity} قارورة · ${data.order.total_amount_dzd.toLocaleString()} دج)`,
        `Commande extincteurs neufs créée (${data.order.serial_number} · ${data.order.total_quantity} · ${data.order.total_amount_dzd.toLocaleString()} DZD)`
      );
      await onDataChanged();
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang));
    } finally {
      setTestBusy(false);
    }
  };

  // STEP 4B-Cancel: Company discreet cancel cylinder order before confirmation
  const handleCompanyCancelCylinder = async () => {
    if (!testCompanyToken || !simCylinderOrder) return;
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      const res = await fetch(`/api/company/cylinders/orders/${simCylinderOrder.id}/cancel`, {
        method: 'POST',
        credentials: 'omit',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${testCompanyToken}`,
          'X-Requested-With': 'SEE-Client',
        },
        body: JSON.stringify({}),
      });
      const data = (await res.json()) as { messageAr?: string; messageFr?: string };
      if (!res.ok) {
        throw {
          messageAr: data.messageAr || 'تعذر إلغاء طلبية القارورات.',
          messageFr: data.messageFr || 'Annulation impossible.',
        };
      }
      const serial = simCylinderOrder.serial_number;
      setSimCylinderOrder(null);
      setTestNotice(
        lang === 'ar'
          ? `تمت محاكاة إلغاء طلبية القارورات قبل التأكيد بنجاح (${serial}).`
          : `Annulation commande neufs avant confirmation réussie (${serial}).`
      );
      pushLog(
        'company',
        `إلغاء طلبية القارورات قبل تأكيد الإدارة (${serial})`,
        `Annulation commande neufs avant confirmation (${serial})`
      );
      await onDataChanged();
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang));
    } finally {
      setTestBusy(false);
    }
  };

  const handleProceedToStep5 = async () => {
    if (!simMaintOrder && !simCylinderOrder) {
      setTestError(
        lang === 'ar'
          ? 'أنشئ طلب صيانة أو طلبية قارورات جديدة (أو كليهما) أولاً للمتابعة.'
          : 'Créez une demande de maintenance ou une commande d’extincteurs neufs (ou les deux) pour continuer.'
      );
      return;
    }
    setTestError(null);
    setTestNotice(null);
    if (testCompanyToken) {
      await logoutCompanySession(testCompanyToken);
      setTestCompanyToken(null);
    }
    setTestStep(5);
  };

  // ==========================================================
  // STEP 5: LIVE WORKFLOW SYNCHRONIZATION ACTIONS (ADMIN + WORKER)
  // ==========================================================

  const getWorkerName = (id: string | null) =>
    employeeOptions.find((e) => e.id === id)?.full_name ?? null;

  const handleAssignMaintenance = async (order: SimMaintenanceOrder) => {
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      const empId = selectedWorkerId || null;
      const truck = selectedTruck || null;
      await apiFetch(`/api/admin/orders/${order.id}/assign`, {
        method: 'PATCH',
        body: JSON.stringify({
          assignedEmployeeId: empId,
          truckNumber: truck,
        }),
      });
      const workerName = getWorkerName(empId);
      setSimMaintOrder((prev) =>
        prev
          ? {
              ...prev,
              assigned_employee_id: empId,
              assigned_employee_name: workerName,
              truck_number: truck,
            }
          : prev
      );
      pushLog(
        'admin',
        `إسناد أمر الصيانة (${order.serial_number}) إلى ${workerName || 'بدون عامل'}${
          truck ? ` · شاحنة ${truck}` : ''
        } (إشعار فوري للعامل)`,
        `Maintenance (${order.serial_number}) assignée à ${workerName || 'aucun'}${
          truck ? ` · camion ${truck}` : ''
        }`
      );
      await onDataChanged();
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang, 'تعذر الإسناد', 'Erreur d’assignation'));
    } finally {
      setTestBusy(false);
    }
  };

  const handleAdvanceMaintenanceStatus = async (
    order: SimMaintenanceOrder,
    targetStatus: OrderStatus,
    isUndo = false
  ) => {
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      const payload: Record<string, unknown> = {
        newStatus: targetStatus,
        isUndo,
      };
      if (targetStatus === 'collected' && !isUndo) {
        const parsedActual = Number(maintActualCountInput) || order.approximate_count;
        payload.actualCount = parsedActual;
      }
      if (isUndo) {
        payload.note = lang === 'ar' ? 'تراجع تجريبي من محاكاة النظام' : 'Retour test simulation';
      }
      const res = await apiFetch<{
        order?: {
          status: OrderStatus;
          actual_count: number | null;
          periodic_due_date: string | null;
        };
      }>(`/api/admin/orders/${order.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      const nextActual = res.order?.actual_count ?? order.actual_count;
      const nextPeriodic = res.order?.periodic_due_date ?? order.periodic_due_date;
      setSimMaintOrder((prev) =>
        prev
          ? {
              ...prev,
              status: targetStatus,
              actual_count: nextActual,
              periodic_due_date: nextPeriodic,
            }
          : prev
      );
      const actor: 'admin' | 'employee' =
        targetStatus === 'awaiting_collection' || isUndo ? 'admin' : 'employee';
      pushLog(
        actor,
        `${isUndo ? 'تراجع مرحلة: ' : ''}${STATUS_LABELS[targetStatus].ar} (${order.serial_number})${
          targetStatus === 'collected' && nextActual ? ` · العدد الحقيقي: ${nextActual}` : ''
        }${targetStatus === 'delivered' ? ' · تحوّلت المؤسسة لزبون دائم (+6 أشهر)' : ''}`,
        `${isUndo ? 'Retour : ' : ''}${STATUS_LABELS[targetStatus].fr} (${order.serial_number})`
      );
      await onDataChanged();
      return true;
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang, 'تعذر تحديث الحالة', 'Erreur de mise à jour'));
      return false;
    } finally {
      setTestBusy(false);
    }
  };

  const handleConfirmMaintenancePayment = async (order: SimMaintenanceOrder) => {
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      const amount = Number(maintAmountInput) || 45000;
      await apiFetch(`/api/admin/orders/${order.id}/payment`, {
        method: 'PATCH',
        body: JSON.stringify({
          amountDzd: amount,
          confirmPaid: true,
        }),
      });
      setSimMaintOrder((prev) =>
        prev ? { ...prev, payment_status: 'paid', amount_dzd: amount } : prev
      );
      pushLog(
        'admin',
        `تأكيد دفع فاتورة الصيانة (${amount.toLocaleString()} دج) وإغلاق الطلب (${order.serial_number})`,
        `Paiement maintenance confirmé (${amount.toLocaleString()} DZD) — ${order.serial_number}`
      );
      await onDataChanged();
      return true;
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang, 'تعذر تأكيد الدفع', 'Erreur de confirmation'));
      return false;
    } finally {
      setTestBusy(false);
    }
  };

  const handleAutoRunFullMaintenance = async () => {
    if (!simMaintOrder) return;
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      let current = { ...simMaintOrder };

      // 1. Assign worker/truck if available and still allowed
      const lockIdx = ORDER_STATUS_SEQUENCE.indexOf('in_maintenance');
      if (
        ORDER_STATUS_SEQUENCE.indexOf(current.status) < lockIdx &&
        (selectedWorkerId || selectedTruck) &&
        !current.assigned_employee_id
      ) {
        await apiFetch(`/api/admin/orders/${current.id}/assign`, {
          method: 'PATCH',
          body: JSON.stringify({
            assignedEmployeeId: selectedWorkerId || null,
            truckNumber: selectedTruck || null,
          }),
        });
        current = {
          ...current,
          assigned_employee_id: selectedWorkerId || null,
          assigned_employee_name: getWorkerName(selectedWorkerId || null),
          truck_number: selectedTruck || null,
        };
        setSimMaintOrder(current);
        pushLog(
          'admin',
          `إسناد تلقائي لأمر الصيانة إلى ${current.assigned_employee_name || 'الفريق'}`,
          `Assignation auto maintenance (${current.assigned_employee_name || 'équipe'})`
        );
      }

      // 2. Step sequentially through remaining statuses up to delivered
      const startIdx = ORDER_STATUS_SEQUENCE.indexOf(current.status);
      for (let i = startIdx + 1; i < ORDER_STATUS_SEQUENCE.length; i++) {
        const nextSt = ORDER_STATUS_SEQUENCE[i];
        const body: Record<string, unknown> = { newStatus: nextSt };
        if (nextSt === 'collected') {
          body.actualCount = Number(maintActualCountInput) || current.approximate_count;
        }
        const res = await apiFetch<{
          order?: { actual_count: number | null; periodic_due_date: string | null };
        }>(`/api/admin/orders/${current.id}/status`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        });
        current = {
          ...current,
          status: nextSt,
          actual_count: res.order?.actual_count ?? current.actual_count,
          periodic_due_date: res.order?.periodic_due_date ?? current.periodic_due_date,
        };
        setSimMaintOrder(current);
        pushLog(
          nextSt === 'awaiting_collection' ? 'admin' : 'employee',
          `انتقال متسلسل ← ${STATUS_LABELS[nextSt].ar} (${current.serial_number})`,
          `Transition → ${STATUS_LABELS[nextSt].fr} (${current.serial_number})`
        );
      }

      // 3. Confirm payment
      if (current.payment_status !== 'paid') {
        const amount = Number(maintAmountInput) || 45000;
        await apiFetch(`/api/admin/orders/${current.id}/payment`, {
          method: 'PATCH',
          body: JSON.stringify({ amountDzd: amount, confirmPaid: true }),
        });
        current = { ...current, payment_status: 'paid', amount_dzd: amount };
        setSimMaintOrder(current);
        pushLog(
          'admin',
          `تأكيد الدفع (${amount.toLocaleString()} دج) وإغلاق دورة الصيانة بالكامل`,
          `Paiement confirmé (${amount.toLocaleString()} DZD) — cycle terminé`
        );
      }

      await onDataChanged();
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang, 'فشل التشغيل التلقائي', 'Erreur d’exécution auto'));
    } finally {
      setTestBusy(false);
    }
  };

  // Cylinder Order Actions
  const handleConfirmCylinderOrder = async (order: SimCylinderOrder) => {
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      const res = await apiFetch<{ order?: SimCylinderOrder }>(
        `/api/admin/cylinders/orders/${order.id}/confirm`,
        {
          method: 'POST',
          body: JSON.stringify({ expectedUpdatedAt: order.updated_at }),
        }
      );
      setSimCylinderOrder((prev) =>
        prev
          ? {
              ...prev,
              status: 'confirmed',
              updated_at: res.order?.updated_at ?? prev.updated_at,
            }
          : prev
      );
      pushLog(
        'admin',
        `تأكيد طلبية القارورات الجديدة (${order.serial_number}) مع التحقق من التزامن`,
        `Commande neufs confirmée (${order.serial_number})`
      );
      await onDataChanged();
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang, 'تعذر التأكيد', 'Erreur de confirmation'));
    } finally {
      setTestBusy(false);
    }
  };

  const handleAssignCylinderWorker = async (order: SimCylinderOrder) => {
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      const workerId = selectedWorkerId || null;
      const res = await apiFetch<{ order?: SimCylinderOrder }>(
        `/api/admin/cylinders/orders/${order.id}/worker`,
        {
          method: 'PATCH',
          body: JSON.stringify({ workerId }),
        }
      );
      const workerName = res.order?.delivery_worker_name ?? getWorkerName(workerId);
      setSimCylinderOrder((prev) =>
        prev
          ? {
              ...prev,
              delivery_worker_id: workerId,
              delivery_worker_name: workerName,
              updated_at: res.order?.updated_at ?? prev.updated_at,
            }
          : prev
      );
      pushLog(
        'admin',
        `إسناد توصيل القارورات (${order.serial_number}) للعامل: ${workerName || 'إلغاء الإسناد'} (إشعار بارز فوري بواجهة العامل)`,
        `Livreur assigné (${order.serial_number}) : ${workerName || 'Aucun'}`
      );
      await onDataChanged();
    } catch (err) {
      setTestError(
        getSafeErrorMessage(err, lang, 'تعذر تعيين عامل التوصيل', 'Erreur d’assignation du livreur')
      );
    } finally {
      setTestBusy(false);
    }
  };

  const handleUpdateCylinderDelivery = async (
    order: SimCylinderOrder,
    deliveryProgress: CylinderDeliveryProgress,
    deliveryNote?: string
  ) => {
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      const res = await apiFetch<{ order?: SimCylinderOrder }>(
        `/api/admin/cylinders/orders/${order.id}/delivery`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            deliveryProgress,
            ...(deliveryNote ? { deliveryNote } : {}),
          }),
        }
      );
      setSimCylinderOrder((prev) =>
        prev
          ? {
              ...prev,
              delivery_progress: deliveryProgress,
              delivery_status: deliveryProgress === 'delivered' ? 'delivered' : 'not_delivered',
              delivery_note: deliveryProgress === 'delivery_failed' ? deliveryNote ?? null : null,
              updated_at: res.order?.updated_at ?? prev.updated_at,
            }
          : prev
      );
      pushLog(
        'employee',
        `تحديث توصيل القارورات (${order.serial_number}): ${DELIVERY_PROGRESS_LABELS[deliveryProgress].ar}`,
        `Livraison neufs (${order.serial_number}) : ${DELIVERY_PROGRESS_LABELS[deliveryProgress].fr}`
      );
      await onDataChanged();
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang, 'تعذر تحديث التسليم', 'Erreur de livraison'));
    } finally {
      setTestBusy(false);
    }
  };

  const handleConfirmCylinderPayment = async (order: SimCylinderOrder) => {
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      const res = await apiFetch<{ order?: SimCylinderOrder }>(
        `/api/admin/cylinders/orders/${order.id}/payment`,
        {
          method: 'PATCH',
          body: JSON.stringify({ paymentStatus: 'paid' }),
        }
      );
      setSimCylinderOrder((prev) =>
        prev
          ? {
              ...prev,
              payment_status: 'paid',
              updated_at: res.order?.updated_at ?? prev.updated_at,
            }
          : prev
      );
      pushLog(
        'admin',
        `تأكيد دفع طلبية القارورات (${order.total_amount_dzd.toLocaleString()} دج) وإغلاق البيع (${order.serial_number})`,
        `Paiement neufs confirmé (${order.total_amount_dzd.toLocaleString()} DZD) — ${order.serial_number}`
      );
      await onDataChanged();
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang, 'تعذر تأكيد الدفع', 'Erreur de confirmation'));
    } finally {
      setTestBusy(false);
    }
  };

  const handleAutoRunFullCylinder = async () => {
    if (!simCylinderOrder) return;
    setTestError(null);
    setTestNotice(null);
    setTestBusy(true);
    try {
      let current = { ...simCylinderOrder };

      // 1. Confirm order
      if (current.status === 'pending') {
        const res = await apiFetch<{ order?: SimCylinderOrder }>(
          `/api/admin/cylinders/orders/${current.id}/confirm`,
          {
            method: 'POST',
            body: JSON.stringify({ expectedUpdatedAt: current.updated_at }),
          }
        );
        current = {
          ...current,
          status: 'confirmed',
          updated_at: res.order?.updated_at ?? current.updated_at,
        };
        setSimCylinderOrder(current);
        pushLog(
          'admin',
          `تأكيد طلبية القارورات الجديدة (${current.serial_number})`,
          `Commande neufs confirmée (${current.serial_number})`
        );
      }

      // 2. Assign worker (optional if available)
      if (selectedWorkerId && !current.delivery_worker_id && current.delivery_status !== 'delivered') {
        const res = await apiFetch<{ order?: SimCylinderOrder }>(
          `/api/admin/cylinders/orders/${current.id}/worker`,
          {
            method: 'PATCH',
            body: JSON.stringify({ workerId: selectedWorkerId }),
          }
        );
        current = {
          ...current,
          delivery_worker_id: selectedWorkerId,
          delivery_worker_name: res.order?.delivery_worker_name ?? getWorkerName(selectedWorkerId),
          updated_at: res.order?.updated_at ?? current.updated_at,
        };
        setSimCylinderOrder(current);
        pushLog(
          'admin',
          `إسناد عامل التوصيل (${current.delivery_worker_name || 'العامل'}) مع إشعار فوري`,
          `Livreur assigné (${current.delivery_worker_name || 'employé'})`
        );
      }

      // 3. Out for delivery -> Delivered
      if (current.delivery_progress === 'preparing' || current.delivery_progress === 'delivery_failed') {
        await apiFetch(`/api/admin/cylinders/orders/${current.id}/delivery`, {
          method: 'PATCH',
          body: JSON.stringify({ deliveryProgress: 'out_for_delivery' }),
        });
        current = { ...current, delivery_progress: 'out_for_delivery' };
        setSimCylinderOrder(current);
        pushLog(
          'employee',
          `انطلاق عامل التوصيل ← خرج للتوصيل (${current.serial_number})`,
          `Départ livraison → En cours (${current.serial_number})`
        );
      }

      if (current.delivery_progress !== 'delivered') {
        await apiFetch(`/api/admin/cylinders/orders/${current.id}/delivery`, {
          method: 'PATCH',
          body: JSON.stringify({ deliveryProgress: 'delivered' }),
        });
        current = { ...current, delivery_progress: 'delivered', delivery_status: 'delivered' };
        setSimCylinderOrder(current);
        pushLog(
          'employee',
          `تأكيد استلام المؤسسة للقارورات الجديدة ← تم التسليم (${current.serial_number})`,
          `Extincteurs neufs livrés (${current.serial_number})`
        );
      }

      // 4. Confirm payment
      if (current.payment_status !== 'paid') {
        await apiFetch(`/api/admin/cylinders/orders/${current.id}/payment`, {
          method: 'PATCH',
          body: JSON.stringify({ paymentStatus: 'paid' }),
        });
        current = { ...current, payment_status: 'paid' };
        setSimCylinderOrder(current);
        pushLog(
          'admin',
          `تأكيد الدفع (${current.total_amount_dzd.toLocaleString()} دج) وإغلاق عملية البيع بالكامل`,
          `Paiement confirmé (${current.total_amount_dzd.toLocaleString()} DZD) — vente clôturée`
        );
      }

      await onDataChanged();
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang, 'فشل التشغيل التلقائي', 'Erreur d’exécution auto'));
    } finally {
      setTestBusy(false);
    }
  };

  const handleCleanupTestCompany = async () => {
    if (!testCreatedCompany) return;
    setTestError(null);
    setTestBusy(true);
    try {
      await apiFetch(`/api/admin/test-companies/${testCreatedCompany.id}`, { method: 'DELETE' });
      await handleClose(null);
    } catch (err) {
      setTestError(getSafeErrorMessage(err, lang, 'فشل الحذف', 'Erreur de suppression'));
      setTestBusy(false);
    }
  };

  const maintIdx = simMaintOrder ? ORDER_STATUS_SEQUENCE.indexOf(simMaintOrder.status) : -1;
  const maintNextStatus =
    simMaintOrder && maintIdx >= 0 && maintIdx < ORDER_STATUS_SEQUENCE.length - 1
      ? ORDER_STATUS_SEQUENCE[maintIdx + 1]
      : null;
  const maintPrevStatus =
    simMaintOrder && maintIdx > 0 ? ORDER_STATUS_SEQUENCE[maintIdx - 1] : null;
  const maintAssignLocked =
    simMaintOrder !== null &&
    ['in_maintenance', 'maintenance_completed', 'delivered'].includes(simMaintOrder.status);

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-3 sm:p-4 overscroll-none">
      <div className="w-full max-w-2xl rounded-2xl border border-amber-800/60 bg-[#121216] p-4 sm:p-6 space-y-5 max-h-[92dvh] overflow-y-auto overscroll-y-contain nav-touch-scroll shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-zinc-800 pb-3 gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-950/70 border border-amber-700/50">
              <FlaskConical className="h-4 w-4 text-amber-400" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-bold text-white flex items-center gap-2 truncate">
                <span className="font-mono-tabular text-amber-400">test</span>
                <span className="truncate">
                  {lang === 'ar'
                    ? '— المحاكاة الكاملة للمنصة الحالية'
                    : '— Simulation complète de la plateforme'}
                </span>
              </h3>
              <p className="text-[11px] text-zinc-400 truncate">
                {lang === 'ar'
                  ? 'تسجيل ← Gmail ← دخول ← الصيانة + القارورات الجديدة ← تسلسل الإدارة والعمال'
                  : 'Inscription → Gmail → Connexion → Maintenance & Neufs → Cycle Admin/Employé'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => handleClose(null)}
            className="p-2 text-zinc-400 hover:text-white shrink-0"
            aria-label={t.close}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 5-Step Progress Bar */}
        <div className="space-y-2">
          <div className="grid grid-cols-5 gap-1.5 text-[10px] sm:text-[11px]">
            {[
              { num: 1, label: lang === 'ar' ? '1. تسجيل' : '1. Compte' },
              { num: 2, label: lang === 'ar' ? '2. Gmail' : '2. Gmail' },
              { num: 3, label: lang === 'ar' ? '3. دخول' : '3. Accès' },
              { num: 4, label: lang === 'ar' ? '4. الطلبات' : '4. Commandes' },
              { num: 5, label: lang === 'ar' ? '5. التشغيل' : '5. Cycle' },
            ].map((s) => (
              <div
                key={s.num}
                className={`rounded-xl border px-1.5 py-2 text-center font-semibold transition-all duration-300 truncate ${
                  testStep === s.num
                    ? 'border-amber-500 bg-amber-950/50 text-amber-300 scale-[1.03]'
                    : testStep > s.num
                    ? 'border-emerald-800/70 bg-emerald-950/30 text-emerald-300'
                    : 'border-zinc-800 bg-zinc-950 text-zinc-500'
                }`}
              >
                {s.label}
              </div>
            ))}
          </div>
          <div className="h-1 w-full rounded-full bg-zinc-900 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-l from-amber-400 to-emerald-500 transition-[width] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
              style={{ width: `${Math.round((testStep / 5) * 100)}%` }}
            />
          </div>
        </div>

        {testError && (
          <div
            data-notice-scroll="true"
            data-notice-tick={noticeTick}
            role="alert"
            className="rounded-xl border border-red-900/60 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-300 flex items-start gap-2"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-red-400" />
            <span>{testError}</span>
          </div>
        )}

        {testNotice && (
          <SuccessNoticeBanner
            message={testNotice}
            noticeKey={noticeTick}
            closeLabel={lang === 'ar' ? 'إغلاق' : 'Fermer'}
            className="px-3.5 py-2.5 text-xs"
            onDismiss={() => setTestNotice(null)}
          />
        )}

        {/* STEP 1..5 Ordered Transitions */}
        <OrderedStagePanel
          stageKey={testStep}
          order={TEST_WIZARD_STEP_ORDER}
          axis="horizontal"
        >
        {testStep === 1 && (
          <form onSubmit={handleTestStep1Register} className="space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-zinc-200">
                {lang === 'ar' ? 'الخطوة 1: تسجيل حساب مؤسسة تجريبي' : 'Étape 1 : Créer un compte test'}
              </span>
              <button
                type="button"
                onClick={() => {
                  const rnd = Math.floor(100 + Math.random() * 900);
                  setTestRegType('private');
                  setTestRegName(`مؤسسة اختبار تجريبية ${rnd}`);
                  setTestRegNis(`NIS-TEST-${rnd}`);
                  setTestRegManager('مسؤول الاختبار');
                  setTestRegPhone('0555123456');
                  setTestRegPhoneTouched(false);
                  if (!testRegEmail.trim()) {
                    setTestRegEmail(`test.company.${rnd}@example.com`);
                  }
                  setTestRegWilaya('25');
                  setTestRegTier('25_plus');
                  setTestRegAddress('المنطقة الصناعية قسنطينة');
                }}
                className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-zinc-800"
              >
                {lang === 'ar' ? 'ملء بيانات افتراضية سريعة' : 'Remplir exemple'}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setTestRegType('private')}
                className={`rounded-xl border py-2 text-xs font-semibold ${
                  testRegType === 'private'
                    ? 'border-red-500 bg-red-950/40 text-white'
                    : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                }`}
              >
                {t.companyTypePrivate}
              </button>
              <button
                type="button"
                onClick={() => setTestRegType('public')}
                className={`rounded-xl border py-2 text-xs font-semibold ${
                  testRegType === 'public'
                    ? 'border-red-500 bg-red-950/40 text-white'
                    : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                }`}
              >
                {t.companyTypePublic}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">{t.companyName} *</label>
                <input
                  type="text"
                  required
                  dir={resolveSmartInputDir(testRegName, lang)}
                  value={testRegName}
                  onChange={(e) => setTestRegName(e.target.value)}
                  placeholder={lang === 'ar' ? 'اسم المؤسسة التجريبية' : 'Nom entreprise'}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">{t.nisLabel}</label>
                <input
                  type="text"
                  dir="ltr"
                  value={testRegNis}
                  onChange={(e) => setTestRegNis(e.target.value)}
                  placeholder="NIS (اختياري)"
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-mono-tabular text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">{t.managerName} *</label>
                <input
                  type="text"
                  required
                  dir={resolveSmartInputDir(testRegManager, lang)}
                  value={testRegManager}
                  onChange={(e) => setTestRegManager(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">
                  {t.phoneLabel} * (05/06/07)
                </label>
                <input
                  type="tel"
                  dir="ltr"
                  required
                  maxLength={10}
                  value={testRegPhone}
                  onChange={(e) => {
                    setTestRegPhone(sanitizeDigitsOnly(e.target.value, 10));
                    setTestRegPhoneTouched(true);
                  }}
                  placeholder="0555123456"
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-mono-tabular text-white"
                />
                {testRegPhoneTouched && !isValidBusinessPhone(testRegPhone) && (
                  <p className="text-[10px] text-red-400 mt-1">{t.phoneFormatError}</p>
                )}
              </div>
            </div>

            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">{t.emailLabel} *</label>
              <input
                type="email"
                dir="ltr"
                required
                value={testRegEmail}
                onChange={(e) => setTestRegEmail(e.target.value)}
                placeholder="example@gmail.com"
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-mono-tabular text-white"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">{t.wilayaLabel} *</label>
                <select
                  value={testRegWilaya}
                  onChange={(e) => setTestRegWilaya(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white"
                >
                  {wilayas.map((w) => (
                    <option key={w.code} value={w.code}>
                      {w.code} — {lang === 'ar' ? w.nameAr : w.nameFr}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">{t.addressLabel} *</label>
                <input
                  type="text"
                  required
                  dir={resolveSmartInputDir(testRegAddress, lang)}
                  value={testRegAddress}
                  onChange={(e) => setTestRegAddress(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            {testRegWilaya !== '25' && (
              <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 space-y-2">
                <div className="text-[11px] font-semibold text-zinc-300">
                  {lang === 'ar'
                    ? 'عدد القارورات التقريبي (خارج قسنطينة)'
                    : 'Quantité hors Constantine'}
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setTestRegTier('25_plus')}
                    className={`flex-1 rounded-lg border py-1.5 text-xs font-medium ${
                      testRegTier === '25_plus'
                        ? 'border-emerald-600 bg-emerald-950/40 text-emerald-300'
                        : 'border-zinc-800 text-zinc-400'
                    }`}
                  >
                    {lang === 'ar' ? '25 قارورة فأكثر' : '25 extincteurs ou plus'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTestRegTier('under_25')}
                    className={`flex-1 rounded-lg border py-1.5 text-xs font-medium ${
                      testRegTier === 'under_25'
                        ? 'border-red-600 bg-red-950/40 text-red-300'
                        : 'border-zinc-800 text-zinc-400'
                    }`}
                  >
                    {lang === 'ar' ? 'أقل من 25 قارورة' : 'Moins de 25'}
                  </button>
                </div>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => handleClose(null)}
                className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2 text-xs text-zinc-300"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={testBusy}
                className="rounded-xl bg-amber-600 px-5 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
              >
                {testBusy
                  ? '...'
                  : lang === 'ar'
                  ? 'تسجيل الحساب والمتابعة ←'
                  : 'Enregistrer et continuer'}
              </button>
            </div>
          </form>
        )}

        {/* STEP 2: Admin Approve + Gmail */}
        {testStep === 2 && testCreatedCompany && (
          <div className="space-y-4">
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 text-xs space-y-1.5">
              <div className="text-zinc-400">
                {lang === 'ar' ? 'تم إنشاء طلب الحساب التجريبي بنجاح:' : 'Compte test créé :'}
              </div>
              <div className="font-bold text-white text-sm">
                <BidiText text={testCreatedCompany.name} />
              </div>
              <div className="font-mono-tabular text-zinc-300">{testCreatedCompany.email}</div>
            </div>

            {!testApprovedCreds ? (
              <button
                type="button"
                disabled={testBusy}
                onClick={handleTestStep2ApproveAndSendGmail}
                className="w-full rounded-xl bg-emerald-600 py-3 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 flex items-center justify-center gap-2"
              >
                <Mail className="h-4 w-4" />
                <span>
                  {testBusy
                    ? '...'
                    : lang === 'ar'
                    ? 'تأكيد قبول الحساب وإرسال البيانات إلى Gmail الآن'
                    : 'Approuver et envoyer les identifiants par Gmail'}
                </span>
              </button>
            ) : (
              <div className="space-y-3">
                <div
                  className={`rounded-xl border p-3.5 text-xs ${
                    testApprovedCreds.deliveryMode === 'smtp'
                      ? 'border-emerald-800/70 bg-emerald-950/30 text-emerald-200'
                      : 'border-amber-800/70 bg-amber-950/30 text-amber-200'
                  }`}
                >
                  {testApprovedCreds.deliveryMode === 'smtp'
                    ? lang === 'ar'
                      ? `تم إرسال بيانات الدخول فعلياً عبر Gmail إلى: ${testCreatedCompany.email}`
                      : `Email envoyé réellement via SMTP à ${testCreatedCompany.email}`
                    : lang === 'ar'
                    ? `تم توليد البيانات وحفظها في سجل المراسلات لـ ${testCreatedCompany.email} (وضع المعاينة المحلي بدون SMTP مضبوط محلياً).`
                    : `Identifiants enregistrés dans le journal pour ${testCreatedCompany.email} (SMTP non configuré localement).`}
                </div>

                <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">{t.usernameLabel}:</span>
                    <span className="font-mono-tabular font-bold text-white">
                      {testApprovedCreds.username}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-400">{t.passwordLabel}:</span>
                    <span className="font-mono-tabular font-bold text-emerald-400">
                      {testApprovedCreds.password}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setTestError(null);
                    setTestStep(3);
                  }}
                  className="w-full rounded-xl bg-amber-600 py-2.5 text-xs font-bold text-white hover:bg-amber-700"
                >
                  {lang === 'ar'
                    ? 'الخطوة التالية: الدخول بحساب المؤسسة ←'
                    : 'Étape suivante : Connexion'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* STEP 3: Isolated Company Login */}
        {testStep === 3 && (
          <form onSubmit={handleTestStep3CompanyLogin} className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-zinc-200">
                {lang === 'ar'
                  ? 'الخطوة 3: الدخول بحساب المؤسسة (جلسة معزولة)'
                  : 'Étape 3 : Connexion entreprise (session isolée)'}
              </span>
              {testApprovedCreds && (
                <button
                  type="button"
                  onClick={() => {
                    setTestLoginUser(testApprovedCreds.username);
                    setTestLoginPass(testApprovedCreds.password);
                  }}
                  className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-amber-300 hover:bg-zinc-800"
                >
                  {lang === 'ar' ? 'ملء تلقائي من الخطوة 2' : 'Auto-remplir'}
                </button>
              )}
            </div>

            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">{t.usernameLabel}</label>
              <input
                type="text"
                dir="ltr"
                required
                value={testLoginUser}
                onChange={(e) => setTestLoginUser(e.target.value)}
                placeholder="ent_..."
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs font-mono-tabular text-white"
              />
            </div>

            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">{t.passwordLabel}</label>
              <input
                type="text"
                dir="ltr"
                required
                value={testLoginPass}
                onChange={(e) => setTestLoginPass(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs font-mono-tabular text-white"
              />
            </div>

            <button
              type="submit"
              disabled={testBusy}
              className="w-full rounded-xl bg-amber-600 py-2.5 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
            >
              {testBusy
                ? '...'
                : lang === 'ar'
                ? 'تسجيل الدخول كمؤسسة والمتابعة ←'
                : 'Se connecter et continuer'}
            </button>
          </form>
        )}

        {/* STEP 4: Company Portal Simulation — Maintenance + New Cylinders + Discreet Cancel */}
        {testStep === 4 && (
          <div className="space-y-4">
            <div className="rounded-xl border border-emerald-800/60 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-300">
              {lang === 'ar' ? (
                <>
                  تم الدخول بنجاح بحساب (<BidiText text={testCreatedCompany?.name} />). يمكنك الآن محاكاة طلب الصيانة و/أو طلبية القارورات الجديدة مع إمكانية تجربة زر الإلغاء الهادئ قبل التأكيد:
                </>
              ) : (
                <>
                  Connecté en tant que <BidiText text={testCreatedCompany?.name} />. Simulez une demande de maintenance et/ou une commande d’extincteurs neufs :
                </>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {/* 4A: Maintenance Order Box */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-4 flex flex-col justify-between gap-3">
                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-white">
                    <Wrench className="h-4 w-4 text-red-500 shrink-0" />
                    <span>{lang === 'ar' ? '1. طلب صيانة قارورات' : '1. Demande de maintenance'}</span>
                  </div>

                  {!simMaintOrder ? (
                    <form onSubmit={handleCreateMaintenanceOrder} className="space-y-3">
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">
                          {t.approxCount} *
                          {testCreatedCompany && testCreatedCompany.wilayaCode !== '25' && (
                            <span className="ms-1 text-amber-400">(25+)</span>
                          )}
                        </label>
                        <input
                          type="number"
                          min={testCreatedCompany && testCreatedCompany.wilayaCode !== '25' ? 25 : 1}
                          step={1}
                          required
                          value={testApproxCount}
                          onChange={(e) => setTestApproxCount(e.target.value)}
                          className="w-full rounded-xl border border-zinc-800 bg-[#121216] px-3 py-2 text-xs font-mono-tabular text-white"
                        />
                      </div>

                      <div className="min-w-0">
                        <label className="block text-[11px] text-zinc-400 mb-1">
                          {t.nearestExpiry} *
                        </label>
                        <ExpiryDateInput
                          lang={lang}
                          value={testExpiryDate}
                          onChange={(nextIso) => {
                            setTestExpiryDate(nextIso);
                            if (testError) setTestError(null);
                          }}
                          onValidationChange={setTestExpiryValidation}
                          required
                          compact
                          surfaceClassName="bg-[#121216]"
                          ariaLabel={t.nearestExpiry}
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={testBusy}
                        className="w-full rounded-xl bg-red-600 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50"
                      >
                        {testBusy
                          ? '...'
                          : lang === 'ar'
                          ? 'إرسال طلب الصيانة'
                          : 'Soumettre maintenance'}
                      </button>
                    </form>
                  ) : (
                    <div className="space-y-2.5 text-xs">
                      <div className="rounded-xl border border-emerald-800/60 bg-emerald-950/30 p-3 space-y-1">
                        <div className="flex items-center gap-1.5 text-emerald-400 font-bold">
                          <CheckCircle2 className="h-4 w-4 shrink-0" />
                          <span className="font-mono-tabular">{simMaintOrder.serial_number}</span>
                        </div>
                        <div className="text-zinc-300">
                          {STATUS_LABELS[simMaintOrder.status][lang]} ·{' '}
                          <span className="font-mono-tabular">{simMaintOrder.approximate_count}</span>
                        </div>
                      </div>

                      <div className="flex justify-end pt-1 border-t border-zinc-800/70">
                        <button
                          type="button"
                          disabled={testBusy}
                          onClick={handleCompanyCancelMaintenance}
                          className="text-[11px] text-zinc-500 hover:text-red-400 hover:underline transition-colors"
                        >
                          {lang === 'ar'
                            ? 'تجربة الإلغاء قبل التأكيد'
                            : 'Tester annulation avant confirmation'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* 4B: New Cylinder Order Box */}
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-4 flex flex-col justify-between gap-3">
                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-white">
                    <PackagePlus className="h-4 w-4 text-amber-400 shrink-0" />
                    <span>
                      {lang === 'ar' ? '2. طلبية قارورات جديدة' : '2. Commande extincteurs neufs'}
                    </span>
                  </div>

                  {!cylinderServiceEnabled ? (
                    <div className="rounded-xl border border-amber-800/60 bg-amber-950/30 p-3 text-[11px] text-amber-300">
                      {lang === 'ar'
                        ? 'خدمة بيع القارورات الجديدة متوقفة مؤقتاً من الإعدادات.'
                        : 'Service de vente d’extincteurs neufs momentanément suspendu.'}
                    </div>
                  ) : !simCylinderOrder ? (
                    <div className="space-y-2.5">
                      <div className="max-h-36 overflow-y-auto space-y-1.5 pe-1">
                        {cylinderCatalog.slice(0, 6).map((item) => {
                          const qty = cylinderQuantities[item.code] ?? 0;
                          return (
                            <div
                              key={item.code}
                              className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800/90 bg-[#121216] px-2.5 py-1.5 text-[11px]"
                            >
                              <div className="min-w-0">
                                <div className="text-zinc-200 font-medium truncate">
                                  <BidiText text={lang === 'ar' ? item.name_ar : item.name_fr} />
                                </div>
                                <div className="text-[10px] font-mono-tabular text-zinc-400">
                                  {item.unit_price_dzd.toLocaleString()} {currencyLabel}
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCylinderQuantities((prev) => ({
                                      ...prev,
                                      [item.code]: Math.max(0, (prev[item.code] ?? 0) - 1),
                                    }))
                                  }
                                  className="h-6 w-6 rounded-md border border-zinc-700 bg-zinc-900 text-zinc-200 font-bold"
                                >
                                  -
                                </button>
                                <span className="w-6 text-center font-mono-tabular font-bold text-white">
                                  {qty}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setCylinderQuantities((prev) => ({
                                      ...prev,
                                      [item.code]: (prev[item.code] ?? 0) + 1,
                                    }))
                                  }
                                  className="h-6 w-6 rounded-md border border-zinc-700 bg-zinc-900 text-zinc-200 font-bold"
                                >
                                  +
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-zinc-300 px-1">
                        <span>{lang === 'ar' ? 'الإجمالي التقديري:' : 'Total estimé :'}</span>
                        <span className="font-mono-tabular font-bold text-amber-300">
                          {selectedCylinderTotal.toLocaleString()} {currencyLabel}
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={testBusy || selectedCylinderItems.length === 0}
                        onClick={handleCreateCylinderOrder}
                        className="w-full rounded-xl bg-amber-600 py-2 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-50"
                      >
                        {testBusy
                          ? '...'
                          : lang === 'ar'
                          ? 'إرسال طلبية القارورات الجديدة'
                          : 'Soumettre commande neufs'}
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2.5 text-xs">
                      <div className="rounded-xl border border-emerald-800/60 bg-emerald-950/30 p-3 space-y-1">
                        <div className="flex items-center gap-1.5 text-emerald-400 font-bold">
                          <CheckCircle2 className="h-4 w-4 shrink-0" />
                          <span className="font-mono-tabular">{simCylinderOrder.serial_number}</span>
                        </div>
                        <div className="text-zinc-300">
                          {lang === 'ar' ? 'قيد الانتظار' : 'En attente'} ·{' '}
                          <span className="font-mono-tabular">
                            {simCylinderOrder.total_quantity} ·{' '}
                            {simCylinderOrder.total_amount_dzd.toLocaleString()} {currencyLabel}
                          </span>
                        </div>
                      </div>

                      <div className="flex justify-end pt-1 border-t border-zinc-800/70">
                        <button
                          type="button"
                          disabled={testBusy}
                          onClick={handleCompanyCancelCylinder}
                          className="text-[11px] text-zinc-500 hover:text-red-400 hover:underline transition-colors"
                        >
                          {lang === 'ar'
                            ? 'تجربة الإلغاء قبل التأكيد'
                            : 'Tester annulation avant confirmation'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800">
              <span className="text-[11px] text-zinc-400">
                {lang === 'ar'
                  ? 'يمكنك إنشاء طلب واحد أو كلا الطلبين معاً ثم محاكاة تسلسل الإدارة والعمال.'
                  : 'Créez une ou deux commandes puis passez à la simulation Admin/Employé.'}
              </span>
              <button
                type="button"
                disabled={testBusy || (!simMaintOrder && !simCylinderOrder)}
                onClick={handleProceedToStep5}
                className="rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
              >
                {lang === 'ar'
                  ? 'الخطوة 5: محاكاة تسلسل الإدارة والعمال ←'
                  : 'Étape 5 : Simuler le cycle Admin/Employé →'}
              </button>
            </div>
          </div>
        )}

        {/* STEP 5: Live Synchronized Admin ↔ Worker ↔ Company Lifecycle Simulator */}
        {testStep === 5 && (
          <div className="space-y-4">
            {/* Shared Worker & Truck Selector */}
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-3.5 space-y-2.5">
              <div className="text-xs font-bold text-zinc-200 flex items-center gap-2">
                <HardHat className="h-4 w-4 text-amber-400" />
                <span>
                  {lang === 'ar'
                    ? 'اختيار العامل والشاحنة لمحاكاة التعيين والإشعارات الفورية'
                    : 'Sélectionner l’employé et le camion pour la simulation'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">
                    {lang === 'ar' ? 'العامل الميداني (للصيانة و/أو التوصيل):' : 'Employé terrain :'}
                  </label>
                  <select
                    value={selectedWorkerId}
                    onChange={(e) => setSelectedWorkerId(e.target.value)}
                    className="w-full rounded-xl border border-zinc-800 bg-[#121216] px-3 py-2 text-xs text-white"
                  >
                    <option value="">
                      {lang === 'ar' ? '— بدون عامل مخصص —' : '— Aucun employé —'}
                    </option>
                    {activeEmployees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.full_name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">
                    {lang === 'ar' ? 'الشاحنة (لأمر الصيانة):' : 'Camion (maintenance) :'}
                  </label>
                  <select
                    value={selectedTruck}
                    onChange={(e) => setSelectedTruck(e.target.value)}
                    className="w-full rounded-xl border border-zinc-800 bg-[#121216] px-3 py-2 text-xs text-white"
                  >
                    <option value="">
                      {lang === 'ar' ? '— بدون شاحنة —' : '— Aucun camion —'}
                    </option>
                    {activeTrucks.map((tr) => (
                      <option key={tr.id} value={tr.truck_number}>
                        {tr.truck_number} — {tr.name || tr.brand}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* 5A: Maintenance Live Workflow Runner */}
            {simMaintOrder && (
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wrench className="h-4 w-4 text-red-500" />
                    <span className="text-xs font-bold text-white">
                      {lang === 'ar' ? 'دورة الصيانة' : 'Cycle Maintenance'} ·{' '}
                      <span className="font-mono-tabular text-amber-300">
                        {simMaintOrder.serial_number}
                      </span>
                    </span>
                  </div>
                  {!(simMaintOrder.status === 'delivered' && simMaintOrder.payment_status === 'paid') && (
                    <button
                      type="button"
                      disabled={testBusy}
                      onClick={handleAutoRunFullMaintenance}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/70 bg-emerald-950/40 px-2.5 py-1 text-[11px] font-bold text-emerald-300 hover:bg-emerald-900/50 disabled:opacity-50"
                    >
                      <Play className="h-3 w-3" />
                      <span>
                        {lang === 'ar' ? 'تشغيل الدورة كاملة تلقائياً' : 'Exécuter tout le cycle'}
                      </span>
                    </button>
                  )}
                </div>

                {/* 6-Stage Pill Bar */}
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-1 text-[10px]">
                  {ORDER_STATUS_SEQUENCE.map((st, idx) => (
                    <div
                      key={st}
                      className={`rounded-lg border px-1.5 py-1.5 text-center font-semibold truncate ${
                        idx === maintIdx
                          ? 'border-red-500 bg-red-950/50 text-red-200'
                          : idx < maintIdx
                          ? 'border-emerald-800/70 bg-emerald-950/30 text-emerald-300'
                          : 'border-zinc-800 bg-[#121216] text-zinc-500'
                      }`}
                    >
                      {STATUS_LABELS[st][lang]}
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-400">
                  <span>
                    {lang === 'ar' ? 'العامل:' : 'Employé :'}{' '}
                    <strong className="text-zinc-200">
                      <BidiText
                        text={
                          simMaintOrder.assigned_employee_name ||
                          (lang === 'ar' ? 'غير معيّن' : 'Non assigné')
                        }
                      />
                    </strong>
                  </span>
                  {simMaintOrder.truck_number && (
                    <span>
                      {lang === 'ar' ? 'الشاحنة:' : 'Camion :'}{' '}
                      <strong className="font-mono-tabular text-zinc-200">
                        {simMaintOrder.truck_number}
                      </strong>
                    </span>
                  )}
                  <span>
                    {lang === 'ar' ? 'العدد الفعلي:' : 'Qté réelle :'}{' '}
                    <strong className="font-mono-tabular text-zinc-200">
                      {simMaintOrder.actual_count ?? '—'}
                    </strong>
                  </span>
                  <span>
                    {lang === 'ar' ? 'الدفع:' : 'Paiement :'}{' '}
                    <strong
                      className={
                        simMaintOrder.payment_status === 'paid' ? 'text-emerald-400' : 'text-amber-300'
                      }
                    >
                      {simMaintOrder.payment_status === 'paid'
                        ? lang === 'ar'
                          ? `مدفوع (${simMaintOrder.amount_dzd?.toLocaleString() ?? ''} دج)`
                          : `Payé (${simMaintOrder.amount_dzd?.toLocaleString() ?? ''} DZD)`
                        : lang === 'ar'
                        ? 'غير مدفوع'
                        : 'Impayé'}
                    </strong>
                  </span>
                </div>

                {/* Contextual inputs for actual count / payment */}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {!maintAssignLocked && (
                    <button
                      type="button"
                      disabled={testBusy}
                      onClick={() => handleAssignMaintenance(simMaintOrder)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                    >
                      <Truck className="h-3.5 w-3.5 text-amber-400" />
                      <span>
                        {lang === 'ar' ? 'إسناد العامل والشاحنة' : 'Assigner employé & camion'}
                      </span>
                    </button>
                  )}

                  {maintNextStatus === 'collected' && (
                    <input
                      type="number"
                      min={1}
                      value={maintActualCountInput}
                      onChange={(e) => setMaintActualCountInput(e.target.value)}
                      className="w-24 rounded-xl border border-zinc-700 bg-[#121216] px-2.5 py-1.5 text-xs font-mono-tabular text-white"
                      aria-label={lang === 'ar' ? 'العدد الحقيقي' : 'Quantité réelle'}
                    />
                  )}

                  {maintNextStatus && (
                    <button
                      type="button"
                      disabled={testBusy}
                      onClick={() => handleAdvanceMaintenanceStatus(simMaintOrder, maintNextStatus, false)}
                      className="rounded-xl bg-red-600 px-3.5 py-1.5 text-[11px] font-bold text-white hover:bg-red-700 disabled:opacity-50"
                    >
                      {lang === 'ar'
                        ? `المرحلة التالية: ${STATUS_LABELS[maintNextStatus].ar} ←`
                        : `Étape suivante : ${STATUS_LABELS[maintNextStatus].fr} →`}
                    </button>
                  )}

                  {maintPrevStatus && simMaintOrder.payment_status !== 'paid' && (
                    <button
                      type="button"
                      disabled={testBusy}
                      onClick={() => handleAdvanceMaintenanceStatus(simMaintOrder, maintPrevStatus, true)}
                      className="inline-flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-400 hover:text-white disabled:opacity-50"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>{lang === 'ar' ? 'تراجع مرحلة' : 'Retour 1 étape'}</span>
                    </button>
                  )}

                  {simMaintOrder.status === 'delivered' && simMaintOrder.payment_status !== 'paid' && (
                    <>
                      <input
                        type="number"
                        min={1}
                        value={maintAmountInput}
                        onChange={(e) => setMaintAmountInput(e.target.value)}
                        className="w-28 rounded-xl border border-zinc-700 bg-[#121216] px-2.5 py-1.5 text-xs font-mono-tabular text-white"
                        aria-label={lang === 'ar' ? 'المبلغ بالدينار' : 'Montant DZD'}
                      />
                      <button
                        type="button"
                        disabled={testBusy}
                        onClick={() => handleConfirmMaintenancePayment(simMaintOrder)}
                        className="rounded-xl bg-emerald-600 px-3.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        {lang === 'ar' ? 'تأكيد الدفع وإغلاق الصيانة' : 'Confirmer paiement'}
                      </button>
                    </>
                  )}

                  {simMaintOrder.status === 'delivered' && simMaintOrder.payment_status === 'paid' && (
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-400">
                      <CheckCircle2 className="h-4 w-4" />
                      <span>
                        {lang === 'ar'
                          ? 'اكتملت دورة الصيانة بالكامل وأُغلقت بنجاح (التراجع مقفل تلقائياً)'
                          : 'Cycle maintenance clôturé avec succès (verrouillé)'}
                      </span>
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* 5B: New Cylinder Order Live Workflow Runner */}
            {simCylinderOrder && (
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <PackagePlus className="h-4 w-4 text-amber-400" />
                    <span className="text-xs font-bold text-white">
                      {lang === 'ar' ? 'دورة بيع القارورات الجديدة' : 'Cycle Extincteurs Neufs'} ·{' '}
                      <span className="font-mono-tabular text-amber-300">
                        {simCylinderOrder.serial_number}
                      </span>
                    </span>
                  </div>
                  {!(
                    simCylinderOrder.status === 'confirmed' &&
                    simCylinderOrder.delivery_status === 'delivered' &&
                    simCylinderOrder.payment_status === 'paid'
                  ) && (
                    <button
                      type="button"
                      disabled={testBusy}
                      onClick={handleAutoRunFullCylinder}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/70 bg-emerald-950/40 px-2.5 py-1 text-[11px] font-bold text-emerald-300 hover:bg-emerald-900/50 disabled:opacity-50"
                    >
                      <Play className="h-3 w-3" />
                      <span>
                        {lang === 'ar' ? 'تشغيل الدورة كاملة تلقائياً' : 'Exécuter tout le cycle'}
                      </span>
                    </button>
                  )}
                </div>

                {/* Live Cylinder Status Badges */}
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-400">
                  <span>
                    {lang === 'ar' ? 'الطلبية:' : 'Commande :'}{' '}
                    <strong className="text-white">
                      {simCylinderOrder.status === 'confirmed'
                        ? lang === 'ar'
                          ? 'مؤكدة'
                          : 'Confirmée'
                        : lang === 'ar'
                        ? 'قيد الانتظار'
                        : 'En attente'}
                    </strong>
                  </span>
                  <span>
                    {lang === 'ar' ? 'عامل التوصيل:' : 'Livreur :'}{' '}
                    <strong className="text-zinc-200">
                      <BidiText
                        text={
                          simCylinderOrder.delivery_worker_name ||
                          (lang === 'ar' ? 'اختياري (غير معيّن)' : 'Optionnel')
                        }
                      />
                    </strong>
                  </span>
                  <span>
                    {lang === 'ar' ? 'التسليم:' : 'Livraison :'}{' '}
                    <strong className="text-amber-300">
                      {DELIVERY_PROGRESS_LABELS[simCylinderOrder.delivery_progress][lang]}
                    </strong>
                  </span>
                  <span>
                    {lang === 'ar' ? 'الدفع:' : 'Paiement :'}{' '}
                    <strong
                      className={
                        simCylinderOrder.payment_status === 'paid' ? 'text-emerald-400' : 'text-zinc-300'
                      }
                    >
                      {simCylinderOrder.payment_status === 'paid'
                        ? lang === 'ar'
                          ? `مدفوع (${simCylinderOrder.total_amount_dzd.toLocaleString()} دج)`
                          : `Payé (${simCylinderOrder.total_amount_dzd.toLocaleString()} DZD)`
                        : lang === 'ar'
                        ? 'غير مدفوع'
                        : 'Impayé'}
                    </strong>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {simCylinderOrder.status === 'pending' && (
                    <button
                      type="button"
                      disabled={testBusy}
                      onClick={() => handleConfirmCylinderOrder(simCylinderOrder)}
                      className="rounded-xl bg-amber-600 px-3.5 py-1.5 text-[11px] font-bold text-white hover:bg-amber-700 disabled:opacity-50"
                    >
                      {lang === 'ar' ? '1. تأكيد الطلبية من الإدارة' : '1. Confirmer la commande'}
                    </button>
                  )}

                  {simCylinderOrder.status === 'confirmed' &&
                    simCylinderOrder.delivery_status !== 'delivered' && (
                      <button
                        type="button"
                        disabled={testBusy}
                        onClick={() => handleAssignCylinderWorker(simCylinderOrder)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-[11px] font-semibold text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
                      >
                        <HardHat className="h-3.5 w-3.5 text-amber-400" />
                        <span>
                          {lang === 'ar'
                            ? 'إسناد عامل التوصيل (إشعار فوري)'
                            : 'Assigner livreur (alerte)'}
                        </span>
                      </button>
                    )}

                  {simCylinderOrder.status === 'confirmed' &&
                    (simCylinderOrder.delivery_progress === 'preparing' ||
                      simCylinderOrder.delivery_progress === 'delivery_failed') && (
                      <button
                        type="button"
                        disabled={testBusy}
                        onClick={() =>
                          handleUpdateCylinderDelivery(simCylinderOrder, 'out_for_delivery')
                        }
                        className="rounded-xl bg-sky-600 px-3.5 py-1.5 text-[11px] font-bold text-white hover:bg-sky-700 disabled:opacity-50"
                      >
                        {lang === 'ar' ? '2. خرج للتوصيل ←' : '2. En cours de livraison →'}
                      </button>
                    )}

                  {simCylinderOrder.status === 'confirmed' &&
                    simCylinderOrder.delivery_progress === 'out_for_delivery' && (
                      <>
                        <button
                          type="button"
                          disabled={testBusy}
                          onClick={() => handleUpdateCylinderDelivery(simCylinderOrder, 'delivered')}
                          className="rounded-xl bg-emerald-600 px-3.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          {lang === 'ar' ? '3. تأكيد التسليم للمؤسسة ←' : '3. Confirmer livraison →'}
                        </button>
                        <button
                          type="button"
                          disabled={testBusy}
                          onClick={() =>
                            handleUpdateCylinderDelivery(
                              simCylinderOrder,
                              'delivery_failed',
                              lang === 'ar' ? 'محاكاة تأجيل التسليم مؤقتاً' : 'Simulation report livraison'
                            )
                          }
                          className="rounded-xl border border-amber-700/70 bg-amber-950/30 px-3 py-1.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-950/60 disabled:opacity-50"
                        >
                          {lang === 'ar' ? 'تجربة تأجيل التسليم' : 'Simuler report'}
                        </button>
                      </>
                    )}

                  {simCylinderOrder.status === 'confirmed' &&
                    simCylinderOrder.delivery_status === 'delivered' &&
                    simCylinderOrder.payment_status !== 'paid' && (
                      <button
                        type="button"
                        disabled={testBusy}
                        onClick={() => handleConfirmCylinderPayment(simCylinderOrder)}
                        className="rounded-xl bg-emerald-600 px-3.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        {lang === 'ar' ? '4. تأكيد الدفع وإغلاق البيع' : '4. Confirmer le paiement'}
                      </button>
                    )}

                  {simCylinderOrder.status === 'confirmed' &&
                    simCylinderOrder.delivery_status === 'delivered' &&
                    simCylinderOrder.payment_status === 'paid' && (
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-400">
                        <CheckCircle2 className="h-4 w-4" />
                        <span>
                          {lang === 'ar'
                            ? 'اكتملت دورة بيع القارورات الجديدة وأُغلقت بالكامل'
                            : 'Cycle vente extincteurs neufs clôturé'}
                        </span>
                      </span>
                    )}
                </div>
              </div>
            )}

            {/* Live Event Log */}
            {eventLog.length > 0 && (
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-3.5 space-y-2">
                <div className="text-[11px] font-bold text-zinc-400">
                  {lang === 'ar' ? 'سجل الأحداث المباشر للمحاكاة:' : 'Journal en direct :'}
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1.5 text-[11px] pe-1">
                  {eventLog.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-start justify-between gap-2 rounded-lg bg-[#121216] px-2.5 py-1.5 border border-zinc-800/70"
                    >
                      <div className="flex items-start gap-2 min-w-0">
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold ${
                            ev.actor === 'admin'
                              ? 'bg-red-950/70 text-red-300'
                              : ev.actor === 'employee'
                              ? 'bg-sky-950/70 text-sky-300'
                              : 'bg-amber-950/70 text-amber-300'
                          }`}
                        >
                          {ev.actor === 'admin'
                            ? lang === 'ar'
                              ? 'الإدارة'
                              : 'Admin'
                            : ev.actor === 'employee'
                            ? lang === 'ar'
                              ? 'العامل'
                              : 'Employé'
                            : lang === 'ar'
                            ? 'المؤسسة'
                            : 'Client'}
                        </span>
                        <span className="text-zinc-200 leading-relaxed">
                          <BidiText text={lang === 'ar' ? ev.textAr : ev.textFr} multiline />
                        </span>
                      </div>
                      <span className="font-mono-tabular text-[10px] text-zinc-500 shrink-0">
                        {ev.time}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Final Navigation & Cleanup Footer */}
            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-zinc-800">
              {simMaintOrder && (
                <button
                  type="button"
                  onClick={() => handleClose('orders')}
                  className="rounded-xl bg-red-600 py-2 px-3.5 text-xs font-bold text-white hover:bg-red-700"
                >
                  {lang === 'ar' ? 'فتح أوامر الخدمة ←' : 'Voir ordres maintenance'}
                </button>
              )}
              {simCylinderOrder && (
                <button
                  type="button"
                  onClick={() => handleClose('cylinder_sales')}
                  className="rounded-xl bg-amber-600 py-2 px-3.5 text-xs font-bold text-white hover:bg-amber-700"
                >
                  {lang === 'ar' ? 'فتح طلبيات القارورات ←' : 'Voir commandes neufs'}
                </button>
              )}
              <button
                type="button"
                disabled={testBusy}
                onClick={handleCleanupTestCompany}
                className="inline-flex items-center gap-1.5 rounded-xl border border-red-900/70 bg-red-950/40 py-2 px-3.5 text-xs font-semibold text-red-300 hover:bg-red-950/70 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{lang === 'ar' ? 'حذف بيانات هذا الاختبار' : 'Supprimer ce test'}</span>
              </button>
              <button
                type="button"
                onClick={() => handleClose(null)}
                className="ms-auto rounded-xl border border-zinc-800 bg-zinc-900 py-2 px-3.5 text-xs text-zinc-300 hover:bg-zinc-800"
              >
                {t.close}
              </button>
            </div>
          </div>
        )}
        </OrderedStagePanel>
      </div>
    </div>
  );
};

export default AdminTestWizardModal;
