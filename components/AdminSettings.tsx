import React, { useState, useEffect } from 'react';
import { 
    getAdminSettings, 
    saveAdminSettings, 
    clearAllDatabase, 
    AdminSettings as SettingsType,
    getBackups,
    deleteBackup,
    restoreBackup,
    runArchivingProcedure,
    getArchivablePeriods,
    getPeriodKey,
    scanOrphanedData,
    recoverOrphanedData,
    BackupItem,
    PeriodSummary,
    OrphanRecoverySummary
} from '../services/dbService';
import { ApiKeyItem } from '../types';
import { UploadIcon, DownloadIcon, TrashIcon } from './icons';

interface AdminSettingsProps {
  onSave?: () => void;
  showConfirm?: (title: string, message: string, onConfirm: () => void) => void;
  onOpenImportModal?: () => void;
  onOpenExportModal?: () => void;
  onDatabaseCleared?: () => void;
  onDataChanged?: () => void;
}

const DEFAULT_GANJIL_78 = { 'Juli': [4, 5], 'Agustus': [1, 2, 4, 5], 'September': [1, 2, 3, 4], 'Oktober': [1, 2, 3, 4], 'November': [1, 2, 3, 4, 5], 'Desember': [] };
const DEFAULT_GENAP_78 = { 'Januari': [1, 2, 3, 4], 'Februari': [1, 2, 3, 4], 'Maret': [4, 5], 'April': [1, 2, 3, 4], 'Mei': [1, 2, 4, 5], 'Juni': [] };
const DEFAULT_GANJIL_9 = { 'Juli': [4, 5], 'Agustus': [1, 2, 4, 5], 'September': [1, 2, 3, 4], 'Oktober': [1, 2, 3, 4], 'November': [1, 2, 3, 4, 5], 'Desember': [] };
const DEFAULT_GENAP_9 = { 'Januari': [1, 2, 3, 4], 'Februari': [1, 2, 3, 4], 'Maret': [4, 5], 'April': [1, 2, 3, 4], 'Mei': [1, 2, 4, 5], 'Juni': [] };

const MONTH_MAX_WEEKS: Record<string, number> = {
  'Juli': 5,
  'Agustus': 5,
  'September': 5,
  'Oktober': 5,
  'November': 5,
  'Desember': 5,
  'Januari': 5,
  'Februari': 5,
  'Maret': 5,
  'April': 5,
  'Mei': 5,
  'Juni': 5
};

const DEFAULT_INACTIVE_LABELS_GANJIL_78: Record<string, Record<string, string>> = {
  'Juli': { '1': 'LS2', '2': 'LS2', '3': 'MTM' },
  'Agustus': { '3': 'PHBN' },
  'Desember': { '1': 'SAS', '2': 'UP', '3': 'LS1', '4': 'LS1' }
};

const DEFAULT_INACTIVE_LABELS_GENAP_78: Record<string, Record<string, string>> = {
  'Maret': { '1': 'LHR', '2': 'LHR', '3': 'LHR' },
  'Mei': { '3': 'LHR' },
  'Juni': { '1': 'SAS', '2': 'UP', '3': 'LS2', '4': 'LS2' }
};

const DEFAULT_INACTIVE_LABELS_GANJIL_9: Record<string, Record<string, string>> = {
  'Juli': { '1': 'LS2', '2': 'LS2', '3': 'MTM' },
  'Agustus': { '3': 'PHBN' },
  'Desember': { '1': 'SAS', '2': 'UP', '3': 'LS1', '4': 'LS1' }
};

const DEFAULT_INACTIVE_LABELS_GENAP_9: Record<string, Record<string, string>> = {
  'Maret': { '1': 'LHR', '2': 'LHR', '3': 'LHR' },
  'Mei': { '3': 'LHR' },
  'Juni': { '1': 'SAS', '2': 'UP', '3': 'LS2', '4': 'LS2' }
};

const sanitizeWeeks = (val: any, defaultVal: Record<string, number[]>): Record<string, number[]> => {
    if (!val) return defaultVal;
    const sanitized: Record<string, number[]> = {};
    Object.keys(defaultVal).forEach(month => {
        const value = val[month];
        if (Array.isArray(value)) {
            sanitized[month] = value.map(Number).filter(v => !isNaN(v) && v >= 1 && v <= 5).sort((a, b) => a - b);
        } else if (typeof value === 'number') {
            sanitized[month] = Array.from({ length: value }, (_, i) => i + 1);
        } else {
            sanitized[month] = defaultVal[month];
        }
    });
    return sanitized;
};

const sanitizeLabels = (val: any): Record<string, Record<string, string>> => {
    if (!val) return {};
    const sanitized: Record<string, Record<string, string>> = {};
    Object.keys(val).forEach(month => {
        sanitized[month] = {};
        if (val[month] && typeof val[month] === 'object') {
            Object.keys(val[month]).forEach(week => {
                if (typeof val[month][week] === 'string') {
                    sanitized[month][week] = val[month][week];
                }
            });
        }
    });
    return sanitized;
};

const getSelectedWeeks = (weeksObj: any, month: string, defaultArray: number[]): number[] => {
    if (!weeksObj) return defaultArray;
    const val = weeksObj[month];
    if (Array.isArray(val)) {
        return val;
    } else if (typeof val === 'number') {
        return Array.from({ length: val }, (_, i) => i + 1);
    }
    return defaultArray;
};

