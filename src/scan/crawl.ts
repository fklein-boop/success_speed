/**
 * Crawl SEO (VIS-09) : exploration polie d'un échantillon de pages du site (accueil, sitemap, liens internes),
 * puis contrôle des balises de chaque page : title, meta description, H1, canonical, noindex, attributs alt,
 * et liens internes cassés. Même hôte uniquement, 1 requête par seconde (fetcher), jamais de formulaire.
 * Module sans base : la page est analysée par des expressions régulières, comme le reste du scan.
 */
import { decoder, liens, metaContent, texteDe } from "./html";
import { recuperer, USER_AGENT, type Reponse } from "./fetcher";
import { analyserLlms, analyserRobots, analyserSitemap, autorise, lireRobots, lireSitemap, type AnalyseLlms, type AnalyseRobots, type AnalyseSitemap, type EntreeSitemap } from "./geo";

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
  /** Types schema.org trouvés dans le JSON-LD (Organization, Product, FAQPage…) */
  jsonld: string[];
  /** Comment la page a été trouvée */
  source: "accueil" | "sitemap" | "liens";
  dansSitemap: boolean;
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
  /** Analyses SEO technique et GEO (absentes des rapports antérieurs au 10/12/2026) */
  sitemap?: AnalyseSitemap;
  robots?: AnalyseRobots;
  llms?: AnalyseLlms;
  donneesStructurees?: { pagesAvec: number; types: Record<string, number>; organisationAccueil: boolean };
  /** Liens internes interdits aux robots par robots.txt (non explorés) */
  bloquesRobots?: string[];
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
  const jsonld = typesJsonLd(html);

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
    titre, description, h1, canonical, noindex, images: imgs.length, imagesSansAlt: sansAlt, mots, jsonld, source: "liens", dansSitemap: false, anomalies: a,
  };
}

/** Types schema.org déclarés en JSON-LD (y compris dans @graph). */
export function typesJsonLd(html: string): string[] {
  const out = new Set<string>();
  const visiter = (o: unknown, prof = 0): void => {
    if (!o || typeof o !== "object" || prof > 6) return;
    if (Array.isArray(o)) { for (const x of o) visiter(x, prof + 1); return; }
    const t = (o as Record<string, unknown>)["@type"];
    for (const x of Array.isArray(t) ? t : [t]) if (typeof x === "string") out.add(x.replace(/^https?:\/\/schema\.org\//, ""));
    for (const v of Object.values(o)) if (v && typeof v === "object") visiter(v, prof + 1);
  };
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visiter(JSON.parse(m[1].trim())); } catch { /* JSON-LD invalide : ignoré */ }
  }
  return [...out].slice(0, 15);
}

/** Ajoute les anomalies de doublons (title, description) sur l'ensemble des pages indexables. */
export function marquerDoublons(pages: PageSeo[]) {
  const indexables = pages.filter((p) => p.statut === 200 && !p.noindex && !p.redirigeVers);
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
  // Une URL redirigée n'est pas une page à part : seule la page d'arrivée compte
  const html200 = pages.filter((p) => p.statut === 200 && !p.redirigeVers);
  const parCode: RapportCrawl["parCode"] = {};
  for (const p of html200) for (const x of p.anomalies) (parCode[x.code] ??= { libelle: x.libelle, gravite: x.gravite, n: 0 }).n++;
  return { pages, liensCasses, analysees: html200.length, conformes: html200.filter((p) => !p.anomalies.some((x) => x.gravite === "probleme")).length, parCode, ...extra };
}

