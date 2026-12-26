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
const opt = (name,label,value='',type='text',attrs='') => `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${attrs}></label>`;
const must = (name,label,value='',type='text',attrs='') => opt(name,label,value,type,'required '+attrs);
const cash = (name,label,value='',attrs='') => opt(name,label,value,'number','min="0" step="0.01" '+attrs);
const area = (name,label,value='') => `<label>${label}<textarea name="${name}" rows="2">${esc(value)}</textarea></label>`;
const choose = (name,label,options,value='',attrs='required') => `<label>${label}<select name="${name}" ${attrs}><option value="">Select</option>${options.map(([id,text])=>`<option value="${esc(id)}" ${String(id)===String(value??'')?'selected':''}>${esc(text)}</option>`).join('')}</select></label>`;
const pair = (...parts) => '<div class="pair">'+parts.join('')+'</div>';
const heading = text => '<h3>'+text+'</h3>';
const tick = (name,label,on=false,attrs='') => `<label><input type="checkbox" name="${name}" value="true" ${on?'checked':''} ${attrs}>${label}</label>`;
const same = list => list.map(x=>[x,x]);
const details = (...parts) => parts.filter(Boolean).map(esc).join(' · ');
const amount = (name,label) => field(name,label,'number','min="0.01" step="0.01"');
const select = (name,label,options) => `<label>${label}<select name="${name}" required><option value="">Select</option>${options.map(([id,text])=>`<option value="${esc(id)}">${esc(text)}</option>`).join('')}</select></label>`;
let state, profile, setup, page='dashboard', query='', offset=0, version=0, busy=false;
const admin = () => state.staff.role==='admin';
const can = flag => admin()||Boolean(setup?.can[flag]);
const branchName = id => esc(state.branches.find(b=>b.id===id)?.name);
function status(message='',bad=false) {
  $('status').textContent=message;
  $('status').className=bad?'bad':'';
}
const operations = [
  ['Dashboard','dashboard'],['Groups','groups'],['Members','members'],['Collection Sheet','sheet'],
  ['Savings','savings'],['Repayments','repayments'],['Active Loans','loans'],['Due & Arrears','arrears'],
  ['Loan Calculator','calculator'],['Inventory','inventory',['submit_orders','manage_inventory','manage_suppliers']],['Suppliers','suppliers','manage_suppliers'],
  ['Purchases','purchase','manage_suppliers'],['Orders','orders',['submit_orders','approve_orders']],['Remittances','remittance'],['M-Pesa Payments','mpesa'],
  ['Expenses','expense','view_reports'],['Accounting','accounting','admin'],['Reports','reports','view_reports'],
  ['Excess & Charges','excess'],['Approvals','approvals']
];
const administrationPages = [['Staff & Permissions','staff'],['Settings','settings'],['Audit Log','audit']];
const labels = Object.fromEntries([...operations,...administrationPages].map(([name,id])=>[id,name]));
let sectionData, sheetGroup='', ledger='excess', sectionPage=0, sectionQuery='', available=true;
const desk=(section,team_id=null,page_no=0,term='')=>rpc('pv_desk',{section,team_id,page_no,term});
const officeActions=['match','invite'];
const accountActions=['branch','staff','import'];
const forms=['group','client','item','vendor','purchase','expense','remittance','mpesa','settings','order','loan','entry','charge','reverse','allocate','employee'];
const operationNames={client:'member',loan:'order',employee:'staff'};
const permissions={record_savings:'Record savings',record_repayments:'Record loan repayments',submit_orders:'Submit member orders',approve_orders:'Approve or reject other people\u2019s orders',view_reports:'View expenses and reports',manage_inventory:'Manage inventory',manage_suppliers:'Manage suppliers and purchases'};
const genders=['Male','Female','Other'], relations=['Spouse','Sibling','Parent','Friend','Colleague','Other'];
const itemCategories=['Kitchen','Bedding','Electronics','Furniture','Other'];
const expenseCategories=['Transport','Office Supplies','Utilities','Salary','Airtime/Data','Other'];
const activeGroups=()=>state.groups.filter(g=>g.active!==false);
const meetingDate=weekday=>{
  const day=new Date(state.today+'T12:00:00Z');
  day.setUTCDate(day.getUTCDate()-((day.getUTCDay()+6)%7+1-weekday+7)%7);
  return day.toISOString().slice(0,10);
};
const dateLabel=value=>new Date(value).toLocaleDateString('en-KE',{timeZone:'Africa/Nairobi',day:'numeric',month:'short',year:'numeric'});
const groupName=id=>esc(state.groups.find(g=>g.id===id)?.name);
function renderNavigation() {
  document.body.classList.add('workspace');
  const links=items=>items.filter(([, ,restricted])=>!restricted||[].concat(restricted).some(can)).map(([name,id])=>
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
  const groupsPanel=panel('Group collections',(data?.groups||[]).map(g=>line(esc(g.name),days[g.weekday-1]+' · '+g.members+' members · '+(g.officer?esc(g.officer)+' · ':'')+money(g.expected)+' expected today',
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
  screen.innerHTML='<h1>Loan Calculator</h1><div class="panel"><div class="pair">'+amount('price','Item price (KSh)')+opt('weeks','Number of weeks','','number','min="1" step="1"')+amount('weekly','Weekly payment (KSh)')+'</div><p class="muted">'+
    `${setup.rules.interest_rate}% monthly flat interest · ${setup.rules.deposit_rate}% deposit · ${setup.rules.fee_rate}% processing fee`+'</p><div id="quote" class="quote"></div></div>';
  screen.oninput=event=>preview(screen,event);
}
function settings(data) {
  screen.innerHTML='<div class="row"><h1>Settings</h1>'+btn('settings','Edit settings')+'</div>'+
    panel('Business',line(esc(state.business),'Contact',esc(data.contact||'—'))+line('Paybill','For group remittances',esc(data.paybill||'—')))+
    panel('Lending rules',line('Interest','Flat rate on the full item price',data.interest_rate+'% monthly')+line('Deposit and processing fee','Deducted from savings at issue',data.deposit_rate+'% + '+data.fee_rate+'%')+
      line('Registration fee','Once per member',money(data.registration_fee))+line('Minimum meeting saving','Per member',money(data.min_saving))+
      line('Loans','Maximum per member',data.max_loans+' active · '+data.max_weeks+' weeks'));
}
function records(data) {
  const action={inventory:['item','Add item',can('manage_inventory')],suppliers:['vendor','Add supplier',can('manage_suppliers')],purchase:['purchase','Record purchase',can('manage_suppliers')],expense:['expense','Record expense',admin()],remittance:['remittance','Record remittance',true],mpesa:['mpesa','Record payment',admin()],orders:['order','New order',can('submit_orders')]};
  const category=page==='excess'?ledger:page;
  const recordButton=action[page]?.[2]?btn(action[page][0],action[page][1],'','primary'):'';
  const addFromProfile=['savings','repayments','loans','excess'].includes(page)?btn('page','Find member','members'):'';
  const tabs=page==='excess'?'<div class="actions">'+btn('ledger','Excess','excess')+btn('ledger','Charges','charges')+'</div>':'';
  const rows=data.slice(0,30).map(row=>{
    const member=esc(row.name)+' · '+esc(row.reference);
    const detail=esc(row.team||'')+' · '+dateLabel(row.paid_on||row.on_date||row.created_at);
    if(page==='loans'||page==='arrears') return line(member,esc(row.team)+' · '+esc(row.item)+' · '+money(row.weekly)+' weekly',
      `<div class="actions"><div class="value">${money(row.balance)}<br><small class="warning">${money(row.due)} due</small></div>${btn('profile','View account',row.client)}</div>`);
    if(page==='orders') return line(member,esc(row.details.item)+' · '+money(row.details.price)+' · '+money(row.details.weekly)+' weekly · '+dateLabel(row.details.date||row.created_at)+' · '+esc(row.status)+(row.details.note?'<br>'+esc(row.details.note):''),
      row.status==='pending'?'<div class="actions">'+(admin()?btn('order','Edit',row.id):'')+btn('page','Review','approvals')+'</div>':btn('profile','View account',row.client));
    if(['savings','repayments','excess','charges'].includes(category)) return line(member,detail+' · '+esc(row.note),
      `<div class="actions"><strong>${money(page==='repayments'?-row.amount:row.amount)}</strong>${btn('profile','View account',row.client)}</div>`);
    if(page==='inventory') return line(esc(row.name),[esc(row.category||''),branchName(row.branch),'Loan price '+money(row.price),row.cost==null?'':'Cost '+money(row.cost)].filter(Boolean).join(' · '),
      `<div class="actions"><span class="${row.stock<=row.reorder_level?'warning':''}">${row.stock} in stock${row.stock<=row.reorder_level?' · reorder':''}</span>${can('manage_inventory')?btn('item','Edit',row.id):''}</div>`);
    if(page==='suppliers') return line(esc(row.name),[branchName(row.branch),details(row.contact_person,row.phone,row.email,row.location,row.supplies)].filter(Boolean).join(' · ')+(row.notes?'<br>'+esc(row.notes):''),btn('vendor','Edit',row.id));
    if(page==='audit') return line(esc(row.action.replaceAll('_',' ')),esc(row.name),dateLabel(row.created_at));
    const gap=page==='remittance'&&row.expected!=null?row.amount-row.expected:0;
    const note=[branchName(row.branch),esc(row.team_name||row.supplier||''),dateLabel(row.on_date),esc(row.category||''),row.invoice?'Invoice '+esc(row.invoice):'',row.quantity?row.quantity+' units':'',
      row.expected!=null&&page==='remittance'?'Expected '+money(row.expected):'',row.matched_ref?'Matched to '+esc(row.matched_ref):'',row.allocated_name?'Posted to '+esc(row.allocated_name):'','By '+esc(row.recorded_by)].filter(Boolean).join(' · ')+
      (gap?`<br><span class="warning">${money(Math.abs(gap))} ${gap<0?'less':'more'} than expected</span>`:'')+(row.notes?'<br>'+esc(row.notes):'');
    const open=admin()&&!row.matched_ref&&!row.allocated;
    return line(esc(row.description),note,`<div class="actions"><strong>${money(row.amount)}</strong>${page==='remittance'&&open?btn('match','Match payment',row.id):''}${page==='mpesa'&&open?btn('allocate','Post to member',row.id):''}${page==='expense'&&admin()?btn('expense','Edit',row.id):''}</div>`);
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
    <form id="meeting" class="panel"><div class="pair">${select('team','Group',activeGroups().map(g=>[g.id,g.name+' · '+days[g.weekday-1]]))}
    ${must('meeting','Meeting date',group?meetingDate(group.weekday):state.today,'date','max="'+state.today+'"')}</div>
    ${group?rows||'<p>No members in this group.</p>':'<p class="muted">Select a group to record its weekly collections.</p>'}
    ${data.length?'<p id="sum" class="quote"></p><button type="submit">'+(admin()?'Save collections':'Submit for approval')+'</button>':''}</form>`;
  const meeting=$('meeting');
  meeting.elements.team.value=sheetGroup;
  meeting.elements.team.onchange=()=>{sheetGroup=meeting.elements.team.value;openSection().catch(showError)};
  const token=crypto.randomUUID();
  meeting.oninput=()=>{
    const add=type=>Array.from(meeting.querySelectorAll(type)).reduce((sum,i)=>sum+Number(i.value||0),0);
    if($('sum')) $('sum').textContent=`Repayments ${money(add('[data-loan]'))} · Savings ${money(add('[data-client]:not([data-loan])'))} · Total ${money(add('[data-client]'))}`;
  };
  meeting.onsubmit=async e=>{
    e.preventDefault();
    if(busy) return;
    const rows=Array.from(meeting.querySelectorAll('[data-client]')).filter(i=>Number(i.value)>0)
      .map(i=>({...i.dataset,kind:i.dataset.loan?'payment':'saving',amount:i.value}));
    if(!rows.length) return status('Enter at least one payment or saving.',true);
    if(rows.some(r=>r.kind==='saving'&&Number(r.amount)<setup.rules.min_saving)) return status('Minimum meeting saving is '+money(setup.rules.min_saving)+' per member.',true);
    if((new Date(meeting.elements.meeting.value+'T12:00:00Z').getUTCDay()+6)%7+1!==group.weekday) return status('This group meets on '+days[group.weekday-1]+'. Choose a matching date.',true);
    busy=true;
    const submit=meeting.querySelector('button');
    submit.disabled=true;
    try {
      await rpc('pv_save',{operation:'sheet',data:{team:sheetGroup,meeting:meeting.elements.meeting.value,rows},token});
      if(!admin()) page='approvals';
      sheetGroup='';
      await refresh();
      status(rows.length+(admin()?' entries posted to member accounts.':' entries sent for super admin approval.'));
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
async function matchForm(action,id) {
  const {payments}=await desk('choices');
  const remittance=sectionData.find(r=>r.id===id);
  const candidates=payments.filter(p=>p.team===remittance.team&&p.amount===remittance.amount);
  if(!candidates.length) return status('No unmatched receipt for this group and amount.',true);
  show(action,id,'Match remittance',select('payment','M-Pesa receipt',candidates.map(p=>[p.id,p.ref+' · '+money(p.amount)+' · '+dateLabel(p.on_date)])));
}
function show(action,id,title,html,label='Save') {
  $('title').textContent=title;
  $('fields').innerHTML=html;
  $('submit').textContent=label;
  $('error').textContent='';
  form.dataset.action=action;
  form.dataset.id=id;
  form.dataset.token=crypto.randomUUID();
  form.oninput=form.onchange=null;
  collect=null;
  dialog.showModal();
  dialog.scrollTop=0;
}
// Forms with repeated rows set collect to add those rows to the saved details.
let collect;
const branchField=value=>admin()?choose('branch','Branch',state.branches.map(b=>[b.id,b.name]),value||(state.branches.length===1?state.branches[0].id:'')):'';
const dateField=(value,label='Date')=>must('date',label,value||state.today,'date','max="'+state.today+'"');
const groupOptions=()=>activeGroups().map(g=>[g.id,g.name+(admin()?' · '+state.branches.find(b=>b.id===g.branch)?.name:'')]);
function rowEditor(host,render,start) {
  const add=data=>{
    const row=document.createElement('div');
    row.className='item-row';
    row.innerHTML=render(data||{})+'<button type="button" class="plain" data-remove>Remove</button>';
    host.append(row);
    return row;
  };
  host.onclick=e=>{
    if(!e.target.closest('[data-remove]')) return;
    if(host.children.length>1) e.target.closest('.item-row').remove();
    form.oninput?.(e);
  };
  start.forEach(add);
  return add;
}
const rowValues=host=>Array.from(host.children).map(row=>Object.fromEntries(Array.from(row.querySelectorAll('[data-f]')).map(i=>[i.dataset.f,i.value])));
const cell=(name,label,value='',type='text',attrs='')=>`<label>${label}<input data-f="${name}" type="${type}" value="${esc(value)}" ${attrs}></label>`;
const cellSelect=(name,label,options,value='',attrs='')=>`<label>${label}<select data-f="${name}" ${attrs}>${options.map(([id,text])=>`<option value="${esc(id)}" ${id===value?'selected':''}>${esc(text)}</option>`).join('')}</select></label>`;

async function openForm(action,id) {
  const row=id&&Array.isArray(sectionData)?sectionData.find(r=>r.id===id)||{}:{};
  if(action==='group') {
    const g=state.groups.find(x=>x.id===id)||{};
    const officers=setup.officers.filter(o=>!g.branch||o.branch===g.branch).map(o=>[o.id,o.name]);
    show(action,id,id?'Edit group':'New group',(id?`<p class="quote">M-Pesa account code <strong>${esc(g.code)}</strong></p>`:'<p class="muted">An M-Pesa account code is created when you save.</p>')+
      pair(opt('number','Group number',g.number??state.groups.length+1,'number','min="1" step="1"'),must('name','Group name',g.name))+
      (id?'':branchField())+
      pair(choose('weekday','Meeting day',days.map((d,i)=>[i+1,d]),g.weekday),opt('meeting_time','Meeting time',(g.meeting_time||'14:00').slice(0,5),'time'))+
      opt('location','Meeting location',g.location)+
      pair(opt('chairman_name','Chairman name',g.chairman_name),opt('chairman_phone','Chairman phone',g.chairman_phone,'tel'))+
      pair(opt('secretary_name','Secretary name',g.secretary_name),opt('secretary_phone','Secretary phone',g.secretary_phone,'tel'))+
      pair(opt('treasurer_name','Treasurer name',g.treasurer_name),opt('treasurer_phone','Treasurer phone',g.treasurer_phone,'tel'))+
      choose('officer','Assigned loan officer',officers,g.officer,'')+
      (id?choose('active','Status',[['true','Active'],['false','Inactive']],String(g.active)):''));
    if(!id) form.onchange=e=>{
      if(e.target.name!=='branch') return;
      form.elements.officer.innerHTML='<option value="">Select</option>'+setup.officers.filter(o=>o.branch===e.target.value).map(o=>`<option value="${o.id}">${esc(o.name)}</option>`).join('');
    };
  } else if(action==='client') {
    const c=id?profile.client:{}, fee=Number(setup.rules.registration_fee);
    const guarantors=id?profile.extra.guarantors:[{}];
    show(action,id,id?'Edit member':'Register member',heading('Personal details')+
      pair(must('name','Full name',c.name),opt('national_id','National ID number',c.national_id,'text',id?'':'required'))+
      pair(must('phone','Phone',c.phone,'tel','placeholder="07XX XXX XXX"'),opt('email','Email (optional)',c.email,'email'))+
      pair(opt('date_of_birth','Date of birth',c.date_of_birth,'date','max="'+state.today+'"'),choose('gender','Gender',same(genders),c.gender,''))+
      pair(opt('address','Address, village or estate',c.address),opt('town','Nearest town',c.town))+
      pair(opt('occupation','Occupation',c.occupation),opt('employer','Employer (optional)',c.employer))+
      cash('income','Income estimate (KSh)',c.income)+
      heading('Group')+pair(!id||admin()?choose('team','Group',groupOptions(),c.team):'',opt('reference','Member reference',c.reference,'text','placeholder="Created if left blank"'))+
      pair(opt('registered_on','Date of registration',c.registered_on||(id?'':state.today),'date','max="'+state.today+'"'),id?choose('active','Status',[['true','Active'],['false','Inactive']],String(c.active)):'')+
      heading('Guarantors')+'<div id="rows"></div><button type="button" class="secondary" id="add">Add second guarantor</button>'+
      (id?'':heading('Registration')+(fee?tick('received',money(fee)+' registration fee received',false,'required'):'')+(admin()?tick('existing','Existing client for migration (no fee, ID or guarantor needed)'):'')),id?'Save':'Register member');
    const host=$('rows');
    const add=rowEditor(host,g=>pair(cell('name','Guarantor name',g.name),cell('national_id','National ID',g.national_id))+pair(cell('phone','Phone',g.phone,'tel'),cell('location','Location or village',g.location))+
      cellSelect('relationship','Relationship',same(relations),g.relationship||'Friend'),guarantors.length?guarantors:[{}]);
    $('add').onclick=()=>{if(host.children.length<2) add()};
    form.onchange=e=>{
      if(e.target.name!=='existing') return;
      if(form.elements.received) form.elements.received.required=!e.target.checked;
      form.elements.national_id.required=!e.target.checked;
    };
    collect=data=>{
      data.guarantors=rowValues(host).filter(g=>g.name.trim()||g.national_id.trim()||g.phone.trim());
      ['phone'].forEach(k=>data[k]=data[k].replace(/\s+/g,''));
    };
  } else if(action==='item') {
    show(action,id,id?'Edit item':'Add item',(id?'':branchField())+must('name','Item name',row.name)+
      pair(choose('category','Category',same(itemCategories),row.category),must('stock','Quantity in stock',row.stock??0,'number','min="0" step="1"'))+
      pair(cash('cost','Buying price per unit (KSh)',row.cost),must('price','Loan price per unit (KSh)',row.price,'number','min="0.01" step="0.01"'))+
      must('reorder_level','Reorder level',row.reorder_level??5,'number','min="0" step="1"')+'<div id="quote" class="quote"></div>');
    form.oninput=()=>{
      const n=k=>Number(form.elements[k].value||0);
      $('quote').textContent='Stock value at cost '+money(n('stock')*n('cost'))+' · At loan price '+money(n('stock')*n('price'));
    };
    form.oninput();
    collect=data=>{if(id) data.was=String(row.stock)};
  } else if(action==='vendor') {
    show(action,id,id?'Edit supplier':'Add supplier',(id?'':branchField())+must('name','Supplier name',row.name)+
      pair(opt('contact_person','Contact person',row.contact_person),opt('phone','Phone',row.phone,'tel'))+
      pair(opt('email','Email',row.email,'email'),opt('location','Location or address',row.location))+
      area('supplies','Items supplied',row.supplies)+area('notes','Notes',row.notes));
  } else if(action==='expense') {
    show(action,id,id?'Edit expense':'Record expense',branchField(row.branch)+pair(dateField(row.on_date),choose('category','Category',same(expenseCategories),row.category))+
      must('amount','Amount (KSh)',row.amount,'number','min="0.01" step="0.01"')+area('name','Description',row.description));
  } else if(action==='purchase') {
    const {items,vendors}=await desk('choices');
    if(!vendors.length) return status('Add a supplier first.',true);
    show(action,'','Record purchase',choose('vendor','Supplier',vendors.map(v=>[v.id,v.name+' · '+(state.branches.find(b=>b.id===v.branch)?.name||'')]),vendors.length===1?vendors[0].id:'')+
      pair(opt('invoice','Invoice or reference'),dateField('','Date received'))+heading('Items')+'<div id="rows"></div><button type="button" class="secondary" id="add">Add another item</button><div id="quote" class="quote"></div>'+
      cash('amount','Different total paid (optional)')+area('notes','Notes'),'Receive stock');
    const host=$('rows');
    const list=()=>[['','New item']].concat(items.filter(i=>i.branch===vendors.find(v=>v.id===form.elements.vendor.value)?.branch).map(i=>[i.id,i.name+' · '+i.stock+' in stock']));
    const render=()=>cellSelect('item','Item',list(),list()[1]?.[0]||'')+'<div class="new">'+pair(cell('name','New item name'),cell('price','Loan price (KSh)','','number','min="0.01" step="0.01"'))+'</div>'+
      pair(cell('quantity','Quantity','1','number','min="1" step="1" required'),cell('cost','Cost per unit (KSh)','','number','min="0" step="0.01" required'))+cell('batch','Batch or lot (optional)');
    const add=rowEditor(host,render,[{}]);
    $('add').onclick=()=>{add();form.oninput()};
    form.oninput=()=>{
      let total=0;
      for(const line of host.children) {
        const f=k=>line.querySelector('[data-f='+k+']');
        line.querySelector('.new').hidden=Boolean(f('item').value);
        f('name').required=f('price').required=!f('item').value;
        total+=Number(f('quantity').value||0)*Number(f('cost').value||0);
      }
      $('quote').textContent='Total '+money(total);
    };
    form.elements.vendor.onchange=()=>{host.innerHTML='';add();form.oninput()};
    form.oninput();
    collect=data=>{data.lines=rowValues(host)};
  } else if(action==='remittance'||action==='mpesa') {
    const remit=action==='remittance';
    show(action,'',remit?'Record remittance':'Record M-Pesa receipt',choose('team','Group',groupOptions())+pair(dateField('',remit?'Meeting date':'Date received'),must('ref','M-Pesa transaction code'))+
      (remit?'<div id="quote" class="quote"></div>':'')+amount('amount',remit?'Amount on the M-Pesa SMS (KSh)':'Amount received (KSh)')+area('notes','Notes'));
    if(remit) {
      let expected=null, call=0;
      const compare=()=>{
        const paid=Number(form.elements.amount.value||0);
        $('quote').textContent=expected===null?'':'Expected from recorded savings and repayments '+money(expected)+(paid&&paid!==expected?' · Difference '+money(paid-expected):'');
      };
      form.onchange=async e=>{
        if(e.target.name==='team') {
          const group=state.groups.find(g=>g.id===e.target.value);
          if(group) form.elements.date.value=meetingDate(group.weekday);
        }
        if(!['team','date'].includes(e.target.name)||!form.elements.team.value||!form.elements.date.value) return;
        const now=++call;
        try {
          const value=await desk('expected',form.elements.team.value,0,form.elements.date.value);
          if(now===call&&form.dataset.action==='remittance') {expected=Number(value);compare()}
        } catch(error) {$('error').textContent=error.message}
      };
      form.oninput=compare;
    }
  } else if(action==='settings') {
    const r=setup.rules, rate=(name,label,value,max=100)=>must(name,label,value,'number','min="0" max="'+max+'" step="0.001"');
    show(action,'','Settings',must('business_name','Business name',state.business)+pair(opt('contact','Contact phone',r.contact,'tel'),opt('paybill','M-Pesa Paybill number',r.paybill))+
      heading('Lending rules')+'<p class="muted">Changes apply to new applications only.</p>'+
      pair(rate('interest_rate','Monthly interest (%)',r.interest_rate),rate('deposit_rate','Deposit (%)',r.deposit_rate,99))+
      pair(rate('fee_rate','Processing fee (%)',r.fee_rate),must('registration_fee','Registration fee (KSh)',r.registration_fee,'number','min="0" step="0.01"'))+
      pair(must('min_saving','Minimum meeting saving (KSh)',r.min_saving,'number','min="0" step="0.01"'),must('max_loans','Active loans per member',r.max_loans,'number','min="1" max="20" step="1"'))+
      must('max_weeks','Maximum loan term (weeks)',r.max_weeks,'number','min="1" max="156" step="1"'));
  } else if(action==='employee') {
    const e=state.employees.find(x=>x.id===id);
    const allowed=flag=>e.permissions[flag]??(['record_savings','record_repayments'].includes(flag)||flag==='submit_orders'&&e.role==='assistant');
    show(action,id,'Edit employee',must('name','Full name',e.name)+opt('phone','Phone',e.phone,'tel')+(e.role==='admin'?'':
      pair(choose('role','Role',[['officer','Loan officer'],['assistant','Office assistant']],e.role),branchField(e.branch))+
      choose('active','Status',[['true','Active'],['false','Access stopped']],String(e.active))+heading('Permissions')+
      Object.entries(permissions).map(([key,label])=>tick(key,label,allowed(key))).join('')));
    collect=data=>{
      data.permissions={};
      for(const key in permissions) {data.permissions[key]=Boolean(data[key]);delete data[key]}
    };
  } else if(action==='entry') {
    const loans=profile.loans.filter(l=>l.balance>0);
    show(action,'','Record payment and savings',`<p class="quote">Savings ${money(profile.savings)} · Excess credit ${money(profile.excess)}</p>`+
      (loans.length&&can('record_repayments')?choose('loan','Loan',loans.map(l=>[l.id,l.item+' · '+money(l.balance)+' balance · '+money(l.due)+' due']),loans[0].id,'')+cash('payment','Loan repayment (KSh)'):'')+
      (can('record_savings')?cash('saving','Savings (KSh)')+choose('source','Savings source',[['meeting','Group meeting · minimum '+money(setup.rules.min_saving)],['shop','Shop deposit']],'meeting'):'')+
      dateField()+opt('note','Note (optional)')+'<div id="quote" class="quote"></div>',admin()?'Post to account':'Submit for approval');
    form.oninput=()=>{
      const n=k=>Number(form.elements[k]?.value||0);
      const l=loans.find(x=>x.id===form.elements.loan?.value);
      const now=l?Math.min(n('payment'),l.due):0;
      $('quote').innerHTML='Total received '+money(n('payment')+n('saving'))+(l&&n('payment')?'<br>'+money(now)+' clears the amount due'+(n('payment')>now?' · '+money(n('payment')-now)+' kept as credit for coming instalments':''):'')+
        (n('saving')?'<br>Savings after entry '+money(profile.savings+n('saving')):'');
    };
  } else if(action==='charge') {
    show(action,'','Other charge',must('note','Description')+pair(amount('amount','Amount received (KSh)'),dateField()),admin()?'Post to account':'Submit for approval');
  } else if(action==='reverse') {
    const r=profile.extra.receipts.find(x=>x.id===id);
    show(action,id,'Reverse entry',`<p>This cancels the ${kinds[r.kind].toLowerCase()} of <strong>${money(r.details.amount)}</strong>. Both entries stay in the account history. Then record the correct amount.</p>`+must('reason','Reason'),'Reverse entry');
  } else if(action==='allocate') {
    show(action,id,'Post receipt to member',`<p class="quote">${esc(row.ref)} · ${money(row.amount)} · ${dateLabel(row.on_date)}</p>`+choose('team','Group',groupOptions(),row.team)+choose('client','Member',[])+
      choose('kind','Post as',[['saving','Savings'],['payment','Loan repayment']])+'<div id="loans"></div>','Post to account');
    let members=[];
    const load=async()=>{
      members=form.elements.team.value?await desk('sheet',form.elements.team.value):[];
      form.elements.client.innerHTML='<option value="">Select</option>'+members.map(m=>`<option value="${m.id}">${esc(m.name+' · '+m.reference)}</option>`).join('');
      $('loans').innerHTML='';
    };
    form.onchange=async e=>{
      try {
        if(e.target.name==='team') return await load();
        if(e.target.name==='loan') return;
        const loans=members.find(m=>m.id===form.elements.client.value)?.loans||[];
        $('loans').innerHTML=form.elements.kind.value!=='payment'?'':loans.length?choose('loan','Loan',loans.map(l=>[l.id,l.item+' · '+money(l.balance)+' balance']),loans[0].id):'<p class="warning">This member has no active loan.</p>';
      } catch(error) {$('error').textContent=error.message}
    };
    await load();
  } else await orderForm(action,id);
}
async function orderForm(action,id) {
  const pending=id?(state.requests.find(r=>r.id===id)||sectionData.find(r=>r.id===id)):null;
  const d=pending?.details||{};
  const stock=action==='order'&&!(pending&&!d.items);
  const person=pending?null:profile?.client;
  const items=stock?(await desk('choices')).items:[];
  if(stock&&!items.length) return status('Add items to the inventory first.',true);
  const team=person?.team;
  let branch=pending?items.find(i=>i.id===d.items?.[0].item)?.branch:state.groups.find(g=>g.id===team)?.branch;
  const heads=pending?`<p class="quote">${esc(pending.name)} · ${esc(pending.reference)}</p>`:person?`<p class="quote">${esc(person.name)} · ${money(profile.savings)} savings</p>`:
    choose('team','Group',groupOptions())+choose('client','Member',[]);
  show(action,id||'',pending?'Edit order':stock?'New member order':'Loan for an item not in stock',heads+
    (stock?heading('Items')+'<div id="rows"></div><button type="button" class="secondary" id="add">Add another item</button>':pair(must('item','Item',d.item),must('price','Item price (KSh)',d.price,'number','min="0.01" step="0.01"')))+
    heading('Loan terms')+pair(opt('weeks','Number of weeks',d.weeks,'number','min="1" step="1" max="'+setup.rules.max_weeks+'"'),must('weekly','Weekly payment (KSh)',d.weekly,'number','min="0.01" step="0.01"'))+
    '<div id="quote" class="quote"></div>'+dateField(d.date,'Order date')+area('note','Notes',d.note),pending?'Save changes':'Submit for approval');
  const host=$('rows');
  const choices=()=>[['','Select']].concat(items.filter(i=>i.branch===branch&&(i.stock>0||d.items?.some(x=>x.item===i.id))).map(i=>[i.id,i.name+' · '+money(i.price)+' · '+i.stock+' in stock']));
  let add;
  const fill=start=>{host.innerHTML='';add=rowEditor(host,x=>pair(cellSelect('item','Item',choices(),x.item||'','required'),cell('quantity','Quantity',x.quantity||1,'number','min="1" step="1" required')),start)};
  if(stock) {
    fill(d.items||[{}]);
    $('add').onclick=()=>add();
  }
  const price=()=>stock?rowValues(host).reduce((sum,x)=>sum+Number(items.find(i=>i.id===x.item)?.price||0)*Number(x.quantity||0),0):Number(form.elements.price.value);
  form.oninput=event=>preview(form,event,price());
  if(form.elements.team) form.elements.team.onchange=async e=>{
    try {
      branch=state.groups.find(g=>g.id===e.target.value)?.branch;
      if(stock) fill([{}]);
      const members=e.target.value?await desk('sheet',e.target.value):[];
      form.elements.client.innerHTML='<option value="">Select</option>'+members.map(m=>`<option value="${m.id}">${esc(m.name+' · '+m.reference+' · '+money(m.savings)+' saved')}</option>`).join('');
    } catch(error) {$('error').textContent=error.message}
  };
  if(pending) form.oninput();
  collect=data=>{if(stock) data.items=rowValues(host); if(person) data.client=person.id};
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
  const [result,extra]=await Promise.all([rpc('pv_view',{selected,search:query,page_no:offset}),
    searchOnly?setup:desk(selected?'member':'setup',selected).catch(error=>{
      if(error.code==='PGRST202'||/Unknown section|Could not find the function/.test(error.message)) return null;
      throw error;
    })]);
  if(request!==version) return;
  if(selected) {
    profile={...result,extra:extra||{guarantors:[],receipts:[]}};
    showProfile();
    return;
  }
  state=result;
  setup=extra;
  profile=null;
  if(searchOnly && $('results')) return showResults();
  renderNavigation();
  screen.oninput=null;
  if(setup&&page==='dashboard'&&state.staff.role==='officer'&&!state.groups.length) {
    screen.innerHTML='<h1>Dashboard</h1><div class="panel"><p>No groups are assigned to you yet. Ask your administrator to assign your groups.</p></div>';
    return;
  }
  if(!setup) {
    screen.innerHTML='<h1>Database update needed</h1><div class="panel"><p>Run 007_matching_forms.sql in the Planet Victory SQL Editor, then refresh.</p></div>';
    return;
  }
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
  const active=profile.loans.filter(l=>l.balance>0), extra=profile.extra;
  const total=active.reduce((sum,l)=>sum+l.balance,0);
  const group=state.groups.find(g=>g.id===c.team);
  screen.innerHTML=`${btn('page','← '+labels[page],page,'plain')}
    <div class="row"><div><h1>${esc(c.name)}</h1><small>${esc(c.reference)} · ${esc(group?.name)} · ${esc(c.phone)}${c.national_id?' · ID '+esc(c.national_id):''}</small></div>
    <div class="actions">${state.staff.role!=='assistant'?btn('client','Edit',c.id):''}${can('record_savings')||can('record_repayments')&&active.length?btn('entry','Record payment and savings','','primary'):''}${btn('charge','Charge')}${can('submit_orders')?btn('order','New order')+btn('loan','Loan for other item'):''}</div></div>
    ${cards([['Loan balance',money(total)],['Available savings',money(profile.savings)],['Excess credit',money(profile.excess)],['Charges paid',money(profile.charges)]])}
    ${c.active===false?'<p class="warning">This member is inactive.</p>':''}
    ${panel('Loans',profile.loans.map(l=>line(esc(l.item)+(l.legacy_ref?' · '+esc(l.legacy_ref):''),money(l.weekly)+' weekly · First due '+esc(l.first_due),`<div class="value">${money(l.balance)}<br><small class="${l.due?'warning':''}">${l.due?money(l.due)+' due':l.balance?'Up to date':'Paid'}</small></div>`)).join(''))}
    ${panel('Latest transactions',profile.entries.map(entry=>line(esc(entry.note),esc(entry.account)+' · '+dateLabel(entry.paid_on),`<span class="value">${entry.amount<0?'−':'+'}${money(Math.abs(entry.amount))}</span>`)).join(''))}
    ${panel('Recorded payments',extra.receipts.map(r=>line(kinds[r.kind]+' · '+money(r.details.amount),dateLabel(r.details.meeting||r.details.date||r.created_at)+' · '+esc(r.status)+' · By '+esc(r.submitted)+(r.details.note?' · '+esc(r.details.note):''),
      admin()&&r.status==='approved'&&r.reversible?btn('reverse','Reverse',r.id):'')).join(''))}
    ${panel('Member details',line('Personal',details(c.gender,c.date_of_birth&&'Born '+dateLabel(c.date_of_birth),c.email,c.address,c.town)||'—','')+line('Work',details(c.occupation,c.employer,c.income&&money(c.income)+' income')||'—','')+
      line('Registered',c.registered_on?dateLabel(c.registered_on):'—','')+extra.guarantors.map(g=>line('Guarantor · '+esc(g.name),details('ID '+g.national_id,g.phone,g.location,g.relationship),'')).join(''))}`;
}
function approvals() {
  screen.innerHTML='<h1>Pending approvals</h1>'+panel('Requests',state.requests.map(r=>{
    const d=r.details;
    const detail=r.kind==='loan'?`${esc(d.item)} · ${money(d.price)} · ${money(d.weekly)} weekly · ${d.weeks} weeks${d.note?'<br>'+esc(d.note):''}<br>Deposit ${money(d.deposit)} · Fee ${money(d.fee)} · Interest ${money(d.interest)}<br>Required savings ${money(d.required)} · Loan balance ${money(d.opening)}`:
      money(d.amount)+' · '+details(d.note||d.source,dateLabel(d.meeting||d.date||r.created_at));
    return line(esc(r.name)+' · '+kinds[r.kind],detail+'<br>Submitted by '+esc(r.submitted),admin()||r.kind==='loan'&&can('approve_orders')&&r.submitted_by!==state.staff.id?`<div class="actions">${r.kind==='loan'&&admin()?btn(d.items?'order':'loan','Edit',r.id):''}${btn('reject','Reject',r.id)}${btn('approve',r.kind==='loan'?'Issue loan':'Approve',r.id,'primary')}</div>`:'');
  }).join(''));
}
function groups() {
  screen.innerHTML=`<div class="row"><h1>Groups</h1>${state.staff.role!=='officer'?btn('group','New group','','primary'):''}</div>`+
    panel('Meeting days',state.groups.map(g=>line((g.number?g.number+'. ':'')+esc(g.name),[branchName(g.branch),days[g.weekday-1]+(g.meeting_time?' '+esc(g.meeting_time.slice(0,5)):''),details(g.location,'M-Pesa code '+g.code,'Officer '+(setup.officers.find(o=>o.id===g.officer)?.name||'not assigned'),g.chairman_name&&'Chairman '+g.chairman_name+' '+(g.chairman_phone||''),g.active===false&&'Inactive')].join(' · '),
      state.staff.role!=='officer'?btn('group','Edit',g.id):'')).join(''));
}
function administration() {
  screen.innerHTML='<h1>Staff & Permissions</h1>'+panel('Branches',state.branches.map(b=>line(esc(b.name),'','')).join('')+btn('branch','New branch'))+
    panel('Staff',state.employees.map(s=>line(esc(s.name),[roles[s.role],branchName(s.branch),esc(s.phone||''),s.active?'':'Access stopped'].filter(Boolean).join(' · '),btn('employee','Edit',s.id))).join('')+
      '<div class="actions">'+(available?btn('invite','Add employee','','primary'):'')+btn('staff','Link existing login')+'</div>')+
    panel('Existing loans',btn('import','Import opening balances'));
}
function showError(e){ status(e.message,true); }
function preview(container=form,event,itemPrice) {
  const r=setup.rules, input=name=>container.querySelector('[name='+name+']');
  const price=itemPrice??Number(input('price').value), rate=r.interest_rate/400;
  if(event?.target.name==='weeks'||(event?.target.name!=='weekly'&&event&&input('weeks').value&&input('weeks').dataset.lead)) {
    // Smallest weekly payment that finishes within the chosen weeks.
    const weeks=Number(input('weeks').value);
    input('weeks').dataset.lead='1';
    if(price>0&&weeks>0) {
      const parts=rate?(Math.sqrt(1+4*rate*weeks)-1)/(2*rate):weeks;
      input('weekly').value=Math.ceil(price/parts-1e-9);
    }
  }
  const weekly=Number(input('weekly').value);
  if(!(price>0&&weekly>0)) return $('quote').textContent=price>0?'Item price '+money(price):'';
  const round=n=>Math.round((n+Number.EPSILON)*100)/100;
  const deposit=round(price*r.deposit_rate/100), fee=round(price*r.fee_rate/100), interest=round(price*rate*(price/weekly));
  const required=deposit+fee, weeks=Math.ceil((price+interest)/weekly);
  if(event?.target.name==='weekly') {input('weeks').value=weeks;delete input('weeks').dataset.lead}
  $('quote').innerHTML=`Item price ${money(price)} · ${weeks} weeks<br>Deposit ${money(deposit)} · Fee ${money(fee)}<br>Interest ${money(interest)} · Balance ${money(price+interest-deposit)}<br>Required savings ${money(required)}`+
    (weeks>r.max_weeks?'<br>Increase the weekly payment to fit the '+r.max_weeks+'-week maximum.':'')+
    (container===form&&profile&&profile.savings<required?`<br>Shortfall ${money(required-profile.savings)}. Approval will wait for sufficient savings.`:'');
}
function edit(action,id) {
  const branch=select('branch','Branch',state.branches.map(b=>[b.id,b.name]));
  const fields={
    branch:field('name','Branch name'),
    staff:field('name','Employee name')+field('email','Existing login email','email')+select('role','Role',[['officer','Loan officer'],['assistant','Office assistant']])+branch,
    import:'<label>Paste rows from Excel, without headings<textarea required name="rows" rows="6"></textarea></label><p class="muted">Loan reference, client reference, item, balance, weekly payment, arrears, next due date (YYYY-MM-DD). Use tab-separated columns.</p>',
    approve:'<p>Confirm this approval and post the entries to the client account.</p>',
    reject:'<p>Reject this request?</p>'
  };
  fields.invite=fields.staff.replace('Existing login email','Employee email')+'<p class="muted">Share the invitation link with this employee. It expires in 48 hours.</p>';
  const title=({staff:'Link existing login',invite:'Add employee',branch:'New branch',import:'Import existing loans',approve:'Confirm approval',reject:'Reject request'})[action];
  show(action,id,title,fields[action],({approve:'Confirm approval',reject:'Reject',import:'Review import'})[action]||'Save');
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
  if(['entry','charge'].includes(action)) data.client=profile.client.id;
  collect?.(data);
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
    else if(accountActions.includes(action)) await rpc('pv_action',{action,payload:data,token});
    else await rpc('pv_save',{operation:operationNames[action]||action,data,token});
    dialog.close();
    const waits=!id&&(['order','loan'].includes(action)||!admin()&&['entry','charge'].includes(action));
    status(waits?(admin()?'Order saved. Open Approvals to issue the loan.':'Submitted for approval.'):['entry','charge','allocate'].includes(action)?'Posted to the member account.':'Saved successfully.');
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
    } else if(action==='match') await matchForm(action,id);
    else if(forms.includes(action)) await openForm(action,id);
    else edit(action,id);
  } catch(e) {showError(e)}
});
const invitation=location.hash.match(/^#invite=([a-f0-9-]{36})$/i);
if(signedIn()) refresh().catch(e=>{login();showError(e)});
else if(invitation) inviteLogin(invitation[1]);
else login();
