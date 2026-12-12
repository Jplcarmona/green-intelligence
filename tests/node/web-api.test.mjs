import assert from "node:assert/strict";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { test } from "node:test";
import { createServer } from "../../src/server.mjs";
import { createAuth } from "../../src/core/auth.mjs";

const resources = ["clients", "products", "sales", "purchases", "stock"];
const cutoff = "2026-10-31";
const jsonHeaders = { "Content-Type": "application/json" };

async function withApi(t, overrides = {}, auth = { async authorize() {} }) {
  const dashboard = { summary: {}, trend: [], clients: [], suggestions: [], followUp: [], settings: {}, source: "synthetic" };
  const service = {
    async dashboard({ asOf }) { return { ...dashboard, settings: { asOf } }; },
    async list(resource, { asOf }) {
      if (resource === "settings") return { frequentMin: 3, coldDays: 90 };
      return [{ resource, asOf }];
    },
    async create(resource, payload) { return { resource, payload }; },
    async update(resource, id, payload) { return { resource, id, payload }; },
    async remove(resource, id) { return { resource, id }; },
    async settings(payload) { return { settings: payload }; },
    async confirmSuggestion(id, payload) { return { id, payload }; },
    async audit() { return [{ action: "test" }]; },
    async health() { return { ok: true }; },
    ...overrides,
  };
  const server = createServer(service, auth);
  assert.equal(server.listening, false);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  return origin;
}

async function send(origin, path, method, payload, headers = {}) {
  return fetch(`${origin}${path}`, {
    method,
    headers: { ...jsonHeaders, Origin: origin, ...headers },
    body: JSON.stringify(payload),
  });
}

function rawRequest(origin, path, options, chunks = []) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(`${origin}${path}`, options, (response) => {
      const content = [];
      response.on("data", (chunk) => content.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(content).toString("utf8"),
      }));
      response.on("error", reject);
    });
    request.on("error", reject);
    for (const chunk of chunks) request.write(chunk);
    request.end();
  });
}

test("listas, panel, auditoría y salud exponen el contrato JSON", async (t) => {
  const origin = await withApi(t);
  const dashboard = await fetch(`${origin}/api/dashboard?asOf=${cutoff}`);
  assert.equal(dashboard.status, 200);
  assert.deepEqual(await dashboard.json(), {
    summary: {}, trend: [], clients: [], suggestions: [], followUp: [], settings: { asOf: cutoff }, source: "synthetic",
  });
  for (const resource of [...resources, "suggestions", "follow-up", "rates"]) {
    const response = await fetch(`${origin}/api/${resource}?asOf=${cutoff}`);
    assert.equal(response.status, 200, resource);
    assert.deepEqual(await response.json(), [{ resource, asOf: cutoff }]);
  }
  const settings = await fetch(`${origin}/api/settings`);
  assert.deepEqual(await settings.json(), { frequentMin: 3, coldDays: 90 });
  const audit = await fetch(`${origin}/api/audit`);
  assert.deepEqual(await audit.json(), [{ action: "test" }]);
  const health = await fetch(`${origin}/api/health`);
  assert.deepEqual(await health.json(), { ok: true });
  assert.equal(health.headers.get("cache-control"), "no-store");
});

test("altas, ediciones, ajustes de reglas y confirmaciones llegan al servicio", async (t) => {
  const origin = await withApi(t);
  const payload = { name: "Prueba" };
  const id = "código prueba";
  for (const resource of resources) {
    const created = await send(origin, `/api/${resource}`, "POST", payload);
    assert.equal(created.status, 201, resource);
    assert.deepEqual(await created.json(), { resource, payload });
    const updated = await send(origin, `/api/${resource}/${encodeURIComponent(id)}`, "PATCH", payload);
    assert.equal(updated.status, 200, resource);
    assert.deepEqual(await updated.json(), { resource, id, payload });
  }
  const settings = await send(origin, "/api/settings", "PATCH", { coldDays: 90 });
  assert.equal(settings.status, 200);
  assert.deepEqual(await settings.json(), { settings: { coldDays: 90 } });
  const suggestion = await send(origin, "/api/suggestions/SUG-1", "PATCH", { status: "confirmed" });
  assert.equal(suggestion.status, 200);
  assert.deepEqual(await suggestion.json(), { id: "SUG-1", payload: { status: "confirmed" } });
});

