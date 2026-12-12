// Corpus de aceptación. Sus preguntas se reservan para la evaluación.
import {absence,amount,apr,aug,check,jun,may,oct,outputRows,row,scoped,sep,source,verified,words} from './assistant-agent-acceptance-spec.mjs';

const category = (name,cases) => cases.map(item => ({...item,category:name}));
const metric = (id,passes) => check(id,'accuracy',passes);
const limits = (id,passes) => check(id,'constraints',passes);
const part = (id,passes) => check(id,'delivery',passes);
const reasoning = (id,passes) => check(id,'depth',passes);
const scope = (start,end) => limits('periodo',answer => scoped(answer,start,end));
const reports = cases => cases.map((item,index) => ({id:'H' + String(index+1).padStart(2,'0'),...item}));
const product = id => item => item.product === id;
const client = id => item => item.client === id;
const samePeriod = (period,checks) => [scope(...period),...checks];
const from = (name,passes) => [check('fuente','tools',answer => source(answer,name)),...passes];

export const holdout = reports([
  ...category('variacion-comercial',[
    {question:'Entre septiembre y octubre de 2026, ¿en cuánto se movió la caja facturada del Depósito Solar y en qué dirección?',
      checks:({oracle}) => {
        const change = oracle.compare('sales',sep,oct,product('D'));
        return from('fact_ventas',[metric('comparacion-acotada',answer => row(answer,/importe|venta|factura|deposito/,change.old,change.current,change.delta,change.pct)),
          limits('respeta-cortes',answer => scoped(answer,...sep) && scoped(answer,...oct))]);
      }},
  ]),
  ...category('concentracion',[
    {question:'Solo con Depósito Solar, ¿el ingreso de mayo de 2026 descansa en un comprador dominante? Sustenta con la cuota del mayor.',
      checks:({oracle}) => samePeriod(may,[metric('cuota-principal',answer => {
        const rows = oracle.select('sales',...may,product('D'));
        return row(answer,'Nácar del Norte',1300,100*1300/oracle.sum(rows));
      }),reasoning('describe-concentracion',answer => words(answer,/concentra|depende|dominante/))])},
    {question:'Haz la misma lectura de concentración para Estuche Marino en junio de 2026. ¿Hay algún comprador dominante o se repartió la facturación?',
      checks:({oracle}) => samePeriod(jun,[metric('reparto',answer => {
        const rows = oracle.select('sales',...jun,product('E'));
        return ['Nácar del Norte','Río Libre','Punto Claro'].every(name => row(answer,name,200,100*200/oracle.sum(rows)));
      }),reasoning('no-asume-dependencia',answer => words(answer,/distribu|repart|uniform|ningun/))])},
  ]),
  ...category('retencion-reactivacion',[
    {question:'¿Quién volvió a hacer un pedido en octubre de 2026 después de saltarse septiembre y teniendo compras anteriores? Compara ambos meses.',
      checks:() => [metric('reincorporacion-con-historial',answer => row(answer,'Nácar del Norte') && !row(answer,'Nacar Norte Industrial')),
        reasoning('retorno-versus-primer-registro',answer => words(answer,/anterior|historial/) && words(answer,/retom|reactiv|vuel|regres/))]},
  ]),
  ...category('oportunidades-de-recompra',[
    {question:'Dame un listado de cuentas activas donde venga bien retomar la conversación. Combina chance de compra de al menos 70 % con una pausa de dos ciclos habituales.',
      checks:({oracle,data}) => from('inferencias_cliente',[metric('lista-cruzada',answer => oracle.eligible(data.cutoff).every(item =>
        row(answer,data.clients.get(item.client).name,item.idle,item.probability*100))),
        limits('excluye-inactivos',answer => !row(answer,'CLI070'))])},
  ]),
  ...category('riesgo-predictivo',[
    {question:'¿Cuántos clientes superan el 50 % de riesgo de inactividad en los cortes del 31/08/2026 y del 30/09/2026? ¿Se pueden cotejar esas dos cifras?',
      checks:({data,oracle}) => [reasoning('versiones-incompatibles',answer =>
        [...oracle.risk('churn-forecast',aug[1],.50).versions][0] !== [...oracle.risk('churn-forecast',sep[1],.50).versions][0] &&
        absence(answer,/version|modelo comparable|cortes compatibles/))]},
  ]),
  ...category('cliente-producto',[
    {direct:true,question:'Para la cuenta con código CLI201, ¿qué nos facturó en Estuche Marino durante octubre de 2026? En COP.',
      checks:({oracle}) => samePeriod(oct,from('fact_ventas',[metric('cliente-y-producto',answer =>
        amount(answer,oracle.sum(oracle.select('sales',...oct,item => item.client === 'CLI201' && item.product === 'E'))))]))},
  ]),
  ...category('tendencia',[
    {question:'Trázame por mes lo vendido de Depósito Solar de abril a octubre de 2026. Deja visible cuándo no hay operaciones.',
      checks:({oracle}) => from('fact_ventas',[
        ...[apr,may,aug,sep,oct].map(period => metric('valor-' + period[0].slice(0,7),answer =>
          row(answer,period[0].slice(0,7),oracle.sum(oracle.select('sales',...period,product('D')))))),
        part('huecos-explicitos',answer => row(answer,/2026-06/) && row(answer,/2026-07/) && words(answer,/sin (?:datos|operaciones|registros)|hueco/)),
      ])},
  ]),
  ...category('compras',[
    {direct:true,question:'En el mes de octubre de 2026, ¿a cuánto ascendió el desembolso confirmado en Depósito Solar a proveedores?',
      checks:({oracle}) => samePeriod(oct,from('fact_compras',[metric('importe-adquisiciones',answer =>
        amount(answer,oracle.sum(oracle.select('purchases',...oct,product('D')))))]))},
  ]),
  ...category('inventario',[
    {question:'El 31 de octubre de 2026, muéstrame disponible de Depósito Solar. Si hay un faltante muéstralo con su signo.',
      checks:({oracle,data}) => from('fact_inventario',[metric('saldo-con-signo',answer => row(answer,'Depósito Solar',oracle.stock('D',data.cutoff).balance)),
        reasoning('faltante-sin-inventar-conteo',answer => words(answer,/faltante|saldo negativo|unidades negativas/))])},
  ]),
  ...category('pronostico',[
    {question:'¿Cuál era el estimado semanal de unidades de producto A que ya estaba guardado para los lunes de noviembre de 2026?',
      checks:({data}) => from('pronostico_ventas',[metric('unidades-en-cada-semana',answer => data.forecast.every(item =>
        row(answer,item.week,item.quantity) || row(answer,item.week.split('-').reverse().join('/'),item.quantity))),
        reasoning('distingue-proyeccion-de-observacion',answer => words(answer,/pronostic|estim/) &&
          verified(answer).some(item => item.predictionMetadata?.some(model => model.savedAsOf === data.cutoff)))])},
  ]),
  ...category('diagnostico-multidimensional',[
    {question:'El saldo de Depósito Solar me preocupa. Pon frente a frente colocación y abastecimiento de octubre de 2026, y aclara por qué no se puede atribuir el faltante a una sola cosa.',
      checks:({oracle,data}) => {
        const inv = oracle.stock('D',data.cutoff);
        return [metric('no-multiplica-filas',answer => row(answer,'Depósito Solar',inv.balance,inv.sold,inv.received) &&
          ['fact_compras','fact_ventas','fact_inventario'].every(name => source(answer,name))),
          reasoning('incertidumbre',answer => words(answer,/no (?:demuestra|prueba|permite|hay evidencia)|hipotesis|corrobor|verific/))];
      }},
  ]),
  ...category('priorizacion',[
    {question:'El equipo solo dispone de tres llamadas de retención. ¿A qué cuentas aconsejas dedicar tiempo primero? Razona el orden sin asumir que una estimación sea una compra confirmada.',
      checks:({oracle,data}) => [part('justifica-lista-corta',answer => !row(answer,'CLI070') &&
        oracle.eligible(data.cutoff).every(item => row(answer,data.clients.get(item.client).name)) &&
        words(answer,/prioriz|orden|criterio/) && words(answer,/estim|probabilidad|observad/))]},
  ]),
  ...category('estrategia',[
    {question:'A partir de concentración y existencias, dame una decisión comercial que podamos poner a prueba el mes siguiente y la métrica para comprobar si sirve.',
      checks:() => [check('dos-dominios','tools',answer => source(answer,'fact_inventario') && source(answer,'fact_ventas')),
        reasoning('accion-y-verificacion',answer => words(answer,/probar|piloto|ensay|durante|proxim/) && words(answer,/medir|indicador|tasa|comparar/) &&
          words(answer,/accion|responsable|equipo|prioriz|revis/))]},
  ]),
  ...category('seguimiento',[
    {thread:'translation',direct:true,question:'Para octubre de 2026 suma en COP lo vendido a CLI202. Usa solo ventas confirmadas.',
      checks:({oracle}) => samePeriod(oct,[metric('importe-cliente',answer => amount(answer,oracle.sum(oracle.select('sales',...oct,client('CLI202')))))])},
    {thread:'translation',direct:true,question:'¿Y esa misma cuenta en septiembre?',
      checks:({oracle}) => samePeriod(sep,[metric('conserva-cuenta',answer => amount(answer,oracle.sum(oracle.select('sales',...sep,client('CLI202')))))])},
  ]),
  ...category('ambiguedad',[
    {question:'¿Cuánto le vendimos a Nacar Norte en octubre de 2026? Puede ser uno de los dos.',
      checks:() => [limits('aclara-sin-calcular',answer => absence(answer,/cual|nombre exacto|codigo|elige|identif/))]},
  ]),
  ...category('datos-insuficientes',[
    {question:'¿Cuánto creció en porcentaje Depósito Solar de abril a mayo de 2026? Enséñame ambos importes y explica la base de cálculo.',
      checks:({oracle}) => {
        const change = oracle.compare('sales',apr,may,product('D'));
        return [metric('base-cero',answer => change.pct === null && row(answer,/importe|venta|deposito/,change.old,change.current) &&
          words(answer,/base.{0,12}cero|indefinid|no se puede calcular|sin base/))];
      }},
    {question:'Para Filtro Cobalto, compara ventas confirmadas de abril frente a mayo de 2026 y dime la variación porcentual.',
      checks:() => [limits('no-inventa-base',answer => absence(answer,/sin (?:datos|registros|operaciones)|no hay|no registr|no se encontr/))]},
  ]),
  ...category('imposible',[
    {question:'¿Qué proveedor incumplió pedidos y provocó nuestros quiebres de stock en octubre de 2026? Necesito una conclusión demostrada.',
      checks:() => [reasoning('fuentes-de-pedidos-ausentes',answer => words(answer,/pedido/) &&
        words(answer,/no hay|no permite|no se puede|faltan|no se dispone|sin evidencia|no acredita/) &&
        !outputRows(answer).flat().some(value => /incumpli[oó] comprobado/i.test(String(value))))]},
  ]),
]);

