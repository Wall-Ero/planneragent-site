import { describe, expect, it, vi } from "vitest";
import worker from "../src";

const site = "https://planneragent.ai";
const cookie = "planneragent_session=incoming";
const setCookies = [
  "planneragent_session=opaque; Path=/; HttpOnly; SameSite=Lax; Secure",
  "fixture=value; Path=/; Secure",
];
const routes = [
  ["/identity/email/challenge", "POST"],
  ["/identity/email/verify", "POST"],
  ["/identity/session", "GET"],
  ["/identity/logout", "POST"],
] as const;

function fixture() {
  const coreFetch = vi.fn(async (_input: Request) => {
    const headers = new Headers({
      "cache-control": "public, max-age=60",
      "access-control-allow-origin": "*",
    });
    for (const value of setCookies) headers.append("set-cookie", value);
    return new Response("core response", { status: 202, headers });
  });
  const assetFetch = vi.fn(async (_input: Request) => new Response("UI"));
  const dispatch = (path: string, init?: RequestInit) =>
    worker.fetch(new Request(site + path, init), {
      CORE: { fetch: coreFetch } as unknown as Fetcher,
      ASSETS: { fetch: assetFetch } as unknown as Fetcher,
    });
  return { coreFetch, assetFetch, dispatch };
}

describe("Gateway Identity boundary", () => {
  it.each(routes)("forwards %s with its allowed method and preserves the request and response", async (path, method) => {
    const { coreFetch, assetFetch, dispatch } = fixture();
    const body = method === "POST" ? JSON.stringify({ fixture: true }) : undefined;
    const response = await dispatch(path + "?fixture=1", {
      method, body, headers: { origin: site, cookie, "content-type": "application/json" },
    });

    expect(coreFetch).toHaveBeenCalledOnce();
    expect(assetFetch).not.toHaveBeenCalled();
    const forwarded = coreFetch.mock.calls[0]![0];
    expect(forwarded.url).toBe(site + path + "?fixture=1");
    expect(forwarded.method).toBe(method);
    expect(forwarded.headers.get("origin")).toBe(site);
    expect(forwarded.headers.get("cookie")).toBe(cookie);
    expect(await forwarded.text()).toBe(body ?? "");
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("core response");
    expect(response.headers.getSetCookie()).toEqual(setCookies);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
  });

  it.each(routes)("denies the wrong method for %s without forwarding", async (path, allowed) => {
    const { coreFetch, assetFetch, dispatch } = fixture();
    const response = await dispatch(path, { method: allowed === "GET" ? "POST" : "GET", headers: { origin: site } });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe(allowed);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(coreFetch).not.toHaveBeenCalled();
    expect(assetFetch).not.toHaveBeenCalled();
  });

  it("denies CORS preflight without a grant or forwarding", async () => {
    const { coreFetch, assetFetch, dispatch } = fixture();
    const response = await dispatch("/identity/email/verify", {
      method: "OPTIONS", headers: { origin: "https://foreign.invalid", "access-control-request-method": "POST" },
    });
    expect(response.status).toBe(405);
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
    expect(coreFetch).not.toHaveBeenCalled();
    expect(assetFetch).not.toHaveBeenCalled();
  });

  it("allows GET session without Origin and preserves no-store", async () => {
    const { coreFetch, dispatch } = fixture();
    const response = await dispatch("/identity/session", { headers: { cookie } });
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(coreFetch).toHaveBeenCalledOnce();
  });

  it.each([
    ["foreign", "https://foreign.invalid"],
    ["null", "null"],
    ["ambiguous", site + ", " + site],
    ["invalid serialisation", site + "/path"],
  ])("denies %s Origin on POST Identity and GET session", async (_label, origin) => {
    const { coreFetch, assetFetch, dispatch } = fixture();
    for (const [path, method] of routes) {
      const response = await dispatch(path, { method, headers: { origin, cookie } });
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.has("access-control-allow-origin")).toBe(false);
    }
    expect(coreFetch).not.toHaveBeenCalled();
    expect(assetFetch).not.toHaveBeenCalled();
  });

  it.each(routes.filter(([, method]) => method === "POST"))("requires Origin for %s", async (path, method) => {
    const { coreFetch, assetFetch, dispatch } = fixture();
    const response = await dispatch(path, { method, headers: { cookie } });
    expect(response.status).toBe(403);
    expect(coreFetch).not.toHaveBeenCalled();
    expect(assetFetch).not.toHaveBeenCalled();
  });

  it.each(routes)("denies explicitly cross-site requests to %s even with same-origin Origin", async (path, method) => {
    const { coreFetch, assetFetch, dispatch } = fixture();
    const response = await dispatch(path, {
      method, headers: { origin: site, cookie, "sec-fetch-site": "cross-site" },
    });
    expect(response.status).toBe(403);
    expect(coreFetch).not.toHaveBeenCalled();
    expect(assetFetch).not.toHaveBeenCalled();
  });

  it("denies cross-site GET session even without Origin", async () => {
    const { coreFetch, dispatch } = fixture();
    const response = await dispatch("/identity/session", { headers: { "sec-fetch-site": "cross-site" } });
    expect(response.status).toBe(403);
    expect(coreFetch).not.toHaveBeenCalled();
  });

  it("derives the expected Origin from the request URL, ignoring forwarded headers", async () => {
    const { coreFetch, dispatch } = fixture();
    const response = await dispatch("/identity/logout", {
      method: "POST", headers: {
        origin: "https://foreign.invalid",
        forwarded: "host=foreign.invalid;proto=https",
        "x-forwarded-host": "foreign.invalid", "x-forwarded-proto": "https",
      },
    });
    expect(response.status).toBe(403);
    expect(coreFetch).not.toHaveBeenCalled();
  });
});

describe("Gateway dispatch boundaries", () => {
  it.each(["/internal/email/relay", "/identity/internal"])("never forwards %s to Core", async path => {
    const coreFetch = vi.fn();
    const response = await worker.fetch(new Request(site + path, { method: "POST" }), {
      CORE: { fetch: coreFetch } as unknown as Fetcher,
    });
    expect(response.status).toBe(404);
    expect(coreFetch).not.toHaveBeenCalled();
  });

  it.each([undefined, "1"])("preserves POST /conversation, with protected marker %s", async marker => {
    const { coreFetch, assetFetch, dispatch } = fixture();
    const headers = new Headers({ origin: site, cookie, "content-type": "application/json" });
    if (marker) headers.set("X-PA-Protected-Documentary", marker);
    const response = await dispatch("/conversation", { method: "POST", headers, body: "{}" });
    expect(response.status).toBe(202);
    expect(coreFetch).toHaveBeenCalledOnce();
    expect(assetFetch).not.toHaveBeenCalled();
    const request = coreFetch.mock.calls[0]![0];
    expect(request.headers.get("x-pa-protected-documentary")).toBe(marker ?? null);
    expect(request.headers.get("cookie")).toBe(cookie);
    expect(await request.text()).toBe("{}");
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("serves ordinary UI paths from colocated assets", async () => {
    const { coreFetch, assetFetch, dispatch } = fixture();
    expect(await (await dispatch("/")).text()).toBe("UI");
    expect(assetFetch).toHaveBeenCalledOnce();
    expect(coreFetch).not.toHaveBeenCalled();
  });
});
