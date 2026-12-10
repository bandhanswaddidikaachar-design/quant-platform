/**
 * @quant/ui-kit — Shared Ecosystem Ergonomics (Headless Contracts & State Machines)
 *
 * Implements strongly-typed, framework-agnostic, pure state machines for the
 * 4 Shared Ecosystem Ergonomics (DESIGN_QUANTUI_SYSTEM.md §4):
 *   1. QuantIDSwitcher   — Active account, Org switcher, App switcher (ADR-020 / ADR-024)
 *   2. CommandPalette    — Cmd/Ctrl+K local (<16ms) + QuantSearch + Quanty handoff
 *   3. QuantiAIDrawer    — Scoped /v1 Crust/Mantle/Core + per-app /mcp tools (ADR-025/026/027)
 *   4. ConsentSheet      — Fail-closed explicit user confirmation for write/destructive MCP
 *                          tools & QuantMini capabilities (never auto-approves)
 *
 * Zero runtime dependencies (ADR-011). MIT licensed (ADR-023).
 */

import { HIT_TARGET_MIN_PX, type QuantProductId } from './tokens.ts';

// ---------------------------------------------------------------------------
// Shared Scope & Identity Helpers
// ---------------------------------------------------------------------------

/**
 * Check whether `grantedScopes` satisfies `requiredScope`.
 * Supports exact matches (`mail.send`, `mail:send`) and namespace wildcards
 * (`mail:*`, `mail.*`). Fails closed on empty or malformed scopes.
 */
export function hasDelegatedScope(
  grantedScopes: readonly string[],
  requiredScope: string,
): boolean {
  if (!requiredScope || grantedScopes.length === 0) {
    return false;
  }

  for (const granted of grantedScopes) {
    if (!granted) continue;
    if (granted === requiredScope) {
      return true;
    }
    if (granted.endsWith(':*')) {
      const prefix = granted.slice(0, -1); // retains ':'
      if (requiredScope.startsWith(prefix) && requiredScope.length > prefix.length) {
        return true;
      }
    }
    if (granted.endsWith('.*')) {
      const prefix = granted.slice(0, -1); // retains '.'
      if (requiredScope.startsWith(prefix) && requiredScope.length > prefix.length) {
        return true;
      }
    }
  }
  return false;
}

export function findMissingDelegatedScopes(
  grantedScopes: readonly string[],
  requiredScopes: readonly string[],
): string[] {
  return requiredScopes.filter((req) => !hasDelegatedScope(grantedScopes, req));
}

function defaultNowMs(): number {
  return Date.now();
}

function createDeterministicOrRandomId(prefix: string, nowMs: number, seq: number): string {
  const maybeCrypto = (globalThis as { readonly crypto?: { readonly randomUUID?: () => string } })
    .crypto;
  const randomPart =
    typeof maybeCrypto?.randomUUID === 'function'
      ? maybeCrypto.randomUUID().slice(0, 8)
      : Math.abs(Math.imul(nowMs ^ (seq + 1), 2654435761))
          .toString(16)
          .padStart(8, '0');
  return `${prefix}_${nowMs.toString(36)}_${seq}_${randomPart}`;
}

// ---------------------------------------------------------------------------
// 1. QuantIDSwitcher (Active Account, Org Switcher, App Switcher Registry)
// ---------------------------------------------------------------------------

export type QuantAuthMethod = 'oidc_pkce_passkey' | 'oidc_pkce';

export type QuantOrgRole = 'owner' | 'admin' | 'developer' | 'member' | 'viewer';

export interface QuantOrgContext {
  readonly orgId: string;
  readonly name: string;
  readonly slug: string;
  readonly role: QuantOrgRole;
}

