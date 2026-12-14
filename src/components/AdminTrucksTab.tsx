import { Pencil, Plus, Trash2, Truck, X } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import type { Lang } from '../i18n';
import { apiFetch, getSafeErrorMessage } from '../lib/api';
import { resolveSmartInputDir } from '../lib/bidi';
import { BidiText } from './BidiText';

export interface TruckOptionRecord {
  id: string;
  seq_number: number;
  truck_number: string;
  brand: string;
  name: string;
  plate_number: string;
}

interface TruckDetailRecord extends TruckOptionRecord {
  created_at: string;
  updated_at: string;
  total_orders: number;
  active_orders: number;
}

interface AdminTrucksTabProps {
  lang: Lang;
  lastSocketTick: number;
  onTrucksChanged: () => void;
  onNotifyOk: (msg: string) => void;
  onNotifyErr: (err: unknown) => void;
}

export const AdminTrucksTab: React.FC<AdminTrucksTabProps> = ({
  lang,
  lastSocketTick,
  onTrucksChanged,
  onNotifyOk,
  onNotifyErr,
}) => {
  const [trucks, setTrucks] = useState<TruckDetailRecord[]>([]);
  const [nextTruckNumber, setNextTruckNumber] = useState<string>('001');
  const [loading, setLoading] = useState<boolean>(true);

  // Add / Edit modal state
  const [showFormModal, setShowFormModal] = useState(false);
  const [editingTruck, setEditingTruck] = useState<TruckDetailRecord | null>(null);
  const [brandInput, setBrandInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [plateInput, setPlateInput] = useState('');
  const [formError, _setFormError] = useState<string | null>(null);
  const [formErrorTick, setFormErrorTick] = useState(0);
  const setFormError = useCallback((msg: string | null) => {
    _setFormError(msg);
    if (msg) setFormErrorTick((n) => n + 1);
  }, []);
  const [formBusy, setFormBusy] = useState(false);

  // Delete confirmation modal state
  const [deletingTruck, setDeletingTruck] = useState<TruckDetailRecord | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const loadTrucks = useCallback(async () => {
    try {
      const res = await apiFetch<{
        trucks: TruckDetailRecord[];
        nextTruckNumber: string;
      }>('/api/admin/trucks');
      setTrucks(res.trucks);
      setNextTruckNumber(res.nextTruckNumber || '001');
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setLoading(false);
    }
  }, [onNotifyErr]);

  useEffect(() => {
    void loadTrucks();
  }, [loadTrucks, lastSocketTick]);

  const openAddModal = () => {
    setEditingTruck(null);
    setBrandInput('');
    setNameInput('');
    setPlateInput('');
    setFormError(null);
    setShowFormModal(true);
  };

  const openEditModal = (truck: TruckDetailRecord) => {
    setEditingTruck(truck);
    setBrandInput(truck.brand);
    setNameInput(truck.name);
    setPlateInput(truck.plate_number);
    setFormError(null);
    setShowFormModal(true);
  };

  const closeFormModal = () => {
    if (formBusy) return;
    setShowFormModal(false);
    setEditingTruck(null);
    setFormError(null);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedBrand = brandInput.trim();
    const trimmedName = nameInput.trim();
    const trimmedPlate = plateInput.trim();

    if (!trimmedBrand || !trimmedName || !trimmedPlate) {
      setFormError(
        lang === 'ar'
          ? 'يرجى ملء العلامة والاسم والترقيم قبل الحفظ.'
          : 'Veuillez renseigner la marque, le nom et l’immatriculation.'
      );
      return;
    }

    setFormBusy(true);
    try {
      if (editingTruck) {
        await apiFetch(`/api/admin/trucks/${editingTruck.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            brand: trimmedBrand,
            name: trimmedName,
            plateNumber: trimmedPlate,
          }),
        });
        onNotifyOk(
          lang === 'ar'
            ? `تم تحديث بيانات الشاحنة رقم ${editingTruck.truck_number} بنجاح.`
            : `Camion n° ${editingTruck.truck_number} mis à jour avec succès.`
        );
      } else {
        const res = await apiFetch<{ ok: boolean; truck: TruckOptionRecord }>('/api/admin/trucks', {
          method: 'POST',
          body: JSON.stringify({
            brand: trimmedBrand,
            name: trimmedName,
            plateNumber: trimmedPlate,
          }),
        });
        const truckNo = res?.truck?.truck_number || nextTruckNumber;
        onNotifyOk(
          lang === 'ar'
            ? `تمت إضافة الشاحنة بنجاح ومنحها الرقم التلقائي ${truckNo}.`
            : `Camion ajouté avec succès sous le numéro ${truckNo}.`
        );
      }

      setShowFormModal(false);
      setEditingTruck(null);
      await loadTrucks();
      onTrucksChanged();
    } catch (err) {
      setFormError(
        getSafeErrorMessage(err, lang, 'تعذر حفظ بيانات الشاحنة', 'Impossible d’enregistrer le camion')
      );
    } finally {
      setFormBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingTruck || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await apiFetch(`/api/admin/trucks/${deletingTruck.id}`, { method: 'DELETE' });
      onNotifyOk(
        lang === 'ar'
          ? `تم حذف الشاحنة رقم ${deletingTruck.truck_number} (${deletingTruck.brand} ${deletingTruck.name}).`
          : `Camion n° ${deletingTruck.truck_number} supprimé.`
      );
      setDeletingTruck(null);
      await loadTrucks();
      onTrucksChanged();
    } catch (err) {
      onNotifyErr(err);
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-white flex items-center gap-2.5">
            <Truck className="h-5 w-5 text-red-500 shrink-0" />
            <span>{lang === 'ar' ? 'الشاحنات' : 'Camions'}</span>
          </h1>
        </div>

        <button
          type="button"
          onClick={openAddModal}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-red-700 transition-colors min-h-[42px] whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4 shrink-0" />
          <span>{lang === 'ar' ? 'إضافة شاحنة جديدة' : 'Ajouter un camion'}</span>
        </button>
      </div>

      {/* Loading Skeleton */}
      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-44 rounded-2xl border border-zinc-800 bg-[#121216] animate-pulse p-5"
            />
          ))}
        </div>
      ) : trucks.length === 0 ? (
        /* Empty State */
        <div className="rounded-2xl border border-zinc-800 bg-[#121216] p-8 sm:p-12 text-center space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950 text-red-500">
            <Truck className="h-6 w-6" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h2 className="text-base sm:text-lg font-bold text-white">
              {lang === 'ar' ? 'لا توجد شاحنات مسجلة حالياً' : 'Aucun camion enregistré'}
            </h2>
          </div>
        </div>
      ) : (
        /* Populated Trucks Grid */
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {trucks.map((truck) => (
            <div
              key={truck.id}
              className="rounded-2xl border border-zinc-800 bg-[#121216] p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs text-zinc-400">
                      {lang === 'ar' ? 'رقم الشاحنة' : 'Numéro du camion'}
                    </div>
                    <div className="font-mono-tabular text-2xl font-extrabold text-red-500 leading-tight mt-0.5">
                      {truck.truck_number}
                    </div>
                  </div>
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-950 text-zinc-300 shrink-0">
                    <Truck className="h-5 w-5 text-red-500" />
                  </div>
                </div>

                <div className="border-t border-zinc-800/80 pt-3 space-y-2 text-xs sm:text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">
                      {lang === 'ar' ? 'العلامة:' : 'Marque :'}
                    </span>
                    <span className="font-semibold text-white truncate">
                      <BidiText text={truck.brand} />
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">
                      {lang === 'ar' ? 'الاسم:' : 'Nom :'}
                    </span>
                    <span className="font-semibold text-white truncate">
                      <BidiText text={truck.name} />
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-zinc-400 shrink-0">
                      {lang === 'ar' ? 'الترقيم:' : 'Matricule :'}
                    </span>
                    <span
                      dir="ltr"
                      className="font-mono-tabular font-semibold text-zinc-200 truncate"
                    >
                      {truck.plate_number}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 text-xs text-zinc-400 pt-1">
                  <span className="font-mono-tabular">
                    {lang === 'ar'
                      ? `طلبات نشطة: ${truck.active_orders}`
                      : `En cours : ${truck.active_orders}`}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    {lang === 'ar'
                      ? `الإجمالي: ${truck.total_orders}`
                      : `Total : ${truck.total_orders}`}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2.5 border-t border-zinc-800/80 pt-3">
                <button
                  type="button"
                  onClick={() => openEditModal(truck)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-semibold text-zinc-200 hover:border-zinc-600 hover:text-white transition-colors min-h-[40px] whitespace-nowrap"
                >
                  <Pencil className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
                  <span>{lang === 'ar' ? 'تعديل' : 'Modifier'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDeletingTruck(truck)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-red-900/60 bg-red-950/30 px-3 py-2 text-xs font-semibold text-red-400 hover:border-red-600/70 hover:bg-red-950/50 transition-colors min-h-[40px] whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{lang === 'ar' ? 'حذف' : 'Supprimer'}</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add / Edit Truck Modal */}
      {showFormModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-5">
            <div className="flex items-center justify-between gap-2 border-b border-zinc-800 pb-4">
              <div className="flex items-center gap-2.5">
                <Truck className="h-5 w-5 text-red-500 shrink-0" />
                <div>
                  <h2 className="text-base font-bold text-white">
                    {editingTruck
                      ? lang === 'ar'
                        ? `تعديل بيانات الشاحنة ${editingTruck.truck_number}`
                        : `Modifier le camion ${editingTruck.truck_number}`
                      : lang === 'ar'
                      ? 'إضافة شاحنة جديدة'
                      : 'Ajouter un nouveau camion'}
                  </h2>
                  <p className="text-xs text-zinc-400 mt-0.5 font-mono-tabular">
                    {editingTruck
                      ? lang === 'ar'
                        ? `الرقم الثابت للشاحنة: ${editingTruck.truck_number}`
                        : `Numéro attribué : ${editingTruck.truck_number}`
                      : lang === 'ar'
                      ? `سيتم توليد الرقم تلقائياً: ${nextTruckNumber}`
                      : `Numéro généré automatiquement : ${nextTruckNumber}`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={closeFormModal}
                disabled={formBusy}
                className="p-1.5 text-zinc-400 hover:text-white rounded-lg"
                aria-label={lang === 'ar' ? 'إغلاق' : 'Fermer'}
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {formError && (
              <div
                data-notice-scroll="true"
                data-notice-tick={formErrorTick}
                role="alert"
                className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs sm:text-sm text-red-300"
              >
                {formError}
              </div>
            )}

            <form onSubmit={handleSubmitForm} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {lang === 'ar' ? 'العلامة *' : 'Marque *'}
                </label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  dir={resolveSmartInputDir(brandInput, lang)}
                  value={brandInput}
                  onChange={(e) => setBrandInput(e.target.value)}
                  placeholder={lang === 'ar' ? 'مثال: Isuzu أو Hyundai أو Renault' : 'Ex : Isuzu, Hyundai, Renault'}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {lang === 'ar' ? 'الاسم *' : 'Nom / Modèle *'}
                </label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  dir={resolveSmartInputDir(nameInput, lang)}
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder={lang === 'ar' ? 'مثال: NKR أو HD65 أو Master' : 'Ex : NKR, HD65, Master'}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-white placeholder-zinc-600 focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                  {lang === 'ar' ? 'الترقيم *' : 'Immatriculation *'}
                </label>
                <input
                  type="text"
                  required
                  dir="ltr"
                  maxLength={40}
                  value={plateInput}
                  onChange={(e) => setPlateInput(e.target.value)}
                  placeholder="012345-124-25"
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm font-mono-tabular text-white placeholder-zinc-600 focus:border-red-600 focus:outline-none min-h-[44px]"
                />
              </div>

              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={closeFormModal}
                  disabled={formBusy}
                  className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-200 hover:text-white min-h-[44px]"
                >
                  {lang === 'ar' ? 'إلغاء' : 'Annuler'}
                </button>
                <button
                  type="submit"
                  disabled={formBusy}
                  className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 min-h-[44px]"
                >
                  {formBusy
                    ? '...'
                    : editingTruck
                    ? lang === 'ar'
                      ? 'حفظ التعديلات'
                      : 'Enregistrer'
                    : lang === 'ar'
                    ? 'إضافة الشاحنة'
                    : 'Ajouter'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingTruck && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-sm max-h-[90dvh] overflow-y-auto overscroll-contain rounded-2xl border border-zinc-800 bg-[#121216] p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Trash2 className="h-4 w-4 text-red-500 shrink-0" />
                <h2 className="text-base font-bold text-white">
                  {lang === 'ar' ? 'تأكيد حذف الشاحنة' : 'Confirmer la suppression'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => !deleteBusy && setDeletingTruck(null)}
                className="p-1 text-zinc-400 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <p className="text-xs sm:text-sm text-zinc-300 leading-relaxed">
              {lang === 'ar'
                ? `هل تريد فعلاً حذف الشاحنة رقم ${deletingTruck.truck_number} (${deletingTruck.brand} ${deletingTruck.name} · ${deletingTruck.plate_number})؟ سيتم إزالتها من خيارات الشاحنات فوراً.`
                : `Voulez-vous vraiment supprimer le camion n° ${deletingTruck.truck_number} (${deletingTruck.brand} ${deletingTruck.name}) ?`}
            </p>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeletingTruck(null)}
                className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-sm font-medium text-zinc-200 hover:text-white min-h-[44px]"
              >
                {lang === 'ar' ? 'إلغاء' : 'Annuler'}
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={handleConfirmDelete}
                className="flex-1 rounded-xl bg-red-600 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50 min-h-[44px]"
              >
                {deleteBusy ? '...' : lang === 'ar' ? 'حذف نهائي' : 'Supprimer'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
