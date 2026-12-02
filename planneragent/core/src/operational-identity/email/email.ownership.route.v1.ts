import type { Env } from "../../types/env";
import { parseSessionCookieV1 } from "../contracts/session.cookie.v1";
import { createEmailOwnershipRuntimeV1, EmailOwnershipErrorV1, type EmailOwnershipRegistrationRuntimeV1 } from "./email.ownership.v1";

const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function allowed(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
}

export async function emailOwnershipRouteV1(
  request: Request,
  env: Env,
  dependency?: EmailOwnershipRegistrationRuntimeV1,
) {
  if (request.method !== "POST") return json({ version: 1, error: "METHOD_NOT_ALLOWED" }, 405);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ version: 1, error: "REQUEST_INVALID" }, 400);
  }

  const path = new URL(request.url).pathname;
  try {
    if (path === "/identity/email/challenge") {
      if (!allowed(body, ["email"])) return json({ version: 1, error: "REQUEST_INVALID" }, 400);
      const runtime = dependency ?? createEmailOwnershipRuntimeV1(env);
      return json(await runtime.challenge(body.email), 202);
    }
    if (path === "/identity/email/verify") {
      if (!allowed(body, ["challenge_id", "code"])) return json({ version: 1, error: "REQUEST_INVALID" }, 400);
      const cookie = parseSessionCookieV1(request.headers.get("cookie"), 128);
      if (cookie.status === "INVALID") return json({ version: 1, error: "EMAIL_CHALLENGE_MALFORMED" }, 400);

      const runtime = dependency ?? createEmailOwnershipRuntimeV1(env);
      const result = await runtime.verify({
        challenge_id: body.challenge_id,
        code: body.code,
        requested_session_id: cookie.status === "VALID" ? cookie.sessionId : undefined,
      });
      const secure = env.ENVIRONMENT === "production" ? "; Secure" : "";
      const expires = new Date(result.session.expires_at).toUTCString();
      return json({ version: 1, status: result.status, expires_at: result.session.expires_at }, 200, {
        "set-cookie": `planneragent_session=${encodeURIComponent(result.session.session_id)}; Path=/; HttpOnly; SameSite=Lax${secure}; Expires=${expires}`,
      });
    }
    return json({ version: 1, error: "NOT_FOUND" }, 404);
  } catch (error) {
    const code = error instanceof EmailOwnershipErrorV1 ? error.code : "EMAIL_IDENTITY_FAILURE";
    return json({ version: 1, error: code }, code === "EMAIL_DELIVERY_FAILED" ? 503 : 400);
  }
}
