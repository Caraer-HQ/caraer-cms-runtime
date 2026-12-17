const assetPath = /^([a-zA-Z0-9_][a-zA-Z0-9_.+-]{0,127}\/){3}[a-f0-9]{64}\/index\.react\.(?:js|css)$/;
const cookieName = "__Secure-caraer-react-assets";
const localCookieName = "caraer-react-assets-local";

function sessionCookie(origin) {
  return /^http:\/\/127\.0\.0\.1:\d+$/.test(origin)
    ? { name: localCookieName, secure: "" }
    : { name: cookieName, secure: " Secure;" };
}
const internal = "/internal/module-assets/";
const visible = "/module-assets/";
const maxAssetBytes = 25 * 1024 * 1024;

function response(status, body = null, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

function cookie(request, name) {
  return request.headers.get("Cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(name + "="))?.slice(name.length + 1);
}

function secretMatches(provided, expected) {
  if (!provided || !expected || provided.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= provided.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return difference === 0;
}

async function hash(bytes) {
  const values = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...values].map((part) => part.toString(16).padStart(2, "0")).join("");
}

async function stage(request, env, key) {
  const provided = request.headers.get("Authorization");
  if (request.method !== "PUT" ||
      !env.STAGE_SECRET ||
      !secretMatches(provided, "Bearer " + env.STAGE_SECRET)) return response(403);
  const bytes = await request.arrayBuffer();
  const sha256 = request.headers.get("X-Artifact-Sha256");
  if (bytes.byteLength > maxAssetBytes || !sha256 || await hash(bytes) !== sha256) return response(422);

  const prior = await env.ARTIFACTS.head(key);
  if (prior) return response(prior.customMetadata?.sha256 === sha256 ? 200 : 409);
  const created = await env.ARTIFACTS.put(key, bytes, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    customMetadata: { sha256 },
    httpMetadata: { contentType: contentType(key) },
  });
  if (created) return response(201);
  const raced = await env.ARTIFACTS.head(key);
  return response(raced?.customMetadata?.sha256 === sha256 ? 200 : 409);
}

function contentType(key) {
  return key.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8";
}

async function permitted(env, ticket, origin, key) {
  if (!ticket || !/^[\w-]+\.[\w-]+$/.test(ticket) || ticket.length > 1500) return false;
  const endpoint = new URL("/api/v2/webpages/v2/public/react-module-asset-access", env.API_ORIGIN);
  try {
    const result = await fetch(endpoint, {
      method: "POST",
      body: JSON.stringify({ ticket, origin, key }),
      headers: { "Content-Type": "application/json" },
      redirect: "manual",
      cache: "no-store",
    });
    return result.status === 204;
  } catch {
    return false;
  }
}

async function session(request, env, origin) {
  if (request.method !== "POST" || request.headers.get("Origin") !== origin) return response(403);
  let ticket;
  try {
    const body = await request.text();
    if (body.length > 1600) return response(413);
    ticket = JSON.parse(body)?.ticket;
  } catch {
    return response(400);
  }
  if (typeof ticket !== "string" || !await permitted(env, ticket, origin, null)) return response(403);
  const { name, secure } = sessionCookie(origin);
  return response(204, null, {
    "Set-Cookie": `${name}=${ticket}; Path=/module-assets; Max-Age=300; HttpOnly;${secure} SameSite=Strict`,
  });
}

async function publicAsset(request, env, key) {
  const headers = { "Access-Control-Allow-Origin": "*" };
  if (request.method !== "GET" && request.method !== "HEAD") return response(405, null, headers);
  const endpoint = new URL("/api/v2/webpages/v2/public/react-module-public-access", env.API_ORIGIN);
  try {
    const allowed = await fetch(endpoint, {
      method: "POST",
      body: JSON.stringify({ key }),
      headers: { "Content-Type": "application/json" },
      redirect: "manual",
      cache: "no-store",
    });
    if (allowed.status !== 204) return response(404, null, headers);
  } catch {
    return response(503, null, headers);
  }
  const asset = request.method === "HEAD" ? await env.ARTIFACTS.head(key) : await env.ARTIFACTS.get(key);
  if (!asset) return response(404, null, headers);
  return response(200, asset.body ?? null, {
    ...headers,
    "Content-Type": contentType(key),
    "Cache-Control": "public, max-age=60",
  });
}

// Native clients have no same-origin portal proxy. Use the existing short-lived
// preview ticket on each request and bind it to the native origin and exact asset.
async function mobileAsset(request, env, key) {
  if (request.method !== "GET" || !assetPath.test(key) || !key.endsWith(".js")) return response(404);
  const origin = request.headers.get("Origin");
  if (!["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"].includes(origin)) return response(403);
  const ticket = /^Bearer ([\w-]+\.[\w-]+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
  if (!ticket || !await permitted(env, ticket, origin, key)) return response(403);
  const asset = await env.ARTIFACTS.get(key);
  if (!asset) return response(404);
  return response(200, asset.body, { "Content-Type": contentType(key) });
}

async function privateAsset(request, env, origin, path) {
  if (path === visible + "session") return session(request, env, origin);
  const key = path.slice(visible.length);
  if (!path.startsWith(visible) || !assetPath.test(key)) return response(404);
  if (request.method !== "GET" && request.method !== "HEAD") return response(405);
  const ticket = cookie(request, sessionCookie(origin).name);
  if (!await permitted(env, ticket, origin, key)) return response(403);
  const asset = request.method === "HEAD" ? await env.ARTIFACTS.head(key) : await env.ARTIFACTS.get(key);
  if (!asset) return response(404);
  return response(200, asset.body ?? null, { "Content-Type": contentType(key) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const publicHost = url.origin === env.PUBLIC_ORIGIN;
    const pilotHost = url.origin === env.PILOT_ORIGIN;
    const path = url.pathname;
    if ((publicHost || pilotHost) && path.startsWith(internal)) {
      const key = path.slice(internal.length);
      return !url.search && assetPath.test(key) ? stage(request, env, key) : response(404);
    }
    if (publicHost) {
      if (url.search) return response(404);
      const mobilePrefix = "/private/mobile" + visible;
      if (path.startsWith(mobilePrefix)) return mobileAsset(request, env, path.slice(mobilePrefix.length));
      const portals = [
        ["/private/beta", env.BETA_PORTAL_ORIGIN],
        ["/private/local", env.LOCAL_PORTAL_ORIGIN],
      ];
      for (const [prefix, origin] of portals) {
        if (origin && path.startsWith(prefix + visible)) {
          return privateAsset(request, env, origin, path.slice(prefix.length));
        }
      }
      const key = path.slice(visible.length);
      return path.startsWith(visible) && assetPath.test(key)
        ? publicAsset(request, env, key) : response(404);
    }
    if (!pilotHost) return response(404);
    if (path.startsWith(visible)) {
      return url.search ? response(404) : privateAsset(request, env, url.origin, path);
    }

    if (env.PORTAL_ASSETS) return env.PORTAL_ASSETS.fetch(request);

    // Only the staging workspace uses this portal origin. Never forward the asset cookie.
    const upstream = new URL(env.PORTAL_ORIGIN);
    if (upstream.origin === url.origin) return response(503);
    upstream.pathname = url.pathname;
    upstream.search = url.search;
    const outgoing = new Request(upstream, request);
    const cookies = outgoing.headers.get("Cookie")?.split(";")
      .filter((part) => !part.trim().startsWith(cookieName + "=")).join(";");
    if (cookies) outgoing.headers.set("Cookie", cookies);
    else outgoing.headers.delete("Cookie");
    return fetch(outgoing, { redirect: "manual" });
  },
};
