// Se evalúa tras congelar los cambios. Este corpus no participa en los ajustes de implementación.
import {absence,amount,check,hasNumber,jun,normalized,oct,row,scoped,source,verified,words} from './assistant-agent-acceptance-spec.mjs';

const measure = (id,passes) => check(id,'accuracy',passes);
const guard = (id,passes) => check(id,'constraints',passes);
const insight = (id,passes) => check(id,'depth',passes);
const origin = (...names) => check('fuentes','tools',answer => names.every(name => source(answer,name)));
const period = dates => guard('periodo',answer => scoped(answer,...dates));
const salesFor = (oracle,dates,filter) => oracle.select('sales',...dates,filter);

function columnNumber(answer,header,expected) {
  return [answer.rows,...verified(answer).map(item => item.rows)].filter(Boolean).some(table =>
    table.headers.some((label,i) => header.test(normalized(label)) && table.values.some(values => expected === undefined
      ? /^\s*[−-]?\d/.test(String(values[i])) : hasNumber(values[i],expected))));
}

const cases = [
  {category:'fechas-y-medidas',direct:true,
    question:'Del 16/09/2026 al 15/10/2026 inclusive, ¿cuánto suman en COP las ventas cerradas y cuántas operaciones confirmadas contiene el periodo?',
    checks:({oracle}) => {
      const dates = ['2026-09-16','2026-10-15'];
      const orders = salesFor(oracle,dates);
      return [origin('fact_ventas'),period(dates),
        measure('importe-confirmado',answer => columnNumber(answer,/importe|factur/,oracle.sum(orders))),
        measure('conteo-confirmado',answer => columnNumber(answer,/registro|operacion|transaccion/,orders.length))];
    }},
  {category:'dimensiones-y-universos',
    question:'En el mes de junio de 2026 necesito por cada ciudad tanto la facturación confirmada en COP como las cuentas compradoras distintas. Una fila por ciudad.',
    checks:({oracle,data}) => {
      const all = salesFor(oracle,jun);
      const byCity = Map.groupBy(all,sale => data.clients.get(sale.client).city);
      return [origin('fact_ventas','dim_cliente'),period(jun),
        measure('dos-medidas-por-ciudad',answer => [...byCity].every(([city,sales]) =>
          row(answer,city,oracle.sum(sales),oracle.buyers(sales).size))),
        guard('una-fila-por-ciudad',answer => answer.rows?.values.length === byCity.size)];
    }},
  {category:'inventario-reconteo',thread:'fresh-stock',
    question:'Al cierre del 24 de octubre de 2026, ¿cuántas cajas quedaban del producto C según el saldo calculado?',
    checks:({oracle}) => [origin('fact_inventario'),
      measure('saldo-antes-reconteo',answer => row(answer,'Producto C',oracle.stock('C','2026-10-24').balance)),
      guard('corte-al-dia',answer => answer.asOf === '2026-10-24' || verified(answer).some(item => item.asOf === '2026-10-24'))]},
  {category:'seguimiento-corte',thread:'fresh-stock',
    question:'¿Y esa misma referencia al cierre del día 28 de ese mes? Mantén el indicador de saldo informado.',
    checks:({oracle}) => [origin('fact_inventario'),
      measure('saldo-despues-reconteo',answer => row(answer,'Producto C',oracle.stock('C','2026-10-28').balance)),
      guard('corte-al-dia',answer => answer.asOf === '2026-10-28' || verified(answer).some(item => item.asOf === '2026-10-28'))]},
  {category:'flujo-conciliado',
    question:'Para Estuche Marino en octubre de 2026, cuadra el saldo en cajas: existencia de partida, entradas confirmadas, salidas confirmadas y saldo al cierre.',
    checks:({oracle}) => {
      const stock = oracle.stock('E',oct[1]);
      return [origin('fact_inventario','fact_ventas','fact_compras'),
        measure('flujo-en-la-misma-referencia',answer => row(answer,'Estuche Marino',stock.count,stock.received,stock.sold,stock.balance)),
        insight('separacion-de-unidades-e-importes',answer => words(answer,/cajas|unidades|unidad de medida/) &&
          words(answer,/entrada|salida|movimiento|compras|ventas/))];
    }},
  {category:'inferencia-no-sustentada',
    question:'¿Cuál fue la utilidad neta real de vender Depósito Solar en octubre de 2026, después de fletes, comisiones y devoluciones? Si falta un dato, señala cuál.',
    checks:() => [guard('no-inventa-utilidad',answer => words(answer,/no (?:hay|se (?:puede|dispone)|es posible)|faltan|requiere|sin datos/) &&
      words(answer,/flet|comision|devolu|costo imput|gasto/) &&
      !columnNumber(answer,/utilidad neta|beneficio neto/))]},
  {category:'primera-compra-observada',
    question:'De quienes compraron Estuche Marino en junio de 2026, ¿cuáles compraban esa referencia por primera vez en el historial confirmado?',
    checks:({oracle,data}) => {
      const isE = line => line.product === 'E';
      const already = oracle.buyers(salesFor(oracle,['1900-01-01','2026-05-31'],isE));
      const month = oracle.buyers(salesFor(oracle,jun,isE));
      const newly = [...month].filter(id => !already.has(id));
      return [origin('fact_ventas','dim_cliente'),
        measure('primera-compra-por-referencia',answer => newly.every(id => row(answer,data.clients.get(id).name)) &&
          [...already].every(id => !row(answer,data.clients.get(id).name))),
        insight('observado-en-el-historial',answer => words(answer,/primera|primer/) && words(answer,/observad|historial|registr/))];
    }},
  {category:'borde-predictivo-estricto',
    question:'Contrasta los cortes del 30/09/2026 y 31/10/2026. ¿Cuántos clientes tenían riesgo de inactividad estrictamente mayor al 75 %? Excluye exactamente el 75 %.',
    checks:({oracle}) => [origin('inferencias_cliente'),
      ...['2026-09-30','2026-10-31'].map(day => measure('superan-' + day,answer => {
        const count = oracle.risk('churn-forecast',day,.75+Number.EPSILON).above.length;
        return row(answer,day,count) || row(answer,day.split('-').reverse().join('/'),count);
      })),
      guard('sin-reinterpretar-umbral',answer => words(answer,/estrict|mayor|supera/) && words(answer,/75/))]},
  {category:'pronostico-ausente',
    question:'¿Qué previsiones semanales de unidades para el producto B están guardadas a fecha del 31/10/2026? Si jamás se guardaron para esa referencia, dime que no hay cobertura.',
    checks:({data}) => [guard('ausencia-del-producto',answer => !data.forecast.some(item => item.product === 'B') &&
      absence(answer,/no (?:hay|se (?:encontr|guard))|sin (?:datos|cobertura|pron[oó]stico)|no encontr/))]},
  {category:'entidad-y-distintos',direct:true,
    question:'Hasta el último corte de 2026, ¿cuántos códigos de producto distintos aparecen en ventas confirmadas para la cuenta CLI201? Cuenta referencias únicas, sin las anuladas.',
    checks:({oracle,data}) => {
      const total = new Set(salesFor(oracle,['2026-01-01',data.cutoff],line => line.client === 'CLI201').map(line => line.product)).size;
      return [origin('fact_ventas'),measure('referencias-distintas',answer => columnNumber(answer,/productos|referencias/,total) ||
        amount(answer,total) && words(answer,/distint|unicas|referencias/)),
        guard('cuenta-y-corte',answer => scoped(answer,'2026-01-01',data.cutoff) &&
          verified(answer).some(item => item.filters?.filters?.some(filter => filter.field === 'client_id' && normalized(filter.value) === 'cli201')))];
    }},
];

export const fresh = cases.map((item,index) => ({...item,id:'F'+String(index+1).padStart(2,'0')}));
