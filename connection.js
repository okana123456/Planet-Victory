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
async function send(path,body,auth=false,method='POST') {
  if(!demo&&!key) throw Error('Set the Planet Victory publishable key in connection.js to enable sign in.');
  const headers={'Content-Type':'application/json'};
  if(!demo) headers.apikey=key;
  if(auth&&!demo) headers.Authorization='Bearer '+(auth===true?session.access_token:auth);
  const response=await fetch((demo?'':host)+path,{method,headers,body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
  if(response.status===204) return null;
  const data=await response.json();
  if(!response.ok) {
    const error=Error(data?.code==='23505'?'This record already exists. Check the name or reference.':data?.message||data?.msg||'Unable to complete this request.');
    error.code=data?.code;
    error.status=response.status;
    error.rejected=response.status>=400&&response.status<500&&![401,408,429].includes(response.status);
    throw error;
  }
  return data;
}
export async function requestReset(email) {
  const redirect=encodeURIComponent(location.origin+location.pathname);
  await send('/auth/v1/recover?redirect_to='+redirect,{email:email.trim().toLowerCase()});
}

// Keep the recovery token separate from staff sign-in and only in memory.
export async function recoveryAccount(token) {
  const account=await send('/auth/v1/user',undefined,token,'GET');
  return account.email;
}
export async function changePassword(token,password) {
  await send('/auth/v1/user',{password},token,'PUT');
  save(null);
}

export async function signIn(email,password) {
  save(await send('/auth/v1/token?grant_type=password',{email,password}));
}
export async function registerBusiness(data) {
  const email = data.get('email').trim().toLowerCase();
  const password = data.get('password');
  const registration_key = data.get('registration_key');
  const details = {
    business_name:data.get('business_name').trim(),
    admin_name:data.get('admin_name').trim(),
    registration_key
  };
  const ticket = await send('/rest/v1/rpc/pv_prepare_business',{email,...details});
  let login;
  try {
    login = await send('/auth/v1/token?grant_type=password',{email,password});
  } catch (error) {
    if (error.message.includes('Email not confirmed')) return false;
    if (!error.message.includes('Invalid login credentials')) throw error;
    const redirect = encodeURIComponent(location.origin + location.pathname);
    login = await send('/auth/v1/signup?redirect_to='+redirect,{
      email,password,data:{pv_ticket:ticket}
    });
    if (!login?.access_token) return false;
    save(login);
    return true;
  }
  // Allow a previously confirmed login to finish an older, incomplete registration.
  save(login);
  try {
    await rpc('pv_register',details);
  } catch (error) {
    save(null);
    throw error;
  }
  return true;
}
export async function acceptInvitation(email,password,ticket) {
  const redirect=encodeURIComponent(location.origin+location.pathname);
  const result=await send('/auth/v1/signup?redirect_to='+redirect,{
    email:email.trim().toLowerCase(),password,data:{pv_invitation:ticket}
  });
  if(!result?.access_token) return false;
  save(result);
  return true;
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
