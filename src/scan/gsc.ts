import { compteServiceConfigure, emailCompteService } from "@/lib/google/compte-service";
import { inspecter, performance, proprietesGsc, proprietePour, sitemapsGsc, type InspectionGsc, type LigneGsc } from "@/lib/gsc/client";

/**
 * Search Console d'un site, pour VIS-11 et le rapport CSV : trafic organique Google sur 90 jours comparé à N-1,
 * requêtes et pages, part de la marque, opportunités, sitemaps soumis, indexation des pages clés.
 */
export const JOURS_GSC = 90;

export interface Totaux { clics: number; impressions: number; ctr: number; position: number }
export interface LigneRequete { cle: string; clics: number; impressions: number; ctr: number; position: number }

export interface RapportGsc {
  propriete: string;
  periode: { debut: string; fin: string; debutN1: string; finN1: string };
  total: Totaux;
  totalN1: Totaux;
  /** Évolution des clics par rapport à la même période N-1 (en %), null si pas de clics en N-1 */
  evolution: number | null;
  appareils: LigneRequete[];
  requetes: LigneRequete[];
  pages: LigneRequete[];
  /** Part des clics sur des requêtes contenant la marque (sur les requêtes connues) */
  partMarque: number | null;
  marques: string[];
  /** Requêtes en position 4 à 15 avec beaucoup d'impressions : à pousser en première position */
  opportunites: LigneRequete[];
  /** Pages vues souvent mais peu cliquées : title et meta description à réécrire */
  ctrFaible: LigneRequete[];
  sitemaps: { url: string; soumis: string | null; lu: string | null; erreurs: number; avertissements: number; urlsSoumises: number | null; enAttente: boolean }[];
  inspections: InspectionGsc[];
}

export type ResultatGsc = { connecte: true; rapport: RapportGsc } | { connecte: false; motif: string };

const jour = (d: Date) => d.toISOString().slice(0, 10);
const decaler = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
const ligne = (r: LigneGsc): LigneRequete => ({ cle: r.keys[0] ?? "", clics: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position });
const totaux = (r: LigneGsc[]): Totaux => r[0] ? { clics: r[0].clicks, impressions: r[0].impressions, ctr: r[0].ctr, position: r[0].position } : { clics: 0, impressions: 0, ctr: 0, position: 0 };
const sansAccents = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Termes de marque : nom de domaine sans extension et mots distinctifs du nom du client (« Voyages Peirani » → peirani). */
export function termesMarque(domaine: string, nomClient?: string): string[] {
  const generiques = /^(voyages?|travel|tours?|agence|evasion|club|les?|la|de|du|des|et|sas|sarl|sa|fr|com)$/;
  const t = new Set<string>();
  const racine = sansAccents(domaine.split(".")[0]).replace(/[^a-z0-9]/g, "");
  if (racine.length >= 4) t.add(racine);
  for (const m of sansAccents(nomClient ?? "").split(/[^a-z0-9]+/)) if (m.length >= 4 && !generiques.test(m)) t.add(m);
  return [...t];
}

export const estMarque = (requete: string, marques: string[]) => { const q = sansAccents(requete).replace(/[^a-z0-9]/g, ""); return marques.some((m) => q.includes(m)); };

