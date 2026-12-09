import { describe, expect, it } from "vitest";
import { analyserPage, crawlEnCsv, crawler, normaliser, statutCrawl } from "@/scan/crawl";
import type { Reponse } from "@/scan/fetcher";

const texte = (n: number) => Array.from({ length: n }, (_, i) => `mot${i}`).join(" ");
const page = (titre: string | null, opts: { desc?: string | null; h1?: number; liens?: string[]; mots?: number; extra?: string } = {}) =>
  `<html><head>${titre !== null ? `<title>${titre}</title>` : ""}${opts.desc ? `<meta name="description" content="${opts.desc}">` : ""}${opts.extra ?? ""}</head><body>`
  + `${"<h1>Titre</h1>".repeat(opts.h1 ?? 1)}<p>${texte(opts.mots ?? 300)}</p>${(opts.liens ?? []).map((l) => `<a href="${l}">lien</a>`).join("")}</body></html>`;
const rep = (url: string, corps: string, statut = 200, extra: Partial<Reponse> = {}): Reponse => ({
  url, urlFinale: url, statut, headers: { "content-type": statut === 200 ? "text/html; charset=utf-8" : "text/html" }, setCookies: [], corps, redirections: [], dureeMs: 1, ...extra,
});

describe("Crawl SEO (VIS-09) — analyse d'une page", () => {
  it("page complète : conforme", () => {
    const p = analyserPage(rep("https://ex.fr/circuit", page("Circuit en Ouzbékistan, 12 jours", { desc: "Partez 12 jours sur la route de la soie : Samarcande, Boukhara et Khiva, guide francophone et vols inclus." })));
    expect(p.anomalies).toEqual([]);
  });
  it("title, description et H1 absents ; accents décodés ; noindex et canonical repérés", () => {
    const p = analyserPage(rep("https://ex.fr/a", page(null, { h1: 0, extra: '<meta name="robots" content="noindex"><link rel="canonical" href="https://ex.fr/b">' })));
    expect(p.anomalies.map((a) => a.code)).toEqual(expect.arrayContaining(["titre-absent", "description-absente", "h1-absent", "noindex", "canonical-autre"]));
    const q = analyserPage(rep("https://ex.fr/c", page("Croisières", { desc: "Découvrez l&#039;Europe" })));
    expect(q.description).toBe("Découvrez l'Europe");
  });
  it("URL normalisée : sans ancre ni paramètres de suivi", () => {
    expect(normaliser("https://ex.fr/a/?utm_source=x#haut")).toBe("https://ex.fr/a");
    expect(normaliser("mailto:x@ex.fr")).toBeNull();
  });
});

