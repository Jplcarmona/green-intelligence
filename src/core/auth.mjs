import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const sessionSeconds = 8 * 60 * 60;
const loginWindow = 10 * 60 * 1000;
const cookieName = 'green_session';
const catalog = ['clients', 'products', 'suppliers', 'sales', 'purchases', 'stock'];
const businessViews = ['dashboard', 'forecast', 'predictions', 'assistant', ...catalog, 'suggestions', 'follow-up', 'rates'];
const customerPredictions = ['purchase-forecast', 'churn-forecast'];
const roles = {
  admin: { read: [...businessViews, ...customerPredictions, 'model-monitoring', 'settings', 'audit', 'assistant-audit', 'users', 'imports', 'roles'], write: [...catalog, 'suggestions', 'settings', 'users', 'imports', 'roles', 'train-customer-models', 'refresh-product-forecast'], remove: ['products', 'suppliers', 'stock'], manualRate: true },
  operations: { read: businessViews, write: catalog, remove: ['stock'], manualRate: false },
  commercial: { read: ['reports', 'clients', 'products', 'sales', 'stock', 'suggestions', 'follow-up', 'rates', 'predictions', 'assistant', ...customerPredictions], write: ['clients', 'sales', 'suggestions'], remove: [], manualRate: false },
  finance: { read: [...businessViews, 'audit'], write: ['sales', 'purchases', 'suppliers'], remove: [], manualRate: true },
};
export const systemRoleNames = { admin:'Administración', operations:'Operaciones', commercial:'Comercial', finance:'Finanzas' };
export const rolePermissions = [
  { id:'dashboard', label:'Panel e informes', detail:'Muestran los indicadores de los módulos que el rol puede consultar.' },
  { id:'reports', label:'Informes sin panel general', detail:'Permite consultar e imprimir indicadores de los módulos que el rol puede leer.' },
  { id:'clients', label:'Clientes' }, { id:'products', label:'Productos' }, { id:'suppliers', label:'Proveedores' },
  { id:'sales', label:'Ventas' }, { id:'purchases', label:'Compras' }, { id:'stock', label:'Inventario' },
  { id:'assistant', label:'Asistente', detail:'Consulta los datos autorizados para el rol.' },
  { id:'suggestions', label:'Pedidos sugeridos', requires:['sales','clients','products','stock'] },
  { id:'follow-up', label:'Seguimiento comercial', requires:['sales','clients','products'] },
  { id:'forecast', label:'Pronóstico de ventas por producto', requires:['products'] },
  { id:'purchase-forecast', label:'Predicción de recompra', requires:['clients','sales'] },
  { id:'churn-forecast', label:'Predicción de inactividad', requires:['clients','sales'] },
  { id:'model-monitoring', label:'Monitoreo de modelos' },
  { id:'rates', label:'TRM registrada' },
  { id:'audit', label:'Auditoría general', detail:'Registro global de cambios, incluidos los de otros módulos.' },
];
const empty = { read:[], write:[], remove:[], manualRate:false };
const baseAccess = role => Object.hasOwn(roles,role) ? roles[role] : empty;
const includesAll = (allowed,required) => required.every(resource => allowed.includes(resource));
const writeRequires = { sales:['clients','products','rates'], purchases:['products','rates'], stock:['products'] };

export function describeRole(record) {
  return { id:record.id, name:record.name, system:Object.hasOwn(systemRoleNames,record.id), editable:record.id !== 'admin',
    readPermissions:record.readPermissions ?? rolePermissions.filter(({id}) => baseAccess(record.id).read.includes(id)).map(({id}) => id) };
}

export function validateRolePermissions(values) {
  if (!Array.isArray(values) || values.some(id => !rolePermissions.some(option => option.id === id))) {
    fail('Selecciona módulos válidos para el rol.',400);
  }
  const selected = rolePermissions.filter(option => values.includes(option.id));
  for (const option of selected) {
    const missing = (option.requires ?? []).filter(id => !values.includes(id));
    if (missing.length) fail(option.label + ' requiere acceso a ' + new Intl.ListFormat('es-CO').format(
      missing.map(id => rolePermissions.find(permission => permission.id === id).label),
    ) + '.',400);
  }
  return selected.map(({id}) => id);
}

function resolveAccess(role, permissions) {
  const baseline = baseAccess(role);
  if (role === 'admin' || !Array.isArray(permissions)) return baseline;
  const read = [...permissions];
  if (['forecast',...customerPredictions].some(model => read.includes(model))) read.push('predictions');
  const write = baseline.write.filter(resource => read.includes(resource) && includesAll(read,writeRequires[resource] ?? []));
  return { read, write, remove:baseline.remove.filter(resource => write.includes(resource)),
    manualRate:baseline.manualRate && (write.includes('sales') || write.includes('purchases')) };
}

