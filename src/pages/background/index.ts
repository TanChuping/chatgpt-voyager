import { matchingStarSources } from '../content/timeline/starredLookup';
import { updatePlainTextRecovery } from './plainTextRecovery';
/* Background service worker for GPT-Voyager. */
import browser from 'webextension-polyfill';

import { StorageFactory } from '@/core/services/StorageService';
import { StorageKeys } from '@/core/types/common';
import { buildConversationIdFromUrl, isSameStarConversation } from '@/core/utils/conversationIdentity';
import { isFirefox } from '@/core/utils/browser';
import { canonicalJson, isTransferStarredData } from '@/features/localTransfer/model';
import { LOCAL_TRANSFER_STAR_REVISION } from '@/features/localTransfer/starRevision';
import type { ForkNode, ForkNodesData } from '@/pages/content/fork/forkTypes';
import { isTimestampEdit, queueTimestampEdits } from '@/pages/content/timestamp/timestampStore';
import type { StarredMessage, StarredMessagesData } from '@/pages/content/timeline/starredTypes';
import { getTranslation } from '@/utils/i18n';

import { appendDriveApprovalRecord } from './driveApprovalLog';
import { normalizeCustomWebsiteRegistrationDomains } from './customWebsiteDomains';
import { createSettingsSurfaceOpener } from './openSettingsSurface';
import { queueTimelineHierarchyEdit } from './timelineHierarchyEdit';

const CUSTOM_CONTENT_SCRIPT_ID = 'gv-custom-content-script';
const CUSTOM_WEBSITE_KEY = StorageKeys.PROMPT_CUSTOM_WEBSITES;
const RESPONSE_NOTIFICATION_PREFIX = 'gv-response-complete:';
const CHATGPT_HOSTS = new Set(['chatgpt.com', 'chat.openai.com']);
const recentResponseNotifications = new Map<string, number>();

interface ResponseNotificationPayload {
  completionId: string;
  conversationTitle: string;
  conversationUrl: string;
  userPrompt: string;
}

function normalizeChatGptUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !CHATGPT_HOSTS.has(url.hostname.toLowerCase())) return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function isSameChatGptPage(left: string, right: string): boolean {
  try {
    const leftUrl = new URL(left);
    const rightUrl = new URL(right);
    const normalizePath = (pathname: string) => pathname.replace(/\/+$/, '') || '/';
    return (
      leftUrl.origin === rightUrl.origin &&
      normalizePath(leftUrl.pathname) === normalizePath(rightUrl.pathname)
    );
  } catch {
    return false;
  }
}

