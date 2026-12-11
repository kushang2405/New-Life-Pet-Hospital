'use client';

import { useMemo, useState, useRef, useEffect } from 'react';
import {
  Receipt, Plus, TrendingUp, DollarSign, AlertCircle, Eye, CheckCircle2, RotateCcw,
  Trash2, FileText, Wallet, ArrowDownRight, ArrowUpRight, PiggyBank, Calendar,
  Tag, Building2, Percent, X, Pill, Search, Syringe,
} from 'lucide-react';
import Shell from '../components/Shell';
import { Pagination, paginate } from '../components/list-controls';
import { Card, Badge, Button, StatCard, EmptyState, Modal, Field, Input, Select, NumberInput, DateInput, Textarea } from '../components/ui';
import { useDB, type Invoice, type Expense, type InvoiceItem, type Payment, type MedStock, type Batch, type PharmacySale, type SaleItem, newId } from '../lib/store';
import {
  invoiceTotals, countsAsRevenue, statusForBalance, nextDocNumber, confirmDelete,
  localDateISO, num, numMin, round2, isZeroMoney,
} from '../lib/helpers';
import { useSettings, formatMoney, formatDate, prefixFor } from '../lib/settings';

type Tab = 'invoices' | 'accounting';
type DocFilter = 'all' | 'Invoice' | 'Estimate' | 'Credit Note' | 'Receipt' | 'Refund';

const DOC_TYPES: Invoice['docType'][] = ['Invoice', 'Estimate', 'Receipt', 'Credit Note', 'Refund'];
const ITEM_CATEGORIES: InvoiceItem['category'][] = ['Consultation', 'Surgery', 'Medication', 'Vaccination', 'Grooming', 'Boarding', 'Product', 'Other'];
const PAYMENT_METHODS: Payment['method'][] = ['Cash', 'Online'];
const EXPENSE_CATEGORIES: Expense['category'][] = ['Rent', 'Utilities', 'Salaries', 'Supplies', 'Equipment', 'Maintenance', 'Marketing', 'Insurance', 'Professional fees', 'Travel', 'Bank charges', 'Taxes', 'Other'];

/* ════════════════════════════════════════════════════════════════════
   Stock Movement Engine (FEFO deduction & reversal)
   ════════════════════════════════════════════════════════════════════ */
type StockPatch = { stock: number; batches?: Batch[] };

const batchSum = (batches: Batch[]) => batches.reduce((s, b) => s + numMin(b.quantity, 0), 0);

const availableOf = (m: MedStock) => {
  const batches = m.batches ?? [];
  return batches.length > 0 ? batchSum(batches) : numMin(m.stock, 0);
};

const workingBatches = (m: MedStock) =>
  (m.batches ?? []).map((b) => ({ ...b, quantity: numMin(b.quantity, 0) }));

const FAR_FUTURE = '9999-12-31';

const fefo = (batches: Batch[]) =>
  batches
    .map((_, i) => i)
    .sort((a, b) => {
      const ea = batches[a].expiry || batches[a].expireAt || FAR_FUTURE;
      const eb = batches[b].expiry || batches[b].expireAt || FAR_FUTURE;
      return ea === eb ? a - b : ea < eb ? -1 : 1;
    });

function deduct(batches: Batch[], qty: number) {
  let left = qty;
  for (const i of fefo(batches)) {
    if (left <= 0) break;
    const take = Math.min(batches[i].quantity, left);
    batches[i].quantity = round2(batches[i].quantity - take);
    left = round2(left - take);
  }
}

function movementPatch(m: MedStock, delta: number): StockPatch {
  const batches = workingBatches(m);
  if (batches.length === 0) return { stock: Math.max(0, round2(numMin(m.stock, 0) + delta)) };
  if (delta < 0) deduct(batches, -delta);
  else if (delta > 0) batches[fefo(batches)[0]].quantity = round2(batches[fefo(batches)[0]].quantity + delta);
  return { stock: batchSum(batches), batches };
}

/* ════════════════════════════════════════════════════════════════════
   Searchable Medicine Selector Component
   ════════════════════════════════════════════════════════════════════ */
