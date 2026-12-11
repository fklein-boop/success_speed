import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { noterService, type Service } from "@/lib/services/etat";
import { modeleIa, problemeCleIa, traduireErreurIa } from "@/scan/ia";
import { appelPageSpeed } from "@/scan/pagespeed";
import { proprietes } from "@/lib/ga4/client";
import { proprietesGsc } from "@/lib/gsc/client";
import { compteServiceConfigure } from "@/lib/google/compte-service";

/**
 * Test immédiat d'un service (Administration → État des services) : un appel réel et minimal, dont le résultat
 * met à jour « dernier succès / dernier échec ». Le message renvoyé est celui du fournisseur, traduit.
 * Aucune clé n'est renvoyée ni journalisée.
 */
export async function testerService(id: Service): Promise<{ ok: boolean; message: string }> {
  let r: { ok: boolean; message: string };
  try { r = await tests[id](); }
  catch (e) { r = { ok: false, message: e instanceof Error ? e.message : String(e) }; }
  if (id !== "worker") await noterService(id, r.ok, r.message);
  return r;
}

const erreurGoogle = async (res: Response) => ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? `erreur ${res.status}`;

const tests: Record<Service, () => Promise<{ ok: boolean; message: string }>> = {
  async anthropic() {
    const p = problemeCleIa();
    if (p) return { ok: false, message: p };
    try {
      const c = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY!.trim(), timeout: 30_000, maxRetries: 0 });
      await c.messages.create({ model: modeleIa(), max_tokens: 5, messages: [{ role: "user", content: "Réponds OK." }] });
      return { ok: true, message: `Clé acceptée et crédit disponible (modèle ${modeleIa()}).` };
    } catch (e) {
      if (e instanceof Anthropic.APIError && e.status === 404) return { ok: false, message: `Modèle « ${modeleIa()} » inconnu de ce compte : vérifiez la variable ANTHROPIC_MODEL (ou supprimez-la).` };
      const t = traduireErreurIa(e);
      if (t !== e && t instanceof Error) return { ok: false, message: t.message };
      return { ok: false, message: `Anthropic : ${e instanceof Error ? e.message : String(e)}` };
    }
  },
  async places() {
    const cle = process.env.GOOGLE_PLACES_API_KEY?.trim();
    if (!cle) return { ok: false, message: "Variable GOOGLE_PLACES_API_KEY absente." };
    const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST", headers: { "content-type": "application/json", "X-Goog-Api-Key": cle, "X-Goog-FieldMask": "places.id" },
      body: JSON.stringify({ textQuery: "Tour Eiffel Paris", pageSize: 1 }), signal: AbortSignal.timeout(15000),
    });
    return res.ok ? { ok: true, message: "Clé Places acceptée." } : { ok: false, message: `Google Places refuse : ${await erreurGoogle(res)}` };
  },
  async pagespeed() {
    const cle = process.env.GOOGLE_PAGESPEED_API_KEY?.trim() ?? null;
    if (!cle) return { ok: false, message: "Variable GOOGLE_PAGESPEED_API_KEY absente : quota partagé de Google, presque toujours refusé." };
    const j = await appelPageSpeed("https://www.example.com/", "desktop", cle);
    return { ok: true, message: `Clé PageSpeed acceptée (score test : ${Math.round((j.lighthouseResult?.categories?.performance?.score ?? 0) * 100)}/100).` };
  },
  async resend() {
    const cle = process.env.RESEND_API_KEY?.trim();
    if (!cle) return { ok: false, message: "Variable RESEND_API_KEY absente : les emails (lien de connexion, envois) ne partent pas." };
    const res = await fetch("https://api.resend.com/domains", { headers: { authorization: `Bearer ${cle}` }, signal: AbortSignal.timeout(15000) });
    return res.ok ? { ok: true, message: "Clé Resend acceptée." } : { ok: false, message: `Resend refuse la clé (erreur ${res.status}).` };
  },
  async ga4() {
    if (!compteServiceConfigure()) return { ok: false, message: "Variable GA4_CREDENTIALS absente ou illisible." };
    const p = await proprietes();
    return { ok: true, message: `Connexion réussie : ${p.length} propriété(s) Google Analytics accessible(s).` };
  },
  async gsc() {
    if (!compteServiceConfigure()) return { ok: false, message: "Variable GA4_CREDENTIALS absente ou illisible (même compte de service que GA4)." };
    const p = await proprietesGsc();
    return { ok: true, message: p.length ? `Connexion réussie : ${p.length} propriété(s) Search Console accessible(s).` : "Connexion réussie, mais aucune propriété accessible : ajoutez le compte de service comme utilisateur dans Search Console." };
  },
  async worker() {
    return process.env.SCAN_MODE === "worker"
      ? { ok: true, message: "Mode worker activé." }
      : { ok: false, message: "Pas de worker : normal tant que le serveur de scan (Fly.io) n'est pas installé. Les scans tournent sur Vercel, sans navigateur : les contrôles listés restent à faire à la main." };
  },
};
