import { isGoldFollowUp } from './assistant-gold-plan.mjs';
import { forecastActivity, startsWithRanking } from './assistant-query.mjs';

const topicEvidence = {
  sales:/\b(?:ventas?|vend\w*|factur\w*|ingresos?|recaud\w*|rentabil\w*|gananci\w*|margen(?:es)?|utilidad(?:es)?|ticket promedio|(?:balance|desempeno|actividad|lado|rendimiento) comercial)\b/,
  purchases:/\b(?:compras?|compramos|adquisi\w*|proveedor\w*|abastec\w*|desembols\w*|erogacion\w*|costo unitario)\b/,
  customers:/\b(?:clientes?|compradores?|clientela|cli[- ]?\d+)\b/,
  products:/\b(?:productos?|categorias? de producto|sku|pro[- ]?\d+)\b/,
  stock:/\b(?:inventario|stock|existenci\w*|almacen\w*|disponibilidad por producto)\b/,
  forecast:forecastActivity,
  risk:/\b(?:recompra|inactividad comercial|fuga de clientes|riesgo de inactiv\w*)\b/,
  suggestions:/\b(?:pedidos?|sugerencias? de venta)\b/,
};

const entityDatasets = { client:'customers', product:'products' };
const capabilityQuestions = [
  /^(?:ayuda|quien eres|para que (?:sirves|sirve (?:este|el) asistente))$/,
  /^cual(?:es)? (?:es|son) (?:tus (?:funciones|funcionalidades|capacidades|habilidades|limites)|las (?:funciones|funcionalidades|capacidades|habilidades) del asistente)$/,
  /^que (?:funciones|funcionalidades|capacidades|habilidades) (?:tienes|tiene (?:este|el) asistente)$/,
  /^que (?:(?:puedes|sabes) hacer|haces|cosas (?:puedes|sabes) hacer|(?:tipo de )?analisis (?:puedes|sabes) hacer|te puedo preguntar|preguntas (?:puedo|te puedo) hacer|datos puedes consultar|puedo consultar|consultas puedo hacer)$/,
  /^como (?:funcionas|te uso|puedo usarte|trabajas)$/,
  /^(?:en que|como) (?:me puedes ayudar|puedes ayudar(?:me)?)$/,
];
const greetings = /^(?:hola(?: buenas)?|buenas|buen(?: dia|os dias)|buenas (?:tardes|noches)|saludos|hey)$/;
const checkIn = /^(?:como (?:estas|andas|vas|te va|te ha ido|te encuentras|va todo|va tu dia|ha ido tu dia|amaneciste)|que tal(?: estas| todo| va todo| tu dia)?|todo bien|como (?:estas|andas) hoy)(?: y tu)?$/;
const wellbeing = /^(?:(?:yo )?(?:muy |super |todo )?bien(?: por aqui| por aca)?(?: y tu)?|(?:muy |super |todo )?bien(?:,? muchas)? gracias(?: por preguntar)?|excelente gracias(?: por preguntar)?|genial gracias(?: por preguntar)?|todo (?:super|excelente|genial)(?: gracias)?)$/;
const thanks = /^(?:(?:ok|okey|okay|listo|vale|perfecto|genial|entendido|bueno) )?(?:(?:muchas |mil )?gracias(?: por (?:la ayuda|ayudarme|eso|todo|responder|la respuesta))?|te lo agradezco|muy amable)$/;
const ack = /^(?:ok|okey|okay|listo|vale|perfecto|genial|entendido|entiendo|de acuerdo|excelente|bueno|dale|sip|si claro|claro que si|todo claro|ok perfecto|okey perfecto|okey listo|ok listo|listo perfecto|perfecto entendido)(?: (?:perfecto|entendido|listo|vale))?$/;
const chatCheck = /^(?:estas ahi|sigues ahi|me escuchas|probando|test|solo queria saludar|solo quiero (?:saludar|conversar|hablar)|podemos (?:hablar|conversar)(?: normal| normalmente)?|no (?:necesito|quiero) un analisis(?: ahora)?)$/;
const identity = /^(?:como te llamas|cual es tu nombre|eres (?:una ia|un bot|un robot|humano|una persona|un asistente(?: virtual)?))$/;
const farewell = /^(?:adios|chao|hasta (?:luego|pronto|manana)|nos vemos|que (?:tengas|te vaya) (?:bien|buen dia|buena tarde|buena noche))$/;
const explicitOutside = /\b(?:capital (?:de|del) (?!trabajo\b|(?:la |el )?(?:empresa|negocio|compania)\b|green services\b)\S+|pronostico (?:del|de) clima|estado del tiempo|resultado deportivo|resultados? (?:del|de un) partido|biografia de\s+\S+|cuant(?:os|as) (?:discos|albumes|canciones) (?:vendio|publico|grabo))\b/;
const generalNonBusiness = /\b(?:receta(?:s)? de|como cocinar|ingredientes para|preparar (?:una? )?(?:pizza|lasana|arroz|pasta|pastel|torta)|cuentame un chiste|chiste|pelicula|serie de tv|partido de futbol|mundial de futbol|presidente de|elecciones|bitcoin|criptomoneda\w*|horoscopo|zodiaco|fotosintesis|sistema solar)\b|\b(?:escribe(?:me)?|crea(?:me)?|genera(?:me)?|redacta(?:me)?)\s+(?:un |una )?(?:codigo|programa|script|poema|cuento|cancion|ensayo|chiste|carta personal|correo personal)\b|\btraduce(?:me)?\s+(?:al|a)\s+(?:ingles|frances|aleman|portugues|italiano)\b/;
const businessTerms = /\b(?:trm|recencia|ciclo|gold|brier|mae|shapley|pareto|concentracion|margen|ticket|cohorte|reactivacion|pronostico|inactividad|recompra|saldo|conteo|excel|importacion|monitoreo|sugerencia|auditoria|rol(?:es)?|inventario|venta(?:s)?|compra(?:s)?|cliente(?:s)?|producto(?:s)?|proveedor(?:es)?|empresa|negocio|hallazgo(?:s)?)\b/;

