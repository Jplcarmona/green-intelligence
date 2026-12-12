import { projectUrl } from './project-paths.mjs';
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { isIP } from "node:net";

import { canAccess, createAuth, mayRefreshPrediction, predictionModelsFor } from "./core/auth.mjs";
import { createWorkbookImport } from "./imports/workbook-import.mjs";
import { createAssistant } from "./assistant/assistant.mjs";
import { createAgentAssistant } from "./assistant/assistant-agent.mjs";
import { createOllamaAgentAdapter, createPreferredAgentAdapter } from "./assistant/assistant-agent-runtime.mjs";
import { createAssistantProvider } from "./assistant/assistant-provider.mjs";
import { startBundledPlanner } from "./assistant/assistant-runtime.mjs";
import { visibleOverview } from "./core/reporting.mjs";

const writable = new Set(["clients", "products", "suppliers", "sales", "purchases", "stock", "users"]);
const readable = new Set([...writable, "suggestions", "follow-up", "settings", "rates"]);
const removable = new Set(["products", "suppliers", "stock"]);
const assets = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/theme.js", ["theme.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/brand/green-services.svg", ["brand/green-services.svg", "image/svg+xml"]],
  ["/brand/favicon.png", ["brand/favicon.png", "image/png"]],
  ["/brand/montserrat.woff2", ["brand/montserrat.woff2", "font/woff2"]],
]);
const bodyLimit = 64 * 1024;
const workbookLimit = 5 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const exposedStatuses = new Set([400, 401, 403, 404, 405, 409, 413, 415, 422, 429, 503]);
const proxyHeaders = new Map([["cloudflare", "cf-connecting-ip"], ["caddy", "x-green-client-ip"]]);

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(response, status, type, body, head = false) {
  response.writeHead(status, {
    "Content-Type": type,
    "Content-Length": Buffer.byteLength(body),
  });
  response.end(head ? undefined : body);
}

function sendJson(response, status, value) {
  send(response, status, "application/json; charset=utf-8", JSON.stringify(value));
}

function publicAccessFromEnvironment() {
  const origin = process.env.GREEN_PUBLIC_ORIGIN;
  if (!origin) return null;
  const url = URL.canParse(origin) ? new URL(origin) : null;
  if (!url || url.protocol !== "https:" || url.origin !== origin || url.hostname.includes("*")) {
    throw new Error("GREEN_PUBLIC_ORIGIN debe ser un origen HTTPS exacto, sin ruta ni barra final.");
  }
  const clientIpHeader = proxyHeaders.get(process.env.GREEN_PUBLIC_PROXY || "cloudflare");
  if (!clientIpHeader) throw new Error("GREEN_PUBLIC_PROXY debe ser cloudflare o caddy.");
  return { origin, host:url.host, clientIpHeader };
}

function requestOrigin(request, publicAccess) {
  const host = request.headers.host ?? "";
  const forwardedProtocol = request.headers["x-forwarded-proto"];
  const forwardedHost = request.headers["x-forwarded-host"];
  const forwarded = forwardedProtocol !== undefined || forwardedHost !== undefined ||
    request.headers["cf-connecting-ip"] !== undefined || request.headers["x-green-client-ip"] !== undefined;
  if (forwarded) {
    if (forwardedProtocol !== "https" || request.socket.remoteAddress !== "127.0.0.1" ||
        host !== publicAccess?.host || (forwardedHost !== undefined && forwardedHost !== host)) {
      throw new HttpError(403, "El enlace HTTPS no está autorizado en Green Intelligence.");
    }
    const clientIp = request.headers[publicAccess.clientIpHeader];
    if (typeof clientIp !== "string" || !isIP(clientIp)) {
      throw new HttpError(403, "El conector no proporcionó una dirección válida del visitante.");
    }
    request.greenClientIp = clientIp;
    return publicAccess.origin;
  }
  if (!/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(host)) {
    throw new HttpError(403, "Usa la dirección local de Green Intelligence.");
  }
  try {
    return new URL(`http://${host}`).origin;
  } catch {
    throw new HttpError(400, "La dirección de la solicitud no es válida.");
  }
}

