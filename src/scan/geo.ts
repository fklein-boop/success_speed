/**
 * SEO technique et GEO (Generative Engine Optimization) : sitemap, robots.txt face aux robots des IA, llms.txt.
 * Fonctions pures, appelées par le crawl (crawl.ts) ; les données viennent des fichiers publics du site.
 */

// ───────── robots.txt ─────────

export interface GroupeRobots { agents: string[]; regles: { allow: boolean; chemin: string }[] }

/** Découpe un robots.txt en groupes (plusieurs User-agent consécutifs partagent les mêmes règles). */
export function lireRobots(txt: string): { groupes: GroupeRobots[]; sitemaps: string[] } {
  const groupes: GroupeRobots[] = [];
  const sitemaps: string[] = [];
  let courant: GroupeRobots | null = null, dansAgents = false;
  for (const brute of txt.split(/\r?\n/)) {
    const l = brute.replace(/#.*$/, "").trim();
    const m = l.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const [cle, val] = [m[1].toLowerCase(), m[2].trim()];
    if (cle === "sitemap") { if (val) sitemaps.push(val); continue; }
    if (cle === "user-agent") {
      if (!courant || !dansAgents) { courant = { agents: [], regles: [] }; groupes.push(courant); }
      courant.agents.push(val.toLowerCase()); dansAgents = true; continue;
    }
    dansAgents = false;
    if (!courant) continue;
    if (cle === "allow" || cle === "disallow") {
      // « Disallow: » vide = tout autorisé
      if (cle === "disallow" && !val) continue;
      courant.regles.push({ allow: cle === "allow", chemin: val });
    }
  }
  return { groupes, sitemaps };
}

const motif = (chemin: string) => new RegExp("^" + chemin.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));

/**
 * Le robot `agent` peut-il explorer `chemin` ? Règles de la RFC 9309 : groupe le plus spécifique (nom du robot,
 * sinon « * »), règle la plus longue, Allow l'emporte à longueur égale. Renvoie aussi le groupe appliqué.
 */
export function autorise(groupes: GroupeRobots[], agent: string, chemin = "/"): { ok: boolean; groupe: "dedie" | "general" | "aucun" } {
  const a = agent.toLowerCase();
  const dedies = groupes.filter((g) => g.agents.some((x) => x !== "*" && a.startsWith(x)));
  const choisis = dedies.length ? dedies : groupes.filter((g) => g.agents.includes("*"));
  if (!choisis.length) return { ok: true, groupe: "aucun" };
  let meilleure: { allow: boolean; n: number } | null = null;
  for (const r of choisis.flatMap((g) => g.regles)) {
    if (!motif(r.chemin).test(chemin)) continue;
    const n = r.chemin.length;
    if (!meilleure || n > meilleure.n || (n === meilleure.n && r.allow)) meilleure = { allow: r.allow, n };
  }
  return { ok: meilleure ? meilleure.allow : true, groupe: dedies.length ? "dedie" : "general" };
}

/** Robots des IA suivis. « recherche » : citent le site dans leurs réponses ; « entrainement » : collectent pour entraîner un modèle. */
export const ROBOTS_IA: { agent: string; editeur: string; usage: "recherche" | "entrainement" }[] = [
  { agent: "OAI-SearchBot", editeur: "OpenAI (ChatGPT recherche)", usage: "recherche" },
  { agent: "ChatGPT-User", editeur: "OpenAI (ChatGPT, lecture à la demande)", usage: "recherche" },
  { agent: "PerplexityBot", editeur: "Perplexity", usage: "recherche" },
  { agent: "Perplexity-User", editeur: "Perplexity (lecture à la demande)", usage: "recherche" },
  { agent: "Claude-SearchBot", editeur: "Anthropic (Claude recherche)", usage: "recherche" },
  { agent: "Claude-User", editeur: "Anthropic (Claude, lecture à la demande)", usage: "recherche" },
  { agent: "Googlebot", editeur: "Google (recherche et AI Overviews)", usage: "recherche" },
  { agent: "Bingbot", editeur: "Microsoft (Bing et Copilot)", usage: "recherche" },
  { agent: "Applebot", editeur: "Apple (Siri, Spotlight)", usage: "recherche" },
  { agent: "GPTBot", editeur: "OpenAI (entraînement)", usage: "entrainement" },
  { agent: "ClaudeBot", editeur: "Anthropic (entraînement)", usage: "entrainement" },
  { agent: "Google-Extended", editeur: "Google (Gemini, entraînement)", usage: "entrainement" },
  { agent: "Applebot-Extended", editeur: "Apple (entraînement)", usage: "entrainement" },
  { agent: "CCBot", editeur: "Common Crawl (jeux de données)", usage: "entrainement" },
  { agent: "Meta-ExternalAgent", editeur: "Meta (entraînement)", usage: "entrainement" },
];