function MedicineSearchSelector({
  medStock,
  selectedId,
  currentName,
  currencySymbol,
  onSelect,
}: {
  medStock: MedStock[];
  selectedId?: string;
  currentName?: string;
  currencySymbol: string;
  onSelect: (med: MedStock) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapperRef = useRef<HTMLDivElement>(null);

  const selectedMed = useMemo(() => {
    if (selectedId) return medStock.find((m) => m.id === selectedId);
    if (currentName) return medStock.find((m) => m.name.toLowerCase() === currentName.toLowerCase());
    return null;
  }, [medStock, selectedId, currentName]);

  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    if (!q) return medStock.slice(0, 30);
    return medStock.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        (m.genericName && m.genericName.toLowerCase().includes(q)) ||
        (m.barcode && m.barcode.toLowerCase().includes(q)) ||
        (m.category && m.category.toLowerCase().includes(q))
    ).slice(0, 30);
  }, [medStock, query]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <div ref={wrapperRef} className="relative">
      <label className="text-[10px] text-ink/40 block mb-0.5 font-medium">Medicine from inventory</label>
      <div className="relative">
        <Search className="w-3.5 h-3.5 text-ink/40 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={open ? query : (selectedMed ? selectedMed.name : (currentName || query))}
          placeholder="Search medicine by name or generic…"
          onFocus={() => {
            setOpen(true);
            setQuery('');
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          className="w-full h-9 pl-8 pr-7 text-xs rounded-lg border border-line bg-white text-ink placeholder:text-ink/40 focus:outline-none focus:ring-2 focus:ring-plum/20 focus:border-plum"
        />
        {open && (
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-ink/30 hover:text-ink"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open && (
        <div className="absolute z-50 left-0 right-0 top-full mt-1 max-h-56 overflow-y-auto rounded-xl border border-line bg-white shadow-xl p-1.5 space-y-1">
          {filtered.length === 0 ? (
            <div className="p-3 text-center text-xs text-ink/40">No medicines found matching "{query}"</div>
          ) : (
            filtered.map((m) => {
              const avail = availableOf(m);
              const isSelected = m.id === selectedId;
              const outOfStock = avail <= 0;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={outOfStock}
                  onClick={() => {
                    onSelect(m);
                    setOpen(false);
                    setQuery('');
                  }}
                  className={`w-full text-left px-2.5 py-2 rounded-lg flex items-center justify-between text-xs transition-colors ${
                    isSelected
                      ? 'bg-lilac text-plum font-medium'
                      : outOfStock
                      ? 'opacity-40 cursor-not-allowed bg-canvas/30'
                      : 'hover:bg-canvas text-ink cursor-pointer'
                  }`}
                >
                  <div className="min-w-0 flex-1 pr-2">
                    <div className="font-semibold truncate">{m.name}</div>
                    <div className="text-[10px] text-ink/50 truncate">
                      {m.genericName && `${m.genericName} · `}
                      {currencySymbol}{num(m.price).toFixed(2)} / {m.unit}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                        outOfStock
                          ? 'bg-coral/15 text-coral'
                          : avail <= 5
                          ? 'bg-amber-100 text-amber-700'
                          : 'bg-emerald-50 text-emerald-700'
                      }`}
                    >
                      {avail > 0 ? `${avail} ${m.unit}` : 'Out of stock'}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

const REPORT_OPTIONS = [
  'CBC',
  'BIO',
  'CANINE FREE T4',
  'Canine Progesterone',
  'TROPONIN-I',
  'CANINE TSH',
  'CANINE TT4',
] as const;

const VACCINE_OPTIONS = [
  'First Vaccination (Puppy DP)',
  'DHPP (7-in-1 / 9-in-1)',
  'Anti-Rabies Vaccine (ARV)',
  'Canine Coronavirus Vaccine',
  'Bordetella (Kennel Cough)',
  'Leptospirosis Vaccine',
  'FVRCP (Cat Tricat)',
  'FeLV (Feline Leukemia)',
  'Booster Vaccination',
] as const;

type ItemType = 'medicine' | 'report' | 'vaccine' | 'custom';

/* Line items in the editor carry a client-only key and type so removing row 2 does not
   make React re-use row 3's inputs. */
type DraftItem = InvoiceItem & { rowKey: string; itemType?: ItemType; isManual?: boolean };

function inferItemType(it: InvoiceItem): ItemType {
  if (it.reference === 'diagnostic_report' || REPORT_OPTIONS.some((r) => it.description.startsWith(r))) return 'report';
  if (it.reference === 'vaccination' || it.category === 'Vaccination' || VACCINE_OPTIONS.some((v) => it.description.startsWith(v))) return 'vaccine';
  if (it.referenceId || it.category === 'Medication') return 'medicine';
  return 'custom';
}

function blankItem(category: InvoiceItem['category'] = 'Medication', itemType: ItemType = 'medicine'): DraftItem {
  return {
    description: '', qty: 1, unitPrice: 0, taxRate: 0, discount: 0, taxable: false,
    category, reference: '', referenceId: '', cost: 0, notes: '',
    serviceDate: '', practitionerId: '', practitionerName: '', rowKey: newId('li'),
    itemType,
  };
}

function blankReportItem(reportName = 'CBC'): DraftItem {
  return {
    description: reportName, qty: 1, unitPrice: 0, taxRate: 0, discount: 0, taxable: false,
    category: 'Other', reference: 'diagnostic_report', referenceId: '', cost: 0, notes: '',
    serviceDate: '', practitionerId: '', practitionerName: '', rowKey: newId('li'),
    itemType: 'report',
  };
}

function blankVaccineItem(vaccineName = 'First Vaccination (Puppy DP)'): DraftItem {
  return {
    description: vaccineName, qty: 1, unitPrice: 0, taxRate: 0, discount: 0, taxable: false,
    category: 'Vaccination', reference: 'vaccination', referenceId: '', cost: 0, notes: '',
    serviceDate: '', practitionerId: '', practitionerName: '', rowKey: newId('li'),
    itemType: 'vaccine',
  };
}

function blankCustomItem(): DraftItem {
  return {
    description: '', qty: 1, unitPrice: 0, taxRate: 0, discount: 0, taxable: false,
    category: 'Consultation', reference: '', referenceId: '', cost: 0, notes: '',
    serviceDate: '', practitionerId: '', practitionerName: '', rowKey: newId('li'),
    itemType: 'custom',
  };
}

const toDraftItems = (items: InvoiceItem[]): DraftItem[] =>
  items.map((it) => ({
    ...it,
    taxRate: 0,
    taxable: false,
    rowKey: newId('li'),
    itemType: inferItemType(it),
  }));

const stripRowKeys = (items: DraftItem[]): InvoiceItem[] =>
  items.map(({ rowKey, itemType, isManual, ...rest }) => rest);

function blankExpense(): Expense {
  return {
    id: '', number: '', date: localDateISO(), category: 'Other', description: '', vendor: '',
    vendorId: '', amount: 0, tax: 0, total: 0, paymentMethod: 'Transfer', status: 'Paid',
    recurring: false, recurrencePattern: 'None', receiptNumber: '', notes: '', createdBy: '', createdAt: '',
  };
}

export default function BillingPage() {
  const { db, error, create, update, remove } = useDB();
  const { settings } = useSettings();
  const fmt = (n: number) => formatMoney(n, settings);
  const fmt0 = (n: number) => `${settings.currencySymbol}${Math.round(num(n)).toLocaleString('en-US')}`;
  const fmtDate = (iso: string) => formatDate(iso, settings);
  const [tab, setTab] = useState<Tab>('invoices');
  const [docFilter, setDocFilter] = useState<DocFilter>('all');
  const [invPage, setInvPage] = useState(1);

  // Invoice modal state
  const [invModal, setInvModal] = useState(false);
  const [detailInvId, setDetailInvId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [invForm, setInvForm] = useState({
    docType: 'Invoice' as Invoice['docType'],
    ownerId: '',
    petId: '',
    date: localDateISO(),
    dueDate: '',
    discount: '0',
    discountType: 'Fixed' as 'Fixed' | 'Percent' | '',
    taxRate: '0',
    consultantCharge: '',
    fileCharge: '',
    dripperCharge: '',
    injectionCharge: '',
    surgeryCharge: '',
    certificateCharge: '',
    hostelingCharge: '',
  });
  const [items, setItems] = useState<DraftItem[]>([]);
  const [invErr, setInvErr] = useState<{ form?: string; owner?: string; items?: string }>({});
  const [payInvId, setPayInvId] = useState<string | null>(null);
  const [payForm, setPayForm] = useState({ amount: '', method: 'Cash' as Payment['method'], reference: '' });
  const [payErr, setPayErr] = useState('');

  // Expense modal state
  const [expModal, setExpModal] = useState(false);
  const [detailExpId, setDetailExpId] = useState<string | null>(null);
  const [expForm, setExpForm] = useState<Expense>(blankExpense());
  const [expErr, setExpErr] = useState<{ form?: string; description?: string; amount?: string }>({});

  const invoices = db?.invoices ?? [];
  const expenses = db?.expenses ?? [];
  const owners = db?.owners ?? [];
  const pets = db?.pets ?? [];

  // Modals read live rows from `db` instead of holding a captured copy, so a
  // second action (e.g. a second payment) can never overwrite the first.
  const detailInv = detailInvId ? invoices.find((i) => i.id === detailInvId) ?? null : null;
  const payInv = payInvId ? invoices.find((i) => i.id === payInvId) ?? null : null;
  const detailExp = detailExpId ? expenses.find((e) => e.id === detailExpId) ?? null : null;

  const ownerName = (id: string) => owners.find((o) => o.id === id)?.name ?? 'Unknown';
  const petName = (id: string) => pets.find((p) => p.id === id)?.name ?? 'Unknown';

  // === Calculations ===
  // All invoice money comes from the shared `invoiceTotals` helper: it handles
  // per-item discounts, the invoice discount, coupons, tax lines and payments,
  // so Billing agrees with Analytics, the dashboard and the owner portal.

  /** Totals for an unsaved draft: no stored total/tax, so tax comes from the item rates. */
  const draftTotals = (
    rawItems: (InvoiceItem | DraftItem)[],
    discount: string,
    discountType: Invoice['discountType'],
    coupon: Invoice['coupon'],
    consultantCharge: string | number = 0,
    fileCharge: string | number = 0,
    dripperCharge: string | number = 0,
    injectionCharge: string | number = 0,
    surgeryCharge: string | number = 0,
    certificateCharge: string | number = 0,
    hostelingCharge: string | number = 0,
  ) =>
    invoiceTotals({
      items: rawItems.map((it) => ('rowKey' in it ? (({ rowKey, ...rest }) => rest)(it as DraftItem) : it)),
      discount: num(discount),
      discountType,
      coupon: coupon ?? [],
      taxes: [],
      amountPaid: 0,
      payments: [],
      consultantCharge: num(consultantCharge),
      fileCharge: num(fileCharge),
      dripperCharge: num(dripperCharge),
      injectionCharge: num(injectionCharge),
      surgeryCharge: num(surgeryCharge),
      certificateCharge: num(certificateCharge),
      hostelingCharge: num(hostelingCharge),
    } as unknown as Invoice);

  /**
   * Status after a money change. `statusForBalance` keeps Draft/Cancelled/Refunded;
   * 'Sent' and 'Converted' are lifecycle states it does not know about.
   */
  const derivedStatus = (prev: Invoice | undefined, total: number, amountPaid: number): Invoice['status'] => {
    if (!prev) return 'Pending';
    if (prev.status === 'Converted') return 'Converted';
    const next = statusForBalance(prev, total, amountPaid);
    return next === 'Pending' && prev.status === 'Sent' ? 'Sent' : next;
  };

  const docPrefix = (docType: Invoice['docType']) => {
    if (docType === 'Estimate') return prefixFor('estimate', settings);
    if (docType === 'Receipt') return prefixFor('receipt', settings);
    if (docType === 'Credit Note') return 'CN-';
    if (docType === 'Refund') return 'REF-';
    return prefixFor('invoice', settings);
  };
  // Derived from the highest existing suffix, so a number is never reissued
  // after a delete (`db.invoices.length + 1044` did exactly that).
  const nextNumberFor = (docType: Invoice['docType']) =>
    nextDocNumber(docPrefix(docType), db?.invoices ?? [], 1044, 4);

  const filteredInvoices = invoices.filter((i) => docFilter === 'all' || i.docType === docFilter);
  const pagedInvoices = paginate(filteredInvoices, invPage, 10);

  const invoiceStats = useMemo(() => {
    let revenue = 0, collected = 0, outstanding = 0, overdue = 0;
    invoices.forEach((i) => {
      const t = invoiceTotals(i);
      // Estimates, drafts, cancelled documents and credit notes are not revenue.
      if (countsAsRevenue(i)) revenue += t.total;
      collected += t.amountPaid;
      if (t.balance > 0) outstanding += t.balance;
      if (i.status === 'Overdue') overdue += t.balance;
    });
    return { revenue, collected, outstanding, overdue };
  }, [invoices]);

  const expenseStats = useMemo(() => {
    let total = 0, paid = 0, pending = 0;
    expenses.forEach((e) => {
      total += num(e.total);
      if (e.status === 'Paid') paid += num(e.total);
      else pending += num(e.total);
    });
    return { total, paid, pending };
  }, [expenses]);

  const profit = invoiceStats.collected - expenseStats.total;

  const expensesByCategory = useMemo(() => {
    const map = new Map<string, number>();
    expenses.forEach((e) => map.set(e.category, (map.get(e.category) ?? 0) + num(e.total)));
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [expenses]);

  const revenueByMonth = useMemo(() => {
    const map = new Map<string, number>();
    invoices.forEach((i) => {
      if (!countsAsRevenue(i)) return;
      const m = i.date?.slice(0, 7);
      if (m) map.set(m, (map.get(m) ?? 0) + invoiceTotals(i).amountPaid);
    });
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0])).slice(-6);
  }, [invoices]);

  const vaccineDropdownOptions = useMemo(() => {
    const list = [...VACCINE_OPTIONS];
    if (db?.medStock) {
      db.medStock.forEach((m) => {
        if (m.category?.toLowerCase() === 'vaccine' && !list.includes(m.name as any)) {
          list.push(m.name as any);
        }
      });
    }
    return list;
  }, [db?.medStock]);

  if (!db) return <Shell module="billing" title="Billing"><div className="text-sm text-ink/50">Loading...</div></Shell>;

  // === Invoice actions ===
  const setInv = (k: string, v: string) => setInvForm((f) => ({ ...f, [k]: v }));

  const openCreateInvoice = (docType: Invoice['docType'] = 'Invoice') => {
    setEditingId(null);
    setInvErr({});
    setInvForm({
      docType, ownerId: '', petId: '', date: localDateISO(), dueDate: '',
      discount: '0', discountType: 'Fixed', taxRate: '0',
      consultantCharge: '', fileCharge: '', dripperCharge: '',
      injectionCharge: '', surgeryCharge: '',
      certificateCharge: '', hostelingCharge: '',
    });
    setItems([blankItem('Medication')]);
    setInvModal(true);
  };

  const openEditInvoice = (inv: Invoice) => {
    setEditingId(inv.id);
    setInvErr({});
    setInvForm({
      docType: inv.docType, ownerId: inv.ownerId, petId: inv.petId,
      date: inv.date, dueDate: inv.dueDate,
      discount: String(num(inv.discount)), discountType: inv.discountType,
      taxRate: '0',
      consultantCharge: inv.consultantCharge ? String(inv.consultantCharge) : '',
      fileCharge: inv.fileCharge ? String(inv.fileCharge) : '',
      dripperCharge: inv.dripperCharge ? String(inv.dripperCharge) : '',
      injectionCharge: inv.injectionCharge ? String(inv.injectionCharge) : '',
      surgeryCharge: inv.surgeryCharge ? String(inv.surgeryCharge) : '',
      certificateCharge: inv.certificateCharge ? String(inv.certificateCharge) : '',
      hostelingCharge: inv.hostelingCharge ? String(inv.hostelingCharge) : '',
    });
    setItems(inv.items.length > 0 ? toDraftItems(inv.items) : [blankItem('Medication')]);
    setInvModal(true);
  };

  const updateItem = (rowKey: string, patch: Partial<DraftItem>) =>
    setItems((its) => its.map((it) => (it.rowKey === rowKey ? { ...it, ...patch } : it)));
  const addItem = () => setItems((its) => [...its, blankItem('Medication', 'medicine')]);
  const addMedicineItem = () => setItems((its) => [...its, blankItem('Medication', 'medicine')]);
  const addReportItem = () => setItems((its) => [...its, blankReportItem('CBC')]);
  const addVaccineItem = () => setItems((its) => [...its, blankVaccineItem('First Vaccination (Puppy DP)')]);
  const addCustomItem = () => setItems((its) => [...its, blankCustomItem()]);
  const removeItem = (rowKey: string) => setItems((its) => its.filter((it) => it.rowKey !== rowKey));

  const editingInvoice = editingId ? invoices.find((i) => i.id === editingId) : undefined;
  const previewTotals = draftTotals(
    items,
    invForm.discount,
    invForm.discountType,
    editingInvoice?.coupon ?? [],
    invForm.consultantCharge,
    invForm.fileCharge,
    invForm.dripperCharge,
    invForm.injectionCharge,
    invForm.surgeryCharge,
    invForm.certificateCharge,
    invForm.hostelingCharge,
  );

  const saveInvoice = async () => {
    if (!db) return;
    const errs: { form?: string; owner?: string; items?: string } = {};
    if (!invForm.ownerId) errs.owner = 'Select the client this document belongs to.';

    const validLines = items.filter((it) => it.description.trim());
    const hasCharges =
      num(invForm.consultantCharge) > 0 ||
      num(invForm.fileCharge) > 0 ||
      num(invForm.dripperCharge) > 0 ||
      num(invForm.injectionCharge) > 0 ||
      num(invForm.surgeryCharge) > 0 ||
      num(invForm.certificateCharge) > 0 ||
      num(invForm.hostelingCharge) > 0;
    if (validLines.length === 0 && !hasCharges) {
      errs.items = 'Add at least one item (medicine, report, or vaccine) or enter a clinic charge.';
    }
    // Check if any medication item has qty <= 0 or empty description (only if that line was started)
    if (items.some((it) => (it.itemType === 'medicine' || it.category === 'Medication') && !it.description.trim() && (items.length > 1 || !hasCharges))) {
      errs.items = 'Please select a medicine for every medicine line item.';
    }
    if (items.some((it) => it.itemType === 'report' && !it.description.trim())) {
      errs.items = 'Please select a report name for every report line item.';
    }
    if (items.some((it) => it.itemType === 'vaccine' && !it.description.trim())) {
      errs.items = 'Please select or type a vaccine name for every vaccine line item.';
    }
    if (validLines.some((it) => (it.itemType === 'medicine' || it.category === 'Medication') && numMin(it.qty, 0) <= 0)) {
      errs.items = 'Medicine items must have a quantity of at least 1 in stock.';
    }
    if (errs.owner || errs.items) {
      setInvErr({ ...errs, form: 'Please fix the highlighted fields before saving.' });
      return;
    }
    setInvErr({});

    const lineItems = stripRowKeys(items)
      .filter((it) => it.description.trim())
      .map((it) => ({ ...it, taxRate: 0, taxable: false }));
    const t = draftTotals(
      lineItems,
      invForm.discount,
      invForm.discountType,
      editingInvoice?.coupon ?? [],
      invForm.consultantCharge,
      invForm.fileCharge,
      invForm.dripperCharge,
      invForm.injectionCharge,
      invForm.surgeryCharge,
      invForm.certificateCharge,
      invForm.hostelingCharge,
    );
    const amountPaid = round2(num(editingInvoice?.amountPaid));
    const balance = Math.max(0, round2(t.total - amountPaid));

    // Calculate medicine stock net changes:
    const nextMedQty: Record<string, number> = {};
    lineItems.forEach((it) => {
      const med = db.medStock.find(
        (m) => m.id === it.referenceId || (it.category === 'Medication' && m.name.toLowerCase() === it.description.trim().toLowerCase())
      );
      if (med) {
        nextMedQty[med.id] = round2((nextMedQty[med.id] || 0) + numMin(it.qty, 0));
      }
    });

    const prevMedQty: Record<string, number> = {};
    if (editingInvoice) {
      (editingInvoice.items || []).forEach((it) => {
        const med = db.medStock.find(
          (m) => m.id === it.referenceId || (it.category === 'Medication' && m.name.toLowerCase() === it.description.trim().toLowerCase())
        );
        if (med) {
          prevMedQty[med.id] = round2((prevMedQty[med.id] || 0) + numMin(it.qty, 0));
        }
      });
    }

    const allMedIds = Array.from(new Set([...Object.keys(prevMedQty), ...Object.keys(nextMedQty)]));
    const stockPatches: { id: string; patch: StockPatch }[] = [];
    for (const medId of allMedIds) {
      const net = round2((nextMedQty[medId] || 0) - (prevMedQty[medId] || 0));
      if (net === 0) continue;
      const med = db.medStock.find((m) => m.id === medId);
      if (!med) continue;
      const have = availableOf(med);
      if (net > have) {
        setInvErr({ form: `Not enough stock for ${med.name}: ${have} ${med.unit} available, but ${net} needed.` });
        return;
      }
      stockPatches.push({ id: medId, patch: movementPatch(med, -net) });
    }

    const payload: Invoice = {
      id: editingId ?? newId('inv'),
      number: editingInvoice?.number ?? nextNumberFor(invForm.docType),
      docType: invForm.docType,
      ownerId: invForm.ownerId,
      petId: invForm.petId,
      date: invForm.date,
      dueDate: invForm.dueDate,
      items: lineItems,
      subtotal: t.subtotal,
      consultantCharge: round2(num(invForm.consultantCharge)),
      fileCharge: round2(num(invForm.fileCharge)),
      dripperCharge: round2(num(invForm.dripperCharge)),
      injectionCharge: round2(num(invForm.injectionCharge)),
      surgeryCharge: round2(num(invForm.surgeryCharge)),
      certificateCharge: round2(num(invForm.certificateCharge)),
      hostelingCharge: round2(num(invForm.hostelingCharge)),
      discount: num(invForm.discount),
      discountType: invForm.discountType,
      coupon: editingInvoice?.coupon ?? [],
      taxes: [],
      taxTotal: 0,
      total: t.total,
      amountPaid,
      balance,
      status: derivedStatus(editingInvoice, t.total, amountPaid),
      method: editingInvoice?.method ?? '',
      payments: editingInvoice?.payments ?? [],
      notes: '',
      terms: '',
      linkedInvoiceId: editingInvoice?.linkedInvoiceId ?? '',
      linkedEstimateId: editingInvoice?.linkedEstimateId ?? '',
      createdBy: editingInvoice?.createdBy ?? '',
      createdAt: editingInvoice?.createdAt ?? localDateISO(),
    };

    try {
      if (editingId) await update('invoices', editingId, payload);
      else await create('invoices', payload);

      // Persist stock adjustments to medStock
      for (const sp of stockPatches) {
        await update('medStock', sp.id, sp.patch);
      }

      // Record in pharmacySales so Pharmacy -> Sales shows how much medicine sales were done!
      const medLines = lineItems.filter((it) => {
        return it.referenceId && db.medStock.some((m) => m.id === it.referenceId);
      });
      const existingSale = db.pharmacySales.find(
        (s) => s.saleNumber === payload.number || s.notes === `Invoice ${payload.number}`
      );

      if (medLines.length > 0) {
        const saleItems: SaleItem[] = medLines.map((it) => {
          const med = db.medStock.find((m) => m.id === it.referenceId);
          return {
            id: newId('si'),
            stockItemId: it.referenceId,
            itemName: it.description,
            quantity: numMin(it.qty, 1),
            unit: med?.unit || 'unit',
            unitPrice: num(it.unitPrice),
            discount: num(it.discount),
            lineTotal: round2(num(it.qty) * num(it.unitPrice) - num(it.discount)),
          };
        });
        const medSubtotal = round2(saleItems.reduce((s, it) => s + it.lineTotal, 0));
        const saleData: PharmacySale = {
          id: existingSale?.id || newId('sale'),
          saleNumber: payload.number,
          date: payload.date,
          customerName: ownerName(payload.ownerId),
          petName: petName(payload.petId),
          ownerId: payload.ownerId,
          items: saleItems,
          subtotal: medSubtotal,
          tax: 0,
          discount: 0,
          total: medSubtotal,
          paymentMethod: (payload.method || 'Cash') as PharmacySale['paymentMethod'],
          status: (payload.status === 'Paid' ? 'Completed' : 'Pending') as PharmacySale['status'],
          dispensedBy: payload.createdBy || 'Billing',
          notes: `Invoice ${payload.number}`,
          createdAt: existingSale?.createdAt || localDateISO(),
        };
        if (existingSale) {
          await update('pharmacySales', existingSale.id, saleData);
        } else {
          await create('pharmacySales', saleData);
        }
      } else if (existingSale) {
        await remove('pharmacySales', existingSale.id);
      }

      setInvModal(false);
      setItems([]);
    } catch {
      setInvErr({ form: 'Could not save this document. Please try again.' });
    }
  };

  const markPaid = async (id: string) => {
    if (!db) return;
    const inv = db.invoices.find((i) => i.id === id);
    if (!inv) return;
    const t = invoiceTotals(inv);
    const payments = isZeroMoney(t.balance)
      ? inv.payments ?? []
      : [...(inv.payments ?? []), {
          id: newId('pay'), date: localDateISO(), amount: t.balance, method: inv.method || 'Cash',
          reference: '', notes: 'Marked as paid', receivedBy: '',
        }];
    await update('invoices', id, {
      status: 'Paid',
      amountPaid: t.total,
      balance: 0,
      method: inv.method || 'Cash',
      payments,
    });
    // Also update linked pharmacy sale to Completed
    const linkedSale = db.pharmacySales.find((s) => s.saleNumber === inv.number || s.notes === `Invoice ${inv.number}`);
    if (linkedSale && linkedSale.status !== 'Completed') {
      await update('pharmacySales', linkedSale.id, { status: 'Completed' });
    }
  };

  const convertEstimate = (id: string) => {
    const est = db.invoices.find((i) => i.id === id);
    if (!est) return;
    const t = invoiceTotals(est);
    create('invoices', {
      ...est,
      id: newId('inv'),
      number: nextNumberFor('Invoice'),
      docType: 'Invoice',
      status: 'Sent',
      amountPaid: 0,
      balance: t.total,
      payments: [],
      method: '',
      linkedEstimateId: id,
      createdAt: localDateISO(),
    } as Invoice);
    update('invoices', id, { status: 'Converted' });
  };

  /** Returns true when the delete was confirmed and sent. */
  const deleteInvoice = async (inv: Invoice): Promise<boolean> => {
    if (!await confirmDelete(`${inv.docType.toLowerCase()} ${inv.number}`, `${ownerName(inv.ownerId)} · ${fmt(invoiceTotals(inv).total)}`)) {
      return false;
    }
    if (db) {
      // Restore medicine stock if any
      for (const it of inv.items || []) {
        const med = db.medStock.find(
          (m) => m.id === it.referenceId || (it.category === 'Medication' && m.name.toLowerCase() === it.description.trim().toLowerCase())
        );
        if (med && numMin(it.qty, 0) > 0) {
          const patch = movementPatch(med, numMin(it.qty, 0));
          await update('medStock', med.id, patch);
        }
      }
      // Remove linked pharmacy sale if exists
      const linkedSale = db.pharmacySales.find((s) => s.saleNumber === inv.number || s.notes === `Invoice ${inv.number}`);
      if (linkedSale) {
        await remove('pharmacySales', linkedSale.id);
      }
    }
    remove('invoices', inv.id);
    return true;
  };

  const openPayModal = (inv: Invoice) => {
    setPayInvId(inv.id);
    setPayErr('');
    setPayForm({ amount: invoiceTotals(inv).balance.toFixed(2), method: 'Cash', reference: '' });
  };

  const recordPayment = async () => {
    if (!payInvId) return;
    // Re-read the live row: the modal's snapshot is stale as soon as the first
    // payment lands, and writing it back used to erase that payment.
    const live = db.invoices.find((i) => i.id === payInvId);
    if (!live) {
      setPayErr('This document no longer exists.');
      return;
    }
    const amt = round2(num(payForm.amount, NaN));
    if (!Number.isFinite(amt) || amt <= 0) {
      setPayErr('Enter a payment amount greater than zero.');
      return;
    }
    setPayErr('');

    const t = invoiceTotals(live);
    const newPaid = round2(t.amountPaid + amt);
    const newBalance = Math.max(0, round2(t.total - newPaid));
    const newPay: Payment = {
      id: newId('pay'), date: localDateISO(), amount: amt,
      method: payForm.method, reference: payForm.reference, notes: '', receivedBy: '',
    };
    try {
      const nextStatus = derivedStatus(live, t.total, newPaid);
      await update('invoices', live.id, {
        amountPaid: newPaid,
        balance: newBalance,
        // isZeroMoney, not `=== 0`: a pre-filled toFixed(2) amount used to leave
        // invoices stuck on 'Partial' with a half-cent balance.
        status: nextStatus,
        method: payForm.method,
        payments: [...(live.payments ?? []), newPay],
      });
      // Also update linked pharmacy sale to Completed if invoice is fully paid
      if (nextStatus === 'Paid' || isZeroMoney(newBalance)) {
        const linkedSale = db?.pharmacySales.find((s) => s.saleNumber === live.number || s.notes === `Invoice ${live.number}`);
        if (linkedSale && linkedSale.status !== 'Completed') {
          await update('pharmacySales', linkedSale.id, { status: 'Completed' });
        }
      }
      setPayInvId(null);
      setPayForm({ amount: '', method: 'Cash', reference: '' });
    } catch {
      setPayErr('Could not record this payment. Please try again.');
    }
  };

  // === Expense actions ===
  const setExp = (k: keyof Expense, v: string | number | boolean) =>
    setExpForm((f) => ({ ...f, [k]: v }));

  const openCreateExpense = () => {
    setDetailExpId(null);
    setExpErr({});
    setExpForm({ ...blankExpense(), id: newId('exp'), number: nextDocNumber('EXP-', db.expenses, 1016, 4) });
    setExpModal(true);
  };

  const openEditExpense = (e: Expense) => {
    setDetailExpId(null);
    setExpErr({});
    setExpForm(e);
    setExpModal(true);
  };

  const saveExpense = async () => {
    const errs: { form?: string; description?: string; amount?: string } = {};
    if (!expForm.description.trim()) errs.description = 'Describe what this expense is for.';
    if (numMin(expForm.amount, 0) <= 0) errs.amount = 'Enter an amount greater than zero.';
    if (errs.description || errs.amount) {
      setExpErr({ ...errs, form: 'Please fix the highlighted fields before saving.' });
      return;
    }
    setExpErr({});

    const amount = round2(numMin(expForm.amount, 0));
    const tax = round2(numMin(expForm.tax, 0));
    const payload = { ...expForm, amount, tax, total: round2(amount + tax) };
    try {
      if (db.expenses.find((e) => e.id === expForm.id)) {
        await update('expenses', expForm.id, payload);
      } else {
        await create('expenses', { ...payload, createdAt: localDateISO() });
      }
      setExpModal(false);
    } catch {
      setExpErr({ form: 'Could not save this expense. Please try again.' });
    }
  };

  /** Returns true when the delete was confirmed and sent. */
  const deleteExpense = async (e: Expense): Promise<boolean> => {
    if (!await confirmDelete(`expense ${e.number}`, `${e.description || e.category} · ${fmt(num(e.total))}`)) {
      return false;
    }
    remove('expenses', e.id);
    return true;
  };

  // === Render ===
  return (
    <Shell module="billing" title="Billing" subtitle="Invoices, estimates, payments, expenses & accounting">
      {error && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-coral/30 bg-coral/5 px-3 py-2.5 text-xs text-coral">
          <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
          <span>{error}</span>
        </div>
      )}
      {/* Tab bar */}
      <div className="flex gap-1 mb-5 bg-canvas rounded-xl p-1 w-fit">
        <button
          onClick={() => setTab('invoices')}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${tab === 'invoices' ? 'bg-white text-ink shadow-sm' : 'text-ink/50 hover:text-ink'}`}
        >
          <Receipt className="w-4 h-4 inline mr-1.5 -mt-0.5" /> Invoices & Estimates
        </button>
        <button
          onClick={() => setTab('accounting')}
          className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${tab === 'accounting' ? 'bg-white text-ink shadow-sm' : 'text-ink/50 hover:text-ink'}`}
        >
          <Wallet className="w-4 h-4 inline mr-1.5 -mt-0.5" /> Accounting
        </button>
      </div>

      {tab === 'invoices' && (
        <>
          {/* Stats */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-5">
            <StatCard icon={TrendingUp} label="Total revenue" value={fmt0(invoiceStats.revenue)} tone="plum" />
            <StatCard icon={DollarSign} label="Collected" value={fmt0(invoiceStats.collected)} sub="Payments received" tone="sky" />
            <StatCard icon={AlertCircle} label="Outstanding" value={fmt0(invoiceStats.outstanding)} sub="Awaiting payment" tone="amber" />
            <StatCard icon={Receipt} label="Overdue" value={fmt0(invoiceStats.overdue)} tone="coral" />
          </div>

          {/* Doc filter + new buttons */}
          <div className="flex flex-wrap justify-between items-center gap-3 mb-5">
            <div className="flex gap-1 bg-canvas rounded-lg p-1">
              {(['all', 'Invoice', 'Estimate', 'Credit Note'] as DocFilter[]).map((f) => (
                <button
                  key={f}
                  onClick={() => { setDocFilter(f); setInvPage(1); }}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${docFilter === f ? 'bg-white text-ink shadow-sm' : 'text-ink/50 hover:text-ink'}`}
                >
                  {f === 'all' ? 'All' : f === 'Credit Note' ? 'Credit Notes' : f + 's'}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => openCreateInvoice('Estimate')}><FileText className="w-4 h-4" /> New estimate</Button>
              <Button onClick={() => openCreateInvoice('Invoice')}><Plus className="w-4 h-4" /> New invoice</Button>
            </div>
          </div>

          <div className="flex justify-between items-center mb-3">
            <p className="text-sm text-ink/60">{filteredInvoices.length} documents</p>
          </div>

          {filteredInvoices.length === 0 ? (
            <Card><EmptyState icon={Receipt} title="No documents yet" hint="Create an invoice or estimate to get started" /></Card>
          ) : (
            <>
            <Card className="overflow-hidden">
              {/* Mobile Cards View (< md) */}
              <div className="md:hidden divide-y divide-line">
                {pagedInvoices.rows.map((i) => {
                  const t = invoiceTotals(i);
                  return (
                    <div key={i.id} className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <button onClick={() => setDetailInvId(i.id)} className="font-semibold text-sm text-ink hover:text-plum text-left flex items-center gap-2">
                            <span>{i.number}</span>
                            <span className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                              i.docType === 'Invoice' ? 'bg-sky-50 text-sky-700' :
                              i.docType === 'Estimate' ? 'bg-violet-50 text-violet-700' :
                              i.docType === 'Credit Note' ? 'bg-amber-50 text-amber-700' :
                              'bg-ink/5 text-ink/60'
                            }`}>{i.docType}</span>
                          </button>
                          <div className="text-xs text-ink/50 mt-1">{fmtDate(i.date)}</div>
                        </div>
                        <Badge status={i.status} />
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div className="bg-canvas/50 p-2 rounded-lg border border-line/50">
                          <span className="text-ink/40 text-[10px] block uppercase font-medium">Client</span>
                          <span className="font-medium text-ink/80 truncate block">{ownerName(i.ownerId)}</span>
                        </div>
                        <div className="bg-canvas/50 p-2 rounded-lg border border-line/50">
                          <span className="text-ink/40 text-[10px] block uppercase font-medium">Pet</span>
                          <span className="font-medium text-ink/80 truncate block">{petName(i.petId)}</span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between p-2.5 rounded-lg bg-canvas/70 border border-line/60 text-xs">
                        <div>
                          <span className="text-[10px] text-ink/40 uppercase block font-medium">Total</span>
                          <span className="text-sm font-bold text-ink">{fmt(t.total)}</span>
                        </div>
                        <div className="text-right">
                          <span className="text-[10px] text-ink/40 uppercase block font-medium">Paid</span>
                          <span className="text-xs font-semibold text-ink/70">{fmt(t.amountPaid)}</span>
                        </div>
                      </div>

                      <div className="flex items-center justify-end gap-1.5 pt-1">
                        <Button size="sm" variant="outline" onClick={() => setDetailInvId(i.id)} className="text-xs text-ink/70">
                          <Eye className="w-3.5 h-3.5 mr-1" /> View
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => openEditInvoice(i)} className="text-xs text-ink/70">
                          <FileText className="w-3.5 h-3.5 mr-1" /> Edit
                        </Button>
                        {i.docType === 'Estimate' && i.status !== 'Converted' && (
                          <Button size="sm" variant="soft" onClick={() => convertEstimate(i.id)} className="text-xs text-plum">
                            <RotateCcw className="w-3.5 h-3.5 mr-1" /> Convert
                          </Button>
                        )}
                        {(i.status === 'Pending' || i.status === 'Overdue' || i.status === 'Partial' || i.status === 'Sent') && (
                          <Button size="sm" variant="soft" onClick={() => openPayModal(i)} className="text-xs text-plum">
                            <DollarSign className="w-3.5 h-3.5 mr-1" /> Pay
                          </Button>
                        )}
                        <button onClick={() => deleteInvoice(i)} className="w-8 h-8 rounded-lg hover:bg-coral/10 text-ink/40 hover:text-coral flex items-center justify-center transition-colors" title="Delete">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Table View (>= md) */}
              <div className="overflow-x-auto hidden md:block">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] text-ink/50 uppercase tracking-wide border-b border-line">
                      <th className="px-4 py-3 font-medium">Number</th>
                      <th className="px-4 py-3 font-medium">Type</th>
                      <th className="px-4 py-3 font-medium">Client</th>
                      <th className="px-4 py-3 font-medium">Pet</th>
                      <th className="px-4 py-3 font-medium">Date</th>
                      <th className="px-4 py-3 font-medium text-right">Total</th>
                      <th className="px-4 py-3 font-medium text-right">Paid</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {pagedInvoices.rows.map((i) => {
                      const t = invoiceTotals(i);
                      return (
                        <tr key={i.id} className="hover:bg-canvas/60 group">
                          <td className="px-4 py-3 font-medium text-ink cursor-pointer" onClick={() => setDetailInvId(i.id)}>{i.number}</td>
                          <td className="px-4 py-3">
                            <span className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                              i.docType === 'Invoice' ? 'bg-sky-50 text-sky-700' :
                              i.docType === 'Estimate' ? 'bg-violet-50 text-violet-700' :
                              i.docType === 'Credit Note' ? 'bg-amber-50 text-amber-700' :
                              'bg-ink/5 text-ink/60'
                            }`}>{i.docType}</span>
                          </td>
                          <td className="px-4 py-3 text-ink/70">{ownerName(i.ownerId)}</td>
                          <td className="px-4 py-3 text-ink/70">{petName(i.petId)}</td>
                          <td className="px-4 py-3 text-ink/50 text-xs">{fmtDate(i.date)}</td>
                          <td className="px-4 py-3 text-right font-semibold text-ink">{fmt(t.total)}</td>
                          <td className="px-4 py-3 text-right text-ink/60">{fmt(t.amountPaid)}</td>
                          <td className="px-4 py-3"><Badge status={i.status} /></td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1 transition-opacity justify-end">
                              <button onClick={() => setDetailInvId(i.id)} className="w-7 h-7 rounded-lg hover:bg-canvas text-ink/40 hover:text-ink flex items-center justify-center transition-colors" title="View">
                                <Eye className="w-5 h-5" />
                              </button>
                              <button onClick={() => openEditInvoice(i)} className="w-7 h-7 rounded-lg hover:bg-canvas text-ink/40 hover:text-ink flex items-center justify-center transition-colors" title="Edit">
                                <FileText className="w-3.5 h-3.5" />
                              </button>
                              {i.docType === 'Estimate' && i.status !== 'Converted' && (
                                <button onClick={() => convertEstimate(i.id)} className="w-7 h-7 rounded-lg hover:bg-lilac text-ink/40 hover:text-plum flex items-center justify-center transition-colors" title="Convert to invoice">
                                  <RotateCcw className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {(i.status === 'Pending' || i.status === 'Overdue' || i.status === 'Partial' || i.status === 'Sent') && (
                                <button onClick={() => openPayModal(i)} className="w-7 h-7 rounded-lg hover:bg-lilac text-ink/40 hover:text-plum flex items-center justify-center transition-colors" title="Record payment">
                                  <DollarSign className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {(i.status === 'Pending' || i.status === 'Overdue' || i.status === 'Sent') && (
                                <button onClick={() => markPaid(i.id)} className="w-7 h-7 rounded-lg hover:bg-lilac text-ink/40 hover:text-plum flex items-center justify-center transition-colors" title="Mark paid">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button onClick={() => deleteInvoice(i)} className="w-7 h-7 rounded-lg hover:bg-coral/10 text-ink/40 hover:text-coral flex items-center justify-center transition-colors" title="Delete">
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
            <Pagination page={pagedInvoices.page} totalPages={pagedInvoices.totalPages} total={pagedInvoices.total} onPage={setInvPage} />
            </>
          )}
        </>
      )}

      {tab === 'accounting' && (
        <>
          {/* P&L stats */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-5">
            <StatCard icon={ArrowUpRight} label="Revenue" value={fmt0(invoiceStats.collected)} sub="Collected payments" tone="plum" />
            <StatCard icon={ArrowDownRight} label="Expenses" value={fmt0(expenseStats.total)} sub="Total spend" tone="coral" />
            <StatCard icon={PiggyBank} label="Net profit" value={fmt0(profit)} sub={profit >= 0 ? 'Profit' : 'Loss'} tone={profit >= 0 ? 'sky' : 'coral'} />
            <StatCard icon={AlertCircle} label="Pending bills" value={fmt0(expenseStats.pending)} sub="Unpaid expenses" tone="amber" />
          </div>

          {/* Revenue trend mini chart */}
          {revenueByMonth.length > 1 && (
            <Card className="mb-5">
              <div className="text-sm font-semibold text-ink mb-3">Revenue trend (collected)</div>
              <div className="flex items-end gap-3 h-32">
                {revenueByMonth.map(([m, v]) => {
                  const max = Math.max(...revenueByMonth.map(([, x]) => x), 1);
                  const h = Math.max(4, (v / max) * 100);
                  return (
                    <div key={m} className="flex-1 flex flex-col items-center gap-1">
                      <div className="text-[10px] text-ink/40">{fmt0(v)}</div>
                      <div className="w-full bg-plum/80 rounded-t-md transition-all" style={{ height: `${h}%` }} />
                      <div className="text-[10px] text-ink/50">{m.slice(5)}/{m.slice(2, 4)}</div>
                    </div>
                  );
                })}
              </div>
            </Card>
          )}

          {/* Expense by category breakdown */}
          {expensesByCategory.length > 0 && (
            <Card className="mb-5">
              <div className="text-sm font-semibold text-ink mb-3">Expenses by category</div>
              <div className="space-y-2">
                {expensesByCategory.map(([cat, amt]) => {
                  const pct = expenseStats.total > 0 ? (amt / expenseStats.total) * 100 : 0;
                  return (
                    <div key={cat} className="flex items-center gap-3">
                      <div className="w-32 text-xs text-ink/60 flex-shrink-0">{cat}</div>
                      <div className="flex-1 bg-canvas rounded-full h-5 overflow-hidden">
                        <div className="bg-coral/70 h-full rounded-full transition-all flex items-center justify-end pr-2" style={{ width: `${Math.max(pct, 3)}%` }}>
                          {pct > 12 && <span className="text-[9px] text-white font-medium">{pct.toFixed(0)}%</span>}
                        </div>
                      </div>
                      <div className="w-20 text-right text-xs font-medium text-ink">{fmt(amt)}</div>
                    </div>
                  );
                })}
              </div>
            </Card>
          )}

          {/* Expense table */}
          <div className="flex justify-between items-center mb-3">
            <p className="text-sm text-ink/60">{db.expenses.length} expenses</p>
            <Button onClick={openCreateExpense}><Plus className="w-4 h-4" /> New expense</Button>
          </div>

          {db.expenses.length === 0 ? (
            <Card><EmptyState icon={Wallet} title="No expenses recorded" hint="Add expenses to track your profit & loss" /></Card>
          ) : (
            <Card className="overflow-hidden">
              {/* Mobile Cards View (< md) */}
              <div className="md:hidden divide-y divide-line">
                {db.expenses.map((e) => (
                  <div key={e.id} className="p-4 space-y-3 cursor-pointer hover:bg-canvas/40" onClick={() => setDetailExpId(e.id)}>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-sm text-ink flex items-center gap-2">
                          <span>{e.number}</span>
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-ink/5 text-ink/60">{e.category}</span>
                        </div>
                        <div className="text-xs text-ink/50 mt-1">{fmtDate(e.date)}</div>
                      </div>
                      <span className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                        e.status === 'Paid' ? 'bg-lilac text-plum' :
                        e.status === 'Pending' ? 'bg-amber-50 text-amber-700' :
                        'bg-sky-50 text-sky-700'
                      }`}>{e.status}</span>
                    </div>

                    <div className="text-xs text-ink/80 font-medium bg-canvas/40 p-2.5 rounded-lg border border-line/50">
                      {e.description || '—'}
                      {e.vendor && <div className="text-[11px] text-ink/50 mt-0.5">Vendor: {e.vendor}</div>}
                    </div>

                    <div className="flex items-center justify-between p-2.5 rounded-lg bg-canvas/70 border border-line/60 text-xs">
                      <div>
                        <span className="text-[10px] text-ink/40 uppercase block font-medium">Amount / Tax</span>
                        <span className="text-xs text-ink/70">{fmt(e.amount)} {num(e.tax) > 0 && `(+ ${fmt(e.tax)} tax)`}</span>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] text-ink/40 uppercase block font-medium">Total</span>
                        <span className="text-sm font-bold text-ink">{fmt(e.total)}</span>
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-1.5 pt-1" onClick={(ev) => ev.stopPropagation()}>
                      <Button size="sm" variant="outline" onClick={() => openEditExpense(e)} className="text-xs text-ink/70">
                        <FileText className="w-3.5 h-3.5 mr-1" /> Edit
                      </Button>
                      <button onClick={() => deleteExpense(e)} className="w-8 h-8 rounded-lg hover:bg-coral/10 text-ink/40 hover:text-coral flex items-center justify-center transition-colors" title="Delete">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Table View (>= md) */}
              <div className="overflow-x-auto hidden md:block">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] text-ink/50 uppercase tracking-wide border-b border-line">
                      <th className="px-4 py-3 font-medium">Number</th>
                      <th className="px-4 py-3 font-medium">Date</th>
                      <th className="px-4 py-3 font-medium">Category</th>
                      <th className="px-4 py-3 font-medium">Description</th>
                      <th className="px-4 py-3 font-medium">Vendor</th>
                      <th className="px-4 py-3 font-medium text-right">Amount</th>
                      <th className="px-4 py-3 font-medium text-right">Tax</th>
                      <th className="px-4 py-3 font-medium text-right">Total</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {db.expenses.map((e) => (
                      <tr key={e.id} className="hover:bg-canvas/60 group cursor-pointer" onClick={() => setDetailExpId(e.id)}>
                        <td className="px-4 py-3 font-medium text-ink">{e.number}</td>
                        <td className="px-4 py-3 text-ink/50 text-xs">{fmtDate(e.date)}</td>
                        <td className="px-4 py-3">
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-ink/5 text-ink/60">{e.category}</span>
                        </td>
                        <td className="px-4 py-3 text-ink/70">{e.description}</td>
                        <td className="px-4 py-3 text-ink/60">{e.vendor}</td>
                        <td className="px-4 py-3 text-right text-ink/70">{fmt(e.amount)}</td>
                        <td className="px-4 py-3 text-right text-ink/50">{fmt(e.tax)}</td>
                        <td className="px-4 py-3 text-right font-semibold text-ink">{fmt(e.total)}</td>
                        <td className="px-4 py-3">
                          <span className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                            e.status === 'Paid' ? 'bg-lilac text-plum' :
                            e.status === 'Pending' ? 'bg-amber-50 text-amber-700' :
                            'bg-sky-50 text-sky-700'
                          }`}>{e.status}</span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1 transition-opacity justify-end" onClick={(ev) => ev.stopPropagation()}>
                            <button onClick={() => openEditExpense(e)} className="w-7 h-7 rounded-lg hover:bg-canvas text-ink/40 hover:text-ink flex items-center justify-center transition-colors" title="Edit">
                              <FileText className="w-5 h-5" />
                            </button>
                            <button onClick={() => deleteExpense(e)} className="w-7 h-7 rounded-lg hover:bg-coral/10 text-ink/40 hover:text-coral flex items-center justify-center transition-colors" title="Delete">
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}

      {/* ===== Invoice create/edit modal ===== */}
      <Modal open={invModal} onClose={() => setInvModal(false)} title={editingId ? 'Edit document' : `New ${invForm.docType.toLowerCase()}`} wide>
        <div className="space-y-4">
          {invErr.form && (
            <div className="flex items-start gap-2 rounded-xl border border-coral/30 bg-coral/5 px-3 py-2.5 text-xs font-medium text-coral">
              <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
              <span>{invErr.form}</span>
            </div>
          )}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Field label="Document type">
              <Select value={invForm.docType} onChange={(e) => setInv('docType', e.target.value)}>
                {DOC_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            </Field>
            <Field label="Date">
              <DateInput value={invForm.date} onChange={(e) => setInv('date', e.target.value)} allowPast />
            </Field>
            <Field label="Due date">
              <DateInput value={invForm.dueDate} onChange={(e) => setInv('dueDate', e.target.value)} min={invForm.date} />
            </Field>
            <Field label="Owner" required error={invErr.owner}>
              <Select value={invForm.ownerId} onChange={(e) => { setInv('ownerId', e.target.value); setInv('petId', ''); setInvErr((p) => ({ ...p, owner: undefined })); }} error={!!invErr.owner}>
                <option value="">Select owner…</option>
                {db.owners.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <Field label="Pet">
              <Select
                value={invForm.petId}
                onChange={(e) => {
                  const petId = e.target.value;
                  setInv('petId', petId);
                  const p = db.pets.find((x) => x.id === petId);
                  if (p?.ownerId && !invForm.ownerId) {
                    setInv('ownerId', p.ownerId);
                    setInvErr((prev) => ({ ...prev, owner: undefined }));
                  }
                }}
              >
                <option value="">Select pet…</option>
                {(invForm.ownerId ? (db.pets.filter((p) => p.ownerId === invForm.ownerId).length > 0 ? db.pets.filter((p) => p.ownerId === invForm.ownerId) : db.pets) : db.pets).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} {!invForm.ownerId ? `(${ownerName(p.ownerId)})` : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={`Discount (${invForm.discountType === 'Percent' ? '%' : settings.currencySymbol})`}>
              <div className="flex gap-1">
                <NumberInput value={invForm.discount} onChange={(e) => setInv('discount', e.target.value)} min={0} />
                <Select value={invForm.discountType} onChange={(e) => setInv('discountType', e.target.value)} className="w-20">
                  <option value="Fixed">{settings.currencySymbol}</option>
                  <option value="Percent">%</option>
                </Select>
              </div>
            </Field>
          </div>

          {/* Direct Clinic Charges */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label={`Consultant charge (${settings.currencySymbol})`} hint="Doctor consultation fee">
              <NumberInput
                placeholder="0.00"
                value={invForm.consultantCharge}
                onChange={(e) => setInv('consultantCharge', e.target.value)}
                min={0}
              />
            </Field>
            <Field label={`File charge (${settings.currencySymbol})`} hint="Case paper / Registration">
              <NumberInput
                placeholder="0.00"
                value={invForm.fileCharge}
                onChange={(e) => setInv('fileCharge', e.target.value)}
                min={0}
              />
            </Field>
            <Field label={`Dripper charge (${settings.currencySymbol})`} hint="Bottle / IV infusion">
              <NumberInput
                placeholder="0.00"
                value={invForm.dripperCharge}
                onChange={(e) => setInv('dripperCharge', e.target.value)}
                min={0}
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
            <Field label={`Injection charge (${settings.currencySymbol})`} hint="Injection administration fee">
              <NumberInput
                placeholder="0.00"
                value={invForm.injectionCharge}
                onChange={(e) => setInv('injectionCharge', e.target.value)}
                min={0}
              />
            </Field>
            <Field label={`Surgery charge (${settings.currencySymbol})`} hint="Surgical procedure fee">
              <NumberInput
                placeholder="0.00"
                value={invForm.surgeryCharge}
                onChange={(e) => setInv('surgeryCharge', e.target.value)}
                min={0}
              />
            </Field>
            <Field label={`Certificate charge (${settings.currencySymbol})`} hint="Health / Vaccination / Travel certificate">
              <NumberInput
                placeholder="0.00"
                value={invForm.certificateCharge}
                onChange={(e) => setInv('certificateCharge', e.target.value)}
                min={0}
              />
            </Field>
            <Field label={`Hosteling charge (${settings.currencySymbol})`} hint="Boarding / Pet stay fee">
              <NumberInput
                placeholder="0.00"
                value={invForm.hostelingCharge}
                onChange={(e) => setInv('hostelingCharge', e.target.value)}
                min={0}
              />
            </Field>
          </div>

          {/* Line items */}
          <div className="border-t border-line pt-3">
            <div className="flex flex-wrap justify-between items-center gap-2 mb-2">
              <div className="text-[11px] font-semibold text-ink/50 uppercase tracking-wide">Line items</div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button variant="outline" size="sm" onClick={addMedicineItem}>
                  <Pill className="w-3.5 h-3.5 mr-1 text-emerald-600" /> Add medicine
                </Button>
                <Button variant="outline" size="sm" onClick={addReportItem}>
                  <FileText className="w-3.5 h-3.5 mr-1 text-accent" /> Add report
                </Button>
                <Button variant="outline" size="sm" onClick={addVaccineItem}>
                  <Syringe className="w-3.5 h-3.5 mr-1 text-teal-600" /> Add vaccine
                </Button>
                <Button variant="ghost" size="sm" onClick={addCustomItem} className="text-ink/60 hover:text-ink">
                  <Plus className="w-3.5 h-3.5 mr-1" /> Add custom item
                </Button>
              </div>
            </div>
            {invErr.items && (
              <div className="mb-2 flex items-center gap-1 text-[11px] font-medium text-coral">
                <AlertCircle className="w-3 h-3 shrink-0" /> {invErr.items}
              </div>
            )}
            <div className="space-y-2.5">
              {items.map((it) => {
                const itemType = it.itemType || inferItemType(it);

                if (itemType === 'report') {
                  return (
                    <div key={it.rowKey} className="p-2.5 rounded-lg bg-canvas border border-line/60">
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-accent">
                          <FileText className="w-3.5 h-3.5" /> Diagnostic Report
                        </div>
                      </div>
                      <div className="grid grid-cols-12 gap-2 items-center">
                        <div className="col-span-12 sm:col-span-7">
                          <label className="text-[10px] text-ink/40 block mb-0.5 font-medium">Report name</label>
                          <Select
                            value={it.description}
                            onChange={(e) => {
                              updateItem(it.rowKey, { description: e.target.value });
                              setInvErr((p) => ({ ...p, items: undefined }));
                            }}
                          >
                            {REPORT_OPTIONS.map((rep) => (
                              <option key={rep} value={rep}>
                                {rep}
                              </option>
                            ))}
                          </Select>
                        </div>
                        <div className="col-span-7 sm:col-span-3">
                          <label className="text-[10px] text-ink/40 block mb-0.5 font-medium">
                            Report charge ({settings.currencySymbol})
                          </label>
                          <NumberInput
                            placeholder="0.00"
                            value={String(it.unitPrice || '')}
                            onChange={(e) => updateItem(it.rowKey, { unitPrice: numMin(e.target.value, 0) })}
                            min={0}
                          />
                        </div>
                        <div className="col-span-3 sm:col-span-1 text-right pt-4">
                          <span className="text-xs font-semibold text-ink">
                            {fmt(round2(num(it.unitPrice)))}
                          </span>
                        </div>
                        <div className="col-span-2 sm:col-span-1 flex justify-end pt-4">
                          <button
                            onClick={() => removeItem(it.rowKey)}
                            className="text-ink/40 hover:text-coral transition-colors p-1"
                            title="Remove report"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }

                if (itemType === 'vaccine') {
                  const isManual = it.isManual ?? (!vaccineDropdownOptions.includes(it.description as any) && it.description !== '');

                  return (
                    <div key={it.rowKey} className="p-2.5 rounded-lg bg-canvas border border-line/60">
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-teal-600">
                          <Syringe className="w-3.5 h-3.5" /> Vaccination
                        </div>
                      </div>
                      <div className="grid grid-cols-12 gap-2 items-start">
                        <div className="col-span-12 sm:col-span-7">
                          <label className="text-[10px] text-ink/40 block mb-0.5 font-medium">Vaccine name</label>
                          <Select
                            value={isManual ? '__manual__' : it.description}
                            onChange={(e) => {
                              if (e.target.value === '__manual__') {
                                updateItem(it.rowKey, { isManual: true, description: '' });
                              } else {
                                updateItem(it.rowKey, { isManual: false, description: e.target.value });
                              }
                              setInvErr((p) => ({ ...p, items: undefined }));
                            }}
                          >
                            {vaccineDropdownOptions.map((vac) => (
                              <option key={vac} value={vac}>
                                {vac}
                              </option>
                            ))}
                            <option value="__manual__">+ Add manual name</option>
                          </Select>
                          {isManual && (
                            <div className="mt-1.5">
                              <Input
                                placeholder="Type vaccine name..."
                                value={it.description}
                                autoFocus
                                onChange={(e) => {
                                  updateItem(it.rowKey, { description: e.target.value });
                                  setInvErr((p) => ({ ...p, items: undefined }));
                                }}
                              />
                            </div>
                          )}
                        </div>
                        <div className="col-span-7 sm:col-span-3">
                          <label className="text-[10px] text-ink/40 block mb-0.5 font-medium">
                            Vaccine charge ({settings.currencySymbol})
                          </label>
                          <NumberInput
                            placeholder="0.00"
                            value={String(it.unitPrice || '')}
                            onChange={(e) => updateItem(it.rowKey, { unitPrice: numMin(e.target.value, 0) })}
                            min={0}
                          />
                        </div>
                        <div className="col-span-3 sm:col-span-1 text-right pt-4">
                          <span className="text-xs font-semibold text-ink">
                            {fmt(round2(num(it.unitPrice)))}
                          </span>
                        </div>
                        <div className="col-span-2 sm:col-span-1 flex justify-end pt-4">
                          <button
                            onClick={() => removeItem(it.rowKey)}
                            className="text-ink/40 hover:text-coral transition-colors p-1"
                            title="Remove vaccine"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }

                if (itemType === 'medicine') {
                  const isMed = true;
                  const med = it.referenceId
                    ? db.medStock.find((m) => m.id === it.referenceId)
                    : (it.description.trim() ? db.medStock.find((m) => m.name.toLowerCase() === it.description.trim().toLowerCase()) : undefined);

                  // Calculate stock available for this line (including previously deducted stock if editing):
                  const alreadyInThis = (editingInvoice?.items || [])
                    .filter((x) => (med && x.referenceId === med.id) || (x.category === 'Medication' && med && x.description.trim().toLowerCase() === med.name.toLowerCase()))
                    .reduce((s, x) => s + numMin(x.qty, 0), 0);
                  const totalAvail = med ? Math.floor(availableOf(med) + alreadyInThis) : 0;
                  const otherLines = med
                    ? items
                        .filter((o) => o.rowKey !== it.rowKey && (o.referenceId === med.id || (o.category === 'Medication' && o.description.trim().toLowerCase() === med.name.toLowerCase())))
                        .reduce((s, o) => s + numMin(o.qty, 0), 0)
                    : 0;
                  const maxAllowed = med ? Math.max(0, totalAvail - otherLines) : 0;
                  const limit = Math.min(maxAllowed, 200);
                  const qtyOptions = Array.from({ length: limit }, (_, i) => i + 1);

                  return (
                    <div key={it.rowKey} className="p-2.5 rounded-lg bg-canvas border border-line/60">
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-600">
                          <Pill className="w-3.5 h-3.5" /> Medicine
                        </div>
                      </div>
                      <div className="grid grid-cols-12 gap-2 items-start">
                        <div className="col-span-12 sm:col-span-5">
                          <MedicineSearchSelector
                            medStock={db.medStock}
                            selectedId={it.referenceId || med?.id}
                            currentName={it.description}
                            currencySymbol={settings.currencySymbol}
                            onSelect={(selected) => {
                              const prevCount = (editingInvoice?.items || [])
                                .filter((x) => x.referenceId === selected.id || (x.category === 'Medication' && x.description.trim().toLowerCase() === selected.name.toLowerCase()))
                                .reduce((s, x) => s + numMin(x.qty, 0), 0);
                              const totalAv = Math.floor(availableOf(selected) + prevCount);
                              const usedOthers = items
                                .filter((o) => o.rowKey !== it.rowKey && (o.referenceId === selected.id || (o.category === 'Medication' && o.description.trim().toLowerCase() === selected.name.toLowerCase())))
                                .reduce((s, o) => s + numMin(o.qty, 0), 0);
                              const max = Math.max(0, totalAv - usedOthers);
                              updateItem(it.rowKey, {
                                description: selected.name,
                                referenceId: selected.id,
                                category: 'Medication',
                                unitPrice: num(selected.price),
                                qty: max > 0 ? (it.qty > 0 && it.qty <= max ? it.qty : 1) : 0,
                              });
                              setInvErr((p) => ({ ...p, items: undefined }));
                            }}
                          />
                        </div>
                        <div className="col-span-6 sm:col-span-3">
                          <label className="text-[10px] text-ink/40 block mb-0.5 font-medium">Quantity</label>
                          {med ? (
                            <div>
                              <Select
                                value={String(it.qty)}
                                disabled={maxAllowed <= 0}
                                onChange={(e) => updateItem(it.rowKey, { qty: Number(e.target.value) })}
                              >
                                {maxAllowed <= 0 ? (
                                  <option value="0">0 (Out of stock)</option>
                                ) : (
                                  qtyOptions.map((n) => (
                                    <option key={n} value={n}>
                                      {n}
                                    </option>
                                  ))
                                )}
                              </Select>
                              <span className="text-[10px] text-ink/40 block mt-0.5 truncate">
                                Stock: {availableOf(med)} {med.unit || 'units'}
                              </span>
                            </div>
                          ) : (
                            <div>
                              <Select disabled value="0">
                                <option value="0">Select medicine first</option>
                              </Select>
                            </div>
                          )}
                        </div>
                        <div className="col-span-6 sm:col-span-2">
                          <label className="text-[10px] text-ink/40 block mb-0.5 font-medium">Unit price</label>
                          <NumberInput
                            placeholder="Unit price"
                            value={String(it.unitPrice)}
                            onChange={(e) => updateItem(it.rowKey, { unitPrice: numMin(e.target.value, 0) })}
                            min={0}
                          />
                        </div>
                        <div className="col-span-5 sm:col-span-1 text-right pt-5">
                          <span className="text-xs font-semibold text-ink">
                            {fmt(round2(num(it.qty) * num(it.unitPrice)))}
                          </span>
                        </div>
                        <div className="col-span-1 flex justify-end pt-5">
                          <button
                            onClick={() => removeItem(it.rowKey)}
                            className="text-ink/40 hover:text-coral transition-colors p-1"
                            title="Remove medicine"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }

                // Default: Custom item
                return (
                  <div key={it.rowKey} className="p-2.5 rounded-lg bg-canvas border border-line/60">
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <div className="flex items-center gap-1.5 text-[11px] font-semibold text-ink/60">
                        <Plus className="w-3.5 h-3.5" /> Custom Item
                      </div>
                    </div>
                    <div className="grid grid-cols-12 gap-2 items-start">
                      <div className="col-span-12 sm:col-span-4">
                        <label className="text-[10px] text-ink/40 block mb-0.5 font-medium">Description</label>
                        <Input
                          placeholder="Description"
                          value={it.description}
                          onChange={(e) => {
                            updateItem(it.rowKey, { description: e.target.value });
                            setInvErr((p) => ({ ...p, items: undefined }));
                          }}
                        />
                      </div>
                      <div className="col-span-6 sm:col-span-2">
                        <label className="text-[10px] text-ink/40 block mb-0.5 font-medium">Category</label>
                        <Select
                          value={it.category}
                          onChange={(e) => {
                            const newCat = e.target.value as InvoiceItem['category'];
                            updateItem(it.rowKey, {
                              category: newCat,
                              referenceId: newCat === 'Medication' ? it.referenceId : '',
                            });
                          }}
                        >
                          {ITEM_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                        </Select>
                      </div>
                      <div className="col-span-6 sm:col-span-2">
                        <label className="text-[10px] text-ink/40 block mb-0.5 font-medium">Quantity</label>
                        <NumberInput
                          placeholder="Qty"
                          value={String(it.qty)}
                          onChange={(e) => updateItem(it.rowKey, { qty: numMin(e.target.value, 1, 1) })}
                          min={1}
                        />
                      </div>
                      <div className="col-span-6 sm:col-span-2">
                        <label className="text-[10px] text-ink/40 block mb-0.5 font-medium">Unit price</label>
                        <NumberInput
                          placeholder="Unit price"
                          value={String(it.unitPrice)}
                          onChange={(e) => updateItem(it.rowKey, { unitPrice: numMin(e.target.value, 0) })}
                          min={0}
                        />
                      </div>
                      <div className="col-span-5 sm:col-span-1 text-right pt-5">
                        <span className="text-xs font-semibold text-ink">
                          {fmt(round2(num(it.qty) * num(it.unitPrice)))}
                        </span>
                      </div>
                      <div className="col-span-1 flex justify-end pt-5">
                        <button
                          onClick={() => removeItem(it.rowKey)}
                          className="text-ink/40 hover:text-coral transition-colors p-1"
                          title="Remove custom item"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Totals preview */}
            <div className="flex justify-end mt-3">
              <div className="w-64 space-y-1 text-sm">
                {previewTotals.itemsSubtotal > 0 &&
                  (num(invForm.consultantCharge) > 0 ||
                    num(invForm.fileCharge) > 0 ||
                    num(invForm.dripperCharge) > 0 ||
                    num(invForm.injectionCharge) > 0 ||
                    num(invForm.surgeryCharge) > 0 ||
                    num(invForm.certificateCharge) > 0 ||
                    num(invForm.hostelingCharge) > 0) && (
                  <div className="flex justify-between text-ink/60 text-xs">
                    <span>Medicines / Items</span>
                    <span>{fmt(previewTotals.itemsSubtotal)}</span>
                  </div>
                )}
                {num(invForm.consultantCharge) > 0 && (
                  <div className="flex justify-between text-ink/60 text-xs">
                    <span>Consultant charge</span>
                    <span>{fmt(num(invForm.consultantCharge))}</span>
                  </div>
                )}
                {num(invForm.fileCharge) > 0 && (
                  <div className="flex justify-between text-ink/60 text-xs">
                    <span>File charge</span>
                    <span>{fmt(num(invForm.fileCharge))}</span>
                  </div>
                )}
                {num(invForm.dripperCharge) > 0 && (
                  <div className="flex justify-between text-ink/60 text-xs">
                    <span>Dripper / Bottle charge</span>
                    <span>{fmt(num(invForm.dripperCharge))}</span>
                  </div>
                )}
                {num(invForm.injectionCharge) > 0 && (
                  <div className="flex justify-between text-ink/60 text-xs">
                    <span>Injection charge</span>
                    <span>{fmt(num(invForm.injectionCharge))}</span>
                  </div>
                )}
                {num(invForm.surgeryCharge) > 0 && (
                  <div className="flex justify-between text-ink/60 text-xs">
                    <span>Surgery charge</span>
                    <span>{fmt(num(invForm.surgeryCharge))}</span>
                  </div>
                )}
                {num(invForm.certificateCharge) > 0 && (
                  <div className="flex justify-between text-ink/60 text-xs">
                    <span>Certificate charge</span>
                    <span>{fmt(num(invForm.certificateCharge))}</span>
                  </div>
                )}
                {num(invForm.hostelingCharge) > 0 && (
                  <div className="flex justify-between text-ink/60 text-xs">
                    <span>Hosteling charge</span>
                    <span>{fmt(num(invForm.hostelingCharge))}</span>
                  </div>
                )}
                <div className="flex justify-between text-ink/60 pt-1 border-t border-line/60">
                  <span>Subtotal</span>
                  <span>{fmt(previewTotals.subtotal)}</span>
                </div>
                {previewTotals.itemDiscount > 0 && <div className="flex justify-between text-ink/60"><span>Line discounts</span><span>-{fmt(previewTotals.itemDiscount)}</span></div>}
                <div className="flex justify-between text-ink/60"><span>Discount</span><span>-{fmt(previewTotals.invoiceDiscount)}</span></div>
                {previewTotals.couponTotal > 0 && <div className="flex justify-between text-ink/60"><span>Coupons</span><span>-{fmt(previewTotals.couponTotal)}</span></div>}
                <div className="flex justify-between font-semibold text-ink border-t border-line pt-1"><span>Total</span><span>{fmt(previewTotals.total)}</span></div>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={() => setInvModal(false)}>Cancel</Button>
            <Button onClick={saveInvoice}>{editingId ? 'Save changes' : `Create ${invForm.docType.toLowerCase()}`}</Button>
          </div>
        </div>
      </Modal>

      {/* ===== Invoice detail modal ===== */}
      <Modal open={!!detailInv} onClose={() => setDetailInvId(null)} title="Document details" wide>
        {detailInv && (() => {
          const t = invoiceTotals(detailInv);
          const inv = detailInv;
          return (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-lg font-semibold text-ink">{inv.number}</div>
                  <div className="text-xs text-ink/50 mt-0.5">
                    {inv.docType} · {fmtDate(inv.date)}{inv.dueDate ? ` · Due ${fmtDate(inv.dueDate)}` : ''}
                  </div>
                </div>
                <Badge status={inv.status} />
              </div>
              <div className="grid grid-cols-3 gap-3 text-xs">
                <div className="rounded-lg bg-canvas p-3">
                  <div className="text-ink/40 uppercase tracking-wide text-[10px] mb-1">Client</div>
                  <div className="text-ink font-medium">{ownerName(inv.ownerId)}</div>
                </div>
                <div className="rounded-lg bg-canvas p-3">
                  <div className="text-ink/40 uppercase tracking-wide text-[10px] mb-1">Pet</div>
                  <div className="text-ink font-medium">{petName(inv.petId)}</div>
                </div>
                <div className="rounded-lg bg-canvas p-3">
                  <div className="text-ink/40 uppercase tracking-wide text-[10px] mb-1">Payment method</div>
                  <div className="text-ink font-medium">{inv.method || '—'}</div>
                </div>
              </div>

              {/* Items */}
              <div className="border-t border-line pt-3">
                <div className="text-[11px] font-semibold text-ink/50 uppercase tracking-wide mb-2">Line items</div>
                <div className="space-y-1">
                  {inv.items.map((it, idx) => (
                    <div key={`${inv.id}-line-${idx}-${it.description}`} className="flex items-start justify-between px-3 py-2 rounded-lg bg-canvas text-xs">
                      <div>
                        <div className="text-ink/80 font-medium">{it.description}</div>
                        <div className="text-ink/40 text-[10px] mt-0.5">{it.category} · Qty {num(it.qty)} × {fmt(num(it.unitPrice))}</div>
                      </div>
                      <span className="font-medium text-ink">{fmt(round2(num(it.qty) * num(it.unitPrice)))}</span>
                    </div>
                  ))}
                  {num(inv.consultantCharge) > 0 && (
                    <div className="flex items-start justify-between px-3 py-2 rounded-lg bg-canvas text-xs">
                      <div>
                        <div className="text-ink/80 font-medium">Consultant Charge</div>
                        <div className="text-ink/40 text-[10px] mt-0.5">Consultation fee</div>
                      </div>
                      <span className="font-medium text-ink">{fmt(num(inv.consultantCharge))}</span>
                    </div>
                  )}
                  {num(inv.fileCharge) > 0 && (
                    <div className="flex items-start justify-between px-3 py-2 rounded-lg bg-canvas text-xs">
                      <div>
                        <div className="text-ink/80 font-medium">File Charge</div>
                        <div className="text-ink/40 text-[10px] mt-0.5">Case paper / Registration fee</div>
                      </div>
                      <span className="font-medium text-ink">{fmt(num(inv.fileCharge))}</span>
                    </div>
                  )}
                  {num(inv.dripperCharge) > 0 && (
                    <div className="flex items-start justify-between px-3 py-2 rounded-lg bg-canvas text-xs">
                      <div>
                        <div className="text-ink/80 font-medium">Dripper Charge</div>
                        <div className="text-ink/40 text-[10px] mt-0.5">Bottle / IV infusion charge</div>
                      </div>
                      <span className="font-medium text-ink">{fmt(num(inv.dripperCharge))}</span>
                    </div>
                  )}
                  {num(inv.injectionCharge) > 0 && (
                    <div className="flex items-start justify-between px-3 py-2 rounded-lg bg-canvas text-xs">
                      <div>
                        <div className="text-ink/80 font-medium">Injection Charge</div>
                        <div className="text-ink/40 text-[10px] mt-0.5">Injection administration fee</div>
                      </div>
                      <span className="font-medium text-ink">{fmt(num(inv.injectionCharge))}</span>
                    </div>
                  )}
                  {num(inv.surgeryCharge) > 0 && (
                    <div className="flex items-start justify-between px-3 py-2 rounded-lg bg-canvas text-xs">
                      <div>
                        <div className="text-ink/80 font-medium">Surgery Charge</div>
                        <div className="text-ink/40 text-[10px] mt-0.5">Surgical procedure fee</div>
                      </div>
                      <span className="font-medium text-ink">{fmt(num(inv.surgeryCharge))}</span>
                    </div>
                  )}
                  {num(inv.certificateCharge) > 0 && (
                    <div className="flex items-start justify-between px-3 py-2 rounded-lg bg-canvas text-xs">
                      <div>
                        <div className="text-ink/80 font-medium">Certificate Charge</div>
                        <div className="text-ink/40 text-[10px] mt-0.5">Health / Vaccination / Travel certificate fee</div>
                      </div>
                      <span className="font-medium text-ink">{fmt(num(inv.certificateCharge))}</span>
                    </div>
                  )}
                  {num(inv.hostelingCharge) > 0 && (
                    <div className="flex items-start justify-between px-3 py-2 rounded-lg bg-canvas text-xs">
                      <div>
                        <div className="text-ink/80 font-medium">Hosteling Charge</div>
                        <div className="text-ink/40 text-[10px] mt-0.5">Boarding / Pet stay fee</div>
                      </div>
                      <span className="font-medium text-ink">{fmt(num(inv.hostelingCharge))}</span>
                    </div>
                  )}
                </div>
                <div className="mt-3 ml-auto w-64 space-y-1 text-sm">
                  {t.itemsSubtotal > 0 &&
                    (num(inv.consultantCharge) > 0 ||
                      num(inv.fileCharge) > 0 ||
                      num(inv.dripperCharge) > 0 ||
                      num(inv.injectionCharge) > 0 ||
                      num(inv.surgeryCharge) > 0 ||
                      num(inv.certificateCharge) > 0 ||
                      num(inv.hostelingCharge) > 0) && (
                    <div className="flex justify-between text-ink/60 text-xs"><span>Medicines / Items</span><span>{fmt(t.itemsSubtotal)}</span></div>
                  )}
                  {num(inv.consultantCharge) > 0 && (
                    <div className="flex justify-between text-ink/60 text-xs"><span>Consultant charge</span><span>{fmt(num(inv.consultantCharge))}</span></div>
                  )}
                  {num(inv.fileCharge) > 0 && (
                    <div className="flex justify-between text-ink/60 text-xs"><span>File charge</span><span>{fmt(num(inv.fileCharge))}</span></div>
                  )}
                  {num(inv.dripperCharge) > 0 && (
                    <div className="flex justify-between text-ink/60 text-xs"><span>Dripper / Bottle charge</span><span>{fmt(num(inv.dripperCharge))}</span></div>
                  )}
                  {num(inv.injectionCharge) > 0 && (
                    <div className="flex justify-between text-ink/60 text-xs"><span>Injection charge</span><span>{fmt(num(inv.injectionCharge))}</span></div>
                  )}
                  {num(inv.surgeryCharge) > 0 && (
                    <div className="flex justify-between text-ink/60 text-xs"><span>Surgery charge</span><span>{fmt(num(inv.surgeryCharge))}</span></div>
                  )}
                  {num(inv.certificateCharge) > 0 && (
                    <div className="flex justify-between text-ink/60 text-xs"><span>Certificate charge</span><span>{fmt(num(inv.certificateCharge))}</span></div>
                  )}
                  {num(inv.hostelingCharge) > 0 && (
                    <div className="flex justify-between text-ink/60 text-xs"><span>Hosteling charge</span><span>{fmt(num(inv.hostelingCharge))}</span></div>
                  )}
                  <div className="flex justify-between text-ink/60 pt-1 border-t border-line/60"><span>Subtotal</span><span>{fmt(t.subtotal)}</span></div>
                  {t.itemDiscount > 0 && <div className="flex justify-between text-ink/60"><span>Line discounts</span><span>-{fmt(t.itemDiscount)}</span></div>}
                  {t.invoiceDiscount > 0 && <div className="flex justify-between text-ink/60"><span>Discount</span><span>-{fmt(t.invoiceDiscount)}</span></div>}
                  {t.couponTotal > 0 && <div className="flex justify-between text-ink/60"><span>Coupons</span><span>-{fmt(t.couponTotal)}</span></div>}
                  {t.taxTotal > 0 && <div className="flex justify-between text-ink/60"><span>Tax</span><span>{fmt(t.taxTotal)}</span></div>}
                  <div className="flex justify-between font-semibold text-ink border-t border-line pt-1"><span>Total</span><span>{fmt(t.total)}</span></div>
                  <div className="flex justify-between text-plum text-xs"><span>Paid</span><span>{fmt(t.amountPaid)}</span></div>
                  <div className="flex justify-between font-semibold text-coral"><span>Balance</span><span>{fmt(t.balance)}</span></div>
                </div>
              </div>

              {/* Payments history */}
              {inv.payments && inv.payments.length > 0 && (
                <div className="border-t border-line pt-3">
                  <div className="text-[11px] font-semibold text-ink/50 uppercase tracking-wide mb-2">Payment history</div>
                  <div className="space-y-1">
                    {inv.payments.map((p) => (
                      <div key={p.id} className="flex items-center justify-between px-3 py-2 rounded-lg bg-canvas text-xs">
                        <div>
                          <span className="text-ink/80 font-medium">{fmt(num(p.amount))}</span>
                          <span className="text-ink/40 ml-2">{p.method}</span>
                          <span className="text-ink/40 ml-2">{fmtDate(p.date)}</span>
                        </div>
                        {p.reference && <span className="text-ink/40 text-[10px]">Ref: {p.reference}</span>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Actions */}
              <div className="flex flex-wrap gap-2 pt-1">
                <Button variant="outline" onClick={() => { openEditInvoice(inv); setDetailInvId(null); }}>
                  <FileText className="w-4 h-4" /> Edit
                </Button>
                {inv.docType === 'Estimate' && inv.status !== 'Converted' && (
                  <Button variant="outline" onClick={() => { convertEstimate(inv.id); setDetailInvId(null); }}>
                    <RotateCcw className="w-4 h-4" /> Convert to invoice
                  </Button>
                )}
                {(inv.status === 'Pending' || inv.status === 'Overdue' || inv.status === 'Sent' || inv.status === 'Partial') && (
                  <>
                    <Button variant="outline" onClick={() => openPayModal(inv)}>
                      <DollarSign className="w-4 h-4" /> Record payment
                    </Button>
                    <Button onClick={() => { markPaid(inv.id); setDetailInvId(null); }}>
                      <CheckCircle2 className="w-4 h-4" /> Mark fully paid
                    </Button>
                  </>
                )}
                <Button variant="ghost" onClick={async () => { if (await deleteInvoice(inv)) setDetailInvId(null); }} className="text-coral">
                  <Trash2 className="w-4 h-4" /> Delete
                </Button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* ===== Payment modal ===== */}
      <Modal open={!!payInv} onClose={() => { setPayInvId(null); setPayErr(''); }} title="Record payment">
        {payInv && (() => {
          const t = invoiceTotals(payInv);
          return (
            <div className="space-y-3">
              {payErr && (
                <div className="flex items-start gap-2 rounded-xl border border-coral/30 bg-coral/5 px-3 py-2.5 text-xs font-medium text-coral">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
                  <span>{payErr}</span>
                </div>
              )}
              <div className="rounded-lg bg-canvas p-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-ink/60">{payInv.number}</span>
                  <span className="font-semibold text-ink">Balance: {fmt(t.balance)}</span>
                </div>
                {t.amountPaid > 0 && (
                  <div className="flex justify-between text-xs text-ink/50 mt-1">
                    <span>Already paid</span>
                    <span>{fmt(t.amountPaid)} of {fmt(t.total)}</span>
                  </div>
                )}
              </div>
              <Field label="Amount" required error={payErr && !payForm.amount ? 'Required' : undefined}>
                <NumberInput value={payForm.amount} onChange={(e) => { setPayForm((f) => ({ ...f, amount: e.target.value })); setPayErr(''); }} min={0} step={0.5} prefix={settings.currencySymbol} />
              </Field>
              <Field label="Payment method">
                <Select value={payForm.method} onChange={(e) => setPayForm((f) => ({ ...f, method: e.target.value as Payment['method'] }))}>
                  {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                </Select>
              </Field>
              <Field label="Reference">
                <Input placeholder="Transaction ID…" value={payForm.reference} onChange={(e) => setPayForm((f) => ({ ...f, reference: e.target.value }))} />
              </Field>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => { setPayInvId(null); setPayErr(''); }}>Cancel</Button>
                <Button onClick={recordPayment}>Record payment</Button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {/* ===== Expense create/edit modal ===== */}
      <Modal open={expModal} onClose={() => setExpModal(false)} title={db.expenses.find((e) => e.id === expForm.id) ? 'Edit expense' : 'New expense'} wide>
        <div className="space-y-4">
          {expErr.form && (
            <div className="flex items-start gap-2 rounded-xl border border-coral/30 bg-coral/5 px-3 py-2.5 text-xs font-medium text-coral">
              <AlertCircle className="w-4 h-4 shrink-0 mt-px" />
              <span>{expErr.form}</span>
            </div>
          )}
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            <Field label="Number">
              <Input value={expForm.number} onChange={(e) => setExp('number', e.target.value)} />
            </Field>
            <Field label="Date">
              <DateInput value={expForm.date} onChange={(e) => setExp('date', e.target.value)} allowPast />
            </Field>
            <Field label="Category">
              <Select value={expForm.category} onChange={(e) => setExp('category', e.target.value)}>
                {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Description" required error={expErr.description}>
            <Input placeholder="Expense description…" value={expForm.description} onChange={(e) => { setExp('description', e.target.value); setExpErr((p) => ({ ...p, description: undefined })); }} error={!!expErr.description} />
          </Field>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
            <Field label="Vendor">
              <Input placeholder="Vendor name…" value={expForm.vendor} onChange={(e) => setExp('vendor', e.target.value)} />
            </Field>
            <Field label="Payment method">
              <Select value={expForm.paymentMethod} onChange={(e) => setExp('paymentMethod', e.target.value)}>
                <option value="">—</option>
                <option value="Cash">Cash</option>
                <option value="Card">Card</option>
                <option value="Transfer">Transfer</option>
                <option value="Cheque">Cheque</option>
              </Select>
            </Field>
            <Field label="Status">
              <Select value={expForm.status} onChange={(e) => setExp('status', e.target.value)}>
                <option value="Paid">Paid</option>
                <option value="Pending">Pending</option>
                <option value="Scheduled">Scheduled</option>
              </Select>
            </Field>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Field label="Amount" required error={expErr.amount}>
              <NumberInput value={String(expForm.amount)} onChange={(e) => { setExp('amount', numMin(e.target.value, 0)); setExpErr((p) => ({ ...p, amount: undefined })); }} min={0} prefix={settings.currencySymbol} error={!!expErr.amount} />
            </Field>
            <Field label="Tax">
              <NumberInput value={String(expForm.tax)} onChange={(e) => setExp('tax', numMin(e.target.value, 0))} min={0} prefix={settings.currencySymbol} />
            </Field>
            <Field label="Total (auto)">
              <div className="flex items-center h-10 px-3 rounded-lg bg-canvas text-sm font-medium text-ink">{fmt(round2(numMin(expForm.amount, 0) + numMin(expForm.tax, 0)))}</div>
            </Field>
            <Field label="Receipt #">
              <Input placeholder="Receipt number…" value={expForm.receiptNumber} onChange={(e) => setExp('receiptNumber', e.target.value)} />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Recurring">
              <Select value={expForm.recurrencePattern} onChange={(e) => { setExp('recurrencePattern', e.target.value); setExp('recurring', e.target.value !== 'None'); }}>
                <option value="None">None</option>
                <option value="Weekly">Weekly</option>
                <option value="Monthly">Monthly</option>
                <option value="Quarterly">Quarterly</option>
                <option value="Yearly">Yearly</option>
              </Select>
            </Field>
          </div>
          <Field label="Notes">
            <Textarea value={expForm.notes} onChange={(e) => setExp('notes', e.target.value)} placeholder="Optional notes…" />
          </Field>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={() => setExpModal(false)}>Cancel</Button>
            <Button onClick={saveExpense}>Save expense</Button>
          </div>
        </div>
      </Modal>

      {/* ===== Expense detail modal ===== */}
      <Modal open={!!detailExp} onClose={() => setDetailExpId(null)} title="Expense details">
        {detailExp && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-lg font-semibold text-ink">{detailExp.number}</div>
                <div className="text-xs text-ink/50 mt-0.5">{fmtDate(detailExp.date)}</div>
              </div>
              <span className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                detailExp.status === 'Paid' ? 'bg-lilac text-plum' :
                detailExp.status === 'Pending' ? 'bg-amber-50 text-amber-700' :
                'bg-sky-50 text-sky-700'
              }`}>{detailExp.status}</span>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-lg bg-canvas p-3">
                <div className="text-ink/40 uppercase tracking-wide text-[10px] mb-1">Category</div>
                <div className="text-ink font-medium">{detailExp.category}</div>
              </div>
              <div className="rounded-lg bg-canvas p-3">
                <div className="text-ink/40 uppercase tracking-wide text-[10px] mb-1">Vendor</div>
                <div className="text-ink font-medium">{detailExp.vendor || '—'}</div>
              </div>
              <div className="rounded-lg bg-canvas p-3">
                <div className="text-ink/40 uppercase tracking-wide text-[10px] mb-1">Payment method</div>
                <div className="text-ink font-medium">{detailExp.paymentMethod || '—'}</div>
              </div>
              <div className="rounded-lg bg-canvas p-3">
                <div className="text-ink/40 uppercase tracking-wide text-[10px] mb-1">Receipt #</div>
                <div className="text-ink font-medium">{detailExp.receiptNumber || '—'}</div>
              </div>
            </div>
            <div className="rounded-lg bg-canvas p-3">
              <div className="text-ink/80 text-sm font-medium mb-1">{detailExp.description}</div>
              {detailExp.notes && <div className="text-xs text-ink/50">{detailExp.notes}</div>}
              {detailExp.recurring && (
                <div className="text-[10px] text-sky-700 font-semibold mt-1">Recurring: {detailExp.recurrencePattern}</div>
              )}
            </div>
            <div className="ml-auto w-48 space-y-1 text-sm">
              <div className="flex justify-between text-ink/60"><span>Amount</span><span>{fmt(num(detailExp.amount))}</span></div>
              <div className="flex justify-between text-ink/60"><span>Tax</span><span>{fmt(num(detailExp.tax))}</span></div>
              <div className="flex justify-between font-semibold text-ink border-t border-line pt-1"><span>Total</span><span>{fmt(num(detailExp.total))}</span></div>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => openEditExpense(detailExp)}><FileText className="w-4 h-4" /> Edit</Button>
              <Button variant="ghost" onClick={async () => { if (await deleteExpense(detailExp)) setDetailExpId(null); }} className="text-coral"><Trash2 className="w-4 h-4" /> Delete</Button>
            </div>
          </div>
        )}
      </Modal>
    </Shell>
  );
}
