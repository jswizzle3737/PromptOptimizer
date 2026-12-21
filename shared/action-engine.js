import { normalizePreferences, preferenceGuidance, PROMPT_LANGUAGES, QUICK_ACTIONS } from './preferences.js';
import { recommendMode } from './modes.js';

export function concise(text) {
  // Avoid editing literal, quoted or structured data.
  if (/[{}\x60<>"“”\n]|https?:|@|\b(?:verbatim|exactly|repeat)\b/i.test(text)) return text;
  const once = text.replace(/^(.{4,500}[.!?])(?:\s+\1)+$/u,'$1');
  const prefixes = [
    'i was wondering if you could',
    'i would like you to',
    'i want you to',
    'i need you to',
    'can you help me',
    'could you help me',
    'would you mind',
    'would you',
    'could you',
    'can you',
    'please'
  ];
  let rest = once.trimStart();
  let changed = false;
  while (rest) {
    const lower = rest.toLowerCase();
    const prefix = prefixes.find(candidate => lower.startsWith(candidate));
    if (!prefix) break;
    rest = rest.slice(prefix.length);
    rest = rest.replace(/^(?:\s+please)?[, ]+/i, '').trimStart();
    changed = true;
  }
  if (!changed) return once;
  return rest.replace(/^([a-z])(?=[a-z])/i, (_, first) => first.toUpperCase());
}
export function proofread(text) {
  if (/[{}\x60<>"“”]|https?:|@|\/|\b(?:verbatim|exactly|literal)\b/i.test(text)) return text;
  const words = {
    teh:'the', adn:'and', recieve:'receive', seperate:'separate', seperately:'separately',
    adress:'address', occured:'occurred', occurence:'occurrence', thier:'their', wierd:'weird',
    definately:'definitely', becuase:'because', untill:'until', accomodate:'accommodate',
    enviroment:'environment', persistant:'persistent', calender:'calendar', impliment:'implement',
    refernce:'reference', sucessful:'successful', existance:'existence', goverment:'government',
    independant:'independent', neccessary:'necessary', privilage:'privilege', reccomend:'recommend',
    responsiblity:'responsibility', arguement:'argument', commited:'committed', consistant:'consistent',
    dependant:'dependent', efficency:'efficiency', maintainance:'maintenance', parrallel:'parallel',
    performace:'performance', relavent:'relevant', requirment:'requirement', wich:'which',
    hte:'the', taht:'that', tpyo:'typo', documnet:'document', sumary:'summary',
    anaylze:'analyze', optmize:'optimize', repsonse:'response'
  };
  const re = new RegExp(`\\b(${Object.keys(words).join('|')})\\b`, 'gi');
  return text.replace(re, w => {
    const fix = words[w.toLowerCase()];
    return w === w.toUpperCase() ? fix.toUpperCase() : w[0] === w[0].toUpperCase() ? fix[0].toUpperCase() + fix.slice(1) : fix;
  });
}
const actions={
  improve:'Clarify the task. Keep a simple prompt short.',
  shorten:'Cut filler and repetition. If no safe cut remains, keep the original unchanged.',
  expand:'Add useful detail, specify the output and flag missing facts without inventing them.',
  grammar:'Return the draft with spelling and grammar corrections only. Keep its meaning and structure.',
  professional:'Use a direct, professional tone. Keep the original facts and commitments.',
  friendly:'Use friendly, natural wording. Keep the original facts and commitments.',
  legal:'Identify the reviewing party and jurisdiction if supplied. Request clause references and distinguish risks from assumptions.',
  technical:'Specify interfaces, constraints, edge cases and tests for the requested task.'
};
export function planAction(text,settings,options) {
  const id=options.quickAction;
  if (id && !QUICK_ACTIONS.some(a=>a.id===id)) throw Error('Choose a valid action.');
  const profileId=options.profileId ?? settings.activeProfile;
  const profile=settings.profiles.find(p=>p.id===profileId);
  if (profileId && !profile) throw Error('This profile changed. Select it again.');
  const language=id==='translate'? options.language : settings.outputLanguage;
  if (!PROMPT_LANGUAGES.includes(language) || id==='translate' && language==='Auto') throw Error('Choose a translation language.');
  const custom=String(options.instruction||'').trim().slice(0,1000);
  if (id==='custom' && !custom) throw Error('Enter instructions for your custom action.');
  const task=id==='translate'?'Translate the draft into '+language+' only. Preserve names, placeholders, numbers and formatting.':
    id==='custom'?custom:actions[id]||'';
  const style=preferenceGuidance(settings);
  const fixed=['grammar','translate','shorten'].includes(id);
  const guidance=[task,!fixed && profile?.instructions,!fixed && style,language==='Auto' || fixed && id!=='translate' ?
    'Preserve the original language unless the user explicitly requests a change.':'Use '+language+' for the rewritten prompt.'].filter(Boolean).join('\n');
  const modeId=id==='technical'?'coding':id?recommendMode(text):settings.modeId;
  const intensity=id==='expand'?'aggressive':fixed || id==='improve' && text.length<70?'light':id?'balanced':settings.optimizationIntensity;
  const framework={shorten:'concise',legal:'gc-review',expand:'smart-expand',grammar:'concise',translate:'concise'}[id] || (id?'auto':options.frameworkId);
  const builtin=normalizePreferences().profiles.some(p=>p.id===profile?.id && p.instructions===profile.instructions);
  const profileWarning=profile && !builtin && !fixed?'Custom profile instructions require an AI provider.':'';
  function local(draft,generated,resolvedFramework) {
    if (id==='shorten') return concise(draft);
    if (id==='grammar') return proofread(draft);
    if (id==='translate') throw Error('Translation needs an available AI provider.');
    const localized=[
      [/\b(escribe|correo|para mis|explica|informe|resume el)\b/i,'Responde con claridad. Respeta los datos y los requisitos indicados.'],
      [/(?<!\p{L})(rédige|écris|explique|courriel|résume|pour les)\b/iu,'Réponds clairement et respecte les consignes et les faits indiqués.'],
      [/\b(schreibe|erstelle|erkläre|für die)\b/i,'Antworte klar und beachte die vorgegebenen Anforderungen.'],
      [/\b(scrivi|spiega|riassumi)\b/i,'Rispondi con chiarezza e rispetta i vincoli indicati.'],
      [/\b(escreva|explique o|resuma)\b/i,'Responda com clareza e respeite os requisitos.'],
      [/[\u3040-\u30ff]/u,'指定された条件を守り、明確に回答してください。'],
      [/\p{Script=Han}/u,'请清楚回答并遵守所列要求。'],
      [/\p{Script=Hangul}/u,'요구 사항을 지키고 명확하게 답하세요.'],
      [/\p{Script=Arabic}/u,'أجب بوضوح والتزم بالمتطلبات المذكورة.'],
      [/\p{Script=Devanagari}/u,'स्पष्ट उत्तर दें और दिए गए निर्देशों का पालन करें।'],
      [/\p{Script=Cyrillic}/u,'Ответьте ясно и соблюдайте указанные требования.']
    ].find(([pattern])=>pattern.test(draft));
    if (localized && id && id!=='custom') return draft+'\n\n'+localized[1];
    if (!id && resolvedFramework==='concise') return generated;
    const simple=['professional','friendly','custom','technical'].includes(id);
    return [simple?draft:generated,simple && task,builtin && profile.instructions,style].filter(Boolean).join('\n\n');
  }
  return {id,language,modeId,intensity,framework,guidance,local,profileWarning,profileName:profile?.name};
}