export interface AnalyseRobots {
  present: boolean;
  bloqueTout: boolean;
  sitemapsDeclares: string[];
  robots: { agent: string; editeur: string; usage: "recherche" | "entrainement"; autorise: boolean; regleDediee: boolean }[];
  /** Robots de recherche IA bloqués sur la page d'accueil : le site ne peut pas être cité */
  rechercheBloques: string[];
  entrainementBloques: string[];
  /** Liens internes interdits à Googlebot par robots.txt (souvent volontaire : recherche, devis, compte ; à vérifier pour les pages de vente) */
  pagesBloqueesGoogle: string[];
}

export function analyserRobots(txt: string | null, chemins: string[] = []): AnalyseRobots {
  const { groupes, sitemaps } = lireRobots(txt ?? "");
  const robots = ROBOTS_IA.map((r) => { const x = autorise(groupes, r.agent, "/"); return { ...r, autorise: x.ok, regleDediee: x.groupe === "dedie" }; });
  return {
    present: txt !== null,
    bloqueTout: !autorise(groupes, "*", "/").ok && !autorise(groupes, "Googlebot", "/").ok,
    sitemapsDeclares: sitemaps,
    robots,
    rechercheBloques: robots.filter((r) => r.usage === "recherche" && !r.autorise).map((r) => r.agent),
    entrainementBloques: robots.filter((r) => r.usage === "entrainement" && !r.autorise).map((r) => r.agent),
    pagesBloqueesGoogle: chemins.filter((c) => !autorise(groupes, "Googlebot", c).ok).slice(0, 20),
  };
}

// ───────── llms.txt (proposition llmstxt.org) ─────────

export interface AnalyseLlms {
  present: boolean;
  url: string;
  /** Titre « # Nom », résumé « > … », sections « ## », liens markdown */
  titre: string | null;
  resume: boolean;
  sections: number;
  liens: number;
  liensSite: number;
  llmsFull: boolean;
  taille: number;
  anomalies: string[];
}

export function analyserLlms(txt: string | null, url: string, origine: string, llmsFull = false): AnalyseLlms {
  if (txt === null) return { present: false, url, titre: null, resume: false, sections: 0, liens: 0, liensSite: 0, llmsFull, taille: 0, anomalies: ["Pas de fichier llms.txt"] };
  const lignes = txt.split(/\r?\n/);
  const titre = lignes.find((l) => /^#\s+\S/.test(l))?.replace(/^#\s+/, "").trim() ?? null;
  const resume = lignes.some((l) => /^>\s*\S/.test(l));
  const sections = lignes.filter((l) => /^##\s+\S/.test(l)).length;
  const liens = [...txt.matchAll(/\[[^\]]+\]\(([^)\s]+)/g)].map((m) => m[1]);
  const hote = new URL(origine).hostname.replace(/^www\./, "");
  const liensSite = liens.filter((l) => { try { return new URL(l, origine).hostname.replace(/^www\./, "") === hote; } catch { return false; } }).length;
  const anomalies: string[] = [];
  if (!titre) anomalies.push("Titre « # Nom du site » absent (première ligne attendue)");
  if (!resume) anomalies.push("Résumé « > … » absent : une phrase qui dit qui vous êtes et ce que vous vendez");
  if (!sections) anomalies.push("Aucune section « ## » (ex. ## Destinations, ## Circuits, ## Infos pratiques)");
  if (liensSite < 5) anomalies.push(`Seulement ${liensSite} lien(s) vers les pages du site : listez les pages clés à faire lire aux IA`);
  return { present: true, url, titre, resume, sections, liens: liens.length, liensSite, llmsFull, taille: txt.length, anomalies };
}

// ───────── Sitemap ─────────

export interface EntreeSitemap { url: string; lastmod: string | null }

/** Entrées d'un fichier sitemap (urlset) : URL et date de dernière modification. */
export function lireSitemap(xml: string): { index: boolean; entrees: EntreeSitemap[] } {
  const index = /<sitemapindex/i.test(xml);
  const bloc = index ? /<sitemap\b[^>]*>([\s\S]*?)<\/sitemap>/gi : /<url\b[^>]*>([\s\S]*?)<\/url>/gi;
  const entrees: EntreeSitemap[] = [];
  for (const m of xml.matchAll(bloc)) {
    const loc = m[1].match(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]\s]+)/i)?.[1];
    if (!loc) continue;
    const lm = m[1].match(/<lastmod>\s*([^<\s]+)/i)?.[1] ?? null;
    entrees.push({ url: loc.replace(/&amp;/g, "&"), lastmod: lm });
  }
  return { index, entrees };
}

export interface AnalyseSitemap {
  present: boolean;
  url: string | null;
  declareRobots: boolean;
  fichiers: number;
  nbUrls: number;
  /** Lecture arrêtée avant la fin (très gros sitemap) */
  partiel: boolean;
  avecLastmod: number;
  /** Date la plus récente et part des dates identiques (date générée automatiquement, sans valeur) */
  dernierLastmod: string | null;
  ageJours: number | null;
  datesIdentiques: boolean;
  /** Couverture : pages trouvées par le crawl (liens), indexables, absentes du sitemap */
  pagesCrawlees: number;
  absentesDuSitemap: string[];
  /** URL du sitemap en erreur, redirigées, en noindex ou canonisées ailleurs (sur l'échantillon exploré) */
  urlsTestees: number;
  urlsObsoletes: { url: string; raison: string }[];
  autreDomaine: number;
  anomalies: string[];
}

