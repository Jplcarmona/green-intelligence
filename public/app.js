const icons = {
  home: 'M3 11 12 3l9 8M5 10v10h14V10M9 20v-6h6v6',
  clients: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  box: 'M3 7l9-4 9 4v10l-9 4-9-4ZM3 7l9 4 9-4M12 11v10M7.5 5l9 4',
  sales: 'M4 19h16M6 15l4-5 4 2 5-6M15 6h4v4',
  purchase: 'M3 4h2l2 11h12l2-8H6M9 20h.01M18 20h.01',
  stock: 'M3 11 12 4l9 7v9H3ZM8 20v-6h8v6M8 17h8',
  list: 'M6 5h15M6 12h15M6 19h15M3 5h.01M3 12h.01M3 19h.01',
  report: 'M6 3h9l4 4v14H6ZM14 3v5h5M9 13h7m-7 4h7',
  settings: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-5 2v4',
  audit: 'M4 12a8 8 0 1 1 2.3 5.7M4 4v8h8M12 8v5l3 2',
  plus: 'M12 5v14M5 12h14',
  alert: 'M12 3 2 20h20ZM12 9v4m0 3h.01',
  chat: 'M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.3-3.2A7.5 7.5 0 1 1 20 11.5ZM9 11h6M9 14h4',
  print: 'M7 8V3h10v5M7 17H4V9h16v8h-3M7 14h10v7H7ZM17 11h.01',
  menu: 'M4 6h16M4 12h16M4 18h16',
  sidebar: 'M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM9 5v14',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5m4-5v5',
};
const icon = (name, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
const menu = [
  ['Inicio', [['inicio','Panel general','home']]],
  ['Operación', [['clients','Clientes','clients'],['products','Productos','box'],['suppliers','Proveedores','list'],['sales','Ventas','sales'],['purchases','Compras','purchase'],['stock','Inventario','stock']]],
  ['Análisis', [['assistant','Asistente','chat'],['suggestions','Pedidos sugeridos','list'],['follow-up','Seguimiento','clients'],['reports','Informes','report'],['predictions','Predicciones','sales'],['model-monitoring','Monitoreo de modelos','alert']]],
  ['Administración', [['imports','Importar Excel','report'],['users','Usuarios','clients'],['roles','Roles','settings'],['settings','Configuración','settings'],['audit','Auditoría','audit'],['assistant-audit','Auditoría de chats','chat']]],
];
const labels = Object.fromEntries(menu.flatMap(([, links]) => links.map(([key,label]) => [key,label])));
const operationModules = new Set(menu.find(([title]) => title === 'Operación')[1].map(([key]) => key));
const operationDateFilters = new Set(['sales','purchases','stock']);
const singular = { clients:'cliente', products:'producto', suppliers:'proveedor', sales:'venta', purchases:'compra', stock:'conteo', users:'usuario' };
const roleNames = { admin:'Administración', operations:'Operaciones', commercial:'Comercial', finance:'Finanzas' };
const classification = { frequent:'Frecuente', cold:'Frío', regular:'En seguimiento habitual', no_history:'Sin historial' };
const stockLabels = { sufficient:'Disponible', insufficient:'Insuficiente', unknown:'Sin registro' };
const statuses = { confirmed:'Confirmada', voided:'Anulada', suggested:'Por revisar', dismissed:'Descartada' };
const descriptions = {
  clients:'Consulta la clasificación, las últimas compras y el historial de cada cliente.',
  products:'Administra el catálogo de artículos y sus unidades.',
  suppliers:'Registra proveedores y consulta las compras asociadas.',
  sales:'Registra ventas y consulta los valores en su moneda de origen y en COP.',
  purchases:'Registra adquisiciones a proveedores y consulta su valor en COP.',
  stock:'Consulta el saldo que dejan tus compras y ventas confirmadas por producto.',
  suggestions:'Revisa el fundamento, la cantidad y la fecha de cada propuesta.',
  'follow-up':'Consulta clientes fríos o cuya compra esperada quedó pendiente.',
  reports:'Consulta los resultados del mes por área y prepara el informe para impresión.',
  assistant:'Consulta los datos del negocio.',
  predictions:'Busca por nombre o código para consultar las predicciones de un registro.',
  'model-monitoring':'Compara los datos actuales con el corte de entrenamiento y revisa cuándo conviene actualizar cada modelo.',
  settings:'Ajusta los umbrales que usa la clasificación de clientes.',
  audit:'Consulta el historial de cambios y decisiones del entorno local.',
  'assistant-audit':'Consulta las conversaciones del asistente, incluidas las eliminadas del historial personal.',
  users:'Gestiona cuentas y sus permisos por rol.',
  roles:'Crea roles y elige los módulos que pueden consultar.',
  imports:'Relaciona las columnas de una hoja con los campos de Green Intelligence y valida los registros antes de guardarlos.',
};
const app = document.getElementById('content');
const appShell = document.getElementById('app-shell');
const navigation = document.getElementById('navigation');
const menuList = document.getElementById('menu');
const menuToggle = document.getElementById('toggle-menu');
const menuScrim = document.getElementById('menu-scrim');
const mobileNavigation = window.matchMedia('(max-width: 760px)');
const sidebarStorageKey = 'green-intelligence.sidebar-collapsed';
let sidebarCollapsed = false;
try { sidebarCollapsed = localStorage.getItem(sidebarStorageKey) === 'true'; }
catch { /* The preference still works for the current page. */ }
const profile = document.getElementById('session-user');
const profileToggle = document.getElementById('profile-toggle');
const profileMenu = document.getElementById('profile-menu');
const profileSettings = document.getElementById('profile-settings');
const profileDetailsForm = document.getElementById('profile-details-form');
const profilePasswordForm = document.getElementById('profile-password-form');
const photoFile = document.getElementById('profile-photo-file');
const photoCanvas = document.getElementById('profile-photo-canvas');
const logout = document.getElementById('logout');
const dialog = document.getElementById('editor');
const editor = document.getElementById('edit-form');
const firstDate = '1900-01-01';
const lastDate = '9999-12-31';
const screen = { route:'inicio', asOf:'', periodFrom:'', displayCurrency:'COP', dataset:[], products:[], clients:[], search:'', operationFilters:{}, tableSorts:{}, page:0, counter:0, dialog:null };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const number = (value, maximumFractionDigits = 2) => Number(value ?? 0).toLocaleString('es-CO', { maximumFractionDigits });
const stockQuantity = new Intl.NumberFormat('es-CO', { maximumFractionDigits:6 });
const cop = (value) => `$ ${number(value)}`;
const civil = (date) => new Date(`${date}T12:00:00Z`);
const shortDate = (date) => date ? civil(date).toLocaleDateString('es-CO',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}) : '—';
const monthName = (month, format = 'long') => civil(`${month}-01`).toLocaleDateString('es-CO',{month:format,timeZone:'UTC'});
const client = (id) => screen.clients.find(row => row.id === id);
const product = (id) => screen.products.find(row => row.id === id);
const pill = (text, variant = '') => `<span class="pill ${variant}">${esc(text)}</span>`;
const dataButton = (action, id, label) => `<button type="button" class="table-button" data-action="${action}" data-id="${esc(id)}">${esc(label)}</button>`;
const dateQuery = (asOf = screen.asOf, from) => {
  const params = new URLSearchParams();
  if (asOf) params.set('asOf',asOf);
  if (from) params.set('from',from);
  return params.size ? '?' + params : '';
};
const routeResource = (route) => route === 'inicio' || route === 'reports' ? 'dashboard' : route;
const canRead = (route) => screen.access?.read.includes(routeResource(route))
  || (route === 'reports' && screen.access?.read.includes('reports'));
const canWrite = (resource) => screen.access?.write.includes(resource);
const canRemove = (resource) => screen.access?.remove.includes(resource);
const pesoExact = new Intl.NumberFormat('es-CO',{minimumFractionDigits:2,maximumFractionDigits:2});
const exactCop = value => `${pesoExact.format(value ?? '0')} COP`;
const moneyKey = prefix => prefix + (screen.displayCurrency === 'USD' ? 'Usd' : 'Cop');
const usdParam = () => screen.displayCurrency === 'USD' ? 'USD' : undefined;

function displayMoney(row, key = 'amount', missingKey = 'missingTrm') {
  const value = row[moneyKey(key)];
  const missing = usdParam() && row[missingKey];
  if (value == null) return missing ? 'Sin TRM' : '—';
  return `${pesoExact.format(value)} ${screen.displayCurrency}${missing ? ' · parcial' : ''}`;
}

function routeHref(route,options = {}) {
  const params = new URLSearchParams(Object.entries(options).filter(([,value]) => value != null && value !== ''));
  return `#${route}${params.size ? '?' + params : ''}`;
}

function drillHref(route,filters = {}) {
  if (!canRead(route)) return '';
  const fromDashboard = ['inicio','reports'].includes(screen.route);
  const origin = fromDashboard ? screen.route : screen.drilldown?.origin;
  const originAsOf = fromDashboard ? screen.asOf : screen.drilldown?.originAsOf;
  const originFrom = fromDashboard ? screen.periodFrom : screen.drilldown?.originFrom;
  const originCurrency = fromDashboard ? usdParam() : screen.drilldown?.originCurrency;
  return routeHref(route,{ asOf:screen.asOf,...filters,origin,originAsOf,originFrom,originCurrency,
    area:origin === 'reports' ? screen.drilldown?.area ?? screen.reportArea : undefined });
}

function drillLink(label,route,filters,title = label) {
  const href = route && drillHref(route,filters);
  return href ? `<a class="drill-link" href="${esc(href)}" title="${esc(title)}">${esc(label)}</a>` : esc(label);
}

const monthlyTransactions = asOf => ({ from:asOf.slice(0,7) + '-01',asOf,status:'confirmed' });
const overviewPeriod = summary => ({ ...monthlyTransactions(summary.asOf), from:summary.periodStart ?? summary.asOf.slice(0,7) + '-01' });

function monthTransactions(month,asOf) {
  const [year,index] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year,index,0)).getUTCDate();
  return monthlyTransactions(month === asOf.slice(0,7) ? asOf : `${month}-${lastDay}`);
}

async function api(path, method = 'GET', payload) {
  const response = await fetch(`/api/${path}`, payload === undefined ? { method } : {
    method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload),
  });
  return readResponse(response);
}

async function readResponse(response) {
  const value = await response.json();
  if (response.status === 401 && screen.user) showSession({ user: null, setupRequired: false });
  if (response.status === 403 && screen.user) refreshPermissions().catch(() => {});
  if (!response.ok) {
    const message = typeof value.error === 'string' ? value.error : value.message || 'No se pudo completar la operación.';
    throw Object.assign(new Error(message), { status: response.status });
  }
  return value;
}

function refreshMenu() {
  const groups = menu.map(([section,links]) => [section,links.filter(([route]) => canRead(route))]);
  const available = groups.flatMap(([,links]) => links.map(([route]) => route)).join(',');
  if (menuList.dataset.routes !== available) {
    menuList.dataset.routes = available;
    menuList.innerHTML = groups.map(([section,links],index) => {
      if (!links.length) return '';
      const items = links.map(([route,label,symbol]) =>
        `<a class="nav-link" href="#${route}">${icon(symbol)}<span>${label}</span></a>`).join('');
      return `<section aria-labelledby="nav-group-${index}"><h2 class="nav-label" id="nav-group-${index}">${section}</h2>${items}</section>`;
    }).join('');
  }
  const previous = menuList.querySelector('[aria-current="page"]');
  const current = screen.route ? menuList.querySelector(`a[href="#${screen.route}"]`) : null;
  if (previous !== current) {
    previous?.removeAttribute('aria-current');
    current?.setAttribute('aria-current','page');
    revealMenuLink(current);
  }
  document.getElementById('breadcrumb').textContent = labels[screen.route] ?? '';
}

function revealMenuLink(link) {
  if (!link || !menuList.clientHeight) return;
  const bounds = menuList.getBoundingClientRect();
  const item = link.getBoundingClientRect();
  if (item.top < bounds.top + 4) menuList.scrollTop += item.top - bounds.top - 4;
  else if (item.bottom > bounds.bottom - 4) menuList.scrollTop += item.bottom - bounds.bottom + 4;
}

function setMenuOpen(open,moveFocus = false) {
  const mobile = mobileNavigation.matches;
  const mobileOpen = mobile && open && Boolean(screen.user);
  const expanded = Boolean(screen.user) && (mobile ? mobileOpen : !sidebarCollapsed);
  const wasHidden = navigation.hidden;
  const focusWasInMenu = navigation.contains(document.activeElement);
  appShell.classList.toggle('sidebar-collapsed', !mobile && sidebarCollapsed);
  navigation.classList.toggle('open',mobileOpen);
  navigation.hidden = !expanded;
  menuScrim.hidden = !mobileOpen;
  app.inert = mobileOpen;
  menuToggle.setAttribute('aria-expanded',String(expanded));
  const label = mobile ? (expanded ? 'Cerrar menú' : 'Abrir menú') : (expanded ? 'Ocultar navegación' : 'Mostrar navegación');
  menuToggle.setAttribute('aria-label',label);
  menuToggle.title = label;
  if (expanded && (moveFocus || wasHidden)) {
    const link = menuList.querySelector('[aria-current="page"]') ?? menuList.querySelector('.nav-link');
    if (mobileOpen && moveFocus) link?.focus({preventScroll:true});
    revealMenuLink(link);
  } else if (!expanded && screen.user && (moveFocus || focusWasInMenu)) {
    menuToggle.focus({preventScroll:true});
  }
}

function setProfileOpen(open) {
  profileMenu.hidden = !open;
  profileToggle.setAttribute('aria-expanded',String(open));
}

let profilePhotoDraft;

function setAvatar(imageId, initialsId, url) {
  const image = document.getElementById(imageId);
  image.hidden = !url;
  document.getElementById(initialsId).hidden = Boolean(url);
  if (url) {
    if (image.getAttribute('src') !== url) image.src = url;
  } else image.removeAttribute('src');
}

function updateProfileIdentity(user, refreshPhoto = false) {
  const words = user.displayName.trim().split(/\s+/);
  const initials = words.length > 1 ? [words[0],words.at(-1)] : words;
  document.getElementById('session-avatar').textContent = initials.map(word => Array.from(word)[0]).join('').toLocaleUpperCase('es');
  const previousPhoto = document.getElementById('session-photo').getAttribute('src');
  const url = user.hasAvatar ? (refreshPhoto ? null : previousPhoto) || `/api/profile/avatar?v=${Date.now()}` : null;
  setAvatar('session-photo','session-avatar',url);
  document.getElementById('session-name').textContent = user.displayName;
  document.getElementById('session-handle').textContent = user.username ? '@' + user.username : '';
  const label = user.roleName || roleNames[user.role];
  document.getElementById('session-role').textContent = screen.preview ? `Vista previa · ${label}` : label;
}

function previewProfilePhoto() {
  const stored = profilePhotoDraft === undefined ? document.getElementById('session-photo').getAttribute('src') : null;
  const initials = document.getElementById('profile-photo-initials');
  initials.textContent = document.getElementById('session-avatar').textContent;
  setAvatar('profile-current-photo','profile-photo-initials',stored);
  photoCanvas.hidden = !profilePhotoDraft;
  if (profilePhotoDraft) initials.hidden = true;
  document.getElementById('remove-profile-photo').hidden = !stored && !profilePhotoDraft;
}

function profileStatus(id, message = '', error = false) {
  const status = document.getElementById(id);
  status.textContent = message;
  status.toggleAttribute('data-error',error);
}

async function selectProfilePhoto() {
  const submit = profileDetailsForm.querySelector('[type="submit"]');
  const file = photoFile.files[0];
  if (!file) {
    submit.disabled = false;
    return;
  }
  const status = 'profile-details-status';
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
    photoFile.value = '';
    submit.disabled = false;
    profileStatus(status,'Selecciona una imagen JPG, PNG o WebP de hasta 5 MB.',true);
    return;
  }
  submit.disabled = true;
  profileStatus(status);
  const current = () => profileSettings.open && photoFile.files[0] === file;
  let image;
  try {
    image = await createImageBitmap(file);
    if (!current()) return;
    const size = Math.min(image.width,image.height);
    const canvas = photoCanvas.getContext('2d');
    canvas.fillStyle = '#fff';
    canvas.fillRect(0,0,photoCanvas.width,photoCanvas.height);
    canvas.drawImage(image,(image.width-size)/2,(image.height-size)/2,size,size,0,0,photoCanvas.width,photoCanvas.height);
    profilePhotoDraft = photoCanvas.toDataURL('image/jpeg',.82).split(',')[1];
    previewProfilePhoto();
  } catch {
    if (current()) profileStatus(status,'No se pudo abrir esta imagen.',true);
  } finally {
    image?.close();
    if (current()) submit.disabled = false;
  }
}

async function saveProfileChange(form,status,payload,confirmation) {
  if (!screen.user || screen.preview) return false;
  if (form.querySelector('fieldset').disabled) return false;
  const fields = profileSettings.querySelectorAll('fieldset');
  const {id} = screen.user;
  for (const group of fields) group.disabled = true;
  profileStatus(status);
  try {
    const {user} = await api('profile','PATCH',payload);
    if (screen.user?.id !== id || screen.preview) return false;
    Object.assign(screen.user,{displayName:user.displayName,hasAvatar:user.hasAvatar});
    updateProfileIdentity(screen.user,Object.hasOwn(payload,'avatarJpeg'));
    profileStatus(status,confirmation);
    return true;
  } catch (error) {
    profileStatus(status,error.message,true);
    return false;
  } finally {
    for (const group of fields) group.disabled = false;
  }
}

function resetWorkspace() {
  if (dialog.open) dialog.close();
  setMenuOpen(false);
  menuList.dataset.routes = '';
  menuList.scrollTop = 0;
  screen.asOf = '';
  screen.periodFrom = '';
  screen.displayCurrency = 'COP';
  screen.dataset = [];
  screen.clients = [];
  screen.products = [];
  screen.rates = undefined;
  screen.workbook = null;
  screen.predictions = null;
  screen.monitoring = null;
  screen.report = null;
  screen.dashboard = null;
  screen.reportArea = null;
  screen.drilldown = null;
  screen.assistant?.controller?.abort();
  screen.assistant = null;
  screen.assistantAudit = null;
  screen.roles = null;
}

function signInLayout(content) {
  const brand = document.getElementById('app-brand').innerHTML;
  return `<section class="auth-layout" aria-labelledby="auth-title">
    <div class="auth-identity"><div class="auth-identity-content">
      <div class="auth-wordmark">${brand}</div>
      <p>Espacio de trabajo de Green Services</p>
    </div></div>
    <div class="auth-pane"><div class="auth-inner">${content}</div></div>
  </section>`;
}

function signInForm(setup) {
  return signInLayout(`<div class="auth-heading">
    <h1 id="auth-title">${setup ? 'Crear administrador' : 'Iniciar sesión'}</h1>
    <p>${setup ? 'Configura la primera cuenta para administrar el espacio de trabajo.' : 'Usa la cuenta asignada por tu administrador.'}</p>
  </div>
  <form class="auth-form" id="${setup ? 'setup-form' : 'login-form'}">
    ${setup ? field('displayName','Nombre completo',{maxlength:100,autocomplete:'name'}) : ''}
    <label class="field" for="session-username">Usuario
      <input id="session-username" name="username" maxlength="40" autocomplete="username" autocapitalize="none" spellcheck="false" required>
    </label>
    <div class="auth-password-field">
      <label for="session-password">Contraseña</label>
      <div class="auth-password">
        <input id="session-password" name="password" type="password" maxlength="128" autocapitalize="none" spellcheck="false" required
          autocomplete="${setup ? 'new-password' : 'current-password'}" ${setup ? 'minlength="12" aria-describedby="session-password-help"' : ''}>
        <button type="button" class="auth-reveal" data-action="toggle-session-password" aria-controls="session-password" aria-label="Mostrar contraseña">Mostrar</button>
      </div>
      ${setup ? '<small id="session-password-help" class="muted">Usa al menos 12 caracteres.</small>' : ''}
    </div>
    <p class="auth-error" id="session-error" role="alert" aria-atomic="true"></p>
    <button type="submit" class="button primary auth-submit">${setup ? 'Crear cuenta y entrar' : 'Entrar'}</button>
  </form>`);
}

function showSession(session, { signingIn = false } = {}) {
  if (!session.user || screen.user && (screen.user.id !== session.user.id || screen.user.role !== session.user.role
      || JSON.stringify(screen.access) !== JSON.stringify(session.access)
      || JSON.stringify(screen.preview) !== JSON.stringify(session.preview))) resetWorkspace();
  ++screen.counter;
  screen.user = session.user;
  screen.access = session.access;
  screen.preview = session.preview;
  if (profileSettings.open) profileSettings.close();
  updatePreviewBanner();
  setProfileOpen(false);
  appShell.classList.toggle('signed-out', !session.user);
  menuToggle.hidden = profile.hidden = !session.user;
  setMenuOpen(false);
  const endPreview = document.getElementById('profile-end-preview');
  endPreview.hidden = !screen.preview;
  document.getElementById('edit-profile').hidden = Boolean(screen.preview);
  if (session.user) {
    updateProfileIdentity(session.user);
    if (signingIn) {
      const landing = canRead('inicio') ? 'inicio' : canRead('reports') ? 'reports' : Object.keys(labels).find(canRead);
      window.history.replaceState(null,'',routeHref(landing || ''));
    }
    return changeRoute();
  }
  setAvatar('session-photo','session-avatar',null);
  for (const id of ['session-avatar', 'session-name', 'session-handle', 'session-role']) document.getElementById(id).textContent = '';
  screen.previewReturn = null;
  app.innerHTML = signInForm(session.setupRequired);
  app.setAttribute('aria-busy','false');
}

function updatePreviewBanner() {
  const preview = screen.preview;
  document.getElementById('session-preview').hidden = !preview;
  if (!preview) return;
  document.getElementById('session-preview-label').textContent =
    `Vista previa · ${preview.label}${preview.kind === 'user' ? ' · ' + preview.roleName : ''}`;
  document.getElementById('session-preview-status').textContent =
    preview.unavailable ? 'El usuario o rol ya no está disponible.' : 'Modo de solo consulta';
}

async function changePreview(button, selection) {
  if (!screen.user || screen.previewPending) return;
  const {id} = screen.user;
  const origin = screen.route;
  screen.previewPending = true;
  button.disabled = true;
  let session;
  try {
    session = await api('session/preview',selection ? 'POST' : 'DELETE',selection);
  } catch (error) {
    toast(error.message);
    return;
  } finally {
    screen.previewPending = false;
    button.disabled = false;
  }
  if (screen.user?.id !== id) return;
  if (selection) screen.previewReturn = origin;
  else {
    window.history.replaceState(null,'',routeHref(screen.previewReturn || 'users'));
    screen.previewReturn = null;
  }
  return showSession(session,{signingIn:Boolean(selection)});
}

async function start() {
  app.setAttribute('aria-busy','true');
  app.innerHTML = signInLayout('<div class="auth-heading"><h1 id="auth-title">Acceso</h1><p role="status">Comprobando sesión…</p></div>');
  try {
    await showSession(await api('session'));
  } catch (error) {
    const message = error.status === 404
      ? 'El servidor está ejecutando una versión anterior. Cierra esa instancia, ejecuta Iniciar.cmd y vuelve a intentar.'
      : error.message;
    app.innerHTML = signInLayout(`<div class="auth-heading"><h1 id="auth-title">No se pudo cargar el acceso</h1></div>
      <p class="auth-error" role="alert">${esc(message)}</p><button type="button" class="button primary auth-submit" data-action="start">Volver a intentar</button>`);
    app.setAttribute('aria-busy','false');
  }
}

function heading(key, actions = '') {
  return `<div class="page-head"><div><h1>${labels[key]}</h1>${descriptions[key] ? `<p class="muted">${descriptions[key]}</p>` : ''}</div>${actions ? `<div class="page-actions">${actions}</div>` : ''}</div>`;
}