function trimNotificationText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1)}…`;
}

function parseResponseNotificationPayload(value: unknown): ResponseNotificationPayload | null {
  if (!value || typeof value !== 'object') return null;
  const payload = value as Record<string, unknown>;
  const conversationUrl = normalizeChatGptUrl(payload.conversationUrl);
  const completionId = trimNotificationText(payload.completionId, 320);
  if (!conversationUrl || !completionId) return null;

  return {
    completionId,
    conversationTitle: trimNotificationText(payload.conversationTitle, 80),
    conversationUrl,
    userPrompt: trimNotificationText(payload.userPrompt, 180),
  };
}

function responseNotificationId(tabId: number, conversationUrl: string): string {
  return `${RESPONSE_NOTIFICATION_PREFIX}${tabId}:${Date.now()}:${encodeURIComponent(conversationUrl)}`;
}

function parseResponseNotificationTarget(
  notificationId: string,
): { tabId: number; conversationUrl: string } | null {
  if (!notificationId.startsWith(RESPONSE_NOTIFICATION_PREFIX)) return null;
  const match = notificationId.slice(RESPONSE_NOTIFICATION_PREFIX.length).match(/^(\d+):\d+:(.+)$/);
  if (!match) return null;
  const conversationUrl = normalizeChatGptUrl(decodeURIComponent(match[2]));
  if (!conversationUrl) return null;
  return { tabId: Number(match[1]), conversationUrl };
}

async function showResponseCompleteNotification(
  payloadValue: unknown,
  sender: { tab?: { id?: number; url?: string } },
): Promise<{ ok: boolean; error?: string }> {
  const payload = parseResponseNotificationPayload(payloadValue);
  const tabId = sender.tab?.id;
  const senderUrl = normalizeChatGptUrl(sender.tab?.url);
  if (!payload || typeof tabId !== 'number' || !senderUrl) {
    return { ok: false, error: 'invalid_sender_or_payload' };
  }

  const enabled = await browser.storage.sync.get({
    [StorageKeys.RESPONSE_COMPLETE_NOTIFICATION_ENABLED]: true,
  });
  if (enabled[StorageKeys.RESPONSE_COMPLETE_NOTIFICATION_ENABLED] === false) {
    return { ok: false, error: 'disabled' };
  }

  const notifications = browser.notifications;
  if (!notifications?.create) return { ok: false, error: 'notification_api_unavailable' };

  const hasPermission = await browser.permissions.contains({ permissions: ['notifications'] });
  if (!hasPermission) return { ok: false, error: 'permission_required' };

  const dedupeKey = `${tabId}|${payload.completionId}`;
  const now = Date.now();
  for (const [key, createdAt] of recentResponseNotifications) {
    if (now - createdAt > 60_000) recentResponseNotifications.delete(key);
  }
  if (recentResponseNotifications.has(dedupeKey)) return { ok: true };
  recentResponseNotifications.set(dedupeKey, now);

  const fallbackTitle = await getTranslation('responseCompleteNotificationTitle');
  const completedMessage = await getTranslation('responseCompleteNotificationMessage');
  const title = payload.conversationTitle
    ? `GPT-Voyager · ${payload.conversationTitle}`
    : `GPT-Voyager · ${fallbackTitle}`;
  const message = payload.userPrompt
    ? `${completedMessage}\n${payload.userPrompt}`
    : completedMessage;

  await notifications.create(responseNotificationId(tabId, payload.conversationUrl), {
    type: 'basic',
    iconUrl: browser.runtime.getURL('icon-128.png'),
    title,
    message,
  });
  return { ok: true };
}

const notifications = browser.notifications;
if (notifications?.onClicked) {
  notifications.onClicked.addListener((notificationId) => {
    const target = parseResponseNotificationTarget(notificationId);
    if (!target) return;

    void (async () => {
      await notifications.clear(notificationId).catch(() => false);
      try {
        const tab = await browser.tabs.get(target.tabId);
        const currentUrl = normalizeChatGptUrl(tab.url);
        if (!currentUrl || !isSameChatGptPage(currentUrl, target.conversationUrl)) {
          await browser.tabs.create({ url: target.conversationUrl });
          return;
        }
        await browser.tabs.update(target.tabId, { active: true });
        if (typeof tab.windowId === 'number') {
          await browser.windows.update(tab.windowId, { focused: true });
        }
      } catch {
        await browser.tabs.create({ url: target.conversationUrl });
      }
    })();
  });
}

function isStarredMessagesData(value: unknown): value is StarredMessagesData {
  if (typeof value !== 'object' || value === null) return false;
  const data = value as { messages?: unknown };
  if (typeof data.messages !== 'object' || data.messages === null) return false;
  const messages = data.messages as Record<string, unknown>;
  return Object.values(messages).every((v) => Array.isArray(v));
}

function isForkNodesData(value: unknown): value is ForkNodesData {
  if (typeof value !== 'object' || value === null) return false;
  const data = value as { nodes?: unknown; groups?: unknown };
  return (
    typeof data.nodes === 'object' &&
    data.nodes !== null &&
    typeof data.groups === 'object' &&
    data.groups !== null
  );
}

function patternToDomain(pattern: string | undefined): string | null {
  if (!pattern) return null;
  try {
    const withoutScheme = pattern.replace(/^[^:]+:\/\//, '');
    const hostPart = withoutScheme.replace(/\/.*$/, '').replace(/^\*\./, '');
    return hostPart || null;
  } catch {
    return null;
  }
}

const MANIFEST_DEFAULT_DOMAINS = new Set(
  [
    ...(chrome.runtime.getManifest().host_permissions || []),
    ...(chrome.runtime.getManifest().content_scripts?.flatMap((c) => c.matches || []) || []),
  ]
    .map(patternToDomain)
    .filter((d): d is string => !!d),
);

function toMatchPatterns(domain: string): string[] {
  const normalized = domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
    .replace(/^\*\./, '');

  if (!normalized) return [];
  return [`https://*.${normalized}/*`, `http://*.${normalized}/*`];
}

