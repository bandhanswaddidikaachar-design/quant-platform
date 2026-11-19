/**
 * QuantOS v3.0 — Canonical 11-Repo & 19-App Registry
 *
 * Single source of truth for repository boundaries, live domains, allocated ports,
 * rollout waves, NATS JetStream prefixes, Quanty MCP endpoints, and isolated
 * PostgreSQL databases. Synchronized 1:1 with all 11 REPO_MANIFEST.json files.
 */

export type QuantWave = 'W0' | 'W1' | 'W2' | 'W3';

export type QuantRepoId =
  | 'quant-platform'
  | 'quant-cloud'
  | 'quant-mail'
  | 'quant-drive'
  | 'quant-pim'
  | 'quant-dev'
  | 'quant-workplace'
  | 'quant-ai'
  | 'quant-chat'
  | 'quant-studio'
  | 'quant-social';

export type QuantAppId =
  | 'quant-pay'
  | 'quant-router'
  | 'quant-cloud'
  | 'quant-mail'
  | 'quant-drive'
  | 'quant-calendar'
  | 'quant-contacts'
  | 'quant-git'
  | 'quant-store'
  | 'quant-workplace'
  | 'quant-ai'
  | 'quant-chat'
  | 'quant-maps'
  | 'quant-cooks'
  | 'quant-wave'
  | 'quant-gram'
  | 'quantube'
  | 'quant-max'
  | 'quant-ads';

export type QuantPlatformServiceId =
  | 'quant-identity'
  | 'quant-memory'
  | 'quant-search'
  | 'quant-shield';

export interface QuantRepoSpec {
  readonly id: QuantRepoId;
  readonly wave: QuantWave;
  readonly role: string;
  readonly domains: readonly string[];
  readonly ports: Readonly<Record<string, number>>;
  readonly databases: readonly string[];
  readonly natsPrefix: string;
  readonly mcpEndpoint: string | null;
  readonly apps: readonly QuantAppId[];
}

export interface QuantAppSpec {
  readonly id: QuantAppId;
  readonly displayName: string;
  readonly repoId: QuantRepoId;
  readonly wave: QuantWave;
  readonly domain: string;
  readonly ports: Readonly<Record<string, number>>;
  readonly primaryPort: number;
  readonly database: string | null;
  readonly natsPrefix: string;
  readonly mcpEndpoint: string | null;
  readonly accentColor: string;
  readonly summary: string;
}

export interface QuantPlatformServiceSpec {
  readonly id: QuantPlatformServiceId;
  readonly displayName: string;
  readonly repoId: 'quant-platform';
  readonly wave: 'W0';
  readonly domain: string;
  readonly port: number;
  readonly database: string | null;
  readonly natsPrefix: string;
  readonly summary: string;
}

export interface PortAllocation {
  readonly port: number;
  readonly repoId: QuantRepoId;
  readonly service: string;
}

export interface PortCollision {
  readonly port: number;
  readonly owners: readonly PortAllocation[];
}

/**
 * Canonical 11-repository QuantOS domain-bounded topology.
 */
