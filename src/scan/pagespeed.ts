import { suivre } from "@/lib/services/etat";

/** Résultat PageSpeed Insights d'une page, pour une stratégie (mobile ou bureau). */
export interface PageSpeed {
  score: number | null;
  terrain: { lcp?: number; inp?: number; cls?: number; categorie?: string } | null;
  labo: { lcp?: number; cls?: number; tbt?: number };
  url: string;
}

interface ReponsePsi {
  error?: { code?: number; message?: string; errors?: { reason?: string }[]; details?: { reason?: string }[] };
  loadingExperience?: { overall_category?: string; metrics?: Record<string, { percentile: number }> };
  lighthouseResult?: { runtimeError?: { code?: string; message?: string }; categories?: { performance?: { score: number | null } }; audits?: Record<string, { numericValue?: number }> };
}

/** Message clair pour une erreur de l'API PageSpeed (clé, API non activée, restriction, quota, page impossible à charger). */
export function traduireErreurPsi(statut: number, j: ReponsePsi | null, avecCle: boolean): string {
  const msg = j?.error?.message ?? "";
  const raisons = [...(j?.error?.errors ?? []), ...(j?.error?.details ?? [])].map((e) => e.reason ?? "").join(" ");
  if (/API key not valid|API_KEY_INVALID|keyInvalid/i.test(msg + raisons)) return "Clé GOOGLE_PAGESPEED_API_KEY invalide : vérifiez la valeur dans Vercel (sans espace ni guillemet).";
  if (/has not been used|is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(msg + raisons)) return "API « PageSpeed Insights » non activée dans le projet Google Cloud de la clé : Google Cloud → API et services → Bibliothèque → PageSpeed Insights API → Activer.";
  if (/referer|referrer|HTTP_REFERRER|API_KEY_HTTP/i.test(msg + raisons)) return "Clé PageSpeed restreinte aux « sites web » (référents HTTP) : un serveur ne peut pas l'utiliser. Google Cloud → Identifiants → la clé → Restrictions d'application : « Aucune » (garder la restriction d'API à PageSpeed Insights).";
  if (/IP address|API_KEY_IP/i.test(msg + raisons)) return "Clé PageSpeed restreinte à des adresses IP : les adresses de Vercel changent. Retirez la restriction d'IP.";
  if (/API_KEY_SERVICE_BLOCKED|blocked/i.test(msg + raisons)) return "La clé n'est pas autorisée pour PageSpeed Insights : ajoutez « PageSpeed Insights API » dans les restrictions d'API de la clé.";
  if (statut === 429) return avecCle ? "Quota PageSpeed de la clé atteint (25 000 analyses par jour, 400 par 100 s) : réessayez plus tard." : "Quota PageSpeed partagé atteint : la clé GOOGLE_PAGESPEED_API_KEY n'est pas configurée.";
  if (/FAILED_DOCUMENT_REQUEST|ERRORED_DOCUMENT_REQUEST|DNS_FAILURE|NO_FCP|NOT_HTML|PAGE_HUNG|Lighthouse returned error/i.test(msg)) return `Google n'a pas pu charger la page (${(msg.match(/[A-Z_]{6,}/) ?? ["erreur Lighthouse"])[0]}) : site lent, protection anti-robots ou page qui ne s'affiche pas.`;
  return `PageSpeed : ${msg || `erreur ${statut}`}`;
}

type Fetch = typeof fetch;
let fetcher: Fetch = (...a) => fetch(...a);
/** Pour les tests : remplace l'accès réseau (et supprime l'attente entre deux tentatives). */
let attente = 5000;
export function definirFetchPsi(f: Fetch | null) { fetcher = f ?? ((...a) => fetch(...a)); attente = f ? 0 : 5000; }

/**
 * Appel de l'API PageSpeed Insights v5. Une nouvelle tentative après une erreur passagère (500, 502, 503, 504,
 * délai dépassé, page non chargée par Lighthouse), car ces échecs sont fréquents et souvent ponctuels.
 */
export async function appelPageSpeed(url: string, strategie: "mobile" | "desktop", cle: string | null): Promise<ReponsePsi> {
  const u = new URL("https://www.googleapis.com/pagespeedonline/v5/runPagespeed");
  u.searchParams.set("url", url);
  u.searchParams.set("strategy", strategie);
  u.searchParams.set("category", "performance");
  u.searchParams.set("locale", "fr");
  if (cle) u.searchParams.set("key", cle.trim());
  return suivre("pagespeed", async () => {
    let derniere = "";
    for (let essai = 0; essai < 2; essai++) {
      if (essai) await new Promise((r) => setTimeout(r, attente));
      let r: Response;
      try { r = await fetcher(u, { signal: AbortSignal.timeout(100_000) }); }
      catch (e) { derniere = e instanceof Error && /timeout|abort/i.test(e.name + e.message) ? "PageSpeed n'a pas répondu en 100 s (site très lent ou service Google saturé)." : `PageSpeed injoignable : ${e instanceof Error ? e.message : "erreur réseau"}.`; continue; }
      const j = (await r.json().catch(() => null)) as ReponsePsi | null;
      if (r.ok && j && !j.lighthouseResult?.runtimeError?.code) return j;
      if (r.ok && j?.lighthouseResult?.runtimeError) { derniere = traduireErreurPsi(500, { error: { message: `Lighthouse returned error: ${j.lighthouseResult.runtimeError.code}` } }, !!cle); continue; }
      derniere = traduireErreurPsi(r.status, j, !!cle);
      // Erreurs définitives (clé, droits, quota) : inutile de réessayer
      if (![500, 502, 503, 504].includes(r.status)) break;
    }
    throw new Error(derniere);
  });
}

export function lirePageSpeed(j: ReponsePsi, url: string): PageSpeed {
  const m = j.loadingExperience?.metrics;
  const a = j.lighthouseResult?.audits ?? {};
  const sc = j.lighthouseResult?.categories?.performance?.score;
  return {
    url,
    score: sc === null || sc === undefined ? null : Math.round(sc * 100),
    terrain: m && (m.LARGEST_CONTENTFUL_PAINT_MS || m.INTERACTION_TO_NEXT_PAINT || m.CUMULATIVE_LAYOUT_SHIFT_SCORE) ? {
      lcp: m.LARGEST_CONTENTFUL_PAINT_MS?.percentile,
      inp: m.INTERACTION_TO_NEXT_PAINT?.percentile,
      cls: m.CUMULATIVE_LAYOUT_SHIFT_SCORE ? m.CUMULATIVE_LAYOUT_SHIFT_SCORE.percentile / 100 : undefined,
      categorie: j.loadingExperience?.overall_category,
    } : null,
    labo: { lcp: a["largest-contentful-paint"]?.numericValue, cls: a["cumulative-layout-shift"]?.numericValue, tbt: a["total-blocking-time"]?.numericValue },
  };
}
