import {rpc, signIn, signOut, signedIn, demo, registerBusiness, acceptInvitation} from './connection.js';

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
let state, profile, page='dashboard', query='', offset=0, version=0, busy=false;
const admin = () => state.staff.role==='admin';
const branchName = id => esc(state.branches.find(b=>b.id===id)?.name);
function status(message='',bad=false) {
  $('status').textContent=message;
  $('status').className=bad?'bad':'';
}
const operations = [
  ['Dashboard','dashboard'],['Groups','groups'],['Members','members'],['Collection Sheet','sheet'],
  ['Savings','savings'],['Repayments','repayments'],['Active Loans','loans'],['Due & Arrears','arrears'],
  ['Loan Calculator','calculator'],['Inventory','inventory'],['Suppliers','suppliers',true],
  ['Purchases','purchase',true],['Orders','orders'],['Remittances','remittance'],['M-Pesa Payments','mpesa'],
  ['Expenses','expense',true],['Accounting','accounting',true],['Reports','reports',true],
  ['Excess & Charges','excess'],['Approvals','approvals']
];
const administrationPages = [['Staff & Permissions','staff'],['Settings','settings'],['Audit Log','audit']];
const labels = Object.fromEntries([...operations,...administrationPages].map(([name,id])=>[id,name]));
let sectionData, sheetGroup='', ledger='excess', sectionPage=0, sectionQuery='', available=true;
const desk=(section,team_id=null,page_no=0,term='')=>rpc('pv_desk',{section,team_id,page_no,term});
const officeActions=['item','vendor','purchase','expense','remittance','mpesa','match','settings','order','sheet','invite'];
const dateLabel=value=>new Date(value).toLocaleDateString('en-KE',{timeZone:'Africa/Nairobi',day:'numeric',month:'short',year:'numeric'});
const groupName=id=>esc(state.groups.find(g=>g.id===id)?.name);
function renderNavigation() {
  document.body.classList.add('workspace');
  const links=items=>items.filter(([, ,restricted])=>!restricted||admin()).map(([name,id])=>
    `<button data-do="page" data-id="${id}" ${page===id?'aria-current="page"':''}><span class="nav-symbol" aria-hidden="true">${icons[id]}</span>${name}${id==='approvals'?' ('+state.pending+')':''}</button>`).join('');
  $('nav').innerHTML='<div class="nav-title">Operations</div>'+links(operations)+(admin()?'<div class="nav-title">Administration</div>'+links(administrationPages):'');
  $('identity').innerHTML=`<div><strong>${esc(state.business)}</strong><small>${esc(state.staff.name)} · ${roles[state.staff.role]}${demo?' · Sample data':''}</small></div>`+
    btn('reload','Refresh','','plain')+(demo?'':btn('logout','Sign out','','plain'));
}
const icons={dashboard:'▦',groups:'♧',members:'◎',sheet:'▤',savings:'◫',repayments:'↗',loans:'▣',arrears:'◷',calculator:'⊞',inventory:'◇',suppliers:'◈',purchase:'↓',orders:'☷',remittance:'⇄',mpesa:'▱',expense:'↙',accounting:'≡',reports:'▥',excess:'±',approvals:'✓',staff:'⚿',settings:'⚙',audit:'◴'};
async function openSection() {
  const request=++version;
  const local={members:clients,groups,approvals,calculator};
  if(page==='staff') {
    administration();
    if(!available) return;
    try {
      const invitations=await desk('invitations');
      if(request===version&&invitations.length) screen.innerHTML+=panel('Pending invitations',invitations.map(i=>
        line(esc(i.name),esc(i.email)+' · '+roles[i.role]+' · Expires '+dateLabel(i.expires_at),btn('copy','Copy invitation link',i.ticket))).join(''));
    } catch(error) {
      if(error.code!=='PGRST202') throw error;
      available=false;
      administration();
    }
    return;
  }
  if(local[page]) return local[page]();
  const key=page==='excess'?ledger:page;
  if(page==='sheet'&&!sheetGroup) return collection([]);
  if(page==='dashboard') dashboard();
  else screen.innerHTML='<h1>'+labels[page]+'</h1><p class="muted">Loading…</p>';
  try {
    const data=await desk(key,page==='sheet'?sheetGroup:null,sectionPage,sectionQuery);
    if(request!==version) return;
    available=true;
    sectionData=data;
    if(page==='dashboard'||page==='accounting'||page==='reports') dashboard(data);
    else if(page==='sheet') collection(data);
    else if(page==='settings') settings(data);
    else records(data);
  } catch(error) {
    if(request!==version) return;
    if(error.code!=='PGRST202' && !error.message.includes('Could not find the function public.pv_desk')) throw error;
    available=false;
    if(page==='dashboard') return;
    screen.innerHTML=`<h1>${labels[page]}</h1><div class="panel"><p>Run the Planet Victory operations SQL in Supabase to enable this page, then refresh.</p>${btn('page','View members','members')}</div>`;
  }
}
function dashboard(data) {
  const totals=data?.balances||{};
  const top=cards([['Members',state.count],['Outstanding loans',money(state.outstanding)],['Due to date',money(state.due)],['Pending approvals',state.pending]]);
  const groupsPanel=panel('Group collections',(data?.groups||[]).map(g=>line(esc(g.name),days[g.weekday-1]+' · '+g.members+' members · '+money(g.expected)+' expected today',
    `<div class="actions"><strong>${money(g.due)} due</strong>${btn('collect','Collection Sheet',g.id)}</div>`)).join(''));
  if(page==='accounting') {
    screen.innerHTML='<h1>Accounting</h1>'+cards([['Savings balance',money(totals.savings||0)],['Excess credit',money(totals.excess||0)],['Charges received',money(totals.charges||0)],['Repayments posted',money(data.repaid)]])+
      panel('Business spending',line('Purchases','Stock received',money(data.purchases))+line('Expenses','Operating costs',money(data.expenses)));
    return;
  }
  if(page==='reports') {
    screen.innerHTML='<div class="row"><h1>Reports</h1>'+btn('export','Download group report')+'</div>'+top+groupsPanel;
    return;
  }
  screen.innerHTML=`<div class="row"><div><h1>Dashboard</h1><small>${dateLabel(state.today)} · ${esc(state.business)}</small></div>
    <div class="actions">${btn('page','Members','members')}${btn('page','Pending approvals','approvals','primary')}</div></div>${top}
    <div class="actions">${btn('page','Active Loans','loans')}${btn('page','Due & Arrears','arrears')}${btn('page','Collection Sheet','sheet')}</div>`+
    (data?groupsPanel:panel('Meeting days',state.groups.map(g=>line(esc(g.name),branchName(g.branch),days[g.weekday-1])).join('')));
  if(admin()&&!state.branches.length) screen.innerHTML+=panel('Set up your first branch',btn('branch','New branch'));
}
function calculator() {
  screen.innerHTML='<h1>Loan Calculator</h1><div class="panel"><div class="pair">'+amount('price','Item price (KSh)')+amount('weekly','Weekly payment (KSh)')+'</div><p class="muted">5% monthly flat interest · 30% deposit · 5% processing fee</p><div id="quote" class="quote"></div></div>';
  screen.oninput=()=>preview(screen);
}
function settings(data) {
  screen.innerHTML='<div class="row"><h1>Settings</h1>'+btn('settings','Edit details')+'</div>'+
    panel('Business',line(esc(state.business),'Contact',esc(data.contact||'—'))+line('Paybill','For group remittances',esc(data.paybill||'—')))+
    panel('Lending rules',line('Interest','Flat rate on the full item price','5% monthly')+line('Deposit and processing fee','Deducted from savings at issue','30% + 5%')+
      line('Registration and meeting savings','Registration once · savings per meeting','KSh 50 each')+line('Loans','Maximum per member','3 active · 48 weeks'));
}
function records(data) {
  const action={inventory:['item','Add item'],suppliers:['vendor','Add supplier'],purchase:['purchase','Record purchase'],expense:['expense','Record expense'],remittance:['remittance','Record remittance'],mpesa:['mpesa','Record payment']};
  const category=page==='excess'?ledger:page;
  const recordButton=admin()&&action[page]?btn(...action[page]):'';
  const addFromProfile=['orders','savings','repayments','loans','excess'].includes(page)?btn('page','Find member','members'):'';
  const tabs=page==='excess'?'<div class="actions">'+btn('ledger','Excess','excess')+btn('ledger','Charges','charges')+'</div>':'';
  const rows=data.slice(0,30).map(row=>{
    const member=esc(row.name)+' · '+esc(row.reference);
    const detail=esc(row.team||'')+' · '+dateLabel(row.created_at);
    if(page==='loans'||page==='arrears') return line(member,esc(row.team)+' · '+esc(row.item)+' · '+money(row.weekly)+' weekly',
      `<div class="actions"><div class="value">${money(row.balance)}<br><small class="warning">${money(row.due)} due</small></div>${btn('profile','View account',row.client)}</div>`);
    if(page==='orders') return line(member,esc(row.details.item)+' · '+money(row.details.price)+' · '+esc(row.status),
      row.status==='pending'?btn('page','Review','approvals'):btn('profile','View account',row.client));
    if(['savings','repayments','excess','charges'].includes(category)) return line(member,detail+' · '+esc(row.note),
      `<div class="actions"><strong>${money(page==='repayments'?-row.amount:row.amount)}</strong>${btn('profile','View account',row.client)}</div>`);
    if(page==='inventory') return line(esc(row.name),branchName(row.branch)+' · '+money(row.price),row.stock+' in stock');
    if(page==='suppliers') return line(esc(row.name),branchName(row.branch),esc(row.phone));
    if(page==='audit') return line(esc(row.action.replaceAll('_',' ')),esc(row.name),dateLabel(row.created_at));
    const note=[branchName(row.branch),esc(row.team_name||row.supplier||''),dateLabel(row.created_at),row.quantity?row.quantity+' units':'',row.matched_ref?'Matched to '+esc(row.matched_ref):''].filter(Boolean).join(' · ');
    return line(esc(row.description),note,`<div class="actions"><strong>${money(row.amount)}</strong>${page==='remittance'&&admin()&&!row.matched_ref?btn('match','Match payment',row.id):''}</div>`);
  }).join('');
  screen.innerHTML=`<div class="row"><h1>${labels[page]}</h1><div class="actions">${recordButton}${addFromProfile}</div></div>${tabs}
    ${page==='mpesa'?'<p class="muted">Manually recorded M-Pesa receipts</p>':''}
    <div class="panel"><div class="row"><input id="filter" type="search" value="${esc(sectionQuery)}" placeholder="Search" aria-label="Search records">${btn('filter','Search')}</div>
    <div class="list">${rows||'<p class="muted">No records yet.</p>'}</div>
    <div class="actions">${sectionPage?btn('back','Previous'):''}${data.length>30?btn('more','Next'):''}</div></div>`;
  $('filter').onkeydown=e=>{if(e.key==='Enter') document.querySelector('[data-do="filter"]').click()};
}