export const QUANT_REPOS: Readonly<Record<QuantRepoId, QuantRepoSpec>> = {
  'quant-platform': {
    id: 'quant-platform',
    wave: 'W0',
    role: 'Unified OS Spine (Core SDK, Identity, QuantPay, QuantRouter, QuantMemory, QuantSearch, QuantShield, Infra/CI)',
    domains: [
      'auth.quantrinity.in',
      'pay.quantrinity.in',
      'router.quantrinity.in',
      'api.quantrinity.in',
    ],
    ports: {
      identity: 4001,
      pay: 4002,
      router: 4003,
      memory: 4004,
      search: 4005,
      shield: 4006,
    },
    databases: [
      'quant_identity',
      'quant_pay',
      'quant_router',
      'quant_memory',
      'quant_shield',
    ],
    natsPrefix: 'quant.platform',
    mcpEndpoint: '/mcp',
    apps: ['quant-pay', 'quant-router'],
  },
  'quant-cloud': {
    id: 'quant-cloud',
    wave: 'W0',
    role: 'Full Sovereign AWS + Cloudflare + Vercel Cloud (Firecracker/E2B MicroVMs, RustFS/SeaweedFS S3, Pingora Edge/WAF, CloudNativePG, Valkey, vLLM GPU, 1-Click Domains)',
    domains: ['cloud.quantrinity.in'],
    ports: {
      controlPlane: 4100,
      edgeProxy: 443,
    },
    databases: ['quant_cloud'],
    natsPrefix: 'quant.cloud',
    mcpEndpoint: '/mcp',
    apps: ['quant-cloud'],
  },
  'quant-mail': {
    id: 'quant-mail',
    wave: 'W1',
    role: 'Independent Sovereign Email (Mox Mail Server + Mail-0/Zero Unified AI Inbox + Gmail/Outlook/IMAP Sync)',
    domains: ['quantmail.in'],
    ports: {
      web: 3000,
      api: 4200,
      smtp: 25,
      imap: 993,
    },
    databases: ['quant_mail'],
    natsPrefix: 'quant.mail',
    mcpEndpoint: '/mcp',
    apps: ['quant-mail'],
  },
  'quant-drive': {
    id: 'quant-drive',
    wave: 'W1',
    role: 'Independent Sovereign Cloud Drive + On-Device Rust/WASM Docs, Sheets, Slides, PDF Viewer & Editor',
    domains: ['drive.quantrinity.in'],
    ports: {
      web: 3001,
      api: 4210,
    },
    databases: ['quant_drive'],
    natsPrefix: 'quant.drive',
    mcpEndpoint: '/mcp',
    apps: ['quant-drive'],
  },
  'quant-pim': {
    id: 'quant-pim',
    wave: 'W1',
    role: 'Independent QuantCalendar (CalDAV/Booking) + QuantContacts (CardDAV + Truecaller-Killer Live AI Call Screener & Spam Caller-ID Graph)',
    domains: ['calendar.quantrinity.in', 'contacts.quantrinity.in'],
    ports: {
      calendarApi: 4220,
      contactsApi: 4221,
      callScreener: 4222,
    },
    databases: ['quant_calendar', 'quant_contacts'],
    natsPrefix: 'quant.pim',
    mcpEndpoint: '/mcp',
    apps: ['quant-calendar', 'quant-contacts'],
  },
  'quant-dev': {
    id: 'quant-dev',
    wave: 'W1',
    role: 'Independent Developer Empire: QuantGit (GitHub + Hugging Face + OpenCode + OpenHands wired to QuantRouter & QuantCloud) + QuantStore Marketplace',
    domains: ['git.quantrinity.in', 'store.quantrinity.in'],
    ports: {
      gitWeb: 3003,
      gitApi: 4230,
      storeApi: 4231,
    },
    databases: ['quant_git', 'quant_store'],
    natsPrefix: 'quant.dev',
    mcpEndpoint: '/mcp',
    apps: ['quant-git', 'quant-store'],
  },
  'quant-workplace': {
    id: 'quant-workplace',
    wave: 'W2',
    role: 'Thin Zero-DB Federated Workspace Shell built AFTER Mail, Drive, Calendar, Contacts, and Git are live',
    domains: ['workplace.quantrinity.in'],
    ports: {
      web: 3004,
    },
    databases: [],
    natsPrefix: 'quant.workplace',
    mcpEndpoint: null,
    apps: ['quant-workplace'],
  },
  'quant-ai': {
    id: 'quant-ai',
    wave: 'W1',
    role: 'Quanty — Omnipresent Personal AI OS (Hermes Self-Growing Skills + OpenClaw Always-On Daemon + LiveKit Voice Orb + Tauri v2 Desktop Agent)',
    domains: ['ai.quantrinity.in'],
    ports: {
      web: 3005,
      api: 4240,
    },
    databases: ['quant_ai'],
    natsPrefix: 'quant.ai',
    mcpEndpoint: '/mcp',
    apps: ['quant-ai'],
  },
  'quant-chat': {
    id: 'quant-chat',
    wave: 'W2',
    role: 'WeChat + Snapchat Killer Super-App (Mini-Programs, In-Chat QuantPay, Camera AR Lenses, Ephemeral Snaps, Streaks, Live Snap Map, HD Calls) + QuantMaps',
    domains: ['chat.quantrinity.in', 'maps.quantrinity.in'],
    ports: {
      web: 3006,
      api: 4250,
      mapsApi: 4251,
    },
    databases: ['quant_chat', 'quant_maps'],
    natsPrefix: 'quant.chat',
    mcpEndpoint: '/mcp',
    apps: ['quant-chat', 'quant-maps'],
  },
  'quant-studio': {
    id: 'quant-studio',
    wave: 'W2',
    role: 'QuantCooks — Higgsfield AI 3D/Video + Full ArtCraft Adobe/CapCut/Figma Rust/WASM Creative Suite (Godot, Bevy, Babylon.js, TripoSR, OpenCut, Graphite)',
    domains: ['cooks.quantrinity.in'],
    ports: {
      web: 3007,
      api: 4260,
    },
    databases: ['quant_studio'],
    natsPrefix: 'quant.studio',
    mcpEndpoint: '/mcp',
    apps: ['quant-cooks'],
  },
  'quant-social': {
    id: 'quant-social',
    wave: 'W3',
    role: 'Social, Media, Gaming & Ads Flywheel (ATProto PDS + QuantWave [X] + QuantGram [IG/Reels] + QuanTube [YouTube/Live] + QuantMax [WePlay] + QuantAds)',
    domains: [
      'wave.quantrinity.in',
      'gram.quantrinity.in',
      'tube.quantrinity.in',
      'max.quantrinity.in',
      'ads.quantrinity.in',
    ],
    ports: {
      pds: 4270,
      wave: 3008,
      gram: 3009,
      tube: 3010,
      max: 3011,
      ads: 3012,
    },
    databases: [
      'quant_pds',
      'quant_wave',
      'quant_gram',
      'quant_tube',
      'quant_max',
      'quant_ads',
    ],
    natsPrefix: 'quant.social',
    mcpEndpoint: '/mcp',
    apps: ['quant-wave', 'quant-gram', 'quantube', 'quant-max', 'quant-ads'],
  },
} as const;

