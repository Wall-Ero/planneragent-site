import { expect, it, vi } from "vitest";
import { conversationRequestBoundaryV1 } from "../../../conversation/protected.documentary.conversation.route.v1";
import { PROTECTED_DOCUMENTARY_CURRENT_QUESTION_V1 } from "../../../conversation/protected.documentary.conversation.contracts.v1";
import type { Env } from "../../../types/env";
import { emailOwnershipRouteV1 } from "../email.ownership.route.v1";
import type { EmailOwnershipRegistrationRuntimeV1 } from "../email.ownership.v1";
import { emailSessionRouteV1 } from "../email.session.route.v1";

const cookieName = "planneragent_session";
const canonical = "session:fixture";
const cookie = `${cookieName}=session%3Afixture`;
const expires_at = "2099-01-01T00:00:00.000Z";
const email = "fixture@example.invalid";

function request(path: string, method: string, cookieHeader?: string, body?: object) {
  const headers = new Headers();
  if (cookieHeader !== undefined) headers.set("cookie", cookieHeader);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request("https://gateway.invalid" + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function fixture() {
  const session = {
    session_id: canonical, principal_id: "principal:fixture",
    external_authentication_identity_id: "identity:fixture",
    lifecycle_state: "ACTIVE", expires_at,
  };
  const lookup = vi.fn(async (_id: unknown) => session);
  const revoke = vi.fn(async (_reference: unknown, _id: unknown) => ({ meta: { changes: 1 } }));
  const db = {
    prepare: vi.fn((sql: string) => ({
      bind: (...args: unknown[]) => {
        if (sql.includes("UPDATE oir_server_sessions")) return { run: () => revoke(args[1], args[2]) };
        if (sql.includes("FROM oir_server_sessions")) return { first: () => lookup(args[0]) };
        if (sql.includes("FROM oir_principals")) return { first: async () => ({ lifecycle_state: "ACTIVE" }) };
        if (sql.includes("FROM oir_external_authentication_bindings")) return { first: async () => ({ verified_normalized_email: email }) };
        throw new Error("Unexpected fixture query");
      },
    })),
  };
  const env = { ENVIRONMENT: "production", POLICIES_DB: db } as unknown as Env;
  const consume = vi.fn();
  const verify = vi.fn(async (_input: unknown) => {
    consume();
    return { status: "REGISTERED", session };
  });
  const challenge = vi.fn(async (_email: unknown) => ({ version: 1, challenge_id: "challenge:fixture", expires_at }));
  const runtime = { verify, challenge } as unknown as EmailOwnershipRegistrationRuntimeV1;
  return { env, db, lookup, revoke, consume, verify, challenge, runtime };
}

const invalid = [
  ["duplicate identical", `${cookie}; ${cookie}`],
  ["duplicate different", `${cookie}; ${cookieName}=replacement`],
  ["folded duplicate", `${cookie}, ${cookie}`],
  ["folded with foreign cookie first", `theme=light, ${cookie}`],
  ["duplicate malformed", `${cookie}; ${cookieName}`],
  ["empty", `${cookieName}=`],
  ["bare name", cookieName],
  ["space before equals", `${cookieName} =session`],
  ["malformed percent escape", `${cookieName}=%ZZ`],
  ["double encoded delimiter", `${cookieName}=session%253Afixture`],
  ["decoded whitespace", `${cookieName}=session%20fixture`],
  ["decoded line break", `${cookieName}=session%0A`],
  ["quoted", `${cookieName}="session"`],
  ["over canonical limit", `${cookieName}=${"a".repeat(257)}`],
];

it.each(invalid)("denies %s without lookup, mutation or challenge consumption", async (_label, header) => {
  const f = fixture();
  const session = await emailSessionRouteV1(request("/identity/session", "GET", header), f.env);
  expect(await session.json()).toEqual({ version: 1, status: "ANONYMOUS" });
  const logout = await emailSessionRouteV1(request("/identity/logout", "POST", header), f.env);
  expect(await logout.json()).toEqual({ version: 1, status: "ANONYMOUS" });
  expect(logout.headers.get("set-cookie")).toMatch(/^planneragent_session=;.*Max-Age=0$/u);
  const verify = await emailOwnershipRouteV1(request("/identity/email/verify", "POST", header, {
    challenge_id: "challenge:fixture", code: "12345678",
  }), f.env, f.runtime);
  expect(verify.status).toBe(400);
  expect(verify.headers.has("set-cookie")).toBe(false);
  expect(f.db.prepare).not.toHaveBeenCalled();
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.consume).not.toHaveBeenCalled();

  const publicRoute = vi.fn(async () => new Response(null));
  const readDependency = vi.fn(() => { throw new Error("Dependencies accessed"); });
  const dependencies = new Proxy({}, { get: readDependency }) as Parameters<typeof conversationRequestBoundaryV1>[2];
  const result = await conversationRequestBoundaryV1(request("/conversation", "POST", header, {
    version: 1, request_id: "act022:cookie", message: PROTECTED_DOCUMENTARY_CURRENT_QUESTION_V1,
  }), publicRoute, dependencies);
  expect(result.status).toBe(401);
  expect(publicRoute).not.toHaveBeenCalled();
  expect(readDependency).not.toHaveBeenCalled();
});

it.each([undefined, "theme=light; planneragent_session_hint=ignored"])("keeps ordinary verification and anonymous session with header %s", async header => {
  const f = fixture();
  const session = await emailSessionRouteV1(request("/identity/session", "GET", header), f.env);
  expect(await session.json()).toEqual({ version: 1, status: "ANONYMOUS" });
  expect(f.db.prepare).not.toHaveBeenCalled();
  const response = await emailOwnershipRouteV1(request("/identity/email/verify", "POST", header, {
    challenge_id: "challenge:fixture", code: "12345678",
  }), f.env, f.runtime);
  expect(response.status).toBe(200);
  expect(f.verify).toHaveBeenCalledOnce();
  expect(f.verify.mock.calls[0]![0]).toMatchObject({ requested_session_id: undefined });
  expect(f.consume).toHaveBeenCalledOnce();
});

it("uses the same decoded identifier for session, logout and verify", async () => {
  const f = fixture();
  const header = "theme=light; " + cookie;
  const restored = await emailSessionRouteV1(request("/identity/session", "GET", header), f.env);
  expect(await restored.json()).toMatchObject({ status: "REGISTERED", email });
  expect(f.lookup).toHaveBeenCalledWith(canonical);
  const logout = await emailSessionRouteV1(request("/identity/logout", "POST", header), f.env);
  expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
  expect(f.revoke).toHaveBeenCalledWith("LOGOUT:browser-session", canonical);
  const verified = await emailOwnershipRouteV1(request("/identity/email/verify", "POST", header, {
    challenge_id: "challenge:fixture", code: "12345678",
  }), f.env, f.runtime);
  expect(verified.status).toBe(200);
  expect(f.verify).toHaveBeenCalledWith(expect.objectContaining({ requested_session_id: canonical }));
});

it("keeps the existing Verify limit on the encoded cookie without narrowing session lookup", async () => {
  const f = fixture();
  const header = `${cookieName}=${"%41".repeat(43)}`;
  await emailSessionRouteV1(request("/identity/session", "GET", header), f.env);
  expect(f.lookup).toHaveBeenCalledWith("A".repeat(43));
  const verify = await emailOwnershipRouteV1(request("/identity/email/verify", "POST", header, {
    challenge_id: "challenge:fixture", code: "12345678",
  }), f.env, f.runtime);
  expect(verify.status).toBe(400);
  expect(f.verify).not.toHaveBeenCalled();
});

it("leaves challenge independent from the session cookie", async () => {
  const f = fixture();
  const response = await emailOwnershipRouteV1(request("/identity/email/challenge", "POST", `${cookie}; ${cookie}`, {
    email,
  }), f.env, f.runtime);
  expect(response.status).toBe(202);
  expect(f.challenge).toHaveBeenCalledWith(email);
  expect(f.verify).not.toHaveBeenCalled();
});
