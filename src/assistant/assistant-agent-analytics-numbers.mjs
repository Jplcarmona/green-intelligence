const integer = new Intl.NumberFormat('es-CO');
const number = new Intl.NumberFormat('es-CO',{minimumFractionDigits:2,maximumFractionDigits:2});
const separator = number.formatToParts(0).find(part => part.type === 'decimal').value;

export function localizedDecimal(value,places = 2) {
  const parts = /^(?<sign>-?)(?<whole>\d+)(?:\.(?<fraction>\d+))?$/.exec(String(value ?? ''))?.groups;
  if (!parts) return '—';
  return parts.sign + integer.format(BigInt(parts.whole))
    + (places ? separator + (parts.fraction ?? '').padEnd(places,'0').slice(0,places) : '');
}

export const money = value => {
  const label = localizedDecimal(value);
  return label === '—' ? label : label + ' COP';
};
export const count = value => value == null ? '—' : integer.format(BigInt(String(value).replace(/\.0+$/,'')));
export const percent = value => value == null ? '—' : number.format(Number(value)) + ' %';
export const formatDate = value => value.split('-').reverse().join('/');
export const interval = ({start,end}) => `${formatDate(start)} a ${formatDate(end)}`;

export function chart(title,type,unit,labels,label,raw) {
  const values = raw.map(value => {
    const numeric = value == null ? null : Number(value);
    return Number.isFinite(numeric) && Math.abs(numeric) <= Number.MAX_SAFE_INTEGER ? numeric : null;
  });
  return values.some(value => value !== null) ? {chart:{title,type,unit,labels,series:[{label,values}]}} : {};
}
