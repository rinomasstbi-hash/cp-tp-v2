import { getFirestore, collection, doc, getDocs, getDoc, setDoc, updateDoc, deleteDoc, query, where, serverTimestamp, writeBatch, Timestamp, enableIndexedDbPersistence, initializeFirestore, getCountFromServer, addDoc, setLogLevel } from 'firebase/firestore';
import { TPData, ATPData, PROTAData, KKTPData, PROSEMData, ApiKeyItem, RPMData } from '../types';
import { app, activeConfig } from './firebaseApp';
import { MATA_PELAJARAN, APP_TITLE } from '../components/constants';

// Suppress internal Firestore connection retry / backoff logs when backend quota is exhausted
try {
  setLogLevel('silent');
} catch (e) {}

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  }
}

export const db = getFirestore(app, activeConfig.firestoreDatabaseId || '(default)');

// Enable offline persistence so data is saved locally first
enableIndexedDbPersistence(db).catch((err) => {
    console.warn("Firebase persistence error:", err.code);
});

import { auth } from './authService';

export const notifyQuotaExceeded = (type: 'database' | 'ai' | 'both' = 'database') => {
  try {
    localStorage.setItem('app_quota_exceeded', 'true');
    window.dispatchEvent(new CustomEvent('app-quota-status', {
      detail: { exceeded: true, type, message: 'Batas kuota harian telah tercapai.' }
    }));
  } catch (e) {}
};

export const clearQuotaExceeded = () => {
  try {
    localStorage.removeItem('app_quota_exceeded');
    window.dispatchEvent(new CustomEvent('app-quota-status', {
      detail: { exceeded: false }
    }));
  } catch (e) {}
};

export const isQuotaError = (error: any): boolean => {
  if (!error) return false;
  const msg = typeof error === 'string' ? error : (error.message || String(error));
  const lower = msg.toLowerCase();
  return lower.includes('quota limit exceeded') || 
         lower.includes('quota exceeded') || 
         lower.includes('resource-exhausted') || 
         lower.includes('resource_exhausted') || 
         error.code === 'resource-exhausted' ||
         error.status === 429;
};

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  if (isQuotaError(error)) {
    console.warn(`Firestore Quota Limit Exceeded during ${operationType} on ${path}. Falling back to cached state.`);
    notifyQuotaExceeded('database');
    return;
  }
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
}

const handleBackgroundError = (err: any, colName: string) => {
  if (isQuotaError(err)) {
    handleFirestoreError(err, OperationType.WRITE, colName);
  } else {
    console.warn(`Background sync for ${colName} delayed:`, err?.message || err);
  }
};

// Convert timestamp (number) back and forth is needed sometimes but we are using numbers via serverTimestamp() which becomes FieldValue then number locally?
// No, serverTimestamp() evaluates to Date locally if we use toDate(), or number? 
// Wait, for simplicity let's stick to using Date.now() or let Firebase use Timestamp and we map it to `number`.
export const dateToNumber = (val: any): number => {
    if (val === null || val === undefined) return Date.now();
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
    if (typeof val === 'string') {
        const asNum = Number(val);
        if (Number.isFinite(asNum) && asNum > 0) return asNum;
        const parsed = Date.parse(val);
        if (!Number.isNaN(parsed)) return parsed;
        return Date.now();
    }
    if (typeof val.toMillis === 'function') return val.toMillis();
    if (val instanceof Date) return val.getTime();
    if (typeof val === 'object') {
        // Handle JSON-serialized Firestore Timestamp objects ({ seconds, nanoseconds } or { _seconds, _nanoseconds })
        const secs = typeof val.seconds === 'number' ? val.seconds : (typeof val._seconds === 'number' ? val._seconds : null);
        const nanos = typeof val.nanoseconds === 'number' ? val.nanoseconds : (typeof val._nanoseconds === 'number' ? val._nanoseconds : 0);
        if (secs !== null) {
            return secs * 1000 + Math.floor(nanos / 1_000_000);
        }
    }
    return Date.now();
};

export const removeUndefinedFields = (obj: any): any => {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) {
    return obj
      .filter(item => item !== undefined)
      .map(item => removeUndefinedFields(item));
  }
  if (typeof obj === 'object') {
    if (obj.constructor && obj.constructor.name !== 'Object') {
      return obj;
    }
    const cleanObj: Record<string, any> = {};
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val !== undefined) {
        cleanObj[key] = removeUndefinedFields(val);
      }
    }
    return cleanObj;
  }
  return obj;
};

const cleanStringsInObject = (data: any): any => {
    if (data === null || data === undefined) return data;
    try {
        // Fast path: if it's an object/array, use native JSON stringify/parse
        // Native V8 serialization is orders of magnitude faster than recursive JS loops
        const jsonString = JSON.stringify(data);
        if (jsonString && jsonString.includes('$')) {
             // Only parse if we actually need to replace something
             return JSON.parse(jsonString.replace(/\$/g, ''));
        }
        return data;
    } catch (e) {
        return data;
    }
};

// ============================================================================
// Approved Users
// ============================================================================

export const isUserApproved = async (email: string | null): Promise<boolean> => {
    if (!email) return false;
    if (email === 'rinomasstbi@gmail.com') return true;
    
    // Simple session cache to avoid repeated DB calls on reload
    const cacheKey = `mtsn4jombang_approved_${email}`;
    const cached = sessionStorage.getItem(cacheKey);
    if (cached === 'true') return true;

    try {
        const docRef = doc(db, 'approved_users', email);
        const docSnap = await getDoc(docRef);
        const approved = docSnap.exists();
        if (approved) {
            sessionStorage.setItem(cacheKey, 'true');
        }
        return approved;
    } catch (error: any) {
        if (isQuotaError(error)) {
            console.warn("Firestore quota limit reached while checking user approval, defaulting to approved.");
            return true;
        }
        console.error("Error checking user approval:", error);
        return false;
    }
};

export const recordAccessRequest = async (email: string, name: string | null): Promise<void> => {
    try {
        await setDoc(doc(db, 'access_requests', email), { 
            name: name || email,
            requestedAt: Date.now() 
        });
    } catch (error: any) {
        if (isQuotaError(error)) {
            console.warn("Firestore quota limit reached while recording access request.");
        } else {
            console.error("Error recording access request:", error);
        }
    }
};

export const getAccessRequests = async (): Promise<{email: string, name: string, requestedAt: number}[]> => {
    try {
        const querySnapshot = await getDocs(collection(db, 'access_requests'));
        return querySnapshot.docs.map(doc => ({ 
            email: doc.id,
            name: doc.data().name,
            requestedAt: dateToNumber(doc.data().requestedAt)
        }));
    } catch (error: any) {
        if (isQuotaError(error)) {
            console.warn("Firestore quota limit reached while getting access requests.");
        } else {
            console.error("Error getting access requests:", error);
        }
        return [];
    }
};

export const approveAccessRequest = async (email: string): Promise<void> => {
    try {
        await addApprovedUser(email);
        deleteDoc(doc(db, 'access_requests', email)).catch(e => console.warn(e));
    } catch (error: any) {
         if (isQuotaError(error)) {
             console.warn("Firestore quota limit reached while approving access request.");
         } else {
             console.error("Error approving access request:", error);
         }
    }
};

export const rejectAccessRequest = async (email: string): Promise<void> => {
    try {
        deleteDoc(doc(db, 'access_requests', email)).catch(e => console.warn(e));
    } catch (error: any) {
         if (isQuotaError(error)) {
             console.warn("Firestore quota limit reached while rejecting access request.");
         } else {
             console.error("Error rejecting access request:", error);
         }
    }
};

export interface ApprovedUser {
  email: string;
  name?: string;
  addedAt?: number;
  lastLoginAt?: number;
}

export const getApprovedUsers = async (): Promise<ApprovedUser[]> => {
    try {
        const querySnapshot = await getDocs(collection(db, 'approved_users'));
        const list = querySnapshot.docs.map(doc => {
            const data = doc.data();
            return {
                email: doc.id,
                name: data.name || '',
                addedAt: data.addedAt ? dateToNumber(data.addedAt) : undefined,
                lastLoginAt: data.lastLoginAt ? dateToNumber(data.lastLoginAt) : undefined
            };
        });
        try {
            localStorage.setItem('cached_approved_users', JSON.stringify(list));
        } catch (e) {}
        return list;
    } catch (error: any) {
        if (isQuotaError(error)) {
            console.warn("Firestore quota limit reached while getting approved users, returning cached list.");
        } else {
            console.error("Error getting approved users:", error);
        }
        try {
            const cached = localStorage.getItem('cached_approved_users');
            if (cached) return JSON.parse(cached);
        } catch (e) {}
        return [];
    }
};

export const addApprovedUser = async (email: string, name?: string | null): Promise<void> => {
    try {
        const docRef = doc(db, 'approved_users', email);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
            const data = docSnap.data();
            await setDoc(docRef, {
                name: name || data.name || email,
                addedAt: data.addedAt || Date.now()
            }, { merge: true });
        } else {
            await setDoc(docRef, {
                name: name || email,
                addedAt: Date.now()
            });
        }
    } catch (error: any) {
        if (isQuotaError(error)) {
            console.warn("Firestore quota limit reached while adding approved user.");
        } else {
            console.error("Error adding approved user:", error);
        }
    }
};

export const updateUserLoginTime = async (email: string, name?: string | null): Promise<void> => {
    try {
        const docRef = doc(db, 'approved_users', email);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
            const data = docSnap.data();
            await setDoc(docRef, {
                lastLoginAt: Date.now(),
                name: name || data.name || email,
                addedAt: data.addedAt || Date.now()
            }, { merge: true });
        } else {
            await setDoc(docRef, {
                name: name || email,
                addedAt: Date.now(),
                lastLoginAt: Date.now()
            });
        }
    } catch (error: any) {
        if (isQuotaError(error)) {
            console.warn("Firestore quota limit reached while updating user login time.");
            notifyQuotaExceeded('database');
        } else {
            console.error("Error updating user login time:", error);
        }
    }
};

export const removeApprovedUser = async (email: string): Promise<void> => {
    try {
        deleteDoc(doc(db, 'approved_users', email)).catch(e => console.warn(e));
    } catch (error) {
         console.error("Error removing approved user:", error);
    }
};

export const getTPCountsByUserAndSubject = async (userId: string): Promise<Record<string, number>> => {
    try {
        const q = query(collection(db, 'tps'), where('userId', '==', userId));
        const querySnapshot = await getDocs(q);
        const counts: Record<string, number> = {};
        querySnapshot.docs.forEach(doc => {
            const data = doc.data();
            const subject = data.subject;
            if (subject) {
                counts[subject] = (counts[subject] || 0) + 1;
            }
        });
        return counts;
    } catch (error: any) {
        if (isQuotaError(error)) {
            console.warn("Firestore quota limit reached while getting TP counts by user.");
        } else {
            console.error("Error getting TP counts by user:", error);
        }
        return {};
    }
};

export const getTPCountsBySubject = async (): Promise<Record<string, number>> => {
    try {
        const querySnapshot = await getDocs(collection(db, 'tps'));
        const counts: Record<string, number> = {};
        querySnapshot.docs.forEach(doc => {
            const data = doc.data();
            const subject = data.subject;
            if (subject) {
                counts[subject] = (counts[subject] || 0) + 1;
            }
        });
        try {
            localStorage.setItem('cached_tp_counts', JSON.stringify(counts));
        } catch (e) {}
        return counts;
    } catch (error: any) {
        if (isQuotaError(error)) {
            console.warn("Firestore quota limit reached while getting total TP counts by subject, returning cached counts.");
        } else {
            console.warn("Notice getting total TP counts by subject, using fallback/cached data:", error?.message || error);
        }
        try {
            const cached = localStorage.getItem('cached_tp_counts');
            if (cached) return JSON.parse(cached);
        } catch (e) {}
        return {};
    }
};

// ============================================================================
// TP (Tujuan Pembelajaran)
// ============================================================================

export const getTPsBySubject = async (subject: string): Promise<TPData[]> => {
    if (!subject || subject === 'all') {
        return getAllTPs();
    }
    const q = query(collection(db, 'tps'), where('subject', '==', subject));
    try {
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt),
                updatedAt: dateToNumber(data.updatedAt)
            }) as TPData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'tps');
        return [];
    }
};

