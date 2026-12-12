const list = new Intl.ListFormat('es-CO');
const date = value => value.split('-').reverse().join('/');

export function describePeriod(start,end) {
  if (!start) return 'Historial disponible hasta el ' + date(end);
  if (start === end) return 'Solo el ' + date(end);
  return 'Del ' + date(start) + ' al ' + date(end);
}

export function describeQuery({ topic, measures = [], dimensions = [], filters = [], period, order, limit }) {
  const grouping = dimensions.map(label => label.toLocaleLowerCase('es-CO'));
  const subject = grouping.length ? topic + ' por ' + list.format(grouping) : topic;
  return [
    measures.length ? subject + ', con ' + list.format(measures) : subject,
    ...filters, period, order,
    limit ? 'Hasta ' + limit + (limit === 1 ? ' resultado' : ' resultados') : '',
  ].filter(Boolean).join('. ') + '.';
}