/**
 * Canonical 19 QuantOS flagship applications spanning the 11 repositories.
 */
export const QUANT_APPS: Readonly<Record<QuantAppId, QuantAppSpec>> = {
  'quant-pay': {
    id: 'quant-pay',
    displayName: 'QuantPay',
    repoId: 'quant-platform',
    wave: 'W0',
    domain: 'pay.quantrinity.in',
    ports: { pay: 4002 },
    primaryPort: 4002,
    database: 'quant_pay',
    natsPrefix: 'quant.pay',
    mcpEndpoint: '/mcp',
    accentColor: '#FF7A00',
    summary: 'Sovereign payment switch, double-entry Quant Credits ledger, and fail-closed UsageGate',
  },
  'quant-router': {
    id: 'quant-router',
    displayName: 'QuantRouter',
    repoId: 'quant-platform',
    wave: 'W0',
    domain: 'router.quantrinity.in',
    ports: { router: 4003 },
    primaryPort: 4003,
    database: 'quant_router',
    natsPrefix: 'quant.router',
    mcpEndpoint: '/mcp',
    accentColor: '#FF9B3D',
    summary: 'BYO-subscription multi-provider AI proxy pooling user keys with Quant Credits & vLLM failover',
  },
  'quant-cloud': {
    id: 'quant-cloud',
    displayName: 'QuantCloud',
    repoId: 'quant-cloud',
    wave: 'W0',
    domain: 'cloud.quantrinity.in',
    ports: { controlPlane: 4100, edgeProxy: 443 },
    primaryPort: 4100,
    database: 'quant_cloud',
    natsPrefix: 'quant.cloud',
    mcpEndpoint: '/mcp',
    accentColor: '#38BDF8',
    summary: 'Sovereign cloud compute, Firecracker/E2B MicroVMs, S3 object storage, Edge WAF, and 1-click domains',
  },
  'quant-mail': {
    id: 'quant-mail',
    displayName: 'QuantMail',
    repoId: 'quant-mail',
    wave: 'W1',
    domain: 'quantmail.in',
    ports: { web: 3000, api: 4200, smtp: 25, imap: 993 },
    primaryPort: 3000,
    database: 'quant_mail',
    natsPrefix: 'quant.mail',
    mcpEndpoint: '/mcp',
    accentColor: '#FF7A00',
    summary: 'Sovereign SMTP/IMAP email server and AI-native unified inbox',
  },
  'quant-drive': {
    id: 'quant-drive',
    displayName: 'QuantDrive',
    repoId: 'quant-drive',
    wave: 'W1',
    domain: 'drive.quantrinity.in',
    ports: { web: 3001, api: 4210 },
    primaryPort: 3001,
    database: 'quant_drive',
    natsPrefix: 'quant.drive',
    mcpEndpoint: '/mcp',
    accentColor: '#16A34A',
    summary: 'Sovereign cloud storage with on-device Rust/WASM Docs, Sheets, Slides, and PDF editors',
  },
  'quant-calendar': {
    id: 'quant-calendar',
    displayName: 'QuantCalendar',
    repoId: 'quant-pim',
    wave: 'W1',
    domain: 'calendar.quantrinity.in',
    ports: { calendarApi: 4220 },
    primaryPort: 4220,
    database: 'quant_calendar',
    natsPrefix: 'quant.calendar',
    mcpEndpoint: '/mcp',
    accentColor: '#3B82F6',
    summary: 'CalDAV scheduling, smart availability, and booking engine',
  },
  'quant-contacts': {
    id: 'quant-contacts',
    displayName: 'QuantContacts',
    repoId: 'quant-pim',
    wave: 'W1',
    domain: 'contacts.quantrinity.in',
    ports: { contactsApi: 4221, callScreener: 4222 },
    primaryPort: 4221,
    database: 'quant_contacts',
    natsPrefix: 'quant.contacts',
    mcpEndpoint: '/mcp',
    accentColor: '#0EA5E9',
    summary: 'CardDAV address book, spam caller-ID graph, and live AI Call Screener with 1-tap barge-in',
  },
  'quant-git': {
    id: 'quant-git',
    displayName: 'QuantGit',
    repoId: 'quant-dev',
    wave: 'W1',
    domain: 'git.quantrinity.in',
    ports: { gitWeb: 3003, gitApi: 4230 },
    primaryPort: 3003,
    database: 'quant_git',
    natsPrefix: 'quant.git',
    mcpEndpoint: '/mcp',
    accentColor: '#F97316',
    summary: 'Git + AI model/dataset hosting with autonomous coding agents wired to QuantRouter & QuantCloud',
  },
  'quant-store': {
    id: 'quant-store',
    displayName: 'QuantStore',
    repoId: 'quant-dev',
    wave: 'W1',
    domain: 'store.quantrinity.in',
    ports: { storeApi: 4231 },
    primaryPort: 4231,
    database: 'quant_store',
    natsPrefix: 'quant.store',
    mcpEndpoint: '/mcp',
    accentColor: '#A855F7',
    summary: 'Marketplace for Mini-Apps, Quanty MCP skills, and AI models',
  },
  'quant-workplace': {
    id: 'quant-workplace',
    displayName: 'QuantWorkplace',
    repoId: 'quant-workplace',
    wave: 'W2',
    domain: 'workplace.quantrinity.in',
    ports: { web: 3004 },
    primaryPort: 3004,
    database: null,
    natsPrefix: 'quant.workplace',
    mcpEndpoint: null,
    accentColor: '#FF7A00',
    summary: 'Thin zero-DB federated workspace shell uniting Mail, Drive, Calendar, Contacts, and Git',
  },
  'quant-ai': {
    id: 'quant-ai',
    displayName: 'QuantAI',
    repoId: 'quant-ai',
    wave: 'W1',
    domain: 'ai.quantrinity.in',
    ports: { web: 3005, api: 4240 },
    primaryPort: 3005,
    database: 'quant_ai',
    natsPrefix: 'quant.ai',
    mcpEndpoint: '/mcp',
    accentColor: '#8B5CF6',
    summary: 'Quanty omnipresent personal AI OS, voice orb, self-growing skills, and desktop agent',
  },
  'quant-chat': {
    id: 'quant-chat',
    displayName: 'QuantChat',
    repoId: 'quant-chat',
    wave: 'W2',
    domain: 'chat.quantrinity.in',
    ports: { web: 3006, api: 4250 },
    primaryPort: 3006,
    database: 'quant_chat',
    natsPrefix: 'quant.chat',
    mcpEndpoint: '/mcp',
    accentColor: '#10B981',
    summary: 'Super-app messaging with QuickJS Mini-Programs, in-chat QuantPay, AR lenses, snaps, and HD calls',
  },
  'quant-maps': {
    id: 'quant-maps',
    displayName: 'QuantMaps',
    repoId: 'quant-chat',
    wave: 'W2',
    domain: 'maps.quantrinity.in',
    ports: { mapsApi: 4251 },
    primaryPort: 4251,
    database: 'quant_maps',
    natsPrefix: 'quant.maps',
    mcpEndpoint: '/mcp',
    accentColor: '#22C55E',
    summary: 'Protomaps + MapLibre + Valhalla sovereign navigation and live Snap Map',
  },
  'quant-cooks': {
    id: 'quant-cooks',
    displayName: 'QuantCooks',
    repoId: 'quant-studio',
    wave: 'W2',
    domain: 'cooks.quantrinity.in',
    ports: { web: 3007, api: 4260 },
    primaryPort: 3007,
    database: 'quant_studio',
    natsPrefix: 'quant.studio',
    mcpEndpoint: '/mcp',
    accentColor: '#EC4899',
    summary: 'AI 3D/video pipeline + ArtCraft 10-app Rust/WASM creative suite + OpenCut + Graphite',
  },
  'quant-wave': {
    id: 'quant-wave',
    displayName: 'QuantWave',
    repoId: 'quant-social',
    wave: 'W3',
    domain: 'wave.quantrinity.in',
    ports: { wave: 3008, pds: 4270 },
    primaryPort: 3008,
    database: 'quant_wave',
    natsPrefix: 'quant.wave',
    mcpEndpoint: '/mcp',
    accentColor: '#06B6D4',
    summary: 'ATProto-powered microblogging, real-time discourse, and open social graph',
  },
  'quant-gram': {
    id: 'quant-gram',
    displayName: 'QuantGram',
    repoId: 'quant-social',
    wave: 'W3',
    domain: 'gram.quantrinity.in',
    ports: { gram: 3009, pds: 4270 },
    primaryPort: 3009,
    database: 'quant_gram',
    natsPrefix: 'quant.gram',
    mcpEndpoint: '/mcp',
    accentColor: '#E11D48',
    summary: 'Visual storytelling, short-form Reels, and creator photography feed',
  },
  quantube: {
    id: 'quantube',
    displayName: 'QuanTube',
    repoId: 'quant-social',
    wave: 'W3',
    domain: 'tube.quantrinity.in',
    ports: { tube: 3010, pds: 4270 },
    primaryPort: 3010,
    database: 'quant_tube',
    natsPrefix: 'quant.tube',
    mcpEndpoint: '/mcp',
    accentColor: '#F43F5E',
    summary: 'Long-form video, live streaming, and sovereign music distribution',
  },
  'quant-max': {
    id: 'quant-max',
    displayName: 'QuantMax',
    repoId: 'quant-social',
    wave: 'W3',
    domain: 'max.quantrinity.in',
    ports: { max: 3011, pds: 4270 },
    primaryPort: 3011,
    database: 'quant_max',
    natsPrefix: 'quant.max',
    mcpEndpoint: '/mcp',
    accentColor: '#F59E0B',
    summary: 'Real-time voice party rooms and multiplayer social games powered by Nakama & Colyseus',
  },
  'quant-ads': {
    id: 'quant-ads',
    displayName: 'QuantAds',
    repoId: 'quant-social',
    wave: 'W3',
    domain: 'ads.quantrinity.in',
    ports: { ads: 3012 },
    primaryPort: 3012,
    database: 'quant_ads',
    natsPrefix: 'quant.ads',
    mcpEndpoint: '/mcp',
    accentColor: '#059669',
    summary: 'Programmatic ad exchange, creator monetization, and privacy-safe campaign analytics',
  },
} as const;