function queryOptions(url, withFrom = false) {
  return Object.fromEntries((withFrom ? ["from","asOf"] : ["asOf"]).map(key => {
    const [value, duplicate] = url.searchParams.getAll(key);
    if (value !== undefined) {
      const date = new Date(`${value}T00:00:00Z`);
      if (duplicate !== undefined || !/^\d{4}-\d{2}-\d{2}$/.test(value)
          || Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value) {
        throw new HttpError(400, "Usa una fecha válida en formato AAAA-MM-DD.");
      }
    }
    return [key,value];
  }));
}

function queryInteger(url,key,error) {
  const [value,duplicate] = url.searchParams.getAll(key);
  if (duplicate !== undefined || value !== undefined && !/^\d{1,10}$/.test(value)) throw new HttpError(400,error);
  return value === undefined ? undefined : Number(value);
}

function routeId(encoded) {
  let id;
  try {
    id = decodeURIComponent(encoded);
  } catch {
    throw new HttpError(400, "El identificador no es válido.");
  }
  if (!id || /[\u0000-\u001f\u007f/\\]/.test(id)) {
    throw new HttpError(400, "El identificador no es válido.");
  }
  return id;
}

function requireWriteOrigin(request, origin) {
  const requestOrigin = request.headers.origin;
  const site = request.headers["sec-fetch-site"];
  const checkOrigin = requestOrigin !== undefined || origin.startsWith("https://");
  if ((checkOrigin && requestOrigin !== origin)
      || site === "cross-site" || site === "same-site") {
    throw new HttpError(403, "El origen de la solicitud no está autorizado.");
  }
}

async function readPayload(request, origin) {
  requireWriteOrigin(request, origin);
  const mediaType = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json") {
    throw new HttpError(415, "El contenido debe enviarse como application/json.");
  }
  const body = await readBody(request, bodyLimit);
  let payload;
  try {
    payload = JSON.parse(utf8.decode(body));
  } catch {
    throw new HttpError(400, "El cuerpo de la solicitud debe contener JSON válido.");
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new HttpError(400, "El cuerpo de la solicitud debe ser un objeto JSON.");
  }
  return payload;
}

async function readBody(request, maxSize) {
  const tooLarge = new HttpError(413, "La solicitud supera el tamaño permitido.");
  if (Number(request.headers["content-length"]) > maxSize) throw tooLarge;

  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let length = 0;
    request.on("data", (chunk) => {
      length += chunk.length;
      if (length > maxSize) {
        chunks.length = 0;
        rejectBody(tooLarge);
      } else {
        chunks.push(chunk);
      }
    });
    request.once("end", () => resolveBody(Buffer.concat(chunks)));
    request.once("error", rejectBody);
  });
}

function requireMethod(response, method, methods) {
  if (!methods.includes(method)) {
    response.setHeader("Allow", methods.join(", "));
    throw new HttpError(405, "El método no está habilitado para esta ruta.");
  }
}

function visibleDashboard(result,actor) {
  if (!actor) return result;
  const mayRead = resource => canAccess(actor,resource);
  return {
    ...visibleOverview(result,actor),
    ...(actor.scopedVisibility ? {} : {settings:result.settings,source:result.source}),
    clients:mayRead('sales') && mayRead('clients') ? result.clients : [],
    suggestions:mayRead('suggestions') ? result.suggestions : [],
    followUp:mayRead('follow-up') ? result.followUp : [],
  };
}

async function reauthorizeAssistant(auth,request,actor) {
  const current = await auth.authorize(request,'assistant','GET');
  if (current.id !== actor.id || current.role !== actor.role || current.historyScope !== actor.historyScope) {
    throw new HttpError(403,'Tus permisos cambiaron durante la consulta. Envía de nuevo la pregunta para usar el acceso vigente.');
  }
}

