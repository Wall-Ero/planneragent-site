import type { Env } from "../../types/env";
import { parseSessionCookieV1 } from "../contracts/session.cookie.v1";
import { D1OperationalIdentityRepositories } from "../persistence";
import { normalizeEmailIdentityV1 } from "./email.normalization.v1";

const json = (body: unknown, status = 200, headers: HeadersInit = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const clearCookie = (production: boolean) => `planneragent_session=; Path=/; HttpOnly; SameSite=Lax${production ? "; Secure" : ""}; Max-Age=0`;
async function verifiedEmailForSession(db: D1Database, session: Readonly<{ principal_id: string; external_authentication_identity_id: string }>): Promise<string | null> {
  const row = await db.prepare(`SELECT bindings.verified_normalized_email
    FROM oir_external_authentication_bindings bindings
    WHERE bindings.external_authentication_identity_id = ?
      AND bindings.principal_id = ?
      AND bindings.provider = 'EMAIL_OWNERSHIP'
      AND bindings.issuer = 'planneragent:email-ownership'
      AND bindings.verified_normalized_email IS NOT NULL`)
    .bind(session.external_authentication_identity_id, session.principal_id)
    .first<{ verified_normalized_email: string }>();
  if (!row) return null;
  try { const normalized=normalizeEmailIdentityV1(row.verified_normalized_email);return normalized===row.verified_normalized_email?normalized:null; } catch { return null; }
}

export async function emailSessionRouteV1(request: Request, env: Pick<Env, "POLICIES_DB" | "ENVIRONMENT">): Promise<Response> {
  const path = new URL(request.url).pathname, production = env.ENVIRONMENT === "production";
  if ((path === "/identity/session" && request.method !== "GET") || (path === "/identity/logout" && request.method !== "POST")) return json({ version: 1, error: "METHOD_NOT_ALLOWED" }, 405);
  if (path !== "/identity/session" && path !== "/identity/logout") return json({ version: 1, error: "NOT_FOUND" }, 404);
  const cookie = parseSessionCookieV1(request.headers.get("cookie"));
  if (cookie.status !== "VALID") {
    return json({ version: 1, status: "ANONYMOUS" }, 200,
      path === "/identity/logout" ? { "set-cookie": clearCookie(production) } : {});
  }
  const sessionId = cookie.sessionId;
  const repositories = new D1OperationalIdentityRepositories(env.POLICIES_DB), session = await repositories.sessions.find(sessionId);
  if (path === "/identity/logout") {
    if (session?.lifecycle_state === "ACTIVE") await repositories.sessions.logout(sessionId, "browser-session");
    return json({ version: 1, status: "ANONYMOUS" }, 200, { "set-cookie": clearCookie(production) });
  }
  if (!session || session.lifecycle_state !== "ACTIVE") return json({ version: 1, status: "ANONYMOUS" });
  if (Date.parse(session.expires_at) <= Date.now()) { await repositories.sessions.expire(sessionId, "EXPIRED:browser-session"); return json({ version: 1, status: "ANONYMOUS" }); }
  const principal = await repositories.principals.find(session.principal_id);
  if (!principal || principal.lifecycle_state !== "ACTIVE") return json({ version: 1, status: "ANONYMOUS" });
  const email = await verifiedEmailForSession(env.POLICIES_DB, session);
  if (!email) return json({ version: 1, status: "ANONYMOUS" });
  return json({ version: 1, status: "REGISTERED", email, expires_at: session.expires_at });
}
