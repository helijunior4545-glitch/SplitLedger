import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
const base=process.env.STUDIO_SMOKE_URL ?? "http://127.0.0.1:3105";
await mkdir("artifacts/visual",{recursive:true});
const browser=await chromium.launch({headless:true});
try {
  for(const [name,width,height] of [["desktop",1440,1000],["laptop",1024,768],["tablet",820,1180],["mobile",390,844],["small-mobile",320,740]]){
    const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
    const scheme=()=>page.evaluate(()=>getComputedStyle(document.documentElement).colorScheme);
    const themeToggle=page.getByRole("button",{name:"Dark theme"});
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    page.on("requestfailed",request=>errors.push(request.url()+": "+request.failure()?.errorText));
    page.on("response",response=>{if(response.status()>=400 && new URL(response.url()).pathname.startsWith("/assets/"))errors.push(response.url()+" "+response.status());});
    await page.goto(base,{waitUntil:"networkidle"});
    await page.waitForFunction(()=>document.querySelector("#platform-provider").textContent==="Not configured");
    assert.equal(await page.locator("h1").count(),1);
    const duplicates=await page.evaluate(()=>{
      const found=[];
      function inspect(rules,scope){
        const seen=new Set();
        for(const rule of rules){
          if(rule.type===CSSRule.STYLE_RULE){
            if(seen.has(rule.selectorText))found.push(scope+": "+rule.selectorText);
            seen.add(rule.selectorText);
          }else if(rule.type===CSSRule.MEDIA_RULE){
            const key="@media "+rule.conditionText;
            if(seen.has(key))found.push(scope+": "+key);
            seen.add(key);
            inspect(rule.cssRules,scope+" "+key);
          }
        }
      }
      for(const sheet of document.styleSheets)inspect(sheet.cssRules,sheet.href||"inline");
      return found;
    });
    assert.deepEqual(duplicates,[],name+" duplicate CSS rules");
    assert.equal(await page.locator(".hero").evaluate(el=>getComputedStyle(el).display),"grid",name+" missing CSS");
    assert.equal(await page.locator(".evidence-layout").evaluate(el=>getComputedStyle(el).display),"grid");
    assert.match(await page.locator("link[rel=stylesheet]").getAttribute("href"),/^\/assets\/[a-f0-9]{24}\/landing\.css$/);
    assert.equal(await page.locator("#simulate-payment").isEnabled(),true);
    assert.equal(await page.locator("#payment-demo").getAttribute("data-phase"),"-1",name+" reduced-motion autoplay");
    await page.getByRole("button",{name:"Verify",exact:true}).click();
    assert.equal(await page.locator("#phase-title").textContent(),"Verify the settlement");
    assert.equal(await page.locator("#payment-demo [aria-current=step]").count(),1);
    assert.equal(await page.locator("#integration-demo [aria-current=step]").count(),0);

    assert.equal(await page.locator(".payouts").evaluate(el=>{
      const bounds=el.getBoundingClientRect();
      return [...el.children].every(child=>{const r=child.getBoundingClientRect();return r.left>=bounds.left-1&&r.right<=bounds.right+1&&child.scrollWidth<=child.clientWidth+1;});
    }),true,name+" payout clipping");
    assert.equal(await page.locator(".product-suite, .verification-grid, .closing-stage").count(),0);
    assert.equal(await page.locator("#verification").count(),1);
    assert.equal(await page.locator("#chain-evidence").count(),0);
    assert.equal(await page.locator(".evidence-caption a").getAttribute("href"),"https://github.com/helijunior4545-glitch/SplitLedger#live-cardano-preprod-evidence");
    const artwork=await page.evaluate(()=>{
      const found=[];
      for(const el of document.querySelectorAll("body *")){
        for(const pseudo of [null,"::before","::after"]){
          const style=getComputedStyle(el,pseudo);
          if(style.backgroundImage.includes("/art/"))found.push({className:el.className,pseudo,image:style.backgroundImage,opacity:Number(style.opacity)});
        }
      }
      return found;
    });
    assert.equal(artwork.length,2,name+" decorative background count");
    assert.ok(artwork.some(a=>a.image.includes("settlement-panorama.webp")&&a.image.includes("linear-gradient")),name+" hero panorama");
    if(width>=1024){
      const bounds=await page.locator("#payment-demo").boundingBox();
      assert.ok(bounds.y+bounds.height<=height,name+" demo must fit in the first viewport");
      assert.ok(bounds.height<=490,name+" compact hero panel: "+bounds.height+"px");
      const cards=await page.locator("#payment-demo .payout").evaluateAll(els=>els.map(el=>el.getBoundingClientRect().height));
      assert.ok(cards.every(h=>h<=72),name+" compact payout cards");
      assert.ok(Math.abs(cards[0]-cards[1])<=1,name+" equal payout heights");
    }
    if(name==="laptop") await page.screenshot({path:"artifacts/visual/hero-laptop-fold.png"});
    assert.ok(artwork.every(a=>a.pseudo==="::before"),name+" decorative artwork layer");
    assert.ok(artwork.some(a=>a.image.includes("verification-glass.webp")&&a.image.includes("linear-gradient")),name+" verification overlay");
    assert.equal(await page.locator(".workflow-step").count(),3);
    const contextual=page.locator(".contextual-actions a");
    assert.deepEqual(await contextual.evaluateAll(links=>links.map(a=>a.getAttribute("href"))),["/workspace#draft","/verify","/account#organization-payments","/batches"]);
    assert.ok(await contextual.evaluateAll(links=>links.every(a=>a.getBoundingClientRect().height>=40)),name+" contextual action targets");
    if(name==="desktop"){
      for(const href of await contextual.evaluateAll(links=>links.map(a=>a.getAttribute("href")))){
        const url=new URL(href,base);
        const response=await page.request.get(url.href);
        assert.equal(response.status(),200,"Contextual destination "+href);
        if(url.hash)assert.ok((await response.text()).includes('id="'+url.hash.slice(1)+'"'),"Missing contextual anchor "+href);
      }
    }
    assert.equal(await page.locator("#payment-demo svg:visible .trace-route").count(),3);
    assert.equal(await page.locator(".trace-horizontal").isVisible(),width>=1024);
    assert.equal(await page.locator("#evidence-demo .evidence-port").count(),5);
    await page.locator("#simulate-payment").click();
    await page.waitForFunction(()=>document.querySelector("#simulation-status").textContent.includes("Simulated:"));
    assert.equal(await page.locator("#payment-demo .settlement-stages [data-progress=done]").count(),5);
    assert.ok(await page.locator("#payment-demo .settlement-explorer button").evaluateAll(els=>els.every(el=>el.getBoundingClientRect().height>=44)),name+" stage hit area");
    assert.equal(await page.locator("#payment-demo").evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,name+" compact panel overflow");
    await page.locator("#simulate-payment").click();
    await page.locator("#agency-share").evaluate(el=>{el.value="60";el.dispatchEvent(new Event("input",{bubbles:true}));});
    assert.equal(await page.locator("#payment-demo .settlement-stages [data-progress=done]").count(),0);
    assert.equal(await page.locator("#example-agency").textContent(),"60");
    await page.locator("#simulate-payment").click();
    await page.waitForFunction(()=>document.querySelector("#simulation-status").textContent.includes("60 ADA"));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name+" landing overflow");
    await page.locator("#simulate-shortfall").click();
    await page.waitForFunction(()=>document.querySelector("#payment-demo").hasAttribute("data-rejected"));
    assert.equal(await page.locator("#phase-title").textContent(),"Settlement rejected");
    assert.equal(await page.locator("#payment-demo .settlement-stages [data-progress=done]").count(),2);
    await page.locator("#simulate-invalid").click();
    await page.waitForFunction(()=>document.querySelector("#evidence-status").textContent.includes("Simulated rejection"));
    assert.equal(await page.locator('[data-state="failed"]').count(),1);
    assert.equal(await page.locator("#evidence-demo [data-state=skipped]").count(),2);
    assert.equal(await page.locator("#evidence-demo [data-state=failed] .evidence-port").evaluate(el=>getComputedStyle(el,"::after").animationName),"none");
    await page.locator("#simulate-valid").click();
    await page.waitForFunction(()=>document.querySelector("#evidence-status").textContent.includes("Simulated success"));
    assert.equal(await page.locator('[data-state="passed"]').count(),5);
    assert.equal(await page.locator(".monitor-track .is-confirmed").count(),8);
    assert.equal(await page.locator("#monitor-depth").textContent(),"8 / 8");
    assert.equal(await page.locator("#monitor-observation").textContent(),"Verified");
    await page.locator('[data-monitor="outage"]').click();
    await page.waitForFunction(()=>document.querySelector("#monitor-observation").textContent==="Unavailable");
    assert.equal(await page.locator("#monitor-finance").textContent(),"Verified");
    assert.equal(await page.locator("#monitor-symbol").evaluate(element=>element.classList.contains("symbol-offline")),true);
    await page.locator("[data-integration=webhook]").click();
    await page.locator("#play-integration").click();
    await page.waitForFunction(()=>document.querySelector("#integration-status").textContent.includes("Illustration complete"));
    assert.equal(await page.locator(".integration-stages [data-progress=done]").count(),3);
    await page.locator("[data-integration=receipt]").click();
    assert.equal(await page.locator(".integration-stages [data-progress=done]").count(),0);
    assert.match(await page.locator("#integration-code").textContent(),/GET \/api\/receipt/);
    await page.screenshot({path:"artifacts/visual/landing-"+name+".png",fullPage:true});
    await page.goto(base+"/verify");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name+" verifier overflow");
    assert.equal(await scheme(),"light");
    await page.screenshot({path:"artifacts/visual/verify-"+name+".png",fullPage:true});
    if(name==="mobile"){
      const hash="a".repeat(64),paymentHash="b".repeat(64);
      let failReceipt=false;
      await page.route("**/api/receipt?**",route=>failReceipt?route.fulfill({status:503,json:{error:"QA provider unavailable"}}):route.fulfill({json:{
        schema:"splitledger.settlement.v1",network:"preprod",invoiceOutput:hash+"#0",paymentHash,validatorHash:"c".repeat(56),blockHash:hash,redeemerDataHash:hash,recordedAt:"2026-12-10T15:00:00Z",confirmations:8,
        agency:{address:"addr_test_agency",invoicedLovelace:"75000000",receivedLovelace:"77000000"},collaborator:{address:"addr_test_collaborator",invoicedLovelace:"25000000",receivedLovelace:"25200000"},depositLovelace:"2000000",evidenceDigest:hash
      }}));
      await page.locator('[name="invoiceOutput"]').fill(hash+"#0");
      await page.locator('[name="paymentHash"]').fill(paymentHash);
      await page.getByRole("button",{name:"Verify on Preprod →"}).click();
      await page.waitForFunction(()=>document.querySelector("#verification-signal").dataset.verification==="verified");
      assert.deepEqual(await page.locator('[data-receipt-role="agency"] dd').allTextContents(),["75 ADA","75 ADA"]);
      assert.deepEqual(await page.locator('[data-receipt-role="collaborator"] dd').allTextContents(),["25 ADA","25.2 ADA","0.2 ADA"]);
      assert.equal(await page.locator("#receipt-deposit-value").textContent(),"2 ADA");
      assert.equal(await page.locator("#receipt-agency-total").textContent(),"77 ADA");
      assert.equal(await page.locator("#evidence-fields").isVisible(),false);
      await page.getByText("Transaction and evidence details",{exact:true}).click();
      assert.equal(await page.locator("#evidence-fields").isVisible(),true);
      assert.equal(await page.locator('[data-evidence-role="agency"]').count(),2);
      assert.equal(await page.locator('[data-evidence-role="fingerprint"] dd').textContent(),hash);
      const [proof]=await Promise.all([page.waitForEvent("download"),page.getByRole("button",{name:"Download evidence JSON"}).click()]);
      assert.equal(proof.suggestedFilename(),"splitledger-"+paymentHash+".json");
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
      failReceipt=true;
      await page.getByRole("button",{name:"Verify on Preprod →"}).click();
      await page.waitForFunction(()=>document.querySelector("#verification-signal").dataset.verification==="unavailable");
      assert.equal(await page.locator("#download-evidence").isVisible(),false);
      assert.equal(await page.locator("#evidence-fields > div").count(),0);
      assert.equal(await page.locator("#receipt-amounts").isVisible(),false);
      await page.unroute("**/api/receipt?**");
    }
    await page.goto(base+"/workspace");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name+" local workspace overflow");
    assert.equal(await scheme(),"light");
    await page.screenshot({path:"artifacts/visual/workspace-"+name+".png",fullPage:true});
    await page.route("**/api/invoice?**",r=>r.fulfill({json:{reference:"a".repeat(64)+"#0",state:"issued",agencyAmount:"75000000",collaboratorAmount:"25000000",agencyAddress:"addr_test_agency",collaboratorAddress:"addr_test_collaborator"}}));
    await page.goto(base+"/pay?invoiceOutput="+encodeURIComponent("a".repeat(64)+"#0"));
    await page.waitForFunction(()=>document.querySelector("#checkout-status").textContent.includes("Awaiting payment"));
    assert.match(await page.locator("#checkout-terms").textContent(),/100 ADA/);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name+" checkout overflow");
    assert.equal(await scheme(),"light");
    await page.screenshot({path:"artifacts/visual/checkout-"+name+".png",fullPage:true});
    await page.unroute("**/api/invoice?**");
    await page.goto(base+"/account");
    await page.waitForFunction(()=>document.querySelector("#account-status").textContent.includes("not enabled"));
    assert.equal(await page.locator("#account-form button").isDisabled(),true);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name+" account overflow");
    await page.screenshot({path:"artifacts/visual/account-"+name+".png",fullPage:true});
    assert.equal(await scheme(),"light");
    const surface=()=>page.locator("#account-access").evaluate(el=>({background:getComputedStyle(el).backgroundImage,shadow:getComputedStyle(el).boxShadow,token:getComputedStyle(el).getPropertyValue("--blue").trim()}));
    const lightSurface=await surface();
    assert.equal(lightSurface.token,"#214f9a");
    assert.match(lightSurface.background,/linear-gradient/);
    assert.notEqual(lightSurface.shadow,"none");
    await themeToggle.focus();
    await page.keyboard.press("Space");
    assert.equal(await themeToggle.getAttribute("aria-pressed"),"true");
    assert.equal(await scheme(),"dark");
    const darkSurface=await surface();
    assert.equal(darkSurface.token,"#78aaff");
    assert.notEqual(darkSurface.background,lightSurface.background);
    assert.notEqual(darkSurface.shadow,lightSurface.shadow);
    await page.screenshot({path:"artifacts/visual/account-dark-"+name+".png",fullPage:true});
    await page.reload();
    assert.equal(await scheme(),"dark");
    await page.goto(base+"/workspace");
    assert.equal(await scheme(),"dark");
    await page.goto(base);
    assert.equal(await scheme(),"dark");
    assert.equal(await themeToggle.count(),0);
    await page.goto(base+"/account");
    await themeToggle.click();
    assert.equal(await themeToggle.getAttribute("aria-pressed"),"false");
    await page.reload();
    assert.equal(await scheme(),"light");
    assert.deepEqual(errors,[],name+" browser errors");
    // Authenticated UI contract with deterministic mocked responses; real SQL is tested separately.
    const sampleId="11111111-1111-4111-8111-111111111111";
    await page.route("**/api/session",route=>route.fulfill({json:{organization:"Visual QA",tenantId:sampleId,subject:"viewer",role:"viewer"}}));
    const secondWalletId="22222222-2222-4222-8222-222222222222";
    await page.route("**/api/wallets",route=>route.fulfill({json:[
      {id:sampleId,address:"addr_test_first",address_hex:"00",verified_at:"2026-12-10T15:00:00Z"},
      {id:secondWalletId,address:"addr_test_second",address_hex:"01",verified_at:"2026-12-10T15:00:00Z"},
    ]}));
    await page.route("**/api/wallets/treasury?**",route=>{
      const first=new URL(route.request().url()).searchParams.get("id")===sampleId;
      return route.fulfill({json:{
        ledgerAsOf:"2026-12-10T15:00:00Z",verifiedLovelace:first?"12500000":"0",
        pendingLovelace:first?"5000000":"1000000",verifiedCount:first?"1":"0",
        balance:first?{state:"observed",lovelace:"22000000",asOf:"2026-12-10T15:00:00Z"}:{state:"unavailable"},
        receipts:first?[{reference:"QA treasury receipt",lovelace:"12500000",verifiedAt:"2026-12-10T15:00:00Z",invoiceOutput:"a".repeat(64)+"#0",paymentHash:"b".repeat(64)}]:[],
      }});
    });
    await page.route("**/api/organization/operations?**",route=>route.fulfill({json:{
      summary:{verified_lovelace:"9007199254740993",recent_lovelace:"0",verified_count:"1",recent_count:"0",pending_count:"0",attention_count:"1",total_count:"1",agency_verified_lovelace:"4503599627370497",collaborator_verified_lovelace:"4503599627370496",agency_pending_lovelace:"0",collaborator_pending_lovelace:"0",issuing_count:"0"},wallets:{active:"2",revoked:"1"},deliveries:{pending:"1",sending:"1",delivered:"1",dead:"1"},
      asOf:"2026-12-10T15:00:00Z",nextCursor:null,exceptions:{provider_unavailable:"1"},rows:[{id:sampleId,reference:"QA invoice",customer_reference:"CUSTOMER-42",order_reference:"ORDER-101",state:"verified",posting_status:"posted",posting_reference:"ERP-412",delivery_state:"delivered",agency_lovelace:"1000000",collaborator_lovelace:"2000000",attention:true,observation:"provider_unavailable",exception_reason:"provider_unavailable"}]
    }}));
    await page.route("**/api/organization/audit?**",route=>route.fulfill({json:{eventCount:"1",truncated:false,posting:{sequence:"1",externalReference:"ERP-412",recordedAt:"2026-12-10T15:00:00Z",needsReview:false},deliveries:[{sequence:"1",state:"delivered",attempts:2}],events:[{sequence:"1",kind:"confirmation_reached",created_at:"2026-12-10T15:00:00Z",evidence:{evidenceDigest:"a".repeat(64),confirmations:8}}]}}));
    await page.reload();
    await page.waitForFunction(()=>document.querySelector("#operations-metrics")?.textContent.includes("9,007,199,254.740993 ADA"));
    assert.equal(await page.locator("#org-draft").isVisible(),false);
    assert.equal(await page.getByRole("navigation",{name:"Organization sections"}).getByRole("link").count(),4);
    assert.equal(await page.locator("#control-plane").isVisible(),true);
    assert.equal(await page.locator("#organization-payments").getAttribute("data-snapshot"),"ready");
    assert.equal(await page.locator("#org-payment-list").evaluate(el=>el.inert),false);
    assert.match(await page.locator("#allocation-values").textContent(),/4,503,599,627.370497 ADA/);
    assert.equal(await page.locator("#agency-allocation").evaluate(el=>el.value),5000);
    await page.locator("#review-queue").click();
    assert.equal(await page.locator("#operation-filter").inputValue(),"attention");
    assert.equal(await page.locator("#org-payment-list .operation-warning").count(),1);
    const [filtered] = await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).searchParams.get("reason")==="provider_unavailable"),
      page.getByRole("button",{name:"Provider unavailable · 1",exact:true}).click(),
    ]);
    assert.equal(new URL(filtered.url()).searchParams.get("filter"),"attention");
    await page.locator("#org-payment-list").getByRole("button",{name:"Inspect audit evidence",exact:true}).click();
    assert.equal(await page.getByRole("button",{name:"Review & recheck",exact:true}).count(),0);
    await page.waitForFunction(()=>document.querySelector("#org-payment-list").textContent.includes("Settlement verified"));
    assert.match(await page.locator("#org-payment-list").textContent(),/delivered · 2 attempts/);
    const historical=page.locator(".invoice-events > li[data-event-category=confirmation]");
    assert.equal(await historical.count(),1);
    assert.match(await historical.textContent(),/Event #1/);
    assert.match(await historical.textContent(),/8 confirmations recorded at this event/);
    assert.equal(await historical.locator(".audit-fingerprint code").isVisible(),false);
    await historical.getByText("Evidence fingerprint (SHA-256)",{exact:true}).click();
    assert.equal(await historical.locator(".audit-fingerprint code").textContent(),"a".repeat(64));
    assert.equal(await historical.locator(".audit-fingerprint code").isVisible(),true);
    assert.equal(await page.locator("#org-payment-list > li").getAttribute("data-attention"),"true");
    assert.equal(await page.getByText("Posted to accounting",{exact:true}).isVisible(),true);
    assert.match(await page.locator("#org-payment-list").textContent(),/Accounting posting · ERP-412/);
    await page.getByText("Commercial record",{exact:true}).waitFor();
    assert.equal(await page.getByText("CUSTOMER-42",{exact:true}).isVisible(),true);
    assert.equal(await page.getByText("ORDER-101",{exact:true}).isVisible(),true);
    assert.equal(await page.locator(".invoice-next-step").textContent(),"Next stepReview the evidence and ask an operator to investigate.");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name+" authenticated operations overflow");
    await page.waitForFunction(()=>document.querySelector("#treasury-balance").textContent==="22 ADA");
    await page.locator("#treasury-history summary").click();
    assert.match(await page.getByRole("link",{name:"Inspect settlement evidence →"}).getAttribute("href"),/paymentHash=b{64}/);
    assert.equal(await page.locator("#treasury-verified").textContent(),"12.5 ADA");
    assert.equal(await page.locator("#treasury-pending").textContent(),"5 ADA");
    await page.locator("#wallet-treasury").screenshot({path:"artifacts/visual/treasury-"+name+".png"});
    await page.locator("#treasury-wallet").selectOption(secondWalletId);
    await page.waitForFunction(()=>document.querySelector("#treasury-pending").textContent==="1 ADA");
    assert.equal(await page.locator("#treasury-balance").textContent(),"—");
    assert.equal(await page.locator("#treasury-history").isVisible(),false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name+" treasury overflow");
    await page.screenshot({path:"artifacts/visual/operations-"+name+".png",fullPage:true});
    assert.deepEqual(errors,[],name+" authenticated browser errors");
    await page.close();
  }
  // Enterprise issue controls using a mocked wallet and HTTP responses, no actual transaction.
  const issuePage=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:"reduce"});
  const id="11111111-1111-4111-8111-111111111111",txHash="a".repeat(64);
  await issuePage.addInitScript(({txHash})=>{window.cardano={qa:{name:"QA wallet",enable:async()=>({getNetworkId:async()=>0,getChangeAddress:async()=>"60"+"ab".repeat(28),getUtxos:async()=>["abcd"],signTx:async()=>"abcd",submitTx:async()=>txHash})}};},{txHash});
  let prepared=false;
  await issuePage.route("**/api/session",r=>r.fulfill({json:{organization:"QA",tenantId:id,subject:"operator",role:"operator"}}));
  await issuePage.route("**/api/wallets",r=>r.fulfill({json:[]}));
  await issuePage.route("**/api/organization/operations?**",r=>r.fulfill({json:{summary:{verified_lovelace:"0",recent_lovelace:"0",verified_count:"0",recent_count:"0",pending_count:prepared?"1":"0",attention_count:"0",total_count:"1"},asOf:"2026-12-10T15:00:00Z",nextCursor:null,rows:[{id,reference:"Issue QA",state:prepared?"issuing":"draft",agency_lovelace:"1000000",collaborator_lovelace:"2000000",prepared_issuance:prepared,invoice_output:prepared?txHash+"#0":null}]}}));
  await issuePage.route("**/api/organization/prepare-issue",r=>{assert.equal(r.request().postDataJSON().id,id);prepared=true;return r.fulfill({json:{tx:"abcd",txHash,invoiceReference:txHash+"#0",feeLovelace:"200000"}});});
  await issuePage.route("**/api/witness",r=>r.fulfill({json:{tx:"abcd"}}));
  await issuePage.goto(base+"/account");
  await issuePage.locator("#org-payment-list summary").filter({hasText:"Payment details & actions"}).click();
  await issuePage.getByRole("button",{name:"Prepare & authorize issuance"}).click();
  await issuePage.waitForFunction(()=>document.querySelector("#issue-progress-message").textContent.includes("Waiting for independent"));
  await issuePage.waitForFunction(()=>document.querySelector("#org-payment-list").textContent.includes("Resume same prepared transaction"));
  assert.equal(await issuePage.locator("#issue-progress [data-progress=done]").count(),3);
  await issuePage.close();
  for (const width of [1440,390]) {
    const page=await browser.newPage({viewport:{width,height:900},reducedMotion:"reduce"});
    const batchId="98765432-1111-4111-8111-111111111111";
    const invoiceId="12345678-1111-4111-8111-111111111111";
    let imported=false,importCount=0,failSnapshot=width===390;
    await page.route("**/api/session",r=>r.fulfill({json:{role:"owner"}}));
    await page.route("**/api/wallets",r=>r.fulfill({json:[{address:"addr_test1example"}]}));
    await page.route(/\/api\/organization\/batches(?:\/import)?(?:\?.*)?$/,async r=>{
      const url=new URL(r.request().url());
      if(url.pathname.endsWith("/import")){
        const input=r.request().postDataJSON();
        assert.equal(input.rows[0].reference,"Services, December");
        assert.equal(input.rows.length,1);
        imported=true;importCount++;
        return r.fulfill({json:{id:batchId,count:1}});
      }
      if(!url.searchParams.has("id"))return r.fulfill({json:imported?[{id:batchId,label:"December close",invoice_count:1}]:[]});
      if(failSnapshot)return r.fulfill({status:503,json:{error:"QA snapshot unavailable"}});
      return r.fulfill({json:{id:batchId,label:"December close",asOf:"2026-12-10T15:00:00Z",rows:[{
        id:invoiceId,order_reference:"ORDER-001",reference:"Services, December",customer_reference:"CUSTOMER-42",
        state:"verified",agency_lovelace:"3000000",collaborator_lovelace:"1500000",accounting_state:"awaiting_posting",webhook_state:"delivered",exception_reason:"stale_observation",
      }]}});
    });
    await page.goto(base+"/batches");
    await page.getByText("No saved batches yet.",{exact:true}).waitFor();
    assert.equal(await page.getByRole("button",{name:"Refresh snapshot"}).isEnabled(),true);
    await page.getByText("Import invoice drafts",{exact:true}).click();
    await page.getByLabel("Batch name").fill("December close");
    await page.getByLabel("Invoice CSV").setInputFiles({name:"orders.csv",mimeType:"text/csv",buffer:Buffer.from(
      'orderReference,customerReference,reference,collaboratorAddress,agencyLovelace,collaboratorLovelace\r\nORDER-001,CUSTOMER-42,"Services, December",addr_test1other,3000000,1500000\r\n',
    )});
    await page.getByRole("button",{name:"Review import"}).click();
    await page.getByText("1 draft ready to register · 4.5 ADA total",{exact:true}).waitFor().catch(async error=>{
      assert.fail((await page.locator("#batch-control-status").textContent())||error.message);
    });
    const [importResponse]=await Promise.all([
      page.waitForResponse(response=>new URL(response.url()).pathname==="/api/organization/batches/import"&&response.request().method()==="POST"),
      page.getByRole("button",{name:"Register drafts"}).click(),
    ]);
    assert.equal(importResponse.status(),200,"Batch import response");
    assert.equal(imported,true,"Batch import must reach the fixture");
    if(width===390){
      await page.getByText("Batch registered · 1 registered draft. Refresh snapshot to view it; do not import again.",{exact:true}).waitFor();
      assert.equal(await page.locator("#batch-export").isDisabled(),true);
      assert.equal(await page.locator(".batch-ledger").getAttribute("data-snapshot"),"unavailable");
      failSnapshot=false;
      await page.getByRole("button",{name:"Refresh snapshot"}).click();
      await page.getByText("Registered batch snapshot recovered.",{exact:true}).waitFor();
      assert.equal(importCount,1,"Recovery must not send another import");
    }else{
    await page.getByText("Batch ready · 1 registered draft.",{exact:true}).waitFor().catch(async error=>{
      assert.fail("Batch load: "+(await page.locator("#batch-control-status").textContent())+" / "+(await page.locator("#batch-status").textContent())+" / "+error.message);
    });
    }
    assert.equal(await page.locator(".batch-ledger").getAttribute("data-snapshot"),"ready");
    const link=page.getByRole("link",{name:"ORDER-001"});
    await link.waitFor();
    const invoiceHref=await link.getAttribute("href");
    const invoiceUrl=new URL(invoiceHref,base);
    assert.equal(invoiceUrl.searchParams.get("invoice"),invoiceId);
    assert.equal(invoiceUrl.searchParams.get("batch"),batchId);
    assert.equal(new URL(page.url()).searchParams.get("batch"),batchId);
    assert.equal(await page.locator("#batch-invoices .batch-row-state").textContent(),"Needs attention");
    assert.equal(await page.locator("#batch-invoices .batch-row-state").getAttribute("title"),"stale observation");
    await page.locator("#batch-filter").selectOption("posted");
    assert.equal(await page.locator("#batch-invoices").textContent(),"No invoices match this view.");
    await page.locator("#batch-filter").selectOption("attention");
    await link.waitFor();
    const [download]=await Promise.all([page.waitForEvent("download"),page.getByRole("button",{name:"Export CSV"}).click()]);
    assert.equal(download.suggestedFilename(),"splitledger-closing-"+batchId+".csv");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await page.screenshot({path:"artifacts/visual/batches-"+width+".png",fullPage:true});
    await page.route("**/api/organization/operations?**",r=>r.fulfill({json:{
      summary:{verified_lovelace:"0",recent_lovelace:"0",verified_count:"0",recent_count:"0",pending_count:"0",attention_count:"0",total_count:"1"},asOf:"2026-12-10T15:00:00Z",nextCursor:null,rows:[{id:invoiceId,reference:"Batch QA invoice",state:"verified",agency_lovelace:"3000000",collaborator_lovelace:"1500000"}]
    }}));
    await page.goto(invoiceUrl.href);
    await page.waitForFunction(()=>document.querySelector("#organization-payments").dataset.snapshot==="ready");
    assert.equal(await page.locator("#invoice-context-label").textContent(),"Viewing a single invoice");
    assert.equal(await page.locator("details[data-invoice]").getAttribute("open"),"");
    assert.equal(await page.getByRole("link",{name:"Return to batch"}).getAttribute("href"),"/batches?batch="+batchId);
    const [allRequest]=await Promise.all([
      page.waitForRequest(r=>new URL(r.url()).pathname==="/api/organization/operations"&&!new URL(r.url()).searchParams.has("invoice")),
      page.getByRole("button",{name:"Show all invoices"}).click()
    ]);
    assert.equal(new URL(allRequest.url()).searchParams.get("filter"),"all");
    await page.getByRole("link",{name:"Return to batch"}).click();
    await page.getByRole("link",{name:"ORDER-001"}).waitFor();
    assert.equal(await page.locator("#batch-select").inputValue(),batchId);
    assert.equal(importCount,1);
    await page.close();
  }
  // Every application header must use the selected theme's surface and text.
  for (const [theme, background, foreground] of [
    ["light", "rgb(255, 255, 255)", "rgb(16, 37, 31)"],
    ["dark", "rgb(21, 23, 21)", "rgb(243, 238, 227)"],
  ]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    await page.addInitScript(value => localStorage.setItem("splitledger-theme", value), theme);
    for (const route of ["/account", "/verify", "/batches", "/workspace", "/pay"]) {
      await page.goto(base + route);
      const colors = await page.locator("body > header").evaluate(header => ({
        background: getComputedStyle(header).backgroundColor,
        foreground: getComputedStyle(header.querySelector(".brand")).color,
        scheme: getComputedStyle(document.documentElement).colorScheme,
      }));
      assert.deepEqual(colors, { background, foreground, scheme: theme }, route + " " + theme + " header");
    }
    await page.close();
  }
  // Normal-motion test, in addition to the reduced-motion viewport matrix.
  const motion=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:"no-preference"});
  await motion.goto(base);
  await motion.waitForFunction(()=>document.querySelector(".split-visual").dataset.phase==="5");
  await motion.locator("#evidence-demo").scrollIntoViewIfNeeded();
  await motion.waitForFunction(()=>document.querySelectorAll("#evidence-demo [data-state=passed]").length===5);
  await motion.locator("#verification").screenshot({path:"artifacts/visual/verification-glass-desktop.png"});
  await motion.locator("#simulate-invalid").click();
  await motion.waitForFunction(()=>document.querySelector("#evidence-status").textContent.includes("Simulated rejection"));
  await motion.locator("#payment-demo").scrollIntoViewIfNeeded();
  await motion.locator("#evidence-demo").scrollIntoViewIfNeeded();
  assert.equal(await motion.locator("#evidence-demo [data-state=failed]").count(),1);
  await motion.locator("#simulate-payment").click();
  await motion.getByRole("button",{name:"Record",exact:true}).click();
  await motion.waitForFunction(()=>document.querySelector("#phase-symbol").classList.contains("symbol-receipt"));
  assert.equal(await motion.locator(".split-visual").getAttribute("data-phase"),"4");
  await motion.locator("#simulate-payment").click();
  await motion.waitForFunction(()=>document.querySelector(".split-visual").dataset.phase==="2");
  assert.equal(await motion.locator("#payment-demo svg:visible .trace-inbound .trace-pulse").evaluate(el=>getComputedStyle(el).animationName),"trace-transit");
  assert.equal(await motion.locator("#payment-demo svg:visible .trace-agency .trace-pulse").evaluate(el=>getComputedStyle(el).animationName),"trace-transit");
  assert.equal(await motion.locator("#payment-demo svg:visible .trace-collaborator .trace-pulse").evaluate(el=>getComputedStyle(el).animationName),"trace-transit");
  await motion.waitForFunction(()=>document.querySelector(".split-visual").dataset.phase==="5");
  assert.equal(await motion.locator("#payment-demo .settlement-stages [data-progress=done]").count(),5);
  await motion.locator("#simulate-payment").click();
  await motion.waitForFunction(()=>document.querySelector(".split-visual").dataset.phase==="2");
  await motion.getByRole("button",{name:"Record",exact:true}).click();
  await motion.waitForTimeout(1450);
  assert.equal(await motion.locator(".split-visual").getAttribute("data-phase"),"4","cancelled choreography must not advance");
  await motion.locator("#simulate-payment").click();
  await motion.emulateMedia({reducedMotion:"reduce"});
  await motion.waitForFunction(()=>document.querySelector(".split-visual").dataset.phase==="5");
  assert.equal(await motion.locator("#payment-demo svg:visible .trace-inbound .trace-pulse").evaluate(el=>getComputedStyle(el).animationName),"none");
  await motion.emulateMedia({reducedMotion:"no-preference"});
  await motion.locator(".monitor-console").scrollIntoViewIfNeeded();
  assert.equal(await motion.locator(".monitor-track .is-confirmed").count(),8);
  await motion.waitForTimeout(500);
  assert.equal(await motion.locator("#monitor-depth").textContent(),"8 / 8","scrolling must not start monitor");
  await motion.getByRole("button",{name:"Watch settlement"}).click();
  await motion.waitForFunction(()=>document.querySelector("#monitor-finance").textContent==="Confirming");
  await motion.waitForFunction(()=>document.querySelector("#monitor-status").textContent==="Simulation: confirmation policy reached.");
  assert.equal(await motion.locator(".monitor-track .is-confirmed").count(),8);
  await motion.close();
} finally {await browser.close();}