function toRelativeExtensionPath(resource: string): string {
  try {
    const url = new URL(resource);
    if (url.protocol === 'moz-extension:') {
      return url.pathname.replace(/^\/+/, '');
    }
  } catch {
    // Not an absolute extension URL; fall through.
  }

  return resource.replace(/^\/+/, '');
}

async function filterGrantedOrigins(patterns: string[]): Promise<string[]> {
  const granted: string[] = [];

  for (const origin of patterns) {
    try {
      const hasPermission = await browser.permissions.contains({ origins: [origin] });
      if (hasPermission) granted.push(origin);
    } catch (error) {
      console.warn('[Background] Failed to check permission for', origin, error);
    }
  }

  return granted;
}

async function syncCustomContentScripts(): Promise<void> {
  if (!chrome.scripting?.registerContentScripts) return;

  const manifestContentScript = chrome.runtime.getManifest().content_scripts?.[0];
  if (!manifestContentScript) return;

  const domainList =
    (
      await chrome.storage.sync.get({
        [CUSTOM_WEBSITE_KEY]: [],
      })
    )[CUSTOM_WEBSITE_KEY];

  const filteredDomains = normalizeCustomWebsiteRegistrationDomains(
    domainList,
    MANIFEST_DEFAULT_DOMAINS,
  );
  const matchPatterns = Array.from(
    new Set(filteredDomains.flatMap(toMatchPatterns).filter(Boolean)),
  );
  const grantedMatches = await filterGrantedOrigins(matchPatterns);

  try {
    await chrome.scripting.unregisterContentScripts({ ids: [CUSTOM_CONTENT_SCRIPT_ID] });
  } catch {
    // No-op if script was not registered.
  }

  if (!grantedMatches.length) return;

  const runAt =
    manifestContentScript.run_at === 'document_start'
      ? 'document_start'
      : manifestContentScript.run_at === 'document_end'
        ? 'document_end'
        : 'document_idle';

  const jsResources = isFirefox()
    ? (manifestContentScript.js || []).map(toRelativeExtensionPath)
    : manifestContentScript.js || [];
  const cssResources = isFirefox()
    ? manifestContentScript.css?.map(toRelativeExtensionPath)
    : manifestContentScript.css;

  try {
    await chrome.scripting.registerContentScripts([
      {
        id: CUSTOM_CONTENT_SCRIPT_ID,
        js: jsResources,
        css: cssResources,
        matches: grantedMatches,
        allFrames: manifestContentScript.all_frames,
        runAt,
        persistAcrossSessions: true,
      },
    ]);
  } catch (error) {
    console.error('[Background] Failed to register custom content scripts:', error);
  }
}

// Grant notifications and storage changes may arrive in either order. Always
// read the latest allowlist when our turn comes; one registration at a time.
let registrationTask: Promise<void> = Promise.resolve();
function scheduleCustomRegistration(): void {
  registrationTask = registrationTask.then(() => syncCustomContentScripts()).catch((error) => {
    console.warn('[Background] Custom website registration failed:', error);
  });
}
scheduleCustomRegistration();

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'sync' && Object.hasOwn(changes, CUSTOM_WEBSITE_KEY)) scheduleCustomRegistration();
});
// Permission events only refresh registrations. Only explicit popup actions edit the list.
chrome.permissions.onAdded.addListener(scheduleCustomRegistration);
chrome.permissions.onRemoved.addListener(scheduleCustomRegistration);

