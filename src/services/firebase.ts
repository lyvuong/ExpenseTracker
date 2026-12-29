import { initializeApp, getApps, getApp } from 'firebase/app';
import type { FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut as firebaseSignOut,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword
} from 'firebase/auth';
import type { User } from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy,
  where
} from 'firebase/firestore';
import type { Firestore } from 'firebase/firestore';
import type {
  AssociableHome,
  AssociableVehicle,
  ExpenseRecord,
  FirebaseConfig,
  LedgerEntry,
  Office,
  PaymentTypeItem,
  ReceiptDraft,
  StatementAccount,
  TargetTaxonomyOverride,
  TaxonomyOverrideDoc,
  Transaction,
  Trip,
  UserAuditInfo,
  UserProfile
} from '../types';
import {
  getStoredFirebaseConfig,
  setStoredFirebaseConfig,
  getStoredFamilyCode,
  setStoredFamilyCode,
  saveLocalTaxonomyOverride,
  loadLocalTaxonomyOverride
} from './storage';

let app: FirebaseApp | null = null;
let db: Firestore | null = null;
let auth: ReturnType<typeof getAuth> | null = null;

const envConfig: FirebaseConfig | null = import.meta.env.VITE_FIREBASE_API_KEY ? {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID
} : null;

export const initializeFirebaseService = (customConfig?: FirebaseConfig): boolean => {
  const config = customConfig || getStoredFirebaseConfig() || envConfig;
  if (!config || !config.apiKey || !config.projectId) {
    console.log('[Firebase] Running in Local Demo Mode');
    return false;
  }

  try {
    app = getApps().length ? getApp() : initializeApp(config);
    db = getFirestore(app);
    auth = getAuth(app);
    if (customConfig) {
      setStoredFirebaseConfig(customConfig);
    }
    console.log('[Firebase] Initialized for project:', config.projectId);
    return true;
  } catch (err) {
    console.warn('[Firebase] Initialization failed:', err);
    return false;
  }
};

export const isFirebaseConfigured = (): boolean => db !== null && auth !== null;

export const subscribeAuth = (callback: (user: UserProfile | null) => void) => {
  if (!auth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      callback({
        uid: user.uid,
        email: user.email,
        displayName: user.displayName || user.email?.split('@')[0] || 'Household Member',
        photoURL: user.photoURL,
        isAnonymous: user.isAnonymous
      });
    } else {
      callback(null);
    }
  });
};

export const loginWithGoogle = async (): Promise<UserProfile | null> => {
  if (!auth) throw new Error('Firebase Auth is not configured.');
  setStoredFamilyCode('');
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const res = await signInWithPopup(auth, provider);
  return {
    uid: res.user.uid,
    email: res.user.email,
    displayName: res.user.displayName,
    photoURL: res.user.photoURL
  };
};

export const tryAutoSignInGoogle = async (): Promise<UserProfile | null> => {
  if (!auth) return null;
  if (auth.currentUser) {
    return {
      uid: auth.currentUser.uid,
      email: auth.currentUser.email,
      displayName: auth.currentUser.displayName,
      photoURL: auth.currentUser.photoURL
    };
  }
  return null;
};

export const loginWithEmail = async (email: string, pass: string): Promise<UserProfile | null> => {
  if (!auth) throw new Error('Firebase Auth is not configured.');
  const res = await signInWithEmailAndPassword(auth, email, pass);
  return {
    uid: res.user.uid,
    email: res.user.email,
    displayName: res.user.displayName || email.split('@')[0],
    photoURL: res.user.photoURL
  };
};

export const registerWithEmail = async (email: string, pass: string): Promise<UserProfile | null> => {
  if (!auth) throw new Error('Firebase Auth is not configured.');
  const res = await createUserWithEmailAndPassword(auth, email, pass);
  return {
    uid: res.user.uid,
    email: res.user.email,
    displayName: email.split('@')[0],
    photoURL: res.user.photoURL
  };
};

export const logoutFirebase = async (): Promise<void> => {
  setStoredFamilyCode('');
  if (auth) {
    await firebaseSignOut(auth);
  }
};

