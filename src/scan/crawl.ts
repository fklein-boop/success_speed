/**
 * Crawl SEO (VIS-09) : exploration polie d'un échantillon de pages du site (accueil, sitemap, liens internes),
 * puis contrôle des balises de chaque page : title, meta description, H1, canonical, noindex, attributs alt,
 * et liens internes cassés. Même hôte uniquement, 1 requête par seconde (fetcher), jamais de formulaire.
 * Module sans base : la page est analysée par des expressions régulières, comme le reste du scan.
 */
import { decoder, liens, metaContent, texteDe } from "./html";
import { recuperer, type Reponse } from "./fetcher";

export const CRAWL_MAX_PAGES = Number(process.env.SCAN_CRAWL_MAX_PAGES ?? 80);
export const CRAWL_BUDGET_MS = Number(process.env.SCAN_CRAWL_BUDGET_MS ?? 90_000);

/** Gravité : un « probleme » rend la page non conforme, un « avertissement » est signalé sans pénaliser. */
export type Gravite = "probleme" | "avertissement";
export interface Anomalie { code: string; gravite: Gravite; libelle: string }

export interface PageSeo {
  url: string;
  statut: number;
  /** URL demandée redirigée (301/302) vers une autre adresse */
  redirigeVers: string | null;
  titre: string | null;
  description: string | null;
  h1: number;
  canonical: string | null;
  noindex: boolean;
  images: number;
  imagesSansAlt: number;
  mots: number;
  anomalies: Anomalie[];
}

export interface LienCasse { url: string; statut: number; depuis: string }

export interface RapportCrawl {
  pages: PageSeo[];
  liensCasses: LienCasse[];
  /** Pages HTML en 200 analysées, et conformes (aucun « probleme ») */
  analysees: number;
  conformes: number;
  /** Nombre de pages par code d'anomalie */
  parCode: Record<string, { libelle: string; gravite: Gravite; n: number }>;
  sourceSitemap: boolean;
  tronque: boolean;
  dureeMs: number;
}

const EXT_NON_HTML = /\.(jpe?g|png|gif|webp|avif|svg|ico|pdf|zip|docx?|xlsx?|pptx?|mp4|mp3|webm|css|js|json|xml|txt|woff2?|ttf|eot)(\?|$)/i;
/** Zones sans intérêt SEO ou à ne jamais solliciter (tunnel, compte, panier) */
const EXCLUS = /\/(panier|cart|checkout|commande|reservation|booking|login|connexion|compte|account|mon-compte|wp-admin|wp-login|admin|logout|deconnexion)\b|[?&](add-to-cart|sessionid|sid)=/i;

/** URL normalisée pour éviter les doublons : sans ancre, sans paramètres de suivi, sans « / » final hors racine. */
export function normaliser(u: string): string | null {
  try {
    const x = new URL(u);
    if (x.protocol !== "http:" && x.protocol !== "https:") return null;
    x.hash = "";
    for (const k of [...x.searchParams.keys()]) if (/^(utm_|gclid|fbclid|mc_|ref$|_ga)/i.test(k)) x.searchParams.delete(k);
    let s = x.toString();
    if (x.pathname !== "/" && s.endsWith("/") && !x.search) s = s.slice(0, -1);
    return s;
  } catch { return null; }
}

const balise = (html: string, re: RegExp) => { const m = html.match(re); return m ? decoder(texteDe(m[1])).replace(/\s+/g, " ").trim() : null; };

