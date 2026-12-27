// Finite, offline CMS fixture. Actual admin/shared components, CSS, fonts and
// upload controller; synthetic records, Next adapters and privileged actions.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";
import ts from "typescript";
import { chromium } from "playwright";
import { testCmsAdoption } from "./test-cms-adoption.mjs";
import { testCmsSaveContracts } from "./test-cms-save-contracts.mjs";
import { testCmsSharedMedia } from "./test-cms-shared-media.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const admin = join(root, "app/(admin)/admin");
const mocks = new Map();
const modules = new Map();
const addMock = (name, source) => mocks.set(name, { source, filename: join(root, "fixture.tsx") });
addMock("next/navigation", `
const React = require("react");
const subscribe = callback => { window.addEventListener("fixture-route", callback); return () => window.removeEventListener("fixture-route", callback); };
exports.usePathname = () => React.useSyncExternalStore(subscribe, () => location.pathname);
exports.useSearchParams = () => new URLSearchParams(React.useSyncExternalStore(subscribe, () => location.search));
exports.useRouter = () => ({ refresh() {
  window.fixtureRefreshes++;
  return new Promise(resolve => { window.fixtureRefreshRelease = () => { window.fixtureCompleteInventory?.(); resolve(); }; });
} });
exports.unstable_rethrow = () => {};
`);
addMock("next/link", `
const React = require("react");
exports.default = function Link({ href, prefetch, onNavigate, onClick, children, ...props }) {
  return <a {...props} href={href} onClick={event => {
    onClick?.(event);
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.target?.target === "_blank") return;
    onNavigate?.(event);
    if (!event.defaultPrevented) { event.preventDefault(); history.pushState(null, "", href); }
  }}>{children}</a>;
};
`);
addMock("next/image", `
const React = require("react");
exports.default = ({ src, priority, ...props }) => <img {...props} src={window.fixtureImage} />;
`);
addMock("lucide-react", `
const React = require("react");
module.exports = new Proxy({}, { get: (_, name) => name === "__esModule" ? false : function Icon({ size = 16, ...props }) {
  return <svg {...props} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M5 12l4 4L19 6" /></svg>;
} });
`);
addMock("radix-ui", `exports.Slot = require("@radix-ui/react-slot"); exports.Label = require("@radix-ui/react-label"); exports.AlertDialog = require("@radix-ui/react-alert-dialog"); exports.Separator = require("@radix-ui/react-separator");`);
addMock("@/lib/photographs/storage", `exports.photographUrl = () => window.fixtureImage;`);
addMock("@/lib/photographs/upload-date", `exports.detectUploadDate = async () => ({ value: "2026-12-01", source: "metadata" });`);
addMock("@/lib/supabase/admin", `exports.requireAdmin = async () => ({});`);
addMock("@/lib/site-content/queries", `
window.fixtureContentUnavailable = new URLSearchParams(location.search).has("offline");
exports.readSiteContent = async () => window.fixtureContentUnavailable ? null : window.fixtureSiteContent ?? {seoTitle:"Fixture site title",footerText:"Fixture public footer."};
`);
addMock(join(admin, "actions.ts"), `
exports.loginAction = async (previous,data) => {
  if(window.fixtureHoldLogin) {
    window.fixtureWrites.push({kind:"login",fields:[...data.keys()]});
    if(!window.fixtureDrain) await new Promise(resolve=>window.fixtureGates.push(resolve));
  }
  return {error:"Fixture sign-in denied. No real authentication."};
};
exports.signOutAction = async () => { window.fixtureWrites.push("signout"); };
exports.updateSiteContentAction = async (previous,data) => {
  window.fixtureWrites.push({kind:"content-save",payload:Object.fromEntries(data)});
  if(!window.fixtureDrain) await new Promise(resolve=>window.fixtureGates.push(resolve));
  return window.fixtureSuccess ? {message:"Fixture site content saved."} : {error:"Fixture content denied. Your edits remain."};
};
exports.retryStorageCleanupAction = async () => {
  window.fixtureWrites.push({kind:"cleanup"});
  if(!window.fixtureDrain) await new Promise(resolve=>window.fixtureGates.push(resolve));
  if(window.fixtureRejectCleanup) throw new TypeError("Synthetic transport failure");
  return {error:"Fixture cleanup denied. Review file maintenance."};
};
`);
addMock(join(admin, "photos/text-actions.ts"), `
exports.getPhotographTextSnapshotAction = async () => ({error:"Fixture export denied. No snapshot was downloaded."});
exports.acceptPhotographTextDraftFieldAction = async (id,version,field,revision) => {
  window.fixtureWrites.push({kind:"live-replacement",id,version,field,revision});
  if(!window.fixtureDrain) await new Promise(resolve=>window.fixtureGates.push(resolve));
  return {error:"Fixture live replacement denied. No live text changed."};
};
exports.savePhotographTextAction = async (id, previous, data) => {
  window.fixtureWrites.push({ kind: "save", id, payload: Object.fromEntries(data) });
  if(!window.fixtureDrain) await new Promise(resolve => { window.fixtureSaveRelease = resolve; });
  window.fixtureResolved++;
  return window.fixtureSaveSuccess ? { message: "Fixture text saved.", revision: Number(data.get("textRevision")) + 1 } : { error: "Fixture save failed. Your edits remain." };
};
exports.listPhotographTextDraftsAction = async () => {
  if(window.fixtureHoldDrafts) await new Promise(resolve=>window.fixtureGates.push(resolve));
  return {drafts:[window.fixtureDraftRecord],total:1};
};
exports.getPhotographTextBatchAction=async token=>({preview:{
  token,runId:"fixture-run",expiresAt:"2099-01-01",rows:[{draftId:"draft-1",filename:"Fixture mountain photograph.jpg",status:"ready",eligibleFields:["title"],protectedFields:[],before:{title:"Before",description:null,alt_text:null},after:{title:"After",description:null,alt_text:null}}]
},results:[],done:false});
exports.applyPhotographTextBatchAction=async token=>{
  window.fixtureWrites.push({kind:"batch-apply",token});
  if(!window.fixtureDrain)await new Promise(resolve=>window.fixtureGates.push(resolve));
  return {error:"Fixture batch interrupted; approval retained."};
};
exports.previewPhotographTextBatchAction = async (run, fields) => {
  window.fixturePreviewFields = fields;
  return { preview: { token: "fixture-approval", runId: run, expiresAt: "2099-01-01", rows: [{
    draftId: "draft-1", filename: "Fixture mountain photograph.jpg", status: "ready",
    eligibleFields: fields, protectedFields: [], before: { title: "Before" }, after: { title: "After" }
  }] } };
};
exports.savePhotographTextDraftAction = async (id, version, fields, resolved) => {
  window.fixtureDraftPayload = { id, version, fields, resolved };
  window.fixtureWrites.push({kind:"draft-save",id,version,fields,resolved});
  if(window.fixtureDraftDelayed&&!window.fixtureDrain) await new Promise(resolve=>window.fixtureGates.push(resolve));
  window.fixtureResolved++;
  if(window.fixtureSuccess) {
    window.fixtureDraftRecord={...window.fixtureDraftRecord,version:version+1,fields,notesResolved:resolved};
    return {message:"Fixture private draft saved. Nothing published."};
  }
  return { error: "Fixture private draft denied. Your edits remain." };
};
`);
addMock("@/lib/seo", `exports.photographPath = filename => "/gallery/" + encodeURIComponent(filename);`);
addMock(join(admin, "photos/photo-page-actions.ts"), `
exports.removePhotographAndReturnAction = async () => {
  window.fixtureWrites.push({kind:"photo-remove"});
  if(!window.fixtureDrain) await new Promise(resolve=>window.fixtureGates.push(resolve));
  throw Error("Fixture uncertain removal");
};
`);
addMock(join(admin,"photos/automatic-text-actions.ts"), `
exports.getAutomaticTextStatusAction=async()=>({status:window.fixtureSummary});
exports.refreshAutomaticTextStatusAction=async()=>{
  window.fixtureWrites.push({kind:"check-progress"});
  if(!window.fixtureDrain)await new Promise(resolve=>window.fixtureGates.push(resolve));
  return {error:"Fixture progress could not be confirmed."};
};
exports.retryAutomaticTextAction=async()=>{
  window.fixtureWrites.push({kind:"paid-retry"});
  if(!window.fixtureDrain)await new Promise(resolve=>window.fixtureGates.push(resolve));
  return {error:"Fixture retry not queued."};
};
exports.setDescriptionAltAction=async()=>{
  window.fixtureWrites.push({kind:"alt-setting"});
  if(!window.fixtureDrain)await new Promise(resolve=>window.fixtureGates.push(resolve));
  return {error:"Fixture setting denied."};
};
`);
addMock(join(admin, "media/actions.ts"), `
exports.removeUnusedMediaAction = async (id, fingerprint, previous, data) => {
  window.fixtureWrites.push(["media-remove", id, fingerprint, data.get("confirmation")]);
  await new Promise(resolve => { window.fixtureMediaRelease = resolve; });
  return window.fixtureMediaError ? { error: "Fixture removal failed. Refresh Media and inspect cleanup." } : { message: "Unused file removed." };
};
`);
const uploadFile = join(root, "lib/photographs/upload.ts");
addMock("@/lib/photographs/upload", `
const actual = require(${JSON.stringify(uploadFile)});
Object.assign(exports, actual);
exports.createPhotographUpload = onState => actual.createPhotographUpload(onState, async (url, options) => {
  window.fixtureWrites.push(JSON.parse(options.body || "{}").phase || "transfer");
  return await new Promise(resolve => { window.fixtureRelease = () => resolve(new Response(JSON.stringify({ error: "Fixture upload denied" }), { status: 503 })); });
});
`);