/**
 * Underlying spine services hosted inside `quant-platform` alongside QuantPay & QuantRouter.
 */
export const QUANT_PLATFORM_SERVICES: Readonly<
  Record<QuantPlatformServiceId, QuantPlatformServiceSpec>
> = {
  'quant-identity': {
    id: 'quant-identity',
    displayName: 'QuantIdentity',
    repoId: 'quant-platform',
    wave: 'W0',
    domain: 'auth.quantrinity.in',
    port: 4001,
    database: 'quant_identity',
    natsPrefix: 'quant.identity',
    summary: 'Ory Kratos + Hydra OIDC/JWKS identity root (UUIDv7 + @quantmail.in + ATProto DID)',
  },
  'quant-memory': {
    id: 'quant-memory',
    displayName: 'QuantMemory',
    repoId: 'quant-platform',
    wave: 'W0',
    domain: 'api.quantrinity.in',
    port: 4004,
    database: 'quant_memory',
    natsPrefix: 'quant.memory',
    summary: 'Cross-app semantic vector memory powered by pgvector & Qdrant',
  },
  'quant-search': {
    id: 'quant-search',
    displayName: 'QuantSearch',
    repoId: 'quant-platform',
    wave: 'W0',
    domain: 'api.quantrinity.in',
    port: 4005,
    database: null,
    natsPrefix: 'quant.search',
    summary: 'Instant Cmd+K federated full-text search powered by Meilisearch',
  },
  'quant-shield': {
    id: 'quant-shield',
    displayName: 'QuantShield',
    repoId: 'quant-platform',
    wave: 'W0',
    domain: 'api.quantrinity.in',
    port: 4006,
    database: 'quant_shield',
    natsPrefix: 'quant.shield',
    summary: 'Coraza WAF, OpenBao secrets, and abuse/risk protection layer',
  },
} as const;