function kpi(symbol, label, value, detail, variant = '', href = '') {
  const content = `<div class="kpi-head"><span class="card-icon ${variant}">${icon(symbol)}</span>${label}</div><strong>${esc(value)}</strong><small>${esc(detail)}</small>`;
  return href ? `<a class="kpi kpi-link" href="${esc(href)}" title="${esc(`${label} · ${value}`)}">${content}</a>` : `<div class="kpi">${content}</div>`;
}

const transactionSeries = [
  { key:'sales',route:'sales',label:'Ventas',color:'--chart-sales',legend:'sales-bar',missing:'salesMissingTrm' },
  { key:'purchases',route:'purchases',label:'Compras',color:'--chart-purchases',legend:'purchase-bar',missing:'purchasesMissingTrm' },
  { key:'costOfSales',route:'sales',label:'Costos estimados',color:'--chart-cost',legend:'cost-bar',missing:'estimateMissingTrm',estimate:true },
  { key:'grossProfit',route:'sales',label:'Ganancia bruta estimada',color:'--chart-profit',legend:'profit-line',missing:'estimateMissingTrm',estimate:true,line:true },
];
const visibleSeries = () => transactionSeries.filter(({route,estimate}) => canRead(route) && (!estimate || canRead('purchases')));

function currencySelector() {
  if (!visibleSeries().length) return '';
  return `<label class="field display-currency"><span>Moneda</span>
    <select id="display-currency"><option value="COP"${screen.displayCurrency === 'COP' ? ' selected' : ''}>COP</option>
    <option value="USD"${screen.displayCurrency === 'USD' ? ' selected' : ''}>USD</option></select>
  </label>`;
}

function usdNote() {
  return usdParam() && visibleSeries().length ? '<p class="muted report-note">Importes en USD. Los registros en COP usan la TRM simulada de su fecha. Los importes parciales excluyen operaciones sin TRM.</p>' : '';
}

function chartAmount(row,item) {
  const amount = displayMoney(row,item.key,item.missing);
  if (!item.estimate || !row.salesWithoutCost) return amount;
  if (amount === '—') return 'Sin costo de referencia';
  const count = row.salesWithoutCost;
  return `${amount} · ${number(count,0)} ${count === 1 ? 'venta' : 'ventas'} sin costo de referencia`;
}

function chart(trend,asOf) {
  screen.trend = trend;
  const series = visibleSeries();
  if (!series.length) return '';
  const hasEstimates = series.some(item => item.estimate);
  const title = hasEstimates ? 'Ventas, compras, costos y ganancia' : series.map(item => item.label).join(' y ');
  const values = trend.map(row => {
    const month = `${monthName(row.month)} de ${row.month.slice(0,4)}`;
    const filters = monthTransactions(row.month,asOf);
    return {month,date:row.month,items:series.map(item => ({
      label:`${item.label} · ${month}`, amount:chartAmount(row,item), href:drillHref(item.route,filters),
      line:item.line, value:row[moneyKey(item.key)],
    }))};
  });
  return `<section class="card"><div class="card-head"><div><h2>${title}</h2><p class="muted">Tendencia mensual · Últimos seis meses al corte en ${screen.displayCurrency}</p></div></div>
    <div class="legend">${series.map(item => `<span><i class="${item.legend}"></i> ${item.label}</span>`).join('')}</div>
    <div class="chart-plot"><canvas class="chart-canvas" id="trend-chart" height="220" aria-hidden="true"></canvas>
    <div class="chart-points" aria-label="${title} por mes">${values.flatMap(({items}) => items.map(({label,amount,href,line,value}) =>
      `<a class="chart-point${line ? ' chart-point--line' : ''}" href="${esc(href)}" aria-label="${esc(`${label} · ${amount}`)}"${line && value == null ? ' hidden' : ''}>
        <span class="chart-tooltip" aria-hidden="true"><span>${esc(label)}</span><strong>${esc(amount)}</strong></span></a>`)).join('')}</div></div>
    ${hasEstimates ? '<p class="muted report-note chart-note">El costo usa el promedio ponderado de las compras de cada producto hasta el día de la venta. La ganancia bruta resta ese costo a los ingresos de las ventas con costo estimable.</p>' : ''}
    <details class="chart-details"><summary>Ver valores por mes</summary>
    ${table(['Mes',...series.map(item => item.label + ' ' + screen.displayCurrency)],values.map(({month,date,items}) => [tableCell(esc(month),date),
      ...items.map(({amount,href,value}) => tableCell(`<a class="drill-link" href="${esc(href)}">${esc(amount)}</a>`,value))]))}</details></section>`;
}

function drawChart() {
  const canvas = document.getElementById('trend-chart');
  if (!canvas || !screen.trend?.length) return;
  const ratios = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width < 1 || height < 1) return;
  canvas.width = Math.round(width * ratios);
  canvas.height = Math.round(height * ratios);
  const context = canvas.getContext('2d');
  context.scale(ratios, ratios);
  const series = visibleSeries();
  const style = getComputedStyle(canvas);
  const chartColor = name => style.getPropertyValue(name).trim();
  const bars = series.filter(item => !item.line).map(item => chartColor(item.color));
  const line = series.find(item => item.line);
  const gridColor = chartColor('--chart-grid');
  const textColor = chartColor('--muted');
  const points = canvas.parentElement.querySelectorAll('.chart-point');
  const amounts = screen.trend.flatMap(row => series.map(item => Number(row[moneyKey(item.key)] ?? 0)));
  const max = Math.max(0,...amounts);
  const min = Math.min(0,...amounts);
  const span = (max - min || 1) / 4;
  const round = 10 ** Math.floor(Math.log10(span));
  const stepSize = Math.ceil(span / round) * round;
  const upperStep = Math.ceil(max / stepSize) || Number(min === 0);
  const lowerStep = Math.floor(min / stepSize);
  const left = width > 360 ? 61 : 47;
  const plotHeight = height - 34;
  const barWidth = Math.min(24,(width-left)/screen.trend.length/(bars.length+1));
  const yFor = value => 8 + (upperStep - value / stepSize) * plotHeight / (upperStep - lowerStep);
  const zero = yFor(0);
  context.font = '12px Segoe UI, sans-serif';
  for (let step = upperStep; step >= lowerStep; step--) {
    const value = step * stepSize;
    const y = yFor(value);
    context.lineWidth = 1;
    context.strokeStyle = step === 0 && min < 0 ? textColor : gridColor;
    context.beginPath();
    context.moveTo(left,y);
    context.lineTo(width,y);
    context.stroke();
    context.fillStyle = textColor;
    const label = Math.abs(value) >= 1000000 ? `${number(value/1000000,1)} M` : number(value,stepSize < 1 ? 2 : 0);
    context.fillText(label,0,y+4,left-4);
  }
  function placePoint(point,x,y,w,h) {
    Object.assign(point.style,{left:`${x}px`,top:`${y}px`,width:`${w}px`,height:`${h}px`});
    const center = x + w/2;
    point.dataset.edge = center < 99 ? 'start' : width-center < 99 ? 'end' : 'center';
    point.classList.toggle('tip-below',y < 60);
  }
  const markers = [];
  screen.trend.forEach((row,i) => {
    const x = left + (width-left) * (i+.5)/screen.trend.length;
    series.forEach((item,index) => {
      const point = points[i*series.length+index];
      const amount = row[moneyKey(item.key)];
      if (item.line) {
        const y = amount == null ? null : yFor(Number(amount));
        markers.push({x,y});
        if (y != null) placePoint(point,x-8,y-8,16,16);
        return;
      }
      const start = x + (index - bars.length/2)*barWidth;
      const top = yFor(Number(amount ?? 0));
      const size = zero - top;
      context.fillStyle = bars[index];
      if (amount != null) context.fillRect(start+1,top,barWidth-2,size);
      const hitHeight = Math.max(size,13);
      placePoint(point,start,zero-hitHeight,barWidth,hitHeight);
    });
    context.fillStyle = textColor;
    const label = monthName(row.month,'short').replace('.','');
    context.fillText(label,x-context.measureText(label).width/2,height-5);
  });
  if (!line) return;
  const profitColor = chartColor(line.color);
  context.lineWidth = 2.5;
  context.strokeStyle = profitColor;
  context.beginPath();
  let connected = false;
  for (const {x,y} of markers) {
    if (y == null) {
      connected = false;
    } else {
      if (connected) context.lineTo(x,y);
      else context.moveTo(x,y);
      connected = true;
    }
  }
  context.stroke();
  context.lineWidth = 1.5;
  context.strokeStyle = chartColor('--paper');
  context.fillStyle = profitColor;
  for (const {x,y} of markers) {
    if (y == null) continue;
    context.beginPath();
    context.arc(x,y,4.5,0,2*Math.PI);
    context.fill();
    context.stroke();
  }
}

function cutoffForm(asOf, label = 'Aplicar', { range = false, from } = {}) {
  const cutoff = asOf.split('-').reverse().join('/');
  return `<form class="cutoff${range ? ' cutoff-range' : ''}" id="cutoff-form" novalidate>
      ${range ? '' : '<label for="cutoff">Fecha de corte (DD/MM/AAAA)</label>'}
      <div class="cutoff-controls">
        ${range ? `<label class="range-date">Desde <input name="from" type="text" value="${esc(from ? from.split('-').reverse().join('/') : '')}" placeholder="DD/MM/AAAA" maxlength="10" size="10" autocomplete="off" aria-describedby="range-hint cutoff-message"></label>
          <label class="range-date">Hasta` : ''}
        <input id="cutoff" name="cutoff" type="text" value="${esc(cutoff)}" placeholder="DD/MM/AAAA" maxlength="10" size="10" autocomplete="off" required aria-describedby="cutoff-message">
        ${range ? '</label>' : ''}
        <button type="submit" class="button secondary">${label}</button>
      </div>
      ${range ? '<small id="range-hint">Si dejas Desde vacío, se consulta desde el primer día del mes.</small>' : ''}
      <p id="cutoff-message" class="cutoff-message" aria-live="polite"></p>
    </form>`;
}

function overviewKpis(summary) {
  const period = overviewPeriod(summary);
  const sales = canRead('sales');
  const purchases = canRead('purchases');
  const stock = canRead('stock');
  if (!sales && !purchases && !stock) return '';
  return `<div class="kpis overview-kpis">
    ${sales ? kpi('sales','Ventas',displayMoney(summary,'sales','salesMissingTrm'),`${number(summary.salesCount,0)} ventas confirmadas`,'',drillHref('sales',period)) : ''}
    ${purchases ? kpi('purchase','Compras',displayMoney(summary,'purchases','purchasesMissingTrm'),`${number(summary.purchasesCount,0)} compras confirmadas`,'',drillHref('purchases',period)) : ''}
    ${sales ? kpi('list','Ventas anuladas',number(summary.voidedSalesCount,0),'Operaciones anuladas del periodo','',drillHref('sales',{...period,status:'voided'})) : ''}
    ${purchases ? kpi('list','Compras anuladas',number(summary.voidedPurchasesCount,0),'Operaciones anuladas del periodo','',drillHref('purchases',{...period,status:'voided'})) : ''}
    ${sales && canRead('clients') ? kpi('clients','Clientes con ventas',number(summary.activeClients,0),`${number(summary.frequentClients,0)} frecuentes al corte`,'',drillHref('clients',{from:period.from,bought:'1'})) : ''}
    ${stock ? kpi('stock','Productos con saldo disponible',number(summary.availableProducts,0),'Productos activos con saldo positivo al corte','',drillHref('stock',{coverage:'available'})) : ''}
    ${stock ? kpi('alert','Productos con faltante',number(summary.shortageProducts,0),'Productos activos con saldo negativo al corte','amber',drillHref('stock',{coverage:'shortage'})) : ''}
    ${stock && canRead('suggestions') ? kpi('alert','Sugerencias con faltante',number(summary.stockAlerts,0),'Sugerencias pendientes con saldo insuficiente','',drillHref('suggestions',{stockStatus:'insufficient',status:'suggested'})) : ''}
  </div>`;
}

function recentSalesPanel(summary, rows = [], limit = rows.length) {
  if (!canRead('sales')) return '';
  const { from, asOf } = overviewPeriod(summary);
  return `<section class="card panel"><div class="card-head"><div><h2>Ventas recientes</h2>
    <p class="muted">Últimos registros del periodo, incluidas las anuladas</p></div>
    <a class="button secondary" href="${esc(drillHref('sales',{from,asOf}))}">Ver ventas</a></div>
    ${table(['Fecha','Cliente','Producto','Estado',`Total ${screen.displayCurrency}`], rows.slice(0,limit).map(row => [
      tableCell(drillLink(shortDate(row.date),'sales',{id:row.id,from,asOf}),row.date),
      drillLink(row.clientName || row.clientId,'clients',{id:row.clientId,from,asOf}),
      drillLink(row.productName || row.productId,'products',{id:row.productId,from,asOf}),
      pill(statuses[row.status],row.status === 'voided' ? 'danger' : ''),
      drillLink(usdParam() && row.amountUsd === null ? 'Sin TRM' : displayMoney(row),'sales',{id:row.id,from,asOf}),
    ]))}</section>`;
}

function summaryPage({ summary, trend, followUp, recentSales }) {
  const period = overviewPeriod(summary);
  const month = summary.month || summary.asOf.slice(0,7);
  const date = `${monthName(month)} de ${month.slice(0,4)}`;
  const actions = `${currencySelector()}<a class="button secondary" href="${esc(routeHref('reports',{asOf:summary.asOf,from:screen.periodFrom,displayCurrency:usdParam()}))}">${icon('report')} Ver informe</a>${canWrite('sales') ? `<button type="button" class="button primary" data-action="new" data-id="sales">${icon('plus')} Nueva venta</button>` : ''}`;
  const side = !canRead('follow-up') ? '' : `<section class="card"><div class="card-head"><div><h2>Clientes por contactar</h2><p class="muted">${number(followUp.length,0)} en la lista de seguimiento</p></div></div>
    ${followUp.length ? `<ul class="follow-list">${followUp.slice(0,4).map(row => `<li><div><strong>${drillLink(client(row.clientId)?.name || row.clientId,'clients',{id:row.clientId})}</strong><small>${esc(row.reason)}</small></div>${row.daysSince == null ? '' : pill(`${row.daysSince} días`,'attention')}</li>`).join('')}</ul>` : `<div class="empty">Sin contactos pendientes al corte.</div>`}
    <a class="button link" href="${esc(drillHref('follow-up'))}">Abrir lista de seguimiento</a></section>`;
  return `${heading('inicio', actions)}
    <section class="hero" aria-label="Periodo de consulta"><div><div class="eyebrow">${screen.periodFrom ? 'Rango seleccionado' : 'Acumulado mensual'}</div><h2>${screen.periodFrom ? 'Periodo de consulta' : esc(date[0].toUpperCase()+date.slice(1))}</h2>
      <p>Del ${esc(shortDate(period.from))} al ${esc(shortDate(summary.asOf))} · Datos de prueba</p></div>
    ${cutoffForm(summary.asOf,'Aplicar',{range:true,from:screen.periodFrom})}</section>
    ${usdNote()}
    ${overviewKpis(summary) || '<p class="muted">Tu rol no tiene indicadores habilitados para este panel.</p>'}
    <div class="${side && visibleSeries().length ? 'dashboard-grid' : 'panel'}">${chart(trend,summary.asOf)}${side}</div>
    ${recentSalesPanel(summary,recentSales,5)}`;
}

const reportAreaNames = {all:'Consolidado',commercial:'Comercial',finance:'Finanzas',operations:'Operaciones'};
const defaultReportArea = {admin:'all',commercial:'commercial',finance:'finance',operations:'operations'};
const reportBreakdown = (data, key) => data[usdParam() ? key + 'Usd' : key];
const operationNames = {sales:'Ventas',purchases:'Compras'};

function reportTable(title,detail,headers,rows) {
  return `<section class="card report-table"><div class="card-head"><div><h3>${title}</h3><p class="muted">${detail}</p></div></div>${table(headers,rows)}</section>`;
}

function reportRanking(title,group,rows,destination) {
  return reportTable(title,'Hasta 10 resultados con los mayores importes confirmados del periodo.',[group,'Registros',`Importe en ${screen.displayCurrency}`],
    rows.map(row => {
      const [route,filters] = destination(row);
      const amount = displayMoney(row);
      return [tableCell(`${drillLink(row.label,route,filters,`${row.label} · ${amount}`)}${row.id ? `<small>${esc(row.id)}</small>` : ''}`,row.label),
        esc(number(row.count,0)),esc(amount)];
    }));
}

function commercialReport(data, period) {
  const { profiles,thresholds,followUp } = data;
  const byClient = reportBreakdown(data,'byClient');
  const byCity = reportBreakdown(data,'byCity');
  const byProduct = reportBreakdown(data,'byProduct');
  const classifications = profiles ? reportTable('Clasificación de clientes',
    `Catálogo activo vigente. Frecuentes desde ${number(thresholds.frequentMin,0)} ventas confirmadas en el año y fríos después de ${number(thresholds.coldDays,0)} días sin compra.`,
    ['Clasificación','Clientes'],[['Frecuentes',profiles.frequent,'frequent'],['Fríos',profiles.cold,'cold'],['Seguimiento habitual',profiles.regular,'regular'],
      ['Sin historial',profiles.noHistory,'no_history'],['Total activos',profiles.active,'']]
      .map(([label,count,category]) => [drillLink(label,'clients',{classification:category,active:'1'}),esc(number(count,0))])) : '';
  return `<section class="report-area" aria-labelledby="report-commercial"><h2 id="report-commercial">Comercial</h2>
    <div class="kpis report-kpis">
      ${kpi('sales','Importe por venta',displayMoney(data,'average'),usdParam() ? 'Promedio de ventas confirmadas con importe en USD' : 'Facturación dividida entre registros confirmados','',drillHref('sales',period))}
      ${followUp ? kpi('list','Clientes por contactar',number(followUp.count,0),'Lista de seguimiento al corte','',drillHref('follow-up')) : ''}
    </div>
    <div class="report-grid">
      ${byClient ? reportRanking('Facturación por cliente','Cliente',byClient,row => ['clients',{id:row.id,from:period.from}]) : ''}
      ${byCity ? reportRanking('Facturación por ciudad','Ciudad registrada del cliente',byCity,row => ['sales',{...period,city:row.label}]) : ''}
      ${byProduct ? reportRanking('Facturación por producto','Producto',byProduct,row => ['products',{id:row.id,from:period.from}]) : ''}
      ${classifications}
    </div>
    ${followUp ? reportTable('Contactos prioritarios','Hasta 10 clientes de la lista de seguimiento, con el motivo de la recomendación.',
      ['Cliente','Última compra','Días sin compra','Motivo'],followUp.clients.map(row => [drillLink(row.label,'clients',{id:row.id}),tableCell(esc(shortDate(row.lastPurchase)),row.lastPurchase),
        esc(row.daysSince ?? '—'),esc(row.reason)])) : ''}
    </section>`;
}

function financeReport(rows, period) {
  const unit = screen.displayCurrency;
  const converted = rows.flatMap(row => (reportBreakdown(row,'byCurrency') ?? []).map(item => [operationNames[row.kind],
    drillLink(item.label,row.kind,{...period,currency:item.label}),esc(number(item.count,0)),esc(displayMoney(item))]));
  const rates = rows.filter(row => row.trm).map(({kind,trm}) => [drillLink(operationNames[kind],kind,{...period,currency:'USD'}),esc(number(trm.usdCount,0)),
    esc(trm.minRate == null ? '—' : number(trm.minRate,6)),esc(trm.maxRate == null ? '—' : number(trm.maxRate,6))]);
  return `<section class="report-area" aria-labelledby="report-finance"><h2 id="report-finance">Finanzas</h2>
    <div class="report-grid">
      ${reportTable('Resultados monetarios',`Importes en ${unit} de los registros confirmados del periodo. El promedio usa los registros con importe disponible.`,
        ['Movimiento','Registros',`Total en ${unit}`,`Promedio en ${unit}`],rows.map(row => [drillLink(operationNames[row.kind],row.kind,period),esc(number(row.count,0)),
          esc(displayMoney(row)),esc(displayMoney(row,'average'))]))}
      ${reportTable('Operaciones por moneda original',`Importes agrupados por la moneda registrada y expresados en ${unit}.`,
        ['Movimiento','Moneda original','Registros',`Equivalente en ${unit}`],converted)}
    </div>
    ${rates.length ? reportTable('TRM aplicada a operaciones en USD','Rango de tasas guardadas en los registros confirmados. La TRM del piloto es simulada.',
      ['Movimiento','Registros en USD','Mínima COP/USD','Máxima COP/USD'],rates) : ''}
    </section>`;
}

function operationsReport(data, period) {
  const { inventory,suggestions } = data;
  const suppliers = reportBreakdown(data,'suppliers');
  const coverage = inventory ? `<div class="kpis report-kpis">
    ${kpi('box','Productos activos',number(inventory.activeProducts,0),'Catálogo vigente','',drillHref('products',{active:'1'}))}
    ${kpi('stock','Con saldo calculado',number(inventory.observedProducts,0),'Productos con conteo o movimientos','',drillHref('stock',{coverage:'observed'}))}
    ${kpi('stock','Saldo en cero',number(inventory.zeroProducts,0),'Productos con saldo de cero unidades','',drillHref('stock',{coverage:'zero'}))}
    ${kpi('list','Sin datos',number(inventory.missingProducts,0),'Sin conteo ni movimientos confirmados','',drillHref('products',{coverage:'missing'}))}
    </div><div class="report-grid">
      ${reportTable('Saldos recientes','Hasta 10 productos activos con los movimientos o conteos más recientes al corte.',
        ['Producto','Saldo','Unidad','Fecha'],inventory.recent.map(row => [drillLink(row.label,'stock',{productId:row.id}),
          esc(stockQuantity.format(row.quantity)),esc(row.unit || '—'),tableCell(esc(shortDate(row.date)),row.date)]))}
      ${reportTable('Productos sin datos de inventario','Hasta 10 productos activos sin conteo ni movimientos al corte.',
        ['Producto','Código'],inventory.missing.map(row => [drillLink(row.label,'products',{id:row.id}),esc(row.id)]))}
    </div>` : '';
  return `<section class="report-area" aria-labelledby="report-operations"><h2 id="report-operations">Operaciones</h2>
    ${coverage}<div class="report-grid">
    ${suppliers ? reportRanking('Compras por proveedor','Proveedor',suppliers,row => ['purchases',{...period,supplier:row.label}]) : ''}
    ${suggestions ? reportTable('Estado de sugerencias','Seguimiento de propuestas calculadas y decisiones guardadas en Green Intelligence.',
      ['Estado','Sugerencias'],[['Pendientes al corte',suggestions.pending],['Pendientes con stock insuficiente',suggestions.insufficient],
        ['Pendientes sin stock registrado',suggestions.unknownStock],['Confirmadas en el periodo',suggestions.confirmed],['Descartadas en el periodo',suggestions.dismissed]]
        .map(([label,count]) => [label,esc(number(count,0))])) : ''}
    </div></section>`;
}

const renderReportArea = {commercial:commercialReport,finance:financeReport,operations:operationsReport};

