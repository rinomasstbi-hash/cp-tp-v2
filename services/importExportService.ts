import { TPData, ATPData, PROTAData, KKTPData, PROSEMData, RPMData } from '../types';
import * as apiService from './dbService';
import { AdminSettings, ArchiveRecord, ProgressCallback } from './dbService';
import { auth } from './authService';

export interface ImportSummary {
  tpCount: number;
  atpCount: number;
  protaCount: number;
  kktpCount: number;
  prosemCount: number;
  rpmCount: number;
  subjects: string[];
  grades: string[];
  creatorName?: string;
  hasSettings?: boolean;
}

export interface ParsedJSONResult {
  isValid: boolean;
  error?: string;
  type: 'SINGLE_TP' | 'MULTIPLE_TPS' | 'FULL_BACKUP' | 'ARCHIVE_BACKUP' | 'ATP' | 'PROTA' | 'KKTP' | 'PROSEM' | 'RPM' | 'UNKNOWN';
  summary: ImportSummary;
  rawPayload: any;
}

const ARCHIVE_COLLECTIONS = new Set(['tps', 'atps', 'protas', 'kktps', 'prosems', 'rpms']);

/**
 * Validates and parses raw text or JSON object into a standard import structure
 */
export const parseAndValidateJSON = (jsonInput: string | any): ParsedJSONResult => {
  let parsed: any;
  if (typeof jsonInput === 'string') {
    try {
      parsed = JSON.parse(jsonInput);
    } catch (err: any) {
      return {
        isValid: false,
        error: `Format JSON tidak valid: ${err.message}`,
        type: 'UNKNOWN',
        summary: createEmptySummary(),
        rawPayload: null,
      };
    }
  } else {
    parsed = jsonInput;
  }

  if (!parsed || (typeof parsed !== 'object' && !Array.isArray(parsed))) {
    return {
      isValid: false,
      error: 'Data JSON harus berupa objek atau array data.',
      type: 'UNKNOWN',
      summary: createEmptySummary(),
      rawPayload: null,
    };
  }

  // Case 1: Array of Archive records [{ collectionName, payload }] OR Array of TPs
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) {
      return {
        isValid: false,
        error: 'Array JSON kosong, tidak ada data untuk diimpor.',
        type: 'UNKNOWN',
        summary: createEmptySummary(),
        rawPayload: null,
      };
    }

    // Check if items are Archive Backup records [{ collectionName: 'tps'|'atps'|..., payload: {...} }]
    const archiveRecords = parsed.filter(
      item => item && typeof item === 'object' && typeof item.collectionName === 'string' && ARCHIVE_COLLECTIONS.has(item.collectionName) && item.payload && typeof item.payload === 'object'
    );
    if (archiveRecords.length > 0) {
      const grouped: Record<string, any[]> = { tps: [], atps: [], protas: [], kktps: [], prosems: [], rpms: [] };
      const subjectsSet = new Set<string>();
      const gradesSet = new Set<string>();
      let creatorName: string | undefined;

      for (const rec of archiveRecords) {
        grouped[rec.collectionName].push(rec.payload);
        if (rec.payload.subject) subjectsSet.add(rec.payload.subject);
        if (rec.payload.grade) gradesSet.add(rec.payload.grade);
        if (rec.payload.creatorName && !creatorName) creatorName = rec.payload.creatorName;
      }

      const summary: ImportSummary = {
        tpCount: grouped.tps.length,
        atpCount: grouped.atps.length,
        protaCount: grouped.protas.length,
        kktpCount: grouped.kktps.length,
        prosemCount: grouped.prosems.length,
        rpmCount: grouped.rpms.length,
        subjects: Array.from(subjectsSet),
        grades: Array.from(gradesSet),
        creatorName,
      };

      return {
        isValid: true,
        type: 'ARCHIVE_BACKUP',
        summary,
        rawPayload: grouped,
      };
    }

    // Check if items are TP items (contain subject, grade, tpGroups or cpElements)
    const validTps = parsed.filter(item => isTPObject(item));
    if (validTps.length > 0) {
      const summary = extractSummaryFromTPs(validTps);
      return {
        isValid: true,
        type: 'MULTIPLE_TPS',
        summary,
        rawPayload: { tps: validTps },
      };
    }

    return {
      isValid: false,
      error: 'Struktur array JSON tidak mengenali objek Tujuan Pembelajaran (TP) maupun Arsip Cadangan.',
      type: 'UNKNOWN',
      summary: createEmptySummary(),
      rawPayload: null,
    };
  }

  // Case 2: Full Backup Package { type: "AGRU_BACKUP", tps: [...], ... }
  const hasBackupCollectionArrays =
    Array.isArray(parsed.tps) ||
    Array.isArray(parsed.atps) ||
    Array.isArray(parsed.protas) ||
    Array.isArray(parsed.kktps) ||
    Array.isArray(parsed.prosems) ||
    Array.isArray(parsed.rpms);

  if (hasBackupCollectionArrays && !parsed.tp) {
    const tps: TPData[] = Array.isArray(parsed.tps) ? parsed.tps.filter(isTPObject) : [];
    const atps: ATPData[] = Array.isArray(parsed.atps) ? parsed.atps : [];
    const protas: PROTAData[] = Array.isArray(parsed.protas) ? parsed.protas : [];
    const kktps: KKTPData[] = Array.isArray(parsed.kktps) ? parsed.kktps : [];
    const prosems: PROSEMData[] = Array.isArray(parsed.prosems) ? parsed.prosems : [];
    const rpms: RPMData[] = Array.isArray(parsed.rpms) ? parsed.rpms : [];
    const settings = parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : undefined;

    const totalItems = tps.length + atps.length + protas.length + kktps.length + prosems.length + rpms.length;
    if (totalItems > 0 || settings) {
      const summary = extractSummaryFromTPs(tps);
      const subjectsSet = new Set(summary.subjects);
      const gradesSet = new Set(summary.grades);
      [...atps, ...protas, ...kktps, ...prosems, ...rpms].forEach((item: any) => {
        if (item?.subject) subjectsSet.add(item.subject);
        if (item?.grade) gradesSet.add(item.grade);
      });
      summary.subjects = Array.from(subjectsSet);
      summary.grades = Array.from(gradesSet);
      summary.atpCount = atps.length;
      summary.protaCount = protas.length;
      summary.kktpCount = kktps.length;
      summary.prosemCount = prosems.length;
      summary.rpmCount = rpms.length;
      if (settings) summary.hasSettings = true;

      return {
        isValid: true,
        type: 'FULL_BACKUP',
        summary,
        rawPayload: { tps, atps, protas, kktps, prosems, rpms, settings },
      };
    }
  }

  // Case 3: SINGLE_TP_BUNDLE wrapper { type: "SINGLE_TP_BUNDLE", tp: { ... }, settings?: { ... } }
  if (parsed.tp && isTPObject(parsed.tp)) {
    const tp = parsed.tp;
    const atps = Array.isArray(tp.atps) ? tp.atps : (Array.isArray(parsed.atps) ? parsed.atps : []);
    const protas = Array.isArray(tp.protas) ? tp.protas : (Array.isArray(parsed.protas) ? parsed.protas : []);
    const kktps = Array.isArray(tp.kktps) ? tp.kktps : (Array.isArray(parsed.kktps) ? parsed.kktps : []);
    const prosems = Array.isArray(tp.prosems) ? tp.prosems : (Array.isArray(parsed.prosems) ? parsed.prosems : []);
    const rpms = Array.isArray(tp.rpms) ? tp.rpms : (Array.isArray(parsed.rpms) ? parsed.rpms : []);
    const settings = (parsed.settings || tp.settings) && typeof (parsed.settings || tp.settings) === 'object' ? (parsed.settings || tp.settings) : undefined;

    const summary = extractSummaryFromTPs([tp]);
    summary.atpCount = atps.length;
    summary.protaCount = protas.length;
    summary.kktpCount = kktps.length;
    summary.prosemCount = prosems.length;
    summary.rpmCount = rpms.length;
    if (settings) summary.hasSettings = true;

    return {
      isValid: true,
      type: 'SINGLE_TP',
      summary,
      rawPayload: { tps: [tp], atps, protas, kktps, prosems, rpms, settings },
    };
  }

  // Case 4: Single TP directly (may contain nested atps, protas, etc.)
  if (isTPObject(parsed)) {
    const tp = parsed as TPData & {
      atps?: ATPData[];
      protas?: PROTAData[];
      kktps?: KKTPData[];
      prosems?: PROSEMData[];
      rpms?: RPMData[];
    };

    const atps = Array.isArray(tp.atps) ? tp.atps : [];
    const protas = Array.isArray(tp.protas) ? tp.protas : [];
    const kktps = Array.isArray(tp.kktps) ? tp.kktps : [];
    const prosems = Array.isArray(tp.prosems) ? tp.prosems : [];
    const rpms = Array.isArray(tp.rpms) ? tp.rpms : [];
    const settings = (parsed.settings || (tp as any).settings) && typeof (parsed.settings || (tp as any).settings) === 'object' ? (parsed.settings || (tp as any).settings) : undefined;

    const summary = extractSummaryFromTPs([tp]);
    summary.atpCount = atps.length;
    summary.protaCount = protas.length;
    summary.kktpCount = kktps.length;
    summary.prosemCount = prosems.length;
    summary.rpmCount = rpms.length;
    if (settings) summary.hasSettings = true;

    return {
      isValid: true,
      type: 'SINGLE_TP',
      summary,
      rawPayload: { tps: [tp], atps, protas, kktps, prosems, rpms, settings },
    };
  }

  // Case 5: Individual ATP
  if (parsed.content && Array.isArray(parsed.content) && parsed.subject && parsed.tpId) {
    const summary = createEmptySummary();
    summary.atpCount = 1;
    summary.subjects = [parsed.subject];
    return {
      isValid: true,
      type: 'ATP',
      summary,
      rawPayload: { atps: [parsed] },
    };
  }

  return {
    isValid: false,
    error: 'Format JSON tidak dikenali. Pastikan file JSON berisi data TP atau Perangkat Ajar yang valid.',
    type: 'UNKNOWN',
    summary: createEmptySummary(),
    rawPayload: null,
  };
};

