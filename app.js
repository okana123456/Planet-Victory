import {rpc, signIn, signOut, signedIn, demo, registerBusiness, acceptInvitation, requestReset, recoveryAccount, changePassword} from './connection.js';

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
const cleanName=value=>String(value??'').replace(/\s+/gu,' ').trim();
const nameKey=value=>cleanName(value).replaceAll(' ','').toLowerCase();
const details = (...parts) => parts.filter(Boolean).map(esc).join(' · ');
const amount = (name,label) => field(name,label,'number','min="0.01" step="0.01"');
const select = (name,label,options) => `<label>${label}<select name="${name}" required><option value="">Select</option>${options.map(([id,text])=>`<option value="${esc(id)}">${esc(text)}</option>`).join('')}</select></label>`;
let state, profile, setup, page='dashboard', version=0, busy=false;
const admin = () => state.staff.role==='admin';
const can = flag => admin()||Boolean(setup?.can[flag]);
const branchName = id => esc(state.branches.find(b=>b.id===id)?.name);
function status(message='',bad=false) {
  $('status').textContent=message;
  $('status').className=bad?'bad':'';
}
// Keep only unconfirmed submissions, scoped to the signed-in business and employee.
const queuePrefix=()=>state?.staff.id?'pv:pending:'+state.staff.business+':'+state.staff.id+':':'';
const queued=()=>{
  const prefix=queuePrefix();
  if(!prefix) return [];
  return Object.keys(localStorage).filter(key=>key.startsWith(prefix))
    .map(key=>({key,...JSON.parse(localStorage.getItem(key))}));
};
const pendingMessage='Checking whether this was saved. Your phone will retry automatically when connected.';
function renderPending() {
  const panel=$('pending');
  panel.hidden=true;
  panel.replaceChildren();
  if(!queuePrefix()) return;
  const items=queued();
  if(!items.length) return;
  panel.hidden=false;
  panel.innerHTML=items.map(item=>line(esc(item.label),
    item.error?esc(item.error):navigator.onLine?pendingMessage:'Waiting for a connection. Saved on this device.',
    item.error?btn('acknowledge','Dismiss',item.args.token):btn('retry','Check now'))).join('');
}
async function submitQueued(method,args,label) {
  const prefix=queuePrefix();
  if(!prefix) throw Error('Sign in again before saving.');
  const key=prefix+args.token;
  const item={method,args,label};
  if(queued().some(x=>!x.error)) throw Error('A previous save is still being checked. Wait for confirmation before entering it again.');
  try {localStorage.setItem(key,JSON.stringify(item))}
  catch {throw Error('This device could not store the submission. Free up space or allow site storage and try again.')}
  try {
    await rpc(method,args);
    localStorage.removeItem(key);
    return true;
  } catch(error) {
    if(error.rejected) {
      localStorage.removeItem(key);
      throw error;
    }
    renderPending();
    return false;
  }
}
let checking=false;
async function recoverSaves() {
  if(checking||busy||!queuePrefix()||!navigator.onLine) return;
  const prefix=queuePrefix();
  const items=queued().filter(item=>!item.error);
  if(!items.length) return;
  checking=true;
  let saved=0;
  try {
    for(const item of items) {
      if(prefix!==queuePrefix()||!localStorage.getItem(item.key)) break;
      try {
        const confirmed=await rpc('pv_receipt',{token:item.args.token});
        if(prefix!==queuePrefix()||!localStorage.getItem(item.key)) break;
        if(!confirmed) await rpc(item.method,item.args);
        localStorage.removeItem(item.key);
        saved++;
      } catch(error) {
        if(!error.rejected) break;
        // A definitive refusal can follow a retry from a second tab. Check the receipt again.
        if(await rpc('pv_receipt',{token:item.args.token})) {
          localStorage.removeItem(item.key);
          saved++;
        } else if(localStorage.getItem(item.key)) {
          localStorage.setItem(item.key,JSON.stringify({...item,error:'Save refused. '+error.message}));
        }
      }
    }
    if(saved&&prefix===queuePrefix()) {
      status(saved===1?'Saved successfully.':saved+' submissions saved.');
      if(!dialog.open) await refresh(profile?.client.id);
    }
  } finally {
    checking=false;
    renderPending();
  }
}
function checkSaves() {
  if(queuePrefix()) recoverSaves().catch(showError);
}
window.addEventListener('online',checkSaves);
window.addEventListener('storage',event=>{if(queuePrefix()&&event.key?.startsWith(queuePrefix())) renderPending()});
document.addEventListener('visibilitychange',()=>{if(!document.hidden) checkSaves()});
setInterval(checkSaves,15000);

const matchIds=matches=>matches.map(x=>x.id).sort();
function matchReview(matches,field) {
  if(!matches.length) return '';
  const rows=matches.map(x=>line(esc(x.item||'Account entry')+' · '+money(x.amount),
    details(x.status==='pending'?'Waiting for approval':x.status==='active'?'Active loan':'Posted',dateLabel(x.day),x.reference,x.submitted),'')).join('');
  return '<div class="quote"><strong class="warning">Possible duplicate</strong>'+rows+
    (admin()?must(field,'Why is this a separate transaction?'):'<p>Ask the super admin to review these records.</p>')+'</div>';
}
let reviewed=[];
async function reviewMember(data) {
  const matches=await rpc('pv_review',{member:{name:data.name,phone:data.phone,team:data.team,national_id:data.national_id}});
  const ids=matchIds(matches);
  if(!ids.length) return true;
  const exact=matches.some(x=>x.same_id);
  if(!exact&&$('memberMatches')&&JSON.stringify(ids)===JSON.stringify(reviewed)) {
    data.reviewed=ids;
    return true;
  }
  reviewed=ids;
  $('memberMatches')?.remove();
  const rows=matches.map(x=>line(esc(x.name),details(x.reference,x.team,x.active?'Active':'Inactive',
    x.same_id?'Same national ID':x.same_phone?'Same phone':'Same name'),btn('existing_member','Open member',x.id))).join('');
  const needsReason=matches.some(x=>x.same_phone&&x.same_name)&&!data.national_id;
  const note=exact?'This ID is already registered. Open the existing member.':
    'Check these members. If this is a different person, confirm below.';
  $('fields').insertAdjacentHTML('beforeend','<div id="memberMatches" class="quote"><strong class="warning">'+note+'</strong>'+rows+
    (exact?'':needsReason?must('duplicate_reason','Why is this a different member?'):tick('distinct','I checked these are different people',false,'required'))+'</div>');
  $('memberMatches').scrollIntoView({block:'nearest'});
  return false;
}
async function reviewImports(rows) {
  const matches=await rpc('pv_review',{imports:rows});
  return matches.map((list,i)=>{
    if(list.length) rows[i].reviewed=matchIds(list);
    return matchReview(list,'reason_'+i);
  });
}

const marketingActions=['agent','marketing_rates','promotion','credit_agent','mark_paid','correct_activity'];
const staffActions=['delete_staff','edit_invite','delete_invite'];
const operations = [
  ['Dashboard','dashboard'],['Approvals','approvals'],['Groups','groups'],['Members','members'],['Deposits','sheet'],
  ['Savings','savings'],['Repayments','repayments'],['Active Loans','loans'],['Due & Arrears','arrears'],
  ['Loan Calculator','calculator'],['Inventory','inventory',['submit_orders','manage_inventory','manage_suppliers']],['Suppliers','suppliers','manage_suppliers'],
  ['Purchases','purchase','manage_suppliers'],['Loans','orders','submit_orders'],['Remittances','remittance'],['M-Pesa Payments','mpesa'],
  ['Expenses','expense','view_reports'],['Accounting','accounting','admin'],['Reports','reports','view_reports'],
  ['Excess & Charges','excess'],['Marketers / Agents','marketing','record_marketing']
];
const administrationPages = [['Staff & Permissions','staff'],['Settings','settings'],['Audit Log','audit']];
const labels = Object.fromEntries([...operations,...administrationPages].map(([name,id])=>[id,name]));
let sectionData, sheetGroup='', waiting=0, profileTab='overview';
const desk=(section,team_id=null,page_no=0,term='')=>rpc('pv_desk',{section,team_id,page_no,term});
const officeActions=['match','invite'];
const accountActions=['branch','staff','import'];
const forms=[...marketingActions,...staffActions,'transfer','exit_member','delete_group','delete_member','group','client','item','vendor','purchase','expense','remittance','mpesa','settings','order','loan','entry','charge','reverse','allocate','employee'];
const tableActions=['approve_many','confirm','decline','import_items','restock','delete_item','delete_vendor','delete_expense'];
const operationNames={client:'member',loan:'order',employee:'staff'};
const permissions={record_marketing:'Record marketing activity and referrals',record_savings:'Record savings',record_repayments:'Record loan repayments',submit_orders:'Submit loan applications',view_reports:'View expenses and reports',manage_inventory:'Manage inventory',manage_suppliers:'Manage suppliers and purchases'};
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
function renderNavigation() {
  document.body.classList.add('workspace');
  const links=items=>items.filter(([, ,restricted])=>!restricted||[].concat(restricted).some(can)).map(([name,id])=>
    `<button data-do="page" data-id="${id}" ${page===id?'aria-current="page"':''}><span class="nav-symbol" aria-hidden="true">${icons[id]}</span>${name}${id==='approvals'?' ('+waiting+')':''}</button>`).join('');
  $('nav').innerHTML='<div class="nav-title">Operations</div>'+links(operations)+(admin()?'<div class="nav-title">Administration</div>'+links(administrationPages):'');
  $('identity').innerHTML=`<div><strong>${esc(state.business)}</strong><small>${esc(state.staff.name)} · ${roles[state.staff.role]}${demo?' · Sample data':''}</small></div>`+
    btn('reload','Refresh','','plain')+(demo?'':btn('logout','Sign out','','plain'));
}
const icons={marketing:'★',dashboard:'▦',groups:'♧',members:'◎',sheet:'▤',savings:'◫',repayments:'↗',loans:'▣',arrears:'◷',calculator:'⊞',inventory:'◇',suppliers:'◈',purchase:'↓',orders:'☷',remittance:'⇄',mpesa:'▱',expense:'↙',accounting:'≡',reports:'▥',excess:'±',approvals:'✓',staff:'⚿',settings:'⚙',audit:'◴'};
// ---- Tables: every tab shares one layout with filters, totals and Excel export. ----
const list=(section,f={})=>rpc('pv_list',{section,f});
const badge=(text,kind='grey')=>`<span class="badge ${kind}">${esc(text)}</span>`;
const small=text=>text?'<small>'+text+'</small>':'';
const who=r=>'<strong>'+esc(r.name)+'</strong>'+small(details(r.reference,r.phone));
const col=(label,cell,kind='')=>({label,cell,kind});
const cash$=(label,key)=>col(label,r=>money(r[key]||0),'num');
const table=(columns,rows,empty='No records found.')=>`<table><thead><tr>${columns.map(c=>`<th class="${c.kind}">${c.label}</th>`).join('')}</tr></thead><tbody>${
  rows.map(r=>'<tr>'+columns.map(c=>`<td class="${c.kind}">${c.cell(r)}</td>`).join('')+'</tr>').join('')||`<tr><td colspan="${columns.length}" class="muted">${empty}</td></tr>`}</tbody></table>`;
const acts=(...buttons)=>'<div class="actions">'+buttons.filter(Boolean).join('')+'</div>';
const statusBadge=s=>badge({pending:'Waiting for approval',approved:'Approved',rejected:'Rejected',reversed:'Reversed',confirmed:'Confirmed'}[s]||s,{pending:'amber',approved:'green',confirmed:'green',rejected:'red',reversed:'red'}[s]);
const periods=[['today','Today'],['yesterday','Yesterday'],['week','Last 7 days'],['month','This month'],['last','Last month'],['quarter','Last 3 months'],['','All time'],['custom','Custom']];
const filters={};
const filter=()=>filters[page]??={period:tables[page]&&'period' in tables[page]?tables[page].period||'':'month',status:tables[page]?.tabs?.[0][0]??'',page:0};
function range(f) {
  const at=(back,months=0,first=false)=>{const d=new Date(state.today+'T12:00:00Z');if(first)d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()-months);d.setUTCDate(d.getUTCDate()-back);return d.toISOString().slice(0,10)};
  return {today:[state.today,state.today],yesterday:[at(1),at(1)],week:[at(6),state.today],month:[at(0,0,true),state.today],last:[at(0,1,true),at(1,0,true)],
    quarter:[at(0,3),state.today],custom:[f.from,f.to]}[f.period]||['',''];
}
const query$=(f=filter())=>{const [from,to]=range(f);return {from,to,group:f.group,officer:f.officer,status:f.status,search:cleanName(f.search),page:f.page}};
const periodBar=f=>`<div class="chips">${periods.map(([id,name])=>`<button type="button" class="${(f.period||'')===id?'on':''}" data-do="period" data-id="${id}">${name}</button>`).join('')}${
  f.period==='custom'?`<input type="date" id="from" aria-label="From date" value="${esc(f.from)}" max="${state.today}"><input type="date" id="to" aria-label="To date" value="${esc(f.to)}" max="${state.today}">`:''}</div>`;