export const getAllTPs = async (): Promise<TPData[]> => {
    try {
        const querySnapshot = await getDocs(collection(db, 'tps'));
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt),
                updatedAt: dateToNumber(data.updatedAt)
            }) as TPData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'tps');
        return [];
    }
};

export const saveTP = async (data: Omit<TPData, 'id' | 'createdAt' | 'updatedAt' | 'userId'>): Promise<TPData> => {
    if (!auth.currentUser) {
        throw new Error("Penyimpanan gagal: Anda harus login dengan akun Guru terlebih dahulu.");
    }
    let payload = {
        ...data,
        userId: (auth.currentUser?.uid || ""),
        creatorEmail: (auth.currentUser?.email || ""),
        creatorName: data.creatorName || (auth.currentUser?.displayName || auth.currentUser?.email || "User"),
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
    
    // Completely sanitize payload to prevent Firestore hanging on undefined values or proxy objects
    payload = JSON.parse(JSON.stringify(payload));

    try {
        const newDocRef = doc(collection(db, 'tps'));
        // Optimistic update: Fire and forget
        setDoc(newDocRef, payload).catch(err => handleBackgroundError(err, 'tps'));
        
        return {
            ...payload,
            id: newDocRef.id
        } as TPData;
    } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, 'tps');
        throw error;
    }
};

export const updateTP = async (id: string, data: Partial<TPData>): Promise<TPData> => {
    const docRef = doc(db, 'tps', id);
    try {
        // We do not fetch the current doc to allow offline edits to work seamlessly.
        // We will just merge the updates.
        
        let payload = {
            subject: data.subject,
            cpElements: data.cpElements,
            grade: data.grade,
            creatorEmail: (auth.currentUser?.email || ""),
            creatorName: data.creatorName,
            cpSourceVersion: data.cpSourceVersion,
            additionalNotes: data.additionalNotes,
            tpGroups: data.tpGroups,
            updatedAt: Date.now()
        };
        
        // Remove undefined fields so they are not overwritten
        Object.keys(payload).forEach(key => {
          if ((payload as any)[key] === undefined) {
            delete (payload as any)[key];
          }
        });
        
        payload = JSON.parse(JSON.stringify(payload));
        
        // Optimistic update
        updateDoc(docRef, payload).catch(err => handleBackgroundError(err, 'tps'));
        
        return {
            ...data, // returns the new values
            id,
            updatedAt: Date.now()
        } as TPData;
    } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `tps/${id}`);
        throw error;
    }
};

export const deleteTP = async (id: string): Promise<{ success: boolean }> => {
    try {
        deleteDoc(doc(db, 'tps', id)).catch(e => handleBackgroundError(e, 'tps'));
        return { success: true };
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `tps/${id}`);
        throw error;
    }
};

// ============================================================================
// ATP (Alur Tujuan Pembelajaran)
// ============================================================================

export const deleteATPsByTPId = async (tpId: string): Promise<{ success: boolean }> => {
    const q = query(collection(db, 'atps'), where('tpId', '==', tpId));
    try {
        const snapshot = await getDocs(q);
        const batch = writeBatch(db);
        snapshot.docs.forEach((doc) => {
            batch.delete(doc.ref);
        });
        batch.commit().catch(e => handleBackgroundError(e, 'atps'));
        return { success: true };
    } catch (error) {
         handleFirestoreError(error, OperationType.DELETE, `atps`);
         throw error;
    }
};

export const getATPsByTPId = async (tpId: string): Promise<ATPData[]> => {
    const q = query(collection(db, 'atps'), where('tpId', '==', tpId));
    try {
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as ATPData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'atps');
        return [];
    }
};

export const getATPsBySubject = async (subject: string): Promise<ATPData[]> => {
    if (!subject || subject === 'all') return getAllATPs();
    const q = query(collection(db, 'atps'), where('subject', '==', subject));
    try {
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as ATPData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'atps');
        return [];
    }
};

export const getAllATPs = async (): Promise<ATPData[]> => {
    try {
        const querySnapshot = await getDocs(collection(db, 'atps'));
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as ATPData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'atps');
        return [];
    }
};

export const saveATP = async (data: Omit<ATPData, 'id' | 'createdAt' | 'userId'>): Promise<ATPData> => {
    if (!auth.currentUser) {
        throw new Error("Penyimpanan gagal: Anda harus login dengan akun Guru terlebih dahulu.");
    }
    const newDocRef = doc(collection(db, 'atps'));
    const payload = {
        ...data,
        userId: (auth.currentUser?.uid || ""),
        creatorEmail: (auth.currentUser?.email || ""),
        creatorName: data.creatorName || (auth.currentUser?.displayName || auth.currentUser?.email || "User"),
        createdAt: Date.now(),
    };
    try {
        setDoc(newDocRef, payload).catch(e => console.warn("Background sync delayed:", e));
        return {
            ...data,
            id: newDocRef.id,
            userId: (auth.currentUser?.uid || ""),
            createdAt: Date.now(),
        };
    } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, 'atps');
        throw error;
    }
};

export const deleteATP = async (id: string): Promise<{ success: boolean }> => {
    try {
        deleteDoc(doc(db, 'atps', id)).catch(e => console.warn("Background sync delayed:", e));
        return { success: true };
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `atps/${id}`);
        throw error;
    }
};

export const updateATP = async (id: string, data: Partial<ATPData>): Promise<ATPData> => {
    const docRef = doc(db, 'atps', id);
    try {
        const docSnap = await getDoc(docRef);
        if(!docSnap.exists()) throw new Error("Document not found");
        const currentData = docSnap.data();
        
        const payload = {
            userId: currentData.userId,
            tpId: data.tpId ?? currentData.tpId,
            subject: data.subject ?? currentData.subject,
            content: data.content ?? currentData.content,
            creatorName: data.creatorName ?? currentData.creatorName,
            creatorEmail: (auth.currentUser?.email || ""),
            createdAt: currentData.createdAt
        };
        updateDoc(docRef, payload).catch(e => console.warn("Background sync delayed:", e));
        return {
            ...currentData,
            ...payload,
            id,
            createdAt: dateToNumber(currentData.createdAt)
        } as ATPData;
    } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `atps/${id}`);
        throw error;
    }
};

// ============================================================================
// PROTA (Program Tahunan)
// ============================================================================

export const deletePROTAsByTPId = async (tpId: string): Promise<{ success: boolean }> => {
    const q = query(collection(db, 'protas'), where('tpId', '==', tpId));
    try {
        const snapshot = await getDocs(q);
        const batch = writeBatch(db);
        snapshot.docs.forEach((doc) => {
            batch.delete(doc.ref);
        });
        batch.commit().catch(e => console.warn("Background sync delayed:", e));
        return { success: true };
    } catch (error) {
         handleFirestoreError(error, OperationType.DELETE, `protas`);
         throw error;
    }
};

export const getPROTAsByTPId = async (tpId: string): Promise<PROTAData[]> => {
    const q = query(collection(db, 'protas'), where('tpId', '==', tpId));
    try {
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as PROTAData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'protas');
        return [];
    }
};

export const getPROTAsBySubject = async (subject: string): Promise<PROTAData[]> => {
    if (!subject || subject === 'all') return getAllPROTAs();
    const q = query(collection(db, 'protas'), where('subject', '==', subject));
    try {
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as PROTAData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'protas');
        return [];
    }
};

export const getAllPROTAs = async (): Promise<PROTAData[]> => {
    try {
        const querySnapshot = await getDocs(collection(db, 'protas'));
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as PROTAData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'protas');
        return [];
    }
};

export const savePROTA = async (data: Omit<PROTAData, 'id' | 'createdAt' | 'userId'>): Promise<PROTAData> => {
    if (!auth.currentUser) {
        throw new Error("Penyimpanan gagal: Anda harus login dengan akun Guru terlebih dahulu.");
    }
    const newDocRef = doc(collection(db, 'protas'));
    const payload = {
        ...data,
        userId: (auth.currentUser?.uid || ""),
        creatorName: data.creatorName || (auth.currentUser?.displayName || auth.currentUser?.email || "User"),
        createdAt: Date.now(),
    };
    try {
        setDoc(newDocRef, payload).catch(e => console.warn("Background sync delayed:", e));
        return {
            ...data,
            id: newDocRef.id,
            userId: (auth.currentUser?.uid || ""),
            createdAt: Date.now(),
        };
    } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, 'protas');
        throw error;
    }
};

export const deletePROTA = async (id: string): Promise<{ success: boolean }> => {
    try {
        deleteDoc(doc(db, 'protas', id)).catch(e => console.warn("Background sync delayed:", e));
        return { success: true };
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `protas/${id}`);
        throw error;
    }
};

export const updatePROTA = async (id: string, data: Partial<PROTAData>): Promise<PROTAData> => {
    const docRef = doc(db, 'protas', id);
    try {
        const docSnap = await getDoc(docRef);
        if(!docSnap.exists()) throw new Error("Document not found");
        const currentData = docSnap.data();
        const payload = {
            userId: currentData.userId,
            tpId: data.tpId ?? currentData.tpId,
            subject: data.subject ?? currentData.subject,
            jamPertemuan: data.jamPertemuan ?? currentData.jamPertemuan,
            content: data.content ?? currentData.content,
            creatorName: data.creatorName ?? currentData.creatorName,
            createdAt: currentData.createdAt
        };
        updateDoc(docRef, payload).catch(e => console.warn("Background sync delayed:", e));
        return {
            ...currentData,
            ...payload,
            id,
            createdAt: dateToNumber(currentData.createdAt)
        } as PROTAData;
    } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `protas/${id}`);
        throw error;
    }
};

// ============================================================================
// KKTP
// ============================================================================

export const getKKTPsByATPId = async (atpId: string): Promise<KKTPData[]> => {
    const q = query(collection(db, 'kktps'), where('atpId', '==', atpId));
    try {
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as KKTPData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'kktps');
        return [];
    }
};

export const getKKTPsBySubject = async (subject: string): Promise<KKTPData[]> => {
    if (!subject || subject === 'all') return getAllKKTPs();
    const q = query(collection(db, 'kktps'), where('subject', '==', subject));
    try {
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as KKTPData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'kktps');
        return [];
    }
};

export const getAllKKTPs = async (): Promise<KKTPData[]> => {
    try {
        const querySnapshot = await getDocs(collection(db, 'kktps'));
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as KKTPData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'kktps');
        return [];
    }
};

export const saveKKTP = async (data: Omit<KKTPData, 'id' | 'createdAt' | 'userId'>): Promise<KKTPData> => {
    if (!auth.currentUser) {
        throw new Error("Penyimpanan gagal: Anda harus login dengan akun Guru terlebih dahulu.");
    }
    const newDocRef = doc(collection(db, 'kktps'));
    const payload = {
        ...data,
        userId: (auth.currentUser?.uid || ""),
        createdAt: Date.now(),
    };
    try {
        setDoc(newDocRef, payload).catch(e => console.warn("Background sync delayed:", e));
        return {
            ...data,
            id: newDocRef.id,
            userId: (auth.currentUser?.uid || ""),
            createdAt: Date.now(),
        };
    } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, 'kktps');
        throw error;
    }
};

export const deleteKKTP = async (id: string): Promise<{ success: boolean }> => {
    try {
        deleteDoc(doc(db, 'kktps', id)).catch(e => console.warn("Background sync delayed:", e));
        return { success: true };
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `kktps/${id}`);
        throw error;
    }
};

export const deleteKKTPsByATPId = async (atpId: string): Promise<{ success: boolean }> => {
    const q = query(collection(db, 'kktps'), where('atpId', '==', atpId));
    try {
        const snapshot = await getDocs(q);
        const batch = writeBatch(db);
        snapshot.docs.forEach((doc) => {
            batch.delete(doc.ref);
        });
        batch.commit().catch(e => console.warn("Background sync delayed:", e));
        return { success: true };
    } catch (error) {
         handleFirestoreError(error, OperationType.DELETE, `kktps`);
         throw error;
    }
};

