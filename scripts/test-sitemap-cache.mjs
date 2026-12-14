// Exercise Next's production route cache against a loopback-only catalogue.
// The invalidation endpoint exists only in the disposable fixture app.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";

const stamp = day => `2026-10-0${day}T12:00:00.123456+00:00`;
const photo = (name, day) => ({
  filename: `${name}.jpg`, storage_path: `uploads/${name}.jpg`,
  updated_at: stamp(day), captured_at: "2025-01-01",
});
const photos = [photo("fixed", 1), photo("edited", 2)];
const site = { updated_at: stamp(1) };
let reads = 0;
const db = createServer((req, res) => {
  const { pathname, searchParams } = new URL(req.url, "http://localhost");
  const rows = pathname === "/rest/v1/photographs" ? photos :
    pathname === "/rest/v1/site_content" && searchParams.get("singleton") === "eq.true" ? [site] : null;
  if (req.method !== "GET" || !rows) {
    res.writeHead(403).end();
    return;
  }
  reads++;
  const columns = searchParams.get("select").split(",").map(c => c.trim());
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(rows.map(row => Object.fromEntries(columns.map(key => [key, row[key]])))));
});

await mkdir("build", { recursive: true });
const cwd = await mkdtemp(resolve("build/sitemap-test-"));
let server;
try {
  db.listen(0, "127.0.0.1");
  await once(db, "listening");
  const env = {
    PATH: process.env.PATH, NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${db.address().port}`,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture",
    NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL: "https://images.example.test/archive",
  };
  await mkdir(`${cwd}/app/invalidate`, { recursive: true });
  await writeFile(`${cwd}/next.config.mjs`, "export default {};\n");
  await copyFile("app/sitemap.ts", `${cwd}/app/sitemap.ts`);
  await writeFile(`${cwd}/tsconfig.json`, JSON.stringify({
    extends: "../../tsconfig.json", include: ["app/**/*.ts"], exclude: ["node_modules"],
    compilerOptions: { paths: { "@/*": ["../../*"] } },
  }));
  await writeFile(`${cwd}/app/invalidate/route.ts`, `
    import { invalidatePhotographs, invalidateSiteContent, invalidatePhotographsAndPalettes } from "@/lib/cache-invalidation";
    export async function POST(request: Request) {
      const action = await request.text();
      if (action === "site") invalidateSiteContent();
      else if (action === "catalogue") invalidatePhotographsAndPalettes();
      else if (action === "photo") invalidatePhotographs();
      else return new Response(null, { status: 400 });
      return new Response(null, { status: 204 });
    }
  `);
  const next = resolve("node_modules/next/dist/bin/next");
  const build = spawn(process.execPath, [next, "build", "--webpack"], { cwd, env, stdio: "inherit" });
  assert.equal((await once(build, "exit"))[0], 0);
  const manifest = JSON.parse(await readFile(`${cwd}/.next/prerender-manifest.json`, "utf8"));
  assert.equal(manifest.routes["/sitemap.xml"].initialRevalidateSeconds, 3600);

  server = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", "0"],
    { cwd, env, stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  for await (const chunk of server.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk;
    if (output.includes("Ready")) break;
  }
  const origin = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  assert.ok(origin, output);
  async function sitemap() {
    const response = await fetch(`${origin}/sitemap.xml`);
    assert.equal(response.status, 200);
    return await response.text();
  }
  async function check(event, scope, days) {
    if (scope) {
      assert.equal(await sitemap(), previous, `${event}: XML should still be warm`);
      const response = await fetch(`${origin}/invalidate`, { method: "POST", body: scope });
      assert.equal(response.status, 204);
    }
    const xml = await sitemap();
    assert.deepEqual(Array.from(xml.matchAll(/<lastmod>(.*?)<\/lastmod>/g), m => m[1]), days.map(stamp), event);
    assert.deepEqual(Array.from(xml.matchAll(/<image:loc>(.*?)<\/image:loc>/g), m => m[1]),
      photos.map(row => `${env.NEXT_PUBLIC_CLOUDFLARE_R2_PUBLIC_URL}/${row.storage_path}`), event);
    const count = reads;
    assert.equal(await sitemap(), xml);
    assert.equal(reads, count, `${event}: repeat request missed cache`);
    previous = xml;
    console.log(`${event}: passed`);
  }
  let previous;
  await check("initial", null, [2, 1, 2]);
  photos[1].updated_at = stamp(3);
  await check("CMS edit", "photo", [3, 1, 3]);
  site.updated_at = stamp(4);
  await check("homepage only", "site", [4, 1, 3]);
  photos[1].updated_at = stamp(5);
  await check("automatic alt applied", "photo", [5, 1, 5]);
  photos.push(photo("new", 6));
  await check("upload", "catalogue", [6, 1, 5, 6]);
  photos.pop();
  await check("withdrawal", "catalogue", [5, 1, 5]);
} finally {
  server?.kill();
  db.close();
  await rm(cwd, { recursive: true, force: true });
}
