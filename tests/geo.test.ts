import { describe, expect, it } from "vitest";
import { analyserLlms, analyserRobots, analyserSitemap, autorise, lireRobots, lireSitemap } from "@/scan/geo";
import { normaliser, statutGeo, typesJsonLd } from "@/scan/crawl";

describe("robots.txt et robots des IA", () => {
  const txt = `User-agent: *\nDisallow: /search/\nAllow: /search/promo\n\nUser-agent: GPTBot\nUser-agent: CCBot\nDisallow: /\n\nUser-agent: PerplexityBot\nDisallow:\n\nSitemap: https://ex.fr/sitemap.xml`;
  it("groupes, règle la plus longue, groupe dédié prioritaire", () => {
    const { groupes, sitemaps } = lireRobots(txt);
    expect(sitemaps).toEqual(["https://ex.fr/sitemap.xml"]);
    expect(autorise(groupes, "Googlebot", "/search/x").ok).toBe(false);
    expect(autorise(groupes, "Googlebot", "/search/promo").ok).toBe(true);
    expect(autorise(groupes, "GPTBot", "/").ok).toBe(false);
    expect(autorise(groupes, "PerplexityBot", "/search/x")).toEqual({ ok: true, groupe: "dedie" });
  });
  it("robots d'entraînement bloqués signalés, robots de recherche autorisés", () => {
    const a = analyserRobots(txt, ["/search/a", "/circuits"]);
    expect(a.entrainementBloques).toEqual(["GPTBot", "CCBot"]);
    expect(a.rechercheBloques).toEqual([]);
    expect(a.pagesBloqueesGoogle).toEqual(["/search/a"]);
    expect(analyserRobots("User-agent: *\nDisallow: /").bloqueTout).toBe(true);
    expect(analyserRobots(null).present).toBe(false);
  });
});

describe("llms.txt", () => {
  it("structure complète, ou points manquants", () => {
    const bon = `# Agence Ex\n> Agence de voyages lyonnaise, circuits accompagnés.\n\n## Circuits\n${Array.from({ length: 6 }, (_, i) => `- [Circuit ${i}](https://ex.fr/c${i}): détail`).join("\n")}`;
    expect(analyserLlms(bon, "https://ex.fr/llms.txt", "https://ex.fr")).toMatchObject({ present: true, titre: "Agence Ex", resume: true, sections: 1, liensSite: 6, anomalies: [] });
    expect(analyserLlms("Bienvenue", "u", "https://ex.fr").anomalies).toHaveLength(4);
    expect(analyserLlms(null, "u", "https://ex.fr")).toMatchObject({ present: false });
  });
});

describe("sitemap : présence, fraîcheur, couverture", () => {
  const xml = `<urlset><url><loc>http://ex.fr/a</loc><lastmod>2026-12-01</lastmod></url><url><loc>https://ex.fr/b</loc><lastmod>2026-11-01</lastmod></url><url><loc>https://ex.fr/vieille</loc></url></urlset>`;
  it("lit les URL et les dates", () => {
    expect(lireSitemap(xml).entrees).toEqual([{ url: "http://ex.fr/a", lastmod: "2026-12-01" }, { url: "https://ex.fr/b", lastmod: "2026-11-01" }, { url: "https://ex.fr/vieille", lastmod: null }]);
    expect(lireSitemap("<sitemapindex><sitemap><loc>https://ex.fr/s1.xml</loc></sitemap></sitemapindex>")).toMatchObject({ index: true, entrees: [{ url: "https://ex.fr/s1.xml" }] });
  });
  it("pages absentes, URL obsolètes, http, non déclaré", () => {
    const p = (url: string, x: Partial<{ statut: number; viaLiens: boolean; viaSitemap: boolean; redirigee: boolean }> = {}) => ({ url, statut: 200, noindex: false, canonicalAutre: false, redirigee: false, viaLiens: true, viaSitemap: false, ...x });
    const a = analyserSitemap({
      url: "https://ex.fr/sitemap.xml", declareRobots: false, fichiers: 1, entrees: lireSitemap(xml).entrees, partiel: false, maintenant: new Date("2026-12-10"), normaliser, hote: "ex.fr", protocole: "https:",
      pages: [p("https://ex.fr/b"), ...["c", "d", "e", "f", "g"].map((x) => p(`https://ex.fr/${x}`)), p("https://ex.fr/vieille", { statut: 404, viaLiens: false, viaSitemap: true })],
    });
    expect(a).toMatchObject({ nbUrls: 3, avecLastmod: 2, dernierLastmod: "2026-12-01", ageJours: 9, absentesDuSitemap: ["https://ex.fr/c", "https://ex.fr/d", "https://ex.fr/e", "https://ex.fr/f", "https://ex.fr/g"], urlsObsoletes: [{ url: "https://ex.fr/vieille", raison: "erreur 404" }] });
    const txt = a.anomalies.join(" | ");
    expect(txt).toMatch(/non déclaré/); expect(txt).toMatch(/5\/6 pages trouvées par les liens absentes/); expect(txt).toMatch(/1\/3 URL du sitemap en http:\/\//);
    // Moins de 5 URL du sitemap testées : pas de conclusion sur les URL obsolètes
    expect(txt).not.toMatch(/en erreur, redirigées/);
    const vide = analyserSitemap({ url: "https://ex.fr/sitemap.xml", declareRobots: true, fichiers: 1, entrees: [], partiel: false, pages: [], normaliser, hote: "ex.fr" });
    expect(vide.anomalies[0]).toMatch(/Sitemap vide/);
  });
});

describe("GEO (VIS-10)", () => {
  it("JSON-LD lu jusque dans @graph", () => {
    expect(typesJsonLd(`<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"TravelAgency"},{"@type":["Product","TouristTrip"],"offers":{"@type":"Offer"}}]}</script>`).sort()).toEqual(["Offer", "Product", "TouristTrip", "TravelAgency"]);
  });
  it("NON si un robot de recherche IA essentiel est bloqué ; OUI si tout est en place", () => {
    const base = { pages: [], liensCasses: [], analysees: 10, conformes: 10, parCode: {}, sourceSitemap: true, tronque: false, dureeMs: 1 };
    const llms = analyserLlms(`# A\n> B\n## C\n${Array.from({ length: 5 }, (_, i) => `[x](https://ex.fr/${i})`).join("\n")}`, "u", "https://ex.fr");
    const ds = { pagesAvec: 8, types: { TravelAgency: 1 }, organisationAccueil: true };
    expect(statutGeo({ ...base, robots: analyserRobots("User-agent: OAI-SearchBot\nDisallow: /"), llms, donneesStructurees: ds }).statut).toBe("NON");
    expect(statutGeo({ ...base, robots: analyserRobots("User-agent: GPTBot\nDisallow: /"), llms, donneesStructurees: ds })).toEqual({ statut: "OUI", manques: [] });
    expect(statutGeo({ ...base, robots: analyserRobots(""), llms: analyserLlms(null, "u", "https://ex.fr"), donneesStructurees: { ...ds, organisationAccueil: false } }).manques).toEqual(["pas de llms.txt", "pas de données structurées Organization / TravelAgency sur l'accueil"]);
  });
});