function collection(data) {
  const group=state.groups.find(g=>g.id===sheetGroup);
  const rows=data.map(c=>{
    const payments=c.loans.map(l=>`<div class="payment-row"><span>${esc(l.item)} · ${money(l.weekly)} weekly<br>${money(l.balance)} balance · ${money(l.due)} due</span>
      <input type="number" min="0" step=".01" placeholder="0" aria-label="Repayment for ${esc(c.name)} ${esc(l.item)}" data-client="${c.id}" data-loan="${l.id}"></div>`).join('');
    return `<div class="meeting-row"><div><strong>${esc(c.name)}</strong><br><small>${esc(c.reference)} · ${money(c.savings)} saved</small></div>
      <div>${payments||'<small>No active loans</small>'}</div><label>Savings<input type="number" min="0" step=".01" placeholder="0" aria-label="Savings for ${esc(c.name)}" data-client="${c.id}"></label></div>`;
  }).join('');
  screen.innerHTML=`<div class="row"><h1>Collection Sheet</h1>${data.length?btn('export','Download sheet'):''}</div>
    <form id="meeting" class="panel"><div class="pair">${select('team','Group',state.groups.map(g=>[g.id,g.name+' · '+days[g.weekday-1]]))}
    ${field('meeting','Meeting date','date','max="'+state.today+'" value="'+state.today+'"')}</div>
    ${group?rows||'<p>No members in this group.</p>':'<p class="muted">Select a group to record its weekly collections.</p>'}
    ${data.length?'<button type="submit">Submit for approval</button>':''}</form>`;
  const meeting=$('meeting');
  meeting.elements.team.value=sheetGroup;
  meeting.elements.team.onchange=()=>{sheetGroup=meeting.elements.team.value;openSection().catch(showError)};
  const token=crypto.randomUUID();
  meeting.onsubmit=async e=>{
    e.preventDefault();
    if(busy) return;
    const rows=Array.from(meeting.querySelectorAll('[data-client]')).filter(i=>Number(i.value)>0)
      .map(i=>({...i.dataset,kind:i.dataset.loan?'payment':'saving',amount:i.value}));
    if(!rows.length) return status('Enter at least one payment or saving.',true);
    if(rows.some(r=>r.kind==='saving'&&Number(r.amount)<50)) return status('Minimum meeting savings is KSh 50 per member.',true);
    busy=true;
    const submit=meeting.querySelector('button');
    submit.disabled=true;
    try {
      await rpc('pv_work',{operation:'sheet',data:{team:sheetGroup,meeting:meeting.elements.meeting.value,rows},token});
      status(rows.length+' entries sent for super admin approval.');
      page='approvals';
      await refresh();
    } catch(error) {showError(error);submit.disabled=false}
    finally {busy=false}
  };
}
function exportCsv() {
  const meeting=$('meeting');
  const rows=page==='reports'?[['Group','Meeting day','Members','Balance','Due','Expected today'],
    ...sectionData.groups.map(g=>[g.name,days[g.weekday-1],g.members,g.balance,g.due,g.expected])]:
    [['Group','Date','Member','Reference','Item','Balance','Weekly','Due','Payment','Savings'],
      ...sectionData.flatMap(c=>(c.loans.length?c.loans:[{}]).map((l,index)=>[
        state.groups.find(g=>g.id===sheetGroup).name,meeting.elements.meeting.value,c.name,c.reference,l.item,l.balance,l.weekly,l.due,
        l.id?meeting.querySelector('[data-loan="'+l.id+'"]').value:'',index?'':meeting.querySelector('[data-client="'+c.id+'"]:not([data-loan])').value]))];
  const csv=rows.map(row=>row.map(value=>{
    const text=String(value??'');
    return '"'+(/^[\s]*[=+@-]/.test(text)?"'":'')+text.replaceAll('"','""')+'"';
  }).join(',')).join('\r\n');
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv'}));
  link.download=page+'-'+state.today+'.csv';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
async function officeForm(action,id) {
  const options=['purchase','match','order'].includes(action)?await desk('choices'):{};
  const branch=select('branch','Branch',state.branches.map(b=>[b.id,b.name]));
  const choice=(list,name,label)=>select(name,label,list.map(row=>[row.id,row.name+' · '+state.branches.find(b=>b.id===row.branch)?.name]));
  const group=choice(state.groups,'team','Group');
  const expenses=amount('amount','Total amount (KSh)');
  const ref=field('ref','Transaction reference');
  const properties={
    item:['Add item',branch+field('name','Item name')+amount('price','Loan price (KSh)')+field('stock','Opening stock','number','min="0" step="1" value="0"')],
    vendor:['Add supplier',branch+field('name','Supplier')+field('phone','Phone','tel')],
    purchase:['Record purchase',branch+choice(options.vendors||[],'vendor','Supplier')+choice(options.items||[],'item','Item')+field('quantity','Quantity','number','min="1" step="1"')+expenses],
    expense:['Record expense',branch+field('name','Expense description')+expenses],
    remittance:['Record remittance',branch+group+ref+expenses],
    mpesa:['Record M-Pesa receipt',branch+group+ref+expenses],
    settings:['Business details',field('contact','Contact phone','tel','value="'+esc(sectionData?.contact)+'"')+field('paybill','Paybill','text','value="'+esc(sectionData?.paybill)+'"')],
    order:['Order from inventory',choice((options.items||[]).filter(i=>i.stock>0&&i.branch===state.groups.find(g=>g.id===profile?.client.team)?.branch),'item','Item')+amount('weekly','Weekly payment (KSh)')]
  };
  if(action==='match') {
    const remittance=sectionData.find(r=>r.id===id);
    const candidates=options.payments.filter(p=>p.team===remittance.team&&p.amount===remittance.amount);
    if(!candidates.length) return status('No unmatched receipt for this group and amount.',true);
    properties.match=['Match remittance',select('payment','M-Pesa receipt',candidates.map(p=>[p.id,p.ref+' · '+money(p.amount)]))];
  }
  const [title,html]=properties[action];
  $('title').textContent=title;
  $('fields').innerHTML=html;
  $('submit').textContent=action==='order'?'Submit for approval':'Save';
  $('error').textContent='';
  form.dataset.action=action;
  form.dataset.id=id;
  form.dataset.token=crypto.randomUUID();
  form.oninput=null;
  dialog.showModal();
}

function inviteLogin(ticket) {
  screen.innerHTML=`<form class="panel login"><h1>Join your branch</h1>${field('email','Invited email','email','autocomplete="username"')}
    ${field('password','Create password','password','autocomplete="new-password" minlength="8"')}
    ${field('confirmation','Confirm password','password','autocomplete="new-password" minlength="8"')}
    <button>Activate login</button>${btn('signin','Back to sign in')}</form>`;
  screen.querySelector('form').onsubmit=async event=>{
    event.preventDefault();
    const data=new FormData(event.target);
    const button=event.target.querySelector('button');
    button.disabled=true;
    try {
      if(data.get('password')!==data.get('confirmation')) throw Error('Passwords do not match.');
      const active=await acceptInvitation(data.get('email'),data.get('password'),ticket);
      history.replaceState(null,'',location.pathname);
      if(active) await refresh();
      else {
        login();
        status('Confirm your invited email, then sign in. Your administrator has already assigned your branch and role.');
      }
    } catch(error) {showError(error);button.disabled=false}
  };
}
function login(register=false) {
  document.body.classList.remove('workspace','menu-open');
  page='dashboard';
  query='';
  offset=0;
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
          login();
          status('Check your email and confirm your address. Your business will be created automatically. Then sign in with your email and password.');
          return;
        }
      } else await signIn(data.get('email'),data.get('password'));
      await refresh();
      if(register) status('Business created. Open Staff & Permissions to add your first branch.');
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
  renderNavigation();
  screen.oninput=null;
  await openSection();
}
function clients() {
  screen.innerHTML=`<div class="row"><h1>Members</h1>${state.staff.role!=='assistant'?btn('client','New member','','primary'):''}</div>
    <section class="panel"><div class="row"><h2>Member directory</h2><input type="search" aria-label="Search clients" placeholder="Name, group, phone or reference" value="${esc(query)}"></div><div id="results" class="list"></div></section>`;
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
  $('results').innerHTML=state.clients.slice(0,25).map(c=>line(esc(c.name),esc([c.reference,c.group_name,c.phone].join(' · ')),btn('profile','View account',c.id))).join('')||'<p class="muted">No matching members.</p>';
  if(offset||state.clients.length>25) $('results').innerHTML+=`<div class="row">${offset?btn('previous','Previous'):''}${state.clients.length>25?btn('next','Next'):''}</div>`;
}
function showProfile() {
  const c=profile.client;
  const active=profile.loans.filter(l=>l.balance>0);
  const total=active.reduce((sum,l)=>sum+l.balance,0);
  const group=state.groups.find(g=>g.id===c.team);
  screen.innerHTML=`${btn('page','← '+labels[page],page,'plain')}
    <div class="row"><div><h1>${esc(c.name)}</h1><small>${esc(c.reference)} · ${esc(group?.name)} · ${esc(c.phone)}</small></div>
    <div class="actions">${btn('saving','Record savings')}${active.length?btn('payment','Repayment'):''}${btn('charge','Charge')}${state.staff.role!=='officer'?btn('loan','New loan','','primary')+(available?btn('order','Order from inventory'):''):''}</div></div>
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
  screen.innerHTML='<h1>Staff & Permissions</h1>'+panel('Branches',state.branches.map(b=>line(esc(b.name),'','')).join('')+btn('branch','New branch'))+
    panel('Staff',state.employees.map(s=>line(esc(s.name),roles[s.role],branchName(s.branch))).join('')+
      '<div class="actions">'+(available?btn('invite','Add employee','','primary'):'')+btn('staff','Link existing login')+'</div>')+
    panel('Existing loans',btn('import','Import opening balances'));
}
function showError(e){ status(e.message,true); }
function preview(container=form) {
  const price=Number(container.querySelector('[name=price]').value), weekly=Number(container.querySelector('[name=weekly]').value);
  if(price<=0||weekly<=0) return $('quote').textContent='';
  const deposit=Math.round(price*30)/100, fee=Math.round(price*5)/100;
  const interest=Math.round(price*1.25*(price/weekly))/100;
  const required=deposit+fee;
  $('quote').innerHTML=`Deposit ${money(deposit)} · Fee ${money(fee)}<br>Interest ${money(interest)} · Balance ${money(price+interest-deposit)}<br>Required savings ${money(required)}`+
    (Math.ceil((price+interest)/weekly)>48?'<br>Increase the weekly payment to fit the 48-week maximum.':'')+
    (container===form&&profile.savings<required?`<br>Shortfall ${money(required-profile.savings)}. Approval will wait for sufficient savings.`:'');
}
function edit(action,id) {
  const branch=select('branch','Branch',state.branches.map(b=>[b.id,b.name]));
  const fields={
    branch:field('name','Branch name'),
    group:field('name','Group name')+(admin()?branch:'')+select('weekday','Meeting day',days.map((d,i)=>[i+1,d])),
    client:field('name','Full name')+field('reference','Client reference')+field('phone','Phone','tel')+select('team','Group',state.groups.map(g=>[g.id,g.name]))+
      '<label><input type="checkbox" name="received" value="true">KSh 50 registration fee received</label>'+
      (admin()?'<label><input type="checkbox" name="existing" value="true">Existing client for migration</label>':''),
    staff:field('name','Employee name')+field('email','Existing login email','email')+select('role','Role',[['officer','Loan officer'],['assistant','Office assistant']])+branch,
    loan:field('item','Item')+amount('price','Item price (KSh)')+amount('weekly','Weekly payment (KSh)')+'<div class="quote" id="quote"></div>',
    saving:select('source','Source',[['meeting','Group meeting · minimum KSh 50'],['shop','Shop deposit']])+amount('amount','Amount (KSh)'),
    payment:select('loan','Loan',profile?.loans.filter(l=>l.balance>0).map(l=>[l.id,l.item+' · '+money(l.balance)+' · '+money(l.due)+' due'])||[])+amount('amount','Payment (KSh)'),
    charge:field('note','Description')+amount('amount','Amount received (KSh)'),
    import:'<label>Paste rows from Excel, without headings<textarea required name="rows" rows="6"></textarea></label><p class="muted">Loan reference, client reference, item, balance, weekly payment, arrears, next due date (YYYY-MM-DD). Use tab-separated columns.</p>',
    approve:'<p>Confirm this approval and post the entries to the client account.</p>',
    reject:'<p>Reject this request?</p>'
  };
  fields.invite=fields.staff.replace('Existing login email','Employee email')+'<p class="muted">Share the invitation link with this employee. It expires in 48 hours.</p>';
  $('title').textContent=kinds[action]||({staff:'Link existing login',invite:'Add employee',group:'New group',branch:'New branch',client:'Register member',import:'Import existing loans',approve:'Confirm approval',reject:'Reject request'})[action];
  $('fields').innerHTML=fields[action];
  $('error').textContent='';
  $('submit').textContent=kinds[action]?'Submit for approval':action==='approve'?'Confirm approval':action==='reject'?'Reject':action==='import'?'Review import':'Save';
  form.dataset.action=action;
  form.dataset.id=id;
  form.dataset.token=crypto.randomUUID();
  form.oninput=action==='loan'?()=>preview():null;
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
  if(kinds[action]||action==='order') data.client=profile.client.id;
  if(action==='match') data.remittance=id;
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
    if(officeActions.includes(action)) await rpc('pv_work',{operation:action,data,token});
    else await rpc('pv_action',{action,payload:data,token});
    dialog.close();
    status(kinds[action]||action==='order'?'Submitted for super admin approval.':'Saved successfully.');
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
    if(action==='menu') {
      document.body.classList.toggle('menu-open');
      return;
    }
    document.body.classList.remove('menu-open');
    if(action==='register'||action==='signin') {
      login(action==='register');
    } else if(action==='logout') {
      await signOut();
      state=profile=null;
      login();
    } else if(action==='copy') {
      const link=location.origin+location.pathname+'#invite='+id;
      await navigator.clipboard.writeText(link);
      status('Invitation link copied. Share it with the invited employee.');
    } else if(action==='reload') await refresh(profile?.client.id);
    else if(action==='page'||action==='collect') {
      page=action==='collect'?'sheet':id;
      sheetGroup=action==='collect'?id:'';
      sectionPage=0;
      sectionQuery='';
      await refresh();
    } else if(action==='export') exportCsv();
    else if(['filter','back','more','ledger'].includes(action)) {
      sectionQuery=$('filter').value.trim();
      sectionPage=action==='back'?sectionPage-1:action==='more'?sectionPage+1:0;
      if(action==='ledger') ledger=id;
      await openSection();
    } else if(action==='profile') await refresh(id);
    else if(action==='next'||action==='previous') {
      offset+=action==='next'?1:-1;
      await refresh(null,true);
    } else if(officeActions.includes(action)&&action!=='invite') await officeForm(action,id);
    else edit(action,id);
  } catch(e) {showError(e)}
});
const invitation=location.hash.match(/^#invite=([a-f0-9-]{36})$/i);
if(signedIn()) refresh().catch(e=>{login();showError(e)});
else if(invitation) inviteLogin(invitation[1]);
else login();
