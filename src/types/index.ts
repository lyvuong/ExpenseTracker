export interface UserAuditInfo {
  uid: string;
  displayName: string;
  email?: string;
}

export interface HouseholdMetadata {
  code: string;
  createdBy: UserAuditInfo;
  createdAt: string;
  members: UserAuditInfo[];
  memberUids?: Record<string, boolean>;
}

export const TARGETS = ['Family', 'Travel', 'Business'] as const;
export type Target = typeof TARGETS[number];
export type ExpenseTarget = Target;

// ==========================================
// Target Entity Collections
// Shared with Statements PWA under households/{code}/{collectionName}
// ==========================================

export interface Trip {
  id: string;
  name: string;
  startDate?: string; // YYYY-MM-DD
  endDate?: string;   // YYYY-MM-DD
  tripType?: string;  // Cruise, Land Tour, Road Trip, Beach Vacation, City Break, etc.
  destinations?: string[];
  notes?: string;
  travelerCount?: number;
  excludeFuelFromCost?: boolean; // Set in Statements: omit date-matched Car fuel from this trip's cost
}

export interface Office {
  id: string;
  name: string;
  officeType?: string; // Headquarters, Branch, Warehouse, Retail, Home Office, etc.
  notes?: string;
}

export interface FamilyMember {
  id: string;
  name: string;
  height?: string;
  weight?: string;
  notes?: string;
}

export type TargetEntity = Trip | Office | FamilyMember;

// ==========================================
// Taxonomy Override (Custom Categories / Subcategories)
// Stored at households/{code}/settings/taxonomy
// ==========================================

export interface TargetTaxonomyOverride {
  /** Custom category→subcategory map (merged on top of built-in defaults) */
  categories: Record<string, string[]>;
  /** Soft-deleted keys: category names or "category::subcategory" pairs */
  deleted: string[];
}

export type TaxonomyOverrideDoc = Partial<Record<string, TargetTaxonomyOverride>>;

export type ExpenseCategory =
  | 'Income'
  | 'Health & Wellness'
  | 'Personal Care'
  | 'Shopping'
  | 'Food & Groceries'
  | 'Entertainment & Leisure'
  | 'Education'
  | 'Gifts & Donations'
  | 'Family & Childcare'
  | 'Subscriptions and Memberships'
  | 'Subscriptions & Memberships'
  | 'Personal Finance'
  | 'Taxes'
  | 'Transportation'
  | 'Lodging'
  | 'Food & Dining'
  | 'Activities & Entertainment'
  | 'Technology'
  | 'Travel Services & Fees'
  | 'Office & Supplies'
  | 'Marketing & Advertising'
  | 'Professional Services'
  | 'Travel & Meals'
  | 'Dues & Subscriptions'
  | 'Professional Development'
  | 'Commissions & Fees'
  | 'Taxes & Licenses'
  | 'Payroll & Contractors'
  | 'Other'
  // Legacy categories
  | 'Grocery'
  | 'Travel'
  | 'Household Supplies'
  | 'Health & Medical'
  | 'Digital & Tech'
  | 'Entertainment'
  | 'Kids & Childcare'
  | 'Pets'
  | 'Insurance';

export type ExpenseSubcategory = string;

export interface PaymentTypeItem {
  id: string;
  name: string;
  ownerUid?: string;
  ownerName?: string;
  isSystemDefault?: boolean;
  isDefault?: boolean;
  createdAt?: string;
  cardDigits?: string[]; // last four digits of its cards, to match receipts
}

export type PaymentType = string;

export interface StatementAccount {
  accountName: string;
  accountCategory?: 'bank' | 'credit_card' | null;
  accountSubtype?: string | null;
  currentBalance?: number | null;
}

// App-specific detail doc paired with each ExpenseTracker ledger row.
// Stored at households/{code}/expenseRecords/{id} (same ID as the transaction).
export interface ExpenseRecord {
  id: string;
  target: Target;             // 'Family' | 'Travel' | 'Business'
  targetEntityId?: string;
  targetEntityLabel?: string;
  category: string;           // raw leaf category, e.g. "Food & Groceries" (not namespaced)
  subcategory?: string;       // raw leaf subcategory
  accountName?: string;       // target account for credit/deposit (from Statements PWA)
  // Foreign-currency capture for international trip expenses — `amount` on the
  // paired Transaction is always the converted USD value.
  foreignAmount?: number;
  foreignCurrency?: string;   // ISO 4217 code, e.g. "EUR"
  exchangeRate?: number;      // USD per 1 unit of foreignCurrency, at the time of entry
  merchantAddress?: string;   // as printed on the receipt
  merchantPhone?: string;
  immichAssetId?: string;     // the photo this entry came from, when a receipt draft was reviewed
}