export const socialReplies = {
  greeting:'¡Hola! ¿En qué te ayudo hoy?',
  'check-in':'¡Bien, gracias por preguntar! ¿Y tú, cómo vas?',
  wellbeing:'¡Me alegra! Cuéntame en qué te puedo ayudar o si quieres conversar sobre algo del negocio.',
  thanks:'¡Con gusto!',
  ack:'¡Perfecto! Aquí estoy si quieres conversar sobre el negocio o revisar algún dato de Green Intelligence.',
  'chat-check':'¡Aquí estoy! Podemos conversar con normalidad cuando quieras, y si en algún momento necesitas revisar cifras, gráficos o alertas de Green Intelligence, solo dímelo.',
  identity:'Soy el asistente de Green Intelligence. Podemos conversar sobre el negocio con normalidad y, cuando lo necesites, puedo consultar datos verificados y generar gráficos según tu rol.',
  farewell:'¡Hasta luego!',
};

export function socialIntent(text) {
  const phrase = text.replace(/[¿¡?!,.;]+/g,' ').replace(/\s+/g,' ').trim();
  if (greetings.test(phrase)) return 'greeting';
  if (thanks.test(phrase)) return 'thanks';
  if (farewell.test(phrase)) return 'farewell';
  const withoutGreeting = phrase.replace(/^(?:hola|buen dia|buenos dias|buenas tardes|buenas noches|hey) /,'')
    .replace(/^y tu(?: )?/,'');
  if (checkIn.test(withoutGreeting) || phrase === 'y tu') return 'check-in';
  if (wellbeing.test(phrase)) return 'wellbeing';
  if (ack.test(phrase)) return 'ack';
  if (chatCheck.test(phrase)) return 'chat-check';
  if (identity.test(phrase)) return 'identity';
}

export function isRecordValue(text) {
  return /^(?:["«“])?[\p{L}\p{N}][\p{L}\p{N} ._&'()/–-]{0,118}(?:["»”])?$/u.test(text);
}

