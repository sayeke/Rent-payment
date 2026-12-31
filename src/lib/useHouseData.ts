import { useEffect, useRef, useState } from 'react';
import { collection, doc, onSnapshot, type Unsubscribe } from 'firebase/firestore';
import {
  COLLECTIONS,
  type BillItem,
  type BillingCycle,
  type DepositTransaction,
  type FixedBillTemplate,
  type HouseSettings,
  type LedgerTransaction,
  type PaymentSubmission,
  type Tenant,
} from '../../shared/types';
import { bootstrapHouseOverview } from './api';
import { db, handleFirestoreError, OperationType } from './firebase';

export interface HouseDataState {
  loading: boolean;
  error: string | null;
  settings: HouseSettings | null;
  tenants: Tenant[];
  fixedBills: FixedBillTemplate[];
  cycles: BillingCycle[];
  billItems: BillItem[];
  submissions: PaymentSubmission[];
  ledgerTransactions: LedgerTransaction[];
  depositTransactions: DepositTransaction[];
}

const INITIAL_STATE: HouseDataState = {
  loading: true,
  error: null,
  settings: null,
  tenants: [],
  fixedBills: [],
  cycles: [],
  billItems: [],
  submissions: [],
  ledgerTransactions: [],
  depositTransactions: [],
};

function sortTenants(items: Tenant[]): Tenant[] {
  return [...items].sort((a, b) => {
    if ((a.sortOrder ?? 0) !== (b.sortOrder ?? 0)) {
      return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    }
    return a.name.localeCompare(b.name);
  });
}

function sortFixedBills(items: FixedBillTemplate[]): FixedBillTemplate[] {
  return [...items].sort((a, b) => {
    if ((a.sortOrder ?? 0) !== (b.sortOrder ?? 0)) {
      return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    }
    return a.label.localeCompare(b.label);
  });
}

function sortCycles(items: BillingCycle[]): BillingCycle[] {
  return [...items].sort((a, b) => b.id.localeCompare(a.id));
}

function sortBillItems(items: BillItem[]): BillItem[] {
  return [...items].sort((a, b) => {
    if ((a.sortOrder ?? 0) !== (b.sortOrder ?? 0)) {
      return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    }
    return (a.createdAt || '').localeCompare(b.createdAt || '');
  });
}

function sortByTimestampDesc<T extends { createdAt?: string; submittedAt?: string }>(
  items: T[],
): T[] {
  return [...items].sort((a, b) => {
    const tA = a.submittedAt || a.createdAt || '';
    const tB = b.submittedAt || b.createdAt || '';
    return tB.localeCompare(tA);
  });
}

/**
 * Subscribes in real time to all 8 public-safe house collections and triggers
 * idempotent server bootstrap once on mount if `settings/house` does not yet exist.
 */
