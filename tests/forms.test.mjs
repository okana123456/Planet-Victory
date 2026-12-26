import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from './db.mjs';

const guarantors=[{name:'Peter',national_id:'900',phone:'0722'}];
const day=(today,weekday,weeks=0)=>{
  const d=new Date(today+'T12:00:00Z');
  d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7+1-weekday+7)%7-7*weeks);
  return d.toISOString().slice(0,10);
};
test('007 keeps existing records and then supports the fuller forms',async t=>{
  const x=await database();
  const {db,act,work,desk,view,login,client,branch,team,approve,save}=x;
  t.after(()=>db.close());
  // Records made before the upgrade, including requests still waiting.
  await act('saving',{client,amount:9000,source:'shop'}); await approve();
  await act('loan',{client,item:'Fridge',price:10000,weekly:1000}); await approve();
  await work('item',{branch,name:'Sofa',price:10000,stock:3});
  await work('vendor',{branch,name:'Supplier',phone:'1'});
  await work('order',{client,item:(await desk('inventory'))[0].id,weekly:1000});
  await work('mpesa',{branch,team,ref:'OLD',amount:100});
  await act('saving',{client,amount:70,source:'shop'});
  const before=await view(client);
  await x.upgrade();
  const after=await view(client);
  for(const k of ['savings','excess','charges']) assert.equal(after[k],before[k]);
  assert.deepEqual(after.loans,before.loans);
  await assert.rejects(x.upgrade(),/already exists/);
  await db.exec('rollback');
  const item=(await desk('inventory'))[0].id, vendor=(await desk('suppliers'))[0].id;
  const loan=after.loans[0].id, today=(await view()).today;

  // Orders waiting from before the upgrade still issue and take one unit of stock.
  for(const r of (await view()).requests) await save('approve',{id:r.id});
  assert.equal((await desk('inventory'))[0].stock,2);
  assert.equal((await view(client)).savings,2070);

  // Admin entries post at once; other staff wait.
  await save('entry',{client,loan,payment:'500',saving:'100',source:'meeting',date:today,note:'Cash'});
  let p=await view(client);
  assert.equal(p.savings,2170);
  assert.equal(p.excess,500);
  assert.equal((await view()).pending,0);
  await login('officer');
  await save('entry',{client,loan,payment:'200',saving:'',date:today});
  assert.equal((await view()).pending,1);
  await assert.rejects(save('approve',{id:(await view()).requests[0].id}),/super admin/);
  await assert.rejects(save('entry',{client,payment:'',saving:'0'}),/repayment, a saving/);
  await assert.rejects(save('entry',{client,saving:'60',date:'2099-01-01'}),/future/);
  await assert.rejects(save('entry',{client,saving:'20',source:'meeting'}),/Minimum/);
  await assert.rejects(save('entry',{client,loan,payment:'99999'}),/more than the KSh/);
  await login('admin');
  await save('approve',{id:(await view()).requests[0].id});
  assert.equal((await view(client)).excess,700);

  // Instalments use advance money, and a reversal puts everything back.
  await db.exec('update pv.loans set first_due=pv.today()');
  const owed=async()=>{const v=await view(client);return v.loans.reduce((s,l)=>s+l.balance,0)-v.excess};
  p=await view(client);
  const start=await owed();
  assert.equal(p.excess,0);
  await save('entry',{client,loan,payment:'1500'});
  assert.equal(await owed(),start-1500);
  const receipt=(await desk('member',client)).receipts.find(r=>r.details.amount===1500);
  await assert.rejects(save('reverse',{id:receipt.id,reason:''}),/reason/);
  await save('reverse',{id:receipt.id,reason:'Typing error'});
  assert.equal(await owed(),start);
  await assert.rejects(save('reverse',{id:receipt.id,reason:'Again'}),/cannot be reversed/);
  const ledger=async()=>(await db.query("select (select sum(amount) from pv.entries where account='loan')=(select sum(balance) from pv.loans) ok, (select coalesce(sum(amount),0) from pv.entries where account='excess')>=0 credit")).rows[0];
  assert.deepEqual(await ledger(),{ok:true,credit:true});
  const saved=(await desk('member',client)).receipts.find(r=>r.kind==='saving'&&r.details.amount===100);
  await save('reverse',{id:saved.id,reason:'Wrong member'});
  assert.equal((await view(client)).savings,2070);

  // Collection sheet checks.
  const meeting=day(today,3), rows=[{client,kind:'saving',amount:'50'},{client,kind:'payment',loan,amount:'300'}];
  await login('officer');
  await assert.rejects(save('sheet',{team,meeting:day(today,4),rows}),/meets on Wednesday/);
  await save('sheet',{team,meeting,rows});
  await assert.rejects(save('sheet',{team,meeting,rows}),/already has this/);
  assert.equal(await desk('expected',team,0,meeting),350+(meeting===today?200:0));
  await save('remittance',{team,date:meeting,ref:'rem1',amount:'340'});
  assert.equal((await desk('remittance'))[0].expected,350+(meeting===today?200:0));
  await login('admin');
  for(const r of (await view()).requests) await save('reject',{id:r.id});
  await save('sheet',{team,meeting,rows});
  assert.equal((await view()).pending,0);

  // Group, member and guarantor details.
  await save('group',{branch,name:'Imani',weekday:'5',number:'2',meeting_time:'14:00',location:'Hall',chairman_name:'Ann',officer:(await desk('setup')).officers[0].id});
  const imani=(await view()).groups.find(g=>g.name==='Imani');
  assert.match(imani.code,/^\d{4}$/);
  await save('group',{id:imani.id,name:'Imani A',weekday:'5',active:'true',officer:''});
  assert.equal((await view()).groups.find(g=>g.id===imani.id).officer,null);
  assert.equal((await view()).groups.find(g=>g.id===imani.id).location,'Hall');
  await assert.rejects(save('group',{id:team,active:'false'}),/unpaid loans/);
  const person={team:imani.id,name:'Zed',phone:'0711',national_id:'123',received:'true',gender:'Male',income:'5000',reference:'',guarantors};
  await assert.rejects(save('member',{...person,guarantors:[]}),/guarantor/);
  await assert.rejects(save('member',{...person,received:undefined}),/registration fee/);
  await login('officer');
  await save('member',person);
  await assert.rejects(save('member',{...person,name:'Zed 2'}),/national ID already exists/);
  const zed=(await view(null,'Zed')).clients[0];
  assert.match(zed.reference,/^M\d{5}$/);
  assert.equal((await view(zed.id)).charges,50);
  assert.equal((await desk('member',zed.id)).guarantors[0].name,'Peter');
  await assert.rejects(save('member',{id:zed.id,team}),/Only the super admin can move/);
  await save('member',{id:zed.id,name:'Zed B',phone:'0799',active:'true',guarantors:[...guarantors,{name:'Jo',national_id:'5',phone:'6'}]});
  assert.equal((await desk('member',zed.id)).guarantors.length,2);
  assert.equal((await view(zed.id)).client.national_id,'123');

  // Inventory, suppliers and purchases.
  await assert.rejects(save('item',{name:'Bed',price:'100',stock:'1'}),/permission/);
  assert.equal('cost' in (await desk('inventory'))[0],false);
  await login('admin');
  await assert.rejects(save('item',{branch,name:'Sofa',price:'100',stock:'1'}),/item with that name/);
  await assert.rejects(save('item',{id:item,name:'Sofa',price:'10000',stock:'9',was:'5'}),/Stock changed to 2/);
  await save('item',{id:item,name:'Sofa',category:'Furniture',price:'10000',cost:'6000',stock:'2',was:'2',reorder_level:'1'});
  await save('vendor',{id:vendor,name:'Supplier',phone:'',contact_person:'Moses',supplies:'Sofas'});
  await save('purchase',{vendor,date:today,invoice:'INV1',lines:[{item,quantity:'2',cost:'8000'},{item:'',name:'Bed',price:'9000',quantity:'3',cost:'5000',batch:'B1'}]});
  let stock=await desk('inventory');
  assert.deepEqual(stock.map(i=>[i.name,i.stock,i.cost,i.price]),[['Bed',3,5000,9000],['Sofa',4,7000,10000]]);
  assert.equal((await desk('purchase'))[0].amount,31000);
  assert.equal((await db.query('select count(*)::int n from pv.purchase_lines')).rows[0].n,2);
  await save('expense',{branch,category:'Transport',amount:'500',date:meeting,name:''});
  const expense=(await desk('expense'))[0];
  assert.equal(expense.description,'Transport');
  await save('expense',{id:expense.id,branch,category:'Salary',amount:'600',date:today,name:'Pay'});
  assert.equal((await desk('accounting')).expenses,600);

  // An order for several items, edited before approval.
  const bed=stock[0].id;
  await save('entry',{client:zed.id,saving:'20000',source:'shop'});
  await login('assistant');
  await assert.rejects(save('order',{client:zed.id,items:[{item:bed,quantity:'9'}],weekly:'2000'}),/Only 3 of Bed/);
  await save('order',{client:zed.id,items:[{item:bed,quantity:'2'},{item,quantity:'1'}],weekly:'2000',note:'Deliver'});
  await login('admin');
  let order=(await view()).requests[0];
  assert.equal(order.details.price,28000);
  assert.equal(order.details.item,'Bed (x2), Sofa');
  await save('order',{id:order.id,items:[{item:bed,quantity:'1'},{item,quantity:'1'}],weekly:'1000'});
  order=(await view()).requests[0];
  assert.equal(order.details.price,19000);
  assert.equal(order.details.required,6650);
  // A later change of rules does not alter terms already agreed.
  const rules=(await desk('setup')).rules;
  await save('settings',{...rules,business_name:'Sample business',paybill:'',deposit_rate:'0',fee_rate:'0'});
  await save('approve',{id:order.id});
  assert.equal((await view(zed.id)).savings,13350);
  stock=await desk('inventory');
  assert.deepEqual(stock.map(i=>i.stock),[2,3]);
  await save('order',{client:zed.id,item:'Radio',price:'1000',weekly:'500'});
  assert.equal((await view()).requests[0].details.required,0);
  await save('approve',{id:(await view()).requests[0].id});
  assert.equal((await view(zed.id)).loans.length,2);
  await save('settings',{...rules,business_name:'Sample business'});

  // M-Pesa receipts can be used once.
  await save('mpesa',{team:imani.id,ref:'p9',amount:'700',date:today});
  await assert.rejects(save('mpesa',{team:imani.id,ref:'P9',amount:'700'}),/already been recorded/);
  const paid=(await desk('mpesa')).find(o=>o.ref==='P9').id;
  await save('remittance',{team:imani.id,ref:'r9',amount:'700'});
  await save('allocate',{id:paid,client:zed.id,kind:'saving'});
  assert.equal((await view(zed.id)).savings,14050);
  await assert.rejects(save('allocate',{id:paid,client:zed.id,kind:'saving'}),/already been used/);
  await assert.rejects(work('match',{payment:paid,remittance:(await desk('remittance')).find(o=>o.ref==='R9').id}),/already posted/);

  // Permissions.
  const officer=(await view()).employees.find(e=>e.role==='officer');
  const permissions={record_savings:false,record_repayments:true,submit_orders:true,approve_orders:true,manage_suppliers:true};
  await save('staff',{id:officer.id,name:'Mary',phone:'07',role:'officer',branch,active:'true',permissions});
  await save('order',{client,item:'Table',price:'1000',weekly:'500'});
  await login('officer');
  await assert.rejects(save('entry',{client,saving:'100'}),/permission to record savings/);
  await assert.rejects(act('saving',{client,amount:100,source:'shop'}),/permission to record savings/);
  await save('order',{client,item:'Chair',price:'1000',weekly:'500'});
  const [other,own]=(await view()).requests;
  await assert.rejects(save('approve',{id:own.id}),/Another person/);
  await save('reject',{id:other.id});
  await desk('purchase');
  for(const s of ['expense','reports','accounting','settings','audit','invitations']) await assert.rejects(desk(s),/Super admin/);
  for(const op of ['reverse','allocate','staff','settings','expense','mpesa']) await assert.rejects(save(op,{id:other.id}),/Super admin/);
  await login('admin');
  await save('staff',{id:officer.id,name:'Mary',role:'officer',branch,active:'false',permissions});
  await login('officer');
  await assert.rejects(save('entry',{client,payment:'1',loan}),/Active staff/);

  // Another business sees and changes nothing.
  await db.exec("insert into auth.users(id,email) values(gen_random_uuid(),'other@test')");
  await login('other');
  await db.exec("select public.pv_register('Other','Alex','test-key')");
  assert.equal((await desk('setup')).rules.interest_rate,5);
  for(const [op,data] of [['group',{id:team}],['member',{id:client}],['item',{id:item,price:'1'}],['vendor',{id:vendor}],['purchase',{vendor}],['expense',{id:expense.id,amount:'1',category:'x'}],
    ['entry',{client,saving:'100'}],['sheet',{team,rows}],['order',{client,item:'A',price:'1',weekly:'1'}],['order',{id:own.id,item:'A',price:'1',weekly:'1'}],['approve',{id:own.id}],['reverse',{id:saved.id,reason:'x'}],
    ['allocate',{id:paid,client}],['staff',{id:officer.id}],['remittance',{team,ref:'1',amount:'1'}]]) await assert.rejects(save(op,data),/unavailable|Choose|Unavailable|cannot be reversed|already/,op);
  for(const s of ['member','expected','sheet']) await assert.rejects(desk(s,s==='member'?client:team,0,today),/unavailable/);
  await db.exec('set role anon');
  await assert.rejects(save('settings',{}),/permission denied/);
  await db.exec('reset role');
  await login('admin');
  assert.deepEqual(await ledger(),{ok:true,credit:true});
  assert.equal((await db.query("select count(*)::int n from pg_tables where schemaname='pv' and not rowsecurity")).rows[0].n,0);
});
test('008 limits an officer to assigned groups',async t=>{
  const x=await database(), {db,act,view,desk,save,work,login,client,branch,team}=x;
  t.after(()=>db.close());
  await x.upgrade();
  await x.assign();
  await x.assign();
  const today=(await view()).today, officer=(await desk('setup')).officers[0].id;
  await save('group',{branch,name:'Mine',weekday:'5',officer});
  const mine=(await view()).groups.find(g=>g.name==='Mine').id;
  for(const [name,reference,group] of [['Own','OWN',mine],['Other','OTH',team]]) await save('member',{team:group,name,reference,phone:'1',existing:'true'});
  const own=(await view(null,'OWN')).clients[0].id;
  for(const id of [own,client]) await save('entry',{client:id,saving:'500',source:'shop'});
  for(const [id,ref] of [[mine,'A1'],[team,'B1']]) for(const kind of ['mpesa','remittance']) await save(kind,{team:id,ref,amount:'100'});
  await act('import',{rows:[{ref:'L1',client:'OWN',item:'Bed',balance:'1000',weekly:100,arrears:100,nextDue:'2099-01-01'},{ref:'L2',client:'OTH',item:'Sofa',balance:'2000',weekly:100,arrears:100,nextDue:'2099-01-01'}]});
  await save('order',{client,item:'Chair',price:'1000',weekly:'500'});
  await login('officer');
  let v=await view();
  assert.deepEqual([v.groups.map(g=>g.name),v.clients.map(c=>c.name),v.count,v.outstanding,v.pending],[['Mine'],['Own'],1,1000,0]);
  await assert.rejects(view(client),/unavailable/);
  for(const s of ['member','sheet','expected']) await assert.rejects(desk(s,s==='member'?client:team,0,today),/unavailable/);
  for(const s of ['savings','loans','arrears','mpesa','remittance']) assert.equal((await desk(s)).length,1,s);
  assert.equal((await desk('dashboard')).groups.length,1);
  assert.equal((await desk('dashboard')).balances.savings,500);
  for(const s of ['orders','inventory']) await assert.rejects(desk(s),/permission/);
  const wed=[{client,kind:'saving',amount:'50'}];
  for(const call of [()=>save('entry',{client,saving:'100'}),()=>save('charge',{client,amount:'1',note:'x'}),()=>save('sheet',{team,rows:wed}),()=>save('remittance',{team,ref:'Z',amount:'1'}),
    ()=>save('member',{team,name:'N',phone:'1'}),()=>save('member',{id:client,name:'N'}),()=>act('saving',{client,amount:100}),()=>act('client',{team,name:'N',phone:'1',reference:'N',received:true}),
    ()=>work('sheet',{team,meeting:today,rows:wed})]) await assert.rejects(call(),/unavailable|Choose a group/);
  await save('entry',{client:own,saving:'60'});
  assert.equal((await view()).pending,1);
  await login('assistant');
  assert.equal((await view()).groups.length,2);
  await desk('orders'); await desk('inventory');
  await login('admin');
  assert.equal((await view()).count,3);
  await save('group',{id:team,officer});
  await login('officer');
  assert.equal((await view()).count,3);
});