export const AdminSettings: React.FC<AdminSettingsProps> = ({
    onSave,
    showConfirm,
    onOpenImportModal,
    onOpenExportModal,
    onDatabaseCleared,
    onDataChanged,
}) => {
    const [settings, setSettings] = useState<SettingsType>({
        geminiApiKey: '',
        tahunPelajaran: '2025/2026',
        namaAplikasi: 'Asisten Guru (AGRU)',
        kepalaMadrasah: 'Sulthon Sulaiman, M.Pd.I',
        nipKepalaMadrasah: '198106162005011003',
        mataPelajaran: [
          "Al-Qur'an Hadis", "Akidah Akhlak", "Fikih", "Sejarah Kebudayaan Islam", 
          "Bahasa Arab", "Pendidikan Pancasila", "Bahasa Indonesia", "Matematika", 
          "Ilmu Pengetahuan Alam", "Ilmu Pengetahuan Sosial", "Bahasa Inggris", 
          "Pend. Jasmani, Olahraga, dan Kesehatan", "Informatika", "Seni Budaya & Prakarya", 
          "Mabadi' Fiqh", "Aswaja", "Bahasa Jawa"
        ],
        weeksGanjil78: DEFAULT_GANJIL_78,
        weeksGenap78: DEFAULT_GENAP_78,
        weeksGanjil9: DEFAULT_GANJIL_9,
        weeksGenap9: DEFAULT_GENAP_9,
    });
    const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
    const [newKeyName, setNewKeyName] = useState('');
    const [newKeyValue, setNewKeyValue] = useState('');
    const [visibleKeys, setVisibleKeys] = useState<Record<string, boolean>>({});

    const [mainTab, setMainTab] = useState<'umum' | 'mapel' | 'minggu' | 'api' | 'db'>('umum');
    const [weeksTab, setWeeksTab] = useState<'78' | '9'>('78');
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState<{type: 'success' | 'error', text: string} | null>(null);
    const [newSubject, setNewSubject] = useState('');
    const [isClearing, setIsClearing] = useState(false);
    const [clearStatusMessage, setClearStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

    const [backups, setBackups] = useState<BackupItem[]>([]);
    const [archivablePeriods, setArchivablePeriods] = useState<PeriodSummary[]>([]);
    const [loadingBackups, setLoadingBackups] = useState(false);
    const [isProcessingBackup, setIsProcessingBackup] = useState(false);
    const [backupProgress, setBackupProgress] = useState<{ current: number; total: number; text: string } | null>(null);
    const [backupMessage, setBackupMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
    const [orphanSummary, setOrphanSummary] = useState<OrphanRecoverySummary | null>(null);
    const [scanningOrphans, setScanningOrphans] = useState(false);
    const [showOrphanDetail, setShowOrphanDetail] = useState(false);

    const handleClearDatabaseClick = () => {
        if (!showConfirm) return;
        showConfirm(
            '⚠️ KONFIRMASI HAPUS SELURUH DATABASE',
            'Apakah Anda YAKIN ingin menghapus SELURUH DATABASE (semua TP, ATP, Prota, KKTP, Prosem, RPM, dan perizinan akses guru)? Tindakan ini TIDAK DAPAT DIURUNGKAN. Aplikasi akan menjadi KOSONG dan siap diimpor dari file JSON.',
            async () => {
                setIsClearing(true);
                setClearStatusMessage(null);
                try {
                    await clearAllDatabase();
                    setClearStatusMessage({
                        type: 'success',
                        text: 'Database berhasil dikosongkan! Seluruh koleksi telah dibersihkan dan siap untuk diimpor file JSON baru.',
                    });
                    if (onDatabaseCleared) {
                        onDatabaseCleared();
                    }
                } catch (err: any) {
                    setClearStatusMessage({
                        type: 'error',
                        text: 'Gagal mengosongkan database: ' + (err.message || String(err)),
                    });
                } finally {
                    setIsClearing(false);
                }
            }
        );
    };

    useEffect(() => {
        const fetchSettings = async () => {
            try {
                const data = await getAdminSettings();
                if (data) {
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
                        console.log("[Auto-Reset Settings Page] Reactivating expired API keys automatically.");
                        await saveAdminSettings({ ...data, apiKeys: updatedKeys });
                        apiKeysList = updatedKeys;
                    }

                    setSettings(prev => ({ 
                        ...prev, 
                        ...data,
                        apiKeys: apiKeysList,
                        weeksGanjil78: sanitizeWeeks(data.weeksGanjil78, DEFAULT_GANJIL_78),
                        weeksGenap78: sanitizeWeeks(data.weeksGenap78, DEFAULT_GENAP_78),
                        weeksGanjil9: sanitizeWeeks(data.weeksGanjil9, DEFAULT_GANJIL_9),
                        weeksGenap9: sanitizeWeeks(data.weeksGenap9, DEFAULT_GENAP_9),
                        weekLabelsGanjil78: sanitizeLabels(data.weekLabelsGanjil78),
                        weekLabelsGenap78: sanitizeLabels(data.weekLabelsGenap78),
                        weekLabelsGanjil9: sanitizeLabels(data.weekLabelsGanjil9),
                        weekLabelsGenap9: sanitizeLabels(data.weekLabelsGenap9),
                    }));
                    setApiKeys(apiKeysList);
                }
            } catch (error) {
                console.error("Gagal memuat pengaturan:", error);
            } finally {
                setLoading(false);
            }
        };
        fetchSettings();
    }, []);

    const loadOrphanScan = async () => {
        setScanningOrphans(true);
        try {
            const summary = await scanOrphanedData();
            setOrphanSummary(summary);
        } catch (err) {
            console.error("Gagal memindai data yatim:", err);
        } finally {
            setScanningOrphans(false);
        }
    };

    const loadBackupData = async (interval: 'daily' | 'monthly' = settings.autoBackupInterval || 'monthly') => {
        setLoadingBackups(true);
        try {
            const [bList, pSummary, oSummary] = await Promise.all([
                getBackups(),
                getArchivablePeriods(interval),
                scanOrphanedData(),
            ]);
            setBackups(bList);
            setArchivablePeriods(pSummary);
            setOrphanSummary(oSummary);
        } catch (err: any) {
            console.error("Gagal memuat data backup:", err);
        } finally {
            setLoadingBackups(false);
        }
    };

    useEffect(() => {
        if (mainTab === 'db') {
            loadBackupData(settings.autoBackupInterval || 'monthly');
        }
    }, [mainTab, settings.autoBackupInterval]);

    useEffect(() => {
        const checkAutoBackup = async () => {
            if (mainTab === 'db' && settings.autoBackupEnabled && !isProcessingBackup) {
                try {
                    const interval = settings.autoBackupInterval || 'monthly';
                    const summaries = await getArchivablePeriods(interval);
                    
                    const now = new Date();
                    const currentKey = getPeriodKey(now.getTime(), interval);
                    const restoredSet = new Set(settings.restoredPeriods || []);
                    // Skip periods that admin explicitly restored so auto-backup never wipes restored data
                    const pastSummaries = summaries.filter(
                        s => s.periodKey < currentKey && s.recordsCount > 0 && !restoredSet.has(`${interval}_${s.periodKey}`) && !restoredSet.has(s.periodKey)
                    );
                    
                    if (pastSummaries.length > 0) {
                        setIsProcessingBackup(true);
                        const targetKeys = pastSummaries.map(s => s.periodKey);
                        const result = await runArchivingProcedure(interval, targetKeys, (current, total, text) => {
                            setBackupProgress({ current, total, text: text || 'Menjalankan backup otomatis...' });
                        });
                        if (result.success && result.backupsCreated > 0) {
                            setBackupMessage({
                                type: 'success',
                                text: `[Backup Otomatis] Berhasil mencadangkan secara otomatis ${result.backupsCreated} periode masa lampau (${result.archivedRecordsCount} data berpindah ke arsip).`
                            });
                            await loadBackupData(interval);
                            if (onDataChanged) onDataChanged();
                        }
                    }
                } catch (err) {
                    console.error("Auto-backup failed:", err);
                } finally {
                    setIsProcessingBackup(false);
                    setBackupProgress(null);
                }
            }
        };
        checkAutoBackup();
    }, [mainTab, settings.autoBackupEnabled]);

    const handleRunManualArchive = async (periodKey: string) => {
        if (!showConfirm || isProcessingBackup) return;
        const interval = settings.autoBackupInterval || 'monthly';
        showConfirm(
            '📂 Cadangkan & Kosongkan Data',
            `Apakah Anda yakin ingin mencadangkan seluruh data periode "${periodKey}" ke tabel arsip, dan mengosongkan tabel aktif periode tersebut? Jika arsip periode ini sudah ada sebelumnya, data akan digabung secara aman tanpa menimpa data lama.`,
            async () => {
                setLoadingBackups(true);
                setIsProcessingBackup(true);
                setBackupProgress({ current: 0, total: 100, text: `Menyiapkan pengarsipan periode ${periodKey}...` });
                setBackupMessage(null);
                try {
                    const result = await runArchivingProcedure(interval, [periodKey], (current, total, text) => {
                        setBackupProgress({ current, total, text: text || `Mengarsipkan periode ${periodKey}...` });
                    });
                    if (result.success) {
                        // Remove from restoredPeriods since admin explicitly archived this period again
                        const nextRestored = (settings.restoredPeriods || []).filter(
                            p => p !== periodKey && p !== `${interval}_${periodKey}` && !p.startsWith(`daily_${periodKey}-`)
                        );
                        setSettings(prev => ({ ...prev, restoredPeriods: nextRestored }));
                        await saveAdminSettings({ restoredPeriods: nextRestored });

                        setBackupMessage({
                            type: 'success',
                            text: `Berhasil memindahkan ${result.archivedRecordsCount} data periode ${periodKey} dari database aktif ke arsip cadangan!`
                        });
                        await loadBackupData(interval);
                        if (onDataChanged) onDataChanged();
                    }
                } catch (err: any) {
                    setBackupMessage({
                        type: 'error',
                        text: 'Gagal melakukan pengarsipan: ' + (err.message || String(err))
                    });
                } finally {
                    setLoadingBackups(false);
                    setIsProcessingBackup(false);
                    setBackupProgress(null);
                }
            }
        );
    };

    const handleRestoreBackup = async (backup: BackupItem) => {
        if (!showConfirm || isProcessingBackup) return;
        showConfirm(
            '🔄 Pindahkan Arsip ke Database Aktif',
            `Apakah Anda yakin ingin memindahkan seluruh ${backup.recordsCount} data dari arsip periode "${backup.key}" kembali ke database aktif? Setelah berhasil dipulihkan tanpa error, data akan beralih penuh ke database aktif dan arsip periode ini dihapus dari galeri cadangan.`,
            async () => {
                setLoadingBackups(true);
                setIsProcessingBackup(true);
                setBackupProgress({ current: 0, total: backup.recordsCount || 100, text: `Memulai pemindahan arsip ${backup.key} ke database aktif...` });
                setBackupMessage(null);
                try {
                    const result = await restoreBackup(backup.dataJson, (current, total, text) => {
                        setBackupProgress({ current, total, text: text || `Memindahkan ${current} / ${total} data...` });
                    });
                    if (result.success) {
                        // Mark this period as restored so auto-backup won't immediately re-archive it
                        const periodTag = `${backup.type}_${backup.key}`;
                        const existingRestored = settings.restoredPeriods || [];
                        if (!existingRestored.includes(periodTag) || !existingRestored.includes(backup.key)) {
                            const updatedRestored = Array.from(new Set([...existingRestored, periodTag, backup.key]));
                            setSettings(prev => ({ ...prev, restoredPeriods: updatedRestored }));
                            await saveAdminSettings({ restoredPeriods: updatedRestored });
                        }

                        // Only remove the archive document after 100% of records were safely restored
                        let archiveCleared = false;
                        if (result.failedCount === 0 && backup.id) {
                            setBackupProgress({
                                current: backup.recordsCount || 100,
                                total: backup.recordsCount || 100,
                                text: `Menyelesaikan pemindahan arsip ${backup.key}...`
                            });
                            await deleteBackup(backup.id);
                            archiveCleared = true;
                        }

                        const breakdownStr = Object.entries(result.breakdown)
                            .map(([col, cnt]) => `${col.toUpperCase()}: ${cnt}`)
                            .join(', ');
                        const statusNote = result.failedCount > 0
                            ? ` (${result.failedCount} gagal — arsip tetap dipertahankan demi keamanan)`
                            : archiveCleared
                                ? ' dan arsip telah dialihkan dari galeri cadangan'
                                : '';

                        setBackupMessage({
                            type: 'success',
                            text: `Berhasil memindahkan ${result.restoredCount} data ke database aktif${statusNote}${breakdownStr ? ` — ${breakdownStr}` : ''}!`
                        });
                        await loadBackupData(settings.autoBackupInterval || 'monthly');
                        if (onDataChanged) onDataChanged();
                        if (onSave) onSave();
                    }
                } catch (err: any) {
                    setBackupMessage({
                        type: 'error',
                        text: 'Gagal memindahkan arsip: ' + (err.message || String(err))
                    });
                } finally {
                    setLoadingBackups(false);
                    setIsProcessingBackup(false);
                    setBackupProgress(null);
                }
            }
        );
    };

    const handleRestoreAllBackups = async () => {
        if (!showConfirm || isProcessingBackup || backups.length === 0) return;
        const totalRecords = backups.reduce((sum, b) => sum + b.recordsCount, 0);
        showConfirm(
            '🔄 Pindahkan Semua Arsip ke Database Aktif',
            `Apakah Anda yakin ingin memindahkan SEMUA ${backups.length} arsip (total ~${totalRecords} data) kembali ke database aktif sekaligus? Setelah seluruh data berhasil dipulihkan tanpa error, semua arsip akan beralih ke database aktif dan galeri arsip akan dikosongkan.`,
            async () => {
                setLoadingBackups(true);
                setIsProcessingBackup(true);
                setBackupProgress({ current: 0, total: totalRecords || 100, text: 'Menggabungkan semua arsip untuk dipindahkan ke database aktif...' });
                setBackupMessage(null);
                try {
                    const combinedRecords: any[] = [];
                    const periodTags: string[] = [];
                    const backupIdsToRemove: string[] = [];
                    for (const b of backups) {
                        periodTags.push(`${b.type}_${b.key}`, b.key);
                        if (b.id) backupIdsToRemove.push(b.id);
                        try {
                            const parsed = JSON.parse(b.dataJson);
                            if (Array.isArray(parsed)) {
                                combinedRecords.push(...parsed);
                            }
                        } catch (e) {
                            console.warn(`Gagal membaca arsip ${b.key}:`, e);
                        }
                    }

                    const result = await restoreBackup(JSON.stringify(combinedRecords), (current, total, text) => {
                        setBackupProgress({ current, total, text: text || `Memindahkan ${current} / ${total} data...` });
                    });

                    if (result.success) {
                        const mergedRestored = Array.from(new Set([...(settings.restoredPeriods || []), ...periodTags]));
                        setSettings(prev => ({ ...prev, restoredPeriods: mergedRestored }));
                        await saveAdminSettings({ restoredPeriods: mergedRestored });

                        // Only remove all archive docs after 100% of records were safely written to active DB
                        let archivesCleared = false;
                        if (result.failedCount === 0 && backupIdsToRemove.length > 0) {
                            setBackupProgress({
                                current: result.restoredCount || 100,
                                total: result.restoredCount || 100,
                                text: 'Mengosongkan galeri arsip setelah seluruh data beralih ke database aktif...'
                            });
                            await deleteBackup(backupIdsToRemove.join(','));
                            archivesCleared = true;
                        }

                        const breakdownStr = Object.entries(result.breakdown)
                            .map(([col, cnt]) => `${col.toUpperCase()}: ${cnt}`)
                            .join(', ');
                        const statusNote = result.failedCount > 0
                            ? ` (${result.failedCount} gagal — arsip tetap dipertahankan demi keamanan)`
                            : archivesCleared
                                ? ' dan galeri arsip telah dikosongkan'
                                : '';

                        setBackupMessage({
                            type: 'success',
                            text: `Berhasil memindahkan seluruh arsip (${result.restoredCount} data unik) ke database aktif${statusNote}${breakdownStr ? ` — ${breakdownStr}` : ''}!`
                        });
                        await loadBackupData(settings.autoBackupInterval || 'monthly');
                        if (onDataChanged) onDataChanged();
                        if (onSave) onSave();
                    }
                } catch (err: any) {
                    setBackupMessage({
                        type: 'error',
                        text: 'Gagal memindahkan seluruh arsip: ' + (err.message || String(err))
                    });
                } finally {
                    setLoadingBackups(false);
                    setIsProcessingBackup(false);
                    setBackupProgress(null);
                }
            }
        );
    };

    const handleDownloadBackupJson = (backup: BackupItem) => {
        try {
            const blob = new Blob([backup.dataJson], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `backup_${backup.type}_${backup.key}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        } catch (err: any) {
            setBackupMessage({ type: 'error', text: 'Gagal mengunduh file JSON: ' + err.message });
        }
    };

    const handleDeleteBackup = async (backupId: string, periodKey: string) => {
        if (!showConfirm || isProcessingBackup) return;
        showConfirm(
            '❌ Hapus Arsip Cadangan Permanen',
            `Apakah Anda yakin ingin menghapus arsip cadangan periode "${periodKey}" secara PERMANEN dari Firestore? Tindakan ini tidak dapat diurungkan dan data pada arsip ini akan hilang jika belum diunduh.`,
            async () => {
                setLoadingBackups(true);
                setIsProcessingBackup(true);
                setBackupMessage(null);
                try {
                    const result = await deleteBackup(backupId);
                    if (result.success) {
                        setBackupMessage({
                            type: 'success',
                            text: `Arsip cadangan periode ${periodKey} berhasil dihapus permanen.`
                        });
                        await loadBackupData(settings.autoBackupInterval || 'monthly');
                    }
                } catch (err: any) {
                    setBackupMessage({
                        type: 'error',
                        text: 'Gagal menghapus arsip: ' + (err.message || String(err))
                    });
                } finally {
                    setLoadingBackups(false);
                    setIsProcessingBackup(false);
                }
            }
        );
    };

    const handleRecoverOrphanedData = async () => {
        if (!showConfirm || isProcessingBackup || !orphanSummary || orphanSummary.totalOrphanDocs === 0) return;

        const targetParts: string[] = [];
        if (orphanSummary.missingTpCount > 0) targetParts.push(`${orphanSummary.missingTpCount} induk TP`);
        if (orphanSummary.missingAtpCount > 0) targetParts.push(`${orphanSummary.missingAtpCount} ATP`);
        if (orphanSummary.missingProtaCount > 0) targetParts.push(`${orphanSummary.missingProtaCount} PROTA`);

        const linkedParts: string[] = [];
        if (orphanSummary.orphanRpmCount > 0) linkedParts.push(`${orphanSummary.orphanRpmCount} RPM`);
        if (orphanSummary.orphanProsemCount > 0) linkedParts.push(`${orphanSummary.orphanProsemCount} PROSEM`);
        if (orphanSummary.orphanAtpCount > 0) linkedParts.push(`${orphanSummary.orphanAtpCount} ATP`);
        if (orphanSummary.orphanProtaCount > 0) linkedParts.push(`${orphanSummary.orphanProtaCount} PROTA`);

        const linkedNote = linkedParts.length > 0
            ? ` agar ${linkedParts.join(', ')} yang tersimpan di database kembali terhubung dan tampil`
            : ' dari data RPM/PROSEM yang sudah tersimpan sehingga menu ATP, PROTA, RPE, PROSEM, dan KKTP langsung terbuka dan terisi';

        showConfirm(
            '🛠️ Pulihkan Perangkat TP, ATP & PROTA',
            `Sistem akan merekonstruksi ${targetParts.join(', ')}${linkedNote}. Data yang sudah ada tidak akan ditimpa. Lanjutkan?`,
            async () => {
                setLoadingBackups(true);
                setIsProcessingBackup(true);
                setBackupProgress({
                    current: 0,
                    total: orphanSummary.missingTpCount + orphanSummary.missingAtpCount + orphanSummary.missingProtaCount || 100,
                    text: 'Memulai pemulihan perangkat TP, ATP & PROTA...'
                });
                setBackupMessage(null);
                try {
                    const result = await recoverOrphanedData((current, total, text) => {
                        setBackupProgress({ current, total, text: text || `Memulihkan ${current} / ${total} perangkat...` });
                    });

                    if (result.success) {
                        if (result.affectedPeriodKeys.length > 0) {
                            const mergedRestored = Array.from(
                                new Set([...(settings.restoredPeriods || []), ...result.affectedPeriodKeys])
                            );
                            setSettings(prev => ({ ...prev, restoredPeriods: mergedRestored }));
                            await saveAdminSettings({ restoredPeriods: mergedRestored });
                        }

                        const createdStr = [
                            result.recoveredTpCount > 0 ? `${result.recoveredTpCount} TP` : '',
                            result.recoveredAtpCount > 0 ? `${result.recoveredAtpCount} ATP` : '',
                            result.recoveredProtaCount > 0 ? `${result.recoveredProtaCount} PROTA` : '',
                        ].filter(Boolean).join(', ');

                        const reconnectedStr = [
                            result.linkedRpmCount > 0 ? `${result.linkedRpmCount} RPM` : '',
                            result.linkedProsemCount > 0 ? `${result.linkedProsemCount} PROSEM` : '',
                            result.linkedAtpCount > 0 ? `${result.linkedAtpCount} ATP` : '',
                            result.linkedProtaCount > 0 ? `${result.linkedProtaCount} PROTA` : '',
                        ].filter(Boolean).join(', ');

                        const failedNote = result.failedCount > 0 ? ` (${result.failedCount} gagal)` : '';

                        setBackupMessage({
                            type: 'success',
                            text: `Pemulihan selesai! Berhasil membangun kembali ${createdStr}${failedNote}${reconnectedStr ? ` dan menghubungkan ${reconnectedStr}` : ''}.`
                        });
                        setShowOrphanDetail(false);
                        await loadBackupData(settings.autoBackupInterval || 'monthly');
                        if (onDataChanged) onDataChanged();
                        if (onSave) onSave();
                    }
                } catch (err: any) {
                    setBackupMessage({
                        type: 'error',
                        text: 'Gagal memulihkan perangkat: ' + (err.message || String(err))
                    });
                } finally {
                    setLoadingBackups(false);
                    setIsProcessingBackup(false);
                    setBackupProgress(null);
                }
            }
        );
    };

    const handleSave = async () => {
        setSaving(true);
        setMessage(null);
        try {
            await saveAdminSettings({ ...settings, apiKeys });
            setMessage({ type: 'success', text: 'Pengaturan berhasil disimpan!' });
            if (onSave) {
                try {
                    onSave();
                } catch (err) {
                    console.error("Error in onSave callback:", err);
                }
            }
        } catch (error: any) {
            setMessage({ type: 'error', text: 'Gagal menyimpan: ' + (error?.message || String(error)) });
        } finally {
            setSaving(false);
        }
    };

    const addSubject = () => {
        if (newSubject.trim() && !settings.mataPelajaran.includes(newSubject.trim())) {
            setSettings(prev => ({
                ...prev,
                mataPelajaran: [...prev.mataPelajaran, newSubject.trim()]
            }));
            setNewSubject('');
        }
    };

    const removeSubject = (subject: string) => {
        setSettings(prev => ({
            ...prev,
            mataPelajaran: prev.mataPelajaran.filter(s => s !== subject)
        }));
    };

    const handleAddApiKey = () => {
        if (!newKeyValue.trim()) return;
        const newItem: ApiKeyItem = {
            id: 'key_' + Math.random().toString(36).substr(2, 9),
            name: newKeyName.trim() || `API Key Cadangan ${apiKeys.length + 1}`,
            key: newKeyValue.trim(),
            status: 'Aktif'
        };
        const updated = [...apiKeys, newItem];
        setApiKeys(updated);
        setSettings(prev => ({ ...prev, apiKeys: updated }));
        setNewKeyName('');
        setNewKeyValue('');
    };

    const handleDeleteApiKey = (id: string) => {
        if (!window.confirm('Apakah Anda yakin ingin menghapus API Key ini dari pool?')) return;
        const updated = apiKeys.filter(k => k.id !== id);
        setApiKeys(updated);
        setSettings(prev => ({ ...prev, apiKeys: updated }));
    };

    const handleToggleApiKeyStatus = (id: string, newStatus: 'Aktif' | 'Limit Tercapai' | 'Error') => {
        const updated = apiKeys.map(k => {
            if (k.id === id) {
                if (newStatus === 'Aktif') {
                    const { errorMessage, ...rest } = k;
                    return { ...rest, status: newStatus };
                }
                return { ...k, status: newStatus };
            }
            return k;
        });
        setApiKeys(updated);
        setSettings(prev => ({ ...prev, apiKeys: updated }));
    };

    const toggleKeyVisibility = (id: string) => {
        setVisibleKeys(prev => ({ ...prev, [id]: !prev[id] }));
    };

    const formatLastUsed = (timestamp?: number) => {
        if (!timestamp) return '-';
        const diff = Date.now() - timestamp;
        if (diff < 60000) return 'Baru saja';
        const minutes = Math.floor(diff / 60000);
        if (minutes < 60) return `${minutes} menit yang lalu`;
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours} jam yang lalu`;
        return new Date(timestamp).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' });
    };

    const toggleWeekSelection = (gradeGroup: '78' | '9', semester: 'Ganjil' | 'Genap', month: string, weekNum: number) => {
        setSettings(prev => {
            const key = gradeGroup === '78' 
                ? (semester === 'Ganjil' ? 'weeksGanjil78' : 'weeksGenap78')
                : (semester === 'Ganjil' ? 'weeksGanjil9' : 'weeksGenap9');
            
            const currentWeeks = prev[key] || {};
            const currentVal = currentWeeks[month];
            
            let currentList: number[] = [];
            if (Array.isArray(currentVal)) {
                currentList = [...currentVal];
            } else if (typeof currentVal === 'number') {
                currentList = Array.from({ length: currentVal }, (_, i) => i + 1);
            } else {
                const defaultsMap = {
                    '78-Ganjil': DEFAULT_GANJIL_78,
                    '78-Genap': DEFAULT_GENAP_78,
                    '9-Ganjil': DEFAULT_GANJIL_9,
                    '9-Genap': DEFAULT_GENAP_9
                };
                const lookupKey = `${gradeGroup}-${semester}` as keyof typeof defaultsMap;
                currentList = (defaultsMap[lookupKey] as any)[month] || [1, 2, 3, 4];
            }
            
            let newList: number[];
            if (currentList.includes(weekNum)) {
                newList = currentList.filter(w => w !== weekNum);
            } else {
                newList = [...currentList, weekNum].sort((a, b) => a - b);
            }
            
            return {
                ...prev,
                [key]: {
                    ...currentWeeks,
                    [month]: newList
                }
            };
        });
    };

    const handleWeekLabelChange = (gradeGroup: '78' | '9', semester: 'Ganjil' | 'Genap', month: string, weekNum: number, value: string) => {
        setSettings(prev => {
            const key = gradeGroup === '78' 
                ? (semester === 'Ganjil' ? 'weekLabelsGanjil78' : 'weekLabelsGenap78')
                : (semester === 'Ganjil' ? 'weekLabelsGanjil9' : 'weekLabelsGenap9');
            
            const currentLabels = prev[key] || {};
            const monthLabels = currentLabels[month] || {};
            
            return {
                ...prev,
                [key]: {
                    ...currentLabels,
                    [month]: {
                        ...monthLabels,
                        [weekNum]: value
                    }
                }
            };
        });
    };

    const getDefaultInactiveLabel = (semester: 'Ganjil' | 'Genap', month: string, weekNum: number): string => {
        const map = semester === 'Ganjil' ? DEFAULT_INACTIVE_LABELS_GANJIL_78 : DEFAULT_INACTIVE_LABELS_GENAP_78;
        return (map[month] && map[month][String(weekNum)]) || '';
    };

    if (loading) {
        return <div className="p-8 text-center text-slate-600">Memuat pengaturan...</div>;
    }

    return (
        <div className="max-w-7xl mx-auto space-y-6">
            {/* Header & Main Navigation Tabs */}
            <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-2 sm:p-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <button
                        type="button"
                        onClick={() => setMainTab('umum')}
                        className={`py-3 px-4 rounded-lg font-bold text-xs sm:text-sm transition-all flex items-center justify-center gap-2 ${
                            mainTab === 'umum'
                                ? 'bg-teal-600 text-white shadow-md'
                                : 'bg-slate-50 text-slate-700 hover:bg-slate-100 hover:text-slate-900 border border-slate-200/60'
                        }`}
                    >
                        <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5m0 0h4m-4 0V11m0 0h4m-4 0H9m4 0V7m0 0h4m-4 0H9" />
                        </svg>
                        <span>Data Umum</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setMainTab('mapel')}
                        className={`py-3 px-4 rounded-lg font-bold text-xs sm:text-sm transition-all flex items-center justify-center gap-2 ${
                            mainTab === 'mapel'
                                ? 'bg-teal-600 text-white shadow-md'
                                : 'bg-slate-50 text-slate-700 hover:bg-slate-100 hover:text-slate-900 border border-slate-200/60'
                        }`}
                    >
                        <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.246 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
                        </svg>
                        <span>Manajemen Mapel</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setMainTab('minggu')}
                        className={`py-3 px-4 rounded-lg font-bold text-xs sm:text-sm transition-all flex items-center justify-center gap-2 ${
                            mainTab === 'minggu'
                                ? 'bg-teal-600 text-white shadow-md'
                                : 'bg-slate-50 text-slate-700 hover:bg-slate-100 hover:text-slate-900 border border-slate-200/60'
                        }`}
                    >
                        <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                        <span>Minggu Efektif</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setMainTab('api')}
                        className={`py-3 px-4 rounded-lg font-bold text-xs sm:text-sm transition-all flex items-center justify-center gap-2 ${
                            mainTab === 'api'
                                ? 'bg-teal-600 text-white shadow-md'
                                : 'bg-slate-50 text-slate-700 hover:bg-slate-100 hover:text-slate-900 border border-slate-200/60'
                        }`}
                    >
                        <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
                        </svg>
                        <span>Pool Gemini API</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => setMainTab('db')}
                        className={`py-3 px-4 rounded-lg font-bold text-xs sm:text-sm transition-all flex items-center justify-center gap-2 col-span-2 sm:col-span-1 ${
                            mainTab === 'db'
                                ? 'bg-teal-600 text-white shadow-md'
                                : 'bg-slate-50 text-slate-700 hover:bg-slate-100 hover:text-slate-900 border border-slate-200/60'
                        }`}
                    >
                        <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4" />
                        </svg>
                        <span>Manajemen Database</span>
                    </button>
                </div>
            </div>

            {/* Tab 1: Data Umum */}
            {mainTab === 'umum' && (
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-6">
                    <h2 className="text-xl font-bold text-slate-800 mb-6 border-b pb-2">Konfigurasi Data Umum</h2>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-6">
                        <div>
                            <label className="block text-sm font-semibold text-slate-700 mb-2">Nama Aplikasi</label>
                            <input 
                                type="text"
                                value={settings.namaAplikasi || 'Asisten Guru (AGRU)'}
                                onChange={(e) => setSettings({...settings, namaAplikasi: e.target.value})}
                                className="w-full border border-slate-300 rounded-md p-2.5 focus:ring-teal-500 focus:border-teal-500"
                            />
                        </div>
                        <div>
                            <label className="block text-sm font-semibold text-slate-700 mb-2">Tahun Pelajaran</label>
                            <input 
                                type="text"
                                value={settings.tahunPelajaran}
                                onChange={(e) => setSettings({...settings, tahunPelajaran: e.target.value})}
                                className="w-full border border-slate-300 rounded-md p-2.5 focus:ring-teal-500 focus:border-teal-500"
                            />
                        </div>
                        <div>
                            <label className="block text-sm font-semibold text-slate-700 mb-2">Nama Kepala Madrasah</label>
                            <input 
                                type="text"
                                value={settings.kepalaMadrasah}
                                onChange={(e) => setSettings({...settings, kepalaMadrasah: e.target.value})}
                                className="w-full border border-slate-300 rounded-md p-2.5 focus:ring-teal-500 focus:border-teal-500"
                            />
                        </div>
                        <div>
                            <label className="block text-sm font-semibold text-slate-700 mb-2">NIP Kepala Madrasah</label>
                            <input 
                                type="text"
                                value={settings.nipKepalaMadrasah}
                                onChange={(e) => setSettings({...settings, nipKepalaMadrasah: e.target.value})}
                                className="w-full border border-slate-300 rounded-md p-2.5 focus:ring-teal-500 focus:border-teal-500"
                            />
                        </div>
                    </div>
                </div>
            )}

            {/* Tab 2: Manajemen Mapel */}
            {mainTab === 'mapel' && (
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-6">
                    <h2 className="text-xl font-bold text-slate-800 mb-6 border-b pb-2">Manajemen Mata Pelajaran</h2>
                    <div className="mb-6 flex flex-col sm:flex-row gap-3 sm:gap-4">
                        <input 
                            type="text"
                            value={newSubject}
                            onChange={(e) => setNewSubject(e.target.value)}
                            placeholder="Nama mata pelajaran baru..."
                            className="w-full sm:flex-1 border border-slate-300 rounded-md p-2.5 focus:ring-teal-500 focus:border-teal-500"
                            onKeyPress={(e) => e.key === 'Enter' && addSubject()}
                        />
                        <button 
                            onClick={addSubject}
                            className="bg-teal-600 text-white w-full sm:w-auto px-6 py-2.5 rounded-md font-semibold hover:bg-teal-700 transition"
                        >
                            Tambah Mapel
                        </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                        {settings.mataPelajaran.map(subject => (
                            <div key={subject} className="flex justify-between items-center bg-slate-50 border border-slate-200 p-3 rounded-md">
                                <span className="text-sm font-medium text-slate-700 truncate mr-2">{subject}</span>
                                <button 
                                    onClick={() => removeSubject(subject)}
                                    className="text-red-500 hover:text-red-700 p-1"
                                    title="Hapus Mapel"
                                >
                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12"></path></svg>
                                </button>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Tab 3: Minggu Efektif */}
            {mainTab === 'minggu' && (
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-6">
                    <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center border-b pb-4 mb-6 gap-4">
                        <div>
                            <h2 className="text-xl font-bold text-slate-800">Manajemen Minggu Efektif (RPE)</h2>
                            <p className="text-sm text-slate-500 mt-1">Sesuaikan jumlah minggu efektif per bulan untuk masing-masing tingkatan kelas.</p>
                        </div>
                        {/* Grade Selector Tabs */}
                        <div className="flex bg-slate-100 p-1 rounded-md border border-slate-200">
                            <button
                                type="button"
                                onClick={() => setWeeksTab('78')}
                                className={`px-4 py-1.5 text-sm font-semibold rounded-md transition ${weeksTab === '78' ? 'bg-teal-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-800'}`}
                            >
                                Kelas 7 & 8
                            </button>
                            <button
                                type="button"
                                onClick={() => setWeeksTab('9')}
                                className={`px-4 py-1.5 text-sm font-semibold rounded-md transition ${weeksTab === '9' ? 'bg-teal-600 text-white shadow-sm' : 'text-slate-600 hover:text-slate-800'}`}
                            >
                                Kelas 9
                            </button>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
                        {/* Semester Ganjil Column */}
                        <div>
                            <div className="flex justify-between items-center bg-teal-50 border border-teal-100 px-4 py-3 rounded-lg mb-4">
                                <h3 className="font-bold text-teal-900">Semester Ganjil</h3>
                                <span className="text-xs font-semibold bg-teal-600 text-white px-2.5 py-1 rounded-full">
                                    Total: {['Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'].reduce((sum, m) => {
                                        const weeksObj = weeksTab === '78' ? (settings.weeksGanjil78 || {}) : (settings.weeksGanjil9 || {});
                                        const defaultVal = weeksTab === '78' ? DEFAULT_GANJIL_78[m as keyof typeof DEFAULT_GANJIL_78] : DEFAULT_GANJIL_9[m as keyof typeof DEFAULT_GANJIL_9];
                                        const arr = getSelectedWeeks(weeksObj, m, defaultVal);
                                        return sum + arr.length;
                                    }, 0)} Minggu
                                </span>
                            </div>
                            <div className="space-y-3.5">
                                {['Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'].map(m => {
                                    const weeksObj = weeksTab === '78' ? (settings.weeksGanjil78 || {}) : (settings.weeksGanjil9 || {});
                                    const defaultVal = weeksTab === '78' ? DEFAULT_GANJIL_78[m as keyof typeof DEFAULT_GANJIL_78] : DEFAULT_GANJIL_9[m as keyof typeof DEFAULT_GANJIL_9];
                                    const activeWeeks = getSelectedWeeks(weeksObj, m, defaultVal);
                                    const maxWeeks = MONTH_MAX_WEEKS[m] || 5;
                                    const weekNumbers = Array.from({ length: maxWeeks }, (_, i) => i + 1);
                                    const inactiveWeeks = weekNumbers.filter(w => !activeWeeks.includes(w));
                                    
                                    return (
                                        <div key={m} className="flex flex-col bg-slate-50 border border-slate-200 p-4 rounded-lg hover:border-slate-300 transition shadow-sm gap-3">
                                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                                <div>
                                                    <span className="font-bold text-slate-800 text-base">{m}</span>
                                                    <span className="text-xs text-slate-500 block">Semester Ganjil ({activeWeeks.length} minggu efektif)</span>
                                                </div>
                                                <div className="flex items-center gap-1.5 bg-white p-1.5 rounded-lg border border-slate-200 shadow-sm self-start sm:self-auto">
                                                    {weekNumbers.map(weekNum => {
                                                        const isSelected = activeWeeks.includes(weekNum);
                                                        return (
                                                            <button
                                                                key={weekNum}
                                                                type="button"
                                                                onClick={() => toggleWeekSelection(weeksTab, 'Ganjil', m, weekNum)}
                                                                className={`w-8 h-8 rounded font-bold text-sm transition-all flex items-center justify-center active:scale-90 select-none ${
                                                                    isSelected 
                                                                        ? 'bg-teal-600 text-white shadow-sm' 
                                                                        : 'bg-slate-50 text-slate-400 border border-slate-200 hover:border-slate-300 hover:bg-slate-100'
                                                                }`}
                                                                title={`Minggu ke-${weekNum}`}
                                                            >
                                                                {weekNum}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                            {inactiveWeeks.length > 0 && (
                                                <div className="border-t border-slate-200/60 pt-2.5 flex flex-wrap gap-x-4 gap-y-2 text-xs items-center">
                                                    <span className="text-slate-500 font-medium">Kode Tidak Efektif:</span>
                                                    <div className="flex flex-wrap gap-2">
                                                        {inactiveWeeks.map(w => {
                                                            const labelKey = weeksTab === '78' ? 'weekLabelsGanjil78' : 'weekLabelsGanjil9';
                                                            const currentLabels = settings[labelKey] || {};
                                                            const monthLabels = currentLabels[m] || {};
                                                            const labelVal = monthLabels[w] || '';
                                                            return (
                                                                <div key={w} className="flex items-center gap-1">
                                                                    <span className="text-slate-600 font-semibold bg-slate-200/50 px-1 py-0.5 rounded">M{w}</span>
                                                                    <input 
                                                                        type="text"
                                                                        value={labelVal}
                                                                        onChange={(e) => handleWeekLabelChange(weeksTab, 'Ganjil', m, w, e.target.value)}
                                                                        placeholder={getDefaultInactiveLabel('Ganjil', m, w) || 'Kode'}
                                                                        className="w-16 px-1.5 py-0.5 border border-slate-300 rounded text-center font-bold text-xs uppercase text-teal-700 bg-white focus:outline-none focus:ring-1 focus:ring-teal-500"
                                                                    />
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Semester Genap Column */}
                        <div>
                            <div className="flex justify-between items-center bg-teal-50 border border-teal-100 px-4 py-3 rounded-lg mb-4">
                                <h3 className="font-bold text-teal-900">Semester Genap</h3>
                                <span className="text-xs font-semibold bg-teal-600 text-white px-2.5 py-1 rounded-full">
                                    Total: {['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni'].reduce((sum, m) => {
                                        const weeksObj = weeksTab === '78' ? (settings.weeksGenap78 || {}) : (settings.weeksGenap9 || {});
                                        const defaultVal = weeksTab === '78' ? DEFAULT_GENAP_78[m as keyof typeof DEFAULT_GENAP_78] : DEFAULT_GENAP_9[m as keyof typeof DEFAULT_GENAP_9];
                                        const arr = getSelectedWeeks(weeksObj, m, defaultVal);
                                        return sum + arr.length;
                                    }, 0)} Minggu
                                </span>
                            </div>
                            <div className="space-y-3.5">
                                {['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni'].map(m => {
                                    const weeksObj = weeksTab === '78' ? (settings.weeksGenap78 || {}) : (settings.weeksGenap9 || {});
                                    const defaultVal = weeksTab === '78' ? DEFAULT_GENAP_78[m as keyof typeof DEFAULT_GENAP_78] : DEFAULT_GENAP_9[m as keyof typeof DEFAULT_GENAP_9];
                                    const activeWeeks = getSelectedWeeks(weeksObj, m, defaultVal);
                                    const maxWeeks = MONTH_MAX_WEEKS[m] || 5;
                                    const weekNumbers = Array.from({ length: maxWeeks }, (_, i) => i + 1);
                                    const inactiveWeeks = weekNumbers.filter(w => !activeWeeks.includes(w));
                                    
                                    return (
                                        <div key={m} className="flex flex-col bg-slate-50 border border-slate-200 p-4 rounded-lg hover:border-slate-300 transition shadow-sm gap-3">
                                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                                <div>
                                                    <span className="font-bold text-slate-800 text-base">{m}</span>
                                                    <span className="text-xs text-slate-500 block">Semester Genap ({activeWeeks.length} minggu efektif)</span>
                                                </div>
                                                <div className="flex items-center gap-1.5 bg-white p-1.5 rounded-lg border border-slate-200 shadow-sm self-start sm:self-auto">
                                                    {weekNumbers.map(weekNum => {
                                                        const isSelected = activeWeeks.includes(weekNum);
                                                        return (
                                                            <button
                                                                key={weekNum}
                                                                type="button"
                                                                onClick={() => toggleWeekSelection(weeksTab, 'Genap', m, weekNum)}
                                                                className={`w-8 h-8 rounded font-bold text-sm transition-all flex items-center justify-center active:scale-90 select-none ${
                                                                    isSelected 
                                                                        ? 'bg-teal-600 text-white shadow-sm' 
                                                                        : 'bg-slate-50 text-slate-400 border border-slate-200 hover:border-slate-300 hover:bg-slate-100'
                                                                }`}
                                                                title={`Minggu ke-${weekNum}`}
                                                            >
                                                                {weekNum}
                                                            </button>
                                                        );
                                                    })}
                                                </div>
                                            </div>
                                            {inactiveWeeks.length > 0 && (
                                                <div className="border-t border-slate-200/60 pt-2.5 flex flex-wrap gap-x-4 gap-y-2 text-xs items-center">
                                                    <span className="text-slate-500 font-medium">Kode Tidak Efektif:</span>
                                                    <div className="flex flex-wrap gap-2">
                                                        {inactiveWeeks.map(w => {
                                                            const labelKey = weeksTab === '78' ? 'weekLabelsGenap78' : 'weekLabelsGenap9';
                                                            const currentLabels = settings[labelKey] || {};
                                                            const monthLabels = currentLabels[m] || {};
                                                            const labelVal = monthLabels[w] || '';
                                                            return (
                                                                <div key={w} className="flex items-center gap-1">
                                                                    <span className="text-slate-600 font-semibold bg-slate-200/50 px-1 py-0.5 rounded">M{w}</span>
                                                                    <input 
                                                                        type="text"
                                                                        value={labelVal}
                                                                        onChange={(e) => handleWeekLabelChange(weeksTab, 'Genap', m, w, e.target.value)}
                                                                        placeholder={getDefaultInactiveLabel('Genap', m, w) || 'Kode'}
                                                                        className="w-16 px-1.5 py-0.5 border border-slate-300 rounded text-center font-bold text-xs uppercase text-teal-700 bg-white focus:outline-none focus:ring-1 focus:ring-teal-500"
                                                                    />
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    </div>
                    
                    {/* Recommendation indicator */}
                    <div className="mt-6 p-4 rounded-lg border bg-amber-50 border-amber-200 text-amber-800 text-sm">
                        {weeksTab === '78' ? (
                            <span>💡 <strong>Rekomendasi Kelas 7 & 8:</strong> Standar total minggu efektif berkisar antara <strong>18 - 20 minggu</strong> per semester (total 36 - 40 minggu setahun).</span>
                        ) : (
                            <span>💡 <strong>Rekomendasi Kelas 9:</strong> Standar total minggu efektif berkisar antara <strong>16 - 17 minggu</strong> per semester (total 32 - 34 minggu setahun).</span>
                        )}
                    </div>
                </div>
            )}

            {/* Tab 4: Pool Gemini API */}
            {mainTab === 'api' && (
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-6 space-y-6">
                    <div className="border-b pb-4">
                        <h2 className="text-xl font-bold text-slate-800">Konfigurasi & Pool Gemini API</h2>
                        <p className="text-sm text-slate-500 mt-1">
                            Atur API Key utama dan ketersediaan API Key cadangan. Sistem akan memutar penggunaan key secara otomatis jika salah satu key cadangan mendeteksi batas limit harian tercapai. <strong>Key yang Limit/Error akan otomatis diaktifkan kembali setelah 24 jam.</strong>
                        </p>
                    </div>

                    <div className="bg-blue-50 border border-blue-200 text-blue-800 rounded-lg p-4 text-sm flex gap-3">
                        <span className="text-lg">⚙️</span>
                        <div>
                            <strong className="block mb-0.5">Sistem Rotasi & Reaktivasi API Key Otomatis Aktif</strong>
                            Saat proses men-generate modul ajar atau perangkat ajar, apabila API Key yang sedang digunakan menyentuh batas limit harian (<code className="bg-blue-100 px-1 rounded text-xs font-mono">Quota Exceeded / 429</code>), sistem akan otomatis memperbarui statusnya menjadi <span className="font-semibold text-amber-700">"Limit Tercapai"</span> di database dan memindahkan pemrosesan ke API Key cadangan berikutnya yang berstatus <span className="font-semibold text-green-700">"Aktif"</span> secara real-time. <strong>Setiap key yang Limit/Error akan otomatis di-reset menjadi "Aktif" kembali oleh sistem tepat 24 jam setelah kejadian error terakhir.</strong>
                        </div>
                    </div>

                    {/* Primary API Key */}
                    <div>
                        <label className="block text-sm font-semibold text-slate-700 mb-2">Gemini API Key Utama (Default Fallback)</label>
                        <input 
                            type="password"
                            value={settings.geminiApiKey}
                            onChange={(e) => setSettings({...settings, geminiApiKey: e.target.value})}
                            placeholder="AIzaSy..."
                            className="w-full border border-slate-300 rounded-md p-2.5 focus:ring-teal-500 focus:border-teal-500 font-mono text-sm"
                        />
                        <p className="mt-2 text-sm text-slate-500">
                            API Key default yang digunakan sebagai prioritas terakhir apabila pool API Key cadangan kosong atau seluruhnya tidak aktif.
                        </p>
                    </div>

                    <div className="border-t pt-6 space-y-4">
                        <h3 className="font-bold text-slate-800 text-lg">Pool API Key Cadangan</h3>
                        
                        {/* Add Key Form */}
                        <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-3">
                            <span className="text-sm font-semibold text-slate-700 block">Tambah API Key Baru ke Pool</span>
                            <div className="flex flex-col md:flex-row gap-3">
                                <input 
                                    type="text"
                                    value={newKeyName}
                                    onChange={(e) => setNewKeyName(e.target.value)}
                                    placeholder="Nama/Label Key (misal: Akun Cadangan B)"
                                    className="flex-1 border border-slate-300 rounded-md p-2 text-sm focus:ring-teal-500 focus:border-teal-500"
                                />
                                <input 
                                    type="text"
                                    value={newKeyValue}
                                    onChange={(e) => setNewKeyValue(e.target.value)}
                                    placeholder="API Key (AIzaSy...)"
                                    className="flex-1 border border-slate-300 rounded-md p-2 text-sm focus:ring-teal-500 focus:border-teal-500 font-mono"
                                />
                                <button
                                    type="button"
                                    onClick={handleAddApiKey}
                                    disabled={!newKeyValue.trim()}
                                    className="bg-teal-600 hover:bg-teal-700 text-white font-semibold text-sm px-5 py-2 rounded-md transition disabled:opacity-50"
                                >
                                    + Tambahkan ke Pool
                                </button>
                            </div>
                        </div>

                        {/* Keys Table */}
                        {apiKeys.length === 0 ? (
                            <div className="text-center py-8 text-slate-400 text-sm border border-dashed border-slate-200 rounded-lg font-medium">
                                Belum ada API Key cadangan dalam pool. Silakan tambahkan kunci di atas untuk mengaktifkan fitur rotasi otomatis.
                            </div>
                        ) : (
                            <div className="overflow-x-auto border border-slate-200 rounded-lg shadow-sm">
                                <table className="w-full text-left border-collapse text-sm">
                                    <thead>
                                        <tr className="bg-slate-100 border-b border-slate-200 text-slate-700 font-semibold">
                                            <th className="p-3">Nama / Label</th>
                                            <th className="p-3">API Key</th>
                                            <th className="p-3">Status</th>
                                            <th className="p-3">Terakhir Digunakan</th>
                                            <th className="p-3">Keterangan / Error</th>
                                            <th className="p-3 text-center">Aksi</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-200 text-slate-700">
                                        {apiKeys.map((k) => {
                                            const isVisible = visibleKeys[k.id];
                                            return (
                                                <tr key={k.id} className="hover:bg-slate-50 transition">
                                                    <td className="p-3 font-medium text-slate-800">{k.name}</td>
                                                    <td className="p-3 font-mono text-xs">
                                                        <div className="flex items-center gap-2">
                                                            <span>
                                                                {isVisible 
                                                                    ? k.key 
                                                                    : `${k.key.substring(0, 8)}...${k.key.substring(k.key.length - 4)}`}
                                                            </span>
                                                            <button
                                                                type="button"
                                                                onClick={() => toggleKeyVisibility(k.id)}
                                                                className="text-slate-400 hover:text-slate-600 transition"
                                                                title={isVisible ? "Sembunyikan" : "Tampilkan"}
                                                            >
                                                                {isVisible ? (
                                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l18 18"></path></svg>
                                                                ) : (
                                                                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"></path></svg>
                                                                )}
                                                            </button>
                                                        </div>
                                                    </td>
                                                    <td className="p-3">
                                                        <div className="flex flex-col gap-1">
                                                            <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border w-fit ${
                                                                k.status === 'Aktif' 
                                                                    ? 'bg-green-100 text-green-800 border-green-200' 
                                                                    : k.status === 'Limit Tercapai'
                                                                        ? 'bg-amber-100 text-amber-800 border-amber-200'
                                                                        : 'bg-red-100 text-red-800 border-red-200'
                                                            }`}>
                                                                {k.status}
                                                            </span>
                                                            {k.status !== 'Aktif' && k.lastUsed && (
                                                                <span className="text-[10px] text-slate-500 font-medium">
                                                                    Auto-reset: {new Date(k.lastUsed + 24 * 60 * 60 * 1000).toLocaleString('id-ID', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' })}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </td>
                                                    <td className="p-3 text-xs text-slate-500 font-medium">{formatLastUsed(k.lastUsed)}</td>
                                                    <td className="p-3 text-xs text-slate-500 max-w-xs truncate" title={k.errorMessage || ''}>
                                                        {k.errorMessage || '-'}
                                                    </td>
                                                    <td className="p-3 text-center">
                                                        <div className="flex items-center justify-center gap-2">
                                                            {k.status !== 'Aktif' && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => handleToggleApiKeyStatus(k.id, 'Aktif')}
                                                                    className="text-xs bg-green-600 hover:bg-green-700 text-white px-2.5 py-1 rounded font-semibold transition"
                                                                    title="Reset status menjadi Aktif"
                                                                >
                                                                    Aktifkan Kembali
                                                                </button>
                                                            )}
                                                            <button
                                                                type="button"
                                                                onClick={() => handleDeleteApiKey(k.id)}
                                                                className="text-red-500 hover:text-red-700 p-1.5 hover:bg-red-50 rounded-md transition"
                                                                title="Hapus Key"
                                                            >
                                                                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Tab 5: Manajemen Database */}
            {mainTab === 'db' && (
                <div className="bg-white rounded-lg shadow-sm border border-slate-200 p-6 space-y-6">
                    <div className="border-b pb-4 flex items-center gap-3">
                        <div className="p-2.5 bg-teal-100 rounded-xl text-teal-800">
                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s-8-1.79-8-4" />
                            </svg>
                        </div>
                        <div>
                            <h2 className="text-xl font-bold text-slate-800">Manajemen Database & Backup (JSON)</h2>
                            <p className="text-sm text-slate-500 mt-0.5">Pusat kontrol ekspor, impor cadangan JSON, serta pengosongan database.</p>
                        </div>
                    </div>

                    {clearStatusMessage && (
                        <div className={`p-4 rounded-xl flex items-center justify-between ${clearStatusMessage.type === 'success' ? 'bg-emerald-50 border border-emerald-200 text-emerald-800' : 'bg-red-50 border border-red-200 text-red-800'}`}>
                            <span className="font-medium text-sm">{clearStatusMessage.text}</span>
                            <button onClick={() => setClearStatusMessage(null)} className="text-xs font-bold underline">Tutup</button>
                        </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        {/* Card 1: Import JSON */}
                        <div className="bg-slate-50 p-5 rounded-xl border border-slate-200 flex flex-col justify-between hover:shadow-md transition">
                            <div>
                                <div className="flex items-center gap-3 mb-3">
                                    <div className="p-2.5 bg-teal-600 text-white rounded-lg">
                                        <UploadIcon className="w-5 h-5" />
                                    </div>
                                    <h3 className="text-lg font-bold text-slate-800">Impor Data JSON</h3>
                                </div>
                                <p className="text-xs text-slate-600 leading-relaxed mb-4">
                                    Unggah file JSON cadangan untuk memulihkan atau memasukkan data TP, ATP, Prota, KKTP, Prosem, RPM, serta Pengaturan Admin.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={onOpenImportModal}
                                className="w-full py-2.5 px-4 bg-teal-600 hover:bg-teal-700 text-white font-semibold rounded-lg text-sm shadow-sm transition flex items-center justify-center gap-2"
                            >
                                <UploadIcon className="w-4 h-4 text-white" />
                                <span>Buka Impor JSON</span>
                            </button>
                        </div>

                        {/* Card 2: Export JSON */}
                        <div className="bg-slate-50 p-5 rounded-xl border border-slate-200 flex flex-col justify-between hover:shadow-md transition">
                            <div>
                                <div className="flex items-center gap-3 mb-3">
                                    <div className="p-2.5 bg-slate-700 text-white rounded-lg">
                                        <DownloadIcon className="w-5 h-5" />
                                    </div>
                                    <h3 className="text-lg font-bold text-slate-800">Ekspor Full Backup JSON</h3>
                                </div>
                                <p className="text-xs text-slate-600 leading-relaxed mb-4">
                                    Unduh seluruh isi database aplikasi (TP, ATP, Prota, KKTP, Prosem, RPM, dan Pengaturan Admin) ke dalam file `.json`.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={onOpenExportModal}
                                className="w-full py-2.5 px-4 bg-slate-800 hover:bg-slate-900 text-white font-semibold rounded-lg text-sm shadow-sm transition flex items-center justify-center gap-2"
                            >
                                <DownloadIcon className="w-4 h-4 text-white" />
                                <span>Buka Ekspor JSON</span>
                            </button>
                        </div>

                        {/* Card 3: Delete Database */}
                        <div className="bg-red-50/70 p-5 rounded-xl border border-red-200 flex flex-col justify-between hover:shadow-md transition">
                            <div>
                                <div className="flex items-center gap-3 mb-3">
                                    <div className="p-2.5 bg-red-600 text-white rounded-lg">
                                        <TrashIcon className="w-5 h-5" />
                                    </div>
                                    <h3 className="text-lg font-bold text-red-900">Kosongkan Database</h3>
                                </div>
                                <p className="text-xs text-red-700 leading-relaxed mb-4">
                                    Menghapus SELURUH data perangkat ajar dan perizinan. Menjadikan aplikasi bersih dan siap diimpor.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={handleClearDatabaseClick}
                                disabled={isClearing}
                                className="w-full py-2.5 px-4 bg-red-600 hover:bg-red-700 disabled:bg-red-300 text-white font-semibold rounded-lg text-sm shadow-sm transition flex items-center justify-center gap-2"
                            >
                                {isClearing ? (
                                    <>
                                        <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                                        <span>Menghapus Database...</span>
                                    </>
                                ) : (
                                    <>
                                        <TrashIcon className="w-4 h-4 text-white" />
                                        <span>Hapus Seluruh Database</span>
                                    </>
                                )}
                            </button>
                        </div>
                    </div>

                    {/* SECTION: Pemulihan Perangkat TP, ATP & PROTA */}
                    {orphanSummary && orphanSummary.totalOrphanDocs > 0 ? (
                        <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-5 space-y-4">
                            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                                <div className="space-y-1">
                                    <div className="flex items-center gap-2">
                                        <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                                        <h3 className="text-sm font-bold text-amber-950">
                                            Pemulihan Perangkat Hilang ({[
                                                orphanSummary.missingTpCount > 0 ? `${orphanSummary.missingTpCount} TP` : '',
                                                orphanSummary.missingAtpCount > 0 ? `${orphanSummary.missingAtpCount} ATP` : '',
                                                orphanSummary.missingProtaCount > 0 ? `${orphanSummary.missingProtaCount} PROTA` : '',
                                            ].filter(Boolean).join(', ')})
                                        </h3>
                                    </div>
                                    <p className="text-xs text-amber-900/80 leading-relaxed">
                                        Sistem mendeteksi perangkat yang belum lengkap (seperti ATP/PROTA yang masih kosong/terkunci meski RPM atau PROSEM sudah tersimpan). Sistem dapat merekonstruksi{' '}
                                        <strong>
                                            {[
                                                orphanSummary.missingTpCount > 0 ? `${orphanSummary.missingTpCount} induk TP` : '',
                                                orphanSummary.missingAtpCount > 0 ? `${orphanSummary.missingAtpCount} ATP` : '',
                                                orphanSummary.missingProtaCount > 0 ? `${orphanSummary.missingProtaCount} PROTA` : '',
                                            ].filter(Boolean).join(', ')}
                                        </strong>{' '}
                                        secara otomatis dari data RPM &amp; PROSEM tersimpan tanpa menimpa data yang sudah ada.
                                    </p>
                                </div>
                                <div className="flex items-center gap-2 shrink-0">
                                    <button
                                        type="button"
                                        disabled={isProcessingBackup || scanningOrphans}
                                        onClick={() => setShowOrphanDetail(prev => !prev)}
                                        className="px-3 py-2 bg-white hover:bg-amber-100/60 text-amber-900 font-semibold rounded-lg text-xs border border-amber-300 transition"
                                    >
                                        {showOrphanDetail ? 'Tutup Rincian' : `Rincian (${orphanSummary.bySubject.length} Mapel)`}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={isProcessingBackup || scanningOrphans}
                                        onClick={handleRecoverOrphanedData}
                                        className="px-4 py-2 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold rounded-lg text-xs shadow-sm transition whitespace-nowrap"
                                    >
                                        Pulihkan Sekarang
                                    </button>
                                </div>
                            </div>

                            {showOrphanDetail && orphanSummary.bySubject.length > 0 && (
                                <div className="border-t border-amber-200/80 pt-3">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                                        {orphanSummary.bySubject.map(item => (
                                            <div
                                                key={item.subject}
                                                className="bg-white border border-amber-200/70 rounded-lg px-3 py-2 flex items-center justify-between gap-2 text-xs"
                                            >
                                                <span className="font-semibold text-slate-700 truncate" title={item.subject}>
                                                    {item.subject}
                                                </span>
                                                <span className="text-[11px] text-teal-700 font-semibold whitespace-nowrap shrink-0">
                                                    {[
                                                        item.missingTpCount > 0 ? `+${item.missingTpCount} TP` : '',
                                                        item.missingAtpCount > 0 ? `+${item.missingAtpCount} ATP` : '',
                                                        item.missingProtaCount > 0 ? `+${item.missingProtaCount} PROTA` : '',
                                                    ].filter(Boolean).join(', ')}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    ) : orphanSummary ? (
                        <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <div className="flex items-center gap-2 text-xs text-slate-600">
                                <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0"></span>
                                <span>
                                    <strong className="text-slate-700">Integritas Relasi Data:</strong> Seluruh perangkat ajar (TP, ATP, PROTA, PROSEM, RPM) sudah terhubung lengkap.
                                </span>
                            </div>
                            <button
                                type="button"
                                disabled={isProcessingBackup || scanningOrphans}
                                onClick={loadOrphanScan}
                                className="text-xs font-semibold text-teal-700 hover:text-teal-800 disabled:opacity-50 self-start sm:self-auto whitespace-nowrap"
                            >
                                {scanningOrphans ? 'Memindai...' : 'Pindai Ulang'}
                            </button>
                        </div>
                    ) : null}

                    {/* SECTION: Backup Otomatis & Pembersihan Berkala */}
                    <div className="border-t border-slate-200 pt-6 mt-6 space-y-6">
                        <div className="flex items-center gap-2">
                            <div className="w-1.5 h-6 bg-teal-500 rounded"></div>
                            <h3 className="text-lg font-bold text-slate-800">Sistem Backup Otomatis & Pengarsipan Berkala</h3>
                        </div>

                        {backupMessage && (
                            <div className={`p-4 rounded-xl flex items-center justify-between ${backupMessage.type === 'success' ? 'bg-emerald-50 border border-emerald-200 text-emerald-800' : 'bg-red-50 border border-red-200 text-red-800'}`}>
                                <span className="font-medium text-sm">{backupMessage.text}</span>
                                <button onClick={() => setBackupMessage(null)} className="text-xs font-bold underline">Tutup</button>
                            </div>
                        )}

                        <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-4">
                            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                                <div>
                                    <h4 className="font-bold text-slate-800 text-sm">Status Backup Otomatis & Pengosongan Berkala</h4>
                                    <p className="text-xs text-slate-500 leading-relaxed mt-0.5">
                                        Ketika diaktifkan, data masa lampau (sebelum hari/bulan ini) akan otomatis dibackup ke Firestore arsip dan dikosongkan dari tabel aktif agar database selalu ringan.
                                    </p>
                                </div>
                                <div className="flex items-center gap-3">
                                    {/* On/Off Toggle */}
                                    <label className="relative inline-flex items-center cursor-pointer">
                                        <input 
                                            type="checkbox" 
                                            checked={!!settings.autoBackupEnabled}
                                            onChange={(e) => setSettings({ ...settings, autoBackupEnabled: e.target.checked })}
                                            className="sr-only peer"
                                        />
                                        <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-teal-600"></div>
                                        <span className="ml-2 text-sm font-semibold text-slate-700">
                                            {settings.autoBackupEnabled ? 'Aktif (On)' : 'Nonaktif (Off)'}
                                        </span>
                                    </label>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 border-t border-slate-200 pt-4">
                                <div>
                                    <label className="block text-xs font-bold text-slate-700 mb-1.5">Kelompokkan Cadangan Tiap:</label>
                                    <select
                                        value={settings.autoBackupInterval || 'monthly'}
                                        onChange={(e) => {
                                            const val = e.target.value as 'daily' | 'monthly';
                                            setSettings({ ...settings, autoBackupInterval: val });
                                        }}
                                        className="w-full text-sm border border-slate-300 rounded-lg p-2 focus:ring-teal-500 focus:border-teal-500 bg-white font-medium"
                                    >
                                        <option value="monthly">📅 Bulanan (Sangat Direkomendasikan)</option>
                                        <option value="daily">📆 Harian</option>
                                    </select>
                                </div>
                                <div className="flex items-end">
                                    <p className="text-xs text-slate-500 leading-relaxed italic">
                                        *Simpan perubahan pengaturan dengan menekan tombol <strong>Simpan Semua Pengaturan</strong> di bagian bawah halaman.
                                    </p>
                                </div>
                            </div>
                        </div>

                        {backupProgress && (
                            <div className="p-4 rounded-xl bg-teal-50 border border-teal-200 space-y-2">
                                <div className="flex items-center justify-between text-xs font-semibold text-teal-800">
                                    <span className="flex items-center gap-2">
                                        <span className="w-3.5 h-3.5 border-2 border-teal-600 border-t-transparent rounded-full animate-spin inline-block"></span>
                                        {backupProgress.text}
                                    </span>
                                    <span>
                                        {backupProgress.total > 0
                                            ? `${Math.min(100, Math.round((backupProgress.current / backupProgress.total) * 100))}%`
                                            : ''}
                                    </span>
                                </div>
                                <div className="w-full bg-teal-200/70 rounded-full h-2 overflow-hidden">
                                    <div
                                        className="bg-teal-600 h-2 rounded-full transition-all duration-300"
                                        style={{
                                            width: `${backupProgress.total > 0 ? Math.min(100, Math.max(5, Math.round((backupProgress.current / backupProgress.total) * 100))) : 20}%`
                                        }}
                                    />
                                </div>
                            </div>
                        )}

                        {/* SUBSECTION: Database Aktif Berdasarkan Rentang Waktu */}
                        <div className="space-y-3">
                            <div>
                                <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                                    <span>📊 Distribusi Data Database Aktif</span>
                                    {loadingBackups && <span className="text-xs font-normal text-slate-400 animate-pulse">(Memuat...)</span>}
                                </h4>
                                <p className="text-xs text-slate-500">
                                    Berikut adalah rekap data aktif yang saat ini membebani database utama Anda. Anda bisa mencadangkan & mengosongkannya secara manual per rentang waktu.
                                </p>
                            </div>

                            <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
                                {archivablePeriods.length === 0 ? (
                                    <div className="p-6 text-center text-slate-400 text-sm">
                                        Tidak ada data yang terdeteksi di database aktif.
                                    </div>
                                ) : (
                                    <div className="overflow-x-auto">
                                        <table className="w-full text-left text-xs border-collapse">
                                            <thead>
                                                <tr className="bg-slate-50 text-slate-600 border-b border-slate-200 font-bold">
                                                    <th className="p-3">Periode Waktu</th>
                                                    <th className="p-3">Jumlah Record Aktif</th>
                                                    <th className="p-3">Rincian Koleksi</th>
                                                    <th className="p-3 text-right">Tindakan Mandiri</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100">
                                                {archivablePeriods.map((item) => {
                                                    const now = new Date();
                                                    const currentKey = getPeriodKey(now.getTime(), settings.autoBackupInterval || 'monthly');
                                                    const isCurrentPeriod = item.periodKey === currentKey;
                                                    
                                                    return (
                                                        <tr key={item.periodKey} className="hover:bg-slate-50/50">
                                                            <td className="p-3 font-semibold text-slate-700 flex items-center gap-1.5">
                                                                {isCurrentPeriod ? (
                                                                    <>
                                                                        <span>{item.periodKey}</span>
                                                                        <span className="px-1.5 py-0.5 bg-amber-100 text-amber-800 rounded text-[10px] font-bold">Periode Aktif</span>
                                                                    </>
                                                                ) : (
                                                                    <span>{item.periodKey}</span>
                                                                )}
                                                            </td>
                                                            <td className="p-3 font-bold text-slate-800">{item.recordsCount} data</td>
                                                            <td className="p-3 text-slate-500 font-medium">
                                                                {Object.entries(item.collectionBreakdown)
                                                                    .map(([col, count]) => `${col.toUpperCase()}: ${count}`)
                                                                    .join(', ')}
                                                            </td>
                                                            <td className="p-3 text-right">
                                                                <button
                                                                    type="button"
                                                                    disabled={isProcessingBackup}
                                                                    onClick={() => handleRunManualArchive(item.periodKey)}
                                                                    className="px-3 py-1.5 bg-teal-50 hover:bg-teal-100 disabled:opacity-50 disabled:cursor-not-allowed text-teal-700 font-semibold rounded-lg text-xs transition border border-teal-200"
                                                                >
                                                                    Backup & Kosongkan
                                                                </button>
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* SUBSECTION: Tabel Koleksi Arsip Cadangan */}
                        <div className="space-y-3 pt-2">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <div>
                                    <h4 className="font-bold text-slate-800 text-sm flex items-center gap-2">
                                        <span>📦 Galeri Koleksi Arsip Cadangan (Firestore)</span>
                                    </h4>
                                    <p className="text-xs text-slate-500">
                                        Semua data yang telah dibackup dan diarsipkan. Klik Import untuk memindahkan kembali data dari arsip ke database aktif tanpa duplikasi.
                                    </p>
                                </div>
                                {backups.length > 0 && (
                                    <button
                                        type="button"
                                        disabled={isProcessingBackup}
                                        onClick={handleRestoreAllBackups}
                                        className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold rounded-lg text-xs transition shadow-sm self-start sm:self-auto whitespace-nowrap"
                                    >
                                        Import Semua Arsip ({backups.length})
                                    </button>
                                )}
                            </div>

                            <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
                                {backups.length === 0 ? (
                                    <div className="p-8 text-center text-slate-400 text-sm space-y-1">
                                        <p className="font-semibold">Belum ada arsip cadangan yang disimpan.</p>
                                        <p className="text-xs text-slate-400">Gunakan tombol "Backup & Kosongkan" di atas untuk membuat arsip pertama.</p>
                                    </div>
                                ) : (
                                    <div className="overflow-x-auto">
                                        <table className="w-full text-left text-xs border-collapse">
                                            <thead>
                                                <tr className="bg-slate-50 text-slate-600 border-b border-slate-200 font-bold">
                                                    <th className="p-3">Nama Arsip</th>
                                                    <th className="p-3">Jumlah &amp; Rincian Data</th>
                                                    <th className="p-3">Waktu Pengarsipan</th>
                                                    <th className="p-3">Tipe Pemicu</th>
                                                    <th className="p-3 text-right">Aksi</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100">
                                                {backups.map((backup) => (
                                                    <tr key={backup.id} className="hover:bg-slate-50/50">
                                                        <td className="p-3 font-semibold text-slate-700 whitespace-nowrap">
                                                            Arsip {backup.type === 'daily' ? 'Harian' : 'Bulanan'} - {backup.key}
                                                        </td>
                                                        <td className="p-3">
                                                            <div className="font-bold text-slate-800">{backup.recordsCount} data</div>
                                                            {backup.collectionBreakdown && Object.keys(backup.collectionBreakdown).length > 0 && (
                                                                <div className="text-[11px] text-slate-500 mt-0.5">
                                                                    {Object.entries(backup.collectionBreakdown)
                                                                        .map(([col, count]) => `${col.toUpperCase()}: ${count}`)
                                                                        .join(', ')}
                                                                </div>
                                                            )}
                                                        </td>
                                                        <td className="p-3 text-slate-500 whitespace-nowrap">
                                                            {new Date(backup.backupAt).toLocaleString('id-ID', {
                                                                day: '2-digit',
                                                                month: '2-digit',
                                                                year: 'numeric',
                                                                hour: '2-digit',
                                                                minute: '2-digit'
                                                            })} WIB
                                                        </td>
                                                        <td className="p-3">
                                                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${backup.status === 'auto' ? 'bg-indigo-100 text-indigo-800' : 'bg-slate-100 text-slate-800'}`}>
                                                                {backup.status === 'auto' ? 'OTOMATIS' : 'MANUAL'}
                                                            </span>
                                                        </td>
                                                        <td className="p-3 text-right space-x-1.5 whitespace-nowrap">
                                                            {/* Import (Restore) Button */}
                                                            <button
                                                                type="button"
                                                                disabled={isProcessingBackup}
                                                                onClick={() => handleRestoreBackup(backup)}
                                                                className="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 disabled:cursor-not-allowed text-emerald-700 font-semibold rounded-md text-[11px] transition border border-emerald-200 inline-flex items-center gap-1"
                                                                title="Impor arsip ini kembali ke database aktif"
                                                            >
                                                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                                                                </svg>
                                                                <span>Import</span>
                                                            </button>

                                                            {/* Download JSON Button */}
                                                            <button
                                                                type="button"
                                                                disabled={isProcessingBackup}
                                                                onClick={() => handleDownloadBackupJson(backup)}
                                                                className="px-2.5 py-1.5 bg-slate-50 hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed text-slate-700 font-semibold rounded-md text-[11px] transition border border-slate-200 inline-flex items-center gap-1"
                                                                title="Unduh data arsip ini sebagai file JSON lokal"
                                                            >
                                                                <DownloadIcon className="w-3.5 h-3.5" />
                                                                <span>Unduh</span>
                                                            </button>

                                                            {/* Delete Button */}
                                                            <button
                                                                type="button"
                                                                disabled={isProcessingBackup}
                                                                onClick={() => handleDeleteBackup(backup.id || '', backup.key)}
                                                                className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 disabled:opacity-50 disabled:cursor-not-allowed text-rose-700 font-semibold rounded-md text-[11px] transition border border-rose-200 inline-flex items-center gap-1"
                                                                title="Hapus arsip ini secara permanen"
                                                            >
                                                                <TrashIcon className="w-3.5 h-3.5" />
                                                                <span>Hapus</span>
                                                            </button>
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {message && (
                <div className={`p-4 rounded-md font-medium ${message.type === 'success' ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
                    {message.text}
                </div>
            )}
            
            <div className="flex justify-end">
                <button 
                    onClick={handleSave}
                    disabled={saving}
                    className="bg-amber-500 text-white px-8 py-3 rounded-lg font-bold hover:bg-amber-600 disabled:opacity-50 transition shadow-md flex items-center"
                >
                    {saving ? (
                        <>
                            <svg className="animate-spin -ml-1 mr-3 h-5 w-5 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path></svg>
                            Menyimpan...
                        </>
                    ) : 'Simpan Semua Pengaturan'}
                </button>
            </div>
        </div>
    );
};
