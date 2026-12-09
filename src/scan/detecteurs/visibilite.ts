import { statutFromSeuil } from "@/lib/audit/score";
import { liens, metaContent } from "../html";
import { nonVerifiable, type Detecteur } from "../types";
import { lienAvis } from "../places";
import { statutCrawl } from "../crawl";

export const VIS07: Detecteur = {
  critereId: "VIS-07",
  libelle: "Indexation : robots.txt, sitemap, noindex",
  async run(ctx) {
    const home = await ctx.accueil();
    const origine = new URL(home.urlFinale).origin;
    const robots = await ctx.get(`${origine}/robots.txt`, "text/plain,*/*");
    const robotsTxt = robots && !/<html/i.test(robots.corps) ? robots.corps : "";
    // Blocage global pour tous les robots ?
    const blocs = robotsTxt.split(/\n(?=\s*user-agent)/i);
    const bloqueTout = blocs.some((b) => /user-agent:\s*\*/i.test(b) && /^\s*disallow:\s*\/\s*$/im.test(b));
    const metaRobots = metaContent(home.corps, "robots") ?? "";
    const noindex = /noindex/i.test(metaRobots) || /noindex/i.test(home.headers["x-robots-tag"] ?? "");
    const declares = [...robotsTxt.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]);
    let sitemapUrl: string | null = null, nbUrls = 0, index = false;
    for (const u of [...declares, `${origine}/sitemap.xml`, `${origine}/sitemap_index.xml`].slice(0, 4)) {
      const s = await ctx.get(u, "application/xml,text/xml,*/*");
      if (!s || !/<(urlset|sitemapindex)/i.test(s.corps)) continue;
      sitemapUrl = s.urlFinale;
      index = /<sitemapindex/i.test(s.corps);
      if (index) {
        const enfants = [...s.corps.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/gi)].map((m) => m[1]).slice(0, 3);
        for (const e of enfants) { const c = await ctx.get(e, "application/xml,*/*"); nbUrls += c ? (c.corps.match(/<url>/gi) ?? []).length : 0; }
      } else nbUrls = (s.corps.match(/<url>/gi) ?? []).length;
      break;
    }
    const texte = [
      `robots.txt : ${robotsTxt ? (bloqueTout ? "bloque tout le site" : "présent") : "absent"}.`,
      `Sitemap : ${sitemapUrl ? `${sitemapUrl} (${nbUrls}${index ? "+ " : " "}URL)` : "introuvable"}.`,
      `Page d'accueil : ${noindex ? "noindex (exclue de Google)" : "indexable"}.`,
      "Le nombre de pages produits réellement indexées (requête site:) n'est pas vérifié automatiquement.",
    ].join(" ");
    const preuve = { texte, url: sitemapUrl ?? `${origine}/robots.txt` };
    if (noindex || bloqueTout) return { statut: "NON", valeur: nbUrls, texte: noindex ? "La page d'accueil est exclue de Google (noindex)." : "robots.txt bloque l'exploration de tout le site.", confiance: "haute", preuve };
    if (!sitemapUrl || nbUrls === 0) return { statut: "PARTIELLEMENT", valeur: nbUrls, texte: "Site indexable mais sans sitemap exploitable.", confiance: "haute", preuve };
    return { statut: "OUI", valeur: nbUrls, texte: `Sitemap présent (${nbUrls}${index ? "+" : ""} URL), site indexable.`, confiance: "moyenne", preuve };
  },
};

// ───────── Google Business Profile et réseaux sociaux (lot 2) ─────────