describe("Crawl SEO (VIS-09) — exploration", () => {
  // Site fictif : accueil → 4 pages, dont une en 404 et deux avec le même title ; le panier n'est jamais visité
  const site: Record<string, string | number> = {
    "https://ex.fr/robots.txt": "User-agent: *\nSitemap: https://ex.fr/sitemap.xml",
    "https://ex.fr/sitemap.xml": `<urlset><url><loc>https://ex.fr/circuits/egypte</loc></url><url><loc>https://ex.fr/disparue</loc></url></urlset>`,
    "https://ex.fr/circuits": page("Nos circuits", { desc: "Tous nos circuits accompagnés, de l'Égypte au Japon, avec départs garantis depuis Paris et la province.", liens: ["/circuits/egypte", "/panier"] }),
    "https://ex.fr/circuits/egypte": page("Nos circuits", { desc: "Croisière sur le Nil de Louxor à Assouan, huit jours à bord d'un bateau cinq étoiles.", h1: 0 }),
    "https://ex.fr/contact": page("Contact", { desc: "Contactez votre agence de voyages : téléphone, email et adresse de nos bureaux à Lyon." }),
    "https://ex.fr/disparue": 404,
  };
  const visites: string[] = [];
  const faux = (async (url: string) => {
    visites.push(url);
    const v = site[url];
    if (v === undefined) return rep(url, "introuvable", 404);
    return typeof v === "number" ? rep(url, "", v) : rep(url, v, 200, url.endsWith(".txt") || url.endsWith(".xml") ? { headers: { "content-type": "text/plain" } } : {});
  }) as never;

  it("explore le site, signale doublons, H1 manquant et pages en erreur, sans toucher au panier", async () => {
    const accueil = rep("https://ex.fr/", page("Agence de voyages à Lyon", { desc: "Votre agence de voyages à Lyon depuis 1985 : circuits, croisières et séjours sur mesure en petits groupes.", liens: ["/circuits", "/contact", "https://autre-site.fr/x", "/panier"] }));
    const r = await crawler(accueil, { maxPages: 20, budgetMs: 10_000, recuperer: faux });
    expect(visites.some((u) => u.includes("panier") || u.includes("autre-site"))).toBe(false);
    expect(r.pages.map((p) => p.url).sort()).toEqual(["https://ex.fr/", "https://ex.fr/circuits", "https://ex.fr/circuits/egypte", "https://ex.fr/contact", "https://ex.fr/disparue"]);
    expect(r.analysees).toBe(4);
    expect(r.conformes).toBe(2);
    expect(r.parCode["titre-duplique"].n).toBe(2);
    expect(r.parCode["h1-absent"].n).toBe(1);
    expect(r.liensCasses).toEqual([{ url: "https://ex.fr/disparue", statut: 404, depuis: "sitemap" }]);
    expect(r.sourceSitemap).toBe(true);
    expect(statutCrawl(r)).toMatchObject({ statut: "PARTIELLEMENT", part: 0.5 });
    const csv = crawlEnCsv(r);
    expect(csv.split("\r\n")[0]).toMatch(/^﻿URL;Statut HTTP;Conforme;Problèmes/);
    expect(csv).toContain("Lien cassé;Statut HTTP;Trouvé sur");
  });
});

describe("Crawl SEO (VIS-09) — statut proposé", () => {
  const rapport = (conformes: number, analysees: number, casses = 0, mots = 300) => ({
    pages: Array.from({ length: analysees }, (_, i) => ({ url: `https://ex.fr/${i}`, statut: 200, mots } as never)),
    liensCasses: Array.from({ length: casses }, (_, i) => ({ url: `https://ex.fr/x${i}`, statut: 404, depuis: "" })),
    analysees, conformes, parCode: {}, sourceSitemap: true, tronque: false, dureeMs: 1,
  });
  it("80 % conformes = OUI, 50 % = PARTIELLEMENT, sinon NON ; 5 liens cassés plafonnent à PARTIELLEMENT", () => {
    expect(statutCrawl(rapport(40, 50)).statut).toBe("OUI");
    expect(statutCrawl(rapport(40, 50, 5)).statut).toBe("PARTIELLEMENT");
    expect(statutCrawl(rapport(25, 50)).statut).toBe("PARTIELLEMENT");
    expect(statutCrawl(rapport(10, 50)).statut).toBe("NON");
  });
  it("trop peu de pages, ou site affiché en JavaScript : non vérifiable", () => {
    expect(statutCrawl(rapport(2, 2)).statut).toBeNull();
    expect(statutCrawl(rapport(0, 20, 0, 5))).toMatchObject({ statut: null, motif: expect.stringMatching(/JavaScript/) });
  });
});

describe("Crawl SEO (VIS-09) — ajout au référentiel d'une base existante", () => {
  it("VIS-09 ajouté une seule fois, sans changer le score des audits existants", async () => {
    process.env.PGLITE_DIR = "memory";
    const { getDb } = await import("@/db");
    const { seedReferentiel } = await import("@/lib/seed");
    const { ajouterNouveauxCriteres } = await import("@/lib/server/referentiel");
    const { criteres } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    await migrate(db as never, { migrationsFolder: "drizzle" });
    await seedReferentiel(db);
    await db.delete(criteres).where(eq(criteres.id, "VIS-09"));
    expect(await ajouterNouveauxCriteres(db)).toEqual(["VIS-09"]);
    const [c] = await db.select().from(criteres).where(eq(criteres.id, "VIS-09"));
    expect(c).toMatchObject({ pilier: "Visibilité & présence en ligne", points: 6, actif: true });
    expect(await ajouterNouveauxCriteres(db)).toEqual([]);
  });
});