test("las escrituras rechazan otro origen, otro host y tipos de contenido simples", async (t) => {
  let writes = 0;
  const origin = await withApi(t, { async create() { return { writes: ++writes }; } });
  const url = `${origin}/api/clients`;
  assert.equal((await send(origin, "/api/clients", "POST", {}, { Origin: "https://example.test" })).status, 403);
  assert.equal((await send(origin, "/api/clients", "POST", {}, { Origin: "null" })).status, 403);
  assert.equal((await send(origin, "/api/clients", "POST", {}, { "Sec-Fetch-Site": "cross-site" })).status, 403);
  assert.equal((await send(origin, "/api/clients", "POST", {}, { "Content-Type": "text/plain" })).status, 415);
  const foreignHost = await rawRequest(origin, "/api/health", { headers: { Host: "example.test" } });
  assert.equal(foreignHost.status, 403);
  const unsolicitedProxy = await rawRequest(origin, "/api/health", {
    headers: { "X-Forwarded-Proto": "https", "CF-Connecting-IP": "192.0.2.10" },
  });
  assert.equal(unsolicitedProxy.status, 403);
  assert.equal(writes, 0);
  const cli = await fetch(url, { method: "POST", headers: jsonHeaders, body: "{}" });
  assert.equal(cli.status, 201);
  assert.deepEqual(await cli.json(), { writes: 1 });
});

test("el túnel HTTPS conserva autorización, cookies seguras y límites de login por visitante", async (t) => {
  const domain = "green.example";
  const publicOrigin = "https://" + domain;
  const previousOrigin = process.env.GREEN_PUBLIC_ORIGIN;
  const previousProxy = process.env.GREEN_PUBLIC_PROXY;
  let account;
  const accounts = {
    async hasAccounts() { return Boolean(account); },
    async createAccount(values) { return account = { id: "demo-admin", ...values }; },
    async accountByUsername(username) { return account?.username === username ? account : null; },
    async accountById(id) { return account?.id === id ? account : null; },
  };
  let origin;
  try {
    process.env.GREEN_PUBLIC_ORIGIN = publicOrigin;
    delete process.env.GREEN_PUBLIC_PROXY;
    origin = await withApi(t, {}, createAuth(accounts));
    process.env.GREEN_PUBLIC_PROXY = "caddy";
    const caddy = await withApi(t);
    const viaCaddy = await rawRequest(caddy, "/api/health", { headers: {
      Host: domain, "X-Forwarded-Host": domain, "X-Forwarded-Proto": "https", "X-Green-Client-IP": "192.0.2.4",
    } });
    assert.equal(viaCaddy.status, 200);
    process.env.GREEN_PUBLIC_ORIGIN = "https://green.example/path";
    assert.throws(() => createServer({}), /origen HTTPS exacto/);
  } finally {
    if (previousOrigin === undefined) delete process.env.GREEN_PUBLIC_ORIGIN;
    else process.env.GREEN_PUBLIC_ORIGIN = previousOrigin;
    if (previousProxy === undefined) delete process.env.GREEN_PUBLIC_PROXY;
    else process.env.GREEN_PUBLIC_PROXY = previousProxy;
  }

  const headers = {
    Host: domain, "X-Forwarded-Proto": "https", "CF-Connecting-IP": "192.0.2.10",
    Origin: publicOrigin, ...jsonHeaders,
  };
  const login = { username: "admin-tunel", password: "Clave de prueba 2026" };
  const signup = { ...login, displayName: "Administrador de prueba" };
  const post = (path, values, custom = headers) => rawRequest(origin, "/api/" + path,
    { method: "POST", headers: custom }, [JSON.stringify(values)]);

  assert.equal((await rawRequest(origin, "/api/session", { headers })).status, 403);
  assert.equal((await post("setup", signup)).status, 403);
  assert.equal(account, undefined);
  const installed = await post("setup", signup, { ...jsonHeaders, Origin: origin });
  assert.equal(installed.status, 201);
  assert.doesNotMatch(installed.headers["set-cookie"][0], /; Secure/);
  assert.equal((await rawRequest(origin, "/api/dashboard", { headers })).status, 401);
  for (const untrusted of [
    { ...headers, Host: "otro.example" },
    { ...headers, Host: "localhost:3210" },
    { ...headers, "X-Forwarded-Host": "otro.example" },
    { ...headers, "X-Forwarded-Proto": "http" },
    { ...headers, "CF-Connecting-IP": "192.0.2.11, 192.0.2.12" },
    { ...headers, Origin: "https://otro.example" },
    { ...headers, "Sec-Fetch-Site": "same-site" },
  ]) assert.equal((await post("login", login, untrusted)).status, 403);
  const { Origin, ...withoutOrigin } = headers;
  const { "CF-Connecting-IP": clientIp, ...withoutIp } = headers;
  assert.equal((await post("login", login, withoutOrigin)).status, 403);
  assert.equal((await post("login", login, withoutIp)).status, 403);
  assert.equal((await rawRequest(origin, "/api/products/1", {
    method: "DELETE", headers: { ...withoutOrigin, Cookie: installed.headers["set-cookie"][0].split(";")[0] },
  })).status, 403);

  for (let attempt = 0; attempt < 8; attempt++) {
    assert.equal((await post("login", { ...login, password: "Clave equivocada 2026" })).status, 401);
  }
  assert.equal((await post("login", login)).status, 429);
  const otherVisitor = { ...headers, "CF-Connecting-IP": "2001:db8::12" };
  const signedIn = await post("login", login, otherVisitor);
  assert.equal(signedIn.status, 200);
  assert.match(signedIn.headers["set-cookie"][0], /HttpOnly; SameSite=Strict; Secure/);
  const logout = await post("logout", {}, { ...otherVisitor, Cookie: signedIn.headers["set-cookie"][0].split(";")[0] });
  assert.equal(logout.status, 200);
  assert.match(logout.headers["set-cookie"][0], /Max-Age=0; HttpOnly; SameSite=Strict; Secure/);
});

