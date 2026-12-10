import { and, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { clients, scanResults, scanRuns } from "@/db/schema";
import { assertUser } from "@/lib/server/auth";
import { AuditError } from "@/lib/server/audits";
import { handle } from "@/lib/server/http";
import { gscEnCsv, type RapportGsc } from "@/scan/gsc";

/** VIS-11 : rapport Search Console d'un scan (trafic, requêtes, opportunités, sitemaps, inspections), en CSV. */
export const GET = handle(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  await assertUser();
  const { id } = await ctx.params;
  const db = await getDb();
  const [r] = await db.select({ preuve: scanResults.preuve, client: clients.nom, fin: scanRuns.fin }).from(scanResults)
    .innerJoin(scanRuns, eq(scanRuns.id, scanResults.scanRunId)).innerJoin(clients, eq(clients.id, scanRuns.clientId))
    .where(and(eq(scanResults.scanRunId, Number(id)), eq(scanResults.critereId, "VIS-11")));
  const gsc = (r?.preuve as { gsc?: RapportGsc } | null)?.gsc;
  if (!gsc) throw new AuditError("Rapport Search Console introuvable pour ce scan.", 404);
  const slug = r!.client.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
  const nom = `search-console-${slug}-${(r!.fin ?? new Date()).toISOString().slice(0, 10)}.csv`;
  return new Response(gscEnCsv(gsc), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${nom}"`, "cache-control": "no-store" },
  });
});
