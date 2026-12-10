import { suivre } from "@/lib/services/etat";
import { fetchGoogle, GoogleError, jetonGoogle } from "@/lib/google/compte-service";

/**
 * Google Search Console en lecture seule, par le compte de service partagé avec GA4.
 * Le compte de service doit être ajouté comme utilisateur (« Restreint » suffit) sur chaque propriété Search Console.
 * Sans « server-only » : utilisé par le moteur de scan.
 */
const SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";
const API = "https://www.googleapis.com/webmasters/v3";

export class GscError extends GoogleError {}

async function appel<T>(url: string, body?: unknown): Promise<T> {
  return suivre("gsc", async () => {
    let jeton: string;
    try { jeton = await jetonGoogle(SCOPE, "Search Console"); }
    catch (e) { throw e instanceof GoogleError ? new GscError(e.message, e.status) : e; }
    const r = await fetchGoogle(url, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${jeton}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(60000),
    });
    const err = !r.ok ? ((await r.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? "" : "";
    if (r.status === 403 && /has not been used|is disabled/i.test(err)) throw new GscError("API « Google Search Console » non activée dans le projet Google Cloud du compte de service : API et services → Bibliothèque → Google Search Console API → Activer.", 403);
    if (r.status === 403) throw new GscError("Accès refusé à cette propriété Search Console : ajoutez le compte de service comme utilisateur (Paramètres → Utilisateurs et autorisations).", 403);
    if (r.status === 429) throw new GscError("Quota Search Console atteint : réessayez plus tard.", 429);
    if (!r.ok) throw new GscError(`Search Console : ${err || `erreur ${r.status}`}`, r.status);
    return r.json() as Promise<T>;
  });
}

export interface ProprieteGsc { siteUrl: string; permission: string }

/** Propriétés accessibles au compte de service (hors « non validé »). */
export async function proprietesGsc(): Promise<ProprieteGsc[]> {
  const j = await appel<{ siteEntry?: { siteUrl: string; permissionLevel: string }[] }>(`${API}/sites`);
  return (j.siteEntry ?? []).filter((s) => s.permissionLevel !== "siteUnverifiedUser").map((s) => ({ siteUrl: s.siteUrl, permission: s.permissionLevel }));
}

/**
 * Propriété correspondant à un site : la propriété de domaine (sc-domain:exemple.fr) en priorité,
 * sinon la propriété « préfixe d'URL » du même hôte (avec ou sans www, https de préférence).
 */
export function proprietePour(url: string, domaine: string, props: ProprieteGsc[]): ProprieteGsc | null {
  const dom = props.find((p) => p.siteUrl.toLowerCase() === `sc-domain:${domaine.toLowerCase()}`);
  if (dom) return dom;
  let hote: string;
  try { hote = new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return null; }
  const prefixes = props.filter((p) => { try { return /^https?:/.test(p.siteUrl) && new URL(p.siteUrl).hostname.replace(/^www\./, "").toLowerCase() === hote; } catch { return false; } });
  return prefixes.sort((a, b) => Number(b.siteUrl.startsWith("https")) - Number(a.siteUrl.startsWith("https")) || a.siteUrl.length - b.siteUrl.length)[0] ?? null;
}

export interface LigneGsc { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }

export async function performance(siteUrl: string, req: { startDate: string; endDate: string; dimensions?: string[]; rowLimit?: number; type?: string }): Promise<LigneGsc[]> {
  const j = await appel<{ rows?: LigneGsc[] }>(`${API}/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, { type: "web", rowLimit: 1000, ...req, dimensions: req.dimensions ?? [] });
  return (j.rows ?? []).map((r) => ({ keys: r.keys ?? [], clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position }));
}

export interface SitemapGsc { path: string; lastSubmitted?: string; lastDownloaded?: string; isPending?: boolean; isSitemapsIndex?: boolean; warnings?: string; errors?: string; contents?: { type: string; submitted?: string; indexed?: string }[] }

export async function sitemapsGsc(siteUrl: string): Promise<SitemapGsc[]> {
  return (await appel<{ sitemap?: SitemapGsc[] }>(`${API}/sites/${encodeURIComponent(siteUrl)}/sitemaps`)).sitemap ?? [];
}

export interface InspectionGsc {
  url: string;
  verdict: string | null;
  couverture: string | null;
  robots: string | null;
  indexation: string | null;
  dernierPassage: string | null;
  recuperation: string | null;
  canonicalGoogle: string | null;
  canonicalDeclare: string | null;
  resultatsEnrichis: string[];
}

/** Inspection d'URL (index Google) : 2 000 par jour et par propriété. */
export async function inspecter(siteUrl: string, url: string): Promise<InspectionGsc> {
  const j = await appel<{ inspectionResult?: { indexStatusResult?: Record<string, string | undefined>; richResultsResult?: { detectedItems?: { richResultType: string }[] } } }>(
    "https://searchconsole.googleapis.com/v1/urlInspection/index:inspect", { inspectionUrl: url, siteUrl, languageCode: "fr-FR" });
  const s = j.inspectionResult?.indexStatusResult ?? {};
  return {
    url, verdict: s.verdict ?? null, couverture: s.coverageState ?? null, robots: s.robotsTxtState ?? null, indexation: s.indexingState ?? null,
    dernierPassage: s.lastCrawlTime ?? null, recuperation: s.pageFetchState ?? null, canonicalGoogle: s.googleCanonical ?? null, canonicalDeclare: s.userCanonical ?? null,
    resultatsEnrichis: (j.inspectionResult?.richResultsResult?.detectedItems ?? []).map((d) => d.richResultType),
  };
}
