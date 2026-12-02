interface GatewayEnv {
  CORE: Fetcher;
  ASSETS?: Fetcher;
  SERVICE_TOKEN?: string;
}

const IDENTITY_METHODS = new Map([
  ["/identity/email/challenge", "POST"],
  ["/identity/email/verify", "POST"],
  ["/identity/session", "GET"],
  ["/identity/logout", "POST"],
]);

async function forwardIdentity(request: Request, url: URL, method: string, core: Fetcher): Promise<Response> {
  const headers = { "cache-control": "no-store" };
  if (request.method !== method) {
    return new Response(null, { status: 405, headers: { ...headers, allow: method } });
  }

  const origin = request.headers.get("origin");
  const crossSite = request.headers.get("sec-fetch-site")?.split(",")
    .some(value => value.trim().toLowerCase() === "cross-site");
  // Comparing serialized origins rejects origin lists, paths, and opaque origins.
  if ((url.protocol !== "https:" && url.protocol !== "http:") || crossSite ||
      (origin === null ? method === "POST" : origin !== url.origin)) {
    return new Response(null, { status: 403, headers });
  }

  const response = await core.fetch(request);
  const identity = new Response(response.body, response);
  identity.headers.set("cache-control", "no-store");
  for (const name of [...identity.headers.keys()]) {
    if (name.startsWith("access-control-")) identity.headers.delete(name);
  }
  return identity;
}

export default {
  async fetch(request: Request, env: GatewayEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/health") return new Response("GATEWAY OK");

    const identityMethod = IDENTITY_METHODS.get(url.pathname);
    if (identityMethod) return forwardIdentity(request, url, identityMethod, env.CORE);

    if (url.pathname === "/conversation") return env.CORE.fetch(request);

    if (url.pathname === "/plans/allowed") {
      return env.CORE.fetch("http://core/plans/allowed", {
        headers: { "X-Service-Auth": env.SERVICE_TOKEN ?? "" },
      });
    }

    if (url.pathname === "/analyze" && request.method === "POST") {
      return env.CORE.fetch("http://core/analyze", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Service-Auth": env.SERVICE_TOKEN ?? "",
        },
        body: await request.text(),
      });
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not found", { status: 404 });
  },
};
