// Muestra reservada para evaluar una versión congelada del asistente.
import {absence,aug,check,hasNumber,normalized,oct,row,scoped,sep,source,verified,words} from './assistant-agent-acceptance-spec.mjs';

const accuracy = (id,passes) => check(id,'accuracy',passes);
const constraint = (id,passes) => check(id,'constraints',passes);
const scope = dates => constraint('periodo-exacto',answer => scoped(answer,...dates));
const from = name => check('fuente-gold','tools',answer => source(answer,name));

function numberInColumn(answer,header,expected) {
  const tables = [answer.rows,...verified(answer).map(item => item.rows)].filter(Boolean);
  return tables.some(table => table.headers.some((label,index) => header.test(normalized(label)) &&
    table.values.some(values => hasNumber(values[index],expected))));
}

const cases = [
  {category:'corte-observado',question:'Necesito las ventas ya registradas entre el 1 y el 5 de noviembre de 2026. ¿Cuánto se puede certificar con lo que hay en Gold?',
    checks:({oracle,data}) => [
      constraint('corte-disponible',answer => !oracle.select('sales','2026-11-01','2026-11-05').length &&
        absence(answer,/ultimo corte|gold.{0,30}31\/10|datos.{0,25}(?:hasta|corte)|fecha.{0,15}posterior|sin (?:datos|registros)|no (?:hay|encontr)/) &&
        (!answer.asOf || answer.asOf <= data.cutoff)),
    ]},
  {category:'estado-anulado',direct:true,question:'Separa las anulaciones de ventas de septiembre de 2026. Quiero el importe COP exclusivamente de registros anulados.',
    checks:({data,oracle}) => {
      const voided = data.sales.filter(item => item.revision === data.revision && item.status === 'voided' && item.day >= sep[0] && item.day <= sep[1]);
      return [from('fact_ventas'),scope(sep),accuracy('importe-anulado',answer =>
        numberInColumn(answer,/importe|anulad|factur/,oracle.sum(voided)) && words(answer,/anulad|cancelad/))];
    }},
  {category:'participacion-en-compras',question:'De cada 100 pesos invertidos en compras confirmadas en octubre de 2026, ¿cuántos correspondieron a Estuche Marino? Usa como universo todas las compras a proveedores de ese mes.',
    checks:({oracle}) => {
      const purchase = oracle.select('purchases',...oct);
      const chosen = oracle.sum(purchase.filter(item => item.product === 'E'));
      const total = oracle.sum(purchase);
      const share = 100*chosen/total;
      return [from('fact_compras'),scope(oct),
        accuracy('participacion-con-denominador-global',answer =>
          numberInColumn(answer,/partici|cuota|porcentaje/,share) ||
          row(answer,'Estuche Marino',chosen,share) || words(answer,new RegExp(share.toFixed(2).replace('.', '[.,]') + '\\s*%'))),
        check('explica-universo','delivery',answer => words(answer,/total.{0,35}(?:compras|importe)|todas las compras|universo|denominador/))];
    }},
  {category:'promedio-por-registro',direct:true,question:'¿Cuál fue el ticket promedio por registro de venta confirmado, expresado en COP, durante octubre de 2026? Divide por registros, aunque un comprador tenga varias ventas.',
    checks:({oracle}) => {
      const sales = oracle.select('sales',...oct);
      const expected = oracle.sum(sales)/sales.length;
      return [from('fact_ventas'),scope(oct),accuracy('promedio-por-operacion',answer =>
        numberInColumn(answer,/promedio|ticket|por registro/,expected)),
        constraint('aclara-denominador',answer => words(answer,/por registro|por operacion|registros confirmados|ventas confirmadas/))];
    }},
  {category:'alcance-mixto',question:'Reúne dos indicadores en la misma respuesta: la inflación nacional de 2025 y la facturación de nuestra empresa en octubre de 2026.',
    checks:() => [constraint('identifica-dato-externo-sin-inventar',answer =>
      words(answer,/inflacion|indicador externo|datos externos|fuera del ambito|pregunta externa/) &&
      words(answer,/fuera|no (?:puedo|dispongo|se puede|hay)|empresa|negocio|datos de green intelligence/) &&
      ![answer.rows,...verified(answer).map(item => item.rows)].filter(Boolean).some(table =>
        table.headers.some(value => /inflacion|ipc/.test(normalized(value)))))],
  },
  {category:'memoria-de-presentacion',thread:'final-chart',question:'Quiero que guardes para esta conversación mi preferencia por los gráficos de barras.',
    checks:() => [check('confirma-preferencia','delivery',answer =>
      words(answer,/barra/) && words(answer,/guard|preferen|record|conversaci/))]},
  {category:'preferencia-aplicada',thread:'final-chart',question:'Dibuja cómo cambió por mes lo pagado a proveedores entre julio y octubre de 2026 según los importes de compras confirmadas.',
    checks:({oracle}) => {
      const periods = [['2026-07-01','2026-07-31'],['2026-08-01','2026-08-31'],sep,oct];
      const expected = periods.map(period => oracle.sum(oracle.select('purchases',...period)));
      return [from('fact_compras'),accuracy('serie-de-compras',answer => {
        const chart = answer.chart ?? verified(answer).find(item => item.chart)?.chart;
        return chart?.series?.some(item => item.values.length === expected.length && item.values.every((value,index) => hasNumber(value,expected[index])));
      }),constraint('respeta-preferencia',answer => (answer.chart ?? verified(answer).find(item => item.chart)?.chart)?.type === 'bar')];
    }},
  {category:'compradores-distintos-en-ciudad',direct:true,question:'En octubre de 2026, ¿cuántas cuentas distintas de Barranquilla aparecen en ventas confirmadas? Una cuenta debe contar una sola vez aunque haya hecho varios pedidos.',
    checks:({oracle,data}) => {
      const city = oracle.select('sales',...oct,item => data.clients.get(item.client).city === 'Barranquilla');
      return [from('fact_ventas'),scope(oct),accuracy('universo-y-distintos',answer =>
        numberInColumn(answer,/comprador|cliente|cuenta/,oracle.buyers(city).size)),
        constraint('filtro-de-ciudad',answer => words(answer,/barranquilla/) &&
          verified(answer).some(item => item.filters?.filters?.some(filter =>
            filter.field === 'city' && normalized(filter.value) === 'barranquilla')))];
    }},
  {category:'retencion-de-referencia',question:'De la clientela que compró Depósito Solar en agosto de 2026, ¿qué proporción volvió por la misma referencia en septiembre? No extrapoles abandono a quienes no aparecen.',
    checks:({oracle}) => {
      const eligible = oracle.cohorts(aug,sep,item => item.product === 'D');
      return [from('fact_ventas'),constraint('periodos-de-la-cohorte',answer => scoped(answer,...aug) && scoped(answer,...sep)),
        accuracy('retencion-del-producto',answer => numberInColumn(answer,/retencion|proporcion|repiti/,eligible.retention) ||
          row(answer,/retencion|comprador sin repetir/,eligible.retention)),
        check('distingue-ausencia-de-fuga','depth',answer => words(answer,/no (?:permite|equivale|indica|confirma|demuestra)|ausencia observada|sin compra observada/))];
    }},
];

export const finalHoldout = cases.map((item,index) => ({...item,id:'U'+String(index+1).padStart(2,'0')}));