const manyBranches=()=>admin()&&state.branches.length>1;
const branchCol=()=>manyBranches()?[col('Branch',r=>esc(r.branch_name))]:[];
const margin=r=>r.cost==null||!r.price?'—':Math.round((r.price-r.cost)/r.price*1000)/10+'%';
const officerCol=col('Officer',r=>r.officer?esc(r.officer):'<span class="warning">Not assigned</span>');
const lineSales=r=>(r.lines||[]).reduce((sum,l)=>sum+l.quantity*l.price,0);
const buckets={arrears:['In arrears','red'],today:['Due today','amber'],week:['Due soon','green'],track:['On track','green'],completed:['Paid','grey']};
const loanColumns=()=>[col('Member',who),col('Group',r=>esc(r.team)),...(state.staff.role==='officer'?[]:[officerCol]),col('Item',r=>esc(r.item)+small(details(r.loan_number,r.terms?.purpose,r.marketer)))];
const waitingKinds={saving:'Savings',payment:'Loan repayment',loan:'Loan order',charge:'Other charge',remittance:'Remittance'};
const canDecide=()=>admin();
const creditButton=r=>admin()&&setup.agents?.length&&!r.marketer&&!r.legacy_ref?btn('credit_agent','Credit marketer',r.id):'';
const tables={
  approvals:{title:'Approvals',about:()=>admin()?'Everything waiting for your decision, in one place.':'Entries waiting for approval.',period:'',who:'recorder',group:true,size:50,empty:'Nothing is waiting for approval.',
    tabs:[['all','All'],['saving','Savings'],['payment','Repayments'],['loan','Loan orders'],['charge','Charges'],['remittance','Remittances']],
    summary:d=>d.total+' waiting · '+money(d.amount),
    columns:()=>[...(admin()?[col('<input type="checkbox" id="pickall" aria-label="Select all">',r=>['saving','payment','charge'].includes(r.kind)?`<input type="checkbox" data-pick="${r.id}" aria-label="Select ${esc(r.name)}">`:'')]:[]),
      col('Date',r=>dateLabel(r.day)),col('Type',r=>badge(waitingKinds[r.kind],{loan:'blue',remittance:'amber'}[r.kind]||'green')),
      col('For',r=>'<strong>'+esc(r.name)+'</strong>'+small(details(r.reference,r.kind==='remittance'?'':r.team))),
      col('Details',r=>{
        const d=r.details;
        if(r.kind==='loan') return esc(d.item)+(d.possible_duplicate?badge('Possible duplicate','amber'):'')+small(money(d.weekly)+' weekly · '+d.weeks+' weeks · Loan balance '+money(d.opening))+small('Needs '+money(d.required)+' savings · Has <span class="'+(r.savings<d.required?'warning':'credit')+'">'+money(r.savings)+'</span>')+small(esc(d.note||''));
        if(r.kind==='remittance') return r.expected==null?'':'Expected '+money(r.expected)+' '+(Number(r.amount)===Number(r.expected)?badge('Matches','green'):badge('Differs by '+money(Math.abs(r.amount-r.expected)),'red'))+small(esc(d.note||''));
        return (d.possible_duplicate?badge('Possible duplicate','amber'):'')+esc({payment:r.loan_item||'Loan',charge:d.note,saving:{shop:'Shop deposit',mpesa:'M-Pesa'}[d.source]||'Meeting savings'}[r.kind])+(r.kind==='charge'?'':small(esc(d.note||'')));
      }),
      cash$('Amount','amount'),col('Submitted by',r=>esc(r.submitted)),
      col('',r=>!canDecide(r)?badge('Waiting','amber'):r.kind==='remittance'?acts(btn('decline','Reject',r.id),btn('confirm','Confirm received',r.id,'primary')):
        acts(r.kind==='loan'&&admin()?btn(r.details.items?'order':'loan','Edit',r.id):'',btn('reject','Reject',r.id),btn('approve',r.kind==='loan'?'Issue loan':'Approve',r.id,'primary')))],
    buttons:()=>admin()?btn('approve_many','Approve selected','','primary'):''},
  groups:{title:'Groups',about:()=>state.staff.role==='officer'?'Groups assigned to you.':'All groups, by meeting day.',period:null,officer:true,
    tabs:[['active','Active'],['inactive','Inactive'],['all','All']],summary:d=>d.total+' groups · '+money(d.amount)+' savings',
    buttons:()=>state.staff.role!=='officer'?btn('group','New group','','primary'):'',
    columns:()=>[col('Group no',r=>r.number??r.code),col('Name',r=>'<strong>'+esc(r.name)+'</strong>'+small(details(r.location,r.marketer))),...branchCol(),col('M-Pesa code',r=>'<code>'+esc(r.code)+'</code>'),col('Meeting day',r=>days[r.weekday-1]+small(r.meeting_time?esc(r.meeting_time.slice(0,5)):'')),
      ...['chairman','secretary','treasurer'].map(k=>col(k[0].toUpperCase()+k.slice(1),r=>esc(r[k+'_name']||'—')+small(esc(r[k+'_phone']||'')))),
      col('Officer',r=>r.officer_name?esc(r.officer_name):'<span class="warning">Not assigned</span>'),col('Members',r=>r.members,'num'),cash$('Savings','savings'),
      col('',r=>acts(btn('group_members','Members',r.id),btn('collect','Collect',r.id),state.staff.role!=='officer'?btn('group','Edit',r.id):'',admin()?btn('delete_group','Delete group',r.id):'',creditButton(r)))],
    sheet:r=>({Number:r.number,Group:r.name,Code:r.code,Day:days[r.weekday-1],Chairman:r.chairman_name,'Chairman phone':r.chairman_phone,Secretary:r.secretary_name,Treasurer:r.treasurer_name,Officer:r.officer_name,Members:r.members,Savings:r.savings})},
  members:{title:'Members',about:()=>'Search by name, ID number, phone or reference.',period:null,group:true,officer:true,
    tabs:[['active','Active'],['inactive','Inactive'],['all','All']],summary:d=>d.total+' members · '+money(d.amount)+' savings · '+money(d.balance)+' loans',
    buttons:()=>oldLoanButton()+(state.staff.role!=='assistant'?btn('client','Register member','','primary'):''),
    columns:()=>[col('Name',r=>esc(r.name)+small(details(r.phone,r.marketer))),col('Member no',r=>esc(r.reference)),col('ID number',r=>esc(r.national_id||'—')),col('Group',r=>esc(r.team)),cash$('Savings','savings'),
      col('Eligibility',r=>badge(r.standing,{Eligible:'green','In arrears':'red'}[r.standing]||'grey')),col('Loan balance',r=>r.balance>0?'<strong>'+money(r.balance)+'</strong>'+small(esc(r.items)):'—','num'),
      col('',r=>acts(btn('profile','View account',r.id),creditButton(r)))],
    sheet:r=>({Name:r.name,Reference:r.reference,ID:r.national_id,Phone:r.phone,Group:r.team,Savings:r.savings,'Loan balance':r.balance,Due:r.due,Status:r.standing})},
  savings:{title:'Savings Ledger',group:true,who:'recorder',tabs:[['all','All'],['approved','Approved'],['pending','Waiting'],['reversed','Reversed'],['rejected','Rejected']],
    summary:d=>d.total+' entries · '+money(d.amount)+' approved'+(d.waiting?' · '+money(d.waiting)+' waiting':''),buttons:()=>btn('page','Deposits','sheet')+btn('page','Find member','members'),
    columns:()=>[col('Date',r=>dateLabel(r.day)),col('Member',who),col('Group',r=>esc(r.team)),cash$('Amount','amount'),col('Source',r=>({shop:'Shop deposit',mpesa:'M-Pesa'}[r.source]||'Meeting')+small(details(r.ref,r.note))),
      col('Status',r=>statusBadge(r.status)),col('Recorded by',r=>esc(r.recorded_by)),col('',r=>acts(btn('profile','View account',r.client),admin()&&r.status==='approved'?btn('reverse','Reverse',r.id):''))],
    sheet:r=>({Date:r.day,Member:r.name,Reference:r.reference,Group:r.team,Amount:r.amount,Source:{shop:'Shop deposit',mpesa:'M-Pesa'}[r.source]||'Meeting',Status:r.status,Note:r.note,'Recorded by':r.recorded_by})},
  loans:{title:'Active Loans',period:'',group:true,officer:true,tabs:[['active','Active'],['completed','Completed'],['all','All']],
    buttons:oldLoanButton,
    summary:d=>d.total+' loans · '+money(d.amount)+' balance · '+money(d.due)+' due',
    columns:()=>[...loanColumns(),col('Principal',r=>r.price==null?'—':money(r.price),'num'),col('Processing fee',r=>r.terms?money(r.terms.fee):'—','num'),col('Interest',r=>r.interest==null?'—':money(r.interest),'num'),cash$('Weekly','weekly'),cash$('Total outstanding','opening'),
      col('Paid',r=>money(r.paid)+`<div class="bar"><i style="width:${Math.min(100,Math.round(r.paid/r.opening*100))}%"></i></div>`,'num'),cash$('Remaining balance','balance'),cash$('Excess credit','credit'),
      col('Due',r=>r.due>0?'<strong class="warning">'+money(r.due)+'</strong>':'—','num'),col('Issued',r=>dateLabel(r.issued)),
      col('',r=>acts(btn('profile','View account',r.client),btn('schedule','Schedule',r.id),creditButton(r),r.due>0?btn('letter','Demand letter',r.id):''))],
    sheet:r=>({Member:r.name,Phone:r.phone,Group:r.team,Officer:r.officer,Item:r.item,'Loan no':r.loan_number,Purpose:r.terms?.purpose,Principal:r.price,'Processing fee':r.terms?.fee,Interest:r.interest,Weekly:r.weekly,'Total outstanding':r.opening,Paid:r.paid,Balance:r.balance,'Excess credit':r.credit,Due:r.due,Issued:r.issued,'Next due':r.balance>0?r.next_due:''})},
  arrears:{title:'Due & Arrears',about:()=>'Missed payments and coming collections.',period:'',periodLabel:'Loan issued',group:true,officer:true,
    tabs:[['arrears','In arrears'],['today','Due today'],['week','Due next 7 days'],['all','All active']],summary:d=>d.total+' loans · '+money(d.due)+' due · '+money(d.amount)+' balance',
    buttons:()=>btn('page','Deposits','sheet'),empty:'No loans here.',
    columns:()=>[...loanColumns(),col('Due now',r=>r.due>0?'<strong class="warning">'+money(r.due)+'</strong>':'—','num'),cash$('Weekly','weekly'),cash$('Balance','balance'),col('Next due',r=>dateLabel(r.next_due)),
      col('Status',r=>badge(...buckets[r.bucket])),col('',r=>acts(btn('profile','View account',r.client),r.due>0?btn('letter','Demand letter',r.id):''))],
    sheet:r=>({Member:r.name,Phone:r.phone,Group:r.team,Officer:r.officer,Item:r.item,'Due now':r.due,Weekly:r.weekly,Balance:r.balance,'Next due':r.next_due,Status:buckets[r.bucket][0]})},
  inventory:{title:'Inventory',about:()=>can('manage_inventory')?'Add items one at a time, or import many from Excel.':'Check what is in stock before placing an order.',period:null,
    tabs:[['all','All'],['in','In stock'],['low','Low stock'],['out','Out of stock']],
    summary:d=>d.total+' items · '+d.units+' units · '+money(d.amount)+' at loan price'+(d.cost==null?'':' · '+money(d.cost)+' at cost'),empty:'No items yet. Add one, or import a list from Excel.',
    buttons:()=>can('manage_inventory')?btn('template','Download template')+btn('import_file','Import from Excel')+btn('item','Add item','','primary'):'',
    columns:()=>{
      const manage=can('manage_inventory'),costs=manage||can('manage_suppliers');
      return [col('Item',r=>'<strong>'+esc(r.name)+'</strong>'),col('Status',r=>r.stock===0?badge('Out of stock','red'):r.stock<=r.reorder_level?badge('Low stock','amber'):badge('In stock','green')),col('Category',r=>esc(r.category||'—')),...branchCol(),col('Qty',r=>r.stock,'num'),...(costs?[col('Cost/unit',r=>r.cost==null?'—':money(r.cost),'num')]:[]),cash$('Loan price/unit','price'),
        ...(costs?[col('Total cost',r=>r.cost==null?'—':money(r.cost*r.stock),'num'),col('Total loan value',r=>money(r.price*r.stock),'num'),col('Margin',margin,'num')]:[]),
        ...(manage?[col('',r=>acts(btn('restock','Restock',r.id),btn('item','Edit',r.id),btn('delete_item','Delete',r.id)))]:[])];
    },
    sheet:r=>({name:r.name,category:r.category,stock:r.stock,...(r.cost==null?{}:{buying_price:r.cost}),loan_price:r.price,reorder_level:r.reorder_level})},
  suppliers:{title:'Suppliers',period:null,summary:d=>d.total+' suppliers',buttons:()=>btn('vendor','Add supplier','','primary'),empty:'No suppliers yet.',
    columns:()=>[col('Name',r=>'<strong>'+esc(r.name)+'</strong>'+small(esc(r.notes||''))),...branchCol(),...[['Contact person','contact_person'],['Phone','phone'],['Email','email'],['Location','location'],['Items supplied','supplies']].map(([l,k])=>col(l,r=>esc(r[k]||'—'))),
      col('',r=>acts(btn('vendor','Edit',r.id),btn('delete_vendor','Delete',r.id)))],
    sheet:r=>({Name:r.name,'Contact person':r.contact_person,Phone:r.phone,Email:r.email,Location:r.location,'Items supplied':r.supplies})},
  purchase:{title:'Purchases',about:()=>'Stock received, its cost and the profit expected at current loan prices.',buttons:()=>btn('purchase','New purchase','','primary'),empty:'No purchases in this period.',
    cards:d=>[['Purchase cost',money(d.amount)],['Units received',d.units],['Expected sales value',money(d.sales)],['Expected product profit',money(d.sales-d.amount)]],summary:d=>d.total+' purchases',
    columns:()=>[col('Date',r=>dateLabel(r.on_date)),col('Supplier',r=>esc(r.supplier||'—')),...branchCol(),col('Invoice',r=>esc(r.invoice||'—')),col('Items',r=>esc(r.description)),col('Units',r=>r.quantity,'num'),cash$('Total cost','amount'),
      col('Expected sales',r=>money(lineSales(r)),'num'),col('Expected profit',r=>money(lineSales(r)-r.amount),'num'),col('Received by',r=>esc(r.recorded_by)),col('',r=>btn('purchase_detail','View',r.id))],
    sheet:r=>({Date:r.on_date,Supplier:r.supplier,Invoice:r.invoice,Items:r.description,Units:r.quantity,'Total cost':r.amount,'Expected sales':lineSales(r),'Expected profit':lineSales(r)-r.amount,'Received by':r.recorded_by})},
  orders:{title:'Loans',about:()=>'Select a group and applicant. The super admin issues loans under Approvals.',group:true,who:'recorder',period:'',tabs:[['pending','Waiting'],['approved','Issued'],['rejected','Rejected'],['all','All']],
    summary:d=>d.total+' applications · '+money(d.amount),buttons:()=>can('submit_orders')?btn('loan','Apply for loan','','primary')+btn('order','From inventory'):'',empty:'No applications here.',
    columns:()=>[col('Date',r=>dateLabel(r.day)),col('Member',who),col('Group',r=>esc(r.team)),col('Item',r=>esc(r.details.item)+small(details(r.details.purpose,r.details.note))),col('Loan no',r=>esc(r.loan_number||'—')),cash$('Principal','amount'),
      col('Processing fee',r=>money(r.details.fee),'num'),col('Interest',r=>money(r.details.interest)+small(r.details.monthly_rate!=null?r.details.monthly_rate+'% monthly':''),'num'),
      col('Weekly',r=>money(r.details.weekly)+small(r.details.weeks+' weeks'),'num'),col('Total outstanding',r=>money(r.details.opening),'num'),cash$('Total paid','paid'),cash$('Remaining balance','balance'),col('Status',r=>r.status==='approved'?badge('Issued','green'):statusBadge(r.status)),col('Recorded by',r=>esc(r.recorded_by)),
      col('',r=>acts(r.status==='pending'&&admin()?btn(r.details.items?'order':'loan','Edit',r.id):'',btn('profile','View account',r.client)))],
    sheet:r=>({Date:r.day,Group:r.team,'Client name':r.name,'Member no':r.reference,Phone:r.phone,Product:r.details.item,Purpose:r.details.purpose,Principal:r.amount,'Processing fee':r.details.fee,'Monthly rate':r.details.monthly_rate,Interest:r.details.interest,Weekly:r.details.weekly,'Loan term':r.details.weeks,Sign:r.details.signature,'Loan no':r.loan_number,'Total outstanding':r.details.opening,'Total paid':r.paid,'Remaining balance':r.balance,Status:r.status,'Recorded by':r.recorded_by})},
  remittance:{title:'Remittances',about:()=>admin()?'Confirm new remittances under Approvals.':'After the meeting, record the amount the chairman sent to the Paybill. The admin then confirms it.',group:true,who:'recorder',
    tabs:[['all','All'],['pending','Waiting'],['confirmed','Confirmed'],['rejected','Rejected']],summary:d=>d.total+' remittances · '+money(d.amount),buttons:()=>btn('remittance','Record remittance','','primary'),
    columns:()=>[col('Meeting date',r=>dateLabel(r.on_date)),col('Group',r=>esc(r.team_name)+small('Code '+esc(r.code))),col('M-Pesa code',r=>'<code>'+esc(r.description)+'</code>'),col('Expected',r=>r.expected==null?'—':money(r.expected),'num'),cash$('Received','amount'),
      col('Check',r=>r.expected==null?'—':Number(r.expected)===Number(r.amount)?badge('Matches','green'):badge('Differs by '+money(Math.abs(r.amount-r.expected)),'red')),
      col('Status',r=>statusBadge(r.status)+small(details(r.reason,r.matched_ref&&'Receipt '+r.matched_ref))),col('Recorded by',r=>esc(r.recorded_by)),
      ...(admin()?[col('',r=>r.status==='confirmed'&&!r.matched_ref?btn('match','Link receipt',r.id):'')]:[])],
    sheet:r=>({Date:r.on_date,Group:r.team_name,'M-Pesa code':r.description,Expected:r.expected,Received:r.amount,Status:r.status,'Recorded by':r.recorded_by})},
  mpesa:{title:'M-Pesa Payments',about:()=>'Receipts recorded by hand.',group:true,tabs:[['all','All'],['open','Not yet used'],['used','Used']],summary:d=>d.total+' receipts · '+money(d.amount),
    buttons:()=>admin()?btn('mpesa','Record payment','','primary'):'',
    columns:()=>[col('Date',r=>dateLabel(r.on_date)),col('Receipt',r=>'<code>'+esc(r.ref)+'</code>'+small(esc(r.notes||''))),col('Group',r=>esc(r.team_name)+small('Code '+esc(r.code))),cash$('Amount','amount'),
      col('Used for',r=>r.allocated_name?'Member · '+esc(r.allocated_name):r.matched_ref?'Remittance · '+esc(r.matched_ref):badge('Not yet used','amber')),col('Recorded by',r=>esc(r.recorded_by)),
      ...(admin()?[col('',r=>!r.allocated_name&&!r.matched_ref?btn('allocate','Post to member',r.id):'')]:[])],
    sheet:r=>({Date:r.on_date,Receipt:r.ref,Group:r.team_name,Amount:r.amount,'Used for':r.allocated_name||r.matched_ref||'','Recorded by':r.recorded_by})},
  expense:{title:'Expenses',who:'recorder',tabs:[['all','All'],...expenseCategories.map(c=>[c,c])],summary:d=>d.total+' expenses · Total '+money(d.amount),buttons:()=>admin()?btn('expense','Record expense','','primary'):'',empty:'No expenses in this period.',
    columns:()=>[col('Date',r=>dateLabel(r.on_date)),col('Category',r=>badge(r.category||'Other','blue')),col('Description',r=>esc(r.description)),...branchCol(),cash$('Amount','amount'),col('Recorded by',r=>esc(r.recorded_by)),
      ...(admin()?[col('',r=>acts(btn('expense','Edit',r.id),btn('delete_expense','Delete',r.id)))]:[])],
    sheet:r=>({Date:r.on_date,Category:r.category,Description:r.description,Amount:r.amount,'Recorded by':r.recorded_by})},
  excess:{title:'Excess & Charges',group:true,officer:true,section:f=>f.status,tabs:[['excess','Excess credit'],['charges','Charges']],summary:d=>d.total+' entries · '+money(d.amount),
    columns:()=>[col('Date',r=>dateLabel(r.day)),col('Member',who),col('Group',r=>esc(r.team)),col('Description',r=>esc(r.note)),cash$('Amount','amount'),col('Recorded by',r=>esc(r.recorded_by||'System')),col('',r=>btn('profile','View account',r.client))],
    sheet:r=>({Date:r.day,Member:r.name,Group:r.team,Description:r.note,Amount:r.amount,'Recorded by':r.recorded_by})},
  audit:{title:'Audit Log',who:'recorder',summary:d=>d.total+' actions',
    columns:()=>[col('When',r=>new Date(r.created_at).toLocaleString('en-KE',{timeZone:'Africa/Nairobi',day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})),col('Who',r=>esc(r.name)),col('Action',r=>'<code>'+esc(r.action.replaceAll('_',' '))+'</code>'),col('Details',r=>esc(r.detail))],
    sheet:r=>({When:r.created_at,Who:r.name,Action:r.action,Details:r.detail})}
};
tables.repayments={...tables.savings,title:'Repayments Register',
  columns:()=>[col('Date',r=>dateLabel(r.day)),col('Member',who),col('Group',r=>esc(r.team)),col('Loan',r=>esc(r.item||'—')+small(details(r.ref,r.note))),cash$('Amount','amount'),col('Status',r=>statusBadge(r.status)),col('Recorded by',r=>esc(r.recorded_by)),
    col('',r=>acts(btn('profile','View account',r.client),admin()&&r.status==='approved'?btn('reverse','Reverse',r.id):''))],
  sheet:r=>({Date:r.day,Member:r.name,Reference:r.reference,Group:r.team,Loan:r.item,Amount:r.amount,Status:r.status,Note:r.note,'Recorded by':r.recorded_by})};