/** Lit le sitemap (déclaré dans robots.txt, sinon /sitemap.xml ou /sitemap_index.xml) et ses sous-sitemaps, avec les dates. */
async function lireSitemaps(origine: string, declares: string[], get: (u: string) => Promise<Reponse | null>, maxFichiers = 10, maxUrls = 50_000) {
  const a_lire = declares.length ? [...declares] : [`${origine}/sitemap.xml`, `${origine}/sitemap_index.xml`];
  const entrees: EntreeSitemap[] = [];
  const lus = new Set<string>();
  let url: string | null = null, fichiers = 0, partiel = false;
  while (a_lire.length) {
    const u = a_lire.shift()!;
    if (lus.has(u)) continue;
    if (lus.size >= maxFichiers || entrees.length >= maxUrls) { partiel = true; break; }
    lus.add(u);
    const r = await get(u);
    if (!r || r.statut !== 200 || !/<(urlset|sitemapindex)/i.test(r.corps)) continue;
    url ??= r.urlFinale; fichiers++;
    const s = lireSitemap(r.corps);
    if (s.index) a_lire.push(...s.entrees.map((e) => e.url));
    else entrees.push(...s.entrees);
    if (!declares.length) a_lire.splice(0, a_lire.length, ...(s.index ? s.entrees.map((e) => e.url) : []));
  }
  return { url, fichiers, entrees: entrees.slice(0, maxUrls), partiel };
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
  const lire = async (u: string, accept = "application/xml,text/xml,text/plain,*/*") => { try { return await get(u, { maxRedirections: 5, accept }); } catch { return null; } };
  const rRobots = await lire(`${base.origin}/robots.txt`);
  const robotsTxt = rRobots && rRobots.statut === 200 && !/<html/i.test(rRobots.corps) ? rRobots.corps : null;
  const { groupes, sitemaps: declares } = lireRobots(robotsTxt ?? "");
  // Notre robot respecte robots.txt (groupe « * » ou SpeedmediaAuditBot) ; les liens interdits sont listés, pas explorés
  const bloques = new Set<string>();
  const permis = (u: string) => { try { const x = new URL(u); return autorise(groupes, USER_AGENT.includes("SpeedmediaAuditBot") ? "SpeedmediaAuditBot" : "*", x.pathname + x.search).ok; } catch { return false; } };
  const candidat = (u: string) => {
    if (!memeSite(u) || EXT_NON_HTML.test(u) || EXCLUS.test(u)) return false;
    if (!permis(u)) { if (bloques.size < 200) bloques.add(u); return false; }
    return true;
  };

  const pages: PageSeo[] = [];
  const statuts = new Map<string, number>();
  const sources = new Map<string, string>();
  const viaLiens = new Set<string>();
  const vus = new Set<string>();
  const file: string[] = [];
  const ajouter = (u: string, depuis: string) => {
    const n = normaliser(u);
    if (!n) return;
    if (depuis !== "sitemap") viaLiens.add(n);
    if (vus.has(n) || !candidat(n)) return;
    vus.add(n); file.push(n); sources.set(n, depuis);
  };

  const pAccueil = { ...analyserPage(accueil), source: "accueil" as const, redirigeVers: null };
  pages.push(pAccueil);
  vus.add(normaliser(accueil.urlFinale)!); vus.add(normaliser(accueil.url)!);
  statuts.set(normaliser(accueil.urlFinale)!, accueil.statut);
  for (const l of liens(accueil.corps, accueil.urlFinale)) ajouter(l.href, accueil.urlFinale);

  const sm = await lireSitemaps(base.origin, declares, lire);
  const sitemap = sm.entrees.map((e) => e.url);
  // Moitié du budget de pages pour un échantillon du sitemap (pages profondes), placé en tête de file, le reste par les liens
  const tete = echantillon(sitemap.filter((u) => { const n = normaliser(u); return !!n && candidat(n); }), Math.floor(maxPages / 2));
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
      const source = sources.get(u) === "sitemap" ? "sitemap" as const : "liens" as const;
      if (r.statut >= 400) { pages.push({ url: u, statut: r.statut, redirigeVers: null, titre: null, description: null, h1: 0, canonical: null, noindex: false, images: 0, imagesSansAlt: 0, mots: 0, jsonld: [], source, dansSitemap: false, anomalies: [{ code: "erreur-http", gravite: "probleme", libelle: `Page en erreur (${r.statut})` }] }); continue; }
      if (!/html/i.test(type)) continue;
      const p = { ...analyserPage(r), url: u, source };
      if (r.redirections.length) p.redirigeVers = r.urlFinale;
      if (!memeSite(r.urlFinale)) continue; // redirigée hors du site
      pages.push(p);
      if (pages.length < maxPages * 3) for (const l of liens(r.corps, r.urlFinale)) ajouter(l.href, r.urlFinale);
    }
  };
  await Promise.all([travailleur(), travailleur(), travailleur()]);

  marquerDoublons(pages);
  const liensCasses: LienCasse[] = pages.filter((p) => p.statut >= 400).map((p) => ({ url: p.url, statut: p.statut, depuis: sources.get(p.url) ?? "" }));
  // llms.txt (et llms-full.txt) : fichiers proposés pour guider les IA
  const rLlms = await lire(`${base.origin}/llms.txt`, "text/plain,text/markdown,*/*");
  const llmsTxt = rLlms && rLlms.statut === 200 && !/<html|<!doctype/i.test(rLlms.corps.slice(0, 500)) ? rLlms.corps : null;
  const rFull = llmsTxt ? await lire(`${base.origin}/llms-full.txt`, "text/plain,*/*") : null;
  const llms = analyserLlms(llmsTxt, `${base.origin}/llms.txt`, base.origin, !!rFull && rFull.statut === 200 && !/<html|<!doctype/i.test(rFull.corps.slice(0, 500)));

  const dansSitemap = new Set(sm.entrees.map((e) => normaliser(e.url)).filter((u): u is string => !!u));
  for (const p of pages) p.dansSitemap = dansSitemap.has(normaliser(p.url) ?? p.url) || (!!p.redirigeVers && dansSitemap.has(normaliser(p.redirigeVers) ?? ""));
  const sitemapAnalyse = analyserSitemap({
    url: sm.url, declareRobots: declares.length > 0, fichiers: sm.fichiers, entrees: sm.entrees, partiel: sm.partiel, normaliser, hote: base.hostname, protocole: base.protocol,
    pages: pages.map((p) => ({ url: p.url, statut: p.statut, noindex: p.noindex, canonicalAutre: p.anomalies.some((a) => a.code === "canonical-autre"), redirigee: !!p.redirigeVers,
      viaLiens: p.source !== "sitemap" || viaLiens.has(p.url), viaSitemap: p.source === "sitemap" })),
  });
  const robotsAnalyse = analyserRobots(robotsTxt, [...bloques].map((u) => { try { const x = new URL(u); return x.pathname + x.search; } catch { return "/"; } }));
  const types: Record<string, number> = {};
  const finales = pages.filter((p) => p.statut === 200 && !p.redirigeVers);
  for (const p of finales) for (const t of p.jsonld) types[t] = (types[t] ?? 0) + 1;
  const donneesStructurees = { pagesAvec: finales.filter((p) => p.jsonld.length).length, types, organisationAccueil: pAccueil.jsonld.some((t) => /Organization|TravelAgency|LocalBusiness|Corporation|WebSite/.test(t)) };
  return {
    ...synthese(pages, liensCasses, { sourceSitemap: sitemap.length > 0, tronque: file.length > 0, dureeMs: Date.now() - debut }),
    sitemap: sitemapAnalyse, robots: robotsAnalyse, llms, donneesStructurees, bloquesRobots: [...bloques].slice(0, 50),
  };
}

