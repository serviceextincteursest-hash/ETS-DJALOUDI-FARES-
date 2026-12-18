import {
  AlertTriangle,
  Archive,
  Bell,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronsUpDown,
  ClipboardList,
  Copy,
  Database,
  DollarSign,
  Download,
  Eye,
  EyeOff,
  Files,
  FileText,
  FlaskConical,
  HardHat,
  History,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  Mail,
  MessageSquareWarning,
  PackageCheck,
  PackagePlus,
  Pencil,
  Phone,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  Truck,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from 'lucide-react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import React, { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ORDER_STATUS_SEQUENCE,
  STATUS_LABELS,
  translations,
  type Lang,
  type OrderStatus,
  type Theme,
  type WilayaClientInfo,
} from '../i18n';
import {
  apiFetch,
  createClientError,
  getSafeErrorMessage,
  hasPhoneInputMismatch,
  isValidBusinessPhone,
  normalizeAlgerianPhone,
  sanitizeDigitsOnly,
  type PaginationMeta,
} from '../lib/api';
import { formatCentimesFr } from '../lib/invoiceMath';
import { resolveSmartInputDir } from '../lib/bidi';
import { lazyWithRetry } from '../lib/lazyWithRetry';
import {
  OrderedStagePanel,
  SPECTRA_EASE,
  SPECTRA_SNAPPY_SPRING,
} from '../lib/stageMotion';
import { syncOrRestoreServerStamp } from '../lib/stampVault';
import {
  buildAdminPdfUrlForTicket,
  downloadAdminFile,
  getDirectDownloadAnchorProps,
  prefetchAdminPdfTicket,
  useAdminPdfTicket,
} from '../lib/pdfDownload';
import { AdminComplaintsTab } from './AdminComplaintsTab';
import { AdminCylinderOrdersTab } from './AdminCylinderOrdersTab';
import { AdminDebtsReceivablesTab } from './AdminDebtsReceivablesTab';
import { AdminFinancialPapersTab } from './AdminFinancialPapersTab';
import { AdminInvoicesTab } from './AdminInvoicesTab';
import { AdminMaintenanceReportsTab } from './AdminMaintenanceReportsTab';
import { AdminTrucksTab, type TruckOptionRecord } from './AdminTrucksTab';
import { AdminTwoFactorCard } from './AdminTwoFactorCard';
import { BidiText } from './BidiText';
import { BrandLogoMark, BrandWordmark } from './BrandLockup';
import { ExpiryDateInput, type ExpiryDateValidationState } from './ExpiryDateInput';
import { InvoiceModal, type InvoiceRecord } from './InvoiceModal';
import {
  MaintenanceReportModal,
  type MaintenanceReportRecord,
} from './MaintenanceReportModal';
import { PaginationControls } from './PaginationControls';
import { PWAInstallButton } from './PWAInstallButton';
import { PaymentStatusText, StatusLabel, WorkflowStageRail } from './StatusBadge';
import { SuccessNoticeBanner } from './SuccessNoticeBanner';
import { ThemeToggle } from './ThemeToggle';

const AdminTestWizardModal = lazyWithRetry(() => import('./AdminTestWizardModal'));

type AdminTab =
  | 'overview'
  | 'requests'
  | 'orders'
  | 'maintenance_reports'
  | 'cylinder_sales'
  | 'complaints'
  | 'companies'
  | 'employees'
  | 'trucks'
  | 'invoices'
  | 'financial_papers'
  | 'debts_receivables'
  | 'trash'
  | 'system';

const ADMIN_TAB_STAGE_ORDER: readonly AdminTab[] = [
  'overview',
  'orders',
  'cylinder_sales',
  'requests',
  'companies',
  'employees',
  'trucks',
  'invoices',
  'financial_papers',
  'debts_receivables',
  'trash',
  'complaints',
  'maintenance_reports',
  'system',
];

type FinancePeriod = 'today' | 'week' | 'month' | '6months' | 'year' | 'all' | 'custom';
type FinanceSource = 'all' | 'maintenance' | 'cylinder_sale';
type FinanceStatus = 'paid' | 'unpaid_invoiced' | 'awaiting_invoice';

const FINANCE_STATUS_STAGE_ORDER: readonly FinanceStatus[] = [
  'paid',
  'unpaid_invoiced',
  'awaiting_invoice',
];

interface FinanceOperationRecord {
  id: string;
  source: 'maintenance' | 'cylinder_sale';
  serial_number: string;
  company_id: string;
  company_name: string;
  company_type: 'public' | 'private';
  wilaya_code: string;
  payment_status: 'paid' | 'unpaid';
  order_status: string;
  invoice_number: string | null;
  invoice_status: 'draft' | 'sent' | null;
  amount_dzd: number | null;
  quantity_count: number | null;
  worker_name: string | null;
  effective_finance_at: string;
  effective_finance_date_dmy?: string;
}

interface FinanceSourceBreakdown {
  paidTotalDzd: number;
  paidCount: number;
  unpaidInvoicedTotalDzd: number;
  unpaidInvoicedCount: number;
  awaitingInvoiceTotalDzd: number;
  awaitingInvoiceCount: number;
}

interface FinanceStatsRecord {
  source: FinanceSource;
  period: FinancePeriod;
  status: FinanceStatus;
  startDate: string | null;
  endDate: string;
  startDateDisplay?: string | null;
  endDateDisplay?: string;
  todayDateDisplay?: string;
  totalAmountDzd: number;
  ordersCount: number;
  paidTotalDzd: number;
  paidCount: number;
  unpaidInvoicedTotalDzd: number;
  unpaidInvoicedCount: number;
  awaitingInvoiceTotalDzd: number;
  awaitingInvoiceCount: number;
  breakdown: {
    maintenance: FinanceSourceBreakdown;
    cylinder_sale: FinanceSourceBreakdown;
  };
  operations: FinanceOperationRecord[];
}