const choices$=(id,label,options,value)=>`<select id="${id}" aria-label="${label}"><option value="">${label}</option>${options.map(([v,t])=>`<option value="${esc(v)}" ${v===value?'selected':''}>${esc(t)}</option>`).join('')}</select>`;
async function tablePage() {
  const spec=tables[page], f=filter();
  const people=spec.who?(admin()?state.employees:[]).map(p=>[p.id,p.name]):spec.officer&&state.staff.role!=='officer'?setup.officers.map(o=>[o.id,o.name]):[];
  screen.innerHTML=`<div class="row"><div><h1>${spec.title}</h1><small>${spec.about?.()||''}</small></div><div class="actions">${spec.buttons?.()||''}${spec.sheet?btn('download','Export to Excel'):''}</div></div>
    ${spec.tabs?`<div class="tabs" role="tablist">${spec.tabs.map(([id,name])=>`<button type="button" role="tab" aria-selected="${f.status===id}" data-do="tab" data-id="${esc(id)}">${esc(name)}<span data-count="${esc(id)}"></span></button>`).join('')}</div>`:''}
    ${spec.period===null||page==='approvals'?'':(spec.periodLabel?'<small>'+spec.periodLabel+'</small>':'')+periodBar(f)}
    <div class="chips"><input id="search" type="search" placeholder="Search" aria-label="Search ${spec.title}" value="${esc(f.search)}">${spec.group?choices$('bygroup','All groups',state.groups.map(g=>[g.id,g.name]),f.group):''}${people.length?choices$('byperson',spec.who?'Recorded by anyone':'All officers',people,f.officer):''}</div>
    <p id="summary" class="muted"></p><div id="cards"></div><div class="table-wrap" id="table"><p class="muted">Loading…</p></div><div class="actions" id="pager"></div>`;
  let timer;
  const change=(key,value)=>{f[key]=value;f.page=0;loadTable().catch(showError)};
  $('search').oninput=e=>{clearTimeout(timer);const value=e.target.value;timer=setTimeout(()=>change('search',value),250)};
  for(const [id,key] of [['bygroup','group'],['byperson','officer'],['from','from'],['to','to']]) if($(id)) $(id).onchange=e=>change(key,e.target.value);
  await loadTable();
}
async function loadTable() {
  const spec=tables[page], f=filter(), request=++version;
  const data=await list(spec.section?.(f)||page,query$(f));
  if(request!==version||!$('table')) return;
  sectionData=data.rows;
  $('table').innerHTML=table(spec.columns(),data.rows,spec.empty);
  $('summary').textContent=spec.summary(data);
  $('cards').innerHTML=spec.cards?cards(spec.cards(data)):'';
  const all=Object.values(data.counts||{}).reduce((a,b)=>a+b,0)-(data.counts?.completed||0);
  document.querySelectorAll('[data-count]').forEach(e=>{if(data.counts&&page!=='loans') e.textContent=' ('+(e.dataset.count==='all'?all:data.counts[e.dataset.count]||0)+')'});
  const size=spec.size||25, last=Math.ceil(data.total/size);
  $('pager').innerHTML=last>1?(f.page?btn('pageto','Previous',f.page-1):'')+`<small>Page ${f.page+1} of ${last}</small>`+(f.page+1<last?btn('pageto','Next',f.page+1):''):'';
  if($('pickall')) $('pickall').onchange=e=>document.querySelectorAll('[data-pick]').forEach(b=>b.checked=e.target.checked);
}
// ---- Excel ----
let excel;
const withExcel=()=>excel??=new Promise((resolve,reject)=>{
  const script=document.createElement('script');
  Object.assign(script,{src:'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js',integrity:'sha384-vtjasyidUo0kW94K5MXDXntzOJpQgBKXmE7e2Ga4LG0skTTLeBi97eFAXsqewJjw',crossOrigin:'anonymous'});
  script.onload=()=>resolve(window.XLSX);
  script.onerror=()=>{excel=null;reject(Error('Excel could not load. Check your internet connection and try again.'))};
  document.head.append(script);
});
async function toExcel(name,rows) {
  if(!rows.length) return status('There is nothing to export.',true);
  const X=await withExcel(), sheet=X.utils.json_to_sheet(rows), book=X.utils.book_new();
  sheet['!cols']=Object.keys(rows[0]).map(k=>({wch:Math.min(40,Math.max(k.length,...rows.slice(0,200).map(r=>String(r[k]??'').length))+2)}));
  X.utils.book_append_sheet(book,sheet,name.slice(0,31));
  X.writeFile(book,name.replaceAll(' ','-').toLowerCase()+'-'+state.today+'.xlsx');
}
const exportTable=async(key,f)=>{
  const data=await list(tables[key].section?.(f)||key,{...query$(f),all:true});
  await toExcel(tables[key].title.replace('&','and'),data.rows.map(tables[key].sheet));
  if(data.total>data.rows.length) status('Only the first '+data.rows.length+' rows were exported. Choose a shorter period for the rest.',true);
};
const itemTemplate=()=>withExcel().then(X=>{
  const sheet=X.utils.json_to_sheet([{name:'Example Sofa Set',category:'Furniture',stock:10,buying_price:15000,loan_price:18000,reorder_level:3},{name:'Example Blanket',category:'Bedding',stock:50,buying_price:800,loan_price:1000,reorder_level:10}]);
  sheet['!cols']=[30,16,10,16,16,14].map(wch=>({wch}));
  const book=X.utils.book_new();
  X.utils.book_append_sheet(book,sheet,'Inventory');
  X.writeFile(book,'Planet-Victory-inventory-template.xlsx');
  status('Template downloaded. Replace the two example rows with your items, save, then choose Import from Excel.');
});
function readItems(rows) {
  const find=(row,...names)=>{
    const keys=Object.keys(row).map(k=>[k,k.toLowerCase().replace(/[^a-z]/g,'')]);
    for(const name of names) {const hit=keys.find(([,k])=>k===name)||keys.find(([,k])=>k.includes(name));if(hit) return String(row[hit[0]]??'').trim()}
    return '';
  };
  const number=text=>{const n=Number(text.replace(/ksh|kes|,|\s/gi,''));return text===''?'':Number.isFinite(n)&&n>=0?n:null};
  return rows.map(row=>{
    const cost=number(find(row,'buyingprice','costperunit','buying','cost')), price=number(find(row,'loanpriceperunit','loanprice','sellingprice','selling','loan'));
    const stock=number(find(row,'stock','qty','quantity','units')), level=number(find(row,'reorderlevel','reorder','minimum'));
    const item={name:cleanName(find(row,'name','itemname','item','asset','product','description')),category:find(row,'category','type')||'Other',stock:String(stock||0),cost:cost===''||cost===null?'':cost.toFixed(2),price:price?price.toFixed(2):'',reorder_level:String(level===''||level===null?5:level)};
    const problem=!price?'Loan price is missing':cost===null?'Check the buying price':stock===null||!Number.isInteger(Number(item.stock))?'Check the quantity':!Number.isInteger(Number(item.reorder_level))?'Check the reorder level':'';
    return {item,problem};
  }).filter(r=>r.item.name);
}
function importItems() {
  const input=document.createElement('input');
  Object.assign(input,{type:'file',accept:'.xlsx,.xls,.csv',id:'item-file',hidden:true});
  document.body.append(input);
  input.oncancel=()=>input.remove();
  input.onchange=async()=>{
    const file=input.files[0];
    input.remove();
    try {
      const X=await withExcel(), book=X.read(await file.arrayBuffer(),{type:'array'});
      const rows=readItems(X.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{defval:''}));
      if(!rows.length) throw Error('No items found. The file needs a "name" column. Use the template.');
      if(rows.length>1000) throw Error('Import up to 1,000 items at a time.');
      const good=rows.filter(r=>!r.problem);
      show('import_items','','Import '+good.length+' items',branchField()+(good.length<rows.length?`<p class="warning">${rows.length-good.length} rows need correcting and will be left out.</p>`:'')+
        '<p class="muted">Items already in the branch are skipped, so nothing is entered twice.</p><div class="table-wrap short">'+table([col('Item',r=>esc(r.item.name)+(r.problem?small('<span class="warning">'+r.problem+'</span>'):'')),col('Category',r=>esc(r.item.category)),col('Qty',r=>esc(r.item.stock),'num'),
          col('Cost',r=>r.item.cost?money(r.item.cost):'—','num'),col('Loan price',r=>r.item.price?money(r.item.price):'—','num')],rows)+'</div>','Import '+good.length+' items');
      $('submit').disabled=!good.length;
      collect=data=>{data.rows=good.map(r=>r.item)};
    } catch(error) {showError(error)}
  };
  input.click();
}
// ---- Pages that are not a single table ----
async function openSection() {
  if(tables[page]) return tablePage();
  if(page==='calculator') return calculator();
  if(page==='reports') return reports();
  if(page==='staff') return administration();
  if(page==='marketing') return marketingPage();
  const request=++version;
  if(page==='sheet') {
    if(!sheetGroup) return collection([]);
    const data=await desk('sheet',sheetGroup);
    if(request===version) {sectionData=data;collection(data)}
    return;
  }
  if(page==='settings') {
    const data=await desk('settings');
    if(request===version) settings(data);
    return;
  }
  const f=filter();
  if(page==='dashboard') {
    const [from,to]=range(f), since=new Date(state.today+'T12:00:00Z');
    since.setUTCDate(since.getUTCDate()-({week:6,month:30,quarter:91,half:182}[f.issued]||0));
    let data, savings;
    try {
      [data,savings]=await Promise.all([rpc('pv_dashboard',{f:{from,to,expected:f.expected||state.today,officer:f.officer,issued_from:f.issued?since.toISOString().slice(0,10):''}}),
        state.staff.role==='officer'?null:list('savings',{...query$({...f,officer:''}),page:0})]);
    } catch(error) {
      if(error.code!=='PGRST202') throw error;
      if(request===version) screen.innerHTML='<h1>Database update needed</h1><div class="panel"><p>Run 010_dashboard.sql in the Planet Victory SQL Editor, then refresh.</p></div>';
      return;
    }
    if(request!==version) return;
    savings?dashboard(data,savings):officerDashboard(data);
  } else {
    const data=await list(page,query$(f));
    if(request!==version) return;
    accounting(data);
  }
  for(const [id,key] of [['from','from'],['to','to'],['expected','expected'],['care-officer','officer'],['care-issued','issued']]) if($(id)) $(id).onchange=e=>{f[key]=e.target.value;openSection().catch(showError)};
}
const block=(title,body,action='')=>`<section class="panel"><div class="row"><h2>${title}</h2>${action}</div><div class="table-wrap">${body}</div></section>`;
const dashboardBar=data=>`<div class="row">${periodBar(filter())}<label class="inline">Expected collection date<input type="date" id="expected" value="${esc(data.expected_day)}"></label></div>`;
const count=(n,one,many=one+'s')=>n+' '+(n===1?one:many);
const expectedCard=data=>['Expected collection',money(data.expected)+small(dateLabel(data.expected_day)+' · '+count(data.expected_loans,'loan')+' due')];
const repaidCard=data=>['Repayments received',money(data.repaid)+small('Interest earned '+money(data.interest))];
function dashboard(data,savings) {
  const f=filter();
  const pickers=`<div class="chips"><select id="care-issued" aria-label="Loan issued">${[['','Issued any time'],['week','Issued in last 7 days'],['month','Issued in last month'],['quarter','Issued in last 3 months'],['half','Issued in last 6 months']].map(([v,t])=>`<option value="${v}" ${v===(f.issued||'')?'selected':''}>${t}</option>`).join('')}</select>${
    choices$('care-officer','All officers',setup.officers.map(o=>[o.id,o.name]),f.officer)}${btn('page','View all','arrears')}</div>`;
  screen.innerHTML=`<div class="row"><div><h1>Dashboard</h1><small>${dateLabel(state.today)} · ${esc(state.business)}</small></div>
    <div class="actions">${btn('page','Deposits','sheet')}${btn('page','Approvals ('+waiting+')','approvals','primary')}</div></div>${dashboardBar(data)}`+
    cards([['Savings collected',money(data.saved)+small(count(savings.total,'entry','entries'))],['All-time savings',money(data.saved_ever)+small(money(data.savings_balance)+' held now')],expectedCard(data),repaidCard(data),
      ['Active loans outstanding',money(data.outstanding)+small(count(data.active,'loan'))],['Due to date',money(data.due)],['Members',data.members+small(data.eligible+' eligible for a loan')],['Groups',data.groups+small(data.groups_active+' active')],
      ...(admin()?[['Inventory value',money(data.stock_value)+small(count(data.stock_items,'item'))]]:[]),['Loans issued',money(data.issued_value)+small(count(data.issued,'loan'))],['Waiting for approval',waiting]])+
    (admin()&&!state.branches.length?panel('Set up your first branch',btn('branch','New branch')):'')+
    block('Due and in arrears ('+data.care.total+')',table([col('Member',who),col('Item',r=>esc(r.item)+small(esc(r.team))),officerCol,cash$('Due','due'),col('Next due',r=>dateLabel(r.next_due)),col('Status',r=>badge(...buckets[r.bucket])),col('',r=>btn('profile','View account',r.client))],data.care.rows,'All loans are on track.'),pickers)+
    block('Recent savings',table([col('Date',r=>dateLabel(r.day)),col('Member',who),col('Group',r=>esc(r.team)),cash$('Amount','amount'),col('Status',r=>statusBadge(r.status))],savings.rows.slice(0,8),'No savings in this period.'),btn('page','View all','savings'))+
    (data.officers?.length?block('Officer loan portfolio',table([col('Officer',r=>'<strong>'+esc(r.name)+'</strong>'+small(count(r.groups,'group'))),col('Active loans',r=>r.loans,'num'),cash$('Loan value','value'),col('Expected on '+dateLabel(data.expected_day),r=>money(r.expected)+small(count(r.expected_loans,'loan')),'num'),cash$('Outstanding','outstanding'),cash$('Due','due')],data.officers))+
      block('Loan officer performance',table([col('Officer',r=>'<strong>'+esc(r.name)+'</strong>'),cash$('Savings collected','saved'),cash$('Repayments','repaid'),col('Orders today',r=>r.orders_today,'num'),cash$('Loans issued in period','issued_value')],data.officers),'<small>Collections count towards the officer assigned to the group.</small>'):'');
}
function officerDashboard(data) {
  const mine=data.mine;
  screen.innerHTML=`<div class="row"><div><h1>My dashboard</h1><small>${esc(state.staff.name)} · ${dateLabel(state.today)}</small></div>
    <div class="actions">${btn('page','Members','members')}${btn('page','Deposits','sheet','primary')}</div></div>${dashboardBar(data)}`+
    cards([['My groups',data.groups_active],['Savings collected',money(data.saved)],repaidCard(data),expectedCard(data),['Active loans I manage',data.active],['Outstanding balance',money(data.outstanding)+small(money(data.due)+' due')],['Loans issued today',money(data.issued_today)],
      ['My entries waiting',mine.savings+mine.repayments+small([mine.savings?'Savings '+money(mine.savings_amount)+' ('+mine.savings+')':'',mine.repayments?'Repayments '+money(mine.repayments_amount)+' ('+mine.repayments+')':''].filter(Boolean).join('<br>')||'Nothing waiting')]])+
    block('My groups',table([col('Group',r=>'<strong>'+esc(r.name)+'</strong>'),col('Meeting day',r=>days[r.weekday-1]+small(r.meeting_time?esc(r.meeting_time.slice(0,5)):'')),col('Members',r=>r.members,'num'),cash$('Total savings','savings'),cash$('Savings today','saved_today'),cash$('Repayments today','repaid_today'),col('',r=>btn('collect','Collect',r.id))],data.my_groups,'No groups assigned.'))+
    block('My active loans ('+data.active+')',table([col('Member',r=>'<strong>'+esc(r.name)+'</strong>'+small(details(r.national_id||r.reference,r.team))),col('Item',r=>esc(r.item)),col('Next due',r=>dateLabel(r.next_due)),
      col('Expected on '+dateLabel(data.expected_day),r=>r.expected>0?'<strong>'+money(r.expected)+'</strong>':'—','num'),cash$('Loan value','value'),cash$('Outstanding','balance'),col('Due now',r=>r.due>0?'<strong class="warning">'+money(r.due)+'</strong>':'—','num'),col('',r=>btn('profile','View account',r.client))],data.my_loans,'No active loans.'),btn('page','View all','loans'));
}
function accounting(data) {
  const money$=(label,n,note='')=>line(label,note,'<strong>'+money(n)+'</strong>');
  const income=data.saved+data.repaid+data.registration+data.charges, spent=data.purchases+data.expenses;
  screen.innerHTML='<div class="row"><h1>Accounting</h1>'+btn('download','Export to Excel')+'</div>'+periodBar(filter())+
    cards([['Money in',money(income)],['Money out',money(spent)],['Net cash movement',money(income-spent)],['Loans issued',money(data.issued_value)+small(data.issued+' loans')]])+'<div class="pair top">'+
    panel('Money in',money$('Savings received',data.saved)+money$('Loan repayments',data.repaid)+money$('Registration fees',data.registration)+money$('Other charges',data.charges))+
    panel('Money out',money$('Stock purchased',data.purchases)+money$('Operating expenses',data.expenses))+
    panel('Loans issued',money$('Item value',data.issued_value)+money$('Interest expected',data.issued_interest)+money$('Historical deposits',data.deposits,'Previously deducted from savings')+money$('Financed processing fees',data.financed_fees,'Included in new loans')+money$('Historical fees',data.fees,'Previously deducted from savings')+money$('Cost of stock issued',data.goods_cost,'At current buying prices'))+
    panel('Position today',money$('Loans outstanding',data.outstanding)+money$('Member savings held',data.savings_balance)+money$('Excess credit held',data.excess_balance)+money$('Inventory at cost',data.stock_cost)+money$('Inventory at loan price',data.stock_value)+
      money$('Remittances confirmed',data.remitted,'In this period')+money$('Remittances waiting',data.remit_waiting,'In this period'))+'</div>'+
    block('Collections by group',table([col('Group',r=>'<strong>'+esc(r.name)+'</strong>'),cash$('Savings','savings'),cash$('Repayments','repayments'),cash$('Total','total')],data.by_group,'No collections in this period.'));
  sectionData=[['Savings received',data.saved],['Loan repayments',data.repaid],['Registration fees',data.registration],['Other charges',data.charges],['Total money in',income],['Stock purchased',data.purchases],['Operating expenses',data.expenses],['Total money out',spent],['Net cash movement',income-spent],
    ['Loans issued',data.issued_value],['Interest expected',data.issued_interest],['Deposits taken from savings',data.deposits],['Financed processing fees',data.financed_fees],['Historical fees',data.fees],['Loans outstanding today',data.outstanding],['Member savings held today',data.savings_balance],['Inventory at cost',data.stock_cost]].map(([Item,Amount])=>({Item,Amount}));
}
const reportKinds=[['savings','Savings entries across groups and members'],['repayments','Every loan repayment recorded'],['loans','Balances, payments and amounts due'],['members','Members with contacts, savings and loans'],['groups','Officials, members and savings by group'],['inventory','Stock quantities, cost and loan values'],['orders','Loan applications and their status']];
const reportFilter=key=>({period:'',status:['members','loans','groups','inventory','orders'].includes(key)?'all':''});
function reports() {
  const allowed=reportKinds.filter(([key])=>!['orders','inventory'].includes(key)||can('submit_orders')||can('manage_inventory')&&key==='inventory');
  screen.innerHTML='<h1>Reports</h1><small>Preview or export all records.</small><div class="tiles">'+allowed.map(([key,about])=>`<section class="panel"><h2>${tables[key].title.replace('Active Loans','Loans')}</h2><p class="muted">${about}</p><div class="actions">${btn('report_preview','Preview',key)}${btn('report_export','Export to Excel',key,'primary')}</div></section>`).join('')+'</div>';
}
async function previewReport(key) {
  const data=await list(key,query$(reportFilter(key))), rows=data.rows.map(tables[key].sheet);
  view(tables[key].title,rows.length?`<p class="muted">${data.total} records. Showing the first ${rows.length}.</p><div class="table-wrap">${table(Object.keys(rows[0]).map(k=>col(esc(k),r=>esc(r[k]??''))),rows)}</div>`:'<p>No records yet.</p>');
}
const activityLabels={group:'Group recruited',member:'Member registered',promotion:'Product promoted',sale:'Loan issued'};
const agentField=(label,selected='',required=false)=>{
  const choices=setup.agents.map(a=>[a.id,a.name]);
  if(selected&&!choices.some(([id])=>id===selected)) choices.push([selected,'Inactive marketer']);
  return choose('agent',label,choices,selected,required?'required':'');
};
const referral=(label,selected='')=>setup.agents?.length||selected?agentField(label,selected):'';
let marketingData, pendingInvites=[];
async function marketingPage() {
  if(!admin()) {
    screen.innerHTML='<h1>Marketers / Agents</h1>'+panel('Active marketers',setup.agents.map(a=>line(esc(a.name),'','')).join(''))+
      (setup.agents.length?btn('promotion','Record promotion','','primary'):'');
    return;
  }
  const request=++version;
  const f=filter();
  const data=await list('marketing',{...query$(f),agent:f.agent});
  if(request!==version) return;
  marketingData=data;
  const {agents,rows,rates}=data;
  const total=key=>agents.reduce((n,a)=>n+Number(a[key]),0);
  const active=agents.filter(a=>a.active).length;
  const rateText=rates?[
    'Group '+money(rates.group_fee),'Member '+money(rates.member_fee),'Promotion '+money(rates.promotion_fee),
    'Issued loan '+(rates.sale_mode==='percent'?rates.sale_fee+'% of principal':money(rates.sale_fee))
  ].join(' · '):'Set the company rates before calculating commission.';
  const activity=table([
    col('Date',r=>dateLabel(r.day)),col('Marketer',r=>esc(r.agent_name)),
    col('Activity',r=>esc(activityLabels[r.kind])+small(esc(r.label))),
    col('Commission',r=>r.earned==null?badge('Rate needed','amber'):money(r.earned)+small(r.mode==='percent'?r.rate+'% of '+money(r.value):r.mode==='adjusted'?'Adjusted':''),
      'num'),
    col('Payment',r=>r.paid_on?badge('Paid','green')+small(details(dateLabel(r.paid_on),r.payment_ref)):r.earned>0?badge('Unpaid','amber'):'—'),
    col('',r=>r.paid_on?'':acts(btn('correct_activity','Edit',r.id),r.earned>0?btn('mark_paid','Mark paid',r.id):''))
  ],rows,'No activity for this period.');
  const pages=Math.ceil(data.total/25);
  screen.innerHTML='<div class="row"><h1>Marketers / Agents</h1>'+
    acts(btn('agent','Add marketer','','primary'),btn('marketing_rates','Commission rates'),active?btn('promotion','Record promotion'):'')+'</div>'+
    '<p class="muted">'+esc(rateText)+'</p>'+periodBar(f)+
    '<div class="chips">'+choices$('agentFilter','All marketers',marketingData.options.map(a=>[a.id,a.name]),f.agent)+'</div>'+
    cards([['Sales value',money(total('value'))],['Commission earned',money(total('earned'))],
      ['Paid',money(total('paid'))],['Unpaid',money(total('due'))]])+
    (total('unrated')?'<p class="warning">'+total('unrated')+' activities need a rate. Use Edit to enter their commission.</p>':'')+
    block('Performance',table([col('Marketer',a=>esc(a.name)+small(esc(a.phone))+(a.active?'':badge('Inactive','grey'))),
      col('Groups',a=>a.groups,'num'),col('Members',a=>a.members,'num'),col('Promotions',a=>a.promotions,'num'),
      col('Issued loans',a=>a.sales,'num'),cash$('Sales value','value'),cash$('Earned','earned'),cash$('Paid','paid'),cash$('Unpaid','due'),
      col('',a=>btn('agent','Edit',a.id))
    ],agents,'Add a marketer to begin tracking performance.'))+
    block('Activity',activity,pages>1?acts(f.page?btn('pageto','Previous',f.page-1):'',(f.page+1)+' / '+pages,
      f.page+1<pages?btn('pageto','Next',f.page+1):''):'');
  $('agentFilter').onchange=e=>{f.agent=e.target.value;f.page=0;marketingPage().catch(showError)};
  for(const key of ['from','to']) if($(key)) $(key).onchange=e=>{f[key]=e.target.value;f.page=0;marketingPage().catch(showError)};
}
function marketingForm(action,id) {
  const data=marketingData;
  const agent=id&&data?.agents.find(a=>a.id===id);
  const activity=id&&data?.rows.find(r=>r.id===id);
  if(action==='agent') {
    show(action,id,id?'Edit marketer':'Add marketer',must('name','Full name',agent?.name)+must('phone','Phone',agent?.phone,'tel')+
      (agent?choose('active','Status',[['true','Active'],['false','Inactive']],String(agent.active)):''));
  } else if(action==='marketing_rates') {
    const r=data.rates||{};
    show(action,'','Company commission rates',
      '<p>Enter zero for activities that earn no commission. Changes apply to new activity.</p>'+
      pair(cash('group_fee','Per group (KSh)',r.group_fee??0),cash('member_fee','Per member (KSh)',r.member_fee??0))+
      cash('promotion_fee','Per product promotion (KSh)',r.promotion_fee??0)+
      pair(choose('sale_mode','Per issued loan',[['fixed','Fixed KSh'],['percent','% of principal']],r.sale_mode||'fixed'),
        cash('sale_fee','Sales rate',r.sale_fee??0)));
    form.onchange=()=>form.elements.sale_fee.max=form.elements.sale_mode.value==='percent'?'100':'';
    form.onchange();
  } else if(action==='promotion') {
    show(action,'','Record promotion',agentField('Marketer',admin()?filter().agent:'',true)+dateField()+must('product','Product name')+
      '<p class="muted">Record each product once per marketer per day. Credit an issued sale separately on the loan form.</p>');
  } else if(action==='credit_agent') {
    const kind=({members:'member',groups:'group',loans:'sale'})[page];
    const row=sectionData.find(r=>r.id===id);
    show(action,id,'Credit marketer','<p class="quote">'+details(row.name,row.item,row.reference)+'</p>'+agentField('Marketer','',true)+
      '<p>Uses the current company rate. Each record can be credited once.</p>');
    collect=d=>{d.kind=kind};
  } else if(action==='mark_paid') {
    show(action,id,'Mark commission paid','<p class="quote">'+esc(activity.agent_name)+' · '+money(activity.earned)+'</p>'+
      dateField(state.today,'Payment date')+must('payment_ref','Payment reference')+'<p>Record a payment already made.</p>','Mark paid');
  } else {
    show(action,id,'Edit commission','<p class="quote">'+esc(activity.label)+'</p>'+agentField('Marketer',activity.agent,true)+
      cash('earned','Commission (KSh)',activity.earned??'','required')+must('reason','Reason for correction'));
  }
}
function employeeForm(action,id) {
  const invitation=action.endsWith('_invite');
  const e=invitation?pendingInvites.find(i=>i.ticket===id):state.employees.find(x=>x.id===id);
  if(!e) throw Error('Refresh Staff & Permissions and try again.');
  const role=choose('role','Role',[['officer','Loan officer'],['assistant','Office assistant']],e.role);
  const branch=branchField(e.branch);
  if(invitation) {
    const email='<p class="quote">'+esc(e.email)+'</p>';
    if(action==='delete_invite') show(action,id,'Delete invitation',email+'<p>The invitation link will stop working.</p>','Delete invitation');
    else show(action,id,'Edit invitation',email+must('name','Employee name',e.name)+role+branch);
    return;
  }
  const groups=state.groups.filter(g=>g.officer===id);
  const replacements=setup.officers.filter(o=>o.id!==id&&o.branch===e.branch).map(o=>[o.id,o.name]);
  const handover=groups.length?'<p>'+groups.length+' assigned groups · '+esc(groups.map(g=>g.name).join(', '))+'</p>'+
    choose('replacement','Group handover',[['unassigned','Leave unassigned'],...replacements],'',''):'';
  if(action==='delete_staff') {
    show(action,id,'Delete employee','<p class="quote">'+esc(e.name)+'</p><p>Remove access and keep the employee’s transaction history.</p>'+handover,'Delete employee');
  } else {
    const allowed=flag=>e.permissions[flag]??(['record_savings','record_repayments','submit_orders'].includes(flag));
    show(action,id,'Edit employee',must('name','Full name',e.name)+opt('phone','Phone',e.phone,'tel')+(e.role==='admin'?'':
      pair(role,branch)+choose('active','Status',[['true','Active'],['false','Access stopped']],String(e.active))+
      '<div id="handover">'+handover+'</div>'+heading('Permissions')+
      Object.entries(permissions).map(([key,label])=>tick(key,label,allowed(key))).join('')));
    if(e.role==='admin') return;
    form.onchange=()=>{
      const needsHandover=form.elements.role.value!=='officer'||form.elements.branch.value!==e.branch||form.elements.active.value==='false';
      $('handover').hidden=!needsHandover;
      if(form.elements.replacement) form.elements.replacement.required=needsHandover;
    };
    form.onchange();
  }
  if(action==='delete_staff'&&form.elements.replacement) form.elements.replacement.required=true;
  collect=data=>{
    if(data.replacement==='unassigned') data.replacement='';
    if(action==='employee') {
      data.permissions={};
      for(const key in permissions) {data.permissions[key]=Boolean(data[key]);delete data[key]}
    }
  };
}

