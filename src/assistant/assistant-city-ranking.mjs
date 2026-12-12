export const purchaseCityNotice = 'Gold registra el proveedor de las compras, y para compararlas por ciudad hace falta la ubicación del proveedor o de la compra. Puedes consultar el importe por proveedor.';

const measures = {
  amount:{ article:'la', label:'facturación', unit:' COP' },
  count:{ article:'el', label:'número de ventas confirmadas', unit:' registros' },
  average:{ article:'el', label:'ticket promedio', unit:' COP por registro' },
};

export function describeCityRanking(answer, intent, geography) {
  if (answer.layer !== 'gold') return answer;
  const known = answer.rows.values.filter(([city]) => city !== 'Sin ciudad registrada');
  const metric = answer.context.gold.orderBy;
  let summary;
  if (!known.length) summary = 'Para ese periodo, Gold no tiene ventas con una ciudad registrada.';
  else if (metric === 'units') summary = 'La tabla ordena las ciudades por cantidad vendida dentro de cada unidad del catálogo.';
  else {
    const { article, label, unit } = measures[metric];
    const leaders = known.filter(row => row[1] === known[0][1]).map(([city]) => city);
    const direction = intent.order === 'asc' ? 'menor' : 'mayor';
    const subject = leaders.length > 1 ? leaders.join(', ') + ' empataron con' : leaders[0] + ' registró';
    summary = subject + ' ' + article + ' ' + direction + ' ' + label + ' entre las ciudades registradas (' + known[0][1] + unit + ').';
  }
  if (intent.metric === 'profit') summary = 'Para calcular la ganancia hace falta el costo de lo vendido. ' + summary;
  return { ...answer, text:[summary,answer.text,geography.purchases ? purchaseCityNotice : ''].filter(Boolean).join(' ') };
}
