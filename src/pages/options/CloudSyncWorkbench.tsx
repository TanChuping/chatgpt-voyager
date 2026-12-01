import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  type CloudSettingsDiffPreview,
  type CloudSettingsSnapshot,
  applyCloudSettingsRestore,
  exportCloudSettingsSnapshot,
  previewCloudSettingsRestore,
} from '@/core/services/CloudSettingsBackupService';
import type { DiffChangeItem, LocalTransferDetailedDiff } from '@/features/localTransfer/diff';
import { downloadJson } from '@/features/localTransfer/download';
import {
  LOCAL_SECTIONS,
  type LocalBackup,
  type LocalSection,
  canonicalJson,
} from '@/features/localTransfer/model';
import type { TranslationKey } from '@/utils/translations';

import { useLanguage } from '../../contexts/LanguageContext';
import {
  CloudDriveError,
  CloudDriveSession,
  DRIVE_API_ORIGIN_PATTERN,
  type DriveSnapshotListItem,
  type DriveUserAccount,
  OFFICIAL_CWS_EXTENSION_ID,
  getManifestOAuthStatus,
} from './cloudDriveClient';
import {
  type CloudBackupSectionSummary,
  CloudEnvelopeError,
  type SummaryShrinkageReport,
  type SupportedChatHostOrigin,
  countSummaryFavorites,
  detectSummaryShrinkage,
  summarizeBackupSections,
  summarizeLocalSectionsOnly,
  validateCompleteCloudLocalBackup,
} from './cloudEnvelope';
import {
  type CloudRecoveryEntry,
  type CloudSyncScopeState,
  acknowledgeCloudRecoveryVerification,
  buildCloudSyncScopeKey,
  buildLocalRecoveryScopeKey,
  finalizeCloudRecoverySnapshot,
  getCloudSyncScopeState,
  listCloudRecoverySnapshots,
  saveCloudRecoverySnapshot,
  updateCloudSyncScopeState,
} from './cloudRecoveryStore';
import { connectTransfer } from './transferClient';

type Stats = {
  local: number;
  incoming: number;
  duplicates: number;
  conflicts: number;
  added: number;
};

interface ChatIdentityState {
  accountFingerprint: string;
  displayHint: string | null;
  hostOrigin: SupportedChatHostOrigin;
  localSummary: Omit<CloudBackupSectionSummary, 'settings'>;
}

interface ActiveRestorePreview {
  sourceKind: 'cloud' | 'local-recovery';
  sourceLabel: string;
  sourceSnapshotId: string;
  backup: LocalBackup;
  sections: Partial<Record<LocalSection, Stats>>;
  diff: LocalTransferDetailedDiff;
  cloudSettings: CloudSettingsSnapshot | null;
  settingsPreviewByMode: {
    merge: CloudSettingsDiffPreview;
    replace: CloudSettingsDiffPreview;
  } | null;
}

const SECTION_LABEL_KEYS: Record<LocalSection, TranslationKey> = {
  folders: 'folder_title',
  favorites: 'favoritesSidebarTitle',
  textPins: 'transferPins',
  highlights: 'textHighlights',
  prompts: 'transferPrompts',
};

const DEVICE_ID_STORAGE_KEY = 'gv.cloudSync.deviceId';