// Personal ledger by default; a household code switches every read and write
// to the shared households/{code} scope that the other family apps use.
const getStorageTarget = (userId: string, familyCode?: string) => {
  const code = (familyCode || getStoredFamilyCode() || '').trim().toUpperCase();
  if (code) {
    return { root: 'households', id: code };
  }
  return { root: 'users', id: userId };
};

// ==========================================
// Shared Transactions Ledger (Firestore)
// users/{uid}/transactions or households/{code}/transactions — the exact same
// collection HomeTracker, AutoTrack, and Statements write to.
// ==========================================

export const subscribeFirestoreTransactions = (
  userId: string,
  familyCode: string | undefined,
  callback: (transactions: Transaction[]) => void
) => {
  if (!db) return () => {};
  const target = getStorageTarget(userId, familyCode);
  const q = query(collection(db, target.root, target.id, 'transactions'), orderBy('date', 'desc'));
  return onSnapshot(q, (snapshot) => {
    callback(snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as Transaction)));
  }, (error) => {
    console.error('[Firestore] Transactions sync error:', error);
    if (error.code === 'permission-denied') {
      console.warn('[Firestore] Permission denied. Clearing invalid household code.');
      setStoredFamilyCode('');
    }
  });
};

export const saveFirestoreTransaction = async (
  userId: string,
  transaction: Transaction,
  familyCode?: string
): Promise<void> => {
  if (!db) return;
  try {
    const target = getStorageTarget(userId, familyCode);
    const clean = JSON.parse(JSON.stringify(transaction));
    await setDoc(doc(db, target.root, target.id, 'transactions', transaction.id), clean, { merge: true });
    console.log(`[Firestore] Transaction saved to ${target.root}/${target.id}:`, transaction.id);
  } catch (err) {
    console.error('[Firestore] Error saving transaction:', err);
  }
};

export const deleteFirestoreTransaction = async (
  userId: string,
  transactionId: string,
  familyCode?: string
): Promise<void> => {
  if (!db) return;
  try {
    const target = getStorageTarget(userId, familyCode);
    await deleteDoc(doc(db, target.root, target.id, 'transactions', transactionId));
  } catch (err) {
    console.error('[Firestore] Error deleting transaction:', err);
  }
};

// ==========================================
// Expense Records (app-specific detail docs)
// households/{code}/expenseRecords/{id} — paired 1:1 with each ExpenseTracker
// transaction in the shared ledger.
// ==========================================

export const subscribeFirestoreExpenseRecords = (
  userId: string,
  familyCode: string | undefined,
  callback: (records: ExpenseRecord[]) => void
) => {
  if (!db) return () => {};
  const target = getStorageTarget(userId, familyCode);
  const q = collection(db, target.root, target.id, 'expenseRecords');
  return onSnapshot(q, (snapshot) => {
    callback(snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as ExpenseRecord)));
  }, (error) => {
    console.error('[Firestore] ExpenseRecords sync error:', error);
    if (error.code === 'permission-denied') {
      console.warn('[Firestore] Permission denied on expenseRecords. Clearing invalid household code.');
      setStoredFamilyCode('');
    }
  });
};

export const saveFirestoreExpenseRecord = async (
  userId: string,
  record: ExpenseRecord,
  familyCode?: string
): Promise<void> => {
  if (!db) return;
  try {
    const target = getStorageTarget(userId, familyCode);
    const clean = JSON.parse(JSON.stringify(record));
    await setDoc(doc(db, target.root, target.id, 'expenseRecords', record.id), clean, { merge: true });
    console.log(`[Firestore] ExpenseRecord saved to ${target.root}/${target.id}:`, record.id);
  } catch (err) {
    console.error('[Firestore] Error saving expenseRecord:', err);
  }
};

export const deleteFirestoreExpenseRecord = async (
  userId: string,
  recordId: string,
  familyCode?: string
): Promise<void> => {
  if (!db) return;
  try {
    const target = getStorageTarget(userId, familyCode);
    await deleteDoc(doc(db, target.root, target.id, 'expenseRecords', recordId));
  } catch (err) {
    console.error('[Firestore] Error deleting expenseRecord:', err);
  }
};

// ==========================================
// Target Entity Collections (Trips, Offices, Family, Properties, Vehicles)
// Shared with Statements PWA: households/{code}/{collectionName}
// ==========================================