function reportPage({ summary,trend,recentSales,areas,source,layer }) {
  const keys = Object.keys(renderReportArea).filter(key => Object.hasOwn(areas,key));
  const options = keys.length > 1 ? ['all',...keys] : keys;
  const preferred = defaultReportArea[screen.user.role];
  const area = options.includes(screen.reportArea) ? screen.reportArea : options.includes(preferred) ? preferred : options[0];
  screen.reportArea = area;
  const show = area === 'all' ? keys : keys.filter(key => key === area);
  const date = monthName(summary.month) + ' de ' + summary.month.slice(0,4);
  const sources = [source === 'synthetic' ? 'Datos de prueba' : '',layer === 'gold' ? 'Data Warehouse · Gold' : 'Base del MVP'].filter(Boolean);
  const hasSales = Object.hasOwn(summary,'salesCop');
  const hasPurchases = Object.hasOwn(summary,'purchasesCop');
  const period = overviewPeriod(summary);
  const back = canRead('inicio') ? `<a class="button secondary" href="${esc(routeHref('inicio',{asOf:summary.asOf,from:screen.periodFrom,displayCurrency:usdParam()}))}">Volver al panel</a>` : '';
  const actions = currencySelector() + back + '<button type="button" class="button primary" data-action="print">' + icon('print') + ' Imprimir informe</button>';
  return `${heading('reports',actions)}
    <section class="hero" aria-label="Periodo del informe"><div><div class="eyebrow">${screen.periodFrom ? 'Rango seleccionado' : 'Acumulado mensual'}</div>
      <h2>${screen.periodFrom ? 'Periodo del informe' : esc(date[0].toUpperCase() + date.slice(1))}</h2>
      <p>Del ${esc(shortDate(period.from))} al ${esc(shortDate(summary.asOf))} · ${sources.map(esc).join(' · ')}</p>
    </div>${cutoffForm(summary.asOf,'Aplicar',{range:true,from:screen.periodFrom})}</section>
    ${usdNote()}
    ${overviewKpis(summary)}
    ${options.length > 1 ? `<nav class="page-actions report-tabs" aria-label="Áreas del informe">
      ${options.map(key => `<button type="button" class="button ${key === area ? 'primary' : 'secondary'}" data-action="report-area"
        data-id="${key}" aria-pressed="${key === area}">${reportAreaNames[key]}</button>`).join('')}
    </nav>` : ''}
    ${show.length ? `<div class="report-sections">${show.map(key => renderReportArea[key](areas[key],period)).join('')}</div>` : ''}
    ${recentSalesPanel(summary,recentSales)}
    ${!show.length && !hasSales && !hasPurchases && !canRead('stock') ? '<div class="card empty">No hay indicadores de informes disponibles con tus permisos.</div>' : ''}
    ${hasSales || hasPurchases ? `<div class="panel">${chart(trend,summary.asOf)}</div><p class="muted report-note">Los totales se calculan antes de redondear a centavos. Los subtotales redondeados pueden diferir al sumarlos. La TRM aplicada a las operaciones en USD se conserva en el registro.</p>` : ''}`;
}

function predictionTypes() {
  return [
    ...(canRead('purchase-forecast') || canRead('churn-forecast') ? [['clients','Clientes']] : []),
    ...(canRead('forecast') ? [['products','Productos']] : []),
  ];
}

