import "server-only";
import { suivre } from "@/lib/services/etat";
import { compteServiceConfigure, definirFetchGoogle, emailCompteService, fetchGoogle, GoogleError, jetonGoogle, lireIdentifiants, type Identifiants } from "@/lib/google/compte-service";

/**
 * Accès en lecture à Google Analytics 4 par le compte de service partagé (voir lib/google/compte-service.ts).
 * Appels REST (Data API et Admin API, lecture seule).
 */
export { emailCompteService, lireIdentifiants, type Identifiants };
export const ga4Configure = compteServiceConfigure;
export class Ga4Error extends GoogleError {}
/** Pour les tests : remplace l'accès réseau. */
export const definirFetch = definirFetchGoogle;
const fetcher = fetchGoogle;

async function jeton(): Promise<string> {
  try { return await jetonGoogle("https://www.googleapis.com/auth/analytics.readonly", "Google Analytics"); }
  catch (e) { throw e instanceof GoogleError ? new Ga4Error(e.message.replace("Google indisponible", "Google Analytics indisponible"), e.status) : e; }
}

async function appel<T>(url: string, body?: unknown): Promise<T> {
  return suivre("ga4", () => appelBrut<T>(url, body));
}

async function appelBrut<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetcher(url, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${await jeton()}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60000),
  });
  const err = !r.ok ? ((await r.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message : null;
  if (r.status === 403 && /has not been used|is disabled/i.test(err ?? "")) throw new Ga4Error("API Google Analytics non activée dans le projet Google Cloud « audit-speedresa » (activez « Google Analytics Data API » et « Google Analytics Admin API »).", 403);
  if (r.status === 403) throw new Ga4Error("Accès refusé : ajoutez le compte de service en « Lecteur » sur la propriété Google Analytics.", 403);
  if (r.status === 429) throw new Ga4Error("Quota Google Analytics atteint : réessayez plus tard.", 429);
  if (!r.ok) throw new Ga4Error(`Google Analytics : ${err ?? `erreur ${r.status}`}`, r.status);
  return r.json() as Promise<T>;
}

/** Propriétés GA4 auxquelles le compte de service a accès. */
export async function proprietes(): Promise<{ id: string; nom: string; compte: string }[]> {
  const j = await appel<{ accountSummaries?: { displayName: string; propertySummaries?: { property: string; displayName: string }[] }[] }>("https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200");
  return (j.accountSummaries ?? []).flatMap((a) => (a.propertySummaries ?? []).map((p) => ({ id: p.property.replace("properties/", ""), nom: p.displayName, compte: a.displayName })));
}

export interface Dimension { apiName: string; nom: string; personnalisee: boolean }

/** Dimensions disponibles sur la propriété (dont les dimensions personnalisées déclarées dans GA4). */
export async function dimensions(propertyId: string): Promise<Dimension[]> {
  const j = await appel<{ dimensions?: { apiName: string; uiName: string; customDefinition?: boolean }[] }>(`https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}/metadata`);
  return (j.dimensions ?? []).map((d) => ({ apiName: d.apiName, nom: d.uiName, personnalisee: !!d.customDefinition }));
}

export interface LigneRapport { dims: string[]; mets: number[] }

/** Rapport GA4 (toutes les pages de résultats). */
export async function rapport(propertyId: string, req: { dateRanges: { startDate: string; endDate: string }[]; dimensions: string[]; metrics: string[]; dimensionFilter?: unknown }): Promise<LigneRapport[]> {
  const out: LigneRapport[] = [];
  const limite = 100000;
  for (let offset = 0; offset < 2_000_000; offset += limite) {
    const j = await appel<{ rows?: { dimensionValues: { value: string }[]; metricValues: { value: string }[] }[]; rowCount?: number }>(
      `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`,
      { ...req, dimensions: req.dimensions.map((name) => ({ name })), metrics: req.metrics.map((name) => ({ name })), limit: limite, offset },
    );
    for (const r of j.rows ?? []) out.push({ dims: r.dimensionValues.map((v) => v.value), mets: r.metricValues.map((v) => Number(v.value) || 0) });
    if (!j.rowCount || offset + limite >= j.rowCount) break;
  }
  return out;
}
