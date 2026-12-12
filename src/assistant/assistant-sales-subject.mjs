import { canAccess } from '../core/auth.mjs';
import { months, normalize, startsWithRanking } from './assistant-query.mjs';

const monthsPattern = months.join('|');
const timeframe = new RegExp('\\s+(?:durante|desde|hasta|entre|al\\s+corte|con\\s+corte|frente\\s+a|respecto\\s+a|vs|versus|comparad\\w*\\s+con|(?:de|para|en|por)\\s+cada|por\\s+(?:mes(?:es)?|productos?|clientes?|ciudad(?:es)?|moneda)|(?:el|del|este)\\s+(?:mes|año|trimestre|semana)|en\\s+(?:(?:el\\s+)?(?:mes|año|trimestre|semana|per[ií]odo)|(?:la\\s+)?ciudad|moneda|USD|COP|\\d+|' + monthsPattern + '))\\b','iu');
const periodOnly = new RegExp('^(?:(?:el|este|ese|aquel|ultimo)\\s+)?(?:mes|ano|trimestre|semana|periodo|historial|ayer|hoy|\\d{1,4}|' + monthsPattern + ')(?:\\b|$)');
const dimensions = { cliente:'client', producto:'product', ciudad:'city', proveedor:'supplier' };
const labels = { client:'Cliente', product:'Producto', city:'Ciudad' };

export function salesSubjectValue(value) {
  const trimmed = value.replace(/[?!.;,]+$/u,'').trim();
  const type = /^(?:(?:el|la|un|una)\s+)?(cliente|producto|ciudad|proveedor)\b(?:\s+(?:de|llamado|llamada)\b)?\s*/iu.exec(trimmed);
  const term = trimmed.slice(type?.[0].length ?? 0).replace(/^["«“]|["»”]$/gu,'').trim();
  return { term, dimension:dimensions[type?.[1].toLowerCase()] };
}

export function salesSubject(question) {
  const scope = /\b(?:ventas?|facturaci[oó]n|ingresos?|vendimos|vendi[oó])(?:\s+(?:net[ao]s?|totales|confirmadas|anuladas))?\s+(?:de(?:l)?|para|al)\s+(.+)$/iu.exec(question)?.[1]
    ?? /^[¿¡ ]*cu[aá]nto\s+(?:vendi[oó]|factur[oó])\s+(?!en\b|por\b|seg[uú]n\b)(.+)$/iu.exec(question)?.[1];
  if (!scope) return null;
  const quoted = /^(?:(?:el|la)\s+)?(?:(?:cliente|producto|proveedor|ciudad)\s+)?["«“]([^"»”]+)["»”]/iu.exec(scope);
  const fragment = quoted?.[0] ?? scope.split(timeframe,1)[0];
  const candidate = salesSubjectValue(fragment);
  const term = normalize(candidate.term);
  if (!quoted && !candidate.dimension && (!term || periodOnly.test(term) || startsWithRanking(term)
      || /^(?:el )?listado de (?:los |las )?(?:clientes|productos|ciudades)\b/.test(term)
      || /^(?:(?:la|el) )?(?:(?:primer[oa]?|segund[oa]|tercer[oa]?|cuart[oa]|ultim[oa]|proxim[oa]|siguiente)\s+)?(?:semana|trimestre|quincena|ano|mes|ayer|hoy)\b/.test(term)
      || /^clientes? (?:inactiv[oa]s?|activ[oa]s?)\b/.test(term)
      || /^(?:mas de|menos de|mayor(?:es)? (?:a|de)|menor(?:es)? (?:a|de)|al menos|hasta|por encima|por debajo|entre|los|las|todos|todas|nuestros|nuestras|nuestra empresa|la empresa|nuestro negocio|green services|cada|todo)\b/.test(term))) return null;
  return { ...candidate, scopeQuestion:question.slice(0,-scope.length) + scope.slice(fragment.length) };
}

export async function resolveSalesSubject(service, actor, subject, asOf) {
  if (subject.dimension === 'supplier') {
    return { message:'Gold relaciona proveedores con compras. Para ese proveedor puedes consultar sus compras.', sources:[] };
  }
  if (!subject.term || subject.term.length > 120) return { message:'Indica el nombre o código del cliente o producto.', sources:[] };
  const term = normalize(subject.term);
  const wants = dimension => !subject.dimension || subject.dimension === dimension;
  const clientsAllowed = (wants('client') || wants('city')) && canAccess(actor,'clients');
  const productsAllowed = wants('product') && canAccess(actor,'products');
  if (!clientsAllowed && !productsAllowed) return { message:'Tu rol no tiene permiso para consultar el catálogo solicitado.', sources:[] };
  const read = resource => service.catalog ? service.catalog(resource) : service.list(resource,{asOf});
  const [clients,products] = await Promise.all([
    clientsAllowed ? read('clients') : [],
    productsAllowed ? read('products') : [],
  ]);
  const sources = [
    ...(clientsAllowed ? ['dw.dim_cliente'] : []),
    ...(productsAllowed ? ['dw.dim_producto'] : []),
  ];
  const cities = [...new Map(clients.filter(row => row.city).map(row => [normalize(row.city),row.city])).values()];
  const entries = [
    ...(wants('client') ? clients.map(({id,name}) => ({ dimension:'client',id,name })) : []),
    ...products.map(({id,name}) => ({ dimension:'product',id,name })),
    ...(wants('city') ? cities.map(name => ({ dimension:'city',name })) : []),
  ];
  const codes = entries.filter(row => row.id && normalize(row.id) === term);
  const exact = codes.length ? codes : entries.filter(row => normalize(row.name) === term);
  if (exact.length === 1) return { selection:exact[0], sources };

  const candidates = exact.length ? exact : entries.filter(row => normalize(row.name).includes(term));
  if (candidates.length) return {
    message:'Encontré ' + candidates.length + ' ' + (candidates.length === 1 ? 'coincidencia. Confirma el código o el nombre exacto para calcular las ventas.' : 'coincidencias. Indica el código o especifica el tipo de registro.'),
    sources,
    rows:{ headers:['Tipo','Nombre','Código'], values:candidates.slice(0,10)
      .map(row => [labels[row.dimension],row.name,row.id ?? '—']) },
  };
  const what = subject.dimension ? labels[subject.dimension].toLowerCase() : 'cliente, producto o ciudad';
  return { message:'No encontré en Gold un registro de ' + what + ' con el nombre «' + subject.term + '». Revisa el nombre o escribe su código.', sources };
}