export const subscribeFirestoreEntities = <T extends { id: string }>(
  userId: string,
  familyCode: string | undefined,
  collectionName: string,
  callback: (items: T[]) => void
) => {
  if (!db) return () => {};
  const target = getStorageTarget(userId, familyCode);
  const colRef = collection(db, target.root, target.id, collectionName);
  return onSnapshot(colRef, (snapshot) => {
    callback(snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as T)));
  }, (error) => {
    console.error(`[Firestore] ${collectionName} sync error:`, error);
    if (error.code === 'permission-denied') {
      console.warn(`[Firestore] Permission denied on ${collectionName}. Clearing invalid household code.`);
      setStoredFamilyCode('');
    }
  });
};

export const saveFirestoreEntity = async <T extends { id: string }>(
  userId: string,
  collectionName: string,
  entity: T,
  familyCode?: string
): Promise<void> => {
  if (!db) return;
  try {
    const target = getStorageTarget(userId, familyCode);
    const clean = JSON.parse(JSON.stringify(entity));
    await setDoc(doc(db, target.root, target.id, collectionName, entity.id), clean, { merge: true });
  } catch (err: any) {
    console.error(`[Firestore] Error saving ${collectionName}:`, err);
    if (err.code === 'permission-denied') {
      setStoredFamilyCode('');
    }
  }
};

export const deleteFirestoreEntity = async (
  userId: string,
  collectionName: string,
  id: string,
  familyCode?: string
): Promise<void> => {
  if (!db) return;
  try {
    const target = getStorageTarget(userId, familyCode);
    await deleteDoc(doc(db, target.root, target.id, collectionName, id));
  } catch (err) {
    console.error(`[Firestore] Error deleting ${collectionName}:`, err);
  }
};

// Specific helper aliases for backwards compatibility
export const subscribeFirestoreTrips = (userId: string, familyCode: string | undefined, cb: (trips: Trip[]) => void) =>
  subscribeFirestoreEntities<Trip>(userId, familyCode, 'trips', cb);

export const saveFirestoreTrip = (userId: string, trip: Trip, familyCode?: string) =>
  saveFirestoreEntity(userId, 'trips', trip, familyCode);

export const deleteFirestoreTrip = (userId: string, tripId: string, familyCode?: string) =>
  deleteFirestoreEntity(userId, 'trips', tripId, familyCode);

export const subscribeFirestoreOffices = (userId: string, familyCode: string | undefined, cb: (offices: Office[]) => void) =>
  subscribeFirestoreEntities<Office>(userId, familyCode, 'offices', cb);

export const saveFirestoreOffice = (userId: string, office: Office, familyCode?: string) =>
  saveFirestoreEntity(userId, 'offices', office, familyCode);

export const deleteFirestoreOffice = (userId: string, officeId: string, familyCode?: string) =>
  deleteFirestoreEntity(userId, 'offices', officeId, familyCode);

// ==========================================
// Taxonomy Override (Custom Categories & Subcategories)
// Stored at: {target.root}/{target.id}/settings/taxonomy
// Shape: { [target]: { categories: Record<string, string[]>, deleted: string[] } }
// ==========================================

export const subscribeFirestoreTaxonomyOverride = (
  userId: string,
  familyCode: string | undefined,
  callback: (data: TaxonomyOverrideDoc) => void
) => {
  if (!db) {
    callback(loadLocalTaxonomyOverride(familyCode));
    return () => {};
  }
  const target = getStorageTarget(userId, familyCode);
  const ref = doc(db, target.root, target.id, 'settings', 'taxonomy');
  return onSnapshot(ref, (snap) => {
    if (snap.exists()) {
      const data = snap.data() as TaxonomyOverrideDoc;
      saveLocalTaxonomyOverride(familyCode, data);
      callback(data);
    } else {
      callback(loadLocalTaxonomyOverride(familyCode));
    }
  }, (err) => {
    console.warn('[Firestore] Taxonomy override sync error:', err);
    if (err.code === 'permission-denied') {
      console.warn('[Firestore] Permission denied on taxonomy. Clearing invalid household code.');
      setStoredFamilyCode('');
    }
    callback(loadLocalTaxonomyOverride(familyCode));
  });
};