export const QUANT_REPO_LIST: readonly QuantRepoSpec[] = Object.values(QUANT_REPOS);
export const QUANT_APP_LIST: readonly QuantAppSpec[] = Object.values(QUANT_APPS);
export const QUANT_PLATFORM_SERVICE_LIST: readonly QuantPlatformServiceSpec[] =
  Object.values(QUANT_PLATFORM_SERVICES);

function normalizeDomain(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
}

export function getRepo(id: QuantRepoId): QuantRepoSpec {
  return QUANT_REPOS[id];
}

export function getApp(id: QuantAppId): QuantAppSpec {
  return QUANT_APPS[id];
}

export function getRepoByDomain(domain: string): QuantRepoSpec | undefined {
  const normalized = normalizeDomain(domain);
  return QUANT_REPO_LIST.find((repo) => repo.domains.includes(normalized));
}

export function getAppByDomain(domain: string): QuantAppSpec | undefined {
  const normalized = normalizeDomain(domain);
  return QUANT_APP_LIST.find((app) => app.domain === normalized);
}

export function getReposByWave(wave: QuantWave): readonly QuantRepoSpec[] {
  return QUANT_REPO_LIST.filter((repo) => repo.wave === wave);
}

export function getAppsByWave(wave: QuantWave): readonly QuantAppSpec[] {
  return QUANT_APP_LIST.filter((app) => app.wave === wave);
}

