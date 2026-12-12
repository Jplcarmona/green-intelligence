import { normalize } from './assistant-query.mjs';

const canonical=value=>normalize(value).replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const contains=(text,key)=>(' '+text+' ').includes(' '+key+' ');
const codePattern={clients:/\bCLI[- ]?\d+\b/gi,products:/\bPRO[- ]?\d+\b/gi};
const collections={clients:'client',products:'product'};
const exclude = /\b(?:dejemos|olvida|descarta|sin filtrar|quita el filtro|toda la empresa|sin seleccionar)\b/;
const nameTokens=value=>canonical(value).split(' ').filter(word=>!['de','del','la','las','los','el'].includes(word));

export function matchMentions(question,catalogs) {
  const text=canonical(question);
  return Object.entries(catalogs).flatMap(([collection,rows])=>{
    const kind=collections[collection];
    const idHint=new RegExp('\\b'+(kind==='client'?'cliente':'producto')+'\\s+(?:con codigo\\s+|codigo\\s+)?([\\p{L}\\p{N}_-]{1,24})\\b','u').exec(text)?.[1];
    const codes=[...(question.match(codePattern[collection]) ?? []),
      ...(idHint && rows.some(row=>canonical(row.id)===idHint) ? [idHint] : [])];
    const matches=rows.filter(row=>{
      const label=canonical(row.name ?? '');
      return codes.length ? codes.some(code=>canonical(code)===canonical(row.id) || code.replace(' ','').toUpperCase()===row.id.toUpperCase())
        : label.length >= 4 && contains(text,label);
    });
    const compactText=nameTokens(question).join(' ');
    const close=!codes.length && !matches.length ? rows.filter(row=>{
      const name=nameTokens(row.name ?? '');
      return name.length>=2 && name.slice(0,2).every(word=>word.length>=3) && contains(compactText,name.slice(0,2).join(' '));
    }) : [];
    if (!matches.length && !close.length) return [];
    const longest=Math.max(...matches.map(row=>canonical(row.name ?? '').length));
    const selected=codes.length ? matches : matches.length ? matches.filter(row=>canonical(row.name ?? '').length === longest) : close;
    return [{kind,rows:selected.slice(0,5),byCode:codes.length>0}];
  });
}

export function scopedMentions(question,mentions) {
  if (exclude.test(normalize(question))) return mentions.filter(entry=>entry.byCode);
  return mentions;
}

export function bindMentionFilters(filters,mentions,allowed) {
  const next=[...filters];
  for (const mention of mentions) {
    if (mention.rows.length !== 1) continue;
    const field=mention.kind+'_id';
    if (!allowed.some(option=>option.id===field)) return null;
    const label=mention.kind;
    const filtered=next.filter(filter=>![field,label].includes(filter.field));
    next.splice(0,next.length,...filtered,{field,op:'eq',value:mention.rows[0].id});
  }
  return next;
}