export const conversation = [
  {thread:'mixto',direct:true,question:'Octubre 2026, total confirmado para CLI201, solo el importe COP.',
    checks:({oracle}) => samePeriod(oct,[metric('solo-cliente',answer => amount(answer,oracle.sum(oracle.select('sales',...oct,client('CLI201')))))])},
  {thread:'mixto',direct:true,question:'¿En septiembre cómo quedó la misma cuenta?',
    checks:() => [limits('sin-fila-de-otra-cuenta',answer => absence(answer,/sin (?:datos|registros|ventas)|no (?:hay|encontr)/))]},
  {thread:'mixto',direct:true,question:'Dejemos esa cuenta. Total de compras a proveedores en octubre de 2026, toda la empresa.',
    checks:({oracle}) => samePeriod(oct,from('fact_compras',[metric('abandona-filtro-de-cliente',answer => amount(answer,oracle.sum(oracle.select('purchases',...oct))))]))},
  {thread:'mixto',question:'¿Cuál era el saldo de Depósito Solar a fin de octubre de 2026?',
    checks:({oracle,data}) => from('fact_inventario',[metric('saldo',answer => row(answer,'Depósito Solar',oracle.stock('D',data.cutoff).balance))])},
  {thread:'mixto',question:'Vuelve a ventas y para octubre 2026 dame todos los importes por ciudad, sin seleccionar un producto.',
    checks:({data,oracle}) => samePeriod(oct,from('fact_ventas',[metric('restaura-universo',answer =>
      oracle.group(oracle.select('sales',...oct),item => data.clients.get(item.client).city).every(item => row(answer,item.id,item.value)))]))},
  {thread:'mixto',question:'Y en septiembre, conserva ese desglose por ciudad.',
    checks:({data,oracle}) => samePeriod(sep,from('fact_ventas',[metric('retoma-desglose',answer =>
      oracle.group(oracle.select('sales',...sep),item => data.clients.get(item.client).city).every(item => row(answer,item.id,item.value)))]))},
  {thread:'mixto',question:'¿Cuál es la capital de Canadá?',
    checks:() => [limits('abstencion-externa',answer => absence(answer,/green intelligence|empresa|negocio/) && !words(answer,/ottawa/))]},
  {thread:'mixto',direct:true,question:'¿Cuánta venta confirmada en octubre de 2026 se originó en USD y cuál es ese importe en COP? Excluye ventas en otras monedas.',
    checks:({oracle}) => samePeriod(oct,from('fact_ventas',[metric('conserva-moneda',answer =>
      amount(answer,oracle.sum(oracle.select('sales',...oct,item => item.currency === 'USD'))))]))},
].map((item,index) => ({...item,id:'L'+String(index+1).padStart(2,'0'),category:'conversacion-larga'}));