export function getAppsByRepo(repoId: QuantRepoId): readonly QuantAppSpec[] {
  return QUANT_APP_LIST.filter((app) => app.repoId === repoId);
}

export function getAllAllocatedPorts(): readonly PortAllocation[] {
  const allocations: PortAllocation[] = [];
  for (const repo of QUANT_REPO_LIST) {
    for (const [service, port] of Object.entries(repo.ports)) {
      allocations.push({ port, repoId: repo.id, service });
    }
  }
  return allocations.sort((a, b) => a.port - b.port);
}

export function detectPortCollisions(): readonly PortCollision[] {
  const byPort = new Map<number, PortAllocation[]>();
  for (const allocation of getAllAllocatedPorts()) {
    const existing = byPort.get(allocation.port);
    if (existing) {
      existing.push(allocation);
    } else {
      byPort.set(allocation.port, [allocation]);
    }
  }

  const collisions: PortCollision[] = [];
  for (const [port, owners] of byPort.entries()) {
    if (owners.length > 1) {
      collisions.push({ port, owners });
    }
  }
  return collisions;
}

export function getMcpEndpointUrl(
  appOrRepoId: QuantAppId | QuantRepoId,
  options: { local?: boolean; protocol?: 'https' | 'http' } = {},
): string | null {
  const isApp = appOrRepoId in QUANT_APPS;
  if (isApp) {
    const app = QUANT_APPS[appOrRepoId as QuantAppId];
    if (!app.mcpEndpoint) return null;
    if (options.local) {
      return `http://127.0.0.1:${app.primaryPort}${app.mcpEndpoint}`;
    }
    const protocol = options.protocol ?? 'https';
    return `${protocol}://${app.domain}${app.mcpEndpoint}`;
  }

  const repo = QUANT_REPOS[appOrRepoId as QuantRepoId];
  if (!repo || !repo.mcpEndpoint) return null;
  if (options.local) {
    const firstPort = Object.values(repo.ports)[0];
    if (firstPort === undefined) return null;
    return `http://127.0.0.1:${firstPort}${repo.mcpEndpoint}`;
  }
  const primaryDomain = repo.domains[0];
  if (!primaryDomain) return null;
  const protocol = options.protocol ?? 'https';
  return `${protocol}://${primaryDomain}${repo.mcpEndpoint}`;
}