export function analyserSitemap(x: {
  url: string | null; declareRobots: boolean; fichiers: number; entrees: EntreeSitemap[]; partiel: boolean; maintenant?: Date;
  /** Pages explorées : URL normalisée, statut, noindex, canonical vers ailleurs, découverte par les liens (pas par le sitemap) */
  pages: { url: string; statut: number; noindex: boolean; canonicalAutre: boolean; redirigee: boolean; viaLiens: boolean; viaSitemap: boolean }[];
  normaliser: (u: string) => string | null; hote: string; protocole?: string;
}): AnalyseSitemap {
  const maintenant = x.maintenant ?? new Date();
  const dates = x.entrees.map((e) => e.lastmod).filter((d): d is string => !!d && !isNaN(Date.parse(d)));
  const dernier = dates.length ? dates.reduce((a, b) => (Date.parse(a) > Date.parse(b) ? a : b)) : null;
  const age = dernier ? Math.floor((maintenant.getTime() - Date.parse(dernier)) / 86_400_000) : null;
  const jours = new Map<string, number>();
  for (const d of dates) jours.set(d.slice(0, 10), (jours.get(d.slice(0, 10)) ?? 0) + 1);
  const datesIdentiques = dates.length >= 20 && Math.max(...jours.values()) / dates.length > 0.9;
  const dansSitemap = new Set(x.entrees.map((e) => x.normaliser(e.url)).filter((u): u is string => !!u));
  const hote = x.hote.replace(/^www\./, "");
  const autreDomaine = x.entrees.filter((e) => { try { return new URL(e.url).hostname.replace(/^www\./, "") !== hote; } catch { return true; } }).length;
  const enHttp = x.protocole === "https:" ? x.entrees.filter((e) => e.url.startsWith("http://")).length : 0;
  const indexables = x.pages.map((p) => ({ ...p, url: x.normaliser(p.url) ?? p.url })).filter((p) => p.viaLiens && p.statut === 200 && !p.noindex && !p.canonicalAutre && !p.redirigee);
  const absentes = x.partiel ? [] : indexables.filter((p) => !dansSitemap.has(p.url)).map((p) => p.url);
  const testees = x.pages.filter((p) => p.viaSitemap);
  const obsoletes = testees.flatMap((p) => p.statut >= 400 ? [{ url: p.url, raison: `erreur ${p.statut}` }] : p.redirigee ? [{ url: p.url, raison: "redirigée" }]
    : p.noindex ? [{ url: p.url, raison: "noindex" }] : p.canonicalAutre ? [{ url: p.url, raison: "canonical vers une autre URL" }] : []);

  const anomalies: string[] = [];
  if (!x.url) anomalies.push("Aucun sitemap trouvé (ni déclaré dans robots.txt, ni à /sitemap.xml)");
  else if (!x.entrees.length) {
    anomalies.push("Sitemap vide (fichier présent mais aucune URL) : Google et les IA n'y trouvent aucune page");
    if (!x.declareRobots) anomalies.push("Sitemap non déclaré dans robots.txt (ligne « Sitemap: https://… »)");
  } else {
    if (!x.declareRobots) anomalies.push("Sitemap non déclaré dans robots.txt (ligne « Sitemap: https://… »)");
    if (!dates.length) anomalies.push("Aucune date <lastmod> : Google et les IA ne savent pas quelles pages ont changé");
    else if (datesIdentiques) anomalies.push("Dates <lastmod> toutes identiques (générées à chaque appel) : Google les ignore");
    if (age !== null && age > 180) anomalies.push(`Dernière mise à jour déclarée il y a ${age} jours : sitemap probablement figé`);
    if (indexables.length >= 5 && absentes.length / indexables.length > 0.2) anomalies.push(`${absentes.length}/${indexables.length} pages trouvées par les liens absentes du sitemap : sitemap incomplet ou pas à jour`);
    if (testees.length >= 5 && obsoletes.length / testees.length > 0.1) anomalies.push(`${obsoletes.length}/${testees.length} URL du sitemap en erreur, redirigées ou non indexables`);
    if (enHttp) anomalies.push(`${enHttp}/${x.entrees.length} URL du sitemap en http:// au lieu de https:// (chaque URL redirige)`);
    if (autreDomaine) anomalies.push(`${autreDomaine} URL d'un autre domaine dans le sitemap`);
  }
  return {
    present: !!x.url, url: x.url, declareRobots: x.declareRobots, fichiers: x.fichiers, nbUrls: x.entrees.length, partiel: x.partiel,
    avecLastmod: dates.length, dernierLastmod: dernier, ageJours: age, datesIdentiques,
    pagesCrawlees: indexables.length, absentesDuSitemap: absentes.slice(0, 50), urlsTestees: testees.length, urlsObsoletes: obsoletes.slice(0, 50), autreDomaine, anomalies,
  };
}

/** Le sitemap est-il « à jour » : présent, daté, frais, complet et propre ? */
export const sitemapAJour = (s: AnalyseSitemap) => s.present && s.anomalies.length === 0;
