import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
  const page=await browser.newPage({viewport:{width:1366,height:800}});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const registration=await browser.newPage({viewport:{width:375,height:780}});
  registration.setDefaultTimeout(5000);
  const calls=[];
  await registration.route('**/*',async route=>{
    const url=new URL(route.request().url());
    const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
    if(['index.html','app.js','connection.js','style.css'].includes(file)) {
      return route.fulfill({body:readFileSync(file),contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});
    }
    const request=route.request();
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'POST, OPTIONS'};
    if(request.method()==='OPTIONS') return route.fulfill({headers});
    calls.push(url.pathname);
    const send=(json,status=200)=>route.fulfill({json,status,headers});
    if(file==='rest/v1/rpc/pv_prepare_business') {
      const data=request.postDataJSON();
      assert.equal(data.email,'grace@example.test');
      assert.equal(data.business_name,'Example');
      assert.equal(data.admin_name,'Grace');
      return data.registration_key==='test-key'?send('sample-ticket'):send({message:'Invalid business registration key.'},400);
    }
    if(file==='auth/v1/token') return calls.includes('/auth/v1/signup')?send({access_token:'sample'}):send({msg:'Invalid login credentials'},400);
    if(file==='auth/v1/signup') {
      assert.deepEqual(request.postDataJSON(),{email:'grace@example.test',password:'sample-only',data:{pv_ticket:'sample-ticket'}});
      return send({user:{id:'sample'}});
    }
    if(file==='rest/v1/rpc/pv_register') {
      assert.equal(request.headers().authorization,'Bearer sample');
      assert.deepEqual(request.postDataJSON(),{business_name:'Example',admin_name:'Grace',registration_key:'test-key'});
      return send(null);
    }
    if(file==='rest/v1/rpc/pv_view') return send({staff:{name:'Grace',role:'admin'},business:'Example',clients:[],count:0,outstanding:0,due:0,pending:0});
    return route.abort();
  });
  await registration.goto('https://registration.test/');
  await registration.getByRole('button',{name:'Create business'}).click();
  const fill=(name,value)=>registration.locator('input[name='+name+']').fill(value);
  const submit=()=>registration.getByRole('button',{name:'Register business'}).click();
  await fill('admin_name','Grace');
  await fill('business_name','Example');
  await fill('email','grace@example.test');
  await fill('password','sample-only');
  await fill('confirmation','sample-only');
  await fill('registration_key','incorrect');
  await submit();
  await registration.getByText('Invalid business registration key.').waitFor();
  assert.deepEqual(calls,['/rest/v1/rpc/pv_prepare_business']);
  await fill('registration_key','test-key');
  await submit();
  await registration.getByText(/Check your email/).waitFor();
  await registration.getByRole('heading',{name:'Staff sign in'}).waitFor();
  await fill('email','grace@example.test');
  await fill('password','sample-only');
  await registration.getByRole('button',{name:'Sign in',exact:true}).click();
  assert.equal(calls.filter(path=>path==='/rest/v1/rpc/pv_prepare_business').length,2);
  assert.equal(calls.includes('/rest/v1/rpc/pv_register'),false);
  await registration.getByText('Example · Grace · Super admin').waitFor({state:'attached'});
  assert.equal(await registration.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await registration.close();
  await page.goto('http://127.0.0.1:4173');
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  const search=page.getByRole('searchbox');
  await search.fill('Amina');
  await page.waitForTimeout(450);
  assert.equal(await search.evaluate(e=>e===document.activeElement),true);
  await click('Approvals (1)');
  await click('Issue loan');
  await click('Confirm approval');
  await page.getByText('Saved successfully.').waitFor();
  await click('Clients');
  await click('View account');
  await page.getByText('KSh 8,250',{exact:true}).first().waitFor();
  await click('Repayment');
  await page.locator('select[name=loan]').selectOption({index:1});
  await page.locator('input[name=amount]').fill('1200');
  await click('Submit for approval');
  await page.getByText('Submitted for super admin approval.').waitFor();
  await page.setViewportSize({width:375,height:780});
  for(const label of ['Approvals (1)','Groups','Administration','Clients','View account','New loan']){
    await click(label);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,label);
  }
  await page.locator('input[name=item]').fill('Chair');
  await page.locator('input[name=price]').fill('10000');
  await page.locator('input[name=weekly]').fill('1000');
  assert.match(await page.locator('#quote').innerText(),/Shortfall KSh 2,500/);
  assert.deepEqual(errors,[]);
  console.log('Desktop and mobile workflows passed.');
} finally { await browser.close(); }