export function isSalesSubjectReply(text) {
  return isRecordValue(text) && !startsWithRanking(text)
    && !/^(?:ventas?|factur\w*|ingresos?|compras?|pronostic\w*|consulta|muestrame|dame|dime|quiero|puedes|compara|ahora|solo|gracias|hola|(?:en |de |a )?(?:que|cual(?:es)?|cuant[oa]s?|donde|como|cuando|quien(?:es)?))\b/.test(text);
}

export function assistantDomain(text, context, gold) {
  const subject = text
    .replace(/^(?:[¿¡? ]+)?(?:(?:ok|okey|okay|listo|vale|bueno|perfecto|genial|claro|entendido|hola|oye|disculpa|entonces|y|ahora|por favor)[, ]+)+/, '')
    .replace(/^[¿¡? ]+/, '');
  const unquoted = subject.replace(/["«“][^"»”]+["»”]/g,' ');
  if (explicitOutside.test(unquoted)) return { scope:'outside', datasets:[], explicit:true };
  const help = subject.replace(/^(?:dime|cuentame|explicame)\s+/,'').replace(/[?!. ]+$/,'')
    .replace(/ (?:aqui|en green intelligence|como asistente|para mi|con los datos)$/,'');
  if (capabilityQuestions.some(pattern => pattern.test(help))) return { scope:'capabilities', datasets:[] };
  const personalQuestion = /^(?:quien (?:fue|era|es|fundo|invento)|(?:cual es|cual fue) la biografia|(?:donde|cuando) (?:nacio|murio|fallecio)|(?:hablame|cuentame) (?:de|sobre) la vida)\b/.test(subject);
  const externalTopic = /\b(?:clima|canciones?|discografia|discos?|album(?:es)?|biografia|artista|cantante)\b/.test(unquoted);
  const concept = /^(?:que es|que significa|como se define|explica(?:me)? (?:que es|la diferencia)|cual es la diferencia)\b/.test(subject);
  const datasets = Object.keys(topicEvidence).filter(topic => topicEvidence[topic].test(text));
  const internal = /\b(?:green intelligence|green services|capa gold|data warehouse|nuestros? datos|nuestra? empresa|nuestro negocio|en el mvp)\b/.test(text);
  const dataQuestion = /\b(?:cuanto|cuantos|cuantas|total|ranking|top|cuadro|desglos\w*|por mes|este mes|nuestros?|nuestras?)\b/.test(text);
  const entityQuestion = /^quien (?:fue|era|es)\s+(?:(?:el|la|un|una|nuestro|nuestra)\s+)?(?:cliente|comprador|proveedor|producto)\b/.test(subject)
    || /\b(?:clientes? que|por cliente|por proveedor|ventas confirmadas|compras confirmadas|producto pro[- ]?\d+)\b/.test(text);
  const referent = /^(?:cual|quien) (?:fue|es|era) (?:el|la) (?:primer[oa]|ultim[oa]|mejor|peor)\b/.test(subject);

  if (/^(?:quien (?:fue|era|es)|que fue|cuando fue)[?!. ]*$/.test(subject)) return { scope:'ambiguous', datasets:[] };
  if ((personalQuestion || externalTopic || generalNonBusiness.test(unquoted) && !businessTerms.test(unquoted)) && !internal && !entityQuestion && !(referent && (context || gold)) && !datasets.length) {
    return { scope:'outside', reason:'conocimiento_general', datasets:[] };
  }
  if (concept && !internal && !dataQuestion) return { scope:'outside', datasets:[] };
  if (datasets.length) return { scope:'business', datasets };
  if (internal) return { scope:'open', datasets:[] };
  if (context?.pendingSalesSubject && isSalesSubjectReply(text)) return { scope:'business', datasets:['sales'] };
  if (context?.awaitingEntity && entityDatasets[context.kind] && isRecordValue(text)) return { scope:'business', datasets:[entityDatasets[context.kind]] };
  if ((context || gold) && (isGoldFollowUp(text) || referent)) return { scope:'business', datasets:gold ? [gold.dataset] : [] };
  return { scope:'open', datasets:[] };
}