class StarredMessagesManager {
  private operationQueue: Promise<unknown> = Promise.resolve();

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const promise = this.operationQueue.then(operation, operation);
    this.operationQueue = promise.catch(() => {});
    return promise;
  }

  private async getFromStorage(): Promise<StarredMessagesData> {
    const key = StorageKeys.TIMELINE_STARRED_MESSAGES;
    const value = (await chrome.storage.local.get([key]))[key];
    if (value === undefined) return { messages: {} };
    if (!isStarredMessagesData(value) || Array.isArray(value.messages)) {
      throw new Error('invalid_stored_starred_messages');
    }
    return value;
  }

  private async saveToStorage(data: StarredMessagesData): Promise<void> {
    await chrome.storage.local.set({ [StorageKeys.TIMELINE_STARRED_MESSAGES]: data });
  }

  async compareAndSetForTransfer(payload: unknown): Promise<boolean> {
    if (
      !payload ||
      typeof payload !== 'object' ||
      !('expected' in payload) ||
      !('next' in payload)
    ) {
      throw new Error('invalid_starred_transfer');
    }
    const { expected, next } = payload;
    if (
      (expected !== null && !isTransferStarredData(expected)) ||
      (next !== null && !isTransferStarredData(next))
    ) {
      throw new Error('invalid_starred_transfer');
    }
    return this.serialize(async () => {
      const key = StorageKeys.TIMELINE_STARRED_MESSAGES;
      const read = async () => (await chrome.storage.local.get(key))[key];
      if (canonicalJson(await read()) !== canonicalJson(expected ?? undefined)) return false;
      if (next === null) await chrome.storage.local.remove(key);
      else {
        await chrome.storage.local.set({ [key]: next, [LOCAL_TRANSFER_STAR_REVISION]: crypto.randomUUID() });
        await chrome.storage.local.remove(LOCAL_TRANSFER_STAR_REVISION);
      }
      if (canonicalJson(await read()) !== canonicalJson(next ?? undefined)) {
        throw new Error('starred_transfer_verify_failed');
      }
      return true;
    });
  }

  async addStarredMessage(message: StarredMessage): Promise<boolean> {
    return this.serialize(async () => {
      const data = await this.getFromStorage();
      if (!data.messages[message.conversationId]) data.messages[message.conversationId] = [];

      const exists = data.messages[message.conversationId].some((m) => m.turnId === message.turnId);
      if (exists) return false;

      const MAX_CONTENT_LENGTH = 60;
      const truncatedMessage: StarredMessage = {
        ...message,
        content:
          message.content.length > MAX_CONTENT_LENGTH
            ? `${message.content.slice(0, MAX_CONTENT_LENGTH)}...`
            : message.content,
      };
      data.messages[message.conversationId].push(truncatedMessage);
      await this.saveToStorage(data);
      return true;
    });
  }

  async removeStarredMessage(conversationId: string, turnId: string, conversationUrl?: string, sources?: unknown): Promise<boolean> {
    return this.serialize(async () => {
      const data = await this.getFromStorage();
      if (sources !== undefined && (!conversationUrl ||
          canonicalJson(sources) !== canonicalJson(matchingStarSources(data, conversationId, conversationUrl, turnId)))) {
        throw new Error('star_sources_changed');
      }
      let removed = false;
      for (const [bucket, entries] of Object.entries(data.messages)) {
        const keep = entries.filter((entry) => {
          if (entry?.turnId !== turnId) return true;
          if (!conversationUrl) return bucket !== conversationId;
          if (!entry.conversationUrl) return bucket !== conversationId;
          return !isSameStarConversation(entry.conversationUrl, conversationUrl);
        });
        if (keep.length === entries.length) continue;
        removed = true;
        if (keep.length) data.messages[bucket] = keep;
        else delete data.messages[bucket];
      }
      if (removed) await this.saveToStorage(data);
      return removed;
    });
  }

  async getAllStarredMessages(): Promise<StarredMessagesData> {
    return this.getFromStorage();
  }

  async getStarredMessagesForConversation(conversationId: string): Promise<StarredMessage[]> {
    const data = await this.getFromStorage();
    return data.messages[conversationId] || [];
  }

  async isMessageStarred(conversationId: string, turnId: string): Promise<boolean> {
    const messages = await this.getStarredMessagesForConversation(conversationId);
    return messages.some((m) => m.turnId === turnId);
  }


}

