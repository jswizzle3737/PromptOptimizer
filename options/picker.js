// Optional HTTPS companion handles Google sign-in. No tokens, scripts, or file
// links cross into the extension. Treat its result as user-supplied plain text.
export function driveResult(event, connection) {
  if (event.origin!==connection.origin || event.source!==connection.window ||
      !connection.window || event.data?.nonce!==connection.nonce ||
      event.data?.type!=='po-drive-selection') return null;
  const {name,text}=event.data;
  if (typeof name!=='string' || !name.trim() || name.length>240 ||
      typeof text!=='string' || !text.trim() || text.length>100000 || text.includes('\0'))
    throw Error('The picker returned an invalid file. Choose a text document.');
  return {name,text};
}
export function chooseDriveFile(url,dialog) {
  let target;
  try {target=new URL(url);} catch {}
  if (target?.protocol!=='https:' || target.username || target.password || target.search || target.hash)
    throw Error('Set your trusted HTTPS picker URL, or choose a synced Drive file.');
  if (!confirm('Open the Google Drive picker at '+target.origin+'? Only use a companion you trust. It can read your chosen file. No project data is shared.')) return null;
  const nonce=crypto.randomUUID();
  target.hash=nonce;
  const child=window.open(target.href,'_blank','popup,width=850,height=680');
  if (!child) throw Error('Allow the picker window or choose a synced file.');
  return new Promise((resolve,reject)=>{
    const close=()=>finish(null);
    const timer=setInterval(()=>{if(child.closed) close();},500);
    const timeout=setTimeout(close,300000);
    function finish(value,error) {
      clearInterval(timer);clearTimeout(timeout);
      window.removeEventListener('message',receive);
      dialog.removeEventListener('close',close);
      child.close();
      if (error) reject(error);else resolve(value);
    }
    function receive(e) {
      try {
        const result=driveResult(e,{origin:target.origin,window:child,nonce});
        if (result) finish(result);
      } catch (error) {finish(null,error);}
    }
    dialog.addEventListener('close',close);
    window.addEventListener('message',receive);
  });
}