async function assistantResponse(request,response,work) {
  const stream = request.headers.accept?.split(",").some(value => value.trim().split(";")[0] === "application/x-ndjson");
  const controller = new AbortController();
  const { signal } = controller;
  const disconnected = () => { if (!response.writableEnded) controller.abort(); };
  response.once("close",disconnected);
  function write(event) {
    signal.throwIfAborted();
    if (!response.headersSent) {
      response.writeHead(200,{"Content-Type":"application/x-ndjson; charset=utf-8","X-Accel-Buffering":"no"});
    }
    response.write(JSON.stringify(event) + "\n");
  }
  try {
    const result = await work({ signal, ...(stream ? {onProgress:event => write({type:"progress",...event})} : {}) });
    signal.throwIfAborted();
    if (!stream) return sendJson(response,200,result);
    write({type:"result",result});
    response.end();
  } catch (error) {
    if (signal.aborted || response.destroyed) return;
    if (!response.headersSent) throw error;
    const status = exposedStatuses.has(error?.status) ? error.status : 500;
    write({type:"error",status,message:status === 500 ? "No fue posible completar la consulta." : error.message});
    response.end();
  } finally {
    response.removeListener("close",disconnected);
  }
}

async function handleApi(service, auth, importer, assistant, provider, request, response, url, origin) {
  const [, , resource, id, ...extra] = url.pathname.split("/");
  const method = request.method;
  if (resource === "session" && id === "preview" && extra.length === 0) {
    requireMethod(response, method, ["POST", "DELETE"]);
    if (method === "DELETE") requireWriteOrigin(request, origin);
    const selection = method === "POST" ? await readPayload(request, origin) : null;
    return sendJson(response, 200, await auth.changePreview(request,selection));
  }
  if (resource === "profile" && extra.length === 0) {
    if (id === undefined) {
      requireMethod(response, method, ["PATCH"]);
      return sendJson(response, 200, await auth.saveProfile(request,response,await readPayload(request,origin)));
    }
    if (id === "avatar") {
      requireMethod(response, method, ["GET", "HEAD"]);
      return send(response, 200, "image/jpeg", await auth.profileAvatar(request), method === "HEAD");
    }
  }
  if (resource === "clients" && id && extra.length === 1 && extra[0] === "purchases") {
    requireMethod(response, method, ["GET"]);
    await auth.authorize(request, "clients", method);
    await auth.authorize(request, "sales", method);
    return sendJson(response, 200, await service.customerPurchases(routeId(id),queryOptions(url,true)));
  }
  if (resource === "roles" && extra.length === 0) {
    requireMethod(response,method,id === undefined ? ["GET","POST"] : ["PATCH"]);
    const actor = await auth.authorize(request,"roles",method);
    if (method === "GET") return sendJson(response,200,await service.listRoles());
    const payload = await readPayload(request,origin);
    const result = await service.saveRole(payload,actor,id === undefined ? undefined : routeId(id));
    return sendJson(response,method === "POST" ? 201 : 200,result);
  }
  if (resource === "assistant" && id === undefined) {
    requireMethod(response, method, ["GET", "POST"]);
    const actor = await auth.authorize(request, "assistant", "GET");
    if (method === "POST") {
      const payload = await readPayload(request,origin);
      return assistantResponse(request,response,async options => {
        const reauthorize = () => reauthorizeAssistant(auth,request,actor);
        const answer = await assistant.answer(actor,{...payload,...(assistant.agentVersion ? {context:null} : {})},{...options,reauthorize});
        await reauthorize();
        return answer;
      });
    }
    const result = assistant.overview(actor);
    if (service.assistantHistory && !actor.preview) result.history = await service.assistantHistory.list(actor);
    return sendJson(response, 200, result);
  }
  if (resource === "assistant" && id === "provider" && extra.length === 0 && provider) {
    requireMethod(response, method, ["GET", "PATCH", "DELETE"]);
    const actor = await auth.authorize(request, "settings", method === "GET" ? "GET" : "PATCH");
    if (actor.role !== "admin" || actor.preview) throw new HttpError(403, "La configuración del asistente requiere una sesión de Administración.");
    if (method === "PATCH") return sendJson(response, 200, await provider.save(await readPayload(request, origin)));
    if (method === "DELETE") {
      requireWriteOrigin(request, origin);
      return sendJson(response, 200, await provider.remove());
    }
    return sendJson(response, 200, await provider.status());
  }
  if (resource === "assistant" && id === "conversations" && extra.length === 1) {
    requireMethod(response, method, ["GET", "POST", "DELETE"]);
    const actor = await auth.authorize(request, "assistant", "GET");
    if (actor.preview) throw new HttpError(403, "El historial personal requiere la sesión del usuario.");
    const history = service.assistantHistory;
    if (!history) throw new HttpError(503, "El historial de conversaciones requiere PostgreSQL.");
    const conversation = routeId(extra[0]);
    if (method === "POST") {
      const payload = await readPayload(request,origin);
      return assistantResponse(request,response,async options => {
        const reauthorize = () => reauthorizeAssistant(auth,request,actor);
        const result = await history.append(actor,conversation,payload,async draft => {
          const answer = await assistant.answer(actor,{...draft,research:payload.research === true},{...options,reauthorize});
          options.signal.throwIfAborted();
          await reauthorize();
          options.signal.throwIfAborted();
          return answer;
        },options.signal);
        await reauthorize();
        return result;
      });
    }
    if (method === "DELETE") {
      requireWriteOrigin(request,origin);
      return sendJson(response,200,await history.remove(actor,conversation));
    }
    return sendJson(response,200,await history.read(actor,conversation,queryInteger(url,"before","El cursor del historial no es válido.")));
  }
  if (resource === "assistant-audit" && extra.length === 0) {
    requireMethod(response,method,["GET"]);
    await auth.authorize(request,resource,method);
    const history = service.assistantHistory;
    if (!history) throw new HttpError(503,"La auditoría de conversaciones requiere PostgreSQL.");
    if (id !== undefined) {
      return sendJson(response,200,await history.auditRead(routeId(id),queryInteger(url,"before","El cursor del historial no es válido.")));
    }
    const [status,duplicate] = url.searchParams.getAll("status");
    if (duplicate !== undefined) throw new HttpError(400,"Selecciona un estado de conversación válido.");
    const page = queryInteger(url,"page","La página de auditoría no es válida.");
    const columns = url.searchParams.getAll("sort");
    const directions = url.searchParams.getAll("direction");
    if (columns.length !== directions.length || columns.some(value => !/^\d{1,10}$/.test(value))) {
      throw new HttpError(400,"Selecciona un orden de auditoría válido.");
    }
    const order = columns.map((column,index) => ({column:Number(column),direction:directions[index]}));
    return sendJson(response,200,await history.auditList({status,page,order}));
  }
  if (resource === "predictions" && id === "monitoring" && extra.length === 0) {
    requireMethod(response, method, ["GET"]);
    await auth.authorize(request, "model-monitoring", method);
    return sendJson(response, 200, await service.modelMonitoring());
  }
  if (resource === "predictions" && id === "training" && extra.length === 0) {
    requireMethod(response, method, ["POST"]);
    await auth.authorize(request, "train-customer-models", method);
    const { model } = await readPayload(request, origin);
    return sendJson(response, 200, await service.trainCustomerModels({ ...queryOptions(url), model }));
  }
  if (resource === "predictions" && id === "forecast" && extra.length === 0) {
    requireMethod(response, method, ["POST"]);
    await auth.authorize(request, "refresh-product-forecast", method);
    await readPayload(request, origin);
    const { asOf, rows } = await service.forecast(queryOptions(url));
    return sendJson(response, 200, { asOf, status:rows.length ? "saved" : "insufficient" });
  }
  if (resource === "predictions" && extra.length === 0) {
    requireMethod(response, method, id === undefined ? ["GET"] : ["GET", "POST"]);
    const actor = await auth.authorize(request, "predictions", "GET");
    if (id === undefined) {
      const type = url.searchParams.get("type");
      if (type !== null && type !== "clients" && type !== "products") {
        throw new HttpError(400, "Selecciona clientes o productos.");
      }
      const allowed = ["clients", "products"].filter(kind => predictionModelsFor(actor, kind).length);
      if (type && !allowed.includes(type)) throw new HttpError(403, "Tu rol no permite consultar esos pronósticos.");
      return sendJson(response, 200, await service.searchPredictions(type ? [type] : allowed, url.searchParams.get("q")));
    }
    const models = predictionModelsFor(actor, id);
    if (!models.length) throw new HttpError(403, "Tu rol no permite consultar esos pronósticos.");
    if (method === "POST") {
      if (!mayRefreshPrediction(actor)) throw new HttpError(403,"Tu rol puede consultar las predicciones guardadas.");
      await readPayload(request, origin);
    }
    return sendJson(response, 200, await service.predictionDetails(id, url.searchParams.get("id"), models, {
      ...queryOptions(url), refresh: method === "POST", ...(actor.preview ? {persist:false} : {}),
    }));
  }
  if (resource === "imports" && extra.length === 0 && ["upload", "preview", "confirm"].includes(id)) {
    requireMethod(response, method, ["POST"]);
    const actor = await auth.authorize(request, resource, method);
    if (id === "upload") {
      requireWriteOrigin(request, origin);
      if (request.headers["content-type"] !== "application/octet-stream") {
        throw new HttpError(415, "Envía el archivo .xlsx como contenido binario.");
      }
      const content = await readBody(request, workbookLimit);
      return sendJson(response, 201, await importer.upload(actor, content, request.headers["x-workbook-name"]));
    }
    const payload = await readPayload(request, origin);
    return sendJson(response, 200, await importer[id](actor, payload));
  }
  if (extra.length === 0 && id === undefined) {
    if (resource === "session") {
      requireMethod(response, method, ["GET"]);
      const session = await auth.session(request);
      if (origin.startsWith("https://") && session.setupRequired) {
        throw new HttpError(403, "Crea el primer administrador desde la dirección local en el equipo servidor.");
      }
      return sendJson(response, 200, session);
    }
    if (["setup", "login", "logout"].includes(resource)) {
      requireMethod(response, method, ["POST"]);
      if (resource === "setup" && origin.startsWith("https://")) {
        throw new HttpError(403, "Crea el primer administrador desde la dirección local en el equipo servidor.");
      }
      const payload = await readPayload(request, origin);
      const result = await auth[resource](request, response, payload);
      return sendJson(response, resource === "setup" ? 201 : 200, result);
    }
    if (resource === "reports") {
      requireMethod(response, method, ["GET"]);
      const actor = await auth.authorize(request, resource, method);
      return sendJson(response, 200, await service.reports(queryOptions(url,true),actor));
    }
    if (resource === "inventory") {
      requireMethod(response, method, ["GET"]);
      const actor = await auth.authorize(request, "stock", method);
      return sendJson(response, 200, await service.inventory(queryOptions(url),actor));
    }
    const datedReport = ["dashboard", "forecast", "purchase-forecast", "churn-forecast"].includes(resource);
    if (datedReport || resource === "audit" || resource === "health") {
      requireMethod(response, method, ["GET"]);
      const actor = await auth.authorize(request, resource, method);
      if (actor?.preview && resource === "forecast") throw new HttpError(403, "Consulta los pronósticos guardados desde Predicciones.");
      if (resource === "purchase-forecast" || resource === "churn-forecast") {
        return sendJson(response, 200, await service.archivedCustomerForecast(resource, queryOptions(url)));
      }
      const result = await service[resource](datedReport ? queryOptions(url,resource === "dashboard") : undefined);
      return sendJson(response, 200, resource === "dashboard" ? visibleDashboard(result,actor) : result);
    }
    if (readable.has(resource)) {
      const methods = ["GET"];
      if (writable.has(resource)) methods.push("POST");
      if (resource === "settings") methods.push("PATCH");
      requireMethod(response, method, methods);
      const actor = await auth.authorize(request, resource, method);
      if (method === "GET") return sendJson(response, 200, await service.list(resource, queryOptions(url),actor));

      const payload = await readPayload(request, origin);
      if (resource === "users") return sendJson(response, 201, await auth.saveAccount(payload, actor));
      if (resource === "settings") return sendJson(response, 200, await service.settings(payload, actor));
      return sendJson(response, 201, await service.create(resource, payload, actor));
    }
  }
  if (extra.length === 0 && id && (writable.has(resource) || resource === "suggestions")) {
    requireMethod(response, method, removable.has(resource) ? ["PATCH", "DELETE"] : ["PATCH"]);
    const decodedId = routeId(id);
    const actor = await auth.authorize(request, resource, method);
    if (method === "DELETE") {
      requireWriteOrigin(request, origin);
      return sendJson(response, 200, await service.remove(resource, decodedId, actor));
    }
    const payload = await readPayload(request, origin);
    if (resource === "users") return sendJson(response, 200, await auth.saveAccount(payload, actor, decodedId));
    const result = resource === "suggestions"
      ? await service.confirmSuggestion(decodedId, payload, actor)
      : await service.update(resource, decodedId, payload, actor);
    return sendJson(response, 200, result);
  }
  throw new HttpError(404, "La ruta solicitada no existe.");
}

