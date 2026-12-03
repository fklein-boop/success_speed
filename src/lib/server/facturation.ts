import { and, gte, lte, sql } from "drizzle-orm";
import type { DB } from "@/db";
import { agenceAliases, clients, dossiers, groupes } from "@/db/schema";
import { PRODUCTION_DEFAUT, TARIFS_DEFAUT, VEEPEE_PAX_DEFAUT, bornesMois, syntheseAgence, type SyntheseAgence, type TableProduction, type Tarifs } from "@/lib/facturation/calcul";
import { AuditError } from "./audits";
import { ecrireParametre, lireParametre } from "./parametres";

/** Facturation des commissions mensuelles : données du mois, réglages (tarifs, table de production). */
const CLE_TARIFS = "facturation_tarifs", CLE_PROD = "facturation_production", CLE_VEEPEE = "facturation_veepee_pax";

export async function reglagesFacturation(db: DB): Promise<{ tarifs: Tarifs; production: TableProduction; veepeeAuPax: string[] }> {
  return {
    tarifs: { ...TARIFS_DEFAUT, ...((await lireParametre<Partial<Tarifs>>(db, CLE_TARIFS)) ?? {}) },
    production: (await lireParametre<TableProduction>(db, CLE_PROD)) ?? PRODUCTION_DEFAUT,
    veepeeAuPax: (await lireParametre<string[]>(db, CLE_VEEPEE)) ?? VEEPEE_PAX_DEFAUT,
  };
}
/**
 * Ajouts à une table de production déjà enregistrée (la valeur par défaut ne s'applique plus une fois les réglages sauvegardés).
 * Une seule fois par ajout (paramètre témoin) : une suppression ultérieure par l'admin est respectée.
 */
const AJOUTS_PRODUCTION: { cle: string; ajout: TableProduction }[] = [
  { cle: "migration_facturation_e22", ajout: { E22: PRODUCTION_DEFAUT.E22 } },
];
export async function ajoutsTableProduction(db: DB): Promise<string[]> {
  const faits: string[] = [];
  for (const { cle, ajout } of AJOUTS_PRODUCTION) {
    if (await lireParametre(db, cle)) continue;
    const t = await lireParametre<TableProduction>(db, CLE_PROD);
    if (t) {
      for (const [id, ks] of Object.entries(ajout)) t[id] = [...new Set([...(t[id] ?? []), ...ks])];
      await ecrireParametre(db, CLE_PROD, t, null);
    }
    await ecrireParametre(db, cle, { applique: new Date().toISOString() }, null);
    faits.push(cle);
  }
  return faits;
}

export async function enregistrerReglages(db: DB, userId: number, tarifs: Tarifs, production: TableProduction, veepeeAuPax?: string[]) {
  for (const v of Object.values(tarifs)) if (!Number.isFinite(v) || v < 0 || v > 100) throw new AuditError("Tarif invalide.", 400);
  await ecrireParametre(db, CLE_TARIFS, tarifs, userId);
  await ecrireParametre(db, CLE_PROD, production, userId);
  if (veepeeAuPax) await ecrireParametre(db, CLE_VEEPEE, veepeeAuPax, userId);
}

export interface AgenceFacturee extends SyntheseAgence { nom: string; clientId: string; groupe: string | null }

/** Synthèse de chaque agence active sur le mois (dossiers par date de réservation), et couverture des données. */
export async function facturationMois(db: DB, mois: string) {
  if (!/^\d{4}-\d{2}$/.test(mois)) throw new AuditError("Mois invalide.", 400);
  const { debut, fin } = bornesMois(mois);
  const { tarifs, production, veepeeAuPax } = await reglagesFacturation(db);
  const rows = await db.select({
    idAgence: dossiers.idAgence, producteur: dossiers.producteur, pax: dossiers.pax, origine: dossiers.origine, erreurResalive: dossiers.erreurResalive,
    fournisseur: dossiers.fournisseur, total: dossiers.total, date: dossiers.date, nomAgence: dossiers.nomAgence,
    pointVenteCode: dossiers.pointVenteCode, pointVenteNom: dossiers.pointVenteNom,
  }).from(dossiers).where(and(gte(dossiers.date, debut), lte(dossiers.date, fin)));
  const [{ max }] = await db.select({ max: sql<string | null>`max(${dossiers.date})` }).from(dossiers);
  const [al, cl, gs] = await Promise.all([db.select().from(agenceAliases), db.select({ id: clients.id, nom: clients.nom, groupeId: clients.groupeId }).from(clients), db.select().from(groupes)]);
  const alias = new Map(al.map((a) => [a.idAgence, a.clientId]));
  const client = new Map(cl.map((c) => [c.id, c]));
  const groupe = new Map(gs.map((g) => [g.id, g.nom]));
  const nomExport = new Map(rows.map((r) => [r.idAgence, r.nomAgence]));
  const ids = [...new Set(rows.map((r) => r.idAgence))].sort();
  const lignes = rows.map((r) => ({ ...r, origine: r.origine ?? "" }));
  const agences: AgenceFacturee[] = ids.map((id) => {
    const cid = alias.get(id) ?? id;
    const c = client.get(cid);
    return { ...syntheseAgence(id, lignes, production, veepeeAuPax), clientId: cid, nom: c?.nom ?? nomExport.get(id) ?? id, groupe: c?.groupeId ? groupe.get(c.groupeId) ?? null : null };
  }).filter((a) => a.demandes + a.resaliveKo + a.resaliveOkPax + a.veepeePax + a.veepeeCa > 0);
  return { mois, debut, fin, donneesJusquau: max ? String(max).slice(0, 10) : null, complet: !!max && String(max).slice(0, 10) >= fin, tarifs, production, veepeeAuPax,
    /** Faux tant qu'aucun dossier du mois n'a de point de vente renseigné (colonnes O/P absentes de l'export) */
    pointVente: rows.some((r) => r.pointVenteCode || r.pointVenteNom), agences };
}