export const saveFirestoreTaxonomyOverride = async (
  userId: string,
  familyCode: string | undefined,
  target: string,
  override: TargetTaxonomyOverride
): Promise<void> => {
  const current = loadLocalTaxonomyOverride(familyCode);
  const updated: TaxonomyOverrideDoc = { ...current, [target]: override };
  saveLocalTaxonomyOverride(familyCode, updated);

  if (!db) return;
  try {
    const storageTarget = getStorageTarget(userId, familyCode);
    const ref = doc(db, storageTarget.root, storageTarget.id, 'settings', 'taxonomy');
    await setDoc(ref, { [target]: JSON.parse(JSON.stringify(override)) }, { merge: true });
  } catch (err: any) {
    console.error('[Firestore] Error saving taxonomy override:', err);
    if (err.code === 'permission-denied') {
      setStoredFamilyCode('');
    }
  }
};

// ==========================================
// Sibling-app association (CarTracker / HomeTracker)
// ==========================================

export const getVehiclesOnce = async (userId: string, familyCode?: string): Promise<AssociableVehicle[]> => {
  if (!db) return [];
  try {
    const target = getStorageTarget(userId, familyCode);
    const snapshot = await getDocs(collection(db, target.root, target.id, 'vehicles'));
    return snapshot.docs.map(d => ({ id: d.id, ...d.data() } as AssociableVehicle));
  } catch (err) {
    console.error('[Firestore] Error fetching vehicles:', err);
    return [];
  }
};

export const getHomesOnce = async (userId: string, familyCode?: string): Promise<AssociableHome[]> => {
  if (!db) return [];
  try {
    const target = getStorageTarget(userId, familyCode);
    const snapshot = await getDocs(collection(db, target.root, target.id, 'houses'));
    return snapshot.docs.map(d => ({ id: d.id, ...d.data() } as AssociableHome));
  } catch (err) {
    console.error('[Firestore] Error fetching homes:', err);
    return [];
  }
};

export const createCarRecord = async (
  userId: string,
  vehicleId: string,
  mileage: number,
  entry: LedgerEntry,
  familyCode?: string
): Promise<void> => {
  if (!db) return;
  try {
    const target = getStorageTarget(userId, familyCode);
    const record = {
      id: entry.id,
      vehicleId,
      mileage,
      category: 'Other',
      type: 'Other Expense',
      createdAt: new Date().toISOString(),
      isTaxDeductible: Boolean(entry.isTaxDeductible)
    };
    await setDoc(doc(db, target.root, target.id, 'records', entry.id), record, { merge: true });
  } catch (err) {
    console.error('[Firestore] Error creating car record:', err);
  }
};

export const createHomeRecord = async (
  userId: string,
  homeId: string,
  entry: LedgerEntry,
  familyCode?: string
): Promise<void> => {
  if (!db) return;
  try {
    const target = getStorageTarget(userId, familyCode);
    const record = {
      id: entry.id,
      homeId,
      category: 'Other',
      type: 'Expense',
      createdAt: new Date().toISOString()
    };
    await setDoc(doc(db, target.root, target.id, 'homeRecords', entry.id), record, { merge: true });
  } catch (err) {
    console.error('[Firestore] Error creating home record:', err);
  }
};

// ==========================================
// Household membership
// ==========================================

