import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {database} from './db.mjs';

const {db,act,approve,client,desk,work,save,list,run,board}=await database(false,true);
await db.exec(readFileSync('supabase/migrations/011_loan_dates.sql','utf8'));
await db.exec(readFileSync('supabase/migrations/012_name_matching.sql','utf8'));
await db.exec(readFileSync('supabase/migrations/013_duplicate_protection.sql','utf8'));
await db.exec(readFileSync('supabase/migrations/014_meeting_accounts.sql','utf8'));
await db.exec(readFileSync('supabase/migrations/015_marketers_and_staff.sql','utf8'));
await act('saving',{client,amount:4500,source:'shop'});
await approve();
await act('loan',{client,item:'Refrigerator',price:10000,weekly:1000});
const files={'/':'index.html','/style.css':'style.css','/app.js':'app.js','/connection.js':'connection.js'};
createServer(async (req,res)=>{
  if(req.method==='GET'&&files[req.url]){
    const file=files[req.url];
    res.setHeader('Content-Type',file.endsWith('.css')?'text/css':file.endsWith('.js')?'text/javascript':'text/html');
    res.end(readFileSync(file));
    return;
  }
  if(req.method!=='POST'||req.headers['content-type']!=='application/json'||req.headers.origin!=='http://127.0.0.1:4173'){
    res.writeHead(404).end();
    return;
  }
  res.setHeader('Content-Type','application/json');
  try {
    let body='';
    for await (const part of req) body+=part;
    const {selected,search,page_no,action,payload,token}=JSON.parse(body);
    if(req.url==='/rest/v1/rpc/pv_view'){
      const {rows}=await db.query('select public.pv_view($1,$2,$3) as data',[selected,search,page_no]);
      res.end(JSON.stringify(rows[0].data));
    } else if(req.url==='/rest/v1/rpc/pv_desk'){
      const {section,team_id,term}=JSON.parse(body);
      res.end(JSON.stringify(await desk(section,team_id,page_no,term)));
    } else if(req.url==='/rest/v1/rpc/pv_work'){
      const {operation,data}=JSON.parse(body);
      await work(operation,data,token);
      res.end('null');
    } else if(req.url==='/rest/v1/rpc/pv_list'){
      const {section,f}=JSON.parse(body);
      res.end(JSON.stringify(await list(section,f)));
    } else if(req.url==='/rest/v1/rpc/pv_dashboard'){
      res.end(JSON.stringify(await board(JSON.parse(body).f)));
    } else if(req.url==='/rest/v1/rpc/pv_do'){
      const {operation,data}=JSON.parse(body);
      res.end(JSON.stringify(await run(operation,data,token)));
    } else if(req.url==='/rest/v1/rpc/pv_receipt'){
      res.end(JSON.stringify((await db.query('select public.pv_receipt($1) data',[token])).rows[0].data));
    } else if(req.url==='/rest/v1/rpc/pv_review'){
      const {request_id,imports,member,entry}=JSON.parse(body);
      const result=await db.query('select public.pv_review($1,$2,$3,$4) data',[request_id,imports,member,entry]);
      res.end(JSON.stringify(result.rows[0].data));
    } else if(req.url==='/rest/v1/rpc/pv_save'){
      const {operation,data}=JSON.parse(body);
      await save(operation,data,token);
      res.end('null');
    } else if(req.url==='/rest/v1/rpc/pv_action'){
      await act(action,payload,token);
      res.end('null');
    } else res.writeHead(404).end();
  } catch(e) {res.writeHead(400).end(JSON.stringify({message:e.message}))}
}).listen(4173,'127.0.0.1',()=>console.log('Sample workspace at http://127.0.0.1:4173'));