/** Statut proposé pour VIS-07 (indexation) : site indexable, sitemap présent et à jour. */
export function statutIndexation(r: RapportCrawl, accueilNoindex: boolean): { statut: "OUI" | "PARTIELLEMENT" | "NON"; texte: string } {
  const s = r.sitemap!, rb = r.robots!;
  if (accueilNoindex) return { statut: "NON", texte: "La page d'accueil est exclue de Google (noindex)." };
  if (rb.bloqueTout) return { statut: "NON", texte: "robots.txt bloque l'exploration de tout le site." };
  if (!s.present) return { statut: "PARTIELLEMENT", texte: "Site indexable mais sans sitemap." };
  if (!s.nbUrls) return { statut: "PARTIELLEMENT", texte: "Site indexable mais sitemap vide : le fichier existe sans aucune URL." };
  if (s.anomalies.length) return { statut: "PARTIELLEMENT", texte: `Sitemap présent (${s.nbUrls} URL) mais pas à jour : ${s.anomalies[0].charAt(0).toLowerCase()}${s.anomalies[0].slice(1)}${s.anomalies.length > 1 ? ` (+${s.anomalies.length - 1} autre(s) point(s))` : ""}.` };
  return { statut: "OUI", texte: `Sitemap présent, déclaré, daté et à jour (${s.nbUrls} URL, dernière mise à jour il y a ${s.ageJours ?? "?"} jour(s)), site indexable.` };
}

