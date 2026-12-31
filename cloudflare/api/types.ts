/**
 * The parts of the Workers runtime the API uses, declared here so the repository needs no workers-types dependency
 * and `tsc` checks these files with the rest of the project.
 */

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: { changes?: number; last_row_id?: number };
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}

export interface R2ObjectBody {
  text(): Promise<string>;
}

export interface R2Bucket {
  get(key: string): Promise<R2ObjectBody | null>;
  put(key: string, value: string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface DurableObjectId {
  toString(): string;
}

export interface DurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

export interface DurableObjectNamespace {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): DurableObjectStub;
}

export interface DurableObjectStorage {
  get<T>(key: string): Promise<T | undefined>;
  /** `allowUnconfirmed`: outgoing messages are not held until the write is confirmed (it may be lost to an eviction) */
  put<T>(key: string, value: T, options?: { allowUnconfirmed?: boolean }): Promise<void>;
  delete(key: string): Promise<boolean>;
  setAlarm(scheduledTimeMs: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  deleteAll(): Promise<void>;
}

/** The server end of a WebSocket accepted by a Durable Object */
export interface ServerSocket {
  send(message: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
  readyState: number;
}

export interface DurableObjectState {
  storage: DurableObjectStorage;
  acceptWebSocket(ws: ServerSocket, tags?: string[]): void;
  getWebSockets(tag?: string): ServerSocket[];
  setWebSocketAutoResponse(pair: unknown): void;
  /** When the runtime last answered this socket's ping for the object (setWebSocketAutoResponse); null if never */
  getWebSocketAutoResponseTimestamp?(ws: ServerSocket): Date | null;
}

/** Bindings and settings of the librecorsa.org Worker (wrangler.jsonc); every online feature is optional */
export interface Env {
  ASSETS: { fetch(request: Request | URL | string): Promise<Response> };
  LARGE_ASSETS: unknown;
  /** Room server: pairs the players of a room code */
  ROOMS?: DurableObjectNamespace;
  /** Scheduled races: the room that runs one race slot */
  RACES?: DurableObjectNamespace;
  /** Lap boards */
  BOARD_DB?: D1Database;
  GHOSTS?: R2Bucket;
  /** Limits how often one address may open a room connection */
  ROOM_LIMIT?: RateLimit;
  /** "on" / "off" switches (wrangler.jsonc `vars`); anything but "on" is off */
  ONLINE_ROOMS?: string;
  ONLINE_RACES?: string;
  ONLINE_BOARD?: string;
  /** The career board (career-board.ts): "on" with ONLINE_BOARD; anything else is off (the default) */
  ONLINE_CAREERS?: string;
  /** Race A, B and C (src/lib/net/race-series.ts) instead of one race a slot: "on", or the UTC day they begin ("2027-01-04") */
  RACE_SERIES?: string;
  /** Seconds between scheduled races while RACE_SERIES is off (default 900) */
  RACE_SLOT_S?: string;
  /** Cloudflare TURN key (secrets); without them rooms connect directly only */
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  /** Extra origins allowed to call the API, comma separated (local development: .dev.vars) */
  DEV_ORIGINS?: string;
  /** The anonymous usage counter (usage.ts): its switch, and how often one address may report */
  ONLINE_USAGE?: string;
  USAGE_LIMIT?: RateLimit;
  /** The live count (presence.ts): the one object that counts the tabs, its switch, and how often one address may connect or beat */
  PRESENCE?: DurableObjectNamespace;
  ONLINE_LIVE?: string;
  LIVE_LIMIT?: RateLimit;
  /**
   * Online race control in the open races (race.ts, src/lib/net/steward): "log" (the default) judges and logs for the
   * owner's review and applies nothing, "enforce" applies its calls, "off" runs none
   */
  STEWARD_MODE?: string;
  /**
   * Race control's blue flags (src/lib/net/steward/blue-flag-rule.ts): applied whatever STEWARD_MODE says unless it is
   * "off"; "off" here turns them off (default on)
   */
  BLUE_FLAGS?: string;
  /**
   * "on" (with STEWARD_MODE "enforce"): a driver on the safety ghost (safety-rating.ts: under the ghost line, until back
   * over its exit line) races the open races as a ghost (default off)
   */
  SAFETY_GHOSTS?: string;
  /** "on" (with race control not "off"): a new driver races their first three open races as a ghost (default off) */
  SAFETY_PROBATION?: string;
  /** Key of the private admin numbers (admin.ts), a secret; without it the route does not answer */
  ADMIN_KEY?: string;
  /** How often one address may call an admin route or a path the API doesn't serve (both answer alike) */
  ADMIN_LIMIT?: RateLimit;
  /** How often one address may upload a lap or change a driver name, before either touches the database */
  BOARD_LIMIT?: RateLimit;
  /** Dedicated read rate limit for /api/badges (separate from BOARD_LIMIT so badge reads never block lap uploads) */
  BADGES_LIMIT?: RateLimit;
  /** SHA-256 (hex) of the game maker's driver key, comma separated for more than one: the names it holds wear the
   * Creator badge (awards.ts). Not a secret by need (a hash of a random key), set as one to keep it out of the repo */
  CREATOR_KEY_HASH?: string;
  /** Buy Me a Coffee's webhook signing secret (support.ts), a secret: without it the webhook and the supporter routes
   * don't answer */
  BMC_WEBHOOK_SECRET?: string;
  /** Dedicated read rate limit for /api/drivers/profile */
  PROFILE_LIMIT?: RateLimit;
  /** Dedicated read rate limit for /api/stats and /api/stats/* */
  STATS_LIMIT?: RateLimit;
  /** Cloudflare's own numbers on the admin page (analytics.ts): a read-only analytics token (a secret), the account,
   * and optionally the boards' database and the site's zone */
  CF_ANALYTICS_TOKEN?: string;
  ANALYTICS_ACCOUNT_ID?: string;
  ANALYTICS_D1_ID?: string;
  ANALYTICS_ZONE_ID?: string;
  /** Player accounts (accounts/): their database, their switch, and how often one address may start a sign-in or use a
   * link code (AUTH_LIMIT) and read or write a cloud save (SAVE_LIMIT) */
  ACCOUNTS_DB?: D1Database;
  ONLINE_ACCOUNTS?: string;
  AUTH_LIMIT?: RateLimit;
  SAVE_LIMIT?: RateLimit;
  /** The Discord and Google OAuth clients (secrets): each sign-in is offered only once both of its values are set */
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

/** `new WebSocketPair()` and friends exist only in the Workers runtime */
export interface WorkersGlobals {
  WebSocketPair: new () => { 0: WebSocket; 1: ServerSocket };
  WebSocketRequestResponsePair: new (request: string, response: string) => unknown;
}

export const workers = globalThis as unknown as WorkersGlobals;