export const deleteKKTPsByTPId = async (tpId: string): Promise<{ success: boolean }> => {
    // Need to do this properly. Easiest way in NoSQL is mapping, but we don't have tpId on KKTP directly in schema.
    // However the previous implementation just passed tpId to GAS backend.
    // Let's first query ATPs for this TP, then delete related KKTPs.
    try {
        const atps = await getATPsByTPId(tpId);
        const batch = writeBatch(db);
        for(const atp of atps) {
             const q = query(collection(db, 'kktps'), where('atpId', '==', atp.id));
             const snapshot = await getDocs(q);
             snapshot.docs.forEach(doc => batch.delete(doc.ref));
        }
        batch.commit().catch(e => console.warn("Background sync delayed:", e));
        return { success: true };
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `kktps_by_tp`);
        throw error;
    }
};

// ============================================================================
// PROSEM
// ============================================================================

export const getPROSEMByProtaId = async (protaId: string): Promise<PROSEMData[]> => {
    const q = query(collection(db, 'prosems'), where('protaId', '==', protaId));
    try {
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as PROSEMData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'prosems');
        return [];
    }
};

export const getPROSEMsBySubject = async (subject: string): Promise<PROSEMData[]> => {
    if (!subject || subject === 'all') return getAllPROSEMs();
    const q = query(collection(db, 'prosems'), where('subject', '==', subject));
    try {
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as PROSEMData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'prosems');
        return [];
    }
};

export const getAllPROSEMs = async (): Promise<PROSEMData[]> => {
    try {
        const querySnapshot = await getDocs(collection(db, 'prosems'));
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return cleanStringsInObject({
                ...data,
                id: doc.id,
                createdAt: dateToNumber(data.createdAt)
            }) as PROSEMData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'prosems');
        return [];
    }
};

export const savePROSEM = async (data: Omit<PROSEMData, 'id' | 'createdAt' | 'userId'>): Promise<PROSEMData> => {
    if (!auth.currentUser) {
        throw new Error("Penyimpanan gagal: Anda harus login dengan akun Guru terlebih dahulu.");
    }
    const newDocRef = doc(collection(db, 'prosems'));
    const payload = {
        ...data,
        userId: (auth.currentUser?.uid || ""),
        createdAt: Date.now(),
    };
    try {
        setDoc(newDocRef, payload).catch(e => console.warn("Background sync delayed:", e));
        return {
            ...data,
            id: newDocRef.id,
            userId: (auth.currentUser?.uid || ""),
            createdAt: Date.now(),
        };
    } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, 'prosems');
        throw error;
    }
};

export const updatePROSEM = async (id: string, data: Partial<PROSEMData>): Promise<PROSEMData> => {
    const docRef = doc(db, 'prosems', id);
    try {
        const docSnap = await getDoc(docRef);
        if(!docSnap.exists()) throw new Error("Document not found");
        const currentData = docSnap.data();
        const payload = {
            userId: currentData.userId,
            protaId: data.protaId ?? currentData.protaId,
            subject: data.subject ?? currentData.subject,
            grade: data.grade ?? currentData.grade,
            semester: data.semester ?? currentData.semester,
            headers: data.headers ?? currentData.headers,
            content: data.content ?? currentData.content,
            createdAt: currentData.createdAt
        };
        updateDoc(docRef, payload).catch(e => console.warn("Background sync delayed:", e));
        return {
            ...currentData,
            ...payload,
            id,
            createdAt: dateToNumber(currentData.createdAt)
        } as PROSEMData;
    } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `prosems/${id}`);
        throw error;
    }
};

export const deletePROSEMsByPROTAId = async (protaId: string): Promise<{ success: boolean }> => {
    const q = query(collection(db, 'prosems'), where('protaId', '==', protaId));
    try {
        const snapshot = await getDocs(q);
        const batch = writeBatch(db);
        snapshot.docs.forEach((doc) => {
            batch.delete(doc.ref);
        });
        batch.commit().catch(e => console.warn("Background sync delayed:", e));
        return { success: true };
    } catch (error) {
         handleFirestoreError(error, OperationType.DELETE, `prosems`);
         throw error;
    }
};

export const deletePROSEMsByTPId = async (tpId: string): Promise<{ success: boolean }> => {
    try {
        const protas = await getPROTAsByTPId(tpId);
        const batch = writeBatch(db);
        for(const prota of protas) {
             const q = query(collection(db, 'prosems'), where('protaId', '==', prota.id));
             const snapshot = await getDocs(q);
             snapshot.docs.forEach(doc => batch.delete(doc.ref));
        }
        batch.commit().catch(e => console.warn("Background sync delayed:", e));
        return { success: true };
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `prosems_by_tp`);
        throw error;
    }
};


export interface BackupItem {
  id?: string;
  type: 'daily' | 'monthly';
  key: string;
  backupAt: number;
  status: 'auto' | 'manual';
  dataJson: string;
  recordsCount: number;
  collectionBreakdown?: Record<string, number>;
  partIndex?: number;
  partsCount?: number;
}

export interface AdminSettings {
  geminiApiKey: string;
  apiKeys?: ApiKeyItem[];
  tahunPelajaran: string;
  kepalaMadrasah: string;
  nipKepalaMadrasah: string;
  mataPelajaran: string[];
  namaAplikasi?: string;
  weeksGanjil78?: Record<string, number[]>;
  weeksGenap78?: Record<string, number[]>;
  weeksGanjil9?: Record<string, number[]>;
  weeksGenap9?: Record<string, number[]>;
  weekLabelsGanjil78?: Record<string, Record<string, string>>;
  weekLabelsGenap78?: Record<string, Record<string, string>>;
  weekLabelsGanjil9?: Record<string, Record<string, string>>;
  weekLabelsGenap9?: Record<string, Record<string, string>>;
  autoBackupEnabled?: boolean;
  autoBackupInterval?: 'daily' | 'monthly';
  restoredPeriods?: string[];
}

export const defaultAdminSettings: AdminSettings = {
  geminiApiKey: '',
  tahunPelajaran: '2024/2025',
  kepalaMadrasah: 'H. Abdul Rahman, S.Ag., M.Pd.I',
  nipKepalaMadrasah: '197001012000031001',
  mataPelajaran: MATA_PELAJARAN,
  namaAplikasi: APP_TITLE,
  autoBackupEnabled: false,
  autoBackupInterval: 'monthly',
  restoredPeriods: [],
};

export const getAdminSettings = async (): Promise<AdminSettings | null> => {
  try {
    const docRef = doc(db, 'settings', 'admin');
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      const data = snap.data() as AdminSettings;
      
      // Auto-reactivate keys that have been in 'Error' or 'Limit' for > 24 hours
      let apiKeysList = data.apiKeys || [];
      const MS_PER_DAY = 24 * 60 * 60 * 1000;
      const now = Date.now();
      let needsSave = false;

      const updatedKeys = apiKeysList.map(pk => {
        if (pk.status !== 'Aktif' && pk.lastUsed && (now - pk.lastUsed) >= MS_PER_DAY) {
          needsSave = true;
          const { errorMessage, ...rest } = pk;
          return { ...rest, status: 'Aktif' as const };
        }
        return pk;
      });

      if (needsSave) {
        console.log("[dbService] Auto-reactivating expired API keys on getAdminSettings");
        try {
          await setDoc(docRef, { apiKeys: updatedKeys }, { merge: true });
        } catch (e) {
          console.error("Gagal melakukan auto-reactivation API key di getAdminSettings", e);
        }
        data.apiKeys = updatedKeys;
      }

      const merged: AdminSettings = {
        ...defaultAdminSettings,
        ...data,
        mataPelajaran: (Array.isArray(data.mataPelajaran) && data.mataPelajaran.length > 0)
          ? data.mataPelajaran
          : defaultAdminSettings.mataPelajaran,
      };
      try {
        localStorage.setItem('cached_admin_settings', JSON.stringify(merged));
      } catch (e) {}
      return merged;
    }
    // Return default settings if document does not exist yet
    return defaultAdminSettings;
  } catch (error: any) {
    if (isQuotaError(error)) {
      console.warn("Firestore quota limit reached while getting admin settings, using cached or default settings.");
    } else {
      console.warn("Notice getting admin settings, using fallback/cached data:", error?.message || error);
    }
    try {
      const cached = localStorage.getItem('cached_admin_settings');
      if (cached) return JSON.parse(cached) as AdminSettings;
    } catch (e) {}
    return defaultAdminSettings;
  }
};

export const saveAdminSettings = async (settings: Partial<AdminSettings>): Promise<void> => {
  try {
    const docRef = doc(db, 'settings', 'admin');
    const cleanSettings = removeUndefinedFields(settings);
    
    // Update local cache immediately
    try {
      const currentCachedStr = localStorage.getItem('cached_admin_settings');
      const currentCached = currentCachedStr ? JSON.parse(currentCachedStr) : defaultAdminSettings;
      const newCached = { ...currentCached, ...cleanSettings };
      localStorage.setItem('cached_admin_settings', JSON.stringify(newCached));
    } catch (e) {}

    // Save to Firestore with timeout so UI never hangs indefinitely
    try {
      await Promise.race([
        setDoc(docRef, cleanSettings, { merge: true }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Penyimpanan lokal berhasil, namun koneksi cloud tertunda.')), 3000))
      ]);
    } catch (err: any) {
      console.warn("Background cloud sync for admin settings delayed:", err?.message || err);
    }
  } catch (error: any) {
    console.error("Error saving admin settings:", error);
  }
};

// ============================================================================
// RPM (Rencana Pembelajaran Mendalam)
// ============================================================================

export const getRPMsByTPId = async (tpId: string): Promise<RPMData[]> => {
    const q = query(collection(db, 'rpms'), where('tpId', '==', tpId));
    try {
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return {
                id: doc.id,
                userId: data.userId || '',
                tpId: data.tpId || '',
                subject: data.subject || '',
                grade: data.grade || '',
                semester: data.semester || 'Ganjil',
                inputData: data.inputData || {},
                htmlContent: data.htmlContent || '',
                createdAt: data.createdAt || Date.now(),
                creatorName: data.creatorName || ''
            } as RPMData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.GET, `rpms/tpId=${tpId}`);
        return [];
    }
};

export const getRPMsBySubject = async (subject: string): Promise<RPMData[]> => {
    if (!subject || subject === 'all') return getAllRPMs();
    const q = query(collection(db, 'rpms'), where('subject', '==', subject));
    try {
        const querySnapshot = await getDocs(q);
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return {
                id: doc.id,
                userId: data.userId || '',
                tpId: data.tpId || '',
                subject: data.subject || '',
                grade: data.grade || '',
                semester: data.semester || 'Ganjil',
                inputData: data.inputData || {},
                htmlContent: data.htmlContent || '',
                createdAt: data.createdAt || Date.now(),
                creatorName: data.creatorName || ''
            } as RPMData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'rpms');
        return [];
    }
};

export const getAllRPMs = async (): Promise<RPMData[]> => {
    try {
        const querySnapshot = await getDocs(collection(db, 'rpms'));
        return querySnapshot.docs.map(doc => {
            const data = doc.data();
            return {
                id: doc.id,
                userId: data.userId || '',
                tpId: data.tpId || '',
                subject: data.subject || '',
                grade: data.grade || '',
                semester: data.semester || 'Ganjil',
                inputData: data.inputData || {},
                htmlContent: data.htmlContent || '',
                createdAt: data.createdAt || Date.now(),
                creatorName: data.creatorName || ''
            } as RPMData;
        });
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'rpms');
        return [];
    }
};

export const saveRPM = async (data: Omit<RPMData, 'id' | 'createdAt' | 'userId'>): Promise<RPMData> => {
    if (!auth.currentUser) {
        throw new Error("Penyimpanan gagal: Anda harus login dengan akun Guru terlebih dahulu.");
    }
    const newDocRef = doc(collection(db, 'rpms'));
    const payload = {
        ...data,
        userId: auth.currentUser?.uid || "",
        createdAt: Date.now()
    };
    
    try {
        const cleanPayload = removeUndefinedFields(payload);
        setDoc(newDocRef, cleanPayload).catch(e => console.warn("Background sync delayed:", e));
        return {
            id: newDocRef.id,
            ...payload
        };
    } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, 'rpms');
        throw error;
    }
};

export const updateRPM = async (id: string, data: Partial<RPMData>): Promise<{ success: boolean }> => {
    const docRef = doc(db, 'rpms', id);
    try {
        const cleanData = removeUndefinedFields({
            ...data,
            updatedAt: Date.now()
        });
        updateDoc(docRef, cleanData).catch(e => console.warn("Background sync delayed:", e));
        return { success: true };
    } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `rpms/${id}`);
        throw error;
    }
};