export async function analyserSearchConsole(x: { url: string; domaine: string; nomClient?: string; pagesCles?: string[]; maintenant?: Date }): Promise<ResultatGsc> {
  if (!compteServiceConfigure()) return { connecte: false, motif: "Compte de service Google non configuré (variable GA4_CREDENTIALS)." };
  const props = await proprietesGsc();
  const p = proprietePour(x.url, x.domaine, props);
  if (!p) return { connecte: false, motif: `Aucune propriété Search Console accessible pour ${x.domaine} : ajoutez ${emailCompteService()} comme utilisateur « Restreint » (Search Console → Paramètres → Utilisateurs et autorisations).` };
  const site = p.siteUrl;

  // Les données Search Console arrivent avec 2 à 3 jours de décalage
  const fin = decaler(x.maintenant ?? new Date(), -3), debut = decaler(fin, -(JOURS_GSC - 1));
  const finN1 = decaler(fin, -364), debutN1 = decaler(debut, -364);
  const per = { startDate: jour(debut), endDate: jour(fin) };
  const [t, tN1, appareils, requetes, pages, sitemaps] = await Promise.all([
    performance(site, per), performance(site, { startDate: jour(debutN1), endDate: jour(finN1) }),
    performance(site, { ...per, dimensions: ["device"] }), performance(site, { ...per, dimensions: ["query"], rowLimit: 5000 }),
    performance(site, { ...per, dimensions: ["page"], rowLimit: 1000 }), sitemapsGsc(site),
  ]);
  const total = totaux(t), totalN1 = totaux(tN1);
  const marques = termesMarque(x.domaine, x.nomClient);
  const clicsConnus = requetes.reduce((s, r) => s + r.clicks, 0);
  const clicsMarque = requetes.filter((r) => estMarque(r.keys[0] ?? "", marques)).reduce((s, r) => s + r.clicks, 0);
  const lignesRequetes = requetes.map(ligne), lignesPages = pages.map(ligne);

  // Pages clés à inspecter : accueil, puis les pages qui apportent le plus de clics (5 au plus, quota de 2 000 par jour)
  const accueil = new URL(x.url).origin + "/";
  const aInspecter = [...new Set([accueil, ...(x.pagesCles ?? []), ...lignesPages.slice(0, 4).map((l) => l.cle)])].slice(0, 5);
  const inspections: InspectionGsc[] = [];
  for (const u of aInspecter) {
    try { inspections.push(await inspecter(site, u)); }
    catch { /* page hors propriété ou quota : on continue */ }
  }

  return {
    connecte: true,
    rapport: {
      propriete: site,
      periode: { debut: jour(debut), fin: jour(fin), debutN1: jour(debutN1), finN1: jour(finN1) },
      total, totalN1,
      evolution: totalN1.clics > 0 ? Math.round(((total.clics - totalN1.clics) / totalN1.clics) * 100) : null,
      appareils: appareils.map(ligne),
      requetes: lignesRequetes.slice(0, 50),
      pages: lignesPages.slice(0, 50),
      partMarque: clicsConnus ? Math.round((clicsMarque / clicsConnus) * 100) : null,
      marques,
      opportunites: lignesRequetes.filter((r) => r.position >= 4 && r.position <= 15 && r.impressions >= 100 && !estMarque(r.cle, marques)).sort((a, b) => b.impressions - a.impressions).slice(0, 20),
      ctrFaible: lignesPages.filter((r) => r.impressions >= 500 && r.ctr < 0.01 && r.position <= 10).sort((a, b) => b.impressions - a.impressions).slice(0, 20),
      sitemaps: sitemaps.map((s) => ({
        url: s.path, soumis: s.lastSubmitted ?? null, lu: s.lastDownloaded ?? null, erreurs: Number(s.errors ?? 0), avertissements: Number(s.warnings ?? 0),
        urlsSoumises: s.contents?.length ? s.contents.reduce((n, c) => n + Number(c.submitted ?? 0), 0) : null, enAttente: !!s.isPending,
      })),
      inspections,
    },
  };
}

/** Statut proposé pour VIS-11 : accueil indexé, sitemap soumis et lu sans erreur, trafic organique stable ou en hausse sur N-1. */
export function statutGsc(r: RapportGsc, maintenant = new Date()): { statut: "OUI" | "PARTIELLEMENT" | "NON"; points: { ok: boolean; libelle: string }[] } {
  const accueil = r.inspections[0];
  const accueilIndexe = !!accueil && accueil.verdict === "PASS";
  const recent = (d: string | null) => !!d && maintenant.getTime() - Date.parse(d) < 30 * 86_400_000;
  const sitemapOk = r.sitemaps.some((s) => s.erreurs === 0 && recent(s.lu));
  const traficOk = r.evolution === null ? r.total.clics > 0 : r.evolution >= -15;
  const points = [
    { ok: accueilIndexe, libelle: accueil ? `page d'accueil ${accueilIndexe ? "indexée" : `non indexée (${accueil.couverture ?? accueil.verdict ?? "inconnu"})`}` : "page d'accueil non inspectée" },
    { ok: sitemapOk, libelle: !r.sitemaps.length ? "aucun sitemap soumis à Google" : sitemapOk ? "sitemap soumis et lu par Google ce mois-ci, sans erreur" : "sitemap soumis mais en erreur ou pas relu depuis 30 jours" },
    { ok: traficOk, libelle: r.evolution === null ? (r.total.clics ? `${r.total.clics} clics (pas d'historique N-1)` : "aucun clic depuis Google") : `clics ${r.evolution >= 0 ? "+" : ""}${r.evolution} % sur N-1` },
  ];
  const n = points.filter((p) => p.ok).length;
  if (!accueilIndexe && accueil) return { statut: "NON", points };
  return { statut: n === 3 ? "OUI" : n === 2 ? "PARTIELLEMENT" : "NON", points };
}