function getOrCreateCloudDeviceId(): string {
  try {
    const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing && existing.trim().length >= 8 && existing.length <= 128) {
      return existing.trim();
    }
    const created = crypto.randomUUID();
    window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

function interpolate(
  template: string,
  values?: Record<string, string | number>,
): string {
  if (!values) return template;
  return template.replace(/\{(\w+)\}/g, (token, key: string) =>
    values[key] === undefined ? token : String(values[key]),
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, timeoutCode: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(timeoutCode)), ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export default function CloudSyncWorkbench() {
  const { t } = useLanguage();
  const tr = useCallback(
    (key: TranslationKey, values?: Record<string, string | number>) =>
      interpolate(t(key), values),
    [t],
  );

  const oauthStatus = useMemo(() => getManifestOAuthStatus(), []);
  const sessionRef = useRef<CloudDriveSession | null>(null);
  if (!sessionRef.current) {
    sessionRef.current = new CloudDriveSession();
  }

  const [tabs, setTabs] = useState<chrome.tabs.Tab[]>([]);
  const [selectedTabId, setSelectedTabId] = useState<number | undefined>(undefined);
  const [chatIdentity, setChatIdentity] = useState<ChatIdentityState | null>(null);
  const [loginRequired, setLoginRequired] = useState(false);

  const [driveAccount, setDriveAccount] = useState<DriveUserAccount | null>(null);
  const [hasOptionalPermissions, setHasOptionalPermissions] = useState(false);
  const [loadedScope, setScopeState] = useState<CloudSyncScopeState | null>(null);

  const [snapshotScopeKey, setSnapshotScopeKey] = useState<string | null>(null);
  const listingRequest = useRef(0);
  const [snapshots, setSnapshots] = useState<DriveSnapshotListItem[]>([]);
  const [branchHeadCount, setBranchHeadCount] = useState(0);
  const [hasMultipleBranches, setHasMultipleBranches] = useState(false);

  const recoveryRequest = useRef(0);
  const [recoveryEntries, setRecoveryEntries] = useState<CloudRecoveryEntry[]>([]);

  const [activePreview, setActivePreview] = useState<ActiveRestorePreview | null>(null);
  const [selectedSections, setSelectedSections] = useState<LocalSection[]>([]);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [replaceConfirmed, setReplaceConfirmed] = useState(false);
  const [restoreSettingsChecked, setRestoreSettingsChecked] = useState(false);

  const [pendingShrinkage, setPendingShrinkage] = useState<{
    signature: string;
    report: SummaryShrinkageReport;
  } | null>(null);

  const [busy, setBusy] = useState(false);
  const [statusText, setStatusText] = useState<string>('');
  const [statusTone, setStatusTone] = useState<'normal' | 'error'>('normal');

  const bindingGeneration = useRef(0);
  const clientRef = useRef<ReturnType<typeof connectTransfer> | null>(null);
  const boundTabIdRef = useRef<number | undefined>(undefined);
  const refreshTabsRef = useRef<
    ((preferredTabId?: number, forceReprobe?: boolean) => Promise<void>) | null
  >(null);
  const lockedRef = useRef(false);

  const formatSummaryLine = useCallback(
    (summary: Omit<CloudBackupSectionSummary, 'settings'>) =>
      tr('cloudSyncSummaryCompact', {
        folders: summary.folders.folders,
        refs: summary.folders.references,
        stars: countSummaryFavorites(summary.favorites),
        pins: summary.textPins.pins,
        highlights: summary.highlights.highlights,
        prompts: summary.prompts.items,
      }),
    [tr],
  );

  const mapErrorToMessage = useCallback(
    (error: unknown): string => {
      if (error instanceof CloudDriveError) {
        switch (error.code) {
          case 'incognito-blocked':
            return tr('cloudSyncIncognitoBlocked');
          case 'browser-unsupported':
            return tr('cloudSyncBrowserUnsupported');
          case 'oauth-unconfigured':
            return tr('cloudSyncOAuthUnconfiguredTitle');
          case 'permission-denied':
            return tr('cloudSyncErrPermissionDenied');
          case 'auth-failed':
            return [tr('cloudSyncErrAuthFailed'), error.diagnostic && `[${error.diagnostic}]`].filter(Boolean).join(' ');
          case 'session-disabled':
            return tr('cloudSyncErrAuthFailed');
          case 'revoke-unconfirmed':
            return tr('cloudSyncRevokeUnconfirmed');
          case 'revoked-cache-unconfirmed':
            return tr('cloudSyncRevokedCacheUnconfirmed');
          case 'cache-unconfirmed':
            return tr('cloudSyncCacheUnconfirmed');
          case 'removal-unconfirmed':
            return tr('cloudSyncRemovalUnconfirmed');
          case 'drive-identity-failed':
            return tr('cloudSyncErrDriveIdentity');
          case 'list-incomplete':
            return tr('cloudSyncErrListIncomplete');
          case 'upload-busy':
            return tr('cloudSyncUploadBusy');
          case 'upload-failed':
          case 'upload-verify-failed':
          case 'app-property-too-long':
            return tr('cloudSyncErrUploadFailed');
          case 'download-failed':
            return tr('cloudSyncErrDownloadFailed');
        }
      }
      if (error instanceof CloudEnvelopeError) {
        if (error.code === 'fingerprint-mismatch') return tr('transferMismatch');
        return tr('cloudSyncErrDownloadFailed');
      }
      const code = error instanceof Error ? error.message : 'invalid';
      switch (code) {
        case 'login-required':
          return tr('cloudSyncLoginRequired');
        case 'tabs-busy':
          return tr('cloudSyncTabsBusy');
        case 'account-mismatch':
          return tr('transferMismatch');
        case 'wrong-site':
          return tr('transferWrongSite');
        case 'changed':
          return tr('transferChanged');
        case 'backup':
          return tr('transferBackupFailed');
        case 'connection':
          return tr('transferOpenChat');
        case 'read':
          return tr('transferReadFailed');
        case 'folder-diverged':
          return tr('transferDiverged');
        case 'write':
          return tr('transferWriteFailed');
        case 'rollback':
          return tr('transferRollbackFailed');
        default:
          return tr('transferInvalid');
      }
    },
    [tr],
  );

  const refreshLocalRecoveryRing = useCallback(async (identity: ChatIdentityState | null) => {
    const request = ++recoveryRequest.current;
    if (!identity) {
      setRecoveryEntries([]);
      return;
    }
    const localKey = buildLocalRecoveryScopeKey(identity.accountFingerprint, identity.hostOrigin);
    try {
      const entries = await listCloudRecoverySnapshots(localKey);
      if (request === recoveryRequest.current) setRecoveryEntries(entries);
    } catch {
      if (request === recoveryRequest.current) setRecoveryEntries([]);
    }
  }, []);

  const probeConnectedTabIdentity = useCallback(
    async (port: ReturnType<typeof connectTransfer>) => {
      try {
        const exported = await port.request<{
          backup: LocalBackup;
          accountFingerprint: string;
          displayHint: string | null;
          hostOrigin: SupportedChatHostOrigin;
        }>('cloud-export');
        if (clientRef.current !== port) return null;
        const validatedLocal = validateCompleteCloudLocalBackup(exported.backup);
        const nextIdentity: ChatIdentityState = {
          accountFingerprint: exported.accountFingerprint,
          displayHint: exported.displayHint,
          hostOrigin: exported.hostOrigin,
          localSummary: summarizeLocalSectionsOnly(validatedLocal.sections),
        };
        setLoginRequired(false);
        setChatIdentity(nextIdentity);
        await refreshLocalRecoveryRing(nextIdentity);
        return nextIdentity;
      } catch (error) {
        if (clientRef.current !== port) return null;
        const code = error instanceof Error ? error.message : '';
        if (code === 'login-required') {
          setLoginRequired(true);
          setChatIdentity(null);
          setRecoveryEntries([]);
          return null;
        }
        throw error;
      }
    },
    [refreshLocalRecoveryRing],
  );

  useEffect(() => {
    let live = true;
    let scan = 0;
    let binding = false;
    let probingPort: ReturnType<typeof connectTransfer> | null = null;

    function resetTarget(requestedTabId?: number) {
      bindingGeneration.current++;
      recoveryRequest.current++;
      listingRequest.current++;
      const existing = clientRef.current;
      clientRef.current = null;
      boundTabIdRef.current = undefined;
      existing?.close();
      probingPort?.close();
      probingPort = null;
      setSelectedTabId(requestedTabId);
      setChatIdentity(null);
      setLoginRequired(false);
      setScopeState(null);
      setSnapshotScopeKey(null);
      setSnapshots([]);
      setBranchHeadCount(0);
      setHasMultipleBranches(false);
      setRecoveryEntries([]);
      setActivePreview(null);
      setPendingShrinkage(null);
      setSelectedSections([]);
      setMode('merge');
      setReplaceConfirmed(false);
      setRestoreSettingsChecked(false);
      setStatusText('');
      setStatusTone('normal');
    }

    async function refreshTabs(preferredTabId?: number, forceReprobe = false) {
      if (!forceReprobe && binding) return;
      const request = ++scan;
      if (forceReprobe) {
        binding = true;
        resetTarget(preferredTabId);
      }
      const current = () => live && request === scan;
      try {
        const openChats = (
          await chrome.tabs.query({ url: ['https://chatgpt.com/*', 'https://chat.openai.com/*'] })
        )
          .filter((x) => x.id !== undefined && !x.incognito && !x.discarded)
          .sort(
            (a, b) =>
              Number(b.url?.startsWith('https://chatgpt.com/')) -
                Number(a.url?.startsWith('https://chatgpt.com/')) ||
              (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0),
          );
        if (!current()) return;
        setTabs(openChats);
        if (!forceReprobe && clientRef.current && openChats.some((x) => x.id === boundTabIdRef.current)) {
          return;
        }
        if (!forceReprobe) resetTarget();
        binding = true;
        const candidates = preferredTabId === undefined
          ? openChats
          : openChats.filter((x) => x.id === preferredTabId);
        for (const candidate of candidates) {
          const port = connectTransfer(candidate.id!, () => {
            if (live && clientRef.current === port) {
              binding = false;
              void refreshTabs(undefined, true);
            }
          });
          probingPort = port;
          try {
            await withTimeout(port.request('ping'), 2500, 'connection');
          } catch {
            if (!current()) return;
            probingPort = null;
            port.close();
            continue;
          }
          if (!current()) return;
          probingPort = null;
          clientRef.current = port;
          boundTabIdRef.current = candidate.id;
          setSelectedTabId(candidate.id);
          await probeConnectedTabIdentity(port);
          return;
        }
        setSelectedTabId(undefined);
        if (preferredTabId !== undefined) throw new Error('connection');
      } catch (error) {
        if (current()) {
          if (!clientRef.current) setSelectedTabId(undefined);
          setStatusTone('error');
          setStatusText(mapErrorToMessage(error));
        }
      } finally {
        if (current()) binding = false;
      }
    }

    refreshTabsRef.current = refreshTabs;

    const onTabUpdated = (
      _id: number,
      change: chrome.tabs.OnUpdatedInfo,
      chat: chrome.tabs.Tab,
    ) => {
      if (
        change.status === 'complete' &&
        /^https:\/\/(chatgpt\.com|chat\.openai\.com)\//.test(chat.url ?? '')
      ) {
        void refreshTabs();
      }
    };

    void refreshTabs();
    void chrome.permissions
      ?.contains({
        permissions: ['identity'],
        origins: [DRIVE_API_ORIGIN_PATTERN],
      })
      .then((granted) => {
        if (live) setHasOptionalPermissions(Boolean(granted));
      })
      .catch(() => undefined);
    chrome.tabs.onUpdated.addListener(onTabUpdated);
    return () => {
      live = false;
      bindingGeneration.current++;
      recoveryRequest.current++;
      listingRequest.current++;
      probingPort?.close();
      refreshTabsRef.current = null;
      chrome.tabs.onUpdated.removeListener(onTabUpdated);
      sessionRef.current?.disconnectSession();
      clientRef.current?.close();
      clientRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSelectTab = (nextTabId: number) => {
    if (!lockedRef.current) void refreshTabsRef.current?.(nextTabId, true);
  };

  const cloudScopeKey = useMemo(() => {
    if (!driveAccount || !chatIdentity) return null;
    return buildCloudSyncScopeKey(
      driveAccount.permissionId,
      chatIdentity.accountFingerprint,
      chatIdentity.hostOrigin,
    );
  }, [driveAccount, chatIdentity]);

  const scopeState = loadedScope?.cloudScopeKey === cloudScopeKey ? loadedScope : null;
  const localScopeKey = chatIdentity
    ? buildLocalRecoveryScopeKey(chatIdentity.accountFingerprint, chatIdentity.hostOrigin)
    : null;
  const visibleRecoveryEntries = recoveryEntries.filter((entry) => entry.localScopeKey === localScopeKey);
  const showingCurrentListing = snapshotScopeKey === cloudScopeKey;

  const refreshCloudSnapshots = useCallback(
    async (account: DriveUserAccount, identity: ChatIdentityState) => {
      const request = ++listingRequest.current;
      const session = sessionRef.current!;
      await session.verifyCurrentDriveAccountMatches(account.permissionId);
      const listing = await session.listSnapshots({
        chatgptFingerprint: identity.accountFingerprint,
        hostOrigin: identity.hostOrigin,
      });
      if (request !== listingRequest.current) return;
      setSnapshotScopeKey(buildCloudSyncScopeKey(
        account.permissionId,
        identity.accountFingerprint,
        identity.hostOrigin,
      ));
      setSnapshots(listing.items);
      setBranchHeadCount(listing.branchHeads.length);
      setHasMultipleBranches(listing.hasMultipleBranches);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    const generation = bindingGeneration.current;
    async function syncScope() {
      if (!cloudScopeKey || !driveAccount || !chatIdentity) {
        setScopeState(null);
        setSnapshots([]);
        setBranchHeadCount(0);
        setHasMultipleBranches(false);
        return;
      }
      const existing = await getCloudSyncScopeState(cloudScopeKey);
      if (cancelled || generation !== bindingGeneration.current) return;
      const resolved: CloudSyncScopeState = existing ?? {
        cloudScopeKey,
        drivePermissionId: driveAccount.permissionId,
        chatgptFingerprint: chatIdentity.accountFingerprint,
        hostOrigin: chatIdentity.hostOrigin,
        confirmedAt: null,
        lastSyncedSnapshotId: null,
        lastSectionSummary: null,
        lastBackupAt: null,
        lastRestoreAt: null,
      };
      setScopeState(resolved);
      if (resolved.confirmedAt && sessionRef.current?.isEnabled()) {
        try {
          await refreshCloudSnapshots(driveAccount, chatIdentity);
        } catch (err) {
          if (!cancelled) {
            setStatusTone('error');
            setStatusText(mapErrorToMessage(err));
          }
        }
      } else {
        setSnapshots([]);
        setBranchHeadCount(0);
        setHasMultipleBranches(false);
      }
    }
    void syncScope().catch((error) => {
      if (!cancelled) {
        setStatusTone('error');
        setStatusText(mapErrorToMessage(error));
      }
    });
    return () => {
      cancelled = true;
      listingRequest.current++;
    };
  }, [cloudScopeKey, driveAccount, chatIdentity, mapErrorToMessage, refreshCloudSnapshots]);

  const perform = useCallback(
    async (work: () => Promise<void>, tiedToTarget = false) => {
      if (lockedRef.current) return;
      const generation = bindingGeneration.current;
      lockedRef.current = true;
      setBusy(true);
      setStatusTone('normal');
      setStatusText('');
      try {
        await work();
      } catch (error) {
        if (tiedToTarget && generation !== bindingGeneration.current) return;
        setStatusTone('error');
        setStatusText(mapErrorToMessage(error));
        if (error instanceof CloudDriveError && error.code === 'drive-identity-failed') {
          sessionRef.current?.disconnectSession();
          setDriveAccount(null);
        }
        if (error instanceof CloudDriveError && !sessionRef.current?.isEnabled()) {
          setDriveAccount(null);
          setActivePreview((previous) => previous?.sourceKind === 'cloud' ? null : previous);
          if (error.code === 'permission-denied' || error.diagnostic === 'IDENTITY_UNAVAILABLE') {
            setHasOptionalPermissions(false);
          }
        }
        const code = error instanceof Error ? error.message : '';
        if (['connection', 'changed', 'account-mismatch', 'write', 'rollback'].includes(code)) {
          setActivePreview(null);
        }
      } finally {
        lockedRef.current = false;
        setBusy(false);
      }
    },
    [mapErrorToMessage],
  );

  /**
   * Check `folders-ready` across ALL open non-incognito, non-discarded ChatGPT tabs
   * of the target origin. Fails closed if ANY tab has pending edits or fails to respond.
   */
  const assertAllOriginTabsFoldersReady = useCallback(
    async (hostOrigin: SupportedChatHostOrigin, port: ReturnType<typeof connectTransfer>) => {
      const pinnedReady = await withTimeout(port.request<boolean>('folders-ready'), 2500, 'tabs-busy');
      if (!pinnedReady) throw new Error('tabs-busy');

      const originTabs = (await chrome.tabs.query({ url: `${hostOrigin}/*` })).filter(
        (tabItem) =>
          tabItem.id !== undefined &&
          !tabItem.incognito &&
          !tabItem.discarded &&
          tabItem.id !== selectedTabId,
      );

      await Promise.all(
        originTabs.map(async (otherTab) => {
          const tempClient = connectTransfer(otherTab.id!);
          try {
            const ready = await withTimeout(
              tempClient.request<boolean>('folders-ready'),
              2500,
              'tabs-busy',
            );
            if (!ready) throw new Error('tabs-busy');
          } catch {
            throw new Error('tabs-busy');
          } finally {
            tempClient.close();
          }
        }),
      );
    },
    [selectedTabId],
  );

  const handleRecheckChatTab = () =>
    void perform(async () => {
      await refreshTabsRef.current?.(boundTabIdRef.current, true);
    });

  const handleConnectDrive = () =>
    void perform(async () => {
      if (!hasOptionalPermissions) {
        await sessionRef.current!.requestDrivePermissions();
        setHasOptionalPermissions(true);
        setStatusText(tr('cloudSyncPermissionGrantedContinue'));
        return;
      }
      const account = await sessionRef.current!.connectInteractive();
      setDriveAccount(account);
      if (clientRef.current) {
        await probeConnectedTabIdentity(clientRef.current);
      }
    });

  const handleDisconnectSession = () => {
    sessionRef.current?.disconnectSession();
    setDriveAccount(null);
    setSnapshots([]);
    setActivePreview(null);
    setStatusTone('normal');
    setStatusText(tr('cloudSyncAuthDisconnectedNotice'));
  };

  const handleClearTokenCache = () =>
    void perform(async () => {
      await sessionRef.current!.clearCachedTokens();
      setStatusTone('normal');
      setStatusText(tr('cloudSyncTokenClearedNotice'));
    });

  const handleRevokeGrant = () =>
    void perform(async () => {
      try {
        await sessionRef.current!.revokeGoogleGrant();
      } finally {
        setDriveAccount(null);
        setSnapshots([]);
        setActivePreview(null);
      }
      setStatusTone('normal');
      setStatusText(tr('cloudSyncGrantRevokedNotice'));
    });

  const handleRemovePermissions = () =>
    void perform(async () => {
      try {
        await sessionRef.current!.removeOptionalPermissions();
        setHasOptionalPermissions(false);
      } finally {
        setDriveAccount(null);
        setSnapshots([]);
        setActivePreview(null);
      }
      setStatusTone('normal');
      setStatusText(tr('cloudSyncPermissionsRemovedNotice'));
    });

  const handleConfirmPairing = () =>
    void perform(async () => {
      if (!scopeState || !driveAccount || !chatIdentity) return;
      const port = clientRef.current;
      if (!port) return;
      await sessionRef.current!.verifyCurrentDriveAccountMatches(driveAccount.permissionId);
      if (clientRef.current !== port) return;
      const nextState = await updateCloudSyncScopeState(scopeState, {
        confirmedAt: new Date().toISOString(),
      });
      if (clientRef.current !== port) return;
      setScopeState(nextState);
      await refreshCloudSnapshots(driveAccount, chatIdentity);
    }, true);

  const handleBackup = (confirmedShrinkageSignature?: string) =>
    void perform(async () => {
      if (!driveAccount || !chatIdentity || !scopeState?.confirmedAt || !cloudScopeKey) return;
      const port = clientRef.current;
      if (!port) return;
      const session = sessionRef.current!;
      await session.verifyCurrentDriveAccountMatches(driveAccount.permissionId);
      await assertAllOriginTabsFoldersReady(chatIdentity.hostOrigin, port);

      const exported = await port.request<{
        backup: LocalBackup;
        accountFingerprint: string;
        displayHint: string | null;
        hostOrigin: SupportedChatHostOrigin;
      }>('cloud-export', { expectedFingerprint: chatIdentity.accountFingerprint });

      if (exported.hostOrigin !== chatIdentity.hostOrigin) {
        throw new Error('changed');
      }

      const validatedLocal = validateCompleteCloudLocalBackup(exported.backup);
      const settingsSnapshot = await exportCloudSettingsSnapshot();
      if (clientRef.current !== port) return;
      const candidateSummary = summarizeBackupSections(validatedLocal.sections, settingsSnapshot);
      const shrinkage = detectSummaryShrinkage(scopeState.lastSectionSummary, candidateSummary);
      const signature = canonicalJson(candidateSummary);

      if (shrinkage.hasWarning && confirmedShrinkageSignature !== signature) {
        setPendingShrinkage({ signature, report: shrinkage });
        return;
      }
      setPendingShrinkage(null);

      const uploaded = await session.uploadSnapshotAppendOnly({
        cloudScopeKey,
        parentSnapshotId: scopeState.lastSyncedSnapshotId,
        deviceId: getOrCreateCloudDeviceId(),
        hostOrigin: chatIdentity.hostOrigin,
        accountFingerprint: chatIdentity.accountFingerprint,
        drivePermissionId: driveAccount.permissionId,
        backup: exported.backup,
        settings: settingsSnapshot,
      });

      // The upload receipt is already committed to its original scope.
      if (clientRef.current !== port) return;
      const updatedScope = await getCloudSyncScopeState(cloudScopeKey);
      if (clientRef.current !== port) return;
      setScopeState(updatedScope);
      setChatIdentity((prev) =>
        prev
          ? {
              ...prev,
              localSummary: summarizeLocalSectionsOnly(validatedLocal.sections),
            }
          : prev,
      );

      await refreshCloudSnapshots(driveAccount, chatIdentity);
      if (clientRef.current !== port) return;
      setStatusTone('normal');
      setStatusText(
        tr(uploaded.reconciledPrevious ? 'cloudSyncBackupReconciled' : 'cloudSyncBackupSuccess', {
          snapshotId: uploaded.snapshotId.slice(0, 8),
        }),
      );
    }, true);

  const handlePreviewCloudSnapshot = (item: DriveSnapshotListItem) =>
    void perform(async () => {
      if (!driveAccount || !chatIdentity || !scopeState?.confirmedAt) return;
      const port = clientRef.current;
      if (!port) return;
      setActivePreview(null);
      setReplaceConfirmed(false);
      setRestoreSettingsChecked(false);

      const session = sessionRef.current!;
      await session.verifyCurrentDriveAccountMatches(driveAccount.permissionId);
      const { envelope } = await session.downloadValidatedSnapshot(
        item.driveFileId,
        item.sha256Checksum,
      );

      if (envelope.hostOrigin !== chatIdentity.hostOrigin) {
        throw new Error('wrong-site');
      }
      if (envelope.accountFingerprint !== chatIdentity.accountFingerprint) {
        throw new Error('account-mismatch');
      }

      if (clientRef.current !== port) return;
      const previewRes = await port.request<{
        sections: Partial<Record<LocalSection, Stats>>;
        diff: LocalTransferDetailedDiff;
        accountFingerprint: string;
        hostOrigin: SupportedChatHostOrigin;
      }>('cloud-preview', {
        file: envelope.backup,
        expectedFingerprint: chatIdentity.accountFingerprint,
      });

      const settingsPreviews = await Promise.all([
        previewCloudSettingsRestore(envelope.settings, 'merge'),
        previewCloudSettingsRestore(envelope.settings, 'replace'),
      ]).catch(() => null);

      if (clientRef.current !== port) return;
      const availSections = LOCAL_SECTIONS.filter((sec) => previewRes.sections[sec]);
      setSelectedSections(availSections);
      setMode('merge');
      setActivePreview({
        sourceKind: 'cloud',
        sourceLabel: `${envelope.snapshotId.slice(0, 8)} (${new Date(envelope.exportedAt).toLocaleString()})`,
        sourceSnapshotId: envelope.snapshotId,
        backup: envelope.backup,
        sections: previewRes.sections,
        diff: previewRes.diff,
        cloudSettings: envelope.settings,
        settingsPreviewByMode: settingsPreviews ? {
          merge: settingsPreviews[0],
          replace: settingsPreviews[1],
        } : null,
      });
    }, true);

  const handlePreviewRecoveryEntry = (entry: CloudRecoveryEntry) =>
    void perform(async () => {
      if (!chatIdentity) return;
      const port = clientRef.current;
      if (!port) return;
      setActivePreview(null);
      setReplaceConfirmed(false);
      setRestoreSettingsChecked(false);

      const previewRes = await port.request<{
        sections: Partial<Record<LocalSection, Stats>>;
        diff: LocalTransferDetailedDiff;
        accountFingerprint: string;
        hostOrigin: SupportedChatHostOrigin;
      }>('cloud-preview', {
        file: entry.backup,
        expectedFingerprint: chatIdentity.accountFingerprint,
      });

      if (clientRef.current !== port) return;
      const previouslySelected = LOCAL_SECTIONS.filter(
        (sec) => entry.selectedSections.includes(sec) && previewRes.sections[sec],
      );
      setSelectedSections(previouslySelected);
      setMode('replace');
      setActivePreview({
        sourceKind: 'local-recovery',
        sourceLabel: `${entry.id.slice(0, 8)} (${new Date(entry.createdAt).toLocaleString()})`,
        sourceSnapshotId: `recovery:${entry.id}`,
        backup: entry.backup,
        sections: previewRes.sections,
        diff: previewRes.diff,
        cloudSettings: null,
        settingsPreviewByMode: null,
      });
    }, true);

  const selectedReplaceImpact = useMemo(() => {
    if (!activePreview) {
      return { removed: 0, modified: 0, notesCleared: 0, samples: [] as DiffChangeItem[], needsGate: false };
    }
    let removed = 0;
    let modified = 0;
    let notesCleared = 0;
    const samples: DiffChangeItem[] = [];
    let hasEmptyClear = false;

    for (const sec of selectedSections) {
      const detail = activePreview.diff.bySection[sec];
      if (detail) {
        removed += detail.removedCount;
        modified += detail.modifiedCount;
        notesCleared += detail.noteClearedCount;
        samples.push(...detail.samples);
      }
      const stat = activePreview.sections[sec];
      if (stat && stat.local > 0 && stat.incoming === 0) {
        hasEmptyClear = true;
      }
    }

    const needsGate =
      mode === 'replace' && (removed > 0 || modified > 0 || notesCleared > 0 || hasEmptyClear);

    return { removed, modified, notesCleared, samples: samples.slice(0, 24), needsGate };
  }, [activePreview, mode, selectedSections]);

  const handleApplyRestore = () =>
    void perform(async () => {
      if (!activePreview || !chatIdentity || !selectedSections.length) return;
      const port = clientRef.current;
      if (!port) return;
      const targetIsCurrent = () => clientRef.current === port;
      if (activePreview.sourceKind === 'cloud') {
        if (!driveAccount || !scopeState?.confirmedAt) return;
        await sessionRef.current!.verifyCurrentDriveAccountMatches(driveAccount.permissionId);
      }

      if (selectedSections.includes('folders')) {
        await assertAllOriginTabsFoldersReady(chatIdentity.hostOrigin, port);
      }

      const localScopeKey = buildLocalRecoveryScopeKey(
        chatIdentity.accountFingerprint,
        chatIdentity.hostOrigin,
      );
      const effectiveCloudScopeKey =
        cloudScopeKey ?? `local-only|${chatIdentity.accountFingerprint}|${chatIdentity.hostOrigin}`;

      // Mandatory pre-apply local snapshot for BOTH merge and replace!
      if (!targetIsCurrent()) return;
      const copied = await port.request<{ token: string; backup: LocalBackup }>('recovery', {
        expectedFingerprint: chatIdentity.accountFingerprint,
      });

      if (!targetIsCurrent()) return;
      const savedRecovery = await saveCloudRecoverySnapshot({
        localScopeKey,
        cloudScopeKey: effectiveCloudScopeKey,
        mode,
        sourceSnapshotId: activePreview.sourceSnapshotId,
        selectedSections: [...selectedSections],
        backup: copied.backup,
      });

      try {
        if (!targetIsCurrent()) throw new Error('changed');
        await port.request('apply', {
          mode,
          sections: selectedSections,
          token: copied.token,
          requireBackup: true,
          expectedFingerprint: chatIdentity.accountFingerprint,
        });
        await finalizeCloudRecoverySnapshot(savedRecovery.id, { ok: true });
      } catch (error) {
        const code = error instanceof Error ? error.message : 'write';
        const preWriteSafeCodes = new Set([
          'changed',
          'account-mismatch',
          'invalid',
          'folder-diverged',
          'read',
        ]);
        await finalizeCloudRecoverySnapshot(savedRecovery.id, {
          ok: false,
          failureCode: code,
          needsVerification: !preWriteSafeCodes.has(code),
        });
        if (targetIsCurrent()) {
          await refreshLocalRecoveryRing(chatIdentity);
          throw error;
        }
        return;
      }

      // Update scope baseline if restoring from a cloud snapshot.
      if (activePreview.sourceKind === 'cloud' && scopeState) {
        const replacedAllFive =
          mode === 'replace' && LOCAL_SECTIONS.every((sec) => selectedSections.includes(sec));
        const nextScope = await updateCloudSyncScopeState(scopeState, {
          lastRestoreAt: new Date().toISOString(),
          ...(replacedAllFive && activePreview.cloudSettings
            ? {
                lastSyncedSnapshotId: activePreview.sourceSnapshotId,
                lastSectionSummary: summarizeBackupSections(
                  activePreview.backup.sections as Required<LocalBackup['sections']>,
                  activePreview.cloudSettings,
                ),
              }
            : {}),
        });
        if (targetIsCurrent()) setScopeState(nextScope);
      }

      // Independent extension settings restore (never rolls back committed business data).
      if (!targetIsCurrent()) return;
      let settingsNote = tr('cloudSyncSettingsStatusSkipped');
      if (
        restoreSettingsChecked &&
        activePreview.cloudSettings &&
        activePreview.settingsPreviewByMode?.[mode].quotaOk
      ) {
        const settingsRes = await applyCloudSettingsRestore(activePreview.cloudSettings, mode, {
          expectedRevision: activePreview.settingsPreviewByMode[mode].revision,
          targetIsCurrent,
        });
        if (settingsRes.status === 'applied') {
          settingsNote = tr('cloudSyncSettingsStatusApplied', {
            written: settingsRes.writtenCount + settingsRes.removedCount,
          });
        } else if (settingsRes.status === 'noop') {
          settingsNote = tr('cloudSyncSettingsStatusNoop');
        } else if (settingsRes.status === 'partial-fallback') {
          settingsNote = tr('cloudSyncSettingsStatusFallback', {
            error: settingsRes.error ?? 'sync error',
          });
        } else {
          settingsNote = tr('cloudSyncSettingsStatusFailed', {
            error: settingsRes.error === 'changed' ? tr('transferChanged') :
                settingsRes.error === 'read' ? tr('transferReadFailed') :
                settingsRes.error ?? settingsRes.quotaReason ?? 'sync error',
          });
        }
      }

      if (!targetIsCurrent()) return;
      setActivePreview(null);
      setReplaceConfirmed(false);
      setRestoreSettingsChecked(false);

      await probeConnectedTabIdentity(port);
      if (!targetIsCurrent()) return;
      setStatusTone('normal');
      setStatusText(tr('cloudSyncRestoreSuccess', { settingsNote }));
    }, true);

  const driveUserLabel = driveAccount
    ? driveAccount.emailAddress || driveAccount.displayName || driveAccount.permissionId
    : '';
  const chatAccountLabel = chatIdentity
    ? chatIdentity.displayHint || tr('cloudSyncAccountVerifiedFallback')
    : '';
  const currentSettingsPreview = activePreview?.settingsPreviewByMode?.[mode] ?? null;
  const environmentBlocked =
    oauthStatus.inIncognito || !oauthStatus.supportedBrowser || !oauthStatus.configured;

  return (
    <main className="gv-transfer">
      <header className="gv-transfer-topbar">
        <div className="gv-transfer-brand">
          <img src="/icon-32.png" alt="" width="24" height="24" />
          <span>GPT-Voyager</span>
        </div>
        <nav className="gv-transfer-nav" aria-label="Options navigation">
          <a href="#local-transfer">{t('localTransferTitle')}</a>
          <a href="#cloud-sync" aria-current="page">
            {t('cloudSyncNavEntry')}
          </a>
        </nav>
      </header>

      <h1>{t('cloudSyncTitle')}</h1>
      <p>{t('cloudSyncSubtitle')}</p>

      {oauthStatus.inIncognito && (
        <div className="gv-cloud-alert gv-cloud-alert--danger" role="alert">
          {t('cloudSyncIncognitoBlocked')}
        </div>
      )}
      {!oauthStatus.inIncognito && !oauthStatus.supportedBrowser && (
        <div className="gv-cloud-alert gv-cloud-alert--danger" role="alert">
          {t('cloudSyncBrowserUnsupported')}
        </div>
      )}
      {!oauthStatus.inIncognito && oauthStatus.supportedBrowser && !oauthStatus.configured && (
        <div className="gv-cloud-alert gv-cloud-alert--warning" role="alert">
          <strong>{t('cloudSyncOAuthUnconfiguredTitle')}</strong>
          <p>{tr('cloudSyncOAuthUnconfiguredBody', { extensionId: oauthStatus.extensionId || 'unknown' })}</p>
        </div>
      )}
      {oauthStatus.unpackedIdMismatchWithProdClient && (
        <div className="gv-cloud-alert gv-cloud-alert--info" role="note">
          {tr('cloudSyncUnpackedIdHint', {
            extensionId: oauthStatus.extensionId,
            storeId: OFFICIAL_CWS_EXTENSION_ID,
          })}
        </div>
      )}

      {/* Connected ChatGPT Tab & Verified Identity */}
      <section>
        <div className="gv-transfer-actions" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>{t('cloudSyncTargetTabLabel')}</h2>
          <button type="button" disabled={busy} onClick={handleRecheckChatTab}>
            {t('cloudSyncRecheckTab')}
          </button>
        </div>
        {selectedTabId === undefined ? (
          <p role="status">
            {t('transferOpenChat')}{' '}
            <a href="https://chatgpt.com/" target="_blank" rel="noreferrer">
              ChatGPT ↗
            </a>
          </p>
        ) : (
          <>
            {tabs.length > 1 && (
              <div className="gv-transfer-actions">
                <select
                  aria-label={t('cloudSyncTargetTabLabel')}
                  disabled={busy}
                  value={selectedTabId}
                  onChange={(e) => void handleSelectTab(Number(e.target.value))}
                >
                  {tabs.map((tabItem) => (
                    <option key={tabItem.id} value={tabItem.id}>
                      {tabItem.title || tabItem.url || `Tab ${tabItem.id}`}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {loginRequired && (
              <div className="gv-cloud-alert gv-cloud-alert--warning" role="status">
                {t('cloudSyncLoginRequired')}
              </div>
            )}
            {chatIdentity && (
              <>
                <p>
                  {tr('cloudSyncAccountStatus', {
                    account: chatAccountLabel,
                    fingerprint: chatIdentity.accountFingerprint.slice(0, 12),
                    origin: chatIdentity.hostOrigin,
                  })}
                </p>
                <p className="gv-cloud-meta">{formatSummaryLine(chatIdentity.localSummary)}</p>
              </>
            )}
          </>
        )}
      </section>

      {/* Google Drive Auth & 4 Distinct Session/Permission Controls */}
      <section>
        <h2>{t('cloudSyncDriveSectionTitle')}</h2>
        {!driveAccount ? (
          <div className="gv-transfer-actions">
            <button
              className="gv-transfer-primary"
              disabled={busy || environmentBlocked}
              onClick={handleConnectDrive}
            >
              {t('cloudSyncConnectButton')}
            </button>
            {hasOptionalPermissions && oauthStatus.supportedBrowser && !oauthStatus.inIncognito && (
              <>
                <button disabled={busy} onClick={handleClearTokenCache}>
                  {t('cloudSyncClearTokenCache')}
                </button>
                <button disabled={busy} onClick={handleRevokeGrant}>
                  {t('cloudSyncRevokeGrant')}
                </button>
                <button disabled={busy} onClick={handleRemovePermissions}>
                  {t('cloudSyncRemovePermissions')}
                </button>
              </>
            )}
          </div>
        ) : (
          <>
            <p>{tr('cloudSyncConnectedAs', { driveUser: driveUserLabel })}</p>
            <div className="gv-transfer-actions" style={{ marginTop: 12 }}>
              <button disabled={busy} onClick={handleDisconnectSession}>
                {t('cloudSyncDisconnectSession')}
              </button>
              <button disabled={busy} onClick={handleClearTokenCache}>
                {t('cloudSyncClearTokenCache')}
              </button>
              <button disabled={busy} onClick={handleRevokeGrant}>
                {t('cloudSyncRevokeGrant')}
              </button>
              <button
                className="gv-transfer-destructive"
                disabled={busy}
                onClick={handleRemovePermissions}
              >
                {t('cloudSyncRemovePermissions')}
              </button>
            </div>
          </>
        )}

        {/* First-Use / Reinstall / Account-Switch Attribution Gate */}
        {driveAccount && chatIdentity && scopeState && !scopeState.confirmedAt && (
          <div className="gv-cloud-alert gv-cloud-alert--warning" style={{ marginTop: 16 }}>
            <strong>{t('cloudSyncBindingTitle')}</strong>
            <p>
              {tr('cloudSyncBindingBody', {
                driveUser: driveUserLabel,
                chatAccount: `${chatAccountLabel} (${chatIdentity.accountFingerprint.slice(0, 12)})`,
                origin: chatIdentity.hostOrigin,
                summary: formatSummaryLine(chatIdentity.localSummary),
              })}
            </p>
            <div className="gv-transfer-actions" style={{ marginTop: 10 }}>
              <button
                className="gv-transfer-primary"
                disabled={busy}
                onClick={handleConfirmPairing}
              >
                {t('cloudSyncBindingConfirm')}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Create Cloud Snapshot */}
      {driveAccount && chatIdentity && scopeState?.confirmedAt && (
        <section>
          <h2>{t('cloudSyncBackupSectionTitle')}</h2>
          <p>{t('cloudSyncBackupHelp')}</p>
          <div className="gv-transfer-actions" style={{ marginTop: 12 }}>
            <button
              className="gv-transfer-primary"
              disabled={busy}
              onClick={() => handleBackup()}
            >
              {t('cloudSyncBackupButton')}
            </button>
          </div>

          {pendingShrinkage && (
            <div className="gv-cloud-alert gv-cloud-alert--warning" style={{ marginTop: 14 }}>
              <strong>{t('cloudSyncShrinkageWarningTitle')}</strong>
              <p>
                {tr('cloudSyncShrinkageWarningBody', {
                  details: [
                    pendingShrinkage.report.candidateAllEmpty ? t('cloudSyncBadgeEmpty') : '',
                    pendingShrinkage.report.wipedSections.length
                      ? pendingShrinkage.report.wipedSections
                          .map((sec) => t(SECTION_LABEL_KEYS[sec]))
                          .join(', ')
                      : '',
                    pendingShrinkage.report.notesReduced ? t('cloudSyncDiffNoteCleared') : '',
                    pendingShrinkage.report.droppedItems > 0
                      ? `−${pendingShrinkage.report.droppedItems}`
                      : '',
                  ]
                    .filter(Boolean)
                    .join(' · '),
                })}
              </p>
              <div className="gv-transfer-actions" style={{ marginTop: 10 }}>
                <button
                  className="gv-transfer-destructive"
                  disabled={busy}
                  onClick={() => handleBackup(pendingShrinkage.signature)}
                >
                  {t('cloudSyncBackupConfirmShrinkage')}
                </button>
                <button disabled={busy} onClick={() => setPendingShrinkage(null)}>
                  {t('pm_cancel')}
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Cloud Snapshot History List */}
      {driveAccount && chatIdentity && scopeState?.confirmedAt && (
        <section>
          <div className="gv-transfer-actions" style={{ justifyContent: 'space-between' }}>
            <h2 style={{ margin: 0 }}>{t('cloudSyncSnapshotsSectionTitle')}</h2>
            <button
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await refreshCloudSnapshots(driveAccount, chatIdentity);
                })
              }
            >
              {t('cloudSyncRefreshSnapshots')}
            </button>
          </div>

          {showingCurrentListing && hasMultipleBranches && (
            <div className="gv-cloud-alert gv-cloud-alert--warning" style={{ marginTop: 12 }}>
              {tr('cloudSyncMultipleBranchesWarning', { count: branchHeadCount })}
            </div>
          )}

          {!showingCurrentListing || snapshots.length === 0 ? (
            <p>{t('cloudSyncSnapshotsEmpty')}</p>
          ) : (
            <div className="gv-transfer-table">
              <table>
                <thead>
                  <tr>
                    <th>{t('cloudSyncColSnapshotId')}</th>
                    <th>{t('cloudSyncColTime')}</th>
                    <th>{t('cloudSyncColSummary')}</th>
                    <th>{t('cloudSyncColAction')}</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshots.map((item) => (
                    <tr key={item.driveFileId}>
                      <th title={item.snapshotId}>
                        <code>{item.snapshotId.slice(0, 8)}</code>
                        {item.isBranchHead && (
                          <span className="gv-cloud-badge">{t('cloudSyncBadgeHead')}</span>
                        )}
                        {item.isAllEmpty && (
                          <span className="gv-cloud-badge gv-cloud-badge--warn">
                            {t('cloudSyncBadgeEmpty')}
                          </span>
                        )}
                      </th>
                      <td>
                        {item.exportedAt
                          ? new Date(item.exportedAt).toLocaleString()
                          : item.createdTime
                            ? new Date(item.createdTime).toLocaleString()
                            : '—'}
                      </td>
                      <td style={{ textAlign: 'start' }}>
                        {item.compactCounts
                          ? tr('cloudSyncSummaryCompact', {
                              folders: item.compactCounts.folders,
                              refs: item.compactCounts.references,
                              stars: item.compactCounts.favorites,
                              pins: item.compactCounts.textPins,
                              highlights: item.compactCounts.highlights,
                              prompts: item.compactCounts.prompts,
                            })
                          : `${Math.max(1, Math.round(item.sizeBytes / 1024))} KB`}
                      </td>
                      <td>
                        <button
                          disabled={busy}
                          onClick={() => handlePreviewCloudSnapshot(item)}
                        >
                          {t('cloudSyncInspectButton')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Restore Preview Panel (Cloud Snapshot OR Local Recovery Copy) */}
      {activePreview && (
        <section>
          <h2>{tr('cloudSyncPreviewHeading', { source: activePreview.sourceLabel })}</h2>

          <div className="gv-transfer-table">
            <table>
              <thead>
                <tr>
                  {(
                    [
                      'transferItems',
                      'transferLocal',
                      'transferIncoming',
                      'transferAdded',
                      'transferDuplicates',
                      'transferConflicts',
                    ] as const
                  ).map((col) => (
                    <th key={col}>{t(col)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {LOCAL_SECTIONS.map((sec) => {
                  const stat = activePreview.sections[sec];
                  if (!stat) return null;
                  return (
                    <tr key={sec}>
                      <th>
                        <label>
                          <input
                            type="checkbox"
                            checked={selectedSections.includes(sec)}
                            disabled={busy}
                            onChange={(e) => {
                              setReplaceConfirmed(false);
                              setSelectedSections((prev) =>
                                e.target.checked
                                  ? [...prev, sec]
                                  : prev.filter((item) => item !== sec),
                              );
                            }}
                          />
                          {t(SECTION_LABEL_KEYS[sec])}
                        </label>
                      </th>
                      <td>{stat.local}</td>
                      <td>{stat.incoming}</td>
                      <td>{stat.added}</td>
                      <td>{stat.duplicates}</td>
                      <td>{stat.conflicts}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {selectedSections.includes('favorites') &&
            activePreview.diff.favoriteContentConflictCount > 0 && (
              <div className="gv-cloud-alert gv-cloud-alert--warning">
                {tr('cloudSyncFavoriteConflictsWarning', {
                  count: activePreview.diff.favoriteContentConflictCount,
                })}
              </div>
            )}

          <fieldset disabled={busy}>
            <label>
              <input
                name="cloudRestoreMode"
                type="radio"
                checked={mode === 'merge'}
                onChange={() => {
                  setMode('merge');
                  setReplaceConfirmed(false);
                }}
              />
              {t('transferMerge')}
            </label>
            <label>
              <input
                name="cloudRestoreMode"
                type="radio"
                checked={mode === 'replace'}
                onChange={() => {
                  setMode('replace');
                  setReplaceConfirmed(false);
                }}
              />
              {t('transferReplace')}
            </label>
          </fieldset>
          <p>{t(mode === 'merge' ? 'transferMergeHelp' : 'transferReplaceHelp')}</p>

          {/* Detailed Replace Diff & Explicit Confirmation */}
          {mode === 'replace' && (
            <div className="gv-cloud-diff-box">
              <p style={{ marginTop: 0 }}>
                {tr('cloudSyncReplaceDiffTitle', {
                  removed: selectedReplaceImpact.removed,
                  modified: selectedReplaceImpact.modified,
                  notesCleared: selectedReplaceImpact.notesCleared,
                })}
              </p>
              {selectedReplaceImpact.samples.length > 0 && (
                <ul className="gv-cloud-diff-list">
                  {selectedReplaceImpact.samples.map((sample) => (
                    <li key={`${sample.section}:${sample.kind}:${sample.id}`}>
                      <span className="gv-cloud-badge gv-cloud-badge--warn">
                        {t(
                          sample.kind === 'removed'
                            ? 'cloudSyncDiffRemoved'
                            : sample.kind === 'note-cleared'
                              ? 'cloudSyncDiffNoteCleared'
                              : 'cloudSyncDiffModified',
                        )}
                      </span>{' '}
                      <strong>{t(SECTION_LABEL_KEYS[sample.section])}:</strong> {sample.label}
                      {sample.detail ? ` (${sample.detail})` : ''}
                    </li>
                  ))}
                </ul>
              )}
              {selectedReplaceImpact.needsGate && (
                <label className="gv-cloud-confirm-row">
                  <input
                    type="checkbox"
                    checked={replaceConfirmed}
                    disabled={busy}
                    onChange={(e) => setReplaceConfirmed(e.target.checked)}
                  />
                  <span>{t('cloudSyncReplaceConfirmCheckbox')}</span>
                </label>
              )}
            </div>
          )}

          {/* Independent Extension Settings Restore Checkbox */}
          {activePreview.cloudSettings && !currentSettingsPreview && (
            <p className="gv-cloud-meta gv-cloud-meta--danger">
              {t('pm_settings')} · {tr('transferReadFailed')}
            </p>
          )}
          {activePreview.cloudSettings && currentSettingsPreview && (
            <div className="gv-cloud-settings-box">
              <label className="gv-cloud-confirm-row">
                <input
                  type="checkbox"
                  checked={restoreSettingsChecked && currentSettingsPreview.quotaOk}
                  disabled={busy || !currentSettingsPreview.quotaOk}
                  onChange={(e) => setRestoreSettingsChecked(e.target.checked)}
                />
                <span>
                  {tr('cloudSyncSettingsCheckbox', {
                    toSet: currentSettingsPreview.toSetCount,
                    toRemove: currentSettingsPreview.toRemoveCount,
                  })}
                </span>
              </label>
              {mode === 'replace' && activePreview.cloudSettings.format === 'gpt-voyager.cloud-settings.v1' && (
                <p className="gv-cloud-meta">{t('cloudSyncLegacySettingsPresence')}</p>
              )}
              {currentSettingsPreview.skippedCustomFont && (
                <p className="gv-cloud-meta">{t('cloudSyncSettingsCustomFontSkipped')}</p>
              )}
              {!currentSettingsPreview.quotaOk && (
                <p className="gv-cloud-meta gv-cloud-meta--danger">
                  {tr('cloudSyncSettingsQuotaWarning', {
                    reason: currentSettingsPreview.quotaReason ?? 'quota',
                  })}
                </p>
              )}
            </div>
          )}

          <div className="gv-transfer-actions" style={{ marginTop: 14 }}>
            <button
              className={mode === 'replace' ? 'gv-transfer-destructive' : 'gv-transfer-primary'}
              disabled={
                busy ||
                !selectedSections.length ||
                (selectedReplaceImpact.needsGate && !replaceConfirmed)
              }
              onClick={handleApplyRestore}
            >
              {t(mode === 'merge' ? 'transferApplyMerge' : 'transferApplyReplace')}
            </button>
            <button
              disabled={busy}
              onClick={() => {
                setActivePreview(null);
                setReplaceConfirmed(false);
              }}
            >
              {t('pm_cancel')}
            </button>
          </div>
        </section>
      )}

      {/* Status Line */}
      <p
        role="status"
        aria-live="polite"
        className={statusTone === 'error' ? 'gv-cloud-status-error' : undefined}
      >
        {busy ? t('loading') : statusText}
        {!busy && statusText === tr('cloudSyncRevokeUnconfirmed') && (
          <>{' '}<a href="https://myaccount.google.com/connections" target="_blank" rel="noreferrer">Google ↗</a></>
        )}
      </p>

      {/* Local Multi-Version Pre-Restore Safety Ring */}
      {chatIdentity && (
        <section>
          <h2>{t('cloudSyncRecoverySectionTitle')}</h2>
          <p>{t('cloudSyncRecoveryHelp')}</p>

          {visibleRecoveryEntries.length === 0 ? (
            <p>{t('cloudSyncRecoveryEmpty')}</p>
          ) : (
            <div className="gv-cloud-recovery-list">
              {visibleRecoveryEntries.map((entry) => (
                <div
                  key={entry.id}
                  className={
                    entry.needsVerification
                      ? 'gv-cloud-recovery-card gv-cloud-recovery-card--alert'
                      : 'gv-cloud-recovery-card'
                  }
                >
                  <div className="gv-cloud-recovery-head">
                    <code>{entry.id.slice(0, 8)}</code>
                    <span>{new Date(entry.createdAt).toLocaleString()}</span>
                    <span className="gv-cloud-badge">
                      {t(entry.mode === 'merge' ? 'transferMerge' : 'transferReplace')}
                    </span>
                  </div>
                  {entry.needsVerification && (
                    <p className="gv-cloud-status-error">
                      {tr('cloudSyncRecoveryNeedsVerification', {
                        sections: entry.selectedSections
                          .map((sec) => t(SECTION_LABEL_KEYS[sec]))
                          .join(', '),
                      })}
                    </p>
                  )}
                  <div className="gv-transfer-actions" style={{ marginTop: 8 }}>
                    <button
                      disabled={busy}
                      onClick={() => handlePreviewRecoveryEntry(entry)}
                    >
                      {t('cloudSyncRecoveryPreviewButton')}
                    </button>
                    <button
                      disabled={busy}
                      onClick={() =>
                        downloadJson(
                          `GPT-Voyager-safety-${entry.createdAt.slice(0, 10)}-${entry.id.slice(0, 8)}.json`,
                          entry.backup,
                        )
                      }
                    >
                      {t('cloudSyncRecoveryDownloadButton')}
                    </button>
                    {entry.needsVerification && (
                      <button
                        disabled={busy}
                        onClick={() =>
                          void perform(async () => {
                            await acknowledgeCloudRecoveryVerification(entry.id);
                            await refreshLocalRecoveryRing(chatIdentity);
                          })
                        }
                      >
                        {t('cloudSyncRecoveryAckButton')}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </main>
  );
}
