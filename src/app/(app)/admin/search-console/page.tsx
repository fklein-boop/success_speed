import { getDb } from "@/db";
import { etatSearchConsole } from "@/lib/server/gsc";

export const dynamic = "force-dynamic";

const PERMISSIONS: Record<string, string> = { siteOwner: "Propriétaire", siteFullUser: "Complet", siteRestrictedUser: "Restreint" };

/** Google Search Console : connexion du compte de service et propriétés rattachées aux sites clients (VIS-11). */
export default async function SearchConsolePage() {
  const db = await getDb();
  const e = await etatSearchConsole(db);
  const relies = e.sites.filter((s) => s.propriete).length;
  return (
    <div className="space-y-4">
      <p className="max-w-3xl text-sm text-gris-texte">
        Le critère VIS-11 lit la Search Console de chaque site au moment du scan : indexation de la page d&apos;accueil et des pages clés, sitemaps soumis,
        clics et impressions sur 90 jours comparés à N-1, requêtes, part de la marque et opportunités. Le rapport complet se télécharge en CSV depuis la preuve.
        Un site sans propriété accessible est « non vérifiable » : il ne pèse pas sur le score. Accès en lecture seule, avec le compte de service de Google Analytics.
      </p>

      <section className="carte p-4" aria-labelledby="gsc-cx">
        <h2 id="gsc-cx" className="text-lg">1. Connexion</h2>
        {!e.configure ? (
          <p className="mt-2 text-sm">Clé du compte de service absente : c&apos;est la même que pour Google Analytics (variable <code>GA4_CREDENTIALS</code>).</p>
        ) : (
          <p className="mt-2 text-sm">Compte de service : <code>{e.compte}</code>. {e.erreur ? <span role="alert" className="font-semibold text-rouge-texte">{e.erreur}</span> : <span className="text-[#0b7a5e]">Connexion réussie, {e.proprietes.length} propriété(s) accessible(s).</span>}</p>
        )}
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-semibold">Donner l&apos;accès à un site (2 minutes par site)</summary>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            <li>Une seule fois : dans Google Cloud (projet du compte de service), API et services → Bibliothèque → « Google Search Console API » → Activer.</li>
            <li>Dans Search Console, choisir la propriété du site (de préférence la propriété « Domaine »).</li>
            <li>Paramètres → Utilisateurs et autorisations → Ajouter un utilisateur.</li>
            <li>Adresse : <code>{e.compte ?? "adresse du compte de service"}</code>, autorisation « Restreint », puis Ajouter.</li>
            <li>Recharger cette page : le site passe à « relié ». Le prochain scan remplit VIS-11.</li>
          </ol>
        </details>
      </section>

      <section className="carte p-4" aria-labelledby="gsc-sites">
        <h2 id="gsc-sites" className="text-lg">2. Sites clients ({relies}/{e.sites.length} reliés)</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-gris-clair text-left"><th className="px-3 py-2">Client</th><th className="px-3 py-2">Site</th><th className="px-3 py-2">Propriété Search Console</th></tr></thead>
            <tbody>
              {e.sites.map((s) => (
                <tr key={s.id} className="border-b border-gris-clair/60">
                  <td className="px-3 py-2">{s.nom} <span className="text-xs text-gris-texte">{s.id}</span></td>
                  <td className="px-3 py-2 break-all">{s.url}</td>
                  <td className="px-3 py-2">{s.propriete ? <span className="text-[#0b7a5e]">{s.propriete.siteUrl} · {PERMISSIONS[s.propriete.permission] ?? s.propriete.permission}</span> : <span className="text-rouge-texte">non relié</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {e.proprietes.some((p) => !e.sites.some((s) => s.propriete?.siteUrl === p.siteUrl)) && (
          <p className="mt-3 text-xs text-gris-texte">Propriétés accessibles sans site client correspondant : {e.proprietes.filter((p) => !e.sites.some((s) => s.propriete?.siteUrl === p.siteUrl)).map((p) => p.siteUrl).join(", ")}.</p>
        )}
      </section>
    </div>
  );
}