/**
 * Execute reliable, awaited batch import of parsed data into Firestore.
 * Preserves original document IDs and timestamps when present so multiple backup files
 * merge cleanly without duplicates, broken links, or missing records.
 */
export const importParsedJSONToDatabase = async (
  parsedResult: ParsedJSONResult,
  subjectOverride?: string,
  onProgress?: ProgressCallback
): Promise<{ success: boolean; importedCount: number; failedCount?: number; message: string }> => {
  if (!parsedResult.isValid || !parsedResult.rawPayload) {
    throw new Error(parsedResult.error || 'Data JSON tidak valid untuk diimpor.');
  }

  if (!auth.currentUser) {
    throw new Error('Impor gagal: Anda harus login dengan akun Guru/Admin terlebih dahulu.');
  }

  const currentUid = auth.currentUser.uid || '';
  const currentEmail = auth.currentUser.email || '';
  const currentName = auth.currentUser.displayName || currentEmail || 'Guru';

  const { tps = [], atps = [], protas = [], kktps = [], prosems = [], rpms = [], settings } = parsedResult.rawPayload;

  const tpIdMap: Record<string, string> = {};
  const atpIdMap: Record<string, string> = {};
  const protaIdMap: Record<string, string> = {};
  const recordsToWrite: ArchiveRecord[] = [];

  // 0. Import Admin Settings if available
  let settingsImported = false;
  if (settings && typeof settings === 'object') {
    try {
      await apiService.saveAdminSettings(settings);
      settingsImported = true;
    } catch (err) {
      console.warn("Gagal mengimpor pengaturan admin:", err);
    }
  }

  // 1. Prepare TPs (preserving original IDs & timestamps if present)
  for (const rawTp of tps) {
    const subject = subjectOverride || rawTp.subject || 'Umum';
    const grade = rawTp.grade || '7';
    const docId = String(rawTp.id || '').trim() || apiService.generateDocId('tps');
    if (rawTp.id) tpIdMap[rawTp.id] = docId;

    // Strip nested child arrays before saving TP document itself
    const { atps: nestedAtps, protas: nestedProtas, kktps: nestedKktps, prosems: nestedProsems, rpms: nestedRpms, settings: _nestedSettings, ...tpBase } = rawTp;

    const createdAt = rawTp.createdAt ? apiService.dateToNumber(rawTp.createdAt) : Date.now();
    const updatedAt = rawTp.updatedAt ? apiService.dateToNumber(rawTp.updatedAt) : createdAt;

    recordsToWrite.push({
      collectionName: 'tps',
      payload: {
        ...tpBase,
        id: docId,
        subject,
        grade,
        cpElements: rawTp.cpElements || [],
        userId: rawTp.userId || currentUid,
        creatorEmail: rawTp.creatorEmail || currentEmail,
        creatorName: rawTp.creatorName || currentName,
        cpSourceVersion: rawTp.cpSourceVersion || 'KMA 347',
        additionalNotes: rawTp.additionalNotes || '',
        tpGroups: rawTp.tpGroups || [],
        createdAt,
        updatedAt,
      },
    });

    // Handle child devices nested directly on rawTp (SINGLE_TP_BUNDLE / single TP format)
    if (Array.isArray(nestedAtps)) {
      for (const atp of nestedAtps) {
        const atpDocId = String(atp.id || '').trim() || apiService.generateDocId('atps');
        if (atp.id) atpIdMap[atp.id] = atpDocId;
        recordsToWrite.push({
          collectionName: 'atps',
          payload: {
            ...atp,
            id: atpDocId,
            subject,
            tpId: docId,
            content: atp.content || [],
            userId: atp.userId || rawTp.userId || currentUid,
            creatorEmail: atp.creatorEmail || rawTp.creatorEmail || currentEmail,
            creatorName: atp.creatorName || rawTp.creatorName || currentName,
            createdAt: atp.createdAt ? apiService.dateToNumber(atp.createdAt) : createdAt,
          },
        });
      }
    }

    if (Array.isArray(nestedProtas)) {
      for (const prota of nestedProtas) {
        const protaDocId = String(prota.id || '').trim() || apiService.generateDocId('protas');
        if (prota.id) protaIdMap[prota.id] = protaDocId;
        recordsToWrite.push({
          collectionName: 'protas',
          payload: {
            ...prota,
            id: protaDocId,
            subject,
            tpId: docId,
            jamPertemuan: prota.jamPertemuan || 2,
            content: prota.content || [],
            userId: prota.userId || rawTp.userId || currentUid,
            creatorName: prota.creatorName || rawTp.creatorName || currentName,
            createdAt: prota.createdAt ? apiService.dateToNumber(prota.createdAt) : createdAt,
          },
        });
      }
    }

    if (Array.isArray(nestedKktps)) {
      for (const kktp of nestedKktps) {
        const kktpDocId = String(kktp.id || '').trim() || apiService.generateDocId('kktps');
        const targetAtpId = atpIdMap[kktp.atpId] || kktp.atpId;
        if (targetAtpId) {
          recordsToWrite.push({
            collectionName: 'kktps',
            payload: {
              ...kktp,
              id: kktpDocId,
              subject,
              atpId: targetAtpId,
              grade: kktp.grade || grade,
              semester: kktp.semester || 'Ganjil',
              content: kktp.content || [],
              userId: kktp.userId || rawTp.userId || currentUid,
              createdAt: kktp.createdAt ? apiService.dateToNumber(kktp.createdAt) : createdAt,
            },
          });
        }
      }
    }

    if (Array.isArray(nestedProsems)) {
      for (const prosem of nestedProsems) {
        const prosemDocId = String(prosem.id || '').trim() || apiService.generateDocId('prosems');
        const targetProtaId = protaIdMap[prosem.protaId] || prosem.protaId;
        if (targetProtaId) {
          recordsToWrite.push({
            collectionName: 'prosems',
            payload: {
              ...prosem,
              id: prosemDocId,
              subject,
              protaId: targetProtaId,
              grade: prosem.grade || grade,
              semester: prosem.semester || 'Ganjil',
              headers: prosem.headers || [],
              content: prosem.content || [],
              userId: prosem.userId || rawTp.userId || currentUid,
              createdAt: prosem.createdAt ? apiService.dateToNumber(prosem.createdAt) : createdAt,
            },
          });
        }
      }
    }

    if (Array.isArray(nestedRpms)) {
      for (const rpm of nestedRpms) {
        const rpmDocId = String(rpm.id || '').trim() || apiService.generateDocId('rpms');
        recordsToWrite.push({
          collectionName: 'rpms',
          payload: {
            ...rpm,
            id: rpmDocId,
            subject,
            tpId: docId,
            grade: rpm.grade || grade,
            semester: rpm.semester || 'Ganjil',
            inputData: rpm.inputData || {},
            htmlContent: rpm.htmlContent || '',
            userId: rpm.userId || rawTp.userId || currentUid,
            creatorName: rpm.creatorName || rawTp.creatorName || currentName,
            createdAt: rpm.createdAt ? apiService.dateToNumber(rpm.createdAt) : createdAt,
          },
        });
      }
    }
  }

  // 2. Prepare top-level ATPs
  for (const atp of atps) {
    const targetTpId = tpIdMap[atp.tpId] || atp.tpId;
    if (targetTpId) {
      const atpDocId = String(atp.id || '').trim() || apiService.generateDocId('atps');
      if (atp.id) atpIdMap[atp.id] = atpDocId;
      recordsToWrite.push({
        collectionName: 'atps',
        payload: {
          ...atp,
          id: atpDocId,
          subject: subjectOverride || atp.subject || 'Umum',
          tpId: targetTpId,
          content: atp.content || [],
          userId: atp.userId || currentUid,
          creatorEmail: atp.creatorEmail || currentEmail,
          creatorName: atp.creatorName || currentName,
          createdAt: atp.createdAt ? apiService.dateToNumber(atp.createdAt) : Date.now(),
        },
      });
    }
  }

  // 3. Prepare top-level PROTAs
  for (const prota of protas) {
    const targetTpId = tpIdMap[prota.tpId] || prota.tpId;
    if (targetTpId) {
      const protaDocId = String(prota.id || '').trim() || apiService.generateDocId('protas');
      if (prota.id) protaIdMap[prota.id] = protaDocId;
      recordsToWrite.push({
        collectionName: 'protas',
        payload: {
          ...prota,
          id: protaDocId,
          subject: subjectOverride || prota.subject || 'Umum',
          tpId: targetTpId,
          jamPertemuan: prota.jamPertemuan || 2,
          content: prota.content || [],
          userId: prota.userId || currentUid,
          creatorName: prota.creatorName || currentName,
          createdAt: prota.createdAt ? apiService.dateToNumber(prota.createdAt) : Date.now(),
        },
      });
    }
  }

  // 4. Prepare top-level KKTPs
  for (const kktp of kktps) {
    const targetAtpId = atpIdMap[kktp.atpId] || kktp.atpId;
    if (targetAtpId) {
      const kktpDocId = String(kktp.id || '').trim() || apiService.generateDocId('kktps');
      recordsToWrite.push({
        collectionName: 'kktps',
        payload: {
          ...kktp,
          id: kktpDocId,
          subject: subjectOverride || kktp.subject || 'Umum',
          atpId: targetAtpId,
          grade: kktp.grade || '7',
          semester: kktp.semester || 'Ganjil',
          content: kktp.content || [],
          userId: kktp.userId || currentUid,
          createdAt: kktp.createdAt ? apiService.dateToNumber(kktp.createdAt) : Date.now(),
        },
      });
    }
  }

  // 5. Prepare top-level PROSEMs
  for (const prosem of prosems) {
    const targetProtaId = protaIdMap[prosem.protaId] || prosem.protaId;
    if (targetProtaId) {
      const prosemDocId = String(prosem.id || '').trim() || apiService.generateDocId('prosems');
      recordsToWrite.push({
        collectionName: 'prosems',
        payload: {
          ...prosem,
          id: prosemDocId,
          subject: subjectOverride || prosem.subject || 'Umum',
          protaId: targetProtaId,
          grade: prosem.grade || '7',
          semester: prosem.semester || 'Ganjil',
          headers: prosem.headers || [],
          content: prosem.content || [],
          userId: prosem.userId || currentUid,
          createdAt: prosem.createdAt ? apiService.dateToNumber(prosem.createdAt) : Date.now(),
        },
      });
    }
  }

  // 6. Prepare top-level RPMs
  for (const rpm of rpms) {
    const targetTpId = tpIdMap[rpm.tpId] || rpm.tpId;
    if (targetTpId) {
      const rpmDocId = String(rpm.id || '').trim() || apiService.generateDocId('rpms');
      recordsToWrite.push({
        collectionName: 'rpms',
        payload: {
          ...rpm,
          id: rpmDocId,
          subject: subjectOverride || rpm.subject || 'Umum',
          tpId: targetTpId,
          grade: rpm.grade || '7',
          semester: rpm.semester || 'Ganjil',
          inputData: rpm.inputData || {},
          htmlContent: rpm.htmlContent || '',
          userId: rpm.userId || currentUid,
          creatorName: rpm.creatorName || currentName,
          createdAt: rpm.createdAt ? apiService.dateToNumber(rpm.createdAt) : Date.now(),
        },
      });
    }
  }

  // Execute all writes reliably via awaited Firestore writeBatch chunks
  const writeResult = await apiService.batchWriteRecords(recordsToWrite, onProgress);

  const importedTPCount = writeResult.breakdown['tps'] || 0;
  const importedOtherCount = writeResult.restoredCount - importedTPCount;

  const importedParts: string[] = [];
  if (importedTPCount > 0) importedParts.push(`${importedTPCount} Tujuan Pembelajaran (TP)`);
  if (importedOtherCount > 0) importedParts.push(`${importedOtherCount} perangkat ajar (ATP/Prota/KKTP/Prosem/RPM)`);
  if (settingsImported) importedParts.push('Pengaturan Admin');

  let summaryMsg = importedParts.length > 0
    ? `Berhasil mengimpor: ${importedParts.join(', ')}.`
    : `Pengimporan selesai (${writeResult.restoredCount} item).`;

  if (writeResult.failedCount > 0) {
    summaryMsg += ` (${writeResult.failedCount} item gagal diproses)`;
  }

  return {
    success: writeResult.success || settingsImported,
    importedCount: writeResult.restoredCount,
    failedCount: writeResult.failedCount,
    message: summaryMsg,
  };
};