export const deleteRPM = async (id: string): Promise<{ success: boolean }> => {
    try {
        deleteDoc(doc(db, 'rpms', id)).catch(e => console.warn("Background sync delayed:", e));
        return { success: true };
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `rpms/${id}`);
        throw error;
    }
};

export const deleteRPMsByTPId = async (tpId: string): Promise<{ success: boolean }> => {
    const q = query(collection(db, 'rpms'), where('tpId', '==', tpId));
    try {
        const snapshot = await getDocs(q);
        const batch = writeBatch(db);
        snapshot.docs.forEach((doc) => {
            batch.delete(doc.ref);
        });
        batch.commit().catch(e => console.warn("Background sync delayed:", e));
        return { success: true };
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `rpms`);
        throw error;
    }
};

export const clearAllDatabase = async (): Promise<{ success: boolean; deletedCounts: Record<string, number> }> => {
    const collectionsToClear = ['tps', 'atps', 'protas', 'kktps', 'prosems', 'rpms', 'access_requests'];
    const deletedCounts: Record<string, number> = {};

    for (const colName of collectionsToClear) {
        try {
            const snap = await getDocs(collection(db, colName));
            deletedCounts[colName] = snap.size;
            const deletePromises = snap.docs.map(d => deleteDoc(d.ref));
            await Promise.all(deletePromises);
        } catch (err) {
            console.warn(`Error clearing collection ${colName}:`, err);
        }
    }

    // Clear approved_users except admin (rinomasstbi@gmail.com)
    try {
        const snap = await getDocs(collection(db, 'approved_users'));
        let count = 0;
        const deletePromises = snap.docs.map(d => {
            const data = d.data();
            const email = data.email || d.id;
            if (email.toLowerCase().trim() !== 'rinomasstbi@gmail.com') {
                count++;
                return deleteDoc(d.ref);
            }
            return Promise.resolve();
        });
        await Promise.all(deletePromises);
        deletedCounts['approved_users'] = count;
    } catch (err) {
        console.warn("Error clearing approved_users:", err);
    }

    // Clear local storage caches so UI reflects clean state
    try {
        localStorage.removeItem('cached_admin_settings');
        localStorage.removeItem('mtsn4jombang_selected_subject');
        localStorage.removeItem('app_quota_exceeded');
    } catch (e) {}

    return { success: true, deletedCounts };
};

// --- BACKUP & PERIODIC ARCHIVING FUNCTIONS ---

const ARCHIVABLE_COLLECTIONS = ['tps', 'atps', 'protas', 'kktps', 'prosems', 'rpms'] as const;
const ARCHIVABLE_COLLECTION_SET = new Set<string>(ARCHIVABLE_COLLECTIONS);

export interface PeriodSummary {
  periodKey: string;
  recordsCount: number;
  collectionBreakdown: Record<string, number>;
}

export interface ArchiveRecord {
  collectionName: string;
  payload: Record<string, any> & { id: string };
  periodKey?: string;
  createdAt?: number;
}

export type ProgressCallback = (current: number, total: number, message?: string) => void;

const getUtf8ByteLength = (str: string): number => {
    try {
        return new TextEncoder().encode(str).length;
    } catch {
        return str.length * 2;
    }
};

const normalizeDocumentPayload = (payload: Record<string, any>): Record<string, any> => {
    const cleaned = removeUndefinedFields(payload);
    if (!cleaned || typeof cleaned !== 'object') return {};
    if (cleaned.createdAt !== undefined) {
        cleaned.createdAt = dateToNumber(cleaned.createdAt);
    }
    if (cleaned.updatedAt !== undefined) {
        cleaned.updatedAt = dateToNumber(cleaned.updatedAt);
    }
    return cleaned;
};

export const generateDocId = (collectionName: string): string => {
    return doc(collection(db, collectionName)).id;
};

/**
 * Reliable batch writer for restoring archives and importing JSON backups.
 * Uses chunked writeBatch commits respecting both op-count and payload-byte limits,
 * with automatic per-document fallback so one bad record never aborts the rest.
 */
export const batchWriteRecords = async (
    records: ArchiveRecord[],
    onProgress?: ProgressCallback
): Promise<{ success: boolean; restoredCount: number; failedCount: number; breakdown: Record<string, number> }> => {
    // Deduplicate records by collectionName::id (last wins) and validate collection names
    const dedupMap = new Map<string, { collectionName: string; docId: string; payload: Record<string, any>; byteSize: number }>();

    for (const rec of records) {
        if (!rec || !rec.collectionName || !ARCHIVABLE_COLLECTION_SET.has(rec.collectionName)) continue;
        if (!rec.payload || typeof rec.payload !== 'object') continue;

        const docId = String(rec.payload.id || '').trim() || generateDocId(rec.collectionName);
        const normalized = normalizeDocumentPayload({ ...rec.payload, id: docId });
        const byteSize = getUtf8ByteLength(JSON.stringify(normalized));

        // Skip single documents that exceed Firestore's 1 MiB document limit (would fail commit)
        dedupMap.set(`${rec.collectionName}::${docId}`, {
            collectionName: rec.collectionName,
            docId,
            payload: normalized,
            byteSize
        });
    }

    const items = Array.from(dedupMap.values());
    const total = items.length;
    if (total === 0) {
        return { success: true, restoredCount: 0, failedCount: 0, breakdown: {} };
    }

    // Group into safe batches: max 80 docs per batch AND max 2,000,000 bytes per batch
    const MAX_OPS_PER_BATCH = 80;
    const MAX_BYTES_PER_BATCH = 2_000_000;
    const batches: (typeof items)[] = [];
    let currentBatch: typeof items = [];
    let currentBytes = 0;

    for (const item of items) {
        if (
            currentBatch.length > 0 &&
            (currentBatch.length >= MAX_OPS_PER_BATCH || currentBytes + item.byteSize > MAX_BYTES_PER_BATCH)
        ) {
            batches.push(currentBatch);
            currentBatch = [];
            currentBytes = 0;
        }
        currentBatch.push(item);
        currentBytes += item.byteSize;
    }
    if (currentBatch.length > 0) {
        batches.push(currentBatch);
    }

    let restoredCount = 0;
    let failedCount = 0;
    let processed = 0;
    const breakdown: Record<string, number> = {};

    if (onProgress) {
        onProgress(0, total, `Menyiapkan pemulihan ${total} data...`);
    }

    for (let bIdx = 0; bIdx < batches.length; bIdx++) {
        const chunk = batches[bIdx];
        try {
            const batch = writeBatch(db);
            for (const item of chunk) {
                const ref = doc(db, item.collectionName, item.docId);
                batch.set(ref, item.payload, { merge: true });
            }
            await batch.commit();
            for (const item of chunk) {
                restoredCount++;
                breakdown[item.collectionName] = (breakdown[item.collectionName] || 0) + 1;
            }
            processed += chunk.length;
        } catch (batchErr: any) {
            console.warn(`Batch ${bIdx + 1}/${batches.length} failed, retrying individually:`, batchErr?.message || batchErr);
            // Fallback: write each record individually so one bad record never blocks the rest
            for (const item of chunk) {
                try {
                    const ref = doc(db, item.collectionName, item.docId);
                    await setDoc(ref, item.payload, { merge: true });
                    restoredCount++;
                    breakdown[item.collectionName] = (breakdown[item.collectionName] || 0) + 1;
                } catch (singleErr: any) {
                    failedCount++;
                    console.error(`Gagal memulihkan ${item.collectionName}/${item.docId}:`, singleErr?.message || singleErr);
                }
                processed++;
            }
        }

        if (onProgress) {
            onProgress(processed, total, `Memulihkan ${processed} / ${total} data...`);
        }
    }

    try {
        localStorage.removeItem('cached_tp_counts');
    } catch (e) {}

    return {
        success: restoredCount > 0 || total === 0,
        restoredCount,
        failedCount,
        breakdown
    };
};