function getAlgeriaTodayDmy(now = new Date()): string {
  // Algeria is permanently UTC+1 (Africa/Algiers)
  const dz = new Date(now.getTime() + 60 * 60 * 1000);
  const dd = String(dz.getUTCDate()).padStart(2, '0');
  const mm = String(dz.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = dz.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

function formatYmdToDmy(ymd: string): string {
  const [y, m, d] = ymd.slice(0, 10).split('-');
  if (!y || !m || !d) return ymd;
  return `${d}/${m}/${y}`;
}

function formatOrderDateTimeDmy(iso: string | null | undefined): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  const dz = new Date(dt.getTime() + 60 * 60 * 1000);
  const dd = String(dz.getUTCDate()).padStart(2, '0');
  const mm = String(dz.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = dz.getUTCFullYear();
  const hh = String(dz.getUTCHours()).padStart(2, '0');
  const min = String(dz.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} · ${hh}:${min}`;
}

interface CompanyOption {
  id: string;
  name: string;
  company_type: 'public' | 'private';
  wilaya_code: string;
  unpaid_orders_count: number;
  last_actual_count?: number | null;
  last_expiry_date?: string | null;
}

interface EmployeeOption {
  id: string;
  full_name: string;
  is_active: number;
}

interface OverviewStats {
  total_collected_dzd: number;
  maintenance_collected_dzd?: number;
  cylinder_collected_dzd?: number;
  maintenance_paid_count?: number;
  cylinder_paid_count?: number;
  total_unpaid_dzd: number;
  maintenance_unpaid_dzd?: number;
  cylinder_unpaid_dzd?: number;
  maintenance_unpaid_count?: number;
  cylinder_unpaid_count?: number;
  awaiting_invoice_count?: number;
  maintenance_awaiting_invoice_count?: number;
  cylinder_awaiting_invoice_count?: number;
  awaiting_invoice_dzd?: number;
  active_orders_count: number;
  active_cylinder_orders_count?: number;
  in_progress_cylinder_dzd?: number;
  completed_orders_count: number;
  unpaid_delivered_count: number;
  pending_requests_count: number;
  approved_companies_count: number;
  active_employees_count: number;
  deleted_items_count?: number;
  unread_notifications_count: number;
  unread_orders_count?: number;
  pending_cylinder_orders_count?: number;
  open_complaints_count?: number;
  sent_maintenance_reports_count?: number;
  unseen_invoices_count?: number;
  recentPendingRequests?: CompanyRecord[];
}

interface CompanyRecord {
  id: string;
  user_id?: string | null;
  company_type: 'public' | 'private';
  name: string;
  nis_number: string | null;
  manager_name: string;
  phone: string;
  email: string;
  wilaya_code: string;
  address: string;
  approval_status: 'pending' | 'approved' | 'rejected';
  is_permanent_client: number;
  username?: string | null;
  account_is_active?: number;
  has_saved_password?: number;
  total_orders?: number;
  active_orders?: number;
  unpaid_orders_count?: number;
  unpaid_amount_dzd?: number;
  admin_internal_notes?: string | null;
  admin_internal_notes_updated_at?: string | null;
  created_at: string;
}

interface EmployeeRecord {
  id: string;
  username: string;
  full_name: string;
  phone: string | null;
  is_active: number;
  has_saved_password?: number;
  total_assigned_orders: number;
  active_assigned_orders: number;
  total_actions: number;
  created_at: string;
}

interface AdminOrderRecord {
  id: string;
  serial_number: string;
  company_id: string;
  assigned_employee_id: string | null;
  truck_number: string | null;
  approximate_count: number;
  actual_count: number | null;
  nearest_expiry_date: string | null;
  status: OrderStatus;
  payment_status: 'paid' | 'unpaid';
  amount_dzd: number | null;
  payment_confirmed_at: string | null;
  delivered_at: string | null;
  periodic_due_date: string | null;
  created_by_role: 'company' | 'admin';
  is_disabled?: number;
  notes: string | null;
  created_at: string;
  company_name: string;
  company_type: 'public' | 'private';
  wilaya_code: string;
  company_address: string;
  company_phone: string;
  company_email?: string;
  company_admin_notes?: string | null;
  assigned_employee_name: string | null;
  maintenance_report?: MaintenanceReportRecord | null;
  invoice?: InvoiceRecord | null;
  logs: Array<{
    id: string;
    changed_by_name: string;
    changed_by_role: string;
    previous_status: OrderStatus | null;
    new_status: OrderStatus;
    is_undo: number;
    note: string | null;
    changed_at_date: string;
    changed_at_time: string;
  }>;
}

interface TrashItemRecord {
  entityType: 'company' | 'order' | 'employee' | 'cylinder_order';
  entityId: string;
  title: string;
  subtitle: string;
  deletedAt: string;
  deletedBy: string | null;
  wilayaCode?: string;
  companyType?: 'public' | 'private';
  phone?: string | null;
  username?: string | null;
  status?: string;
  isPeriodic?: boolean;
}

interface NotificationRecord {
  id: string;
  type: 'company_request' | 'maintenance_request' | 'periodic_due' | 'system';
  title_ar: string;
  title_fr: string;
  message_ar: string;
  message_fr: string;
  company_id: string | null;
  order_id: string | null;
  metadata_json: string | null;
  source_actual_count?: number | null;
  source_expiry_date?: string | null;
  source_payment_status?: 'paid' | 'unpaid' | null;
  source_amount_dzd?: number | null;
  reminder_already_sent?: number | boolean | null;
  is_read: number;
  created_at: string;
}

interface PaymentReminderDispatchRecord {
  id: string;
  company_id: string;
  company_name: string;
  wilaya_code: string;
  company_phone: string;
  recipient_email: string;
  target_kind: 'maintenance' | 'cylinder';
  order_id: string;
  serial_number: string;
  amount_dzd: number | null;
  subject: string;
  delivery_mode: string;
  status: string;
  sent_by_name: string | null;
  created_at: string;
}

interface EmailDispatchRecord {
  id: string;
  recipient_email: string;
  company_name: string;
  subject: string;
  generated_username: string;
  delivery_mode: string;
  status: string;
  dispatch_category?: string | null;
  operation_type?: 'maintenance' | 'sale' | null;
  resolved_category?: string | null;
  resolved_operation_type?: 'maintenance' | 'sale' | null;
  invoice_total_ttc_centimes?: number | null;
  invoice_tax_mode?: 'ttc' | 'ht' | null;
  created_at: string;
}

function formatDispatchTimestamp(iso: string, lang: Lang): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString(lang === 'ar' ? 'ar-DZ' : 'fr-FR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getDispatchStatusDisplay(status: string, lang: Lang): { label: string; className: string } {
  if (status === 'sent_via_smtp') {
    return {
      label: lang === 'ar' ? 'تم الإرسال عبر البريد' : 'Envoyé via email',
      className: 'text-emerald-400',
    };
  }
  if (status === 'queued_local_log' || status === 'smtp_not_configured') {
    return {
      label: lang === 'ar' ? 'سجل محلي (SMTP غير مفعل)' : 'Journal local',
      className: 'text-amber-300',
    };
  }
  return {
    label: status.startsWith('smtp_')
      ? lang === 'ar'
        ? 'تعذر الإرسال البريدي'
        : 'Échec envoi'
      : status,
    className: 'text-red-400',
  };
}

interface TestCompanyRecord {
  id: string;
  name: string;
  company_type: 'public' | 'private';
  manager_name: string;
  phone: string;
  email: string;
  wilaya_code: string;
  approval_status: 'pending' | 'approved' | 'rejected';
  is_permanent_client?: number;
  created_at: string;
  username: string | null;
  total_orders: number;
  latest_order_serial: string | null;
  latest_order_status: OrderStatus | null;
  latest_order_payment_status?: 'paid' | 'unpaid' | null;
  total_cylinder_orders?: number;
  latest_cylinder_serial?: string | null;
  latest_cylinder_status?: 'pending' | 'confirmed' | 'rejected' | null;
  latest_cylinder_delivery_progress?: 'preparing' | 'out_for_delivery' | 'delivered' | 'delivery_failed' | null;
  latest_cylinder_payment_status?: 'paid' | 'unpaid' | null;
  latest_email_status: string | null;
}

interface AdminDashboardProps {
  lang: Lang;
  onToggleLang: () => void;
  theme: Theme;
  onToggleTheme: () => void;
  onLogout: () => void;
  onForgetDevice?: () => void;
  wilayas: WilayaClientInfo[];
  lastSocketTick: number;
}

interface AdminSearchInputProps {
  lang: Lang;
  ariaLabel: string;
  onDebouncedChange: (value: string) => void;
}

const AdminSearchInput: React.FC<AdminSearchInputProps> = React.memo(
  ({ lang, ariaLabel, onDebouncedChange }) => {
    const [localValue, setLocalValue] = useState('');

    useEffect(() => {
      const timer = window.setTimeout(() => {
        onDebouncedChange(localValue);
      }, 220);
      return () => window.clearTimeout(timer);
    }, [localValue, onDebouncedChange]);

    return (
      <div className="relative flex-1 max-w-md">
        <Search className="h-4 w-4 text-zinc-500 absolute top-3 start-3 pointer-events-none" />
        <input
          type="search"
          dir={resolveSmartInputDir(localValue, lang)}
          value={localValue}
          onChange={(e) => setLocalValue(e.target.value)}
          aria-label={ariaLabel}
          className="w-full rounded-xl border border-zinc-800 bg-zinc-950 ps-9 pe-3 py-2 text-xs sm:text-sm text-white focus:border-red-600 focus:outline-none min-h-[40px]"
        />
      </div>
    );
  }
);

const FitEmailLabel: React.FC<{ email: string }> = React.memo(({ email }) => {
  const boxRef = useRef<HTMLSpanElement | null>(null);
  const textRef = useRef<HTMLSpanElement | null>(null);

  useLayoutEffect(() => {
    const box = boxRef.current;
    const text = textRef.current;
    if (!box || !text) return;

    const fit = () => {
      const slot = box.closest('[data-email-slot]') as HTMLElement | null;
      const avail = slot ? Math.max(0, slot.clientWidth - 34) : box.clientWidth;
      if (avail <= 0) return;

      text.style.whiteSpace = 'nowrap';
      text.style.wordBreak = 'normal';

      const maxPx = 10.5;
      const minPx = 7.5;
      let size = maxPx;
      text.style.fontSize = `${size}px`;

      while (size > minPx && text.getBoundingClientRect().width > avail) {
        size = Math.max(minPx, Number((size - 0.5).toFixed(1)));
        text.style.fontSize = `${size}px`;
      }

      if (text.getBoundingClientRect().width > avail) {
        text.style.whiteSpace = 'normal';
        text.style.wordBreak = 'break-all';
        text.style.lineHeight = '1.15';
      } else {
        text.style.lineHeight = '1.2';
      }
    };

    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const target = (box.closest('[data-email-slot]') as HTMLElement | null) || box;
    const ro = new ResizeObserver(fit);
    ro.observe(target);
    return () => ro.disconnect();
  }, [email]);

  return (
    <span ref={boxRef} dir="ltr" className="min-w-0 flex items-center justify-center overflow-hidden">
      <span
        ref={textRef}
        className="font-display font-medium tracking-normal text-center whitespace-nowrap"
      >
        {email}
      </span>
    </span>
  );
});

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  lang,
  onToggleLang,
  theme,
  onToggleTheme,
  onLogout,
  onForgetDevice,
  wilayas,
  lastSocketTick,
}) => {
  const t = translations[lang];
  const pdfTicket = useAdminPdfTicket();
  const [adminSessionVerified] = useState(true);
  const [tab, setTab] = useState<AdminTab>('overview');
  const activeTabRef = useRef<AdminTab>('overview');
  activeTabRef.current = tab;
  const feedbackTickRef = useRef<number>(0);
  const [modalErrTick, setModalErrTick] = useState<number>(0);
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [wilayaFilter, setWilayaFilter] = useState<string>('all');
  const [companyTypeFilter, setCompanyTypeFilter] = useState<'all' | 'public' | 'private'>('all');
  const [showSearchFilters, setShowSearchFilters] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [paymentFilter, setPaymentFilter] = useState<string>('all');
  const [showDeliveredOrders, setShowDeliveredOrders] = useState(false);
  const [deliveredOrdersCount, setDeliveredOrdersCount] = useState(0);

  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const overviewLoadedRef = useRef(false);
  const [financeSource, setFinanceSource] = useState<FinanceSource>('all');
  const [financePeriod, setFinancePeriod] = useState<FinancePeriod>('today');
  const [financeStatus, setFinanceStatus] = useState<FinanceStatus>('paid');
  const [financeCustomStart, setFinanceCustomStart] = useState<string>(() => {
    const dz = new Date(Date.now() + 60 * 60 * 1000);
    return `${dz.getUTCFullYear()}-${String(dz.getUTCMonth() + 1).padStart(2, '0')}-01`;
  });
  const [financeCustomEnd, setFinanceCustomEnd] = useState<string>(() => {
    const dz = new Date(Date.now() + 60 * 60 * 1000);
    return `${dz.getUTCFullYear()}-${String(dz.getUTCMonth() + 1).padStart(2, '0')}-${String(dz.getUTCDate()).padStart(2, '0')}`;
  });
  const [financeDateError, setFinanceDateError] = useState<string | null>(null);
  const [financeStats, setFinanceStats] = useState<FinanceStatsRecord | null>(null);
  const [financeLoading, setFinanceLoading] = useState(false);
  const [showFinanceOrders, setShowFinanceOrders] = useState(false);
  const [algeriaTodayDmy, setAlgeriaTodayDmy] = useState<string>(() => getAlgeriaTodayDmy());
  const [requests, setRequests] = useState<CompanyRecord[]>([]);
  const [expandedRequestIds, setExpandedRequestIds] = useState<Record<string, boolean>>({});
  const [companies, setCompanies] = useState<CompanyRecord[]>([]);
  const [showCompaniesList, setShowCompaniesList] = useState(false);
  const [companyCardPanel, setCompanyCardPanel] = useState<
    Record<string, 'credentials' | 'info' | null>
  >({});
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [showEmployeesList, setShowEmployeesList] = useState(false);
  const [orders, setOrders] = useState<AdminOrderRecord[]>([]);
  const [companyOptions, setCompanyOptions] = useState<CompanyOption[]>([]);
  const [employeeOptions, setEmployeeOptions] = useState<EmployeeOption[]>([]);
  const [truckOptions, setTruckOptions] = useState<TruckOptionRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [sendingReminderNotifId, setSendingReminderNotifId] = useState<string | null>(null);
  const [reminderNotifFeedback, setReminderNotifFeedback] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});
  const [credentialDispatches, setCredentialDispatches] = useState<EmailDispatchRecord[]>([]);
  const [reportDispatches, setReportDispatches] = useState<EmailDispatchRecord[]>([]);
  const [invoiceDispatches, setInvoiceDispatches] = useState<EmailDispatchRecord[]>([]);
  const [invLogOpFilter, setInvLogOpFilter] = useState<'all' | 'maintenance' | 'sale'>('all');
  const [paymentReminders, setPaymentReminders] = useState<PaymentReminderDispatchRecord[]>([]);
  const [backups, setBackups] = useState<Array<{ filename: string; sizeBytes: number; createdAt: string }>>([]);
  const [testCompanies, setTestCompanies] = useState<TestCompanyRecord[]>([]);
  const [deletingTestId, setDeletingTestId] = useState<string | null>(null);

  // Per-tab Server Pagination (20 / 50 / 100)
  const [reqPage, setReqPage] = useState(1);
  const [reqPageSize, setReqPageSize] = useState<20 | 50 | 100>(20);
  const [reqPagination, setReqPagination] = useState<PaginationMeta>({ page: 1, pageSize: 20, total: 0, totalPages: 1 });

  const [ordPage, setOrdPage] = useState(1);
  const [ordPageSize, setOrdPageSize] = useState<20 | 50 | 100>(20);
  const [ordPagination, setOrdPagination] = useState<PaginationMeta>({ page: 1, pageSize: 20, total: 0, totalPages: 1 });

  const [compPage, setCompPage] = useState(1);
  const [compPageSize, setCompPageSize] = useState<20 | 50 | 100>(20);
  const [compPagination, setCompPagination] = useState<PaginationMeta>({ page: 1, pageSize: 20, total: 0, totalPages: 1 });

  const [empPage, setEmpPage] = useState(1);
  const [empPageSize, setEmpPageSize] = useState<20 | 50 | 100>(20);
  const [empPagination, setEmpPagination] = useState<PaginationMeta>({ page: 1, pageSize: 20, total: 0, totalPages: 1 });

  const [credPage, setCredPage] = useState(1);
  const [credPageSize, setCredPageSize] = useState<20 | 50 | 100>(20);
  const [credPagination, setCredPagination] = useState<PaginationMeta>({ page: 1, pageSize: 20, total: 0, totalPages: 1 });

  const [repLogPage, setRepLogPage] = useState(1);
  const [repLogPageSize, setRepLogPageSize] = useState<20 | 50 | 100>(20);
  const [repLogPagination, setRepLogPagination] = useState<PaginationMeta>({ page: 1, pageSize: 20, total: 0, totalPages: 1 });

  const [invLogPage, setInvLogPage] = useState(1);
  const [invLogPageSize, setInvLogPageSize] = useState<20 | 50 | 100>(20);
  const [invLogPagination, setInvLogPagination] = useState<PaginationMeta>({ page: 1, pageSize: 20, total: 0, totalPages: 1 });

  const [remPage, setRemPage] = useState(1);
  const [remPageSize, setRemPageSize] = useState<20 | 50 | 100>(20);
  const [remPagination, setRemPagination] = useState<PaginationMeta>({ page: 1, pageSize: 20, total: 0, totalPages: 1 });

  // Sequential "test" Wizard Modal (lazy-loaded)
  const [showTestWizard, setShowTestWizard] = useState(false);
  const [showTwoFactorPanel, setShowTwoFactorPanel] = useState<boolean>(() => {
    try {
      return localStorage.getItem('see_admin_show_2fa_panel') === '1';
    } catch {
      return false;
    }
  });

  // Maintenance Report Modal (create/edit draft or preview/send PDF)
  const [activeReportModal, setActiveReportModal] = useState<{
    order: AdminOrderRecord;
    mode: 'form' | 'preview';
  } | null>(null);

  // Official Invoice Modal (multi-step wizard + literal PDF preview/send)
  const [activeInvoiceOrder, setActiveInvoiceOrder] = useState<AdminOrderRecord | null>(null);

  const [showNavDrawer, setShowNavDrawer] = useState(false);
  const [navDrawerMounted, setNavDrawerMounted] = useState(false);
  const [navDrawerOpen, setNavDrawerOpen] = useState(false);
  const navDrawerRef = useRef<HTMLDivElement | null>(null);
  const navBackdropRef = useRef<HTMLDivElement | null>(null);
  const navScrollRef = useRef<HTMLElement | null>(null);
  const [showNotifDrawer, setShowNotifDrawer] = useState(false);
  const notifDrawerRef = useRef<HTMLDivElement | null>(null);
  const notifScrollRef = useRef<HTMLDivElement | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    type: 'ok' | 'err';
    text: string;
    originTab: AdminTab;
    tick: number;
    autoScroll?: boolean;
  } | null>(null);

  // Credentials reveal modal (shown once on creation/approval/reset)
  const [credentialReveal, setCredentialReveal] = useState<{
    title: string;
    subtitle: string;
    username: string;
    password: string;
    copied?: boolean;
  } | null>(null);

  // Password-gated reveal state for company & employee cards
  const [revealedPasswords, setRevealedPasswords] = useState<Record<string, string>>({});
  const [revealPrompt, setRevealPrompt] = useState<{
    userId: string;
    label: string;
    username: string;
  } | null>(null);
  const [revealSecretInput, setRevealSecretInput] = useState('');
  const [revealError, _setRevealError] = useState<string | null>(null);
  const setRevealError = useCallback((msg: string | null) => {
    _setRevealError(msg);
    if (msg) setModalErrTick((n) => n + 1);
  }, []);
  const [revealBusy, setRevealBusy] = useState(false);

  // Trash & Soft-Delete Confirmation Modal State
  const [trashItems, setTrashItems] = useState<TrashItemRecord[]>([]);
  const [showTrashItems, setShowTrashItems] = useState(false);
  const [trashCounts, setTrashCounts] = useState({
    total: 0,
    company: 0,
    order: 0,
    employee: 0,
    cylinder_order: 0,
  });
  const [trashTypeFilter, setTrashTypeFilter] = useState<
    'all' | 'company' | 'order' | 'employee' | 'cylinder_order'
  >('all');
  const [trashSearch, setTrashSearch] = useState('');
  const [seenTrashCount, setSeenTrashCount] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('see_trash_seen_count') || '0');
      return Number.isFinite(saved) && saved >= 0 ? saved : 0;
    } catch {
      return 0;
    }
  });
  const [restoringKey, setRestoringKey] = useState<string | null>(null);
  const [deletePrompt, setDeletePrompt] = useState<{
    entityType: 'company' | 'order' | 'employee';
    entityId: string;
    label: string;
  } | null>(null);
  const [deleteCodeInput, setDeleteCodeInput] = useState('');
  const [deleteError, _setDeleteError] = useState<string | null>(null);
  const setDeleteError = useCallback((msg: string | null) => {
    _setDeleteError(msg);
    if (msg) setModalErrTick((n) => n + 1);
  }, []);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // Add Employee Modal & Phone Search
  const [showAddEmployee, setShowAddEmployee] = useState(false);
  const [newEmployeeName, setNewEmployeeName] = useState('');
  const [newEmployeePhone, setNewEmployeePhone] = useState('');
  const [newEmployeePhoneTouched, setNewEmployeePhoneTouched] = useState(false);
  const [newEmployeeError, _setNewEmployeeError] = useState<string | null>(null);
  const setNewEmployeeError = useCallback((msg: string | null) => {
    _setNewEmployeeError(msg);
    if (msg) setModalErrTick((n) => n + 1);
  }, []);
  const [newEmployeeSubmitting, setNewEmployeeSubmitting] = useState(false);
  const newEmployeeSubmittingRef = useRef(false);
  const [employeePhoneSearch, setEmployeePhoneSearch] = useState('');
  const [debouncedEmployeePhoneSearch, setDebouncedEmployeePhoneSearch] = useState('');

  // Edit Employee Modal
  const [editingEmployee, setEditingEmployee] = useState<EmployeeRecord | null>(null);
  const [eeName, setEeName] = useState('');
  const [eePhone, setEePhone] = useState('');
  const [eePhoneTouched, setEePhoneTouched] = useState(false);
  const [eeError, _setEeError] = useState<string | null>(null);
  const setEeError = useCallback((msg: string | null) => {
    _setEeError(msg);
    if (msg) setModalErrTick((n) => n + 1);
  }, []);
  const [eeBusy, setEeBusy] = useState(false);

  // Employee Activity Drawer
  const [empActivity, setEmpActivity] = useState<{
    employee: EmployeeRecord;
    assignedOrders: Array<{ id: string; serial_number: string; status: OrderStatus; company_name: string }>;
    logs: Array<{ id: string; serial_number: string; previous_status: OrderStatus | null; new_status: OrderStatus; changed_at_date: string; changed_at_time: string; is_undo: number }>;
  } | null>(null);

  // Add Company Direct Modal
  const [showAddCompany, setShowAddCompany] = useState(false);
  const [ncType, setNcType] = useState<'public' | 'private' | ''>('');
  const [ncName, setNcName] = useState('');
  const [ncNis, setNcNis] = useState('');
  const [ncManager, setNcManager] = useState('');
  const [ncPhone, setNcPhone] = useState('');
  const [ncPhoneTouched, setNcPhoneTouched] = useState(false);
  const [ncError, _setNcError] = useState<string | null>(null);
  const setNcError = useCallback((msg: string | null) => {
    _setNcError(msg);
    if (msg) setModalErrTick((n) => n + 1);
  }, []);
  const [ncEmail, setNcEmail] = useState('');
  const [ncWilaya, setNcWilaya] = useState('25');
  const [ncAddress, setNcAddress] = useState('');
  const [ncSubmitting, setNcSubmitting] = useState(false);
  const ncSubmittingRef = useRef(false);

  // Edit Company Modal
  const [editingCompany, setEditingCompany] = useState<CompanyRecord | null>(null);
  const [ecType, setEcType] = useState<'public' | 'private'>('private');
  const [ecName, setEcName] = useState('');
  const [ecNis, setEcNis] = useState('');
  const [ecManager, setEcManager] = useState('');
  const [ecPhone, setEcPhone] = useState('');
  const [ecPhoneTouched, setEcPhoneTouched] = useState(false);
  const [ecEmail, setEcEmail] = useState('');
  const [ecWilaya, setEcWilaya] = useState('25');
  const [ecAddress, setEcAddress] = useState('');
  const [ecError, _setEcError] = useState<string | null>(null);
  const setEcError = useCallback((msg: string | null) => {
    _setEcError(msg);
    if (msg) setModalErrTick((n) => n + 1);
  }, []);
  const [ecBusy, setEcBusy] = useState(false);

  // Confidential Admin Internal Notes Modal (Admin-only, never exposed to companies/employees)
  const [noteModalCompany, setNoteModalCompany] = useState<{
    id: string;
    name: string;
    admin_internal_notes?: string | null;
    admin_internal_notes_updated_at?: string | null;
  } | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteError, _setNoteError] = useState<string | null>(null);
  const setNoteError = useCallback((msg: string | null) => {
    _setNoteError(msg);
    if (msg) setModalErrTick((n) => n + 1);
  }, []);
  const [noteBusy, setNoteBusy] = useState(false);

  // Create Order Modal (for permanent/approved companies & periodic maintenance due)
  const [showCreateOrder, setShowCreateOrder] = useState(false);
  const [coPeriodicNotifId, setCoPeriodicNotifId] = useState<string | null>(null);
  const [coPeriodicCompanyName, setCoPeriodicCompanyName] = useState('');
  const [coCompanyId, setCoCompanyId] = useState('');
  const [coApprox, setCoApprox] = useState('');
  const [coExpiry, setCoExpiry] = useState('');
  const [coExpiryValidation, setCoExpiryValidation] = useState<ExpiryDateValidationState>({
    isEmpty: true,
    isComplete: false,
    isValid: true,
    errorMessage: null,
  });
  const [coEmpId, setCoEmpId] = useState('');
  const [coSubmitBusy, setCoSubmitBusy] = useState(false);
  const [coError, _setCoError] = useState<string | null>(null);
  const setCoError = useCallback((msg: string | null) => {
    _setCoError(msg);
    if (msg) setModalErrTick((n) => n + 1);
  }, []);

  // Order Detail / Action Modal (Actual count, Truck, Payment, Audit logs)
  const [selectedOrder, setSelectedOrder] = useState<AdminOrderRecord | null>(null);
  const [collectPromptOrder, setCollectPromptOrder] = useState<AdminOrderRecord | null>(null);
  const [collectActualInput, setCollectActualInput] = useState('');
  const [editActualOrder, setEditActualOrder] = useState<AdminOrderRecord | null>(null);
  const [editActualInput, setEditActualInput] = useState('');
  const [editActualError, _setEditActualError] = useState<string | null>(null);
  const setEditActualError = useCallback((msg: string | null) => {
    _setEditActualError(msg);
    if (msg) setModalErrTick((n) => n + 1);
  }, []);
  const [editActualBusy, setEditActualBusy] = useState(false);
  const [paymentBusy, setPaymentBusy] = useState(false);
  const [revertPaymentModalOrder, setRevertPaymentModalOrder] = useState<AdminOrderRecord | null>(null);
  const [revertPaymentReason, setRevertPaymentReason] = useState('');
  const [revertPaymentError, _setRevertPaymentError] = useState<string | null>(null);
  const setRevertPaymentError = useCallback((msg: string | null) => {
    _setRevertPaymentError(msg);
    if (msg) setModalErrTick((n) => n + 1);
  }, []);
  const [confirmCollectOrder, setConfirmCollectOrder] = useState<AdminOrderRecord | null>(null);
  const [confirmCollectBusy, setConfirmCollectBusy] = useState(false);
  const [confirmCollectError, _setConfirmCollectError] = useState<string | null>(null);
  const setConfirmCollectError = useCallback((msg: string | null) => {
    _setConfirmCollectError(msg);
    if (msg) setModalErrTick((n) => n + 1);
  }, []);
  const collectedFundsCardRef = useRef<HTMLDivElement | null>(null);
  const [collectedTicker, setCollectedTicker] = useState<{ id: number; amount: number } | null>(null);
  const [animatedCollectedDzd, setAnimatedCollectedDzd] = useState<number | null>(null);
  const collectedAnimCleanupRef = useRef<(() => void) | null>(null);

  const handleDebouncedSearchChange = useCallback((nextValue: string) => {
    setDebouncedSearch((prev) => {
      if (prev === nextValue) return prev;
      setReqPage(1);
      setOrdPage(1);
      setCompPage(1);
      setEmpPage(1);
      return nextValue;
    });
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const normalized = employeePhoneSearch.trim();
      setDebouncedEmployeePhoneSearch((prev) => {
        if (prev === normalized) return prev;
        setEmpPage(1);
        return normalized;
      });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [employeePhoneSearch]);

  const handleAuthError = useCallback(
    (err: unknown) => {
      const status = (err as { status?: number }).status;
      if (status === 401 || status === 403) {
        onLogout();
      }
    },
    [onLogout]
  );

  const loadShared = useCallback(async () => {
    if (!adminSessionVerified) return;
    if (!overviewLoadedRef.current) {
      setOverviewLoading(true);
    }
    setOverviewError(null);

    const fetchOverviewWithRetry = async (): Promise<OverviewStats> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          return await apiFetch<OverviewStats>('/api/admin/overview');
        } catch (err) {
          lastErr = err;
          const status = (err as { status?: number }).status;
          if (status === 401 || status === 403) {
            throw err;
          }
          if (attempt < 2) {
            await new Promise((r) => window.setTimeout(r, 600 * (attempt + 1)));
          }
        }
      }
      throw lastErr;
    };

    const [ovResult, notifsResult] = await Promise.allSettled([
      fetchOverviewWithRetry(),
      apiFetch<{ notifications: NotificationRecord[]; unreadCount: number }>(
        '/api/admin/notifications'
      ),
    ]);

    if (ovResult.status === 'fulfilled') {
      overviewLoadedRef.current = true;
      setOverview(ovResult.value);
      setOverviewError(null);
    } else {
      handleAuthError(ovResult.reason);
      setOverviewError(
        getSafeErrorMessage(
          ovResult.reason,
          lang,
          'تعذر تحميل ملخص لوحة القيادة. يرجى إعادة المحاولة.',
          'Impossible de charger le tableau de bord.'
        )
      );
    }

    if (notifsResult.status === 'fulfilled') {
      setNotifications(notifsResult.value.notifications);
      setUnreadCount(notifsResult.value.unreadCount);
    } else {
      handleAuthError(notifsResult.reason);
    }

    setOverviewLoading(false);
  }, [adminSessionVerified, handleAuthError, lang]);

  const loadOptions = useCallback(async () => {
    if (!adminSessionVerified) return;
    try {
      const [compOpts, empOpts, trkOpts] = await Promise.all([
        apiFetch<{ companies: CompanyOption[] }>('/api/admin/companies/options'),
        apiFetch<{ employees: EmployeeOption[] }>('/api/admin/employees/options'),
        apiFetch<{ trucks: TruckOptionRecord[] }>('/api/admin/trucks/options'),
      ]);
      setCompanyOptions(compOpts.companies);
      setEmployeeOptions(empOpts.employees);
      setTruckOptions(trkOpts.trucks);
    } catch (err) {
      handleAuthError(err);
    }
  }, [adminSessionVerified, handleAuthError]);

  const loadSystemLogs = useCallback(async () => {
    if (!adminSessionVerified) return;
    try {
      const [cred, repLog, invLog, rem, bk, tc] = await Promise.all([
        apiFetch<{ dispatches: EmailDispatchRecord[]; pagination?: PaginationMeta }>(
          `/api/admin/email-dispatches?category=credentials&page=${credPage}&pageSize=${credPageSize}`
        ),
        apiFetch<{ dispatches: EmailDispatchRecord[]; pagination?: PaginationMeta }>(
          `/api/admin/email-dispatches?category=maintenance_reports&page=${repLogPage}&pageSize=${repLogPageSize}`
        ),
        apiFetch<{ dispatches: EmailDispatchRecord[]; pagination?: PaginationMeta }>(
          `/api/admin/email-dispatches?category=invoices&operationType=${encodeURIComponent(invLogOpFilter)}&page=${invLogPage}&pageSize=${invLogPageSize}`
        ),
        apiFetch<{ reminders: PaymentReminderDispatchRecord[]; pagination?: PaginationMeta }>(
          `/api/admin/payment-reminders?page=${remPage}&pageSize=${remPageSize}`
        ),
        apiFetch<{ backups: Array<{ filename: string; sizeBytes: number; createdAt: string }> }>(
          '/api/admin/backups'
        ),
        apiFetch<{ testCompanies: TestCompanyRecord[] }>('/api/admin/test-companies'),
      ]);
      setCredentialDispatches(cred.dispatches);
      if (cred.pagination) {
        setCredPagination(cred.pagination);
        if (cred.pagination.page !== credPage) setCredPage(cred.pagination.page);
      }
      setReportDispatches(repLog.dispatches);
      if (repLog.pagination) {
        setRepLogPagination(repLog.pagination);
        if (repLog.pagination.page !== repLogPage) setRepLogPage(repLog.pagination.page);
      }
      setInvoiceDispatches(invLog.dispatches);
      if (invLog.pagination) {
        setInvLogPagination(invLog.pagination);
        if (invLog.pagination.page !== invLogPage) setInvLogPage(invLog.pagination.page);
      }
      setPaymentReminders(rem.reminders);
      if (rem.pagination) {
        setRemPagination(rem.pagination);
        if (rem.pagination.page !== remPage) setRemPage(rem.pagination.page);
      }
      setBackups(bk.backups);
      setTestCompanies(tc.testCompanies);
    } catch (err) {
      handleAuthError(err);
    }
  }, [
    adminSessionVerified,
    credPage,
    credPageSize,
    repLogPage,
    repLogPageSize,
    invLogPage,
    invLogPageSize,
    invLogOpFilter,
    remPage,
    remPageSize,
    handleAuthError,
  ]);

  const loadActiveTab = useCallback(async () => {
    if (!adminSessionVerified) return;
    try {
      if (tab === 'overview') {
        if (financePeriod === 'custom') {
          if (!financeCustomStart || !financeCustomEnd || financeCustomStart > financeCustomEnd) {
            setFinanceDateError(
              lang === 'ar'
                ? 'يرجى اختيار تاريخ بداية أقدم من أو يساوي تاريخ النهاية.'
                : 'La date de début doit être antérieure ou égale à la date de fin.'
            );
            return;
          }
        }
        setFinanceDateError(null);
        setFinanceLoading(true);
        try {
          const qs = new URLSearchParams({
            source: financeSource,
            period: financePeriod,
            status: financeStatus,
          });
          if (financePeriod === 'custom') {
            qs.set('startDate', financeCustomStart);
            qs.set('endDate', financeCustomEnd);
          }
          const stats = await apiFetch<FinanceStatsRecord>(`/api/admin/finance-stats?${qs.toString()}`);
          setFinanceStats(stats);
        } finally {
          setFinanceLoading(false);
        }
      } else if (tab === 'requests') {
        const res = await apiFetch<{ requests: CompanyRecord[]; pagination?: PaginationMeta }>(
          `/api/admin/company-requests?page=${reqPage}&pageSize=${reqPageSize}&q=${encodeURIComponent(debouncedSearch)}&wilaya=${encodeURIComponent(wilayaFilter)}&companyType=${encodeURIComponent(companyTypeFilter)}`
        );
        setRequests(res.requests);
        if (res.pagination) {
          setReqPagination(res.pagination);
          if (res.pagination.page !== reqPage) setReqPage(res.pagination.page);
        }
      } else if (tab === 'orders') {
        const [ords, empOpts, trkOpts] = await Promise.all([
          apiFetch<{ orders: AdminOrderRecord[]; pagination?: PaginationMeta; deliveredCount?: number }>(
            `/api/admin/orders?page=${ordPage}&pageSize=${ordPageSize}&q=${encodeURIComponent(debouncedSearch)}&status=${statusFilter}&payment=${paymentFilter}&wilaya=${encodeURIComponent(wilayaFilter)}&companyType=${encodeURIComponent(companyTypeFilter)}&includeDelivered=${showDeliveredOrders ? '1' : '0'}`
          ),
          apiFetch<{ employees: EmployeeOption[] }>('/api/admin/employees/options'),
          apiFetch<{ trucks: TruckOptionRecord[] }>('/api/admin/trucks/options'),
        ]);
        setOrders(ords.orders);
        setDeliveredOrdersCount(ords.deliveredCount ?? 0);
        setEmployeeOptions(empOpts.employees);
        setTruckOptions(trkOpts.trucks);
        if (ords.pagination) {
          setOrdPagination(ords.pagination);
          if (ords.pagination.page !== ordPage) setOrdPage(ords.pagination.page);
        }
        setSelectedOrder((prev) => {
          if (!prev) return null;
          return ords.orders.find((o) => o.id === prev.id) ?? prev;
        });
      } else if (tab === 'companies') {
        const res = await apiFetch<{ companies: CompanyRecord[]; pagination?: PaginationMeta }>(
          `/api/admin/companies?page=${compPage}&pageSize=${compPageSize}&q=${encodeURIComponent(debouncedSearch)}&wilaya=${encodeURIComponent(wilayaFilter)}&companyType=${encodeURIComponent(companyTypeFilter)}`
        );
        setCompanies(res.companies);
        if (res.pagination) {
          setCompPagination(res.pagination);
          if (res.pagination.page !== compPage) setCompPage(res.pagination.page);
        }
      } else if (tab === 'employees') {
        const res = await apiFetch<{ employees: EmployeeRecord[]; pagination?: PaginationMeta }>(
          `/api/admin/employees?page=${empPage}&pageSize=${empPageSize}&phone=${encodeURIComponent(debouncedEmployeePhoneSearch)}`
        );
        setEmployees(res.employees);
        if (res.pagination) {
          setEmpPagination(res.pagination);
          if (res.pagination.page !== empPage) setEmpPage(res.pagination.page);
        }
      } else if (tab === 'trash') {
        const effectiveQuery = trashSearch.trim();
        const res = await apiFetch<{
          items: TrashItemRecord[];
          counts: {
            total: number;
            company: number;
            order: number;
            employee: number;
            cylinder_order?: number;
          };
        }>(
          `/api/admin/trash?type=${encodeURIComponent(trashTypeFilter)}&q=${encodeURIComponent(effectiveQuery)}`
        );
        setTrashItems(res.items);
        setTrashCounts({
          total: res.counts.total,
          company: res.counts.company,
          order: res.counts.order,
          employee: res.counts.employee,
          cylinder_order: res.counts.cylinder_order ?? 0,
        });
      } else if (tab === 'cylinder_sales') {
        const empOpts = await apiFetch<{ employees: EmployeeOption[] }>(
          '/api/admin/employees/options'
        );
        setEmployeeOptions(empOpts.employees);
      } else if (tab === 'system') {
        await loadSystemLogs();
      }
    } catch (err) {
      handleAuthError(err);
    }
  }, [
    adminSessionVerified,
    tab,
    financeSource,
    financePeriod,
    financeStatus,
    financeCustomStart,
    financeCustomEnd,
    lang,
    algeriaTodayDmy,
    reqPage,
    reqPageSize,
    ordPage,
    ordPageSize,
    compPage,
    compPageSize,
    empPage,
    empPageSize,
    debouncedEmployeePhoneSearch,
    debouncedSearch,
    wilayaFilter,
    companyTypeFilter,
    statusFilter,
    paymentFilter,
    showDeliveredOrders,
    trashTypeFilter,
    trashSearch,
    loadSystemLogs,
    handleAuthError,
  ]);

  const loadAll = useCallback(async () => {
    await Promise.all([loadShared(), loadActiveTab()]);
  }, [loadShared, loadActiveTab]);

  useEffect(() => {
    const syncAlgeriaDate = () => {
      const next = getAlgeriaTodayDmy();
      setAlgeriaTodayDmy((prev) => (prev === next ? prev : next));
    };
    const timer = window.setInterval(syncAlgeriaDate, 15_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        syncAlgeriaDate();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  useEffect(() => {
    if (adminSessionVerified) {
      loadShared();
    }
  }, [adminSessionVerified, loadShared, lastSocketTick, algeriaTodayDmy]);

  useEffect(() => {
    if (adminSessionVerified) {
      void syncOrRestoreServerStamp().catch(() => undefined);
      void prefetchAdminPdfTicket();
    }
  }, [adminSessionVerified, lastSocketTick]);

  useEffect(() => {
    if (!adminSessionVerified) return;
    const onResume = () => {
      if (document.visibilityState === 'visible') {
        void syncOrRestoreServerStamp().catch(() => undefined);
        void prefetchAdminPdfTicket();
      }
    };
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [adminSessionVerified]);

  useEffect(() => {
    if (adminSessionVerified) {
      loadActiveTab();
    }
  }, [adminSessionVerified, loadActiveTab, lastSocketTick]);

  // Keep open Order Details modal live-synced on WebSocket events regardless of tab/filter
  const selectedOrderId = selectedOrder?.id ?? null;
  useEffect(() => {
    if (!adminSessionVerified || !selectedOrderId || lastSocketTick === 0) return;
    let cancelled = false;
    apiFetch<{ order: AdminOrderRecord }>(`/api/admin/orders/${selectedOrderId}`)
      .then((res) => {
        if (!cancelled) {
          setSelectedOrder(res.order);
        }
      })
      .catch((err) => {
        if (!cancelled && (err as { status?: number })?.status === 404) {
          setSelectedOrder(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [adminSessionVerified, selectedOrderId, lastSocketTick]);

  useEffect(() => {
    if (adminSessionVerified && showCreateOrder) {
      loadOptions();
    }
  }, [adminSessionVerified, showCreateOrder, loadOptions]);

  useEffect(() => {
    if (
      tab === 'companies' &&
      (debouncedSearch.trim().length > 0 || wilayaFilter !== 'all' || companyTypeFilter !== 'all')
    ) {
      setShowCompaniesList(true);
    }
  }, [tab, debouncedSearch, wilayaFilter, companyTypeFilter]);

  const getWilayaName = (code: string) => {
    const w = wilayas.find((i) => i.code === code);
    return w ? (lang === 'ar' ? w.nameAr : w.nameFr) : code;
  };

  const notifyOk = useCallback((text: string, opts?: { autoScroll?: boolean }) => {
    feedbackTickRef.current += 1;
    setFeedbackBanner({
      type: 'ok',
      text,
      originTab: activeTabRef.current,
      tick: feedbackTickRef.current,
      autoScroll: opts?.autoScroll !== false,
    });
  }, []);
  const notifyErr = useCallback(
    (err: unknown) => {
      feedbackTickRef.current += 1;
      setFeedbackBanner({
        type: 'err',
        text: getSafeErrorMessage(err, lang),
        originTab: activeTabRef.current,
        tick: feedbackTickRef.current,
        autoScroll: true,
      });
    },
    [lang]
  );

  const handleSendPaymentReminder = async (notifId: string) => {
    if (sendingReminderNotifId) return;
    setSendingReminderNotifId(notifId);
    setReminderNotifFeedback((prev) => {
      const next = { ...prev };
      delete next[notifId];
      return next;
    });
    try {
      const res = await apiFetch<{
        ok: boolean;
        messageAr?: string;
        messageFr?: string;
      }>(`/api/admin/notifications/${encodeURIComponent(notifId)}/send-payment-reminder`, {
        method: 'POST',
      });
      const msg =
        lang === 'ar'
          ? res.messageAr || 'تم إرسال رسالة تذكير الدفع بنجاح.'
          : res.messageFr || 'Rappel de paiement envoyé avec succès.';
      setReminderNotifFeedback((prev) => ({ ...prev, [notifId]: { ok: true, text: msg } }));
      notifyOk(msg);
      await loadShared();
      if (tab === 'system') {
        await loadSystemLogs();
      }
    } catch (err) {
      const msg = getSafeErrorMessage(
        err,
        lang,
        'تعذر إرسال رسالة التذكير.',
        'Impossible d’envoyer le rappel.'
      );
      setReminderNotifFeedback((prev) => ({ ...prev, [notifId]: { ok: false, text: msg } }));
      notifyErr(err);
    } finally {
      setSendingReminderNotifId(null);
    }
  };

  const resetAndOpenTestWizard = () => {
    setShowTestWizard(true);
  };

  const handleDeleteTestCompany = async (company: TestCompanyRecord) => {
    setDeletingTestId(company.id);
    try {
      await apiFetch(`/api/admin/test-companies/${company.id}`, { method: 'DELETE' });
      notifyOk(
        lang === 'ar'
          ? `تم حذف المؤسسة التجريبية (${company.name}) وجميع طلباتها وسجلاتها نهائياً.`
          : `Entreprise test (${company.name}) supprimée définitivement.`
      );
      await loadAll();
    } catch (err) {
      notifyErr(err);
    } finally {
      setDeletingTestId(null);
    }
  };

  // Actions
  const handleApproveRequest = async (company: CompanyRecord) => {
    try {
      const res = await apiFetch<{
        credentials?: { username?: string; password?: string };
        emailDelivery?: { deliveryMode?: string; status?: string };
      }>(`/api/admin/company-requests/${company.id}/approve`, { method: 'POST' });

      const username = res?.credentials?.username;
      const password = res?.credentials?.password;
      if (!username || !password) {
        await loadAll();
        throw createClientError(
          'INVALID_SERVER_RESPONSE',
          'تعذر استلام بيانات الدخول الجديدة من الخادم. يرجى تحديث القائمة والتحقق من حساب المؤسسة.',
          'Impossible de récupérer les identifiants depuis le serveur. Veuillez actualiser la liste.'
        );
      }

      setCredentialReveal({
        title: lang === 'ar' ? `تم قبول وتفعيل حساب: ${company.name}` : `Compte activé : ${company.name}`,
        subtitle:
          res.emailDelivery?.deliveryMode === 'smtp'
            ? lang === 'ar'
              ? `تم إرسال بيانات الدخول تلقائياً إلى ${company.email}`
              : `Identifiants envoyés par email à ${company.email}`
            : lang === 'ar'
            ? `تم حفظ رسالة البريد في سجل المراسلات لـ ${company.email} (SMTP غير مضبوط محلياً)`
            : `Email enregistré dans le journal pour ${company.email}`,
        username,
        password,
      });
      await loadAll();
    } catch (err) {
      notifyErr(err);
    }
  };

  const handleRejectRequest = async (id: string) => {
    try {
      await apiFetch(`/api/admin/company-requests/${id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Rejected by administration' }),
      });
      notifyOk(lang === 'ar' ? 'تم رفض الطلب.' : 'Demande refusée.');
      await loadAll();
    } catch (err) {
      notifyErr(err);
    }
  };

  const handleRevertRequest = async (company: CompanyRecord) => {
    try {
      await apiFetch(`/api/admin/company-requests/${company.id}/revert`, {
        method: 'POST',
      });
      if (company.user_id) {
        setRevealedPasswords((prev) => {
          if (!(company.user_id! in prev)) return prev;
          const next = { ...prev };
          delete next[company.user_id!];
          return next;
        });
      }
      notifyOk(
        lang === 'ar'
          ? 'تم التراجع عن القرار وإعادة الطلب إلى قيد المراجعة.'
          : 'Décision annulée, demande remise en attente.'
      );
      await loadAll();
    } catch (err) {
      notifyErr(err);
    }
  };

  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newEmployeeSubmittingRef.current) return;
    setNewEmployeeError(null);
    if (!newEmployeeName.trim()) {
      setNewEmployeeError(
        lang === 'ar' ? 'يرجى إدخال إسم و لقب العامل.' : 'Veuillez saisir le nom et prénom de l’employé.'
      );
      return;
    }
    if (!isValidBusinessPhone(newEmployeePhone)) {
      setNewEmployeePhoneTouched(true);
      setNewEmployeeError(t.phoneFormatError);
      return;
    }
    newEmployeeSubmittingRef.current = true;
    setNewEmployeeSubmitting(true);
    try {
      const res = await apiFetch<{
        employee: EmployeeRecord;
        credentials: { username: string; password: string };
      }>('/api/admin/employees', {
        method: 'POST',
        body: JSON.stringify({
          fullName: newEmployeeName.trim(),
          phone: normalizeAlgerianPhone(newEmployeePhone),
        }),
      });

      const username = res?.credentials?.username;
      const password = res?.credentials?.password;
      const fullName = res?.employee?.full_name || newEmployeeName.trim();
      setShowAddEmployee(false);
      setNewEmployeeName('');
      setNewEmployeePhone('');
      setNewEmployeePhoneTouched(false);
      setNewEmployeeError(null);
      if (!username || !password) {
        await loadAll();
        throw createClientError(
          'INVALID_SERVER_RESPONSE',
          'تعذر استلام بيانات الدخول الجديدة من الخادم. يرجى تحديث القائمة والتحقق من حساب العامل.',
          'Impossible de récupérer les identifiants depuis le serveur. Veuillez actualiser la liste.'
        );
      }
      setCredentialReveal({
        title: lang === 'ar' ? `حساب العامل الجديد: ${fullName}` : `Nouvel employé : ${fullName}`,
        subtitle:
          lang === 'ar'
            ? 'احفظ هذه البيانات وسلّمها للعامل مباشرة لتسجيل الدخول إلى حسابه.'
            : 'Notez ces identifiants et remettez-les directement à l’employé pour se connecter.',
        username,
        password,
      });
      await loadAll();
    } catch (err) {
      setNewEmployeeError(
        getSafeErrorMessage(err, lang, 'تعذر إنشاء حساب العامل', 'Erreur lors de la création')
      );
      notifyErr(err);
    } finally {
      newEmployeeSubmittingRef.current = false;
      setNewEmployeeSubmitting(false);
    }
  };

  const openEditEmployeeModal = (emp: EmployeeRecord) => {
    setEditingEmployee(emp);
    setEeName(emp.full_name);
    setEePhone(emp.phone ? sanitizeDigitsOnly(emp.phone, 10) : '');
    setEePhoneTouched(false);
    setEeError(null);
    setEeBusy(false);
  };

  const handleUpdateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEmployee) return;
    setEeError(null);
    const trimmedPhone = eePhone.trim();
    if (trimmedPhone.length > 0 && !isValidBusinessPhone(trimmedPhone)) {
      setEePhoneTouched(true);
      setEeError(t.phoneFormatError);
      return;
    }
    setEeBusy(true);
    try {
      await apiFetch(`/api/admin/employees/${editingEmployee.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: eeName.trim(),
          phone: trimmedPhone.length > 0 ? normalizeAlgerianPhone(trimmedPhone) : '',
        }),
      });
      setEditingEmployee(null);
      notifyOk(
        lang === 'ar'
          ? 'تم تحديث بيانات العامل ورقم هاتفه بنجاح.'
          : 'Données de l’employé mises à jour.'
      );
      await loadAll();
    } catch (err) {
      setEeError(
        getSafeErrorMessage(err, lang, 'تعذر تحديث بيانات العامل', 'Erreur lors de la mise à jour')
      );
      notifyErr(err);
    } finally {
      setEeBusy(false);
    }
  };

  const handleToggleEmployee = async (emp: EmployeeRecord) => {
    try {
      await apiFetch(`/api/admin/employees/${emp.id}/toggle-status`, { method: 'PATCH' });
      notifyOk(
        emp.is_active === 1
          ? lang === 'ar'
            ? `تم تعطيل حساب العامل ${emp.full_name}`
            : `Compte employé désactivé`
          : lang === 'ar'
          ? `تم تفعيل حساب العامل ${emp.full_name}`
          : `Compte employé réactivé`
      );
      await loadAll();
    } catch (err) {
      notifyErr(err);
    }
  };

  const handleRegenerateEmployeePassword = async (emp: EmployeeRecord) => {
    try {
      const res = await apiFetch<{ credentials?: { username?: string; password?: string } }>(
        `/api/admin/employees/${emp.id}/regenerate-credentials`,
        { method: 'POST' }
      );
      const username = res?.credentials?.username;
      const password = res?.credentials?.password;
      if (!username || !password) {
        await loadAll();
        throw createClientError(
          'INVALID_SERVER_RESPONSE',
          'تعذر استلام بيانات الدخول الجديدة من الخادم. يرجى المحاولة مجدداً.',
          'Impossible de récupérer les nouveaux identifiants depuis le serveur.'
        );
      }
      setRevealedPasswords((prev) => {
        const next = { ...prev };
        delete next[emp.id];
        return next;
      });
      setCredentialReveal({
        title: lang === 'ar' ? `بيانات دخول جديدة: ${emp.full_name}` : `Nouveaux identifiants : ${emp.full_name}`,
        subtitle: lang === 'ar' ? 'تم توليد كلمة مرور جديدة وحفظها بشكل مشفر.' : 'Nouveau mot de passe généré.',
        username,
        password,
      });
      await loadAll();
    } catch (err) {
      notifyErr(err);
    }
  };

  const handleToggleRevealPassword = (userId: string, label: string, username: string) => {
    if (revealedPasswords[userId]) {
      setRevealedPasswords((prev) => {
        const next = { ...prev };
        delete next[userId];
        return next;
      });
      return;
    }
    setRevealSecretInput('');
    setRevealError(null);
    setRevealPrompt({ userId, label, username });
  };

  const handleSubmitRevealPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revealPrompt) return;
    setRevealError(null);
    setRevealBusy(true);
    try {
      const res = await apiFetch<{ userId: string; password: string }>(
        '/api/admin/credentials/reveal',
        {
          method: 'POST',
          body: JSON.stringify({
            userId: revealPrompt.userId,
            revealPassword: revealSecretInput,
          }),
        }
      );
      setRevealedPasswords((prev) => ({ ...prev, [res.userId]: res.password }));
      setRevealPrompt(null);
      setRevealSecretInput('');
    } catch (err) {
      setRevealError(
        getSafeErrorMessage(err, lang, 'تعذر التحقق من كلمة السر', 'Vérification échouée')
      );
    } finally {
      setRevealBusy(false);
    }
  };

  const handleViewEmployeeActivity = async (empId: string) => {
    try {
      const res = await apiFetch<{
        employee: EmployeeRecord;
        assignedOrders: Array<{ id: string; serial_number: string; status: OrderStatus; company_name: string }>;
        logs: Array<{ id: string; serial_number: string; previous_status: OrderStatus | null; new_status: OrderStatus; changed_at_date: string; changed_at_time: string; is_undo: number }>;
      }>(`/api/admin/employees/${empId}/activity`);
      setEmpActivity(res);
    } catch (err) {
      notifyErr(err);
    }
  };

  const handleToggleCompany = async (comp: CompanyRecord) => {
    try {
      await apiFetch(`/api/admin/companies/${comp.id}/toggle-status`, { method: 'PATCH' });
      notifyOk(lang === 'ar' ? 'تم تحديث حالة حساب المؤسسة.' : 'Statut du compte mis à jour.');
      await loadAll();
    } catch (err) {
      notifyErr(err);
    }
  };

  const handleRegenerateCompanyCredentials = async (comp: CompanyRecord) => {
    try {
      const res = await apiFetch<{
        credentials?: { username?: string; password?: string };
        emailDelivery?: { deliveryMode?: string };
      }>(`/api/admin/companies/${comp.id}/regenerate-credentials`, { method: 'POST' });

      const username = res?.credentials?.username;
      const password = res?.credentials?.password;
      if (!username || !password) {
        await loadAll();
        throw createClientError(
          'INVALID_SERVER_RESPONSE',
          'تعذر استلام بيانات الدخول الجديدة من الخادم. يرجى المحاولة مجدداً.',
          'Impossible de récupérer les nouveaux identifiants depuis le serveur.'
        );
      }

      if (comp.user_id) {
        setRevealedPasswords((prev) => {
          const next = { ...prev };
          delete next[comp.user_id as string];
          return next;
        });
      }

      setCredentialReveal({
        title: lang === 'ar' ? `بيانات دخول جديدة: ${comp.name}` : `Nouveaux identifiants : ${comp.name}`,
        subtitle:
          res.emailDelivery?.deliveryMode === 'smtp'
            ? lang === 'ar'
              ? `تم إعادة الإرسال إلى ${comp.email}`
              : `Renvoyé à ${comp.email}`
            : lang === 'ar'
            ? `تم تسجيل الإرسال لـ ${comp.email}`
            : `Enregistré pour ${comp.email}`,
        username,
        password,
      });
      await loadAll();
    } catch (err) {
      notifyErr(err);
    }
  };

  const handleCreateCompanyDirect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (ncSubmittingRef.current) return;
    setNcError(null);
    if (!ncType) {
      setNcError(
        lang === 'ar'
          ? 'يرجى اختيار نوع المؤسسة (خاصة أو عامة).'
          : 'Veuillez sélectionner le type d’établissement (public ou privé).'
      );
      return;
    }
    if (!isValidBusinessPhone(ncPhone)) {
      setNcPhoneTouched(true);
      setNcError(t.phoneFormatError);
      return;
    }
    ncSubmittingRef.current = true;
    setNcSubmitting(true);
    try {
      const res = await apiFetch<{
        credentials: { username: string; password: string };
      }>('/api/admin/companies', {
        method: 'POST',
        body: JSON.stringify({
          companyType: ncType,
          name: ncName,
          nisNumber: ncNis,
          managerName: ncManager,
          phone: normalizeAlgerianPhone(ncPhone),
          email: ncEmail,
          wilayaCode: ncWilaya,
          address: ncAddress,
        }),
      });

      const username = res?.credentials?.username;
      const password = res?.credentials?.password;
      setShowAddCompany(false);
      setNcType('');
      setNcName('');
      setNcNis('');
      setNcManager('');
      setNcPhone('');
      setNcPhoneTouched(false);
      setNcError(null);
      setNcEmail('');
      setNcAddress('');
      if (!username || !password) {
        await loadAll();
        throw createClientError(
          'INVALID_SERVER_RESPONSE',
          'تعذر استلام بيانات الدخول الجديدة من الخادم. يرجى تحديث القائمة والتحقق من المؤسسة المضافة.',
          'Impossible de récupérer les identifiants depuis le serveur. Veuillez actualiser la liste.'
        );
      }
      setCredentialReveal({
        title: lang === 'ar' ? 'تم إنشاء حساب المؤسسة' : 'Compte entreprise créé',
        subtitle: lang === 'ar' ? 'بيانات الدخول الجاهزة للمؤسسة:' : 'Identifiants générés :',
        username,
        password,
      });
      await loadAll();
    } catch (err) {
      setNcError(
        getSafeErrorMessage(err, lang, 'تعذر إنشاء حساب المؤسسة', 'Erreur lors de la création')
      );
      notifyErr(err);
    } finally {
      ncSubmittingRef.current = false;
      setNcSubmitting(false);
    }
  };

  const openEditCompanyModal = (company: CompanyRecord) => {
    setEditingCompany(company);
    setEcType(company.company_type);
    setEcName(company.name);
    setEcNis(company.nis_number || '');
    setEcManager(company.manager_name);
    setEcPhone(sanitizeDigitsOnly(company.phone, 10));
    setEcPhoneTouched(false);
    setEcEmail(company.email);
    setEcWilaya(company.wilaya_code || '25');
    setEcAddress(company.address);
    setEcError(null);
    setEcBusy(false);
  };

  const handleUpdateCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCompany) return;
    setEcError(null);
    if (!isValidBusinessPhone(ecPhone)) {
      setEcPhoneTouched(true);
      setEcError(t.phoneFormatError);
      return;
    }
    setEcBusy(true);
    try {
      await apiFetch(`/api/admin/companies/${editingCompany.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          companyType: ecType,
          name: ecName,
          nisNumber: ecNis,
          managerName: ecManager,
          phone: normalizeAlgerianPhone(ecPhone),
          email: ecEmail,
          wilayaCode: ecWilaya,
          address: ecAddress,
        }),
      });
      setEditingCompany(null);
      notifyOk(
        lang === 'ar'
          ? 'تم تحديث بيانات المؤسسة بنجاح.'
          : 'Informations de l’entreprise mises à jour.'
      );
      await loadAll();
    } catch (err) {
      setEcError(
        getSafeErrorMessage(err, lang, 'تعذر تحديث بيانات المؤسسة', 'Erreur lors de la mise à jour')
      );
      notifyErr(err);
    } finally {
      setEcBusy(false);
    }
  };

  const openInternalNotesModal = (company: {
    id: string;
    name: string;
    admin_internal_notes?: string | null;
    admin_internal_notes_updated_at?: string | null;
  }) => {
    setNoteModalCompany(company);
    setNoteDraft(company.admin_internal_notes || '');
    setNoteError(null);
    setNoteBusy(false);
  };

  const handleSaveInternalNotes = async (clearOnly = false) => {
    if (!noteModalCompany) return;
    setNoteError(null);
    const trimmed = clearOnly ? '' : noteDraft.trim();
    if (trimmed.length > 2000) {
      setNoteError(
        lang === 'ar'
          ? 'الحد الأقصى للملاحظة هو 2000 حرف.'
          : 'La note ne doit pas dépasser 2000 caractères.'
      );
      return;
    }

    setNoteBusy(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        companyId: string;
        adminInternalNotes: string | null;
        adminInternalNotesUpdatedAt: string | null;
      }>(`/api/admin/companies/${noteModalCompany.id}/internal-notes`, {
        method: 'PATCH',
        body: JSON.stringify({ notes: trimmed.length > 0 ? trimmed : null }),
      });

      setCompanies((prev) =>
        prev.map((c) =>
          c.id === res.companyId
            ? {
                ...c,
                admin_internal_notes: res.adminInternalNotes,
                admin_internal_notes_updated_at: res.adminInternalNotesUpdatedAt,
              }
            : c
        )
      );
      setRequests((prev) =>
        prev.map((r) =>
          r.id === res.companyId
            ? {
                ...r,
                admin_internal_notes: res.adminInternalNotes,
                admin_internal_notes_updated_at: res.adminInternalNotesUpdatedAt,
              }
            : r
        )
      );
      setOrders((prev) =>
        prev.map((o) =>
          o.company_id === res.companyId
            ? { ...o, company_admin_notes: res.adminInternalNotes }
            : o
        )
      );

      setNoteModalCompany(null);
      notifyOk(
        res.adminInternalNotes
          ? lang === 'ar'
            ? 'تم حفظ الملاحظة الداخلية السرّية بنجاح.'
            : 'Note interne confidentielle enregistrée.'
          : lang === 'ar'
          ? 'تم مسح الملاحظة الداخلية.'
          : 'Note interne effacée.'
      );
      await loadAll();
    } catch (err) {
      setNoteError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر حفظ الملاحظة الداخلية',
          'Impossible d’enregistrer la note interne'
        )
      );
      notifyErr(err);
    } finally {
      setNoteBusy(false);
    }
  };

  const applyCompanyMaintenanceDefaults = (companyId: string) => {
    const matched = companyOptions.find((c) => c.id === companyId);
    setCoApprox(
      matched && matched.last_actual_count && matched.last_actual_count > 0
        ? String(matched.last_actual_count)
        : ''
    );
    setCoExpiry(matched?.last_expiry_date ? String(matched.last_expiry_date).slice(0, 10) : '');
  };

  const openDirectCreateOrderModal = () => {
    setCoError(null);
    setCoPeriodicNotifId(null);
    setCoPeriodicCompanyName('');
    setCoCompanyId('');
    setCoApprox('');
    setCoExpiry('');
    setCoEmpId('');
    setShowCreateOrder(true);
  };

  const openPeriodicOrderModal = (
    notif: NotificationRecord,
    meta: {
      companyName?: string;
      actualCount?: number;
      nearestExpiryDate?: string;
      periodicDueDate?: string;
    } | null
  ) => {
    const compId = notif.company_id || '';
    const matchedOpt = companyOptions.find((c) => c.id === compId);
    const defaultCount =
      notif.source_actual_count ?? meta?.actualCount ?? matchedOpt?.last_actual_count ?? null;
    const defaultExpiry =
      notif.source_expiry_date ||
      meta?.periodicDueDate ||
      matchedOpt?.last_expiry_date ||
      meta?.nearestExpiryDate ||
      '';

    setCoError(null);
    setCoPeriodicNotifId(notif.id);
    setCoPeriodicCompanyName(meta?.companyName || matchedOpt?.name || '');
    setCoCompanyId(compId);
    setCoApprox(defaultCount && defaultCount > 0 ? String(defaultCount) : '');
    setCoExpiry(defaultExpiry ? String(defaultExpiry).slice(0, 10) : '');
    setCoEmpId('');
    setShowNotifDrawer(false);
    setShowCreateOrder(true);
  };

  const handleCreateOrderDirect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (coSubmitBusy) return;
    setCoError(null);
    if (!coPeriodicNotifId && !coCompanyId) {
      setCoError(lang === 'ar' ? 'يرجى اختيار المؤسسة أولاً.' : 'Veuillez choisir une entreprise.');
      return;
    }
    const approxNum = Number(coApprox);
    if (!Number.isInteger(approxNum) || approxNum < 1) {
      setCoError(
        lang === 'ar'
          ? 'يرجى إدخال العدد التقريبي للقارورات بشكل صحيح.'
          : 'Veuillez saisir un nombre estimé valide.'
      );
      return;
    }
    if (!coExpiryValidation.isEmpty && !coExpiryValidation.isValid) {
      setCoError(
        coExpiryValidation.errorMessage ||
          (lang === 'ar'
            ? 'يرجى إكمال يوم انتهاء الصلاحية بشكل صحيح (يوم / شهر / سنة).'
            : 'Veuillez corriger la date d’expiration (Jour / Mois / Année).')
      );
      return;
    }
    setCoSubmitBusy(true);
    try {
      if (coPeriodicNotifId) {
        const res = await apiFetch<{ serialNumber: string }>(
          `/api/admin/notifications/${coPeriodicNotifId}/create-periodic-order`,
          {
            method: 'POST',
            body: JSON.stringify({
              approximateCount: Number(coApprox),
              nearestExpiryDate: coExpiry || null,
              assignedEmployeeId: coEmpId || null,
            }),
          }
        );
        setShowCreateOrder(false);
        setCoPeriodicNotifId(null);
        setCoPeriodicCompanyName('');
        setCoCompanyId('');
        setCoApprox('');
        setCoExpiry('');
        setCoEmpId('');
        notifyOk(
          lang === 'ar'
            ? `تم فتح طلب الصيانة الدورية (${res.serialNumber}) وإضافته إلى الطلبات الحالية وحساب المؤسسة.`
            : `Commande périodique (${res.serialNumber}) ouverte avec succès.`
        );
        await loadAll();
        return;
      }

      const res = await apiFetch<{ serialNumber: string; publicUnpaidWarning: boolean }>(
        '/api/admin/orders',
        {
          method: 'POST',
          body: JSON.stringify({
            companyId: coCompanyId,
            approximateCount: Number(coApprox),
            nearestExpiryDate: coExpiry || undefined,
            assignedEmployeeId: coEmpId || null,
          }),
        }
      );
      setShowCreateOrder(false);
      setCoCompanyId('');
      setCoApprox('');
      setCoExpiry('');
      setCoEmpId('');
      notifyOk(
        `${lang === 'ar' ? 'تم إنشاء الطلب' : 'Commande créée'}: ${res.serialNumber}${
          res.publicUnpaidWarning
            ? lang === 'ar'
              ? ' (تنبيه: هذه المؤسسة العمومية لديها طلب سابق غير مدفوع!)'
              : ' (Alerte : facture précédente impayée)'
            : ''
        }`
      );
      await loadAll();
    } catch (err) {
      setCoError(
        getSafeErrorMessage(err, lang, 'تعذر إنشاء طلب الصيانة.', 'Impossible de créer la commande.')
      );
    } finally {
      setCoSubmitBusy(false);
    }
  };

  const handleAssignOrder = async (
    orderId: string,
    patch: { assignedEmployeeId?: string | null; truckNumber?: string | null }
  ) => {
    try {
      await apiFetch(`/api/admin/orders/${orderId}/assign`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await loadAll();
    } catch (err) {
      notifyErr(err);
    }
  };

  const handleOrderStatusChange = async (
    order: AdminOrderRecord,
    newStatus: OrderStatus,
    options?: { actualCount?: number; isUndo?: boolean }
  ) => {
    if (newStatus === 'collected' && !options?.actualCount && !order.actual_count) {
      setCollectActualInput(String(order.approximate_count));
      setCollectPromptOrder(order);
      return;
    }

    try {
      await apiFetch(`/api/admin/orders/${order.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          newStatus,
          actualCount: options?.actualCount,
          isUndo: options?.isUndo,
        }),
      });
      notifyOk(`${order.serial_number} → ${STATUS_LABELS[newStatus][lang]}`, {
        autoScroll: newStatus === 'delivered' && !options?.isUndo,
      });
      await loadAll();
    } catch (err) {
      notifyErr(err);
    }
  };

  const openEditActualCount = (order: AdminOrderRecord) => {
    if (order.actual_count === null || order.payment_status === 'paid') return;
    setEditActualOrder(order);
    setEditActualInput(String(order.actual_count));
    setEditActualError(null);
  };

  const handleUpdateActualCount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editActualOrder || editActualBusy) return;
    const trimmed = editActualInput.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isInteger(parsed) || parsed < 1) {
      setEditActualError(
        lang === 'ar'
          ? 'يرجى إدخال عدد حقيقي صحيح أكبر من الصفر.'
          : 'Veuillez saisir une quantité réelle entière supérieure à zéro.'
      );
      return;
    }

    setEditActualBusy(true);
    setEditActualError(null);
    try {
      await apiFetch(`/api/admin/orders/${editActualOrder.id}/actual-count`, {
        method: 'PATCH',
        body: JSON.stringify({ actualCount: parsed }),
      });
      const serial = editActualOrder.serial_number;
      setEditActualOrder(null);
      notifyOk(
        lang === 'ar'
          ? `تم تعديل العدد الحقيقي للطلب ${serial} إلى ${parsed} قارورة.`
          : `Quantité réelle mise à jour pour ${serial} : ${parsed}.`
      );
      await loadAll();
    } catch (err) {
      setEditActualError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر تعديل العدد الحقيقي.',
          'Impossible de modifier la quantité réelle.'
        )
      );
    } finally {
      setEditActualBusy(false);
    }
  };

  useEffect(() => {
    return () => {
      collectedAnimCleanupRef.current?.();
    };
  }, []);

  const triggerCollectedFundsAnimation = useCallback(
    (collectedAmountDzd: number, opts?: { previousTotal?: number }) => {
      collectedAnimCleanupRef.current?.();

      const baseTotal = opts?.previousTotal ?? overview?.total_collected_dzd ?? 0;
      const targetTotal = Math.round((baseTotal + collectedAmountDzd) * 100) / 100;

      // Close open order/utility overlays and switch directly to Main Overview
      setSelectedOrder(null);
      setConfirmCollectOrder(null);
      setShowNavDrawer(false);
      setTab('overview');
      void loadShared();

      let cancelled = false;
      let rafId = 0;
      let scrollTimer = 0;
      let tickerTimer = 0;
      let finishTimer = 0;

      scrollTimer = window.setTimeout(() => {
        if (cancelled) return;
        collectedFundsCardRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
      }, 90);

      tickerTimer = window.setTimeout(() => {
        if (cancelled) return;
        setCollectedTicker({ id: Date.now(), amount: collectedAmountDzd });
        setAnimatedCollectedDzd(baseTotal);

        const durationMs = 1150;
        const startAt = performance.now();
        const stepCountUp = (now: number) => {
          if (cancelled) return;
          const progress = Math.min(1, (now - startAt) / durationMs);
          const eased = 1 - Math.pow(1 - progress, 3);
          const current = baseTotal + (targetTotal - baseTotal) * eased;
          setAnimatedCollectedDzd(Math.round(current * 100) / 100);
          if (progress < 1) {
            rafId = window.requestAnimationFrame(stepCountUp);
          } else {
            setAnimatedCollectedDzd(null);
          }
        };
        rafId = window.requestAnimationFrame(stepCountUp);
      }, 220);

      finishTimer = window.setTimeout(() => {
        if (cancelled) return;
        setCollectedTicker(null);
        setAnimatedCollectedDzd(null);
      }, 2650);

      collectedAnimCleanupRef.current = () => {
        cancelled = true;
        window.clearTimeout(scrollTimer);
        window.clearTimeout(tickerTimer);
        window.clearTimeout(finishTimer);
        if (rafId) window.cancelAnimationFrame(rafId);
      };
    },
    [overview?.total_collected_dzd, loadShared]
  );

  const handleConfirmAndCollect = async () => {
    if (!confirmCollectOrder || confirmCollectBusy) return;
    setConfirmCollectError(null);
    if (confirmCollectOrder.invoice?.status !== 'sent') {
      setConfirmCollectError(
        lang === 'ar'
          ? 'لا يمكن تأكيد الدفع قبل إنشاء الفاتورة الرسمية وإرسالها للمؤسسة.'
          : 'Impossible de confirmer le paiement avant l’envoi de la facture officielle.'
      );
      return;
    }

    const prevCollectedTotal = overview?.total_collected_dzd ?? 0;
    const targetOrder = confirmCollectOrder;
    setConfirmCollectBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; amountDzd?: number }>(
        `/api/admin/orders/${targetOrder.id}/payment`,
        {
          method: 'PATCH',
          body: JSON.stringify({ confirmPaid: true }),
        }
      );
      const collectedAmount =
        typeof res.amountDzd === 'number' && Number.isFinite(res.amountDzd)
          ? res.amountDzd
          : Math.round(Number(targetOrder.invoice?.total_ttc_centimes || 0)) / 100;

      setConfirmCollectError(null);
      setConfirmCollectOrder(null);
      setSelectedOrder(null);
      setRevertPaymentModalOrder(null);
      setRevertPaymentReason('');
      setRevertPaymentError(null);
      notifyOk(
        lang === 'ar'
          ? `تم تأكيد الدفع وتحصيل ${formatCentimesFr(Math.round(collectedAmount * 100))} DZD للطلب (${targetOrder.serial_number}).`
          : `Paiement confirmé et encaissé : ${formatCentimesFr(Math.round(collectedAmount * 100))} DZD (${targetOrder.serial_number}).`
      );
      await loadAll();
      triggerCollectedFundsAnimation(collectedAmount, { previousTotal: prevCollectedTotal });
    } catch (err) {
      setConfirmCollectError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر تأكيد الدفع والتحصيل.',
          'Impossible de confirmer le paiement.'
        )
      );
    } finally {
      setConfirmCollectBusy(false);
    }
  };

  const handleRevertPayment = async (orderId: string) => {
    setRevertPaymentError(null);
    const trimmedReason = revertPaymentReason.trim();
    if (trimmedReason.length < 3) {
      setRevertPaymentError(
        lang === 'ar'
          ? 'يرجى كتابة سبب واضح (3 أحرف على الأقل) لإلغاء تأكيد الدفع.'
          : 'Veuillez indiquer un motif clair (min. 3 caractères) pour annuler le paiement.'
      );
      return;
    }
    if (paymentBusy) return;
    setPaymentBusy(true);
    try {
      await apiFetch(`/api/admin/orders/${orderId}/payment`, {
        method: 'PATCH',
        body: JSON.stringify({
          revertPaid: true,
          reason: trimmedReason,
        }),
      });
      setRevertPaymentModalOrder(null);
      setRevertPaymentReason('');
      setRevertPaymentError(null);
      setSelectedOrder(null);
      notifyOk(
        lang === 'ar'
          ? 'تم إلغاء تأكيد الدفع وإرجاع الطلب إلى حالة غير مدفوع مع توثيق السبب في السجل.'
          : 'Confirmation de paiement annulée et motif enregistré dans le journal.'
      );
      await loadAll();
    } catch (err) {
      setRevertPaymentError(
        getSafeErrorMessage(
          err,
          lang,
          'تعذر إلغاء تأكيد الدفع.',
          'Impossible d’annuler le paiement.'
        )
      );
    } finally {
      setPaymentBusy(false);
    }
  };

  // (Periodic notification order opening now goes through openPeriodicOrderModal -> handleCreateOrderDirect)

  const handleTriggerBackup = async () => {
    try {
      const res = await apiFetch<{
        backup?: { filename?: string };
        backups?: Array<{ filename: string; sizeBytes: number; createdAt: string }>;
      }>('/api/admin/backups', { method: 'POST' });
      if (Array.isArray(res?.backups)) {
        setBackups(res.backups);
      }
      const backupName = res?.backup?.filename || '';
      notifyOk(
        lang === 'ar'
          ? backupName
            ? `تم إنشاء نسخة احتياطية: ${backupName}`
            : 'تم إنشاء النسخة الاحتياطية بنجاح.'
          : backupName
          ? `Sauvegarde créée : ${backupName}`
          : 'Sauvegarde créée avec succès.'
      );
    } catch (err) {
      notifyErr(err);
    }
  };

  const openDeletePrompt = (
    entityType: 'company' | 'order' | 'employee',
    entityId: string,
    label: string
  ) => {
    setDeletePrompt({ entityType, entityId, label });
    setDeleteCodeInput('');
    setDeleteError(null);
    setDeleteBusy(false);
  };

  const handleConfirmSoftDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deletePrompt) return;
    setDeleteError(null);
    setDeleteBusy(true);
    try {
      await apiFetch('/api/admin/trash/delete', {
        method: 'POST',
        body: JSON.stringify({
          entityType: deletePrompt.entityType,
          entityId: deletePrompt.entityId,
          confirmCode: deleteCodeInput.trim(),
        }),
      });
      const deletedLabel = deletePrompt.label;
      setDeletePrompt(null);
      setDeleteCodeInput('');
      notifyOk(
        lang === 'ar'
          ? `تم نقل «${deletedLabel}» إلى تبويب البيانات المحذوفة.`
          : `« ${deletedLabel} » a été déplacé vers la corbeille.`
      );
      await loadAll();
    } catch (err) {
      setDeleteError(
        getSafeErrorMessage(err, lang, 'كود تأكيد الحذف غير صحيح.', 'Code de confirmation incorrect.')
      );
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleRestoreTrashItem = async (item: TrashItemRecord) => {
    const key = `${item.entityType}:${item.entityId}`;
    setRestoringKey(key);
    try {
      await apiFetch('/api/admin/trash/restore', {
        method: 'POST',
        body: JSON.stringify({
          entityType: item.entityType,
          entityId: item.entityId,
        }),
      });
      notifyOk(
        lang === 'ar'
          ? `تم إلغاء حذف «${item.title}» واسترجاعه بحالة معطّل.`
          : `« ${item.title} » a été restauré à l’état désactivé.`
      );
      await loadAll();
    } catch (err) {
      notifyErr(err);
    } finally {
      setRestoringKey(null);
    }
  };

  const handleToggleOrderDisabled = async (order: AdminOrderRecord) => {
    try {
      const res = await apiFetch<{ ok: boolean; isDisabled: boolean }>(
        `/api/admin/orders/${order.id}/toggle-disabled`,
        { method: 'PATCH' }
      );
      notifyOk(
        res.isDisabled
          ? lang === 'ar'
            ? `تم تعطيل الطلب (${order.serial_number}).`
            : `Commande (${order.serial_number}) désactivée.`
          : lang === 'ar'
          ? `تم تفعيل الطلب (${order.serial_number}) بنجاح.`
          : `Commande (${order.serial_number}) activée.`
      );
      await loadAll();
    } catch (err) {
      notifyErr(err);
    }
  };

  const selectedCreateCompany = companyOptions.find((c) => c.id === coCompanyId);

  const navGroups: Array<{
    id: string;
    titleAr: string;
    titleFr: string;
    items: Array<{
      id: AdminTab;
      labelAr: string;
      shortAr: string;
      labelFr: string;
      shortFr: string;
      icon: React.ReactNode;
    }>;
  }> = [
    {
      id: 'leadership',
      titleAr: 'القيادة والمالية',
      titleFr: 'Pilotage & Finances',
      items: [
        {
          id: 'overview',
          labelAr: 'الرئيسية والمالية',
          shortAr: 'الرئيسية',
          labelFr: 'Vue & Finances',
          shortFr: 'Accueil',
          icon: <LayoutDashboard className="h-4 w-4 shrink-0" />,
        },
      ],
    },
    {
      id: 'operations',
      titleAr: 'العمليات والمبيعات',
      titleFr: 'Opérations & Ventes',
      items: [
        {
          id: 'orders',
          labelAr: 'الصيانات',
          shortAr: 'الصيانات',
          labelFr: 'Maintenances',
          shortFr: 'Maintenances',
          icon: <ClipboardList className="h-4 w-4 shrink-0" />,
        },
        {
          id: 'cylinder_sales',
          labelAr: 'طلبيات القارورات الجديدة',
          shortAr: 'قارورات جديدة',
          labelFr: 'Extincteurs neufs',
          shortFr: 'Extincteurs',
          icon: <PackagePlus className="h-4 w-4 shrink-0" />,
        },
      ],
    },
    {
      id: 'partners',
      titleAr: 'الشركاء والموارد',
      titleFr: 'Partenaires & Ressources',
      items: [
        {
          id: 'requests',
          labelAr: 'طلبات الحسابات',
          shortAr: 'الحسابات',
          labelFr: 'Demandes',
          shortFr: 'Demandes',
          icon: <UserCheck className="h-4 w-4 shrink-0" />,
        },
        {
          id: 'companies',
          labelAr: 'المؤسسات',
          shortAr: 'المؤسسات',
          labelFr: 'Entreprises',
          shortFr: 'Entreprises',
          icon: <Building2 className="h-4 w-4 shrink-0" />,
        },
        {
          id: 'employees',
          labelAr: 'إدارة العمال',
          shortAr: 'العمال',
          labelFr: 'Employés',
          shortFr: 'Employés',
          icon: <HardHat className="h-4 w-4 shrink-0" />,
        },
        {
          id: 'trucks',
          labelAr: 'الشاحنات',
          shortAr: 'الشاحنات',
          labelFr: 'Camions',
          shortFr: 'Camions',
          icon: <Truck className="h-4 w-4 shrink-0" />,
        },
        {
          id: 'invoices',
          labelAr: 'الفواتير',
          shortAr: 'الفواتير',
          labelFr: 'Factures',
          shortFr: 'Factures',
          icon: <Receipt className="h-4 w-4 shrink-0" />,
        },
        {
          id: 'financial_papers',
          labelAr: 'الأوراق المالية',
          shortAr: 'الأوراق المالية',
          labelFr: 'Papiers financiers',
          shortFr: 'Financiers',
          icon: <Files className="h-4 w-4 shrink-0" />,
        },
        {
          id: 'debts_receivables',
          labelAr: 'الديون و المستحقات',
          shortAr: 'الديون والمستحقات',
          labelFr: 'Dettes & Créances',
          shortFr: 'Dettes',
          icon: <Scale className="h-4 w-4 shrink-0" />,
        },
      ],
    },
    {
      id: 'system',
      titleAr: 'الحماية والنظام',
      titleFr: 'Sécurité & Système',
      items: [
        {
          id: 'trash',
          labelAr: 'البيانات المحذوفة',
          shortAr: 'المحذوفات',
          labelFr: 'Corbeille',
          shortFr: 'Corbeille',
          icon: <Trash2 className="h-4 w-4 shrink-0" />,
        },
        {
          id: 'complaints',
          labelAr: 'الشكاوى والملاحظات',
          shortAr: 'الشكاوى',
          labelFr: 'Réclamations',
          shortFr: 'Plaintes',
          icon: <MessageSquareWarning className="h-4 w-4 shrink-0" />,
        },
        {
          id: 'maintenance_reports',
          labelAr: 'تقارير الصيانة',
          shortAr: 'التقارير',
          labelFr: 'Rapports de maintenance',
          shortFr: 'Rapports',
          icon: <FileText className="h-4 w-4 shrink-0" />,
        },
        {
          id: 'system',
          labelAr: 'السجلات والنسخ',
          shortAr: 'النسخ',
          labelFr: 'Système',
          shortFr: 'Système',
          icon: <Database className="h-4 w-4 shrink-0" />,
        },
      ],
    },
  ];

  const navItems = navGroups.flatMap((group) => group.items);

  const totalDeletedCount = overview?.deleted_items_count ?? 0;
  const unseenTrashCount = tab === 'trash' ? 0 : Math.max(0, totalDeletedCount - seenTrashCount);
  const totalNavBadgeCount =
    (overview?.pending_requests_count ?? 0) +
    (overview?.unread_orders_count ?? 0) +
    (overview?.pending_cylinder_orders_count ?? 0) +
    (overview?.open_complaints_count ?? 0) +
    (overview?.sent_maintenance_reports_count ?? 0) +
    (overview?.unseen_invoices_count ?? 0) +
    unseenTrashCount;
  const activeNavItem = navItems.find((n) => n.id === tab) ?? navItems[0];

  // Mount/unmount nav drawer cleanly so no fixed/blur/overflow layer sits over <main> when closed
  useEffect(() => {
    if (showNavDrawer) {
      setNavDrawerMounted(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setNavDrawerOpen(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }
    setNavDrawerOpen(false);
    const timer = window.setTimeout(() => {
      setNavDrawerMounted(false);
    }, 310);
    return () => window.clearTimeout(timer);
  }, [showNavDrawer]);

  // Escape key dismissal while either drawer is open (page scroll/touch lock is handled globally)
  useEffect(() => {
    const anyDrawerOpen = showNavDrawer || showNotifDrawer;
    if (!anyDrawerOpen) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowNavDrawer(false);
        setShowNotifDrawer(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showNavDrawer, showNotifDrawer]);

  // Isolate vertical touch scrolling strictly inside the nav list and allow smooth horizontal swipe-to-close
  useEffect(() => {
    if (!navDrawerMounted || !showNavDrawer) return;
    const rootEl = navDrawerRef.current;
    if (!rootEl) return;

    let startX = 0;
    let startY = 0;
    let lastY = 0;
    let swipeClosed = false;
    let startedOnBackdrop = false;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      lastY = startY;
      swipeClosed = false;
      startedOnBackdrop = e.target === navBackdropRef.current;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      const totalDx = touch.clientX - startX;
      const totalDy = touch.clientY - startY;
      const stepDy = touch.clientY - lastY;
      lastY = touch.clientY;

      // Horizontal swipe toward the drawer edge closes it cleanly
      const swipedToClose = lang === 'ar' ? totalDx > 52 : totalDx < -52;
      if (!swipeClosed && swipedToClose && Math.abs(totalDx) > Math.abs(totalDy) * 1.45) {
        swipeClosed = true;
        if (e.cancelable) e.preventDefault();
        setShowNavDrawer(false);
        return;
      }

      const scrollEl = navScrollRef.current;
      const target = e.target as Node | null;
      const insideScrollList = Boolean(scrollEl && target && scrollEl.contains(target));

      // Block background view scrolling whenever touching backdrop, logo header, or footer
      if (!insideScrollList || !scrollEl) {
        if (e.cancelable) e.preventDefault();
        return;
      }

      const maxScroll = scrollEl.scrollHeight - scrollEl.clientHeight;
      if (maxScroll <= 1) {
        if (e.cancelable) e.preventDefault();
        return;
      }

      const atTop = scrollEl.scrollTop <= 0;
      const atBottom = scrollEl.scrollTop >= maxScroll - 1;
      if ((atTop && stepDy > 0) || (atBottom && stepDy < 0)) {
        if (e.cancelable) e.preventDefault();
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!startedOnBackdrop || swipeClosed || e.changedTouches.length !== 1) return;
      const endTouch = e.changedTouches[0];
      const moved = Math.hypot(endTouch.clientX - startX, endTouch.clientY - startY);
      if (moved < 14) {
        if (e.cancelable) e.preventDefault();
        setShowNavDrawer(false);
      }
      startedOnBackdrop = false;
    };

    rootEl.addEventListener('touchstart', onTouchStart, { passive: true });
    rootEl.addEventListener('touchmove', onTouchMove, { passive: false });
    rootEl.addEventListener('touchend', onTouchEnd, { passive: false });
    return () => {
      rootEl.removeEventListener('touchstart', onTouchStart);
      rootEl.removeEventListener('touchmove', onTouchMove);
      rootEl.removeEventListener('touchend', onTouchEnd);
    };
  }, [navDrawerMounted, showNavDrawer, lang]);

  // Isolate vertical touch scrolling inside the notifications drawer too
  useEffect(() => {
    if (!showNotifDrawer) return;
    const rootEl = notifDrawerRef.current;
    if (!rootEl) return;

    let startX = 0;
    let startY = 0;
    let lastY = 0;
    let startedOnBackdrop = false;

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      lastY = startY;
      startedOnBackdrop = e.target === rootEl;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      const currentY = e.touches[0].clientY;
      const stepDy = currentY - lastY;
      lastY = currentY;

      const scrollEl = notifScrollRef.current;
      const target = e.target as Node | null;
      const insideScrollList = Boolean(scrollEl && target && scrollEl.contains(target));

      if (!insideScrollList || !scrollEl) {
        if (e.cancelable) e.preventDefault();
        return;
      }

      const maxScroll = scrollEl.scrollHeight - scrollEl.clientHeight;
      if (maxScroll <= 1) {
        if (e.cancelable) e.preventDefault();
        return;
      }

      const atTop = scrollEl.scrollTop <= 0;
      const atBottom = scrollEl.scrollTop >= maxScroll - 1;
      if ((atTop && stepDy > 0) || (atBottom && stepDy < 0)) {
        if (e.cancelable) e.preventDefault();
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!startedOnBackdrop || e.changedTouches.length !== 1) return;
      const endTouch = e.changedTouches[0];
      const moved = Math.hypot(endTouch.clientX - startX, endTouch.clientY - startY);
      if (moved < 14) {
        if (e.cancelable) e.preventDefault();
        setShowNotifDrawer(false);
      }
      startedOnBackdrop = false;
    };

    rootEl.addEventListener('touchstart', onTouchStart, { passive: true });
    rootEl.addEventListener('touchmove', onTouchMove, { passive: false });
    rootEl.addEventListener('touchend', onTouchEnd, { passive: false });
    return () => {
      rootEl.removeEventListener('touchstart', onTouchStart);
      rootEl.removeEventListener('touchmove', onTouchMove);
      rootEl.removeEventListener('touchend', onTouchEnd);
    };
  }, [showNotifDrawer]);

  useEffect(() => {
    if (!overview) return;
    const currentDeleted = overview.deleted_items_count ?? 0;
    if (tab === 'trash' && seenTrashCount !== currentDeleted) {
      setSeenTrashCount(currentDeleted);
      try {
        localStorage.setItem('see_trash_seen_count', String(currentDeleted));
      } catch {
        // Ignore storage error
      }
    } else if (currentDeleted < seenTrashCount) {
      setSeenTrashCount(currentDeleted);
      try {
        localStorage.setItem('see_trash_seen_count', String(currentDeleted));
      } catch {
        // Ignore storage error
      }
    }
  }, [tab, overview?.deleted_items_count, seenTrashCount]);

  const handleSelectTab = (nextTab: AdminTab) => {
    const isTabChanging = nextTab !== tab;
    setShowNavDrawer(false);
    setTab(nextTab);
    if (isTabChanging) {
      setFeedbackBanner(null);
      setReminderNotifFeedback({});
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: 0, behavior: 'auto' });
      });
    }
    if (nextTab === 'requests' || nextTab === 'orders' || nextTab === 'companies') {
      setShowSearchFilters(true);
    } else if (debouncedSearch) {
      setDebouncedSearch('');
    }
    if (nextTab === 'trash') {
      const currentDeleted = overview?.deleted_items_count ?? 0;
      setSeenTrashCount(currentDeleted);
      try {
        localStorage.setItem('see_trash_seen_count', String(currentDeleted));
      } catch {
        // Ignore storage error
      }
    }
    if (nextTab === 'orders' && (overview?.unread_orders_count ?? 0) > 0) {
      setOverview((prev) => (prev ? { ...prev, unread_orders_count: 0 } : prev));
      apiFetch('/api/admin/notifications/read-orders', { method: 'POST' })
        .then(() => loadShared())
        .catch(() => {
          // Ignore silent badge clear failure
        });
    }
    if (nextTab === 'invoices' && (overview?.unseen_invoices_count ?? 0) > 0) {
      setOverview((prev) => (prev ? { ...prev, unseen_invoices_count: 0 } : prev));
    }
  };

  return (
    <div className="min-h-screen bg-[#0A0A0C] text-zinc-100 flex flex-col">
      {/* Collapsible Vertical Navigation Drawer (Right in Arabic / Left in French, < 50% width) */}
      {navDrawerMounted && (
        <div
          ref={navDrawerRef}
          id="admin-nav-drawer"
          aria-hidden={!showNavDrawer}
          className={`fixed inset-0 z-50 h-[100dvh] overflow-hidden overscroll-none ${
            showNavDrawer ? 'pointer-events-auto' : 'pointer-events-none'
          }`}
        >
          {/* Opposite Empty Space Backdrop — Click to Close */}
          <div
            ref={navBackdropRef}
            role="presentation"
            onClick={() => setShowNavDrawer(false)}
            className={`absolute inset-0 bg-black/50 backdrop-blur-[2px] cursor-pointer touch-none overscroll-none select-none transition-opacity duration-300 ease-out motion-reduce:transition-none ${
              navDrawerOpen ? 'opacity-100' : 'opacity-0'
            }`}
          />

          {/* Smooth Sliding Vertical Panel (< 50% screen width on all viewports) */}
          <aside
            role="dialog"
            aria-modal={showNavDrawer}
            aria-label={lang === 'ar' ? 'القائمة الرئيسية للإدارة' : 'Menu principal d’administration'}
            className={`absolute top-0 bottom-0 h-full max-h-[100dvh] overflow-hidden overscroll-none flex flex-col w-[47vw] min-w-[172px] max-w-[256px] sm:w-[252px] bg-[#121216] border-zinc-800/90 shadow-2xl transform-gpu transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none ${
              lang === 'ar'
                ? `right-0 border-l rounded-l-2xl ${navDrawerOpen ? 'translate-x-0' : 'translate-x-full'}`
                : `left-0 border-r rounded-r-2xl ${navDrawerOpen ? 'translate-x-0' : '-translate-x-full'}`
            }`}
          >
            <div className="flex flex-col items-center justify-center gap-2 px-2 sm:px-4 pt-[calc(0.875rem+env(safe-area-inset-top,0px))] pb-3 border-b border-zinc-800/90 shrink-0 text-center touch-none select-none">
              <BrandWordmark size="compact" align="center" />
              <BrandLogoMark size="md" showLabel />
            </div>

            <nav
              ref={navScrollRef}
              className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain touch-pan-y nav-touch-scroll p-2 sm:p-3 space-y-3"
            >
              {navGroups.map((group, groupIdx) => (
                <div
                  key={group.id}
                  className={groupIdx > 0 ? 'pt-2.5 border-t border-zinc-800/70 space-y-1' : 'space-y-1'}
                >
                  <div className="px-2.5 pb-1 text-[10px] font-bold tracking-wide text-zinc-500 select-none">
                    {lang === 'ar' ? group.titleAr : group.titleFr}
                  </div>
                  {group.items.map((item) => {
                    const isActiveNav = tab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        tabIndex={showNavDrawer ? 0 : -1}
                        onClick={() => handleSelectTab(item.id)}
                        className={`flex w-full items-center justify-between gap-1.5 rounded-xl px-2.5 sm:px-3.5 py-2.5 text-[13px] sm:text-sm font-semibold transition-colors duration-150 min-h-[44px] select-none touch-pan-y ${
                          isActiveNav
                            ? 'bg-red-600 text-white shadow-sm'
                            : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                        }`}
                      >
                        <span className="flex items-center gap-2 sm:gap-2.5 min-w-0">
                          {item.icon}
                          <span className="whitespace-nowrap truncate sm:hidden">
                            {lang === 'ar' ? item.shortAr : item.shortFr}
                          </span>
                          <span className="hidden sm:inline whitespace-nowrap truncate">
                            {lang === 'ar' ? item.labelAr : item.labelFr}
                          </span>
                        </span>
                        {item.id === 'requests' && (overview?.pending_requests_count ?? 0) > 0 && (
                          <span
                            className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 font-mono-tabular text-[11px] font-bold shrink-0 ${
                              isActiveNav ? 'bg-white text-red-600' : 'bg-red-600 text-white'
                            }`}
                          >
                            {overview?.pending_requests_count}
                          </span>
                        )}
                        {item.id === 'orders' && (overview?.unread_orders_count ?? 0) > 0 && (
                          <span
                            className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 font-mono-tabular text-[11px] font-bold shrink-0 ${
                              isActiveNav ? 'bg-white text-red-600' : 'bg-red-600 text-white'
                            }`}
                          >
                            {overview?.unread_orders_count}
                          </span>
                        )}
                        {item.id === 'maintenance_reports' &&
                          (overview?.sent_maintenance_reports_count ?? 0) > 0 && (
                            <span
                              className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 font-mono-tabular text-[11px] font-bold shrink-0 ${
                                isActiveNav ? 'bg-white text-red-600' : 'bg-red-600 text-white'
                              }`}
                            >
                              {overview?.sent_maintenance_reports_count}
                            </span>
                          )}
                        {item.id === 'cylinder_sales' && (overview?.pending_cylinder_orders_count ?? 0) > 0 && (
                          <span
                            className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 font-mono-tabular text-[11px] font-bold shrink-0 ${
                              isActiveNav ? 'bg-white text-red-600' : 'bg-red-600 text-white'
                            }`}
                          >
                            {overview?.pending_cylinder_orders_count}
                          </span>
                        )}
                        {item.id === 'invoices' && (overview?.unseen_invoices_count ?? 0) > 0 && (
                          <span
                            className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 font-mono-tabular text-[11px] font-bold shrink-0 ${
                              isActiveNav ? 'bg-white text-red-600' : 'bg-red-600 text-white'
                            }`}
                          >
                            {overview?.unseen_invoices_count}
                          </span>
                        )}
                        {item.id === 'complaints' && (overview?.open_complaints_count ?? 0) > 0 && (
                          <span
                            className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 font-mono-tabular text-[11px] font-bold shrink-0 ${
                              isActiveNav ? 'bg-white text-red-600' : 'bg-red-600 text-white'
                            }`}
                          >
                            {overview?.open_complaints_count}
                          </span>
                        )}
                        {item.id === 'trash' && unseenTrashCount > 0 && (
                          <span
                            className={`inline-flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 font-mono-tabular text-[11px] font-bold shrink-0 ${
                              isActiveNav ? 'bg-white text-red-600' : 'bg-zinc-800 text-zinc-100'
                            }`}
                          >
                            {unseenTrashCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>

            {/* Mobile-only footer controls (desktop uses Top Bar — zero duplication) */}
            <div className="sm:hidden p-2.5 border-t border-zinc-800/90 space-y-2 pb-safe shrink-0 touch-none select-none">
              <div className="flex justify-center">
                <PWAInstallButton lang={lang} />
              </div>
              <button
                type="button"
                tabIndex={showNavDrawer ? 0 : -1}
                onClick={() => {
                  setShowNavDrawer(false);
                  onToggleLang();
                }}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 py-2 px-2 text-xs font-semibold text-zinc-200 hover:border-zinc-700 hover:text-white transition-colors min-h-[40px] whitespace-nowrap truncate"
              >
                {t.langSwitch}
              </button>
              <button
                type="button"
                tabIndex={showNavDrawer ? 0 : -1}
                onClick={() => {
                  setShowNavDrawer(false);
                  onLogout();
                }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950 py-2 px-2 text-xs font-semibold text-zinc-300 hover:border-red-600/50 hover:text-white transition-colors min-h-[40px] whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5 text-red-500 shrink-0" />
                <span className="truncate">{t.logout}</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 pb-8">
        {/* Top Bar (Fixed at top so mobile/iOS Safari never loses or hides top controls) */}
        <header className="fixed top-0 inset-x-0 z-40 border-b border-zinc-800 bg-[#0A0A0C] pt-[env(safe-area-inset-top,0px)]">
          <div
            className={
              tab === 'requests' || tab === 'orders' || tab === 'companies'
                ? 'flex items-center justify-between gap-2 sm:gap-4 px-3 sm:px-6 h-16'
                : 'grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 sm:gap-4 px-3 sm:px-6 h-16'
            }
          >
            <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
              {/* 3-Line Parallel Horizontal Menu Button (Right in Arabic / Left in French) */}
              <button
                type="button"
                onClick={() => setShowNavDrawer((prev) => !prev)}
                aria-expanded={showNavDrawer}
                aria-controls="admin-nav-drawer"
                aria-label={lang === 'ar' ? 'فتح قائمة الأقسام' : 'Ouvrir le menu des sections'}
                className={`relative inline-flex items-center justify-center rounded-xl border p-2.5 transition-colors duration-150 min-h-[40px] min-w-[40px] shrink-0 ${
                  showNavDrawer
                    ? 'border-red-600/70 bg-red-600/15 text-red-400'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-red-600/60 hover:text-white'
                }`}
              >
                <span className="flex flex-col justify-center gap-[4px] w-[18px]" aria-hidden="true">
                  <span className="block h-[2px] w-full rounded-full bg-current" />
                  <span className="block h-[2px] w-full rounded-full bg-current" />
                  <span className="block h-[2px] w-full rounded-full bg-current" />
                </span>
                {!showNavDrawer && totalNavBadgeCount > 0 && (
                  <span className="absolute -top-1 -end-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 font-mono-tabular text-[10px] font-bold text-white">
                    {totalNavBadgeCount}
                  </span>
                )}
              </button>

              {tab === 'requests' || tab === 'orders' || tab === 'companies' ? (
                <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
                  <AdminSearchInput
                    lang={lang}
                    ariaLabel={t.searchPlaceholder}
                    onDebouncedChange={handleDebouncedSearchChange}
                  />
                  <button
                    type="button"
                    onClick={() => setShowSearchFilters((prev) => !prev)}
                    aria-expanded={showSearchFilters}
                    aria-label={lang === 'ar' ? 'فلتر البحث' : 'Filtres de recherche'}
                    className={`relative inline-flex items-center justify-center gap-1.5 rounded-xl border px-2.5 sm:px-3.5 py-2 text-xs font-semibold transition-colors min-h-[40px] shrink-0 ${
                      showSearchFilters || wilayaFilter !== 'all' || companyTypeFilter !== 'all'
                        ? 'border-red-600/70 bg-red-600/15 text-red-400'
                        : 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-zinc-700 hover:text-white'
                    }`}
                  >
                    <SlidersHorizontal className="h-4 w-4 shrink-0" />
                    <span className="hidden sm:inline">{lang === 'ar' ? 'فلتر' : 'Filtre'}</span>
                    {(wilayaFilter !== 'all' || companyTypeFilter !== 'all') && (
                      <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 font-mono-tabular text-[10px] font-bold text-white">
                        {(wilayaFilter !== 'all' ? 1 : 0) + (companyTypeFilter !== 'all' ? 1 : 0)}
                      </span>
                    )}
                  </button>
                </div>
              ) : (
                <span className="hidden lg:inline text-xs sm:text-sm font-medium text-zinc-400 truncate">
                  {lang === 'ar' ? activeNavItem.labelAr : activeNavItem.labelFr}
                </span>
              )}
            </div>

            {!(tab === 'requests' || tab === 'orders' || tab === 'companies') && (
              <div className="justify-self-center flex items-center justify-center min-w-0">
                <BrandWordmark size="header" align="center" />
              </div>
            )}

            <div className="flex items-center justify-end gap-1.5 sm:gap-2.5 shrink-0">
              <div className="hidden sm:block">
                <PWAInstallButton lang={lang} />
              </div>

              {/* Bell Icon with Colored Notification Dot (Section 20.6) */}
              <button
                type="button"
                onClick={() => {
                  setShowNavDrawer(false);
                  setShowNotifDrawer(true);
                }}
                className="relative inline-flex items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 p-2.5 text-zinc-200 hover:border-red-600/60 min-h-[40px] min-w-[40px]"
                aria-label="Notifications"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -end-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-red-600 px-1 font-mono-tabular text-[10px] font-bold text-white">
                    {unreadCount}
                  </span>
                )}
              </button>

              <ThemeToggle theme={theme} onToggle={onToggleTheme} lang={lang} />

              <button
                type="button"
                onClick={onToggleLang}
                className="hidden sm:inline-flex items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 hover:border-zinc-700 hover:text-white transition-colors min-h-[40px]"
              >
                {lang === 'ar' ? 'FR' : 'AR'}
              </button>

              <button
                type="button"
                onClick={onLogout}
                className="hidden sm:inline-flex items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 p-2 text-zinc-300 hover:border-red-600/50 hover:text-white transition-colors min-h-[40px] min-w-[40px]"
                aria-label={t.logout}
                title={t.logout}
              >
                <LogOut className="h-4 w-4 text-red-500" />
              </button>
            </div>
          </div>
        </header>

        {/* Spacer matching fixed header height + iOS safe-area-inset-top */}
        <div
          aria-hidden="true"
          className="shrink-0 h-[calc(4rem+env(safe-area-inset-top,0px))]"
        />

        {(tab === 'requests' || tab === 'orders' || tab === 'companies') && showSearchFilters && (
          <div className="border-b border-zinc-800/80 bg-[#0D0D10] px-3 sm:px-6 py-3">
              <div className="mx-auto flex max-w-7xl flex-col sm:flex-row sm:items-center gap-3">
                {/* Indicator 1: Wilaya */}
                <div className="flex items-center gap-2 min-w-0">
                  <label
                    htmlFor="admin-filter-wilaya"
                    className="text-xs font-semibold text-zinc-400 whitespace-nowrap shrink-0"
                  >
                    {lang === 'ar' ? 'الولاية:' : 'Wilaya :'}
                  </label>
                  <select
                    id="admin-filter-wilaya"
                    value={wilayaFilter}
                    onChange={(e) => {
                      setWilayaFilter(e.target.value);
                      setReqPage(1);
                      setOrdPage(1);
                      setCompPage(1);
                    }}
                    className="w-full sm:w-52 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs sm:text-sm text-white focus:border-red-600 focus:outline-none min-h-[40px]"
                  >
                    <option value="all">
                      {lang === 'ar' ? 'جميع الولايات' : 'Toutes les wilayas'}
                    </option>
                    {wilayas.map((w) => (
                      <option key={w.code} value={w.code}>
                        {lang === 'ar' ? w.nameAr : w.nameFr}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Indicator 2: Company Type (Public / Private) */}
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-semibold text-zinc-400 whitespace-nowrap shrink-0">
                    {lang === 'ar' ? 'نوع المؤسسة:' : 'Type :'}
                  </span>
                  <div className="inline-flex rounded-xl border border-zinc-800 bg-zinc-950 p-1 gap-1">
                    {(
                      [
                        { key: 'all', ar: 'الكل', fr: 'Tous' },
                        { key: 'public', ar: 'عمومية', fr: 'Publique' },
                        { key: 'private', ar: 'خاصة', fr: 'Privée' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          setCompanyTypeFilter(opt.key);
                          setReqPage(1);
                          setOrdPage(1);
                          setCompPage(1);
                        }}
                        className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors min-h-[32px] ${
                          companyTypeFilter === opt.key
                            ? 'bg-red-600 text-white'
                            : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'
                        }`}
                      >
                        {lang === 'ar' ? opt.ar : opt.fr}
                      </button>
                    ))}
                  </div>
                </div>

                {(wilayaFilter !== 'all' || companyTypeFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setWilayaFilter('all');
                      setCompanyTypeFilter('all');
                      setReqPage(1);
                      setOrdPage(1);
                      setCompPage(1);
                    }}
                    className="sm:ms-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-300 hover:border-red-600/60 hover:text-white transition-colors min-h-[38px] shrink-0"
                  >
                    <X className="h-3.5 w-3.5 text-red-500" />
                    <span>{lang === 'ar' ? 'إلغاء الفلتر' : 'Réinitialiser'}</span>
                  </button>
                )}
              </div>
            </div>
          )}

        <main className="mx-auto w-full max-w-7xl px-4 sm:px-6 py-6 space-y-6">
          {feedbackBanner && feedbackBanner.originTab === tab && (
            feedbackBanner.type === 'ok' ? (
              <SuccessNoticeBanner
                message={feedbackBanner.text}
                noticeKey={feedbackBanner.tick}
                autoScroll={feedbackBanner.autoScroll !== false}
                closeLabel={lang === 'ar' ? 'إغلاق' : 'Fermer'}
                onDismiss={() => setFeedbackBanner(null)}
              />
            ) : (
              <div
                data-notice-scroll={feedbackBanner.autoScroll !== false ? 'true' : undefined}
                data-notice-tick={feedbackBanner.tick}
                role="alert"
                className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-300 flex items-center justify-between gap-3"
              >
                <span>{feedbackBanner.text}</span>
                <button
                  type="button"
                  onClick={() => setFeedbackBanner(null)}
                  className="p-1 text-zinc-400 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )
          )}

          {/* TAB 1: OVERVIEW & FINANCIALS */}
          <OrderedStagePanel
            stageKey={tab}
            order={ADMIN_TAB_STAGE_ORDER}
            axis="vertical"
            className="space-y-6"
          >
          {tab === 'overview' && !overview && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="font-display text-2xl font-bold text-white">
                  {lang === 'ar' ? 'لوحة القيادة والمالية' : 'Tableau de bord & Finances'}
                </h1>
              </div>

              {overviewError && !overviewLoading ? (
                <div
                  data-notice-scroll="true"
                  role="alert"
                  className="rounded-2xl border border-red-500/40 bg-[#121216] p-8 text-center space-y-4"
                >
                  <AlertTriangle className="h-8 w-8 text-red-500 mx-auto" />
                  <p className="text-sm font-medium text-red-400">{overviewError}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setOverviewLoading(true);
                      void loadAll();
                    }}
                    className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700 transition-colors min-h-[44px]"
                  >
                    <RotateCcw className="h-4 w-4 shrink-0" />
                    <span>{lang === 'ar' ? 'إعادة التحميل' : 'Réessayer'}</span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    {[0, 1, 2, 3].map((idx) => (
                      <div
                        key={idx}
                        className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-3 animate-pulse"
                      >
                        <div className="h-3.5 w-2/3 rounded bg-zinc-800" />
                        <div className="h-7 w-1/2 rounded bg-zinc-800" />
                        <div className="h-3 w-1/3 rounded bg-zinc-800/70" />
                      </div>
                    ))}
                  </div>
                  <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-8 text-center space-y-3">
                    <div dir="ltr" className="inline-flex items-center gap-2.5 h-6" aria-hidden="true">
                      <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-see-dot-1" />
                      <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-see-dot-2" />
                      <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-see-dot-3" />
                    </div>
                    <p className="text-xs text-zinc-400">
                      {lang === 'ar'
                        ? 'جارٍ تحميل البيانات المالية وإحصائيات المنصة...'
                        : 'Chargement des données financières et statistiques...'}
                    </p>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === 'overview' && overview && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="font-display text-2xl font-bold text-white">
                  {lang === 'ar' ? 'لوحة القيادة والمالية' : 'Tableau de bord & Finances'}
                </h1>
              </div>

              {/* Optional Filter Reset Notice when returning to Overview with active Wilaya/Type filters */}
              {(wilayaFilter !== 'all' || companyTypeFilter !== 'all') && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-amber-200">
                    <SlidersHorizontal className="h-4 w-4 text-amber-400 shrink-0" />
                    <span className="font-semibold">
                      {lang === 'ar'
                        ? 'توجد فلاتر نشطة تؤثر على القوائم المعروضة:'
                        : 'Des filtres actifs affectent les listes affichées :'}
                    </span>
                    {wilayaFilter !== 'all' && (
                      <span className="rounded-md border border-amber-500/30 bg-amber-950/50 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                        {lang === 'ar' ? 'الولاية:' : 'Wilaya :'} {getWilayaName(wilayaFilter)}
                      </span>
                    )}
                    {companyTypeFilter !== 'all' && (
                      <span className="rounded-md border border-amber-500/30 bg-amber-950/50 px-2 py-0.5 text-[11px] font-semibold text-amber-200">
                        {lang === 'ar' ? 'النوع:' : 'Type :'}{' '}
                        {companyTypeFilter === 'public' ? t.companyTypePublic : t.companyTypePrivate}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setWilayaFilter('all');
                      setCompanyTypeFilter('all');
                      setReqPage(1);
                      setOrdPage(1);
                      setCompPage(1);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-500/30 transition-colors min-h-[36px] whitespace-nowrap"
                  >
                    <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                    <span>{lang === 'ar' ? 'إعادة تصفير الفلاتر' : 'Réinitialiser les filtres'}</span>
                  </button>
                </div>
              )}

              {/* Unified Financial & Operational KPIs */}
              <div className="see-stagger-grid grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {/* KPI 1: Actual Collected Money */}
                <div
                  ref={collectedFundsCardRef}
                  className={`see-card-lift relative overflow-hidden rounded-2xl border bg-[#121216] p-5 space-y-2 transition-all duration-500 ${
                    collectedTicker
                      ? 'border-emerald-500/80 ring-2 ring-emerald-500/25 shadow-[0_0_28px_-8px_rgba(16,185,129,0.45)]'
                      : 'border-zinc-800'
                  }`}
                >
                  {collectedTicker && (
                    <div
                      key={collectedTicker.id}
                      dir="ltr"
                      aria-live="polite"
                      className="pointer-events-none select-none absolute bottom-3 end-4 z-10 inline-flex items-center gap-1 font-mono-tabular text-sm sm:text-base font-extrabold text-emerald-400 animate-trade-collect-rise"
                    >
                      <TrendingUp className="h-4 w-4 shrink-0" />
                      <span>
                        +{formatCentimesFr(Math.round(collectedTicker.amount * 100))} DZD
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>
                      {lang === 'ar'
                        ? 'إجمالي التحصيل الفعلي (المدفوع)'
                        : 'Total encaissé (payé)'}
                    </span>
                    <DollarSign className="h-4 w-4 text-emerald-500 shrink-0" />
                  </div>
                  <div className="font-mono-tabular text-2xl font-bold text-emerald-400">
                    {(animatedCollectedDzd ?? overview.total_collected_dzd ?? 0).toLocaleString()}{' '}
                    {t.dzd}
                  </div>
                  <div className="text-[11px] text-zinc-400 font-mono-tabular flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>
                      {lang === 'ar' ? 'صيانة:' : 'Maint. :'}{' '}
                      <strong className="text-zinc-200">
                        {(overview.maintenance_collected_dzd ?? 0).toLocaleString()}
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {lang === 'ar' ? 'قارورات:' : 'Ventes :'}{' '}
                      <strong className="text-zinc-200">
                        {(overview.cylinder_collected_dzd ?? 0).toLocaleString()}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* KPI 2: Invoiced Unpaid Receivables (Strictly Delivered + Official Sent Invoice) */}
                <div className="see-card-lift rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-2">
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>
                      {lang === 'ar'
                        ? 'المستحقات غير المدفوعة (المفوترة)'
                        : 'Créances facturées impayées'}
                    </span>
                    <AlertTriangle className="h-4 w-4 text-red-500 shrink-0" />
                  </div>
                  <div className="font-mono-tabular text-2xl font-bold text-red-400">
                    {(overview.total_unpaid_dzd ?? 0).toLocaleString()} {t.dzd}
                  </div>
                  <div className="text-[11px] text-zinc-400 font-mono-tabular flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>
                      {lang === 'ar' ? 'صيانة:' : 'Maint. :'}{' '}
                      <strong className="text-zinc-200">
                        {(overview.maintenance_unpaid_dzd ?? 0).toLocaleString()}
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {lang === 'ar' ? 'قارورات:' : 'Ventes :'}{' '}
                      <strong className="text-zinc-200">
                        {(overview.cylinder_unpaid_dzd ?? 0).toLocaleString()}
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="text-red-300 font-semibold">
                      ({overview.unpaid_delivered_count ?? 0})
                    </span>
                  </div>
                </div>

                {/* KPI 3: Delivered Operations Awaiting Official Invoice */}
                <div className="see-card-lift rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-2">
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>
                      {lang === 'ar'
                        ? 'بانتظار الفوترة (مسلّم غير مفوتر)'
                        : 'Livré en attente de facture'}
                    </span>
                    <Receipt className="h-4 w-4 text-amber-400 shrink-0" />
                  </div>
                  <div className="font-mono-tabular text-2xl font-bold text-amber-300">
                    {overview.awaiting_invoice_count ?? 0}{' '}
                    <span className="text-xs font-normal text-zinc-400">
                      {lang === 'ar' ? 'عملية' : 'op.'}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-400 font-mono-tabular flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span>
                      {lang === 'ar' ? 'صيانة:' : 'Maint. :'}{' '}
                      <strong className="text-zinc-200">
                        {overview.maintenance_awaiting_invoice_count ?? 0}
                      </strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {lang === 'ar' ? 'قارورات:' : 'Ventes :'}{' '}
                      <strong className="text-zinc-200">
                        {overview.cylinder_awaiting_invoice_count ?? 0}
                      </strong>
                    </span>
                  </div>
                </div>

                {/* KPI 4: Operational Pipeline & Partners */}
                <div className="see-card-lift rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-2">
                  <div className="flex items-center justify-between text-xs text-zinc-400">
                    <span>{lang === 'ar' ? 'العمليات الجارية والشركاء' : 'Activité & Partenaires'}</span>
                    <ClipboardList className="h-4 w-4 text-sky-400 shrink-0" />
                  </div>
                  <div className="font-mono-tabular text-2xl font-bold text-white">
                    {(overview.active_orders_count ?? 0) + (overview.active_cylinder_orders_count ?? 0)}
                    <span className="text-xs font-normal text-zinc-400 ms-1.5">
                      {lang === 'ar' ? 'قيد التنفيذ' : 'en cours'}
                    </span>
                  </div>
                  <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-mono-tabular">
                      {overview.approved_companies_count ?? 0}{' '}
                      {lang === 'ar' ? 'مؤسسة' : 'clients'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">
                      {overview.active_employees_count ?? 0}{' '}
                      {lang === 'ar' ? 'عامل' : 'employés'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular text-amber-400 font-semibold">
                      {overview.pending_requests_count ?? 0}{' '}
                      {lang === 'ar' ? 'حساب معلق' : 'en attente'}
                    </span>
                  </div>
                </div>
              </div>

              {/* UNIFIED FINANCIAL & PAYMENTS CENTER (Single Source of Truth: Maintenance + Cylinder Sales) */}
              <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 sm:p-6 space-y-5">
                <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-zinc-800/90 pb-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <Calendar className="h-4 w-4 text-red-500 shrink-0" />
                      <h2 className="text-base sm:text-lg font-bold text-white">
                        {lang === 'ar'
                          ? 'المركز المالي والمدفوعات الموحد'
                          : 'Centre financier & paiements unifié'}
                      </h2>
                    </div>
                    <p className="text-xs text-zinc-400 flex flex-wrap items-center gap-1.5">
                      {financePeriod === 'today' ? (
                        <>
                          <span>{lang === 'ar' ? 'تاريخ اليوم:' : 'Date du jour :'}</span>
                          <span
                            dir="ltr"
                            className="font-mono-tabular font-bold text-white bg-zinc-900 border border-zinc-800 rounded-md px-2 py-0.5"
                          >
                            {financeStats?.todayDateDisplay || algeriaTodayDmy}
                          </span>
                        </>
                      ) : financePeriod === 'all' ? (
                        <span>
                          {lang === 'ar'
                            ? `كامل السجل المالي حتى ${financeStats?.todayDateDisplay || algeriaTodayDmy}`
                            : `Historique complet jusqu’au ${financeStats?.todayDateDisplay || algeriaTodayDmy}`}
                        </span>
                      ) : financeStats?.startDateDisplay ? (
                        <>
                          <span>{lang === 'ar' ? 'الفترة من' : 'Période du'}</span>
                          <span dir="ltr" className="font-mono-tabular font-semibold text-zinc-200">
                            {financeStats.startDateDisplay}
                          </span>
                          <span>{lang === 'ar' ? 'إلى' : 'au'}</span>
                          <span dir="ltr" className="font-mono-tabular font-semibold text-white">
                            {financeStats.endDateDisplay || algeriaTodayDmy}
                          </span>
                        </>
                      ) : (
                        <span dir="ltr" className="font-mono-tabular font-semibold text-zinc-200">
                          {algeriaTodayDmy}
                        </span>
                      )}
                    </p>
                  </div>

                  {/* Source Filter (All | Maintenance | New Cylinder Sales) */}
                  <LayoutGroup id="admin-fin-source">
                    <div className="inline-flex flex-wrap rounded-xl border border-zinc-800 bg-zinc-950 p-1 self-start lg:self-auto gap-1">
                      {(
                        [
                          { id: 'all', ar: 'الكل (شامل)', fr: 'Tout (global)' },
                          { id: 'maintenance', ar: 'الصيانة فقط', fr: 'Maintenance' },
                          { id: 'cylinder_sale', ar: 'القارورات الجديدة', fr: 'Extincteurs neufs' },
                        ] as const
                      ).map((src) => {
                        const active = financeSource === src.id;
                        return (
                          <button
                            key={src.id}
                            type="button"
                            onClick={() => setFinanceSource(src.id)}
                            className={`relative rounded-lg px-3 py-2 text-xs font-bold transition-colors min-h-[36px] whitespace-nowrap ${
                              active ? 'see-pill-accent-text' : 'text-zinc-400 hover:text-white'
                            }`}
                          >
                            {active && (
                              <motion.span
                                layoutId="admin-fin-source-pill"
                                transition={SPECTRA_SNAPPY_SPRING}
                                className="absolute inset-0 rounded-lg bg-red-600 shadow-sm pointer-events-none"
                              />
                            )}
                            <span className="relative z-10">{lang === 'ar' ? src.ar : src.fr}</span>
                          </button>
                        );
                      })}
                    </div>
                  </LayoutGroup>
                </div>

                {/* 3-State Financial Switch + Unified 7 Period Presets */}
                <div className="space-y-3">
                  {/* Status Switch */}
                  <LayoutGroup id="admin-fin-status">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-xl border border-zinc-800 bg-zinc-950 p-1.5">
                      <button
                        type="button"
                        onClick={() => setFinanceStatus('paid')}
                        className={`relative rounded-lg px-3.5 py-2 text-xs font-bold transition-colors min-h-[38px] flex items-center justify-center gap-2 ${
                          financeStatus === 'paid' ? 'see-pill-accent-text' : 'text-zinc-400 hover:text-white'
                        }`}
                      >
                        {financeStatus === 'paid' && (
                          <motion.span
                            layoutId="admin-fin-status-pill"
                            transition={SPECTRA_SNAPPY_SPRING}
                            className="absolute inset-0 rounded-lg bg-emerald-600 shadow-sm pointer-events-none"
                          />
                        )}
                        <span className="relative z-10">
                          {lang === 'ar' ? 'المبالغ المدفوعة' : 'Montants encaissés'}
                        </span>
                        <span className="relative z-10 font-mono-tabular opacity-85">
                          ({financeStats?.paidCount ?? 0})
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setFinanceStatus('unpaid_invoiced')}
                        className={`relative rounded-lg px-3.5 py-2 text-xs font-bold transition-colors min-h-[38px] flex items-center justify-center gap-2 ${
                          financeStatus === 'unpaid_invoiced'
                            ? 'see-pill-accent-text'
                            : 'text-zinc-400 hover:text-white'
                        }`}
                      >
                        {financeStatus === 'unpaid_invoiced' && (
                          <motion.span
                            layoutId="admin-fin-status-pill"
                            transition={SPECTRA_SNAPPY_SPRING}
                            className="absolute inset-0 rounded-lg bg-red-600 shadow-sm pointer-events-none"
                          />
                        )}
                        <span className="relative z-10">
                          {lang === 'ar'
                            ? 'المستحقات غير المدفوعة (المفوترة)'
                            : 'Impayés facturés'}
                        </span>
                        <span className="relative z-10 font-mono-tabular opacity-85">
                          ({financeStats?.unpaidInvoicedCount ?? 0})
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setFinanceStatus('awaiting_invoice')}
                        className={`relative rounded-lg px-3.5 py-2 text-xs font-bold transition-colors min-h-[38px] flex items-center justify-center gap-2 ${
                          financeStatus === 'awaiting_invoice'
                            ? 'see-pill-accent-text'
                            : 'text-zinc-400 hover:text-white'
                        }`}
                      >
                        {financeStatus === 'awaiting_invoice' && (
                          <motion.span
                            layoutId="admin-fin-status-pill"
                            transition={SPECTRA_SNAPPY_SPRING}
                            className="absolute inset-0 rounded-lg bg-amber-600 shadow-sm pointer-events-none"
                          />
                        )}
                        <span className="relative z-10">
                          {lang === 'ar'
                            ? 'بانتظار الفوترة (مسلّم بدون فاتورة)'
                            : 'En attente de facture'}
                        </span>
                        <span className="relative z-10 font-mono-tabular opacity-85">
                          ({financeStats?.awaitingInvoiceCount ?? 0})
                        </span>
                      </button>
                    </div>
                  </LayoutGroup>

                  {/* Unified 7 Period Filter Buttons */}
                  <LayoutGroup id="admin-fin-period">
                    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                      {(
                        [
                          { key: 'today', ar: 'اليوم', fr: 'Aujourd’hui' },
                          { key: 'week', ar: 'الأسبوع', fr: 'Semaine' },
                          { key: 'month', ar: 'الشهر', fr: 'Mois' },
                          { key: '6months', ar: '6 أشهر', fr: '6 mois' },
                          { key: 'year', ar: 'العام', fr: 'Année' },
                          { key: 'all', ar: 'الكل', fr: 'Tout' },
                          { key: 'custom', ar: 'فترة مخصصة', fr: 'Personnalisée' },
                        ] as const
                      ).map((p) => {
                        const active = financePeriod === p.key;
                        const pillClass =
                          financeStatus === 'paid'
                            ? 'border border-emerald-500 bg-emerald-500/15'
                            : financeStatus === 'unpaid_invoiced'
                            ? 'border border-red-500 bg-red-500/15'
                            : 'border border-amber-500 bg-amber-500/15';
                        const activeTextClass =
                          financeStatus === 'paid'
                            ? 'text-emerald-300'
                            : financeStatus === 'unpaid_invoiced'
                            ? 'text-red-300'
                            : 'text-amber-300';
                        return (
                          <button
                            key={p.key}
                            type="button"
                            onClick={() => setFinancePeriod(p.key)}
                            className={`relative rounded-xl border px-3 py-2 text-xs font-semibold transition-colors min-h-[42px] flex flex-col items-center justify-center leading-tight ${
                              active
                                ? `border-transparent ${activeTextClass}`
                                : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-white'
                            }`}
                          >
                            {active && (
                              <motion.span
                                layoutId="admin-fin-period-pill"
                                transition={SPECTRA_SNAPPY_SPRING}
                                className={`absolute inset-0 rounded-xl pointer-events-none ${pillClass}`}
                              />
                            )}
                            <span className="relative z-10">{lang === 'ar' ? p.ar : p.fr}</span>
                            {p.key === 'today' && (
                              <span
                                dir="ltr"
                                className="relative z-10 mt-0.5 text-[10px] font-mono-tabular opacity-85"
                              >
                                {financeStats?.todayDateDisplay || algeriaTodayDmy}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </LayoutGroup>

                  {/* Custom Date Range Pickers */}
                  {financePeriod === 'custom' && (
                    <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                            {lang === 'ar' ? 'من تاريخ' : 'Du'}
                          </label>
                          <input
                            type="date"
                            value={financeCustomStart}
                            max={financeCustomEnd || undefined}
                            onChange={(e) => setFinanceCustomStart(e.target.value)}
                            className="w-full rounded-lg border border-zinc-800 bg-[#121216] px-3 py-2 text-xs font-mono-tabular text-white focus:border-red-500 focus:outline-none min-h-[40px]"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                            {lang === 'ar' ? 'إلى تاريخ' : 'Au'}
                          </label>
                          <input
                            type="date"
                            value={financeCustomEnd}
                            min={financeCustomStart || undefined}
                            onChange={(e) => setFinanceCustomEnd(e.target.value)}
                            className="w-full rounded-lg border border-zinc-800 bg-[#121216] px-3 py-2 text-xs font-mono-tabular text-white focus:border-red-500 focus:outline-none min-h-[40px]"
                          />
                        </div>
                      </div>
                      {financeDateError && (
                        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                          {financeDateError}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Unified Period Summary + Maintenance vs Cylinder Comparison */}
                {(() => {
                  const periodLabels: Record<FinancePeriod, { ar: string; fr: string }> = {
                    today: { ar: 'اليوم', fr: 'aujourd’hui' },
                    week: { ar: 'الأسبوع', fr: 'cette semaine' },
                    month: { ar: 'الشهر', fr: 'ce mois' },
                    '6months': { ar: 'الستة أشهر', fr: 'les 6 derniers mois' },
                    year: { ar: 'العام', fr: 'cette année' },
                    all: { ar: 'كامل السجل', fr: 'tout l’historique' },
                    custom: { ar: 'الفترة المخصصة', fr: 'la période choisie' },
                  };
                  const paidSum = financeStats?.paidTotalDzd ?? 0;
                  const unpaidSum = financeStats?.unpaidInvoicedTotalDzd ?? 0;
                  const combined = paidSum + unpaidSum;
                  const collectionPct = combined > 0 ? Math.round((paidSum / combined) * 100) : 0;

                  const mBreak = financeStats?.breakdown?.maintenance;
                  const cBreak = financeStats?.breakdown?.cylinder_sale;

                  const activeMaintVal =
                    financeStatus === 'paid'
                      ? mBreak?.paidTotalDzd ?? 0
                      : financeStatus === 'unpaid_invoiced'
                      ? mBreak?.unpaidInvoicedTotalDzd ?? 0
                      : mBreak?.awaitingInvoiceTotalDzd ?? 0;
                  const activeMaintCnt =
                    financeStatus === 'paid'
                      ? mBreak?.paidCount ?? 0
                      : financeStatus === 'unpaid_invoiced'
                      ? mBreak?.unpaidInvoicedCount ?? 0
                      : mBreak?.awaitingInvoiceCount ?? 0;
                  const activeCylVal =
                    financeStatus === 'paid'
                      ? cBreak?.paidTotalDzd ?? 0
                      : financeStatus === 'unpaid_invoiced'
                      ? cBreak?.unpaidInvoicedTotalDzd ?? 0
                      : cBreak?.awaitingInvoiceTotalDzd ?? 0;
                  const activeCylCnt =
                    financeStatus === 'paid'
                      ? cBreak?.paidCount ?? 0
                      : financeStatus === 'unpaid_invoiced'
                      ? cBreak?.unpaidInvoicedCount ?? 0
                      : cBreak?.awaitingInvoiceCount ?? 0;

                  return (
                    <OrderedStagePanel
                      stageKey={financeStatus}
                      order={FINANCE_STATUS_STAGE_ORDER}
                      axis="horizontal"
                      className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch"
                    >
                      <div
                        className={`lg:col-span-7 rounded-2xl border p-5 flex flex-col justify-between gap-3 ${
                          financeStatus === 'paid'
                            ? 'border-emerald-500/30 bg-emerald-950/20'
                            : financeStatus === 'unpaid_invoiced'
                            ? 'border-red-500/30 bg-red-950/20'
                            : 'border-amber-500/30 bg-amber-950/20'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-zinc-300">
                            {financeStatus === 'paid'
                              ? lang === 'ar'
                                ? `إجمالي التحصيل الفعلي (${periodLabels[financePeriod].ar})`
                                : `Total encaissé (${periodLabels[financePeriod].fr})`
                              : financeStatus === 'unpaid_invoiced'
                              ? lang === 'ar'
                                ? `إجمالي المستحقات المفوترة غير المدفوعة (${periodLabels[financePeriod].ar})`
                                : `Créances facturées impayées (${periodLabels[financePeriod].fr})`
                              : lang === 'ar'
                              ? `عمليات مسلّمة بانتظار الفوترة (${periodLabels[financePeriod].ar})`
                              : `Livrées en attente de facture (${periodLabels[financePeriod].fr})`}
                          </span>
                          {financeStatus === 'paid' ? (
                            <DollarSign className="h-4 w-4 text-emerald-400 shrink-0" />
                          ) : financeStatus === 'unpaid_invoiced' ? (
                            <AlertTriangle className="h-4 w-4 text-red-400 shrink-0" />
                          ) : (
                            <Receipt className="h-4 w-4 text-amber-400 shrink-0" />
                          )}
                        </div>

                        <div
                          className={`font-mono-tabular text-3xl font-extrabold tracking-tight ${
                            financeStatus === 'paid'
                              ? 'text-emerald-400'
                              : financeStatus === 'unpaid_invoiced'
                              ? 'text-red-400'
                              : 'text-amber-300'
                          } ${financeLoading ? 'opacity-50' : ''}`}
                        >
                          {(financeStats?.totalAmountDzd ?? 0).toLocaleString()} {t.dzd}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-zinc-300 border-t border-zinc-800/60 pt-2.5">
                          <span>
                            {lang === 'ar' ? 'العمليات:' : 'Opérations :'}{' '}
                            <strong className="font-mono-tabular text-white">
                              {financeStats?.ordersCount ?? 0}
                            </strong>
                          </span>
                          {financeSource === 'all' && (
                            <>
                              <span className="font-mono-tabular text-zinc-400">
                                {lang === 'ar' ? 'الصيانة:' : 'Maint. :'}{' '}
                                <strong className="text-zinc-200">
                                  {activeMaintVal.toLocaleString()} {t.dzd}
                                </strong>{' '}
                                ({activeMaintCnt})
                              </span>
                              <span className="font-mono-tabular text-zinc-400">
                                {lang === 'ar' ? 'القارورات:' : 'Ventes :'}{' '}
                                <strong className="text-zinc-200">
                                  {activeCylVal.toLocaleString()} {t.dzd}
                                </strong>{' '}
                                ({activeCylCnt})
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="lg:col-span-5 rounded-2xl border border-zinc-800 bg-zinc-950 p-5 flex flex-col justify-between gap-3">
                        <div className="text-xs font-bold text-zinc-300">
                          {lang === 'ar'
                            ? `مقارنة التحصيل والمستحقات (${periodLabels[financePeriod].ar})`
                            : `Encaissé vs Impayé (${periodLabels[financePeriod].fr})`}
                        </div>

                        <div className="space-y-2 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-emerald-400 font-medium">
                              {lang === 'ar' ? 'المدفوعة' : 'Payé'} ({financeStats?.paidCount ?? 0})
                            </span>
                            <span className="font-mono-tabular font-bold text-emerald-300">
                              {paidSum.toLocaleString()} {t.dzd}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-red-400 font-medium">
                              {lang === 'ar' ? 'المستحقات المفوترة' : 'Impayé facturé'} (
                              {financeStats?.unpaidInvoicedCount ?? 0})
                            </span>
                            <span className="font-mono-tabular font-bold text-red-300">
                              {unpaidSum.toLocaleString()} {t.dzd}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-amber-400 font-medium">
                              {lang === 'ar' ? 'بانتظار الفوترة' : 'À facturer'} (
                              {financeStats?.awaitingInvoiceCount ?? 0})
                            </span>
                            <span className="font-mono-tabular font-semibold text-amber-300">
                              {(financeStats?.awaitingInvoiceTotalDzd ?? 0).toLocaleString()} {t.dzd}
                            </span>
                          </div>
                        </div>

                        <div className="space-y-1.5 pt-1">
                          <div className="h-2 w-full rounded-full bg-zinc-800 overflow-hidden flex">
                            <div
                              className="h-full bg-emerald-500 transition-all duration-300"
                              style={{ width: `${collectionPct}%` }}
                            />
                            {combined > 0 && (
                              <div
                                className="h-full bg-red-500/80 transition-all duration-300"
                                style={{ width: `${100 - collectionPct}%` }}
                              />
                            )}
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-zinc-400">
                            <span>
                              {lang === 'ar' ? 'نسبة التحصيل من المفوتر' : 'Taux de recouvrement'}
                            </span>
                            <span className="font-mono-tabular font-bold text-white">
                              {collectionPct}%
                            </span>
                          </div>
                        </div>
                      </div>
                    </OrderedStagePanel>
                  );
                })()}

                {/* Unified Operations Ledger (Strictly Read-Only Financial View + Link to Operational Tab — Zero Duplicate Action Buttons) */}
                <div className="pt-1 space-y-3">
                  <button
                    type="button"
                    onClick={() => setShowFinanceOrders((prev) => !prev)}
                    className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:border-zinc-700 hover:text-white min-h-[38px]"
                  >
                    {showFinanceOrders ? (
                      <EyeOff className="h-3.5 w-3.5 text-zinc-400" />
                    ) : (
                      <Eye className="h-3.5 w-3.5 text-red-400" />
                    )}
                    <span>
                      {showFinanceOrders
                        ? lang === 'ar'
                          ? 'إخفاء سجل العمليات المالية لهذه الفترة'
                          : 'Masquer le registre financier'
                        : lang === 'ar'
                        ? `عرض سجل العمليات المالية لهذه الفترة (${financeStats?.operations.length ?? 0})`
                        : `Voir le registre financier (${financeStats?.operations.length ?? 0})`}
                    </span>
                  </button>

                  {showFinanceOrders && (
                    <div className="see-stage-fade">
                    {!financeStats || financeStats.operations.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-3">
                        {lang === 'ar'
                          ? 'لا توجد عمليات مطابقة في هذه الفترة.'
                          : 'Aucune opération correspondante sur cette période.'}
                      </p>
                    ) : (
                      <div className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-950/60">
                        <table className="w-full min-w-[680px] text-start text-xs">
                          <thead>
                            <tr className="border-b border-zinc-800 text-zinc-400">
                              <th className="py-2.5 px-3 text-start font-medium">
                                {lang === 'ar' ? 'النوع' : 'Source'}
                              </th>
                              <th className="py-2.5 px-3 text-start font-medium">
                                {lang === 'ar' ? 'المرجع والمؤسسة' : 'Réf. & Entreprise'}
                              </th>
                              <th className="py-2.5 px-3 text-start font-medium">
                                {lang === 'ar' ? 'الفاتورة' : 'Facture'}
                              </th>
                              <th className="py-2.5 px-3 text-start font-medium">
                                {lang === 'ar' ? 'التاريخ' : 'Date'}
                              </th>
                              <th className="py-2.5 px-3 text-end font-medium">
                                {lang === 'ar' ? 'المبلغ' : 'Montant'}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-800/70">
                            {financeStats.operations.map((op) => {
                              const isMaint = op.source === 'maintenance';
                              return (
                                <tr
                                  key={`${op.source}-${op.id}`}
                                  onClick={() => handleSelectTab(isMaint ? 'orders' : 'cylinder_sales')}
                                  className="hover:bg-zinc-900/50 cursor-pointer transition-colors"
                                >
                                  <td className="py-3 px-3 whitespace-nowrap">
                                    <span
                                      className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                                        isMaint
                                          ? 'border-sky-500/40 bg-sky-500/10 text-sky-300'
                                          : 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                                      }`}
                                    >
                                      {isMaint
                                        ? lang === 'ar'
                                          ? 'صيانة'
                                          : 'Maintenance'
                                        : lang === 'ar'
                                        ? 'بيع قارورات'
                                        : 'Extincteurs neufs'}
                                    </span>
                                  </td>
                                  <td className="py-3 px-3">
                                    <div className="font-semibold text-white">
                                      <BidiText text={op.company_name} />
                                    </div>
                                    <div className="font-mono-tabular text-[11px] text-zinc-400">
                                      {op.serial_number} · {getWilayaName(op.wilaya_code)}
                                      {op.quantity_count ? ` · ${op.quantity_count}` : ''}
                                    </div>
                                  </td>
                                  <td className="py-3 px-3 font-mono-tabular">
                                    {op.invoice_number ? (
                                      <span
                                        className={
                                          op.invoice_status === 'sent'
                                            ? 'text-emerald-300 font-semibold'
                                            : 'text-zinc-400'
                                        }
                                      >
                                        {op.invoice_number}
                                        {op.invoice_status === 'draft'
                                          ? lang === 'ar'
                                            ? ' (مسودة)'
                                            : ' (brouillon)'
                                          : ''}
                                      </span>
                                    ) : (
                                      <span className="text-amber-400">
                                        {lang === 'ar' ? 'بدون فاتورة' : 'Sans facture'}
                                      </span>
                                    )}
                                  </td>
                                  <td dir="ltr" className="py-3 px-3 font-mono-tabular text-zinc-400 whitespace-nowrap">
                                    {op.effective_finance_date_dmy ||
                                      formatYmdToDmy(op.effective_finance_at)}
                                  </td>
                                  <td className="py-3 px-3 text-end font-mono-tabular font-bold whitespace-nowrap">
                                    <span
                                      className={
                                        op.payment_status === 'paid'
                                          ? 'text-emerald-400'
                                          : financeStatus === 'unpaid_invoiced'
                                          ? 'text-red-400'
                                          : 'text-amber-300'
                                      }
                                    >
                                      {op.amount_dzd !== null && op.amount_dzd !== undefined
                                        ? `${op.amount_dzd.toLocaleString()} ${t.dzd}`
                                        : lang === 'ar'
                                        ? 'بانتظار التسعير'
                                        : 'À chiffrer'}
                                    </span>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                    </div>
                  )}
                </div>
              </section>

              {/* Quick Pending Account Requests */}
              <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-4">
                <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
                  <h2 className="text-sm font-bold text-white">
                    {lang === 'ar' ? 'أحدث طلبات فتح الحسابات' : 'Dernières demandes d’ouverture'}
                  </h2>
                  <button
                    type="button"
                    onClick={() => handleSelectTab('requests')}
                    className="text-xs text-red-400 hover:text-red-300"
                  >
                    {lang === 'ar' ? 'عرض الكل' : 'Voir tout'}
                  </button>
                </div>
                {(overview.recentPendingRequests ?? []).filter(
                  (req) =>
                    (wilayaFilter === 'all' || req.wilaya_code === wilayaFilter) &&
                    (companyTypeFilter === 'all' || req.company_type === companyTypeFilter)
                ).length === 0 ? (
                  <p className="text-xs text-zinc-500 py-4">
                    {lang === 'ar' ? 'لا توجد طلبات معلقة.' : 'Aucune demande en attente.'}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {(overview.recentPendingRequests ?? [])
                      .filter(
                        (req) =>
                          (wilayaFilter === 'all' || req.wilaya_code === wilayaFilter) &&
                          (companyTypeFilter === 'all' || req.company_type === companyTypeFilter)
                      )
                      .map((req) => (
                        <div
                          key={req.id}
                          className="rounded-xl border border-zinc-800/80 bg-zinc-950 p-3.5 flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="text-sm font-semibold text-white truncate">
                              <BidiText text={req.name} />
                            </div>
                            <div className="text-xs text-zinc-400 mt-0.5">
                              {getWilayaName(req.wilaya_code)} · {req.phone}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setExpandedRequestIds((prev) => ({ ...prev, [req.id]: true }));
                              handleSelectTab('requests');
                            }}
                            className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-semibold text-white hover:bg-zinc-800 shrink-0 min-h-[38px]"
                          >
                            {lang === 'ar' ? 'مراجعة الطلب' : 'Examiner'}
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 2: COMPANY ACCOUNT REQUESTS */}
          {tab === 'requests' && (
            <div className="space-y-4">
              <h1 className="font-display text-2xl font-bold text-white">
                {lang === 'ar' ? 'طلبات فتح حسابات المؤسسات' : 'Demandes d’ouverture de comptes'}
              </h1>

              {requests.length === 0 ? (
                <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-8 text-center text-sm text-zinc-400">
                  {lang === 'ar' ? 'لا توجد طلبات فتح حساب حالياً.' : 'Aucune demande pour le moment.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {requests.map((req) => {
                    const isExpanded = Boolean(expandedRequestIds[req.id]);
                    return (
                      <div
                        key={req.id}
                        className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-4"
                      >
                        <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-3">
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedRequestIds((prev) => ({
                                  ...prev,
                                  [req.id]: !prev[req.id],
                                }))
                              }
                              aria-expanded={isExpanded}
                              className="text-start text-base font-bold text-white underline decoration-zinc-500 underline-offset-4 hover:text-red-400 hover:decoration-red-500 transition-colors break-words cursor-pointer"
                            >
                              <BidiText text={req.name} />
                            </button>
                            <p className="text-xs text-zinc-400 mt-1">
                              {req.company_type === 'public' ? t.companyTypePublic : t.companyTypePrivate}
                              {' · '}
                              {getWilayaName(req.wilaya_code)}
                            </p>
                          </div>
                          <span
                            className={`text-xs font-semibold shrink-0 ${
                              req.approval_status === 'pending'
                                ? 'text-amber-400'
                                : 'text-red-400'
                            }`}
                          >
                            {req.approval_status === 'pending'
                              ? lang === 'ar'
                                ? 'قيد المراجعة'
                                : 'En attente'
                              : lang === 'ar'
                              ? 'مرفوض'
                              : 'Refusé'}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-zinc-300">
                          <div>
                            <span className="text-zinc-500">{t.managerName}: </span>
                            <BidiText text={req.manager_name} />
                          </div>
                          <div className="font-mono-tabular">
                            <span className="text-zinc-500">NIS: </span>
                            {req.nis_number || '—'}
                          </div>
                          <div className="font-mono-tabular">
                            <span className="text-zinc-500">{t.phoneLabel}: </span>
                            {req.phone}
                          </div>
                          <div className="truncate">
                            <span className="text-zinc-500">Email: </span>
                            {req.email}
                          </div>
                          <div className="sm:col-span-2">
                            <span className="text-zinc-500">{t.addressLabel}: </span>
                            <BidiText text={req.address} />
                          </div>
                        </div>

                        {req.admin_internal_notes && (
                          <div className="rounded-xl border border-amber-800/60 bg-amber-950/30 p-3 space-y-1.5">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
                                <Lock className="h-3.5 w-3.5 shrink-0" />
                                <span>
                                  {lang === 'ar'
                                    ? 'ملاحظة داخلية سرّية للإدارة'
                                    : 'Note interne confidentielle'}
                                </span>
                              </span>
                              <div className="flex items-center gap-2 shrink-0">
                                {req.admin_internal_notes_updated_at && (
                                  <span className="font-mono-tabular text-[10px] text-zinc-400">
                                    {formatYmdToDmy(req.admin_internal_notes_updated_at)}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => openInternalNotesModal(req)}
                                  className="text-[11px] font-semibold text-amber-300 hover:underline whitespace-nowrap"
                                >
                                  {lang === 'ar' ? 'تعديل' : 'Modifier'}
                                </button>
                              </div>
                            </div>
                            <p className="text-xs text-zinc-200 whitespace-pre-wrap break-words leading-relaxed line-clamp-3">
                              <BidiText text={req.admin_internal_notes} multiline />
                            </p>
                          </div>
                        )}

                        {/* Default visible actions: Call + Edit Data + Confidential Note */}
                        <div className="grid grid-cols-2 md:flex md:flex-wrap md:items-center gap-2.5 pt-1">
                          {req.phone && (
                            <a
                              href={`tel:${req.phone.replace(/\s+/g, '')}`}
                              className="md:hidden inline-flex items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-700 active:bg-blue-800 min-h-[44px] transition-colors whitespace-nowrap"
                            >
                              <Phone className="h-4 w-4 shrink-0" />
                              <span>{lang === 'ar' ? 'الاتصال' : 'Appeler'}</span>
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => openEditCompanyModal(req)}
                            className="md:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 hover:text-white min-h-[44px] transition-colors whitespace-nowrap"
                          >
                            <Pencil className="h-3.5 w-3.5 shrink-0" />
                            <span>{lang === 'ar' ? 'تعديل البيانات' : 'Modifier'}</span>
                          </button>
                          {!req.admin_internal_notes && (
                            <button
                              type="button"
                              onClick={() => openInternalNotesModal(req)}
                              className="col-span-2 md:col-span-1 md:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2.5 text-xs font-semibold text-zinc-200 hover:border-amber-500/50 hover:text-white min-h-[44px] transition-colors whitespace-nowrap"
                            >
                              <Lock className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                              <span>{lang === 'ar' ? 'إضافة ملاحظة سرّية' : 'Ajouter note'}</span>
                            </button>
                          )}
                        </div>

                        {/* Decision actions revealed ONLY when clicking the underlined company name */}
                        {isExpanded && (
                          <div className="border-t border-zinc-800/80 pt-3">
                            {req.approval_status === 'pending' ? (
                              <div className="grid grid-cols-2 md:flex md:flex-wrap md:items-center gap-2.5">
                                <button
                                  type="button"
                                  onClick={() => handleApproveRequest(req)}
                                  className="md:flex-1 rounded-xl bg-emerald-600 px-3 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 min-h-[44px] transition-colors"
                                >
                                  {lang === 'ar' ? 'قبول وتوليد البيانات' : 'Accepter & générer'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleRejectRequest(req.id)}
                                  className="md:flex-1 rounded-xl border border-red-600/40 bg-red-600/10 px-3 py-2.5 text-xs font-semibold text-red-400 hover:bg-red-600/20 min-h-[44px] transition-colors"
                                >
                                  {lang === 'ar' ? 'رفض' : 'Refuser'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openDeletePrompt('company', req.id, req.name)}
                                  className="col-span-2 md:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-600/50 bg-red-600/10 px-3.5 py-2.5 text-xs font-semibold text-red-400 hover:bg-red-600/20 min-h-[44px] transition-colors"
                                >
                                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                  <span>{lang === 'ar' ? 'حذف' : 'Supprimer'}</span>
                                </button>
                              </div>
                            ) : (
                              <div className="flex flex-col md:flex-row md:items-center gap-2.5">
                                <button
                                  type="button"
                                  onClick={() => handleRevertRequest(req)}
                                  className="w-full md:flex-1 inline-flex items-center justify-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs font-semibold text-amber-300 hover:bg-amber-500/20 min-h-[44px] transition-colors"
                                >
                                  <RotateCcw className="h-4 w-4 shrink-0" />
                                  <span>
                                    {lang === 'ar'
                                      ? 'التراجع وإعادة الاختيار'
                                      : 'Annuler et choisir à nouveau'}
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openDeletePrompt('company', req.id, req.name)}
                                  className="w-full md:w-auto inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-600/50 bg-red-600/10 px-3.5 py-2.5 text-xs font-semibold text-red-400 hover:bg-red-600/20 min-h-[44px] transition-colors"
                                >
                                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                                  <span>{lang === 'ar' ? 'حذف' : 'Supprimer'}</span>
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <PaginationControls
                pagination={reqPagination}
                onPageChange={setReqPage}
                onPageSizeChange={(nextSize) => {
                  setReqPageSize(nextSize);
                  setReqPage(1);
                }}
                lang={lang}
              />
            </div>
          )}

          {/* TAB 3: ORDERS & ARCHIVE */}
          {tab === 'orders' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="font-display text-2xl font-bold text-white flex items-center gap-2">
                  <Archive className="h-5 w-5 text-red-500" />
                  <span>{lang === 'ar' ? 'الطلبات والأرشيف الدائم' : 'Commandes & Archive'}</span>
                </h1>

                <button
                  type="button"
                  onClick={openDirectCreateOrderModal}
                  className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-red-700 min-h-[44px]"
                >
                  <Plus className="h-4 w-4" />
                  <span>{lang === 'ar' ? 'إنشاء طلب صيانة' : 'Nouvelle commande'}</span>
                </button>
              </div>

              {/* Filter Bar */}
              <div className="flex flex-wrap items-center gap-3">
                <select
                  value={statusFilter}
                  onChange={(e) => {
                    const nextStatus = e.target.value;
                    setStatusFilter(nextStatus);
                    if (nextStatus === 'delivered') {
                      setShowDeliveredOrders(true);
                    }
                    setOrdPage(1);
                  }}
                  className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white min-h-[40px]"
                >
                  <option value="all">{lang === 'ar' ? 'كل حالات التتبع' : 'Tous les statuts'}</option>
                  {ORDER_STATUS_SEQUENCE.map((st) => (
                    <option key={st} value={st}>
                      {STATUS_LABELS[st][lang]}
                    </option>
                  ))}
                </select>

                <select
                  value={paymentFilter}
                  onChange={(e) => {
                    setPaymentFilter(e.target.value);
                    setOrdPage(1);
                  }}
                  className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white min-h-[40px]"
                >
                  <option value="all">{lang === 'ar' ? 'كل حالات الدفع' : 'Tous les paiements'}</option>
                  <option value="unpaid">{t.unpaidLabel}</option>
                  <option value="paid">{t.paidLabel}</option>
                </select>

                <button
                  type="button"
                  onClick={() => {
                    const nextVisible = !showDeliveredOrders;
                    setShowDeliveredOrders(nextVisible);
                    if (!nextVisible && statusFilter === 'delivered') {
                      setStatusFilter('all');
                    }
                    setOrdPage(1);
                  }}
                  className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors min-h-[40px] whitespace-nowrap ${
                    showDeliveredOrders
                      ? 'border-zinc-700 bg-zinc-900 text-white hover:bg-zinc-800'
                      : 'border-zinc-700 bg-zinc-950 text-zinc-100 hover:border-red-600/60 hover:text-white'
                  }`}
                >
                  {showDeliveredOrders ? (
                    <>
                      <EyeOff className="h-4 w-4 text-amber-400 shrink-0" />
                      <span>
                        {lang === 'ar'
                          ? `إخفاء المدفوعة والأرشيف (${deliveredOrdersCount})`
                          : `Masquer les payées (${deliveredOrdersCount})`}
                      </span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-4 w-4 text-red-500 shrink-0" />
                      <span>
                        {lang === 'ar'
                          ? `إظهار المدفوعة والأرشيف (${deliveredOrdersCount})`
                          : `Afficher les payées (${deliveredOrdersCount})`}
                      </span>
                    </>
                  )}
                </button>
              </div>

              {orders.length === 0 ? (
                <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-8 text-center space-y-2">
                  {deliveredOrdersCount > 0 && !showDeliveredOrders ? (
                    <>
                      <p className="text-sm font-medium text-zinc-300">
                        {lang === 'ar'
                          ? 'لا توجد طلبيات صيانة جارية أو غير مدفوعة حالياً.'
                          : 'Aucune commande de maintenance active ou impayée actuellement.'}
                      </p>
                      <p className="text-xs text-zinc-500">
                        {lang === 'ar'
                          ? `توجد ${deliveredOrdersCount} عملية صيانة مدفوعة ومؤرشفة — اضغط على زر «إظهار المدفوعة والأرشيف» أعلاه لعرضها مجمّعة حسب كل مؤسسة.`
                          : `${deliveredOrdersCount} commande(s) payée(s) archivée(s) — utilisez le bouton ci-dessus pour les afficher regroupées par entreprise.`}
                      </p>
                    </>
                  ) : (
                    <p className="text-sm text-zinc-400">{t.noOrdersYet}</p>
                  )}
                </div>
              ) : (() => {
                const activeMaintenanceOrders = orders.filter((o) => o.status !== 'delivered');
                const deliveredMaintenanceOrders = orders.filter((o) => o.status === 'delivered');

                const deliveredMaintGroups = (() => {
                  if (deliveredMaintenanceOrders.length === 0) return [];
                  const map = new Map<
                    string,
                    {
                      company_id: string;
                      company_name: string;
                      company_type: 'public' | 'private';
                      wilaya_code: string;
                      company_address: string;
                      company_phone: string;
                      company_admin_notes?: string | null;
                      orders: AdminOrderRecord[];
                      paidCount: number;
                      unpaidCount: number;
                      totalAmountDzd: number;
                      unpaidAmountDzd: number;
                      hasAnyAmount: boolean;
                      totalCylinders: number;
                      latestTime: number;
                    }
                  >();

                  for (const order of deliveredMaintenanceOrders) {
                    const orderTime =
                      new Date(order.delivered_at || order.created_at).getTime() ||
                      new Date(order.created_at).getTime() ||
                      0;
                    let group = map.get(order.company_id);
                    if (!group) {
                      group = {
                        company_id: order.company_id,
                        company_name: order.company_name,
                        company_type: order.company_type,
                        wilaya_code: order.wilaya_code,
                        company_address: order.company_address,
                        company_phone: order.company_phone,
                        company_admin_notes: order.company_admin_notes,
                        orders: [],
                        paidCount: 0,
                        unpaidCount: 0,
                        totalAmountDzd: 0,
                        unpaidAmountDzd: 0,
                        hasAnyAmount: false,
                        totalCylinders: 0,
                        latestTime: orderTime,
                      };
                      map.set(order.company_id, group);
                    }
                    group.orders.push(order);
                    group.totalCylinders += order.actual_count ?? order.approximate_count;
                    if (order.amount_dzd !== null) {
                      group.hasAnyAmount = true;
                      group.totalAmountDzd =
                        Math.round((group.totalAmountDzd + order.amount_dzd) * 100) / 100;
                    }
                    if (order.payment_status === 'paid') {
                      group.paidCount += 1;
                    } else {
                      group.unpaidCount += 1;
                      if (order.amount_dzd !== null) {
                        group.unpaidAmountDzd =
                          Math.round((group.unpaidAmountDzd + order.amount_dzd) * 100) / 100;
                      }
                    }
                    if (orderTime > group.latestTime) {
                      group.latestTime = orderTime;
                    }
                    if (!group.company_admin_notes && order.company_admin_notes) {
                      group.company_admin_notes = order.company_admin_notes;
                    }
                  }

                  const groups = Array.from(map.values());
                  for (const g of groups) {
                    g.orders.sort((a, b) => {
                      const aTime = new Date(a.delivered_at || a.created_at).getTime() || 0;
                      const bTime = new Date(b.delivered_at || b.created_at).getTime() || 0;
                      if (bTime !== aTime) return bTime - aTime;
                      return (
                        (new Date(b.created_at).getTime() || 0) -
                        (new Date(a.created_at).getTime() || 0)
                      );
                    });
                  }
                  groups.sort((a, b) => b.latestTime - a.latestTime);
                  return groups;
                })();

                return (
                <div className="space-y-6">
                  {activeMaintenanceOrders.length > 0 && (
                    <div className="space-y-3">
                      {activeMaintenanceOrders.map((order) => {
                    const idx = ORDER_STATUS_SEQUENCE.indexOf(order.status);
                    const nextStatus =
                      idx < ORDER_STATUS_SEQUENCE.length - 1 ? ORDER_STATUS_SEQUENCE[idx + 1] : null;
                    const prevStatus = idx > 0 ? ORDER_STATUS_SEQUENCE[idx - 1] : null;
                    const isAssignmentLocked = [
                      'in_maintenance',
                      'maintenance_completed',
                      'delivered',
                    ].includes(order.status);

                    return (
                      <div
                        key={order.id}
                        className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-4"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 pb-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2.5">
                              <span className="font-mono-tabular text-base font-bold text-white">
                                {order.serial_number}
                              </span>
                              <StatusLabel status={order.status} lang={lang} />
                              {order.is_disabled === 1 && (
                                <span className="inline-flex items-center rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                                  {lang === 'ar' ? 'معطل' : 'Désactivé'}
                                </span>
                              )}
                            </div>
                            <div className="text-sm font-semibold text-zinc-200 mt-1">
                              <BidiText text={order.company_name} /> ·{' '}
                              <span className="text-xs font-normal text-zinc-400">
                                {order.company_type === 'public'
                                  ? t.companyTypePublic
                                  : t.companyTypePrivate}{' '}
                                · {getWilayaName(order.wilaya_code)}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-3">
                            <PaymentStatusText status={order.payment_status} lang={lang} />
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedOrder(order);
                              }}
                              className="rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-white hover:bg-zinc-800 min-h-[40px]"
                            >
                              {lang === 'ar' ? 'التفاصيل والدفع والسجل' : 'Détails & Paiement'}
                            </button>
                          </div>
                        </div>

                        <WorkflowStageRail
                          lang={lang}
                          compact
                          className="rounded-xl border border-zinc-800/70 bg-zinc-950/60 px-3.5 py-2.5"
                          steps={ORDER_STATUS_SEQUENCE.map((st, stIdx) => ({
                            id: st,
                            labelAr: STATUS_LABELS[st].ar,
                            labelFr: STATUS_LABELS[st].fr,
                            state: stIdx < idx ? 'completed' : stIdx === idx ? 'active' : 'pending',
                          }))}
                        />

                        {order.company_admin_notes && (
                          <div className="rounded-xl border border-amber-800/60 bg-amber-950/30 px-3.5 py-2.5 space-y-1">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
                                <Lock className="h-3.5 w-3.5 shrink-0" />
                                <span>
                                  {lang === 'ar'
                                    ? 'ملاحظة سرّية عن المؤسسة (للإدارة فقط)'
                                    : 'Note secrète sur l’entreprise (Admin)'}
                                </span>
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  openInternalNotesModal({
                                    id: order.company_id,
                                    name: order.company_name,
                                    admin_internal_notes: order.company_admin_notes,
                                  })
                                }
                                className="text-[11px] font-semibold text-amber-300 hover:underline whitespace-nowrap"
                              >
                                {lang === 'ar' ? 'تعديل' : 'Modifier'}
                              </button>
                            </div>
                            <p className="text-xs text-zinc-200 whitespace-pre-wrap break-words leading-relaxed">
                              <BidiText text={order.company_admin_notes} multiline />
                            </p>
                          </div>
                        )}

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                          <div className="rounded-xl border border-zinc-800/80 bg-zinc-950 p-3">
                            <div className="text-zinc-500">{t.approxCount}</div>
                            <div className="font-mono-tabular text-base font-bold text-white mt-0.5">
                              {order.approximate_count}
                            </div>
                          </div>
                          <div className="rounded-xl border border-zinc-800/80 bg-zinc-950 p-3 flex flex-col justify-between">
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="text-zinc-500">{t.actualCount}</span>
                              {order.actual_count !== null && order.payment_status === 'paid' && (
                                <span
                                  title={
                                    lang === 'ar'
                                      ? 'مقفل بعد تأكيد الدفع'
                                      : 'Verrouillé après paiement'
                                  }
                                  className="inline-flex items-center gap-1 text-[10px] text-zinc-500"
                                >
                                  <Lock className="h-3 w-3 shrink-0" />
                                </span>
                              )}
                            </div>
                            <div className="font-mono-tabular text-base font-bold text-emerald-400 mt-0.5">
                              {order.actual_count ?? '—'}
                            </div>
                          </div>

                          {/* Assign Employee */}
                          <div className="rounded-xl border border-zinc-800/80 bg-zinc-950 p-2.5">
                            <label className="text-[11px] text-zinc-500 mb-1 flex items-center justify-between gap-1">
                              <span>{t.assignedWorker}</span>
                              {isAssignmentLocked && (
                                <Lock
                                  className="h-3 w-3 text-amber-400 shrink-0"
                                  aria-label={lang === 'ar' ? 'مقفل' : 'Verrouillé'}
                                />
                              )}
                            </label>
                            {(() => {
                              const selectedEmp = order.assigned_employee_id
                                ? employeeOptions.find((e) => e.id === order.assigned_employee_id)
                                : undefined;
                              const empDisplayName = selectedEmp
                                ? `${selectedEmp.full_name}${selectedEmp.is_active === 0 ? ' (معطل)' : ''}`
                                : order.assigned_employee_name ||
                                  (lang === 'ar' ? '— غير مسند —' : '— Non assigné —');
                              const len = empDisplayName.trim().length;
                              const fitTextClass =
                                len <= 8
                                  ? 'text-sm'
                                  : len <= 12
                                  ? 'text-xs'
                                  : len <= 16
                                  ? 'text-[11px]'
                                  : len <= 22
                                  ? 'text-[10px]'
                                  : 'text-[9.5px] leading-tight whitespace-normal break-words';
                              return (
                                <div
                                  className={`relative flex items-center justify-between gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 min-h-[38px] ${
                                    isAssignmentLocked ? 'opacity-60' : ''
                                  }`}
                                >
                                  <span
                                    className={`flex-1 min-w-0 font-semibold text-white leading-snug ${fitTextClass}`}
                                  >
                                    {empDisplayName}
                                  </span>
                                  <ChevronsUpDown className="h-3.5 w-3.5 text-zinc-400 shrink-0 pointer-events-none" />
                                  <select
                                    dir="auto"
                                    value={order.assigned_employee_id || ''}
                                    disabled={isAssignmentLocked}
                                    aria-label={t.assignedWorker}
                                    onChange={(e) => {
                                      if (isAssignmentLocked) return;
                                      handleAssignOrder(order.id, {
                                        assignedEmployeeId: e.target.value || null,
                                      });
                                    }}
                                    className="opacity-0 absolute inset-0 w-full h-full cursor-pointer disabled:cursor-not-allowed"
                                  >
                                    <option value="">
                                      {lang === 'ar' ? '— غير مسند —' : '— Non assigné —'}
                                    </option>
                                    {employeeOptions.map((emp) => (
                                      <option key={emp.id} value={emp.id}>
                                        {emp.full_name} {emp.is_active === 0 ? '(معطل)' : ''}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              );
                            })()}
                          </div>

                          {/* Dynamic Truck Selector from Trucks tab (Visible ONLY in Admin!) */}
                          <div className="rounded-xl border border-zinc-800/80 bg-zinc-950 p-2.5">
                            <label className="text-[11px] text-zinc-500 mb-1 flex items-center justify-between gap-1">
                              <span className="flex items-center gap-1">
                                <Truck className="h-3 w-3 text-red-500" />
                                <span>{t.truckLabel}</span>
                              </span>
                              {isAssignmentLocked && (
                                <Lock
                                  className="h-3 w-3 text-amber-400 shrink-0"
                                  aria-label={lang === 'ar' ? 'مقفل' : 'Verrouillé'}
                                />
                              )}
                            </label>
                            <select
                              value={order.truck_number || ''}
                              disabled={isAssignmentLocked}
                              onChange={(e) => {
                                if (isAssignmentLocked) return;
                                handleAssignOrder(order.id, {
                                  truckNumber: e.target.value || null,
                                });
                              }}
                              className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2 py-1.5 text-xs font-mono-tabular text-white disabled:opacity-60 disabled:cursor-not-allowed"
                            >
                              <option value="">
                                {truckOptions.length === 0
                                  ? lang === 'ar'
                                    ? '— لا توجد شاحنات مضافة —'
                                    : '— Aucun camion —'
                                  : lang === 'ar'
                                  ? 'اختر الشاحنة'
                                  : 'Choisir'}
                              </option>
                              {order.truck_number &&
                                !truckOptions.some((tr) => tr.truck_number === order.truck_number) && (
                                  <option value={order.truck_number}>{order.truck_number}</option>
                                )}
                              {truckOptions.map((tr) => (
                                <option key={tr.id} value={tr.truck_number}>
                                  {tr.truck_number} — {tr.brand} {tr.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        {isAssignmentLocked && (
                          <p className="text-[11px] text-amber-400/90 flex items-center gap-1.5">
                            <Lock className="h-3 w-3 shrink-0" />
                            <span>
                              {lang === 'ar'
                                ? 'تم قفل تغيير رقم الشاحنة والعامل المكلف بعد الوصول إلى حالة «تتم الصيانة».'
                                : 'Camion et employé verrouillés depuis le statut « En maintenance ».'}
                            </span>
                          </p>
                        )}

                        {/* Status Step Controls + Maintenance Report + Undo + Disable Toggle + Delete */}
                        <div className="flex flex-wrap items-center gap-2.5 pt-1">
                          {nextStatus && order.is_disabled !== 1 && (
                            <button
                              type="button"
                              onClick={() => handleOrderStatusChange(order, nextStatus)}
                              className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700 min-h-[40px]"
                            >
                              {lang === 'ar' ? 'تحديث إلى:' : 'Passer à :'}{' '}
                              {STATUS_LABELS[nextStatus][lang]}
                            </button>
                          )}
                          {['in_maintenance', 'maintenance_completed', 'delivered'].includes(order.status) &&
                            order.payment_status !== 'paid' &&
                            order.is_disabled !== 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setActiveReportModal({
                                  order,
                                  mode: order.maintenance_report ? 'preview' : 'form',
                                })
                              }
                              className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold min-h-[40px] transition-colors ${
                                order.maintenance_report?.status === 'sent'
                                  ? 'border-emerald-600/60 bg-emerald-600/15 text-emerald-300 hover:bg-emerald-600/25'
                                  : order.maintenance_report
                                  ? 'border-red-600/60 bg-red-600/15 text-red-300 hover:bg-red-600/25'
                                  : 'border-zinc-700 bg-zinc-900 text-white hover:border-red-600 hover:bg-zinc-800'
                              }`}
                            >
                              {order.maintenance_report?.status === 'sent' ? (
                                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                              ) : order.maintenance_report ? (
                                <Eye className="h-3.5 w-3.5 text-red-400 shrink-0" />
                              ) : (
                                <FileText className="h-3.5 w-3.5 text-red-500 shrink-0" />
                              )}
                              <span>
                                {order.maintenance_report
                                  ? lang === 'ar'
                                    ? 'معاينة التقرير'
                                    : 'Aperçu du rapport'
                                  : lang === 'ar'
                                  ? 'تقرير الصيانة'
                                  : 'Rapport de maintenance'}
                              </span>
                            </button>
                          )}
                          {order.status === 'delivered' && order.is_disabled !== 1 && (
                            <button
                              type="button"
                              onClick={() => setActiveInvoiceOrder(order)}
                              className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold min-h-[40px] transition-colors ${
                                order.invoice?.status === 'sent'
                                  ? 'border-emerald-600/60 bg-emerald-600/15 text-emerald-300 hover:bg-emerald-600/25'
                                  : order.invoice
                                  ? 'border-red-600/60 bg-red-600/15 text-red-300 hover:bg-red-600/25'
                                  : 'border-zinc-700 bg-zinc-900 text-white hover:border-red-600 hover:bg-zinc-800'
                              }`}
                            >
                              {order.invoice?.status === 'sent' ? (
                                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                              ) : (
                                <Receipt className="h-3.5 w-3.5 text-red-500 shrink-0" />
                              )}
                              <span>
                                {order.invoice?.status === 'sent'
                                  ? lang === 'ar'
                                    ? 'الفاتورة (مرسلة)'
                                    : 'Facture (envoyée)'
                                  : order.invoice
                                  ? lang === 'ar'
                                    ? 'الفاتورة (مسودة)'
                                    : 'Facture (brouillon)'
                                  : lang === 'ar'
                                  ? 'الفاتورة'
                                  : 'Facture'}
                              </span>
                            </button>
                          )}
                          {prevStatus && order.is_disabled !== 1 && (
                            order.status === 'delivered' && order.payment_status === 'paid' ? (
                              <button
                                type="button"
                                disabled
                                title={
                                  lang === 'ar'
                                    ? 'لا يمكن التراجع عن التسليم لطلب مدفوع — ألغِ الدفع أولاً'
                                    : 'Impossible d’annuler la livraison d’une commande payée — annulez d’abord le paiement'
                                }
                                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/50 px-3.5 py-2 text-xs font-medium text-zinc-500 cursor-not-allowed min-h-[40px]"
                              >
                                <Lock className="h-3.5 w-3.5 text-zinc-500" />
                                <span>
                                  {lang === 'ar' ? 'التراجع مقفل (مدفوع)' : 'Annulation verrouillée'}
                                </span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  handleOrderStatusChange(order, prevStatus, { isUndo: true })
                                }
                                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-300 hover:text-white min-h-[40px]"
                              >
                                <RotateCcw className="h-3.5 w-3.5 text-amber-400" />
                                <span>
                                  {t.undoStep} ({STATUS_LABELS[prevStatus][lang]})
                                </span>
                              </button>
                            )
                          )}
                          <button
                            type="button"
                            onClick={() => handleToggleOrderDisabled(order)}
                            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold min-h-[40px] transition-colors ${
                              order.is_disabled === 1
                                ? 'border-emerald-600/50 bg-emerald-600/15 text-emerald-300 hover:bg-emerald-600/25'
                                : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-white'
                            }`}
                          >
                            <span>
                              {order.is_disabled === 1
                                ? lang === 'ar'
                                  ? 'تفعيل الطلب'
                                  : 'Activer la commande'
                                : lang === 'ar'
                                ? 'تعطيل الطلب'
                                : 'Désactiver'}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              openDeletePrompt(
                                'order',
                                order.id,
                                `${order.serial_number} · ${order.company_name}`
                              )
                            }
                            className="inline-flex items-center gap-1.5 rounded-xl border border-red-600/50 bg-red-600/10 px-3 py-2 text-xs font-semibold text-red-400 hover:bg-red-600/20 min-h-[40px] transition-colors"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>{lang === 'ar' ? 'حذف' : 'Supprimer'}</span>
                          </button>
                          {order.amount_dzd !== null && (
                            <span className="ms-auto font-mono-tabular text-xs font-bold text-white">
                              {order.amount_dzd.toLocaleString()} {t.dzd}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                    </div>
                  )}

                  {/* Grouped Delivered Maintenance Boxes (One Unified Box per Company) */}
                  {deliveredMaintGroups.length > 0 && (
                    <div className="space-y-4">
                      {activeMaintenanceOrders.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800/80">
                          <div className="inline-flex items-center gap-2 text-xs sm:text-sm font-bold text-emerald-400">
                            <PackageCheck className="h-4 w-4 shrink-0" />
                            <span>
                              {lang === 'ar'
                                ? 'عمليات الصيانة المُسلّمة (مجمّعة حسب كل مؤسسة)'
                                : 'Maintenances livrées (regroupées par entreprise)'}
                            </span>
                          </div>
                          <span className="text-xs text-zinc-400 font-mono-tabular">
                            {lang === 'ar'
                              ? `${deliveredMaintGroups.length} مؤسسة · ${deliveredMaintenanceOrders.length} عملية مُسلّمة`
                              : `${deliveredMaintGroups.length} entreprise(s) · ${deliveredMaintenanceOrders.length} livrée(s)`}
                          </span>
                        </div>
                      )}

                      <div className="space-y-4">
                        {deliveredMaintGroups.map((group) => (
                          <article
                            key={`delivered-maint-${group.company_id}`}
                            className={`rounded-2xl border bg-[#121216] p-5 sm:p-6 space-y-4 ${
                              group.unpaidCount > 0 ? 'border-amber-500/40' : 'border-zinc-800'
                            }`}
                          >
                            {/* Unified Company Header */}
                            <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 border-b border-zinc-800 pb-4">
                              <div className="space-y-1.5 min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <Building2 className="h-4 w-4 text-red-500 shrink-0" />
                                  <h3 className="text-base sm:text-lg font-bold text-white truncate">
                                    <BidiText text={group.company_name} />
                                  </h3>
                                  <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                                    <PackageCheck className="h-3 w-3 shrink-0" />
                                    <span>
                                      {lang === 'ar'
                                        ? group.orders.length === 1
                                          ? 'عملية صيانة مُسلّمة'
                                          : `${group.orders.length} عمليات صيانة مُسلّمة`
                                        : `${group.orders.length} maintenance(s) livrée(s)`}
                                    </span>
                                  </span>
                                  {group.unpaidCount > 0 ? (
                                    <span className="inline-flex items-center rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                                      {lang === 'ar'
                                        ? `${group.unpaidCount} غير مدفوعة`
                                        : `${group.unpaidCount} impayée(s)`}
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                                      {lang === 'ar' ? 'جميع العمليات مدفوعة' : 'Toutes payées'}
                                    </span>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
                                  <span>
                                    {group.company_type === 'public'
                                      ? t.companyTypePublic
                                      : t.companyTypePrivate}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>{getWilayaName(group.wilaya_code)}</span>
                                  {group.company_phone && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="font-mono-tabular" dir="ltr">
                                        {group.company_phone}
                                      </span>
                                    </>
                                  )}
                                  {group.company_address && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>
                                        <BidiText text={group.company_address} />
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>

                              <div className="text-end shrink-0">
                                <div className="text-[11px] text-zinc-400">
                                  {lang === 'ar'
                                    ? `إجمالي القارورات: ${group.totalCylinders}`
                                    : `Total extincteurs : ${group.totalCylinders}`}
                                </div>
                                {group.hasAnyAmount && (
                                  <div className="font-mono-tabular text-base sm:text-lg font-bold text-white">
                                    {group.totalAmountDzd.toLocaleString()} {t.dzd}
                                  </div>
                                )}
                                {group.unpaidCount > 0 && group.unpaidAmountDzd > 0 && group.orders.length > 1 && (
                                  <div className="text-[11px] font-semibold text-amber-400 font-mono-tabular">
                                    {lang === 'ar' ? 'المتبقي غير مدفوع:' : 'Reste impayé :'}{' '}
                                    {group.unpaidAmountDzd.toLocaleString()} {t.dzd}
                                  </div>
                                )}
                              </div>
                            </div>

                            {/* Confidential Admin Internal Note (Shown Once for the Company) */}
                            {group.company_admin_notes && (
                              <div className="rounded-xl border border-amber-800/60 bg-amber-950/30 px-3.5 py-2.5 space-y-1">
                                <div className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
                                    <Lock className="h-3.5 w-3.5 shrink-0" />
                                    <span>
                                      {lang === 'ar'
                                        ? 'ملاحظة سرّية عن المؤسسة (للإدارة فقط)'
                                        : 'Note secrète sur l’entreprise (Admin)'}
                                    </span>
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openInternalNotesModal({
                                        id: group.company_id,
                                        name: group.company_name,
                                        admin_internal_notes: group.company_admin_notes ?? null,
                                      })
                                    }
                                    className="text-[11px] font-semibold text-amber-300 hover:underline whitespace-nowrap"
                                  >
                                    {lang === 'ar' ? 'تعديل' : 'Modifier'}
                                  </button>
                                </div>
                                <p className="text-xs text-zinc-200 whitespace-pre-wrap break-words leading-relaxed">
                                  <BidiText text={group.company_admin_notes} multiline />
                                </p>
                              </div>
                            )}

                            {/* Stacked Individual Delivered Maintenance Operations */}
                            <div className="space-y-3">
                              {group.orders.map((order, orderIndex) => {
                                const isPaid = order.payment_status === 'paid';
                                const isDisabled = order.is_disabled === 1;
                                const opNumber = group.orders.length - orderIndex;
                                const idx = ORDER_STATUS_SEQUENCE.indexOf(order.status);
                                const prevStatus = idx > 0 ? ORDER_STATUS_SEQUENCE[idx - 1] : null;

                                return (
                                  <div
                                    key={order.id}
                                    className={`rounded-xl border p-4 space-y-3 ${
                                      isPaid
                                        ? 'border-zinc-800/90 bg-zinc-950/65'
                                        : 'border-amber-500/35 bg-zinc-950/90'
                                    }`}
                                  >
                                    {/* Operation Header Row */}
                                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 pb-3">
                                      <div className="flex flex-wrap items-center gap-2 text-xs">
                                        {group.orders.length > 1 && (
                                          <span className="inline-flex items-center rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] font-bold text-zinc-200">
                                            {lang === 'ar' ? `صيانة #${opNumber}` : `Maint. #${opNumber}`}
                                          </span>
                                        )}
                                        <span className="font-mono-tabular font-bold text-white text-sm">
                                          {order.serial_number}
                                        </span>
                                        <StatusLabel status={order.status} lang={lang} />
                                        <span className="font-mono-tabular text-zinc-400">
                                          ({formatOrderDateTimeDmy(order.delivered_at || order.created_at)})
                                        </span>
                                        {isDisabled && (
                                          <span className="inline-flex items-center rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                                            {lang === 'ar' ? 'معطل' : 'Désactivé'}
                                          </span>
                                        )}
                                      </div>

                                      <div className="flex flex-wrap items-center gap-3">
                                        <PaymentStatusText status={order.payment_status} lang={lang} />
                                        <span
                                          className={`font-mono-tabular text-sm sm:text-base font-bold ${
                                            order.amount_dzd !== null ? 'text-white' : 'text-zinc-500'
                                          }`}
                                        >
                                          {order.amount_dzd !== null
                                            ? `${order.amount_dzd.toLocaleString()} ${t.dzd}`
                                            : lang === 'ar'
                                            ? 'لم يُحدد المبلغ'
                                            : 'Montant non défini'}
                                        </span>
                                      </div>
                                    </div>

                                    {/* Compact Read-Only Operational Metrics (Locked After Delivery) */}
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                                      <div className="rounded-lg border border-zinc-800/70 bg-zinc-900/50 px-3 py-2">
                                        <div className="text-[11px] text-zinc-500">{t.approxCount}</div>
                                        <div className="font-mono-tabular text-sm font-bold text-white mt-0.5">
                                          {order.approximate_count}
                                        </div>
                                      </div>
                                      <div className="rounded-lg border border-zinc-800/70 bg-zinc-900/50 px-3 py-2">
                                        <div className="flex items-center justify-between gap-1 text-[11px] text-zinc-500">
                                          <span>{t.actualCount}</span>
                                          {order.actual_count !== null && isPaid && (
                                            <Lock className="h-3 w-3 text-zinc-500 shrink-0" />
                                          )}
                                        </div>
                                        <div className="font-mono-tabular text-sm font-bold text-emerald-400 mt-0.5">
                                          {order.actual_count ?? '—'}
                                        </div>
                                      </div>
                                      <div className="rounded-lg border border-zinc-800/70 bg-zinc-900/50 px-3 py-2">
                                        <div className="text-[11px] text-zinc-500">{t.assignedWorker}</div>
                                        <div className="text-xs font-semibold text-zinc-200 mt-1 truncate">
                                          <BidiText text={order.assigned_employee_name} fallback="—" />
                                        </div>
                                      </div>
                                      <div className="rounded-lg border border-zinc-800/70 bg-zinc-900/50 px-3 py-2">
                                        <div className="flex items-center gap-1 text-[11px] text-zinc-500">
                                          <Truck className="h-3 w-3 text-red-500 shrink-0" />
                                          <span>{t.truckLabel}</span>
                                        </div>
                                        <div className="font-mono-tabular text-xs font-semibold text-zinc-200 mt-1 truncate">
                                          {order.truck_number || '—'}
                                        </div>
                                      </div>
                                    </div>

                                    {/* Per-Operation Independent Payment & Action Controls */}
                                    <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-zinc-800/70">
                                      <div className="flex flex-wrap items-center gap-2">
                                        {!isPaid && !isDisabled && (
                                          order.invoice?.status === 'sent' ? (
                                            <button
                                              type="button"
                                              onClick={() => setConfirmCollectOrder(order)}
                                              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors min-h-[38px] whitespace-nowrap"
                                            >
                                              <DollarSign className="h-3.5 w-3.5 shrink-0" />
                                              <span>
                                                {lang === 'ar'
                                                  ? 'تأكيد الدفع'
                                                  : 'Confirmer paiement'}
                                              </span>
                                            </button>
                                          ) : (
                                            <button
                                              type="button"
                                              disabled
                                              title={
                                                lang === 'ar'
                                                  ? 'لا يمكن تأكيد الدفع قبل إنشاء الفاتورة الرسمية وإرسالها للمؤسسة'
                                                  : 'Envoyez d’abord la facture officielle avant de confirmer le paiement'
                                              }
                                              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/50 px-3.5 py-2 text-xs font-medium text-zinc-500 cursor-not-allowed min-h-[38px] whitespace-nowrap"
                                            >
                                              <Lock className="h-3.5 w-3.5 shrink-0" />
                                              <span>
                                                {lang === 'ar'
                                                  ? 'تأكيد الدفع (أرسل الفاتورة أولاً)'
                                                  : 'Paiement (envoyez facture)'}
                                              </span>
                                            </button>
                                          )
                                        )}

                                        {isPaid && (
                                          <div className="flex flex-wrap items-center gap-2">
                                            {order.payment_confirmed_at && (
                                              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400 font-mono-tabular">
                                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                                                <span>
                                                  {lang === 'ar' ? 'تأكيد الدفع:' : 'Payée le :'}{' '}
                                                  {formatOrderDateTimeDmy(order.payment_confirmed_at)}
                                                </span>
                                              </span>
                                            )}
                                            {!isDisabled && (
                                              <button
                                                type="button"
                                                onClick={() => {
                                                  setRevertPaymentModalOrder(order);
                                                  setRevertPaymentReason('');
                                                  setRevertPaymentError(null);
                                                }}
                                                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/50 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-300 hover:bg-amber-600 hover:text-white transition-colors min-h-[38px] whitespace-nowrap"
                                              >
                                                <RotateCcw className="h-3.5 w-3.5 shrink-0" />
                                                <span>{lang === 'ar' ? 'إلغاء الدفع' : 'Annuler paiement'}</span>
                                              </button>
                                            )}
                                          </div>
                                        )}
                                      </div>

                                      <div className="flex flex-wrap items-center gap-2">
                                        {!isPaid && !isDisabled && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setActiveReportModal({
                                                order,
                                                mode: order.maintenance_report ? 'preview' : 'form',
                                              })
                                            }
                                            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold min-h-[38px] transition-colors ${
                                              order.maintenance_report?.status === 'sent'
                                                ? 'border-emerald-600/60 bg-emerald-600/15 text-emerald-300 hover:bg-emerald-600/25'
                                                : order.maintenance_report
                                                ? 'border-red-600/60 bg-red-600/15 text-red-300 hover:bg-red-600/25'
                                                : 'border-zinc-700 bg-zinc-900 text-white hover:border-red-600 hover:bg-zinc-800'
                                            }`}
                                          >
                                            {order.maintenance_report?.status === 'sent' ? (
                                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                                            ) : order.maintenance_report ? (
                                              <Eye className="h-3.5 w-3.5 text-red-400 shrink-0" />
                                            ) : (
                                              <FileText className="h-3.5 w-3.5 text-red-500 shrink-0" />
                                            )}
                                            <span>
                                              {order.maintenance_report
                                                ? lang === 'ar'
                                                  ? 'معاينة التقرير'
                                                  : 'Aperçu du rapport'
                                                : lang === 'ar'
                                                ? 'تقرير الصيانة'
                                                : 'Rapport'}
                                            </span>
                                          </button>
                                        )}

                                        {!isDisabled && (
                                          <button
                                            type="button"
                                            onClick={() => setActiveInvoiceOrder(order)}
                                            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold min-h-[38px] transition-colors ${
                                              order.invoice?.status === 'sent'
                                                ? 'border-emerald-600/60 bg-emerald-600/15 text-emerald-300 hover:bg-emerald-600/25'
                                                : order.invoice
                                                ? 'border-red-600/60 bg-red-600/15 text-red-300 hover:bg-red-600/25'
                                                : 'border-zinc-700 bg-zinc-900 text-white hover:border-red-600 hover:bg-zinc-800'
                                            }`}
                                          >
                                            {order.invoice?.status === 'sent' ? (
                                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                                            ) : (
                                              <Receipt className="h-3.5 w-3.5 text-red-500 shrink-0" />
                                            )}
                                            <span>
                                              {order.invoice?.status === 'sent'
                                                ? lang === 'ar'
                                                  ? 'الفاتورة (مرسلة)'
                                                  : 'Facture (envoyée)'
                                                : order.invoice
                                                ? lang === 'ar'
                                                  ? 'الفاتورة (مسودة)'
                                                  : 'Facture (brouillon)'
                                                : lang === 'ar'
                                                ? 'الفاتورة'
                                                : 'Facture'}
                                            </span>
                                          </button>
                                        )}

                                        <button
                                          type="button"
                                          onClick={() => {
                                            setSelectedOrder(order);
                                          }}
                                          className="rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-white hover:bg-zinc-800 min-h-[38px] whitespace-nowrap"
                                        >
                                          {lang === 'ar' ? 'التفاصيل والسجل' : 'Détails & Journal'}
                                        </button>

                                        {prevStatus && !isDisabled && (
                                          isPaid ? (
                                            <span
                                              title={
                                                lang === 'ar'
                                                  ? 'لا يمكن التراجع عن التسليم لطلب مدفوع — ألغِ الدفع أولاً'
                                                  : 'Impossible d’annuler la livraison d’une commande payée'
                                              }
                                              className="inline-flex items-center gap-1 rounded-xl border border-zinc-800 bg-zinc-900/50 px-3 py-2 text-xs font-medium text-zinc-500 min-h-[38px]"
                                            >
                                              <Lock className="h-3.5 w-3.5 shrink-0" />
                                              <span>{lang === 'ar' ? 'مقفل' : 'Verrouillée'}</span>
                                            </span>
                                          ) : (
                                            <button
                                              type="button"
                                              onClick={() =>
                                                handleOrderStatusChange(order, prevStatus, {
                                                  isUndo: true,
                                                })
                                              }
                                              className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-300 hover:text-white min-h-[38px]"
                                            >
                                              <RotateCcw className="h-3.5 w-3.5 text-amber-400" />
                                              <span>{t.undoStep}</span>
                                            </button>
                                          )
                                        )}

                                        <button
                                          type="button"
                                          onClick={() => handleToggleOrderDisabled(order)}
                                          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold min-h-[38px] transition-colors ${
                                            isDisabled
                                              ? 'border-emerald-600/50 bg-emerald-600/15 text-emerald-300 hover:bg-emerald-600/25'
                                              : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800 hover:text-white'
                                          }`}
                                        >
                                          <span>
                                            {isDisabled
                                              ? lang === 'ar'
                                                ? 'تفعيل'
                                                : 'Activer'
                                              : lang === 'ar'
                                              ? 'تعطيل'
                                              : 'Désactiver'}
                                          </span>
                                        </button>

                                        <button
                                          type="button"
                                          onClick={() =>
                                            openDeletePrompt(
                                              'order',
                                              order.id,
                                              `${order.serial_number} · ${order.company_name}`
                                            )
                                          }
                                          className="inline-flex items-center gap-1.5 rounded-xl border border-red-600/50 bg-red-600/10 px-3 py-2 text-xs font-semibold text-red-400 hover:bg-red-600/20 min-h-[38px] transition-colors"
                                        >
                                          <Trash2 className="h-3.5 w-3.5" />
                                          <span>{lang === 'ar' ? 'حذف' : 'Supprimer'}</span>
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </article>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
                );
              })()}

              <PaginationControls
                pagination={ordPagination}
                onPageChange={setOrdPage}
                onPageSizeChange={(nextSize) => {
                  setOrdPageSize(nextSize);
                  setOrdPage(1);
                }}
                lang={lang}
              />
            </div>
          )}

          {/* TAB 4: COMPANIES */}
          {tab === 'companies' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="font-display text-2xl font-bold text-white">
                  {lang === 'ar' ? 'المؤسسات المتعاقدة' : 'Entreprises clientes'}
                </h1>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setShowCompaniesList((prev) => !prev)}
                    className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs sm:text-sm font-semibold transition-colors min-h-[44px] ${
                      showCompaniesList
                        ? 'border-zinc-700 bg-zinc-900 text-white hover:bg-zinc-800'
                        : 'border-zinc-700 bg-[#121216] text-zinc-100 hover:border-red-600/60 hover:text-white'
                    }`}
                  >
                    {showCompaniesList ? (
                      <>
                        <EyeOff className="h-4 w-4 text-amber-400 shrink-0" />
                        <span>{lang === 'ar' ? 'إخفاء المؤسسات' : 'Masquer les entreprises'}</span>
                      </>
                    ) : (
                      <>
                        <Eye className="h-4 w-4 text-red-500 shrink-0" />
                        <span>{lang === 'ar' ? 'إظهار المؤسسات' : 'Afficher les entreprises'}</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNcType('');
                      setNcError(null);
                      setShowAddCompany(true);
                    }}
                    className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-red-700 min-h-[44px]"
                  >
                    <Plus className="h-4 w-4" />
                    <span>{lang === 'ar' ? 'إضافة مؤسسة جديدة' : 'Ajouter une entreprise'}</span>
                  </button>
                </div>
              </div>

              {showCompaniesList && (
                <>
                  {companies.length === 0 ? (
                <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-8 text-center text-sm text-zinc-400">
                  {lang === 'ar' ? 'لا توجد مؤسسات مفعلة بعد.' : 'Aucune entreprise approuvée.'}
                </div>
              ) : (
                <div className="see-stagger-grid grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                  {companies.map((c) => {
                    const activePanel = companyCardPanel[c.id] ?? null;
                    const showCredentials = activePanel === 'credentials';
                    const showInfo = activePanel === 'info';

                    return (
                      <div
                        key={c.id}
                        className="see-card-lift rounded-2xl border border-zinc-800 bg-[#121216] p-4 sm:p-5 space-y-3"
                      >
                        <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-3">
                          <div className="min-w-0">
                            <h3 className="text-base font-bold text-white break-words">
                              <BidiText text={c.name} />
                            </h3>
                            <p className="text-xs text-zinc-400 mt-0.5">
                              {c.company_type === 'public' ? t.companyTypePublic : t.companyTypePrivate}
                              {' · '}
                              {getWilayaName(c.wilaya_code)}
                            </p>
                          </div>
                          <span
                            className={`text-xs font-semibold shrink-0 ${
                              c.account_is_active === 1 ? 'text-emerald-400' : 'text-red-400'
                            }`}
                          >
                            {c.account_is_active === 1
                              ? lang === 'ar'
                                ? 'فعال'
                                : 'Actif'
                              : lang === 'ar'
                              ? 'معطل'
                              : 'Désactivé'}
                          </span>
                        </div>

                        {/* Compact 4-Button Primary Bar: Call, Email (compact auto-fit), Credentials Toggle, Info Toggle */}
                        <div className="space-y-2">
                          <div className="flex items-center gap-2">
                            {c.phone ? (
                              <a
                                href={`tel:${c.phone.replace(/\s+/g, '')}`}
                                className="see-press shrink-0 inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 active:bg-blue-800 min-h-[34px] transition-colors whitespace-nowrap"
                              >
                                <Phone className="h-3.5 w-3.5 shrink-0" />
                                <span>{lang === 'ar' ? 'الاتصال' : 'Appeler'}</span>
                              </a>
                            ) : (
                              <span className="shrink-0 inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/50 px-3 py-1.5 text-xs text-zinc-500 min-h-[34px] whitespace-nowrap">
                                <Phone className="h-3.5 w-3.5 shrink-0" />
                                <span>{lang === 'ar' ? 'الاتصال' : 'Appeler'}</span>
                              </span>
                            )}

                            <div data-email-slot="true" className="flex-1 min-w-0 flex justify-end">
                              {c.email ? (
                                <a
                                  href={`mailto:${c.email}`}
                                  title={c.email}
                                  className="see-press inline-flex items-center justify-center gap-1.5 max-w-full min-w-0 rounded-lg border border-zinc-700/90 bg-zinc-900/90 px-2 py-1 text-zinc-200 hover:border-red-600/60 hover:text-white min-h-[30px] transition-colors"
                                >
                                  <Mail className="h-3 w-3 text-red-400 shrink-0" />
                                  <FitEmailLabel email={c.email} />
                                </a>
                              ) : (
                                <span className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/50 px-2 py-1 text-[11px] text-zinc-500 min-h-[30px]">
                                  <Mail className="h-3 w-3 shrink-0" />
                                  <span>—</span>
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2">

                          <button
                            type="button"
                            aria-expanded={showCredentials}
                            onClick={() =>
                              setCompanyCardPanel((prev) => ({
                                ...prev,
                                [c.id]: prev[c.id] === 'credentials' ? null : 'credentials',
                              }))
                            }
                            className={`see-press inline-flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-[11px] sm:text-xs font-semibold transition-colors min-h-[40px] ${
                              showCredentials
                                ? 'border-red-600/70 bg-red-600/15 text-red-300'
                                : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-red-600/60 hover:text-white'
                            }`}
                          >
                            <KeyRound className="h-3.5 w-3.5 text-red-400 shrink-0" />
                            <span className="truncate">
                              {lang === 'ar'
                                ? showCredentials
                                  ? 'إخفاء بيانات الدخول'
                                  : 'اسم المستخدم وكلمة المرور'
                                : showCredentials
                                ? 'Masquer identifiants'
                                : 'Identifiant & mot de passe'}
                            </span>
                          </button>

                          <button
                            type="button"
                            aria-expanded={showInfo}
                            onClick={() =>
                              setCompanyCardPanel((prev) => ({
                                ...prev,
                                [c.id]: prev[c.id] === 'info' ? null : 'info',
                              }))
                            }
                            className={`see-press inline-flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-[11px] sm:text-xs font-semibold transition-colors min-h-[40px] ${
                              showInfo
                                ? 'border-red-600/70 bg-red-600/15 text-red-300'
                                : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:border-red-600/60 hover:text-white'
                            }`}
                          >
                            <Building2 className="h-3.5 w-3.5 text-red-400 shrink-0" />
                            <span className="truncate">
                              {lang === 'ar'
                                ? showInfo
                                  ? 'إخفاء معلومات المؤسسة'
                                  : 'إظهار معلومات المؤسسة'
                                : showInfo
                                ? 'Masquer informations'
                                : 'Afficher informations'}
                            </span>
                          </button>
                          </div>
                        </div>

                        {/* Mutually exclusive animated panels (Credentials vs Company Info) */}
                        <AnimatePresence mode="wait" initial={false}>
                        {showCredentials && (
                          <motion.div
                            key="credentials"
                            initial={{ opacity: 0, y: 8, scale: 0.985 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: -6, scale: 0.985 }}
                            transition={{ duration: 0.18, ease: SPECTRA_EASE }}
                            className="rounded-xl border border-zinc-800/80 bg-zinc-950 p-3 space-y-2 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-zinc-500">
                                {lang === 'ar' ? 'اسم المستخدم:' : 'Identifiant :'}
                              </span>
                              <span
                                dir="ltr"
                                className="credential-clear-font font-bold tracking-[0.1em] text-white select-all"
                              >
                                {c.username || '—'}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 border-t border-zinc-800/70 pt-2">
                              <span className="text-zinc-500">
                                {lang === 'ar' ? 'كلمة المرور:' : 'Mot de passe :'}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <span
                                  dir="ltr"
                                  className={`credential-clear-font font-bold ${
                                    c.user_id && revealedPasswords[c.user_id]
                                      ? 'tracking-[0.1em] text-emerald-400 select-all'
                                      : 'text-zinc-400 tracking-widest'
                                  }`}
                                >
                                  {c.user_id && revealedPasswords[c.user_id]
                                    ? revealedPasswords[c.user_id]
                                    : '••••••••'}
                                </span>
                                {c.user_id && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleToggleRevealPassword(
                                        c.user_id as string,
                                        c.name,
                                        c.username || ''
                                      )
                                    }
                                    title={
                                      revealedPasswords[c.user_id]
                                        ? lang === 'ar'
                                          ? 'إخفاء كلمة المرور'
                                          : 'Masquer'
                                        : lang === 'ar'
                                        ? 'إظهار كلمة المرور'
                                        : 'Afficher'
                                    }
                                    aria-label={
                                      revealedPasswords[c.user_id]
                                        ? lang === 'ar'
                                          ? 'إخفاء كلمة المرور'
                                          : 'Masquer'
                                        : lang === 'ar'
                                        ? 'إظهار كلمة المرور'
                                        : 'Afficher'
                                    }
                                    className="inline-flex items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 hover:border-red-600/60 hover:text-white min-h-[32px] min-w-[32px]"
                                  >
                                    {revealedPasswords[c.user_id] ? (
                                      <EyeOff className="h-3.5 w-3.5 text-amber-400" />
                                    ) : (
                                      <Eye className="h-3.5 w-3.5 text-red-500" />
                                    )}
                                  </button>
                                )}
                              </div>
                            </div>
                          </motion.div>
                        )}

                        {showInfo && (
                          <motion.div
                            key="info"
                            initial={{ opacity: 0, y: 8, scale: 0.985 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: -6, scale: 0.985 }}
                            transition={{ duration: 0.18, ease: SPECTRA_EASE }}
                            className="space-y-3 border-t border-zinc-800/80 pt-3"
                          >
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-zinc-300">
                              <div>
                                <span className="text-zinc-500">{t.managerName}: </span>
                                <BidiText text={c.manager_name} />
                              </div>
                              <div className="font-mono-tabular">
                                <span className="text-zinc-500">NIS: </span>
                                {c.nis_number || '—'}
                              </div>
                              <div className="font-mono-tabular">
                                <span className="text-zinc-500">{t.phoneLabel}: </span>
                                {c.phone}
                              </div>
                              <div className="truncate">
                                <span className="text-zinc-500">Email: </span>
                                {c.email}
                              </div>
                              <div className="sm:col-span-2">
                                <span className="text-zinc-500">{t.addressLabel}: </span>
                                <BidiText text={c.address} />
                              </div>
                              <div>
                                <span className="text-zinc-500">{lang === 'ar' ? 'الطلبات:' : 'Commandes:'} </span>
                                <span className="font-mono-tabular font-semibold">{c.total_orders ?? 0}</span>
                              </div>
                              <div>
                                <span className="text-zinc-500">{lang === 'ar' ? 'غير مدفوع:' : 'Impayé:'} </span>
                                <span className="font-mono-tabular font-semibold text-red-400">
                                  {(c.unpaid_amount_dzd ?? 0).toLocaleString()} {t.dzd}
                                </span>
                              </div>
                            </div>

                            {c.admin_internal_notes && (
                              <div className="rounded-xl border border-amber-800/60 bg-amber-950/30 p-3 space-y-1.5">
                                <div className="flex items-center justify-between gap-2 text-[11px]">
                                  <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
                                    <Lock className="h-3.5 w-3.5 shrink-0" />
                                    <span>
                                      {lang === 'ar'
                                        ? 'ملاحظة داخلية سرّية للإدارة'
                                        : 'Note interne confidentielle'}
                                    </span>
                                  </span>
                                  <div className="flex items-center gap-2 shrink-0">
                                    {c.admin_internal_notes_updated_at && (
                                      <span className="font-mono-tabular text-[10px] text-zinc-400">
                                        {formatYmdToDmy(c.admin_internal_notes_updated_at)}
                                      </span>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => openInternalNotesModal(c)}
                                      className="text-[11px] font-semibold text-amber-300 hover:underline whitespace-nowrap"
                                    >
                                      {lang === 'ar' ? 'تعديل' : 'Modifier'}
                                    </button>
                                  </div>
                                </div>
                                <p className="text-xs text-zinc-200 whitespace-pre-wrap break-words leading-relaxed line-clamp-4">
                                  <BidiText text={c.admin_internal_notes} multiline />
                                </p>
                              </div>
                            )}

                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => openEditCompanyModal(c)}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 hover:text-white min-h-[40px] whitespace-nowrap"
                              >
                                <Pencil className="h-3.5 w-3.5 text-zinc-300 shrink-0" />
                                <span>{lang === 'ar' ? 'تعديل البيانات' : 'Modifier les données'}</span>
                              </button>
                              {!c.admin_internal_notes && (
                                <button
                                  type="button"
                                  onClick={() => openInternalNotesModal(c)}
                                  className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:border-amber-500/50 hover:text-white min-h-[40px] transition-colors whitespace-nowrap"
                                >
                                  <Lock className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                                  <span>{lang === 'ar' ? 'إضافة ملاحظة سرّية' : 'Ajouter note'}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleToggleCompany(c)}
                                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium min-h-[40px] ${
                                  c.account_is_active === 1
                                    ? 'border-red-600/40 bg-red-600/10 text-red-300 hover:bg-red-600/20'
                                    : 'border-emerald-600/40 bg-emerald-600/10 text-emerald-300 hover:bg-emerald-600/20'
                                }`}
                              >
                                {c.account_is_active === 1 ? (
                                  <>
                                    <UserX className="h-3.5 w-3.5" />
                                    <span>{lang === 'ar' ? 'تعطيل الحساب' : 'Désactiver'}</span>
                                  </>
                                ) : (
                                  <>
                                    <UserCheck className="h-3.5 w-3.5" />
                                    <span>{lang === 'ar' ? 'تفعيل الحساب' : 'Activer'}</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRegenerateCompanyCredentials(c)}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:border-red-600/60 min-h-[40px]"
                              >
                                <RefreshCw className="h-3.5 w-3.5 text-red-500" />
                                <span>
                                  {lang === 'ar'
                                    ? 'إعادة توليد وإرسال بيانات الدخول'
                                    : 'Régénérer & envoyer'}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openDeletePrompt('company', c.id, c.name)}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-red-600/50 bg-red-600/10 px-3 py-2 text-xs font-semibold text-red-400 hover:bg-red-600/20 min-h-[40px] transition-colors"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                <span>{lang === 'ar' ? 'حذف' : 'Supprimer'}</span>
                              </button>
                            </div>
                          </motion.div>
                        )}
                        </AnimatePresence>
                      </div>
                    );
                  })}
                </div>
              )}

                  <PaginationControls
                    pagination={compPagination}
                    onPageChange={setCompPage}
                    onPageSizeChange={(nextSize) => {
                      setCompPageSize(nextSize);
                      setCompPage(1);
                    }}
                    lang={lang}
                  />
                </>
              )}
            </div>
          )}

          {/* TAB 5: EMPLOYEES MANAGEMENT */}
          {tab === 'employees' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-white">
                    {lang === 'ar' ? 'إدارة العمال' : 'Gestion des employés'}
                  </h1>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setShowEmployeesList((prev) => !prev)}
                    className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition-colors min-h-[44px] ${
                      showEmployeesList
                        ? 'border-zinc-700 bg-zinc-900 text-white hover:bg-zinc-800'
                        : 'border-zinc-700 bg-[#121216] text-zinc-100 hover:border-red-600/60 hover:text-white'
                    }`}
                  >
                    {showEmployeesList ? (
                      <>
                        <EyeOff className="h-4 w-4 text-amber-400 shrink-0" />
                        <span>{lang === 'ar' ? 'إخفاء العمال' : 'Masquer les employés'}</span>
                      </>
                    ) : (
                      <>
                        <Eye className="h-4 w-4 text-red-500 shrink-0" />
                        <span>{lang === 'ar' ? 'إظهار العمال' : 'Afficher les employés'}</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNewEmployeeName('');
                      setNewEmployeePhone('');
                      setNewEmployeePhoneTouched(false);
                      setNewEmployeeError(null);
                      setShowAddEmployee(true);
                    }}
                    className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700 min-h-[44px]"
                  >
                    <UserPlus className="h-4 w-4" />
                    <span>{t.addEmployeeBtn}</span>
                  </button>
                </div>
              </div>

              {/* Search Employees by Phone Number */}
              <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-4 flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="relative flex-1">
                  <Search className="h-4 w-4 text-zinc-500 absolute top-3 start-3 pointer-events-none" />
                  <input
                    type="tel"
                    inputMode="numeric"
                    dir={employeePhoneSearch.length > 0 ? 'ltr' : lang === 'ar' ? 'rtl' : 'ltr'}
                    value={employeePhoneSearch}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEmployeePhoneSearch(val);
                      if (val.trim().length > 0 && !showEmployeesList) {
                        setShowEmployeesList(true);
                      }
                    }}
                    aria-label={
                      lang === 'ar'
                        ? 'البحث عن عامل برقم الهاتف'
                        : 'Rechercher un employé par téléphone'
                    }
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 ps-9 pe-9 py-2 text-xs sm:text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[42px]"
                  />
                  {employeePhoneSearch.trim().length > 0 && (
                    <button
                      type="button"
                      onClick={() => setEmployeePhoneSearch('')}
                      aria-label={lang === 'ar' ? 'مسح البحث' : 'Effacer la recherche'}
                      className="absolute top-2 end-2 p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition-colors"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                {debouncedEmployeePhoneSearch.trim().length > 0 && (
                  <div className="text-xs text-zinc-400 shrink-0 font-mono-tabular">
                    {lang === 'ar'
                      ? `النتائج: ${empPagination.total}`
                      : `Résultats : ${empPagination.total}`}
                  </div>
                )}
              </div>

              {showEmployeesList && (
                <>
                  {employees.length === 0 ? (
                    <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-8 text-center">
                      <p className="text-sm text-zinc-400">
                        {debouncedEmployeePhoneSearch.trim().length > 0
                          ? lang === 'ar'
                            ? 'لا يوجد أي عامل مسجل يطابق رقم الهاتف المدخل.'
                            : 'Aucun employé ne correspond à ce numéro de téléphone.'
                          : lang === 'ar'
                          ? 'لم تتم إضافة أي عامل بعد. استخدم زر «إضافة عامل جديد» في الأعلى.'
                          : 'Aucun employé créé. Utilisez le bouton « Ajouter un employé » en haut.'}
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {employees.map((emp) => (
                    <div
                      key={emp.id}
                      className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-3">
                        <div className="min-w-0">
                          <h3 className="text-base font-bold text-white">
                            <BidiText text={emp.full_name} />
                          </h3>
                          <p className="text-xs text-zinc-400 mt-0.5 font-mono-tabular">
                            <span>{t.phoneLabel}: </span>
                            <span className={emp.phone ? 'text-zinc-200 font-semibold' : 'text-zinc-500'}>
                              {emp.phone || (lang === 'ar' ? 'غير مسجل' : 'Non renseigné')}
                            </span>
                          </p>
                        </div>
                        <span
                          className={`text-xs font-semibold shrink-0 ${
                            emp.is_active === 1 ? 'text-emerald-400' : 'text-red-400'
                          }`}
                        >
                          {emp.is_active === 1
                            ? lang === 'ar'
                              ? 'فعال'
                              : 'Actif'
                            : lang === 'ar'
                            ? 'معطل'
                            : 'Désactivé'}
                        </span>
                      </div>

                      <div className="rounded-xl border border-zinc-800/80 bg-zinc-950 p-3 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-zinc-500">
                            {lang === 'ar' ? 'اسم المستخدم:' : 'Identifiant :'}
                          </span>
                          <span className="font-mono-tabular font-semibold text-white select-all">
                            {emp.username}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 border-t border-zinc-800/70 pt-2">
                          <span className="text-zinc-500">
                            {lang === 'ar' ? 'كلمة المرور:' : 'Mot de passe :'}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span
                              dir="ltr"
                              className={`font-mono-tabular font-semibold ${
                                revealedPasswords[emp.id]
                                  ? 'text-emerald-400 select-all'
                                  : 'text-zinc-400 tracking-widest'
                              }`}
                            >
                              {revealedPasswords[emp.id] ? revealedPasswords[emp.id] : '••••••••'}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                handleToggleRevealPassword(emp.id, emp.full_name, emp.username)
                              }
                              title={
                                revealedPasswords[emp.id]
                                  ? lang === 'ar'
                                    ? 'إخفاء كلمة المرور'
                                    : 'Masquer'
                                  : lang === 'ar'
                                  ? 'إظهار كلمة المرور'
                                  : 'Afficher'
                              }
                              aria-label={
                                revealedPasswords[emp.id]
                                  ? lang === 'ar'
                                    ? 'إخفاء كلمة المرور'
                                    : 'Masquer'
                                  : lang === 'ar'
                                  ? 'إظهار كلمة المرور'
                                  : 'Afficher'
                              }
                              className="inline-flex items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 hover:border-red-600/60 hover:text-white min-h-[32px] min-w-[32px]"
                            >
                              {revealedPasswords[emp.id] ? (
                                <EyeOff className="h-3.5 w-3.5 text-amber-400" />
                              ) : (
                                <Eye className="h-3.5 w-3.5 text-red-500" />
                              )}
                            </button>
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-2 text-xs text-zinc-300">
                        <div>
                          <div className="text-zinc-500">{lang === 'ar' ? 'المسندة' : 'Assignées'}</div>
                          <div className="font-mono-tabular font-bold text-white">
                            {emp.total_assigned_orders}
                          </div>
                        </div>
                        <div>
                          <div className="text-zinc-500">{lang === 'ar' ? 'الجارية' : 'Actives'}</div>
                          <div className="font-mono-tabular font-bold text-amber-400">
                            {emp.active_assigned_orders}
                          </div>
                        </div>
                        <div>
                          <div className="text-zinc-500">{lang === 'ar' ? 'التغييرات' : 'Actions'}</div>
                          <div className="font-mono-tabular font-bold text-white">
                            {emp.total_actions}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-2">
                        {emp.phone && (
                          <a
                            href={`tel:${emp.phone.replace(/\s+/g, '')}`}
                            className="md:hidden inline-flex items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 active:bg-blue-800 min-h-[40px] transition-colors"
                          >
                            <Phone className="h-3.5 w-3.5 shrink-0" />
                            <span>{lang === 'ar' ? 'الإتصال' : 'Appeler'}</span>
                          </a>
                        )}

                        <button
                          type="button"
                          onClick={() => openEditEmployeeModal(emp)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 hover:text-white min-h-[40px]"
                        >
                          <Pencil className="h-3.5 w-3.5 text-zinc-300" />
                          <span>{lang === 'ar' ? 'تعديل الرقم والاسم' : 'Modifier'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleEmployee(emp)}
                          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium min-h-[40px] ${
                            emp.is_active === 1
                              ? 'border-red-600/40 bg-red-600/10 text-red-300 hover:bg-red-600/20'
                              : 'border-emerald-600/40 bg-emerald-600/10 text-emerald-300 hover:bg-emerald-600/20'
                          }`}
                        >
                          {emp.is_active === 1 ? (
                            <>
                              <UserX className="h-3.5 w-3.5" />
                              <span>{lang === 'ar' ? 'تعطيل الحساب' : 'Désactiver'}</span>
                            </>
                          ) : (
                            <>
                              <UserCheck className="h-3.5 w-3.5" />
                              <span>{lang === 'ar' ? 'تفعيل الحساب' : 'Réactiver'}</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleRegenerateEmployeePassword(emp)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 min-h-[40px]"
                        >
                          <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                          <span>{lang === 'ar' ? 'توليد كلمة مرور جديدة' : 'Nouveau MDP'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleViewEmployeeActivity(emp.id)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 min-h-[40px]"
                        >
                          <History className="h-3.5 w-3.5" />
                          <span>{lang === 'ar' ? 'النشاط' : 'Activité'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => openDeletePrompt('employee', emp.id, emp.full_name)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-red-600/50 bg-red-600/10 px-3 py-2 text-xs font-semibold text-red-400 hover:bg-red-600/20 min-h-[40px] transition-colors"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>{lang === 'ar' ? 'حذف' : 'Supprimer'}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

                  <PaginationControls
                    pagination={empPagination}
                    onPageChange={setEmpPage}
                    onPageSizeChange={(nextSize) => {
                      setEmpPageSize(nextSize);
                      setEmpPage(1);
                    }}
                    lang={lang}
                  />
                </>
              )}
            </div>
          )}

          {/* TAB: TRUCKS MANAGEMENT (Directly beneath Employees) */}
          {tab === 'trucks' && (
            <AdminTrucksTab
              lang={lang}
              lastSocketTick={lastSocketTick}
              onTrucksChanged={() => {
                void loadOptions();
              }}
              onNotifyOk={notifyOk}
              onNotifyErr={notifyErr}
            />
          )}

          {/* TAB 6: DELETED ITEMS / TRASH CENTER */}
          {tab === 'trash' && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl font-bold text-white flex items-center gap-2.5">
                    <Trash2 className="h-6 w-6 text-red-500 shrink-0" />
                    <span>{lang === 'ar' ? 'البيانات المحذوفة' : 'Données supprimées'}</span>
                  </h1>
                </div>
                <button
                  type="button"
                  onClick={() => setShowTrashItems((prev) => !prev)}
                  className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition-colors min-h-[44px] ${
                    showTrashItems
                      ? 'border-zinc-700 bg-zinc-900 text-white hover:bg-zinc-800'
                      : 'border-zinc-700 bg-[#121216] text-zinc-100 hover:border-red-600/60 hover:text-white'
                  }`}
                >
                  {showTrashItems ? (
                    <>
                      <EyeOff className="h-4 w-4 text-amber-400 shrink-0" />
                      <span>
                        {lang === 'ar'
                          ? 'إخفاء البيانات المحذوفة'
                          : 'Masquer les données supprimées'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Eye className="h-4 w-4 text-red-500 shrink-0" />
                      <span>
                        {lang === 'ar'
                          ? 'إظهار البيانات المحذوفة'
                          : 'Afficher les données supprimées'}
                      </span>
                    </>
                  )}
                </button>
              </div>

              {/* Trash Search + Entity Type Filter */}
              <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-4 flex flex-col md:flex-row md:items-center gap-3">
                <div className="relative flex-1">
                  <Search className="h-4 w-4 text-zinc-500 absolute top-3 start-3 pointer-events-none" />
                  <input
                    type="search"
                    dir={resolveSmartInputDir(trashSearch, lang)}
                    value={trashSearch}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTrashSearch(val);
                      if (val.trim().length > 0 && !showTrashItems) {
                        setShowTrashItems(true);
                      }
                    }}
                    placeholder={
                      lang === 'ar'
                        ? 'ابحث في المحذوفات بالاسم، الرقم التسلسلي، أو الهاتف...'
                        : 'Rechercher par nom, numéro de série ou téléphone...'
                    }
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 ps-9 pe-3 py-2 text-xs sm:text-sm text-white focus:border-red-600 focus:outline-none min-h-[40px]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { key: 'all', ar: 'الكل', fr: 'Tous', count: trashCounts.total },
                      { key: 'company', ar: 'مؤسسة', fr: 'Entreprise', count: trashCounts.company },
                      { key: 'order', ar: 'طلب صيانة', fr: 'Maintenance', count: trashCounts.order },
                      {
                        key: 'cylinder_order',
                        ar: 'قارورات جديدة',
                        fr: 'Extincteurs neufs',
                        count: trashCounts.cylinder_order,
                      },
                      { key: 'employee', ar: 'عامل', fr: 'Employé', count: trashCounts.employee },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setTrashTypeFilter(opt.key)}
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors min-h-[38px] ${
                        trashTypeFilter === opt.key
                          ? 'border-red-600 bg-red-600 text-white'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700 hover:text-white'
                      }`}
                    >
                      <span>{lang === 'ar' ? opt.ar : opt.fr}</span>
                      <span className="font-mono-tabular text-[11px] opacity-85">({opt.count})</span>
                    </button>
                  ))}
                </div>
              </div>

              {showTrashItems && (
                <>
                  {trashItems.length === 0 ? (
                <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-10 text-center text-sm text-zinc-400">
                  {lang === 'ar'
                    ? 'لا توجد بيانات محذوفة مطابقة حالياً.'
                    : 'Aucune donnée supprimée correspondante.'}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {trashItems.map((item) => {
                    const key = `${item.entityType}:${item.entityId}`;
                    const typeBadgeAr =
                      item.entityType === 'company'
                        ? 'مؤسسة'
                        : item.entityType === 'employee'
                        ? 'عامل'
                        : item.entityType === 'cylinder_order'
                        ? 'طلبية قارورات جديدة'
                        : item.isPeriodic
                        ? 'طلب صيانة دورية'
                        : 'طلب صيانة';
                    const typeBadgeFr =
                      item.entityType === 'company'
                        ? 'Entreprise'
                        : item.entityType === 'employee'
                        ? 'Employé'
                        : item.entityType === 'cylinder_order'
                        ? 'Commande extincteurs neufs'
                        : item.isPeriodic
                        ? 'Maintenance périodique'
                        : 'Commande';
                    const deletedDateDisplay = item.deletedAt.replace('T', ' ').slice(0, 16);

                    return (
                      <div
                        key={key}
                        className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 flex flex-col justify-between gap-4"
                      >
                        <div className="space-y-2 border-b border-zinc-800 pb-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center rounded-md border border-red-600/40 bg-red-600/10 px-2.5 py-1 text-[11px] font-semibold text-red-400">
                              {lang === 'ar' ? typeBadgeAr : typeBadgeFr}
                            </span>
                            <span className="font-mono-tabular text-[11px] text-zinc-500">
                              {deletedDateDisplay}
                            </span>
                          </div>
                          <h3 className="text-base font-bold text-white break-words">
                            <BidiText text={item.title} />
                          </h3>
                          <p className="text-xs text-zinc-400 font-mono-tabular">
                            <BidiText text={item.subtitle} />
                            {item.wilayaCode ? ` · ${getWilayaName(item.wilayaCode)}` : ''}
                          </p>
                          {item.companyType && (
                            <p className="text-[11px] text-zinc-500">
                              {item.companyType === 'public'
                                ? t.companyTypePublic
                                : t.companyTypePrivate}
                            </p>
                          )}
                        </div>

                        {/* Centered Green "إلغاء الحذف" Box */}
                        <div className="flex justify-center py-1">
                          <button
                            type="button"
                            disabled={restoringKey === key}
                            onClick={() => handleRestoreTrashItem(item)}
                            className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-6 py-2.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors min-h-[44px] min-w-[180px]"
                          >
                            <RotateCcw className="h-4 w-4 shrink-0" />
                            <span>
                              {restoringKey === key
                                ? '...'
                                : lang === 'ar'
                                ? 'إلغاء الحذف'
                                : 'Annuler la suppression'}
                            </span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* TAB: NEW CYLINDERS SALES & ISOLATED FINANCE */}
          {tab === 'cylinder_sales' && (
            <AdminCylinderOrdersTab
              lang={lang}
              wilayas={wilayas}
              employeeOptions={employeeOptions}
              lastSocketTick={lastSocketTick}
              onNotifyOk={notifyOk}
              onNotifyErr={notifyErr}
              onClearFeedback={() => setFeedbackBanner(null)}
              onRefreshOverview={loadShared}
              onPaymentCollected={(amountDzd) => triggerCollectedFundsAnimation(amountDzd)}
            />
          )}

          {/* TAB: SENT INVOICES ARCHIVE & STAMP/SIGNATURE */}
          {tab === 'invoices' && (
            <AdminInvoicesTab
              lang={lang}
              lastSocketTick={lastSocketTick}
              onNotifyOk={notifyOk}
              onNotifyErr={notifyErr}
              onInvoicesViewed={() => {
                setOverview((prev) =>
                  prev ? { ...prev, unseen_invoices_count: 0 } : prev
                );
                void loadShared();
              }}
            />
          )}

          {/* TAB: FINANCIAL PAPERS (STANDALONE INVOICES & PROFORMA) */}
          {tab === 'financial_papers' && (
            <AdminFinancialPapersTab
              lang={lang}
              lastSocketTick={lastSocketTick}
              onNotifyOk={notifyOk}
              onNotifyErr={notifyErr}
            />
          )}

          {/* TAB: DEBTS & RECEIVABLES */}
          {tab === 'debts_receivables' && (
            <AdminDebtsReceivablesTab
              lang={lang}
              lastSocketTick={lastSocketTick}
              onNotifyOk={notifyOk}
              onNotifyErr={notifyErr}
            />
          )}

          {/* TAB: MAINTENANCE REPORTS ARCHIVE */}
          {tab === 'maintenance_reports' && (
            <AdminMaintenanceReportsTab
              lang={lang}
              lastSocketTick={lastSocketTick}
              onNotifyErr={notifyErr}
              onReportsViewed={() => {
                setOverview((prev) =>
                  prev ? { ...prev, sent_maintenance_reports_count: 0 } : prev
                );
                void loadShared();
              }}
            />
          )}

          {/* TAB: COMPANY COMPLAINTS & FEEDBACK */}
          {tab === 'complaints' && (
            <AdminComplaintsTab
              lang={lang}
              wilayas={wilayas}
              lastSocketTick={lastSocketTick}
              onNotifyOk={notifyOk}
              onNotifyErr={notifyErr}
              onRefreshOverview={loadShared}
            />
          )}

          {/* TAB 7: SYSTEM BACKUPS & EMAIL DISPATCHES */}
          {tab === 'system' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <h1 className="font-display text-2xl font-bold text-white">
                  {lang === 'ar' ? 'النسخ الاحتياطي وسجل البريد' : 'Sauvegardes & Journal Email'}
                </h1>
                <div className="flex flex-wrap items-center gap-2.5">
                  {(() => {
                    const reportFilename = 'SERVICE_EXTINCTEURS_EST_Final_Platform_Report.pdf';
                    const signedReportUrl = buildAdminPdfUrlForTicket(
                      pdfTicket,
                      '/api/admin/platform-report-pdf'
                    );
                    if (signedReportUrl) {
                      return (
                        <a
                          {...getDirectDownloadAnchorProps(signedReportUrl, reportFilename, {
                            onError: notifyErr,
                          })}
                          className="inline-flex items-center gap-2 rounded-xl border border-emerald-600/60 bg-emerald-950/40 px-4 py-2.5 text-xs font-bold text-emerald-200 hover:bg-emerald-900/50 min-h-[44px]"
                        >
                          <FileText className="h-4 w-4 text-emerald-400" />
                          <span>
                            {lang === 'ar'
                              ? 'تحميل الملف النهائي للمنصة (PDF)'
                              : 'Télécharger le dossier final (PDF)'}
                          </span>
                        </a>
                      );
                    }
                    return (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await downloadAdminFile({
                              apiPath: '/api/admin/platform-report-pdf',
                              filename: reportFilename,
                            });
                          } catch (err) {
                            notifyErr(err);
                          }
                        }}
                        className="inline-flex items-center gap-2 rounded-xl border border-emerald-600/60 bg-emerald-950/40 px-4 py-2.5 text-xs font-bold text-emerald-200 hover:bg-emerald-900/50 min-h-[44px]"
                      >
                        <FileText className="h-4 w-4 text-emerald-400" />
                        <span>
                          {lang === 'ar'
                            ? 'تحميل الملف النهائي للمنصة (PDF)'
                            : 'Télécharger le dossier final (PDF)'}
                        </span>
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    onClick={resetAndOpenTestWizard}
                    className="inline-flex items-center gap-2 rounded-xl border border-amber-600/60 bg-amber-950/40 px-4 py-2.5 text-xs font-bold text-amber-300 hover:bg-amber-900/50 min-h-[44px]"
                  >
                    <FlaskConical className="h-4 w-4 text-amber-400" />
                    <span className="font-mono-tabular uppercase tracking-wide">test</span>
                  </button>
                  {(() => {
                    const archiveFilename = `service-extincteurs-est-${new Date().toISOString().slice(0, 10)}.tar.gz`;
                    const signedExportUrl = buildAdminPdfUrlForTicket(
                      pdfTicket,
                      '/api/admin/export-project'
                    );
                    if (signedExportUrl) {
                      return (
                        <a
                          {...getDirectDownloadAnchorProps(signedExportUrl, archiveFilename, {
                            onError: notifyErr,
                          })}
                          className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-zinc-800 min-h-[44px]"
                        >
                          <Download className="h-4 w-4 text-red-500" />
                          <span>
                            {lang === 'ar'
                              ? 'تحميل نسخة كاملة من المشروع (.tar.gz)'
                              : 'Télécharger le code complet (.tar.gz)'}
                          </span>
                        </a>
                      );
                    }
                    return (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await downloadAdminFile({
                              apiPath: '/api/admin/export-project',
                              filename: archiveFilename,
                            });
                          } catch (err) {
                            notifyErr(err);
                          }
                        }}
                        className="inline-flex items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-zinc-800 min-h-[44px]"
                      >
                        <Download className="h-4 w-4 text-red-500" />
                        <span>
                          {lang === 'ar'
                            ? 'تحميل نسخة كاملة من المشروع (.tar.gz)'
                            : 'Télécharger le code complet (.tar.gz)'}
                        </span>
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    onClick={() => {
                      setShowTwoFactorPanel((prev) => {
                        const next = !prev;
                        try {
                          if (next) {
                            localStorage.setItem('see_admin_show_2fa_panel', '1');
                          } else {
                            localStorage.removeItem('see_admin_show_2fa_panel');
                          }
                        } catch {
                          // Ignore storage error
                        }
                        return next;
                      });
                    }}
                    aria-expanded={showTwoFactorPanel}
                    className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-semibold transition-colors min-h-[44px] ${
                      showTwoFactorPanel
                        ? 'border-emerald-500/50 bg-emerald-950/35 text-emerald-200 hover:bg-emerald-900/45'
                        : 'border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 hover:text-white'
                    }`}
                  >
                    <ShieldCheck
                      className={`h-4 w-4 ${
                        showTwoFactorPanel ? 'text-emerald-400' : 'text-zinc-400'
                      }`}
                    />
                    <span>
                      {showTwoFactorPanel
                        ? lang === 'ar'
                          ? 'إخفاء المصادقة الثنائية'
                          : 'Masquer le 2FA'
                        : lang === 'ar'
                        ? 'إظهار المصادقة الثنائية'
                        : 'Afficher le 2FA'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={handleTriggerBackup}
                    className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-red-700 min-h-[44px]"
                  >
                    <Database className="h-4 w-4" />
                    <span>{lang === 'ar' ? 'إنشاء نسخة احتياطية الآن' : 'Sauvegarder maintenant'}</span>
                  </button>
                </div>
              </div>

              {showTwoFactorPanel && (
                <AdminTwoFactorCard
                  lang={lang}
                  onNotifyOk={notifyOk}
                  onNotifyErr={notifyErr}
                  onForgetDevice={onForgetDevice}
                />
              )}

              {testCompanies.length > 0 && (
                <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-4 space-y-3">
                  <h2 className="text-xs font-bold text-zinc-300 flex items-center gap-2">
                    <FlaskConical className="h-3.5 w-3.5 text-amber-400" />
                    <span>
                      {lang === 'ar'
                        ? 'المؤسسات والطلبات التجريبية النشطة'
                        : 'Entreprises test actives'}
                    </span>
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {testCompanies.map((tc) => (
                      <div
                        key={tc.id}
                        className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 flex flex-col justify-between gap-3"
                      >
                        <div className="space-y-1.5 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="font-bold text-white text-sm">{tc.name}</div>
                              <div className="text-zinc-400">
                                {tc.email} · {getWilayaName(tc.wilaya_code)}
                              </div>
                            </div>
                            <span className="rounded-lg border border-amber-800/60 bg-amber-950/50 px-2 py-0.5 text-[10px] font-bold text-amber-300 font-mono-tabular">
                              TEST
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-zinc-400 pt-1">
                            <span>
                              {lang === 'ar' ? 'الحالة:' : 'Statut:'}{' '}
                              <span className="text-zinc-200 font-medium">
                                {tc.approval_status === 'approved'
                                  ? lang === 'ar'
                                    ? 'مقبول'
                                    : 'Approuvé'
                                  : tc.approval_status === 'rejected'
                                  ? lang === 'ar'
                                    ? 'مرفوض'
                                    : 'Refusé'
                                  : lang === 'ar'
                                  ? 'قيد المراجعة'
                                  : 'En attente'}
                              </span>
                            </span>
                            {tc.username && (
                              <span className="font-mono-tabular text-zinc-300">
                                {tc.username}
                              </span>
                            )}
                            {tc.latest_email_status && (
                              <span>
                                Gmail:{' '}
                                <span
                                  className={
                                    tc.latest_email_status === 'sent_via_smtp'
                                      ? 'text-emerald-400 font-medium'
                                      : 'text-amber-300 font-medium'
                                  }
                                >
                                  {tc.latest_email_status === 'sent_via_smtp'
                                    ? lang === 'ar'
                                      ? 'أُرسل فعلياً'
                                      : 'Envoyé'
                                    : lang === 'ar'
                                    ? 'سجل محلي (SMTP غير مفعل محلياً)'
                                    : 'Journal local'}
                                </span>
                              </span>
                            )}
                          </div>

                          {tc.latest_order_serial && tc.latest_order_status && (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <span className="text-[10px] text-zinc-500">
                                {lang === 'ar' ? 'صيانة:' : 'Maint.:'}
                              </span>
                              <span className="font-mono-tabular text-white font-semibold">
                                {tc.latest_order_serial}
                              </span>
                              <StatusLabel status={tc.latest_order_status} lang={lang} />
                              {tc.latest_order_payment_status === 'paid' && (
                                <span className="rounded bg-emerald-950/60 border border-emerald-800/60 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                                  {lang === 'ar' ? 'مدفوع' : 'Payé'}
                                </span>
                              )}
                            </div>
                          )}

                          {tc.latest_cylinder_serial && tc.latest_cylinder_status && (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <span className="text-[10px] text-zinc-500">
                                {lang === 'ar' ? 'قارورات جديدة:' : 'Neufs:'}
                              </span>
                              <span className="font-mono-tabular text-amber-300 font-semibold">
                                {tc.latest_cylinder_serial}
                              </span>
                              <span className="rounded bg-zinc-900 border border-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-zinc-200">
                                {tc.latest_cylinder_status === 'confirmed'
                                  ? tc.latest_cylinder_delivery_progress === 'delivered'
                                    ? lang === 'ar'
                                      ? 'تم التسليم'
                                      : 'Livrée'
                                    : tc.latest_cylinder_delivery_progress === 'out_for_delivery'
                                    ? lang === 'ar'
                                      ? 'خرج للتوصيل'
                                      : 'En livraison'
                                    : tc.latest_cylinder_delivery_progress === 'delivery_failed'
                                    ? lang === 'ar'
                                      ? 'مؤجلة'
                                      : 'Reportée'
                                    : lang === 'ar'
                                    ? 'مؤكدة · قيد التجهيز'
                                    : 'Confirmée'
                                  : tc.latest_cylinder_status === 'rejected'
                                  ? lang === 'ar'
                                    ? 'مرفوضة'
                                    : 'Refusée'
                                  : lang === 'ar'
                                  ? 'قيد الانتظار'
                                  : 'En attente'}
                              </span>
                              {tc.latest_cylinder_payment_status === 'paid' && (
                                <span className="rounded bg-emerald-950/60 border border-emerald-800/60 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                                  {lang === 'ar' ? 'مدفوع' : 'Payé'}
                                </span>
                              )}
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-3">
                          <button
                            type="button"
                            onClick={() => handleSelectTab('orders')}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                          >
                            <ClipboardList className="h-3.5 w-3.5 text-red-400" />
                            <span>{lang === 'ar' ? 'معاينة في الطلبات' : 'Voir commandes'}</span>
                          </button>

                          <button
                            type="button"
                            disabled={deletingTestId === tc.id}
                            onClick={() => handleDeleteTestCompany(tc)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-red-600/90 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-red-600 disabled:opacity-50"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>
                              {deletingTestId === tc.id
                                ? '...'
                                : lang === 'ar'
                                ? 'حذف'
                                : 'Supprimer'}
                            </span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-3">
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Database className="h-4 w-4 text-red-500" />
                  <span>{lang === 'ar' ? 'النسخ الاحتياطية الدورية' : 'Sauvegardes SQLite'}</span>
                </h2>
                {backups.length === 0 ? (
                  <p className="text-xs text-zinc-500 py-3">
                    {lang === 'ar' ? 'لم يتم إنشاء نسخة يدوية بعد.' : 'Aucune sauvegarde.'}
                  </p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {backups.map((b) => (
                      <div
                        key={b.filename}
                        className="rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="font-mono-tabular text-zinc-200 truncate">{b.filename}</span>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="font-mono-tabular text-zinc-500">
                            {Math.round(b.sizeBytes / 1024)} KB
                          </span>
                          {(() => {
                            const backupPath = `/api/admin/backups/${encodeURIComponent(b.filename)}/download`;
                            const signedBackupUrl = buildAdminPdfUrlForTicket(pdfTicket, backupPath);
                            if (signedBackupUrl) {
                              return (
                                <a
                                  {...getDirectDownloadAnchorProps(signedBackupUrl, b.filename, {
                                    onError: notifyErr,
                                  })}
                                  className="inline-flex items-center gap-1 text-red-400 hover:text-red-300 font-medium"
                                >
                                  <Download className="h-3.5 w-3.5" />
                                  <span>{lang === 'ar' ? 'تحميل' : 'Télécharger'}</span>
                                </a>
                              );
                            }
                            return (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await downloadAdminFile({
                                      apiPath: backupPath,
                                      filename: b.filename,
                                    });
                                  } catch (err) {
                                    notifyErr(err);
                                  }
                                }}
                                className="inline-flex items-center gap-1 text-red-400 hover:text-red-300 font-medium"
                              >
                                <Download className="h-3.5 w-3.5" />
                                <span>{lang === 'ar' ? 'تحميل' : 'Télécharger'}</span>
                              </button>
                            );
                          })()}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Box 1: Credentials Send & Regeneration Log (combined in one card) */}
                <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-3 flex flex-col justify-between">
                  <div className="space-y-3">
                    <h2 className="text-sm font-bold text-white flex items-center gap-2">
                      <KeyRound className="h-4 w-4 text-red-500 shrink-0" />
                      <span>
                        {lang === 'ar'
                          ? 'سجل إرسال وإعادة توليد بيانات الدخول'
                          : 'Journal d’envoi et régénération des identifiants'}
                      </span>
                    </h2>
                    {credentialDispatches.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-3">
                        {lang === 'ar'
                          ? 'لا توجد عمليات إرسال أو إعادة توليد لبيانات الدخول بعد.'
                          : 'Aucun envoi d’identifiants enregistré.'}
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-96 overflow-y-auto">
                        {credentialDispatches.map((d) => {
                          const cat = d.resolved_category || d.dispatch_category;
                          const isRegen =
                            cat === 'credentials_regen' ||
                            d.subject.includes('تحديث بيانات الدخول') ||
                            d.subject.includes('Nouveaux identifiants');
                          const st = getDispatchStatusDisplay(d.status, lang);
                          return (
                            <div
                              key={d.id}
                              className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs space-y-1.5"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className="font-semibold text-white">
                                  <BidiText text={d.company_name} />
                                </span>
                                <span
                                  className={`rounded-md border px-2 py-0.5 text-[10px] font-bold shrink-0 ${
                                    isRegen
                                      ? 'border-amber-700/60 bg-amber-950/50 text-amber-300'
                                      : 'border-emerald-700/60 bg-emerald-950/50 text-emerald-300'
                                  }`}
                                >
                                  {isRegen
                                    ? lang === 'ar'
                                      ? 'إعادة توليد'
                                      : 'Régénération'
                                    : lang === 'ar'
                                    ? 'إرسال بيانات الدخول'
                                    : 'Envoi initial'}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-400">
                                <span className="font-mono-tabular text-zinc-200 font-semibold" dir="ltr">
                                  {d.generated_username}
                                </span>
                                <span className="font-mono-tabular" dir="ltr">
                                  {d.recipient_email}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pt-0.5">
                                <span className={`font-medium ${st.className}`}>{st.label}</span>
                                <span className="font-mono-tabular text-zinc-500">
                                  {formatDispatchTimestamp(d.created_at, lang)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <PaginationControls
                    pagination={credPagination}
                    onPageChange={setCredPage}
                    onPageSizeChange={(nextSize) => {
                      setCredPageSize(nextSize);
                      setCredPage(1);
                    }}
                    lang={lang}
                  />
                </section>

                {/* Box 2: Maintenance Reports Dispatch Log (separate card) */}
                <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-3 flex flex-col justify-between">
                  <div className="space-y-3">
                    <h2 className="text-sm font-bold text-white flex items-center gap-2">
                      <FileText className="h-4 w-4 text-sky-400 shrink-0" />
                      <span>
                        {lang === 'ar'
                          ? 'سجل تقارير الصيانة'
                          : 'Journal des rapports de maintenance'}
                      </span>
                    </h2>
                    {reportDispatches.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-3">
                        {lang === 'ar'
                          ? 'لم يتم تسجيل إرسال أي تقرير صيانة بعد.'
                          : 'Aucun rapport de maintenance envoyé.'}
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-96 overflow-y-auto">
                        {reportDispatches.map((d) => {
                          const st = getDispatchStatusDisplay(d.status, lang);
                          return (
                            <div
                              key={d.id}
                              className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs space-y-1.5"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <span className="font-semibold text-white">
                                  <BidiText text={d.company_name} />
                                </span>
                                <span
                                  dir="ltr"
                                  className="font-mono-tabular rounded-md border border-sky-700/60 bg-sky-950/40 px-2 py-0.5 text-[11px] font-bold text-sky-300 shrink-0"
                                >
                                  {d.generated_username}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-400">
                                <span>
                                  {lang === 'ar' ? 'تقرير الصيانة PDF' : 'Rapport PDF'}
                                </span>
                                <span className="font-mono-tabular" dir="ltr">
                                  {d.recipient_email}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pt-0.5">
                                <span className={`font-medium ${st.className}`}>{st.label}</span>
                                <span className="font-mono-tabular text-zinc-500">
                                  {formatDispatchTimestamp(d.created_at, lang)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <PaginationControls
                    pagination={repLogPagination}
                    onPageChange={setRepLogPage}
                    onPageSizeChange={(nextSize) => {
                      setRepLogPageSize(nextSize);
                      setRepLogPage(1);
                    }}
                    lang={lang}
                  />
                </section>

                {/* Box 3: Invoices Dispatch Log (separate card with New Cylinders vs Maintenance distinction) */}
                <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-3 flex flex-col justify-between">
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-sm font-bold text-white flex items-center gap-2">
                        <Receipt className="h-4 w-4 text-emerald-400 shrink-0" />
                        <span>
                          {lang === 'ar' ? 'سجل الفواتير' : 'Journal des factures'}
                        </span>
                      </h2>

                      <div className="inline-flex items-center rounded-xl border border-zinc-800 bg-zinc-950 p-0.5 text-[11px] font-bold">
                        {(
                          [
                            { key: 'all', ar: 'الكل', fr: 'Tout' },
                            { key: 'maintenance', ar: 'صيانة', fr: 'Maint.' },
                            { key: 'sale', ar: 'قارورات جديدة', fr: 'Neufs' },
                          ] as const
                        ).map((opt) => {
                          const active = invLogOpFilter === opt.key;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => {
                                setInvLogOpFilter(opt.key);
                                setInvLogPage(1);
                              }}
                              className={`rounded-lg px-2.5 py-1 transition-colors ${
                                active
                                  ? 'bg-red-600 text-white'
                                  : 'text-zinc-400 hover:text-white'
                              }`}
                            >
                              {lang === 'ar' ? opt.ar : opt.fr}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {invoiceDispatches.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-3">
                        {lang === 'ar'
                          ? 'لا توجد فواتير مسجلة في هذا القسم بعد.'
                          : 'Aucune facture enregistrée.'}
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-96 overflow-y-auto">
                        {invoiceDispatches.map((d) => {
                          const opType = d.resolved_operation_type || d.operation_type;
                          const isSale = opType === 'sale';
                          const isMaint = opType === 'maintenance';
                          const st = getDispatchStatusDisplay(d.status, lang);
                          const hasTotal =
                            typeof d.invoice_total_ttc_centimes === 'number' &&
                            Number.isFinite(d.invoice_total_ttc_centimes);

                          return (
                            <div
                              key={d.id}
                              className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs space-y-1.5"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-semibold text-white">
                                    <BidiText text={d.company_name} />
                                  </span>
                                  {isSale ? (
                                    <span className="rounded-md border border-amber-600/60 bg-amber-950/50 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                                      {lang === 'ar' ? 'قارورات جديدة' : 'Extincteurs neufs'}
                                    </span>
                                  ) : isMaint ? (
                                    <span className="rounded-md border border-sky-600/60 bg-sky-950/50 px-2 py-0.5 text-[10px] font-bold text-sky-300">
                                      {lang === 'ar' ? 'صيانة' : 'Maintenance'}
                                    </span>
                                  ) : null}
                                </div>
                                <span
                                  dir="ltr"
                                  className="font-mono-tabular font-bold text-emerald-400 shrink-0"
                                >
                                  N° {d.generated_username}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-400">
                                <span className="font-mono-tabular" dir="ltr">
                                  {hasTotal
                                    ? `${formatCentimesFr(d.invoice_total_ttc_centimes!)} DZD`
                                    : lang === 'ar'
                                    ? 'فاتورة PDF'
                                    : 'Facture PDF'}
                                </span>
                                <span className="font-mono-tabular" dir="ltr">
                                  {d.recipient_email}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] pt-0.5">
                                <span className={`font-medium ${st.className}`}>{st.label}</span>
                                <span className="font-mono-tabular text-zinc-500">
                                  {formatDispatchTimestamp(d.created_at, lang)}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <PaginationControls
                    pagination={invLogPagination}
                    onPageChange={setInvLogPage}
                    onPageSizeChange={(nextSize) => {
                      setInvLogPageSize(nextSize);
                      setInvLogPage(1);
                    }}
                    lang={lang}
                  />
                </section>

                {/* Box 4: Payment Reminder Dispatch Log (remains as is in its own card) */}
                <section className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 space-y-3 flex flex-col justify-between">
                  <div className="space-y-3">
                    <h2 className="text-sm font-bold text-white flex items-center gap-2">
                      <DollarSign className="h-4 w-4 text-amber-500" />
                      <span>
                        {lang === 'ar'
                          ? 'سجل إرسال تذكيرات الدفع'
                          : 'Journal des rappels de paiement'}
                      </span>
                    </h2>
                    {paymentReminders.length === 0 ? (
                      <p className="text-xs text-zinc-500 py-3">
                        {lang === 'ar'
                          ? 'لم يتم إرسال أي تذكير بالدفع بعد.'
                          : 'Aucun rappel de paiement envoyé.'}
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-96 overflow-y-auto">
                        {paymentReminders.map((r) => {
                          const remDate = new Date(r.created_at);
                          const formattedDate = Number.isNaN(remDate.getTime())
                            ? r.created_at
                            : remDate.toLocaleString(lang === 'ar' ? 'ar-DZ' : 'fr-FR', {
                                year: 'numeric',
                                month: '2-digit',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit',
                              });
                          const amountLabel =
                            typeof r.amount_dzd === 'number' && Number.isFinite(r.amount_dzd) && r.amount_dzd > 0
                              ? `${Math.round(r.amount_dzd).toLocaleString('fr-FR')} ${lang === 'ar' ? 'دج' : 'DZD'}`
                              : lang === 'ar'
                              ? 'غير محدد'
                              : 'Non renseigné';

                          return (
                            <div
                              key={r.id}
                              className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs space-y-1.5"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="font-semibold text-white">
                                  <BidiText text={r.company_name} />
                                  <span className="text-zinc-400 font-normal ms-1.5">
                                    ({getWilayaName(r.wilaya_code)})
                                  </span>
                                </div>
                                <span className="font-mono-tabular font-bold text-amber-400 shrink-0">
                                  {amountLabel}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-zinc-400">
                                <span>
                                  {r.target_kind === 'cylinder'
                                    ? lang === 'ar'
                                      ? 'قارورات جديدة'
                                      : 'Extincteurs neufs'
                                    : lang === 'ar'
                                    ? 'صيانة'
                                    : 'Maintenance'}
                                  {r.serial_number ? ` · ${r.serial_number}` : ''}
                                </span>
                                <span className="font-mono-tabular" dir="ltr">
                                  {r.recipient_email}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 pt-0.5">
                                <span>
                                  {r.status}
                                  {r.sent_by_name ? (
                                    <>
                                      {' · '}
                                      <BidiText text={r.sent_by_name} />
                                    </>
                                  ) : null}
                                </span>
                                <span className="font-mono-tabular">{formattedDate}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  <PaginationControls
                    pagination={remPagination}
                    onPageChange={setRemPage}
                    onPageSizeChange={(nextSize) => {
                      setRemPageSize(nextSize);
                      setRemPage(1);
                    }}
                    lang={lang}
                  />
                </section>
              </div>
            </div>
          )}
          </OrderedStagePanel>
        </main>
      </div>

      {/* Notifications Drawer */}
      {showNotifDrawer && (
        <div
          ref={notifDrawerRef}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setShowNotifDrawer(false);
            }
          }}
          className="fixed inset-0 z-50 h-[100dvh] overflow-hidden overscroll-none flex justify-end bg-black/80"
        >
          <div className="w-full max-w-md bg-[#121216] border-s border-zinc-800 h-full max-h-[100dvh] overflow-hidden overscroll-none flex flex-col">
            <div className="flex items-center justify-between border-b border-zinc-800 px-4 pb-4 pt-[calc(1rem+env(safe-area-inset-top,0px))] shrink-0 touch-none select-none">
              <div className="flex items-center gap-2">
                <Bell className="h-4 w-4 text-red-500" />
                <h3 className="text-base font-bold text-white">
                  {lang === 'ar' ? 'الإشعارات الفورية' : 'Notifications en direct'}
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await apiFetch('/api/admin/notifications/read-all', { method: 'POST' });
                    await loadAll();
                  }}
                  className="text-xs text-zinc-400 hover:text-white px-2 py-1"
                >
                  {lang === 'ar' ? 'تحديد الكل كمقروء' : 'Tout lire'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowNotifDrawer(false)}
                  className="p-2 text-zinc-400 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div
              ref={notifScrollRef}
              className="flex-1 min-h-0 overflow-y-auto overscroll-y-contain touch-pan-y nav-touch-scroll p-4 space-y-3"
            >
              {notifications.length === 0 ? (
                <p className="text-center text-sm text-zinc-500 py-10">
                  {lang === 'ar' ? 'لا توجد إشعارات.' : 'Aucune notification.'}
                </p>
              ) : (
                notifications.map((n) => {
                  let meta: {
                    category?: string;
                    targetKind?: 'maintenance' | 'cylinder';
                    cylinderOrderId?: string;
                    serialNumber?: string;
                    companyName?: string;
                    companyType?: 'public' | 'private';
                    companyPhone?: string;
                    companyEmail?: string;
                    wilayaCode?: string;
                    wilayaNameAr?: string;
                    wilayaNameFr?: string;
                    amountDzd?: number | null;
                    overdueDays?: number;
                    reminderSentCount?: number;
                    lastReminderSentAt?: string | null;
                    actualCount?: number;
                    nearestExpiryDate?: string;
                    address?: string;
                    periodicDueDate?: string;
                    orderCreated?: boolean;
                  } | null = null;
                  if (n.metadata_json) {
                    try {
                      meta = JSON.parse(n.metadata_json);
                    } catch {
                      meta = null;
                    }
                  }

                  const isPaymentOverdue = meta?.category === 'payment_overdue';
                  const overdueAmount = n.source_amount_dzd ?? meta?.amountDzd ?? null;
                  const overdueAmountText =
                    typeof overdueAmount === 'number' && Number.isFinite(overdueAmount) && overdueAmount > 0
                      ? `${Math.round(overdueAmount).toLocaleString('fr-FR')} ${lang === 'ar' ? 'دج' : 'DZD'}`
                      : lang === 'ar'
                      ? 'غير محدد بعد'
                      : 'Non renseigné';
                  const isPaidNow = n.source_payment_status === 'paid';
                  const isAlreadyReminded =
                    Boolean(n.reminder_already_sent) ||
                    (typeof meta?.reminderSentCount === 'number' && meta.reminderSentCount > 0);
                  const reminderFeedback = reminderNotifFeedback[n.id];

                  return (
                    <div
                      key={n.id}
                      className={`rounded-xl border p-4 space-y-2 ${
                        isPaymentOverdue && !isPaidNow
                          ? 'border-amber-500/60 bg-zinc-900'
                          : n.is_read === 0
                          ? 'border-red-600/40 bg-zinc-900'
                          : 'border-zinc-800 bg-zinc-950'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="text-xs font-bold text-white">
                          <BidiText text={lang === 'ar' ? n.title_ar : n.title_fr} />
                        </div>
                        {n.is_read === 0 && (
                          <span className="h-2 w-2 rounded-full bg-red-500 shrink-0 mt-1" />
                        )}
                      </div>

                      <p className="text-xs text-zinc-300 leading-relaxed">
                        <BidiText text={lang === 'ar' ? n.message_ar : n.message_fr} multiline />
                      </p>

                      {isPaymentOverdue && meta && (
                        <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs space-y-1.5 mt-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-zinc-500">{t.companyName}:</span>
                            <span className="text-white font-semibold">
                              <BidiText text={meta.companyName} />
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-zinc-500">
                              {lang === 'ar' ? 'الولاية:' : 'Wilaya :'}
                            </span>
                            <span className="text-zinc-200 font-medium">
                              {lang === 'ar'
                                ? meta.wilayaNameAr || meta.wilayaCode
                                : meta.wilayaNameFr || meta.wilayaCode}
                            </span>
                          </div>
                          {meta.companyPhone && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-zinc-500">
                                {lang === 'ar' ? 'رقم الهاتف:' : 'Téléphone :'}
                              </span>
                              <a
                                href={`tel:${meta.companyPhone}`}
                                dir="ltr"
                                className="font-mono-tabular font-semibold text-blue-400 hover:underline"
                              >
                                {meta.companyPhone}
                              </a>
                            </div>
                          )}
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-zinc-500">
                              {lang === 'ar' ? 'نوع المستحقات:' : 'Objet :'}
                            </span>
                            <span className="text-zinc-200 font-medium">
                              {meta.targetKind === 'cylinder'
                                ? lang === 'ar'
                                  ? 'حقوق القارورات الجديدة'
                                  : 'Extincteurs neufs'
                                : lang === 'ar'
                                ? 'حقوق الصيانة'
                                : 'Droits de maintenance'}
                              {meta.serialNumber ? ` (${meta.serialNumber})` : ''}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 pt-1 border-t border-zinc-800">
                            <span className="text-zinc-500">
                              {lang === 'ar' ? 'المبلغ المستحق:' : 'Montant dû :'}
                            </span>
                            <span className="font-mono-tabular font-bold text-amber-400">
                              {overdueAmountText}
                            </span>
                          </div>

                          {isPaidNow ? (
                            <div className="pt-1.5 flex items-center gap-1.5 text-emerald-400 font-semibold">
                              <CheckCircle2 className="h-4 w-4 shrink-0" />
                              <span>
                                {lang === 'ar' ? 'تم تسوية الدفع' : 'Paiement réglé'}
                              </span>
                            </div>
                          ) : isAlreadyReminded ? (
                            <div className="pt-2 space-y-1">
                              <div className="flex items-center gap-1.5 rounded-lg border border-emerald-700/50 bg-emerald-950/30 px-3 py-2 text-xs font-semibold text-emerald-400">
                                <CheckCircle2 className="h-4 w-4 shrink-0" />
                                <span>
                                  {lang === 'ar'
                                    ? 'تم إرسال تذكير الدفع مسبقاً'
                                    : 'Rappel de paiement déjà envoyé'}
                                </span>
                              </div>
                              {meta.lastReminderSentAt && (
                                <div className="text-[11px] text-zinc-500 font-mono-tabular">
                                  {new Date(meta.lastReminderSentAt).toLocaleString(
                                    lang === 'ar' ? 'ar-DZ' : 'fr-FR',
                                    {
                                      year: 'numeric',
                                      month: '2-digit',
                                      day: '2-digit',
                                      hour: '2-digit',
                                      minute: '2-digit',
                                    }
                                  )}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="pt-2 space-y-1.5">
                              <button
                                type="button"
                                disabled={sendingReminderNotifId === n.id}
                                onClick={() => handleSendPaymentReminder(n.id)}
                                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 py-2.5 px-3 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-60 min-h-[40px]"
                              >
                                <Mail className="h-3.5 w-3.5 shrink-0" />
                                <span>
                                  {sendingReminderNotifId === n.id
                                    ? lang === 'ar'
                                      ? 'جاري إرسال التذكير...'
                                      : 'Envoi du rappel...'
                                    : lang === 'ar'
                                    ? 'تذكير المؤسسة'
                                    : 'Rappeler l’établissement'}
                                </span>
                              </button>

                              {reminderFeedback && (
                                <div
                                  data-notice-scroll="true"
                                  role={reminderFeedback.ok ? 'status' : 'alert'}
                                  className={`text-[11px] font-medium ${
                                    reminderFeedback.ok ? 'text-emerald-400' : 'text-red-400'
                                  }`}
                                >
                                  {reminderFeedback.text}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {meta?.category === 'cylinder_order' && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowNotifDrawer(false);
                            handleSelectTab('cylinder_sales');
                          }}
                          className="mt-1 w-full rounded-lg bg-red-600 py-2 text-xs font-semibold text-white hover:bg-red-700 min-h-[40px]"
                        >
                          {lang === 'ar'
                            ? 'عرض طلبية القارورات الجديدة'
                            : 'Voir la commande d’extincteurs'}
                        </button>
                      )}

                      {meta?.category === 'complaint' && (
                        <button
                          type="button"
                          onClick={() => {
                            setShowNotifDrawer(false);
                            handleSelectTab('complaints');
                          }}
                          className="mt-1 w-full rounded-lg bg-red-600 py-2 text-xs font-semibold text-white hover:bg-red-700 min-h-[40px]"
                        >
                          {lang === 'ar'
                            ? 'عرض الشكوى في قسم الشكاوى'
                            : 'Voir la réclamation'}
                        </button>
                      )}

                      {/* Section 20.5: Periodic 6-Month Notification Card with "فتح طلب صيانة جديد" */}
                      {n.type === 'periodic_due' && meta && (
                        <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs space-y-1.5 mt-2">
                          <div>
                            <span className="text-zinc-500">{t.companyName}: </span>
                            <span className="text-white font-semibold">
                              <BidiText text={meta.companyName} />
                            </span>
                          </div>
                          <div>
                            <span className="text-zinc-500">{t.companyTypeLabel}: </span>
                            <span>
                              {meta.companyType === 'public'
                                ? t.companyTypePublic
                                : t.companyTypePrivate}
                            </span>
                          </div>
                          <div>
                            <span className="text-zinc-500">{t.actualCount}: </span>
                            <span className="font-mono-tabular font-bold text-emerald-400">
                              {n.source_actual_count ?? meta.actualCount}
                            </span>
                          </div>
                          <div>
                            <span className="text-zinc-500">{t.addressLabel}: </span>
                            <span>
                              <BidiText text={meta.address} />
                            </span>
                          </div>
                          {meta.periodicDueDate && (
                            <div>
                              <span className="text-zinc-500">
                                {lang === 'ar' ? 'تاريخ الاستحقاق الدوري: ' : 'Date d’échéance : '}
                              </span>
                              <span className="font-mono-tabular font-semibold text-amber-300">
                                {meta.periodicDueDate}
                              </span>
                            </div>
                          )}

                          {!meta.orderCreated ? (
                            <button
                              type="button"
                              onClick={() => openPeriodicOrderModal(n, meta)}
                              className="mt-2 w-full rounded-lg bg-red-600 py-2 text-xs font-semibold text-white hover:bg-red-700 min-h-[40px]"
                            >
                              {lang === 'ar' ? 'فتح طلب صيانة جديد' : 'Ouvrir nouvelle commande'}
                            </button>
                          ) : (
                            <div className="pt-1 text-emerald-400 font-semibold">
                              {lang === 'ar' ? 'تم فتح طلب الصيانة الدورية' : 'Commande déjà ouverte'}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Soft-Delete Confirmation Modal (Requires Admin Security Code) */}
      {deletePrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-red-900/60 bg-[#121216] p-6 space-y-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Trash2 className="h-5 w-5 text-red-500 shrink-0" />
                <h3 className="text-base font-bold text-white truncate">
                  {lang === 'ar' ? 'تأكيد الحذف' : 'Confirmer la suppression'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDeletePrompt(null);
                  setDeleteCodeInput('');
                  setDeleteError(null);
                }}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 space-y-1">
              <div className="text-xs text-zinc-400">
                {deletePrompt.entityType === 'company'
                  ? lang === 'ar'
                    ? 'مؤسسة'
                    : 'Entreprise'
                  : deletePrompt.entityType === 'employee'
                  ? lang === 'ar'
                    ? 'عامل'
                    : 'Employé'
                  : lang === 'ar'
                  ? 'طلب صيانة'
                  : 'Commande de maintenance'}
              </div>
              <div className="text-sm font-bold text-white break-words">
                <BidiText text={deletePrompt.label} />
              </div>
              <p className="text-[11px] text-zinc-400 pt-1">
                {lang === 'ar'
                  ? 'سيتم نقل هذا السجل إلى تبويب «البيانات المحذوفة» ويمكن إلغاء الحذف واسترجاعه في أي وقت.'
                  : 'Cet élément sera déplacé dans « Données supprimées » et pourra être restauré à tout moment.'}
              </p>
            </div>

            <form onSubmit={handleConfirmSoftDelete} className="space-y-4">
              {deleteError && (
                <div
                  data-notice-scroll="true"
                  data-notice-tick={modalErrTick}
                  role="alert"
                  className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300"
                >
                  {deleteError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {lang === 'ar' ? 'كود تأكيد الحذف' : 'Code de confirmation'}
                </label>
                <input
                  type="password"
                  required
                  autoFocus
                  dir="ltr"
                  value={deleteCodeInput}
                  onChange={(e) => {
                    setDeleteCodeInput(e.target.value);
                    if (deleteError) setDeleteError(null);
                  }}
                  placeholder={lang === 'ar' ? 'أدخل كود التأكيد...' : 'Saisir le code...'}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>

              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setDeletePrompt(null);
                    setDeleteCodeInput('');
                    setDeleteError(null);
                  }}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm text-zinc-300 hover:bg-zinc-800 min-h-[44px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={deleteBusy}
                  className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 min-h-[44px]"
                >
                  {deleteBusy
                    ? '...'
                    : lang === 'ar'
                    ? 'تأكيد الحذف'
                    : 'Confirmer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Credential Reveal Modal (Shown once on Employee/Company creation or approval) */}
      {credentialReveal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-5 shadow-2xl max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center gap-3 border-b border-zinc-800 pb-3">
              <CheckCircle2 className="h-5 w-5 text-emerald-500 shrink-0" />
              <h3 className="text-base font-bold text-white">{credentialReveal.title}</h3>
            </div>
            <p className="text-xs text-zinc-300 leading-relaxed">{credentialReveal.subtitle}</p>
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-3 text-sm">
              <div className="flex items-center justify-between gap-3">
                <span className="text-zinc-400 text-xs">Username:</span>
                <span
                  dir="ltr"
                  className="credential-clear-font text-base font-bold tracking-[0.14em] text-white select-all"
                >
                  {credentialReveal.username}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-zinc-400 text-xs">Password:</span>
                <span
                  dir="ltr"
                  className="credential-clear-font text-base font-bold tracking-[0.14em] text-red-400 select-all"
                >
                  {credentialReveal.password}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(
                    `Username: ${credentialReveal.username}\nPassword: ${credentialReveal.password}`
                  );
                  setCredentialReveal({ ...credentialReveal, copied: true });
                }}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 py-2.5 text-xs font-semibold text-white min-h-[44px]"
              >
                {credentialReveal.copied ? (
                  <>
                    <Check className="h-4 w-4 text-emerald-400" />
                    <span>{lang === 'ar' ? 'تم النسخ' : 'Copié'}</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-4 w-4" />
                    <span>{lang === 'ar' ? 'نسخ البيانات' : 'Copier'}</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setCredentialReveal(null)}
                className="flex-1 rounded-xl bg-red-600 py-2.5 text-xs font-semibold text-white min-h-[44px]"
              >
                {t.close}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Password Verification Modal for Credential Reveal */}
      {revealPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4 shadow-2xl max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Eye className="h-4 w-4 text-red-500 shrink-0" />
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-white truncate">
                    {lang === 'ar' ? 'إظهار كلمة مرور الحساب' : 'Afficher le mot de passe'}
                  </h3>
                  <p className="text-[11px] text-zinc-400 truncate">
                    {revealPrompt.label} · {revealPrompt.username}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setRevealPrompt(null)}
                className="p-2 text-zinc-400 hover:text-white"
                aria-label={t.close}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {revealError && (
              <div
                data-notice-scroll="true"
                data-notice-tick={modalErrTick}
                role="alert"
                className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300"
              >
                {revealError}
              </div>
            )}

            <form onSubmit={handleSubmitRevealPassword} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {lang === 'ar'
                    ? 'أدخل كلمة السر الخاصة بعرض كلمات المرور'
                    : 'Saisissez le mot de passe de vérification'}
                </label>
                <input
                  type="password"
                  required
                  autoFocus
                  dir="ltr"
                  value={revealSecretInput}
                  onChange={(e) => setRevealSecretInput(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setRevealPrompt(null)}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-xs font-medium text-zinc-300 min-h-[44px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={revealBusy}
                  className="flex-1 rounded-xl bg-red-600 py-2.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 min-h-[44px]"
                >
                  {revealBusy ? '...' : lang === 'ar' ? 'إظهار' : 'Afficher'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Employee Modal */}
      {showAddEmployee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-5 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <h3 className="text-base font-bold text-white">{t.addEmployeeBtn}</h3>
              <button
                type="button"
                onClick={() => {
                  setShowAddEmployee(false);
                  setNewEmployeeError(null);
                }}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateEmployee} className="space-y-4">
              {newEmployeeError && (
                <div
                  data-notice-scroll="true"
                  data-notice-tick={modalErrTick}
                  role="alert"
                  className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300"
                >
                  {newEmployeeError}
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {lang === 'ar' ? 'إسم و لقب العامل' : 'Nom et prénom de l’employé'}
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  dir={resolveSmartInputDir(newEmployeeName, lang)}
                  value={newEmployeeName}
                  onChange={(e) => {
                    setNewEmployeeName(e.target.value);
                    if (newEmployeeError) setNewEmployeeError(null);
                  }}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {t.phoneLabel} <span className="text-red-500">*</span>
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={10}
                  required
                  dir={newEmployeePhone.length > 0 ? 'ltr' : lang === 'ar' ? 'rtl' : 'ltr'}
                  placeholder="05 / 06 / 07..."
                  value={newEmployeePhone}
                  onKeyDown={(e) => {
                    if (
                      e.key.length === 1 &&
                      !e.ctrlKey &&
                      !e.metaKey &&
                      !e.altKey &&
                      !/^[0-9٠-٩۰-۹]$/.test(e.key)
                    ) {
                      e.preventDefault();
                    }
                  }}
                  onChange={(e) => {
                    setNewEmployeePhone(sanitizeDigitsOnly(e.target.value, 10));
                    if (newEmployeeError) setNewEmployeeError(null);
                  }}
                  onBlur={() => setNewEmployeePhoneTouched(true)}
                  className={`w-full rounded-xl border bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white placeholder-zinc-600 focus:outline-none min-h-[44px] ${
                    newEmployeePhone.trim().length > 0 &&
                    hasPhoneInputMismatch(newEmployeePhone, newEmployeePhoneTouched)
                      ? 'border-red-500'
                      : 'border-zinc-800 focus:border-red-600'
                  }`}
                />
                {newEmployeePhone.trim().length > 0 &&
                  hasPhoneInputMismatch(newEmployeePhone, newEmployeePhoneTouched) && (
                    <p className="mt-1.5 text-xs font-medium text-red-400">
                      {t.phoneFormatError}
                    </p>
                  )}
              </div>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setShowAddEmployee(false);
                    setNewEmployeeError(null);
                  }}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm text-zinc-300 min-h-[44px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={newEmployeeSubmitting}
                  className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white min-h-[44px] disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {newEmployeeSubmitting
                    ? lang === 'ar'
                      ? 'جارٍ الإنشاء...'
                      : 'Création...'
                    : lang === 'ar'
                    ? 'إنشاء الحساب'
                    : 'Créer le compte'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Employee Modal */}
      {editingEmployee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-5 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div className="flex items-center gap-2 min-w-0">
                <Pencil className="h-4 w-4 text-red-500 shrink-0" />
                <h3 className="text-base font-bold text-white truncate">
                  {lang === 'ar' ? 'تعديل بيانات العامل' : 'Modifier l’employé'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingEmployee(null)}
                className="p-2 text-zinc-400 hover:text-white"
                aria-label={t.close}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleUpdateEmployee} className="space-y-4">
              {eeError && (
                <div
                  data-notice-scroll="true"
                  data-notice-tick={modalErrTick}
                  role="alert"
                  className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300"
                >
                  {eeError}
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {lang === 'ar' ? 'إسم و لقب العامل' : 'Nom et prénom de l’employé'}
                </label>
                <input
                  type="text"
                  required
                  dir={resolveSmartInputDir(eeName, lang)}
                  value={eeName}
                  onChange={(e) => setEeName(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {t.phoneLabel}
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={10}
                  dir={eePhone.length > 0 ? 'ltr' : lang === 'ar' ? 'rtl' : 'ltr'}
                  placeholder="05 / 06 / 07..."
                  value={eePhone}
                  onKeyDown={(e) => {
                    if (
                      e.key.length === 1 &&
                      !e.ctrlKey &&
                      !e.metaKey &&
                      !e.altKey &&
                      !/^[0-9٠-٩۰-۹]$/.test(e.key)
                    ) {
                      e.preventDefault();
                    }
                  }}
                  onChange={(e) => {
                    setEePhone(sanitizeDigitsOnly(e.target.value, 10));
                    if (eeError) setEeError(null);
                  }}
                  onBlur={() => setEePhoneTouched(true)}
                  className={`w-full rounded-xl border bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:outline-none min-h-[44px] ${
                    eePhone.trim().length > 0 && hasPhoneInputMismatch(eePhone, eePhoneTouched)
                      ? 'border-red-500'
                      : 'border-zinc-800 focus:border-red-600'
                  }`}
                />
                {eePhone.trim().length > 0 && hasPhoneInputMismatch(eePhone, eePhoneTouched) && (
                  <p className="mt-1.5 text-xs font-medium text-red-400">
                    {t.phoneFormatError}
                  </p>
                )}
              </div>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => setEditingEmployee(null)}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm text-zinc-300 hover:bg-zinc-800 min-h-[44px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={eeBusy}
                  className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 min-h-[44px]"
                >
                  {eeBusy
                    ? '...'
                    : lang === 'ar'
                    ? 'حفظ التعديلات'
                    : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Company Direct Modal */}
      {showAddCompany && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <h3 className="text-base font-bold text-white">
                {lang === 'ar' ? 'إنشاء حساب مؤسسة مباشرة' : 'Créer un compte entreprise'}
              </h3>
              <button
                type="button"
                onClick={() => setShowAddCompany(false)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateCompanyDirect} className="space-y-3.5">
              {ncError && (
                <div
                  data-notice-scroll="true"
                  data-notice-tick={modalErrTick}
                  role="alert"
                  className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300"
                >
                  {ncError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setNcType('public')}
                  className={`rounded-xl border py-2 text-xs font-medium ${
                    ncType === 'public'
                      ? 'border-red-600 bg-red-600/15 text-white'
                      : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                  }`}
                >
                  {t.companyTypePublic}
                </button>
                <button
                  type="button"
                  onClick={() => setNcType('private')}
                  className={`rounded-xl border py-2 text-xs font-medium ${
                    ncType === 'private'
                      ? 'border-red-600 bg-red-600/15 text-white'
                      : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                  }`}
                >
                  {t.companyTypePrivate}
                </button>
              </div>
              <input
                type="text"
                required
                dir={resolveSmartInputDir(ncName, lang)}
                placeholder={t.companyName}
                value={ncName}
                onChange={(e) => setNcName(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white"
              />
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={60}
                dir={ncNis.length > 0 ? 'ltr' : lang === 'ar' ? 'rtl' : 'ltr'}
                placeholder={`${t.nisLabel} (${t.nisHint})`}
                value={ncNis}
                onKeyDown={(e) => {
                  if (
                    e.key.length === 1 &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    !e.altKey &&
                    !/^[0-9٠-٩۰-۹]$/.test(e.key)
                  ) {
                    e.preventDefault();
                  }
                }}
                onChange={(e) => setNcNis(sanitizeDigitsOnly(e.target.value, 60))}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  dir={resolveSmartInputDir(ncManager, lang)}
                  placeholder={t.managerName}
                  value={ncManager}
                  onChange={(e) => setNcManager(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white"
                />
                <div>
                  <input
                    type="tel"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={10}
                    required
                    dir={ncPhone.length > 0 ? 'ltr' : lang === 'ar' ? 'rtl' : 'ltr'}
                    placeholder={t.phoneLabel}
                    value={ncPhone}
                    onKeyDown={(e) => {
                      if (
                        e.key.length === 1 &&
                        !e.ctrlKey &&
                        !e.metaKey &&
                        !e.altKey &&
                        !/^[0-9٠-٩۰-۹]$/.test(e.key)
                      ) {
                        e.preventDefault();
                      }
                    }}
                    onChange={(e) => {
                      setNcPhone(sanitizeDigitsOnly(e.target.value, 10));
                      if (ncError) setNcError(null);
                    }}
                    onBlur={() => setNcPhoneTouched(true)}
                    className={`w-full rounded-xl border bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:outline-none ${
                      ncPhone.trim().length > 0 && hasPhoneInputMismatch(ncPhone, ncPhoneTouched)
                        ? 'border-red-500'
                        : 'border-zinc-800'
                    }`}
                  />
                  {ncPhone.trim().length > 0 && hasPhoneInputMismatch(ncPhone, ncPhoneTouched) && (
                    <p className="mt-1 text-[11px] font-medium text-red-400">
                      {t.phoneFormatError}
                    </p>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="email"
                  required
                  dir="ltr"
                  placeholder={t.emailLabel}
                  value={ncEmail}
                  onChange={(e) => setNcEmail(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white"
                />
                <select
                  value={ncWilaya}
                  onChange={(e) => setNcWilaya(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white"
                >
                  {wilayas.map((w) => (
                    <option key={w.code} value={w.code}>
                      {lang === 'ar' ? w.nameAr : w.nameFr}
                    </option>
                  ))}
                </select>
              </div>
              <input
                type="text"
                required
                dir={resolveSmartInputDir(ncAddress, lang)}
                placeholder={t.addressLabel}
                value={ncAddress}
                onChange={(e) => setNcAddress(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white"
              />
              <button
                type="submit"
                disabled={ncSubmitting}
                className="w-full rounded-xl bg-red-600 py-3 text-sm font-semibold text-white min-h-[44px] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {ncSubmitting
                  ? lang === 'ar'
                    ? 'جارٍ إنشاء الحساب...'
                    : 'Création en cours...'
                  : lang === 'ar'
                  ? 'إنشاء الحساب وتوليد البيانات'
                  : 'Créer le compte'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Edit Company Modal */}
      {editingCompany && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div className="flex items-center gap-2 min-w-0">
                <Pencil className="h-4 w-4 text-red-500 shrink-0" />
                <h3 className="text-base font-bold text-white truncate">
                  {lang === 'ar' ? 'تعديل بيانات المؤسسة' : 'Modifier les données de l’entreprise'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingCompany(null)}
                className="p-2 text-zinc-400 hover:text-white"
                aria-label={t.close}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleUpdateCompany} className="space-y-3.5">
              {ecError && (
                <div
                  data-notice-scroll="true"
                  data-notice-tick={modalErrTick}
                  role="alert"
                  className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300"
                >
                  {ecError}
                </div>
              )}
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
                  {t.companyTypeLabel}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setEcType('public')}
                    className={`rounded-xl border py-2 text-xs font-medium min-h-[40px] ${
                      ecType === 'public'
                        ? 'border-red-600 bg-red-600/15 text-white'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                    }`}
                  >
                    {t.companyTypePublic}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEcType('private')}
                    className={`rounded-xl border py-2 text-xs font-medium min-h-[40px] ${
                      ecType === 'private'
                        ? 'border-red-600 bg-red-600/15 text-white'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400'
                    }`}
                  >
                    {t.companyTypePrivate}
                  </button>
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                  {t.companyName}
                </label>
                <input
                  type="text"
                  required
                  dir={resolveSmartInputDir(ecName, lang)}
                  placeholder={t.companyName}
                  value={ecName}
                  onChange={(e) => setEcName(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                  {t.nisLabel} ({t.nisHint})
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={60}
                  dir={ecNis.length > 0 ? 'ltr' : lang === 'ar' ? 'rtl' : 'ltr'}
                  placeholder={`${t.nisLabel} (${t.nisHint})`}
                  value={ecNis}
                  onKeyDown={(e) => {
                    if (
                      e.key.length === 1 &&
                      !e.ctrlKey &&
                      !e.metaKey &&
                      !e.altKey &&
                      !/^[0-9٠-٩۰-۹]$/.test(e.key)
                    ) {
                      e.preventDefault();
                    }
                  }}
                  onChange={(e) => setEcNis(sanitizeDigitsOnly(e.target.value, 60))}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                    {t.managerName}
                  </label>
                  <input
                    type="text"
                    required
                    dir={resolveSmartInputDir(ecManager, lang)}
                    placeholder={t.managerName}
                    value={ecManager}
                    onChange={(e) => setEcManager(e.target.value)}
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                    {t.phoneLabel}
                  </label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    maxLength={10}
                    required
                    dir={ecPhone.length > 0 ? 'ltr' : lang === 'ar' ? 'rtl' : 'ltr'}
                    placeholder={t.phoneLabel}
                    value={ecPhone}
                    onKeyDown={(e) => {
                      if (
                        e.key.length === 1 &&
                        !e.ctrlKey &&
                        !e.metaKey &&
                        !e.altKey &&
                        !/^[0-9٠-٩۰-۹]$/.test(e.key)
                      ) {
                        e.preventDefault();
                      }
                    }}
                    onChange={(e) => {
                      setEcPhone(sanitizeDigitsOnly(e.target.value, 10));
                      if (ecError) setEcError(null);
                    }}
                    onBlur={() => setEcPhoneTouched(true)}
                    className={`w-full rounded-xl border bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:outline-none min-h-[44px] ${
                      ecPhone.trim().length > 0 && hasPhoneInputMismatch(ecPhone, ecPhoneTouched)
                        ? 'border-red-500'
                        : 'border-zinc-800 focus:border-red-600'
                    }`}
                  />
                  {ecPhone.trim().length > 0 && hasPhoneInputMismatch(ecPhone, ecPhoneTouched) && (
                    <p className="mt-1 text-[11px] font-medium text-red-400">
                      {t.phoneFormatError}
                    </p>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                    {t.emailLabel}
                  </label>
                  <input
                    type="email"
                    required
                    dir="ltr"
                    placeholder={t.emailLabel}
                    value={ecEmail}
                    onChange={(e) => setEcEmail(e.target.value)}
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                    {t.wilayaLabel}
                  </label>
                  <select
                    value={ecWilaya}
                    onChange={(e) => setEcWilaya(e.target.value)}
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                  >
                    {wilayas.map((w) => (
                      <option key={w.code} value={w.code}>
                        {lang === 'ar' ? w.nameAr : w.nameFr}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-zinc-400 mb-1">
                  {t.addressLabel}
                </label>
                <input
                  type="text"
                  required
                  dir={resolveSmartInputDir(ecAddress, lang)}
                  placeholder={t.addressLabel}
                  value={ecAddress}
                  onChange={(e) => setEcAddress(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>
              <div className="flex gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setEditingCompany(null)}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm text-zinc-300 hover:bg-zinc-800 min-h-[44px]"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={ecBusy}
                  className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 min-h-[44px]"
                >
                  {ecBusy
                    ? '...'
                    : lang === 'ar'
                    ? 'حفظ التعديلات'
                    : 'Enregistrer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confidential Admin Internal Notes Modal */}
      {noteModalCompany && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Lock className="h-4 w-4 text-amber-400 shrink-0" />
                  <h3 className="text-base font-bold text-white truncate">
                    {lang === 'ar'
                      ? 'ملاحظات داخلية سرّية للإدارة'
                      : 'Notes internes confidentielles (Admin)'}
                  </h3>
                </div>
                <p className="text-xs text-zinc-400 mt-1 truncate">
                  <BidiText text={noteModalCompany.name} />
                </p>
              </div>
              <button
                type="button"
                onClick={() => setNoteModalCompany(null)}
                className="p-2 text-zinc-400 hover:text-white shrink-0"
                aria-label={t.close}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-amber-800/60 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-300 leading-relaxed">
              {lang === 'ar'
                ? 'هذه الملاحظات محفوظة لملف الإدارة فقط، ولا يمكن للمؤسسة أو العمال رؤيتها إطلاقاً في أي شاشة.'
                : 'Ces notes sont strictement réservées à l’administration et ne sont jamais visibles par l’entreprise ni les employés.'}
            </div>

            {noteError && (
              <div
                data-notice-scroll="true"
                data-notice-tick={modalErrTick}
                role="alert"
                className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300"
              >
                {noteError}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSaveInternalNotes(false);
              }}
              className="space-y-3.5"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="admin-internal-notes-textarea"
                    className="text-xs font-medium text-zinc-300"
                  >
                    {lang === 'ar' ? 'نص الملاحظة الداخلية' : 'Contenu de la note interne'}
                  </label>
                  <span className="font-mono-tabular text-[11px] text-zinc-500">
                    {noteDraft.length} / 2000
                  </span>
                </div>
                <textarea
                  id="admin-internal-notes-textarea"
                  rows={5}
                  maxLength={2000}
                  dir={resolveSmartInputDir(noteDraft, lang, { multiline: true })}
                  value={noteDraft}
                  onChange={(e) => {
                    setNoteDraft(e.target.value);
                    if (noteError) setNoteError(null);
                  }}
                  placeholder={
                    lang === 'ar'
                      ? 'مثال: شروط الدفع أو خصم متفق عليه، تفاصيل الدخول للمقر، رقم هاتف إضافي، تنبيه حول التأخر في التسديد...'
                      : 'Ex. : conditions de paiement, remise convenue, accès au site, contact secondaire...'
                  }
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-3 text-sm text-white placeholder-zinc-600 focus:border-amber-500 focus:outline-none resize-y leading-relaxed"
                />
                {noteModalCompany.admin_internal_notes_updated_at && (
                  <p className="mt-1.5 text-[11px] text-zinc-500 font-mono-tabular">
                    {lang === 'ar' ? 'آخر تحديث:' : 'Dernière mise à jour :'}{' '}
                    {formatYmdToDmy(noteModalCompany.admin_internal_notes_updated_at)}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {noteModalCompany.admin_internal_notes ? (
                  <button
                    type="button"
                    disabled={noteBusy}
                    onClick={() => handleSaveInternalNotes(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-red-600/40 bg-red-600/10 px-3.5 py-2.5 text-xs font-semibold text-red-400 hover:bg-red-600/20 disabled:opacity-50 min-h-[44px] whitespace-nowrap"
                  >
                    <Trash2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{lang === 'ar' ? 'مسح الملاحظة' : 'Effacer'}</span>
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-2.5 ms-auto">
                  <button
                    type="button"
                    disabled={noteBusy}
                    onClick={() => setNoteModalCompany(null)}
                    className="rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-sm text-zinc-300 hover:bg-zinc-800 disabled:opacity-50 min-h-[44px] whitespace-nowrap"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="submit"
                    disabled={noteBusy}
                    className="rounded-xl bg-red-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 min-h-[44px] whitespace-nowrap"
                  >
                    {noteBusy
                      ? '...'
                      : lang === 'ar'
                      ? 'حفظ الملاحظة'
                      : 'Enregistrer'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Create Maintenance Order for Approved/Permanent Company (and Periodic Maintenance Due) */}
      {showCreateOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <h3 className="text-base font-bold text-white">
                {coPeriodicNotifId
                  ? lang === 'ar'
                    ? 'فتح طلب صيانة دورية'
                    : 'Ouvrir une commande de maintenance périodique'
                  : lang === 'ar'
                  ? 'إنشاء طلب صيانة لمؤسسة'
                  : 'Créer une commande de maintenance'}
              </h3>
              <button
                type="button"
                disabled={coSubmitBusy}
                onClick={() => {
                  setShowCreateOrder(false);
                  setCoPeriodicNotifId(null);
                  setCoPeriodicCompanyName('');
                }}
                className="p-2 text-zinc-400 hover:text-white disabled:opacity-50"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateOrderDirect} noValidate className="space-y-4">
              {coError && (
                <div
                  role="alert"
                  data-notice-scroll="true"
                  data-notice-tick={modalErrTick}
                  className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs font-medium text-red-300"
                >
                  {coError}
                </div>
              )}
              {coPeriodicNotifId ? (
                <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 space-y-0.5">
                  <div className="text-[11px] font-medium text-zinc-400">{t.companyName}</div>
                  <div className="text-sm font-bold text-white">
                    <BidiText text={selectedCreateCompany?.name || coPeriodicCompanyName} />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    {t.companyName}
                  </label>
                  <select
                    dir="auto"
                    required
                    value={coCompanyId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setCoCompanyId(nextId);
                      applyCompanyMaintenanceDefaults(nextId);
                    }}
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-sm text-white"
                  >
                    <option value="">{lang === 'ar' ? 'اختر المؤسسة...' : 'Choisir...'}</option>
                    {companyOptions.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({getWilayaName(c.wilaya_code)})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Section 20.2.4: Alert Admin when opening order for public company with unpaid order */}
              {selectedCreateCompany &&
                selectedCreateCompany.company_type === 'public' &&
                (selectedCreateCompany.unpaid_orders_count ?? 0) > 0 && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>
                      {lang === 'ar'
                        ? `تنبيه: هذه المؤسسة العمومية لديها ${selectedCreateCompany.unpaid_orders_count} طلب سابق غير مدفوع.`
                        : `Alerte : cet établissement public a ${selectedCreateCompany.unpaid_orders_count} commande(s) impayée(s).`}
                    </span>
                  </div>
                )}

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {t.approxCount}
                </label>
                <input
                  type="number"
                  min={1}
                  required
                  value={coApprox}
                  onChange={(e) => setCoApprox(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>

              <div className="min-w-0">
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {lang === 'ar' ? 'يوم انتهاء الصلاحية' : t.nearestExpiry}
                </label>
                <ExpiryDateInput
                  lang={lang}
                  value={coExpiry}
                  onChange={(nextIso) => {
                    setCoExpiry(nextIso);
                    if (coError) setCoError(null);
                  }}
                  onValidationChange={setCoExpiryValidation}
                  ariaLabel={lang === 'ar' ? 'يوم انتهاء الصلاحية' : t.nearestExpiry}
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {t.assignedWorker} ({lang === 'ar' ? 'اختياري' : 'optionnel'})
                </label>
                <select
                  value={coEmpId}
                  onChange={(e) => setCoEmpId(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-sm text-white"
                >
                  <option value="">{lang === 'ar' ? 'إسناد لاحقاً' : 'Assigner plus tard'}</option>
                  {employeeOptions
                    .filter((e) => e.is_active === 1)
                    .map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.full_name}
                      </option>
                    ))}
                </select>
              </div>

              <button
                type="submit"
                disabled={coSubmitBusy}
                className="w-full rounded-xl bg-red-600 py-3 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-60 min-h-[44px]"
              >
                {coSubmitBusy
                  ? lang === 'ar'
                    ? 'جاري فتح الطلب...'
                    : 'Création en cours...'
                  : coPeriodicNotifId
                  ? lang === 'ar'
                    ? 'تأكيد وفتح طلب الصيانة'
                    : 'Confirmer et ouvrir la commande'
                  : lang === 'ar'
                  ? 'إنشاء الطلب'
                  : 'Créer la commande'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Actual Count Prompt for Admin when marking 'collected' */}
      {collectPromptOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <h3 className="text-base font-bold text-white">
              {lang === 'ar' ? 'إدخال العدد الحقيقي للقارورات' : 'Saisir la quantité réelle'}
            </h3>
            <input
              type="number"
              min={1}
              value={collectActualInput}
              onChange={(e) => setCollectActualInput(e.target.value)}
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-base font-mono-tabular text-white"
            />
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setCollectPromptOrder(null)}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-xs text-zinc-300"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = collectPromptOrder;
                  setCollectPromptOrder(null);
                  await handleOrderStatusChange(target, 'collected', {
                    actualCount: Number(collectActualInput),
                  });
                }}
                className="flex-1 rounded-xl bg-red-600 py-2.5 text-xs font-semibold text-white"
              >
                {t.confirm}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Order Details, Payment & Audit Log Modal */}
      {selectedOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-2xl rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-5 max-h-[90dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-4">
              <div>
                <div className="font-mono-tabular text-lg font-bold text-white">
                  {selectedOrder.serial_number}
                </div>
                <div className="text-xs text-zinc-400">
                  <BidiText text={selectedOrder.company_name} /> ·{' '}
                  <span dir="ltr" className="font-mono-tabular">
                    {selectedOrder.company_phone}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setSelectedOrder(null);
                }}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Extinguisher Counts Summary (actual_count editable until paid & active) */}
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3">
                <div className="text-[11px] text-zinc-500">{t.approxCount}</div>
                <div className="font-mono-tabular text-base font-bold text-white mt-0.5">
                  {selectedOrder.approximate_count}
                </div>
              </div>
              <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-zinc-500">{t.actualCount}</span>
                  {selectedOrder.actual_count !== null &&
                    (selectedOrder.payment_status === 'paid' || selectedOrder.is_disabled === 1 ? (
                      <span className="inline-flex items-center gap-1 text-[10px] text-zinc-500">
                        <Lock className="h-3 w-3" />
                        <span>
                          {selectedOrder.is_disabled === 1
                            ? lang === 'ar'
                              ? 'معطّل'
                              : 'Désactivé'
                            : lang === 'ar'
                            ? 'مقفل بعد الدفع'
                            : 'Verrouillé'}
                        </span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => openEditActualCount(selectedOrder)}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-zinc-200 hover:border-amber-500/60 hover:text-amber-300"
                      >
                        <Pencil className="h-3 w-3" />
                        <span>{lang === 'ar' ? 'تعديل' : 'Modifier'}</span>
                      </button>
                    ))}
                </div>
                <div className="font-mono-tabular text-base font-bold text-emerald-400 mt-0.5">
                  {selectedOrder.actual_count ?? '—'}
                </div>
              </div>
            </div>

            {/* Read-Only Financial Summary (Payment Actions live strictly once on Delivered Cards) */}
            <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white">
                  {lang === 'ar' ? 'الوضعية المالية للعملية' : 'Situation financière'}
                </span>
                <PaymentStatusText status={selectedOrder.payment_status} lang={lang} />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-3 py-2">
                  <div className="text-[11px] text-zinc-500">
                    {lang === 'ar' ? 'المبلغ المسجل' : 'Montant enregistré'}
                  </div>
                  <div className="font-mono-tabular text-sm font-bold text-white mt-0.5">
                    {selectedOrder.amount_dzd !== null
                      ? `${selectedOrder.amount_dzd.toLocaleString()} ${t.dzd}`
                      : selectedOrder.invoice
                      ? `${formatCentimesFr(selectedOrder.invoice.total_ttc_centimes)} ${t.dzd}`
                      : lang === 'ar'
                      ? 'بانتظار الفاتورة الرسمية'
                      : 'En attente de facture'}
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-3 py-2">
                  <div className="text-[11px] text-zinc-500">
                    {lang === 'ar' ? 'الفاتورة الرسمية' : 'Facture officielle'}
                  </div>
                  <div className="font-mono-tabular text-sm font-semibold text-zinc-200 mt-0.5">
                    {selectedOrder.invoice
                      ? `${selectedOrder.invoice.invoice_number} (${
                          selectedOrder.invoice.status === 'sent'
                            ? lang === 'ar'
                              ? 'مرسلة'
                              : 'envoyée'
                            : lang === 'ar'
                            ? 'مسودة'
                            : 'brouillon'
                        })`
                      : lang === 'ar'
                      ? 'لم تُنشأ بعد'
                      : 'Non créée'}
                  </div>
                </div>
              </div>
            </div>

            {/* Full Status & Operations Audit Log */}
            <div className="space-y-2.5">
              <h4 className="text-xs font-bold text-zinc-300">{t.changeLog}</h4>
              <div className="space-y-2 max-h-60 overflow-y-auto">
                {selectedOrder.logs.map((log) => {
                  const isActionLog =
                    log.previous_status !== null &&
                    log.previous_status === log.new_status &&
                    Boolean(log.note);
                  return (
                    <div
                      key={log.id}
                      className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-white">
                          <BidiText text={log.changed_by_name} />
                          {log.is_undo === 1 && (
                            <span className="ms-2 text-amber-400">
                              ({lang === 'ar' ? 'تراجع/إلغاء' : 'Annulation'})
                            </span>
                          )}
                        </span>
                        <span className="font-mono-tabular text-zinc-400">
                          {log.changed_at_date} · {log.changed_at_time}
                        </span>
                      </div>
                      {isActionLog ? (
                        <div className="text-zinc-200 leading-relaxed">
                          <BidiText text={log.note} multiline />
                        </div>
                      ) : (
                        <>
                          <div className="text-zinc-400">
                            {log.previous_status
                              ? `${STATUS_LABELS[log.previous_status][lang]} → `
                              : ''}
                            <span className="text-zinc-200">
                              {STATUS_LABELS[log.new_status][lang]}
                            </span>
                          </div>
                          {log.note && (
                            <div className="text-[11px] text-zinc-400 leading-relaxed">
                              <BidiText text={log.note} multiline />
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Edit Actual Count Modal (Editable after confirmation until payment is confirmed) */}
      {editActualOrder && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/85 p-4">
          <form
            onSubmit={handleUpdateActualCount}
            className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4 max-h-[90dvh] overflow-y-auto overscroll-contain"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  {lang === 'ar' ? 'تعديل العدد الحقيقي للقارورات' : 'Modifier la quantité réelle'}
                </h3>
                <p className="font-mono-tabular text-xs text-zinc-400 mt-0.5">
                  {editActualOrder.serial_number} ·{' '}
                  <BidiText text={editActualOrder.company_name} />
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditActualOrder(null)}
                className="p-1.5 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-300">
                {t.actualCount}
              </label>
              <input
                type="number"
                min={1}
                step={1}
                required
                autoFocus
                value={editActualInput}
                onChange={(e) => {
                  setEditActualInput(e.target.value);
                  if (editActualError) setEditActualError(null);
                }}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-base font-mono-tabular text-white focus:border-red-500 focus:outline-none"
              />
            </div>

            {editActualError && (
              <div
                data-notice-scroll="true"
                data-notice-tick={modalErrTick}
                role="alert"
                className="rounded-xl border border-red-900/60 bg-red-950/40 px-3 py-2 text-xs text-red-300"
              >
                {editActualError}
              </div>
            )}

            <div className="flex gap-3 pt-1">
              <button
                type="button"
                onClick={() => setEditActualOrder(null)}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-xs text-zinc-300 min-h-[42px]"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={editActualBusy}
                className="flex-1 rounded-xl bg-red-600 py-2.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 min-h-[42px]"
              >
                {editActualBusy ? '...' : t.save}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Employee Activity Modal */}
      {empActivity && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4 max-h-[85dvh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  <BidiText text={empActivity.employee.full_name} />
                </h3>
                <div className="font-mono-tabular text-xs text-zinc-400">
                  {empActivity.employee.username}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEmpActivity(null)}
                className="p-2 text-zinc-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-2">
              <h4 className="text-xs font-bold text-zinc-300">
                {lang === 'ar' ? 'العمليات المسندة' : 'Opérations assignées'}
              </h4>
              {empActivity.assignedOrders.length === 0 ? (
                <p className="text-xs text-zinc-500">{t.noOrdersYet}</p>
              ) : (
                empActivity.assignedOrders.map((o) => (
                  <div
                    key={o.id}
                    className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs flex justify-between"
                  >
                    <span className="font-mono-tabular text-white">
                      {o.serial_number} · <BidiText text={o.company_name} />
                    </span>
                    <StatusLabel status={o.status} lang={lang} />
                  </div>
                ))
              )}
            </div>

            <div className="space-y-2 pt-2">
              <h4 className="text-xs font-bold text-zinc-300">
                {lang === 'ar' ? 'سجل التغييرات' : 'Journal d’activité'}
              </h4>
              {empActivity.logs.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  {lang === 'ar' ? 'لا يوجد نشاط مسجل بعد.' : 'Aucune activité.'}
                </p>
              ) : (
                empActivity.logs.map((l) => (
                  <div
                    key={l.id}
                    className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs space-y-1"
                  >
                    <div className="flex justify-between">
                      <span className="font-mono-tabular text-white">{l.serial_number}</span>
                      <span className="font-mono-tabular text-zinc-400">
                        {l.changed_at_date} · {l.changed_at_time}
                      </span>
                    </div>
                    <div className="text-zinc-400">
                      {l.previous_status ? `${STATUS_LABELS[l.previous_status][lang]} → ` : ''}
                      {STATUS_LABELS[l.new_status][lang]}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Maintenance Report Form / Preview / Send Modal */}
      {activeReportModal && (
        <MaintenanceReportModal
          lang={lang}
          mode={activeReportModal.mode}
          orderId={activeReportModal.order.id}
          orderSerialNumber={activeReportModal.order.serial_number}
          companyName={activeReportModal.order.company_name}
          companyPhone={activeReportModal.order.company_phone}
          companyEmail={activeReportModal.order.company_email || ''}
          initialReport={activeReportModal.order.maintenance_report ?? null}
          onClose={() => setActiveReportModal(null)}
          onReportSaved={(savedReport) => {
            setOrders((prev) =>
              prev.map((o) =>
                o.id === savedReport.order_id ? { ...o, maintenance_report: savedReport } : o
              )
            );
            setActiveReportModal((prev) =>
              prev && prev.order.id === savedReport.order_id
                ? {
                    ...prev,
                    order: { ...prev.order, maintenance_report: savedReport },
                  }
                : prev
            );
            notifyOk(
              lang === 'ar'
                ? 'تم حفظ بيانات التقرير بنجاح. يمكنك الآن معاينة التقرير وإرساله.'
                : 'Données du rapport enregistrées. Vous pouvez maintenant l’apercevoir et l’envoyer.'
            );
          }}
          onReportSent={(sentReport, message) => {
            setOrders((prev) =>
              prev.map((o) =>
                o.id === sentReport.order_id ? { ...o, maintenance_report: sentReport } : o
              )
            );
            setActiveReportModal(null);
            notifyOk(message);
            void loadShared();
          }}
          onReportSynced={(syncedReport) => {
            setOrders((prev) =>
              prev.map((o) =>
                o.id === syncedReport.order_id ? { ...o, maintenance_report: syncedReport } : o
              )
            );
          }}
          onNotifyErr={notifyErr}
        />
      )}

      {/* Official Invoice Creation / Preview / One-Time Send Modal */}
      {activeInvoiceOrder && (
        <InvoiceModal
          lang={lang}
          orderKind="maintenance"
          orderId={activeInvoiceOrder.id}
          orderSerialNumber={activeInvoiceOrder.serial_number}
          companyName={activeInvoiceOrder.company_name}
          companyPhone={activeInvoiceOrder.company_phone}
          companyEmail={activeInvoiceOrder.company_email || ''}
          initialInvoice={activeInvoiceOrder.invoice ?? null}
          onClose={() => setActiveInvoiceOrder(null)}
          onInvoiceSaved={(savedInvoice) => {
            setOrders((prev) =>
              prev.map((o) =>
                o.id === savedInvoice.order_id ? { ...o, invoice: savedInvoice } : o
              )
            );
            setActiveInvoiceOrder((prev) =>
              prev && prev.id === savedInvoice.order_id
                ? { ...prev, invoice: savedInvoice }
                : prev
            );
          }}
          onInvoiceSent={(sentInvoice, message) => {
            setOrders((prev) =>
              prev.map((o) =>
                o.id === sentInvoice.order_id ? { ...o, invoice: sentInvoice } : o
              )
            );
            setActiveInvoiceOrder(null);
            notifyOk(message);
            void loadShared();
          }}
          onInvoiceSynced={(syncedInvoice) => {
            setOrders((prev) =>
              prev.map((o) =>
                o.id === syncedInvoice.order_id ? { ...o, invoice: syncedInvoice } : o
              )
            );
          }}
          onNotifyErr={notifyErr}
        />
      )}

      {/* Read-Only Invoice Amount Payment & Collection Confirmation Modal */}
      {confirmCollectOrder && confirmCollectOrder.invoice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-md rounded-2xl border border-emerald-500/40 bg-[#121216] p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-bold text-white">
                  <DollarSign className="h-4 w-4 text-emerald-400 shrink-0" />
                  <span>
                    {lang === 'ar'
                      ? 'تأكيد الدفع والتحصيل المالي'
                      : 'Confirmation de paiement & encaissement'}
                  </span>
                </div>
                <p className="text-xs text-zinc-400">
                  <BidiText text={confirmCollectOrder.company_name} /> ·{' '}
                  <span className="font-mono-tabular text-zinc-200">
                    {confirmCollectOrder.serial_number}
                  </span>
                </p>
              </div>
              <button
                type="button"
                disabled={confirmCollectBusy}
                onClick={() => setConfirmCollectOrder(null)}
                className="p-1.5 text-zinc-400 hover:text-white disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {confirmCollectError && (
              <div
                role="alert"
                data-notice-scroll="true"
                data-notice-tick={modalErrTick}
                className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs font-medium text-red-300"
              >
                {confirmCollectError}
              </div>
            )}

            <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/20 p-4 space-y-2.5 text-center">
              <div className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-emerald-300">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                <span>
                  {lang === 'ar'
                    ? 'مبلغ الفاتورة الإجمالي (غير قابل للتعديل)'
                    : 'Montant total de la facture (non modifiable)'}
                </span>
              </div>
              <div
                dir="ltr"
                className="font-mono-tabular text-2xl sm:text-3xl font-extrabold text-emerald-400 select-none"
              >
                {formatCentimesFr(confirmCollectOrder.invoice.total_ttc_centimes)} DZD
              </div>
              <div className="text-[11px] text-zinc-400 font-mono-tabular">
                {lang === 'ar' ? 'فاتورة رقم:' : 'Facture N° :'}{' '}
                <span className="text-zinc-200 font-semibold">
                  {confirmCollectOrder.invoice.invoice_number}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={confirmCollectBusy}
                onClick={() => setConfirmCollectOrder(null)}
                className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-zinc-300 hover:text-white disabled:opacity-40 min-h-[42px]"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={confirmCollectBusy}
                onClick={handleConfirmAndCollect}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs sm:text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-40 transition-colors min-h-[42px] whitespace-nowrap"
              >
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  {confirmCollectBusy
                    ? '...'
                    : lang === 'ar'
                    ? 'التأكيد والتحصيل'
                    : 'Confirmer et encaisser'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Standalone Revert Payment Modal (Mandatory Audit Reason) */}
      {revertPaymentModalOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleRevertPayment(revertPaymentModalOrder.id);
            }}
            className="w-full max-w-md rounded-2xl border border-amber-500/40 bg-[#121216] p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <RotateCcw className="h-4 w-4 text-amber-400 shrink-0" />
                  <span>{lang === 'ar' ? 'إلغاء تأكيد الدفع' : 'Annuler la confirmation du paiement'}</span>
                </h3>
                <p className="font-mono-tabular text-xs text-zinc-400 mt-0.5">
                  {revertPaymentModalOrder.serial_number} ·{' '}
                  <BidiText text={revertPaymentModalOrder.company_name} />
                </p>
              </div>
              <button
                type="button"
                disabled={paymentBusy}
                onClick={() => {
                  setRevertPaymentModalOrder(null);
                  setRevertPaymentReason('');
                  setRevertPaymentError(null);
                }}
                className="p-1.5 text-zinc-400 hover:text-white disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {revertPaymentError && (
              <div
                role="alert"
                data-notice-scroll="true"
                data-notice-tick={modalErrTick}
                className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs font-medium text-red-300"
              >
                {revertPaymentError}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-amber-300">
                {lang === 'ar'
                  ? 'سبب إلغاء تأكيد الدفع (إلزامي ويُوثّق في السجل):'
                  : 'Motif d’annulation du paiement (obligatoire, journalisé) :'}
              </label>
              <input
                type="text"
                maxLength={250}
                autoFocus
                dir={resolveSmartInputDir(revertPaymentReason, lang)}
                value={revertPaymentReason}
                onChange={(e) => {
                  setRevertPaymentReason(e.target.value);
                  if (revertPaymentError) setRevertPaymentError(null);
                }}
                placeholder={
                  lang === 'ar'
                    ? 'مثال: خطأ في المبلغ المسجّل أو تأكيد بالخطأ...'
                    : 'Ex : erreur de montant ou confirmation accidentelle...'
                }
                className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 text-xs sm:text-sm text-white focus:border-amber-500 focus:outline-none min-h-[42px]"
              />
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={paymentBusy}
                onClick={() => {
                  setRevertPaymentModalOrder(null);
                  setRevertPaymentReason('');
                  setRevertPaymentError(null);
                }}
                className="rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs font-semibold text-zinc-300 hover:text-white disabled:opacity-40 min-h-[42px]"
              >
                {t.cancel}
              </button>
              <button
                type="submit"
                disabled={paymentBusy || revertPaymentReason.trim().length < 3}
                className="rounded-xl bg-amber-600 px-5 py-2.5 text-xs font-bold text-white hover:bg-amber-700 disabled:opacity-40 min-h-[42px]"
              >
                {paymentBusy
                  ? '...'
                  : lang === 'ar'
                  ? 'تأكيد إلغاء الدفع'
                  : 'Confirmer l’annulation'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Sequential 5-Step "test" Full Platform Simulator Modal (Lazy-loaded) */}
      <Suspense fallback={null}>
        {showTestWizard && (
          <AdminTestWizardModal
            lang={lang}
            wilayas={wilayas}
            employeeOptions={employeeOptions}
            truckOptions={truckOptions}
            onClose={async (targetTab) => {
              setShowTestWizard(false);
              if (targetTab === 'orders') {
                handleSelectTab('orders');
              } else if (targetTab === 'cylinder_sales') {
                handleSelectTab('cylinder_sales');
              }
              await Promise.all([loadAll(), loadSystemLogs()]);
            }}
            onDataChanged={async () => {
              await Promise.all([loadAll(), loadSystemLogs()]);
            }}
          />
        )}
      </Suspense>
    </div>
  );
};