class ForkNodesManager {
  private operationQueue: Promise<unknown> = Promise.resolve();

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const promise = this.operationQueue.then(operation, operation);
    this.operationQueue = promise.catch(() => {});
    return promise;
  }

  private async getFromStorage(): Promise<ForkNodesData> {
    try {
      const result = await chrome.storage.local.get([StorageKeys.FORK_NODES]);
      const forkNodes = result[StorageKeys.FORK_NODES];
      return isForkNodesData(forkNodes) ? forkNodes : { nodes: {}, groups: {} };
    } catch (error) {
      console.error('[Background] Failed to get fork nodes:', error);
      return { nodes: {}, groups: {} };
    }
  }

  private async saveToStorage(data: ForkNodesData): Promise<void> {
    await chrome.storage.local.set({ [StorageKeys.FORK_NODES]: data });
  }

  async addForkNode(node: ForkNode): Promise<boolean> {
    return this.serialize(async () => {
      const data = await this.getFromStorage();
      if (!data.nodes[node.conversationId]) data.nodes[node.conversationId] = [];

      const exists = data.nodes[node.conversationId].some(
        (n) => n.turnId === node.turnId && n.forkGroupId === node.forkGroupId,
      );
      if (exists) return false;

      data.nodes[node.conversationId].push(node);
      if (!data.groups[node.forkGroupId]) data.groups[node.forkGroupId] = [];
      const groupKey = `${node.conversationId}:${node.turnId}`;
      if (!data.groups[node.forkGroupId].includes(groupKey)) {
        data.groups[node.forkGroupId].push(groupKey);
      }

      await this.saveToStorage(data);
      return true;
    });
  }

  async removeForkNode(
    conversationId: string,
    turnId: string,
    forkGroupId: string,
  ): Promise<boolean> {
    return this.serialize(async () => {
      const data = await this.getFromStorage();
      if (!data.nodes[conversationId]) return false;

      const initialLength = data.nodes[conversationId].length;
      data.nodes[conversationId] = data.nodes[conversationId].filter(
        (n) => !(n.turnId === turnId && n.forkGroupId === forkGroupId),
      );

      if (data.nodes[conversationId].length === initialLength) return false;
      if (data.nodes[conversationId].length === 0) delete data.nodes[conversationId];

      if (data.groups[forkGroupId]) {
        const groupKey = `${conversationId}:${turnId}`;
        data.groups[forkGroupId] = data.groups[forkGroupId].filter((k) => k !== groupKey);
        if (data.groups[forkGroupId].length === 0) delete data.groups[forkGroupId];
      }

      await this.saveToStorage(data);
      return true;
    });
  }

  async getAllForkNodes(): Promise<ForkNodesData> {
    return this.getFromStorage();
  }

  async getForConversation(conversationId: string): Promise<ForkNode[]> {
    const data = await this.getFromStorage();
    return data.nodes[conversationId] || [];
  }

  async getGroup(forkGroupId: string): Promise<ForkNode[]> {
    const data = await this.getFromStorage();
    const groupKeys = data.groups[forkGroupId] || [];
    const nodes: ForkNode[] = [];

    for (const key of groupKeys) {
      const [conversationId, turnId] = key.split(':');
      const conversationNodes = data.nodes[conversationId] || [];
      const match = conversationNodes.find(
        (node) => node.turnId === turnId && node.forkGroupId === forkGroupId,
      );
      if (match) nodes.push(match);
    }

    return nodes.sort((a, b) => a.forkIndex - b.forkIndex);
  }
}