async function administration() {
  const request=++version;
  const [people,invitations]=await Promise.all([list('staff'),desk('invitations')]);
  if(request!==version) return;
  pendingInvites=invitations;
  screen.innerHTML='<div class="row"><h1>Staff & Permissions</h1><div class="actions">'+btn('page','Marketers / Agents','marketing')+btn('staff','Link existing login')+btn('invite','Add employee','','primary')+'</div></div>'+
    block('Staff',table([col('Name',r=>'<strong>'+esc(r.name)+'</strong>'+small(esc(r.phone||''))),col('Email',r=>esc(r.email)),col('Role',r=>badge(roles[r.role],r.role==='admin'?'blue':'grey')),col('Branch',r=>esc(r.branch_name||'All')),col('Groups',r=>r.role==='officer'?r.groups||'<span class="warning">None assigned</span>':'—','num'),
      col('Status',r=>r.active?badge('Active','green'):badge('Access stopped','red')),col('',r=>acts(btn('employee',r.role==='admin'?'Edit':'Edit and permissions',r.id),r.role==='admin'?'':btn('delete_staff','Delete employee',r.id)))],people.rows))+
    (invitations.length?panel('Pending invitations',invitations.map(i=>line(esc(i.name),esc(i.email)+' · '+roles[i.role]+' · Expires '+dateLabel(i.expires_at),acts(btn('copy','Copy invitation link',i.ticket),btn('edit_invite','Edit invitation',i.ticket),btn('delete_invite','Delete invitation',i.ticket)))).join('')):'')+
    panel('Branches',state.branches.map(b=>line(esc(b.name),'','')).join('')+btn('branch','New branch'))+panel('Existing loans',acts(oldLoanButton(),btn('import','Paste rows from Excel or staff')));
}
function view(title,html) {
  show('view','',title,html);
  $('submit').hidden=true;
}
function scheduleRows(l) {
  let left=l.opening, paid=l.opening-l.balance, date=new Date(l.first_due+'T12:00:00Z');
  const rows=[], add=(day,part)=>{left=Math.round((left-part)*100)/100;const covered=Math.min(part,paid);paid-=covered;rows.push({week:rows.length+1,day,amount:part,left,state:covered>=part-.004?'Paid':covered>0?'Part paid':day<=state.today?'Due':'Coming'})};
  if(l.opening_arrears>0) add(null,Math.min(left,l.opening_arrears));
  while(left>0&&rows.length<520) {add(date.toISOString().slice(0,10),Math.min(left,l.weekly));date.setUTCDate(date.getUTCDate()+7)}
  return rows;
}
const showSchedule=l=>view('Schedule · '+esc(l.item),`<p class="quote">${esc(l.name||profile?.client.name)} · ${money(l.weekly)} weekly · ${money(l.balance)} balance</p><div class="table-wrap">`+table([col('Week',r=>r.day?r.week-(l.opening_arrears>0?1:0):'—','num'),col('Due',r=>r.day?dateLabel(r.day):'Opening arrears'),cash$('Instalment','amount'),cash$('Balance after','left'),col('Status',r=>badge(r.state,{Paid:'green',Due:'red','Part paid':'amber'}[r.state]))],scheduleRows(l))+'</div>');
const purchaseDetail=r=>view('Purchase '+esc(r.invoice||''),line('Supplier','',esc(r.supplier||'—'))+line('Date received','',dateLabel(r.on_date))+line('Total cost','',money(r.amount))+line('Expected product profit','At current loan prices',money(lineSales(r)-r.amount))+(r.notes?line('Notes','',esc(r.notes)):'')+
  '<div class="table-wrap">'+table([col('Item',l=>esc(l.name)+small(l.batch?'Batch '+esc(l.batch):'')),col('Qty',l=>l.quantity,'num'),cash$('Cost/unit','cost'),cash$('Loan price','price'),col('Profit',l=>money((l.price-l.cost)*l.quantity),'num')],r.lines||[])+'</div>');