// What the home reader learned from a receipt photo's own metadata.
export interface PhotoInfo {
  place?: 'home' | 'away'; // by distance from home
  city?: string;
  takenLocal?: string; // YYYY-MM-DDTHH:MM, on the clock where it was taken
}

// A receipt the home reader sent in, waiting to be checked.
// households/{code}/receiptDrafts/{immichAssetId}, created by the Worker.
export interface ReceiptDraft {
  id: string;
  member: string; // who took the photo
  takenAt: string; // ISO date-time
  photo?: PhotoInfo;
  text: string; // everything read off the photo
  error?: string | null; // why reading failed, when it did
  status: 'new' | 'saved' | 'dismissed';
}

// Generic, app-agnostic ledger entry. This is the exact same collection
// HomeTracker, AutoTrack, and Statements write to — users/{uid}/transactions or
// households/{code}/transactions.
export interface Transaction {
  id: string;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  amount: number; // unsigned/positive for new entries; old entries may be signed (negative = credit)
  vendor: string; // store, restaurant or shop
  notes?: string;
  category: string; // namespaced, e.g. "Expense - Family - Food & Groceries - Supermarket"
  paymentType: PaymentType;
  user: string; // household member who logged / paid
  isTaxDeductible?: boolean;
  transactionType?: 'Debit' | 'Credit'; // direction field — present on new entries; absent on old signed-amount entries
  accountName?: string; // target account for credit/deposit (synced with Statements PWA)
  // Legacy fields (old ExpenseTracker entries only — moved to ExpenseRecord for new writes)
  target?: Target;
  targetEntityId?: string;
  targetEntityLabel?: string;
}

// Which app owns a ledger entry, derived from its namespaced category.
export type LedgerSource = 'Expense' | 'Home' | 'Car' | 'Travel' | 'Business' | 'Other';

// Read-side view of a Transaction with its category string parsed apart.
export interface LedgerEntry extends Transaction {
  source: LedgerSource;
  target: Target;
  targetEntityId?: string;
  targetEntityLabel?: string;
  transactionType: 'Debit' | 'Credit'; // always resolved (never undefined) on a LedgerEntry
  amount: number; // always signed: negative = Credit/refund; positive = Debit/expense
  label: string; // leaf category, e.g. "Food & Groceries" or "Lodging"
  detail: string; // subcategory or owning app's context
  isEditable: boolean; // only Expense-owned entries may be edited here
  accountName?: string;
  foreignAmount?: number;
  foreignCurrency?: string;
  exchangeRate?: number;
  merchantAddress?: string;   // as printed on the receipt
  merchantPhone?: string;
  immichAssetId?: string;
}

// Minimal, read-only views of CarTracker's Vehicle and HomeTracker's Home
export interface AssociableVehicle {
  id: string;
  year: number;
  make: string;
  model: string;
  currentMileage: number;
}

export interface AssociableHome {
  id: string;
  nickname: string;
}

export type AssociationTarget =
  | { app: 'car'; vehicleId: string }
  | { app: 'home'; homeId: string };

export interface ExpenseDraft {
  id?: string;
  date: string;
  time: string;
  amount: number; // unsigned/positive — direction is carried by transactionType
  transactionType: 'Debit' | 'Credit';
  vendor: string;
  notes: string;
  target: ExpenseTarget;
  targetEntityId?: string;
  targetEntityLabel?: string;
  category: string;
  subcategory: ExpenseSubcategory;
  paymentType: PaymentType;
  accountName?: string;
  user: string;
  isTaxDeductible: boolean;
  foreignAmount?: number;
  foreignCurrency?: string;
  exchangeRate?: number;
  merchantAddress?: string;   // as printed on the receipt
  merchantPhone?: string;
}

export interface FirebaseConfig {
  apiKey: string;
  authDomain?: string;
  databaseURL?: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
}

export interface UserProfile {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  isAnonymous?: boolean;
}

export type ActiveTab = 'dashboard' | 'log' | 'insights' | 'settings' | 'about';
