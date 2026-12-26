import {PGlite} from '@electric-sql/pglite';
import {pgcrypto} from '@electric-sql/pglite/contrib/pgcrypto';
import {readFileSync} from 'node:fs';

export async function database(empty=false,upgraded=false) {
  const db = new PGlite({extensions:{pgcrypto}});
  await db.exec(`
    create role authenticated;
    create role anon;
    create schema auth;
    create schema extensions;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz default now(),raw_user_meta_data jsonb);
    create function auth.uid() returns uuid language sql as
      $$ select current_setting('test.user')::uuid $$;
    insert into auth.users values
      ('00000000-0000-0000-0000-000000000001','admin@test'),
      ('00000000-0000-0000-0000-000000000002','assistant@test'),
      ('00000000-0000-0000-0000-000000000003','officer@test');
    set test."user"='00000000-0000-0000-0000-000000000001';
  `);
  for (const file of ['001_ledger.sql','002_rls.sql','003_businesses.sql','004_confirm_business.sql']) {
    await db.exec(readFileSync('supabase/migrations/'+file,'utf8'));
  }
  if(empty) return db;
  await db.exec("insert into pv.registration(key_hash) values(extensions.crypt('test-key',extensions.gen_salt('bf',4)))");
  await db.exec("select public.pv_register('Sample business','Grace','test-key')");
  const call = async (sql,args=[]) => (await db.query(sql,args)).rows[0].data;
  const view = (selected=null,search='',page=0)=>call('select public.pv_view($1,$2,$3) data',[selected,search,page]);
  const act = (action,payload,token=crypto.randomUUID())=>call('select public.pv_action($1,$2,$3) data',[action,payload,token]);
  const login = async role=>db.query("select set_config('test.user',id::text,false) from auth.users where email=$1",[role+'@test']);
  await act('branch',{name:'Nairobi'});
  const branch=(await view()).branches[0].id;
  await act('staff',{name:'David',email:'assistant@test',role:'assistant',branch});
  await act('staff',{name:'Mary',email:'officer@test',role:'officer',branch});
  await act('group',{name:'Umoja',weekday:3,branch});
  const team=(await view()).groups[0].id;
  await act('client',{team,name:'Amina Wanjiku',phone:'0700000000',reference:'PV001',received:true});
  const client=(await view()).clients[0].id;
  const approve=async()=>act('approve',{id:(await view()).requests[0].id});
  await db.exec(readFileSync('supabase/migrations/005_operations.sql','utf8'));
  const upgrade=()=>db.exec(readFileSync('supabase/migrations/007_matching_forms.sql','utf8'));
  const assign=()=>db.exec(readFileSync('supabase/migrations/008_officer_assignments.sql','utf8'));
  const tabs=()=>db.exec(readFileSync('supabase/migrations/009_matching_tabs.sql','utf8'));
  const boards=()=>db.exec(readFileSync('supabase/migrations/010_dashboard.sql','utf8'));
  if(upgraded) {await upgrade();await assign();await tabs();await boards();}
  const list=(section,f={})=>call('select public.pv_list($1,$2) data',[section,f]);
  const board=(f={})=>call('select public.pv_dashboard($1) data',[f]);
  const run=(operation,data,token=crypto.randomUUID())=>call('select public.pv_do($1,$2,$3) data',[operation,data,token]);
  const save=(operation,data,token=crypto.randomUUID())=>call('select public.pv_save($1,$2,$3) data',[operation,data,token]);
  const desk=(section,group=null,page=0,term='')=>call('select public.pv_desk($1,$2,$3,$4) data',[section,group,page,term]);
  const work=(operation,data,token=crypto.randomUUID())=>call('select public.pv_work($1,$2,$3) data',[operation,data,token]);
  return {db,view,act,login,client,approve,team,branch,desk,work,save,upgrade,assign,tabs,list,run,boards,board};
}