export const getPeriodKey = (timestamp: number, interval: 'daily' | 'monthly'): string => {
    const d = new Date(timestamp);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    if (interval === 'daily') {
        const dd = String(d.getDate()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}`;
    }
    return `${yyyy}-${mm}`;
};

export const getBackups = async (): Promise<BackupItem[]> => {
    try {
        const snap = await getDocs(collection(db, 'backups'));
        const partsMap: Record<string, { 
            type: 'daily' | 'monthly';
            key: string;
            backupAt: number;
            status: 'auto' | 'manual';
            parts: { partIndex: number; dataJson: string; recordsCount: number }[];
            ids: string[];
        }> = {};

        snap.forEach(d => {
            const data = d.data();
            const type = data.type === 'daily' ? 'daily' : 'monthly';
            const key = data.key || '';
            if (!key) return;
            const compositeKey = `${type}_${key}`;
            const partIndex = typeof data.partIndex === 'number' ? data.partIndex : 0;
            const backupAt = dateToNumber(data.backupAt);
            const status = data.status === 'auto' ? 'auto' : 'manual';

            if (!partsMap[compositeKey]) {
                partsMap[compositeKey] = {
                    type,
                    key,
                    backupAt,
                    status,
                    parts: [],
                    ids: []
                };
            }
            
            if (backupAt > partsMap[compositeKey].backupAt) {
                partsMap[compositeKey].backupAt = backupAt;
                partsMap[compositeKey].status = status;
            }

            partsMap[compositeKey].parts.push({
                partIndex,
                dataJson: data.dataJson || '[]',
                recordsCount: data.recordsCount || 0
            });
            partsMap[compositeKey].ids.push(d.id);
        });

        const list: BackupItem[] = [];
        for (const [compositeKey, item] of Object.entries(partsMap)) {
            item.parts.sort((a, b) => a.partIndex - b.partIndex);
            
            // Deduplicate records by collectionName::id so merged/re-archived parts never duplicate
            const dedupRecords = new Map<string, ArchiveRecord>();
            
            for (const part of item.parts) {
                try {
                    const parsed = JSON.parse(part.dataJson);
                    if (Array.isArray(parsed)) {
                        for (const rec of parsed) {
                            if (rec && rec.collectionName && rec.payload && rec.payload.id) {
                                dedupRecords.set(`${rec.collectionName}::${rec.payload.id}`, rec);
                            }
                        }
                    }
                } catch (e) {
                    console.error(`Error parsing chunk ${part.partIndex} for ${compositeKey}:`, e);
                }
            }

            const combinedRecords = Array.from(dedupRecords.values());
            const collectionBreakdown: Record<string, number> = {};
            for (const rec of combinedRecords) {
                collectionBreakdown[rec.collectionName] = (collectionBreakdown[rec.collectionName] || 0) + 1;
            }

            list.push({
                id: item.ids.join(','),
                type: item.type,
                key: item.key,
                backupAt: item.backupAt,
                status: item.status,
                dataJson: JSON.stringify(combinedRecords),
                recordsCount: combinedRecords.length,
                collectionBreakdown
            });
        }

        return list.sort((a, b) => b.key.localeCompare(a.key) || b.backupAt - a.backupAt);
    } catch (error) {
        console.warn("Error fetching backups:", error);
        return [];
    }
};

export const deleteBackup = async (id: string): Promise<{ success: boolean }> => {
    try {
        const ids = id.split(',').map(s => s.trim()).filter(Boolean);
        const batchSize = 200;
        for (let i = 0; i < ids.length; i += batchSize) {
            const batch = writeBatch(db);
            for (const singleId of ids.slice(i, i + batchSize)) {
                batch.delete(doc(db, 'backups', singleId));
            }
            await batch.commit();
        }
        return { success: true };
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, `backups/${id}`);
        throw error;
    }
};

export const restoreBackup = async (
    backupJson: string,
    onProgress?: ProgressCallback
): Promise<{ success: boolean; restoredCount: number; failedCount: number; breakdown: Record<string, number> }> => {
    try {
        const parsed = JSON.parse(backupJson);
        const records: ArchiveRecord[] = [];

        if (Array.isArray(parsed)) {
            for (const item of parsed) {
                if (item && item.collectionName && item.payload) {
                    records.push(item);
                }
            }
        } else if (parsed && typeof parsed === 'object') {
            // Also support AGRU_BACKUP object format { tps: [], atps: [], ... }
            for (const colName of ARCHIVABLE_COLLECTIONS) {
                if (Array.isArray(parsed[colName])) {
                    for (const docItem of parsed[colName]) {
                        if (docItem && typeof docItem === 'object') {
                            records.push({
                                collectionName: colName,
                                payload: docItem
                            });
                        }
                    }
                }
            }
        }

        if (records.length === 0) {
            throw new Error("Format backup tidak valid atau tidak berisi data perangkat ajar.");
        }

        return await batchWriteRecords(records, onProgress);
    } catch (error) {
        console.error("Error restoring backup:", error);
        throw error;
    }
};

export const runArchivingProcedure = async (
    interval: 'daily' | 'monthly',
    targetKeys?: string[],
    onProgress?: ProgressCallback
): Promise<{ success: boolean; backupsCreated: number; archivedRecordsCount: number }> => {
    try {
        const allFetchedRecords: { collectionName: string; payload: any; periodKey: string; createdAt: number }[] = [];
        
        // 1. Calculate the start of the current period to protect active work from auto archiving
        const now = new Date();
        let currentPeriodStartTimestamp = 0;
        if (interval === 'daily') {
            const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            currentPeriodStartTimestamp = todayStart.getTime();
        } else {
            const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
            currentPeriodStartTimestamp = monthStart.getTime();
        }
        
        if (onProgress) onProgress(0, 100, 'Membaca data aktif dari database...');

        // 2. Fetch all active records
        for (const colName of ARCHIVABLE_COLLECTIONS) {
            const snap = await getDocs(collection(db, colName));
            snap.forEach(d => {
                const data = d.data();
                const createdAt = dateToNumber(data.createdAt || data.updatedAt || Date.now());
                const periodKey = getPeriodKey(createdAt, interval);
                
                // Normalize createdAt/updatedAt inside payload so JSON round-trip never corrupts Firestore Timestamps
                const normalizedPayload = normalizeDocumentPayload({ ...data, id: d.id });
                if (!normalizedPayload.createdAt) {
                    normalizedPayload.createdAt = createdAt;
                }

                allFetchedRecords.push({
                    collectionName: colName,
                    payload: normalizedPayload,
                    periodKey,
                    createdAt
                });
            });
        }
        
        // 3. Filter records that belong to past periods (older than currentPeriodStartTimestamp) OR match targetKeys
        const archivableRecords = allFetchedRecords.filter(rec => {
            if (targetKeys) {
                return targetKeys.includes(rec.periodKey);
            } else {
                return rec.createdAt < currentPeriodStartTimestamp;
            }
        });
        
        if (archivableRecords.length === 0) {
            return { success: true, backupsCreated: 0, archivedRecordsCount: 0 };
        }
        
        // 4. Group by periodKey
        const groups: Record<string, typeof archivableRecords> = {};
        for (const rec of archivableRecords) {
            if (!groups[rec.periodKey]) {
                groups[rec.periodKey] = [];
            }
            groups[rec.periodKey].push(rec);
        }

        // Fetch existing backups ONCE so we MERGE instead of overwriting previously archived data for the same period!
        const existingBackupsSnap = await getDocs(collection(db, 'backups'));
        const existingByCompositeKey: Record<string, { docIds: string[]; records: ArchiveRecord[] }> = {};
        existingBackupsSnap.forEach(d => {
            const data = d.data();
            const bType = data.type === 'daily' ? 'daily' : 'monthly';
            const bKey = data.key || '';
            if (!bKey) return;
            const cKey = `${bType}_${bKey}`;
            if (!existingByCompositeKey[cKey]) {
                existingByCompositeKey[cKey] = { docIds: [], records: [] };
            }
            existingByCompositeKey[cKey].docIds.push(d.id);
            try {
                const parsed = JSON.parse(data.dataJson || '[]');
                if (Array.isArray(parsed)) {
                    for (const r of parsed) {
                        if (r && r.collectionName && r.payload && r.payload.id) {
                            existingByCompositeKey[cKey].records.push(r);
                        }
                    }
                }
            } catch (e) {
                console.warn(`Gagal parsing arsip lama ${d.id}:`, e);
            }
        });
        
        let backupsCreated = 0;
        let totalDeletedCount = 0;
        const totalToDelete = archivableRecords.length;
        
        // 5. For each group: MERGE with existing backup -> write UTF-8 byte-safe chunks -> clean obsolete chunks -> batch delete active docs
        for (const [periodKey, groupRecords] of Object.entries(groups)) {
            const compositeKey = `${interval}_${periodKey}`;
            const existingEntry = existingByCompositeKey[compositeKey];

            // Merge previously archived records with newly archived active records (preserving ALL prior archived docs!)
            const mergedMap = new Map<string, ArchiveRecord>();
            if (existingEntry) {
                for (const oldRec of existingEntry.records) {
                    mergedMap.set(`${oldRec.collectionName}::${oldRec.payload.id}`, oldRec);
                }
            }
            for (const newRec of groupRecords) {
                mergedMap.set(`${newRec.collectionName}::${newRec.payload.id}`, newRec);
            }
            const mergedRecords = Array.from(mergedMap.values());

            // Split into UTF-8 byte-safe chunks (max 450,000 bytes each, safely below Firestore's 1,048,576 byte limit)
            const MAX_CHUNK_BYTES = 450_000;
            const chunks: ArchiveRecord[][] = [];
            let currentChunk: ArchiveRecord[] = [];
            let currentChunkBytes = 2; // "[]"

            for (const rec of mergedRecords) {
                const recBytes = getUtf8ByteLength(JSON.stringify(rec));
                if (currentChunk.length > 0 && currentChunkBytes + recBytes + 1 > MAX_CHUNK_BYTES) {
                    chunks.push(currentChunk);
                    currentChunk = [];
                    currentChunkBytes = 2;
                }
                currentChunk.push(rec);
                currentChunkBytes += recBytes + 1;
            }
            if (currentChunk.length > 0) {
                chunks.push(currentChunk);
            }

            if (onProgress) {
                onProgress(totalDeletedCount, totalToDelete, `Menyimpan arsip ${periodKey} (${chunks.length} bagian, ${mergedRecords.length} data)...`);
            }

            const writtenDocIds = new Set<string>();
            const backupTimestamp = Date.now();

            for (let partIndex = 0; partIndex < chunks.length; partIndex++) {
                const chunkRecords = chunks[partIndex];
                const docId = `backup_${interval}_${periodKey}_part_${partIndex}`;
                const backupRef = doc(db, 'backups', docId);
                
                const backupPayload: BackupItem = {
                    type: interval,
                    key: periodKey,
                    partIndex,
                    partsCount: chunks.length,
                    backupAt: backupTimestamp,
                    status: targetKeys ? 'manual' : 'auto',
                    dataJson: JSON.stringify(chunkRecords),
                    recordsCount: chunkRecords.length
                };
                
                await setDoc(backupRef, backupPayload);
                writtenDocIds.add(docId);
            }
            backupsCreated++;

            // Clean up any obsolete old chunk docs for this period that were not overwritten
            if (existingEntry) {
                const obsoleteIds = existingEntry.docIds.filter(oldId => !writtenDocIds.has(oldId));
                if (obsoleteIds.length > 0) {
                    const obBatch = writeBatch(db);
                    obsoleteIds.forEach(oldId => obBatch.delete(doc(db, 'backups', oldId)));
                    await obBatch.commit().catch(e => console.warn("Gagal menghapus chunk lama:", e));
                }
            }
            
            // ONLY AFTER backup chunks are safely saved, delete active records using fast writeBatch (200 ops/batch)
            const DELETE_BATCH_SIZE = 200;
            for (let i = 0; i < groupRecords.length; i += DELETE_BATCH_SIZE) {
                const slice = groupRecords.slice(i, i + DELETE_BATCH_SIZE);
                try {
                    const delBatch = writeBatch(db);
                    for (const rec of slice) {
                        delBatch.delete(doc(db, rec.collectionName, rec.payload.id));
                    }
                    await delBatch.commit();
                    totalDeletedCount += slice.length;
                } catch (batchDelErr) {
                    console.warn("Batch delete gagal, mencoba hapus satu per satu:", batchDelErr);
                    for (const rec of slice) {
                        try {
                            await deleteDoc(doc(db, rec.collectionName, rec.payload.id));
                            totalDeletedCount++;
                        } catch (delErr) {
                            console.warn(`Gagal menghapus dokumen ${rec.collectionName}/${rec.payload.id}:`, delErr);
                        }
                    }
                }
                if (onProgress) {
                    onProgress(totalDeletedCount, totalToDelete, `Mengosongkan database aktif (${totalDeletedCount} / ${totalToDelete} data)...`);
                }
            }
        }

        try {
            localStorage.removeItem('cached_tp_counts');
        } catch (e) {}
        
        return {
            success: true,
            backupsCreated,
            archivedRecordsCount: totalDeletedCount
        };
    } catch (error) {
        console.error("Error running archiving procedure:", error);
        throw error;
    }
};

export const getArchivablePeriods = async (interval: 'daily' | 'monthly'): Promise<PeriodSummary[]> => {
    try {
        const periodMap: Record<string, { count: number; breakdown: Record<string, number> }> = {};
        
        for (const colName of ARCHIVABLE_COLLECTIONS) {
            const snap = await getDocs(collection(db, colName));
            snap.forEach(d => {
                const data = d.data();
                const createdAt = dateToNumber(data.createdAt || data.updatedAt || Date.now());
                const periodKey = getPeriodKey(createdAt, interval);
                
                if (!periodMap[periodKey]) {
                    periodMap[periodKey] = { count: 0, breakdown: {} };
                }
                
                periodMap[periodKey].count++;
                if (!periodMap[periodKey].breakdown[colName]) {
                    periodMap[periodKey].breakdown[colName] = 0;
                }
                periodMap[periodKey].breakdown[colName]++;
            });
        }
        
        return Object.entries(periodMap).map(([periodKey, val]) => ({
            periodKey,
            recordsCount: val.count,
            collectionBreakdown: val.breakdown
        })).sort((a, b) => b.periodKey.localeCompare(a.periodKey));
    } catch (error) {
        console.warn("Error getting archivable periods:", error);
        return [];
    }
};

// --- ORPHAN DATA SCANNER & RECOVERY (RECONSTRUCT MISSING PARENT TP / PROTA) ---

export interface OrphanSubjectBreakdown {
    subject: string;
    missingTpCount: number;
    missingAtpCount: number;
    missingProtaCount: number;
    orphanRpmCount: number;
    orphanAtpCount: number;
    orphanProtaCount: number;
    orphanProsemCount: number;
}

export interface OrphanRecoverySummary {
    missingTpCount: number;
    missingAtpCount: number;
    missingProtaCount: number;
    orphanRpmCount: number;
    orphanAtpCount: number;
    orphanProtaCount: number;
    orphanProsemCount: number;
    totalOrphanDocs: number;
    bySubject: OrphanSubjectBreakdown[];
}

export interface OrphanRecoveryResult {
    success: boolean;
    recoveredTpCount: number;
    recoveredAtpCount: number;
    recoveredProtaCount: number;
    linkedRpmCount: number;
    linkedAtpCount: number;
    linkedProtaCount: number;
    linkedProsemCount: number;
    failedCount: number;
    affectedPeriodKeys: string[];
}

const normalizeGradeString = (raw: any): string => {
    const str = String(raw ?? '').replace(/kelas\s*/i, '').trim();
    if (!str) return '7';
    if (str === 'VII') return '7';
    if (str === 'VIII') return '8';
    if (str === 'IX') return '9';
    return str;
};

const normalizeSemesterValue = (raw: any): 'Ganjil' | 'Genap' => {
    const lower = String(raw ?? '').toLowerCase();
    if (lower.includes('genap') || lower.includes('2') || lower.includes('even')) return 'Genap';
    return 'Ganjil';
};

const parseLearningObjectivesList = (raw: any): string[] => {
    if (typeof raw !== 'string' || !raw.trim()) return [];
    const lines = raw
        .split(/\r?\n/)
        .map(line => line.replace(/^\s*(?:\d+[.)]\s*|[-•*]\s*)/, '').trim())
        .filter(line => line.length > 2);
    if (lines.length === 0 && raw.trim()) {
        return [raw.trim()];
    }
    return Array.from(new Set(lines));
};

interface ParsedKbcEntry {
    topikMateri: string;
    integrasiPancaCinta: string;
    aktivitasCinta: string;
}

const parseKbcFromAtpString = (raw: any): ParsedKbcEntry[] => {
    if (typeof raw !== 'string' || !raw.trim()) return [];
    const entries: ParsedKbcEntry[] = [];
    const blocks = raw.split(/(?:^|\n)\s*-\s*Topik\/Materi\s*:\s*/i).slice(1);
    for (const block of blocks) {
        const topikMatch = block.match(/^([^\n]+)/);
        const topikMateri = (topikMatch ? topikMatch[1] : '').trim();
        const integrasiMatch = block.match(/Integrasi\s+Panca\s+Cinta\s*:\s*([\s\S]*?)(?=Aktivitas\s+Cinta\s*:|$)/i);
        const aktivitasMatch = block.match(/Aktivitas\s+Cinta\s*:\s*([\s\S]*?)$/i);
        const integrasiPancaCinta = (integrasiMatch ? integrasiMatch[1] : '-')
            .trim()
            .replace(/\s*\n+\s*/g, '; ')
            .replace(/^[-•]\s*/, '');
        const aktivitasCinta = (aktivitasMatch ? aktivitasMatch[1] : '-')
            .trim()
            .replace(/\s*\n+\s*/g, ' ');
        if (topikMateri) {
            entries.push({
                topikMateri,
                integrasiPancaCinta: integrasiPancaCinta || '-',
                aktivitasCinta: aktivitasCinta || '-',
            });
        }
    }
    return entries;
};

const deriveTpFromKbcEntry = (entry: ParsedKbcEntry): string => {
    const act = (entry.aktivitasCinta || '').trim();
    if (act && act !== '-') {
        const firstSentence = act.split(/(?<=[.!?])\s+/)[0].replace(/[.!?]+$/, '').trim();
        if (firstSentence.length >= 12) {
            const lowerFirst = firstSentence.charAt(0).toLowerCase() + firstSentence.slice(1);
            return `Peserta didik mampu ${lowerFirst}.`;
        }
    }
    return `Peserta didik mampu memahami dan menerapkan konsep ${entry.topikMateri}.`;
};

const topicsRoughlyMatch = (a: string, b: string): boolean => {
    const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    const na = clean(a);
    const nb = clean(b);
    if (!na || !nb) return false;
    if (na === nb || na.includes(nb) || nb.includes(na)) return true;
    const wordsA = na.split(' ').filter(w => w.length > 3);
    const wordsB = new Set(nb.split(' ').filter(w => w.length > 3));
    if (wordsA.length === 0 || wordsB.size === 0) return false;
    const overlap = wordsA.filter(w => wordsB.has(w)).length;
    return overlap >= Math.min(2, wordsA.length);
};

interface InternalOrphanPlan {
    summary: OrphanRecoverySummary;
    recordsToWrite: ArchiveRecord[];
    affectedPeriodKeys: string[];
}

const buildOrphanRecoveryPlan = async (): Promise<InternalOrphanPlan> => {
    const [tpsSnap, atpsSnap, protasSnap, prosemsSnap, rpmsSnap] = await Promise.all([
        getDocs(collection(db, 'tps')),
        getDocs(collection(db, 'atps')),
        getDocs(collection(db, 'protas')),
        getDocs(collection(db, 'prosems')),
        getDocs(collection(db, 'rpms')),
    ]);

    const existingTpIds = new Set<string>();
    const existingTpMap = new Map<string, any>();
    const existingAtpByTpId = new Map<string, any[]>();
    const existingProtaIds = new Set<string>();
    const existingProtaByTpId = new Map<string, any[]>();
    const tpIdsWithProta = new Set<string>();
    const rpmsByTpId = new Map<string, any[]>();

    // Lookup maps to enrich creator metadata and match PROSEMs safely
    const userNameByUid = new Map<string, string>();
    const userEmailByUid = new Map<string, string>();
    const userNipByUid = new Map<string, string>();
    const tpCandidatesByKey = new Map<string, { tpId: string; createdAt: number; subject: string; grade: string; creatorName: string; creatorNip: string; userId: string }[]>();

    const registerUserMeta = (uid?: string, name?: string, email?: string, nip?: string) => {
        if (!uid) return;
        if (name && name.trim() && !userNameByUid.has(uid)) userNameByUid.set(uid, name.trim());
        if (email && email.trim() && !userEmailByUid.has(uid)) userEmailByUid.set(uid, email.trim());
        if (nip && nip.trim() && nip.trim() !== '-' && !userNipByUid.has(uid)) userNipByUid.set(uid, nip.trim());
    };

    const registerTpCandidate = (tpId: string, subject: string, grade: string, userId: string, createdAt: number, creatorName: string, creatorNip: string) => {
        if (!subject || !userId) return;
        const key = `${subject}::${normalizeGradeString(grade)}::${userId}`;
        if (!tpCandidatesByKey.has(key)) tpCandidatesByKey.set(key, []);
        const arr = tpCandidatesByKey.get(key)!;
        if (!arr.some(c => c.tpId === tpId)) {
            arr.push({ tpId, createdAt, subject, grade: normalizeGradeString(grade), creatorName, creatorNip, userId });
        }
    };

    tpsSnap.docs.forEach(d => {
        const data: Record<string, any> = { ...d.data(), id: d.id };
        existingTpIds.add(d.id);
        existingTpMap.set(d.id, data);
        registerUserMeta(data.userId, data.creatorName, data.creatorEmail, data.creatorNip);
        registerTpCandidate(
            d.id,
            data.subject || '',
            normalizeGradeString(data.grade),
            data.userId || '',
            dateToNumber(data.createdAt),
            data.creatorName || 'Guru',
            data.creatorNip || ''
        );
    });

    atpsSnap.docs.forEach(d => {
        const data: Record<string, any> = { ...d.data(), id: d.id };
        const tpId = String(data.tpId || '').trim();
        if (tpId) {
            if (!existingAtpByTpId.has(tpId)) existingAtpByTpId.set(tpId, []);
            existingAtpByTpId.get(tpId)!.push(data);
        }
        registerUserMeta(data.userId, data.creatorName, data.creatorEmail, data.creatorNip);
    });

    protasSnap.docs.forEach(d => {
        const data: Record<string, any> = { ...d.data(), id: d.id };
        existingProtaIds.add(d.id);
        const tpId = String(data.tpId || '').trim();
        if (tpId) {
            tpIdsWithProta.add(tpId);
            if (!existingProtaByTpId.has(tpId)) existingProtaByTpId.set(tpId, []);
            existingProtaByTpId.get(tpId)!.push(data);
        }
        registerUserMeta(data.userId, data.creatorName, undefined, data.creatorNip);
    });

    rpmsSnap.docs.forEach(d => {
        const data: Record<string, any> = { ...d.data(), id: d.id };
        const tpId = String(data.tpId || '').trim();
        if (tpId) {
            if (!rpmsByTpId.has(tpId)) rpmsByTpId.set(tpId, []);
            rpmsByTpId.get(tpId)!.push(data);
        }
        registerUserMeta(
            data.userId,
            data.creatorName || data.inputData?.teacherName,
            undefined,
            data.inputData?.teacherNip
        );
    });

    // --- TIER 1: Collect orphan RPMs, ATPs, and PROTAs whose tpId is missing from tps ---
    interface MissingTpBucket {
        tpId: string;
        rpms: any[];
        atps: any[];
        protas: any[];
    }
    const missingTpBuckets = new Map<string, MissingTpBucket>();
    const ensureBucket = (tpId: string): MissingTpBucket => {
        if (!missingTpBuckets.has(tpId)) {
            missingTpBuckets.set(tpId, { tpId, rpms: [], atps: [], protas: [] });
        }
        return missingTpBuckets.get(tpId)!;
    };

    let orphanRpmCount = 0;
    let orphanAtpCount = 0;
    let orphanProtaCount = 0;

    rpmsSnap.docs.forEach(d => {
        const data = d.data();
        const tpId = String(data.tpId || '').trim();
        if (tpId && !existingTpIds.has(tpId)) {
            orphanRpmCount++;
            ensureBucket(tpId).rpms.push({ ...data, id: d.id });
        }
    });

    atpsSnap.docs.forEach(d => {
        const data = d.data();
        const tpId = String(data.tpId || '').trim();
        if (tpId && !existingTpIds.has(tpId)) {
            orphanAtpCount++;
            ensureBucket(tpId).atps.push({ ...data, id: d.id });
        }
    });

    protasSnap.docs.forEach(d => {
        const data = d.data();
        const tpId = String(data.tpId || '').trim();
        if (tpId && !existingTpIds.has(tpId)) {
            orphanProtaCount++;
            ensureBucket(tpId).protas.push({ ...data, id: d.id });
        }
    });

    const subjectStats = new Map<string, OrphanSubjectBreakdown>();
    const ensureSubjectStat = (subject: string): OrphanSubjectBreakdown => {
        const key = subject || 'Lainnya';
        if (!subjectStats.has(key)) {
            subjectStats.set(key, {
                subject: key,
                missingTpCount: 0,
                missingAtpCount: 0,
                missingProtaCount: 0,
                orphanRpmCount: 0,
                orphanAtpCount: 0,
                orphanProtaCount: 0,
                orphanProsemCount: 0,
            });
        }
        return subjectStats.get(key)!;
    };

    const recordsToWrite: ArchiveRecord[] = [];
    const periodKeySet = new Set<string>();
    const addPeriodKeys = (ts: number) => {
        const monthly = getPeriodKey(ts, 'monthly');
        const daily = getPeriodKey(ts, 'daily');
        periodKeySet.add(`monthly_${monthly}`);
        periodKeySet.add(monthly);
        periodKeySet.add(`daily_${daily}`);
    };

    // Track all TPs (existing + newly reconstructed) for Tier 3 ATP/PROTA reconstruction
    const effectiveTpMap = new Map<string, any>(existingTpMap);
    const effectiveProtaByTpId = new Map<string, any[]>(existingProtaByTpId);

    // Build reconstructed TPData for each missing tpId bucket
    for (const [tpId, bucket] of missingTpBuckets.entries()) {
        const allChildren = [...bucket.atps, ...bucket.protas, ...bucket.rpms];
        const firstChild = allChildren[0];
        const firstAtp = bucket.atps[0];
        const firstProta = bucket.protas[0];
        const firstRpm = bucket.rpms[0];

        const userId = String(
            firstAtp?.userId || firstProta?.userId || firstRpm?.userId || firstChild?.userId || ''
        );
        const subject = String(
            firstAtp?.subject || firstProta?.subject || firstRpm?.subject || firstRpm?.inputData?.subject || 'Umum'
        ).trim();
        const grade = normalizeGradeString(
            firstRpm?.grade || firstRpm?.inputData?.className || firstChild?.grade || '7'
        );
        const creatorName = String(
            firstAtp?.creatorName ||
            firstProta?.creatorName ||
            firstRpm?.creatorName ||
            firstRpm?.inputData?.teacherName ||
            userNameByUid.get(userId) ||
            'Guru'
        ).trim();
        const creatorEmail = String(
            firstAtp?.creatorEmail || userEmailByUid.get(userId) || ''
        ).trim();
        const creatorNip = String(
            firstAtp?.creatorNip ||
            firstProta?.creatorNip ||
            firstRpm?.inputData?.teacherNip ||
            userNipByUid.get(userId) ||
            ''
        ).trim();

        const timestamps = allChildren
            .map(c => dateToNumber(c.createdAt))
            .filter(t => t > 0);
        const earliestCreatedAt = timestamps.length > 0 ? Math.min(...timestamps) : Date.now();
        const latestCreatedAt = timestamps.length > 0 ? Math.max(...timestamps) : earliestCreatedAt;

        const groupMap = new Map<string, { semester: 'Ganjil' | 'Genap'; materi: string; subMap: Map<string, Set<string>> }>();
        const addTpEntry = (semester: 'Ganjil' | 'Genap', materiRaw: string, subMateriRaw: string, tpTexts: string[]) => {
            const materi = (materiRaw || 'Materi Pembelajaran').trim();
            const subMateri = (subMateriRaw || materi).trim();
            const gKey = `${semester}::${materi.toLowerCase()}`;
            if (!groupMap.has(gKey)) {
                groupMap.set(gKey, { semester, materi, subMap: new Map() });
            }
            const grp = groupMap.get(gKey)!;
            if (!grp.subMap.has(subMateri)) {
                grp.subMap.set(subMateri, new Set());
            }
            const tpSet = grp.subMap.get(subMateri)!;
            for (const t of tpTexts) {
                if (t && t.trim()) tpSet.add(t.trim());
            }
        };

        for (const atp of bucket.atps) {
            if (Array.isArray(atp.content)) {
                for (const row of atp.content) {
                    if (!row) continue;
                    const sem = normalizeSemesterValue(row.semester);
                    const materi = String(row.topikMateri || 'Materi Pembelajaran');
                    const tpText = String(row.tp || '').trim();
                    if (tpText) addTpEntry(sem, materi, materi, [tpText]);
                }
            }
        }

        for (const prota of bucket.protas) {
            if (Array.isArray(prota.content)) {
                for (const row of prota.content) {
                    if (!row) continue;
                    const sem = normalizeSemesterValue(row.semester);
                    const materi = String(row.topikMateri || 'Materi Pembelajaran');
                    const tpText = String(row.tp || '').trim();
                    if (tpText) addTpEntry(sem, materi, materi, [tpText]);
                }
            }
        }

        for (const rpm of bucket.rpms) {
            const sem = normalizeSemesterValue(rpm.semester || rpm.inputData?.semester);
            const materi = String(rpm.inputData?.subjectMatter || 'Materi Pembelajaran').trim();
            const subMateri = String(rpm.inputData?.subTopic || materi).trim();
            const parsedTps = parseLearningObjectivesList(rpm.inputData?.learningObjectives);
            if (parsedTps.length > 0) {
                addTpEntry(sem, materi, subMateri, parsedTps);
            } else {
                addTpEntry(sem, materi, subMateri, [`Memahami dan menerapkan materi ${materi}`]);
            }
        }

        const tpGroups = Array.from(groupMap.values())
            .sort((a, b) => (a.semester === b.semester ? a.materi.localeCompare(b.materi) : a.semester === 'Ganjil' ? -1 : 1))
            .map(g => ({
                semester: g.semester,
                materi: g.materi,
                subMateriGroups: Array.from(g.subMap.entries()).map(([subMateri, tpSet]) => ({
                    subMateri,
                    tps: Array.from(tpSet)
                }))
            }));

        if (tpGroups.length === 0) {
            tpGroups.push({
                semester: 'Ganjil',
                materi: `Materi ${subject}`,
                subMateriGroups: [{ subMateri: `Materi ${subject}`, tps: [`Tujuan Pembelajaran ${subject} Kelas ${grade}`] }]
            });
        }

        const tpPayload: Record<string, any> = {
            id: tpId,
            userId,
            subject,
            grade,
            creatorName,
            creatorEmail,
            creatorNip,
            cpSourceVersion: 'Pemulihan Otomatis dari Perangkat Tersimpan',
            additionalNotes: 'Induk TP ini dipulihkan secara otomatis dari dokumen perangkat ajar (RPM/ATP/PROTA) yang tersimpan di database.',
            cpElements: [
                {
                    element: 'Hasil Pemulihan Data',
                    cp: `Capaian Pembelajaran ${subject} Kelas ${grade} dipulihkan otomatis dari perangkat ajar tersimpan. Anda dapat melengkapi rincian CP melalui menu Edit TP.`
                }
            ],
            tpGroups,
            createdAt: earliestCreatedAt,
            updatedAt: latestCreatedAt,
        };

        recordsToWrite.push({ collectionName: 'tps', payload: tpPayload as any });
        effectiveTpMap.set(tpId, tpPayload);
        addPeriodKeys(earliestCreatedAt);

        registerTpCandidate(tpId, subject, grade, userId, earliestCreatedAt, creatorName, creatorNip);

        const stat = ensureSubjectStat(subject);
        stat.missingTpCount += 1;
        stat.orphanRpmCount += bucket.rpms.length;
        stat.orphanAtpCount += bucket.atps.length;
        stat.orphanProtaCount += bucket.protas.length;
    }

    // --- TIER 2: Collect orphan PROSEMs whose protaId is missing from protas ---
    const missingProtaBuckets = new Map<string, any[]>();
    let orphanProsemCount = 0;

    prosemsSnap.docs.forEach(d => {
        const data = d.data();
        const protaId = String(data.protaId || '').trim();
        if (protaId && !existingProtaIds.has(protaId)) {
            orphanProsemCount++;
            if (!missingProtaBuckets.has(protaId)) missingProtaBuckets.set(protaId, []);
            missingProtaBuckets.get(protaId)!.push({ ...data, id: d.id });
        }
    });

    let missingTpCount = missingTpBuckets.size;
    let missingProtaCount = 0;

    for (const [protaId, prosemList] of missingProtaBuckets.entries()) {
        const firstProsem = prosemList[0];
        const subject = String(firstProsem.subject || 'Umum').trim();
        const grade = normalizeGradeString(firstProsem.grade || '7');
        const userId = String(firstProsem.userId || '');
        const timestamps = prosemList.map(p => dateToNumber(p.createdAt)).filter(t => t > 0);
        const earliestCreatedAt = timestamps.length > 0 ? Math.min(...timestamps) : Date.now();
        const latestCreatedAt = timestamps.length > 0 ? Math.max(...timestamps) : earliestCreatedAt;

        const key = `${subject}::${grade}::${userId}`;
        const candidates = (tpCandidatesByKey.get(key) || []).filter(c => !tpIdsWithProta.has(c.tpId));

        let linkedTpId = '';
        let creatorName = userNameByUid.get(userId) || 'Guru';
        let creatorNip = userNipByUid.get(userId) || '';
        const creatorEmail = userEmailByUid.get(userId) || '';

        if (candidates.length > 0) {
            candidates.sort((a, b) => Math.abs(a.createdAt - earliestCreatedAt) - Math.abs(b.createdAt - earliestCreatedAt));
            const best = candidates[0];
            linkedTpId = best.tpId;
            creatorName = best.creatorName || creatorName;
            creatorNip = best.creatorNip || creatorNip;
            tpIdsWithProta.add(linkedTpId);
        } else {
            linkedTpId = `rec_tp_${protaId}`;
            if (!existingTpIds.has(linkedTpId) && !missingTpBuckets.has(linkedTpId)) {
                const ganjilTps: string[] = [];
                const genapTps: string[] = [];
                for (const p of prosemList) {
                    const sem = normalizeSemesterValue(p.semester);
                    const rows = Array.isArray(p.content) ? p.content : [];
                    for (const r of rows) {
                        const txt = String(r?.tujuanPembelajaran || '').trim();
                        if (txt) {
                            if (sem === 'Genap') genapTps.push(txt);
                            else ganjilTps.push(txt);
                        }
                    }
                }
                const tpGroups: any[] = [];
                if (ganjilTps.length > 0) {
                    tpGroups.push({
                        semester: 'Ganjil',
                        materi: `Materi ${subject} (Semester Ganjil)`,
                        subMateriGroups: [{ subMateri: 'Hasil Pemulihan PROSEM', tps: Array.from(new Set(ganjilTps)) }]
                    });
                }
                if (genapTps.length > 0) {
                    tpGroups.push({
                        semester: 'Genap',
                        materi: `Materi ${subject} (Semester Genap)`,
                        subMateriGroups: [{ subMateri: 'Hasil Pemulihan PROSEM', tps: Array.from(new Set(genapTps)) }]
                    });
                }
                if (tpGroups.length === 0) {
                    tpGroups.push({
                        semester: 'Ganjil',
                        materi: `Materi ${subject}`,
                        subMateriGroups: [{ subMateri: 'Hasil Pemulihan PROSEM', tps: [`Tujuan Pembelajaran ${subject} Kelas ${grade}`] }]
                    });
                }

                const tpPayload = {
                    id: linkedTpId,
                    userId,
                    subject,
                    grade,
                    creatorName,
                    creatorEmail,
                    creatorNip,
                    cpSourceVersion: 'Pemulihan Otomatis dari PROSEM Tersimpan',
                    additionalNotes: 'Induk TP ini dipulihkan secara otomatis dari dokumen PROSEM yang tersimpan di database.',
                    cpElements: [
                        {
                            element: 'Hasil Pemulihan Data',
                            cp: `Capaian Pembelajaran ${subject} Kelas ${grade} dipulihkan otomatis dari dokumen PROSEM tersimpan.`
                        }
                    ],
                    tpGroups,
                    createdAt: earliestCreatedAt,
                    updatedAt: latestCreatedAt,
                };
                recordsToWrite.push({ collectionName: 'tps', payload: tpPayload as any });
                effectiveTpMap.set(linkedTpId, tpPayload);
                missingTpCount += 1;
                ensureSubjectStat(subject).missingTpCount += 1;
            }
            tpIdsWithProta.add(linkedTpId);
        }

        const protaRows: any[] = [];
        let rowNo = 1;
        const sortedProsems = [...prosemList].sort((a, b) =>
            normalizeSemesterValue(a.semester) === normalizeSemesterValue(b.semester)
                ? 0
                : normalizeSemesterValue(a.semester) === 'Ganjil' ? -1 : 1
        );
        for (const p of sortedProsems) {
            const sem = normalizeSemesterValue(p.semester);
            const rows = Array.isArray(p.content) ? p.content : [];
            for (const r of rows) {
                const tpText = String(r?.tujuanPembelajaran || '').trim();
                if (!tpText) continue;
                protaRows.push({
                    no: rowNo++,
                    semester: sem,
                    kodeTp: `${sem === 'Ganjil' ? '1' : '2'}.${rowNo - 1}`,
                    topikMateri: `Materi ${subject}`,
                    tp: tpText,
                    integrasiPancaCinta: '-',
                    aktivitasCinta: '-',
                    alokasiWaktu: String(r?.alokasiWaktu || '2 JP')
                });
            }
        }

        const protaPayload = {
            id: protaId,
            userId,
            tpId: linkedTpId,
            subject,
            jamPertemuan: 2,
            content: protaRows,
            creatorName,
            creatorNip,
            createdAt: earliestCreatedAt,
        };
        recordsToWrite.push({ collectionName: 'protas', payload: protaPayload as any });
        if (!effectiveProtaByTpId.has(linkedTpId)) effectiveProtaByTpId.set(linkedTpId, []);
        effectiveProtaByTpId.get(linkedTpId)!.push(protaPayload);
        addPeriodKeys(earliestCreatedAt);
        missingProtaCount += 1;
        const st = ensureSubjectStat(subject);
        st.missingProtaCount += 1;
        st.orphanProsemCount += prosemList.length;
    }

    // --- TIER 3: Reconstruct missing ATP & PROTA for TPs that have RPMs or PROTAs without ATP ---
    let missingAtpCount = 0;

    for (const [tpId, tpDoc] of effectiveTpMap.entries()) {
        const tpRpms = rpmsByTpId.get(tpId) || [];
        const tpProtas = effectiveProtaByTpId.get(tpId) || [];
        const hasAtp = existingAtpByTpId.has(tpId);
        const hasProta = tpProtas.length > 0;

        // Only reconstruct ATP/PROTA when this TP actually has dependent RPM/PROTA devices
        if (tpRpms.length === 0 && tpProtas.length === 0) continue;
        if (hasAtp && hasProta) continue;

        const subject = String(tpDoc.subject || 'Umum').trim();
        const grade = normalizeGradeString(tpDoc.grade || '7');
        const userId = String(tpDoc.userId || '');
        const creatorName = String(tpDoc.creatorName || userNameByUid.get(userId) || 'Guru').trim();
        const creatorEmail = String(tpDoc.creatorEmail || userEmailByUid.get(userId) || '').trim();
        const creatorNip = String(tpDoc.creatorNip || userNipByUid.get(userId) || '').trim();
        const createdAt = dateToNumber(tpDoc.createdAt) || Date.now();

        // Parse the richest kbcPancaCintaFromATP embedded inside this TP's RPMs (contains full original ATP rows!)
        const longestKbc = tpRpms
            .map(r => String(r.inputData?.kbcPancaCintaFromATP || ''))
            .sort((a, b) => b.length - a.length)[0] || '';
        const kbcEntries = parseKbcFromAtpString(longestKbc);

        // Build RPM objective lookup per topic for accurate TP matching
        const rpmTopicQueues: { topic: string; semester: 'Ganjil' | 'Genap'; tps: string[] }[] = [];
        for (const r of tpRpms) {
            const topic = String(r.inputData?.subjectMatter || '').trim();
            const sem = normalizeSemesterValue(r.semester || r.inputData?.semester);
            const tps = parseLearningObjectivesList(r.inputData?.learningObjectives);
            if (topic && tps.length > 0) {
                const existingQueue = rpmTopicQueues.find(q => q.topic.toLowerCase() === topic.toLowerCase());
                if (existingQueue) {
                    for (const t of tps) {
                        if (!existingQueue.tps.includes(t)) existingQueue.tps.push(t);
                    }
                } else {
                    rpmTopicQueues.push({ topic, semester: sem, tps: [...tps] });
                }
            }
        }

        let builtAtpRows: any[] = [];

        if (!hasAtp) {
            const primaryProta = tpProtas[0];
            if (primaryProta && Array.isArray(primaryProta.content) && primaryProta.content.length > 0) {
                // Reconstruct ATP from existing PROTA rows, enriched with KBC Panca Cinta entries if present
                builtAtpRows = primaryProta.content.map((row: any, idx: number) => {
                    const sem = normalizeSemesterValue(row.semester);
                    const kbc = kbcEntries[idx];
                    const topikMateri = (kbc?.topikMateri) || (row.topikMateri && row.topikMateri !== `Materi ${subject}` ? row.topikMateri : `Materi ${subject}`);
                    return {
                        topikMateri,
                        tp: String(row.tp || '').trim(),
                        kodeTp: String(row.kodeTp || `${grade}.${sem === 'Ganjil' ? '1' : '2'}.${idx + 1}`),
                        atpSequence: idx + 1,
                        semester: sem,
                        alokasiWaktu: String(row.alokasiWaktu || '2 JP'),
                        integrasiPancaCinta: (kbc?.integrasiPancaCinta) || (row.integrasiPancaCinta && row.integrasiPancaCinta !== '-' ? row.integrasiPancaCinta : '-'),
                        aktivitasCinta: (kbc?.aktivitasCinta) || (row.aktivitasCinta && row.aktivitasCinta !== '-' ? row.aktivitasCinta : '-'),
                    };
                }).filter((r: any) => r.tp);
            } else if (kbcEntries.length > 0) {
                // Reconstruct full ATP directly from embedded kbcPancaCintaFromATP + RPM learningObjectives!
                const splitIndex = Math.ceil(kbcEntries.length / 2);
                const usedCounts = new Map<number, number>();
                let ganjilSeq = 0;
                let genapSeq = 0;

                builtAtpRows = kbcEntries.map((entry, idx) => {
                    const matchIdx = rpmTopicQueues.findIndex(q => topicsRoughlyMatch(q.topic, entry.topikMateri));
                    let tpText = '';
                    let sem: 'Ganjil' | 'Genap' = idx < splitIndex ? 'Ganjil' : 'Genap';

                    if (matchIdx >= 0) {
                        const queue = rpmTopicQueues[matchIdx];
                        sem = queue.semester;
                        const used = usedCounts.get(matchIdx) || 0;
                        if (used < queue.tps.length) {
                            tpText = queue.tps[used];
                            usedCounts.set(matchIdx, used + 1);
                        }
                    }
                    if (!tpText) {
                        tpText = deriveTpFromKbcEntry(entry);
                    }

                    const semSeq = sem === 'Ganjil' ? ++ganjilSeq : ++genapSeq;
                    return {
                        topikMateri: entry.topikMateri,
                        tp: tpText,
                        kodeTp: `${grade}.${sem === 'Ganjil' ? '1' : '2'}.${semSeq}`,
                        atpSequence: idx + 1,
                        semester: sem,
                        alokasiWaktu: '2 JP',
                        integrasiPancaCinta: entry.integrasiPancaCinta,
                        aktivitasCinta: entry.aktivitasCinta,
                    };
                });

                // Also enrich auto-recovered TP's tpGroups with all topics recovered from KBC so Detail TP is complete!
                if (String(tpDoc.cpSourceVersion || '').includes('Pemulihan')) {
                    const existingGroups = Array.isArray(tpDoc.tpGroups) ? tpDoc.tpGroups : [];
                    const existingTopicSet = new Set<string>(
                        existingGroups.map((g: any) => String(g.materi || '').toLowerCase().trim())
                    );
                    const extraGroupsMap = new Map<string, { semester: 'Ganjil' | 'Genap'; materi: string; tps: string[] }>();
                    for (const row of builtAtpRows) {
                        const key = String(row.topikMateri || '').toLowerCase().trim();
                        const alreadyCovered = Array.from(existingTopicSet).some(ex => topicsRoughlyMatch(ex, key));
                        if (!alreadyCovered) {
                            if (!extraGroupsMap.has(key)) {
                                extraGroupsMap.set(key, { semester: row.semester, materi: row.topikMateri, tps: [] });
                            }
                            const g = extraGroupsMap.get(key)!;
                            if (!g.tps.includes(row.tp)) g.tps.push(row.tp);
                        }
                    }
                    if (extraGroupsMap.size > 0) {
                        const mergedGroups = [
                            ...existingGroups,
                            ...Array.from(extraGroupsMap.values()).map(g => ({
                                semester: g.semester,
                                materi: g.materi,
                                subMateriGroups: [{ subMateri: g.materi, tps: g.tps }]
                            }))
                        ];
                        recordsToWrite.push({
                            collectionName: 'tps',
                            payload: {
                                ...tpDoc,
                                id: tpId,
                                tpGroups: mergedGroups,
                                updatedAt: Date.now(),
                            }
                        });
                    }
                }
            } else {
                // Fallback: construct ATP rows from tpDoc.tpGroups
                const groups = Array.isArray(tpDoc.tpGroups) ? tpDoc.tpGroups : [];
                let seq = 0;
                let ganjilSeq = 0;
                let genapSeq = 0;
                for (const g of groups) {
                    const sem = normalizeSemesterValue(g.semester);
                    const subGroups = Array.isArray(g.subMateriGroups) ? g.subMateriGroups : [];
                    for (const sm of subGroups) {
                        const tpsList = Array.isArray(sm.tps) ? sm.tps : [];
                        for (const tpText of tpsList) {
                            if (!tpText || !String(tpText).trim()) continue;
                            seq++;
                            const semSeq = sem === 'Ganjil' ? ++ganjilSeq : ++genapSeq;
                            builtAtpRows.push({
                                topikMateri: String(g.materi || sm.subMateri || `Materi ${subject}`).trim(),
                                tp: String(tpText).trim(),
                                kodeTp: `${grade}.${sem === 'Ganjil' ? '1' : '2'}.${semSeq}`,
                                atpSequence: seq,
                                semester: sem,
                                alokasiWaktu: '2 JP',
                                integrasiPancaCinta: '-',
                                aktivitasCinta: '-',
                            });
                        }
                    }
                }
            }

            if (builtAtpRows.length > 0) {
                const atpId = `rec_atp_${tpId}`;
                recordsToWrite.push({
                    collectionName: 'atps',
                    payload: {
                        id: atpId,
                        userId,
                        tpId,
                        subject,
                        jamPertemuan: Number(tpProtas[0]?.jamPertemuan) || 2,
                        content: builtAtpRows,
                        creatorName,
                        creatorNip,
                        creatorEmail,
                        createdAt,
                    } as any
                });
                addPeriodKeys(createdAt);
                missingAtpCount += 1;
                ensureSubjectStat(subject).missingAtpCount += 1;
            }
        } else {
            const existingAtp = existingAtpByTpId.get(tpId)?.[0];
            if (existingAtp && Array.isArray(existingAtp.content)) {
                builtAtpRows = existingAtp.content;
            }
        }

        // Reconstruct PROTA if still missing and we have ATP rows + RPMs
        if (!hasProta && builtAtpRows.length > 0 && tpRpms.length > 0) {
            const protaId = `rec_prota_${tpId}`;
            const protaRows = builtAtpRows.map((row: any, idx: number) => ({
                no: idx + 1,
                semester: normalizeSemesterValue(row.semester),
                kodeTp: String(row.kodeTp || ''),
                topikMateri: String(row.topikMateri || `Materi ${subject}`),
                tp: String(row.tp || ''),
                integrasiPancaCinta: String(row.integrasiPancaCinta || '-'),
                aktivitasCinta: String(row.aktivitasCinta || '-'),
                alokasiWaktu: String(row.alokasiWaktu || '2 JP'),
            }));

            recordsToWrite.push({
                collectionName: 'protas',
                payload: {
                    id: protaId,
                    userId,
                    tpId,
                    subject,
                    jamPertemuan: 2,
                    content: protaRows,
                    creatorName,
                    creatorNip,
                    createdAt,
                } as any
            });
            addPeriodKeys(createdAt);
            missingProtaCount += 1;
            ensureSubjectStat(subject).missingProtaCount += 1;
        }
    }

    const bySubject = Array.from(subjectStats.values()).sort(
        (a, b) =>
            (b.missingTpCount + b.missingAtpCount + b.missingProtaCount + b.orphanRpmCount + b.orphanProsemCount) -
            (a.missingTpCount + a.missingAtpCount + a.missingProtaCount + a.orphanRpmCount + a.orphanProsemCount)
    );

    const totalRecoverableItems =
        missingTpCount + missingAtpCount + missingProtaCount;

    const summary: OrphanRecoverySummary = {
        missingTpCount,
        missingAtpCount,
        missingProtaCount,
        orphanRpmCount,
        orphanAtpCount,
        orphanProtaCount,
        orphanProsemCount,
        totalOrphanDocs: orphanRpmCount + orphanAtpCount + orphanProtaCount + orphanProsemCount + (totalRecoverableItems > 0 && orphanRpmCount + orphanAtpCount + orphanProtaCount + orphanProsemCount === 0 ? totalRecoverableItems : 0),
        bySubject,
    };

    return {
        summary,
        recordsToWrite,
        affectedPeriodKeys: Array.from(periodKeySet),
    };
};

export const scanOrphanedData = async (): Promise<OrphanRecoverySummary> => {
    try {
        const plan = await buildOrphanRecoveryPlan();
        return plan.summary;
    } catch (error) {
        console.warn("Gagal memindai data yatim:", error);
        return {
            missingTpCount: 0,
            missingAtpCount: 0,
            missingProtaCount: 0,
            orphanRpmCount: 0,
            orphanAtpCount: 0,
            orphanProtaCount: 0,
            orphanProsemCount: 0,
            totalOrphanDocs: 0,
            bySubject: [],
        };
    }
};

export const recoverOrphanedData = async (
    onProgress?: ProgressCallback
): Promise<OrphanRecoveryResult> => {
    if (onProgress) {
        onProgress(0, 100, 'Memindai perangkat ajar yang kehilangan induk TP, ATP, atau PROTA...');
    }
    const plan = await buildOrphanRecoveryPlan();

    if (plan.recordsToWrite.length === 0) {
        return {
            success: true,
            recoveredTpCount: 0,
            recoveredAtpCount: 0,
            recoveredProtaCount: 0,
            linkedRpmCount: 0,
            linkedAtpCount: 0,
            linkedProtaCount: 0,
            linkedProsemCount: 0,
            failedCount: 0,
            affectedPeriodKeys: [],
        };
    }

    const writeResult = await batchWriteRecords(plan.recordsToWrite, onProgress);

    return {
        success: writeResult.success,
        recoveredTpCount: writeResult.breakdown['tps'] || 0,
        recoveredAtpCount: writeResult.breakdown['atps'] || 0,
        recoveredProtaCount: writeResult.breakdown['protas'] || 0,
        linkedRpmCount: plan.summary.orphanRpmCount,
        linkedAtpCount: plan.summary.orphanAtpCount,
        linkedProtaCount: plan.summary.orphanProtaCount,
        linkedProsemCount: plan.summary.orphanProsemCount,
        failedCount: writeResult.failedCount,
        affectedPeriodKeys: plan.affectedPeriodKeys,
    };
};


