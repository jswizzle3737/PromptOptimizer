import { QUICK_ACTIONS, WORKFLOW_ACTIONS, PROMPT_LANGUAGES, normalizePreferences, preferenceGuidance, validRate } from '../shared/preferences.js';
import { ENGINES } from '../shared/engines.js';
import { detectSecrets } from '../shared/secrets.js';

export function preferencesEditor(settings,changed) {
  const $=id=>document.getElementById(id);
  const data=normalizePreferences(settings);
  const label=id=>QUICK_ACTIONS.find(x=>x.id===id)?.label||id;
  const field=(id,key=id)=>{
    const c=$(id), prop=c.type==='checkbox'?'checked':'value';
    c[prop]=data[key];
    c.onchange=()=>{data[key]=c[prop];changed()};
  };
  $('outputLanguage').replaceChildren(...PROMPT_LANGUAGES.map(s=>new Option(s,s)));
  for (const id of ['uiMode','learningEnabled','outputLanguage']) field(id);
  function favorites(){
    $('favorite-actions').replaceChildren(...QUICK_ACTIONS.map(({id,label})=>{
      const row=document.createElement('label'),c=document.createElement('input');
      c.type='checkbox';c.checked=data.favoriteActions.includes(id);row.append(c,' '+label);
      c.onchange=()=>{
        data.favoriteActions=data.favoriteActions.filter(x=>x!==id);
        if(c.checked)data.favoriteActions.push(id);
        order();changed();
      };
      return row;
    }));
    order();
  }
  function order(){ $('favorite-order').textContent=data.favoriteActions.map(label).join(' → ')||'All actions in standard order' }
  favorites();
  $('reset-favorites').onclick=()=>{data.favoriteActions=normalizePreferences().favoriteActions;favorites();changed()};
  function renderSteps(w){
    $('add-step').disabled=w.steps.length>=5;
    $('workflow-steps').replaceChildren(...w.steps.map((id,i)=>{
      const row=document.createElement('li'),select=document.createElement('select');
      row.className='workflow-step';select.className='pc-input';
      select.setAttribute('aria-label','Step '+(i+1));
      select.replaceChildren(...WORKFLOW_ACTIONS.map(a=>new Option(a.label,a.id)));
      select.value=id;select.onchange=()=>{w.steps[i]=select.value;changed()};
      row.append(String(i+1),select);
      for(const [caption,delta,disabled] of [['Up',-1,i===0],['Down',1,i===w.steps.length-1],['Remove',0,w.steps.length<2]]){
        const b=document.createElement('button');b.type='button';b.textContent=caption;b.className='pc-linkbtn';b.disabled=disabled;
        b.onclick=()=>{const step=w.steps.splice(i,1)[0];if(delta)w.steps.splice(i+delta,0,step);renderSteps(w);changed()};
        row.append(b);
      }
      return row;
    }));
    $('add-step').onclick=()=>{if(w.steps.length<5)w.steps.push('improve');renderSteps(w);changed()};
  }
  for(const kind of ['profile','workflow']){
    const items=data[kind+'s'],picker=$(kind+'-picker'),name=$(kind+'-name');
    function render(id){
      const item=items.find(x=>x.id===id)||items[0];
      $(kind+'-editor').hidden=!item;$('new-'+kind).disabled=items.length>=12;
      picker.replaceChildren(...items.map(x=>new Option(x.name,x.id)));
      if(kind==='profile'){
        $('activeProfile').replaceChildren(new Option('None',''),...items.map(x=>new Option(x.name,x.id)));
        field('activeProfile');
      }
      if(!item)return;
      picker.value=item.id;name.value=item.name;
      name.oninput=()=>{
        item.name=name.value;
        for(const el of [picker,...(kind==='profile'?[$('activeProfile')]:[])]) {
          for(const opt of el.options)if(opt.value===item.id)opt.textContent=item.name||'Untitled';
        }
        changed();
      };
      if(kind==='profile'){
        const box=$('profile-instructions');box.value=item.instructions;
        box.oninput=()=>{item.instructions=box.value;changed()};
        $('use-profile').onclick=()=>{data.activeProfile=item.id;$('activeProfile').value=item.id;changed()};
      }else renderSteps(item);
      $('remove-'+kind).onclick=()=>{
        if(!confirm('Remove '+item.name+' when you save?'))return;
        if(data.activeProfile===item.id)data.activeProfile='';
        items.splice(items.indexOf(item),1);render();changed();
      };
    }
    picker.onchange=()=>render(picker.value);
    $('new-'+kind).onclick=()=>{
      const entry={id:crypto.randomUUID(),name:'New '+kind,...(kind==='profile'?{instructions:''}:{steps:['improve']})};
      items.push(entry);render(entry.id);name.select();changed();
    };
    render(data.activeProfile);
  }
  const prices=[];
  for(const {value:id,label} of ENGINES.filter(e=>e.value!=='offline')){
    const row=document.createElement('div');row.className='provider-rate';
    const title=document.createElement('strong');title.textContent=label;row.append(title);
    const fields=['input','output'].map(key=>{
      const el=document.createElement('label'), input=document.createElement('input');
      el.className='pc-field';input.className='pc-input';input.type='number';input.min='0';input.step='any';
      input.value=data.rates[id]?.[key]??'';input.placeholder='Unknown';input.oninput=changed;
      el.append(key==='input'?'Input':'Output',input);row.append(el);
      return input;
    });
    prices.push([id,...fields]);$('provider-rates').append(row);
  }
  let reset=false;
  function report(){
    const s=data.learnedStyle;
    $('learning-counts').textContent=s.accepted+' accepted · '+s.edited+' edited · '+s.shorter+' shortened · '+s.longer+' expanded';
    $('learning-actions').textContent=Object.entries(s.actions).map(([k,v])=>label(k)+' × '+v).join(' · ');
    $('learning-guidance').textContent=preferenceGuidance(data);
  }
  report();
  $('reset-learning').onclick=()=>{reset=true;data.learnedStyle=normalizePreferences().learnedStyle;report();changed()};
  return {
    snapshot({afterSave=false}={}){
      // Counts are read-only. Clearing them is an edit until the write succeeds.
      const {learnedStyle,...fields}=data;
      return JSON.stringify([fields,reset && !afterSave,prices.map(([id,i,o])=>[id,i.value,o.value])]);
    },
    patch(){
      const rates={};
      for(const [id,i,o] of prices){
        if(!i.value && !o.value)continue;
        if(![i,o].every(c=>c.value && validRate(c.valueAsNumber)))throw Error('Enter both valid rates for '+id+'.');
        rates[id]={input:i.valueAsNumber,output:o.valueAsNumber};
      }
      if([...data.profiles,...data.workflows].some(p=>!p.name.trim() || p.instructions?.trim()===''))throw Error('Complete all profile and workflow fields.');
      if(data.profiles.some(p=>detectSecrets(p.instructions).length))throw Error('Remove credentials from profiles.');
      const {learnedStyle,...patch}=normalizePreferences({...data,rates});
      if(reset)patch.learnedStyle=learnedStyle;
      return Object.fromEntries(Object.entries(patch).filter(([k,v])=> k==='learnedStyle'||JSON.stringify(settings[k])!==JSON.stringify(v)));
    },
    saved(s,patch){
      Object.assign(settings,s);
      if (patch.learnedStyle) reset=false;
      if (!reset) data.learnedStyle=s.learnedStyle;
      report();
    }
  };
}