function predictionsPage() {
  const types = predictionTypes();
  const choices = types.length > 1 ? [['','Clientes y productos'], ...types] : types;
  return `${heading('predictions')}
    <section class="card panel">
      <form id="prediction-search" class="prediction-search">
        ${field('query','Nombre o código',{type:'search'})}
        <label class="field">Buscar en<select name="type" aria-label="Buscar en">${choices.map(([kind,label]) =>
          `<option value="${kind}"${kind === screen.predictions.type ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
        <button type="submit" class="button primary">Buscar</button>
      </form>
      <div id="prediction-matches" aria-live="polite"></div>
    </section><div id="prediction-detail"></div>`;
}

function predictionModelCard(model, detail) {
  const productForecast = model.name === 'forecast';
  const churn = model.name === 'churn-forecast';
  const title = productForecast ? 'Ventas previstas' : churn ? 'Riesgo de inactividad comercial' : 'Recompra a 30 días';
  const label = productForecast ? 'Promedio de 12 semanas' : 'Probabilidad de volver a comprar';
  const status = model.status === 'ineligible'
    ? detail.entity.active
      ? 'Se necesitan compras confirmadas en tres fechas distintas.'
      : 'Este registro está inactivo.'
    : model.status === 'insufficient' ? 'El historial al corte es insuficiente para este cálculo.'
      : model.status === 'untrained' ? 'Para este corte hace falta un modelo entrenado.' : 'Pendiente de cálculo para esta fecha de corte.';

  if (model.status === 'inactivity-reached') return `<section class="card prediction-model"><h3>${title}</h3>
    <p><strong>Inactividad comercial alcanzada</strong></p>
    <p class="muted">Llegó al umbral de dos ciclos sin compras el ${esc(shortDate(model.through))}. Su ciclo habitual es de ${esc(number(model.inactivity.cycleDays,1))} días.</p></section>`;
  if (model.status !== 'saved' && model.status !== 'predicted') return `<section class="card prediction-model"><h3>${title}</h3><p class="muted">${status}</p></section>`;

  const date = `<p class="muted">Corte del cálculo ${esc(shortDate(model.asOf))}${model.through ? ` · Horizonte hasta el ${esc(shortDate(model.through))}` : ''}</p>`;
  const saved = model.outdated ? `<p class="prediction-stale">Resultado de un corte o una revisión anterior</p>` : '';
  const training = model.trainingAsOf ? `<p class="muted">Modelo entrenado al ${esc(shortDate(model.trainingAsOf))}</p>` : '';
  if (!productForecast) return `<section class="card prediction-model"><h3>${title}</h3>
    <p class="prediction-score">${esc(number(Number(model.rows[0].probability) * 100,1))} %</p>
    <p>${churn ? `de probabilidad de entrar en inactividad comercial en <strong>${esc(number(model.inactivity.daysUntil,0))} ${model.inactivity.daysUntil === 1 ? 'día' : 'días'}</strong>` : label}</p>
    ${churn ? `<p class="muted">Ciclo habitual de ${esc(number(model.inactivity.cycleDays,1))} días. El umbral del piloto son dos ciclos sin compras confirmadas.</p>` : ''}
    ${date}${training}${saved}</section>`;

  const format = value => value == null ? '—' : esc(number(value));
  const quantities = model.rows.map(row => [tableCell(esc(shortDate(row.week)),row.week),format(row.quantity),format(row.modelQuantity)]);
  const total = model.rows.reduce((sum,row) => sum + Number(row.quantity),0);
  const score = model.comparison;
  return `<section class="card prediction-model"><div class="card-head"><h3>${title}</h3>
    <strong>${format(total)} ${esc(detail.entity.unit)} en 4 semanas</strong></div>
    ${date}${saved}${table(['Semana desde el lunes',label,'Gradient boosting'],quantities)}
    ${score?.cuts ? `<details><summary>Error histórico de este producto</summary>${table(
      ['Cortes','Promedio de 12 semanas','Promedio de 4 semanas','Gradient boosting'],
      [[esc(number(score.cuts,0)),format(score.recommendedMae),format(score.baselineMae),format(score.modelMae)]])}</details>` : ''}</section>`;
}

function predictionDetailPage(detail) {
  const { entity, history, models } = detail;
  const metadata = entity.type === 'clients' ? [entity.segment, entity.city] : [entity.category, entity.unit];
  const canRefresh = screen.access.refreshPredictions && entity.type === 'products' && models.some(model => model.status === 'missing' || model.outdated);
  const canTrain = entity.type === 'clients' && canWrite('train-customer-models');
  return `<section class="hero" aria-label="Registro seleccionado">
    <div><h2>${esc(entity.name)}</h2>
    <p>${entity.active ? 'Activo' : 'Inactivo'} · ${esc([entity.id,...metadata.filter(Boolean)].join(' · '))}</p>
    <p>${detail.source === 'synthetic' ? 'Piloto con datos sintéticos' : 'Modelo piloto'} · Validación empresarial pendiente</p></div>
    ${cutoffForm(detail.asOf,'Consultar fecha')}
  </section>
  <div class="prediction-actions">
    ${history ? `<p class="muted">Última compra al corte ${esc(shortDate(history.lastPurchase))} · ${esc(number(history.observedDays,0))} días con compras</p>` : ''}
    ${canRefresh ? '<button type="button" class="button secondary" data-action="calculate-prediction">Actualizar cálculo</button>' : ''}
    ${canTrain ? '<button type="button" class="button secondary" data-action="train-customer-models">Entrenar modelos de clientes</button>' : ''}
  </div>
  <p id="prediction-error" class="form-error" aria-live="polite"></p>
  <div class="prediction-models${entity.type === 'clients' ? ' prediction-models-client' : ''}">${models.map(model => predictionModelCard(model,detail)).join('')}</div>`;
}

function isCurrentPrediction(state, request) {
  return screen.route === 'predictions' && screen.predictions === state && state.request === request;
}

async function searchPredictions(form) {
  const state = screen.predictions;
  const request = ++state.request;
  state.selected = null;
  state.detail = null;
  const panel = document.getElementById('prediction-matches');
  document.getElementById('prediction-detail').innerHTML = '';
  const query = new URLSearchParams({ q:form.elements.query.value.trim() });
  const type = form.elements.type.value;
  if (type) query.set('type',type);
  panel.innerHTML = '<p class="loading">Buscando…</p>';
  try {
    const results = await api(`predictions?${query}`);
    if (!isCurrentPrediction(state,request)) return;
    panel.innerHTML = results.length ? table(['Nombre','Código','Tipo'],
      results.map(row => [`<button type="button" class="table-button" data-action="open-prediction" data-kind="${esc(row.type)}" data-id="${esc(row.id)}">${esc(row.name)}</button>`,
        esc(row.id), row.type === 'clients' ? 'Cliente' : 'Producto'])) : '<p class="empty">Sin registros para esta búsqueda.</p>';
  } catch (error) {
    if (isCurrentPrediction(state,request)) panel.innerHTML = `<p class="form-error">${esc(error.message)}</p>`;
  }
}

async function loadPredictionDetail(selection, asOf, { refresh = false, keepPanelOnError = false } = {}) {
  const state = screen.predictions;
  const request = ++state.request;
  const panel = document.getElementById('prediction-detail');
  const params = new URLSearchParams({ id:selection.id });
  if (asOf) params.set('asOf',asOf);
  if (!keepPanelOnError) panel.innerHTML = '<p class="card loading" role="status">Consultando resultados guardados…</p>';
  try {
    const detail = await api(`predictions/${selection.kind}?${params}`,refresh ? 'POST' : 'GET',refresh ? {} : undefined);
    if (!isCurrentPrediction(state,request)) return;
    state.detail = detail;
    panel.innerHTML = predictionDetailPage(detail);
    return detail;
  } catch (error) {
    if (!isCurrentPrediction(state,request)) return;
    if (keepPanelOnError) throw error;
    panel.innerHTML = `<section class="card error-state"><p>${esc(error.message)}</p>
      <button type="button" class="button secondary" data-action="retry-prediction">Volver a intentar</button></section>`;
  }
}

async function refreshSelectedPrediction(button) {
  const state = screen.predictions;
  const message = document.getElementById('prediction-error');
  message.textContent = '';
  button.disabled = true;
  button.textContent = 'Actualizando…';
  try {
    await loadPredictionDetail(state.selected,state.detail.asOf,{ refresh:true, keepPanelOnError:true });
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Actualizar cálculo';
  }
}

async function trainCustomerModels(button) {
  const state = screen.predictions;
  const request = state.request;
  const cutoff = state.detail.asOf;
  const message = document.getElementById('prediction-error');
  message.textContent = '';
  button.disabled = true;
  button.textContent = 'Entrenando…';
  try {
    const result = await api(`predictions/training${dateQuery(cutoff)}`,'POST',{});
    if (!isCurrentPrediction(state,request)) return;
    const detail = await loadPredictionDetail(state.selected,cutoff,{ keepPanelOnError:true });
    if (!detail) return;
    if (result.models.every(model => model.status === 'trained')) toast('Modelos de clientes listos.');
    else document.getElementById('prediction-error').textContent = 'El historial de este corte permite entrenar solo parte de los modelos o es insuficiente para ambos.';
  } catch (error) {
    if (screen.predictions === state) message.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Entrenar modelos de clientes';
  }
}

function monitoringEvaluation(model) {
  const { evaluation } = model;
  const purchase = model.name === 'purchase-forecast';
  const methods = purchase
    ? [['forest','Bosque aleatorio'],['recencyFrequency','Recencia y frecuencia'],['historicalRate','Frecuencia histórica general']]
    : [['model','Regresión logística'],['reference','Ciclos transcurridos y días restantes']];
  const rows = methods.filter(([key]) => evaluation?.comparison?.[key]).map(([key,label]) => {
    const score = evaluation.comparison[key];
    return [label, score.brier == null ? '—' : esc(number(score.brier,3)),
      score.averagePrecision == null ? '—' : `${esc(number(score.averagePrecision * 100,1))} %`,
      score.top20Total ? `${esc(number(score.top20Hits,0))} de ${esc(number(score.top20Total,0))} (${esc(number(score.top20Hits / score.top20Total * 100,1))} %)` : '—'];
  });
  if (!evaluation?.observations || !rows.length) {
    return '<section class="model-evaluation"><h3>Evaluación histórica</h3><p class="muted">Muestra insuficiente para reportar métricas históricas.</p></section>';
  }
  const positive = evaluation.positive === null ? '' : ` · ${esc(number(evaluation.positive,0))} casos de inactividad comercial`;
  return `<section class="model-evaluation"><h3>Evaluación histórica</h3>
    <p class="muted">${esc(number(evaluation.observations,0))} observaciones · ${esc(number(evaluation.cuts.length,0))} cortes${positive}.</p>
    ${evaluation.longHorizonExclusions ? `<p class="muted">La evaluación excluyó ${esc(number(evaluation.longHorizonExclusions,0))} casos con más de 90 días hasta el umbral.</p>` : ''}
    ${table(['Método','Brier','Precisión promedio',purchase ? 'Compraron entre los primeros 20' : 'Entraron en inactividad entre los primeros 20'],rows)}
    <p class="muted">Un Brier menor indica menor error. En las otras dos métricas, un valor mayor es mejor. Los aciertos se cuentan entre las 20 probabilidades más altas de cada corte.</p>
    ${evaluation.cuts.length ? `<details><summary>Fechas de evaluación</summary><p class="muted">${evaluation.cuts.map(day => esc(shortDate(day))).join(' · ')}</p></details>` : ''}</section>`;
}

function monitoringModelCard(model, thresholds) {
  const title = model.name === 'purchase-forecast' ? 'Recompra a 30 días' : 'Riesgo de inactividad comercial';
  const assessments = {
    stable:['Datos dentro de los umbrales',''], watch:['Vigilar cambios','attention'],
    'review-training':['Revisar reentrenamiento','danger'], insufficient:['Muestra insuficiente','attention'],
    untrained:['Pendiente de entrenamiento','attention'],
  };
  const [label, variant] = assessments[model.recommendation];
  const { trained, drift, performance } = model;
  const formatBrier = value => value === null ? '—' : esc(number(value,3));
  const tile = (label, value) => `<div class="detail-tile"><small>${label}</small><strong>${value}</strong></div>`;
  const action = canWrite('train-customer-models')
    ? `<button type="button" class="button secondary" data-action="retrain-monitored-model" data-id="${esc(model.name)}">${trained ? 'Reentrenar' : 'Entrenar'}</button>` : '';
  return `<section class="card panel"><div class="card-head"><div><h2>${title}</h2>
    ${trained ? `<p class="muted">Entrenado con corte del ${esc(shortDate(trained.asOf))} · ${esc(trained.version)}</p>` : ''}</div>${pill(label,variant)}</div>
    ${trained ? `<div class="details-grid">
      ${tile('Cambio máximo en los datos',drift.maximum === null ? '—' : `${esc(number(drift.maximum))} puntos porcentuales`)}
      ${tile('Clientes elegibles en referencia y corte',`${esc(number(drift.referenceCount,0))} → ${esc(number(drift.currentCount,0))}`)}
      ${tile('Brier observado y de referencia',`${formatBrier(performance.brier)} / ${formatBrier(performance.baseline)}`)}
    </div>
    <p class="muted">${performance.comparable
      ? `Desempeño medido en ${esc(number(performance.count,0))} clientes con resultado observado. Un Brier menor indica menor error.`
      : `${esc(number(performance.count,0))} resultados observados. La comparación requiere al menos ${esc(number(thresholds.minimum,0))} clientes, con casos positivos y negativos y un Brier de referencia.`}</p>
    ${drift.features.length ? `<details><summary>Cambios por variable</summary>${table(['Variable','Cambio (pp)'],
      drift.features.map(feature => [esc(feature.label),esc(number(feature.points))]))}</details>` : ''}
    ${monitoringEvaluation(model)}` : ''}
    ${action ? `<div class="import-actions">${action}</div>` : ''}</section>`;
}

function productMonitoringCard({ status, run, observed }) {
  const [label, variant] = {
    missing:['Pendiente de cálculo','attention'],
    outdated:['Actualización disponible','attention'],
    insufficient:['Historial insuficiente','attention'],
    current:['Pronóstico al día',''],
  }[status];
  const format = value => value == null ? '—' : esc(number(value,2));
  const methods = [['Promedio de 12 semanas','recommendedMae'], ['Promedio de 4 semanas','baselineMae'],
    ['Gradient Boosting','modelMae']];
  const historical = run?.evaluation;
  const action = canWrite('refresh-product-forecast') ? `<div class="import-actions">
    <button type="button" class="button secondary" data-action="update-monitored-model" data-id="forecast">${run ? 'Actualizar pronóstico' : 'Calcular pronóstico'}</button></div>` : '';
  return `<section class="card panel" data-model="forecast"><div class="card-head"><div><h2>Pronóstico de ventas por producto</h2>
    ${run ? `<p class="muted">Corte del pronóstico ${esc(shortDate(run.asOf))} · ${esc(number(run.productCount,0))} productos con pronóstico · ${esc(number(run.insufficientCount,0))} con historial insuficiente</p>` : ''}</div>${pill(label,variant)}</div>
    ${status === 'outdated' ? '<p class="muted">El corte o la revisión de datos cambió desde el último cálculo.</p>' : ''}
    ${run ? `<section><h3>Error absoluto medio (MAE)</h3>
      ${table(['Método','Evaluación histórica','Resultado observado'],methods.map(([label,key]) =>
        [label,format(historical?.[key]),format(observed[key])]))}
      <p class="muted">Un valor menor indica menor error por producto y semana. Evaluación histórica en ${esc(number(historical?.observations ?? 0,0))} casos de ${esc(number(run.testStarts.length,0))} cortes.</p>
      <p class="muted">${observed.observations
        ? `${esc(number(observed.observations,0))} casos comparados con ventas confirmadas en las últimas 12 semanas completas.`
        : 'Todavía no hay semanas completas con pronósticos de los tres métodos publicados antes de su inicio.'}</p>
      </section>` : ''}
    ${action}</section>`;
}

function monitoringPage({ asOf, source, models, thresholds, productForecast }) {
  return `${heading('model-monitoring')}
    <section class="hero"><div><h2>Corte monitoreado ${esc(shortDate(asOf))}</h2>
    <p>${source === 'synthetic' ? 'Prueba con datos sintéticos' : 'Monitoreo del piloto'}</p></div></section>
    <section class="card panel"><p>Para los modelos de clientes, los umbrales del piloto señalan vigilancia desde ${esc(number(thresholds.watch))} puntos porcentuales de cambio. Sugieren revisar el reentrenamiento desde ${esc(number(thresholds.review))} puntos o si el Brier sube ${esc(number(thresholds.brierIncrease,3))} con suficientes resultados observados.</p>
    <p class="muted">La medición de cambios usa al menos ${esc(number(thresholds.minimum,0))} clientes elegibles en cada corte. Administración decide cuándo reentrenar.</p></section>
    <p id="monitoring-error" class="form-error" aria-live="polite"></p>
    ${models.map(model => monitoringModelCard(model,thresholds)).join('')}
    ${productMonitoringCard(productForecast)}`;
}

async function updateMonitoredModel(button, name) {
  const turn = screen.counter;
  const cutoff = screen.monitoring.asOf;
  const message = document.getElementById('monitoring-error');
  const controls = [...document.querySelectorAll('[data-action="retrain-monitored-model"], [data-action="update-monitored-model"]')];
  const label = button.textContent;
  const product = name === 'forecast';
  message.textContent = '';
  controls.forEach(control => { control.disabled = true; });
  button.textContent = product ? 'Calculando…' : 'Entrenando…';
  try {
    const endpoint = product ? 'predictions/forecast' : 'predictions/training';
    const result = await api(`${endpoint}${dateQuery(cutoff)}`,'POST',product ? {} : { model:name });
    if (screen.route !== 'model-monitoring' || turn !== screen.counter) return;
    if (product) {
      await load();
      if (screen.route === 'model-monitoring' && result.status === 'saved') toast('Pronóstico de productos disponible.');
      return;
    }
    const [model] = result.models;
    if (model.status === 'insufficient') {
      message.textContent = 'El historial disponible es insuficiente para entrenar este modelo.';
    } else if (model.reused) {
      toast('Este modelo ya está entrenado con el corte y la revisión actuales.');
    } else {
      await load();
      if (screen.route === 'model-monitoring') toast('Modelo actualizado.');
    }
  } catch (error) {
    message.textContent = error.message;
  } finally {
    controls.forEach(control => { control.disabled = false; });
    button.textContent = label;
  }
}

const tableCollator = new Intl.Collator('es-CO',{numeric:true,sensitivity:'base'});
const missingSortValue = value => value == null || value === '' || value === '—';

function compareTableValues(a,b,direction) {
  if (missingSortValue(a)) return missingSortValue(b) ? 0 : 1;
  if (missingSortValue(b)) return -1;
  const compare = typeof a === 'number' && typeof b === 'number' ? a - b : tableCollator.compare(a,b);
  return direction === 'desc' ? -compare : compare;
}

function orderTableRows(rows, order, key) {
  if (!order.length) return rows;
  return rows.map(row => ({row,values:order.map(({column}) => key(row,column))})).sort((a,b) => {
    for (let i = 0; i < order.length; i++) {
      const comparison = compareTableValues(a.values[i],b.values[i],order[i].direction);
      if (comparison) return comparison;
    }
    return 0;
  }).map(({row}) => row);
}

function tableCell(html, value) {
  return {html,value};
}

function tableHead(headers,order,actions) {
  return '<tr>' + headers.map((label,index) => {
    if (index === actions) return `<th scope="col">${esc(label)}</th>`;
    const rank = order.findIndex(item => item.column === index);
    const direction = order[rank]?.direction;
    const ascending = direction === 'asc';
    const state = direction ? ` data-sort-direction="${direction}"` : '';
    const ariaSort = rank === 0 ? ` aria-sort="${ascending ? 'ascending' : 'descending'}"` : '';
    const description = direction ? ` aria-label="${esc(`${label}, orden ${ascending ? 'ascendente' : 'descendente'}, prioridad ${rank+1}`)}"` : '';
    const badge = rank >= 0 && order.length > 1 ? `<span class="sort-priority" aria-hidden="true">${rank+1}</span>` : '';
    return `<th scope="col"${state}${ariaSort}><button class="column-sort" type="button" data-sort-column="${index}"${description}>
      <span class="column-label">${esc(label)}</span><span class="sort-indicator" aria-hidden="true"></span>${badge}</button></th>`;
  }).join('') + '</tr>';
}

function table(headers, rows, {scope, sort, actions = -1} = {}) {
  if (!rows.length) return `<div class="empty">Sin resultados para esta consulta.</div>`;
  const {order = [],multiple = false} = sort ?? {};
  const controls = headers.length - Number(actions >= 0 && actions < headers.length) > 1 ? `<div class="table-sort-controls">
    <label><input type="checkbox" data-sort-multiple${multiple ? ' checked' : ''}> Orden múltiple</label>
    <button class="table-button" type="button" data-clear-table-sort${order.length ? '' : ' hidden'}>Restablecer orden</button>
  </div>` : '';
  const body = rows.map(row => `<tr>${row.map(cell => cell && typeof cell === 'object'
    ? `<td data-sort-value="${esc(cell.value)}">${cell.html}</td>` : `<td>${cell}</td>`).join('')}</tr>`);
  return `<div class="sortable-table">${controls}<div class="table-wrap">
    <table${scope ? ` data-sort-scope="${scope}"` : ''} data-sort-order="${esc(JSON.stringify(order))}">
      <thead>${tableHead(headers,order,actions)}</thead><tbody>${body.join('')}</tbody></table>
  </div></div>`;
}

function visibleSortValue(cell) {
  if (cell.dataset.sortValue !== undefined) return cell.dataset.sortValue;
  const text = cell.textContent.trim();
  if (text === 'Sin TRM' || text === 'Sin datos') return null;
  const amount = /^(?:(?:COP|USD|\$)\s*)?([+-]?\d[\d.\s]*(?:,\d+)?)(?:\s*(?:COP|USD|%))?(?:\s*·\s*parcial)?$/u.exec(text);
  return amount ? Number(amount[1].replace(/[.\s]/g,'').replace(',','.')) : text;
}

const originalTableRows = new WeakMap();

function tableSortOptions(table) {
  return {
    order:JSON.parse(table.dataset.sortOrder),
    multiple:table.closest('.sortable-table').querySelector('[data-sort-multiple]')?.checked ?? false,
  };
}

function saveTableSort(scope,sort) {
  if (scope === 'customer-purchases') screen.customerPurchases.sort = sort;
  else if (scope) screen.tableSorts[scope] = sort;
}

function nextTableOrder(order,column,multiple) {
  const current = order.find(item => item.column === column);
  const direction = current?.direction === 'asc' ? 'desc' : 'asc';
  if (!multiple) return [{column,direction}];
  if (!current) return [...order,{column,direction}];
  if (current.direction === 'desc') return order.filter(item => item.column !== column);
  return order.map(item => item === current ? {column,direction} : item);
}

async function applyTableSort(table,sort,column) {
  const scope = table.dataset.sortScope;
  let next = table;
  const scroll = table.parentElement.scrollLeft;
  if (!scope) {
    const body = table.tBodies[0];
    if (!originalTableRows.has(table)) originalTableRows.set(table,[...body.rows]);
    const rows = orderTableRows(originalTableRows.get(table),sort.order,(row,index) => visibleSortValue(row.cells[index]));
    for (const row of rows) body.appendChild(row);
    const headers = [...table.tHead.rows[0].cells];
    const labels = headers.map(header => header.querySelector('.column-label')?.textContent ?? header.textContent);
    table.tHead.innerHTML = tableHead(labels,sort.order,headers.findIndex(header => !header.querySelector('.column-sort')));
    table.dataset.sortOrder = JSON.stringify(sort.order);
    const wrapper = table.closest('.sortable-table');
    const clear = wrapper.querySelector('[data-clear-table-sort]');
    const toggle = wrapper.querySelector('[data-sort-multiple]');
    if (clear) clear.hidden = !sort.order.length;
    if (toggle) toggle.checked = sort.multiple;
  } else {
    saveTableSort(scope,sort);
    if (scope === 'assistant-audit') {
      const status = new URLSearchParams(location.hash.split('?',2)[1]).get('status') || 'all';
      window.history.replaceState(null,'',auditChatLink(status,1,undefined,sort.order));
      await load();
    } else if (scope === 'customer-purchases') {
      screen.customerPurchases.page = 0;
      renderCustomerPurchases();
    } else {
      if (scope === 'records') screen.page = 0;
      renderRows();
    }
    next = document.querySelector(`table[data-sort-scope="${scope}"]`);
  }
  if (next) {
    next.parentElement.scrollLeft = scroll;
    const focus = column === undefined ? next.closest('.sortable-table').querySelector('[data-sort-multiple]')
      : next.querySelector(`[data-sort-column="${column}"]`);
    focus?.focus({preventScroll:true});
  }
}

function assistantSource(answer) {
  const route = answer.href?.slice(1);
  if (!answer.label || !route || !Object.hasOwn(labels,route) || !canRead(route)) return '';
  const params = new URLSearchParams();
  if (['reports','predictions','stock'].includes(route) && answer.asOf) params.set('asOf',answer.asOf);
  if (route === 'stock' && answer.context?.kind === 'stock' && answer.context.query) params.set('productId',answer.context.query);
  if (route === 'predictions' && answer.context?.query) {
    const type = { client:'clients', product:'products' }[answer.context.kind];
    if (type) {
      params.set('type',type);
      params.set('id',answer.context.query);
    }
  }
  const href = '#' + route + (params.size ? '?' + params : '');
  return `<a class="assistant-source" href="${esc(href)}">${icon('report',16)} ${esc(answer.label)}</a>`;
}

const assistantChartNumber = new Intl.NumberFormat('es-CO',{maximumSignificantDigits:17});
const assistantChartTick = new Intl.NumberFormat('es-CO',{notation:'compact',maximumSignificantDigits:3});

function assistantChart(chart,seen) {
  if (!chart || !['bar','line'].includes(chart.type) || !Array.isArray(chart.labels) || !Array.isArray(chart.series)) return '';
  const {title,type,unit,labels,series} = chart;
  if (!labels.length || labels.length > 50 || !labels.every(label => typeof label === 'string')
      || !series.length || series.length > 6 || !series.every(item => typeof item?.label === 'string'
        && item.values?.length === labels.length && Array.isArray(item.values)
        && item.values.every(value => value === null || Number.isFinite(value)))) return '';
  const key = JSON.stringify([type,unit,labels,series.map(item => [item.label,item.values])]);
  if (seen.has(key)) return '';
  seen.add(key);

  const heading = `<figcaption>${esc(title || 'Gráfico de la consulta')}${unit ? `<small>${esc(unit)}</small>` : ''}</figcaption>`;
  const available = series.flatMap(item => item.values.filter(value => value !== null));
  if (!available.length) return `<figure class="assistant-chart">${heading}<p class="muted">Sin datos disponibles para graficar.</p></figure>`;

  const left = 60, right = 14, top = 14, bottom = 157, height = 185;
  const width = Math.max(400,left + right + Math.max(56,series.length * 12 + 20) * labels.length);
  const step = (width - left - right) / labels.length;
  const x = index => left + step * (index + .5);
  const max = Math.max(0,...available);
  const min = Math.min(0,...available);
  const magnitude = Math.max(max,-min) || 1;
  const upper = max / magnitude || Number(min === 0);
  const lower = min / magnitude;
  const y = value => top + (upper - value / magnitude) / (upper - lower) * (bottom - top);
  const baseline = y(0);
  const grid = [...new Set([min,0,max])].map(value =>
    `<line class="assistant-chart-grid${value === 0 ? ' is-zero' : ''}" x1="${left}" x2="${width-right}" y1="${y(value)}" y2="${y(value)}"/>
    <text x="${left-7}" y="${y(value)+4}" text-anchor="end">${esc(assistantChartTick.format(value))}</text>`).join('');
  const barWidth = Math.min(45,(step - 10) / series.length);
  const marks = series.map(({values},order) => {
    if (type === 'bar') return `<g class="assistant-chart-series-${order}">${values.map((value,index) => value === null ? '' :
      `<rect class="assistant-chart-bar" x="${x(index)+(order-series.length/2)*barWidth+1}" y="${Math.min(y(value),baseline)}"
        width="${barWidth-2}" height="${Math.max(Math.abs(y(value)-baseline),1.5)}"/>`).join('')}</g>`;
    const path = values.map((value,index) => value === null ? '' :
      `${index > 0 && values[index - 1] !== null ? 'L' : 'M'} ${x(index)} ${y(value)}`).join(' ');
    return `<g class="assistant-chart-series-${order}">
      <path class="assistant-chart-line" d="${path}"/>
      ${values.map((value,index) => value === null ? '' :
        `<circle class="assistant-chart-dot" cx="${x(index)}" cy="${y(value)}" r="3.5"/>`).join('')}
    </g>`;
  }).join('');
  const descriptions = labels.map((label,index) => [label,...series.map(({label,values}) =>
    `${label} · ${values[index] === null ? 'Sin datos' : assistantChartNumber.format(values[index]) + (unit ? ' ' + unit : '')}`)].join(' | '));
  const captionLength = Math.min(10,Math.floor((step-2)/9));
  const slots = labels.map((label,index) => {
    const letters = Array.from(label);
    const caption = letters.length > captionLength ? letters.slice(0,captionLength-1).join('') + '…' : label;
    return `<g class="assistant-chart-target" role="img" tabindex="0" aria-label="${esc(descriptions[index])}"
      data-assistant-chart-value="${esc(descriptions[index])}">
      <rect x="${left+step*index}" y="${top-3}" width="${step}" height="${height-top-2}"/>
      <text x="${x(index)}" y="${bottom+21}" text-anchor="middle">${esc(caption)}</text>
    </g>`;
  }).join('');
  return `<figure class="assistant-chart">${heading}
    <ul class="assistant-chart-legend">${series.map((item,index) =>
      `<li class="assistant-chart-series-${index}"><span aria-hidden="true"></span>${esc(item.label)}</li>`).join('')}</ul>
    <div class="assistant-chart-plot"${labels.length > 5 ? ' data-scroll' : ''}>
      <svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="group" aria-label="${type === 'line' ? 'Gráfico de líneas' : 'Gráfico de barras'}">
        <g aria-hidden="true">${grid}${marks}</g>${slots}
      </svg>
    </div>
    <p class="assistant-chart-value" aria-hidden="true">${esc(descriptions[0])}</p>
  </figure>`;
}

function showAssistantChartValue(event) {
  const target = event.target.closest('[data-assistant-chart-value]');
  if (!target) return;
  const value = target.closest('.assistant-chart').querySelector('.assistant-chart-value');
  value.textContent = target.dataset.assistantChartValue;
}

function assistantPredictionMetadata(entries) {
  if (!entries?.length) return '';
  return entries.map(item => {
    const fields = [
      ['Modelo',item.model],['Versión',item.version],['Identificador',item.identifier],['Generado',item.generatedAt],
      ['Corte guardado',item.savedAsOf],['Corte de entrenamiento',item.trainedAsOf],
      ['Horizonte',item.horizon],['Cobertura',item.coverage],['Vigencia',item.validity],['Variables',item.variables],
    ];
    const metadata = fields.filter(([,value]) => typeof value === 'string' && value)
      .map(([label,value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('');
    return metadata ? `<dl class="assistant-prediction-metadata">${metadata}</dl>` : '';
  }).join('');
}

function assistantResearch(answer,showSourceLink,seenCharts) {
  const research = answer.research;
  if (!research) return '';
  const list = (items,className,title) => items?.length ? `<section class="${className}">
    <h4>${title}</h4><ul>${items.map(item => `<li>${esc(item)}</li>`).join('')}</ul></section>` : '';
  const mainRows = JSON.stringify(answer.rows);
  const evidence = research.evidence?.map(item => {
    const source = showSourceLink ? assistantSource(item) : '';
    const label = [item.id,item.tool?.replaceAll('_',' ')].filter(Boolean).join(' · ');
    const rows = item.rows?.values?.length && JSON.stringify(item.rows) !== mainRows;
    const chart = assistantChart(item.chart,seenCharts);
    return `<li class="assistant-research-card">
      <strong>${esc(label)}</strong>
      <p>${esc(item.summary)}</p>
      ${rows ? table(item.rows.headers,item.rows.values.map(row => row.map(esc))) : ''}
      ${chart ? `<details class="assistant-research-chart"><summary>Ver gráfico</summary>${chart}</details>` : ''}
      ${assistantPredictionMetadata(item.predictionMetadata)}
      ${item.asOf ? `<small class="assistant-meta">Corte ${esc(item.asOf.split('-').reverse().join('/'))}</small>` : ''}
      ${item.sources?.length ? `<small class="assistant-meta">Fuentes · ${item.sources.map(esc).join(', ')}</small>` : ''}
      ${list(item.limitations,'assistant-research-scope','Alcance de la evidencia')}
      ${source}
    </li>`;
  }).join('');
  const findings = list(research.findings,'assistant-research-findings','Hallazgos');
  const hypotheses = research.hypotheses?.length ? `<section class="assistant-research-hypotheses">
    <h4>Hipótesis por comprobar</h4>
    <ul>${research.hypotheses.map(item => `<li>
      <p>${esc(item.text)}${item.evidence?.length ? ` ${item.evidence.map(id => `[${esc(id)}]`).join(' ')}` : ''}</p>
      <p class="muted">Cómo comprobarla · ${esc(item.verification)}</p>
    </li>`).join('')}</ul></section>` : '';
  const recommendations = list(research.recommendations,'assistant-research-recommendations','Acciones sugeridas');
  const limitations = list(research.limitations,'assistant-research-limitations','Limitaciones');
  if (!research.partial && !findings && !hypotheses && !recommendations && !limitations && !evidence) return '';
  return `<div class="assistant-research-result">
    ${research.partial ? '<p class="assistant-research-partial">Investigación parcial</p>' : ''}
    ${findings}${hypotheses}${recommendations}${limitations}
    ${evidence ? `<details class="assistant-research-evidence"><summary>Evidencia consultada (${research.evidence.length})</summary>
      <ul class="assistant-research-cards">${evidence}</ul></details>` : ''}
  </div>`;
}

function assistantAnswer(answer,showSourceLink = true) {
  const trace = answer.research?.trace;
  const engine = {local:trace?.fallback ? 'Ollama · respaldo' : 'Interpretación con IA local',
    external:trace?.engine === 'gemini' ? 'Interpretación con Gemini' : 'Interpretación con OpenAI',
    explanation:'Definición del indicador'}[answer.mode];
  const details = [answer.asOf ? 'Corte ' + answer.asOf.split('-').reverse().join('/') : '',
    answer.layer === 'gold' ? 'Data Warehouse · Gold' : '',
    answer.source === 'synthetic' ? 'Datos sintéticos del piloto' : '', engine]
    .filter(Boolean);
  const rows = answer.rows?.values;
  const interpretation = answer.interpretation;
  const hasInterpretation = Boolean(interpretation?.length);
  const sourceLink = showSourceLink ? assistantSource(answer) : '';
  const evidence = hasInterpretation || details.length || answer.sources?.length;
  const seenCharts = new Set();
  const chart = assistantChart(answer.chart,seenCharts);
  return `<article class="assistant-answer" aria-label="Respuesta del asistente">
    <p>${esc(answer.text)}</p>
    ${chart}
    ${rows?.length ? table(answer.rows.headers,rows.map(row => row.map(esc))) : ''}
    ${assistantResearch(answer,showSourceLink,seenCharts)}
    ${sourceLink || evidence ? `<footer class="assistant-answer-footer">${sourceLink}
      ${evidence ? `<details class="assistant-answer-details${hasInterpretation ? ' assistant-interpretation' : ''}"${hasInterpretation && !rows?.length && answer.mode === 'guided' ? ' open' : ''}>
        <summary>${hasInterpretation ? 'Así interpreté tu consulta' : 'Datos de la consulta'}</summary>
        ${hasInterpretation ? interpretation.map(line => `<p>${esc(line)}</p>`).join('') : ''}
        ${details.length ? `<small class="assistant-meta">${details.map(esc).join(' · ')}</small>` : ''}
        ${answer.sources?.length ? `<small class="assistant-meta">Tablas consultadas · ${answer.sources.map(esc).join(', ')}</small>` : ''}
      </details>` : ''}</footer>` : ''}</article>`;
}

function assistantThread(state,archive = false) {
  const olderAction = archive ? 'assistant-audit-older' : 'assistant-older';
  const older = state.before ? `<button type="button" class="button link assistant-older" data-action="${olderAction}">Cargar mensajes anteriores</button>` : '';
  return older + state.messages.map(({ question, answer }) => `<div class="assistant-turn">
    <p class="assistant-question" aria-label="Pregunta">${esc(question)}</p>
    ${answer ? assistantAnswer(answer,!archive) : ''}</div>`).join('');
}

const historyDate = new Intl.DateTimeFormat('es-CO',{dateStyle:'medium',timeZone:'America/Bogota'});

function assistantHistoryList(state) {
  const history = state.overview.history;
  if (!history.length) return '<p class="muted">Aún no hay conversaciones guardadas.</p>';
  return history.map(({id,title,updatedAt}) => `<div class="assistant-history-row"><button type="button" class="assistant-history-item"
    data-action="assistant-open" data-id="${esc(id)}" title="${esc(title)}" ${id === state.id ? 'aria-current="true"' : ''}>
    <span>${esc(title)}</span><small>${esc(historyDate.format(new Date(updatedAt)))}</small></button>
    <button type="button" class="icon-button assistant-delete" data-action="assistant-delete" data-id="${esc(id)}"
      aria-label="Eliminar conversación ${esc(title)}" title="Eliminar conversación">${icon('trash',15)}</button></div>`).join('');
}

const featuredAssistantExamples = 3;
const assistantTitle = state => state.overview.history?.find(item => item.id === state.id)?.title
  || state.messages[0]?.question || 'Conversación';

function assistantPrompts(examples,state) {
  return examples.map(({label,question,prefix}) => screen.preview ? pill(label)
    : `<button type="button" class="assistant-prompt" data-action="assistant-example"
      data-question="${esc(question || prefix)}"${prefix ? ' data-prefix' : ''}${state.pending ? ' disabled' : ''}>${esc(label)}</button>`).join('');
}

function assistantReference({gold,stats,localConfigured}) {
  if (!gold?.datasets?.length && !stats) return '';
  return `<details class="assistant-reference">
    <summary class="button secondary">${icon('report',16)} Datos disponibles</summary>
    <div class="card assistant-popover" id="assistant-reference-panel">
      ${gold?.datasets?.length ? `<ul class="assistant-data-list">${gold.datasets.map(({label,measures}) => `<li><strong>${esc(label)}</strong>
        <p>${esc(measures.map(item => item.label).join(', '))}</p></li>`).join('')}</ul>` : ''}
      ${stats ? `<details class="assistant-diagnostics"><summary>Diagnóstico del asistente</summary>
        <p>${localConfigured ? 'Interpretación local configurada' : 'Consultas guiadas'}. ${esc(stats.requests)} consultas desde el inicio del servidor, ${esc(stats.localModel)} interpretadas por el modelo y ${esc(stats.errors)} errores. Tiempo promedio de ${esc(stats.averageMs)} ms.</p>
      </details>` : ''}
    </div>
  </details>`;
}

function assistantPage(state) {
  const {history,examples} = state.overview;
  const preview = Boolean(screen.preview);
  const actions = assistantReference(state.overview) + (preview ? '' : `<button type="button" class="button primary"
    data-action="reset-assistant">${icon('plus',16)} Nueva conversación</button>`);
  const hasHistory = Array.isArray(history);
  return `${heading('assistant',actions)}
    <div class="card assistant-layout${hasHistory ? ' has-history' : ''}">
      ${hasHistory ? `<aside class="assistant-history" aria-labelledby="assistant-history-title"${state.historyOpen ? '' : ' data-collapsed'}>
        <div class="assistant-history-head">
          <h2 id="assistant-history-title">Historial</h2>
          <button type="button" class="button secondary assistant-history-toggle" data-action="assistant-toggle-history"
            aria-expanded="${Boolean(state.historyOpen)}" aria-controls="assistant-history-list">${icon('audit',16)} Historial</button>
        </div>
        <div id="assistant-history-list">${assistantHistoryList(state)}</div>
      </aside>` : ''}
      <section class="assistant-workspace" aria-labelledby="assistant-conversation-title">
        <div class="assistant-conversation-head">
          <h2 id="assistant-conversation-title"></h2>
          <details class="assistant-examples" id="assistant-examples" hidden>
            <summary class="button secondary" id="assistant-example-label">Preguntas sugeridas</summary>
            <div class="card assistant-popover assistant-prompts" id="assistant-extra-prompts"></div>
          </details>
        </div>
        <div class="assistant-reading">
          <div class="assistant-welcome" id="assistant-welcome" hidden>
            <div class="assistant-welcome-content">
              <span class="assistant-welcome-icon">${icon('chat',23)}</span>
              <h3>${preview ? 'Consultas sugeridas' : '¿Qué quieres consultar?'}</h3>
              ${!preview && examples.length ? '<p>Escribe una pregunta o elige una sugerencia.</p>' : ''}
              <div class="assistant-prompts" id="assistant-featured-prompts"></div>
            </div>
          </div>
          <div id="assistant-thread" class="assistant-thread" role="log" aria-label="Mensajes de la conversación"></div>
        </div>
        ${preview ? '' : `<div class="assistant-compose">
          <p id="assistant-status" role="status" class="muted" aria-atomic="true">${esc(state.status)}</p>
          <form id="assistant-form">
            <textarea name="message" aria-label="Tu pregunta" rows="2" maxlength="700" required placeholder="Escribe tu pregunta…"></textarea>
            <div class="assistant-compose-actions"${state.controller ? ' data-running' : ''}>
              <button type="submit" class="button primary"${state.pending ? ' disabled' : ''}>Enviar</button>
              <button type="submit" class="button secondary" id="assistant-research"
                title="Dedicar más tiempo a buscar y contrastar evidencia"${state.pending ? ' disabled' : ''}>Investigar</button>
              <button type="button" class="button secondary" id="assistant-cancel-research"
                data-action="assistant-cancel-research"${state.controller ? '' : ' hidden'}>Cancelar</button>
            </div>
          </form>
        </div>`}
      </section>
    </div>`;
}

function setAssistantConversation(state,history) {
  state.id = history?.conversation.id ?? null;
  state.version = history?.conversation.version ?? 0;
  state.messages = history?.messages ?? [];
  state.context = state.messages.at(-1)?.answer.context ?? null;
  state.before = history?.before ?? null;
  state.retry = null;
  state.status = '';
}

const assistantConversationPath = id => 'assistant/conversations/' + encodeURIComponent(id);
const assistantAuditPath = id => 'assistant-audit' + (id ? '/' + encodeURIComponent(id) : '');
const assistantVisible = state => screen.route === 'assistant' && screen.assistant === state;

function renderAssistantHistory(state) {
  const history = document.getElementById('assistant-history-list');
  if (history) history.innerHTML = assistantHistoryList(state);
}

function removeFromAssistantHistory(state,id) {
  state.overview.history = state.overview.history.filter(item => item.id !== id);
  const wasOpen = state.id === id;
  if (wasOpen) setAssistantConversation(state,null);
  if (!assistantVisible(state)) return;
  renderAssistantHistory(state);
  if (wasOpen) renderAssistantThread(state);
  document.getElementById('assistant-form')?.elements.message.focus();
}

function renderAssistantThread(state,keepPosition = false) {
  if (!assistantVisible(state)) return;
  const thread = document.getElementById('assistant-thread');
  if (!thread) return;
  const title = document.getElementById('assistant-conversation-title');
  const label = assistantTitle(state);
  title.textContent = label;
  title.title = label;
  const active = state.messages.length > 0;
  const welcome = document.getElementById('assistant-welcome');
  const examples = document.getElementById('assistant-examples');
  if (examples.dataset.active !== String(active)) {
    examples.dataset.active = String(active);
    welcome.hidden = active;
    const all = state.overview.examples;
    document.getElementById('assistant-featured-prompts').innerHTML = active ? '' : assistantPrompts(all.slice(0,featuredAssistantExamples),state);
    const extra = active ? all : all.slice(featuredAssistantExamples);
    examples.hidden = !extra.length;
    examples.open = false;
    document.getElementById('assistant-example-label').textContent = active ? 'Preguntas sugeridas' : 'Más ejemplos';
    document.getElementById('assistant-extra-prompts').innerHTML = assistantPrompts(extra,state);
  }
  const previousHeight = thread.scrollHeight;
  const previousTop = thread.scrollTop;
  thread.innerHTML = assistantThread(state);
  const latest = thread.lastElementChild;
  if (keepPosition) thread.scrollTop = previousTop + thread.scrollHeight - previousHeight;
  else if (latest) thread.scrollTop += latest.getBoundingClientRect().top - thread.getBoundingClientRect().top - 12;
}

function assistantStatus(state,status) {
  state.status = status;
  const statusLine = assistantVisible(state) && document.getElementById('assistant-status');
  if (statusLine && statusLine.textContent !== status) statusLine.textContent = status;
}

function assistantBusy(state,status) {
  state.pending = Boolean(status);
  assistantStatus(state,status);
  if (!assistantVisible(state)) return;
  const cancel = document.getElementById('assistant-cancel-research');
  if (cancel) {
    cancel.hidden = !state.controller;
    cancel.parentElement.toggleAttribute('data-running',Boolean(state.controller));
  }
  for (const button of app.querySelectorAll('#assistant-form button[type="submit"],[data-action="assistant-open"],[data-action="assistant-delete"],[data-action="reset-assistant"],[data-action="assistant-older"],[data-action="assistant-example"]')) {
    button.disabled = state.pending;
  }
}

async function openAssistantConversation(id,older = false) {
  const state = screen.assistant;
  if (state.pending || (older ? !state.before : id === state.id)) return;
  assistantBusy(state,'Cargando la conversación…');
  try {
    const history = await api(assistantConversationPath(id) + (older ? '?before=' + state.before : ''));
    if (screen.assistant !== state) return;
    if (older) {
      state.messages = [...history.messages,...state.messages];
      state.before = history.before;
      renderAssistantThread(state,true);
    } else {
      setAssistantConversation(state,history);
      state.historyOpen = false;
      if (!assistantVisible(state)) return;
      app.innerHTML = assistantPage(state);
      renderAssistantThread(state);
      document.getElementById('assistant-form').elements.message.focus();
    }
  } catch (error) {
    if (error.status === 404 && screen.assistant === state) removeFromAssistantHistory(state,id);
    throw error;
  } finally { assistantBusy(state,''); }
}

async function assistantTurn(path,payload,signal,onProgress) {
  const format = 'application/x-ndjson';
  const response = await fetch(`/api/${path}`,{
    method:'POST',headers:{'Content-Type':'application/json',Accept:format},body:JSON.stringify(payload),signal,
  });
  if (!response.ok || response.headers.get('Content-Type')?.split(';')[0].trim() !== format) {
    return readResponse(response);
  }
  const incomplete = 'La respuesta se interrumpió. Puedes volver a enviar la pregunta.';
  if (!response.body) throw new Error(incomplete);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  try {
    for (;;) {
      const {done,value} = await reader.read();
      pending += decoder.decode(value,{stream:!done});
      const lines = pending.split('\n');
      pending = done ? '' : lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        let event;
        try { event = JSON.parse(line); }
        catch { throw new Error(incomplete); }
        if (event?.type === 'result' && event.result) return event.result;
        if (event?.type === 'progress' && typeof event.message === 'string' && event.message.trim()) onProgress(event.message);
        if (event?.type === 'error') {
          if (event.status === 401 && screen.user) showSession({user:null,setupRequired:false});
          if (event.status === 403 && screen.user) refreshPermissions().catch(() => {});
          throw Object.assign(new Error(event.message || 'No se pudo completar la consulta.'),{status:event.status});
        }
      }
      if (done || pending.length > 1_048_576) throw new Error(incomplete);
    }
  } finally {
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function askAssistant(form,research = false) {
  const state = screen.assistant;
  const input = form.elements.message;
  const question = input.value.trim();
  if (!question || state.pending) return;
  const persisted = Array.isArray(state.overview.history);
  const version = state.version;
  const entry = { question, answer:null };
  const controller = new AbortController();
  state.controller = controller;
  const turnRequest = async (path,payload) => {
    const answer = await assistantTurn(path,{...payload,...(research ? {research:true} : {})},controller.signal,
      message => assistantStatus(state,message));
    controller.signal.throwIfAborted();
    return answer;
  };
  state.messages = [...state.messages,entry];
  input.value = '';
  renderAssistantThread(state);
  assistantBusy(state,'Enviando la consulta…');
  let cancelled = false;
  try {
    if (persisted) {
      state.id ??= crypto.randomUUID();
      if (state.retry?.question !== question || state.retry.research !== research) {
        state.retry = {question,research,requestId:crypto.randomUUID()};
      }
      const { conversation,turn } = await turnRequest(assistantConversationPath(state.id),{message:question,version,requestId:state.retry.requestId});
      if (turn.sequence !== version + 1 || conversation.version !== turn.sequence) {
        setAssistantConversation(state,await api(assistantConversationPath(state.id)));
      } else {
        Object.assign(entry,turn);
        state.version = conversation.version;
        state.context = turn.answer.context;
      }
      state.retry = null;
      state.overview.history = [conversation,...state.overview.history.filter(item => item.id !== conversation.id)];
    } else {
      const answer = await turnRequest('assistant',{message:question,context:state.context});
      entry.answer = answer;
      state.context = answer.context;
      state.messages = state.messages.slice(-12);
    }
  } catch (error) {
    cancelled = controller.signal.aborted;
    state.messages = state.messages.filter(item => item !== entry);
    if (!cancelled && persisted && error.status === 404) {
      removeFromAssistantHistory(state,state.id);
    } else if (!cancelled && persisted && error.status === 409) {
      state.retry = null;
      const latest = await api(assistantConversationPath(state.id)).catch(() => null);
      if (latest) {
        setAssistantConversation(state,latest);
        state.overview.history = [latest.conversation,...state.overview.history.filter(item => item.id !== state.id)];
      }
    }
    const currentInput = assistantVisible(state) && document.getElementById('assistant-form')?.elements.message;
    if (currentInput && !currentInput.value) currentInput.value = question;
    if (cancelled && currentInput) currentInput.focus({preventScroll:true});
    if (!cancelled && assistantVisible(state)) toast(error.message);
  } finally {
    state.controller = null;
    if (assistantVisible(state)) renderAssistantHistory(state);
    renderAssistantThread(state);
    assistantBusy(state,'');
    if (cancelled) assistantStatus(state,'Consulta cancelada.');
  }
}

const auditChatStates = { all:'Todas',active:'En el historial',deleted:'Eliminadas' };
const auditChatDate = new Intl.DateTimeFormat('es-CO',{dateStyle:'short',timeStyle:'short',timeZone:'America/Bogota'});
const auditTimestamp = value => value ? auditChatDate.format(new Date(value)) : '—';
const auditChatStatus = chat => chat.deletedAt ? pill('Eliminada','danger') : pill('En el historial');

function auditChatParams(status,page,order = []) {
  const params = new URLSearchParams({status,page});
  for (const {column,direction} of order) {
    params.append('sort',column);
    params.append('direction',direction);
  }
  return params;
}

function getAuditChatOrder(params) {
  const columns = params.getAll('sort'), directions = params.getAll('direction');
  if (columns.length !== directions.length || new Set(columns).size !== columns.length
      || columns.some(value => !/^[0-5]$/.test(value)) || directions.some(value => !['asc','desc'].includes(value))) return [];
  return columns.map((column,index) => ({column:Number(column),direction:directions[index]}));
}

function auditChatLink(status,page = 1,id,order) {
  const params = auditChatParams(status,page,order);
  if (id) params.set('id',id);
  return '#assistant-audit?' + params;
}

function assistantAuditPage(status,result,sort) {
  const { conversations,page,hasMore } = result;
  const {order} = sort;
  const filters = Object.entries(auditChatStates).map(([value,label]) => `<a class="button ${value === status ? 'primary' : 'secondary'}"
    href="${esc(auditChatLink(value,1,undefined,order))}" ${value === status ? 'aria-current="page"' : ''}>${label}</a>`).join('');
  const rows = conversations.map(chat => [
    `<a class="table-button audit-chat-link" href="${esc(auditChatLink(status,page,chat.id,order))}">${esc(chat.title)}</a>`,
    auditChatStatus(chat),esc(`${chat.displayName} (@${chat.username})`),esc(chat.roleName),
    esc(auditTimestamp(chat.updatedAt)),esc(auditTimestamp(chat.deletedAt)),
  ]);
  return `${heading('assistant-audit')}<section class="card panel">
    <nav class="page-actions toolbar" aria-label="Estado de las conversaciones">${filters}</nav>
    ${table(['Conversación','Estado','Usuario','Rol al iniciar','Último mensaje','Eliminación'],rows,{scope:'assistant-audit',sort})}
    ${page > 1 || hasMore ? `<nav class="pagination" aria-label="Páginas de auditoría">
      ${page > 1 ? `<a class="button secondary" href="${esc(auditChatLink(status,page - 1,undefined,order))}">Anterior</a>` : '<span></span>'}
      <span>Página ${page}</span>${hasMore ? `<a class="button secondary" href="${esc(auditChatLink(status,page + 1,undefined,order))}">Siguiente</a>` : '<span></span>'}
    </nav>` : ''}</section>`;
}

function assistantAuditDetail(status,page,state,order) {
  const chat = state.conversation;
  const metadata = [
    ['Usuario',`${chat.displayName} (@${chat.username})`],['Rol al iniciar',chat.roleName],
    ['Creación',auditTimestamp(chat.createdAt)],['Último mensaje',auditTimestamp(chat.updatedAt)],
    ...(chat.deletedAt ? [['Eliminación',auditTimestamp(chat.deletedAt)],['Eliminada por',`@${chat.deletedBy}`]] : []),
  ].map(([label,value]) => `<div class="detail-tile"><small>${label}</small><strong>${esc(value)}</strong></div>`).join('');
  return `${heading('assistant-audit',`<a class="button secondary" href="${esc(auditChatLink(status,page,undefined,order))}">Volver a la lista</a>`)}
    <section class="card panel assistant-audit-detail"><div class="page-actions"><h2>${esc(chat.title)}</h2>${auditChatStatus(chat)}</div>
      <div class="details-grid">${metadata}</div>
      <div id="assistant-audit-thread" class="assistant-thread" aria-label="Mensajes de la conversación">${assistantThread(state,true)}</div>
    </section>`;
}

async function loadOlderAuditMessages(button) {
  const state = screen.assistantAudit;
  if (!state?.before) return;
  button.disabled = true;
  try {
    const older = await api(assistantAuditPath(state.conversation.id) + '?before=' + state.before);
    if (screen.route !== 'assistant-audit' || screen.assistantAudit !== state || !button.isConnected) return;
    state.messages = [...older.messages,...state.messages];
    state.before = older.before;
    const thread = document.getElementById('assistant-audit-thread');
    const previous = thread.scrollHeight - thread.scrollTop;
    thread.innerHTML = assistantThread(state,true);
    thread.scrollTop = thread.scrollHeight - previous;
  } finally { button.disabled = false; }
}

function displayed(row, key) {
  const name = esc(row.name), id = esc(row.id);
  const prod = esc(product(row.productId)?.name || row.productId);
  const buyer = esc(client(row.clientId)?.name || row.clientId);
  const edit = canWrite(key) ? dataButton('edit',row.id,'Editar') : '';
  const availability = pill(activeLabel(row),row.active === false ? 'attention' : '');
  if (key === 'clients') {
    const history = canRead('sales');
    return [(history ? dataButton('detail',row.id,row.name) : `<strong>${name}</strong>`)+`<small>${id}</small>`,
      esc(row.segment || '—'),esc(row.city || '—'),...(history ? [esc(shortDate(row.lastPurchase)),
        pill(classification[row.classification] || 'Sin historial',row.classification === 'cold' ? 'attention' : '')] : []),availability,edit];
  }
  if (key === 'products' || key === 'stock') {
    const remove = canRemove(key) ? dataButton('remove',row.id,'Eliminar') : '';
    const actions = `<div class="row-actions">${edit}${remove}</div>`;
    if (key === 'products') return [`<strong>${name}</strong><small>${id}</small>`,esc(row.category || '—'),esc(row.unit),availability,actions];
    return [esc(shortDate(row.date)),prod,`${esc(stockQuantity.format(row.quantity))} ${esc(product(row.productId)?.unit)}`,actions];
  }
  if (key === 'suppliers') {
    const purchases = canRead('purchases') ? drillLink('Ver compras','purchases',{supplierId:row.id,supplier:row.name}) : '';
    const remove = canRemove(key) ? dataButton('remove',row.id,'Eliminar') : '';
    const actions = purchases + edit + remove;
    return [`<strong>${name}</strong>`,id,actions ? `<div class="row-actions">${actions}</div>` : '—'];
  }
  if (key === 'sales' || key === 'purchases') {
    const rate = row.currency === 'USD' && canRead('rates') && row.rate != null
      ? `<small>TRM ${esc(number(row.rate,6))} · ${row.rateSource === 'manual-test' ? 'Manual de prueba' : 'Simulada'}</small>` : '';
    const initial = `${esc(row.currency)} ${esc(number(row.unitPrice))}${rate}`;
    const supplier = row.supplierId && !row.supplierArchived
      ? drillLink(row.supplier || row.supplierId,'suppliers',{id:row.supplierId})
      : esc(row.supplier || '—') + (row.supplierArchived ? '<small>Proveedor eliminado</small>' : '');
    return [esc(shortDate(row.date)),key === 'sales' ? buyer : supplier,prod,esc(number(row.quantity)),initial,esc(cop(row.amountCop)),pill(statuses[row.status],row.status === 'voided' ? 'danger' : ''),edit];
  }
  if (key === 'suggestions') {
    const status = row.status === 'confirmed' ? 'Confirmada' : statuses[row.status];
    const stockStatus = stockLabels[row.stockStatus] || 'Sin registro';
    const decision = row.status === 'suggested' && canWrite(key) ? dataButton('suggestion',row.id,'Revisar') : pill(status);
    return [buyer,prod,esc(number(row.quantity)),esc(shortDate(row.expectedDate)),pill(stockStatus,row.stockStatus === 'insufficient' ? 'attention' : '') + (row.stock == null ? '' : `<small>Saldo: ${esc(stockQuantity.format(row.stock))}</small>`),esc(row.reason),decision];
  }
  if (key === 'follow-up') return [client(row.clientId) ? dataButton('detail',row.clientId,client(row.clientId).name) : buyer,esc(shortDate(row.lastPurchase)),esc(row.daysSince ?? '—'),esc(row.reason)];
  if (key === 'users') {
    const preview = canWrite(key) && row.active && row.id !== screen.user.id ? dataButton('preview-user',row.id,'Ver como usuario') : '';
    return [esc(row.displayName),esc(row.username),esc(userRoleLabel(row)),
      availability,`<div class="row-actions">${edit}${preview}</div>`];
  }
  if (key === 'audit') return [esc(new Date(row.date).toLocaleString('es-CO')),esc(labels[row.resource] || row.resource),esc(auditActionLabel(row)),esc(row.actor || '—'),esc(row.recordId)];
  return [];
}
const headers = {
  clients:['Cliente','Sector','Ciudad','Última compra','Clasificación','Estado','Acción'],
  products:['Producto','Categoría','Unidad','Estado','Acciones'],
  suppliers:['Proveedor','Código','Acciones'],
  sales:['Fecha','Cliente','Producto','Cantidad','Valor unitario','Total COP','Estado','Acción'],
  purchases:['Fecha','Proveedor','Producto','Cantidad','Valor unitario','Total COP','Estado','Acción'],
  stock:['Fecha','Producto','Cantidad contada','Acciones'],
  suggestions:['Cliente','Producto','Cantidad sugerida','Fecha esperada','Existencias','Fundamento','Estado'],
  'follow-up':['Cliente','Última compra','Días sin comprar','Motivo'],
  audit:['Fecha','Módulo','Acción','Usuario','Registro'],
  users:['Nombre','Usuario','Rol','Estado','Acción'],
};

const activeLabel = row => row.active === false ? 'Inactivo' : 'Activo';
const userRoleLabel = row => screen.roles?.roles.find(role => role.id === row.role)?.name ?? roleNames[row.role];
const auditActionLabel = row => ({create:'Creación',update:'Actualización',delete:'Eliminación',confirmed:'Confirmación',dismissed:'Descarte'}[row.action] || row.action);
const clientLabel = row => client(row.clientId)?.name ?? row.clientId;
const productLabel = row => product(row.productId)?.name ?? row.productId;
const numericSort = value => value == null || value === '' ? null : Number(value);
const statusLabel = row => statuses[row.status];
const transactionSortKeys = ['date',clientLabel,productLabel,row => numericSort(row.quantity),row => numericSort(row.unitPrice),
  row => numericSort(row.amountCop),statusLabel];
const resourceSortKeys = {
  clients:['name','segment','city','lastPurchase',row => classification[row.classification] || 'Sin historial',activeLabel],
  products:['name','category','unit',activeLabel],
  suppliers:['name','id'],
  sales:transactionSortKeys,
  purchases:['date','supplier',...transactionSortKeys.slice(2)],
  stock:['date',productLabel,row => numericSort(row.quantity)],
  suggestions:[clientLabel,productLabel,row => numericSort(row.quantity),'expectedDate',row => stockLabels[row.stockStatus],
    'reason',statusLabel],
  'follow-up':[clientLabel,'lastPurchase',row => numericSort(row.daysSince),'reason'],
  audit:['date',row => labels[row.resource] || row.resource,auditActionLabel,'actor','recordId'],
  users:['displayName','username',userRoleLabel,activeLabel],
};
const inventorySortKeys = [row => row.name ?? row.productId,'unit',row => numericSort(row.quantity),
  row => row.quantity == null ? null : Math.max(0,Number(row.quantity)),
  row => row.quantity == null ? null : Math.max(0,-Number(row.quantity)), 'baseDate'];
const customerPurchaseSortKeys = ['date',productLabel,row => numericSort(row.quantity),statusLabel,row => numericSort(row.amountCop)];

function orderByColumns(rows,order = [],keys) {
  return orderTableRows(rows,order,(row,column) => {
    const selector = keys[column];
    return typeof selector === 'function' ? selector(row) : row[selector];
  });
}

const drillFields = {
  clients:['id','active','classification','bought'], products:['id','active','coverage'], suppliers:['id'],
  sales:['id','status','city','clientId','productId','currency'], purchases:['status','supplier','supplierId','productId','currency'],
  stock:['productId','coverage'], suggestions:['stockStatus','status'], 'follow-up':[],
};

function validCutoff(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= firstDate && value <= lastDate
    && Number.isFinite(civil(value).valueOf()) && civil(value).toISOString().slice(0,10) === value;
}

function getDrilldown(route,params) {
  if (!Object.hasOwn(drillFields,route) || !params.size) return null;
  const fields = [...drillFields[route],'asOf','from','origin','originAsOf','originFrom','originCurrency','area'];
  const detail = Object.fromEntries(fields.flatMap(field => {
    const value = params.get(field);
    return value && value.length <= 140 ? [[field,value]] : [];
  }));
  if (!Object.keys(detail).length) return null;
  if ((detail.asOf && !validCutoff(detail.asOf)) || (detail.from && !validCutoff(detail.from)) || (detail.from && detail.asOf && detail.from > detail.asOf)) {
    detail.error = 'El enlace contiene un periodo de consulta inválido.';
  }
  if (((detail.city || detail.clientId) && !canRead('clients')) || ((detail.bought || detail.classification) && !canRead('sales'))
      || (detail.coverage && (!canRead('stock') || (route === 'products' && !canRead('products'))))) {
    detail.error = 'Tu rol no tiene acceso al detalle solicitado.';
  }
  if (!['inicio','reports'].includes(detail.origin) || !canRead(detail.origin)) delete detail.origin;
  if (!validCutoff(detail.originAsOf)) delete detail.originAsOf;
  if (!detail.origin || !detail.originAsOf || !validCutoff(detail.originFrom) || detail.originFrom > detail.originAsOf) delete detail.originFrom;
  if (!detail.origin || detail.originCurrency !== 'USD') delete detail.originCurrency;
  if (!Object.hasOwn(reportAreaNames,detail.area)) delete detail.area;
  return detail;
}

function drilledDataset(key,rows,related,detail,asOf) {
  if (!detail) return rows;
  const inPeriod = row => (!detail.from || row.date >= detail.from) && (!asOf || row.date <= asOf);
  if (key === 'clients' && detail.bought === '1') {
    const buyers = new Set(related.filter(row => row.status === 'confirmed' && inPeriod(row)).map(row => row.clientId));
    return rows.filter(row => buyers.has(row.id));
  }
  if (key === 'products' && detail.coverage === 'missing') {
    const missing = new Set(related.balances.filter(row => row.active && row.quantity === null).map(row => row.productId));
    return rows.filter(row => missing.has(row.id));
  }
  const dated = ['sales','purchases','stock'].includes(key);
  const byCity = detail.city ? new Set(screen.clients.filter(row => (row.city?.trim() || 'Sin ciudad registrada') === detail.city).map(row => row.id)) : null;
  return rows.filter(row => (!dated || inPeriod(row)) && (!detail.id || row.id === detail.id)
    && (detail.active !== '1' || row.active !== false) && (!detail.classification || row.classification === detail.classification)
    && (!detail.status || row.status === detail.status) && (!detail.currency || (row.currency || 'Sin moneda registrada') === detail.currency)
    && (detail.supplierId ? row.supplierId === detail.supplierId
      : !detail.supplier || (row.supplier?.trim() || 'Sin proveedor registrado') === detail.supplier)
    && (!detail.clientId || row.clientId === detail.clientId) && (!detail.productId || row.productId === detail.productId)
    && (!detail.stockStatus || row.stockStatus === detail.stockStatus) && (!byCity || byCity.has(row.clientId)));
}

function drilldownHeader(key,detail) {
  if (!detail) return {back:'',labels:''};
  const back = detail.origin ? `<a class="button secondary" href="${esc(routeHref(detail.origin,{asOf:detail.originAsOf,from:detail.originFrom,
    displayCurrency:detail.originCurrency,area:detail.area}))}">${detail.origin === 'reports' ? 'Volver a Informes' : 'Volver al panel'}</a>` : '';
  const bounds = detail.from && detail.asOf ? `Del ${shortDate(detail.from)} al ${shortDate(detail.asOf)}` : detail.asOf ? `Corte ${shortDate(detail.asOf)}` : '';
  const coverage = {observed:'Productos activos con saldo calculado',zero:'Productos activos con saldo en cero',available:'Productos activos con saldo positivo',shortage:'Productos activos con faltante',missing:'Productos sin datos de inventario'};
  const tags = [bounds, detail.id, detail.city, detail.supplier, detail.currency,
    detail.clientId && (client(detail.clientId)?.name ?? detail.clientId), detail.productId && (product(detail.productId)?.name ?? detail.productId),
    statuses[detail.status],classification[detail.classification],stockLabels[detail.stockStatus],coverage[detail.coverage],
    detail.bought === '1' && 'Clientes compradores',detail.active === '1' && 'Catálogo activo',
  ].filter(Boolean);
  const labels = tags.length ? `<div class="drill-filters" aria-label="Filtros del detalle">${tags.map(tag => pill(tag)).join('')}
    <a class="drill-link" href="${esc(routeHref(key))}">Quitar filtros del enlace</a></div>` : '';
  return {back,labels};
}