function accessOf(subject) {
  return typeof subject === 'string' ? baseAccess(subject) : subject?.access ?? baseAccess(subject?.role);
}

export function predictionModelsFor(subject, type) {
  const models = type === 'clients' ? customerPredictions : type === 'products' ? ['forecast'] : [];
  return models.filter(model => accessOf(subject).read.includes(model));
}

export function canAccess(subject, resource, method = 'GET') {
  const access = accessOf(subject);
  if (resource === 'reports' && method === 'GET') return access.read.includes('reports') || access.read.includes('dashboard');
  const group = method === 'DELETE' ? 'remove' : method === 'GET' ? 'read' : 'write';
  return access[group].includes(resource);
}

export const mayRefreshPrediction = subject => !subject.preview && Object.hasOwn(roles,subject.role) && canAccess(subject,'predictions');
export const canAnalyzeTransactions = (subject,resource) => canAccess(subject,resource)
  && (subject?.scopedVisibility || canAccess(subject,'dashboard'));

function fail(message, status) {
  throw Object.assign(new Error(message), { status });
}

export function publicAccount({ id, username, displayName, role, active }) {
  return { id, username, displayName, role, active };
}

function usernameOf(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function profilePhoto(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 43692) fail('La foto de perfil supera el tamaño permitido.',400);
  const image = Buffer.from(value,'base64');
  if (image.length >= 12 && image.length <= 32768 && image.toString('base64') === value
      && image.readUInt16BE(0) === 0xffd8 && image.readUInt16BE(image.length - 2) === 0xffd9) {
    let hasFrame = false;
    for (let offset = 2; offset + 4 <= image.length && image[offset] === 0xff;) {
      const marker = image[offset + 1];
      const size = image.readUInt16BE(offset + 2);
      if (size < 2 || offset + 2 + size > image.length - 2) break;
      if (marker === 0xda && hasFrame && size >= 6) return value;
      if (marker === 0xc0 || marker === 0xc2) {
        if (size < 8 || hasFrame) break;
        const height = image.readUInt16BE(offset + 5);
        const width = image.readUInt16BE(offset + 7);
        if (width !== height || width === 0 || width > 256) break;
        hasFrame = true;
      }
      offset += 2 + size;
    }
  }
  fail('Selecciona una imagen válida para tu perfil.',400);
}

async function passwordHash(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    fail('La contraseña debe tener entre 12 y 128 caracteres.', 400);
  }
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 64, scryptOptions);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

const dummySalt = randomBytes(16);
async function matchesPassword(password, encoded) {
  if (typeof password !== 'string' || password.length > 128) return false;
  const [salt, hash] = encoded?.split(':') ?? [];
  const actual = await derive(password, salt ? Buffer.from(salt, 'hex') : dummySalt, 64, scryptOptions);
  return Boolean(hash) && timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

async function normalizeAccount(payload, first, updating = false, roleById, copyingRole = false) {
  const values = {};
  if (!updating || payload.username !== undefined) {
    values.username = usernameOf(payload.username);
    if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(values.username)) {
      fail('Usa de 3 a 40 letras, números, puntos, guiones o guiones bajos en el usuario.', 400);
    }
  }
  if (!updating || payload.displayName !== undefined) {
    const label = typeof payload.displayName === 'string' ? payload.displayName.trim() : '';
    if (!label || label.length > 100 || /[\u0000-\u001f\u007f]/.test(label)) fail('Ingresa un nombre de hasta 100 caracteres.', 400);
    values.displayName = label;
  }
  if (!copyingRole && (first || !updating || payload.role !== undefined)) {
    values.role = first ? 'admin' : payload.role;
    if (typeof values.role !== 'string' || (!Object.hasOwn(roles,values.role) && !await roleById?.(values.role))) {
      fail('Selecciona un rol válido.',400);
    }
  }
  if (!updating) values.active = true;
  else if (payload.active !== undefined) {
    if (typeof payload.active !== 'boolean') fail('Selecciona un estado válido.', 400);
    values.active = payload.active;
  }
  if (!updating || (payload.password !== undefined && payload.password !== '')) {
    values.passwordHash = await passwordHash(payload.password);
  }
  return values;
}

