import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * Compte de service Google (audit-csm@….iam.gserviceaccount.com), partagé par Google Analytics 4 et Search Console.
 * Clé : variable GA4_CREDENTIALS (contenu JSON, ou JSON encodé en base64) ou GA4_CREDENTIALS_FILE (chemin du fichier).
 * La clé n'est jamais écrite dans les journaux ni renvoyée à l'interface. Jeton OAuth signé localement (JWT RS256).
 * Sans « server-only » : le module est aussi utilisé par le moteur de scan (worker).
 */
export interface Identifiants { client_email: string; private_key: string }

export function lireIdentifiants(): Identifiants | null {
  try {
    let brut = process.env.GA4_CREDENTIALS?.trim();
    if (!brut && process.env.GA4_CREDENTIALS_FILE) brut = readFileSync(process.env.GA4_CREDENTIALS_FILE, "utf8");
    if (!brut) return null;
    const json = brut.startsWith("{") ? brut : Buffer.from(brut, "base64").toString("utf8");
    const j = JSON.parse(json) as Partial<Identifiants>;
    return j.client_email && j.private_key ? { client_email: j.client_email, private_key: j.private_key } : null;
  } catch { return null; }
}

export const compteServiceConfigure = () => lireIdentifiants() !== null;
export const emailCompteService = () => lireIdentifiants()?.client_email ?? null;

export class GoogleError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

type Fetch = typeof fetch;
let fetcher: Fetch = (...a) => fetch(...a);
const jetons = new Map<string, { valeur: string; expire: number; email: string }>();
/** Pour les tests : remplace l'accès réseau. */
export function definirFetchGoogle(f: Fetch | null) { fetcher = f ?? ((...a) => fetch(...a)); jetons.clear(); }
export const fetchGoogle: Fetch = (...a) => fetcher(...a);

const b64url = (b: string) => Buffer.from(b).toString("base64url");

/** Jeton d'accès pour un périmètre (scope) en lecture seule, mis en cache une heure. */
export async function jetonGoogle(scope: string, nomService = "Google"): Promise<string> {
  const id = lireIdentifiants();
  if (!id) throw new GoogleError(`Clé du compte de service Google non configurée (variable GA4_CREDENTIALS) : ${nomService} indisponible.`, 503);
  const c = jetons.get(scope);
  if (c && c.email === id.client_email && c.expire > Date.now() + 60_000) return c.valeur;
  const t = Math.floor(Date.now() / 1000);
  const entete = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const corps = b64url(JSON.stringify({ iss: id.client_email, scope, aud: "https://oauth2.googleapis.com/token", iat: t, exp: t + 3600 }));
  let signature: string;
  try { signature = createSign("RSA-SHA256").update(`${entete}.${corps}`).sign(id.private_key, "base64url"); }
  catch { throw new GoogleError("Clé du compte de service Google illisible : vérifiez le fichier JSON.", 503); }
  const r = await fetcher("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${entete}.${corps}.${signature}` }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new GoogleError("Google refuse la clé du compte de service (clé révoquée ou supprimée ?).", 503);
  const j = await r.json() as { access_token: string; expires_in: number };
  jetons.set(scope, { valeur: j.access_token, expire: Date.now() + j.expires_in * 1000, email: id.client_email });
  return j.access_token;
}
