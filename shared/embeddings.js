// MinishLab potion-base-8M compressed locally to 4-bit row weights.
// Only the private workspace imports this module. No remote model fetch.
const rows=29528, width=256;
const digest='deb180fcd45ecc7fd36d343c598c175874e90fc213ccfff89f14b425b88884fe';

export async function readVectors(buffer) {
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',buffer));
  if (Array.from(hash,n=>n.toString(16).padStart(2,'0')).join('')!==digest)
    throw Error('Invalid local vector data');
  const scale=new Float32Array(buffer,0,rows);
  const weights=new Uint8Array(buffer,rows*4,rows*width/2);
  const words=new TextDecoder().decode(new Uint8Array(buffer,rows*4+weights.length));
  const vocabulary=new Map(words.trimEnd().split('\n').map((w,i)=>[w,i]));
  function segment(word) {
    const direct=vocabulary.get(word);
    if (direct!==undefined) return [direct];
    if (word.length>60) return [];
    const parts=[];
    for (let i=0;i<word.length;) {
      let end=word.length;
      while (end>i) {
        const key=(i?'##':'')+word.slice(i,end);
        if (vocabulary.has(key)) {parts.push(vocabulary.get(key));break;}
        end--;
      }
      if (end===i) return [];
      i=end;
    }
    return parts;
  }
  function embed(text) {
    const output=new Float32Array(width);
    const tokens=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) || [];
    for (const token of tokens) {
      for (const row of segment(token)) {
        const start=row*width/2;
        for (let j=0;j<width;j+=2) {
          const w=weights[start+j/2];
          output[j]+=((w&15)-7)*scale[row];
          output[j+1]+=((w>>4)-7)*scale[row];
        }
      }
    }
    const norm=Math.hypot(...output) || 1;
    for (let j=0;j<width;j++) output[j]/=norm;
    return output;
  }
  // Keep document vectors in memory only. Loading a different project
  // drops row references and lets the old vectors be collected.
  const cache=new WeakMap();
  return function rank(query) {
    const q=embed(query.slice(0,1800));
    return row=>{
      let doc=cache.get(row);
      if (!doc || doc.updated!==row.updated) {
        // Include the tail of a long document so recent outcomes count.
        const content=row.text.length>4400 ? row.text.slice(0,3200)+' '+row.text.slice(-1200) : row.text;
        doc={updated:row.updated,value:embed(row.title+'\n'+content)};
        cache.set(row,doc);
      }
      let dot=0;
      for (let j=0;j<width;j++) dot+=q[j]*doc.value[j];
      return dot;
    };
  };
}

export async function loadVectors() {
  const url=new URL('../assets/potion-q4.bin',import.meta.url);
  if (url.protocol!=='chrome-extension:') throw Error('Extension required');
  const response=await fetch(url,{credentials:'omit',redirect:'error'});
  if (!response.ok) throw Error('Missing local vectors');
  return readVectors(await response.arrayBuffer());
}
