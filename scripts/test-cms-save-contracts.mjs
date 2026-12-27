// Actual mounted consumer controls. All actions use the synthetic provider in
// test-cms-browser; no auth, catalogue, storage or paid generation is contacted.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

async function testContentRecovery(page, origin) {
  await page.goto(origin + "/admin/content?offline");
  const alert = page.getByRole("main").getByRole("alert");
  const form = page.getByRole("form", { name: "Edit site content" });
  const title = form.getByRole("textbox", { name: "Site title" });
  const footer = form.getByRole("textbox", { name: "Footer text" });
  const refresh = offline => page.evaluate(unavailable => {
    window.fixtureContentUnavailable = unavailable;
    window.fixtureRerender();
  }, offline);
  await alert.filter({ hasText: /reload/i }).waitFor();
  assert.equal(await form.count(), 0, "No editor for fallback content");
  await refresh(false);
  assert.equal(await title.inputValue(), "Fixture site title");
  assert.equal(await footer.inputValue(), "Fixture public footer.");
  await footer.fill("Unpublished footer");
  await title.fill("Unpublished title");
  await title.evaluate(node => node.setSelectionRange(1, 5));
  const input = await title.elementHandle();
  for (const offline of [true, false]) {
    await refresh(offline);
    await alert.waitFor({ state: offline ? "visible" : "detached" });
    assert.ok(await input.evaluate(node => node === document.activeElement), "The same field retains focus");
    assert.deepEqual(await input.evaluate(node => [node.selectionStart, node.selectionEnd]), [1, 5]);
    assert.equal(await title.inputValue(), "Unpublished title");
    assert.equal(await footer.inputValue(), "Unpublished footer");
    assert.equal(await form.getByRole("status").innerText(), "Unsaved changes");
  }
  assert.deepEqual(await page.evaluate(() => window.fixtureWrites), []);
  await page.evaluate(() => { window.fixtureDrain = true; window.fixtureSuccess = true; });
  await form.getByRole("button", { name: "Save changes" }).click();
  await form.getByText("Fixture site content saved.").waitFor();
  assert.deepEqual(await page.evaluate(() => window.fixtureWrites), [{
    kind: "content-save", payload: { seoTitle: "Unpublished title", footerText: "Unpublished footer" },
  }]);

  await refresh(true);
  await alert.waitFor();
  assert.ok(await input.evaluate(node => node.isConnected), "A clean refresh failure keeps the editor mounted");
  await page.evaluate(() => {
    window.fixtureSiteContent = { seoTitle: "Another title", footerText: "Another editor's footer" };
  });
  await refresh(false);
  await alert.waitFor({ state: "detached" });
  assert.equal(await footer.inputValue(), "Another editor's footer");
  await title.fill("Title only");
  await form.getByRole("button", { name: "Save changes" }).click();
  await page.waitForFunction(() => window.fixtureWrites.length === 2);
  assert.deepEqual(await page.evaluate(() => window.fixtureWrites.at(-1).payload),
    { seoTitle: "Title only", footerText: "Another editor's footer" });
}

async function testAutomaticTextNavigation(page, origin) {
  for (const kind of ["check-progress", "alt-setting", "paid-retry"]) {
    await page.goto(origin + "/admin/photos/tools");
    const section = page.getByRole("region", { name: "Automatic text", exact: true });
    const content = page.getByRole("link", { name: "Content", exact: true });
    await page.evaluate(() => { window.fixtureHoldDrafts = true; });
    if (kind === "check-progress") {
      await section.getByRole("button", { name: "Check progress" }).click();
    } else {
      await section.getByText("Text settings and history").click();
      if (kind === "paid-retry") await section.getByText("Recent text updates (1)").click();
      const name = kind === "paid-retry" ? /Retry generation for/ : "Enable automatic alt text";
      await section.getByRole("button", { name }).click();
      await page.getByRole("alertdialog").getByRole("button").last().click();
    }
    await page.waitForFunction(() => window.fixtureGates.length === 1);
    await page.getByText("Suggested text", { exact: true }).click();
    await page.waitForFunction(() => window.fixtureGates.length === 2);
    await page.evaluate(() => window.fixtureGates.shift()());
    await section.getByRole("alert").waitFor();
    assert.equal(await section.getAttribute("aria-busy"), "true", "The draft list still holds the transition");
    assert.deepEqual(await page.evaluate(() => window.fixtureWrites), [{ kind }]);

    const prompts = [];
    const accept = dialog => { prompts.push(dialog.type()); return dialog.accept(); };
    page.on("dialog", accept);
    await content.press("Enter");
    page.off("dialog", accept);
    if (kind === "check-progress") {
      assert.deepEqual(prompts, ["confirm"], "A progress read can be abandoned");
      assert.equal(new URL(page.url()).pathname, "/admin/content");
    } else {
      assert.deepEqual(prompts, [], "A write blocks navigation without offering to leave");
      assert.equal(new URL(page.url()).pathname, "/admin/photos/tools");
      await page.evaluate(() => window.fixtureGates.shift()());
      await section.getByRole("button", { name: "Check progress", disabled: false }).waitFor();
      await content.click();
      assert.equal(new URL(page.url()).pathname, "/admin/content");
    }
  }
}