export function useHouseData(): HouseDataState {
  const [state, setState] = useState<HouseDataState>(INITIAL_STATE);
  const bootstrapTriggeredRef = useRef(false);

  useEffect(() => {
    let active = true;
    const readyKeys = new Set<string>();
    const totalStreams = 8;

    const triggerBootstrapOnce = () => {
      if (bootstrapTriggeredRef.current) return;
      bootstrapTriggeredRef.current = true;
      void bootstrapHouseOverview()
        .then((overview) => {
          if (!active) return;
          setState((prev) => ({
            ...prev,
            loading: false,
            error: null,
            settings: prev.settings ?? overview.house,
            tenants: prev.tenants.length > 0 ? prev.tenants : sortTenants(overview.tenants),
            fixedBills:
              prev.fixedBills.length > 0 ? prev.fixedBills : sortFixedBills(overview.fixedBills),
            cycles: prev.cycles.length > 0 ? prev.cycles : sortCycles(overview.cycles),
            billItems:
              prev.billItems.length > 0 ? prev.billItems : sortBillItems(overview.billItems),
            submissions:
              prev.submissions.length > 0
                ? prev.submissions
                : sortByTimestampDesc(overview.submissions),
            ledgerTransactions:
              prev.ledgerTransactions.length > 0
                ? prev.ledgerTransactions
                : sortByTimestampDesc(overview.ledgerTransactions),
            depositTransactions:
              prev.depositTransactions.length > 0
                ? prev.depositTransactions
                : sortByTimestampDesc(overview.depositTransactions),
          }));
        })
        .catch((err: unknown) => {
          if (!active) return;
          const message =
            err instanceof Error && err.message
              ? err.message
              : 'Unable to connect to the house ledger. Please reload the page.';
          setState((prev) => ({
            ...prev,
            loading: false,
            error: prev.settings ? prev.error : message,
          }));
        });
    };

    const markReady = (key: string) => {
      readyKeys.add(key);
      if (readyKeys.size >= totalStreams && active) {
        setState((prev) => (prev.loading ? { ...prev, loading: false } : prev));
      }
    };

    const reportListenerError = (
      err: unknown,
      op: OperationType,
      path: string,
    ) => {
      try {
        handleFirestoreError(err, op, path);
      } catch {
        // Structured FirestoreErrorInfo was logged to console.error by handleFirestoreError.
      }
      if (!active) return;
      // Fall back to server overview once so the UI remains usable if realtime rules are still propagating.
      triggerBootstrapOnce();
      setState((prev) => ({
        ...prev,
        loading: false,
        error: prev.settings
          ? prev.error
          : 'Live updates are temporarily unavailable. Showing the latest saved data.',
      }));
    };

    const unsubscribers: Unsubscribe[] = [];

    // 1. settings/house
    unsubscribers.push(
      onSnapshot(
        doc(db, COLLECTIONS.SETTINGS, 'house'),
        (snap) => {
          if (!active) return;
          if (!snap.exists()) {
            setState((prev) => ({ ...prev, settings: null }));
            triggerBootstrapOnce();
          } else {
            const data = snap.data() as HouseSettings;
            setState((prev) => ({ ...prev, settings: data, error: null }));
          }
          markReady(COLLECTIONS.SETTINGS);
        },
        (err) => reportListenerError(err, OperationType.GET, `${COLLECTIONS.SETTINGS}/house`),
      ),
    );

    // 2. tenants
    unsubscribers.push(
      onSnapshot(
        collection(db, COLLECTIONS.TENANTS),
        (snap) => {
          if (!active) return;
          const items = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Tenant, 'id'>) }));
          setState((prev) => ({ ...prev, tenants: sortTenants(items) }));
          markReady(COLLECTIONS.TENANTS);
        },
        (err) => reportListenerError(err, OperationType.LIST, COLLECTIONS.TENANTS),
      ),
    );

    // 3. fixed_bills
    unsubscribers.push(
      onSnapshot(
        collection(db, COLLECTIONS.FIXED_BILLS),
        (snap) => {
          if (!active) return;
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<FixedBillTemplate, 'id'>),
          }));
          setState((prev) => ({ ...prev, fixedBills: sortFixedBills(items) }));
          markReady(COLLECTIONS.FIXED_BILLS);
        },
        (err) => reportListenerError(err, OperationType.LIST, COLLECTIONS.FIXED_BILLS),
      ),
    );

    // 4. cycles
    unsubscribers.push(
      onSnapshot(
        collection(db, COLLECTIONS.CYCLES),
        (snap) => {
          if (!active) return;
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<BillingCycle, 'id'>),
          }));
          setState((prev) => ({ ...prev, cycles: sortCycles(items) }));
          if (items.length === 0) {
            triggerBootstrapOnce();
          }
          markReady(COLLECTIONS.CYCLES);
        },
        (err) => reportListenerError(err, OperationType.LIST, COLLECTIONS.CYCLES),
      ),
    );

    // 5. bill_items
    unsubscribers.push(
      onSnapshot(
        collection(db, COLLECTIONS.BILL_ITEMS),
        (snap) => {
          if (!active) return;
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<BillItem, 'id'>),
          }));
          setState((prev) => ({ ...prev, billItems: sortBillItems(items) }));
          markReady(COLLECTIONS.BILL_ITEMS);
        },
        (err) => reportListenerError(err, OperationType.LIST, COLLECTIONS.BILL_ITEMS),
      ),
    );

    // 6. payment_submissions
    unsubscribers.push(
      onSnapshot(
        collection(db, COLLECTIONS.PAYMENT_SUBMISSIONS),
        (snap) => {
          if (!active) return;
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<PaymentSubmission, 'id'>),
          }));
          setState((prev) => ({ ...prev, submissions: sortByTimestampDesc(items) }));
          markReady(COLLECTIONS.PAYMENT_SUBMISSIONS);
        },
        (err) => reportListenerError(err, OperationType.LIST, COLLECTIONS.PAYMENT_SUBMISSIONS),
      ),
    );

    // 7. ledger_transactions
    unsubscribers.push(
      onSnapshot(
        collection(db, COLLECTIONS.LEDGER_TRANSACTIONS),
        (snap) => {
          if (!active) return;
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<LedgerTransaction, 'id'>),
          }));
          setState((prev) => ({ ...prev, ledgerTransactions: sortByTimestampDesc(items) }));
          markReady(COLLECTIONS.LEDGER_TRANSACTIONS);
        },
        (err) => reportListenerError(err, OperationType.LIST, COLLECTIONS.LEDGER_TRANSACTIONS),
      ),
    );

    // 8. deposit_transactions
    unsubscribers.push(
      onSnapshot(
        collection(db, COLLECTIONS.DEPOSIT_TRANSACTIONS),
        (snap) => {
          if (!active) return;
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<DepositTransaction, 'id'>),
          }));
          setState((prev) => ({ ...prev, depositTransactions: sortByTimestampDesc(items) }));
          markReady(COLLECTIONS.DEPOSIT_TRANSACTIONS);
        },
        (err) => reportListenerError(err, OperationType.LIST, COLLECTIONS.DEPOSIT_TRANSACTIONS),
      ),
    );

    return () => {
      active = false;
      for (const unsub of unsubscribers) {
        unsub();
      }
    };
  }, []);

  return state;
}