export const verifyOrCreateHousehold = async (
  familyCode: string,
  userProfile: UserProfile,
  options: { createIfMissing?: boolean } = {}
): Promise<{ success: boolean; message: string; isNew?: boolean }> => {
  if (!db) return { success: true, message: 'Offline mode active.' };

  const code = familyCode.trim().toUpperCase();
  if (!code) return { success: false, message: 'Please enter a Household Code.' };

  try {
    const metaRef = doc(db, 'households', code, 'metadata', 'info');
    const docSnap = await getDoc(metaRef);

    const auditUser: UserAuditInfo = {
      uid: userProfile.uid,
      displayName: userProfile.displayName || 'Household Member',
      email: userProfile.email || undefined
    };

    if (docSnap.exists()) {
      const data = docSnap.data();
      const existingMembers: UserAuditInfo[] = data.members || [];
      const memberUids: Record<string, boolean> = { ...(data.memberUids || {}) };

      // Deduplicate and update
      const updatedMembers: UserAuditInfo[] = [];
      let matched = false;

      for (const m of existingMembers) {
        const isUidMatch = m.uid === userProfile.uid;
        const isEmailMatch = Boolean(
          userProfile.email && m.email && m.email.toLowerCase() === userProfile.email.toLowerCase()
        );
        const isLegacyStubMatch = Boolean(
          m.uid.startsWith('user-') &&
          userProfile.displayName &&
          m.displayName?.trim().toLowerCase() === userProfile.displayName?.trim().toLowerCase()
        );

        if (isUidMatch || isEmailMatch || isLegacyStubMatch) {
          if (!matched) {
            updatedMembers.push(auditUser);
            memberUids[userProfile.uid] = true;
            matched = true;
          }
        } else {
          updatedMembers.push(m);
        }
      }

      if (!matched) {
        updatedMembers.push(auditUser);
        memberUids[userProfile.uid] = true;
      }

      const membersChanged =
        JSON.stringify(existingMembers) !== JSON.stringify(updatedMembers) ||
        !data.memberUids?.[userProfile.uid];

      if (membersChanged) {
        await setDoc(metaRef, { members: updatedMembers, memberUids }, { merge: true });
      }

      return { success: true, isNew: false, message: `Joined household ${code}.` };
    }

    if (options.createIfMissing === false) {
      return { success: false, message: `Household Code "${code}" does not exist.` };
    }

    const newHousehold = {
      code,
      createdBy: auditUser,
      createdAt: new Date().toISOString(),
      members: [auditUser],
      memberUids: { [userProfile.uid]: true }
    };
    await setDoc(metaRef, newHousehold);
    return { success: true, isNew: true, message: `Created new household ${code}.` };
  } catch (err: any) {
    console.error('[Firestore] Error verifying household:', err);
    if (err.code === 'permission-denied' || err.message?.includes('insufficient permissions')) {
      return {
        success: false,
        message: 'Creating new household codes is restricted to administrators. Ask your admin for an existing code.'
      };
    }
    return { success: false, message: err.message || 'Error joining household code.' };
  }
};

export const subscribeHouseholdMembers = (
  familyCode: string,
  callback: (members: UserAuditInfo[]) => void
) => {
  if (!db || !familyCode) {
    callback([]);
    return () => {};
  }
  const metaRef = doc(db, 'households', familyCode.trim().toUpperCase(), 'metadata', 'info');
  return onSnapshot(metaRef, (snap) => {
    if (!snap.exists()) {
      callback([]);
      return;
    }
    const rawMembers: UserAuditInfo[] = snap.data().members || [];
    const seenUids = new Set<string>();
    const seenEmails = new Set<string>();
    const uniqueMembers: UserAuditInfo[] = [];

    for (const m of rawMembers) {
      if (!m || !m.uid) continue;
      const emailLower = m.email?.toLowerCase();
      if (seenUids.has(m.uid) || (emailLower && seenEmails.has(emailLower))) {
        continue;
      }
      seenUids.add(m.uid);
      if (emailLower) seenEmails.add(emailLower);
      uniqueMembers.push(m);
    }
    callback(uniqueMembers);
  }, (error) => {
    console.error('[Firestore] Household members sync error:', error);
    callback([]);
  });
};

// ==========================================
// Household / User Payment Types Collection
// ==========================================

export const subscribeFirestorePaymentTypes = (
  userId: string,
  familyCode: string | undefined,
  callback: (paymentTypes: PaymentTypeItem[]) => void
) => {
  if (!db) return () => {};
  const target = getStorageTarget(userId, familyCode);
  const q = collection(db, target.root, target.id, 'payment_types');
  return onSnapshot(q, (snapshot) => {
    callback(snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as PaymentTypeItem)));
  }, (error) => {
    console.error('[Firestore] Payment types sync error:', error);
    if (error.code === 'permission-denied') {
      console.warn('[Firestore] Permission denied on payment_types. Clearing invalid household code.');
      setStoredFamilyCode('');
    }
  });
};