export async function testCmsSaveContracts({page,origin,screenshots}) {
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await testContentRecovery(page, origin);
    await testAutomaticTextNavigation(page, origin);
  }
  const measurements=[];
  const box=locator=>locator.evaluate(node=>{const b=node.getBoundingClientRect();return {x:b.x,y:b.y+scrollY,width:b.width,height:b.height};});
  const stable=(idle,busy,keys=["x","y","width","height"])=>{
    for(const key of keys)assert.ok(Math.abs(idle[key]-busy[key])<=1,"Stable "+key+": "+JSON.stringify({idle,busy}));
  };
  const shot=async(name,target)=>{
    if(!screenshots)return;
    await page.evaluate(()=>document.fonts.ready);
    await target.scrollIntoViewIfNeeded();
    await target.screenshot({path:join(screenshots,name+"-control.png")});
    await page.evaluate(()=>{scrollTo(0,0);return new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
    await page.screenshot({path:join(screenshots,name+"-page.png"),fullPage:true});
  };
  const release=()=>page.evaluate(()=>{window.fixtureDrain=true;window.fixtureGates.splice(0).forEach(resolve=>resolve());});
  const theme=async value=>{
    await page.getByRole("button",{name:"Account",exact:true}).click();
    await page.getByRole("combobox",{name:"Appearance",exact:true}).selectOption(value);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => {
      const header = document.querySelector(".cms-masthead");
      const measured = header.parentElement.style.getPropertyValue("--cms-header-height");
      return header.querySelector(".cms-account").hidden && Math.round(parseFloat(measured)) === header.offsetHeight;
    });
  };
  const idleForm=kind=>page.waitForFunction(selector=>document.querySelector(selector)?.getAttribute("aria-busy")==="false",
    kind==="content"?'form[aria-label="Edit site content"]':"article form");
  for(const width of [320,390,768,1440])for(const appearance of ["light","dark"])for(const kind of ["content","draft"]) {
    await page.setViewportSize({width,height:1000});
    await page.goto(origin+(kind==="content"?"/admin/content":"/admin/photos/tools"),{waitUntil:"networkidle"});
    await theme(appearance);
    if(kind==="draft") {
      await page.evaluate(()=>{window.fixtureDraftDelayed=true;});
      await page.getByText("Suggested text",{exact:true}).click();
      await page.locator("article").first().getByText("Review draft · version",{exact:false}).click();
    }
    const form=kind==="content"?page.getByRole("form",{name:"Edit site content",exact:true}):page.locator("article form").first();
    const input=kind==="content"?form.getByRole("textbox",{name:"Site title",exact:true}):form.locator("textarea").first();
    await input.fill("Retain synthetic "+kind+" edit");
    if(kind==="draft") {
      await page.getByText("Save or discard draft edits before previewing a batch.").waitFor();
      await page.evaluate(()=>{window.fixtureUnavailable=true;window.fixtureRerender();});
      await page.getByText("Draft review is unavailable",{exact:false}).waitFor();
      assert.equal(await input.isDisabled(),true);
      await page.evaluate(()=>{window.fixtureUnavailable=false;window.fixtureRerender();});
      await page.getByText("Draft review is unavailable",{exact:false}).waitFor({state:"detached"});
      assert.equal(await input.inputValue(),"Retain synthetic draft edit");
    }
    const save=form.getByRole("button",{name:kind==="content"?"Save changes":"Save private draft",exact:true});
    const neighbor=kind==="content"?form.locator("#footer-text-status"):form.getByRole("button",{name:"Discard edits",exact:true});
    const before=await box(save),neighborBefore=await box(neighbor),tag=kind+"-"+appearance+"-"+width;
    await shot(tag+"-idle",save.locator("xpath=.."));
    await form.evaluate(node=>{node.requestSubmit();node.requestSubmit();});
    const pending=form.getByRole("button",{name:"Saving…",exact:true});
    await pending.waitFor();
    const busy=await box(pending),neighborBusy=await box(neighbor);
    stable(before,busy);stable(neighborBefore,neighborBusy,kind==="content"?["x","y","height"]:undefined);
    assert.equal(await input.isDisabled(),true);
    assert.equal(await form.getAttribute("aria-busy"),"true");
    assert.equal(await pending.getAttribute("aria-busy"),"true");
    assert.equal(await form.getByRole("status").innerText(),kind==="content"?"Saving changes…":"Working…");
    await shot(tag+"-pending",pending.locator("xpath=.."));
    await release();await idleForm(kind);
    assert.equal(await page.evaluate(()=>window.fixtureWrites.length),1,"One same-turn save");
    assert.equal(await input.inputValue(),"Retain synthetic "+kind+" edit");
    await form.getByRole("alert").waitFor();
    await shot(tag+"-rejected",save.locator("xpath=.."));
    await page.evaluate(()=>{window.fixtureDrain=false;window.fixtureGates=[];});
    await save.click();await pending.waitFor();
    const render=Number(await page.locator("[data-fixture-render]").getAttribute("data-fixture-render"));
    await page.evaluate(()=>window.fixtureRerender());
    await page.waitForFunction(next=>Number(document.querySelector("[data-fixture-render]")?.dataset.fixtureRender)===next,render+1);
    await form.evaluate(node=>{node.requestSubmit();node.requestSubmit();node.requestSubmit();});
    await release();await idleForm(kind);
    const calls=await page.evaluate(()=>window.fixtureWrites);
    assert.equal(calls.length,2,"Exactly one deliberate retry; no reentrant writes after rerender");
    for(const call of calls) {
      if(kind==="content")assert.equal(call.payload.seoTitle,"Retain synthetic content edit");
      else {assert.equal(call.fields.title,"Retain synthetic draft edit");assert.equal(call.version,1);}
    }
    assert.equal(await input.inputValue(),"Retain synthetic "+kind+" edit");
    assert.equal(await save.locator(".cms-action-label").count(),2);
    assert.equal(await save.locator("svg").count(),kind==="content"?1:0);
    await page.evaluate(()=>{window.fixtureDrain=false;window.fixtureGates=[];window.fixtureSuccess=true;});
    await save.click();await pending.waitFor();await release();await idleForm(kind);
    if(kind==="draft") {
      await page.locator("article").first().getByText("Review draft · version 2",{exact:false}).waitFor();
      await page.getByRole("status").getByText("Fixture private draft saved. Nothing published.",{exact:true}).waitFor();
      await shot(tag+"-success-summary",page.locator("article").first());
      await page.locator("article").first().getByText("Review draft · version 2",{exact:false}).click();
    } else await form.getByRole("status").getByText("Fixture site content saved.",{exact:true}).waitFor();
    assert.equal(await input.inputValue(),"Retain synthetic "+kind+" edit");
    assert.equal(await save.isDisabled(),true);
    await shot(tag+"-success",save.locator("xpath=.."));
    measurements.push({placement:kind==="content"?"E-130":"E-182",width,appearance,before,busy,neighborBefore,neighborBusy,requests:3});
  }
  for(const width of [320,1440])for(const appearance of ["light","dark"])for(const kind of ["photo-progress","automatic-progress","cleanup","photo-remove","media-remove","paid-retry","alt-setting"]) {
    await page.setViewportSize({width,height:1000});
    await page.goto(origin+(kind==="photo-remove"?"/admin/photos/fictional/edit":kind==="media-remove"?"/admin/media?deleteEnabled=1":"/admin/progress-fixture"),{waitUntil:"networkidle"});
    await theme(appearance);
    let scope,button,pendingName;
    if(kind==="photo-progress"){scope=page.getByRole("region",{name:"Photograph text progress",exact:true});button=scope.getByRole("button",{name:"Check progress",exact:true});pendingName="Checking…";}
    else if(kind==="automatic-progress"){scope=page.getByRole("region",{name:"Automatic text fixture",exact:true});button=scope.getByRole("button",{name:"Check progress",exact:true});pendingName="Working…";}
    else if(kind==="cleanup"){scope=page.getByRole("region",{name:"Cleanup fixture",exact:true});button=scope.getByRole("button",{name:"Remove unused file",exact:true});pendingName="Removing file…";}
    else if(kind==="photo-remove"){await page.getByText("Remove this photograph",{exact:true}).click();scope=page.locator("section[aria-label^='Edit photo']");button=scope.getByRole("button",{name:"Remove permanently: Elliot review photograph.jpg",exact:true});pendingName="Remove permanently: Elliot review photograph.jpg";}
    else if(kind==="media-remove"){await page.getByText("Unused upload.jpg",{exact:true}).click();scope=page.locator("details").first();button=scope.getByRole("button",{name:"Permanently remove",exact:true});pendingName="Removing…";await page.evaluate(()=>{window.fixtureMediaError=true;});}
    else {
      scope=page.getByRole("region",{name:"Automatic text fixture",exact:true});
      await scope.getByText("Text settings and history",{exact:true}).click();
      if(kind==="paid-retry"){await scope.getByText("Recent text updates (1)",{exact:true}).click();button=scope.getByRole("button",{name:"Retry generation for Fixture pending photograph.jpg",exact:true});pendingName="Retry generation for Fixture pending photograph.jpg";}
      else {button=scope.getByRole("button",{name:"Enable automatic alt text",exact:true});pendingName="Enable automatic alt text";}
    }
    if(kind==="photo-remove")await scope.locator('input[name="title"]').fill("Unfinished edit");
    if(kind==="cleanup"&&appearance==="dark")await page.evaluate(()=>{window.fixtureRejectCleanup=true;});
    const before=await box(button),tag=kind+"-"+appearance+"-"+width;
    await shot(tag+"-idle",button);
    if(["photo-progress","automatic-progress"].includes(kind))await button.evaluate(node=>{node.click();node.click();});
    else {await button.click();await page.getByRole("alertdialog").getByRole("button").last().click();}
    const pending=scope.getByRole("button",{name:pendingName,exact:true});
    await page.waitForFunction(()=>window.fixtureWrites.length>0);
    await page.waitForFunction(node=>node.matches(":disabled"),await pending.elementHandle());
    const busy=await box(pending);stable(before,busy);
    if(kind==="photo-remove"){
      assert.equal(await scope.getByRole("button",{name:"Save changes",exact:true}).isDisabled(),true);
      await scope.locator("form").evaluate(form=>form.requestSubmit());
    }
    if(kind==="media-remove"){
      assert.ok(await page.locator("#media-search").isDisabled(),"Filtering cannot unmount a pending removal");
      await page.locator('main a[href="/admin/photos"]').click();
      assert.equal(new URL(page.url()).pathname,"/admin/media");
    }
    assert.equal(await page.evaluate(()=>window.fixtureWrites.length),1,kind+" admits one request");
    if(["cleanup","photo-remove"].includes(kind))assert.equal(await pending.locator("svg").count(),1);
    await shot(tag+"-pending",pending);
    if(kind==="media-remove")await page.evaluate(()=>window.fixtureMediaRelease());else await release();
    await scope.getByRole("alert").waitFor();
    if(kind==="cleanup"&&appearance==="dark")assert.match(await scope.getByRole("alert").innerText(),/could not be confirmed/);
    if(kind==="photo-remove")assert.equal(await scope.locator('input[name="title"]').inputValue(),"Unfinished edit");
    if(["photo-progress","automatic-progress"].includes(kind)) {
      await page.evaluate(()=>{window.fixtureDrain=false;window.fixtureGates=[];});
      await scope.getByRole("button",{name:"Check progress",exact:true}).click();
      await scope.getByRole("button",{name:pendingName,exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>window.fixtureWrites.length),2,"Known failed read permits one deliberate retry");
      await release();
      await scope.getByRole("button",{name:"Check progress",exact:true}).waitFor();
    }
    measurements.push({placement:kind,width,appearance,before,busy,requests:1,pendingName});
  }
  for(const width of [320,390,768,1440])for(const appearance of ["light","dark"]) {
  await page.setViewportSize({width,height:1000});
  const tag=appearance+"-"+width;
  await page.goto(origin+"/admin/photos/tools",{waitUntil:"networkidle"});
  await theme(appearance);
  await page.getByText("Suggested text",{exact:true}).click();
  await page.getByText("Bulk application and batch recovery (advanced)",{exact:true}).click();
  const selected=page.locator("article input[type=checkbox]").first();
  await selected.check();
  await page.getByPlaceholder("Approval UUID").fill("fixture-approval");
  await page.getByRole("button",{name:"Recover approval and results",exact:true}).click();
  const apply=page.getByRole("button",{name:"Confirm and apply eligible fields",exact:true});
  await apply.waitFor();const applyBefore=await box(apply);
  assert.equal(await selected.isChecked(),false);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem("elliot:photograph-text:approval")),"fixture-approval");
  await shot("batch-apply-"+tag+"-idle",apply);
  await apply.click();
  await page.getByRole("alertdialog").getByRole("button",{name:"Apply eligible fields",exact:true}).click();
  const applying=page.getByRole("button",{name:"Applying…",exact:true});
  await applying.waitFor();const applyBusy=await box(applying);stable(applyBefore,applyBusy);
  await shot("batch-apply-"+tag+"-pending",applying);
  await page.locator('a[href="/admin/photos"]').first().press("Enter");
  assert.equal(new URL(page.url()).pathname,"/admin/photos/tools");
  await release();
  await page.getByRole("alert").filter({hasText:"Fixture batch interrupted"}).waitFor();
  const resume=page.getByRole("button",{name:"Resume approved batch",exact:true});
  await resume.waitFor();const resumeBox=await box(resume);
  stable(applyBefore,resumeBox,["x","width","height"]);
  await shot("batch-apply-"+tag+"-resume",resume);
  assert.ok(await page.getByRole("region",{name:"Batch change preview",exact:true}).isVisible());
  assert.equal(await page.evaluate(()=>window.fixtureWrites.length),1);
  await page.goto(origin+"/admin/login",{waitUntil:"networkidle"});
  await theme(appearance);
  await page.evaluate(()=>{window.fixtureHoldLogin=true;});
  await page.getByRole("textbox",{name:"Email",exact:true}).fill("fixture@example.invalid");
  await page.getByLabel("Password",{exact:true}).fill("not-a-real-password");
  const login=page.getByRole("form",{name:"Sign in to the archive",exact:true});
  const loginBefore=await box(login.getByRole("button",{name:"Sign in",exact:true}));
  await shot("login-"+tag+"-idle",login.getByRole("button",{name:"Sign in",exact:true}));
  await login.evaluate(node=>{node.requestSubmit();node.requestSubmit();});
  const signingIn=login.getByRole("button",{name:"Signing in…",exact:true});
  await signingIn.waitFor();stable(loginBefore,await box(signingIn));
  assert.equal(await signingIn.locator("svg").count(),1);
  await shot("login-"+tag+"-pending",signingIn);
  await release();
  await page.waitForFunction(()=>document.querySelector('form[aria-label="Sign in to the archive"]').getAttribute("aria-busy")==="false");
  assert.equal(await page.evaluate(()=>window.fixtureWrites.length),1);
  await page.getByText("Fixture sign-in denied. No real authentication.",{exact:true}).waitFor();
  // Preserve React's existing uncontrolled form reset after a resolved auth
  // rejection. A deliberate retry must pass native required-field validation.
  assert.equal(await login.getByRole("textbox",{name:"Email",exact:true}).inputValue(),"");
  assert.equal(await login.getByLabel("Password",{exact:true}).inputValue(),"");
  await login.getByRole("textbox",{name:"Email",exact:true}).fill("fixture@example.invalid");
  await login.getByLabel("Password",{exact:true}).fill("not-a-real-password");
  await page.evaluate(()=>{window.fixtureDrain=false;window.fixtureGates=[];});
  await login.getByRole("button",{name:"Sign in",exact:true}).click();
  await signingIn.waitFor();
  await login.evaluate(node=>{node.requestSubmit();node.requestSubmit();});
  await release();
  await page.waitForFunction(()=>document.querySelector('form[aria-label="Sign in to the archive"]').getAttribute("aria-busy")==="false");
  assert.equal(await page.evaluate(()=>window.fixtureWrites.length),2,"Settled login releases the latch; held retry admits no reentrant action");
  await page.goto(origin+"/admin/photos/upload",{waitUntil:"networkidle"});
  await theme(appearance);
  await page.locator('input[type="file"]').setInputFiles({name:"fixture.jpg",mimeType:"image/jpeg",buffer:Buffer.from("fictional bytes")});
  await page.waitForFunction(()=>document.querySelector('input[name="capturedAt"]').value==="2026-12-01");
  const uploadForm=page.getByRole("form",{name:"Upload photograph",exact:true});
  const uploadBefore=await box(uploadForm.getByRole("button",{name:"Upload photograph",exact:true}));
  await shot("upload-"+tag+"-idle",uploadForm.getByRole("button",{name:"Upload photograph",exact:true}));
  await uploadForm.evaluate(node=>{node.requestSubmit();node.requestSubmit();});
  const uploading=uploadForm.getByRole("button",{name:"Uploading",exact:true});
  await uploading.waitFor();stable(uploadBefore,await box(uploading),["x","width","height"]);
  assert.equal(await page.evaluate(()=>window.fixtureWrites.length),1);
  assert.equal(await uploading.locator("svg").count(),1);
  await shot("upload-"+tag+"-pending",uploading);
  await page.evaluate(()=>window.fixtureRelease());
  await page.getByText("Fixture upload denied",{exact:true}).waitFor();
  measurements.push({placement:"E-165",width,appearance,before:applyBefore,busy:applyBusy,resume:resumeBox});
  }
  if(screenshots)writeFileSync(join(screenshots,"save-contract-measurements.json"),JSON.stringify(measurements,null,2)+"\n");
  console.log("Content/private saves (8 size/theme pairs), all native progress/removal controls, batch recovery, login and upload contracts passed.");
  await testCmsActiveOperations({page,origin,screenshots});
  await testCmsSettlement({page,origin,screenshots});
}

