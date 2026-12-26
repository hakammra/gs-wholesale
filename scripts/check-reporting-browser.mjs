// Real report/history components; fixture data only, no app server/live writes.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile,mkdir} from 'node:fs/promises';
import {build} from 'esbuild';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.GS_TEST_PLAYWRIGHT_MODULE || 'playwright');
const mock=`import React from 'react';
const customer={id:'c',business_name:'Wholesale Customer',current_receivable:7500};
const sale={id:'s',doc_no:'INV-SPLIT',doc_type:'sales_invoice',status:'completed',customer_id:'c',doc_date:'2026-12-01',grand_total:9550,paid_amount:9550,balance_due:0,items:[{id:'i',product_id:'p',qty:1,line_total:9550,unit_cost_snapshot:3400}]};
const data={version:24,customers:[customer],suppliers:[{id:'v',name:'Factory'}],products:[{id:'p',name:'Wholesale SSD',weighted_cost_lkr:99999}],sales:[sale],payments:Array.from({length:125},(_,i)=>({id:String(i).padStart(3,'0'),payment_no:'PAY-'+String(i).padStart(3,'0'),amount:100,payment_method:'cash',payment_type:'customer_settlement',party_type:'customer',party_id:'c',payment_date:'2026-12-'+String(1+Math.floor(i/10)).padStart(2,'0'),sales_doc_id:i===0?'s':null})),openings:[{id:'o',party_type:'customer',party_key:'c',amount:20000,effective_date:null},{id:'co',party_type:'payment_account',party_key:'cash',amount:500,effective_date:null}],movements:[{id:'d',product_id:'p',reference_doc_type:'inventory_damage',qty_change:-2,unit_cost_snapshot:3400,created_at:'2026-12-02'}],purchases:[],shipments:[],cheques:[],stock:[],accounts:[]};
export const useReportingData=()=>({data,loading:false,error:'',refresh:async()=>data});
export const useBusiness=()=>({companySettings:{business_name:'Wholesale Test'}});
export const useAuth=()=>({isAdmin:!location.search.includes('viewer'),isReadOnly:location.search.includes('viewer')});
export const useWorkspaceState=(_key,value)=>React.useState(value);
const closes = new Map();
export const supabase={
  from:()=>({select:()=>({eq:(_field,date)=>({maybeSingle:async()=>({data:closes.get(date) || null})})})}),
  rpc:async(name,args)=>{
    if(name!=='wholesale_save_statement_close_v25')return {error:{message:'Fixture: no writes'}};
    const record={close_date:args.p_close_date,balances:args.p_balances,source_note:args.p_source_note,revision:1};
    closes.set(record.close_date,record);
    return {data:record};
  }
};`;
const built=await build({stdin:{contents:`import React from 'react';import{createRoot}from'react-dom/client';import Reports from './src/pages/Reporting/ReportsIndex.jsx';import PartyHistory from './src/components/finance/PartyHistory.jsx';import Cashflow from './src/components/finance/CashflowLedger.jsx';function App(){const[tab,setTab]=React.useState('reports');return <><nav>{['reports','customer','supplier','cashflow'].map(s=><button onClick={()=>setTab(s)} key={s}>{s}</button>)}</nav>{tab==='reports'?<Reports/>:tab==='cashflow'?<Cashflow/>:<PartyHistory kind={tab==='customer'?'customer':'supplier'} id={tab==='customer'?'c':'v'}/>}</>;}createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:process.cwd(),loader:'jsx'},bundle:true,write:false,format:'iife',plugins:[{name:'fixture-context',setup(builder){
  builder.onResolve({filter:/(context\/(BusinessContext|ReportingContext|AuthContext)|hooks\/useWorkspaceState|lib\/supabaseClient)$/},()=>({path:'fixture',namespace:'test'}));
  builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:mock,loader:'jsx',resolveDir:process.cwd()}));
}}]});
const css=await readFile('src/index.css','utf8')+await readFile('src/components/finance/finance.css','utf8');
const html='<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'body{padding:12px}nav{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}</style><div id="root"></div><script>'+built.outputFiles[0].text+'</script>';
const browser=await chromium.launch({headless:true,executablePath:process.env.GS_TEST_BROWSER_EXECUTABLE || undefined});
try {
  for(const width of [1280,390,360]) {
    const page=await browser.newPage({viewport:{width,height:844},acceptDownloads:true});
    await page.clock.setFixedTime(new Date('2026-12-27T08:00:00Z'));
    page.setDefaultTimeout(8000);
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('http://localhost/**',route=>route.fulfill({contentType:'text/html',body:html}));
    await page.goto('http://localhost/');
    await page.getByRole('heading',{name:'Monthly Profit & Loss',exact:true}).waitFor();
    await page.getByRole('searchbox',{name:'Find a report'}).fill('damage');
    await page.getByRole('button',{name:'Damaged Items / Loss',exact:true}).click();
    assert.match(await page.locator('.report-summary-grid').innerText(),/6,800/);
    await page.getByRole('button',{name:'Custom range',exact:true}).click();
    await page.getByLabel('From',{exact:true}).fill('2026-11-01');
    await page.getByLabel('To',{exact:true}).fill('2026-11-30');
    assert.match(await page.locator('.finance-table').innerText(),/No recorded/);
    await page.getByRole('button',{name:'Since start',exact:true}).click();
    const downloadPromise=page.waitForEvent('download');
    await page.getByRole('button',{name:'PDF',exact:true}).click();
    const download=await downloadPromise;assert.match(download.suggestedFilename(),/^damage-.*\.pdf$/);
    await page.getByRole('button',{name:'Print',exact:true}).click();
    await page.locator('iframe').waitFor();await page.waitForTimeout(300);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'Reports fit viewport '+width);
    await page.getByRole('searchbox',{name:'Find a report'}).fill('financial statements');
    await page.getByRole('button',{name:'Financial Statements',exact:true}).click();
    await page.getByLabel('Ending month').fill('2026-11');
    await page.locator('.statement-panel select').selectOption('3');
    await page.getByRole('button',{name:'Balance Sheet',exact:true}).click();
    await page.getByText('Closing balances needed',{exact:false}).first().waitFor();
    await page.getByRole('button',{name:'Verify closing balances',exact:true}).click();
    const closingForm=page.getByRole('dialog',{name:'Verify closing balances'});
    for (const field of await closingForm.getByRole('spinbutton').all()) await field.fill('0');
    await closingForm.getByLabel('Inventory on hand',{exact:true}).fill('12500');
    await closingForm.getByLabel('Source or reference').fill('Fixture close');
    await closingForm.getByRole('checkbox').check();
    await closingForm.getByRole('button',{name:'Save closing balances'}).click();
    await page.getByText('Verified against Fixture close').waitFor();
    assert.match(await page.getByRole('row').filter({hasText:'Inventory on hand'}).innerText(),/12,500/);
    const workbookPromise=page.waitForEvent('download');
    await page.getByRole('button',{name:'Download Excel',exact:true}).click();
    assert.equal((await workbookPromise).suggestedFilename(),'financial-statements_2026-09-01_to_2026-11-30.xlsx');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'Statements fit viewport '+width);
    await page.getByRole('button',{name:'customer',exact:true}).click();
    await page.getByRole('heading',{name:'Transaction History'}).waitFor();
    assert.match(await page.locator('thead').innerText(),/Balance after/);
    assert.match(await page.locator('.finance-pagination').innerText(),/of 127/);
    await page.getByRole('button',{name:'Older',exact:true}).click();
    await page.getByRole('button',{name:'Older',exact:true}).click();
    const opening=page.getByRole('row').filter({hasText:'Brought forward'});
    assert.equal(await opening.getByRole('button').count(),0,'Opening has no document preview');
    assert.match(await opening.innerText(),/Opening/);
    const historyDownload=page.waitForEvent('download');await page.getByRole('button',{name:'PDF',exact:true}).click();
    assert.match((await historyDownload).suggestedFilename(),/customer-history/);
    await page.getByRole('button',{name:'cashflow',exact:true}).click();
    await page.getByLabel('Payment account',{exact:true}).selectOption('cash');
    assert.match(await page.locator('.report-summary-grid').innerText(),/12,500/,'Period ignores verified opening');
    await page.getByRole('button',{name:'Account history',exact:true}).click();
    const account=page.getByRole('dialog',{name:'Payment-account history',exact:true});
    assert.match(await account.innerText(),/13,000/,'All-time includes opening');
    await account.locator('.modal-body').evaluate(el=>el.scrollTop=420);
    const scroll=await account.locator('.modal-body').evaluate(el=>el.scrollTop);
    await account.getByRole('button',{name:'View',exact:true}).first().evaluate(el=>el.click());
    const preview=page.getByRole('dialog',{name:'Document preview',exact:true});await preview.waitFor();
    assert.equal(await account.count(),1,'History stays mounted beneath preview');
    await preview.getByRole('button',{name:'Close document'}).click();
    assert.equal(await account.locator('.modal-body').evaluate(el=>el.scrollTop),scroll,'Closing preview preserves history scroll');
    await account.getByRole('button',{name:'Next',exact:true}).click();
    assert.match(await account.locator('.finance-pagination').innerText(),/51–100/);
    if(width<600) {
      const table=account.locator('.finance-table');
      assert.equal(await table.evaluate(el=>el.scrollWidth>el.clientWidth),true,'Mobile table scrolls horizontally');
      await table.evaluate(el=>el.scrollLeft=400);assert.ok(await table.evaluate(el=>el.scrollLeft)>0);
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'Nested history fits viewport '+width);
    if(process.env.GS_REPORT_ARTIFACT_DIR){await mkdir(process.env.GS_REPORT_ARTIFACT_DIR,{recursive:true});await page.screenshot({path:process.env.GS_REPORT_ARTIFACT_DIR+'/history-'+width+'.png'});}
    assert.deepEqual(errors,[]);await page.close();
  }
  const viewer=await browser.newPage();await viewer.route('http://localhost/**',route=>route.fulfill({contentType:'text/html',body:html}));await viewer.goto('http://localhost/?viewer');await viewer.getByRole('button',{name:'customer',exact:true}).click();assert.equal(await viewer.getByRole('button',{name:'Opening',exact:true}).count(),0,'Viewer has no opening write control');await viewer.close();
  console.log('Report/history UI passed at 1280, 390 and 360px, including three-month statements, closing balances, Excel download and history previews.');
}finally{await browser.close();}
