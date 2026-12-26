import {rpc, signIn, signOut, signedIn, demo, registerBusiness} from './connection.js';

const $ = id => document.getElementById(id);
const screen = $('screen');
const dialog = document.querySelector('dialog');
const form = $('editor');
const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const money = n => 'KSh '+Number(n).toLocaleString('en-KE',{maximumFractionDigits:2});
const days = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
const roles = {admin:'Super admin',assistant:'Office assistant',officer:'Officer'};
const kinds = {loan:'Loan application',saving:'Savings',payment:'Loan repayment',charge:'Other charge'};
const btn = (key,label,id='',style='secondary') => `<button type="button" class="${style}" data-do="${key}" data-id="${esc(id)}">${label}</button>`;
const cards = data => '<div class="cards">'+data.map(([label,value])=>`<div class="card"><small>${label}</small><strong>${value}</strong></div>`).join('')+'</div>';
const panel = (title,body) => `<section class="panel"><h2>${title}</h2><div class="list">${body||'<p class="muted">No records yet.</p>'}</div></section>`;
const line = (title,detail,action) => `<div class="line"><div><strong>${title}</strong><small>${detail}</small></div>${action}</div>`;
const field = (name,label,type='text',attrs='') => `<label>${label}<input required name="${name}" type="${type}" ${attrs}></label>`;
const amount = (name,label) => field(name,label,'number','min="0.01" step="0.01"');
const select = (name,label,options) => `<label>${label}<select name="${name}" required><option value="">Select</option>${options.map(([id,text])=>`<option value="${esc(id)}">${esc(text)}</option>`).join('')}</select></label>`;
let state, profile, page='Clients', query='', offset=0, version=0, busy=false;
const admin = () => state.staff.role==='admin';
const branchName = id => esc(state.branches.find(b=>b.id===id)?.name);
function status(message='',bad=false) {
  $('status').textContent=message;
  $('status').className=bad?'bad':'';
}
function login(register=false) {
  $('nav').innerHTML=$('identity').innerHTML='';
  const title=register?'Create business':'Staff sign in';
  const details=register?field('business_name','Business name','text','maxlength="120"')+
    field('admin_name','Administrator name','text','maxlength="100" autocomplete="name"'):'';
  const password=register?field('password','Create password','password','autocomplete="new-password" minlength="8"')+
    field('confirmation','Confirm password','password','autocomplete="new-password" minlength="8"')+
    field('registration_key','Business registration key','password','autocomplete="off" maxlength="72"'):
    field('password','Password','password','autocomplete="current-password"');
  screen.innerHTML=`<form class="panel login"><h1>${title}</h1>${details}
    ${field('email',register?'Administrator email':'Email','email','autocomplete="username"')}${password}
    <button type="submit">${register?'Register business':'Sign in'}</button>
    ${btn(register?'signin':'register',register?'Back to sign in':'Create business')}</form>`;
  screen.querySelector('form').onsubmit=async event=>{
    event.preventDefault();
    const data=new FormData(event.target);
    const button=event.target.querySelector('button');
    button.disabled=true;
    try {
      status();
      if(register) {
        if(data.get('password')!==data.get('confirmation')) throw Error('Passwords do not match.');
        if(!await registerBusiness(data)) {
          status('Check your email for the confirmation link. After confirming, return to Create business and submit the same details to finish registration.');
          button.disabled=false;
          return;
        }
      } else await signIn(data.get('email'),data.get('password'));
      await refresh();
      if(register) status('Business created. Open Administration to add your first branch.');
    } catch(e) { status(e.message,true); button.disabled=false; }
  };
}
async function refresh(selected=null, searchOnly=false) {
  const request=++version;
  const result=await rpc('pv_view',{selected,search:query,page_no:offset});
  if(request!==version) return;
  if(selected) {
    profile=result;
    showProfile();
    return;
  }
  state=result;
  profile=null;
  if(searchOnly && $('results')) return showResults();
  const pages=['Clients','Approvals','Groups',...(admin()?['Administration']:[])];
  $('nav').innerHTML=pages.map(label=>`<button data-do="page" data-id="${label}" ${label===page?'aria-current="page"':''}>${label}${label==='Approvals'?' ('+state.pending+')':''}</button>`).join('');
  $('identity').innerHTML=demo?'<strong>Sample data</strong>':`<small style="color:white">${esc(state.business)} · ${esc(state.staff.name)} · ${roles[state.staff.role]}</small>`+btn('logout','Sign out','','plain');
  if(page==='Clients') clients();
  if(page==='Approvals') approvals();
  if(page==='Groups') groups();
  if(page==='Administration') administration();
}
function clients() {
  screen.innerHTML=`<div class="row"><h1>Client accounts</h1>${state.staff.role!=='assistant'?btn('client','New client','','primary'):''}</div>
    ${cards([['Clients',state.count],['Outstanding loans',money(state.outstanding)],['Due to date',money(state.due)],['Pending approvals',state.pending]])}
    <section class="panel"><div class="row"><h2>Clients</h2><input type="search" aria-label="Search clients" placeholder="Name, group, phone or reference" value="${esc(query)}"></div><div id="results" class="list"></div></section>`;
  let timer;
  screen.querySelector('input').oninput=e=>{
    query=e.target.value;
    offset=0;
    clearTimeout(timer);
    timer=setTimeout(()=>refresh(null,true).catch(showError),250);
  };
  showResults();
}
function showResults() {
  $('results').innerHTML=state.clients.slice(0,25).map(c=>line(esc(c.name),esc([c.reference,c.group_name,c.phone].join(' · ')),btn('profile','View account',c.id))).join('')||'<p class="muted">No matching clients.</p>';
  if(offset||state.clients.length>25) $('results').innerHTML+=`<div class="row">${offset?btn('previous','Previous'):''}${state.clients.length>25?btn('next','Next'):''}</div>`;
}
function showProfile() {
  const c=profile.client;
  const active=profile.loans.filter(l=>l.balance>0);
  const total=active.reduce((sum,l)=>sum+l.balance,0);
  const group=state.groups.find(g=>g.id===c.team);
  screen.innerHTML=`${btn('page','← Clients','Clients','plain')}
    <div class="row"><div><h1>${esc(c.name)}</h1><small>${esc(c.reference)} · ${esc(group?.name)} · ${esc(c.phone)}</small></div>
    <div class="actions">${btn('saving','Record savings')}${active.length?btn('payment','Repayment'):''}${btn('charge','Charge')}${state.staff.role!=='officer'?btn('loan','New loan','','primary'):''}</div></div>
    ${cards([['Loan balance',money(total)],['Available savings',money(profile.savings)],['Excess credit',money(profile.excess)],['Charges paid',money(profile.charges)]])}
    ${panel('Loans',profile.loans.map(l=>line(esc(l.item)+(l.legacy_ref?' · '+esc(l.legacy_ref):''),money(l.weekly)+' weekly · First due '+esc(l.first_due),`<div class="value">${money(l.balance)}<br><small class="${l.due?'warning':''}">${l.due?money(l.due)+' due':l.balance?'Up to date':'Paid'}</small></div>`)).join(''))}
    ${panel('Latest transactions',profile.entries.map(entry=>line(esc(entry.note),esc(entry.account)+' · '+new Date(entry.created_at).toLocaleDateString('en-KE',{timeZone:'Africa/Nairobi'}),`<span class="value">${entry.amount<0?'−':'+'}${money(Math.abs(entry.amount))}</span>`)).join(''))}`;
}
function approvals() {
  screen.innerHTML='<h1>Pending approvals</h1>'+panel('Requests',state.requests.map(r=>{
    const d=r.details;
    const detail=r.kind==='loan'?`${esc(d.item)} · ${money(d.price)} · ${money(d.weekly)} weekly<br>Deposit ${money(d.deposit)} · Fee ${money(d.fee)} · Interest ${money(d.interest)}<br>Required savings ${money(d.required)} · Loan balance ${money(d.opening)}`:
      money(d.amount)+' · '+esc(d.note||d.source||'');
    return line(esc(r.name)+' · '+kinds[r.kind],detail+'<br>Submitted by '+esc(r.submitted),admin()?`<div class="actions">${btn('reject','Reject',r.id)}${btn('approve',r.kind==='loan'?'Issue loan':'Approve',r.id,'primary')}</div>`:'');
  }).join(''));
}
function groups() {
  screen.innerHTML=`<div class="row"><h1>Groups</h1>${state.staff.role!=='officer'?btn('group','New group','','primary'):''}</div>`+
    panel('Meeting days',state.groups.map(g=>line(esc(g.name),branchName(g.branch),days[g.weekday-1])).join(''));
}
function administration() {
  screen.innerHTML='<h1>Administration</h1>'+panel('Branches',state.branches.map(b=>line(esc(b.name),'','')).join('')+btn('branch','New branch'))+
    panel('Staff',state.employees.map(s=>line(esc(s.name),roles[s.role],branchName(s.branch))).join('')+btn('staff','Add employee'))+
    panel('Existing loans',btn('import','Import opening balances'));
}
function showError(e){ status(e.message,true); }
function preview() {
  const price=Number(form.elements.price.value), weekly=Number(form.elements.weekly.value);
  if(!price||!weekly) return $('quote').textContent='';
  const deposit=Math.round(price*30)/100, fee=Math.round(price*5)/100;
  const interest=Math.round(price*1.25*(price/weekly))/100;
  const required=deposit+fee;
  $('quote').innerHTML=`Deposit ${money(deposit)} · Fee ${money(fee)}<br>Interest ${money(interest)} · Balance ${money(price+interest-deposit)}<br>Required savings ${money(required)}`+
    (profile.savings<required?`<br>Shortfall ${money(required-profile.savings)}. Approval will wait for sufficient savings.`:'');
}
function edit(action,id) {
  const branch=select('branch','Branch',state.branches.map(b=>[b.id,b.name]));
  const fields={
    branch:field('name','Branch name'),
    group:field('name','Group name')+(admin()?branch:'')+select('weekday','Meeting day',days.map((d,i)=>[i+1,d])),
    client:field('name','Full name')+field('reference','Client reference')+field('phone','Phone','tel')+select('team','Group',state.groups.map(g=>[g.id,g.name]))+
      '<label><input type="checkbox" name="received" value="true">KSh 50 registration fee received</label>'+
      (admin()?'<label><input type="checkbox" name="existing" value="true">Existing client for migration</label>':''),
    staff:field('name','Employee name')+field('email','Supabase login email','email')+select('role','Role',[['officer','Officer'],['assistant','Office assistant']])+branch,
    loan:field('item','Item')+amount('price','Item price (KSh)')+amount('weekly','Weekly payment (KSh)')+'<div class="quote" id="quote"></div>',
    saving:select('source','Source',[['meeting','Group meeting · minimum KSh 50'],['shop','Shop deposit']])+amount('amount','Amount (KSh)'),
    payment:select('loan','Loan',profile?.loans.filter(l=>l.balance>0).map(l=>[l.id,l.item+' · '+money(l.balance)+' · '+money(l.due)+' due'])||[])+amount('amount','Payment (KSh)'),
    charge:field('note','Description')+amount('amount','Amount received (KSh)'),
    import:'<label>Paste rows from Excel, without headings<textarea required name="rows" rows="6"></textarea></label><p class="muted">Loan reference, client reference, item, balance, weekly payment, arrears, next due date (YYYY-MM-DD). Use tab-separated columns.</p>',
    approve:'<p>Confirm this approval and post the entries to the client account.</p>',
    reject:'<p>Reject this request?</p>'
  };
  $('title').textContent=kinds[action]||({staff:'Add employee',group:'New group',branch:'New branch',client:'Register client',import:'Import existing loans',approve:'Confirm approval',reject:'Reject request'})[action];
  $('fields').innerHTML=fields[action];
  $('error').textContent='';
  $('submit').textContent=kinds[action]?'Submit for approval':action==='approve'?'Confirm approval':action==='reject'?'Reject':action==='import'?'Review import':'Save';
  form.dataset.action=action;
  form.dataset.id=id;
  form.dataset.token=crypto.randomUUID();
  form.oninput=action==='loan'?preview:null;
  dialog.showModal();
}
function importRows(text) {
  const rows=text.trim().split(/\r?\n/).map((line,index)=>{
    const cols=line.split('\t').map(s=>s.trim());
    if(cols.length!==7 || cols.some(c=>!c) || !/^\d{4}-\d\d-\d\d$/.test(cols[6]) ||
        !cols.slice(3,6).every(n=>/^\d{1,12}(\.\d{1,2})?$/.test(n))) throw Error('Check the seven columns on row '+(index+1)+'.');
    const [ref,client,item,balance,weekly,arrears,nextDue]=cols;
    return {ref,client,item,balance,weekly,arrears,nextDue};
  });
  if(new Set(rows.map(r=>r.ref)).size!==rows.length) throw Error('Duplicate loan reference.');
  return rows;
}
let batch;
form.onsubmit=async event=>{
  event.preventDefault();
  if(busy) return;
  const {action,id,token}=form.dataset;
  const data=Object.fromEntries(new FormData(form));
  if(id) data.id=id;
  if(kinds[action]) data.client=profile.client.id;
  const selected=profile?.client.id;
  $('error').textContent='';
  try {
    if(action==='import') {
      if(data.rows) {
        batch=importRows(data.rows);
        const total=batch.reduce((sum,r)=>sum+Math.round(Number(r.balance)*100),0);
        $('fields').innerHTML=`<p>${batch.length} loans · Total opening balance ${money(total/100)}</p>`+
          batch.map(r=>line(esc(r.ref),esc(r.client+' · '+r.item),money(r.balance))).join('');
        $('submit').textContent='Confirm import';
        return;
      }
      data.rows=batch;
    }
    busy=true;
    $('submit').disabled=true;
    await rpc('pv_action',{action,payload:data,token});
    dialog.close();
    status(kinds[action]?'Submitted for super admin approval.':'Saved successfully.');
    await refresh();
    if(selected) await refresh(selected);
  } catch(e) {
    if(dialog.open) $('error').textContent=e.message;
    else status('Saved. Refresh the page to see the latest records.',true);
  } finally {
    busy=false;
    $('submit').disabled=false;
  }
};
$('close').onclick=()=>{if(!busy) dialog.close()};
dialog.oncancel=e=>{if(busy)e.preventDefault()};
document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-do]');
  if(!button||busy) return;
  const {do:action,id}=button.dataset;
  status();
  try {
    if(action==='register'||action==='signin') {
      login(action==='register');
    } else if(action==='logout') {
      await signOut();
      state=profile=null;
      login();
    } else if(action==='page') {
      page=id;
      await refresh();
    } else if(action==='profile') await refresh(id);
    else if(action==='next'||action==='previous') {
      offset+=action==='next'?1:-1;
      await refresh(null,true);
    } else edit(action,id);
  } catch(e) {showError(e)}
});
if(signedIn()) refresh().catch(e=>{login();showError(e)});
else login();