const inventoryStates = {shortage:'Con faltante',available:'Con saldo disponible',zero:'Saldo en cero',missing:'Sin datos'};
const searchText = value => String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLocaleLowerCase('es');
const matchesSearch = (query,values) => !query || values.some(value => searchText(value).includes(query));
const supplierFilterKey = row => row.supplierId ? `id:${row.supplierId}` : `nombre:${row.supplier?.trim() ?? ''}`;
const supplierFilterLabel = row => {
  const name = row.supplier?.trim() || row.supplierId || 'Sin proveedor registrado';
  return row.supplierArchived ? `${name} (${row.supplierId}, eliminado)` : name;
};

function filterChoices(rows, key, label = key) {
  const values = new Map();
  for (const row of rows) {
    const value = key(row);
    if (value && !values.has(value)) values.set(value,label(row));
  }
  return [...values].sort(([,a],[,b]) => a.localeCompare(b,'es'));
}

function operationFilterFields(key) {
  const rows = screen.dataset;
  const catalog = (name,label,placeholder) => [name,label,placeholder,filterChoices(rows,row => row[name])];
  const availability = ['active','Estado','Todos los estados',[['yes','Activo'],['no','Inactivo']]];
  const productFilter = data => ['productId','Producto','Todos los productos',
    filterChoices(data,row => row.productId,row => product(row.productId)?.name ?? row.name ?? row.productId)];

  if (key === 'clients') return [
    availability,catalog('city','Ciudad','Todas las ciudades'),catalog('segment','Sector','Todos los sectores'),
    ...(canRead('sales') ? [['classification','Clasificación','Todas las clasificaciones',Object.entries(classification)]] : []),
  ];
  if (key === 'products') return [availability,catalog('category','Categoría','Todas las categorías'),catalog('unit','Unidad','Todas las unidades')];
  if (key === 'suppliers') return [catalog('id','Código de proveedor','Todos los códigos')];
  if (key === 'stock') return [
    productFilter(screen.inventory.balances),['balance','Estado del saldo','Todos los saldos',Object.entries(inventoryStates)],
  ];

  const filters = [
    ['status','Estado','Todos los estados',[['confirmed','Confirmada'],['voided','Anulada']]],
    ['currency','Moneda','Todas las monedas',[['COP','COP'],['USD','USD']]],
  ];
  if (key === 'sales' && canRead('clients')) filters.push(['clientId','Cliente','Todos los clientes',
    filterChoices(rows,row => row.clientId,row => client(row.clientId)?.name ?? row.clientId)]);
  if (key === 'purchases') filters.push(['supplier','Proveedor','Todos los proveedores',
    filterChoices(rows,supplierFilterKey,supplierFilterLabel)]);
  if (canRead('products')) filters.push(productFilter(rows));
  return filters;
}

