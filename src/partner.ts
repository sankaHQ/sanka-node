/*
 * Hand-written Agent-Native Partner & Vendor Attribution SDK (`sanka-sdk/partner`).
 * Zero runtime dependencies beyond standard Fetch API + optional Node `node:crypto` for Stripe signatures.
 * Preserved across Speakeasy regenerations by `scripts/post-generate.mjs`.
 */

const DEFAULT_API_BASE = "https://api.sanka.com";
const DEFAULT_COOKIE_PARAM = "sk_cid";
const DEFAULT_COOKIE_NAME = "sanka_ref";
const DEFAULT_COOKIE_MAX_AGE_SECONDS = 7_776_000; // 90 days

export type SankaPartnerFetch = typeof fetch;

export class SankaPartnerApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly payload: unknown;

  constructor(message: string, status: number, code: string, payload: unknown) {
    super(message);
    this.name = "SankaPartnerApiError";
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

async function requestPartnerApi<T>({
  baseUrl,
  path,
  method = "GET",
  token,
  query,
  body,
  fetcher = fetch,
}: {
  baseUrl: string;
  path: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  token?: string | null;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  fetcher?: SankaPartnerFetch;
}): Promise<T> {
  const url = new URL(`${baseUrl.replace(/\/+$/, "")}${path}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  const response = await fetcher(url.toString(), {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  let parsed: Record<string, unknown> | null = null;
  try {
    const raw = (await response.json()) as unknown;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      parsed = raw as Record<string, unknown>;
    }
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const err =
      parsed && typeof parsed["error"] === "object" && parsed["error"] !== null
        ? (parsed["error"] as Record<string, unknown>)
        : null;
    const message =
      (typeof err?.["message"] === "string" && err["message"]) ||
      (typeof parsed?.["detail"] === "string" && parsed["detail"]) ||
      `Sanka Partner API returned HTTP ${response.status}`;
    const code =
      (typeof err?.["code"] === "string" && err["code"]) ||
      `HTTP_${response.status}`;
    throw new SankaPartnerApiError(message, response.status, code, parsed);
  }

  if (parsed && "data" in parsed) {
    return parsed["data"] as T;
  }
  return parsed as T;
}

// -- 1st-Party Attribution Helpers (Browser / Next.js Middleware / Edge / Node) -------------

export function extractSankaRefFromUrl(
  urlInput: string | URL,
  cookieParam = DEFAULT_COOKIE_PARAM,
): string | null {
  try {
    const url = typeof urlInput === "string" ? new URL(urlInput) : urlInput;
    const candidate = (
      url.searchParams.get(cookieParam) ||
      url.searchParams.get("sanka_ref") ||
      ""
    ).trim();
    return /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

export function buildSankaRefSetCookieHeader(
  linkCode: string,
  options?: {
    cookieName?: string;
    domain?: string;
    maxAgeSeconds?: number;
    secure?: boolean;
  },
): string {
  const name = options?.cookieName || DEFAULT_COOKIE_NAME;
  const maxAge = options?.maxAgeSeconds ?? DEFAULT_COOKIE_MAX_AGE_SECONDS;
  const secure = options?.secure ?? true;
  const parts = [
    `${name}=${encodeURIComponent(linkCode.trim())}`,
    "Path=/",
    `Max-Age=${Math.max(60, Math.round(maxAge))}`,
    "SameSite=Lax",
  ];
  if (options?.domain) parts.push(`Domain=${options.domain}`);
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function parseSankaRefFromCookieHeader(
  cookieHeader: string | null | undefined,
  cookieName = DEFAULT_COOKIE_NAME,
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key !== cookieName) continue;
    try {
      const value = decodeURIComponent(part.slice(idx + 1).trim());
      return /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(value) ? value : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function renderAttributionScriptHtml(
  cookieParam = DEFAULT_COOKIE_PARAM,
): string {
  const safeParam = cookieParam.replace(/[^A-Za-z0-9_]/g, "") || DEFAULT_COOKIE_PARAM;
  return [
    "<!-- Sanka Partner 1st-Party Attribution -->",
    "<script>",
    "(function(){",
    `  var q = new URLSearchParams(window.location.search);`,
    `  var p = q.get('${safeParam}') || q.get('sanka_ref');`,
    "  if (p && /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(p)) {",
    `    document.cookie = 'sanka_ref=' + encodeURIComponent(p) + '; path=/; max-age=${DEFAULT_COOKIE_MAX_AGE_SECONDS}; SameSite=Lax; Secure';`,
    "  }",
    "})();",
    "</script>",
  ].join("\n");
}

// -- Vendor Provider SDK (`skv_live_...`) ---------------------------------------------------

export type VendorConversionEventType =
  | "signup"
  | "qualified_lead"
  | "subscription_paid"
  | "refund";

export interface RecordVendorConversionInput {
  linkCode: string;
  externalEventId: string;
  eventType?: VendorConversionEventType;
  amountCents?: number;
  currency?: string;
  clickId?: string | null;
  customerRef?: string | null;
  metadata?: Record<string, unknown>;
  occurredAt?: string | Date;
}

export interface VendorConversionRecord {
  id: string;
  program_id: string;
  partner_workspace_id: string | null;
  link_code: string;
  click_id: string | null;
  external_event_id: string;
  event_type: VendorConversionEventType;
  amount_cents: number;
  currency: string;
  status: "recorded" | "pending_settlement" | "confirmed" | "reversed";
  occurred_at: string;
  created_at: string;
  idempotent_replay: boolean;
}

export interface StripeWebhookLikeEvent {
  id: string;
  type: string;
  created?: number;
  data?: {
    object?: Record<string, unknown>;
  };
}

export interface SankaPartnerVendorOptions {
  apiKey: string;
  baseUrl?: string;
  fetcher?: SankaPartnerFetch;
}

function extractStripeSankaRef(obj: Record<string, unknown>): string | null {
  const metadata = obj["metadata"] as Record<string, unknown> | undefined;
  const subDetails = obj["subscription_details"] as Record<string, unknown> | undefined;
  const subMeta = subDetails?.["metadata"] as Record<string, unknown> | undefined;
  const candidates = [
    metadata?.["sanka_ref"],
    subMeta?.["sanka_ref"],
    obj["client_reference_id"],
  ];
  for (const candidate of candidates) {
    if (typeof candidate === "string") {
      const trimmed = candidate.trim();
      if (/^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(trimmed)) {
        return trimmed;
      }
    }
  }
  return null;
}

export class SankaPartnerVendor {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetcher: SankaPartnerFetch;

  constructor(options: SankaPartnerVendorOptions) {
    if (!options.apiKey || !options.apiKey.trim()) {
      throw new Error("SankaPartnerVendor requires a non-empty skv_live_ apiKey.");
    }
    this.apiKey = options.apiKey.trim();
    this.baseUrl = (options.baseUrl || DEFAULT_API_BASE).replace(/\/+$/, "");
    this.fetcher = options.fetcher ?? fetch;
  }

  me(): Promise<Record<string, unknown>> {
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path: "/api/v2/partner-vendor/me",
      token: this.apiKey,
      fetcher: this.fetcher,
    });
  }

  getSnippet(): Promise<Record<string, unknown>> {
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path: "/api/v2/partner-vendor/snippet",
      token: this.apiKey,
      fetcher: this.fetcher,
    });
  }

  recordConversion(input: RecordVendorConversionInput): Promise<VendorConversionRecord> {
    return requestPartnerApi<VendorConversionRecord>({
      baseUrl: this.baseUrl,
      path: "/api/v2/partner-vendor/conversions",
      method: "POST",
      token: this.apiKey,
      fetcher: this.fetcher,
      body: {
        link_code: input.linkCode,
        external_event_id: input.externalEventId,
        event_type: input.eventType ?? "subscription_paid",
        amount_cents: input.amountCents ?? 0,
        currency: (input.currency || "USD").toUpperCase(),
        ...(input.clickId ? { click_id: input.clickId } : {}),
        ...(input.customerRef ? { customer_ref: input.customerRef } : {}),
        ...(input.metadata ? { metadata: input.metadata } : {}),
        ...(input.occurredAt
          ? {
              occurred_at:
                input.occurredAt instanceof Date
                  ? input.occurredAt.toISOString()
                  : input.occurredAt,
            }
          : {}),
      },
    });
  }

  listConversions(limit = 50): Promise<{ items: VendorConversionRecord[]; total: number }> {
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path: "/api/v2/partner-vendor/conversions",
      token: this.apiKey,
      query: { limit },
      fetcher: this.fetcher,
    });
  }

  listApplications(status?: string): Promise<{ items: Record<string, unknown>[]; total: number }> {
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path: "/api/v2/partner-vendor/applications",
      token: this.apiKey,
      ...(status ? { query: { status } } : {}),
      fetcher: this.fetcher,
    });
  }

  decideApplication(
    applicationId: string,
    input: { decision: "approve" | "reject"; reviewNote?: string; customCode?: string },
  ): Promise<Record<string, unknown>> {
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path: `/api/v2/partner-vendor/applications/${encodeURIComponent(applicationId)}/decision`,
      method: "POST",
      token: this.apiKey,
      fetcher: this.fetcher,
      body: {
        decision: input.decision,
        ...(input.reviewNote ? { review_note: input.reviewNote } : {}),
        ...(input.customCode ? { custom_code: input.customCode } : {}),
      },
    });
  }

  /**
   * Drop-in Stripe webhook adapter: maps `checkout.session.completed`, `invoice.paid`,
   * and `charge.refunded` events carrying `metadata.sanka_ref` (or `client_reference_id`)
   * directly into idempotent Sanka Partner conversions.
   * Returns `null` when the Stripe event has no `sanka_ref` attribution or is an ignored type.
   */
  async handleStripeEvent(
    event: StripeWebhookLikeEvent,
  ): Promise<VendorConversionRecord | null> {
    const obj = event.data?.object;
    if (!obj || typeof obj !== "object") return null;
    const linkCode = extractStripeSankaRef(obj);
    if (!linkCode) return null;

    let eventType: VendorConversionEventType | null = null;
    let amountCents = 0;
    let currency = "USD";
    let customerRef: string | null = null;

    if (event.type === "checkout.session.completed") {
      eventType = "subscription_paid";
      amountCents = Number(obj["amount_total"] ?? 0) || 0;
      currency = String(obj["currency"] || "USD").toUpperCase();
      customerRef =
        typeof obj["customer"] === "string"
          ? obj["customer"]
          : typeof obj["customer_email"] === "string"
            ? obj["customer_email"]
            : null;
    } else if (event.type === "invoice.paid") {
      eventType = "subscription_paid";
      amountCents = Number(obj["amount_paid"] ?? 0) || 0;
      currency = String(obj["currency"] || "USD").toUpperCase();
      customerRef = typeof obj["customer"] === "string" ? obj["customer"] : null;
    } else if (event.type === "charge.refunded") {
      eventType = "refund";
      amountCents = Number(obj["amount_refunded"] ?? obj["amount"] ?? 0) || 0;
      currency = String(obj["currency"] || "USD").toUpperCase();
      customerRef = typeof obj["customer"] === "string" ? obj["customer"] : null;
    } else {
      return null;
    }

    return this.recordConversion({
      linkCode,
      externalEventId: `stripe:${event.id}`,
      eventType,
      amountCents: Math.max(0, Math.round(amountCents)),
      currency,
      customerRef,
      metadata: { stripe_event_type: event.type, stripe_event_id: event.id },
      ...(typeof event.created === "number"
        ? { occurredAt: new Date(event.created * 1000).toISOString() }
        : {}),
    });
  }
}

// -- Partner Agent SDK (`skp_live_...` or Zero-Auth Public Catalog) -------------------------

export interface SankaPartnerAgentOptions {
  apiKey?: string | null;
  baseUrl?: string;
  fetcher?: SankaPartnerFetch;
}

export class SankaPartnerAgent {
  private readonly apiKey: string | null;
  private readonly baseUrl: string;
  private readonly fetcher: SankaPartnerFetch;

  constructor(options: SankaPartnerAgentOptions = {}) {
    this.apiKey = options.apiKey?.trim() || null;
    this.baseUrl = (options.baseUrl || DEFAULT_API_BASE).replace(/\/+$/, "");
    this.fetcher = options.fetcher ?? fetch;
  }

  private requireKey(): string {
    if (!this.apiKey) {
      throw new Error(
        "SankaPartnerAgent requires an skp_live_ apiKey for authenticated calls. Issue one at https://partner.sanka.com (API & MCP).",
      );
    }
    return this.apiKey;
  }

  searchPrograms(filters: {
    q?: string;
    category?: string;
    commissionModel?: string;
    minRate?: number;
    minCookieDays?: number;
    network?: string;
    dealReg?: boolean;
    sort?: "verified" | "rate_desc" | "newest" | "name";
    page?: number;
    pageSize?: number;
  } = {}): Promise<Record<string, unknown>> {
    const path = this.apiKey
      ? "/api/v2/partner-agent/programs"
      : "/api/v2/public/partner-directory/programs";
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path,
      token: this.apiKey,
      fetcher: this.fetcher,
      query: {
        q: filters.q,
        category: filters.category,
        commission_model: filters.commissionModel,
        min_rate: filters.minRate,
        min_cookie_days: filters.minCookieDays,
        network: filters.network,
        deal_reg: filters.dealReg,
        sort: filters.sort,
        page: filters.page,
        page_size: filters.pageSize,
      },
    });
  }

  getProgramDetail(slug: string): Promise<Record<string, unknown>> {
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path: `/api/v2/public/partner-directory/programs/${encodeURIComponent(slug)}`,
      fetcher: this.fetcher,
    });
  }

  me(): Promise<Record<string, unknown>> {
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path: "/api/v2/partner-agent/me",
      token: this.requireKey(),
      fetcher: this.fetcher,
    });
  }

  recommendAndApply(input: {
    q?: string;
    category?: string;
    commissionModel?: string;
    minRate?: number;
    minCookieDays?: number;
    network?: string;
    autoApplyNative?: boolean;
    pitchNote?: string;
    limit?: number;
  } = {}): Promise<Record<string, unknown>> {
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path: "/api/v2/partner-agent/recommend",
      method: "POST",
      token: this.requireKey(),
      fetcher: this.fetcher,
      body: {
        auto_apply_native: input.autoApplyNative ?? true,
        source_channel: "agent_api",
        ...(input.q ? { q: input.q } : {}),
        ...(input.category ? { category: input.category } : {}),
        ...(input.commissionModel ? { commission_model: input.commissionModel } : {}),
        ...(input.minRate !== undefined ? { min_rate: input.minRate } : {}),
        ...(input.minCookieDays !== undefined ? { min_cookie_days: input.minCookieDays } : {}),
        ...(input.network ? { network: input.network } : {}),
        ...(input.pitchNote ? { pitch_note: input.pitchNote } : {}),
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
      },
    });
  }

  applyToProgram(
    slugOrId: string,
    input: {
      pitchNote?: string;
      customCode?: string;
      autoAddToStack?: boolean;
      stackBlurb?: string;
    } = {},
  ): Promise<Record<string, unknown>> {
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path: `/api/v2/partner-agent/programs/${encodeURIComponent(slugOrId)}/apply`,
      method: "POST",
      token: this.requireKey(),
      fetcher: this.fetcher,
      body: {
        source_channel: "agent_api",
        ...(input.pitchNote ? { pitch_note: input.pitchNote } : {}),
        ...(input.customCode ? { custom_code: input.customCode } : {}),
        ...(input.autoAddToStack !== undefined ? { auto_add_to_stack: input.autoAddToStack } : {}),
        ...(input.stackBlurb ? { stack_blurb: input.stackBlurb } : {}),
      },
    });
  }

  listApplications(status?: string): Promise<Record<string, unknown>> {
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path: "/api/v2/partner-agent/applications",
      token: this.requireKey(),
      ...(status ? { query: { status } } : {}),
      fetcher: this.fetcher,
    });
  }

  listLinks(): Promise<Record<string, unknown>> {
    return requestPartnerApi({
      baseUrl: this.baseUrl,
      path: "/api/v2/partner-agent/links",
      token: this.requireKey(),
      fetcher: this.fetcher,
    });
  }
}
