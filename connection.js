const host='https://kzugossbfbvbhfurrthx.supabase.co';
const key='sb_publishable_w9WRNv5NjK1cMOB9ZGiO8Q_dAivyUU3';
export const demo=location.hostname==='127.0.0.1' && location.port==='4173';
const storage='planet-victory-session';
let session=JSON.parse(sessionStorage.getItem(storage)||'null');
function save(data) {
  session=data;
  if(data) sessionStorage.setItem(storage,JSON.stringify(data));
  else sessionStorage.removeItem(storage);
}
export const signedIn=()=>demo||Boolean(session);
async function send(path,body,auth=false) {
  if(!demo&&!key) throw Error('Set the Planet Victory publishable key in connection.js to enable sign in.');
  const headers={'Content-Type':'application/json'};
  if(!demo) headers.apikey=key;
  if(auth&&!demo) headers.Authorization='Bearer '+session.access_token;
  const response=await fetch((demo?'':host)+path,{method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  const data=await response.json().catch(()=>null);
  if(!response.ok) throw Error(data?.message||data?.msg||'Unable to complete this request.');
  return data;
}
export async function signIn(email,password) {
  save(await send('/auth/v1/token?grant_type=password',{email,password}));
}
export async function signOut() {
  try {await send('/auth/v1/logout',{},true)} finally {save(null)}
}
let renewal;
export async function rpc(name,args) {
  if(!demo&&session?.expires_at<Date.now()/1000+60) {
    renewal??=send('/auth/v1/token?grant_type=refresh_token',{refresh_token:session.refresh_token}).then(save).finally(()=>renewal=null);
    await renewal;
  }
  return send('/rest/v1/rpc/'+name,args,true);
}