function operationFilterPanel(key) {
  const filters = screen.operationFilters;
  const choices = operationFilterFields(key).map(([name,label,placeholder,list]) => {
    if (filters[name] && !list.some(([value]) => value === filters[name])) delete filters[name];
    return field(name,label,{list,placeholder,required:false});
  }).join('');
  const searchLabel = { suppliers:'Buscar por nombre', sales:'Buscar venta', purchases:'Buscar compra' }[key] ?? 'Buscar por nombre o código';
  const dates = operationDateFilters.has(key) ? [[ 'from','Desde' ],[ 'asOf','Hasta' ]].map(([name,label]) =>
    field(name,`${label}${key === 'stock' ? ' conteos' : ''} (DD/MM/AAAA)`,{
      required:false,maxlength:10,
    })).join('') : '';
  return `<section class="card operation-filter-panel" id="operation-filter-panel" aria-labelledby="operation-filter-title" hidden>
    <div class="operation-filter-heading">
      <h2 id="operation-filter-title">Filtros de ${esc(labels[key].toLocaleLowerCase('es'))}</h2>
      <button type="button" class="icon-button" aria-label="Cerrar filtros" data-action="close-operation-filters">×</button>
    </div>
    <form id="operation-filters">
      <div class="operation-filter-grid">
        <label class="field">${searchLabel}<input name="search" type="search" autocomplete="off"></label>
        ${choices}${dates}
      </div>
      <p id="operation-filter-message" class="form-error" role="alert"></p>
      <div class="row-actions operation-filter-actions">
        <button type="button" class="button secondary" data-action="clear-operation-filters">Limpiar campos</button>
        <button type="submit" class="button primary">Aplicar filtros</button>
      </div>
    </form>
  </section>`;
}

function matchesOperationFilters(row) {
  const {active,supplier,from,asOf,balance,...fields} = screen.operationFilters;
  return (!active || (row.active !== false) === (active === 'yes'))
    && (!supplier || supplierFilterKey(row) === supplier)
    && (!from || row.date >= from) && (!asOf || row.date <= asOf)
    && Object.entries(fields).every(([name,value]) => row[name] === value);
}

function inventoryState(quantity) {
  if (quantity === null) return 'missing';
  const sign = Math.sign(Number(quantity));
  return sign < 0 ? 'shortage' : sign > 0 ? 'available' : 'zero';
}

function renderInventory(query) {
  const detail = screen.drilldown;
  const {productId,balance} = screen.operationFilters;
  const balances = screen.inventory.balances.filter(row => {
    if (detail?.productId && detail.productId !== row.productId) return false;
    if (detail?.coverage && (!row.active || (detail.coverage === 'observed' ? row.quantity === null : inventoryState(row.quantity) !== detail.coverage))) return false;
    if (productId && productId !== row.productId) return false;
    if (balance && inventoryState(row.quantity) !== balance) return false;
    return matchesSearch(query,[row.name,row.productId]);
  });
  const sort = screen.tableSorts.inventory;
  const rows = orderByColumns(balances,sort?.order,inventorySortKeys).map(row => {
    const state = inventoryState(row.quantity);
    const base = row.baseDate ? `Conteo del ${shortDate(row.baseDate)}: ${stockQuantity.format(row.baseQuantity)}`
      : row.quantity === null ? '—' : 'Desde el primer movimiento';
    const name = row.name ?? row.productId;
    const link = canRead('products') ? drillLink(name,'products',{id:row.productId,asOf:screen.inventory.asOf}) : esc(name);
    return [
      `${link}${row.name ? `<small>${esc(row.productId)}</small>` : ''}${row.active ? '' : `<small>Inactivo</small>`}`,
      esc(row.unit || '—'),
      state === 'missing' ? pill('Sin datos') : pill(stockQuantity.format(row.quantity),state === 'shortage' ? 'danger' : ''),
      state === 'missing' ? '—' : stockQuantity.format(state === 'available' ? row.quantity : '0'),
      state === 'missing' ? '—' : stockQuantity.format(state === 'shortage' ? row.quantity.slice(1) : '0'),
      esc(base),
    ];
  });
  document.getElementById('inventory-results').innerHTML = table(['Producto','Unidad','Saldo','Disponible','Faltante','Base del cálculo'],rows,{scope:'inventory',sort});
  return rows.length;
}

function renderRows() {
  const target = document.getElementById('results');
  if (!target) return;
  const query = searchText(screen.search.trim());
  const operation = operationModules.has(screen.route);
  const inventory = screen.route === 'stock' ? renderInventory(query) : null;
  const dataset = screen.dataset.filter(row => (!operation || matchesOperationFilters(row)) && matchesSearch(query,[
    row.id,row.name,row.displayName,row.username,row.actor,row.date,row.reason,row.city,row.segment,row.category,row.supplier,
    row.clientId,row.productId,row.supplierId,client(row.clientId)?.name,product(row.productId)?.name,
  ]));
  if (operation) {
    const count = `${number(dataset.length,0)} ${dataset.length === 1 ? 'registro' : 'registros'}`;
    document.getElementById('operation-filter-count').textContent = inventory === null ? count
      : `${number(inventory,0)} ${inventory === 1 ? 'producto' : 'productos'} · ${number(dataset.length,0)} ${dataset.length === 1 ? 'conteo' : 'conteos'}`;
    const applied = Object.keys(screen.operationFilters).length + Number(Boolean(screen.search));
    document.getElementById('operation-filter-label').textContent = applied ? `Filtros (${applied})` : 'Filtros';
  }
  const limit = 12;
  const pageCount = Math.ceil(dataset.length / limit);
  screen.page = Math.min(screen.page, Math.max(0,pageCount-1));
  const route = screen.route;
  const visible = (_,index) => route !== 'clients' || canRead('sales') || ![3,4].includes(index);
  const columns = headers[route].filter(visible);
  const keys = resourceSortKeys[route].filter(visible);
  const sort = screen.tableSorts.records;
  const rows = orderByColumns(dataset,sort?.order,keys).slice(screen.page*limit,(screen.page+1)*limit);
  target.innerHTML = table(columns,rows.map(row => displayed(row,route)),{scope:'records',sort,actions:keys.length})+
    (dataset.length > limit ? `<div class="pagination"><span>Página ${screen.page+1} de ${pageCount} · ${dataset.length} registros</span><div class="row-actions"><button type="button" class="button secondary" data-action="prev" ${screen.page === 0 ? 'disabled' : ''}>Anterior</button><button type="button" class="button secondary" data-action="next" ${screen.page+1 >= pageCount ? 'disabled' : ''}>Siguiente</button></div></div>` : '');
}
function resourcePage(key) {
  const create = singular[key] && canWrite(key) ? `<button type="button" class="button primary" data-action="new" data-id="${key}">${icon('plus')} ${['sales','purchases'].includes(key) ? 'Nueva' : 'Nuevo'} ${singular[key]}</button>` : '';
  const guidance = key === 'suggestions' ? `<p class="muted">La decisión se guarda aquí. Registra manualmente el pedido aceptado en la plataforma empresarial.</p>` : '';
  const detail = drilldownHeader(key,screen.drilldown);
  const operation = operationModules.has(key);
  const filterButton = operation ? `<button type="button" class="button secondary" data-action="toggle-operation-filters" aria-expanded="false" aria-controls="operation-filter-panel">
    ${icon('settings')}<span id="operation-filter-label">Filtros</span></button>` : '';
  const title = heading(key,detail.back + filterButton + create);
  const filters = operation ? `<div class="operation-filter-anchor">${operationFilterPanel(key)}</div>
    <p id="operation-filter-count" class="muted operation-result-count" role="status"></p>` : '';
  if (key === 'stock') return `${title}${filters}
    <section class="card panel">
      <div class="card-head"><div><h2>Saldo calculado por producto</h2><p class="muted">Corte del ${shortDate(screen.inventory.asOf)}. El saldo suma las compras confirmadas y resta las ventas confirmadas. Si hay un conteo, el cálculo parte de su saldo al cierre de ese día.</p></div></div>
      ${detail.labels}
      <div id="inventory-results"></div>
    </section>
    <section class="card panel">
      <div class="card-head"><div><h2>Historial de conteos</h2><p class="muted">Registra un conteo cuando quieras conciliar el saldo con las unidades físicas al cierre del día.</p></div></div>
      <div id="results"></div>
    </section>`;
  const search = filters ? '' : `<div class="toolbar"><input id="search" type="search" aria-label="Buscar en ${esc(labels[key])}" placeholder="Buscar registros" value="${esc(screen.search)}"></div>`;
  return `${title}${filters}<section class="card">${detail.labels}${search}${guidance}<div id="results"></div></section>`;
}

function assistantProviderPanel(provider) {
  if (!provider) return '';
  const name = provider.provider === 'gemini' ? 'Gemini' : 'OpenAI';
  return `<section class="card panel" id="assistant-provider-settings">
    <div class="card-head"><div><h2>Proveedor del asistente</h2>
      <p class="muted">${provider.error ? esc(provider.error) : provider.configured ? `${name} como principal · Ollama como respaldo` : 'Ollama local activo'}</p>
    </div></div>
    ${provider.error ? '' : `<form id="assistant-provider-form" class="settings-form" aria-describedby="assistant-provider-help"
      data-provider="${esc(provider.provider)}" data-model="${esc(provider.model)}" data-configured="${provider.configured}">
      <p class="muted" id="assistant-provider-help">El proveedor externo puede recibir la pregunta, el contexto del chat y la evidencia autorizada para responder. Deja la clave vacía para conservar la del proveedor actual.</p>
      ${field('provider','Proveedor externo',{value:provider.provider,list:[['openai','OpenAI'],['gemini','Google AI Studio (Gemini)']]})}
      ${field('apiKey','Clave API',{type:'password',maxlength:512,autocomplete:'off',required:!provider.configured})}
      ${field('model','Modelo (opcional)',{value:provider.model,maxlength:120,autocomplete:'off',required:false})}
      <p class="form-error" id="assistant-provider-error" aria-live="polite"></p>
      <div class="row-actions"><button class="button primary" type="submit">Guardar proveedor</button>
        ${provider.configured ? '<button class="button secondary" type="submit" value="remove" formnovalidate>Usar solo Ollama</button>' : ''}</div>
    </form>`}
  </section>`;
}

function settingsPage(data,provider) {
  if (screen.preview) return `${heading('settings')}<section class="card panel">
    <div class="card-head"><h2>Clasificación comercial</h2></div>
    ${detailTiles([['Mínimo de ventas en el año',data.frequentMin],['Días máximos sin compra',data.coldDays]])}</section>`;
  return `${heading('settings')}<section class="card panel"><div class="card-head"><div><h2>Clasificación comercial</h2><p class="muted">Frecuente requiere el mínimo de ventas del año y una última compra dentro del plazo. Frío supera el plazo.</p></div></div>
    <form id="settings-form" class="settings-form">
    ${field('frequentMin','Mínimo de ventas en el año',{type:'number',value:data.frequentMin,min:1,max:100})}
    ${field('coldDays','Días máximos sin compra',{type:'number',value:data.coldDays,min:1,max:730})}
    <p class="form-error" id="settings-error" aria-live="polite"></p><button class="button primary" type="submit">Guardar configuración</button></form></section>${assistantProviderPanel(provider)}`;
}

function rolesPage(data) {
  const manage = canWrite('roles');
  const add = manage ? `<button type="button" class="button primary" data-action="new-role">${icon('plus')} Nuevo rol</button>` : '';
  return `${heading('roles',add)}<section class="card panel">${table(['Rol','Tipo','Módulos visibles','Acción'],data.roles.map(role => [
    `<strong>${esc(role.name)}</strong>`,role.system ? 'Del sistema' : 'Personalizado',
    role.id === 'admin' ? 'Acceso completo' : esc(data.permissions.filter(item => role.readPermissions.includes(item.id)).map(item => item.label).join(', ') || 'Sin módulos'),
    manage ? `<div class="row-actions">${role.editable ? dataButton('edit-role',role.id,'Editar permisos') : ''}
      ${dataButton('preview-role',role.id,'Ver como rol')}</div>` : '—',
  ]),{actions:3})}</section>`;
}

const rolePermissionGroups = [
  ['Panel e informes',['dashboard','reports']],
  ['Operación',[...operationModules]],
  ['Análisis y seguimiento',['assistant','suggestions','follow-up']],
  ['Predicciones',['forecast','purchase-forecast','churn-forecast','model-monitoring']],
  ['Control y auditoría',['rates','audit']],
];

function openRoleForm(role = {}) {
  const {permissions} = screen.roles;
  const byId = new Map(permissions.map(permission => [permission.id,permission]));
  const assigned = new Set(rolePermissionGroups.flatMap(([,ids]) => ids));
  const groups = [...rolePermissionGroups,['Otros módulos',permissions.filter(item => !assigned.has(item.id)).map(item => item.id)]];
  const name = role.system ? '' : field('name','Nombre del rol',{value:role.name,maxlength:80,width:true});
  const choices = groups.map(([label,ids],index) => {
    const options = ids.map(id => byId.get(id)).filter(Boolean).map(item => {
      const requirements = item.requires?.map(id => byId.get(id)?.label ?? id).join(', ');
      return `<label class="role-permission"><input type="checkbox" name="readPermissions" value="${esc(item.id)}"
        ${role.readPermissions?.includes(item.id) ? 'checked' : ''}><span><strong>${esc(item.label)}</strong>
        ${item.detail ? `<small>${esc(item.detail)}</small>` : ''}${requirements ? `<small>Requiere ${esc(requirements)}.</small>` : ''}</span></label>`;
    }).join('');
    return options ? `<section class="role-permission-group" aria-labelledby="role-permission-group-${index}">
      <h3 id="role-permission-group-${index}">${label}</h3><div class="role-permission-options">${options}</div></section>` : '';
  }).join('');
  showDialog(role.id ? `Permisos de ${role.name}` : 'Nuevo rol',
    'Marca los módulos que este rol podrá consultar.',
    `${name}<fieldset class="span-2 role-permissions"><legend>Módulos visibles</legend>${choices}</fieldset>`,{resource:'roles',row:role});
  document.getElementById('editor-fields').scrollTop = 0;
}

function prepareMapping(draft, sheetName, destination) {
  const sheet = draft.book.sheets.find(item => item.name === sheetName);
  const candidates = draft.book.resources;
  const target = candidates.find(item => item.key === destination)
    ?? candidates.find(item => item.label.toLowerCase() === sheet.name.toLowerCase())
    ?? candidates.find(item => item.fields.filter(field => field.required).every(field =>
      Object.hasOwn(sheet.mappings[item.key], field.key)))
    ?? candidates[0];
  Object.assign(draft, {
    sheet, target, mapping:{ ...sheet.mappings[target.key] }, updateExisting:false, preview:null, saved:false,
    version:(draft.version ?? 0) + 1,
  });
}

function importPreview(draft) {
  const summary = draft.preview;
  if (!summary) return '';
  const columns = draft.target.fields.filter(field => Object.hasOwn(draft.mapping,field.key));
  const examples = summary.examples.map(row => [
    esc(row.line), row.action === 'create' ? 'Nueva' : 'Actualización',
    ...columns.map(item => esc(row.values[item.key])),
  ]);
  const issues = summary.issues.map(row => [esc(row.line), esc(row.message)]);
  return `<section class="card panel">
    <div class="card-head"><div><h2>${draft.saved ? 'Importación guardada' : 'Vista previa'}</h2>
    <p class="muted">${summary.total} filas · ${summary.added} nuevas · ${summary.updated} actualizadas · ${summary.unchanged} sin cambios · ${summary.errors} con errores</p></div></div>
    ${issues.length ? `<h3>Filas por corregir</h3>${table(['Fila de Excel','Motivo'],issues)}
      ${summary.errors > issues.length ? `<p class="muted">Se muestran los primeros ${issues.length} errores.</p>` : ''}` : ''}
    ${examples.length ? `<h3>Muestra de cambios</h3>${table(['Fila de Excel','Acción',...columns.map(item => item.label)],examples)}` : ''}
    ${!draft.saved && !summary.errors && summary.added + summary.updated > 0
      ? '<form id="workbook-confirm" class="import-actions"><button class="button primary" type="submit">Confirmar importación</button></form>' : ''}
  </section>`;
}

function importPage() {
  const draft = screen.workbook;
  const upload = `<section class="card panel"><div class="card-head"><div><h2>Seleccionar libro</h2>
    <p class="muted">Archivo .xlsx de hasta 5 MB. Usa la primera fila con contenido para los encabezados.</p></div></div>
    <form id="workbook-upload" class="import-actions">
      <label class="field">Archivo Excel<input type="file" name="book" accept=".xlsx" required></label>
      <button class="button primary" type="submit">Leer Excel</button>
    </form></section>`;
  if (!draft) return `${heading('imports')}<p class="form-error" id="import-message" aria-live="polite"></p>${upload}`;
  const options = draft.sheet.headers.flatMap((header,i) => header ? [[String(i),`${header} (col. ${i + 1})`]] : []);
  const fields = draft.target.fields.map(({key,label,required}) => field(`map-${key}`,label,{
    list:options,value:String(draft.mapping[key] ?? ''),required,
  })).join('');
  const controls = `<section class="card panel">
    <div class="card-head"><div><h2>Relacionar columnas</h2><p class="muted">${esc(draft.book.name)} · Fila de encabezados ${draft.sheet.headerRow} · ${draft.sheet.rowCount} registros</p></div></div>
    <form id="workbook-map">
      <div class="form-grid">
        ${field('worksheet','Hoja del libro',{value:draft.sheet.name,list:draft.book.sheets.map(sheet => [sheet.name,sheet.name])})}
        ${field('destination','Destino',{value:draft.target.key,list:draft.book.resources.map(item => [item.key,item.label])})}
        ${fields}
      </div>
      <label class="import-option"><input name="updateExisting" type="checkbox"${draft.updateExisting ? ' checked' : ''}> Actualizar registros con la misma clave</label>
      <button class="button primary" type="submit">Validar y previsualizar</button>
    </form></section>`;
  return `${heading('imports')}<p class="form-error" id="import-message" aria-live="polite"></p>${upload}${controls}<div id="import-preview">${importPreview(draft)}</div>`;
}

function changeWorkbookMapping(event) {
  const draft = screen.workbook;
  const input = event.target;
  if (!draft || input.form?.id !== 'workbook-map') return;
  if (input.name === 'worksheet' || input.name === 'destination') {
    const sheet = input.name === 'worksheet' ? input.value : draft.sheet.name;
    const destination = input.name === 'destination' ? input.value : undefined;
    if (input.value) {
      prepareMapping(draft,sheet,destination);
      app.innerHTML = importPage();
    }
    return;
  }
  if (input.name === 'updateExisting') draft.updateExisting = input.checked;
  else if (input.name.startsWith('map-')) {
    const key = input.name.slice(4);
    if (input.value === '') delete draft.mapping[key];
    else draft.mapping[key] = Number(input.value);
  }
  draft.preview = null;
  draft.saved = false;
  draft.version += 1;
  document.getElementById('import-preview').innerHTML = '';
}