function demandLetter(l) {
  const until=new Date(state.today+'T12:00:00Z');
  until.setUTCDate(until.getUTCDate()+14);
  const page$=window.open('','_blank');
  if(!page$) return status('Allow pop-ups for this site to open the demand letter.',true);
  const row=(label,value)=>`<tr><th>${label}</th><td>${value}</td></tr>`;
  page$.document.write(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Demand letter · ${esc(l.name)}</title><style>@page{size:A4;margin:18mm}body{font:12pt/1.5 Arial,sans-serif;max-width:720px;margin:24px auto;padding:0 16px;color:#16334d}h1{font-size:18pt;margin:0}h2{text-align:center;font-size:14pt;margin:28px 0}table{width:100%;border-collapse:collapse;margin:16px 0}th,td{border:1px solid #c4d3df;padding:8px;text-align:left}th{width:40%;background:#f3f7fa}button{padding:10px 16px}@media print{button{display:none}}</style></head><body>
    <button onclick="print()">Print or save as PDF</button><h1>${esc(state.business)}</h1><p>${esc(setup.rules.contact||'')}</p><p>${dateLabel(state.today)}</p>
    <p><strong>To:</strong> ${esc(l.name)}<br>ID number: ${esc(l.national_id||'Not provided')}<br>Phone: ${esc(l.phone||'')}<br>Group: ${esc(l.team)}</p><h2>14-day demand letter</h2>
    <p>Our records show that the loan below, issued to you by ${esc(state.business)}, needs your urgent attention.</p>
    <table>${row('Item',esc(l.item))+row('Date issued',dateLabel(l.issued))+row(l.legacy_ref?'Balance brought forward':'Loan balance at issue',money(l.opening))+row(l.legacy_ref?'Paid since import':'Paid so far',money(l.paid))+row('Amount now due',money(l.due))+row('Total loan balance','<strong>'+money(l.balance)+'</strong>')+row('Loan officer',esc(l.officer||'Not assigned'))}</table>
    <p>Please pay the amount due, or contact us to agree how you will pay, on or before <strong>${dateLabel(until)}</strong>.</p><p>If you have already paid, please show us your payment confirmation so that we can update your account. If we do not hear from you by this date, we may take further recovery steps under your loan agreement.</p>
    <p style="margin-top:48px">_____________________________<br>For ${esc(state.business)}</p></body></html>`);
  page$.document.close();
}
const loanTerm=weeks=>pair(must('months','Loan term (months)',weeks?weeks/4:'','number',
  'min="0.25" step="0.25" max="'+setup.rules.max_weeks/4+'" inputmode="decimal"'),
  opt('weekly','Weekly payment (KSh)','','number','readonly'));
function calculator() {
  screen.innerHTML='<h1>Loan Calculator</h1><div class="panel">'+amount('price','Principal amount (KSh)')+loanTerm()+'<p class="muted">'+
    `${setup.rules.interest_rate}% monthly flat interest · ${setup.rules.deposit_rate}% savings requirement · ${setup.rules.fee_rate}% processing fee`+'</p><div id="quote" class="quote"></div></div>';
  screen.oninput=event=>preview(screen,event);
}
function settings(data) {
  screen.innerHTML='<div class="row"><h1>Settings</h1>'+btn('settings','Edit settings')+'</div>'+
    panel('Business',line(esc(state.business),'Contact',esc(data.contact||'—'))+line('Paybill','For group remittances',esc(data.paybill||'—')))+
    panel('Lending rules',line('Interest','Flat rate on the full item price',data.interest_rate+'% monthly')+line('Savings requirement','Savings stay in the member account',data.deposit_rate+'%')+line('Processing fee','Added to the loan',data.fee_rate+'%')+
      line('Registration fee','Once per member',money(data.registration_fee))+line('Minimum meeting saving','Per member',money(data.min_saving))+
      line('Loans','Maximum per member',data.max_loans+' active · '+data.max_weeks+' weeks'));
}

function collection(data) {
  const group=state.groups.find(g=>g.id===sheetGroup);
  const amountInput=(c,l)=>`<input type="number" inputmode="decimal" min="0" step=".01" placeholder="0"
    aria-label="${l?'Repayment':'Savings'} for ${esc(c.name)}${l?' '+esc(l.item):''}" data-client="${c.id}" ${l?'data-loan="'+l.id+'"':''}>`;
  const rows=data.map((c,i)=>`<fieldset class="deposit-row" data-member="${c.id}">
    <legend>${i+1}. ${esc(c.name)} · ${esc(c.reference)}</legend>
    <div class="deposit-fields">
      <label>Receipt no<input data-ref maxlength="60" autocomplete="off"></label>
      <label>Savings paid (KSh)${can('record_savings')?amountInput(c):'—'}</label>
      <div>Total savings<strong data-total></strong><small data-waiting></small></div>
      <div>New loan<strong data-new></strong></div>
      <div>Loan paid (KSh)${c.loans.map(l=>`<label>${esc(l.item)} · ${esc(l.number)}
        <small>Due ${money(l.due)} · Weekly ${money(l.weekly)}</small>
        ${can('record_repayments')?amountInput(c,l):'—'}</label>`).join('')||'<small>No active loan</small>'}</div>
      <div>Loan balance${c.loans.map(l=>`<div class="deposit-balance"><small>${esc(l.item)}</small>
        <strong data-balance="${l.id}"></strong><small data-credit="${l.id}"></small></div>`).join('')||'<strong>—</strong>'}</div>
      <label>Treasurer sign<input data-treasurer placeholder="Name or initials" maxlength="80"></label>
      <label>Officer sign<small>${esc(state.staff.name)}</small><input type="checkbox" data-signed> Confirm</label>
    </div></fieldset>`).join('');
  screen.innerHTML=`<div class="row"><h1>Deposits</h1>${data.length?acts(btn('export','Download Excel'),btn('deposit_import','Fill from Excel')):''}</div>
    <form id="meeting" class="panel"><div class="pair">${select('team','Group',activeGroups().map(g=>[g.id,g.name+' · '+days[g.weekday-1]]))}
    ${must('meeting','Meeting date',group?meetingDate(group.weekday):state.today,'date','max="'+state.today+'"')}</div>
    ${group?rows||'<p>No members in this group.</p>':'<p class="muted">Choose a group to see its members.</p>'}
    ${data.length?'<p id="sum" class="quote"></p><button type="submit">Save collections</button>':''}</form>`;
  const meeting=$('meeting');
  meeting.elements.team.value=sheetGroup;
  meeting.elements.team.onchange=()=>{sheetGroup=meeting.elements.team.value;openSection().catch(showError)};
  const token=crypto.randomUUID();
  meeting.oninput=()=>{
    let savings=0,repayments=0;
    for(const c of data) {
      const row=meeting.querySelector('[data-member="'+c.id+'"]');
      const saving=Number(row.querySelector('[data-client]:not([data-loan])')?.value||0);
      savings+=saving;
      row.querySelector('[data-total]').textContent=money(c.savings+(admin()?saving:0));
      const pending=c.waiting_savings+(admin()?0:saving);
      row.querySelector('[data-waiting]').textContent=pending?money(pending)+' awaiting approval':'';
      const issued=c.loans.filter(l=>l.issued===meeting.elements.meeting.value);
      row.querySelector('[data-new]').textContent=issued.length?money(issued.reduce((n,l)=>n+l.opening,0)):'—';
      for(const l of c.loans) {
        const amount=Number(row.querySelector('[data-loan="'+l.id+'"]')?.value||0);
        repayments+=amount;
        const applied=Math.min(l.due,amount);
        row.querySelector('[data-balance="'+l.id+'"]').textContent=money(l.balance-applied);
        row.querySelector('[data-credit="'+l.id+'"]').textContent=money(l.credit+amount-applied)+' excess';
      }
    }
    if($('sum')) $('sum').textContent='Savings '+money(savings)+' · Repayments '+money(repayments)+' · Total '+money(savings+repayments);
  };
  meeting.oninput();
  meeting.onsubmit=async e=>{
    e.preventDefault();
    if(busy) return;
    const rows=Array.from(meeting.querySelectorAll('[data-client]')).filter(i=>Number(i.value)>0).map(i=>{
      const row=i.closest('fieldset');
      return {...i.dataset,kind:i.dataset.loan?'payment':'saving',amount:i.value,ref:row.querySelector('[data-ref]').value.trim(),
        treasurer:row.querySelector('[data-treasurer]').value.trim(),officer_signed:row.querySelector('[data-signed]').checked};
    });
    if(!rows.length) return status('Enter at least one payment or saving.',true);
    if(rows.some(r=>r.kind==='saving'&&Number(r.amount)<setup.rules.min_saving)) return status('Minimum meeting saving is '+money(setup.rules.min_saving)+' per member.',true);
    const day=meeting.elements.meeting.value;
    if((new Date(day+'T12:00:00Z').getUTCDay()+6)%7+1!==group.weekday) return status('This group meets on '+days[group.weekday-1]+'. Choose a matching date.',true);
    busy=true;
    const submit=meeting.querySelector('button[type=submit]');
    submit.disabled=true;
    try {
      const saved=await submitQueued('pv_save',{operation:'sheet',data:{team:sheetGroup,meeting:day,rows},token},
        group.name+' · '+dateLabel(day)+' · '+rows.length+' collections');
      if(!saved) {
        meeting.querySelectorAll('input,select,button').forEach(input=>input.disabled=true);
        status('Collections saved on this device. Check the status above.');
        return;
      }
      await refresh();
      const pending=rows.filter(r=>!admin()&&(r.kind==='saving'||state.staff.role!=='officer')).length;
      status(pending?(rows.length-pending)+' posted · '+pending+' awaiting super admin approval.':rows.length+' entries posted to member accounts.');
    } catch(error) {showError(error);submit.disabled=false}
    finally {busy=false}
  };
}
const number$=text=>text===''?'':Number(text);
async function exportSheet() {
  const meeting=$('meeting'), group=state.groups.find(g=>g.id===sheetGroup);
  const rows=sectionData.flatMap(c=>{
    const row=meeting.querySelector('[data-member="'+c.id+'"]');
    const value=key=>row.querySelector(key)?.value||'';
    return (c.loans.length?c.loans:[null]).map((l,i)=>({
      Group:group.name,Date:meeting.elements.meeting.value,'Member no':c.reference,Member:c.name,
      'Receipt no':value('[data-ref]'),'Savings paid':i?'':number$(value('[data-client]:not([data-loan])')),
      'Total savings':c.savings,'New loan':l?.issued===meeting.elements.meeting.value?l.opening:'',
      'Loan no':l?.number||'',Product:l?.item||'','Loan paid':l?number$(value('[data-loan="'+l.id+'"]')):'',
      'Loan balance':l?.balance??'','Excess credit':l?.credit??'','Treasurer sign':value('[data-treasurer]'),
      'Officer sign':row.querySelector('[data-signed]').checked?state.staff.name:''
    }));
  });
  await toExcel('Deposits '+group.name,rows);
}
function importDeposits() {
  const input=document.createElement('input');
  input.type='file';
  input.accept='.xlsx,.xls';
  const meeting=$('meeting');
  input.onchange=async()=>{
    if(!input.files.length) return;
    try {
      const X=await withExcel(), book=X.read(await input.files[0].arrayBuffer());
      const rows=X.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{defval:'',raw:false});
      if(!meeting.isConnected) return;
      const changes=new Map();
      const group=state.groups.find(g=>g.id===sheetGroup);
      for(const [i,row] of rows.entries()) {
        const c=sectionData.find(m=>nameKey(m.reference)===nameKey(row['Member no']));
        if(!c||row.Group!==group.name||row.Date!==meeting.elements.meeting.value) throw Error('Check the group, date and member number on row '+(i+2)+'.');
        const field=meeting.querySelector('[data-member="'+c.id+'"]');
        const loan=c.loans.find(l=>l.number===row['Loan no']);
        for(const [name,selector] of [['Savings paid','[data-client]:not([data-loan])'],['Loan paid','[data-loan="'+loan?.id+'"]'],['Receipt no','[data-ref]'],['Treasurer sign','[data-treasurer]']]) {
          const value=String(row[name]??'').trim();
          if(!value) continue;
          const target=field.querySelector(selector);
          if(!target||target.type==='number'&&!/^\d{1,12}(\.\d{1,2})?$/.test(value)) throw Error('Check '+name+' on row '+(i+2)+'.');
          if(changes.has(target)&&(target.type==='number'||changes.get(target)!==value)) throw Error('Repeated '+name+' on row '+(i+2)+'.');
          changes.set(target,value);
        }
      }
      if(!changes.size) throw Error('Enter collections in the downloaded template first.');
      for(const [target,value] of changes) target.value=value;
      meeting.oninput();
      status('Excel entries loaded. Review the amounts and confirm the officer signatures before saving.');
    } catch(error) {showError(error)}
  };
  input.click();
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
  $('submit').hidden=$('submit').disabled=false;
  $('error').textContent='';
  form.dataset.action=action;
  form.dataset.id=id;
  form.dataset.token=crypto.randomUUID();
  reviewed=[];
  delete form.dataset.savings;
  form.oninput=form.onchange=null;
  collect=null;
  dialog.showModal();
  dialog.scrollTop=0;
}
// Forms with repeated rows set collect to add those rows to the saved details.
let collect, lastItem;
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

async function memberAction(action,id,row) {
  if(!admin()) throw Error('Super admin access required.');
  if(action==='delete_group'||action==='delete_member') {
    const group=action==='delete_group';
    const name=group?row.name:profile.client.name;
    const message=group?'Only an empty group without transactions can be deleted.':
      'Only a member without financial history can be deleted. Use Exit member to close an account with history.';
    show(action,id,group?'Delete group':'Delete member','<p class="quote">'+esc(name)+'</p><p>'+message+'</p>','Confirm deletion');
    return;
  }
  const c=profile.client;
  const loans=profile.loans.filter(l=>l.balance>0);
  const credits=profile.extra.credits;
  const balance=loans.reduce((sum,l)=>sum+l.balance,0);
  if(action==='exit_member') {
    const pending=profile.extra.receipts.some(r=>r.status==='pending');
    const stop=balance||profile.excess||pending;
    const summary='<p class="quote">'+esc(c.name)+' · Savings '+money(profile.savings)+'<br>Loans '+money(balance)+' · Excess '+money(profile.excess)+'</p>';
    if(stop) {
      show(action,'','Exit member',summary+'<p>Clear outstanding loans, excess credit and pending entries before closing the account.</p>'+
        (balance?'<p>Use Transfer funds to apply savings or a contribution from another member in the group.</p>':''));
      $('submit').hidden=true;
      return;
    }
    const group=state.groups.find(g=>g.id===c.team);
    const items=profile.savings>0?(await desk('choices')).items.filter(i=>i.branch===group.branch&&i.stock>0&&i.price===profile.savings):[];
    const asset=profile.savings>0?items.length?choose('item','Asset to hand over',items.map(i=>[i.id,i.name+' · '+money(i.price)])):
      '<p class="warning">Add an available asset worth '+money(profile.savings)+' to this branch’s inventory first.</p>':'';
    show(action,'','Exit member',summary+asset+tick('confirmed','Confirm the final balance and close this account',false,'required'),'Close account');
    $('submit').hidden=profile.savings>0&&!items.length;
    return;
  }
  const members=await desk('sheet',c.team);
  const options=members.map(m=>[m.id,m.name+' · '+m.reference]);
  const sources=[['savings','Savings · '+money(profile.savings)],['contribution','New cash contribution for another member'],...profile.loans.filter(l=>credits[l.id]>0)
    .map(l=>[l.id,l.item+' · Excess '+money(credits[l.id])])];
  show(action,'','Transfer funds','<p class="quote">From '+details(c.name,c.reference)+'</p>'+
    choose('from','Source account',sources,'savings')+choose('target','To member in this group',options,c.id)+
    '<div id="destination"></div>'+amount('amount','Amount (KSh)')+must('reason','Reason')+
    '<p class="muted">The transfer is recorded on both accounts. A loan payment reduces the balance immediately.</p>','Confirm transfer');
  const destinations=()=>{
    const recipient=members.find(m=>m.id===form.elements.target.value);
    const own=recipient?.id===c.id;
    const cashContribution=form.elements.from.value==='contribution';
    const targets=cashContribution||own&&form.elements.from.value==='savings'?[]:[['savings','Savings']];
    for(const l of recipient?.loans||[]) {
      if((!cashContribution||!own)&&l.id!==form.elements.from.value&&l.balance>l.credit) targets.push([l.id,l.item+' · '+money(l.balance-l.credit)+' remaining']);
    }
    $('destination').innerHTML=choose('to','Destination account',targets,targets.length===1?targets[0][0]:'');
    if(cashContribution) $('destination').insertAdjacentHTML('beforeend',must('ref','Cash receipt number'));
    if(!targets.length) $('destination').insertAdjacentHTML('beforeend','<p class="muted">Select another member or a different source account.</p>');
    form.elements.amount.max=cashContribution?'':form.elements.from.value==='savings'?profile.savings:credits[form.elements.from.value];
  };
  form.onchange=e=>{if(['target','from'].includes(e.target.name)) destinations()};
  destinations();
  collect=data=>{
    data.source=['savings','contribution'].includes(data.from)?data.from:'excess';
    data.destination=data.to==='savings'?'savings':'loan';
    if(data.source==='excess') data.source_loan=data.from;
    if(data.destination==='loan') data.target_loan=data.to;
    delete data.from;
    delete data.to;
  };
}

async function openForm(action,id) {
  const row=id&&Array.isArray(sectionData)?sectionData.find(r=>r.id===id)||{}:{};
  if(marketingActions.includes(action)) return marketingForm(action,id);
  if(staffActions.includes(action)||action==='employee') return employeeForm(action,id);
  if(['transfer','exit_member','delete_group','delete_member'].includes(action)) return memberAction(action,id,row);
  if(action==='group') {
    const g=state.groups.find(x=>x.id===id)||{};
    const officers=setup.officers.filter(o=>!g.branch||o.branch===g.branch).map(o=>[o.id,o.name]);
    show(action,id,id?'Edit group':'New group',(id?`<p class="quote">M-Pesa account code <strong>${esc(g.code)}</strong></p>`:'<p class="muted">An M-Pesa account code is created when you save.</p>')+
      pair(opt('number','Group number',g.number??'','number','min="1" step="1"'),must('name','Group name',g.name))+
      (id?'':branchField())+
      pair(choose('weekday','Meeting day',days.map((d,i)=>[i+1,d]),g.weekday),opt('meeting_time','Meeting time',(g.meeting_time||'14:00').slice(0,5),'time'))+
      opt('location','Meeting location',g.location)+
      pair(opt('chairman_name','Chairman name',g.chairman_name),opt('chairman_phone','Chairman phone',g.chairman_phone,'tel'))+
      pair(opt('secretary_name','Secretary name',g.secretary_name),opt('secretary_phone','Secretary phone',g.secretary_phone,'tel'))+
      pair(opt('treasurer_name','Treasurer name',g.treasurer_name),opt('treasurer_phone','Treasurer phone',g.treasurer_phone,'tel'))+
      choose('officer','Assigned loan officer',officers,g.officer,'')+(id?'':referral('Recruited by'))+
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
      heading('Group')+pair(!id||admin()?choose('team','Group',groupOptions(),c.team):'',opt('reference','Member number',c.reference,'text','placeholder="Created if left blank"'))+
      pair(opt('registered_on','Date of registration',c.registered_on||(id?'':state.today),'date','max="'+state.today+'"'),id?choose('active','Status',[['true','Active'],['false','Inactive']],String(c.active)):'')+
      (id?'':referral('Recruited by'))+'<div id="guarantorFields">'+heading('Guarantors')+'<div id="rows"></div><button type="button" class="secondary" id="add">Add second guarantor</button></div>'+
      (id?'':heading('Registration')+(admin()?tick('existing','Existing member with an old loan (registration already paid)'):'')+
        (fee?'<div id="registrationPayment">'+tick('received',money(fee)+' registration fee received',false,'required')+'</div>':'')),id?'Save':'Register member');
    form.oninput=e=>{
      if(['name','phone','national_id','team'].includes(e.target.name)) {
        $('memberMatches')?.remove();
        reviewed=[];
      }
    };
    const host=$('rows');
    const add=rowEditor(host,g=>pair(cell('name','Guarantor name',g.name),cell('national_id','National ID',g.national_id))+pair(cell('phone','Phone',g.phone,'tel'),cell('location','Location or village',g.location))+
      cellSelect('relationship','Relationship',same(relations),g.relationship||'Friend'),guarantors.length?guarantors:[{}]);
    $('add').onclick=()=>{if(host.children.length<2) add()};
    form.onchange=e=>{
      if(e.target.name!=='existing') return;
      if(form.elements.received) {
        form.elements.received.required=!e.target.checked;
        $('registrationPayment').hidden=e.target.checked;
      }
      $('guarantorFields').hidden=e.target.checked;
      form.elements.national_id.required=!e.target.checked;
    };
    collect=data=>{
      data.guarantors=data.existing?[]:rowValues(host).filter(g=>g.name.trim()||g.national_id.trim()||g.phone.trim());
      ['phone'].forEach(k=>data[k]=data[k].replace(/\s+/g,''));
    };
  } else if(action==='item') {
    show(action,id,id?'Edit item':'Add item',(id?'':branchField())+must('name','Item name',row.name)+
      pair(choose('category','Category',same(itemCategories),row.category),must('stock','Quantity in stock',row.stock??0,'number','min="0" step="1"'))+
      pair(cash('cost','Buying price per unit (KSh)',row.cost),must('price','Loan price per unit (KSh)',row.price,'number','min="0.01" step="0.01"'))+
      must('reorder_level','Reorder level',row.reorder_level??5,'number','min="0" step="1"')+'<div id="quote" class="quote"></div>'+(id?'':'<button type="submit" class="secondary wide" id="again">Save and add another</button>'));
    if(!id&&lastItem) {
      if(form.elements.branch) form.elements.branch.value=lastItem.branch;
      form.elements.category.value=lastItem.category;
    }
    form.elements.name.focus();
    form.oninput=()=>{
      const n=k=>Number(form.elements[k].value||0);
      $('quote').textContent='Stock value at cost '+money(n('stock')*n('cost'))+' · At loan price '+money(n('stock')*n('price'));
    };
    form.oninput();
    collect=data=>{if(id) data.was=String(row.stock); else lastItem=data};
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
      pair(rate('interest_rate','Monthly interest (%)',r.interest_rate),rate('deposit_rate','Savings requirement (%)',r.deposit_rate,99))+
      pair(rate('fee_rate','Processing fee (%)',r.fee_rate),must('registration_fee','Registration fee (KSh)',r.registration_fee,'number','min="0" step="0.01"'))+
      pair(must('min_saving','Minimum meeting saving (KSh)',r.min_saving,'number','min="0" step="0.01"'),must('max_loans','Active loans per member',r.max_loans,'number','min="1" max="20" step="1"'))+
      must('max_weeks','Maximum loan term (weeks)',r.max_weeks,'number','min="1" max="156" step="1"'));

  } else if(action==='entry') {
    const loans=profile.loans.filter(l=>l.balance>0);
    show(action,'','Record payment and savings',`<p class="quote">Savings ${money(profile.savings)} · Excess credit ${money(profile.excess)}</p>`+
      (loans.length&&can('record_repayments')?choose('loan','Loan',loans.map(l=>[l.id,l.item+' · '+money(l.balance)+' balance · '+money(l.due)+' due']),loans[0].id,'')+cash('payment','Loan repayment (KSh)'):'')+
      (can('record_savings')?cash('saving','Savings (KSh)')+choose('source','Savings source',[['meeting','Group meeting · minimum '+money(setup.rules.min_saving)],['shop','Shop deposit']],'meeting'):'')+
      dateField()+opt('note','Note (optional)')+'<div id="quote" class="quote"></div>',admin()?'Post to account':state.staff.role==='officer'?'Save payment and savings':'Submit for approval');
    form.oninput=e=>{
      if(e?.target.name!=='duplicate_reason') {
        $('entryMatches')?.remove();
        reviewed=[];
      }
      const n=k=>Number(form.elements[k]?.value||0);
      const l=loans.find(x=>x.id===form.elements.loan?.value);
      const now=l?Math.min(n('payment'),l.due):0;
      $('quote').innerHTML='Total received '+money(n('payment')+n('saving'))+(l&&n('payment')?'<br>'+money(now)+' clears the amount due'+(n('payment')>now?' · '+money(n('payment')-now)+' kept as credit for coming instalments':''):'')+
        (n('saving')?admin()?'<br>Savings after entry '+money(profile.savings+n('saving')):'<br>Savings awaiting approval '+money(n('saving')):'');
    };
  } else if(action==='charge') {
    show(action,'','Other charge',must('note','Description')+pair(amount('amount','Amount received (KSh)'),dateField()),admin()?'Post to account':'Submit for approval');
  } else if(action==='reverse') {
    const r=profile?.extra.receipts.find(x=>x.id===id)||{kind:page==='savings'?'saving':'payment',details:{amount:row.amount}};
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
  } else if(action==='confirm') {
    const {payments}=await desk('choices'), team=row.details.team;
    const receipts=payments.filter(p=>p.team===team&&Number(p.amount)===Number(row.amount));
    show(action,id,'Confirm remittance received',line('Group','',esc(row.name))+line('M-Pesa code','',esc(row.reference))+line('Meeting date','',dateLabel(row.day))+line('Expected from the meeting','',row.expected==null?'—':money(row.expected))+line('Amount received','','<strong>'+money(row.amount)+'</strong>')+
      (receipts.length?choose('payment','Link to M-Pesa receipt (optional)',receipts.map(p=>[p.id,p.ref+' · '+money(p.amount)]),receipts.length===1?receipts[0].id:'',''):'')+'<p class="muted">Check your Paybill statement before confirming.</p>','Confirm received');
  } else if(action==='decline') {
    show(action,id,'Reject remittance','<p>The person who recorded it can enter it again correctly.</p>'+must('reason','Reason'),'Reject');
  } else if(action==='restock') {
    show(action,id,'Restock · '+esc(row.name),`<p class="quote">${row.stock} in stock now</p>`+must('units','Units to add',1,'number','min="1" step="1"')+'<p class="muted">To record the supplier and cost as well, use Purchases.</p>','Add stock');
  } else if(['delete_item','delete_vendor','delete_expense'].includes(action)) {
    show(action,id,'Delete '+esc(row.name||row.description),'<p>This removes it from the list. A record of the deletion stays in the Audit Log.</p>','Delete');
  } else await orderForm(action,id);
}
async function orderForm(action,id) {
  const pending=id?(sectionData.find(r=>r.id===id)):null;
  const d=pending?.details||{};
  const stock=action==='order'&&!(pending&&!d.items);
  const person=pending?null:profile?.client;
  const items=stock?(await desk('choices')).items:[];
  if(stock&&!items.length) return status('Add items to the inventory first.',true);
  const team=person?.team;
  let branch=pending?items.find(i=>i.id===d.items?.[0].item)?.branch:state.groups.find(g=>g.id===team)?.branch;
  const heads=pending||person?'':
    choose('team','Group',groupOptions())+choose('client','Applicant',[]);
  show(action,id||'',pending?'Edit loan application':'Sold Items Loan Form',heads+
    '<div id="applicant"></div>'+dateField(d.date,'Application date')+(stock?heading('Items')+'<div id="rows"></div><button type="button" class="secondary" id="add">Add another item</button>':pair(must('item','Item',d.item),must('price','Principal amount (KSh)',d.price,'number','min="0.01" step="0.01"')))+
    pair(must('purpose','Loan purpose',d.purpose),opt('landmark','Nearest landmark',d.landmark))+
    referral('Promoted by',d.agent)+
    heading('Loan terms')+loanTerm(d.weeks)+
    '<div id="quote" class="quote"></div>'+opt('signature','Applicant sign (name or initials)',d.signature)+area('note','Notes',d.note),pending?'Save changes':'Submit for approval');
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
  const applicant=(c,g)=>{
    const branch=state.branches.find(b=>b.id===g?.branch);
    const officer=setup.officers.find(o=>o.id===g?.officer);
    $('applicant').innerHTML=g?'<p class="quote">'+details(branch?.name,g.name,officer?.name||state.staff.name)+
      '<br>'+details(g.location,days[g.weekday-1],g.meeting_time?.slice(0,5))+
      (c?'<br>'+details(c.name,c.phone,c.reference,c.savings!=null?money(c.savings)+' saved':''):'')+'</p>':'';
    if(c?.savings!=null) form.dataset.savings=c.savings;
    else delete form.dataset.savings;
    form.oninput();
  };
  if(person) applicant({...person,savings:profile.savings},state.groups.find(g=>g.id===person.team));
  if(pending) applicant(pending,state.groups.find(g=>g.name===pending.team));
  if(form.elements.team) form.elements.team.onchange=async e=>{
    try {
      branch=state.groups.find(g=>g.id===e.target.value)?.branch;
      if(stock) fill([{}]);
      const chosen=e.target.value;
      const group=state.groups.find(g=>g.id===chosen);
      form.elements.client.innerHTML='<option value="">Select</option>';
      applicant(null,group);
      const members=chosen?await desk('sheet',chosen):[];
      if(!dialog.open||form.elements.team?.value!==chosen) return;
      form.elements.client.onchange=()=>applicant(members.find(m=>m.id===form.elements.client.value),group);
      form.elements.client.innerHTML='<option value="">Select</option>'+members.map(m=>`<option value="${m.id}">${esc(m.name+' · '+m.reference+' · '+m.phone+' · '+money(m.savings)+' saved')}</option>`).join('');
    } catch(error) {$('error').textContent=error.message}
  };
  if(pending) form.oninput();
  collect=data=>{data.weeks=Number(data.months)*4; if(stock) data.items=rowValues(host); if(person) data.client=person.id};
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
function forgotPassword() {
  const email=screen.querySelector('[name=email]')?.value||'';
  screen.innerHTML=`<form class="panel login"><h1>Forgot password?</h1>
    ${must('email','Staff email',email,'email','autocomplete="username"')}
    <button type="submit">Send reset link</button>
    ${btn('signin','Back to sign in')}</form>`;
  const reset=screen.querySelector('form');
  reset.onsubmit=async event=>{
    event.preventDefault();
    const button=reset.querySelector('button');
    button.disabled=true;
    status('Sending reset link…');
    try {
      await requestReset(reset.elements.email.value);
      if(!reset.isConnected) return;
      login();
      status('If this email is registered, a password reset link will arrive shortly. Check your inbox and spam folder.');
    } catch(error) {
      if(!reset.isConnected) return;
      status(error.status===429?'Please wait a minute before requesting another link.':
        'Could not request a reset link. Check your connection and try again.',true);
      button.disabled=false;
    }
  };
}
function invalidLink() {
  login();
  status('This link is invalid or has expired. For a new password reset link, choose Forgot password.',true);
}
async function resetPassword(token) {
  if(!token) return invalidLink();
  status('Checking your reset link…');
  let email;
  try {
    email=await recoveryAccount(token);
  } catch(error) {
    if(error.status===401||error.status===403||error.status===400) return invalidLink();
    login();
    status('Could not check the link. Reopen it from your email when connected.',true);
    return;
  }
  if(!email) return invalidLink();
  status();
  screen.innerHTML=`<form class="panel login"><h1>Set a new password</h1>
    <p>Resetting the password for <strong>${esc(email)}</strong></p>
    ${field('password','New password','password','autocomplete="new-password" minlength="8"')}
    ${field('confirmation','Confirm new password','password','autocomplete="new-password" minlength="8"')}
    <button type="submit">Update password</button>
    ${btn('signin','Back to sign in')}</form>`;
  const reset=screen.querySelector('form');
  reset.onsubmit=async event=>{
    event.preventDefault();
    const {password,confirmation}=reset.elements;
    if(password.value!==confirmation.value) return status('Passwords do not match.',true);
    const button=reset.querySelector('button');
    button.disabled=true;
    status('Updating password…');
    try {
      await changePassword(token,password.value);
      login();
      status('Password updated. Sign in with your new password.');
    } catch(error) {
      if(error.status===401||error.status===403||error.code==='session_not_found') return invalidLink();
      status(error.status===422||error.status===400?error.message:'Could not confirm the password change. Try signing in with your new password.',true);
      button.disabled=false;
    }
  };
}

function login(register=false) {
  document.body.classList.remove('workspace','menu-open');
  page='dashboard';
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
    ${register?'':btn('forgot','Forgot password?','','plain')}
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
        await registerBusiness(data);
      } else await signIn(data.get('email'),data.get('password'));
      await refresh();
      if(register) status('Business created. Open Staff & Permissions to add your first branch.');
    } catch(e) { status(e.message,true); button.disabled=false; }
  };
}
async function refresh(selected=null) {
  const request=++version;
  const missing=error=>{
    if(error.code==='PGRST202'||/Unknown section|Could not find the function/.test(error.message)) return null;
    throw error;
  };
  const [result,extra,queue]=await Promise.all([rpc('pv_view',{selected,search:'',page_no:0}),desk(selected?'member':'setup',selected).catch(missing),list('waiting').catch(missing)]);
  if(request!==version) return;
  if(queue) waiting=queue.remittance+Object.values(queue.requests).reduce((a,b)=>a+b,0);
  if(selected) {
    profile={...result,extra:extra||{guarantors:[],receipts:[]}};
    showProfile();
    return;
  }
  state=result;
  setup=extra;
  renderPending();
  checkSaves();
  profile=null;
  renderNavigation();
  screen.oninput=null;
  if(setup&&page==='dashboard'&&state.staff.role==='officer'&&!state.groups.length) {
    screen.innerHTML='<h1>Dashboard</h1><div class="panel"><p>No groups are assigned to you yet. Ask your administrator to assign your groups.</p></div>';
    return;
  }
  if(!setup||!queue) {
    screen.innerHTML='<h1>Database update needed</h1><div class="panel"><p>Run '+(setup?'009_matching_tabs.sql':'007_matching_forms.sql')+' in the Planet Victory SQL Editor, then refresh.</p></div>';
    return;
  }
  if(!setup.meeting_accounts) {
    screen.innerHTML='<h1>Database update needed</h1><p>Install 014_meeting_accounts.sql in Planet Victoria, then refresh.</p>';
    return;
  }
  await openSection();
}
function showProfile() {
  const c=profile.client;
  const active=profile.loans.filter(l=>l.balance>0), extra=profile.extra;
  const total=active.reduce((sum,l)=>sum+l.balance,0);
  const group=state.groups.find(g=>g.id===c.team);
  const tabs={
    overview:()=>panel('Member details',line('Personal',details(c.gender,c.date_of_birth&&'Born '+dateLabel(c.date_of_birth),c.email,c.address,c.town)||'—','')+line('Work',details(c.occupation,c.employer,c.income&&money(c.income)+' income')||'—','')+
      line('Registered',c.registered_on?dateLabel(c.registered_on):'—','')+extra.guarantors.map(g=>line('Guarantor · '+esc(g.name),details('ID '+g.national_id,g.phone,g.location,g.relationship),'')).join('')),
    payments:()=>panel('Recorded payments',extra.receipts.map(r=>line(kinds[r.kind]+' · '+money(r.details.amount),dateLabel(r.details.meeting||r.details.date||r.created_at)+' · '+esc(r.status)+' · By '+esc(r.submitted)+small(details(r.details.ref,r.details.treasurer,r.details.officer_signed==='true'&&r.details.officer))+(r.details.note?' · '+esc(r.details.note):''),
      admin()&&r.status==='approved'&&r.reversible?btn('reverse','Reverse',r.id):'')).join('')),
    transactions:()=>panel('Latest transactions',profile.entries.map(entry=>line(esc(entry.note),esc(entry.account)+' · '+dateLabel(entry.paid_on),`<span class="value">${entry.amount<0?'−':'+'}${money(Math.abs(entry.amount))}</span>`)).join('')),
    loans:()=>profile.loans.map(l=>panel(esc(l.item)+' · '+esc(l.legacy_ref||'L-'+l.id.replaceAll('-','').slice(0,12).toUpperCase()),`<div class="facts">${[[l.legacy_ref?'Type':'Loan value',l.legacy_ref?'Old loan':money(l.price)],[l.legacy_ref?'Balance brought forward':'Total outstanding at issue',money(l.opening)],...(extra.applications?.[l.id]?[['Purpose',esc(extra.applications[l.id].purpose||'—')],['Interest',money(l.interest)+' · '+extra.applications[l.id].monthly_rate+'% monthly'],['Processing fee',money(extra.applications[l.id].fee)],['Term',extra.applications[l.id].weeks+' weeks']]:[]),['Excess credit',money(extra.credits?.[l.id]||0)],['Weekly payment',money(l.weekly)],['Issued',dateLabel(l.issued)],[l.legacy_ref?'First payment after import':'First due',dateLabel(l.first_due)],[l.legacy_ref?'Paid since import':'Total paid',money(l.opening-l.balance)],['Remaining balance',money(l.balance)],['Due now',l.due?'<span class="warning">'+money(l.due)+'</span>':'Up to date']].map(([k,v])=>`<div><small>${k}</small><strong>${v}</strong></div>`).join('')}</div>
      <div class="bar"><i style="width:${Math.min(100,Math.round((l.opening-l.balance)/l.opening*100))}%"></i></div><div class="actions">${btn('schedule','View schedule',l.id)}</div>`)).join('')||panel('Loans','')
  };
  screen.innerHTML=`${btn('page','← '+labels[page],page,'plain')}
    <div class="row"><div><h1>${esc(c.name)}</h1><small>${esc(c.reference)} · ${esc(group?.name)} · ${esc(c.phone)}${c.national_id?' · ID '+esc(c.national_id):''}</small></div>
    <div class="actions">${state.staff.role!=='assistant'?btn('client','Edit',c.id):''}${admin()?btn('delete_member','Delete member',c.id):''}${admin()&&c.active?btn('transfer','Transfer funds')+btn('exit_member','Exit member'):''}${can('record_savings')||can('record_repayments')&&active.length?btn('entry','Record payment and savings','','primary'):''}${c.active!==false?oldLoanButton():''}${btn('charge','Charge')}${can('submit_orders')?btn('order','From inventory')+btn('loan','Apply for loan'):''}</div></div>
    ${cards([['Loan balance',money(total)],['Available savings',money(profile.savings)],['Excess credit',money(profile.excess)],['Charges paid',money(profile.charges)]])}
    ${c.active===false?'<p class="warning">This member is inactive.</p>':''}
    <div class="tabs" role="tablist">${[['overview','Overview'],['payments','Savings & repayments ('+extra.receipts.length+')'],['loans','Loans ('+profile.loans.length+')'],['transactions','All transactions']].map(([id,name])=>`<button type="button" role="tab" aria-selected="${profileTab===id}" data-do="profile_tab" data-id="${id}">${name}</button>`).join('')}</div>
    ${tabs[profileTab]()}`;
}
function showError(e){ status(e.message,true); }
function preview(container=form,event,itemPrice) {
  const r=setup.rules, input=name=>container.querySelector('[name='+name+']');
  const price=itemPrice??Number(input('price').value);
  const months=Number(input('months').value), weeks=months*4;
  const weekly=input('weekly');
  weekly.value='';
  if(!(price>0&&months>0)) {
    $('quote').textContent=price>0?'Enter the loan term in months.':'';
    return;
  }
  if(!Number.isInteger(weeks)||weeks>r.max_weeks) {
    $('quote').textContent='Choose a term of up to '+r.max_weeks+' weeks in whole weeks.';
    return;
  }
  const round=n=>Math.round((n+Number.EPSILON)*100)/100;
  const deposit=round(price*r.deposit_rate/100), fee=round(price*r.fee_rate/100);
  const interest=round(price*r.interest_rate*months/100);
  const total=round(price+interest+fee);
  weekly.value=Math.ceil(total*100/weeks-1e-8)/100;
  const last=round(total-Number(weekly.value)*(weeks-1));
  $('quote').innerHTML=`Principal ${money(price)} · ${weeks} weeks<br>
    Interest ${r.interest_rate}% × ${months} months = ${money(interest)}<br>
    Processing fee ${r.fee_rate}% = ${money(fee)} · Total charges ${money(interest+fee)}<br>
    <strong>Total outstanding ${money(total)}</strong><br>
    Weekly payment ${money(weekly.value)}${last!==Number(weekly.value)?' · Final payment '+money(last):''}<br>
    Total paid ${money(0)} · Remaining balance ${money(total)}<br>
    Required savings ${money(deposit)} · Savings stay intact`+
    (container===form&&Number(container.dataset.savings)<deposit?'<br>Shortfall '+money(deposit-Number(container.dataset.savings))+'. Approval will wait for sufficient savings.':'');
}
// Old loans use the opening-balance import, never the new-loan quote or issue flow.
function oldLoanButton() {return btn('old_loan','Enter old loan')}
const oldLoanMember=m=>details(m.reference,m.phone,m.national_id,m.group_name||state.groups.find(g=>g.id===m.team)?.name||m.team);
function nextMeeting(weekday) {
  const d=new Date(state.today+'T12:00:00Z');
  const daysAhead=(weekday-d.getUTCDay()+7)%7||7;
  d.setUTCDate(d.getUTCDate()+daysAhead);
  return d.toISOString().slice(0,10);
}
function oldLoanPicker() {
  show('old_loan','','Enter old loan',`
    <label>Find member<input type="search" id="oldSearch" placeholder="Name, phone, ID or reference" autocomplete="off"></label>
    ${choices$('oldGroup','All groups',groupOptions(),'')}
    <div id="oldMatches" aria-live="polite"></div>
    ${admin()?btn('import','Paste rows from Excel or staff'):''}`);
  $('submit').hidden=true;
  const input=$('oldSearch'), group=$('oldGroup'), results=$('oldMatches');
  let timer, serial=0, pageNo=0;
  const search=async()=>{
    const current=++serial;
    results.textContent='Searching…';
    try {
      const data=await list('members',{status:'active',search:cleanName(input.value),group:group.value,page:pageNo});
      if(current!==serial||!results.isConnected) return;
      results.innerHTML=data.rows.map(m=>`<button type="button" class="old-member"><strong>${esc(m.name)}</strong><small>${oldLoanMember(m)}</small></button>`).join('')||
        '<p class="muted">No active members found. Try another name or group.</p>';
      results.querySelectorAll('.old-member').forEach((b,i)=>b.onclick=()=>oldLoanForm(data.rows[i]));
      if(pageNo||data.total>(pageNo+1)*25) {
        const pager=document.createElement('div');
        pager.className='actions';
        pager.innerHTML=(pageNo?'<button type="button" class="secondary">Previous</button>':'')+
          (data.total>(pageNo+1)*25?'<button type="button" class="secondary">Next</button>':'');
        pager.querySelectorAll('button').forEach(b=>b.onclick=()=>{pageNo+=b.textContent==='Next'?1:-1;search()});
        results.append(pager);
      }
    } catch(error) {if(current===serial) results.textContent=error.message}
  };
  input.oninput=()=>{clearTimeout(timer);serial++;pageNo=0;results.textContent='';timer=setTimeout(search,250)};
  group.onchange=()=>{clearTimeout(timer);pageNo=0;search()};
  input.focus();
  search();
}
function oldLoanForm(member) {
  const matching=state.groups.filter(g=>nameKey(g.name)===nameKey(member.team));
  const group=state.groups.find(g=>g.id===(member.group_id||member.team))||(matching.length===1?matching[0]:null);
  const tomorrow=new Date(Date.parse(state.today)+86400000).toISOString().slice(0,10);
  const suggested=group?nextMeeting(group.weekday):'';
  const reference='OLD-'+crypto.randomUUID().slice(0,12).toUpperCase();
  const amountField=(name,label)=>must(name,label,'','number','min="0.01" step="0.01" inputmode="decimal" placeholder="0.00"');
  const identity=`<div class="old-identity"><strong>${esc(member.name)}</strong><small>${oldLoanMember(member)}</small></div>`;
  const body=identity+must('item','Product name','', 'text','placeholder="e.g. Sofa set"')+
    '<small>Type the product as written on the old loan. Inventory can be added later.</small>'+
    pair(amountField('balance','Balance left (KSh)'),amountField('weekly','Weekly payment (KSh)'))+
    (setup.loan_dates?opt('issued','Original issue date (optional)','','date','max="'+state.today+'"')+
      '<small>Use today or an earlier date. Leave blank if unknown.</small>':'')+
    must('nextDue','Next payment date',suggested,'date','min="'+tomorrow+'"')+
    (group?'<small>Next '+days[group.weekday-1]+' meeting. Change it if needed.</small>':'<small>Choose the next payment date after today.</small>')+
    '<details><summary>Arrears or old loan reference</summary>'+
    cash('arrears','Arrears already included in balance (KSh)','0','inputmode="decimal"')+
    opt('ref','Old loan reference','','text','placeholder="Created automatically if blank"')+'</details>'+
    '<p class="muted">Registration, deposit, processing fee and interest were already handled. Enter only the balance still owed.</p>';
  show('old_loan','','Enter old loan',body,'Review loan');
  const inputs=$('fields'), submit=$('submit');
  const entry=inputs.firstElementChild;
  const review=document.createElement('div');
  review.hidden=true;
  inputs.append(review);
  const fields=Array.from(inputs.children).filter(node=>node!==entry&&node!==review);
  const toggle=editing=>{
    fields.forEach(node=>node.hidden=!editing);
    review.hidden=editing;
    submit.hidden=!editing&&!admin();
    submit.textContent=editing?'Review loan':'Save old loan';
    $('error').textContent='';
    dialog.scrollTop=0;
  };
  const existing=member.items||(profile?.client.id===member.id?profile.loans.filter(l=>l.balance>0).map(l=>l.item).join(', '):'');
  let row;
  form.oninput=()=>{$('error').textContent=''};
  form.elements.arrears.oninvalid=()=>{form.elements.arrears.closest('details').open=true};
  oldLoanSubmit=async again=>{
    if(!review.hidden) {
      if(!admin()) return;
      if(row.reviewed) row.duplicate_reason=form.elements.reason_0.value;
      const saved=await submitQueued('pv_action',{action:'import',payload:{rows:[row]},token:form.dataset.token},
        member.name+' · '+row.item+' · '+money(row.balance));
      if(!saved) {dialog.close();return}
      dialog.close();
      status('Saved '+money(row.balance)+' for '+member.name+'.');
      const selected=profile?.client.id;
      try {
        await refresh();
        if(selected) {profileTab='loans';await refresh(selected)}
      } catch {status('Loan saved. Refresh to see the updated balance.',true);return}
      if(again) selected?oldLoanForm(profile.client):oldLoanPicker();
      return;
    }
    const values=Object.fromEntries(new FormData(form));
    row={ref:values.ref.trim()||reference,client:member.reference,item:cleanName(values.item),
      balance:values.balance,weekly:values.weekly,arrears:values.arrears||'0',nextDue:values.nextDue};
    if(values.issued) {
      if(values.issued>state.today) throw Error('The issue date cannot be in the future.');
      row.issued=values.issued;
    }
    if(!row.item) throw Error('Enter the item name.');
    if(profile?.client.id===member.id&&profile.loans.some(l=>l.legacy_ref===row.ref)) throw Error('This loan reference is already on the member account.');
    if([row.item,row.ref,row.client].some(text=>/[\t\r\n]/.test(text))) throw Error('Remove tabs or line breaks from the item or reference.');
    if(![row.balance,row.weekly,row.arrears].every(v=>/^\d{1,12}(\.\d{1,2})?$/.test(v))) throw Error('Use amounts with up to two decimal places.');
    if(Number(row.arrears)>Number(row.balance)) throw Error('Arrears cannot exceed the balance left.');
    if(row.nextDue<=state.today) throw Error('Choose a payment date after today.');
    const sameItem=existing.split(', ').some(item=>nameKey(item)===nameKey(row.item));
    const matches=admin()?await reviewImports([row]):[];
    review.innerHTML=`<div class="quote"><small>Balance to carry forward</small><strong>${money(row.balance)}</strong></div>
      ${line('Item',esc(row.ref),esc(row.item))}
      ${line('Weekly payment','',money(row.weekly))}
      ${row.issued?line('Original issue date','',dateLabel(row.issued)):''}
      ${line('Next payment','',dateLabel(row.nextDue))}
      ${line('Arrears','Included in balance',money(row.arrears))}
      ${matches[0]||''}
      ${sameItem?'<p class="warning">This member already has a loan for this item. Check the reference before saving.</p>':''}
      <div class="actions"><button type="button" class="secondary" id="oldEdit">Edit details</button>
      ${admin()?'<button type="submit" class="secondary" id="again">Save and add another</button>':'<button type="button" id="oldCopy">Copy for super admin</button>'}</div>`;
    $('oldEdit').onclick=()=>toggle(true);
    if(!admin()) {
      const text=[row.ref,row.client,row.item,row.balance,row.weekly,row.arrears,row.nextDue,...(row.issued?[row.issued]:[])].join('\t');
      review.insertAdjacentHTML('beforeend','<p class="muted">Send this row to your super admin for review and posting.</p><textarea id="oldRow" aria-label="Loan row" readonly rows="3"></textarea>');
      $('oldRow').value=text;
      $('oldCopy').onclick=async()=>{
        try {await navigator.clipboard.writeText(text);$('oldCopy').textContent='Copied'}
        catch {$('oldRow').select();$('error').textContent='Copy the selected row and send it to your super admin.'}
      };
    }
    toggle(false);
  };
  form.elements.namedItem('item').focus();
}
let oldLoanSubmit;
async function edit(action,id) {
  const branch=select('branch','Branch',state.branches.map(b=>[b.id,b.name]));
  const fields={
    branch:field('name','Branch name'),
    staff:field('name','Employee name')+field('email','Existing login email','email')+select('role','Role',[['officer','Loan officer'],['assistant','Office assistant']])+branch,
    import:'<label>Paste loan rows<textarea required name="rows" rows="6" placeholder="Paste a row copied by staff or rows from Excel"></textarea></label><p class="muted">Excel columns without headings: loan reference, member reference, item, balance left, weekly payment, arrears, next payment date (YYYY-MM-DD)'+(setup.loan_dates?', optional original issue date (YYYY-MM-DD)':'')+'.</p>',
    approve:'<p>Confirm this approval and post the entries to the client account.</p>',
    reject:'<p>Reject this request?</p>'
  };
  const order=action==='approve'&&sectionData?.find(r=>r.id===id&&r.kind==='loan');
  if(order) {
    const d=order.details;
    if(!d.term_based) throw Error('Edit and save this earlier loan application to review the new terms first.');
    fields.approve='<p class="quote">'+details(order.name,d.item,d.purpose)+'<br>Principal '+money(d.price)+' · Interest '+money(d.interest)+' · Processing fee '+money(d.fee)+'<br>Total outstanding '+money(d.opening)+' · Weekly '+money(d.weekly)+'</p>'+
      (admin()&&setup.loan_dates?must('issued','Loan issue date',state.today,'date','max="'+state.today+'"')+
        '<p class="muted">Use the date the item was handed over. Weekly payments start at the next group meeting. Past instalments may already be due.</p>':
        '<p>The loan starts today. The first payment falls on the next group meeting day.</p>');
  }
  let matches=[];
  if(action==='approve') {
    matches=await rpc('pv_review',{request_id:id});
    if(matches.length&&!admin()) throw Error('Possible duplicate. Ask the super admin to review this order.');
    fields.approve+=matchReview(matches,'duplicate_reason');
  }
  fields.invite=fields.staff.replace('Existing login email','Employee email')+'<p class="muted">Share the invitation link with this employee. It expires in 48 hours.</p>';
  const title=({staff:'Link existing login',invite:'Add employee',branch:'New branch',import:'Import existing loans',approve:'Confirm approval',reject:'Reject request'})[action];
  show(action,id,title,fields[action],({approve:'Confirm approval',reject:'Reject',import:'Review import'})[action]||'Save');
  reviewed=matchIds(matches);
}
const report=r=>status(r.done+(r.skipped===undefined?' approved.':' items added.')+(r.skipped?' '+r.skipped+' already in the branch were skipped.':'')+(r.failed.length?' '+r.failed.length+' not completed: '+[...new Set(r.failed.map(f=>(f.name?f.name+': ':'')+f.message))].slice(0,3).join(' · '):''),Boolean(r.failed.length));
async function approveSelected() {
  const ids=Array.from(document.querySelectorAll('[data-pick]:checked')).map(b=>b.dataset.pick);
  if(!ids.length) return status('Tick the savings, repayments or charges to approve. Loans and remittances are decided one at a time.',true);
  const total=sectionData.filter(r=>ids.includes(r.id)).reduce((sum,r)=>sum+Number(r.amount),0);
  show('approve_many','','Approve '+ids.length+(ids.length===1?' entry':' entries'),'<p>This posts <strong>'+money(total)+'</strong> to member accounts.</p>','Approve '+ids.length);
  collect=data=>{data.ids=ids};
}
function importRows(text) {
  const rows=text.trim().split(/\r?\n/).map((line,index)=>{
    const cols=line.split('\t').map(s=>s.trim());
    if((cols.length!==7 && !(setup.loan_dates&&cols.length===8)) || cols.some(c=>!c) || !/^\d{4}-\d\d-\d\d$/.test(cols[6]) ||
        !cols.slice(3,6).every(n=>/^\d{1,12}(\.\d{1,2})?$/.test(n))) throw Error('Check the columns on row '+(index+1)+'.');
    const [ref,client,item,balance,weekly,arrears,nextDue,issued]=cols;
    if(issued&&(!/^\d{4}-\d\d-\d\d$/.test(issued)||issued>state.today)) throw Error('Check the issue date on row '+(index+1)+'. Use today or earlier.');
    if(nextDue<=state.today) throw Error('Next payment must be after today on row '+(index+1)+'.');
    if(Number(arrears)>Number(balance)) throw Error('Arrears exceed the balance on row '+(index+1)+'.');
    return {ref,client,item:cleanName(item),balance,weekly,arrears,nextDue,...(issued?{issued}:{})};
  });
  if(new Set(rows.map(r=>r.ref)).size!==rows.length) throw Error('Duplicate loan reference.');
  return rows;
}
let batch;
form.onsubmit=async event=>{
  event.preventDefault();
  if(busy) return;
  const {action,id,token}=form.dataset, again=event.submitter?.id==='again';
  if(action==='old_loan') {
    busy=true;
    $('submit').disabled=true;
    try {await oldLoanSubmit(again)}
    catch(error) {
      $('error').textContent=error.code==='23505'?'This loan reference is already in use. Check the member’s loans before trying again.':error.message;
    } finally {busy=false;$('submit').disabled=false}
    return;
  }
  const data=Object.fromEntries(new FormData(form));
  if(id) data.id=id;
  if(['entry','charge','transfer','exit_member','delete_member'].includes(action)) data.client=profile.client.id;
  collect?.(data);
  if(['client','group','item'].includes(action)) data.name=cleanName(data.name);
  if(action==='loan') data.item=cleanName(data.item);
  if(action==='purchase') data.lines.forEach(item=>{if(item.name) item.name=cleanName(item.name)});
  if(action==='match') data.remittance=id;
  const selected=profile?.client.id;
  $('error').textContent='';
  try {
    busy=true;
    $('submit').disabled=true;
    if(action==='client'&&!id&&navigator.onLine&&!await reviewMember(data)) return;
    if(action==='approve'&&reviewed.length) data.reviewed=reviewed;
    if(action==='entry'&&admin()&&navigator.onLine) {
      const matches=await rpc('pv_review',{entry:data});
      const ids=matchIds(matches);
      if(ids.length&&JSON.stringify(ids)!==JSON.stringify(reviewed)) {
        reviewed=ids;
        $('entryMatches')?.remove();
        $('fields').insertAdjacentHTML('beforeend','<div id="entryMatches">'+matchReview(matches,'duplicate_reason')+'</div>');
        $('entryMatches').scrollIntoView({block:'nearest'});
        return;
      }
      if(ids.length) data.reviewed=ids;
    }
    if(action==='import') {
      if(data.rows) {
        batch=importRows(data.rows);
        const matches=await reviewImports(batch);
        const total=batch.reduce((sum,r)=>sum+Math.round(Number(r.balance)*100),0);
        $('fields').innerHTML=`<p>${batch.length} loans · Total opening balance ${money(total/100)}</p>`+
          batch.map((r,i)=>line(esc(r.client+' · '+r.item),
            esc(r.ref)+'<br>'+money(r.weekly)+' weekly · '+money(r.arrears)+' arrears<br>Next payment '+dateLabel(r.nextDue)+(r.issued?'<br>Issued '+dateLabel(r.issued):''),
            '<strong>'+money(r.balance)+'</strong>')+matches[i]).join('');
        $('submit').textContent='Confirm import';
        return;
      }
      batch.forEach((r,i)=>{if(r.reviewed) r.duplicate_reason=data['reason_'+i]});
      data.rows=batch;
    }
    if(officeActions.includes(action)) await rpc('pv_work',{operation:action,data,token});
    else if(action==='import'||[...marketingActions,...staffActions,'employee','transfer','exit_member','delete_group','delete_member','client','group','order','loan','entry','charge','approve','reject','allocate'].includes(action)) {
      const method=action==='import'?'pv_action':'pv_save';
      const args=action==='import'?{action,payload:data,token}:{operation:operationNames[action]||action,data,token};
      const label=$('title').textContent+' · '+(data.name||data.item||profile?.client.name||dateLabel(state.today));
      if(!await submitQueued(method,args,label)) {dialog.close();return}
    } else if(accountActions.includes(action)) await rpc('pv_action',{action,payload:data,token});
    else if(!tableActions.includes(action)) await rpc('pv_save',{operation:operationNames[action]||action,data,token});
    let result;
    if(tableActions.includes(action)) result=await rpc('pv_do',{operation:action,data,token});
    dialog.close();
    const waits=!id&&(['order','loan'].includes(action)||!admin()&&['entry','charge'].includes(action));
    status(waits?(admin()?'Order saved. Open Approvals to issue the loan.':'Submitted for approval.'):['entry','charge','allocate'].includes(action)?'Posted to the member account.':'Saved successfully.');
    if(action==='entry'&&state.staff.role==='officer'&&Number(data.payment)>0) {
      status(Number(data.saving)>0?'Repayment posted. Savings awaiting approval.':'Repayment posted.');
    }
    await refresh();
    if(selected&&action!=='delete_member') await refresh(selected);
    if(result?.failed) report(result);
    if(again) await openForm('item','');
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
    if(action==='forgot') {
      forgotPassword();
    } else if(action==='register'||action==='signin') {
      login(action==='register');
    } else if(action==='retry') {
      await recoverSaves();
    } else if(action==='acknowledge') {
      const item=queued().find(x=>x.args.token===id&&x.error);
      if(item) localStorage.removeItem(item.key);
      renderPending();
    } else if(action==='existing_member') {
      dialog.close();
      profileTab='overview';
      await refresh(id);
    } else if(action==='logout') {
      await signOut();
      state=profile=null;
      renderPending();
      login();
    } else if(action==='copy') {
      const link=location.origin+location.pathname+'#invite='+id;
      await navigator.clipboard.writeText(link);
      status('Invitation link copied. Share it with the invited employee.');
    } else if(action==='reload') await refresh(profile?.client.id);
    else if(action==='page'||action==='collect') {
      page=action==='collect'?'sheet':id;
      sheetGroup=action==='collect'?id:'';
      delete filters[page];
      await refresh();
    } else if(action==='group_members') {
      page='members';
      filters.members={period:null,status:'active',group:id,page:0};
      await refresh();
    } else if(action==='tab'||action==='period') {
      Object.assign(filter(),{[action==='tab'?'status':'period']:id,page:0});
      if(id==='custom') Object.assign(filter(),{from:filter().from||state.today,to:filter().to||state.today});
      await openSection();
    } else if(action==='pageto') {
      filter().page=Number(id);
      await (page==='marketing'?marketingPage():loadTable());
    } else if(action==='export') await exportSheet();
    else if(action==='deposit_import') importDeposits();
    else if(action==='download') await (page==='accounting'?toExcel('Accounting',sectionData):exportTable(page,filter()));
    else if(action==='report_export') await exportTable(id,reportFilter(id));
    else if(action==='report_preview') await previewReport(id);
    else if(action==='template') await itemTemplate();
    else if(action==='old_loan') profile?oldLoanForm(profile.client):oldLoanPicker();
    else if(action==='import_file') importItems();
    else if(action==='schedule') showSchedule((profile?.loans||sectionData).find(l=>l.id===id));
    else if(action==='letter') demandLetter(sectionData.find(l=>l.id===id));
    else if(action==='purchase_detail') purchaseDetail(sectionData.find(r=>r.id===id));
    else if(action==='approve_many') await approveSelected();
    else if(action==='profile_tab') {
      profileTab=id;
      showProfile();
    } else if(action==='profile') {
      profileTab='overview';
      await refresh(id);
    }
    else if(action==='match') await matchForm(action,id);
    else if(forms.includes(action)||tableActions.includes(action)) await openForm(action,id);
    else await edit(action,id);
  } catch(e) {showError(e)}
});
// Refresh only the current account or an idle collection form. Never overwrite an unfinished sheet.
let checkingBalances=false;
async function syncBalances() {
  if(checkingBalances||dialog.open||busy||document.hidden||!navigator.onLine||!state||!setup?.meeting_accounts) return;
  const member=profile?.client.id;
  const meeting=$('meeting');
  if(!member&&(!meeting||!sheetGroup||meeting.querySelector('input:focus')||
    Array.from(meeting.querySelectorAll('[data-client],[data-ref],[data-treasurer],[data-signed]')).some(i=>i.type==='checkbox'?i.checked:i.value))) return;
  const current=version;
  checkingBalances=true;
  try {
    if(member) {
      const result=await rpc('pv_view',{selected:member,search:'',page_no:0});
      if(current!==version||busy||dialog.open||profile?.client.id!==member) return;
      if(JSON.stringify(result.entries)===JSON.stringify(profile.entries)&&result.savings===profile.savings&&
        result.excess===profile.excess&&JSON.stringify(result.loans)===JSON.stringify(profile.loans)) return;
      const extra=await desk('member',member);
      if(current!==version||busy||dialog.open||profile?.client.id!==member) return;
      profile={...result,extra};
      showProfile();
    } else {
      const data=await desk('sheet',sheetGroup);
      if(current!==version||busy||dialog.open||!meeting.isConnected||meeting.matches(':focus-within')||
        Array.from(meeting.querySelectorAll('[data-client],[data-ref],[data-treasurer],[data-signed]')).some(i=>i.type==='checkbox'?i.checked:i.value)) return;
      if(JSON.stringify(data)!==JSON.stringify(sectionData)) {
        const day=meeting.elements.meeting.value;
        sectionData=data;
        collection(data);
        $('meeting').elements.meeting.value=day;
        $('meeting').oninput();
      }
    }
  } catch(error) {
    if(current===version&&error.rejected) showError(error);
  } finally {checkingBalances=false}
}
setInterval(syncBalances,15000);
const invitation=location.hash.match(/^#invite=([a-f0-9-]{36})$/i);
const callback=new URLSearchParams(location.hash.slice(1));
const recovery=callback.get('type')==='recovery';
if(recovery||callback.has('error')||callback.has('access_token')) {
  history.replaceState(null,'',location.pathname+location.search);
}
if(callback.has('error')) invalidLink();
else if(recovery) resetPassword(callback.get('access_token'));
else if(signedIn()) refresh().catch(e=>{login();showError(e)});
else if(invitation) inviteLogin(invitation[1]);
else login();
