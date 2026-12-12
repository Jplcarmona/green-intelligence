import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
const initialCutoff = '2026-10-31';

async function openPanel({ legacyBackend = false } = {}) {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      elements.set(id, {
        events: new Map(),
        dataset: {},
        addEventListener(type, listener) { this.events.set(type, listener); },
        setAttribute() {},
        getAttribute() { return null; },
        removeAttribute() {},
        querySelector() { return null; },
        classList: { remove() {}, toggle() {} },
      });
    }
    return elements.get(id);
  }

  const requests = [];
  let failure;
  await runInNewContext(source, {
    document: { getElementById: element, addEventListener() {} },
    location: { hash: '#inicio' },
    URLSearchParams,
    window: { addEventListener() {}, scrollTo() {}, history:{replaceState() {}}, matchMedia:() => ({matches:false,addEventListener() {}}) },
    requestAnimationFrame() {},
    async fetch(path) {
      const url = new URL(path, 'http://localhost');
      requests.push(url);
      if (url.pathname === '/api/session' && legacyBackend) return {
        ok: false, status: 404, json: async () => ({ error: 'La ruta solicitada no existe.' }),
      };
      if (url.pathname === '/api/session') return {
        ok: true, json: async () => ({
          user: { displayName:'Admin de prueba', role:'admin' },
          access: { read:['dashboard','clients','products','sales'], write:['sales'], remove:[] },
        }),
      };
      const cutoff = url.searchParams.get('asOf') || initialCutoff;
      const dashboard = url.pathname === '/api/dashboard';
      if (dashboard && failure === cutoff) {
        failure = undefined;
        return { ok: false, json: async () => ({ error: 'Consulta temporalmente no disponible.' }) };
      }
      return {
        ok: true,
        json: async () => dashboard ? { summary: { asOf: cutoff }, trend: [], followUp: [] } : [],
      };
    },
  }, { filename: 'public/app.js' });

  const content = element('content');
  const input = { validity: { valid: true }, setAttribute() {}, removeAttribute() {} };
  const start = { setAttribute() {}, removeAttribute() {} };
  const button = { disabled: false };
  const message = { textContent: '' };
  const form = {
    id: 'cutoff-form',
    elements: { cutoff: input, from: start },
    matches(selector) { return selector === '#' + this.id; },
    querySelector(selector) {
      if (selector === 'button[type="submit"]') return button;
      if (selector === '#cutoff-message') return message;
      assert.fail(`Control de fecha inesperado: ${selector}`);
    },
  };
  return {
    content, requests, button, message,
    failOnce(cutoff) { failure = cutoff; },
    async apply(cutoff, from = '') {
      input.value = cutoff;
      start.value = from;
      let intercepted = false;
      await content.events.get('submit')({ target: form, preventDefault() { intercepted = true; } });
      assert.ok(intercepted, 'El envío de la fecha se maneja sin navegar fuera del panel');
    },
  };
}

test('el panel conserva los resultados al introducir una fecha inválida y permite corregirla', async () => {
  const panel = await openPanel();
  const initialHtml = panel.content.innerHTML;
  const initialRequests = panel.requests.length;
  assert.match(initialHtml, /id="cutoff-form"/);
  assert.match(initialHtml, /value="31\/10\/2026"/);

  for (const date of ['', '31/12/1899', '30/02/2026', '01/01/10000', '2026-10-31']) {
    await panel.apply(date);
    assert.match(panel.message.textContent, /DD\/MM\/AAAA/);
    assert.equal(panel.requests.length, initialRequests);
    assert.equal(panel.content.innerHTML, initialHtml);
  }

  await panel.apply('29/02/2024');
  assert.match(panel.content.innerHTML, /value="29\/02\/2024"/);
  assert.ok(panel.requests.some(url => url.pathname === '/api/dashboard' && url.searchParams.get('asOf') === '2024-02-29'));
});

test('el panel valida ambos extremos y envía el rango inclusivo', async () => {
  const panel = await openPanel();
  const original = panel.content.innerHTML;
  const requests = panel.requests.length;
  await panel.apply('10/10/2026','20/10/2026');
  assert.match(panel.message.textContent,/Desde debe ser igual o anterior/);
  assert.equal(panel.requests.length,requests);
  assert.equal(panel.content.innerHTML,original);
  await panel.apply('10/10/2026','10/10/2026');
  assert.ok(panel.requests.some(url => url.pathname === '/api/dashboard'
    && url.searchParams.get('from') === '2026-10-10' && url.searchParams.get('asOf') === '2026-10-10'));
});

test('un servidor anterior sin ruta de sesión muestra un mensaje de reinicio', async () => {
  const panel = await openPanel({ legacyBackend: true });
  assert.match(panel.content.innerHTML, /versión anterior/);
  assert.match(panel.content.innerHTML, /Iniciar\.cmd/);
  assert.equal(panel.requests.length, 1);
});

test('Volver a intentar consulta la fecha válida y conserva el panel si la primera solicitud falla', async () => {
  const panel = await openPanel();
  const cutoff = '2026-03-05';
  panel.failOnce(cutoff);
  await panel.apply('05/03/2026');

  assert.match(panel.message.textContent, /Consulta temporalmente no disponible/);
  assert.equal(panel.button.textContent, 'Volver a intentar');
  assert.match(panel.content.innerHTML, /value="31\/10\/2026"/);
  assert.equal(panel.button.disabled, false);

  await panel.apply('05/03/2026');
  assert.match(panel.content.innerHTML, /value="05\/03\/2026"/);
  assert.equal(panel.requests.filter(url => url.pathname === '/api/dashboard' && url.searchParams.get('asOf') === cutoff).length, 2);
});