const starredMessagesManager = new StarredMessagesManager();
const forkNodesManager = new ForkNodesManager();
const openSettingsSurface = createSettingsSurfaceOpener({
  focusWindow: (windowId) => chrome.windows.update(windowId, { focused: true }),
  getSettingsUrl: () => `${chrome.runtime.getURL('src/pages/popup/index.html')}?surface=window`,
  openActionPopup: () => chrome.action.openPopup(),
  openWindow: (url) =>
    chrome.windows.create({
      focused: true,
      height: 660,
      type: 'popup',
      url,
      width: 400,
    }),
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      if (message?.type === 'gv.plainTextRecovery.change') {
        if (sender.id !== chrome.runtime.id || sender.frameId !== 0 ||
            typeof sender.tab?.id !== 'number' || !normalizeChatGptUrl(sender.url)) {
          throw new Error('invalid_plain_text_recovery_sender');
        }
        sendResponse({ ok: await updatePlainTextRecovery(message.payload) });
        return;
      }
      if (message?.type === 'gv.driveApproval.record') {
        if (!normalizeChatGptUrl(sender.url)) throw new Error('invalid_drive_approval_sender');
        await appendDriveApprovalRecord(message.payload);
        sendResponse({ ok: true });
        return;
      }
      if (message?.type === 'gv.timestamp.edit') {
        const url = normalizeChatGptUrl(sender.url);
        if (!url || sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab) {
          throw new Error('invalid_timestamp_sender');
        }
        const edits: unknown = message.payload;
        if (!Array.isArray(edits) || !edits.every(isTimestampEdit) ||
            edits.some(edit => edit.conversationId !== buildConversationIdFromUrl(url))) {
          throw new Error('invalid_timestamp_edit');
        }
        await queueTimestampEdits(StorageFactory.create('local'), edits);
        sendResponse({ ok: true });
        return;
      }
      if (message?.type === 'gv.timeline.editHierarchy') {
        const url = normalizeChatGptUrl(sender.url);
        if (!url || sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sender.tab) {
          throw new Error('invalid_hierarchy_sender');
        }
        await queueTimelineHierarchyEdit(url, message.payload);
        sendResponse({ ok: true });
        return;
      }
      if (message?.type === 'gv.responseComplete.notify') {
        sendResponse(await showResponseCompleteNotification(message.payload, sender));
        return;
      }

      if (message && message.type && message.type.startsWith('gv.starred.')) {
        switch (message.type) {
          case 'gv.starred.transferCompareAndSet':
            if (
              sender.id !== chrome.runtime.id ||
              sender.frameId !== 0 ||
              typeof sender.tab?.id !== 'number' ||
              !normalizeChatGptUrl(sender.url)
            ) {
              throw new Error('invalid_starred_transfer_sender');
            }
            sendResponse({
              ok: true,
              applied: await starredMessagesManager.compareAndSetForTransfer(message.payload),
            });
            return;
          case 'gv.starred.add':
            sendResponse({
              ok: true,
              added: await starredMessagesManager.addStarredMessage(message.payload),
            });
            return;
          case 'gv.starred.remove':
            sendResponse({
              ok: true,
              removed: await starredMessagesManager.removeStarredMessage(
                message.payload.conversationId,
                message.payload.turnId,
                message.payload.conversationUrl,
                message.payload.sources,
              ),
            });
            return;
          case 'gv.starred.getAll':
            sendResponse({ ok: true, data: await starredMessagesManager.getAllStarredMessages() });
            return;
          case 'gv.starred.getForConversation':
            sendResponse({
              ok: true,
              messages: await starredMessagesManager.getStarredMessagesForConversation(
                message.payload.conversationId,
              ),
            });
            return;
          case 'gv.starred.isStarred':
            sendResponse({
              ok: true,
              isStarred: await starredMessagesManager.isMessageStarred(
                message.payload.conversationId,
                message.payload.turnId,
              ),
            });
            return;
        }
      }

      if (message && message.type && message.type.startsWith('gv.fork.')) {
        switch (message.type) {
          case 'gv.fork.add':
            sendResponse({
              ok: true,
              added: await forkNodesManager.addForkNode(message.payload),
            });
            return;
          case 'gv.fork.remove':
            sendResponse({
              ok: true,
              removed: await forkNodesManager.removeForkNode(
                message.payload.conversationId,
                message.payload.turnId,
                message.payload.forkGroupId,
              ),
            });
            return;
          case 'gv.fork.getAll':
            sendResponse({ ok: true, data: await forkNodesManager.getAllForkNodes() });
            return;
          case 'gv.fork.getForConversation':
            sendResponse({
              ok: true,
              nodes: await forkNodesManager.getForConversation(message.payload.conversationId),
            });
            return;
          case 'gv.fork.getGroup':
            sendResponse({
              ok: true,
              nodes: await forkNodesManager.getGroup(message.payload.forkGroupId),
            });
            return;
        }
      }

      if (message?.type === 'gv.reviewPickedBackup') {
        if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !normalizeChatGptUrl(sender.url) ||
            !sender.tab?.id || sender.tab.incognito || !/^[0-9a-f-]{36}$/.test(message.ticket)) {
          sendResponse({ok:false});
          return;
        }
        const url = new URL(chrome.runtime.getURL('src/pages/options/index.html'));
        url.searchParams.set('review', message.ticket);
        url.searchParams.set('source', String(sender.tab.id));
        await chrome.windows.create({url:url.href,type:'popup',focused:true,width:740,height:660});
        sendResponse({ok:true});
        return;
      }
      if (message?.type === 'gv.openPopup') {
        if (message.focus === 'text-highlights' && normalizeChatGptUrl(sender.url)) {
          await (chrome.storage.session ?? chrome.storage.local).set({
            gvFocusHighlightSettings: Date.now(),
          });
        }
        sendResponse(await openSettingsSurface());
        return;
      }

      if (message?.type === 'gv.fetchImageViaPage') {
        const url = String(message.url || '');
        const tabId = sender?.tab?.id;
        if (!tabId || !/^https?:\/\//i.test(url) || !chrome.scripting?.executeScript) {
          sendResponse({ ok: false, error: 'invalid' });
          return;
        }

        try {
          const results = await chrome.scripting.executeScript({
            target: { tabId },
            world: 'MAIN' as chrome.scripting.ExecutionWorld,
            func: async (imageUrl: string) => {
              const safeFetch = async (credentials: RequestCredentials) => {
                try {
                  const response = await fetch(imageUrl, { credentials });
                  if (response.ok) return await response.blob();
                } catch {
                  // Try the next credential mode.
                }
                return null;
              };

              const blob = (await safeFetch('include')) || (await safeFetch('omit'));
              if (!blob) return null;

              return new Promise<{ contentType: string; base64: string } | null>((resolve) => {
                const reader = new FileReader();
                reader.onload = () => {
                  const dataUrl = String(reader.result || '');
                  const commaIdx = dataUrl.indexOf(',');
                  if (commaIdx < 0) {
                    resolve(null);
                    return;
                  }
                  resolve({
                    contentType: blob.type || 'application/octet-stream',
                    base64: dataUrl.substring(commaIdx + 1),
                  });
                };
                reader.onerror = () => resolve(null);
                reader.readAsDataURL(blob);
              });
            },
            args: [url],
          });
          const result = results?.[0]?.result as { contentType: string; base64: string } | null;
          if (result?.base64) {
            sendResponse({
              ok: true,
              contentType: result.contentType,
              base64: result.base64,
              data: `data:${result.contentType};base64,${result.base64}`,
            });
          } else {
            sendResponse({ ok: false, error: 'page_fetch_failed' });
          }
        } catch (error) {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }

      if (message?.type === 'gv.fetchImage') {
        const url = String(message.url || '');
        if (!/^https?:\/\//i.test(url)) {
          sendResponse({ ok: false, error: 'invalid_url' });
          return;
        }

        try {
          const response = await fetch(url, { credentials: 'include', redirect: 'follow' }).catch(
            () => fetch(url, { credentials: 'omit', redirect: 'follow' }),
          );
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const blob = await response.blob();
          const ab = await blob.arrayBuffer();
          const b64 = arrayBufferToBase64(ab);
          const contentType = blob.type || 'image/png';
          sendResponse({
            ok: true,
            data: `data:${contentType};base64,${b64}`,
            contentType,
            base64: b64,
          });
        } catch (error) {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  })();
  return true;
});

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}