/** Analyse SEO d'une page HTML (les doublons de title et description sont ajoutés ensuite, sur l'ensemble). */
export function analyserPage(r: Pick<Reponse, "url" | "urlFinale" | "statut" | "headers" | "corps" | "redirections">): PageSeo {
  const html = r.corps;
  const tete = html.slice(0, Math.max(html.search(/<\/head>/i), 0) || 200_000);
  const titre = balise(tete, /<title[^>]*>([\s\S]*?)<\/title>/i) || null;
  const description = decoder(metaContent(tete, "description") ?? "").replace(/\s+/g, " ").trim() || null;
  const canonicalTag = tete.match(/<link\b[^>]*rel\s*=\s*["']canonical["'][^>]*>/i)?.[0];
  const canonicalHref = canonicalTag?.match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
  let canonical: string | null = null;
  try { canonical = canonicalHref ? new URL(decoder(canonicalHref), r.urlFinale).toString() : null; } catch { canonical = null; }
  const noindex = /noindex/i.test(metaContent(tete, "robots") ?? "") || /noindex/i.test(r.headers["x-robots-tag"] ?? "");
  const corpsHtml = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi, " ");
  const h1 = (corpsHtml.match(/<h1\b/gi) ?? []).length;
  const imgs = corpsHtml.match(/<img\b[^>]*>/gi) ?? [];
  const sansAlt = imgs.filter((t) => !/\balt\s*=\s*["'][^"']*\S[^"']*["']/i.test(t) && !/\balt\s*=\s*["']{2}/i.test(t) && !/aria-hidden\s*=\s*["']true|role\s*=\s*["']presentation/i.test(t)).length;
  const mots = texteDe(corpsHtml).split(/\s+/).filter(Boolean).length;

  const a: Anomalie[] = [];
  if (!titre) a.push({ code: "titre-absent", gravite: "probleme", libelle: "Balise title absente" });
  else if (titre.length > 70) a.push({ code: "titre-long", gravite: "avertissement", libelle: "Title trop long (plus de 70 caractères, tronqué dans Google)" });
  else if (titre.length < 15) a.push({ code: "titre-court", gravite: "avertissement", libelle: "Title trop court (moins de 15 caractères)" });
  if (!description) a.push({ code: "description-absente", gravite: "probleme", libelle: "Meta description absente" });
  else if (description.length > 170) a.push({ code: "description-longue", gravite: "avertissement", libelle: "Meta description trop longue (plus de 170 caractères)" });
  else if (description.length < 50) a.push({ code: "description-courte", gravite: "avertissement", libelle: "Meta description trop courte (moins de 50 caractères)" });
  if (h1 === 0) a.push({ code: "h1-absent", gravite: "probleme", libelle: "Aucun titre H1" });
  else if (h1 > 1) a.push({ code: "h1-multiples", gravite: "avertissement", libelle: "Plusieurs titres H1" });
  if (noindex) a.push({ code: "noindex", gravite: "avertissement", libelle: "Page exclue de Google (noindex)" });
  if (canonical && normaliser(canonical) !== normaliser(r.urlFinale)) a.push({ code: "canonical-autre", gravite: "avertissement", libelle: "Canonical vers une autre URL" });
  if (imgs.length >= 3 && sansAlt / imgs.length > 0.3) a.push({ code: "alt-manquants", gravite: "avertissement", libelle: "Plus de 30 % des images sans texte alternatif" });
  if (mots < 150) a.push({ code: "contenu-faible", gravite: "avertissement", libelle: "Contenu très court (moins de 150 mots)" });

  return {
    url: r.urlFinale, statut: r.statut, redirigeVers: r.redirections.length ? r.urlFinale : null,
    titre, description, h1, canonical, noindex, images: imgs.length, imagesSansAlt: sansAlt, mots, anomalies: a,
  };
}

/** Ajoute les anomalies de doublons (title, description) sur l'ensemble des pages indexables. */
export function marquerDoublons(pages: PageSeo[]) {
  const indexables = pages.filter((p) => p.statut === 200 && !p.noindex);
  for (const [champ, code, gravite, libelle] of [
    ["titre", "titre-duplique", "probleme", "Title identique à celui d'une autre page"],
    ["description", "description-dupliquee", "avertissement", "Meta description identique à celle d'une autre page"],
  ] as const) {
    const n = new Map<string, number>();
    for (const p of indexables) { const v = p[champ]?.toLowerCase(); if (v) n.set(v, (n.get(v) ?? 0) + 1); }
    for (const p of indexables) { const v = p[champ]?.toLowerCase(); if (v && n.get(v)! > 1) p.anomalies.push({ code, gravite, libelle }); }
  }
}

/** Synthèse du rapport à partir des pages analysées. */
export function synthese(pages: PageSeo[], liensCasses: LienCasse[], extra: Pick<RapportCrawl, "sourceSitemap" | "tronque" | "dureeMs">): RapportCrawl {
  const html200 = pages.filter((p) => p.statut === 200);
  const parCode: RapportCrawl["parCode"] = {};
  for (const p of html200) for (const x of p.anomalies) (parCode[x.code] ??= { libelle: x.libelle, gravite: x.gravite, n: 0 }).n++;
  return { pages, liensCasses, analysees: html200.length, conformes: html200.filter((p) => !p.anomalies.some((x) => x.gravite === "probleme")).length, parCode, ...extra };
}

/** URL d'un sitemap (et des sous-sitemaps d'un index), sans dépasser `max` URL. */
async function urlsSitemap(origine: string, robots: string, max: number, get: (u: string) => Promise<Reponse | null>): Promise<string[]> {
  const declares = [...robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]);
  const out: string[] = [];
  const a_lire = [...declares, `${origine}/sitemap.xml`].slice(0, 3);
  const lus = new Set<string>();
  while (a_lire.length && lus.size < 6 && out.length < max) {
    const u = a_lire.shift()!;
    if (lus.has(u)) continue;
    lus.add(u);
    const r = await get(u);
    if (!r || r.statut !== 200 || !/<(urlset|sitemapindex)/i.test(r.corps)) continue;
    const locs = [...r.corps.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/gi)].map((m) => decoder(m[1]));
    if (/<sitemapindex/i.test(r.corps)) a_lire.push(...locs.slice(0, 5));
    else out.push(...locs);
  }
  return out.slice(0, max);
}

/** Échantillon réparti sur toute la liste (le sitemap est souvent trié par type de page). */
function echantillon<T>(l: T[], n: number): T[] {
  if (l.length <= n) return l;
  const pas = l.length / n;
  return Array.from({ length: n }, (_, i) => l[Math.floor(i * pas)]);
}

/**
 * Explore le site : accueil, puis un échantillon du sitemap et les liens internes découverts (largeur d'abord),
 * jusqu'à `maxPages` pages ou `budgetMs`. Trois requêtes en vol au plus ; le fetcher limite à 1 par seconde et par hôte.
 */
export async function crawler(accueil: Reponse, opts: { maxPages?: number; budgetMs?: number; recuperer?: typeof recuperer } = {}): Promise<RapportCrawl> {
  const debut = Date.now();
  const maxPages = opts.maxPages ?? CRAWL_MAX_PAGES, fin = debut + (opts.budgetMs ?? CRAWL_BUDGET_MS);
  const get = opts.recuperer ?? recuperer;
  const base = new URL(accueil.urlFinale);
  const memeSite = (u: string) => { try { const h = new URL(u).hostname.replace(/^www\./, ""); return h === base.hostname.replace(/^www\./, ""); } catch { return false; } };
  const candidat = (u: string) => memeSite(u) && !EXT_NON_HTML.test(u) && !EXCLUS.test(u);

  const pages: PageSeo[] = [];
  const statuts = new Map<string, number>();
  const sources = new Map<string, string>();
  const vus = new Set<string>();
  const file: string[] = [];
  const ajouter = (u: string, depuis: string) => {
    const n = normaliser(u);
    if (!n || vus.has(n) || !candidat(n)) return;
    vus.add(n); file.push(n); sources.set(n, depuis);
  };

  const pAccueil = analyserPage(accueil);
  pages.push(pAccueil);
  vus.add(normaliser(accueil.urlFinale)!); vus.add(normaliser(accueil.url)!);
  statuts.set(normaliser(accueil.urlFinale)!, accueil.statut);
  for (const l of liens(accueil.corps, accueil.urlFinale)) ajouter(l.href, accueil.urlFinale);

  const lire = async (u: string) => { try { return await get(u, { maxRedirections: 5, accept: "application/xml,text/xml,*/*" }); } catch { return null; } };
  const robots = await lire(`${base.origin}/robots.txt`);
  const sitemap = await urlsSitemap(base.origin, robots && robots.statut === 200 && !/<html/i.test(robots.corps) ? robots.corps : "", 2000, lire);
  // Moitié du budget de pages pour un échantillon du sitemap (pages profondes), placé en tête de file, le reste par les liens
  const tete = echantillon(sitemap.filter(candidat), Math.floor(maxPages / 2));
  const avant = file.splice(0);
  for (const u of tete) ajouter(u, "sitemap");
  for (const u of avant) file.push(u);

  let enVol = 0;
  const travailleur = async () => {
    while (file.length && pages.length + enVol < maxPages && Date.now() < fin) {
      const u = file.shift()!;
      enVol++;
      let r: Reponse | null = null;
      try { r = await get(u, { maxRedirections: 5 }); } catch { r = null; }
      enVol--;
      if (!r) continue;
      statuts.set(u, r.statut);
      if (r.redirections.length) statuts.set(normaliser(r.urlFinale) ?? r.urlFinale, r.statut);
      const type = r.headers["content-type"] ?? "text/html";
      if (r.statut >= 400) { pages.push({ url: u, statut: r.statut, redirigeVers: null, titre: null, description: null, h1: 0, canonical: null, noindex: false, images: 0, imagesSansAlt: 0, mots: 0, anomalies: [{ code: "erreur-http", gravite: "probleme", libelle: `Page en erreur (${r.statut})` }] }); continue; }
      if (!/html/i.test(type)) continue;
      const p = analyserPage(r);
      if (!memeSite(r.urlFinale)) continue; // redirigée hors du site
      pages.push(p);
      if (pages.length < maxPages * 3) for (const l of liens(r.corps, r.urlFinale)) ajouter(l.href, r.urlFinale);
    }
  };
  await Promise.all([travailleur(), travailleur(), travailleur()]);

  marquerDoublons(pages);
  const liensCasses: LienCasse[] = pages.filter((p) => p.statut >= 400).map((p) => ({ url: p.url, statut: p.statut, depuis: sources.get(p.url) ?? "" }));
  return synthese(pages, liensCasses, { sourceSitemap: sitemap.length > 0, tronque: file.length > 0, dureeMs: Date.now() - debut });
}

/** Statut proposé pour VIS-09 : part des pages conformes, plafonnée par les liens cassés. */
export function statutCrawl(r: RapportCrawl): { statut: "OUI" | "PARTIELLEMENT" | "NON" | null; part: number | null; motif?: string } {
  if (r.analysees < 3) return { statut: null, part: null, motif: `seulement ${r.analysees} page(s) lisible(s), échantillon insuffisant` };
  // Pages quasi vides sans navigateur : site affiché en JavaScript, les balises ne sont pas lisibles de façon fiable
  const vides = r.pages.filter((p) => p.statut === 200 && p.mots < 30).length;
  if (vides / r.analysees > 0.5) return { statut: null, part: null, motif: `${vides}/${r.analysees} pages sans contenu lisible sans navigateur (site affiché en JavaScript) : à vérifier à la main ou avec un outil comme Screaming Frog en mode JavaScript` };
  const part = r.conformes / r.analysees;
  let statut: "OUI" | "PARTIELLEMENT" | "NON" = part >= 0.8 ? "OUI" : part >= 0.5 ? "PARTIELLEMENT" : "NON";
  const tauxCasses = r.liensCasses.length / (r.analysees + r.liensCasses.length);
  if (statut === "OUI" && (r.liensCasses.length >= 5 || tauxCasses > 0.1)) statut = "PARTIELLEMENT";
  return { statut, part };
}

/** Rapport CSV (une ligne par page), pour le CSM et le client. */
export function crawlEnCsv(r: Pick<RapportCrawl, "pages" | "liensCasses">): string {
  const esc = (v: unknown) => { const s = String(v ?? ""); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const entete = ["URL", "Statut HTTP", "Conforme", "Problèmes", "Avertissements", "Title", "Longueur title", "Meta description", "Longueur description", "H1", "Canonical", "Noindex", "Images", "Images sans alt", "Mots"];
  const lignes = r.pages.map((p) => [p.url, p.statut, p.anomalies.some((x) => x.gravite === "probleme") ? "non" : "oui",
    p.anomalies.filter((x) => x.gravite === "probleme").map((x) => x.libelle).join(" | "), p.anomalies.filter((x) => x.gravite === "avertissement").map((x) => x.libelle).join(" | "),
    p.titre ?? "", p.titre?.length ?? 0, p.description ?? "", p.description?.length ?? 0, p.h1, p.canonical ?? "", p.noindex ? "oui" : "non", p.images, p.imagesSansAlt, p.mots]);
  const casses = r.liensCasses.length ? ["", ["Lien cassé", "Statut HTTP", "Trouvé sur"].join(";"), ...r.liensCasses.map((l) => [l.url, l.statut, l.depuis].map(esc).join(";"))] : [];
  return "﻿" + [entete.join(";"), ...lignes.map((l) => l.map(esc).join(";")), ...casses].join("\r\n");
}
