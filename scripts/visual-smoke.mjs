import assert from "node:assert/strict";
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
const base=process.env.STUDIO_SMOKE_URL ?? "http://127.0.0.1:3105";
await mkdir("artifacts/visual",{recursive:true});
const browser=await chromium.launch({headless:true});
try {
  for(const [name,width,height] of [["desktop",1440,1000],["mobile",390,844]]){
    const page=await browser.newPage({viewport:{width,height},reducedMotion:"reduce"});
    const errors=[];
    page.on("pageerror",error=>errors.push(error.message));
    await page.goto(base,{waitUntil:"networkidle"});
    await page.waitForFunction(()=>document.querySelector("#platform-provider").textContent==="Not configured");
    assert.equal(await page.locator("h1").count(),1);
    assert.equal(await page.locator(".suite-card").count(),3);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name+" landing overflow");
    await page.locator("#simulate-invalid").click();
    await page.waitForFunction(()=>document.querySelector("#evidence-status").textContent.includes("Simulated rejection"));
    assert.equal(await page.locator('[data-state="failed"]').count(),1);
    await page.locator("#simulate-valid").click();
    await page.waitForFunction(()=>document.querySelector("#evidence-status").textContent.includes("Simulated success"));
    assert.equal(await page.locator('[data-state="passed"]').count(),5);
    await page.locator('[data-monitor="outage"]').click();
    await page.waitForFunction(()=>document.querySelector("#monitor-observation").textContent==="Unavailable");
    assert.equal(await page.locator("#monitor-finance").textContent(),"Verified");
    await page.screenshot({path:"artifacts/visual/landing-"+name+".png",fullPage:true});
    await page.goto(base+"/verify");
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name+" verifier overflow");
    await page.screenshot({path:"artifacts/visual/verify-"+name+".png",fullPage:true});
    assert.deepEqual(errors,[],name+" browser errors");
    await page.close();
  }
} finally {await browser.close();}
