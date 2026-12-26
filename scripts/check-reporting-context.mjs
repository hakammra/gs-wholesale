import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.GS_TEST_PLAYWRIGHT_MODULE || 'playwright');
const mock=`window.reportAuth={user:{id:'owner'},activeStaff:{id:'admin'}};window.reportCalls=0;window.reportRevision=1;window.reportDelay=20;window.syncVersion=1;
export const useAuth=()=>window.reportAuth;
export const useBusiness=()=>({syncState:{lastSyncedAt:window.syncVersion}});
export const supabase={rpc:async()=>{window.reportCalls++;const owner=window.reportAuth.user.id+':'+window.reportAuth.activeStaff.id,revision=window.reportRevision,delay=window.reportDelay,incomplete=window.incomplete;await new Promise(r=>setTimeout(r,delay));return {data:{version:24,owner,revision,sales:[{}],counts:{sales:incomplete?1001:1}}};}};`;
const built=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import{ReportingProvider,useReportingData}from'./src/context/ReportingContext.jsx';function Read(){const{data,loading,error,refresh}=useReportingData();return <><output aria-label="State">{JSON.stringify({owner:data?.owner,revision:data?.revision,loading,error})}</output><button onClick={refresh}>Refresh</button></>;}function App(){const[,tick]=React.useState(0);return <><button onClick={()=>{window.reportAuth={user:{id:'other'},activeStaff:{id:'viewer'}};tick(n=>n+1);}}>Switch owner</button><button onClick={()=>{window.reportAuth={user:{id:'other'},activeStaff:null};tick(n=>n+1);}}>Lock</button><button onClick={()=>{window.syncVersion++;tick(n=>n+1);}}>Sync changed</button><ReportingProvider><Read/></ReportingProvider></>;}createRoot(document.getElementById('root')).render(<React.StrictMode><App/></React.StrictMode>);`,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,format:'iife',plugins:[{name:'fake-client',setup(builder){builder.onResolve({filter:/(AuthContext|BusinessContext|supabaseClient)(\.jsx?)?$/},()=>({path:'mock',namespace:'test'}));builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:mock,loader:'jsx',resolveDir:process.cwd()}));}}]});
const browser=await chromium.launch({headless:true,executablePath:process.env.GS_TEST_BROWSER_EXECUTABLE || undefined});
try {
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('http://localhost/**',route=>route.fulfill({contentType:'text/html',body:'<div id="root"></div><script>'+built.outputFiles[0].text+'</script>'}));
  await page.goto('http://localhost/');
  const state=()=>page.getByLabel('State').evaluate(el=>JSON.parse(el.textContent));
  try {await page.waitForFunction(()=>document.querySelector('output')?.textContent.includes('owner:admin') && !JSON.parse(document.querySelector('output').textContent).loading,{},{timeout:8000});}
  catch(error){console.log({errors,body:await page.locator('body').innerText(),calls:await page.evaluate(()=>window.reportCalls)});throw error;}
  assert.equal(await page.evaluate(()=>window.reportCalls),1,'StrictMode requests deduplicated; initial load does not get stuck');
  await page.evaluate(()=>window.incomplete=true);await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.waitForFunction(()=>JSON.parse(document.querySelector('output').textContent).error.includes('Incomplete reporting dataset'));
  assert.equal((await state()).owner,'owner:admin','Incomplete response does not replace verified snapshot');
  await page.evaluate(()=>{window.incomplete=false;window.reportDelay=150;window.reportRevision=2;});
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.evaluate(()=>{window.reportRevision=3;});await page.getByRole('button',{name:'Sync changed',exact:true}).click();
  await page.waitForFunction(()=>JSON.parse(document.querySelector('output').textContent).revision===3 && !JSON.parse(document.querySelector('output').textContent).loading);
  await page.evaluate(()=>{window.reportDelay=250;window.reportRevision=4;});await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.evaluate(()=>{window.reportDelay=10;window.reportRevision=5;});await page.getByRole('button',{name:'Switch owner',exact:true}).click();
  await page.waitForFunction(()=>JSON.parse(document.querySelector('output').textContent).owner==='other:viewer');
  await page.waitForTimeout(300);assert.equal((await state()).owner,'other:viewer','Late response from prior identity cannot leak into new session');
  const calls=await page.evaluate(()=>window.reportCalls);await page.getByRole('button',{name:'Lock',exact:true}).click();await page.waitForTimeout(50);
  assert.equal((await state()).owner,undefined);assert.equal(await page.evaluate(()=>window.reportCalls),calls,'Locked PIN session does not request data');
  assert.deepEqual(errors,[]);
  console.log('Reporting context passed: StrictMode load/dedup, rejected incomplete counts, sync refresh queue, staff/owner isolation and locked-session clearing.');
}finally{await browser.close();}
