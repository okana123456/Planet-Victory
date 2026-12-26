import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
const browser=await chromium.launch({channel:'chrome',headless:true});
try {
  const page=await browser.newPage({viewport:{width:1366,height:800}});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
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