function resolveModule(name, from) {
  if (mocks.has(name)) return name;
  const filename = name.startsWith("@/") ? require.resolve(join(root, name.slice(2)))
    : createRequire(from).resolve(name);
  // require.resolve does not infer .tsx/.ts when resolving extensionless aliases.
  return filename;
}
function resolveSource(name, from) {
  try { return resolveModule(name, from); }
  catch (error) {
    const base = name.startsWith("@/") ? join(root, name.slice(2)) : name.startsWith(".") ? resolve(dirname(from), name) : null;
    if (!base) throw error;
    for (const suffix of [".tsx", ".ts"]) {
      try { return require.resolve(base + suffix); } catch {}
    }
    throw error;
  }
}
function bundle(name, from = join(root, "package.json")) {
  const id = resolveSource(name, from);
  if (modules.has(id)) return id;
  modules.set(id, "");
  const mock = mocks.get(id);
  const filename = mock?.filename ?? id;
  const raw = mock?.source ?? readFileSync(filename, "utf8");
  let source = !mock && filename.endsWith(".js") ? raw : ts.transpileModule(raw, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  source = source.replace(/\brequire\((["'])([^"']+)\1\)/g, (_match, _quote, dependency) =>
    `require(${JSON.stringify(bundle(dependency, filename))})`);
  modules.set(id, source);
  return id;
}

const entry = join(root, "cms-fixture-entry.tsx");
addMock(entry, `
const React = require("react");
const { createRoot } = require("react-dom/client");
const { AdminWorkspace } = require(${JSON.stringify(join(admin, "admin-workspace.tsx"))});
const { AdminHeader } = require(${JSON.stringify(join(admin, "admin-header.tsx"))});
const { AdminPageHeading } = require(${JSON.stringify(join(admin, "page-heading.tsx"))});
const { AdminConfirmBoundary } = require(${JSON.stringify(join(admin, "confirm-provider.tsx"))});
const { PhotographArchive } = require(${JSON.stringify(join(admin, "photos/photograph-archive.tsx"))});
const { PhotographEditForm } = require(${JSON.stringify(join(admin, "photos/photograph-edit-form.tsx"))});
const { UploadForm } = require(${JSON.stringify(join(admin, "photos/upload-form.tsx"))});
const { LoginForm } = require(${JSON.stringify(join(admin, "login/login-form.tsx"))});
const { MediaLibrary } = require(${JSON.stringify(join(admin, "media/media-library.tsx"))});
const { SharedMediaLibrary } = require(${JSON.stringify(join(admin, "media/shared-media-library.tsx"))});
const { PhotographTextReview } = require(${JSON.stringify(join(admin, "photos/text-review.tsx"))});
const AdminContentPage = require(${JSON.stringify(join(admin, "(workspace)/content/page.tsx"))}).default;
const { PhotographProgress } = require(${JSON.stringify(join(admin, "photos/photograph-progress.tsx"))});
const { CleanupRetryButton } = require(${JSON.stringify(join(admin, "photos/cleanup-retry-button.tsx"))});
const AutomaticTextStatus = require(${JSON.stringify(join(admin, "photos/automatic-text-status.tsx"))}).default;
const { usePathname } = require("next/navigation");
window.fixtureImage = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600"><rect width="900" height="600" fill="#b8aa8e"/><path d="M0 490L350 140 900 600H0" fill="#4b5148"/><circle cx="700" cy="130" r="65" fill="#e1ce92"/></svg>');
window.fixtureWrites = []; window.fixtureRefreshes = 0; window.fixtureGates = []; window.fixtureResolved = 0;
// A second real async transition lets the save provider settle before the
// actual committed pending render settles. This is not a callback hook double.
window.fixtureHoldConcurrent = () => {
  window.fixtureConcurrentHeld = true;
  React.startTransition(async () => {
    await new Promise(resolve => { window.fixtureConcurrentRelease = resolve; });
    window.fixtureConcurrentHeld = false;
  });
};
window.fixtureDraftRecord={
  id:"draft-1",runId:"fixture-run",photographId:"fictional-0",filename:"Fixture mountain photograph.jpg",
  storagePath:"uploads/fixture.jpg",version:1,baselineRevision:1,currentRevision:1,status:"pending",
  sources:{title:"ai",description:"manual",alt_text:"ai"},notesResolved:false,
  fields:{title:"Draft title",description:"Draft description",altText:"Draft alt",filenameSuggestion:"mountain",uncertainties:["Check mountain name"]},
  originalFields:{title:"AI title",description:"AI description",altText:"AI alt"}
};
window.fixtureSummary={enabled:true,serverConfigured:true,descriptionAltEnabled:false,descriptionAltRevision:1,
  counts:{failed:1},month:"2026-12",committedMicros:0,budgetMicros:5000000,
  jobs:[{id:"fixture-job",photographId:"fictional-0",filename:"Fixture pending photograph.jpg",status:"failed",attempts:1,updatedAt:"2026-12-01T00:00:00Z"}]};
const photo = { id: "fictional-0", filename: "Elliot review photograph.jpg", title: "Mountain study", description: "A mountain beneath a pale sky.",
 altText: "Mountain slopes beneath the sun", capturedAt: "2026-12-01", width: 900, height: 600, storagePath: "uploads/fictional.jpg",
 captionMode: "description", customCaption: "", textRevision: 1, textMetadataAvailable: true,
 textSources: { title: "ai", description: "ai", alt_text: "ai" }, palette: [{ rank: 1, hex: "#4b5148" }], sortOrder: 1 };
const photos = Array.from({ length: 110 }, (_, i) => ({ ...photo, id: "fictional-" + i, filename: "Photograph-" + i + ".jpg", title: i % 3 ? "Study " + i : "", capturedAt: i % 4 ? "2026-11-01" : null, width: i % 3 ? 900 : 600, height: i % 3 ? 600 : 900 }));
const mediaFile = { store: "r2-published", path: "uploads/fictional-unused.jpg", bytes: 1200000, modified: "2026-12-01T00:00:00Z", version: "fixture-v1" };
const mediaJob = { photograph_id: "fictional-unused", storage_path: mediaFile.path, storage_provider: "r2", operation: "cleanup", not_before: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z" };
const media = [
  { id: "1".repeat(64), store: "r2-published", path: mediaFile.path, filename: "Unused upload.jpg", files: [mediaFile, { ...mediaFile, path: "__image-sources/" + "a".repeat(64) + ".webp" }], references: [], status: "unused", reason: "No catalogue use or active upload reservation. Tracked cleanup covers both files.", job: mediaJob, fingerprint: "a".repeat(64) },
  { id: "2".repeat(64), store: "r2-published", path: "uploads/catalogue.jpg", filename: "Catalogue photograph.jpg", files: [{ ...mediaFile, path: "uploads/catalogue.jpg" }], references: [{ id: "fictional-0", filename: "Catalogue photograph.jpg" }], status: "referenced", reason: "Used by a catalogue photograph.", job: null, fingerprint: null },
  { id: "3".repeat(64), store: "r2-staging", path: "staging/recent.jpg", filename: "Active upload.jpg", files: [{ ...mediaFile, path: "staging/recent.jpg", store: "r2-staging" }], references: [], status: "waiting", reason: "An upload safety window is still active.", job: { ...mediaJob, not_before: "2099-01-01T00:00:00Z" }, fingerprint: null },
  { id: "4".repeat(64), store: "r2-published", path: "__image-sources/" + "f".repeat(64) + ".webp", filename: "Unowned-" + "long-name-".repeat(20) + ".webp", files: [{ ...mediaFile, path: "__image-sources/" + "f".repeat(64) + ".webp" }], references: [], status: "unknown", reason: "Editor ownership could not be verified.", job: null, fingerprint: null },
  { id: "5".repeat(64), store: "supabase", path: "uploads/fictional-legacy.jpg", filename: "Legacy Supabase upload.jpg", files: [{ ...mediaFile, store: "supabase", path: "uploads/fictional-legacy.jpg" }], references: [], status: "inspect-only", reason: "Legacy files are inspection-only; safe deletion is unavailable here.", job: { ...mediaJob, storage_provider: "supabase", storage_path: "uploads/fictional-legacy.jpg" }, fingerprint: null }
];
function App() {
  const path = usePathname();
  const [fixtureRender,setFixtureRender] = React.useState(0);
  window.fixtureRerender = () => setFixtureRender(value => value + 1);
  const [contentPage,setContentPage] = React.useState(null);
  React.useEffect(() => {
    if (path.endsWith("/content")) AdminContentPage().then(setContentPage);
  }, [path,fixtureRender]);
  const [currentPhoto, setPhoto] = React.useState(photo);
  const [inventoryComplete, setInventoryComplete] = React.useState(false);
  window.fixtureUpdatePhoto = update => setPhoto(current => ({ ...current, ...update }));
  window.fixtureCompleteInventory = () => setInventoryComplete(true);
  // Synthetic fixture opt-in only. The real app reads a server-only environment switch.
  const deleteEnabled = new URLSearchParams(location.search).get("deleteEnabled") === "1";
  if (path.includes("login")) return <AdminConfirmBoundary><AdminHeader anonymous><main className="admin-page"><AdminPageHeading title="Sign in" /><div className="mx-auto max-w-sm"><LoginForm /></div></main></AdminHeader></AdminConfirmBoundary>;
  if (path.endsWith("/content")) return <AdminConfirmBoundary><AdminWorkspace><div data-fixture-render={fixtureRender}>{contentPage}</div></AdminWorkspace></AdminConfirmBoundary>;
  return <AdminConfirmBoundary><AdminWorkspace><main className="admin-page" data-fixture-render={fixtureRender}>
    {path.endsWith("/media") ? <><AdminPageHeading tabTitle title="Media" />{location.search.includes("sharedMedia=1") ? <SharedMediaLibrary /> : null}<MediaLibrary {...(deleteEnabled ? { deletionEnabled: true } : {})} inventory={location.search.includes("partial") && !inventoryComplete ? { items: media.map(item => ({ ...item, status: item.status === "unused" ? "unknown" : item.status, fingerprint: null })), issues: ["Fixture incomplete registry; removal disabled."] } : { items: media, issues: [] }} /></>
      : path.endsWith("/progress-fixture") ? <div className="space-y-8">
        <PhotographProgress photographId="fictional-0" initialStatus={window.fixtureSummary} />
        <section aria-label="Automatic text fixture"><AutomaticTextStatus initialStatus={window.fixtureSummary} /></section>
        <section aria-label="Cleanup fixture"><CleanupRetryButton storagePath="uploads/fixture-unused.jpg" /></section>
      </div>
      : path.endsWith("/tools") ? <><AdminPageHeading tabTitle title="Photo tools" />
        <AutomaticTextStatus initialStatus={window.fixtureSummary} />
        <PhotographTextReview available={!window.fixtureUnavailable} automaticAlt={new URLSearchParams(location.search).get("automaticAlt") !== "off"} /></>
      : path.endsWith("/upload") ? <><AdminPageHeading tabTitle title="Upload photograph" backHref="/admin/photos" /><UploadForm automaticAlt /></>
      : path.endsWith("/edit") ? <><AdminPageHeading title="Edit photograph" /><div className="grid gap-8 lg:grid-cols-2"><img alt="Selected photograph" src={window.fixtureImage} className="w-full" /><PhotographEditForm photograph={currentPhoto} automaticAlt /></div></>
      : <PhotographArchive photographs={photos} automaticAlt />}
  </main></AdminWorkspace></AdminConfirmBoundary>;
}
for (const method of ["pushState", "replaceState"]) { const original = history[method].bind(history); history[method] = (...args) => { original(...args); window.dispatchEvent(new Event("fixture-route")); }; }
window.addEventListener("popstate", () => window.dispatchEvent(new Event("fixture-route")));
createRoot(document.getElementById("root")).render(<App />);
`);

let server, browser;
const screenshots = process.env.CMS_TEST_SCREENSHOTS;
try {
  const entryId = bundle(entry);
  const code = `const process={env:{NODE_ENV:"development"}}; const modules={${[...modules].map(([id, source]) => `${JSON.stringify(id)}:function(module,exports,require){\n${source}\n}`).join(",")}},cache={};
  function require(id){if(!modules[id])throw Error("Unbundled module "+id);if(!cache[id]){const module=cache[id]={exports:{}};modules[id](module,module.exports,require);}return cache[id].exports;}require(${JSON.stringify(entryId)});`;
  const css = (await postcss([tailwindcss({ base: root })]).process(
    '@import "./app/globals.css";\n@import "./lib/shared-cms/workspace.css";\n@import "./app/(admin)/admin/admin.css";',
    { from: join(root, "cms-fixture.css") },
  )).css.replace(/(?:\.\/)?lib\/shared-cms\/fonts\//g, "/");
  server = createServer((request, response) => {
    const path = new URL(request.url, "http://fixture.invalid").pathname;
    if (path === "/fixture.js") { response.setHeader("Content-Type", "text/javascript"); response.end(code); }
    else if (path === "/fixture.css") { response.setHeader("Content-Type", "text/css"); response.end(css); }
    else if (["/RedHatText.ttf", "/RedHatDisplay.ttf"].includes(path)) {
      response.setHeader("Content-Type", "font/ttf"); response.end(readFileSync(join(root, "lib/shared-cms/fonts", path.slice(1))));
    } else if (path.startsWith("/admin")) {
      response.setHeader("Content-Type", "text/html");
      const sharedFixture = new URL(request.url, "http://fixture.invalid").searchParams.get("sharedMedia") === "1";
      const mediaPolicy = sharedFixture ? "img-src 'self' data: blob:; connect-src 'self' https://storage.fixture.invalid; media-src 'self' blob:; worker-src blob:" : "img-src data: blob:; connect-src 'none'";
      response.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; ${mediaPolicy}`);
      response.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Offline Elliot CMS fixture</title><link rel="stylesheet" href="/fixture.css"><body style="margin:0"><div id="root"></div><script src="/fixture.js"></script></body></html>');
    } else { response.writeHead(404); response.end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ timeout: 15_000 });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true, serviceWorkers: "block", reducedMotion: "reduce" });
  const blocked = [], errors = [];
  await context.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && (url.pathname.startsWith("/admin") || ["/fixture.js", "/fixture.css", "/RedHatText.ttf", "/RedHatDisplay.ttf"].includes(url.pathname))) return route.continue();
    blocked.push(url.href); return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => { errors.push(error.message); console.error("Fixture browser:", error.stack); });
  if (screenshots) await mkdir(screenshots, { recursive: true });
  for (const width of [320, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(`${origin}/admin/photos`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Photos", exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.fonts.check('16px "CMS Text"')), true, "Local Red Hat font loaded");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px archive overflow`);
    assert.match(await page.locator(".cms").evaluate(node => getComputedStyle(node).fontFamily), /CMS Text/);
    assert.equal(await page.locator(".cms-bar").evaluate(node => node.getBoundingClientRect().height), width < 768 ? 60 : 32, "Short navigation labels preserve the shared 60/32px masthead");
    assert.equal(await page.getByRole("combobox", { name: "Appearance" }).isVisible(), false, "Appearance starts in the closed Account tray");
    assert.equal(await page.getByRole("button", { name: "Sign out", exact: true }).isVisible(), false);
    const hoverFrame = page.locator(".cms-gallery-frame");
    const thumbnails = page.locator("a.cms-thumbnail");
    if (width === 1440) await page.emulateMedia({ reducedMotion: "no-preference" });
    await thumbnails.first().hover();
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".cms-gallery-frame")).opacity === "1");
    await thumbnails.nth(2).hover();
    const glide = await hoverFrame.evaluate(node => node.getAnimations().find(animation => animation.transitionProperty === "transform")?.effect.getTiming().duration);
    assert.equal(glide, width === 1440 ? 250 : undefined, "Glide for 250ms only with motion enabled");
    await hoverFrame.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
    assert.deepEqual(await hoverFrame.boundingBox(), await thumbnails.nth(2).boundingBox());
    if (screenshots) await page.screenshot({ path: join(screenshots, `archive-hover-${width}.png`) });
    await page.mouse.move(1, 1);
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".cms-gallery-frame")).opacity === "0");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.getByRole("button", { name: "Select photographs", exact: true }).click();
    await page.getByRole("button", { name: "Select photo", exact: false }).first().focus();
    await page.keyboard.press("Space");
    assert.equal(await page.locator(".cms-thumbnail[aria-pressed=true]").count(), 1);
    await page.getByRole("button", { name: "Select all 110 matching", exact: true }).click();
    await page.getByText("110 selected from this search.", { exact: false }).waitFor();
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export metadata review sheet", exact: true }).click();
    assert.equal((await download).suggestedFilename(), "elliot-metadata-review.csv");
    await page.getByLabel("Filter photographs", { exact: true }).selectOption("undated");
    await page.getByText("0 selected from this search.", { exact: false }).waitFor();
    assert.ok(page.url().includes("filter=undated"));
    assert.equal(await page.getByRole("button", { name: "Export metadata review sheet" }).isDisabled(), true);
    await page.getByRole("button", { name: "Account", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "Close", exact: true }).getAttribute("aria-expanded"), "true");
    await page.getByRole("combobox", { name: "Appearance" }).selectOption("dark");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    assert.equal(await page.getByRole("combobox", { name: "Appearance" }).isVisible(), false);
    assert.equal(await page.locator(".cms").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(0, 0, 0)");
    assert.equal(await page.getByRole("button", { name: "Finish selecting", exact: true }).evaluate(node => getComputedStyle(node).color), "rgb(235, 235, 235)");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px selected archive overflow`);
    if (screenshots) await page.screenshot({ path: join(screenshots, `archive-dark-${width}.png`), fullPage: true });
    await page.getByRole("button", { name: "Finish selecting", exact: true }).click();
    await page.getByRole("link", { name: "Edit photo", exact: false }).first().click();
    await page.getByRole("heading", { name: "Edit photograph", exact: true }).waitFor();
    await page.locator('input[name="title"]').fill("Preserve my unfinished edit");
    page.once("dialog", dialog => dialog.dismiss());
    await page.getByRole("link", { name: "Photos", exact: true }).click();
    assert.equal(await page.locator('input[name="title"]').inputValue(), "Preserve my unfinished edit");
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    await page.getByRole("alertdialog").waitFor();
    assert.equal(await page.getByRole("button", { name: "Cancel", exact: true }).evaluate(node => document.activeElement === node), true, "Cancellation starts focused");
    assert.equal(await page.getByRole("alertdialog").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(0, 0, 0)", "portalled confirmation matches explicit dark theme");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.waitForFunction(() => document.activeElement?.textContent === "Discard changes");
    assert.equal(await page.getByRole("button", { name: "Discard changes", exact: true }).evaluate(node => document.activeElement === node), true, "Cancellation restores editor focus");
    assert.equal(await page.locator('input[name="title"]').inputValue(), "Preserve my unfinished edit");
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await page.waitForFunction(() => Boolean(window.fixtureSaveRelease));
    await page.evaluate(() => window.fixtureSaveRelease());
    await page.getByText("Fixture save failed. Your edits remain.").waitFor();
    assert.equal(await page.locator('input[name="title"]').inputValue(), "Preserve my unfinished edit");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px editor overflow`);
    if (screenshots) await page.screenshot({ path: join(screenshots, `editor-dark-${width}.png`), fullPage: true });
    await page.goto(`${origin}/admin/photos/upload`, { waitUntil: "networkidle" });
    await page.locator('input[type="file"]').setInputFiles({ name: "fixture.jpg", mimeType: "image/jpeg", buffer: Buffer.from("fictional bytes") });
    await page.getByText("Add your own text (optional)").click();
    await page.locator('input[name="title"]').fill("Text for the first file");
    if (width === 320) await page.locator('input[type="file"]').setInputFiles([]);
    await page.locator('input[type="file"]').setInputFiles({ name: "replacement.jpg", mimeType: "image/jpeg", buffer: Buffer.from("other bytes") });
    assert.equal(await page.locator('input[name="title"]').inputValue(), "", "Replacement photos never inherit another upload's title");
    await page.getByText("Add your own text (optional)").click();
    await page.waitForFunction(() => document.querySelector('input[name="capturedAt"]').value === "2026-12-01");
    await page.getByRole("button", { name: "Upload photograph", exact: true }).click();
    await page.locator(".cms-progress").waitFor();
    for (const link of await page.locator(".cms-nav a").all()) assert.equal(await link.getAttribute("aria-disabled"), "true");
    await page.getByRole("button", { name: "Account", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "Sign out", exact: true }).isDisabled(), true);
    assert.equal(await page.getByRole("link", { name: "View site", exact: true }).count(), 0, "Active upload still removes the leave-site action");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.evaluate(() => window.fixtureRelease());
    await page.getByText("Fixture upload denied", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px upload overflow`);
    if (screenshots) await page.screenshot({ path: join(screenshots, `upload-dark-${width}.png`), fullPage: true });
    await page.goto(`${origin}/admin/login`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("combobox", { name: "Appearance" }).selectOption("light");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByLabel("Email", { exact: true }).fill("fixture@example.invalid");
    await page.getByLabel("Password", { exact: true }).fill("not-a-real-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.getByText("Fixture sign-in denied. No real authentication.", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px login overflow`);
    if (screenshots) await page.screenshot({ path: join(screenshots, `login-light-${width}.png`), fullPage: true });
    await page.goto(`${origin}/admin/media`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "Media", exact: true }).waitFor();
    assert.equal(await page.locator("p").filter({ hasText: "Inspection only. File deletion is disabled." }).count(), 1, "The default-off policy is stated once");
    assert.equal(await page.getByRole("heading", { name: "Media is inspection-only", exact: true }).count(), 0, "No repeated inspection warning");
    assert.equal(await page.getByRole("link", { name: "Media", exact: true }).getAttribute("aria-current"), "page");
    await page.getByLabel("Find media", { exact: true }).fill("Catalogue");
    await page.getByText("Catalogue photograph.jpg", { exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "Permanently remove", exact: true }).count(), 0);
    assert.ok(await page.getByRole("link", { name: "Open Catalogue photograph.jpg in Photos" }).isVisible());
    await page.getByLabel("Find media", { exact: true }).fill("");
    await page.getByLabel("Filter media", { exact: true }).selectOption("inspect-only");
    await page.getByText("Legacy Supabase upload.jpg", { exact: true }).click();
    await page.getByText("Legacy files are inspection-only; safe deletion is unavailable here.", { exact: true }).waitFor();
    assert.equal(await page.locator("details").count(), 1, "Legacy files remain searchable/inspectable");
    assert.equal(await page.getByRole("button", { name: "Permanently remove", exact: true }).count(), 0, "Legacy Media has no removal control");
    assert.ok(await page.locator("details").getByRole("link", { name: "File maintenance", exact: true }).isVisible(), "Established maintenance remains a separate link");
    assert.deepEqual(await page.evaluate(() => window.fixtureWrites), [], "Inspecting legacy Media dispatches nothing");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px legacy Media overflow`);
    if (screenshots) await page.screenshot({ path: join(screenshots, `media-legacy-inspect-only-${width}.png`), fullPage: true });
    await page.getByLabel("Filter media", { exact: true }).selectOption("unused");
    assert.equal(await page.getByText("Legacy Supabase upload.jpg", { exact: true }).count(), 0, "Legacy files are not labelled verified unused");
    await page.getByText("Unused upload.jpg", { exact: true }).click();
    const inspectedFiles = page.getByRole("region", { name: "Files for Unused upload.jpg", exact: true });
    await inspectedFiles.getByText("Generated delivery source", { exact: false }).waitFor();
    assert.equal(await inspectedFiles.locator("li").count(), 2, "Default-off inspection retains the original and derivative manifest");
    assert.equal(await page.getByRole("button", { name: "Permanently remove", exact: true }).count(), 0, "Default-off component omits deletion controls even for an eligible R2 manifest");
    assert.equal(await page.getByRole("alertdialog").count(), 0);
    assert.deepEqual(await page.evaluate(() => window.fixtureWrites), [], "Default-off inspection dispatches nothing");
    assert.ok(await page.locator("details").getByRole("link", { name: "File maintenance", exact: true }).isVisible());
    assert.equal(await page.locator("p").filter({ hasText: "Inspection only. File deletion is disabled." }).count(), 1, "Opening a record does not repeat the policy");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px default-off Media overflow`);
    if (screenshots) await page.screenshot({ path: join(screenshots, `media-deletion-disabled-${width}.png`), fullPage: true });
    await page.goto(`${origin}/admin/media?deleteEnabled=1`, { waitUntil: "networkidle" });
    assert.equal(await page.getByText("Inspection only. File deletion is disabled.", { exact: false }).count(), 0, "Enabled fixture removes the deployment-disabled notice");
    await page.getByText("Only verified unused R2 files can be removed.", { exact: false }).waitFor();
    await page.getByLabel("Filter media", { exact: true }).selectOption("unused");
    await page.getByText("Unused upload.jpg", { exact: true }).click();
    await page.getByRole("button", { name: "Permanently remove", exact: true }).click();
    await page.getByRole("alertdialog").waitFor();
    if (screenshots) await page.screenshot({ path: join(screenshots, `media-confirmation-${width}.png`), fullPage: true });
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.deepEqual(await page.evaluate(() => window.fixtureWrites), [], "Media Cancel never dispatches");
    await page.getByRole("alertdialog").waitFor({ state: "detached" });
    await page.waitForFunction(node => document.activeElement === node,
      await page.getByRole("button", { name: "Permanently remove", exact: true }).elementHandle());
    await page.evaluate(() => { window.fixtureMediaError = true; });
    await page.getByRole("button", { name: "Permanently remove", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Permanently remove", exact: true }).click();
    await page.getByRole("button", { name: "Removing…", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Removing…", exact: true }).isDisabled(), true);
    await page.evaluate(() => window.fixtureMediaRelease());
    await page.getByRole("alert").filter({ hasText: "Fixture removal failed" }).waitFor();
    assert.equal(await page.evaluate(() => window.fixtureWrites.length), 1, "Failed cleanup is not automatically retried");
    await page.getByRole("button", { name: "Permanently remove", exact: true }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Permanently remove", exact: true }).click();
    await page.getByRole("button", { name: "Removing…", exact: true }).waitFor();
    await page.evaluate(() => { window.fixtureMediaError = false; window.fixtureMediaRelease(); });
    await page.getByText("Unused file removed.", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Removed", exact: true }).isDisabled(), true);
    await page.getByLabel("Filter media", { exact: true }).selectOption("unknown");
    await page.locator("details summary").click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px Media long-path overflow`);
    if (screenshots) await page.screenshot({ path: join(screenshots, `media-light-${width}.png`), fullPage: true });
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await page.getByRole("combobox", { name: "Appearance" }).selectOption("dark");
    await page.getByRole("button", { name: "Close", exact: true }).click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px dark Media overflow`);
    if (screenshots) await page.screenshot({ path: join(screenshots, `media-dark-${width}.png`), fullPage: true });
    await page.goto(`${origin}/admin/media?partial=1&deleteEnabled=1`, { waitUntil: "networkidle" });
    await page.getByRole("alert").filter({ hasText: "Inventory checks incomplete" }).waitFor();
    await page.locator("details summary").first().click();
    assert.equal(await page.getByRole("button", { name: "Permanently remove", exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px partial Media overflow`);
    if (screenshots) await page.screenshot({ path: join(screenshots, `media-partial-${width}.png`), fullPage: true });
    console.log(`${width}px: archive/editor/upload/login and Media default-off inspection, enabled confirmation/failure, legacy protection and partial-inventory checks passed`);
  }
  await page.setViewportSize({ width: 320, height: 1000 });
  await page.goto(`${origin}/admin/photos`, { waitUntil: "networkidle" });
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "200% text: no archive overflow");
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("combobox", { name: "Appearance" }).selectOption("system");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "200% text: no Account tray overflow");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.emulateMedia({ colorScheme: "dark" });
  assert.equal(await page.locator(".cms").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(0, 0, 0)", "System follows dark preference");
  await page.emulateMedia({ colorScheme: "light" });
  assert.equal(await page.locator(".cms").evaluate(node => getComputedStyle(node).backgroundColor), "rgb(255, 255, 255)", "System follows light preference");
  if (screenshots) await page.screenshot({ path: join(screenshots, "archive-system-320-200.png"), fullPage: true });
  await testCmsAdoption({ page, origin, screenshots });
  await testCmsSaveContracts({ page, origin, screenshots });
  await testCmsSharedMedia({ page, origin, screenshots });
  assert.deepEqual(errors, [], "No browser errors");
  assert.deepEqual(blocked, [], "No external or unexpected requests");
  console.log("CMS browser: all offline assertions passed; zero external requests.");
  await context.close();
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
}
if (process.env.DEX_EVIDENCE_DIR) console.log("DEX_COMPLETE " + JSON.stringify({ id: "elliot.cms" }));