export const saveFirestorePaymentType = async (
  userId: string,
  paymentType: PaymentTypeItem,
  familyCode?: string
): Promise<void> => {
  if (!db) return;
  try {
    const target = getStorageTarget(userId, familyCode);
    const clean = JSON.parse(JSON.stringify(paymentType));
    await setDoc(doc(db, target.root, target.id, 'payment_types', paymentType.id), clean, { merge: true });
    console.log(`[Firestore] Payment type saved to ${target.root}/${target.id}:`, paymentType.name);
  } catch (err: any) {
    console.error('[Firestore] Error saving payment type:', err);
    if (err.code === 'permission-denied') {
      setStoredFamilyCode('');
    }
  }
};

export const deleteFirestorePaymentType = async (
  userId: string,
  paymentTypeId: string,
  familyCode?: string
): Promise<void> => {
  if (!db) return;
  try {
    const target = getStorageTarget(userId, familyCode);
    await deleteDoc(doc(db, target.root, target.id, 'payment_types', paymentTypeId));
  } catch (err) {
    console.error('[Firestore] Error deleting payment type:', err);
  }
};

// ==========================================
// Statements PWA Accounts Collection
// Shared with Statements PWA: households/{code}/accounts
// ==========================================

export const subscribeFirestoreAccounts = (
  familyCode: string,
  callback: (accounts: StatementAccount[]) => void
) => {
  if (!db || !familyCode) {
    callback([]);
    return () => {};
  }

  try {
    const target = getStorageTarget('', familyCode);
    const accountsRef = collection(db, target.root, target.id, 'accounts');

    return onSnapshot(accountsRef, (snapshot) => {
      const list: StatementAccount[] = snapshot.docs.map(docSnap => ({
        ...docSnap.data(),
        accountName: docSnap.id
      } as StatementAccount));
      callback(list);
    }, (err) => {
      console.warn('[Firestore] Accounts sync error:', err);
      if (err.code === 'permission-denied') {
        console.warn('[Firestore] Permission denied on accounts. Clearing invalid household code.');
        setStoredFamilyCode('');
      }
      callback([]);
    });
  } catch (err) {
    console.warn('[Firestore] Subscribe accounts warning:', err);
    callback([]);
    return () => {};
  }
};

// ==========================================
// Receipt drafts from the home reader (households only)
// households/{code}/settings/receipts — where the receipt photos can be opened.
export const subscribeFirestoreReceiptAlbum = (
  familyCode: string,
  callback: (albumUrl: string) => void
) => {
  callback('');
  const target = getStorageTarget('', familyCode);
  if (!db || target.root !== 'households') return () => {};
  return onSnapshot(doc(db, target.root, target.id, 'settings', 'receipts'), (snap) => {
    callback(String(snap.data()?.albumUrl || ''));
  }, (err) => {
    console.warn('[Firestore] Receipt album sync error:', err);
  });
};

export const saveFirestoreReceiptAlbum = async (familyCode: string, albumUrl: string): Promise<void> => {
  const target = getStorageTarget('', familyCode);
  if (!db || target.root !== 'households') return;
  await setDoc(doc(db, target.root, target.id, 'settings', 'receipts'), { albumUrl }, { merge: true });
};

// households/{code}/receiptDrafts/{id} — created by the Worker, reviewed here.
// ==========================================

export const subscribeFirestoreReceiptDrafts = (
  familyCode: string,
  callback: (drafts: ReceiptDraft[]) => void
) => {
  if (!db || !familyCode) {
    callback([]);
    return () => {};
  }
  const target = getStorageTarget('', familyCode);
  const q = query(collection(db, target.root, target.id, 'receiptDrafts'), where('status', '==', 'new'));
  return onSnapshot(q, (snapshot) => {
    callback(snapshot.docs
      .map(docSnap => ({ ...docSnap.data(), id: docSnap.id } as ReceiptDraft))
      .sort((a, b) => b.takenAt.localeCompare(a.takenAt)));
  }, (error) => {
    // The household code stays: a missing rule here must not sign the ledger out.
    console.warn('[Firestore] Receipt drafts sync error:', error);
    callback([]);
  });
};

export const setFirestoreReceiptStatus = async (
  familyCode: string,
  draftId: string,
  status: ReceiptDraft['status']
): Promise<void> => {
  if (!db || !familyCode) return;
  try {
    const target = getStorageTarget('', familyCode);
    await updateDoc(doc(db, target.root, target.id, 'receiptDrafts', draftId), { status });
  } catch (err) {
    console.error('[Firestore] Error updating receipt draft:', err);
  }
};