async function submitWorkbook(form) {
  const button = form.querySelector('button[type="submit"]');
  const message = document.getElementById('import-message');
  const user = screen.user;
  button.disabled = true;
  message.textContent = '';
  try {
    if (form.id === 'workbook-upload') {
      const file = form.elements.book.files[0];
      const workbook = await readResponse(await fetch('/api/imports/upload',{
        method:'POST',
        headers:{'Content-Type':'application/octet-stream','X-Workbook-Name':encodeURIComponent(file.name)},
        body:file,
      }));
      if (screen.user !== user) return;
      const draft = { book:workbook };
      prepareMapping(draft,workbook.sheets[0].name);
      screen.workbook = draft;
      if (screen.route === 'imports') app.innerHTML = importPage();
      return;
    }
    const draft = screen.workbook;
    const workbookId = draft.book.workbookId;
    const version = draft.version;
    if (form.id === 'workbook-map') {
      const preview = await api('imports/preview','POST',{
        workbookId, sheet:draft.sheet.name, resource:draft.target.key, mapping:draft.mapping, updateExisting:draft.updateExisting,
      });
      if (screen.user !== user || screen.workbook !== draft || draft.version !== version || !form.isConnected) return;
      draft.preview = preview;
      draft.saved = false;
    } else {
      const result = await api('imports/confirm','POST',{workbookId,previewId:draft.preview.previewId});
      if (screen.user !== user || screen.workbook !== draft || draft.version !== version) return;
      draft.preview = result;
      draft.saved = true;
      if (result.asOf > screen.asOf) screen.asOf = result.asOf;
      toast('Importación guardada.');
    }
    if (screen.route === 'imports') document.getElementById('import-preview').innerHTML = importPreview(draft);
  } catch (error) {
    message.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function load({ asOf = screen.asOf, from = screen.periodFrom, keepPanelOnError = false, transition = false } = {}) {
  const turn = ++screen.counter;
  app.setAttribute('aria-busy','true');
  const key = screen.route;
  refreshMenu();
  const loading = { assistant:'Cargando el asistente…', 'assistant-audit':'Cargando conversaciones…', 'model-monitoring':'Comparando los datos…' }[key];
  if (transition || loading) app.innerHTML = `${heading(key)}<p class="card loading" role="status">${loading ?? 'Cargando módulo…'}</p>`;
  try {
    if (key === 'inicio') {
      const query = dateQuery(asOf);
      const [result, customers, products] = await Promise.all([
        api(`dashboard${dateQuery(asOf,from)}`),canRead('clients') ? api(`clients${query}`) : [],canRead('products') ? api('products') : [],
      ]);
      if (turn !== screen.counter) return;
      screen.dashboard = result;
      screen.asOf = result.summary.asOf;
      screen.periodFrom = from;
      screen.clients = customers;
      screen.products = products;
      app.innerHTML = summaryPage(result);
      requestAnimationFrame(drawChart);
    } else if (key === 'reports') {
      const result = await api(`reports${dateQuery(asOf,from)}`);
      if (turn !== screen.counter) return;
      screen.report = result;
      screen.asOf = result.summary.asOf;
      screen.periodFrom = from;
      app.innerHTML = reportPage(result);
      requestAnimationFrame(drawChart);
    } else if (key === 'predictions') {
      app.innerHTML = predictionsPage();
    } else if (key === 'assistant') {
      const overview = await api('assistant');
      if (turn !== screen.counter) return;
      if (!screen.assistant) {
        const newest = overview.history?.[0];
        const conversation = newest ? await api(assistantConversationPath(newest.id)).catch(error => {
          if (error.status !== 404) throw error;
          overview.history = overview.history.filter(item => item.id !== newest.id);
          return null;
        }) : null;
        if (turn !== screen.counter) return;
        screen.assistant = { pending:false };
        setAssistantConversation(screen.assistant,conversation);
      } else if (!screen.assistant.pending && screen.assistant.version && overview.history
          && !overview.history.some(item => item.id === screen.assistant.id)) {
        setAssistantConversation(screen.assistant,null);
      }
      screen.assistant.overview = overview;
      app.innerHTML = assistantPage(screen.assistant);
      renderAssistantThread(screen.assistant);
      if (screen.assistant.pending) assistantBusy(screen.assistant,screen.assistant.status);
    } else if (key === 'assistant-audit') {
      const params = new URLSearchParams(location.hash.split('?',2)[1]);
      const requestedStatus = params.get('status');
      const status = Object.hasOwn(auditChatStates,requestedStatus) ? requestedStatus : 'all';
      const page = Number(params.get('page')) || 1;
      const id = params.get('id');
      const order = getAuditChatOrder(params);
      const sort = {order,multiple:screen.tableSorts['assistant-audit']?.multiple ?? order.length > 1};
      screen.assistantAudit = null;
      const result = await api(assistantAuditPath(id) + (id ? '' : '?' + auditChatParams(status,page,order)));
      if (turn !== screen.counter) return;
      screen.assistantAudit = id ? result : null;
      app.innerHTML = id ? assistantAuditDetail(status,page,result,order) : assistantAuditPage(status,result,sort);
      const thread = document.getElementById('assistant-audit-thread');
      if (thread) thread.scrollTop = thread.scrollHeight;
    } else if (key === 'model-monitoring') {
      const result = await api('predictions/monitoring');
      if (turn !== screen.counter) return;
      screen.monitoring = result;
      app.innerHTML = monitoringPage(result);
    } else if (key === 'imports') {
      app.innerHTML = screen.preview ? `${heading('imports')}<p class="card">Sal de la vista previa para cargar un archivo.</p>` : importPage();
    } else if (key === 'settings') {
      const [data,provider] = await Promise.all([api('settings'),screen.user.role === 'admin' && !screen.preview
        ? api('assistant/provider').catch(error => error.status === 404 ? null : {error:error.message}) : null]);
      if (turn !== screen.counter) return;
      app.innerHTML = settingsPage(data,provider);
    } else if (key === 'roles') {
      const roles = await api('roles');
      if (turn !== screen.counter) return;
      screen.roles = roles;
      app.innerHTML = rolesPage(roles);
    } else {
      const detail = screen.drilldown;
      if (detail?.error) {
        const { back } = drilldownHeader(key,detail);
        app.innerHTML = `${heading(key,back)}<section class="card error-state"><p>${esc(detail.error)}</p>
          <a class="button secondary" href="${esc(routeHref(key))}">Quitar filtros</a></section>`;
        return;
      }
      const cutoff = detail?.asOf || (key === 'stock' ? '' : screen.asOf);
      const query = dateQuery(cutoff);
      const [data, customers, products, roles, related, inventory] = await Promise.all([
        api(`${key}${query}`),
        !canRead('clients') || ['clients','audit','users','stock','suppliers'].includes(key) ? [] : api(`clients${query}`),
        !canRead('products') || ['products','audit','users','suppliers'].includes(key) ? [] : api('products'),
        key === 'users' && canRead('roles') ? api('roles') : null,
        detail?.bought === '1' ? api('sales') : key === 'products' && detail?.coverage === 'missing' ? api(`inventory${query}`) : [],
        key === 'stock' ? api(`inventory${query}`) : null,
      ]);
      if (turn !== screen.counter) return;
      if (roles) screen.roles = roles;
      if (inventory) screen.inventory = inventory;
      screen.clients = key === 'clients' ? data : customers;
      screen.products = key === 'products' ? data : products;
      const rows = drilledDataset(key,data,related,detail,cutoff);
      screen.dataset = ['sales','purchases','stock'].includes(key) ? rows.sort((a,b) => b.date.localeCompare(a.date)) : rows;
      app.innerHTML = resourcePage(key);
      renderRows();
      if (transition && detail?.id && screen.dataset.length) {
        if (key === 'clients') await openDetails(detail.id,cutoff);
        if (key === 'products') openProductDetails(detail.id,cutoff);
      }
    }
  } catch (error) {
    if (turn !== screen.counter) return;
    if (keepPanelOnError) throw error;
    app.innerHTML = `${heading(key)}<section class="card error-state"><p>${esc(error.message)}</p><button type="button" class="button secondary" data-action="refresh">Volver a intentar</button></section>`;
  } finally {
    if (turn === screen.counter) app.setAttribute('aria-busy','false');
  }
}

function readPeriod(start, end, message, { optionalEnd = false } = {}) {
  const dates = {};
  for (const [name,input] of [['from',start],['asOf',end]]) {
    if (!input) continue;
    input.removeAttribute('aria-invalid');
    const entered = input.value.trim();
    if (!entered && (name === 'from' || optionalEnd)) continue;
    const value = entered.split('/').reverse().join('-');
    if (!/^\d{2}\/\d{2}\/\d{4}$/.test(entered) || !validCutoff(value)) {
      input.setAttribute('aria-invalid','true');
      message.textContent = `Ingresa una fecha válida${start ? name === 'from' ? ' en Desde' : ' en Hasta' : ''} en formato DD/MM/AAAA.`;
      return null;
    }
    dates[name] = value;
  }
  if (dates.from && dates.asOf && dates.from > dates.asOf) {
    start.setAttribute('aria-invalid','true');
    message.textContent = 'La fecha Desde debe ser igual o anterior a Hasta.';
    return null;
  }
  return dates;
}

function applyOperationFilters(form) {
  const message = form.querySelector('#operation-filter-message');
  message.textContent = '';
  const period = readPeriod(form.elements.from,form.elements.asOf,message,{optionalEnd:true});
  if (!period) {
    form.querySelector('[aria-invalid="true"]')?.focus();
    return;
  }
  const {search,from,asOf,...choices} = Object.fromEntries(new FormData(form));
  screen.search = search.trim();
  screen.operationFilters = Object.fromEntries(Object.entries({...choices,...period}).filter(([,value]) => value));
  screen.page = 0;
  setOperationFilterPanel(false);
  renderRows();
}

function populateOperationFilters(form, search = '', filters = {}) {
  for (const control of form.querySelectorAll('input, select')) {
    const {name} = control;
    const value = name === 'search' ? search : filters[name] ?? '';
    control.value = name === 'from' || name === 'asOf' ? value.split('-').reverse().join('/') : value;
    control.removeAttribute('aria-invalid');
  }
  form.querySelector('#operation-filter-message').textContent = '';
}

function setOperationFilterPanel(open) {
  const panel = document.getElementById('operation-filter-panel');
  const button = app.querySelector('[data-action="toggle-operation-filters"]');
  const returnFocus = !open && panel.contains(document.activeElement);
  const form = panel.querySelector('form');
  if (open) populateOperationFilters(form,screen.search,screen.operationFilters);
  panel.hidden = !open;
  button.setAttribute('aria-expanded',String(open));
  if (open) form.elements.search.focus({preventScroll:true});
  else if (returnFocus) button.focus({preventScroll:true});
}

async function applyCutoff(form) {
  const input = form.elements.cutoff;
  const start = form.elements.from;
  const selector = app.querySelector('#display-currency');
  const button = form.querySelector('button[type="submit"]');
  const message = form.querySelector('#cutoff-message');
  if (button.disabled) return;

  const route = screen.route;
  const prediction = route === 'predictions' ? screen.predictions : null;
  button.textContent = prediction ? 'Consultar fecha' : 'Aplicar';
  message.textContent = '';
  const period = readPeriod(start,input,message);
  if (!period) return;
  const { asOf:value, from = '' } = period;

  input.disabled = true;
  if (start) start.disabled = true;
  if (selector) selector.disabled = true;
  button.disabled = true;
  try {
    if (prediction) {
      const detail = await loadPredictionDetail(prediction.selected,value,{ keepPanelOnError:true });
      if (detail) prediction.cutoff = value;
    } else {
      await load({ asOf: value, from, keepPanelOnError: true });
      if (screen.route === route && screen.asOf === value) {
        updateOverviewUrl();
      }
    }
  } catch (error) {
    message.textContent = `No se pudo consultar esa fecha. ${error.message}`;
    button.textContent = 'Volver a intentar';
  } finally {
    input.disabled = false;
    if (start) start.disabled = false;
    if (selector) selector.disabled = false;
    button.disabled = false;
  }
}

function updateOverviewUrl() {
  window.history.replaceState(null,'',routeHref(screen.route,{asOf:screen.asOf,from:screen.periodFrom,
    displayCurrency:usdParam(),area:screen.route === 'reports' ? screen.reportArea : undefined}));
}

async function refreshPermissions() {
  const previous = screen.user;
  if (!previous) return false;
  const response = await fetch('/api/session');
  if (!response.ok) return false;
  const session = await response.json();
  if (screen.user !== previous) return true;
  if (session.user?.id === previous.id && session.user.role === previous.role && session.user.roleName === previous.roleName
      && JSON.stringify(session.access) === JSON.stringify(screen.access)
      && JSON.stringify(session.preview) === JSON.stringify(screen.preview)) return false;
  await showSession(session);
  return true;
}

function changeRoute() {
  if (!screen.user) return;
  const [next,filters] = location.hash.slice(1).split('?',2);
  const params = new URLSearchParams(filters);
  const requestedCutoff = params.get('asOf');
  const oldPredictionRoutes = { forecast:'products', 'purchase-forecast':'clients', 'churn-forecast':'clients' };
  const previousType = Object.hasOwn(oldPredictionRoutes,next) ? oldPredictionRoutes[next] : '';
  const route = previousType ? 'predictions' : next;
  if (dialog.open) dialog.close();
  screen.route = Object.hasOwn(labels,route) && canRead(route) ? route : Object.keys(labels).find(canRead);
  setMenuOpen(false);
  window.scrollTo(0,0);
  if (!screen.route) {
    refreshMenu();
    app.innerHTML = '<section class="card panel"><h1>Sin módulos disponibles</h1><p>Tu rol todavía no tiene módulos habilitados.</p></section>';
    app.setAttribute('aria-busy','false');
    return;
  }
  screen.drilldown = getDrilldown(screen.route,params);
  const requestedArea = params.get('area');
  if (screen.route === 'reports' && Object.hasOwn(reportAreaNames,requestedArea)) screen.reportArea = requestedArea;
  if (screen.route === 'predictions') {
    const types = predictionTypes().map(([type]) => type);
    const requestedType = params.get('type') || previousType;
    const type = types.includes(requestedType) ? requestedType : types.length === 1 ? types[0] : '';
    const id = params.get('id');
    const selected = type && id && id.length <= 120 ? { kind:type, id } : null;
    screen.predictions = { type, request:0, selected, detail:null, cutoff:requestedCutoff || undefined };
  }
  const auditSort = screen.route === 'assistant-audit' ? screen.tableSorts['assistant-audit'] : undefined;
  screen.search = ''; screen.operationFilters = {}; screen.tableSorts = auditSort ? {'assistant-audit':auditSort} : {}; screen.page = 0;
  const overview = ['inicio','reports'].includes(screen.route);
  const currency = params.get('displayCurrency');
  if (overview && ['COP','USD'].includes(currency)) screen.displayCurrency = currency;
  const startDate = overview ? params.get('from') ?? (requestedCutoff ? '' : screen.periodFrom) : undefined;
  const inheritedRange = overview && startDate && !params.has('from');
  const currentRoute = screen.route;
  if (inheritedRange || (overview && usdParam() && !params.has('displayCurrency'))) {
    window.history.replaceState(null,'',routeHref(currentRoute,{asOf:requestedCutoff || screen.asOf,from:startDate,displayCurrency:usdParam(),
      area:currentRoute === 'reports' ? screen.reportArea : undefined}));
  }
  const rendering = load({ transition:true, asOf:overview && requestedCutoff ? requestedCutoff : screen.asOf, from:startDate });
  if (screen.route === 'predictions' && screen.predictions.selected) {
    const state = screen.predictions;
    return rendering.then(() => {
      if (screen.route === 'predictions' && screen.predictions === state) return loadPredictionDetail(state.selected,state.cutoff);
    });
  }
  return rendering;
}

function field(name,label,options={}) {
  const { type='text',value='',min,max,step,list,required=true,width=false,maxlength=140,minlength,autocomplete,placeholder='Selecciona' } = options;
  const attributes = `${required ? ' required' : ''}${min === undefined ? '' : ` min="${min}"`}${max === undefined ? '' : ` max="${max}"`}${step === undefined ? '' : ` step="${step}"`}`;
  const textLimits = ['text','search','password'].includes(type) ? ` maxlength="${maxlength}"${minlength === undefined ? '' : ` minlength="${minlength}"`}` : '';
  const autofill = autocomplete ? ` autocomplete="${autocomplete}"` : '';
  const control = list
    ? `<select name="${name}"${attributes}><option value="">${esc(placeholder)}</option>${list.map(([key,label]) => `<option value="${esc(key)}"${value === key ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>`
    : `<input type="${type}" name="${name}" value="${esc(value)}"${attributes}${textLimits}${autofill}>`;
  return `<label class="field ${width ? 'span-2' : ''}">${esc(label)}${control}</label>`;
}
function options(list, selectedId) {
  return list.filter(row => row.active !== false || row.id === selectedId)
    .sort((a,b) => a.name.localeCompare(b.name,'es'))
    .map(row => [row.id,`${row.name} (${row.id})${row.active === false ? ' · Inactivo' : ''}`]);
}
function showDialog(title, summary, fields, context, action = 'Guardar') {
  screen.customerPurchases = null;
  screen.dialog = context;
  document.getElementById('editor-title').textContent = title;
  document.getElementById('editor-summary').textContent = summary;
  document.getElementById('editor-fields').innerHTML = fields;
  document.getElementById('editor-message').textContent = '';
  const save = document.getElementById('save-editor');
  save.disabled = false;
  save.hidden = !context;
  save.textContent = action;
  save.classList.toggle('danger', context?.remove === true);
  if (!dialog.open) dialog.showModal();
}
async function openForm(resource, row = {}) {
  let fields = '';
  if (resource === 'users') {
    fields += field('displayName','Nombre completo',{value:row.displayName,maxlength:100});
    fields += field('username','Usuario',{value:row.username,maxlength:40,autocomplete:'off'});
    const sources = screen.dataset.filter(account => account.active && account.id !== row.id);
    if (sources.length) fields += field('copyRoleFrom','Copiar acceso de',{
      list:sources.map(account => [account.id,`${account.displayName} (@${account.username})`]),
      required:false,width:true,placeholder:'Elegir usuario (opcional)',
    });
    fields += field('role','Rol',{value:row.role,list:screen.roles?.roles.map(role => [role.id,role.name]) ?? Object.entries(roleNames)});
    fields += field('password',row.id ? 'Nueva contraseña (opcional)' : 'Contraseña inicial',{
      type:'password',minlength:12,maxlength:128,required:!row.id,autocomplete:'new-password',
    });
    if (row.id) fields += field('active','Estado',{list:[['true','Activo'],['false','Inactivo']],value:String(row.active)});
  } else if (['clients','products','suppliers'].includes(resource)) {
    if (!row.id) fields += field('id','Código',{required:false,maxlength:100});
    fields += field('name','Nombre',{value:row.name,width:true});
    if (resource === 'clients') fields += field('segment','Sector',{value:row.segment,required:false}) + field('city','Ciudad',{value:row.city,required:false});
    if (resource === 'products') fields += field('unit','Unidad',{value:row.unit}) + field('category','Categoría',{value:row.category,required:false});
    if (row.id && resource !== 'suppliers') fields += field('active','Estado',{list:[['true','Activo'],['false','Inactivo']],value:String(row.active !== false)});
  } else {
    if (!screen.products.length) screen.products = await api('products');
    if (resource === 'sales' && !screen.clients.length) screen.clients = await api(`clients${dateQuery()}`);
    const date = row.date || screen.asOf || (await api('health')).asOf;
    fields += field('date','Fecha',{type:'date',value:date,min:firstDate,max:lastDate});
    fields += field('productId','Producto',{value:row.productId,list:options(screen.products,row.productId)});
    if (resource === 'sales') fields += field('clientId','Cliente',{value:row.clientId,list:options(screen.clients,row.clientId)});
    if (resource === 'purchases') {
      if (canRead('suppliers')) {
        const suppliers = await api('suppliers');
        const choices = options(suppliers,row.supplierId);
        if (row.supplierArchived) choices.push([row.supplierId,`${row.supplier || row.supplierId} · Eliminado`]);
        fields += field('supplierId','Proveedor',{value:row.supplierId,list:choices,required:false,
          placeholder:!row.supplierId && row.supplier ? row.supplier : 'Sin proveedor'});
      } else fields += field('supplier','Proveedor',{value:row.supplier,required:false});
    }
    fields += field('quantity',resource === 'stock' ? 'Cantidad contada al cierre' : 'Cantidad',{type:'number',value:row.quantity,min:resource === 'stock' ? 0 : '0.000001',step:'any'});
    if (resource === 'sales' || resource === 'purchases') {
      fields += field('unitPrice','Valor unitario',{type:'number',value:row.unitPrice,min:0,step:'any'});
      fields += field('currency','Moneda',{list:[['COP','COP'],['USD','USD']],value:row.currency || 'COP'});
      fields += field('discount','Descuento (%)',{type:'number',value:row.discount ?? '0',min:0,max:100,step:'any'});
      fields += field('status','Estado',{list:[['confirmed','Confirmada'],['voided','Anulada']],value:row.status || 'confirmed'});
      fields += `<div class="span-2" id="rate-fields" hidden><p class="muted" id="rate-note"></p><div class="form-grid" id="manual-fields" hidden>${field('manualRate','TRM manual de prueba',{type:'number',min:'0.000001',step:'any',required:false})}${field('rateReason','Motivo de contingencia',{required:false})}</div></div>`;
    }
  }
  showDialog(`${row.id ? 'Editar' : 'Registrar'} ${singular[resource]}`,row.id ? 'El cambio se guardará en la auditoría.' : 'Los cambios se guardan en el entorno de prueba.',fields,{resource,row,requestId:crypto.randomUUID()});
  if (editor.elements.currency) await showRate();
}
function openRemoval(resource, id) {
  const row = screen.dataset.find(item => item.id === id);
  if (!row) throw new Error('No encontramos el registro solicitado.');
  const summaries = {
    products: () => `${row.name} (${row.id}). Puedes eliminar productos sin historial. Si tiene movimientos, cambia su estado a Inactivo.`,
    suppliers: () => `Se retirará ${row.name} (${row.id}) del catálogo. Sus compras quedarán en el historial y la eliminación se registrará en la auditoría.`,
    stock: () => `Se retirará el conteo de ${product(row.productId)?.name || row.productId} del ${shortDate(row.date)}. El saldo se volverá a calcular a partir del conteo anterior o de los movimientos registrados.`,
  };
  showDialog(`Eliminar ${singular[resource]}`,summaries[resource](),'',{resource,row,remove:true},'Eliminar');
}

async function showRate() {
  const box = document.getElementById('rate-fields');
  if (!box || !editor.elements.currency) return;
  const date = editor.elements.date.value;
  const usd = editor.elements.currency.value === 'USD';
  box.hidden = !usd;
  const manual = document.getElementById('manual-fields');
  manual.hidden = true;
  if (!usd) return;
  const help = document.getElementById('rate-note');
  const row = screen.dialog?.row;
  if (row?.currency === 'USD' && row.date === date && row.rate) {
    help.textContent = `TRM guardada para esta operación: ${number(row.rate,6)} COP/USD.`;
    return;
  }
  help.textContent = 'Buscando la tasa simulada…';
  try {
    const rates = screen.rates ??= await api('rates');
    if (!dialog.open || document.getElementById('rate-note') !== help || editor.elements.date.value !== date || editor.elements.currency.value !== 'USD') return;
    const match = rates.find(rate => rate.date === date);
    help.textContent = match ? `TRM simulada de la fecha: ${number(match.rate,6)} COP/USD.`
      : screen.access.manualRate ? 'La fuente de prueba carece de tasa para esta fecha. Indica una tasa manual y su motivo.'
        : 'La fuente de prueba carece de tasa para esta fecha. Finanzas o Administración pueden aplicar la contingencia.';
    manual.hidden = Boolean(match) || !screen.access.manualRate;
  } catch (error) { help.textContent = error.message; }
}
function detailTiles(entries) {
  return `<div class="span-2 details-grid">${entries.map(([label,value]) => `<div class="detail-tile"><small>${esc(label)}</small><strong>${esc(value)}</strong></div>`).join('')}</div>`;
}

function detailLinks(entries) {
  const links = entries.filter(([,route]) => canRead(route)).map(([label,route,options]) => drillLink(label,route,options));
  return links.length ? `<nav class="span-2 detail-links" aria-label="Información relacionada">${links.join('')}</nav>` : '';
}

function customerPurchasePath(id, asOf, from) {
  return `clients/${encodeURIComponent(id)}/purchases${dateQuery(asOf,from)}`;
}

function customerPurchaseSection({ asOf, from }) {
  return `<section class="span-2" aria-labelledby="customer-purchases-title">
    <div class="card-head"><div><h3 id="customer-purchases-title">Compras del cliente</h3><p class="muted">Fecha de la operación y estado actual del registro.</p></div></div>
    <div class="toolbar history-filters">
      ${field('historyFrom','Desde (DD/MM/AAAA)',{value:from?.split('-').reverse().join('/'),required:false,maxlength:10})}
      ${field('historyTo','Hasta (DD/MM/AAAA)',{value:asOf.split('-').reverse().join('/'),required:false,maxlength:10})}
      <label class="field">Estado <select name="historyStatus"><option value="">Todas</option><option value="confirmed">Confirmadas</option><option value="voided">Anuladas</option></select></label>
      <button type="button" class="button primary" data-history-action="apply">Aplicar fechas</button>
      <button type="button" class="button secondary" data-history-action="reset">Restablecer</button>
    </div>
    <p id="history-message" class="form-error" aria-live="polite"></p>
    <div id="customer-purchases-results"></div>
  </section>`;
}

function renderCustomerPurchases() {
  const state = screen.customerPurchases;
  const { data, id } = state;
  const status = editor.elements.historyStatus.value;
  const filtered = status ? data.rows.filter(row => row.status === status) : data.rows;
  const limit = 12;
  const pages = Math.ceil(filtered.length / limit);
  state.page = Math.min(state.page,Math.max(0,pages-1));
  const rows = orderByColumns(filtered,state.sort?.order,customerPurchaseSortKeys).slice(state.page*limit,(state.page+1)*limit);
  const salesLink = drillLink('Ver estas operaciones en Ventas','sales',{clientId:id,from:data.from,asOf:data.asOf,status});
  document.getElementById('customer-purchases-results').innerHTML = `
    <p class="muted history-period">${data.from ? `Del ${shortDate(data.from)} al ${shortDate(data.asOf)}` : `Historial hasta el ${shortDate(data.asOf)}`}</p>
    ${detailTiles([
      ['Compras confirmadas',number(data.confirmed,0)],['Compras anuladas',number(data.voided,0)],
      ['Total confirmado',exactCop(data.confirmedCop)],
    ])}
    ${table(['Fecha','Producto','Cantidad','Estado','Importe registrado'],rows.map(row => [
      esc(shortDate(row.date)),drillLink(product(row.productId)?.name || row.productId,'products',{id:row.productId,asOf:data.asOf}),
      esc(stockQuantity.format(row.quantity)),pill(statuses[row.status],row.status === 'voided' ? 'danger' : ''),esc(exactCop(row.amountCop)),
    ]),{scope:'customer-purchases',sort:state.sort})}
    ${pages > 1 ? `<div class="pagination"><span>Página ${state.page+1} de ${pages} · ${filtered.length} registros</span><div class="row-actions">
      <button type="button" class="button secondary" data-history-action="prev" ${state.page === 0 ? 'disabled' : ''}>Anterior</button>
      <button type="button" class="button secondary" data-history-action="next" ${state.page+1 === pages ? 'disabled' : ''}>Siguiente</button>
    </div></div>` : ''}
    <div class="history-period">${salesLink}</div>`;
}

async function applyCustomerPurchaseDates(reset = false) {
  const state = screen.customerPurchases;
  if (!state || state.pending) return;
  const start = editor.elements.historyFrom;
  const end = editor.elements.historyTo;
  const message = document.getElementById('history-message');
  message.textContent = '';
  if (reset) {
    start.value = '';
    end.value = state.initialAsOf.split('-').reverse().join('/');
  }
  const period = readPeriod(start,end,message);
  if (!period) return;
  state.pending = true;
  const controls = [...editor.querySelectorAll('.history-filters button, .history-filters input, .history-filters select')];
  for (const control of controls) control.disabled = true;
  try {
    const data = await api(customerPurchasePath(state.id,period.asOf,period.from));
    if (!dialog.open || screen.customerPurchases !== state) return;
    state.data = data;
    state.page = 0;
    if (reset) editor.elements.historyStatus.value = '';
    renderCustomerPurchases();
  } catch (error) {
    if (dialog.open && screen.customerPurchases === state) message.textContent = error.message;
  } finally {
    state.pending = false;
    for (const control of controls) control.disabled = false;
  }
}

let customerDetailRequest = 0;
async function openDetails(id,cutoff = screen.drilldown?.asOf || screen.asOf) {
  const row = client(id);
  if (!row) throw new Error('Cliente no encontrado.');
  const turn = screen.counter;
  const request = ++customerDetailRequest;
  const history = canRead('sales') ? await api(customerPurchasePath(id,cutoff,screen.drilldown?.from)) : null;
  if (turn !== screen.counter || request !== customerDetailRequest || dialog.open) return;
  cutoff ||= history?.asOf;
  const details = [
    ['Código',row.id],['Sector',row.segment || '—'],['Ciudad',row.city || '—'],['Estado',row.active === false ? 'Inactivo' : 'Activo'],
    ...(history ? [['Última compra confirmada',shortDate(row.lastPurchase)],
      ['Intervalo medio',row.averageInterval == null ? 'Historial insuficiente' : `${number(row.averageInterval)} días`],
      ['Compras confirmadas del año',number(row.salesThisYear,0)],['Total histórico confirmado',exactCop(row.totalCop)]] : []),
  ];
  const links = (canRead('purchase-forecast') || canRead('churn-forecast'))
    ? detailLinks([['Ver predicciones del cliente','predictions',{type:'clients',id,asOf:cutoff}]]) : '';
  const summary = [history ? classification[row.classification] || 'Sin historial' : '',cutoff ? `Corte ${shortDate(cutoff)}` : ''].filter(Boolean).join(' · ');
  showDialog(row.name,summary,detailTiles(details) + links + (history ? customerPurchaseSection(history) : ''),null);
  if (history) {
    screen.customerPurchases = { id, data:history, initialAsOf:history.asOf, page:0 };
    renderCustomerPurchases();
  }
}

function openProductDetails(id,cutoff = screen.drilldown?.asOf || screen.asOf) {
  const row = product(id);
  if (!row) throw new Error('Producto no encontrado.');
  const details = [['Código',row.id],['Categoría',row.category || '—'],['Unidad',row.unit || '—'],['Estado',row.active === false ? 'Inactivo' : 'Activo']];
  const range = {productId:id,asOf:cutoff,from:screen.drilldown?.from};
  const links = detailLinks([['Ver ventas del producto','sales',range],['Ver compras del producto','purchases',range],
    ['Ver inventario del producto','stock',{productId:id,asOf:cutoff}],
    ...(canRead('forecast') ? [['Ver pronóstico del producto','predictions',{type:'products',id,asOf:cutoff}]] : []),
  ]);
  showDialog(row.name,cutoff ? `Corte ${shortDate(cutoff)}` : 'Ficha del producto',detailTiles(details) + links,null);
}
async function openSuggestion(id) {
  const row = screen.dataset.find(item => item.id === id);
  if (!row) throw new Error('Sugerencia no encontrada.');
  const fields = `<div class="span-2 detail-tile"><small>Fundamento</small><strong>${esc(row.reason)}</strong><p>${esc(number(row.quantity))} · ${esc(shortDate(row.expectedDate))} · ${esc(stockLabels[row.stockStatus] || 'Sin registro')}</p></div>`+
    field('status','Decisión',{list:[['confirmed','Confirmar'],['dismissed','Descartar']],value:'confirmed'})+
    field('externalReference','Referencia externa',{required:false});
  showDialog('Revisar sugerencia',`${client(row.clientId)?.name || row.clientId} · ${product(row.productId)?.name || row.productId}`,fields,{resource:'suggestions',row},'Guardar decisión');
}

let toastTimer;
function toast(message) {
  const view = document.getElementById('toast');
  view.textContent = message;
  view.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { view.hidden = true; },3500);
}

menuToggle.innerHTML = icon(mobileNavigation.matches ? 'menu' : 'sidebar');
document.addEventListener('click',event => {
  const control = event.target.closest('.column-sort, [data-clear-table-sort]');
  if (!control) return;
  const table = control.closest('.sortable-table').querySelector('table');
  const sort = tableSortOptions(table);
  const column = control.matches('.column-sort') ? Number(control.dataset.sortColumn) : undefined;
  if (column !== undefined) {
    if (event.shiftKey) sort.multiple = true;
    sort.order = nextTableOrder(sort.order,column,sort.multiple);
  } else sort.order = [];
  applyTableSort(table,sort,column).catch(error => toast(error.message));
});
document.addEventListener('change',event => {
  if (!event.target.matches('[data-sort-multiple]')) return;
  const table = event.target.closest('.sortable-table').querySelector('table');
  saveTableSort(table.dataset.sortScope,tableSortOptions(table));
});
menuToggle.addEventListener('click',() => {
  if (mobileNavigation.matches) {
    setMenuOpen(!navigation.classList.contains('open'),true);
    return;
  }
  sidebarCollapsed = !sidebarCollapsed;
  try { localStorage.setItem(sidebarStorageKey,String(sidebarCollapsed)); }
  catch { /* Keep the preference for the current page. */ }
  setMenuOpen(false,true);
});
menuScrim.addEventListener('click',() => setMenuOpen(false,true));
navigation.addEventListener('click',event => {
  if (!navigation.classList.contains('open') || !event.target.closest('a[href^="#"]')) return;
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  setMenuOpen(false);
  app.focus({preventScroll:true});
});
mobileNavigation.addEventListener('change',event => {
  menuToggle.innerHTML = icon(event.matches ? 'menu' : 'sidebar');
  setMenuOpen(event.matches && navigation.classList.contains('open'));
});
window.addEventListener('keydown',event => {
  if (event.key !== 'Escape') return;
  if (!profileMenu.hidden) {
    event.preventDefault();
    setProfileOpen(false);
    profileToggle.focus({preventScroll:true});
  } else if (navigation.classList.contains('open')) {
    event.preventDefault();
    setMenuOpen(false,true);
  }
});
profileToggle.addEventListener('click',() => {
  if (profileMenu.hidden) setMenuOpen(false);
  setProfileOpen(profileMenu.hidden);
});
document.addEventListener('click',event => {
  if (!profileMenu.hidden && !profile.contains(event.target)) setProfileOpen(false);
});
profile.addEventListener('focusout',event => {
  if (!profileMenu.hidden && event.relatedTarget && !profile.contains(event.relatedTarget)) setProfileOpen(false);
});
document.getElementById('edit-profile').addEventListener('click',() => {
  if (!screen.user || screen.preview || profileSettings.open) return;
  setProfileOpen(false);
  profilePhotoDraft = undefined;
  profileDetailsForm.reset();
  profileDetailsForm.querySelector('[type="submit"]').disabled = false;
  profileDetailsForm.elements.displayName.value = screen.user.displayName;
  profilePasswordForm.reset();
  document.getElementById('profile-security').open = false;
  profileStatus('profile-details-status');
  profileStatus('profile-password-status');
  previewProfilePhoto();
  profileSettings.showModal();
});
document.getElementById('close-profile-settings').addEventListener('click',() => profileSettings.close());
profileSettings.addEventListener('close',() => {
  profilePasswordForm.reset();
  profileDetailsForm.reset();
  profilePhotoDraft = undefined;
  if (screen.user) profileToggle.focus({preventScroll:true});
});
photoFile.addEventListener('change',selectProfilePhoto);
document.getElementById('remove-profile-photo').addEventListener('click',() => {
  photoFile.value = '';
  profilePhotoDraft = null;
  profileDetailsForm.querySelector('[type="submit"]').disabled = false;
  profileStatus('profile-details-status');
  previewProfilePhoto();
});
document.getElementById('session-photo').addEventListener('error',() => setAvatar('session-photo','session-avatar',null));
document.getElementById('profile-current-photo').addEventListener('error',() => setAvatar('profile-current-photo','profile-photo-initials',null));
profileDetailsForm.addEventListener('submit',async event => {
  event.preventDefault();
  const displayName = profileDetailsForm.elements.displayName.value.trim();
  const name = 'profile-details-status';
  if (!displayName) return profileStatus(name,'Ingresa el nombre que quieres mostrar.',true);
  const payload = {displayName,...(profilePhotoDraft !== undefined ? {avatarJpeg:profilePhotoDraft} : {})};
  const saved = await saveProfileChange(profileDetailsForm,name,payload,'Perfil guardado.');
  if (!saved || !profileSettings.open) return;
  photoFile.value = '';
  profilePhotoDraft = undefined;
  previewProfilePhoto();
});
profilePasswordForm.addEventListener('submit',async event => {
  event.preventDefault();
  const {currentPassword,newPassword,confirmPassword} = profilePasswordForm.elements;
  const name = 'profile-password-status';
  if (newPassword.value !== confirmPassword.value) return profileStatus(name,'Las contraseñas nuevas deben coincidir.',true);
  const saved = await saveProfileChange(profilePasswordForm,name,{
    currentPassword:currentPassword.value,newPassword:newPassword.value,
  },'Contraseña actualizada. Las otras sesiones se cerraron.');
  if (saved) profilePasswordForm.reset();
});
document.getElementById('skip-content').addEventListener('click',event => {
  event.preventDefault();
  setMenuOpen(false);
  app.focus();
});
document.getElementById('cancel-editor').addEventListener('click',() => dialog.close());
document.getElementById('back-editor').addEventListener('click',() => dialog.close());
document.getElementById('end-preview').addEventListener('click',event => changePreview(event.currentTarget));
document.getElementById('profile-end-preview').addEventListener('click',event => changePreview(event.currentTarget));
logout.addEventListener('click',async () => {
  try {
    await api('logout','POST',{});
    showSession({ user:null, setupRequired:false });
  } catch (error) { toast(error.message); }
});
editor.addEventListener('change',event => {
  if (['date','currency'].includes(event.target.name)) showRate();
  if (event.target.name === 'copyRoleFrom' && screen.dialog?.resource === 'users') {
    const source = screen.dataset.find(account => account.id === event.target.value);
    const role = editor.elements.role;
    role.value = source?.role ?? screen.dialog.row.role ?? '';
    role.disabled = Boolean(source);
  }
  if (event.target.name === 'historyStatus' && screen.customerPurchases) {
    screen.customerPurchases.page = 0;
    renderCustomerPurchases();
  }
});
editor.addEventListener('click',async event => {
  const action = event.target.closest('[data-history-action]')?.dataset.historyAction;
  if (!action || !screen.customerPurchases) return;
  if (action === 'apply' || action === 'reset') await applyCustomerPurchaseDates(action === 'reset');
  else {
    screen.customerPurchases.page += action === 'prev' ? -1 : 1;
    renderCustomerPurchases();
  }
});
editor.addEventListener('keydown',event => {
  if (event.key === 'Enter' && ['historyFrom','historyTo'].includes(event.target.name)) {
    event.preventDefault();
    applyCustomerPurchaseDates();
  }
});
editor.addEventListener('submit',async event => {
  event.preventDefault();
  const activeDialog = screen.dialog;
  if (!activeDialog) return;
  const {resource,row,requestId,remove} = activeDialog;
  const assistantState = resource === 'assistant/conversations' ? screen.assistant : null;
  const fields = new FormData(editor);
  const payload = Object.fromEntries(fields);
  if (resource === 'roles') payload.readPermissions = fields.getAll('readPermissions');
  if (resource === 'users' && !payload.copyRoleFrom) delete payload.copyRoleFrom;
  if (!row.id) payload.requestId = requestId;
  if (payload.active !== undefined) payload.active = payload.active === 'true';
  if (resource === 'suggestions') payload.asOf = screen.asOf || undefined;
  const button = document.getElementById('save-editor');
  const message = document.getElementById('editor-message');
  button.disabled = true;
  message.textContent = '';
  if (assistantState) assistantBusy(assistantState,'Eliminando la conversación…');
  try {
    const method = remove ? 'DELETE' : row.id ? 'PATCH' : 'POST';
    const result = await api(`${resource}${row.id ? '/'+encodeURIComponent(row.id) : ''}`,method,remove ? undefined : payload);
    if (assistantState) {
      if (screen.assistant === assistantState) {
        if (screen.dialog === activeDialog && dialog.open) dialog.close();
        removeFromAssistantHistory(assistantState,row.id);
        toast('Conversación eliminada de tu historial.');
      }
      return;
    }
    if (result.date && result.date > screen.asOf) screen.asOf = result.date;
    dialog.close();
    toast(remove ? 'Registro eliminado.' : 'Cambios guardados.');
    await load();
  } catch (error) {
    if (screen.dialog === activeDialog) message.textContent = error.message;
  }
  finally {
    if (assistantState) assistantBusy(assistantState,'');
    if (screen.dialog === activeDialog) button.disabled = false;
  }
});
for (const event of ['pointerover','focusin','click']) app.addEventListener(event,showAssistantChartValue);
app.addEventListener('click',async event => {
  if (screen.route === 'assistant') {
    for (const details of app.querySelectorAll('.assistant-reference[open], .assistant-examples[open]')) {
      if (!details.contains(event.target)) details.open = false;
    }
  }
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const {action,id} = button.dataset;
  try {
    if (action === 'open-prediction') {
      const state = screen.predictions;
      state.selected = { id, kind:button.dataset.kind };
      state.detail = null;
      await loadPredictionDetail(state.selected,state.cutoff);
    }
    if (action === 'retry-prediction') await loadPredictionDetail(screen.predictions.selected,screen.predictions.cutoff);
    if (action === 'calculate-prediction') await refreshSelectedPrediction(button);
    if (action === 'train-customer-models') await trainCustomerModels(button);
    if (action === 'retrain-monitored-model' || action === 'update-monitored-model') await updateMonitoredModel(button,id);
    if (action === 'new') await openForm(id);
    if (action === 'new-role') openRoleForm();
    if (action === 'edit-role') openRoleForm(screen.roles.roles.find(role => role.id === id));
    if (action === 'preview-role' || action === 'preview-user') await changePreview(button,{kind:action === 'preview-role' ? 'role' : 'user',id});
    if (action === 'edit') await openForm(screen.route,screen.dataset.find(row => row.id === id));
    if (action === 'remove') openRemoval(screen.route,id);
    if (action === 'detail') await openDetails(id);
    if (action === 'suggestion') await openSuggestion(id);
    if (action === 'report-area' && screen.route === 'reports' && screen.report) {
      screen.reportArea = id;
      app.innerHTML = reportPage(screen.report);
      updateOverviewUrl();
      app.querySelector('[data-action="report-area"][aria-pressed="true"]')?.focus({preventScroll:true});
      requestAnimationFrame(drawChart);
    }
    if (action === 'print') window.print();
    if (action === 'toggle-session-password') {
      const password = button.closest('form').elements.password;
      const reveal = password.type === 'password';
      password.type = reveal ? 'text' : 'password';
      button.textContent = reveal ? 'Ocultar' : 'Mostrar';
      button.setAttribute('aria-label',reveal ? 'Ocultar contraseña' : 'Mostrar contraseña');
    }
    if (action === 'start') await start();
    if (action === 'refresh') await load();
    if (action === 'toggle-operation-filters') setOperationFilterPanel(document.getElementById('operation-filter-panel').hidden);
    if (action === 'close-operation-filters') setOperationFilterPanel(false);
    if (action === 'clear-operation-filters') populateOperationFilters(button.form);
    if (action === 'assistant-cancel-research') screen.assistant.controller?.abort();
    if (action === 'assistant-example') {
      const form = document.getElementById('assistant-form');
      if (!screen.assistant.pending) {
        document.getElementById('assistant-examples').open = false;
        form.elements.message.value = button.dataset.question;
        form.elements.message.focus();
        if (!button.hasAttribute('data-prefix')) form.requestSubmit();
      }
    }
    if (action === 'assistant-toggle-history') {
      const open = !screen.assistant.historyOpen;
      screen.assistant.historyOpen = open;
      button.setAttribute('aria-expanded',String(open));
      button.closest('.assistant-history').toggleAttribute('data-collapsed',!open);
    }
    if (action === 'reset-assistant') {
      if (screen.assistant.pending) return;
      setAssistantConversation(screen.assistant,null);
      screen.assistant.historyOpen = false;
      app.innerHTML = assistantPage(screen.assistant);
      renderAssistantThread(screen.assistant);
      document.getElementById('assistant-form').elements.message.focus();
    }
    if (action === 'assistant-open') await openAssistantConversation(id);
    if (action === 'assistant-older') await openAssistantConversation(screen.assistant.id,true);
    if (action === 'assistant-delete' && !screen.assistant.pending) {
      const row = screen.assistant.overview.history.find(item => item.id === id);
      if (row) showDialog('Eliminar conversación',
        'Se quitará de tu historial. Administración conservará las preguntas y respuestas para auditoría.',
        `<p class="span-2">${esc(row.title)}</p>`,{resource:'assistant/conversations',row,remove:true},'Eliminar');
    }
    if (action === 'assistant-audit-older') await loadOlderAuditMessages(button);
    if (action === 'prev' || action === 'next') { screen.page += action === 'prev' ? -1 : 1; renderRows(); }
  } catch (error) { toast(error.message); }
});
app.addEventListener('input',event => {
  if (event.target.id === 'search') { screen.search = event.target.value; screen.page = 0; renderRows(); }
});
app.addEventListener('keydown',event => {
  if (event.key !== 'Escape') return;
  const assistantTool = event.target.closest('.assistant-reference[open], .assistant-examples[open]');
  if (assistantTool) {
    event.preventDefault();
    assistantTool.open = false;
    assistantTool.querySelector('summary').focus();
  } else if (event.target.closest('#operation-filter-panel')) {
    event.preventDefault();
    setOperationFilterPanel(false);
  }
});
app.addEventListener('change',event => {
  if (screen.route === 'imports') changeWorkbookMapping(event);
  if (event.target.matches('#assistant-provider-form [name="provider"]')) {
    const form = event.target.form;
    const sameProvider = form.dataset.provider === event.target.value;
    form.elements.model.value = sameProvider ? form.dataset.model : '';
    form.elements.apiKey.required = !sameProvider || form.dataset.configured !== 'true';
  }
  if (event.target.id === 'display-currency' && ['COP','USD'].includes(event.target.value)) {
    const form = document.getElementById('cutoff-form');
    const pendingStart = form.elements.from.value;
    const pendingEnd = form.elements.cutoff.value;
    screen.displayCurrency = event.target.value;
    app.innerHTML = screen.route === 'reports' ? reportPage(screen.report) : summaryPage(screen.dashboard);
    const updatedForm = document.getElementById('cutoff-form');
    updatedForm.elements.from.value = pendingStart;
    updatedForm.elements.cutoff.value = pendingEnd;
    updateOverviewUrl();
    document.getElementById('display-currency').focus({preventScroll:true});
    requestAnimationFrame(drawChart);
  }
});
app.addEventListener('submit',async event => {
  if (event.target.matches('#operation-filters')) {
    event.preventDefault();
    applyOperationFilters(event.target);
    return;
  }
  if (event.target.id === 'assistant-form') {
    event.preventDefault();
    await askAssistant(event.target,event.submitter?.id === 'assistant-research');
    return;
  }
  if (event.target.id === 'prediction-search') {
    event.preventDefault();
    await searchPredictions(event.target);
    return;
  }
  if (['workbook-upload','workbook-map','workbook-confirm'].includes(event.target.id)) {
    event.preventDefault();
    await submitWorkbook(event.target);
    return;
  }
  if (event.target.id === 'login-form' || event.target.id === 'setup-form') {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('button[type="submit"]');
    if (button.disabled) return;
    const label = button.textContent;
    const setup = form.id === 'setup-form';
    button.disabled = true;
    button.textContent = setup ? 'Creando cuenta…' : 'Ingresando…';
    form.setAttribute('aria-busy','true');
    const message = document.getElementById('session-error');
    message.textContent = '';
    const endpoint = setup ? 'setup' : 'login';
    try {
      await showSession(await api(endpoint,'POST',Object.fromEntries(new FormData(form))),{ signingIn:true });
    } catch (error) { message.textContent = error.message; }
    finally {
      form.setAttribute('aria-busy','false');
      button.textContent = label;
      button.disabled = false;
    }
    return;
  }
  if (event.target.id === 'cutoff-form') {
    event.preventDefault();
    await applyCutoff(event.target);
    return;
  }
  if (event.target.id === 'assistant-provider-form') {
    event.preventDefault();
    const form = event.target;
    const message = form.querySelector('#assistant-provider-error');
    const buttons = [...form.querySelectorAll('[type="submit"]')];
    const remove = event.submitter?.value === 'remove';
    buttons.forEach(button => { button.disabled = true; });
    message.textContent = '';
    try {
      const provider = await api('assistant/provider',remove ? 'DELETE' : 'PATCH',
        remove ? undefined : Object.fromEntries(new FormData(form)));
      if (form.isConnected) {
        form.closest('#assistant-provider-settings').outerHTML = assistantProviderPanel(provider);
        document.querySelector('#assistant-provider-form button[type="submit"]').focus();
        toast(remove ? 'Ollama quedó como proveedor del asistente.' : 'Proveedor del asistente guardado.');
      }
    } catch (error) { message.textContent = error.message; }
    finally { buttons.forEach(button => { button.disabled = false; }); }
    return;
  }
  if (event.target.id !== 'settings-form') return;
  event.preventDefault();
  const message = document.getElementById('settings-error');
  const data = Object.fromEntries([...new FormData(event.target)].map(([name,value]) => [name,Number(value)]));
  try { await api('settings','PATCH',data); toast('Configuración guardada.'); }
  catch (error) { message.textContent = error.message; }
});
window.addEventListener('resize',drawChart);
window.addEventListener('green-theme-change',drawChart);
window.addEventListener('beforeprint',drawChart);
window.addEventListener('afterprint',drawChart);
let navigationRequest = 0;
window.addEventListener('hashchange',async () => {
  const request = ++navigationRequest;
  setMenuOpen(false);
  setProfileOpen(false);
  const refreshed = await refreshPermissions().catch(() => false);
  if (request === navigationRequest && !refreshed) changeRoute();
});
start();
