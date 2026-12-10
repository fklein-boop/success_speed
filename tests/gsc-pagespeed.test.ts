import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { definirFetchGoogle } from "@/lib/google/compte-service";
import { proprietePour } from "@/lib/gsc/client";
import { analyserSearchConsole, estMarque, gscEnCsv, statutGsc, termesMarque } from "@/scan/gsc";
import { appelPageSpeed, definirFetchPsi, traduireErreurPsi } from "@/scan/pagespeed";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

describe("PageSpeed : erreurs explicites et nouvelle tentative", () => {
  afterAll(() => definirFetchPsi(null));
  it("traduit les refus de Google", () => {
    expect(traduireErreurPsi(400, { error: { message: "API key not valid. Please pass a valid API key." } }, true)).toMatch(/invalide/);
    expect(traduireErreurPsi(403, { error: { message: "PageSpeed Insights API has not been used in project 123 before or it is disabled." } }, true)).toMatch(/non activée/);
    expect(traduireErreurPsi(403, { error: { message: "Requests from referer <empty> are blocked.", details: [{ reason: "API_KEY_HTTP_REFERRER_BLOCKED" }] } }, true)).toMatch(/sites web/);
    expect(traduireErreurPsi(429, null, false)).toMatch(/n'est pas configurée/);
    expect(traduireErreurPsi(500, { error: { message: "Lighthouse returned error: NO_FCP." } }, true)).toMatch(/NO_FCP/);
  });
  it("réessaie une fois après une erreur 500, pas après une erreur de clé", async () => {
    let n = 0;
    definirFetchPsi(async () => { n++; return n === 1 ? json({ error: { message: "Lighthouse returned error: FAILED_DOCUMENT_REQUEST" } }, 500) : json({ lighthouseResult: { categories: { performance: { score: 0.91 } } } }); });
    expect((await appelPageSpeed("https://ex.fr", "desktop", "k")).lighthouseResult?.categories?.performance?.score).toBe(0.91);
    expect(n).toBe(2);
    n = 0;
    definirFetchPsi(async () => { n++; return json({ error: { message: "API key not valid." } }, 400); });
    await expect(appelPageSpeed("https://ex.fr", "mobile", "k")).rejects.toThrow(/invalide/);
    expect(n).toBe(1);
  });
});

describe("Search Console", () => {
  it("trouve la propriété : domaine d'abord, sinon préfixe d'URL https", () => {
    const props = [{ siteUrl: "http://ex.fr/", permission: "siteRestrictedUser" }, { siteUrl: "https://www.ex.fr/", permission: "siteRestrictedUser" }];
    expect(proprietePour("https://www.ex.fr/", "ex.fr", props)?.siteUrl).toBe("https://www.ex.fr/");
    expect(proprietePour("https://www.ex.fr/", "ex.fr", [...props, { siteUrl: "sc-domain:ex.fr", permission: "siteOwner" }])?.siteUrl).toBe("sc-domain:ex.fr");
    expect(proprietePour("https://autre.fr/", "autre.fr", props)).toBeNull();
  });
  it("termes de marque", () => {
    expect(termesMarque("voyagespeirani.com", "Voyages Peirani")).toEqual(["voyagespeirani", "peirani"]);
    expect(estMarque("Peirani voyage Corse", ["peirani"])).toBe(true);
    expect(estMarque("circuit corse", ["peirani"])).toBe(false);
  });

  describe("analyse avec un faux Google", () => {
    const appels: string[] = [];
    beforeAll(() => {
      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      process.env.GA4_CREDENTIALS = JSON.stringify({ client_email: "audit@projet.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
      definirFetchGoogle(async (input, init) => {
        const u = String(input); appels.push(u);
        if (u.includes("oauth2")) return json({ access_token: "jeton", expires_in: 3600 });
        if (u.endsWith("/sites")) return json({ siteEntry: [{ siteUrl: "sc-domain:ex.fr", permissionLevel: "siteRestrictedUser" }, { siteUrl: "sc-domain:x.fr", permissionLevel: "siteUnverifiedUser" }] });
        if (u.endsWith("/sitemaps")) return json({ sitemap: [{ path: "https://www.ex.fr/sitemap.xml", lastSubmitted: "2026-11-01T00:00:00Z", lastDownloaded: "2026-12-05T00:00:00Z", errors: "0", warnings: "1", contents: [{ type: "web", submitted: "120" }] }] });
        if (u.includes("urlInspection")) {
          const b = JSON.parse(String(init?.body)) as { inspectionUrl: string };
          return json({ inspectionResult: { indexStatusResult: { verdict: "PASS", coverageState: "Envoyée et indexée", lastCrawlTime: "2026-12-01T00:00:00Z", googleCanonical: b.inspectionUrl }, richResultsResult: { detectedItems: [{ richResultType: "Breadcrumbs" }] } } });
        }
        const b = JSON.parse(String(init?.body)) as { startDate: string; dimensions: string[] };
        const n1 = b.startDate.startsWith("2025");
        if (!b.dimensions.length) return json({ rows: [{ keys: [], clicks: n1 ? 1000 : 1200, impressions: 40000, ctr: 0.03, position: 12.3 }] });
        if (b.dimensions[0] === "device") return json({ rows: [{ keys: ["MOBILE"], clicks: 800, impressions: 30000, ctr: 0.027, position: 13 }] });
        if (b.dimensions[0] === "query") return json({ rows: [
          { keys: ["exotik voyages"], clicks: 600, impressions: 2000, ctr: 0.3, position: 1.1 },
          { keys: ["circuit egypte"], clicks: 40, impressions: 9000, ctr: 0.004, position: 7.2 },
          { keys: ["croisière nil"], clicks: 200, impressions: 3000, ctr: 0.066, position: 2.5 },
        ] });
        return json({ rows: [{ keys: ["https://www.ex.fr/egypte"], clicks: 300, impressions: 20000, ctr: 0.005, position: 6 }, { keys: ["https://www.ex.fr/"], clicks: 500, impressions: 3000, ctr: 0.16, position: 2 }] });
      });
    });
    afterAll(() => { delete process.env.GA4_CREDENTIALS; definirFetchGoogle(null); });

    it("rapport complet, statut et CSV", async () => {
      const res = await analyserSearchConsole({ url: "https://www.ex.fr/", domaine: "ex.fr", nomClient: "Exotik Voyages", maintenant: new Date("2026-12-10") });
      expect(res.connecte).toBe(true);
      if (!res.connecte) return;
      const r = res.rapport;
      expect(r.periode).toEqual({ debut: "2026-09-09", fin: "2026-12-07", debutN1: "2025-09-10", finN1: "2025-12-08" });
      expect(r).toMatchObject({ propriete: "sc-domain:ex.fr", evolution: 20, partMarque: 71 });
      expect(r.opportunites.map((o) => o.cle)).toEqual(["circuit egypte"]);
      expect(r.ctrFaible.map((o) => o.cle)).toEqual(["https://www.ex.fr/egypte"]);
      expect(r.inspections.map((i) => i.url)).toEqual(["https://www.ex.fr/", "https://www.ex.fr/egypte"]);
      expect(statutGsc(r, new Date("2026-12-10"))).toMatchObject({ statut: "OUI" });
      expect(statutGsc({ ...r, evolution: -30 }, new Date("2026-12-10")).statut).toBe("PARTIELLEMENT");
      expect(statutGsc({ ...r, inspections: [{ ...r.inspections[0], verdict: "NEUTRAL", couverture: "Explorée, actuellement non indexée" }] }, new Date("2026-12-10"))).toMatchObject({ statut: "NON" });
      const csv = gscEnCsv(r);
      expect(csv).toContain("OPPORTUNITÉS"); expect(csv).toContain("circuit egypte"); expect(csv).toContain("SITEMAPS SOUMIS");
      // Lecture seule : aucune requête d'écriture vers Search Console
      expect(appels.filter((u) => /submit|delete|sitemaps\/http/.test(u))).toEqual([]);
    });
    it("site sans propriété : non vérifiable avec la marche à suivre", async () => {
      const res = await analyserSearchConsole({ url: "https://www.autre.fr/", domaine: "autre.fr" });
      expect(res).toMatchObject({ connecte: false });
      if (!res.connecte) expect(res.motif).toMatch(/audit@projet\.iam\.gserviceaccount\.com.*Restreint/);
    });
  });
});