async function handleStatic(request, response, pathname) {
  const asset = assets.get(pathname);
  if (!asset) throw new HttpError(404, "La página solicitada no existe.");
  requireMethod(response, request.method, ["GET", "HEAD"]);
  const [file, type] = asset;
  try {
    const body = await readFile(projectUrl(`public/${file}`));
    send(response, 200, type, body, request.method === "HEAD");
  } catch (error) {
    if (error.code === "ENOENT") throw new HttpError(404, "El archivo solicitado no está disponible.");
    throw error;
  }
}

export function createServer(service, auth = createAuth(service), assistant = createAssistant(service), provider) {
  const importer = createWorkbookImport(service);
  const publicAccess = publicAccessFromEnvironment();
  return createHttpServer({ headersTimeout: 10_000, requestTimeout: 20_000 }, async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Security-Policy", "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const origin = requestOrigin(request, publicAccess);
      request.greenOrigin = origin;
      if (!request.url?.startsWith("/") || request.url.startsWith("//") || request.url.includes("\\")) {
        throw new HttpError(400, "La ruta de la solicitud no es válida.");
      }
      const url = new URL(request.url, origin);
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
        await handleApi(service, auth, importer, assistant, provider, request, response, url, origin);
      } else {
        await handleStatic(request, response, url.pathname);
      }
    } catch (error) {
      request.resume();
      if (response.destroyed) return;
      const status = exposedStatuses.has(error?.status) ? error.status : 500;
      if (status === 413) response.setHeader("Connection", "close");
      const message = status === 500 ? "No fue posible procesar la solicitud." : error.message;
      sendJson(response, status, { error: message });
    }
  });
}