test("DELETE se limita a productos, proveedores y existencias y comprueba el origen", async (t) => {
  const origin = await withApi(t);
  for (const resource of ["products", "suppliers", "stock"]) {
    const url = `${origin}/api/${resource}/TEST-1`;
    assert.equal((await fetch(url, { method: "DELETE", headers: { Origin: "https://example.test" } })).status, 403);
    const removed = await fetch(url, { method: "DELETE", headers: { Origin: origin } });
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { resource, id: "TEST-1" });
  }
  const rejected = await fetch(`${origin}/api/clients/TEST-1`, { method: "DELETE", headers: { Origin: origin } });
  assert.equal(rejected.status, 405);
  assert.equal(rejected.headers.get("allow"), "PATCH");
});

test("las rutas y los cuerpos inválidos tienen respuestas JSON previsibles", async (t) => {
  const origin = await withApi(t);
  for (const path of ["/api/dashboard?asOf=2026-02-29", "/api/clients?asOf=2026-10-31&asOf=2026-11-01"]) {
    const response = await fetch(`${origin}${path}`);
    assert.equal(response.status, 400, path);
    assert.equal(typeof (await response.json()).error, "string");
  }
  for (const body of ["{", "null", "[]", '"texto"', ""]) {
    const response = await fetch(`${origin}/api/clients`, { method: "POST", headers: jsonHeaders, body });
    assert.equal(response.status, 400, body);
  }
  const invalidId = await send(origin, "/api/clients/id%2Fextra", "PATCH", {});
  assert.equal(invalidId.status, 400);
  const unknown = await fetch(`${origin}/api/unregistered`);
  assert.equal(unknown.status, 404);
  const method = await fetch(`${origin}/api/clients`, { method: "PUT" });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get("allow"), "GET, POST");
  const large = await send(origin, "/api/clients", "POST", { text: "x".repeat(65_536) });
  assert.equal(large.status, 413);
  const chunked = await rawRequest(origin, "/api/clients", { method: "POST", headers: jsonHeaders }, [
    '{"text":"', "x".repeat(65_537), '"}',
  ]);
  assert.equal(chunked.status, 413);
});

test("los errores esperados del servicio se transmiten y los imprevistos quedan ocultos", async (t) => {
  const origin = await withApi(t, {
    async create(_resource, { status }) {
      throw Object.assign(new Error("detalle registrado"), { status });
    },
  });
  for (const status of [400, 404, 409, 422, 503]) {
    const response = await send(origin, "/api/clients", "POST", { status });
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: "detalle registrado" });
  }
  const unknown = await send(origin, "/api/clients", "POST", {});
  assert.equal(unknown.status, 500);
  assert.deepEqual(await unknown.json(), { error: "No fue posible procesar la solicitud." });
});

test("solo los recursos públicos previstos pueden servirse", async (t) => {
  const origin = await withApi(t);
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /^text\/html/);
  assert.match(await page.text(), /Green Intelligence/i);
  const head = await fetch(`${origin}/styles.css`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.match(head.headers.get("content-type"), /^text\/css/);
  assert.ok(Number(head.headers.get("content-length")) > 0);
  assert.equal(await head.text(), "");
  for (const [path, type] of [
    ["/theme.js", /^text\/javascript/],
    ["/brand/green-services.svg", /^image\/svg\+xml/],
    ["/brand/favicon.png", /^image\/png/],
    ["/brand/montserrat.woff2", /^font\/woff2/],
  ]) {
    const resource = await fetch(origin + path, { method: "HEAD" });
    assert.equal(resource.status, 200, path);
    assert.match(resource.headers.get("content-type"), type);
    assert.ok(Number(resource.headers.get("content-length")) > 0, path);
  }
  const blocked = await fetch(`${origin}/service.mjs`);
  assert.equal(blocked.status, 404);
  const method = await fetch(origin, { method: "POST" });
  assert.equal(method.status, 405);
  assert.equal(method.headers.get("allow"), "GET, HEAD");
  assert.match(method.headers.get("content-security-policy"), /frame-ancestors 'none'/);
});