function tokenFrom(request) {
  return request.headers.cookie?.split(';').map(item => item.trim())
    .find(item => item.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
}

function sessionCookie(request, token, maxAge) {
  const secure = request.socket.encrypted || request.greenOrigin?.startsWith('https://') ? '; Secure' : '';
  return `${cookieName}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure}`;
}

export function createAuth(service) {
  const sessions = new Map();
  const attempts = new Map();

  function countAttempt(key) {
    const now = Date.now();
    const previous = attempts.get(key);
    const attempt = previous && previous.until > now ? previous : { count: 0, until: now + loginWindow };
    if (attempt.count >= 8) fail('Demasiados intentos. Vuelve a probar en unos minutos.', 429);
    attempt.count += 1;
    attempts.set(key, attempt);
  }

  function withAccess(account, role) {
    const access = resolveAccess(account.role,role?.readPermissions);
    const scopedVisibility = account.role !== 'admin' && Array.isArray(role?.readPermissions);
    const historyScope = scopedVisibility ? createHash('sha256').update([...access.read].sort().join(',')).digest('hex') : '';
    const user = { ...publicAccount(account),roleName:role?.name ?? systemRoleNames[account.role] ?? '',
      hasAvatar:Boolean(account.hasAvatar ?? account.avatarJpeg) };
    return { ...user,access,historyScope,scopedVisibility,manualRate:access.manualRate,
      refreshPredictions:mayRefreshPrediction({ ...user,access }) };
  }

  async function accountAccess(account) {
    return withAccess(account,await service.roleById?.(account.role));
  }

  function sessionPayload({access,historyScope,scopedVisibility,manualRate,refreshPredictions,preview,...user}) {
    return { user,access:{ ...access,refreshPredictions },setupRequired:false,...(preview ? {preview} : {}) };
  }

  async function previewAccess(owner, {kind,id}) {
    const target = kind === 'user' ? await service.accountById(id) : null;
    if (kind === 'user' && !target?.active) return null;
    const roleId = target?.role ?? id;
    const role = await service.roleById?.(roleId);
    if (!role && !Object.hasOwn(roles,roleId)) return null;
    const actor = withAccess({ ...owner,role:roleId },role);
    return { ...actor,access:{ ...empty,read:actor.access.read },manualRate:false,refreshPredictions:false,
      preview:{kind,id,roleName:actor.roleName,label:target?.displayName ?? actor.roleName} };
  }

  async function startSession(request, response, account) {
    const now = Date.now();
    for (const [key, session] of sessions) {
      if (session.expires <= now) sessions.delete(key);
    }
    sessions.delete(tokenFrom(request));
    const token = randomBytes(32).toString('base64url');
    sessions.set(token, { id: account.id, passwordHash: account.passwordHash, expires: now + sessionSeconds * 1000 });
    response.setHeader('Set-Cookie', sessionCookie(request, token, sessionSeconds));
    return sessionPayload(await accountAccess(account));
  }

  async function signedIn(request) {
    const sessionToken = tokenFrom(request);
    const session = sessions.get(sessionToken);
    if (!session || session.expires <= Date.now()) {
      sessions.delete(sessionToken);
      return null;
    }
    const account = await service.accountById(session.id);
    if (!account?.active || account.passwordHash !== session.passwordHash) {
      sessions.delete(sessionToken);
      return null;
    }
    return { account,session };
  }

  async function user(request) {
    const signed = await signedIn(request);
    if (!signed) return null;
    const {account,session} = signed;
    if (account.role !== 'admin' || !session.preview) return accountAccess(account);
    const actor = await previewAccess(account,session.preview);
    return actor ?? { ...withAccess(account),access:empty,manualRate:false,refreshPredictions:false,
      preview:{...session.preview,unavailable:true} };
  }

  return {
    async session(request) {
      const account = await user(request);
      if (account) return sessionPayload(account);
      return { user: null, setupRequired: !(await service.hasAccounts()) };
    },
    async profileAvatar(request) {
      const signed = await signedIn(request);
      if (!signed) fail('Inicia sesión para continuar.',401);
      const image = await service.accountAvatar(signed.account.id);
      if (!image) fail('El perfil no tiene foto.',404);
      return Buffer.from(image,'base64');
    },
    async saveProfile(request,response,payload) {
      const signed = await signedIn(request);
      if (!signed) fail('Inicia sesión para continuar.',401);
      const {account,session} = signed;
      if (session.preview) fail('La vista previa es de solo consulta.',403);
      const allowed = ['displayName','avatarJpeg','currentPassword','newPassword'];
      if (Object.keys(payload).some(key => !allowed.includes(key))) fail('Revisa los campos del perfil.',400);
      const values = await normalizeAccount({displayName:payload.displayName},false,true);
      if (Object.hasOwn(payload,'avatarJpeg')) values.avatarJpeg = profilePhoto(payload.avatarJpeg);
      if (Object.hasOwn(payload,'newPassword') || Object.hasOwn(payload,'currentPassword')) {
        if (typeof payload.currentPassword !== 'string' || !payload.currentPassword || payload.currentPassword.length > 128) {
          fail('Ingresa la contraseña actual.',400);
        }
        const key = 'profile:' + account.id;
        countAttempt(key);
        if (!await matchesPassword(payload.currentPassword,account.passwordHash)) fail('La contraseña actual es incorrecta.',400);
        attempts.delete(key);
        values.passwordHash = await passwordHash(payload.newPassword);
      }
      if (!Object.keys(values).length) fail('Indica qué dato del perfil quieres cambiar.',400);
      await service.updateAccount(account.id,values,account,{expectedPasswordHash:account.passwordHash});
      const updated = await service.accountById(account.id);
      if (!updated?.active || updated.passwordHash !== (values.passwordHash ?? account.passwordHash)) fail('La cuenta cambió. Vuelve a iniciar sesión.',401);
      if (values.passwordHash) {
        for (const [token,other] of sessions) {
          if (other.id === account.id) sessions.delete(token);
        }
        return startSession(request,response,updated);
      }
      return sessionPayload(await accountAccess(updated));
    },
    async changePreview(request, selection) {
      const signed = await signedIn(request);
      if (!signed) fail('Inicia sesión para continuar.',401);
      const {account,session} = signed;
      if (account.role !== 'admin') fail('La vista previa requiere una cuenta de Administración.',403);
      if (!selection) {
        delete session.preview;
        return sessionPayload(await accountAccess(account));
      }
      const {kind,id} = selection;
      if (!['user','role'].includes(kind) || typeof id !== 'string' || !/^[\w.-]{1,100}$/.test(id)) {
        fail('Selecciona un usuario o rol válido.',400);
      }
      const actor = await previewAccess(account,{kind,id});
      if (!actor) fail('El usuario o rol seleccionado ya no está disponible.',404);
      session.preview = actor.preview;
      return sessionPayload(actor);
    },
    async setup(request, response, payload) {
      if (await service.hasAccounts()) fail('El administrador inicial ya está configurado.', 409);
      const values = await normalizeAccount(payload, true);
      const account = await service.createAccount(values, null, { initial: true });
      return startSession(request, response, { ...account, passwordHash: values.passwordHash });
    },
    async login(request, response, payload) {
      const key = request.greenClientIp ?? request.socket.remoteAddress;
      countAttempt(key);
      const account = await service.accountByUsername(usernameOf(payload.username));
      const valid = await matchesPassword(payload.password, account?.passwordHash);
      if (!account?.active || !valid) fail('Usuario o contraseña incorrectos.', 401);
      attempts.delete(key);
      return startSession(request, response, account);
    },
    logout(request, response) {
      sessions.delete(tokenFrom(request));
      response.setHeader('Set-Cookie', sessionCookie(request, '', 0));
      return { user: null };
    },
    async authorize(request, resource, method) {
      const actor = await user(request);
      if (!actor) fail('Inicia sesión para continuar.', 401);
      if (actor.preview && (method !== 'GET' || (request.method && request.method !== 'GET'))) {
        fail('La vista previa es de solo consulta.',403);
      }
      const allowed = resource === 'health' || canAccess(actor,resource,method);
      if (!allowed) fail('Tu rol no permite realizar esta operación.', 403);
      return actor;
    },
    async saveAccount(payload, actor, id) {
      const {copyRoleFrom} = payload;
      if (copyRoleFrom !== undefined && (typeof copyRoleFrom !== 'string' || !/^[\w.-]{1,100}$/.test(copyRoleFrom))) {
        fail('Selecciona un usuario válido para copiar su acceso.',400);
      }
      const values = await normalizeAccount(payload,false,Boolean(id),service.roleById,Boolean(copyRoleFrom));
      if (!id) return service.createAccount(values, actor,{copyRoleFrom});
      const previous = await service.accountById(id);
      const account = await service.updateAccount(id, values, actor,{copyRoleFrom});
      if (!account.active || values.passwordHash || account.role !== previous?.role) {
        for (const [token, session] of sessions) {
          if (session.id === id) sessions.delete(token);
        }
      }
      return account;
    },
  };
}
