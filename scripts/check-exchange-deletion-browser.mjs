// Real Sales Documents UI, fake business context; no live writes or app server.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.GS_TEST_PLAYWRIGHT_MODULE || 'playwright');
const mock=`import React from 'react';
window.deleteCalls=[]; window.deleteErrors=[]; window.failDelete=true;
const invoice={id:'sale',doc_no:'INV-EXCHANGE',doc_type:'sales_invoice',wholesale_exchange_id:'exchange',customer_id:'c',customer_name:'Customer',grand_total:10000,exchange_return_total:8000,paid_amount:10000,balance_due:0,status:'completed',payment_status:'paid',items:[],exchange_returns:[]};
const credit={id:'credit',doc_no:'CN-RETURN',doc_type:'credit_note',wholesale_exchange_id:'exchange',original_invoice_id:'source',customer_id:'c',grand_total:-8000,status:'completed',items:[]};
const source={id:'source',doc_no:'INV-ORIGINAL',doc_type:'sales_invoice',customer_id:'c',grand_total:8000,status:'completed',items:[]};
export const useWorkspaceState=(_name,value)=>React.useState(value);
export const useNotification=()=>({notifySuccess:()=>{},notifyError:message=>window.deleteErrors.push(message)});
export function useBusiness(){const[docs,setDocs]=React.useState([invoice,credit,source]);return {salesDocuments:docs,products:[],customers:[],payments:[],cheques:[],companySettings:{},deleteSalesDocument:async id=>{window.deleteCalls.push(id);await new Promise(resolve=>setTimeout(resolve,100));if(window.failDelete)throw new Error('Later return blocks deletion');setDocs(previous=>previous.filter(doc=>doc.id==='source'));}};}`;
const built=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import SalesDocumentsList from './src/pages/SalesDocuments/SalesDocumentsList.jsx';createRoot(document.getElementById('root')).render(<SalesDocumentsList/>);`,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,format:'iife',plugins:[{name:'fake-business',setup(builder){
  builder.onResolve({filter:/(context\/(BusinessContext|NotificationContext)|hooks\/useWorkspaceState)$/},()=>({path:'mock',namespace:'test'}));
  builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:mock,loader:'jsx',resolveDir:process.cwd()}));
}}]});
const html='<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+await readFile('src/index.css','utf8')+'</style><div id="root"></div><script>'+built.outputFiles[0].text+'</script>';
const browser=await chromium.launch({headless:true,executablePath:process.env.GS_TEST_BROWSER_EXECUTABLE || undefined});
try{
  for(const width of [1280,390]){
    const page=await browser.newPage({viewport:{width,height:844}});
    const errors=[],confirmations=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('dialog',async dialog=>{confirmations.push(dialog.message());await dialog.accept();});
    await page.route('http://localhost/**',route=>route.fulfill({contentType:'text/html',body:html}));
    await page.goto('http://localhost/');
    await page.getByRole('button',{name:/Delete Sale & Credit Notes/}).waitFor();
    await page.getByRole('cell',{name:'CN-RETURN',exact:true}).click();
    assert.equal(await page.getByRole('button',{name:/Delete Sale & Credit Notes/}).count(),0,'No independent credit-note delete');
    await page.getByRole('button',{name:'Open INV-EXCHANGE',exact:true}).click();
    await page.getByRole('button',{name:/Delete Sale & Credit Notes/}).click();
    await page.waitForFunction(()=>window.deleteErrors.length===1);
    assert.equal(await page.getByRole('cell',{name:'INV-EXCHANGE',exact:true}).count(),1,'Failure keeps the selected sale');
    assert.equal(await page.getByRole('cell',{name:'CN-RETURN',exact:true}).count(),1,'Failure keeps linked credits');
    await page.evaluate(()=>window.failDelete=false);
    await page.getByRole('button',{name:/Delete Sale & Credit Notes/}).click();
    await page.getByRole('cell',{name:'INV-EXCHANGE',exact:true}).waitFor({state:'detached'});
    assert.equal(await page.getByRole('cell',{name:'CN-RETURN',exact:true}).count(),0);
    assert.equal(await page.getByRole('cell',{name:'INV-ORIGINAL',exact:true}).count(),1);
    assert.match(confirmations[0],/all its automatically created credit notes/);
    assert.deepEqual(await page.evaluate(()=>window.deleteCalls),['sale','sale']);
    assert.deepEqual(errors,[]);
    await page.close();
  }
  console.log('Exchange deletion UI passed at desktop and 390px: owning-sale link, confirmation, failed-delete preservation and successful paired removal.');
}finally{await browser.close();}