export async function startServer() {
  const port = Number(process.env.PORT ?? 3210);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    console.error("PORT debe ser un número entero entre 1 y 65535.");
    process.exitCode = 1;
  } else {
    const { createService } = await import("./core/service.mjs");
    const databaseUrl = process.env.GREEN_DB_URL || await (await import("./database/postgres-local.mjs")).prepareLocalPostgres();
    const service = await createService({ databaseUrl });
    const engine = process.env.GREEN_ASSISTANT_ENGINE;
    const provider = engine === "guided" || engine === "llama" ? null : createAssistantProvider();
    const localAdapter = createOllamaAgentAdapter(process.env, { autoDiscoverModel: !process.env.GREEN_ASSISTANT_MODEL });
    const assistant = provider
      ? createAgentAssistant(service,{adapter:createPreferredAgentAdapter(provider.config,localAdapter)})
      : createAssistant(service,{ plan:engine === "llama" ? await startBundledPlanner({explicit:true}) : null });
    const server = createServer(service, undefined, assistant, provider);
    server.on("error", (error) => {
      console.error(`No se pudo iniciar Green Intelligence (${error.code ?? "error"}).`);
      process.exitCode = 1;
    });
    server.listen(port, "127.0.0.1", () => {
      console.log(`Green Intelligence disponible en http://127.0.0.1:${port} · base PostgreSQL.`);
    });
  }
}