const RESEAUX: [string, RegExp][] = [
  ["Facebook", /facebook\.com\/(?!sharer|share|dialog|tr\b|plugins)/i], ["Instagram", /instagram\.com\//i], ["LinkedIn", /linkedin\.com\/(company|in|school)\//i],
  ["TikTok", /tiktok\.com\/@/i], ["YouTube", /youtube\.com\/(channel|c\/|user|@)|youtu\.be\//i], ["Pinterest", /pinterest\.[a-z.]+\/(?!pin\/create)/i], ["X / Twitter", /(twitter|x)\.com\/(?!share|intent)[A-Za-z0-9_]+\/?$/i],
];
const LIEN_GOOGLE = /g\.page\/|maps\.google\.|google\.[a-z.]+\/maps|goo\.gl\/maps|maps\.app\.goo\.gl|business\.google\.com|google\.[a-z.]+\/search\?[^"']*(lrd=|ludocid)/i;

const fichePreuve = (f: { nom: string; adresse: string | null; urlMaps: string | null; correspondance: string }) =>
  `Fiche Google : ${f.nom}${f.adresse ? ` (${f.adresse})` : ""} — identifiée par ${f.correspondance === "place_id" ? "identifiant enregistré" : f.correspondance === "site" ? "site web identique" : "nom seul, à confirmer"}.`;

export const VIS01: Detecteur = {
  critereId: "VIS-01",
  libelle: "Site lié depuis Google et les réseaux sociaux",
  async run(ctx) {
    const home = await ctx.accueil();
    const nav = await ctx.navigateur().catch(() => null);
    const tous = nav ? liens(nav.html, nav.urlFinale) : home.liens;
    const reseaux = RESEAUX.filter(([, re]) => tous.some((l) => re.test(l.href))).map(([n]) => n);
    const lienGoogle = tous.find((l) => LIEN_GOOGLE.test(l.href));
    let place = null, erreur: string | null = null;
    try { place = await ctx.place(); } catch (e) { erreur = e instanceof Error ? e.message : "erreur"; }
    const siteSurFiche = place ? (() => { try { return !!place!.site && new URL(place!.site).hostname.endsWith(ctx.domaine); } catch { return false; } })() : null;
    const lignes = [
      `Réseaux sociaux liés depuis le site : ${reseaux.length ? reseaux.join(", ") : "aucun"}.`,
      `Lien vers la fiche Google depuis le site : ${lienGoogle ? "oui" : "non"}.`,
      place ? `${fichePreuve(place)} Site indiqué sur la fiche : ${place.site ?? "aucun"}.` : ctx.placesDisponible ? `Fiche Google introuvable${erreur ? ` (${erreur})` : ""}.` : "Fiche Google non consultée (clé Google Places non configurée).",
    ].join(" ");
    // Pages sociales trouvées (une par réseau) : ouvertes depuis la carte VIS-05 pour compter les publications
    const pagesSociales = RESEAUX.map(([, re]) => tous.find((l) => re.test(l.href))?.href).filter((h): h is string => !!h);
    const preuve = { texte: lignes, url: place?.urlMaps ?? lienGoogle?.href ?? home.urlFinale, source: place ? "Google Places + page d'accueil" : "Page d'accueil", ...(pagesSociales.length ? { extrait: pagesSociales.join("\n") } : {}) };
    const confiance = place && place.correspondance !== "nom" ? "haute" : "moyenne";
    if (place && siteSurFiche && reseaux.length) return { statut: "OUI", valeur: reseaux.length, texte: `Site indiqué sur la fiche Google et relié à ${reseaux.length} réseau(x) social(aux).`, confiance, preuve };
    if (place && !siteSurFiche) return { statut: reseaux.length ? "PARTIELLEMENT" : "NON", valeur: reseaux.length, texte: `La fiche Google n'indique pas le site${reseaux.length ? "" : " et aucun réseau social n'est lié"}.`, confiance: "moyenne", preuve };
    if (!place && !ctx.placesDisponible) {
      if (reseaux.length && lienGoogle) return { statut: "OUI", valeur: reseaux.length, texte: `Liens vers la fiche Google et ${reseaux.length} réseau(x) social(aux) ; fiche Google non consultée.`, confiance: "basse", preuve };
      return { statut: reseaux.length ? "PARTIELLEMENT" : "NON", valeur: reseaux.length, texte: reseaux.length ? `${reseaux.length} réseau(x) social(aux) lié(s) ; fiche Google à vérifier par le CSM.` : "Aucun lien vers les réseaux sociaux ni vers la fiche Google.", confiance: "basse", preuve };
    }
    return { statut: reseaux.length ? "PARTIELLEMENT" : "NON", valeur: reseaux.length, texte: reseaux.length ? "Réseaux sociaux liés, mais fiche Google introuvable ou sans le site." : "Ni fiche Google reliée au site, ni réseau social.", confiance: "moyenne", preuve };
  },
};

const fermeture = (p: { statut: string | null }) => (p.statut === "CLOSED_PERMANENTLY" ? " Fiche indiquée « définitivement fermé » par Google." : p.statut === "CLOSED_TEMPORARILY" ? " Fiche indiquée « temporairement fermé » par Google." : "");

export const VIS02: Detecteur = {
  critereId: "VIS-02",
  libelle: "Fiche Google : note ≥ 4,3 et ≥ 50 avis",
  async run(ctx) {
    if (!ctx.placesDisponible) return nonVerifiable(ctx.placesCause ?? "Fiche Google non consultée.");
    let place;
    try { place = await ctx.place(); } catch (e) { return nonVerifiable(`Fiche Google non consultée : ${e instanceof Error ? e.message : "erreur Google Places"}. Vérifiez la clé dans Administration (État des services).`); }
    if (!place) return nonVerifiable("Fiche Google Business Profile introuvable par l'API (ni par le nom, ni par le domaine) : à identifier par le CSM.");
    const texteFiche = `${place.note !== null ? `${String(place.note).replace(".", ",")}/5` : "pas de note"} sur ${place.nbAvis} avis.`;
    const preuve = { texte: `${fichePreuve(place)} ${texteFiche}${fermeture(place)}`, url: place.urlMaps ?? undefined, source: "Google Places" };
    const confiance = place.correspondance === "nom" ? "basse" : "haute";
    if (place.note === null) return { statut: "NON", valeur: null, texte: `Fiche Google sans note (aucun avis).${fermeture(place)}`, confiance, preuve };
    let statut = statutFromSeuil(place.note, { sens: "↑", seuilPlein: 4.3, seuilMoitie: 4.0 });
    if (statut === "OUI" && place.nbAvis < 50) statut = "PARTIELLEMENT";
    return { statut, valeur: place.note, texte: `Fiche Google : ${texteFiche}${place.nbAvis < 50 ? " Moins de 50 avis." : ""}${fermeture(place)}`, confiance, preuve };
  },
};

export const VIS03: Detecteur = {
  critereId: "VIS-03",
  libelle: "Réponse aux avis Google",
  async run(ctx) {
    if (!ctx.placesDisponible) return nonVerifiable(`${ctx.placesCause ?? "Fiche Google non consultée."} Ouvrez la fiche Google : sur les 10 derniers avis, combien ont une réponse de l'agence ?`);
    let place;
    try { place = await ctx.place(); } catch (e) { return nonVerifiable(`Fiche Google non consultée : ${e instanceof Error ? e.message : "erreur Google Places"}. Comptez les réponses sur la fiche à la main.`); }
    if (!place) return nonVerifiable("Fiche Google Business Profile introuvable : à identifier par le CSM, puis comptez les réponses sur les 10 derniers avis.");
    // L'API Google Places ne renvoie pas les réponses du propriétaire : comptage guidé par le CSM
    const texte = `Fiche trouvée : ${place.note !== null ? `${String(place.note).replace(".", ",")}/5` : "pas de note"} sur ${place.nbAvis} avis.${fermeture(place)} Ouvrez les 10 derniers avis : combien ont une réponse de l'agence ? (Google ne fournit pas les réponses par son API.)`;
    return nonVerifiable(texte, { url: lienAvis(place), texte: `${fichePreuve(place)} ${texte}`, source: "Google Places — lien direct vers les avis" });
  },
};

/** VIS-09 : balises SEO sur un échantillon de pages (crawl de 80 pages au plus, 1 par seconde). */
export const VIS09: Detecteur = {
  critereId: "VIS-09",
  libelle: "Balises SEO des pages (crawl)",
  async run(ctx) {
    const r = await ctx.crawl();
    const { statut, part, motif } = statutCrawl(r);
    const home = await ctx.accueil();
    if (statut === null) return nonVerifiable(`Crawl SEO : ${motif}.`, { url: home.urlFinale });
    const principaux = Object.values(r.parCode).filter((x) => x.gravite === "probleme").sort((a, b) => b.n - a.n);
    const avert = Object.values(r.parCode).filter((x) => x.gravite === "avertissement").sort((a, b) => b.n - a.n).slice(0, 4);
    const pct = Math.round(part! * 100);
    const texte = `${r.conformes}/${r.analysees} pages conformes (${pct} %)${r.liensCasses.length ? `, ${r.liensCasses.length} lien(s) interne(s) cassé(s)` : ""}.`
      + (principaux.length ? ` À corriger : ${principaux.slice(0, 3).map((x) => `${x.libelle.toLowerCase()} (${x.n})`).join(", ")}.` : "");
    const extrait = [
      ...principaux.map((x) => `${x.libelle} : ${x.n} page(s)`),
      ...avert.map((x) => `${x.libelle} : ${x.n} page(s) (avertissement)`),
      ...r.liensCasses.slice(0, 5).map((l) => `Lien cassé (${l.statut}) : ${l.url}`),
    ].join("\n");
    return {
      statut, valeur: pct, texte, confiance: r.analysees >= 20 ? "haute" : "moyenne",
      preuve: {
        texte: `Crawl de ${r.pages.length} page(s) en ${Math.round(r.dureeMs / 1000)} s${r.sourceSitemap ? " (accueil, échantillon du sitemap et liens internes)" : " (accueil et liens internes, pas de sitemap)"}${r.tronque ? ", limité à l'échantillon" : ""}. Une page est conforme si elle a un title unique, une meta description et un H1. Détail par page dans le rapport CSV.`,
        url: home.urlFinale, extrait, crawl: r,
      },
    };
  },
};
