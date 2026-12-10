import { statutFromSeuil } from "@/lib/audit/score";
import { liens, metaContent } from "../html";
import { nonVerifiable, type Detecteur } from "../types";
import { lienAvis } from "../places";
import { statutCrawl, statutGeo, statutIndexation, ROBOTS_IA_ESSENTIELS } from "../crawl";
import { JOURS_GSC, statutGsc } from "../gsc";

/** VIS-07 : indexation (robots.txt, noindex) et sitemap présent, déclaré, daté et à jour par rapport aux pages trouvées par le crawl. */
export const VIS07: Detecteur = {
  critereId: "VIS-07",
  libelle: "Indexation : robots.txt, sitemap à jour, noindex",
  async run(ctx) {
    const home = await ctx.accueil();
    const metaRobots = metaContent(home.corps, "robots") ?? "";
    const noindex = /noindex/i.test(metaRobots) || /noindex/i.test(home.headers["x-robots-tag"] ?? "");
    const r = await ctx.crawl();
    const s = r.sitemap!, rb = r.robots!;
    const { statut, texte } = statutIndexation(r, noindex);
    const preuve = {
      texte: [
        `robots.txt : ${rb.present ? (rb.bloqueTout ? "bloque tout le site" : "présent") : "absent"}${rb.pagesBloqueesGoogle.length ? `, ${rb.pagesBloqueesGoogle.length} lien(s) interne(s) volontairement interdit(s) aux robots (à vérifier)` : ""}.`,
        `Sitemap : ${s.present ? `${s.url} (${s.nbUrls}${s.partiel ? "+" : ""} URL, ${s.fichiers} fichier(s)), ${s.declareRobots ? "déclaré" : "non déclaré"} dans robots.txt` : "introuvable"}.`,
        s.present ? `Dernière mise à jour déclarée : ${s.dernierLastmod ? `${s.dernierLastmod.slice(0, 10)} (il y a ${s.ageJours} j)` : "aucune date"}. Couverture : ${s.pagesCrawlees - s.absentesDuSitemap.length}/${s.pagesCrawlees} pages trouvées par les liens sont dans le sitemap ; ${s.urlsObsoletes.length}/${s.urlsTestees} URL du sitemap testées en erreur ou non indexables.` : "",
        `Page d'accueil : ${noindex ? "noindex (exclue de Google)" : "indexable"}. Détail dans le rapport CSV du crawl (VIS-09).`,
      ].filter(Boolean).join(" "),
      url: s.url ?? `${new URL(home.urlFinale).origin}/robots.txt`,
      extrait: [...s.anomalies, ...s.absentesDuSitemap.slice(0, 3).map((u) => `Absente du sitemap : ${u}`), ...s.urlsObsoletes.slice(0, 3).map((u) => `Dans le sitemap mais ${u.raison} : ${u.url}`)].join("\n") || undefined,
    };
    return { statut, valeur: s.nbUrls, texte, confiance: s.partiel ? "moyenne" : "haute", preuve };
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

/** VIS-10 : ouverture aux moteurs de réponse IA (GEO) : robots des IA autorisés, llms.txt, données structurées. */
export const VIS10: Detecteur = {
  critereId: "VIS-10",
  libelle: "Ouverture aux IA (GEO) : robots.txt, llms.txt, données structurées",
  async run(ctx) {
    const r = await ctx.crawl();
    const home = await ctx.accueil();
    const rb = r.robots!, llms = r.llms!, ds = r.donneesStructurees!;
    const { statut, manques } = statutGeo(r);
    const recherche = rb.robots.filter((x) => x.usage === "recherche"), entr = rb.robots.filter((x) => x.usage === "entrainement");
    const texte = statut === "OUI" ? "Site ouvert aux IA de recherche, llms.txt présent et données structurées en place."
      : statut === "NON" ? `${manques[0].charAt(0).toUpperCase()}${manques[0].slice(1)}.`
      : `Site accessible aux IA de recherche, mais ${manques.join(", ")}.`;
    return {
      statut, valeur: null, texte, confiance: "haute",
      preuve: {
        texte: [
          `Robots des IA de recherche autorisés : ${recherche.filter((x) => x.autorise).length}/${recherche.length}${rb.rechercheBloques.length ? ` (bloqués : ${rb.rechercheBloques.join(", ")})` : ""}.`,
          `Robots d'entraînement bloqués : ${rb.entrainementBloques.length ? rb.entrainementBloques.join(", ") : "aucun"} (choix de l'agence, sans effet sur la citation dans les réponses).`,
          `llms.txt : ${llms.present ? `présent, ${llms.sections} section(s), ${llms.liensSite} lien(s) vers le site${llms.llmsFull ? ", llms-full.txt présent" : ""}` : "absent"}.`,
          `Données structurées : ${ds.pagesAvec}/${r.analysees} pages${Object.keys(ds.types).length ? ` (${Object.entries(ds.types).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([t]) => t).join(", ")})` : ""} ; Organization / TravelAgency sur l'accueil : ${ds.organisationAccueil ? "oui" : "non"}.`,
          "Robots essentiels pour être cité : " + ROBOTS_IA_ESSENTIELS.join(", ") + ". llms.txt est une proposition récente, lue par certains assistants : utile, sans garantie. Détail dans le rapport CSV du crawl (VIS-09).",
        ].join(" "),
        url: llms.present ? llms.url : `${new URL(home.urlFinale).origin}/robots.txt`,
        extrait: [...manques.map((m) => `À faire : ${m}`), ...(llms.present ? llms.anomalies.map((a) => `llms.txt : ${a}`) : [])].join("\n") || undefined,
      },
    };
  },
};

/** VIS-11 : Google Search Console (indexation de l'accueil, sitemap soumis et lu, trafic organique sur 90 jours vs N-1). */
export const VIS11: Detecteur = {
  critereId: "VIS-11",
  libelle: "Search Console : indexation, sitemap soumis, trafic organique",
  async run(ctx) {
    let res;
    try { res = await ctx.searchConsole(); }
    catch (e) { return nonVerifiable(`Search Console indisponible : ${e instanceof Error ? e.message.replace(/\.$/, "") : "erreur"}.`, { source: "Google Search Console" }); }
    if (!res.connecte) return nonVerifiable(res.motif, { source: "Google Search Console" });
    const r = res.rapport;
    const { statut, points } = statutGsc(r);
    const nb = (n: number) => n.toLocaleString("fr-FR");
    const texte = statut === "OUI" ? `Bonne santé dans Google : ${points.map((p) => p.libelle).join(", ")}.` : `À corriger : ${points.filter((p) => !p.ok).map((p) => p.libelle).join(", ")}.`;
    return {
      statut, valeur: r.total.clics, texte, confiance: "haute",
      preuve: {
        texte: [
          `Propriété ${r.propriete}, ${JOURS_GSC} derniers jours (${r.periode.debut} au ${r.periode.fin}) : ${nb(r.total.clics)} clics, ${nb(r.total.impressions)} impressions, CTR ${(r.total.ctr * 100).toFixed(1).replace(".", ",")} %, position moyenne ${r.total.position.toFixed(1).replace(".", ",")}.`,
          `Même période N-1 : ${nb(r.totalN1.clics)} clics${r.evolution !== null ? ` (${r.evolution >= 0 ? "+" : ""}${r.evolution} %)` : ""}.`,
          r.partMarque !== null ? `${r.partMarque} % des clics viennent de recherches sur la marque (${r.marques.join(", ")}) : ${r.partMarque > 70 ? "le site est peu trouvé hors marque" : "bonne visibilité hors marque"}.` : "",
          `${r.opportunites.length} requête(s) hors marque en position 4 à 15 à pousser, ${r.ctrFaible.length} page(s) vues mais peu cliquées. Détail dans le rapport CSV.`,
        ].filter(Boolean).join(" "),
        source: "Google Search Console",
        url: `https://search.google.com/search-console/performance/search-analytics?resource_id=${encodeURIComponent(r.propriete)}`,
        extrait: [...points.map((p) => `${p.ok ? "✓" : "✗"} ${p.libelle}`), ...r.opportunites.slice(0, 5).map((o) => `À pousser : « ${o.cle} » (position ${o.position.toFixed(1).replace(".", ",")}, ${nb(o.impressions)} impressions)`)].join("\n"),
        gsc: r,
      },
    };
  },
};