export async function testCmsActiveOperations({page,origin,screenshots}) {
  const measurements=[];
  const box=locator=>locator.evaluate(node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y+scrollY,width:r.width,height:r.height};});
  const state=async button=>({name:await button.ariaSnapshot(),busy:await button.getAttribute("aria-busy"),disabled:await button.isDisabled(),box:await box(button)});
  const release=()=>page.evaluate(()=>{window.fixtureDrain=true;window.fixtureGates.splice(0).forEach(resolve=>resolve());});
  async function capture(name,target) {
    if(!screenshots)return;
    await page.evaluate(()=>document.fonts.ready);
    await target.scrollIntoViewIfNeeded();
    await target.screenshot({path:join(screenshots,"active-"+name+"-control.png")});
    await page.evaluate(()=>{scrollTo(0,0);return new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
    await page.screenshot({path:join(screenshots,"active-"+name+"-page.png"),fullPage:true});
  }
  for(const width of [320,390,768,1440])for(const theme of ["light","dark"])for(const kind of ["live-replacement","paid-retry","alt-setting","parent-error-save"]) {
    const draft=kind==="live-replacement"||kind==="parent-error-save",tag=kind+"-"+theme+"-"+width;
    await page.setViewportSize({width,height:1000});
    await page.goto(origin+(draft?"/admin/photos/tools?automaticAlt=off":"/admin/progress-fixture"),{waitUntil:"networkidle"});
    await page.getByRole("button",{name:"Account",exact:true}).click();
    await page.getByRole("combobox",{name:"Appearance",exact:true}).selectOption(theme);
    await page.keyboard.press("Escape");
    if(draft) {
      await page.getByText("Suggested text",{exact:true}).click();
      await page.locator("article").first().getByText("Review draft · version",{exact:false}).click();
    }
    if(kind==="parent-error-save") {
      await page.getByText("Import or choose a catalogue run (advanced)",{exact:true}).click();
      await page.getByRole("button",{name:"Download catalogue snapshot",exact:true}).click();
      const parent=page.locator("#text-review [aria-live='polite']").first();
      await parent.getByText("Fixture export denied. No snapshot was downloaded.",{exact:true}).waitFor();
      const prior=await parent.innerText(),form=page.locator("article form").first();
      await form.locator("textarea").first().fill("Retained successful private edit");
      await page.evaluate(()=>{window.fixtureDraftDelayed=true;window.fixtureSuccess=true;});
      await form.getByRole("button",{name:"Save private draft",exact:true}).click();
      await form.getByRole("button",{name:"Saving…",exact:true}).waitFor();
      await release();
      await page.locator("article").first().getByText("Review draft · version 2",{exact:false}).waitFor();
      const visible=await parent.innerText(),requests=await page.evaluate(()=>window.fixtureWrites);
      assert.ok(visible.includes(prior),"Retain the unresolved snapshot-export failure");
      assert.ok(visible.includes("Fixture private draft saved. Nothing published."),"Successful record save is not masked by another task's error");
      assert.equal(await parent.getAttribute("role"),"alert","Retained error keeps its alert semantics");
      assert.equal(requests.length,1);assert.equal(requests[0].kind,"draft-save");
      assert.equal(requests[0].fields.title,"Retained successful private edit");
      await capture(tag+"-success",page.locator("#text-review"));
      await page.locator("article").first().getByText("Review draft · version 2",{exact:false}).click();
      await form.locator("textarea").first().fill("New unfinished private edit");
      await page.waitForFunction(()=>!document.querySelector("#text-review [aria-live='polite']").innerText.includes("Fixture private draft saved."));
      assert.equal(await parent.innerText(),prior,"New edits clear only the acknowledgement, not the unresolved task failure");
      measurements.push({kind,width,theme,prior,visible,requests});
      continue;
    }
    const form=draft?page.locator("article form").first():null;
    const scope=draft?form:page.getByRole("region",{name:"Automatic text fixture",exact:true});
    const inactive=draft?form.locator('button[type="submit"]'):scope.locator("button.cms-action").first();
    let active;
    if(draft)active=form.getByRole("button",{name:"Replace live title with original AI suggestion",exact:true});
    else {
      await scope.getByText("Text settings and history",{exact:true}).click();
      if(kind==="paid-retry") {
        await scope.getByText("Recent text updates (1)",{exact:true}).click();
        active=scope.getByRole("button",{name:"Retry generation for Fixture pending photograph.jpg",exact:true});
      } else active=scope.getByRole("button",{name:"Enable automatic alt text",exact:true});
    }
    const before=await state(inactive);
    const containerBefore=await box(scope);
    await capture(tag+"-idle",scope);
    await active.click();
    await page.getByRole("alertdialog").getByRole("button").last().click();
    await page.waitForFunction(()=>window.fixtureWrites.length===1);
    const aggregate=draft?form:scope.locator("section").first();
    await page.waitForFunction(node=>node.getAttribute("aria-busy")==="true",await aggregate.elementHandle());
    if(draft)await page.waitForFunction(()=>[...document.querySelectorAll("#text-review p")].some(node=>node.textContent.includes("Save or discard draft edits before previewing a batch.")));
    const busy=await state(inactive);
    const containerBusy=await box(scope);
    assert.notEqual(busy.busy,"true","Only the requested action claims busy, not its locked sibling");
    assert.ok(busy.name.includes(draft?"Save private draft":"Check progress"));
    assert.ok(!busy.name.includes(draft?"Saving…":"Working…"));
    assert.equal(busy.disabled,true);assert.equal(await active.isDisabled(),true);
    for(const key of draft?["x","width","height"]:["x","y","width","height"])assert.ok(Math.abs(before.box[key]-busy.box[key])<=1,"Stable inactive action "+key);
    if(draft)assert.ok(Math.abs((before.box.y-containerBefore.y)-(busy.box.y-containerBusy.y))<=1,"Action stays fixed within its form; retain existing aggregate review-help flow");
    if(draft)await form.evaluate(node=>{node.requestSubmit();node.requestSubmit();});
    else await inactive.evaluate(node=>{node.click();node.click();});
    const requests=await page.evaluate(()=>window.fixtureWrites);
    assert.equal(requests.length,1);assert.equal(requests[0].kind,kind);
    if(draft)assert.deepEqual(requests[0],{kind,id:"draft-1",version:1,field:"title",revision:1});
    await capture(tag+"-pending",scope);
    await release();
    await scope.getByRole("alert").waitFor();
    assert.notEqual((await state(inactive)).busy,"true");
    measurements.push({kind,width,theme,before,busy,containerBefore,containerBusy,aggregateBusy:true,requests});
  }
  if(screenshots)writeFileSync(join(screenshots,"active-operation-measurements.json"),JSON.stringify(measurements,null,2)+"\n");
  console.log("Active-only busy labels and successful private save alongside retained task errors passed at all four widths in light/dark.");
}

export async function testCmsSettlement({page,origin,screenshots}) {
  const measurements=[];
  for(const width of [320,1440])for(const theme of ["light","dark"])for(const kind of ["photo","draft"]) {
    await page.setViewportSize({width,height:1000});
    await page.goto(origin+(kind==="photo"?"/admin/photos/fictional/edit":"/admin/photos/tools?automaticAlt=off"),{waitUntil:"networkidle"});
    await page.getByRole("button",{name:"Account",exact:true}).click();
    await page.getByRole("combobox",{name:"Appearance",exact:true}).selectOption(theme);
    await page.keyboard.press("Escape");
    if(kind==="draft") {
      await page.evaluate(()=>{window.fixtureDraftDelayed=true;});
      await page.getByText("Suggested text",{exact:true}).click();
      await page.locator("article").first().getByText("Review draft · version",{exact:false}).click();
    }
    const selector=kind==="photo"?'form[aria-label="Edit text for Elliot review photograph.jpg"]':"article form";
    const form=page.locator(selector).first();
    const input=kind==="photo"?form.locator('input[name="title"]'):form.locator("textarea").first();
    const value="Retained "+kind+" settlement edit",idleName=kind==="photo"?"Save changes":"Save private draft";
    const settled=()=>page.waitForFunction(selector=>document.querySelector(selector).getAttribute("aria-busy")==="false",selector);
    const release=()=>page.evaluate(kind=>{
      window.fixtureDrain=true;
      if(kind==="photo")window.fixtureSaveRelease();
      else window.fixtureGates.splice(0).forEach(resolve=>resolve());
    },kind);
    await input.fill(value);
    await form.getByRole("button",{name:idleName,exact:true}).click();
    await form.getByRole("button",{name:"Saving…",exact:true}).waitFor();
    await page.evaluate(()=>window.fixtureHoldConcurrent());
    await page.waitForFunction(()=>window.fixtureConcurrentHeld===true&&typeof window.fixtureConcurrentRelease==="function");
    await release();
    await page.waitForFunction(()=>window.fixtureResolved===1);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await form.getAttribute("aria-busy"),"true","Actual committed pending must outlive provider resolution");
    assert.equal(await page.evaluate(()=>window.fixtureConcurrentHeld),true);
    assert.equal(await input.isDisabled(),true);
    const saving=form.getByRole("button",{name:"Saving…",exact:true});
    assert.equal(await saving.getAttribute("aria-busy"),"true","The active save keeps its pending label through React settlement");
    assert.equal(await saving.isDisabled(),true);
    await form.evaluate(node=>{node.requestSubmit();node.requestSubmit();});
    const during=await page.evaluate(()=>({requests:window.fixtureWrites.length,resolved:window.fixtureResolved,held:window.fixtureConcurrentHeld}));
    if(screenshots)await form.screenshot({path:join(screenshots,"settlement-"+kind+"-"+theme+"-"+width+".png")});
    await page.evaluate(()=>window.fixtureConcurrentRelease());
    await settled();await form.getByRole("alert").waitFor();
    assert.notEqual(await form.getByRole("button",{name:idleName,exact:true}).getAttribute("aria-busy"),"true","Settled rejection restores the idle label");
    const requests=await page.evaluate(()=>window.fixtureWrites);
    assert.equal(requests.length,1,"No extra save in the finally/ref-release versus committed-pending interval");
    assert.equal(during.requests,1);
    assert.equal(await input.inputValue(),value);
    await page.evaluate(()=>{window.fixtureDrain=false;window.fixtureGates=[];});
    await form.getByRole("button",{name:idleName,exact:true}).click();
    await form.getByRole("button",{name:"Saving…",exact:true}).waitFor();
    await release();await settled();
    const retry=await page.evaluate(()=>window.fixtureWrites);
    assert.equal(retry.length,2,"One deliberate retry after the actual settled commit");
    for(const request of retry) {
      if(kind==="photo") {assert.equal(request.payload.title,value);assert.equal(request.payload.textRevision,"1");}
      else {assert.equal(request.fields.title,value);assert.equal(request.version,1);}
    }
    assert.equal(await input.inputValue(),value);
    measurements.push({kind,width,theme,committedBusy:true,during,settledRequests:requests.length,afterRetry:retry.length});
  }
  if(screenshots)writeFileSync(join(screenshots,"settlement-measurements.json"),JSON.stringify(measurements,null,2)+"\n");
  console.log("Actual React held-transition settlement: both save guards stay closed after provider rejection and allow one settled retry.");
  if (process.env.DEX_EVIDENCE_DIR) console.log("DEX_COMPLETE " + JSON.stringify({ id: "elliot.saves" }));
}