export interface QuantAccountSession {
  readonly sub: string;
  readonly displayName: string;
  readonly handle: string;
  readonly email?: string;
  readonly avatarUrl?: string;
  readonly passkeyVerified: boolean;
  readonly authMethod: QuantAuthMethod;
  readonly orgs: readonly QuantOrgContext[];
  readonly activeOrgId: string | null;
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export type QuantAppCategory = 'consumer' | 'developer' | 'ops';

export interface QuantAppDirectoryEntry {
  readonly id: QuantProductId;
  readonly name: string;
  readonly domain: string;
  readonly iconName: string;
  readonly category: QuantAppCategory;
  readonly opsOnly?: boolean;
}

/**
 * Default ecosystem app launcher registry.
 * Consumer apps NEVER expose `opsOnly` / `category === 'ops'` entries on consumer origins (ADR-020).
 */
export const DEFAULT_APP_DIRECTORY: readonly QuantAppDirectoryEntry[] = [
  { id: 'quant-mail', name: 'QuantMail', domain: 'quantmail.in', iconName: 'envelope-simple', category: 'consumer' },
  { id: 'quant-zing', name: 'QuantZing', domain: 'quantzing.quantrinity.in', iconName: 'lightning', category: 'consumer' },
  { id: 'quant-y', name: 'Quanty', domain: 'ai.quantrinity.in', iconName: 'sparkle', category: 'consumer' },
  { id: 'quant-git', name: 'QuantGit', domain: 'git.quantrinity.in', iconName: 'git-branch', category: 'developer' },
  { id: 'quant-cooks', name: 'QuantCooks', domain: 'cooks.quantrinity.in', iconName: 'film-strip', category: 'consumer' },
  { id: 'quant-pay', name: 'QuantPay', domain: 'pay.quantrinity.in', iconName: 'credit-card', category: 'consumer' },
  { id: 'quant-chat', name: 'QuantChat', domain: 'chat.quantrinity.in', iconName: 'chat-circle', category: 'consumer' },
  { id: 'quant-drive', name: 'QuantDrive', domain: 'drive.quantrinity.in', iconName: 'folder', category: 'consumer' },
  { id: 'quant-studio', name: 'QuantStudio', domain: 'store.quantrinity.in', iconName: 'squares-four', category: 'developer' },
  { id: 'quant-cloud', name: 'QuantCloud', domain: 'cloud.quantrinity.in', iconName: 'cloud', category: 'developer' },
  { id: 'quant-admin', name: 'QuantAdmin', domain: 'admin.quantrinity.in', iconName: 'shield-warning', category: 'ops', opsOnly: true },
] as const;

export const ALLOWED_OPS_HOSTNAMES: ReadonlySet<string> = new Set([
  'admin.quantrinity.in',
  'quantzing-ops.quantrinity.in',
  'ops.quantzing.quantrinity.in',
  'ops.quantzing.com',
]);

export function isAllowedOpsOrigin(originOrHost: string): boolean {
  if (!originOrHost || typeof originOrHost !== 'string') return false;
  const trimmed = originOrHost.trim().toLowerCase();
  if (!trimmed || /\s/.test(trimmed)) return false;
  const withoutScheme = trimmed.replace(/^https?:\/\//, '');
  if (/^[a-z0-9+.-]+:\/\//.test(withoutScheme)) return false;
  const authority = withoutScheme.split(/[/?#]/, 1)[0] ?? '';
  if (!authority || authority.includes('@')) return false;
  const hostname = authority.replace(/:\d+$/, '');
  return ALLOWED_OPS_HOSTNAMES.has(hostname);
}

export function getVisibleAppsForOrigin(
  apps: readonly QuantAppDirectoryEntry[],
  currentOrigin: string,
): readonly QuantAppDirectoryEntry[] {
  const allowOps = isAllowedOpsOrigin(currentOrigin);
  if (allowOps) {
    return apps;
  }
  return apps.filter((app) => app.opsOnly !== true && app.category !== 'ops');
}

export interface QuantIDSwitcherState {
  readonly isOpen: boolean;
  readonly currentOrigin: string;
  readonly isOpsOrigin: boolean;
  readonly accounts: readonly QuantAccountSession[];
  readonly activeAccountSub: string | null;
  readonly activeOrgId: string | null;
  readonly allApps: readonly QuantAppDirectoryEntry[];
  readonly visibleApps: readonly QuantAppDirectoryEntry[];
  readonly cacheGeneration: number;
  readonly lastTokenRefreshReason: 'initial' | 'account_switch' | 'org_switch' | 'sign_out' | null;
  readonly lastError: string | null;
}

export type QuantIDSwitcherAction =
  | { readonly type: 'OPEN' }
  | { readonly type: 'CLOSE' }
  | { readonly type: 'TOGGLE' }
  | { readonly type: 'SET_ORIGIN'; readonly origin: string }
  | { readonly type: 'SIGN_IN_ACCOUNT'; readonly account: QuantAccountSession }
  | { readonly type: 'SWITCH_ACCOUNT'; readonly sub: string }
  | { readonly type: 'SWITCH_ORG'; readonly orgId: string | null }
  | { readonly type: 'SIGN_OUT'; readonly sub?: string };

export interface CreateQuantIDSwitcherOptions {
  readonly currentOrigin: string;
  readonly accounts?: readonly QuantAccountSession[];
  readonly activeAccountSub?: string | null;
  readonly apps?: readonly QuantAppDirectoryEntry[];
}

function isValidAuthMethod(method: unknown): method is QuantAuthMethod {
  return method === 'oidc_pkce_passkey' || method === 'oidc_pkce';
}

export function createQuantIDSwitcherState(
  options: CreateQuantIDSwitcherOptions,
): QuantIDSwitcherState {
  const isOpsOrigin = isAllowedOpsOrigin(options.currentOrigin);
  const allApps = [...(options.apps ?? DEFAULT_APP_DIRECTORY)];
  const visibleApps = getVisibleAppsForOrigin(allApps, options.currentOrigin);

  const validAccounts = (options.accounts ?? []).filter(
    (acc) => acc.sub.trim().length > 0 && isValidAuthMethod(acc.authMethod),
  );

  const activeAccount =
    (options.activeAccountSub
      ? validAccounts.find((a) => a.sub === options.activeAccountSub)
      : validAccounts[0]) ?? null;

  return {
    isOpen: false,
    currentOrigin: options.currentOrigin,
    isOpsOrigin,
    accounts: validAccounts,
    activeAccountSub: activeAccount?.sub ?? null,
    activeOrgId: activeAccount?.activeOrgId ?? null,
    allApps,
    visibleApps,
    cacheGeneration: 1,
    lastTokenRefreshReason: activeAccount ? 'initial' : null,
    lastError: null,
  };
}

export function getActiveAccount(
  state: QuantIDSwitcherState,
): QuantAccountSession | null {
  if (!state.activeAccountSub) return null;
  return state.accounts.find((a) => a.sub === state.activeAccountSub) ?? null;
}

export function getActiveOrg(state: QuantIDSwitcherState): QuantOrgContext | null {
  const account = getActiveAccount(state);
  if (!account || !state.activeOrgId) return null;
  return account.orgs.find((o) => o.orgId === state.activeOrgId) ?? null;
}

export function transitionQuantIDSwitcher(
  state: QuantIDSwitcherState,
  action: QuantIDSwitcherAction,
): QuantIDSwitcherState {
  switch (action.type) {
    case 'OPEN':
      return { ...state, isOpen: true, lastError: null };
    case 'CLOSE':
      return { ...state, isOpen: false };
    case 'TOGGLE':
      return { ...state, isOpen: !state.isOpen, lastError: null };
    case 'SET_ORIGIN': {
      const isOpsOrigin = isAllowedOpsOrigin(action.origin);
      return {
        ...state,
        currentOrigin: action.origin,
        isOpsOrigin,
        visibleApps: getVisibleAppsForOrigin(state.allApps, action.origin),
      };
    }
    case 'SIGN_IN_ACCOUNT': {
      const { account } = action;
      if (!account.sub.trim() || !isValidAuthMethod(account.authMethod)) {
        return {
          ...state,
          lastError: 'INVALID_AUTH_METHOD: Only QuantID OIDC PKCE (+Passkey) sessions are accepted',
        };
      }
      const existingIdx = state.accounts.findIndex((a) => a.sub === account.sub);
      const nextAccounts =
        existingIdx >= 0
          ? state.accounts.map((a, idx) => (idx === existingIdx ? account : a))
          : [...state.accounts, account];
      const orgValid =
        account.activeOrgId === null ||
        account.orgs.some((o) => o.orgId === account.activeOrgId);
      return {
        ...state,
        accounts: nextAccounts,
        activeAccountSub: account.sub,
        activeOrgId: orgValid ? account.activeOrgId : null,
        cacheGeneration: state.cacheGeneration + 1,
        lastTokenRefreshReason: 'account_switch',
        lastError: null,
      };
    }
    case 'SWITCH_ACCOUNT': {
      const target = state.accounts.find((a) => a.sub === action.sub);
      if (!target) {
        return {
          ...state,
          lastError: `UNKNOWN_ACCOUNT: Account "${action.sub}" is not signed in`,
        };
      }
      const orgValid =
        target.activeOrgId === null ||
        target.orgs.some((o) => o.orgId === target.activeOrgId);
      return {
        ...state,
        activeAccountSub: target.sub,
        activeOrgId: orgValid ? target.activeOrgId : null,
        cacheGeneration: state.cacheGeneration + 1,
        lastTokenRefreshReason: 'account_switch',
        lastError: null,
      };
    }
    case 'SWITCH_ORG': {
      const active = getActiveAccount(state);
      if (!active) {
        return {
          ...state,
          lastError: 'NO_ACTIVE_SESSION: Sign in with QuantID before switching orgs',
        };
      }
      if (action.orgId !== null && !active.orgs.some((o) => o.orgId === action.orgId)) {
        return {
          ...state,
          lastError: `UNAUTHORIZED_ORG: Account "${active.sub}" is not a member of org "${action.orgId}"`,
        };
      }
      const nextAccounts = state.accounts.map((a) =>
        a.sub === active.sub ? { ...a, activeOrgId: action.orgId } : a,
      );
      return {
        ...state,
        accounts: nextAccounts,
        activeOrgId: action.orgId,
        cacheGeneration: state.cacheGeneration + 1,
        lastTokenRefreshReason: 'org_switch',
        lastError: null,
      };
    }
    case 'SIGN_OUT': {
      const targetSub = action.sub ?? state.activeAccountSub;
      if (!targetSub) return state;
      const nextAccounts = state.accounts.filter((a) => a.sub !== targetSub);
      const nextActive =
        state.activeAccountSub === targetSub ? (nextAccounts[0] ?? null) : getActiveAccount({ ...state, accounts: nextAccounts });
      return {
        ...state,
        accounts: nextAccounts,
        activeAccountSub: nextActive?.sub ?? null,
        activeOrgId: nextActive?.activeOrgId ?? null,
        cacheGeneration: state.cacheGeneration + 1,
        lastTokenRefreshReason: 'sign_out',
        lastError: null,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// 2. CommandPalette (Cmd/Ctrl+K Query + Local / QuantSearch / Quanty)
// ---------------------------------------------------------------------------

export type CommandPaletteProviderTier = 'local' | 'quant_search' | 'quanty_handoff';

export type CommandScopePrefix = 'all' | 'mail' | 'git' | 'pay' | 'y' | 'files';

export const COMMAND_SCOPE_ORDER: readonly CommandScopePrefix[] = [
  'all',
  'mail',
  'git',
  'pay',
  'y',
  'files',
] as const;

export type CommandActionType =
  | 'navigate'
  | 'command'
  | 'search_result'
  | 'quanty_drawer'
  | 'quanty_deep_research';

export interface CommandItem {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly tier: CommandPaletteProviderTier;
  readonly scope: CommandScopePrefix;
  readonly iconName: string;
  readonly shortcut?: string;
  readonly route?: string;
  readonly keywords?: readonly string[];
  readonly actionType: CommandActionType;
  readonly payload?: Readonly<Record<string, unknown>>;
}

export interface AbortSignalLike {
  readonly aborted: boolean;
}

export interface QuantSearchAdapter {
  readonly debounceMs?: number;
  search(
    query: string,
    scope: CommandScopePrefix,
    signal?: AbortSignalLike,
  ): Promise<readonly CommandItem[]>;
}

export interface QuantyHandoffProvider {
  buildHandoffItem(query: string, scope: CommandScopePrefix): CommandItem;
}

export interface CommandPaletteProviders {
  readonly localCommands: readonly CommandItem[];
  readonly quantSearch?: QuantSearchAdapter;
  readonly quantyHandoff?: QuantyHandoffProvider;
}

export type CommandSearchStatus =
  | 'idle'
  | 'debouncing'
  | 'loading'
  | 'ready'
  | 'aborted'
  | 'error';

export interface CommandPaletteState {
  readonly isOpen: boolean;
  readonly query: string;
  readonly parsedQuery: string;
  readonly activeScope: CommandScopePrefix;
  readonly localCommands: readonly CommandItem[];
  readonly localResults: readonly CommandItem[];
  readonly remoteResults: readonly CommandItem[];
  readonly quantyFallback: CommandItem;
  readonly items: readonly CommandItem[];
  readonly selectedIndex: number;
  readonly searchStatus: CommandSearchStatus;
  readonly activeRequestId: number;
  readonly restoreFocusId: string | null;
  readonly lastExecuted: {
    readonly item: CommandItem;
    readonly handoffTarget: 'local' | 'quanti_drawer' | 'quanty_app';
  } | null;
  readonly lastError: string | null;
}

export type CommandPaletteAction =
  | { readonly type: 'OPEN'; readonly restoreFocusId?: string | null }
  | { readonly type: 'CLOSE' }
  | { readonly type: 'SET_QUERY'; readonly query: string }
  | { readonly type: 'SET_SCOPE'; readonly scope: CommandScopePrefix }
  | { readonly type: 'CYCLE_SCOPE'; readonly direction?: 'forward' | 'backward' }
  | { readonly type: 'REMOTE_SEARCH_STARTED'; readonly requestId: number }
  | {
      readonly type: 'REMOTE_SEARCH_RESOLVED';
      readonly requestId: number;
      readonly results: readonly CommandItem[];
    }
  | { readonly type: 'REMOTE_SEARCH_ABORTED'; readonly requestId: number }
  | { readonly type: 'REMOTE_SEARCH_FAILED'; readonly requestId: number; readonly error: string }
  | { readonly type: 'MOVE_SELECTION'; readonly direction: 'up' | 'down' }
  | { readonly type: 'EXECUTE_SELECTED'; readonly modEnter?: boolean };

const PREFIX_MAP: Readonly<Record<string, CommandScopePrefix>> = {
  'mail:': 'mail',
  'git:': 'git',
  'pay:': 'pay',
  'y:': 'y',
  'files:': 'files',
};

export function parseScopePrefix(
  rawQuery: string,
  fallbackScope: CommandScopePrefix = 'all',
): { readonly scope: CommandScopePrefix; readonly cleanQuery: string } {
  const trimmedStart = rawQuery.trimStart();
  const lower = trimmedStart.toLowerCase();
  for (const [prefix, scope] of Object.entries(PREFIX_MAP)) {
    if (lower.startsWith(prefix)) {
      return {
        scope,
        cleanQuery: trimmedStart.slice(prefix.length).trim(),
      };
    }
  }
  return { scope: fallbackScope, cleanQuery: rawQuery.trim() };
}

export function scoreLocalCommand(item: CommandItem, query: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const title = item.title.toLowerCase();

  if (title === q) return 1000;
  if (title.startsWith(q)) return 600 - (title.length - q.length);
  const idx = title.indexOf(q);
  if (idx >= 0) return 400 - idx;

  const haystack = [
    item.subtitle ?? '',
    item.route ?? '',
    ...(item.keywords ?? []),
  ]
    .join(' ')
    .toLowerCase();
  if (haystack.includes(q)) return 250;

  // Ordered subsequence fuzzy match
  let qi = 0;
  let score = 100;
  for (let ti = 0; ti < title.length && qi < q.length; ti += 1) {
    if (title[ti] === q[qi]) {
      qi += 1;
      score += 10;
    } else {
      score -= 1;
    }
  }
  return qi === q.length ? Math.max(1, score) : 0;
}

export function filterAndRankLocalCommands(
  commands: readonly CommandItem[],
  query: string,
  scope: CommandScopePrefix,
): readonly CommandItem[] {
  const scoped =
    scope === 'all'
      ? commands
      : commands.filter((c) => c.scope === scope || c.scope === 'all');

  if (!query) {
    return scoped.slice(0, 12);
  }

  const ranked: Array<{ readonly item: CommandItem; readonly score: number }> = [];
  for (const item of scoped) {
    const s = scoreLocalCommand(item, query);
    if (s > 0) {
      ranked.push({ item, score: s });
    }
  }
  ranked.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title));
  return ranked.slice(0, 12).map((entry) => entry.item);
}

export function buildDefaultQuantyHandoffItem(
  query: string,
  scope: CommandScopePrefix,
): CommandItem {
  const trimmed = query.trim();
  return {
    id: `quanty-handoff:${scope}:${trimmed || 'default'}`,
    title: trimmed ? `Ask Quanti about "${trimmed}"` : 'Open Quanti AI Assistant',
    subtitle: 'Enter for in-app Quanti Drawer · Cmd/Ctrl+Enter for Quanty Deep Research',
    tier: 'quanty_handoff',
    scope,
    iconName: 'sparkle',
    shortcut: 'Cmd/Ctrl+Enter',
    actionType: 'quanty_drawer',
    payload: { query: trimmed, scope },
  };
}

function mergePaletteItems(
  localResults: readonly CommandItem[],
  remoteResults: readonly CommandItem[],
  quantyFallback: CommandItem,
): readonly CommandItem[] {
  return [...localResults, ...remoteResults, quantyFallback];
}

export function createCommandPaletteState(
  localCommands: readonly CommandItem[],
  initialScope: CommandScopePrefix = 'all',
): CommandPaletteState {
  const localResults = filterAndRankLocalCommands(localCommands, '', initialScope);
  const quantyFallback = buildDefaultQuantyHandoffItem('', initialScope);
  return {
    isOpen: false,
    query: '',
    parsedQuery: '',
    activeScope: initialScope,
    localCommands: [...localCommands],
    localResults,
    remoteResults: [],
    quantyFallback,
    items: mergePaletteItems(localResults, [], quantyFallback),
    selectedIndex: 0,
    searchStatus: 'idle',
    activeRequestId: 0,
    restoreFocusId: null,
    lastExecuted: null,
    lastError: null,
  };
}

export function transitionCommandPalette(
  state: CommandPaletteState,
  action: CommandPaletteAction,
  handoffBuilder: (q: string, scope: CommandScopePrefix) => CommandItem = buildDefaultQuantyHandoffItem,
): CommandPaletteState {
  switch (action.type) {
    case 'OPEN': {
      const localResults = filterAndRankLocalCommands(
        state.localCommands,
        state.parsedQuery,
        state.activeScope,
      );
      const quantyFallback = handoffBuilder(state.parsedQuery, state.activeScope);
      return {
        ...state,
        isOpen: true,
        restoreFocusId: action.restoreFocusId ?? null,
        localResults,
        quantyFallback,
        items: mergePaletteItems(localResults, state.remoteResults, quantyFallback),
        selectedIndex: 0,
        lastError: null,
      };
    }
    case 'CLOSE': {
      const localResults = filterAndRankLocalCommands(state.localCommands, '', state.activeScope);
      const quantyFallback = handoffBuilder('', state.activeScope);
      return {
        ...state,
        isOpen: false,
        query: '',
        parsedQuery: '',
        localResults,
        remoteResults: [],
        quantyFallback,
        items: mergePaletteItems(localResults, [], quantyFallback),
        selectedIndex: 0,
        searchStatus: 'idle',
        activeRequestId: state.activeRequestId + 1,
        lastError: null,
      };
    }
    case 'SET_QUERY': {
      const parsed = parseScopePrefix(action.query, state.activeScope);
      const localResults = filterAndRankLocalCommands(
        state.localCommands,
        parsed.cleanQuery,
        parsed.scope,
      );
      const quantyFallback = handoffBuilder(parsed.cleanQuery, parsed.scope);
      const nextRemote = parsed.cleanQuery.length === 0 ? [] : state.remoteResults;
      return {
        ...state,
        query: action.query,
        parsedQuery: parsed.cleanQuery,
        activeScope: parsed.scope,
        localResults,
        remoteResults: nextRemote,
        quantyFallback,
        items: mergePaletteItems(localResults, nextRemote, quantyFallback),
        selectedIndex: 0,
        searchStatus: parsed.cleanQuery.length > 0 ? 'debouncing' : 'idle',
        lastError: null,
      };
    }
    case 'SET_SCOPE': {
      const localResults = filterAndRankLocalCommands(
        state.localCommands,
        state.parsedQuery,
        action.scope,
      );
      const quantyFallback = handoffBuilder(state.parsedQuery, action.scope);
      return {
        ...state,
        activeScope: action.scope,
        localResults,
        remoteResults: [],
        quantyFallback,
        items: mergePaletteItems(localResults, [], quantyFallback),
        selectedIndex: 0,
        searchStatus: state.parsedQuery.length > 0 ? 'debouncing' : 'idle',
      };
    }
    case 'CYCLE_SCOPE': {
      const idx = COMMAND_SCOPE_ORDER.indexOf(state.activeScope);
      const delta = action.direction === 'backward' ? -1 : 1;
      const nextIdx =
        (idx + delta + COMMAND_SCOPE_ORDER.length) % COMMAND_SCOPE_ORDER.length;
      const nextScope = COMMAND_SCOPE_ORDER[nextIdx] ?? 'all';
      return transitionCommandPalette(state, { type: 'SET_SCOPE', scope: nextScope }, handoffBuilder);
    }
    case 'REMOTE_SEARCH_STARTED':
      return {
        ...state,
        activeRequestId: action.requestId,
        searchStatus: 'loading',
        lastError: null,
      };
    case 'REMOTE_SEARCH_RESOLVED': {
      if (action.requestId !== state.activeRequestId) {
        return state; // Ignore stale out-of-order response
      }
      const remoteResults = action.results.map((r) => ({
        ...r,
        tier: 'quant_search' as const,
      }));
      const items = mergePaletteItems(state.localResults, remoteResults, state.quantyFallback);
      return {
        ...state,
        remoteResults,
        items,
        selectedIndex: Math.min(state.selectedIndex, Math.max(0, items.length - 1)),
        searchStatus: 'ready',
        lastError: null,
      };
    }
    case 'REMOTE_SEARCH_ABORTED':
      if (action.requestId !== state.activeRequestId) {
        return state;
      }
      return {
        ...state,
        searchStatus: 'aborted',
      };
    case 'REMOTE_SEARCH_FAILED':
      if (action.requestId !== state.activeRequestId) {
        return state;
      }
      return {
        ...state,
        remoteResults: [],
        items: mergePaletteItems(state.localResults, [], state.quantyFallback),
        searchStatus: 'error',
        lastError: action.error,
      };
    case 'MOVE_SELECTION': {
      const count = state.items.length;
      if (count === 0) return state;
      const delta = action.direction === 'up' ? -1 : 1;
      const nextIndex = (state.selectedIndex + delta + count) % count;
      return { ...state, selectedIndex: nextIndex };
    }
    case 'EXECUTE_SELECTED': {
      const selected = state.items[state.selectedIndex] ?? state.quantyFallback;
      if (selected.tier === 'quanty_handoff') {
        const handoffTarget = action.modEnter ? 'quanty_app' : 'quanti_drawer';
        const executedItem: CommandItem = {
          ...selected,
          actionType: action.modEnter ? 'quanty_deep_research' : 'quanty_drawer',
        };
        return {
          ...state,
          lastExecuted: { item: executedItem, handoffTarget },
        };
      }
      return {
        ...state,
        lastExecuted: { item: selected, handoffTarget: 'local' },
      };
    }
  }
}

// ---------------------------------------------------------------------------
// 3. QuantiAIDrawer (Per-App Scoped MCP Tools ADR-025 + /v1 Tiers ADR-026/027)
// ---------------------------------------------------------------------------

/** Single sovereign AI gateway endpoint (ADR-027). */
export const QUANTI_GATEWAY_BASE_URL = 'https://ai.quantrinity.in/v1' as const;

export type QuantiModelTier = 'crust' | 'mantle' | 'core';

export interface QuantiTierMetadata {
  readonly id: QuantiModelTier;
  readonly label: string;
  readonly description: string;
  readonly legacyAlias: string;
}

export const QUANTI_MODEL_TIERS = {
  crust: {
    id: 'crust',
    label: 'Crust',
    description: 'Fast, lightweight triage and summaries',
    legacyAlias: 'quanty-fast',
  },
  mantle: {
    id: 'mantle',
    label: 'Mantle',
    description: 'Default balanced reasoning and multi-step tool use',
    legacyAlias: 'quanty-balanced',
  },
  core: {
    id: 'core',
    label: 'Core',
    description: 'Deep analysis, complex code and document synthesis',
    legacyAlias: 'quanty-deep',
  },
} as const satisfies Record<QuantiModelTier, QuantiTierMetadata>;

export function resolveQuantiTier(tierOrAlias: string): QuantiModelTier {
  const normalized = tierOrAlias.trim().toLowerCase();
  if (normalized === 'crust' || normalized === 'quanty-fast') return 'crust';
  if (normalized === 'mantle' || normalized === 'quanty-balanced') return 'mantle';
  if (normalized === 'core' || normalized === 'quanty-deep') return 'core';
  throw new RangeError(`Unsupported Quanti model tier "${tierOrAlias}"`);
}

export function validateQuantiGatewayUrl(url: string): boolean {
  if (typeof url !== 'string') return false;
  return url.trim().replace(/\/+$/, '') === QUANTI_GATEWAY_BASE_URL;
}

export const QUANTI_DRAWER_WIDTH_DEFAULT_PX = 380 as const;
export const QUANTI_DRAWER_WIDTH_MIN_PX = 360 as const;
export const QUANTI_DRAWER_WIDTH_MAX_PX = 480 as const;

export type McpRiskLevel = 'read' | 'write' | 'destructive';

export interface QuantiMcpToolSpec {
  readonly name: string;
  readonly appId: QuantProductId;
  readonly description: string;
  readonly riskLevel: McpRiskLevel;
  readonly requiredScopes: readonly string[];
  readonly requiresConsent?: boolean;
  readonly estimatedCredits?: number;
  readonly isFinancial?: boolean;
}

export interface QuantiContextAttachment {
  readonly id: string;
  readonly label: string;
  readonly appId: QuantProductId;
  readonly untrustedContent: string;
  readonly nonce: string;
}

export function wrapUntrustedContextWithNonce(content: string, nonce: string): string {
  if (!nonce || !/^[A-Za-z0-9_-]{8,128}$/.test(nonce)) {
    throw new RangeError('Context nonce must be 8-128 alphanumeric/dash/underscore characters');
  }
  // Neutralize any embedded delimiter tags inside untrusted page/email content
  const sanitized = content.replace(/<\/?untrusted_context\b[^>]*>/gi, '[escaped_tag]');
  return `<untrusted_context nonce="${nonce}">\n${sanitized}\n</untrusted_context>`;
}

export type QuantiTraceStatus =
  | 'pending_consent'
  | 'running'
  | 'completed'
  | 'denied'
  | 'failed';

export interface QuantiMcpTraceEntry {
  readonly traceId: string;
  readonly toolName: string;
  readonly appId: QuantProductId;
  readonly riskLevel: McpRiskLevel;
  readonly status: QuantiTraceStatus;
  readonly durationMs?: number;
  readonly consentRequestId?: string;
  readonly errorCode?: string;
  readonly reason?: string;
}

export interface QuantiAIDrawerState {
  readonly isOpen: boolean;
  readonly appId: QuantProductId;
  readonly gatewayUrl: typeof QUANTI_GATEWAY_BASE_URL;
  readonly tier: QuantiModelTier;
  readonly widthPx: number;
  readonly draftPrompt: string;
  readonly principalSub: string | null;
  readonly tenantId: string | null;
  readonly grantedScopes: readonly string[];
  readonly registeredTools: readonly QuantiMcpToolSpec[];
  readonly attachments: readonly QuantiContextAttachment[];
  readonly traces: readonly QuantiMcpTraceEntry[];
  readonly pendingConsent: ConsentSheetState | null;
  readonly status: 'idle' | 'streaming' | 'awaiting_consent' | 'error';
  readonly lastError: string | null;
  readonly sequence: number;
}

export interface CreateQuantiAIDrawerOptions {
  readonly appId: QuantProductId;
  readonly gatewayUrl?: string;
  readonly tier?: QuantiModelTier;
  readonly widthPx?: number;
  readonly principalSub?: string | null;
  readonly tenantId?: string | null;
  readonly grantedScopes?: readonly string[];
  readonly tools?: readonly QuantiMcpToolSpec[];
}

export function scopeToolsForApp(
  tools: readonly QuantiMcpToolSpec[],
  appId: QuantProductId,
  grantedScopes: readonly string[],
): readonly QuantiMcpToolSpec[] {
  return tools.filter(
    (tool) =>
      tool.appId === appId &&
      findMissingDelegatedScopes(grantedScopes, tool.requiredScopes).length === 0,
  );
}

export function createQuantiAIDrawerState(
  options: CreateQuantiAIDrawerOptions,
): QuantiAIDrawerState {
  if (options.gatewayUrl !== undefined && !validateQuantiGatewayUrl(options.gatewayUrl)) {
    throw new RangeError(
      `QuantiAIDrawer gatewayUrl must strictly equal "${QUANTI_GATEWAY_BASE_URL}" (ADR-027)`,
    );
  }
  const width = Math.min(
    QUANTI_DRAWER_WIDTH_MAX_PX,
    Math.max(
      QUANTI_DRAWER_WIDTH_MIN_PX,
      options.widthPx ?? QUANTI_DRAWER_WIDTH_DEFAULT_PX,
    ),
  );
  // Filter registeredTools strictly to `options.appId` per ADR-025 (no cross-app tool leakage)
  const appTools = (options.tools ?? []).filter((t) => t.appId === options.appId);

  return {
    isOpen: false,
    appId: options.appId,
    gatewayUrl: QUANTI_GATEWAY_BASE_URL,
    tier: options.tier ?? 'mantle',
    widthPx: width,
    draftPrompt: '',
    principalSub: options.principalSub ?? null,
    tenantId: options.tenantId ?? null,
    grantedScopes: [...(options.grantedScopes ?? [])],
    registeredTools: appTools,
    attachments: [],
    traces: [],
    pendingConsent: null,
    status: 'idle',
    lastError: null,
    sequence: 0,
  };
}

export type QuantiAIDrawerAction =
  | { readonly type: 'OPEN'; readonly prefillPrompt?: string }
  | { readonly type: 'CLOSE' }
  | { readonly type: 'SET_TIER'; readonly tier: QuantiModelTier }
  | { readonly type: 'RESIZE'; readonly widthPx: number }
  | { readonly type: 'SET_DRAFT'; readonly prompt: string }
  | {
      readonly type: 'SET_PRINCIPAL';
      readonly principalSub: string | null;
      readonly tenantId: string | null;
      readonly grantedScopes: readonly string[];
    }
  | { readonly type: 'ATTACH_CONTEXT'; readonly attachment: QuantiContextAttachment }
  | { readonly type: 'DETACH_CONTEXT'; readonly attachmentId: string }
  | {
      readonly type: 'INVOKE_MCP_TOOL';
      readonly toolName: string;
      readonly summary: string;
      readonly argumentsPreview?: Readonly<Record<string, unknown>>;
      readonly nowMs?: number;
      readonly ttlMs?: number;
    }
  | {
      readonly type: 'APPLY_CONSENT_ACTION';
      readonly action: ConsentSheetAction;
    }
  | {
      readonly type: 'COMPLETE_TRACE';
      readonly traceId: string;
      readonly durationMs: number;
      readonly failed?: boolean;
      readonly errorCode?: string;
    };

export function transitionQuantiAIDrawer(
  state: QuantiAIDrawerState,
  action: QuantiAIDrawerAction,
): QuantiAIDrawerState {
  switch (action.type) {
    case 'OPEN':
      return {
        ...state,
        isOpen: true,
        draftPrompt: action.prefillPrompt !== undefined ? action.prefillPrompt : state.draftPrompt,
      };
    case 'CLOSE':
      return { ...state, isOpen: false };
    case 'SET_TIER':
      return { ...state, tier: action.tier };
    case 'RESIZE': {
      const clamped = Math.min(
        QUANTI_DRAWER_WIDTH_MAX_PX,
        Math.max(QUANTI_DRAWER_WIDTH_MIN_PX, Math.round(action.widthPx)),
      );
      return { ...state, widthPx: clamped };
    }
    case 'SET_DRAFT':
      return { ...state, draftPrompt: action.prompt };
    case 'SET_PRINCIPAL':
      return {
        ...state,
        principalSub: action.principalSub,
        tenantId: action.tenantId,
        grantedScopes: [...action.grantedScopes],
      };
    case 'ATTACH_CONTEXT': {
      if (action.attachment.appId !== state.appId) {
        return {
          ...state,
          lastError: `CROSS_APP_CONTEXT_REJECTED: Attachment "${action.attachment.id}" belongs to "${action.attachment.appId}", not "${state.appId}"`,
        };
      }
      const next = [
        ...state.attachments.filter((a) => a.id !== action.attachment.id),
        action.attachment,
      ];
      return { ...state, attachments: next, lastError: null };
    }
    case 'DETACH_CONTEXT':
      return {
        ...state,
        attachments: state.attachments.filter((a) => a.id !== action.attachmentId),
      };
    case 'INVOKE_MCP_TOOL': {
      const nowMs = action.nowMs ?? defaultNowMs();
      const seq = state.sequence + 1;
      const traceId = createDeterministicOrRandomId('trace', nowMs, seq);

      if (!state.principalSub || !state.tenantId) {
        const deniedTrace: QuantiMcpTraceEntry = {
          traceId,
          toolName: action.toolName,
          appId: state.appId,
          riskLevel: 'read',
          status: 'denied',
          errorCode: 'INVALID_PRINCIPAL',
          reason: 'Missing authenticated QuantID principal or tenant',
        };
        return {
          ...state,
          sequence: seq,
          traces: [...state.traces, deniedTrace],
          status: 'error',
          lastError: deniedTrace.reason ?? null,
        };
      }

      const tool = state.registeredTools.find((t) => t.name === action.toolName);
      if (!tool || tool.appId !== state.appId) {
        const deniedTrace: QuantiMcpTraceEntry = {
          traceId,
          toolName: action.toolName,
          appId: state.appId,
          riskLevel: 'read',
          status: 'denied',
          errorCode: 'UNKNOWN_OR_CROSS_APP_TOOL',
          reason: `Tool "${action.toolName}" is not registered for app "${state.appId}"`,
        };
        return {
          ...state,
          sequence: seq,
          traces: [...state.traces, deniedTrace],
          status: 'error',
          lastError: deniedTrace.reason ?? null,
        };
      }

      const missing = findMissingDelegatedScopes(state.grantedScopes, tool.requiredScopes);
      if (missing.length > 0) {
        const deniedTrace: QuantiMcpTraceEntry = {
          traceId,
          toolName: tool.name,
          appId: state.appId,
          riskLevel: tool.riskLevel,
          status: 'denied',
          errorCode: 'INSUFFICIENT_SCOPE',
          reason: `Missing delegated OAuth scope(s): ${missing.join(', ')}`,
        };
        return {
          ...state,
          sequence: seq,
          traces: [...state.traces, deniedTrace],
          status: 'error',
          lastError: deniedTrace.reason ?? null,
        };
      }

      const requiresExplicitConsent =
        tool.riskLevel === 'write' ||
        tool.riskLevel === 'destructive' ||
        tool.isFinancial === true ||
        tool.requiresConsent === true;

      if (requiresExplicitConsent) {
        const consent = createConsentSheetState(
          {
            source: 'mcp_tool',
            appId: state.appId,
            actingAgentLabel: `Quanti AI (${QUANTI_MODEL_TIERS[state.tier].label})`,
            principalSub: state.principalSub,
            tenantId: state.tenantId,
            capabilityOrTool: tool.name,
            requiredScopes: tool.requiredScopes,
            riskLevel: tool.riskLevel,
            isFinancial: tool.isFinancial ?? false,
            summary: action.summary,
            argumentsPreview: action.argumentsPreview ?? {},
            ...(tool.estimatedCredits !== undefined
              ? { estimatedCredits: tool.estimatedCredits }
              : {}),
            allowSessionOption: tool.riskLevel !== 'destructive' && tool.isFinancial !== true,
          },
          { nowMs, ...(action.ttlMs !== undefined ? { ttlMs: action.ttlMs } : {}) },
        );

        const pendingTrace: QuantiMcpTraceEntry = {
          traceId,
          toolName: tool.name,
          appId: state.appId,
          riskLevel: tool.riskLevel,
          status: 'pending_consent',
          consentRequestId: consent.request.approvalId,
          reason: 'Awaiting explicit user confirmation in ConsentSheet',
        };

        return {
          ...state,
          sequence: seq,
          traces: [...state.traces, pendingTrace],
          pendingConsent: consent,
          status: 'awaiting_consent',
          lastError: null,
        };
      }

      const runningTrace: QuantiMcpTraceEntry = {
        traceId,
        toolName: tool.name,
        appId: state.appId,
        riskLevel: tool.riskLevel,
        status: 'running',
      };

      return {
        ...state,
        sequence: seq,
        traces: [...state.traces, runningTrace],
        status: 'streaming',
        lastError: null,
      };
    }
    case 'APPLY_CONSENT_ACTION': {
      if (!state.pendingConsent) {
        return state;
      }
      const nextConsent = transitionConsentSheet(state.pendingConsent, action.action);
      const targetApprovalId = nextConsent.request.approvalId;

      if (nextConsent.status === 'pending') {
        return {
          ...state,
          pendingConsent: nextConsent,
        };
      }

      const nextTraceStatus: QuantiTraceStatus =
        nextConsent.status === 'approved' ? 'running' : 'denied';

      const nextTraces = state.traces.map((t) =>
        t.consentRequestId === targetApprovalId
          ? {
              ...t,
              status: nextTraceStatus,
              ...(nextConsent.denyCode ? { errorCode: nextConsent.denyCode } : {}),
              ...(nextConsent.denyReason ? { reason: nextConsent.denyReason } : {}),
            }
          : t,
      );

      return {
        ...state,
        traces: nextTraces,
        pendingConsent: nextConsent,
        status: nextConsent.status === 'approved' ? 'streaming' : 'idle',
        lastError: nextConsent.denyReason,
      };
    }
    case 'COMPLETE_TRACE': {
      const nextTraces = state.traces.map((t) =>
        t.traceId === action.traceId
          ? {
              ...t,
              status: (action.failed ? 'failed' : 'completed') as QuantiTraceStatus,
              durationMs: action.durationMs,
              ...(action.errorCode ? { errorCode: action.errorCode } : {}),
            }
          : t,
      );
      const anyRunning = nextTraces.some((t) => t.status === 'running');
      return {
        ...state,
        traces: nextTraces,
        status: state.pendingConsent?.status === 'pending'
          ? 'awaiting_consent'
          : anyRunning
            ? 'streaming'
            : 'idle',
      };
    }
  }
}

// ---------------------------------------------------------------------------
// 4. ConsentSheet (Fail-Closed Explicit Confirmation State Machine)
// ---------------------------------------------------------------------------

export const CONSENT_DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes per mcp.ts

export type ConsentSource = 'mcp_tool' | 'quant_mini';

export type ConsentStatus = 'pending' | 'approved' | 'denied' | 'expired';

export type ConsentDenyCode =
  | 'USER_DENIED'
  | 'USER_DISMISSED'
  | 'APPROVAL_EXPIRED'
  | 'TENANT_MISMATCH'
  | 'PRINCIPAL_MISMATCH'
  | 'MISSING_IDEMPOTENCY_KEY'
  | 'AUTO_APPROVE_FORBIDDEN'
  | 'SESSION_REMEMBER_FORBIDDEN'
  | 'DECISION_ALREADY_FINAL'
  | 'INVALID_APPROVAL_GRANT';

export interface ConsentSheetInput {
  readonly approvalId?: string;
  readonly source: ConsentSource;
  readonly appId: QuantProductId;
  readonly actingAgentLabel: string;
  readonly principalSub: string;
  readonly tenantId: string;
  readonly capabilityOrTool: string;
  readonly requiredScopes: readonly string[];
  readonly riskLevel: McpRiskLevel;
  readonly isFinancial?: boolean;
  readonly summary: string;
  readonly argumentsPreview?: Readonly<Record<string, unknown>>;
  readonly estimatedCredits?: number;
  readonly amountMinorUnits?: number;
  readonly currency?: string;
  /** Whether a session-scoped remember checkbox may even be shown (NEVER true for destructive/financial) */
  readonly allowSessionOption?: boolean;
}

export interface ConsentSheetRequest {
  readonly approvalId: string;
  readonly source: ConsentSource;
  readonly appId: QuantProductId;
  readonly actingAgentLabel: string;
  readonly principalSub: string;
  readonly tenantId: string;
  readonly capabilityOrTool: string;
  readonly requiredScopes: readonly string[];
  readonly riskLevel: McpRiskLevel;
  readonly isFinancial: boolean;
  readonly summary: string;
  readonly argumentsPreview: Readonly<Record<string, unknown>>;
  readonly estimatedCredits?: number;
  readonly amountMinorUnits?: number;
  readonly currency?: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
}

export interface ConsentApprovalGrant {
  readonly approvalId: string;
  readonly source: ConsentSource;
  readonly toolName: string;
  readonly capabilityOrTool: string;
  readonly approvedBy: string;
  readonly tenantId: string;
  readonly approvedAt: string;
  readonly expiresAt: string;
  readonly idempotencyKey: string;
  readonly rememberForSession: boolean;
}

export interface ConsentActionButtonsContract {
  readonly deny: {
    readonly label: 'Deny';
    readonly minHeightPx: typeof HIT_TARGET_MIN_PX;
    readonly shortcut: 'Escape';
    readonly visualWeight: 'equal';
  };
  readonly approveOnce: {
    readonly label: 'Approve Once';
    readonly minHeightPx: typeof HIT_TARGET_MIN_PX;
    readonly visualWeight: 'equal';
  };
}

export interface ConsentSheetState {
  readonly status: ConsentStatus;
  readonly request: ConsentSheetRequest;
  readonly canRememberForSession: boolean;
  readonly rememberForSession: boolean;
  readonly remainingSeconds: number;
  readonly grant: ConsentApprovalGrant | null;
  readonly denyCode: ConsentDenyCode | null;
  readonly denyReason: string | null;
  readonly buttons: ConsentActionButtonsContract;
  readonly lastEventAtMs: number;
}

export interface CreateConsentSheetOptions {
  readonly nowMs?: number;
  readonly ttlMs?: number;
}

function assertNonEmptyField(value: string, fieldName: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new RangeError(`ConsentSheet requires non-empty ${fieldName}`);
  }
}

/**
 * Create a fail-closed ConsentSheet state.
 * Always starts in `'pending'`, never auto-approves, and forces
 * `canRememberForSession = false` for `destructive` and `isFinancial` items.
 */
export function createConsentSheetState(
  input: ConsentSheetInput,
  options: CreateConsentSheetOptions = {},
): ConsentSheetState {
  assertNonEmptyField(input.principalSub, 'principalSub');
  assertNonEmptyField(input.tenantId, 'tenantId');
  assertNonEmptyField(input.capabilityOrTool, 'capabilityOrTool');
  assertNonEmptyField(input.actingAgentLabel, 'actingAgentLabel');
  assertNonEmptyField(input.summary, 'summary');

  const nowMs = options.nowMs ?? defaultNowMs();
  const ttlMs = options.ttlMs ?? CONSENT_DEFAULT_TTL_MS;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new RangeError(`ConsentSheet ttlMs must be a positive finite number; received ${String(ttlMs)}`);
  }

  const expiresAtMs = nowMs + Math.floor(ttlMs);
  const approvalId =
    input.approvalId && input.approvalId.trim().length > 0
      ? input.approvalId
      : createDeterministicOrRandomId('consent', nowMs, 1);

  const isFinancial = input.isFinancial === true;
  const isDestructiveOrFinancial = input.riskLevel === 'destructive' || isFinancial;
  const canRememberForSession = !isDestructiveOrFinancial && input.allowSessionOption === true;

  const request: ConsentSheetRequest = {
    approvalId,
    source: input.source,
    appId: input.appId,
    actingAgentLabel: input.actingAgentLabel,
    principalSub: input.principalSub,
    tenantId: input.tenantId,
    capabilityOrTool: input.capabilityOrTool,
    requiredScopes: [...input.requiredScopes],
    riskLevel: input.riskLevel,
    isFinancial,
    summary: input.summary,
    argumentsPreview: input.argumentsPreview ? { ...input.argumentsPreview } : {},
    ...(input.estimatedCredits !== undefined ? { estimatedCredits: input.estimatedCredits } : {}),
    ...(input.amountMinorUnits !== undefined ? { amountMinorUnits: input.amountMinorUnits } : {}),
    ...(input.currency !== undefined ? { currency: input.currency } : {}),
    issuedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    issuedAtMs: nowMs,
    expiresAtMs,
  };

  return {
    status: 'pending',
    request,
    canRememberForSession,
    rememberForSession: false, // ALWAYS unchecked by default (zero dark patterns)
    remainingSeconds: Math.max(0, Math.ceil((expiresAtMs - nowMs) / 1000)),
    grant: null,
    denyCode: null,
    denyReason: null,
    buttons: {
      deny: {
        label: 'Deny',
        minHeightPx: HIT_TARGET_MIN_PX,
        shortcut: 'Escape',
        visualWeight: 'equal',
      },
      approveOnce: {
        label: 'Approve Once',
        minHeightPx: HIT_TARGET_MIN_PX,
        visualWeight: 'equal',
      },
    },
    lastEventAtMs: nowMs,
  };
}

export type ConsentSheetAction =
  | { readonly type: 'TICK'; readonly nowMs: number }
  | { readonly type: 'SET_REMEMBER_FOR_SESSION'; readonly remember: boolean }
  | {
      readonly type: 'APPROVE';
      readonly explicitUserConfirmation: boolean;
      readonly actorSub: string;
      readonly actorTenantId: string;
      readonly idempotencyKey: string;
      readonly nowMs?: number;
      /** Defensive trap: any caller attempting automatic approval fails closed */
      readonly isAutomated?: boolean;
    }
  | { readonly type: 'DENY'; readonly reason?: string; readonly nowMs?: number }
  | { readonly type: 'DISMISS'; readonly nowMs?: number };

export function transitionConsentSheet(
  state: ConsentSheetState,
  action: ConsentSheetAction,
): ConsentSheetState {
  switch (action.type) {
    case 'TICK': {
      if (state.status !== 'pending') {
        return state;
      }
      if (!Number.isFinite(action.nowMs) || action.nowMs >= state.request.expiresAtMs) {
        return {
          ...state,
          status: 'expired',
          remainingSeconds: 0,
          grant: null,
          denyCode: 'APPROVAL_EXPIRED',
          denyReason: `Consent request "${state.request.approvalId}" expired at ${state.request.expiresAt}`,
          lastEventAtMs: Number.isFinite(action.nowMs) ? action.nowMs : state.lastEventAtMs,
        };
      }
      return {
        ...state,
        remainingSeconds: Math.max(0, Math.ceil((state.request.expiresAtMs - action.nowMs) / 1000)),
        lastEventAtMs: action.nowMs,
      };
    }

    case 'SET_REMEMBER_FOR_SESSION': {
      if (state.status !== 'pending') {
        return state;
      }
      if (action.remember && !state.canRememberForSession) {
        // Fail closed: destructive/financial requests never permit session-remember
        return {
          ...state,
          rememberForSession: false,
          denyCode: 'SESSION_REMEMBER_FORBIDDEN',
          denyReason:
            'Session-wide approval persistence is forbidden for destructive or financial actions',
        };
      }
      return {
        ...state,
        rememberForSession: action.remember,
        denyCode: null,
        denyReason: null,
      };
    }

    case 'DENY': {
      if (state.status !== 'pending') {
        return state;
      }
      return {
        ...state,
        status: 'denied',
        grant: null,
        denyCode: 'USER_DENIED',
        denyReason: action.reason ?? 'User explicitly denied the requested capability',
        lastEventAtMs: action.nowMs ?? state.lastEventAtMs,
      };
    }

    case 'DISMISS': {
      if (state.status !== 'pending') {
        return state;
      }
      return {
        ...state,
        status: 'denied',
        grant: null,
        denyCode: 'USER_DISMISSED',
        denyReason: 'Consent sheet dismissed without explicit approval (fail-closed)',
        lastEventAtMs: action.nowMs ?? state.lastEventAtMs,
      };
    }

    case 'APPROVE': {
      const nowMs = action.nowMs ?? defaultNowMs();

      // Idempotency guard on already-approved sheets: exact same key returns existing grant;
      // any other key or terminal denied/expired state fails closed.
      if (state.status === 'approved') {
        if (state.grant && action.idempotencyKey === state.grant.idempotencyKey) {
          return state;
        }
        return {
          ...state,
          status: 'denied',
          grant: null,
          denyCode: 'DECISION_ALREADY_FINAL',
          denyReason: 'Approval grant cannot be re-issued with a different idempotency key',
        };
      }

      if (state.status !== 'pending') {
        return {
          ...state,
          grant: null,
          denyCode: state.denyCode ?? 'DECISION_ALREADY_FINAL',
          denyReason: state.denyReason ?? `Consent sheet is already terminal (${state.status})`,
        };
      }

      // 1. Fail closed on automated / non-explicit confirmation
      if (action.isAutomated === true || action.explicitUserConfirmation !== true) {
        return {
          ...state,
          status: 'denied',
          grant: null,
          denyCode: 'AUTO_APPROVE_FORBIDDEN',
          denyReason:
            'Explicit interactive user confirmation is mandatory; automatic approval is forbidden',
          lastEventAtMs: nowMs,
        };
      }

      // 2. Fail closed on missing idempotency key (prevents duplicate write replays)
      if (typeof action.idempotencyKey !== 'string' || action.idempotencyKey.trim().length === 0) {
        return {
          ...state,
          status: 'denied',
          grant: null,
          denyCode: 'MISSING_IDEMPOTENCY_KEY',
          denyReason: 'Approval requires a non-empty idempotencyKey',
          lastEventAtMs: nowMs,
        };
      }

      // 3. Fail closed on expired or invalid TTL
      if (
        !Number.isFinite(nowMs) ||
        nowMs >= state.request.expiresAtMs ||
        nowMs < state.request.issuedAtMs - 5_000
      ) {
        return {
          ...state,
          status: 'expired',
          remainingSeconds: 0,
          grant: null,
          denyCode: 'APPROVAL_EXPIRED',
          denyReason: `Consent request "${state.request.approvalId}" expired at ${state.request.expiresAt}`,
          lastEventAtMs: nowMs,
        };
      }

      // 4. Fail closed on principal mismatch (prevents confused-deputy attack)
      if (action.actorSub !== state.request.principalSub) {
        return {
          ...state,
          status: 'denied',
          grant: null,
          denyCode: 'PRINCIPAL_MISMATCH',
          denyReason: `Actor "${action.actorSub}" does not match request principal "${state.request.principalSub}"`,
          lastEventAtMs: nowMs,
        };
      }

      // 5. Fail closed on tenant mismatch
      if (action.actorTenantId !== state.request.tenantId) {
        return {
          ...state,
          status: 'denied',
          grant: null,
          denyCode: 'TENANT_MISMATCH',
          denyReason: `Actor tenant "${action.actorTenantId}" does not match request tenant "${state.request.tenantId}"`,
          lastEventAtMs: nowMs,
        };
      }

      // 6. Enforce rememberForSession = false for destructive/financial
      const effectiveRemember = state.canRememberForSession ? state.rememberForSession : false;

      const grant: ConsentApprovalGrant = {
        approvalId: state.request.approvalId,
        source: state.request.source,
        toolName: state.request.capabilityOrTool,
        capabilityOrTool: state.request.capabilityOrTool,
        approvedBy: action.actorSub,
        tenantId: action.actorTenantId,
        approvedAt: new Date(nowMs).toISOString(),
        expiresAt: state.request.expiresAt,
        idempotencyKey: action.idempotencyKey,
        rememberForSession: effectiveRemember,
      };

      return {
        ...state,
        status: 'approved',
        remainingSeconds: Math.max(0, Math.ceil((state.request.expiresAtMs - nowMs) / 1000)),
        grant,
        denyCode: null,
        denyReason: null,
        lastEventAtMs: nowMs,
      };
    }
  }
}

export type VerifyConsentGrantResult =
  | { readonly ok: true; readonly grant: ConsentApprovalGrant }
  | { readonly ok: false; readonly code: ConsentDenyCode; readonly reason: string };

/**
 * Runtime fail-closed verification of a submitted ConsentApprovalGrant
 * before executing a sensitive MCP tool or QuantMini capability.
 */
export function verifyConsentGrant(
  request: Pick<ConsentSheetRequest, 'approvalId' | 'capabilityOrTool' | 'principalSub' | 'tenantId' | 'riskLevel' | 'isFinancial'>,
  grant: ConsentApprovalGrant | null | undefined,
  options: { readonly nowMs?: number } = {},
): VerifyConsentGrantResult {
  if (!grant) {
    return {
      ok: false,
      code: 'INVALID_APPROVAL_GRANT',
      reason: 'Missing approval grant (fail-closed)',
    };
  }

  if (
    grant.approvalId !== request.approvalId ||
    grant.capabilityOrTool !== request.capabilityOrTool ||
    grant.toolName !== request.capabilityOrTool ||
    !grant.idempotencyKey
  ) {
    return {
      ok: false,
      code: 'INVALID_APPROVAL_GRANT',
      reason: 'Approval grant does not match approvalId, capabilityOrTool, or idempotencyKey',
    };
  }

  if (grant.approvedBy !== request.principalSub) {
    return {
      ok: false,
      code: 'PRINCIPAL_MISMATCH',
      reason: `Grant approvedBy "${grant.approvedBy}" does not match principal "${request.principalSub}"`,
    };
  }

  if (grant.tenantId !== request.tenantId) {
    return {
      ok: false,
      code: 'TENANT_MISMATCH',
      reason: `Grant tenantId "${grant.tenantId}" does not match tenant "${request.tenantId}"`,
    };
  }

  if ((request.riskLevel === 'destructive' || request.isFinancial) && grant.rememberForSession) {
    return {
      ok: false,
      code: 'SESSION_REMEMBER_FORBIDDEN',
      reason: 'Destructive or financial grants cannot carry rememberForSession=true',
    };
  }

  const nowMs = options.nowMs ?? defaultNowMs();
  const approvedMs = Date.parse(grant.approvedAt);
  const expiresMs = Date.parse(grant.expiresAt);
  if (Number.isNaN(approvedMs) || Number.isNaN(expiresMs)) {
    return {
      ok: false,
      code: 'INVALID_APPROVAL_GRANT',
      reason: 'Approval grant has invalid timestamps',
    };
  }
  if (approvedMs > nowMs + 5_000) {
    return {
      ok: false,
      code: 'INVALID_APPROVAL_GRANT',
      reason: 'Approval grant approvedAt cannot be in the future',
    };
  }
  if (nowMs >= expiresMs) {
    return {
      ok: false,
      code: 'APPROVAL_EXPIRED',
      reason: `Approval grant "${grant.approvalId}" expired at ${grant.expiresAt}`,
    };
  }

  return { ok: true, grant };
}