/**
 * Export single TP with optional attached devices to JSON file
 */
export const exportTPBundleAsJSON = (
  tp: TPData,
  atps?: ATPData[],
  protas?: PROTAData[],
  kktps?: KKTPData[],
  prosems?: PROSEMData[],
  rpms?: RPMData[],
  settings?: AdminSettings | null
) => {
  const exportPayload = {
    appName: 'Asisten Guru (AGRU)',
    version: '1.0',
    type: 'SINGLE_TP_BUNDLE',
    exportedAt: new Date().toISOString(),
    settings: settings || null,
    tp: {
      ...tp,
      atps: atps || [],
      protas: protas || [],
      kktps: kktps || [],
      prosems: prosems || [],
      rpms: rpms || [],
    },
  };

  const jsonString = JSON.stringify(exportPayload, null, 2);
  const blob = new Blob([jsonString], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const safeSubject = (tp.subject || 'Mapel').replace(/[^a-zA-Z0-9]/g, '_');
  const safeGrade = (tp.grade || '7').replace(/[^a-zA-Z0-9]/g, '_');
  const filename = `TP_${safeSubject}_Kelas_${safeGrade}_${Date.now()}.json`;

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

/**
 * Export full backup as JSON file
 */
export const exportFullBackupAsJSON = (
  tps: TPData[],
  atps: ATPData[] = [],
  protas: PROTAData[] = [],
  kktps: KKTPData[] = [],
  prosems: PROSEMData[] = [],
  rpms: RPMData[] = [],
  settings?: AdminSettings | null
) => {
  const exportPayload = {
    appName: 'Asisten Guru (AGRU)',
    version: '1.0',
    type: 'AGRU_BACKUP',
    exportedAt: new Date().toISOString(),
    settings: settings || null,
    tps,
    atps,
    protas,
    kktps,
    prosems,
    rpms,
  };

  const jsonString = JSON.stringify(exportPayload, null, 2);
  const blob = new Blob([jsonString], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const filename = `AGRU_Backup_Data_${new Date().toISOString().slice(0, 10)}.json`;

  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

// --- Helpers ---

const isTPObject = (obj: any): boolean => {
  if (!obj || typeof obj !== 'object') return false;
  return (
    typeof obj.subject === 'string' &&
    (Array.isArray(obj.tpGroups) || Array.isArray(obj.cpElements))
  );
};

const createEmptySummary = (): ImportSummary => ({
  tpCount: 0,
  atpCount: 0,
  protaCount: 0,
  kktpCount: 0,
  prosemCount: 0,
  rpmCount: 0,
  subjects: [],
  grades: [],
});

const extractSummaryFromTPs = (tps: TPData[]): ImportSummary => {
  const subjectsSet = new Set<string>();
  const gradesSet = new Set<string>();
  let creatorName: string | undefined;

  tps.forEach(tp => {
    if (tp.subject) subjectsSet.add(tp.subject);
    if (tp.grade) gradesSet.add(tp.grade);
    if (tp.creatorName && !creatorName) creatorName = tp.creatorName;
  });

  return {
    tpCount: tps.length,
    atpCount: 0,
    protaCount: 0,
    kktpCount: 0,
    prosemCount: 0,
    rpmCount: 0,
    subjects: Array.from(subjectsSet),
    grades: Array.from(gradesSet),
    creatorName,
  };
};
