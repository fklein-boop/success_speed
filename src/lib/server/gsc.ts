import "server-only";
import { and, eq } from "drizzle-orm";
import type { DB } from "@/db";
import { clientUrls, clients } from "@/db/schema";
import { compteServiceConfigure, emailCompteService } from "@/lib/google/compte-service";
import { proprietesGsc, proprietePour, type ProprieteGsc } from "@/lib/gsc/client";
import { domaineEnregistrable } from "@/scan/fetcher";

/** Connexion Search Console et rattachement de chaque site client actif à une propriété accessible. */
export async function etatSearchConsole(db: DB) {
  const base = { configure: compteServiceConfigure(), compte: emailCompteService(), erreur: null as string | null, proprietes: [] as ProprieteGsc[] };
  const sites = await db.select({ id: clients.id, nom: clients.nom, url: clientUrls.url }).from(clients)
    .innerJoin(clientUrls, and(eq(clientUrls.clientId, clients.id), eq(clientUrls.principale, true))).where(eq(clients.actif, true)).orderBy(clients.nom);
  if (base.configure) {
    try { base.proprietes = await proprietesGsc(); } catch (e) { base.erreur = e instanceof Error ? e.message : "Erreur Search Console"; }
  }
  const lignes = sites.map((s) => {
    let domaine = "";
    try { domaine = domaineEnregistrable(new URL(s.url).hostname); } catch { /* URL invalide */ }
    return { ...s, domaine, propriete: domaine ? proprietePour(s.url, domaine, base.proprietes) : null };
  });
  return { ...base, sites: lignes };
}
