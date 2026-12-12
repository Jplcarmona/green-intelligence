import { chart, count, interval, localizedDecimal, money } from './assistant-agent-analytics-numbers.mjs';

const factorLabels = ['Compradores distintos','Frecuencia media por comprador','Importe promedio por registro confirmado'];
const paths = [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
const abs = value => value < 0n ? -value : value;

function fraction(numerator,denominator = 1n) {
  if (denominator < 0n) return fraction(-numerator,-denominator);
  let a = abs(numerator), b = denominator;
  while (b) [a,b] = [b,a % b];
  return [numerator/a,denominator/a];
}

function decimal(value) {
  const [whole,part = ''] = value.split('.');
  return fraction(BigInt(whole + part),10n**BigInt(part.length));
}

const plus = ([a,b],[c,d]) => fraction(a*d + c*b,b*d);
const difference = (value,[a,b]) => plus(value,[-a,b]);
const times = ([a,b],[c,d]) => fraction(a*c,b*d);
const dividedBy = ([a,b],value) => fraction(a,b*value);
const product = values => values.reduce(times,[1n,1n]);

function scaled([a,b],places) {
  const sign = a < 0n ? -1n : 1n;
  return sign * ((abs(a)*10n**BigInt(places)*2n + b)/(2n*b));
}

function fixed(value,places = 2) {
  const sign = value < 0n ? '-' : '';
  const digits = String(abs(value)).padStart(places + 1,'0');
  return places ? `${sign}${digits.slice(0,-places)}.${digits.slice(-places)}` : sign + digits;
}

function variation(value,previous) {
  if (!previous[0]) return '—';
  const ratio = times(difference(value,previous),fraction(previous[1]*100n,previous[0]));
  return localizedDecimal(fixed(scaled(ratio,2))) + ' %';
}

function factors(row,prefix) {
  const amount = decimal(row[`${prefix}_amount`]);
  const buyers = BigInt(row[`${prefix}_buyers`]);
  const operations = BigInt(row[`${prefix}_operations`]);
  return {amount,buyers,operations,values:buyers && operations
    ? [fraction(buyers),fraction(operations,buyers),dividedBy(amount,operations)] : null};
}

function attribution(previous,current) {
  const totals = Array.from({length:3},() => fraction(0n));
  for (const path of paths) {
    const values = [...previous.values];
    for (const i of path) {
      const before = product(values);
      values[i] = current.values[i];
      totals[i] = plus(totals[i],difference(product(values),before));
    }
  }
  const exactCents = totals.map(value => dividedBy(times(value,[100n,1n]),BigInt(paths.length)));
  const rounded = exactCents.map(value => scaled(value,0));
  const target = scaled(difference(current.amount,previous.amount),2);
  const remainder = target - rounded.reduce((sum,value) => sum + value,0n);
  if (remainder) {
    const direction = remainder < 0n ? -1n : 1n;
    const residuals = exactCents.map((value,i) => times(difference(value,[rounded[i],1n]),[direction,1n]));
    const order = [0,1,2].sort((a,b) => {
      const delta = difference(residuals[b],residuals[a])[0];
      return delta > 0n ? 1 : delta < 0n ? -1 : a - b;
    });
    for (const i of order.slice(0,Number(abs(remainder)))) rounded[i] += direction;
  }
  return rounded;
}

const moneyFraction = value => value == null ? '—' : money(fixed(scaled(value,2)));
const ratioLabel = value => value == null ? '—' : localizedDecimal(fixed(scaled(value,2)));

export async function decomposeRevenue(client,meta,period,scope,filters) {
  const {rows:[row]} = await client.query(`WITH observed AS (
      SELECT f.cliente_id,f.importe_cop,f.fecha BETWEEN $2::date AND $3::date AS actual
      FROM dw.fact_ventas f ${scope.joins} WHERE ${scope.where}
    ) SELECT COALESCE(SUM(importe_cop) FILTER (WHERE actual),0)::text AS current_amount,
      COALESCE(SUM(importe_cop) FILTER (WHERE NOT actual),0)::text AS previous_amount,
      COUNT(*) FILTER (WHERE actual) AS current_operations,COUNT(*) FILTER (WHERE NOT actual) AS previous_operations,
      COUNT(DISTINCT cliente_id) FILTER (WHERE actual) AS current_buyers,
      COUNT(DISTINCT cliente_id) FILTER (WHERE NOT actual) AS previous_buyers FROM observed`,scope.params);
  const previous = factors(row,'previous'), current = factors(row,'current');
  const comparable = Boolean(previous.values && current.values);
  const contributions = comparable ? attribution(previous,current) : [];
  const previousFactors = [fraction(previous.buyers),previous.values?.[1],previous.values?.[2]];
  const currentFactors = [fraction(current.buyers),current.values?.[1],current.values?.[2]];
  const format = [value => count(value[0]),ratioLabel,moneyFraction];
  const ratios = (value,base) => value && base ? variation(value,base) : '—';
  const incomePerBuyer = state => state.buyers ? dividedBy(state.amount,state.buyers) : null;
  const delta = moneyFraction(difference(current.amount,previous.amount));
  const findings = comparable ? contributions.map((value,index) => `${factorLabels[index]} aportó ${money(fixed(value))} a la variación.`) : [];
  if (comparable) {
    const movement = contributions.reduce((sum,value)=>sum+value,0n);
    const direction = movement < 0n ? 'disminuyó' : movement > 0n ? 'aumentó' : 'se mantuvo';
    findings.unshift('La facturación ' + direction + '. El efecto de compradores se distingue de frecuencia e importe por registro. '
      + 'El ingreso medio por comprador pasó de ' + moneyFraction(incomePerBuyer(previous)) + ' a ' + moneyFraction(incomePerBuyer(current)) + '.');
  }
  const limitations = ['Facturación = compradores distintos × registros confirmados por comprador × importe por registro. El registro corresponde al grano de Gold.',
    'Cada aporte es el promedio de seis órdenes de sustitución de factores (Shapley). El ajuste de centavos concilia con la diferencia total. Son contribuciones contables.'];
  const duration = ({start,end}) => Date.parse(end) - Date.parse(start);
  if (duration(period.current) !== duration(period.previous)) limitations.push('Los periodos tienen distinta cantidad de días. Se comparan totales y frecuencias observados.');
  if (!comparable) limitations.push('Un periodo carece de compradores u operaciones confirmadas. No se pueden estimar los aportes de los tres factores.');
  if (meta.source === 'synthetic') limitations.push('Importes de prueba en COP con la TRM simulada registrada.');
  return {
    summary:`Descomposición de la facturación de ${interval(period.current)} frente a ${interval(period.previous)}. `
      + `Pasó de ${moneyFraction(previous.amount)} a ${moneyFraction(current.amount)}. Diferencia ${delta}.`,
    rows:{headers:['Indicador','Periodo anterior','Periodo actual','Variación','Aporte neto (COP)'],values:[
      ['Facturación',moneyFraction(previous.amount),moneyFraction(current.amount),variation(current.amount,previous.amount),delta],
      ...factorLabels.map((label,index) => [label,format[index](previousFactors[index]),format[index](currentFactors[index]),
        ratios(currentFactors[index],previousFactors[index]),comparable ? money(fixed(contributions[index])) : '—']),
      ['Registros confirmados',count(previous.operations),count(current.operations),variation(fraction(current.operations),fraction(previous.operations)),'—'],
      ['Ingreso medio por comprador',moneyFraction(incomePerBuyer(previous)),moneyFraction(incomePerBuyer(current)),
        ratios(incomePerBuyer(current),incomePerBuyer(previous)),'—'],
    ]},findings,limitations,sources:scope.sources,asOf:period.current.end,source:meta.source,period,filters,
    href:'#reports',label:'Informes',evidenceCategory:'decomposition',metric:'Facturación y aportes de compradores, frecuencia e importe',complete:comparable,
    ...(comparable ? chart('Aportes a la variación de la facturación','bar','COP',factorLabels,'Aporte neto en COP',contributions.map(value => fixed(value))) : {}),
  };
}
