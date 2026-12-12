import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createAssistant } from '../../src/assistant/assistant.mjs';
import { createAssistantProvider } from '../../src/assistant/assistant-provider.mjs';
import { createServer } from '../../src/server.mjs';
import { createService } from '../../src/core/service.mjs';

const chromium = process.env.GREEN_CHROME;

async function waitFor(description, probe, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`Tiempo agotado esperando ${description}.`);
}

async function devTools(address) {
  const socket = new WebSocket(address);
  await once(socket,'open');
  let sequence = 0;
  const responses = new Map();
  socket.addEventListener('message',event => {
    const message = JSON.parse(event.data);
    responses.get(message.id)?.(message);
  });
  function command(method,params = {}) {
    const id = ++sequence;
    return new Promise((resolve,reject) => {
      const timeout = setTimeout(() => {
        responses.delete(id);
        reject(new Error(`Sin respuesta de Chrome para ${method}.`));
      },10000);
      responses.set(id,message => {
        clearTimeout(timeout);
        responses.delete(id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      });
      socket.send(JSON.stringify({id,method,params}));
    });
  }
  async function evaluate(expression,{awaitPromise = false} = {}) {
    const result = await command('Runtime.evaluate',{expression,awaitPromise,returnByValue:true});
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  return { command,evaluate,close:() => socket.close() };
}

test('Chrome abre la app, guarda una venta, consulta el informe, imprime y verifica el pronóstico con PostgreSQL', {
  skip: chromium ? false : 'Configura GREEN_CHROME con la ruta de Chrome para ejecutar la prueba de navegador.',
  timeout: 105000,
}, async t => {
  const root = await realpath(tmpdir());
  const directory = await mkdtemp(join(root,'green-browser-'));
  const options = { file:join(directory,'state.json'), databaseUrl:'' };
  if (process.env.GREEN_PGLITE_MODULE) {
    const { PGlite } = await import(pathToFileURL(process.env.GREEN_PGLITE_MODULE).href);
    const db = new PGlite();
    const query = (sql, params) => sql.startsWith('BEGIN;') ? db.exec(sql) : db.query(sql, params);
    let available = Promise.resolve();
    async function connect() {
      const previous = available;
      let release;
      available = new Promise(resolve => { release = resolve; });
      await previous;
      return { query, release };
    }
    options.databasePool = {
      connect, end: () => db.close(),
      async query(sql, params) {
        const client = await connect();
        try { return await client.query(sql, params); }
        finally { client.release(); }
      },
    };
  }
  const service = await createService(options);
  for (const resource of ['forecast', 'purchase-forecast', 'churn-forecast']) {
    const predict = service[resource];
    service[resource] = async query => {
      try { return await predict(query); }
      catch (error) {
        t.diagnostic(error.cause?.stderr || error.message);
        throw error;
      }
    };
  }
  const assistant = createAssistant(service,{plan:null});
  const provider = createAssistantProvider(join(directory,'openai-provider.json'));
  const server = createServer(service,undefined,assistant,provider).listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const profile = join(directory,'profile');
  const browser = spawn(chromium,[
    '--headless','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-extensions',
    '--disable-background-networking','--disable-component-update','--disable-sync',
    `--user-data-dir=${profile}`,'--remote-debugging-port=0','about:blank',
  ],{ windowsHide:true,stdio:['ignore','ignore','pipe'] });
  let browserError = '';
  browser.stderr.on('data',chunk => { browserError = (browserError + chunk).slice(-1600); });
  const exited = once(browser,'exit');
  exited.catch(error => { browserError = error.message; });
  let cdp;
  t.after(async () => {
    cdp?.close();
    if (browser.exitCode === null && browser.pid) browser.kill();
    if (browser.pid) await exited;
    const closed = once(server,'close');
    server.close();
    server.closeAllConnections();
    await closed;
    await service.close();
    const resolved = await realpath(directory);
    assert.equal(dirname(resolved),root);
    assert.match(basename(resolved),/^green-browser-/);
    await rm(resolved,{recursive:true,maxRetries:6,retryDelay:150});
  });

  const port = await waitFor('el puerto de depuración de Chrome',async () => {
    if (browser.exitCode !== null || !browser.pid) throw new Error(`Chrome terminó: ${browserError}`);
    const active = await readFile(join(profile,'DevToolsActivePort'),'utf8').catch(error => {
      if (!['ENOENT','EBUSY'].includes(error.code)) throw error;
      return '';
    });
    return Number(active.split('\n')[0]);
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  cdp = await devTools(targets.find(item => item.type === 'page').webSocketDebuggerUrl);
  const { command,evaluate } = cdp;
  const visible = (selector) => waitFor(selector,() => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`));
  const toggleTheme = () => evaluate("document.getElementById('theme-toggle').click()");
  const toggleProfile = () => evaluate("document.getElementById('profile-toggle').click()");
  const openOperationFilters = () => evaluate("document.querySelector('[data-action=toggle-operation-filters]').click()");
  const logoutFromProfile = async () => {
    await toggleProfile();
    await evaluate("document.querySelector('#profile-menu:not([hidden]) #logout').click()");
  };
  await command('Page.enable');
  await command('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]});
  await command('Page.navigate',{ url:origin });
  await visible('#setup-form');
  await waitFor('el logotipo oficial',() => evaluate("document.querySelector('.auth-wordmark img')?.naturalWidth > 0"));
  const viewport = (width,height) => command('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
  await viewport(1024,600);
  assert.equal(await evaluate(`(() => {
    const brand = document.querySelector('.auth-identity');
    const form = document.querySelector('#setup-form');
    const theme = document.querySelector('#theme-toggle');
    return brand.getBoundingClientRect().right <= form.getBoundingClientRect().left
      && theme.getBoundingClientRect().bottom < brand.getBoundingClientRect().top
      && theme.innerText.trim() === 'Modo claro'
      && theme.getAttribute('aria-label') === 'Activar modo claro'
      && getComputedStyle(document.documentElement).colorScheme === 'dark'
      && document.querySelector('#session-password-help').textContent.includes('12 caracteres');
  })()`),true,'El alta inicial muestra la marca y sigue el tema del sistema.');
  await toggleTheme();
  await command('Page.reload');
  await waitFor('la recarga del alta inicial',() => evaluate(`
    performance.getEntriesByType('navigation')[0]?.type === 'reload' && Boolean(document.querySelector('#setup-form'))
  `));
  assert.equal(await evaluate(`(() => {
    const theme = document.querySelector('#theme-toggle');
    return getComputedStyle(document.documentElement).colorScheme === 'light'
      && theme.innerText.trim() === 'Modo oscuro'
      && theme.getAttribute('aria-label') === 'Activar modo oscuro';
  })()`),true,'Al recargar se conservan el tema elegido y la etiqueta de la siguiente acción.');
  await command('Emulation.clearDeviceMetricsOverride');
  t.diagnostic('Formulario inicial renderizado.');
  await evaluate(`(() => {
    const form = document.querySelector('#setup-form');
    form.elements.displayName.value = 'Usuario de prueba';
    form.elements.username.value = 'usuario-prueba';
    form.elements.password.value = 'Contraseña sintética 2026';
    form.requestSubmit();
  })()`);
  await visible('#cutoff-form');
  assert.equal(await evaluate(`(() => {
    const toggle = document.getElementById('profile-toggle');
    const theme = document.getElementById('theme-toggle');
    return toggle.textContent.trim() === 'UP' && toggle.getAttribute('aria-expanded') === 'false'
      && getComputedStyle(toggle).borderRadius === '50%' && document.getElementById('profile-menu').hidden
      && theme.nextElementSibling.id === 'session-user' && theme.getClientRects().length > 0;
  })()`),true,'El selector de tema está visible junto al avatar con el perfil cerrado.');
  await toggleProfile();
  assert.equal(await evaluate(`(() => {
    const panel = document.getElementById('profile-menu');
    return !panel.hidden && panel.textContent.includes('Usuario de prueba')
      && panel.textContent.includes('@usuario-prueba') && panel.textContent.includes('Administración')
      && panel.querySelector('#profile-end-preview').hidden;
  })()`),true,'El perfil muestra los datos y las acciones de la cuenta activa.');
  const chartColors = String.raw`(() => {
    const canvas = document.querySelector('#trend-chart');
    const pixels = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    const colors = [...document.querySelectorAll('.legend i')].map(key =>
      getComputedStyle(key).backgroundColor.match(/\d+/g).map(Number));
    return colors.length === 4 && colors.every(([r,g,b]) => {
      for (let ix = 0; ix < pixels.length; ix += 4) {
        if (pixels[ix] === r && pixels[ix+1] === g && pixels[ix+2] === b && pixels[ix+3] === 255) return true;
      }
      return false;
    });
  })()`;
  await evaluate("document.getElementById('edit-profile').focus()");
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  assert.equal(await evaluate("document.getElementById('profile-menu').hidden && document.activeElement.id === 'profile-toggle'"),true,
    'Escape cierra el perfil y devuelve el foco al avatar.');
  await toggleTheme();
  await waitFor('las tres barras y la línea de ganancia redibujadas con la leyenda oscura',() => evaluate(chartColors));
  assert.equal(await evaluate(`(() => {
    const point = document.querySelector('.chart-point--line[href*="from=2026-10-01"]');
    return !point.hidden && point.getBoundingClientRect().height > 0
      && point.getAttribute('aria-label').includes('Ganancia bruta estimada')
      && document.querySelector('.chart-details table').textContent.includes('Costos estimados COP');
  })()`),true,'El panel muestra el punto de ganancia y los costos con sus valores mensuales.');
  await viewport(1160,750);
  const profitMarker = '.chart-point--line[href*="from=2026-10-01"]';
  const purchasesBar = '.chart-point[href^="#purchases?"][href*="from=2026-10-01"]';
  const overlap = await evaluate(`(() => {
    const marker = document.querySelector(${JSON.stringify(profitMarker)});
    marker.closest('.chart-plot').scrollIntoView({block:'center'});
    const mark = marker.getBoundingClientRect();
    const bar = document.querySelector(${JSON.stringify(purchasesBar)}).getBoundingClientRect();
    const x = mark.left + mark.width / 2;
    const y = mark.top + mark.height / 2;
    return {marker:{x,y},bar:{x,y:bar.bottom-3},
      sharesBar:bar.left < x && x < bar.right && bar.top < y && mark.bottom < bar.bottom-3};
  })()`);
  assert.ok(overlap.sharesBar,'El punto de ganancia está encima de la barra de compras de octubre.');
  const tooltipVisible = selector => evaluate(`
    getComputedStyle(document.querySelector(${JSON.stringify(selector + ' .chart-tooltip')})).visibility === 'visible'
  `);
  await command('Input.dispatchMouseEvent',{type:'mouseMoved',...overlap.bar});
  await waitFor('el detalle de la barra de compras fuera del punto',() => tooltipVisible(purchasesBar));
  await command('Input.dispatchMouseEvent',{type:'mouseMoved',...overlap.marker});
  await waitFor('el detalle de ganancia al mover el cursor desde la barra al punto',() => tooltipVisible(profitMarker),3000);
  assert.equal(await tooltipVisible(purchasesBar),false,'Al entrar al punto se oculta el detalle de compras.');
  await viewport(320,640);
  await toggleProfile();
  assert.equal(await evaluate(`(() => {
    const panel = document.getElementById('profile-menu');
    const theme = document.querySelector('#theme-toggle');
    return !panel.hidden && panel.getBoundingClientRect().left >= 0
      && theme.innerText.trim() === 'Modo claro' && theme.getClientRects().length > 0
      && theme.getBoundingClientRect().right < document.getElementById('profile-toggle').getBoundingClientRect().left
      && document.getElementById('logout').getBoundingClientRect().right <= innerWidth
      && document.documentElement.scrollWidth <= innerWidth;
  })()`),true,'En móvil caben el selector de tema y el perfil sin desbordar la pantalla.');
  await toggleProfile();
  t.diagnostic('Sesión iniciada y tablero cargado.');
  await viewport(1024,540);
  const workspaceWidth = await evaluate("document.querySelector('.workspace').getBoundingClientRect().width");
  const toggleNavigation = () => evaluate("document.getElementById('toggle-menu').click()");
  const sidebarCollapsed = () => evaluate(`(() => {
    const toggle = document.getElementById('toggle-menu');
    return document.getElementById('navigation')?.hidden && toggle?.getAttribute('aria-expanded') === 'false'
      && toggle.getAttribute('aria-label') === 'Mostrar navegación' && toggle.getClientRects().length > 0
      && document.querySelector('.workspace').getBoundingClientRect().width > ${workspaceWidth}
      && document.getElementById('menu-scrim').hidden && !document.getElementById('content').inert;
  })()`);
  await toggleNavigation();
  assert.equal(await sidebarCollapsed(),true,'Ocultar la barra recupera su ancho y mantiene disponible el control.');
  const beforeReload = await evaluate('performance.timeOrigin');
  await command('Page.reload');
  await waitFor('la barra permanece plegada después de recargar',async () =>
    await evaluate('performance.timeOrigin') > beforeReload && await sidebarCollapsed());
  await viewport(390,700);
  await waitFor('el botón vuelve a controlar el menú móvil',() => evaluate("document.getElementById('toggle-menu').title === 'Abrir menú'"));
  await toggleNavigation();
  assert.equal(await evaluate("!document.getElementById('navigation').hidden && document.getElementById('content').inert"),true);
  await viewport(1024,540);
  await waitFor('se recupera la preferencia de escritorio al salir de móvil',sidebarCollapsed);
  await toggleNavigation();
  assert.equal(await evaluate(`(() => {
    const toggle = document.getElementById('toggle-menu');
    return !document.getElementById('navigation').hidden && toggle.getAttribute('aria-expanded') === 'true'
      && toggle.getAttribute('aria-label') === 'Ocultar navegación'
      && document.querySelector('.workspace').getBoundingClientRect().width === ${workspaceWidth};
  })()`),true,'Mostrar la barra restaura el espacio original y el estado accesible.');
  t.diagnostic('Barra lateral verificada en escritorio, tras recargar y al cambiar de tamaño.');
  await evaluate("document.querySelector('#menu a[href=\"#settings\"]').click()");
  await visible('#assistant-provider-form input[type="password"]');
  await evaluate(`(() => {
    const form = document.getElementById('assistant-provider-form');
    form.elements.apiKey.value = 'sk-clave-ficticia-de-pruebas';
    form.requestSubmit();
  })()`);
  await waitFor('la configuración se guarda sin volver a mostrar la clave',() => evaluate(`
    document.querySelector('#assistant-provider-settings')?.textContent.includes('OpenAI como principal')
      && document.querySelector('#assistant-provider-form [name="apiKey"]').value === ''
  `));
  assert.equal(await evaluate(`(() => {
    const form = document.getElementById('assistant-provider-form');
    form.elements.provider.value = 'gemini';
    form.elements.provider.dispatchEvent(new Event('change',{bubbles:true}));
    const cleared = form.elements.apiKey.required && form.elements.model.value === '';
    form.elements.apiKey.value = 'AIza-clave-ficticia-de-pruebas';
    form.elements.model.value = 'gemini-4-hydrogen';
    form.requestSubmit();
    return cleared;
  })()`),true);
  await waitFor('se activa Gemini y la clave sigue oculta',() => evaluate(`
    document.querySelector('#assistant-provider-settings')?.textContent.includes('Gemini como principal')
      && document.querySelector('#assistant-provider-form [name="provider"]').value === 'gemini'
      && document.querySelector('#assistant-provider-form [name="apiKey"]').value === ''
  `));
  await evaluate("document.querySelector('#assistant-provider-form button[value=remove]').click()");
  await waitFor('quitar la clave restaura Ollama',() => evaluate(`
    document.querySelector('#assistant-provider-settings')?.textContent.includes('Ollama local activo')
  `));
  t.diagnostic('Configuración del proveedor comprobada desde Administración.');
  assert.equal(await evaluate(`(() => {
    const menu = document.getElementById('menu');
    const audit = menu.querySelector('a[href="#assistant-audit"]');
    menu.scrollTop = menu.scrollHeight;
    return menu.scrollHeight > menu.clientHeight && audit.getBoundingClientRect().bottom <= menu.getBoundingClientRect().bottom
      && document.getElementById('navigation').getBoundingClientRect().bottom <= innerHeight;
  })()`),true,'El menú de Administración debe permitir llegar a la última opción dentro de la ventana.');
  await evaluate("document.querySelector('#menu a[href=\"#assistant-audit\"]').click()");
  await waitFor('la última opción abre la auditoría en una ventana baja', () => evaluate(`
    document.querySelector('#content h1')?.textContent === 'Auditoría de chats'
      && document.querySelector('#content .empty')?.textContent.includes('Sin resultados')
      && document.querySelector('#menu [aria-current=page]')?.getAttribute('href') === '#assistant-audit'
  `));
  await viewport(780,600);
  await toggleProfile();
  assert.equal(await evaluate(`(() => {
    const user = document.getElementById('session-name');
    const original = user.textContent;
    user.textContent = 'Nombre de administrador de prueba '.repeat(3);
    const logout = document.getElementById('logout');
    const fits = logout.getClientRects().length > 0 && logout.getBoundingClientRect().right <= innerWidth
      && document.documentElement.scrollWidth <= innerWidth;
    user.textContent = original;
    return fits;
  })()`),true,'El menú de perfil mantiene visible el cierre de sesión con nombres largos.');
  await evaluate("document.getElementById('breadcrumb').click()");
  assert.equal(await evaluate("document.getElementById('profile-menu').hidden"),true,'Un clic fuera cierra el perfil.');
  await command('Emulation.clearDeviceMetricsOverride');
  await evaluate("location.hash = 'inicio'");
  await visible('#cutoff-form');
  await evaluate(`document.querySelector('[data-action="new"][data-id="sales"]').click()`);
  await visible('#editor[open]');
  const { clientId, productId } = await evaluate(`(() => {
    const form = document.querySelector('#edit-form');
    form.elements.productId.selectedIndex = 1;
    form.elements.clientId.selectedIndex = 1;
    form.elements.quantity.value = '2';
    form.elements.unitPrice.value = '50000';
    form.requestSubmit();
    return { clientId:form.elements.clientId.value, productId:form.elements.productId.value };
  })()`);
  await waitFor('el acumulado actualizado', () => evaluate("document.querySelector('.kpi strong')?.textContent.includes('217.255.424')"));
  await service.create('sales',{
    clientId, productId, status:'voided', currency:'COP', quantity:'3', unitPrice:'321', date:'2026-10-31',
  });
  await evaluate("location.hash = 'suppliers'");
  await visible('[data-action="new"][data-id="suppliers"]');
  await evaluate("document.querySelector('[data-action=new][data-id=suppliers]').click()");
  await visible('#editor[open]');
  await evaluate(`(() => {
    const form = document.querySelector('#edit-form');
    form.elements.id.value = 'PRUEBA-PROVEEDOR';
    form.elements.name.value = 'Proveedor de prueba';
    form.requestSubmit();
  })()`);
  await visible('#results a[href*="supplierId=PRUEBA-PROVEEDOR"]');
  assert.equal(await evaluate(`(() => {
    const form = document.querySelector('#operation-filters');
    const panel = form.closest('#operation-filter-panel');
    const open = document.querySelector('[data-action=toggle-operation-filters]');
    const count = document.querySelector('#operation-filter-count');
    const initial = count.textContent;
    const table = document.querySelector('#results table');
    const top = table.getBoundingClientRect().top + scrollY;
    open.click();
    const bounds = table.getBoundingClientRect();
    const outline = panel.getBoundingClientRect();
    const floats = bounds.top + scrollY === top && outline.top < bounds.bottom
      && outline.bottom > bounds.top && outline.left < bounds.right && outline.right > bounds.left;
    form.elements.id.value = 'PRUEBA-PROVEEDOR';
    const draft = floats && !panel.hidden && open.getAttribute('aria-expanded') === 'true'
      && count.textContent === initial && !panel.contains(count) && !document.querySelector(':modal');
    form.requestSubmit();
    const onlySelected = panel.hidden && count.textContent === '1 registro' && open.textContent.includes('Filtros (1)')
      && document.querySelector('#results tbody td:first-child').textContent === 'Proveedor de prueba';
    open.click();
    const restored = form.elements.id.value === 'PRUEBA-PROVEEDOR';
    form.querySelector('[data-action="clear-operation-filters"]').click();
    const clearedDraft = !form.elements.id.value && count.textContent === '1 registro';
    form.requestSubmit();
    return draft && onlySelected && restored && clearedDraft && count.textContent === initial;
  })()`),true);
  await evaluate("document.querySelector('#results a[href*=\"supplierId=PRUEBA-PROVEEDOR\"]').click()");
  await visible('[data-action="new"][data-id="purchases"]');
  await evaluate("document.querySelector('[data-action=new][data-id=purchases]').click()");
  await visible('#editor[open] [name="supplierId"]');
  await evaluate(`(() => {
    const form = document.querySelector('#edit-form');
    form.elements.productId.value = ${JSON.stringify(productId)};
    form.elements.supplierId.value = 'PRUEBA-PROVEEDOR';
    form.elements.quantity.value = '3';
    form.elements.unitPrice.value = '321';
    form.elements.status.value = 'voided';
    form.requestSubmit();
  })()`);
  await waitFor('compra vinculada al proveedor nuevo', () => evaluate(`
    !document.querySelector('#editor').open
      && document.querySelector('#results a[href*="id=PRUEBA-PROVEEDOR"]')?.textContent === 'Proveedor de prueba'
      && document.querySelector('#results tbody tr')?.textContent.includes('Anulada')
  `));
  await openOperationFilters();
  assert.equal(await evaluate(`(() => {
    const form = document.querySelector('#operation-filters');
    form.elements.supplier.value = 'id:PRUEBA-PROVEEDOR';
    form.elements.status.value = 'confirmed';
    form.requestSubmit();
    const noConfirmed = document.querySelector('#operation-filter-count').textContent === '0 registros';
    document.querySelector('[data-action=toggle-operation-filters]').click();
    form.elements.status.value = 'voided';
    form.requestSubmit();
    return noConfirmed && document.querySelector('#operation-filter-count').textContent === '1 registro';
  })()`),true);
  await evaluate(`document.querySelector('#results a[href*="id=PRUEBA-PROVEEDOR"]').click()`);
  await visible('#results a[href*="supplierId=PRUEBA-PROVEEDOR"]');
  assert.equal(await evaluate(`(() => {
    const name = document.querySelector('#results tbody td:first-child strong');
    if (name?.textContent !== 'Proveedor de prueba') return false;
    name.click();
    return !document.querySelector('#editor').open;
  })()`),true);
  await evaluate(`document.querySelector('[data-action="remove"][data-id="PRUEBA-PROVEEDOR"]').click()`);
  await visible('#editor[open] #save-editor:not([hidden])');
  assert.match(await evaluate("document.getElementById('editor-summary').textContent"),/quedarán en el historial/);
  await evaluate("document.getElementById('save-editor').click()");
  await waitFor('proveedor eliminado del catálogo', () => evaluate(`
    !document.querySelector('#editor').open && !document.querySelector('[data-id="PRUEBA-PROVEEDOR"]')
  `));
  await evaluate("location.hash = 'purchases?supplierId=PRUEBA-PROVEEDOR'");
  await waitFor('compra histórica conservada', () => evaluate(`
    document.querySelector('#results tbody tr')?.textContent.includes('Proveedor eliminado')
  `));
  await evaluate("document.querySelector('#results [data-action=edit]').click()");
  await visible('#editor[open] [name="supplierId"]');
  assert.equal(await evaluate("document.querySelector('#editor [name=supplierId]').value"),'PRUEBA-PROVEEDOR');
  await evaluate("document.getElementById('cancel-editor').click()");
  await service.create('stock',{productId,quantity:'22',date:'2026-10-31'});
  t.diagnostic('Venta guardada y tablero actualizado.');
  await evaluate("location.hash = 'sales'");
  await visible('#operation-filters [name="clientId"]');
  const sales = await service.list('sales');
  const saleAmounts = sales.map(row => Number(row.amountCop));
  const saleDates = sales.map(row => row.date).sort();
  assert.deepEqual(await evaluate(`(() => {
    const header = index => document.querySelector('#results [data-sort-column="' + index + '"]');
    const top = index => document.querySelector('#results tbody tr').cells[index].textContent;
    const amount = () => Number(top(5).replace(/[^0-9,-]/g,'').replace(',','.'));
    document.querySelector('#results [data-action="next"]').click();
    header(5).click();
    const low = amount();
    const firstPage = document.querySelector('#results .pagination').textContent.includes('Página 1');
    header(5).click();
    const high = amount();
    const direction = header(5).parentElement.getAttribute('aria-sort');
    header(0).click();
    const oldest = top(0);
    header(0).click();
    return {low,high,direction,oldest,newest:top(0),firstPage,
      actionSorted:Boolean(document.querySelector('#results [data-sort-column="7"]'))};
  })()`),{
    low:Math.min(...saleAmounts),high:Math.max(...saleAmounts),direction:'descending',firstPage:true,actionSorted:false,
    oldest:new Date(saleDates[0]+'T12:00:00Z').toLocaleDateString('es-CO',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}),
    newest:new Date(saleDates.at(-1)+'T12:00:00Z').toLocaleDateString('es-CO',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}),
  });
  const expectedOrder = sales.toSorted((a,b) => b.date.localeCompare(a.date) || Number(b.amountCop) - Number(a.amountCop));
  const ordered = await evaluate(`(() => {
    const select = index => document.querySelector('#results [data-sort-column="' + index + '"]');
    const toggle = () => document.querySelector('#results [data-sort-multiple]');
    const ids = () => [...document.querySelectorAll('#results tbody [data-action="edit"]')].map(button => button.dataset.id);
    const criteria = () => JSON.parse(document.querySelector('#results table').dataset.sortOrder);
    toggle().click();
    select(5).click();
    select(5).click();
    const first = ids();
    const priorities = [0,5].map(index => select(index).querySelector('.sort-priority')?.textContent);
    document.querySelector('#results [data-action="next"]').click();
    const second = ids();
    select(5).click();
    const removed = criteria();
    toggle().click();
    select(5).dispatchEvent(new MouseEvent('click',{bubbles:true,shiftKey:true}));
    const addedWithShift = criteria();
    document.querySelector('#results [data-clear-table-sort]').click();
    return {first,second,priorities,removed,addedWithShift,reset:criteria(),focused:document.activeElement === toggle()};
  })()`);
  assert.deepEqual(ordered,{
    first:expectedOrder.slice(0,12).map(row => row.id),second:expectedOrder.slice(12,24).map(row => row.id),
    priorities:['1','2'],removed:[{column:0,direction:'desc'}],
    addedWithShift:[{column:0,direction:'desc'},{column:5,direction:'asc'}],reset:[],focused:true,
  });
  await openOperationFilters();
  assert.equal(await evaluate(`(() => {
    const form = document.querySelector('#operation-filters');
    form.elements.status.value = 'confirmed';
    form.elements.clientId.value = ${JSON.stringify(clientId)};
    form.elements.from.value = '32/10/2026';
    form.requestSubmit();
    const error = !form.closest('#operation-filter-panel').hidden && form.querySelector('#operation-filter-message').textContent.includes('DD/MM/AAAA');
    form.elements.from.value = '31/10/2026';
    form.requestSubmit();
    const rows = [...document.querySelectorAll('#results tbody tr')];
    return error && !form.elements.from.hasAttribute('aria-invalid') && rows.length > 0
      && rows.every(row => row.cells[0].textContent.includes('31 de oct') && row.textContent.includes('Confirmada'));
  })()`),true);

  await evaluate("location.hash = 'products'");
  await visible('#operation-filters [name="category"]');
  await openOperationFilters();
  assert.equal(await evaluate(`(() => {
    const option = document.querySelector('#operation-filters [name="category"]');
    option.selectedIndex = 1;
    option.form.requestSubmit();
    const rows = [...document.querySelectorAll('#results tbody tr')];
    return Boolean(option.value && rows.length && rows.every(row => row.cells[1].textContent === option.value));
  })()`),true);

  await evaluate("location.hash = 'stock'");
  await visible('#operation-filters [name="balance"]');
  await openOperationFilters();
  assert.equal(await evaluate(`(() => {
    const form = document.querySelector('#operation-filters');
    form.elements.productId.value = ${JSON.stringify(productId)};
    form.requestSubmit();
    const before = document.querySelector('#operation-filter-count').textContent;
    document.querySelector('[data-action=toggle-operation-filters]').click();
    form.elements.asOf.value = '30/10/2026';
    form.requestSubmit();
    return before === '1 producto · 1 conteo'
      && document.querySelector('#operation-filter-count').textContent === '1 producto · 0 conteos';
  })()`),true);
  await viewport(320,700);
  await openOperationFilters();
  assert.equal(await evaluate(`(() => {
    const panel = document.getElementById('operation-filter-panel');
    const bounds = panel.getBoundingClientRect();
    return !panel.hidden && bounds.left >= 0 && bounds.right <= innerWidth
      && panel.scrollWidth <= panel.clientWidth && document.documentElement.scrollWidth <= innerWidth;
  })()`),true,'El panel integrado de filtros cabe en móvil.');
  await command('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await command('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  assert.equal(await evaluate("document.getElementById('operation-filter-panel').hidden && document.activeElement.dataset.action === 'toggle-operation-filters'"),true,
    'Escape pliega el panel y devuelve el foco al botón Filtros.');
  await command('Emulation.clearDeviceMetricsOverride');

  await evaluate("location.hash = 'clients'");
  await visible('#operation-filters [name="city"]');
  await openOperationFilters();
  assert.equal(await evaluate(`(() => {
    const form = document.querySelector('#operation-filters');
    const city = form.elements.city;
    const open = document.querySelector('[data-action=toggle-operation-filters]');
    city.selectedIndex = 1;
    form.requestSubmit();
    const appliedCity = city.value;
    const rows = [...document.querySelectorAll('#results tbody tr')];
    const filtered = Boolean(appliedCity && rows.length && rows.every(row => row.cells[2].textContent === appliedCity));
    open.click();
    form.querySelector('[data-action="clear-operation-filters"]').click();
    open.click();
    const collapsed = open.getAttribute('aria-expanded') === 'false';
    open.click();
    return filtered && collapsed && city.value === appliedCity;
  })()`),true);
  await evaluate(`(() => {
    const form = document.querySelector('#operation-filters');
    form.querySelector('[data-action="clear-operation-filters"]').click();
    form.elements.search.value = ${JSON.stringify(clientId)};
    form.requestSubmit();
    document.querySelector('[data-action="detail"]').click();
  })()`);
  await waitFor('la venta en la ficha', () => evaluate("document.querySelector('#editor[open] table')?.textContent.includes('100.000')"));
  assert.equal(await evaluate(`(() => {
    const target = document.querySelector('#customer-purchases-results');
    target.querySelector('[data-sort-column="4"]').click();
    const button = target.querySelector('[data-sort-column="4"]');
    return button.parentElement.getAttribute('aria-sort') === 'ascending' && document.activeElement === button;
  })()`),true);
  await evaluate(`(() => {
    const form = document.querySelector('#edit-form');
    form.elements.historyFrom.value = '31/10/2026';
    form.elements.historyTo.value = '31/10/2026';
    form.querySelector('[data-history-action="apply"]').click();
  })()`);
  await waitFor('compras confirmadas y anuladas en el rango de la ficha', () => evaluate(`(() => {
    const result = document.querySelector('#customer-purchases-results');
    return result.querySelector('.history-period')?.textContent.startsWith('Del 31 de oct')
      && result.querySelector('table')?.textContent.includes('Confirmada')
      && result.querySelector('table')?.textContent.includes('Anulada')
      && ![...result.querySelectorAll('tbody tr')].some(row => !row.cells[0].textContent.includes('31 de oct'));
  })()`));
  await evaluate(`(() => {
    const status = document.querySelector('[name="historyStatus"]');
    status.value = 'voided';
    status.dispatchEvent(new Event('change',{bubbles:true}));
    const form = document.querySelector('#edit-form');
    form.elements.historyFrom.value = '01/11/2026';
    form.querySelector('[data-history-action="apply"]').click();
  })()`);
  assert.equal(await evaluate(`(() => {
    const result = document.querySelector('#customer-purchases-results');
    const rows = [...result.querySelectorAll('tbody tr')];
    return rows.length > 0 && rows.every(row => row.cells[3].textContent === 'Anulada')
      && document.querySelector('#history-message').textContent.includes('Desde debe ser igual o anterior');
  })()`),true);
  await viewport(390,700);
  assert.equal(await evaluate("document.querySelector('#editor').getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth <= innerWidth"),true);
  await command('Emulation.clearDeviceMetricsOverride');
  t.diagnostic('Ficha comercial verificada.');
  await evaluate("document.querySelector('#cancel-editor').click(); location.hash = 'inicio'");
  await visible('#cutoff-form');
  await evaluate(`(() => {
    const form = document.querySelector('#cutoff-form');
    form.elements.from.value = '31/10/2026';
    form.elements.cutoff.value = '31/10/2026';
    form.requestSubmit();
  })()`);
  await waitFor('rango aplicado en el panel y enlace a ventas anuladas', () => evaluate(`
    location.hash.includes('from=2026-10-31')
      && document.querySelector('.kpis a[href*="status=voided"][href*="from=2026-10-31"]')?.textContent.includes('Ventas anuladas')
      && document.querySelector('.kpis a[href*="coverage=shortage"]')?.textContent.includes('Productos con faltante')
  `));
  await viewport(1280,780);
  const cards = await evaluate(`[...document.querySelectorAll('.overview-kpis .kpi')].map(card => card.textContent.trim())`);
  assert.equal(cards.length,8);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.overview-kpis')).gridTemplateColumns.split(' ').length"),4);
  assert.equal(await evaluate(`[...document.querySelectorAll('.overview-kpis .kpi')].find(card => card.textContent.includes('Productos con saldo disponible')).querySelector('strong').textContent > 0`),true);
  await viewport(1100,700);
  assert.equal(await evaluate(`(() => {
    const text = document.querySelector('.page-actions .display-currency span');
    const range = document.createRange();
    range.selectNodeContents(text);
    return text.textContent === 'Moneda' && range.getClientRects().length === 1
      && Boolean(document.querySelector('.hero #cutoff-form')) && !document.querySelector('#operation-filter-panel');
  })()`),true,'La etiqueta Moneda cabe en una línea y el Panel general conserva sus filtros en línea.');
  await command('Emulation.clearDeviceMetricsOverride');
  await evaluate("document.querySelector('#content .page-actions a[href^=\"#reports?\"]').click()");
  await waitFor('el informe abre con los ocho KPI y el rango del panel', () => evaluate(`
    document.querySelector('#content h1')?.textContent === 'Informes'
      && document.querySelector('#cutoff-form [name="from"]')?.value === '31/10/2026'
      && JSON.stringify([...document.querySelectorAll('.overview-kpis .kpi')].map(card => card.textContent.trim())) === ${JSON.stringify(JSON.stringify(cards))}
      && document.querySelector('#content').textContent.includes('Ventas recientes')
      && document.querySelector('.report-sections')?.textContent.includes('Facturación por ciudad')
  `));
  await evaluate(`(() => {
    const currency = document.querySelector('#display-currency');
    currency.value = 'USD';
    currency.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  const usdReport = await evaluate(`({
    url:location.hash,
    amount:document.querySelector('.overview-kpis .kpi strong')?.textContent,
    average:document.querySelector('#report-finance')?.closest('section').textContent.includes('Promedio en USD'),
    ranking:document.querySelector('#report-commercial')?.closest('section').textContent.includes('Importe en USD'),
    chart:document.querySelector('.chart-tooltip strong')?.textContent,
    profit:document.querySelector('.chart-point--line[href*="from=2026-10-01"] .chart-tooltip strong')?.textContent,
    note:document.querySelector('#content').textContent.includes('TRM simulada de su fecha'),
  })`);
  assert.ok(usdReport.url.includes('displayCurrency=USD') && usdReport.amount?.endsWith(' USD')
    && usdReport.average && usdReport.ranking && usdReport.chart?.endsWith(' USD')
    && usdReport.profit?.includes(' USD') && usdReport.note,JSON.stringify(usdReport));
  const amountInUsd = await evaluate("document.querySelector('.overview-kpis .kpi strong').textContent");
  await evaluate("document.querySelector('.overview-kpis a[href^=\"#purchases?\"][href*=\"status=voided\"]').click()");
  await waitFor('compras anuladas del rango abiertas desde el informe', () => evaluate(`
    document.querySelector('#content h1')?.textContent === 'Compras'
      && document.querySelector('#results tbody tr')?.textContent.includes('Anulada')
      && document.querySelector('.page-actions a[href^="#reports?"][href*="from=2026-10-31"][href*="displayCurrency=USD"]')
  `));
  await evaluate("document.querySelector('#content .page-actions a[href^=\"#reports?\"]').click()");
  await visible('#report-commercial');
  await evaluate("document.querySelector('#content .page-actions a[href^=\"#inicio?\"]').click()");
  await waitFor('regreso al panel con el rango del informe', () => evaluate(`
    document.querySelector('#content h1')?.textContent === 'Panel general'
      && document.querySelector('#cutoff-form [name="from"]')?.value === '31/10/2026'
      && document.querySelector('#display-currency')?.value === 'USD'
      && document.querySelector('.overview-kpis .kpi strong')?.textContent === ${JSON.stringify(amountInUsd)}
  `));
  await evaluate(`(() => {
    const currency = document.querySelector('#display-currency');
    currency.value = 'COP';
    currency.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await waitFor('retorno de los importes a COP sin cambiar las fechas', () => evaluate(`
    document.querySelector('.overview-kpis .kpi strong')?.textContent.endsWith(' COP')
      && document.querySelector('#cutoff-form [name="from"]')?.value === '31/10/2026'
  `));
  await evaluate("document.querySelector('.kpis a[href^=\"#sales?\"][href*=\"status=voided\"]').click()");
  await waitFor('la tarjeta del panel lleva a las ventas anuladas del periodo', () => evaluate(`
    document.querySelector('#results tbody tr')?.textContent.includes('Anulada')
      && document.querySelector('.page-actions a[href*="from=2026-10-31"]')
  `));
  await evaluate("location.hash = 'reports?asOf=2026-10-31'");
  await visible('[data-action="print"]');
  await waitFor('informe consolidado por áreas', () => evaluate(`
    document.querySelector('#report-commercial') && document.querySelector('#report-finance') && document.querySelector('#report-operations')
      && document.querySelector('.report-sections').textContent.includes('Facturación por ciudad')
  `));
  assert.equal(await evaluate(`(() => {
    const ranking = [...document.querySelectorAll('.report-area h3')].find(title => title.textContent === 'Facturación por cliente').closest('.report-table');
    const header = () => ranking.querySelector('[data-sort-column="2"]');
    const amount = row => Number(row.cells[2].textContent.replace(/[^0-9,-]/g,'').replace(',','.'));
    header().click();
    const asc = [...ranking.querySelectorAll('tbody tr')].map(amount);
    const sorted = asc.every((value,index) => index === 0 || asc[index-1] <= value);
    header().click();
    const desc = [...ranking.querySelectorAll('tbody tr')].map(amount);
    return asc.length > 1 && sorted && JSON.stringify(asc.reverse()) === JSON.stringify(desc);
  })()`),true);
  const topClient = await evaluate(`(() => {
    const ranking = [...document.querySelectorAll('.report-area h3')].find(title => title.textContent === 'Facturación por cliente');
    const link = ranking.closest('.report-table').querySelector('tbody a');
    const name = link.textContent;
    link.click();
    return name;
  })()`);
  await waitFor('ficha del cliente abierto desde el informe', () => evaluate(`
    document.querySelector('#content h1')?.textContent === 'Clientes' && document.querySelector('#editor[open] #editor-title')?.textContent === ${JSON.stringify(topClient)}
      && document.querySelector('#editor-summary')?.textContent.includes('31 de oct')
      && document.querySelector('#editor-fields')?.textContent.includes('Compras del cliente')
      && document.querySelector('#editor-fields')?.textContent.includes('Ciudad')
  `));
  await evaluate("document.querySelector('#cancel-editor').click(); document.querySelector('#content .page-actions a[href^=\"#reports\"]').click()");
  await visible('#report-commercial');
  await evaluate(`(() => {
    const ranking = [...document.querySelectorAll('.report-area h3')].find(title => title.textContent === 'Facturación por producto');
    ranking.closest('.report-table').querySelector('tbody a').click();
  })()`);
  await waitFor('ficha de producto con enlaces a sus operaciones', () => evaluate(`
    document.querySelector('#content h1')?.textContent === 'Productos'
      && document.querySelector('#editor[open] .detail-links')?.textContent.includes('Ver inventario del producto')
  `));
  await evaluate("document.querySelector('#cancel-editor').click(); document.querySelector('#content .page-actions a[href^=\"#reports\"]').click()");
  await visible('[data-action=report-area][data-id=finance]');
  await evaluate("document.querySelector('[data-action=report-area][data-id=finance]').click()");
  assert.equal(await evaluate(`(() => {
    const text = document.querySelector('.report-sections').textContent;
    return text.includes('Moneda original') && text.includes('TRM aplicada') && !document.querySelector('#report-commercial');
  })()`),true);
  const chartPoint = '.chart-point[href^="#sales?"][href*="from=2026-10-01"]';
  await waitFor('barras del informe con zonas de interacción', () => evaluate(`document.querySelector(${JSON.stringify(chartPoint)})?.getBoundingClientRect().width > 0`));
  const point = await evaluate(`(() => {
    const bar = document.querySelector(${JSON.stringify(chartPoint)});
    bar.closest('.chart-plot').scrollIntoView({block:'center'});
    const bounds = bar.getBoundingClientRect();
    return {x:bounds.left+bounds.width/2,y:bounds.top+bounds.height/2};
  })()`);
  await command('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  await waitFor('valor exacto y mes al pasar el mouse', () => evaluate(`(() => {
    const tip = document.querySelector(${JSON.stringify(chartPoint)} + ' .chart-tooltip');
    return getComputedStyle(tip).visibility === 'visible' && tip.textContent.includes('octubre de 2026')
      && tip.textContent.includes('217.255.424,08 COP');
  })()`));
  await evaluate("document.querySelector('.chart-point[href^=\"#sales?\"][href*=\"from=2026-09-01\"]').click()");
  await waitFor('ventas confirmadas del mes al hacer clic en una barra', () => evaluate(`(() => {
    const filters = document.querySelector('.drill-filters')?.textContent;
    const rows = [...document.querySelectorAll('#results tbody tr')];
    return document.querySelector('#content h1')?.textContent === 'Ventas' && filters?.includes('30 de sep')
      && rows.length > 0 && rows.every(row => row.cells[0].textContent.includes('sep') && row.textContent.includes('Confirmada'));
  })()`));
  await evaluate("document.querySelector('#content .page-actions a[href^=\"#reports\"]').click()");
  await waitFor('regreso a Finanzas con el corte original', () => evaluate(`
    document.querySelector('#report-finance') && !document.querySelector('#report-commercial')
      && document.querySelector('#cutoff')?.value === '31/10/2026'
  `));
  await evaluate("document.querySelector('[data-action=report-area][data-id=operations]').click()");
  await viewport(390,700);
  assert.equal(await evaluate(`(() => {
    const text = document.querySelector('.report-sections').textContent;
    return text.includes('Saldo en cero') && text.includes('Sin datos') && text.includes('Compras por proveedor')
      && document.documentElement.scrollWidth <= innerWidth;
  })()`),true);
  await command('Emulation.clearDeviceMetricsOverride');
  await evaluate("document.querySelector('a[href^=\"#stock?\"][href*=\"coverage=shortage\"]').click()");
  await waitFor('faltantes de inventario abiertos desde Operaciones', () => evaluate(`(() => {
    const rows = [...document.querySelectorAll('#inventory-results tbody tr')];
    return document.querySelector('#content h1')?.textContent === 'Inventario' && rows.length > 0
      && rows.every(row => row.cells[2].textContent.trim().startsWith('-') && row.cells[3].textContent.trim() === '0'
        && Number(row.cells[4].textContent.trim().replace(/\\./g, '').replace(',', '.')) > 0)
      && document.querySelector('#content').textContent.includes('Historial de conteos');
  })()`));
  await evaluate("document.querySelector('#content .page-actions a[href^=\"#reports\"]').click()");
  await visible('#report-operations');
  await evaluate(`(() => {
    const form = document.querySelector('#cutoff-form');
    form.elements.cutoff.value = '15/10/2026';
    form.requestSubmit();
  })()`);
  await waitFor('cambio de corte conserva el área del informe', () => evaluate(`
    document.querySelector('.hero p')?.textContent.includes('15 de oct') && document.querySelector('#report-operations')
  `));
  await evaluate(`(() => {
    const form = document.querySelector('#cutoff-form');
    form.elements.cutoff.value = '31/10/2026';
    form.requestSubmit();
  })()`);
  await waitFor('reporte devuelto al corte mensual', () => evaluate("document.querySelector('.hero p')?.textContent.includes('31 de oct')"));
  await command('Emulation.setEmulatedMedia',{media:'print'});
  assert.equal(await evaluate(`
    document.documentElement.dataset.theme === 'dark'
      && getComputedStyle(document.querySelector('.report-kpis .kpi')).backgroundColor === 'rgb(255, 255, 255)'
  `),true,'Los informes usan fondo blanco al imprimir desde el tema oscuro.');
  await command('Emulation.setEmulatedMedia',{media:''});
  const pdf = Buffer.from((await command('Page.printToPDF',{printBackground:true})).data,'base64');
  assert.equal(pdf.subarray(0,5).toString(),'%PDF-');
  assert.ok(pdf.length > 1000);
  t.diagnostic('Informe renderizado en PDF.');
  if (options.databasePool) {
    const runCount = async () => (await options.databasePool.query('SELECT count(*)::int AS total FROM dw.ejecucion_pronostico')).rows[0].total;
    const trainedCount = async () => (await options.databasePool.query('SELECT count(*)::int AS total FROM dw.modelos_cliente')).rows[0].total;
    async function searchAndOpen(kind, id) {
      await evaluate(`(() => {
        const form = document.querySelector('#prediction-search');
        form.elements.query.value = ${JSON.stringify(id)};
        form.elements.type.value = ${JSON.stringify(kind)};
        form.requestSubmit();
      })()`);
      await visible('#prediction-matches [data-action="open-prediction"]');
      const selected = await evaluate(`(() => {
        const matches = [...document.querySelectorAll('#prediction-matches [data-action="open-prediction"]')];
        const item = matches.find(button => button.dataset.id === ${JSON.stringify(id)});
        item?.click();
        return Boolean(item);
      })()`);
      assert.ok(selected);
    }

    await evaluate("location.hash = 'predictions'");
    await visible('#prediction-search');
    assert.equal(await evaluate("document.querySelector('#prediction-detail').textContent"), '');
    assert.equal(await runCount(), 0);
    await searchAndOpen('clients', clientId);
    await visible('#prediction-detail [data-action="train-customer-models"]');
    assert.equal(await trainedCount(), 0);
    assert.equal(await runCount(), 0);
    assert.equal(await evaluate("document.querySelectorAll('#prediction-detail .prediction-model').length"), 2);
    await evaluate("document.querySelector('[data-action=train-customer-models]').click()");
    await waitFor('los dos pronósticos del cliente seleccionado', () => evaluate(`
      document.querySelector('h1')?.textContent === 'Predicciones'
      && document.querySelectorAll('#prediction-detail .prediction-score').length === 2
      && document.querySelector('#prediction-detail').textContent.includes('Recompra a 30 días')
      && document.querySelector('#prediction-detail').textContent.includes('Riesgo de inactividad comercial')
      && /de probabilidad de entrar en inactividad comercial en [0-9]+ días?/.test(document.querySelector('#prediction-detail').textContent)
      && document.querySelector('#prediction-detail').textContent.includes('Modelo entrenado al')
    `), 45000);
    assert.equal(await trainedCount(), 2);
    assert.equal(await runCount(), 0);
    await evaluate(`(() => {
      const form = document.querySelector('#cutoff-form');
      form.elements.cutoff.value = '01/11/2026';
      form.requestSubmit();
    })()`);
    await waitFor('el límite del corte con datos', () => evaluate(`
      document.querySelector('#cutoff-message')?.textContent.includes('último corte con datos es 31/10/2026')
      && document.querySelectorAll('#prediction-detail .prediction-score').length === 2
    `));
    await evaluate(`(() => {
      const form = document.querySelector('#cutoff-form');
      form.elements.cutoff.value = '20/01/2025';
      form.requestSubmit();
    })()`);
    await waitFor('el historial insuficiente del corte anterior', () => evaluate(`
      document.querySelector('#cutoff')?.value === '20/01/2025'
      && document.querySelector('#prediction-detail')?.textContent.includes('tres fechas distintas')
    `));
    assert.equal(await runCount(), 0);

    await evaluate("location.hash = 'model-monitoring'");
    await visible('[data-model="forecast"] [data-action="update-monitored-model"]');
    assert.ok(await evaluate("document.querySelector('[data-model=forecast]').textContent.includes('Pendiente de cálculo')"));
    assert.equal(await runCount(), 0);
    await evaluate("document.querySelector('[data-model=forecast] [data-action=update-monitored-model]').click()");
    await waitFor('el pronóstico calculado desde monitoreo', () => evaluate(`
      document.querySelector('[data-model=forecast]')?.textContent.includes('Pronóstico al día')
      && document.querySelector('[data-model=forecast]').textContent.includes('Error absoluto medio (MAE)')
      && document.querySelector('[data-model=forecast]').textContent.includes('Gradient Boosting')
    `), 45000);
    assert.equal(await runCount(), 1);

    await evaluate("location.hash = 'forecast'");
    await waitFor('el buscador abierto para productos', () => evaluate("document.querySelector('#prediction-search')?.elements.type.value === 'products'"));
    assert.equal(await runCount(), 1);
    await searchAndOpen('products', productId);
    await waitFor('las cuatro semanas del producto seleccionado', () => evaluate(`
      document.querySelector('#prediction-detail table')?.tBodies[0].rows.length === 4
      && document.querySelector('#prediction-detail').textContent.includes('Gradient boosting')
      && document.querySelectorAll('#prediction-detail .prediction-model').length === 1
    `), 45000);
    assert.equal(await runCount(), 1);
    await searchAndOpen('clients', clientId);
    await waitFor('el cliente con los dos cálculos guardados', () => evaluate("document.querySelectorAll('#prediction-detail .prediction-score').length === 2"));
    assert.equal(await runCount(), 1);
    assert.equal(await trainedCount(), 2);
    t.diagnostic('Entrenamiento administrativo e inferencia por cliente verificados.');
    await evaluate("location.hash = 'model-monitoring'");
    await waitFor('el monitoreo de clientes y productos', () => evaluate(`
      document.querySelector('h1')?.textContent === 'Monitoreo de modelos'
      && document.querySelectorAll('[data-action="retrain-monitored-model"]').length === 2
      && document.querySelector('#content').textContent.includes('Datos dentro de los umbrales')
      && document.querySelector('[data-model=forecast]').textContent.includes('10 productos con pronóstico')
    `));
    const evaluations = await evaluate(`Array.from(document.querySelectorAll('.model-evaluation'), section => ({
      rows: section.querySelectorAll('tbody tr').length,
      precision: section.textContent.includes('Precisión promedio'),
      comparison: section.textContent.includes('Recencia y frecuencia')
        ? 'recompra' : section.textContent.includes('Ciclos transcurridos y días restantes') ? 'inactividad' : null,
      dates: section.textContent.includes('Fechas de evaluación'),
    }))`);
    assert.deepEqual(evaluations, [
      { rows:3, precision:true, comparison:'recompra', dates:true },
      { rows:2, precision:true, comparison:'inactividad', dates:true },
    ]);
    assert.equal(await trainedCount(), 2);
    await evaluate("document.querySelector('[data-action=retrain-monitored-model][data-id=purchase-forecast]').click()");
    await waitFor('la confirmación de que el modelo está al día', () => evaluate(`
      document.querySelector('#toast:not([hidden])')?.textContent.includes('ya está entrenado')
    `));
    assert.equal(await trainedCount(), 2);
    t.diagnostic('Monitoreo y acción selectiva sin repetir un entrenamiento vigente verificados.');

    await evaluate("location.hash = 'assistant'");
    await visible('#assistant-form');
    assert.equal(await evaluate(`(() => {
      const welcome = document.getElementById('assistant-welcome');
      const examples = document.getElementById('assistant-examples');
      return !welcome.hidden && !examples.open
        && welcome.querySelectorAll('.assistant-prompt').length === 3
        && document.querySelector('.assistant-reference')?.open === false
        && document.querySelector('#assistant-form button').textContent === 'Enviar';
    })()`),true,'El chat nuevo prioriza la pregunta y muestra solo tres sugerencias de inicio.');
    await evaluate("Array.from(document.querySelectorAll('[data-action=assistant-example]')).find(button => button.textContent === 'Comparar ventas del mes').click()");
    await waitFor('la respuesta de ventas con fuente', () => evaluate(`
      document.querySelector('.assistant-answer')?.textContent.includes('217.255.424')
      && document.querySelector('.assistant-answer').textContent.includes('Datos sintéticos del piloto')
      && document.querySelector('.assistant-answer').textContent.includes('dw.fact_ventas')
      && document.querySelector('.assistant-source')?.getAttribute('href') === '#reports?asOf=2026-10-31'
    `));
    assert.equal(await evaluate(`(() => {
      const answer = document.querySelector('.assistant-answer');
      const details = answer.querySelector('.assistant-answer-details');
      const compact = answer.firstElementChild.tagName === 'P' && !details.open
        && document.getElementById('assistant-welcome').hidden;
      details.querySelector('summary').click();
      return compact && details.open && details.textContent.includes('dw.fact_ventas');
    })()`),true,'La respuesta abre con el resultado y permite desplegar sus fuentes.');
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = '¿Qué productos explican la diferencia?';
      form.requestSubmit();
    })()`);
    await waitFor('el desglose de ventas con contexto', () => evaluate(`
      document.querySelectorAll('.assistant-answer').length === 2
      && document.querySelector('.assistant-turn:last-child .assistant-answer table')?.textContent.includes('Producto')
    `));
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = 'Dame el top 10 clientes que mayor ganancia generan';
      form.requestSubmit();
    })()`);
    await waitFor('el ranking de clientes solicitado por ganancia', () => evaluate(`
      document.querySelector('.assistant-turn:last-child .assistant-answer')?.textContent.includes('costo de venta')
      && document.querySelector('.assistant-turn:last-child .assistant-answer table')?.tBodies[0].rows.length === 10
    `));
    await evaluate(`(() => {
      const suggestions = document.getElementById('assistant-examples');
      suggestions.querySelector('summary').click();
      [...suggestions.querySelectorAll('.assistant-prompt')].find(button => button.textContent === 'Ventas por ciudad y mes').click();
    })()`);
    await waitFor('combinación de ventas por ciudad y mes desde Gold', () => evaluate(`
      document.querySelector('.assistant-turn:last-child .assistant-answer')?.textContent.includes('Data Warehouse · Gold')
      && document.querySelector('.assistant-turn:last-child .assistant-answer table')?.tHead.textContent.includes('Ciudad')
      && document.querySelector('.assistant-turn:last-child .assistant-answer table')?.tHead.textContent.includes('Mes')
      && document.querySelector('.assistant-turn:last-child .assistant-interpretation')?.textContent.includes('Así interpreté tu consulta')
      && document.querySelector('.assistant-turn:last-child .assistant-interpretation')?.textContent.includes('Registros confirmados')
    `));
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = 'quien fue michael jackson';
      form.requestSubmit();
    })()`);
    await waitFor('respuesta de alcance sin tablas ni enlaces empresariales', () => evaluate(`
      document.querySelector('.assistant-turn:last-child .assistant-answer')?.textContent.includes('datos y funciones de Green Intelligence')
      && !document.querySelector('.assistant-turn:last-child .assistant-answer table, .assistant-turn:last-child .assistant-source')
    `));
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = 'Como fueron las ventas de michael jackson en el mes de octubre?';
      form.requestSubmit();
    })()`);
    await waitFor('búsqueda de las ventas de una persona sin usar el total de la empresa', () => evaluate(`
      document.querySelector('.assistant-turn:last-child .assistant-answer')?.textContent.includes('No encontré')
      && document.querySelector('.assistant-turn:last-child .assistant-answer').textContent.includes('michael jackson')
      && !document.querySelector('.assistant-turn:last-child .assistant-answer').textContent.includes('dw.fact_ventas')
    `));
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = 'En que ciudad se vende o se compra mas';
      form.requestSubmit();
    })()`);
    await waitFor('ranking geográfico y alcance de compras', () => evaluate(`
      document.querySelector('.assistant-turn:last-child .assistant-answer')?.textContent.includes('mayor facturación')
      && document.querySelector('.assistant-turn:last-child .assistant-answer').textContent.includes('ubicación del proveedor')
      && document.querySelector('.assistant-turn:last-child .assistant-answer table')?.tHead.textContent.includes('Ciudad')
    `));
    await evaluate("document.querySelector('.assistant-source').click()");
    await waitFor('el informe enlazado desde el asistente', () => evaluate("document.querySelector('h1')?.textContent === 'Informes' && document.querySelector('#cutoff')?.value === '31/10/2026'"));
    await evaluate("location.hash = 'assistant'");
    await visible('#assistant-form');
    assert.equal(await evaluate("document.querySelectorAll('.assistant-answer').length"), 7);
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = 'Pronóstico del producto ' + ${JSON.stringify(productId)};
      form.requestSubmit();
    })()`);
    await waitFor('el pronóstico vinculado al producto', () => evaluate(`
      document.querySelector('.assistant-turn:last-child .assistant-source')?.getAttribute('href').includes('type=products')
    `));
    await evaluate("document.querySelector('.assistant-turn:last-child .assistant-source').click()");
    await waitFor('las cuatro semanas del producto enlazado', () => evaluate("document.querySelector('#prediction-detail table')?.tBodies[0].rows.length === 4"));
    assert.equal(await runCount(), 1);
    assert.equal(await trainedCount(), 2);
    await evaluate("location.hash = 'assistant'");
    await visible('#assistant-form');
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = 'Top 10 de las ventas de Bogotá en octubre';
      form.requestSubmit();
    })()`);
    await waitFor('interpretación parcial y pregunta sobre el grupo del ranking', () => evaluate(`
      document.querySelector('.assistant-turn:last-child .assistant-interpretation')?.textContent.includes('qué debe representar cada fila')
      && !document.querySelector('.assistant-turn:last-child .assistant-answer table')
    `));
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = 'Clientes';
      form.requestSubmit();
    })()`);
    await waitFor('ranking de clientes con la ciudad y el periodo de la pregunta anterior', () => evaluate(`
      document.querySelector('.assistant-turn:last-child .assistant-interpretation')?.textContent.includes('Ciudad «Bogotá»')
      && document.querySelector('.assistant-turn:last-child .assistant-interpretation')?.textContent.includes('Del 01/10/2026 al 31/10/2026')
      && document.querySelector('.assistant-turn:last-child .assistant-answer table')?.tHead.textContent.includes('Cliente')
    `));
    const original = await evaluate("document.querySelector('.assistant-history-item[aria-current=true]').dataset.id");
    await evaluate("document.querySelector('[data-action=reset-assistant]').click()");
    assert.equal(await evaluate("document.querySelectorAll('.assistant-turn').length"),0);
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = '¿Qué existencias tenemos registradas?';
      form.requestSubmit();
    })()`);
    await waitFor('segunda conversación guardada', () => evaluate(`
      document.querySelectorAll('.assistant-history-item').length === 2
      && document.querySelector('.assistant-history-item[aria-current=true]')?.textContent.includes('existencias')
      && Boolean(document.querySelector('.assistant-answer'))
    `));
    await evaluate('location.reload()');
    await waitFor('historial restaurado al recargar', () => evaluate(`
      document.querySelectorAll('.assistant-history-item').length === 2
      && document.querySelector('.assistant-turn .assistant-question')?.textContent.includes('existencias')
    `));
    await viewport(390,700);
    await evaluate('window.scrollTo(0,0)');
    const historyToggle = '[data-action="assistant-toggle-history"]';
    assert.equal(await evaluate(`
      getComputedStyle(document.getElementById('assistant-history-list')).display === 'none'
        && document.querySelector(${JSON.stringify(historyToggle)}).getClientRects().length > 0
        && document.querySelector('.assistant-answer').getBoundingClientRect().right <= innerWidth
        && document.getElementById('assistant-form').getBoundingClientRect().bottom <= innerHeight
        && document.documentElement.scrollWidth <= innerWidth
    `),true,'El historial empieza plegado en móvil.');
    await evaluate(`document.querySelector(${JSON.stringify(historyToggle)}).click()`);
    assert.equal(await evaluate("document.getElementById('assistant-history-list').getClientRects().length > 0"),true);
    await evaluate(`Array.from(document.querySelectorAll('.assistant-history-item')).find(item => item.dataset.id === ${JSON.stringify(original)}).click()`);
    await waitFor('conversación anterior reabierta', () => evaluate(`
      document.querySelector('.assistant-history-item[aria-current=true]')?.dataset.id === ${JSON.stringify(original)}
      && document.querySelector('.assistant-turn:last-child .assistant-question')?.textContent === 'Clientes'
      && getComputedStyle(document.getElementById('assistant-history-list')).display === 'none'
    `));
    await command('Emulation.clearDeviceMetricsOverride');
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = '¿Y en septiembre?';
      form.requestSubmit();
    })()`);
    await waitFor('contexto preservado al retomar el chat anterior', () => evaluate(`
      document.querySelector('.assistant-turn:last-child .assistant-interpretation')?.textContent.includes('Ciudad «Bogotá»')
      && document.querySelector('.assistant-turn:last-child .assistant-interpretation')?.textContent.includes('01/09/2026')
    `));
    for (const [message,fragment] of [['Hola','¡Hola!'],['Como estas?','Bien, gracias por preguntar']]) {
      await evaluate(`(() => {
        const form = document.querySelector('#assistant-form');
        form.elements.message.value = ${JSON.stringify(message)};
        form.requestSubmit();
      })()`);
      await waitFor('respuesta de conversación informal', () => evaluate(`
        document.querySelector('.assistant-turn:last-child .assistant-answer')?.textContent.includes(${JSON.stringify(fragment)})
        && !document.querySelector('.assistant-turn:last-child .assistant-source, .assistant-turn:last-child table')
      `));
    }
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = 'Dime las ventas de cada ciudad';
      form.requestSubmit();
    })()`);
    await waitFor('desglose en la web para «cada ciudad»', () => evaluate(`
      document.querySelector('.assistant-turn:last-child .assistant-interpretation')?.textContent.includes('por ciudad')
      && document.querySelector('.assistant-turn:last-child .assistant-answer table')?.tHead.textContent.includes('Ciudad')
      && document.querySelector('.assistant-turn:last-child .assistant-answer table').tBodies[0].rows.length > 1
    `));
    t.diagnostic('Asistente, desglose con contexto y conciliación desde el informe verificados.');
    const cutoff = '2026-10-31';
    const lastPurchase = new Map();
    for (const sale of await service.list('sales')) {
      if (sale.status === 'confirmed' && sale.date <= cutoff && sale.date > (lastPurchase.get(sale.clientId) ?? '')) {
        lastPurchase.set(sale.clientId,sale.date);
      }
    }
    const longestIdle = (await service.list('clients',{asOf:cutoff}))
      .filter(client => client.active && lastPurchase.has(client.id) && lastPurchase.get(client.id) < cutoff)
      .sort((a,b) => lastPurchase.get(a.id).localeCompare(lastPurchase.get(b.id)) || a.id.localeCompare(b.id))
      .slice(0,10).map(({id}) => id);
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = 'Dame el top 10 de clientes que no han comprado en muchos días';
      form.requestSubmit();
    })()`);
    const inactivityTable = '.assistant-turn:last-child .assistant-answer tbody';
    await waitFor('el ranking de clientes sin compras recientes en Gold', () => evaluate(`
      document.querySelector(${JSON.stringify(inactivityTable)})?.rows.length === 10
      && document.querySelector('.assistant-turn:last-child .assistant-answer').textContent.includes('dw.fact_ventas')
    `));
    assert.deepEqual(await evaluate(`[...document.querySelector(${JSON.stringify(inactivityTable)}).rows].map(row => row.cells[0].textContent.trim())`),
      longestIdle,'El orden del ranking coincide con el historial de compras confirmadas.');
    const removeChat = `document.querySelector('[data-action=assistant-delete][data-id="' + ${JSON.stringify(original)} + '"]').click()`;
    await evaluate(removeChat);
    await waitFor('aviso de conservación para auditoría', () => evaluate(`
      document.querySelector('#editor').open && document.querySelector('#editor-summary').textContent.includes('conservará las preguntas y respuestas')
    `));
    await evaluate("document.querySelector('#back-editor').click()");
    assert.equal(await evaluate("document.querySelectorAll('.assistant-history-item').length"),2);
    await evaluate(removeChat);
    await evaluate("document.querySelector('#edit-form').requestSubmit()");
    await waitFor('conversación eliminada del historial personal', () => evaluate(`
      !document.querySelector('#editor').open && document.querySelectorAll('.assistant-history-item').length === 1
      && !document.querySelector('.assistant-turn')
    `));
    assert.equal(await evaluate(`fetch('/api/assistant/conversations/' + ${JSON.stringify(original)}).then(response => response.status)`,{awaitPromise:true}),404);
    await evaluate("document.querySelector('#menu a[href=\"#assistant-audit\"]').click()");
    await waitFor('conversaciones activas y eliminadas en la auditoría', () => evaluate(`
      document.querySelector('#content table tbody')?.rows.length === 2
      && document.querySelector('#content td .pill.danger')?.textContent === 'Eliminada'
    `));
    await viewport(390,700);
    await evaluate("document.getElementById('toggle-menu').click()");
    assert.equal(await evaluate(`(() => {
      const menu = document.getElementById('menu');
      return document.getElementById('toggle-menu').getAttribute('aria-expanded') === 'true'
        && menu.contains(document.activeElement) && menu.scrollHeight > menu.clientHeight;
    })()`),true);
    await evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
    assert.equal(await evaluate("document.activeElement.id"),'toggle-menu');
    await evaluate("document.getElementById('toggle-menu').click()");
    await evaluate("document.getElementById('menu-scrim').click()");
    assert.equal(await evaluate("document.getElementById('menu-scrim').hidden"),true);
    await evaluate("document.getElementById('skip-content').click()");
    assert.equal(await evaluate("document.activeElement.id + location.hash"),'content#assistant-audit');
    assert.equal(await evaluate(`(() => {
      const link = document.querySelector('#content tbody tr td:first-child a');
      return link?.getBoundingClientRect().left < innerWidth && document.documentElement.scrollWidth <= innerWidth;
    })()`),true,'El título enlazado de la auditoría debe quedar a la vista en móvil.');
    await evaluate(`
      document.querySelector('#content [data-sort-multiple]').click();
      document.querySelector('#content [data-sort-column="1"]').click();
    `);
    await waitFor('orden principal de Auditoría aplicado', () => evaluate(`
      document.querySelector('#content [data-sort-column="1"]')?.parentElement.getAttribute('aria-sort') === 'ascending'
    `));
    await evaluate("document.querySelector('#content [data-sort-column=\"0\"]').click()");
    await waitFor('orden múltiple de Auditoría aplicado en móvil', () => evaluate(`
      document.querySelector('#content [data-sort-column="0"] .sort-priority')?.textContent === '2'
        && document.querySelector('#content [data-sort-column="1"] .sort-priority')?.textContent === '1'
        && document.querySelector('#content [data-sort-multiple]')?.checked
        && document.documentElement.scrollWidth <= innerWidth
    `));
    await evaluate("document.querySelector('#content a[href*=" + JSON.stringify('status=deleted') + "]').click()");
    await waitFor('filtro de conversaciones eliminadas', () => evaluate(`
      document.querySelector('#content table tbody')?.rows.length === 1
      && document.querySelector('#content td .pill.danger')?.textContent === 'Eliminada'
      && document.querySelector('#content [data-sort-column="0"] .sort-priority')?.textContent === '2'
    `));
    await evaluate("document.querySelector('#content td a.table-button').click()");
    await waitFor('preguntas, respuestas y responsable de la eliminación en la auditoría', () => evaluate(`
      document.querySelector('.assistant-audit-detail .details-grid')?.textContent.includes('Eliminada por')
      && document.querySelector('#assistant-audit-thread')?.textContent.includes('Dime las ventas de cada ciudad')
      && document.querySelector('#assistant-audit-thread .assistant-turn:last-child table')?.textContent.includes('Días sin comprar')
    `));
    t.diagnostic('El historial oculta el chat eliminado y Administración puede consultar sus mensajes y los datos de eliminación.');
    await command('Emulation.clearDeviceMetricsOverride');
    await evaluate("location.hash = 'roles'");
    await visible('[data-action=new-role]');
    await evaluate("document.querySelector('[data-action=new-role]').click()");
    await viewport(1024,640);
    assert.equal(await evaluate(`(() => {
      const groups = [...document.querySelectorAll('.role-permission-group')];
      const firstRow = [...groups[0].querySelectorAll('input')].map(input => input.getBoundingClientRect());
      return groups.map(group => group.querySelector('h3').textContent).join('|') ===
        'Panel e informes|Operación|Análisis y seguimiento|Predicciones|Control y auditoría'
        && firstRow[0].top === firstRow[1].top && firstRow[0].width === firstRow[1].width
        && firstRow[0].width === firstRow[0].height && firstRow[0].width <= 20;
    })()`),true,'Los permisos están agrupados y las casillas se alinean en escritorio.');
    await viewport(360,640);
    assert.equal(await evaluate(`(() => {
      const fields = document.getElementById('editor-fields');
      const save = document.getElementById('save-editor');
      const before = save.getBoundingClientRect().bottom;
      fields.scrollTop = fields.scrollHeight;
      const singleColumn = getComputedStyle(document.querySelector('.role-permission-options')).gridTemplateColumns.split(' ').length === 1;
      return singleColumn && fields.scrollTop > 0 && fields.scrollWidth <= fields.clientWidth
        && before === save.getBoundingClientRect().bottom && before <= innerHeight;
    })()`),true,'La lista se desplaza en móvil y el botón Guardar queda visible.');
    await command('Emulation.clearDeviceMetricsOverride');
    await evaluate(`(() => {
      const form = document.querySelector('#edit-form');
      form.elements.name.value = 'Consulta de ventas';
      for (const item of form.querySelectorAll('[name=readPermissions]')) {
        item.checked = ['dashboard','sales','assistant'].includes(item.value);
      }
      form.requestSubmit();
    })()`);
    await waitFor('rol personalizado guardado', () => evaluate(`
      !document.querySelector('#editor').open && document.querySelector('#content table')?.textContent.includes('Consulta de ventas')
    `));
    await evaluate(`[...document.querySelectorAll('#content tbody tr')].find(row => row.cells[0].textContent === 'Consulta de ventas')
      .querySelector('[data-action="edit-role"]').click()`);
    assert.deepEqual(await evaluate("[...document.querySelectorAll('#editor [name=readPermissions]:checked')].map(input => input.value)"),
      ['dashboard','sales','assistant'],'El editor vuelve a marcar los permisos guardados.');
    await evaluate("document.querySelector('#back-editor').click()");
    await evaluate(`[...document.querySelectorAll('#content tbody tr')].find(row => row.cells[0].textContent === 'Consulta de ventas')
      .querySelector('[data-action="preview-role"]').click()`);
    await waitFor('vista previa con el acceso del rol', () => evaluate(`
      !document.getElementById('session-preview').hidden
      && document.getElementById('session-preview-label').textContent.includes('Consulta de ventas')
      && document.querySelector('#menu a[href="#sales"]')
      && !document.querySelector('#menu a[href="#purchases"],#menu a[href="#roles"]')
    `));
    await toggleProfile();
    assert.equal(await evaluate("document.getElementById('edit-profile').hidden"),true);
    await evaluate("document.querySelector('#profile-menu:not([hidden]) #profile-end-preview:not([hidden])').click()");
    await waitFor('regreso a Roles desde la vista previa', () => evaluate(`
      document.getElementById('session-preview').hidden && document.querySelector('[data-action="new-role"]')
    `));
    await evaluate("location.hash = 'users'");
    await visible('[data-action=new][data-id=users]');
    await evaluate("document.querySelector('[data-action=new][data-id=users]').click()");
    await evaluate(`(() => {
      const form = document.querySelector('#edit-form');
      form.elements.displayName.value = 'Usuario lector';
      form.elements.username.value = 'lector-prueba';
      form.elements.password.value = 'Prueba lector 2026';
      form.elements.role.value = Array.from(form.elements.role.options).find(option => option.textContent === 'Consulta de ventas').value;
      form.requestSubmit();
    })()`);
    await waitFor('usuario vinculado al rol', () => evaluate(`
      !document.querySelector('#editor').open && document.querySelector('#content table')?.textContent.includes('Usuario lector')
    `));
    await evaluate(`[...document.querySelectorAll('#content tbody tr')].find(row => row.cells[0].textContent === 'Usuario lector')
      .querySelector('[data-action="preview-user"]').click()`);
    await waitFor('vista previa del usuario sin cambiar de cuenta', () => evaluate(`
      !document.getElementById('session-preview').hidden
      && document.getElementById('session-preview-label').textContent.includes('Usuario lector')
      && document.getElementById('session-name').textContent !== 'Usuario lector'
      && document.querySelector('.kpis')
    `));
    await evaluate("location.hash = 'assistant'");
    await visible('#assistant-thread');
    assert.equal(await evaluate("Boolean(document.querySelector('#assistant-form, #assistant-history-list'))"),false);
    await viewport(390,700);
    assert.equal(await evaluate(`document.getElementById('end-preview').getBoundingClientRect().right <= innerWidth
      && document.documentElement.scrollWidth <= innerWidth`),true);
    await command('Emulation.clearDeviceMetricsOverride');
    await evaluate("document.getElementById('end-preview').click()");
    await visible('[data-action=new][data-id=users]');
    assert.equal(await evaluate(`(() => {
      document.querySelector('[data-action=new][data-id=users]').click();
      const form = document.querySelector('#edit-form');
      form.elements.displayName.value = 'Usuario con rol copiado';
      form.elements.username.value = 'lector-espejo';
      form.elements.password.value = 'Contraseña espejo 2026';
      const source = form.elements.copyRoleFrom;
      source.value = Array.from(source.options).find(option => option.textContent.includes('Usuario lector')).value;
      source.dispatchEvent(new Event('change',{bubbles:true}));
      if (!form.elements.role.disabled || form.elements.role.selectedOptions[0].textContent !== 'Consulta de ventas') return false;
      form.requestSubmit();
      return true;
    })()`),true);
    await waitFor('cuenta nueva con el rol copiado', () => evaluate(`
      !document.querySelector('#editor').open
      && [...document.querySelectorAll('#content tbody tr')].some(row =>
        row.cells[0].textContent === 'Usuario con rol copiado' && row.cells[2].textContent === 'Consulta de ventas')
    `));
    await logoutFromProfile();
    await visible('#login-form');
    await viewport(360,640);
    assert.equal(await evaluate(`(() => {
      const form = document.querySelector('#login-form');
      return document.querySelector('.auth-identity').getBoundingClientRect().bottom < form.getBoundingClientRect().top
        && document.documentElement.scrollWidth <= innerWidth
        && form.elements.username.autocomplete === 'username'
        && form.elements.password.autocomplete === 'current-password';
    })()`),true,'La marca y el formulario de acceso caben en una pantalla móvil.');
    assert.equal(await evaluate(`(() => {
      const form = document.querySelector('#login-form');
      const password = form.elements.password;
      const toggle = form.querySelector('[data-action=toggle-session-password]');
      password.value = 'Credencial de prueba';
      toggle.focus();
      toggle.click();
      const visible = password.type === 'text' && toggle.getAttribute('aria-label') === 'Ocultar contraseña';
      toggle.click();
      return visible && password.type === 'password' && password.value === 'Credencial de prueba' && document.activeElement === toggle;
    })()`),true,'La opción de mostrar la contraseña conserva su valor y el foco.');
    assert.equal(await evaluate(`(() => {
      const form = document.querySelector('#login-form');
      form.elements.username.value = 'lector-prueba';
      form.requestSubmit();
      const submit = form.querySelector('[type=submit]');
      return submit.disabled && submit.textContent === 'Ingresando…';
    })()`),true);
    await waitFor('error de credenciales anunciado en el formulario',() => evaluate(`
      document.querySelector('#session-error[role=alert]')?.textContent.includes('Usuario o contraseña incorrectos')
      && !document.querySelector('#login-form [type=submit]').disabled
    `));
    await command('Emulation.clearDeviceMetricsOverride');
    await evaluate(`(() => {
      location.hash = 'reports';
      const form = document.querySelector('#login-form');
      form.elements.username.value = 'lector-prueba';
      form.elements.password.value = 'Prueba lector 2026';
      form.requestSubmit();
    })()`);
    await waitFor('panel limitado a ventas', () => evaluate(`
      document.querySelector('#session-role')?.textContent === 'Consulta de ventas'
      && location.hash === '#inicio'
      && document.querySelector('.kpis')?.textContent.includes('Ventas')
      && !document.querySelector('.kpis').textContent.includes('Compras')
      && !document.querySelector('#menu a[href="#purchases"],#menu a[href="#roles"],#menu a[href="#assistant-audit"]')
    `));
    t.diagnostic('Inicio de sesión de escritorio y móvil, error de credenciales y reintento verificados.');
    assert.equal(await evaluate("fetch('/api/assistant-audit').then(response => response.status)",{awaitPromise:true}),403);
    await evaluate("location.hash = 'reports'");
    await waitFor('informes limitados a las ventas autorizadas', () => evaluate(`
      document.querySelector('#report-commercial') && !document.querySelector('#report-finance,#report-operations')
        && !document.querySelector('.report-sections').textContent.includes('Facturación por cliente')
        && !document.querySelector('.chart-point[href^="#purchases?"], .drill-link[href^="#clients?"]')
    `));
    await evaluate("location.hash = 'assistant'");
    await visible('.assistant-reference summary');
    await evaluate("document.querySelector('.assistant-reference summary').click()");
    assert.equal(await evaluate(`(() => {
      const catalog = document.querySelector('#assistant-reference-panel .assistant-data-list');
      return catalog.getClientRects().length > 0 && catalog.textContent.includes('Ventas confirmadas')
        && !catalog.textContent.includes('Compras confirmadas') && !document.querySelector('.assistant-diagnostics');
    })()`),true,'Datos disponibles respeta el alcance del rol.');
    await evaluate("document.querySelector('.assistant-reference summary').click()");
    await evaluate(`(() => {
      const form = document.querySelector('#assistant-form');
      form.elements.message.value = 'Hola';
      form.requestSubmit();
    })()`);
    await visible('[data-action=assistant-delete]');
    await evaluate("document.querySelector('[data-action=assistant-delete]').click()");
    await visible('#editor[open]');
    await evaluate("document.querySelector('#edit-form').requestSubmit()");
    await waitFor('un usuario sin permiso de auditoría elimina su propia conversación', () => evaluate(`
      !document.querySelector('#editor').open && !document.querySelector('.assistant-history-item')
    `));
    const openProfileSettings = async () => {
      await toggleProfile();
      await evaluate("document.querySelector('#profile-menu:not([hidden]) #edit-profile').click()");
      await visible('#profile-settings[open]');
    };
    await openProfileSettings();
    await evaluate(`(async () => {
      const photo = document.createElement('canvas');
      photo.width = 200;
      photo.height = 100;
      const context = photo.getContext('2d');
      context.fillStyle = '#2cac90';
      context.fillRect(0,0,200,100);
      const blob = await new Promise(resolve => photo.toBlob(resolve,'image/png'));
      const files = new DataTransfer();
      files.items.add(new File([blob],'foto-prueba.png',{type:'image/png'}));
      const input = document.getElementById('profile-photo-file');
      input.files = files.files;
      input.dispatchEvent(new Event('change',{bubbles:true}));
    })()`,{awaitPromise:true});
    await visible('#profile-photo-canvas:not([hidden])');
    await evaluate(`(() => {
      const form = document.getElementById('profile-details-form');
      form.elements.displayName.value = 'Perfil de prueba';
      form.requestSubmit();
    })()`);
    await waitFor('el perfil actualiza el avatar y el nombre guardados',() => evaluate(`
      document.getElementById('session-photo').naturalWidth === 160
        && !document.getElementById('session-photo').hidden
        && document.getElementById('session-name').textContent === 'Perfil de prueba'
    `));
    await command('Page.reload');
    await waitFor('el avatar y el nombre se mantienen al recargar',() => evaluate(`
      performance.getEntriesByType('navigation')[0]?.type === 'reload'
        && document.getElementById('session-photo')?.naturalWidth === 160
        && document.getElementById('session-name').textContent === 'Perfil de prueba'
        && document.getElementById('session-role').textContent === 'Consulta de ventas'
    `));
    await openProfileSettings();
    await evaluate(`
      document.getElementById('remove-profile-photo').click();
      document.getElementById('profile-details-form').requestSubmit();
    `);
    await waitFor('el perfil vuelve a las iniciales al retirar la foto',() => evaluate(`
      document.getElementById('session-photo').hidden
        && document.getElementById('session-avatar').textContent === 'PP'
        && document.getElementById('profile-details-status').textContent === 'Perfil guardado.'
    `));
    assert.equal(await evaluate("fetch('/api/profile/avatar').then(response => response.status)",{awaitPromise:true}),404);
    await evaluate(`(() => {
      document.getElementById('profile-security').open = true;
      const form = document.getElementById('profile-password-form');
      form.elements.currentPassword.value = 'Prueba lector 2026';
      form.elements.newPassword.value = 'Prueba lector actualizada 2026';
      form.elements.confirmPassword.value = 'Prueba lector actualizada 2026';
      form.requestSubmit();
    })()`);
    await waitFor('la contraseña cambia y la sesión permanece abierta',() => evaluate(`
      document.getElementById('profile-password-status').textContent.includes('Contraseña actualizada')
        && !document.querySelector('#session-user').hidden
    `));
    await evaluate("document.getElementById('close-profile-settings').click()");
    t.diagnostic('Rol personalizado creado y asignado desde el navegador. Menú, panel y Gold comprobados.');
  }
  await logoutFromProfile();
  await visible('#login-form');
});
