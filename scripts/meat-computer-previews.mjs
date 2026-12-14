// Operator-only, outside the app. One reviewed creation at a time, no repair,
// withdrawal, CMS, upload replay, or arbitrary catalogue selection.
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { S3Client } from "@aws-sdk/client-s3";
import { createClient } from "@supabase/supabase-js";
import { parseR2Configuration } from "../lib/r2/config.ts";
import { reconcilePreview } from "../lib/r2/previews.ts";
import { sha256, variantPrefix } from "../lib/r2/variant-keys.ts";

const manifestHash = "725a90643388092464539ffe0de12c0e6a4d430f4fdfc329055e7a8121d63a0f";

export function reviewedPlan(bytes, action) {
  if (sha256(bytes) !== manifestHash) throw Error("Unreviewed preview manifest.");
  const pins = JSON.parse(bytes);
  if (action !== "--check" && !/^--create=(6413|7103|7123|7137)$/.test(action)) {
    throw Error("Expected --check or exactly one approved --create=NUMBER.");
  }
  return { pins, selected: action.split("=")[1] };
}

export async function runPlan(plan, client, catalogue, record) {
  async function inspect(pin, mode) {
    const path = `uploads/${pin.id}.jpg`;
    const key = `${variantPrefix(path)}${pin.originalHash}/1200.jpg`;
    const isPublished = async () => {
      const row = await catalogue(pin.id);
      return row?.id === pin.id && row.filename === `20261017-DSCF${pin.number}.jpg`
        && row.storage_path === path && row.image_width === pin.width && row.image_height === pin.height;
    };
    const entry = { number: pin.number, mode, key, sha256: pin.previewHash, bytes: pin.previewBytes };
    if (mode === "create") await record({ ...entry, status: "intent" });
    try {
      const status = await reconcilePreview(client, "elliotmairet", path, isPublished, undefined, { ...pin, mode });
      await record({ ...entry, status });
      return status;
    } catch (error) {
      await record({ ...entry, status: "inspect-before-retry" });
      throw error;
    }
  }
  let next;
  for (const pin of plan.pins) {
    const status = await inspect(pin, "check");
    if (pin.number === "7058" && status !== "valid") throw Error("Canary verification failed.");
    if (status === "missing") next ??= pin;
    else if (next) throw Error("Nonsequential rollout; investigate before continuing.");
  }
  if (!plan.selected) return;
  if (plan.selected !== next?.number) throw Error("Only the next missing preview can be created.");
  await inspect(next, "create");
}

async function main() {
  if (process.argv.length !== 4) throw Error("Usage: meat-computer-previews.mjs PINS.json --check|--create=NUMBER");
  const plan = reviewedPlan(await readFile(process.argv[2]), process.argv[3]);
  const c = parseR2Configuration(process.env);
  const api = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (api !== "https://api.dextery.dev" || c.publishedBucket !== "elliotmairet"
      || c.endpoint !== "https://9ccb474d564d74115b71265bb22b16ad.r2.cloudflarestorage.com"
      || process.env.ELLIOT_PREVIEW_WRITES === "true") throw Error("Unexpected environment for controlled rollout.");
  const sb = createClient(api, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const client = new S3Client({
    endpoint: c.endpoint, region: "auto", maxAttempts: 1, requestChecksumCalculation: "WHEN_REQUIRED",
    credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey },
  });
  try {
    await mkdir("build", { recursive: true });
    await runPlan(plan, client, async id => {
      const { data, error } = await sb.from("photographs").select("id,filename,storage_path,image_width,image_height")
        .eq("id", id).single();
      if (error) throw Error("Could not verify catalogue.");
      return data;
    }, async entry => {
      const line = JSON.stringify({ utc: new Date().toISOString(), ...entry });
      await appendFile("build/meat-computer.jsonl", `${line}\n`, { mode: 0o600, flush: true });
      console.log(line);
    });
  } finally {
    client.destroy();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error("Stopped. Inspect journal and current state before retry:", error.$metadata?.httpStatusCode ?? error.name);
    process.exitCode = 1;
  });
}