const pct = (v: number) => `${(v * 100).toFixed(1).replace(".", ",")} %`;
const pos = (v: number) => v.toFixed(1).replace(".", ",");

/** Rapport CSV Search Console : synthèse, opportunités, pages à CTR faible, requêtes, pages, sitemaps, inspections. */
export function gscEnCsv(r: RapportGsc): string {
  const esc = (v: unknown) => { const s = String(v ?? ""); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const out: string[] = [];
  const section = (titre: string, rows: unknown[][]) => { if (rows.length) out.push(...(out.length ? [""] : []), esc(titre), ...rows.map((l) => l.map(esc).join(";"))); };
  const tableau = (l: LigneRequete[], nom: string) => [[nom, "Clics", "Impressions", "CTR", "Position moyenne"], ...l.map((x) => [x.cle, x.clics, x.impressions, pct(x.ctr), pos(x.position)])];
  section(`SEARCH CONSOLE : ${r.propriete}`, [
    ["Période", `${r.periode.debut} au ${r.periode.fin}`, "Même période N-1", `${r.periode.debutN1} au ${r.periode.finN1}`],
    ["Indicateur", "Période", "N-1"], ["Clics", r.total.clics, r.totalN1.clics], ["Impressions", r.total.impressions, r.totalN1.impressions],
    ["CTR", pct(r.total.ctr), pct(r.totalN1.ctr)], ["Position moyenne", pos(r.total.position), pos(r.totalN1.position)],
    ["Évolution des clics", r.evolution === null ? "" : `${r.evolution} %`], ["Part des clics sur la marque", r.partMarque === null ? "" : `${r.partMarque} %`, r.marques.join(", ")],
  ]);
  section("APPAREILS", tableau(r.appareils, "Appareil"));
  section("OPPORTUNITÉS : REQUÊTES EN POSITION 4 À 15 (hors marque)", tableau(r.opportunites, "Requête"));
  section("PAGES VUES MAIS PEU CLIQUÉES (title et description à réécrire)", tableau(r.ctrFaible, "Page"));
  section("SITEMAPS SOUMIS À GOOGLE", [["Sitemap", "Soumis le", "Lu le", "Erreurs", "Avertissements", "URL soumises", "En attente"], ...r.sitemaps.map((s) => [s.url, s.soumis ?? "", s.lu ?? "", s.erreurs, s.avertissements, s.urlsSoumises ?? "", s.enAttente ? "oui" : "non"])]);
  section("INSPECTION DES PAGES CLÉS", [["URL", "Verdict", "Couverture", "Dernier passage de Google", "Récupération", "robots.txt", "Canonical choisie par Google", "Canonical déclarée", "Résultats enrichis"],
    ...r.inspections.map((i) => [i.url, i.verdict ?? "", i.couverture ?? "", i.dernierPassage ?? "", i.recuperation ?? "", i.robots ?? "", i.canonicalGoogle ?? "", i.canonicalDeclare ?? "", i.resultatsEnrichis.join(", ")])]);
  section("REQUÊTES (50 premières)", tableau(r.requetes, "Requête"));
  section("PAGES (50 premières)", tableau(r.pages, "Page"));
  return "﻿" + out.join("\r\n");
}