/** Robots de recherche IA dont le blocage empêche d'être cité dans les réponses (ChatGPT, Perplexity, Claude, Google, Bing). */
export const ROBOTS_IA_ESSENTIELS = ["OAI-SearchBot", "ChatGPT-User", "PerplexityBot", "Claude-SearchBot", "Googlebot", "Bingbot"];

/** Statut proposé pour VIS-10 (ouverture aux IA, GEO). */
export function statutGeo(r: RapportCrawl): { statut: "OUI" | "PARTIELLEMENT" | "NON"; manques: string[] } {
  const rb = r.robots!, llms = r.llms!, ds = r.donneesStructurees!;
  const bloques = rb.rechercheBloques.filter((a) => ROBOTS_IA_ESSENTIELS.includes(a));
  if (rb.bloqueTout || bloques.length) return { statut: "NON", manques: [`robots.txt bloque ${rb.bloqueTout ? "tous les robots" : bloques.join(", ")} : le site ne peut pas être cité par ces IA`] };
  const manques: string[] = [];
  if (!llms.present) manques.push("pas de llms.txt");
  else if (llms.anomalies.length > 1) manques.push(`llms.txt incomplet (${llms.anomalies.length} points)`);
  if (!ds.organisationAccueil) manques.push("pas de données structurées Organization / TravelAgency sur l'accueil");
  if (r.analysees >= 5 && ds.pagesAvec / r.analysees < 0.5) manques.push(`données structurées sur ${ds.pagesAvec}/${r.analysees} pages seulement`);
  if (!rb.present) manques.push("pas de robots.txt");
  return { statut: manques.length ? "PARTIELLEMENT" : "OUI", manques };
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

/** Rapport CSV : une ligne par page, puis sitemap, robots des IA, llms.txt, liens cassés et bloqués. */
export function crawlEnCsv(r: Pick<RapportCrawl, "pages" | "liensCasses"> & Partial<RapportCrawl>): string {
  const esc = (v: unknown) => { const s = String(v ?? ""); return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const ligne = (l: unknown[]) => l.map(esc).join(";");
  const ouiNon = (b: boolean | undefined) => (b ? "oui" : "non");
  const entete = ["URL", "Statut HTTP", "Conforme", "Problèmes", "Avertissements", "Title", "Longueur title", "Meta description", "Longueur description", "H1", "Canonical", "Noindex", "Images", "Images sans alt", "Mots", "Trouvée par", "Dans le sitemap", "Données structurées", "Redirigée vers"];
  const lignes = r.pages.map((p) => [p.url, p.statut, p.anomalies.some((x) => x.gravite === "probleme") ? "non" : "oui",
    p.anomalies.filter((x) => x.gravite === "probleme").map((x) => x.libelle).join(" | "), p.anomalies.filter((x) => x.gravite === "avertissement").map((x) => x.libelle).join(" | "),
    p.titre ?? "", p.titre?.length ?? 0, p.description ?? "", p.description?.length ?? 0, p.h1, p.canonical ?? "", ouiNon(p.noindex), p.images, p.imagesSansAlt, p.mots,
    p.source ?? "", r.sitemap ? ouiNon(p.dansSitemap) : "", (p.jsonld ?? []).join(", "), p.redirigeVers ?? ""]);
  const out: string[] = [ligne(entete), ...lignes.map(ligne)];
  const section = (titre: string, rows: unknown[][]) => { if (rows.length) out.push("", ligne([titre]), ...rows.map(ligne)); };
  if (r.sitemap) {
    const s = r.sitemap;
    section("SITEMAP", [
      ["Présent", ouiNon(s.present), s.url ?? ""], ["Déclaré dans robots.txt", ouiNon(s.declareRobots)], ["Fichiers lus", s.fichiers], ["URL déclarées", `${s.nbUrls}${s.partiel ? " (lecture partielle)" : ""}`],
      ["URL avec date <lastmod>", s.avecLastmod], ["Dernière mise à jour déclarée", s.dernierLastmod ?? "", s.ageJours !== null ? `il y a ${s.ageJours} jour(s)` : ""], ["Dates toutes identiques", ouiNon(s.datesIdentiques)],
      ["Pages trouvées par les liens absentes du sitemap", `${s.absentesDuSitemap.length}/${s.pagesCrawlees}`], ["URL du sitemap en erreur ou non indexables", `${s.urlsObsoletes.length}/${s.urlsTestees}`],
      ...s.anomalies.map((a) => ["À corriger", a]),
    ]);
    section("PAGES ABSENTES DU SITEMAP", s.absentesDuSitemap.map((u) => [u]));
    section("URL DU SITEMAP À RETIRER OU CORRIGER", s.urlsObsoletes.map((u) => [u.url, u.raison]));
  }
  if (r.robots) {
    section("ROBOTS.TXT ET ROBOTS DES IA", [
      ["robots.txt présent", ouiNon(r.robots.present)], ["Bloque tout le site", ouiNon(r.robots.bloqueTout)],
      ["Robot", "Éditeur", "Usage", "Autorisé sur le site", "Règle dédiée"],
      ...r.robots.robots.map((x) => [x.agent, x.editeur, x.usage === "recherche" ? "réponses et recherche (citation du site)" : "entraînement des modèles", ouiNon(x.autorise), ouiNon(x.regleDediee)]),
    ]);
    section("LIENS INTERNES INTERDITS À GOOGLEBOT PAR ROBOTS.TXT (souvent volontaire : recherche, devis ; à vérifier pour les pages de vente)", r.robots.pagesBloqueesGoogle.map((c) => [c]));
  }
  if (r.llms) {
    const l = r.llms;
    section("LLMS.TXT", [["Présent", ouiNon(l.present), l.url], ...(l.present ? [["Titre", l.titre ?? ""], ["Résumé", ouiNon(l.resume)], ["Sections", l.sections], ["Liens vers le site", `${l.liensSite}/${l.liens}`], ["llms-full.txt", ouiNon(l.llmsFull)]] : []), ...l.anomalies.map((a) => ["À corriger", a])]);
  }
  if (r.donneesStructurees) section("DONNÉES STRUCTURÉES (JSON-LD)", [["Pages avec JSON-LD", `${r.donneesStructurees.pagesAvec}/${r.analysees ?? ""}`], ["Organization / TravelAgency sur l'accueil", ouiNon(r.donneesStructurees.organisationAccueil)],
    ...Object.entries(r.donneesStructurees.types).sort((a, b) => b[1] - a[1]).map(([t, n]) => [t, `${n} page(s)`])]);
  section("LIENS CASSÉS", r.liensCasses.length ? [["Lien cassé", "Statut HTTP", "Trouvé sur"], ...r.liensCasses.map((l) => [l.url, l.statut, l.depuis])] : []);
  return "\uFEFF" + out.join("\r\n");
}
