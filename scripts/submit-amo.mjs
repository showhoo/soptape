#!/usr/bin/env node
/**
 * Zero-dependency Mozilla AMO v5 REST API publisher for SOPTape (Node.js 22+).
 *
 * Uploads the deterministic .xpi built by scripts/build-extension.mjs, polls AMO validation,
 * creates or updates the Listed add-on with amo-metadata.json, attaches the -source.zip archive,
 * and uploads the 3 1280x800 store preview screenshots.
 *
 * Credentials are read strictly from environment variables (AMO_JWT_ISSUER / AMO_JWT_SECRET or
 * WEB_EXT_API_KEY / WEB_EXT_API_SECRET) or --credentials-file <json> at runtime and never logged.
 */
import fs from "node:fs";
import path from "node:path";
import { createHmac, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const AMO_API = "https://addons.mozilla.org/api/v5";

function parseArgs(argv) {
  const out = { dryRun: false, credentialsFile: "", uploadUuid: "" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dry-run") out.dryRun = true;
    else if (argv[i] === "--credentials-file" && argv[i + 1]) out.credentialsFile = argv[++i];
    else if (argv[i] === "--upload-uuid" && argv[i + 1]) out.uploadUuid = argv[++i];
  }
  return out;
}

function loadCredentials(credFile) {
  let issuer = process.env.AMO_JWT_ISSUER || process.env.WEB_EXT_API_KEY || "";
  let secret = process.env.AMO_JWT_SECRET || process.env.WEB_EXT_API_SECRET || "";
  if ((!issuer || !secret) && credFile && fs.existsSync(credFile)) {
    const raw = JSON.parse(fs.readFileSync(credFile, "utf8"));
    issuer = raw.jwt_issuer || raw.issuer || raw.apiKey || "";
    secret = raw.jwt_secret || raw.secret || raw.apiSecret || "";
  }
  return { issuer, secret };
}

function makeJwt(issuer, secret) {
  const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({
    iss: issuer,
    jti: randomUUID(),
    iat: now,
    exp: now + 180,
  })}`;
  const sig = createHmac("sha256", secret).update(unsigned).digest("base64url");
  return `${unsigned}.${sig}`;
}

async function amoRequest(issuer, secret, endpoint, init = {}) {
  const url = endpoint.startsWith("http") ? endpoint : `${AMO_API}${endpoint}`;
  const headers = {
    Authorization: `JWT ${makeJwt(issuer, secret)}`,
    ...(init.headers || {}),
  };
  const res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(60000) });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { ok: res.ok, status: res.status, data };
}

const args = parseArgs(process.argv.slice(2));
const manifest = JSON.parse(fs.readFileSync(path.join(root, "dist-firefox", "manifest.json"), "utf8"));
const version = manifest.version;
const addonGuid = manifest.browser_specific_settings.gecko.id;
const xpiPath = path.join(root, "dist-extension", `soptape-firefox-${version}.xpi`);
const srcZipPath = path.join(root, "dist-extension", `soptape-firefox-${version}-source.zip`);
const meta = JSON.parse(fs.readFileSync(path.join(root, "amo-metadata.json"), "utf8"));

const screenshots = [
  {
    file: path.join(root, "assets", "store-screenshots", "01-local-studio-editor-and-redaction.png"),
    caption: {
      "en-US": "Non-Destructive SOPTape Studio: reorder steps, bake irreversible pixelate/blur/solid redactions over secrets, place numbered click beacons, draw 4-color highlights & callout arrows, and smart-zoom 1.5x/2x — 100% locally.",
      "zh-CN": "双栏非破坏性 Studio 编辑台：支持步骤重排、密码/密钥不可逆马赛克与黑块脱敏、编号点击信标、4 色高亮箭头标注与 1.5×/2× 智能缩放裁剪，全程 100% 本机运行。",
    },
  },
  {
    file: path.join(root, "assets", "store-screenshots", "02-zero-keylogging-capture-and-privacy-shield.png"),
    caption: {
      "en-US": "On-Demand Capture & Privacy Shield: zero static content script overhead, zero-keylogging semantic titles with CJK IME support, automatic password/card/API-key detection, and kernel-enforced offline CSP.",
      "zh-CN": "按需录制与隐私盾：零后台空闲开销、零键盘记录且完整兼容中文输入法，自动识别密码/银行卡/API 令牌并由内核离线 CSP 阻断外发网络。",
    },
  },
  {
    file: path.join(root, "assets", "store-screenshots", "03-five-zero-dependency-offline-exporters.png"),
    caption: {
      "en-US": "Five Zero-Dependency Offline Exporters: export clean Interactive HTML / A4 Print PDF, native Microsoft Word (.docx), Markdown + PNG (.zip) with 1-click clipboard copy, and re-editable .soptape.zip archives with zero cloud uploads.",
      "zh-CN": "五种零依赖纯本地导出：一键生成交互式 HTML / A4 打印 PDF、原生 Word (.docx)、Markdown + PNG 压缩包及可复编辑的 .soptape.zip，无水印、无云端上传。",
    },
  },
];

for (const p of [xpiPath, srcZipPath, ...screenshots.map((s) => s.file)]) {
  if (!fs.existsSync(p)) throw new Error(`Missing required release artifact: ${p}`);
}

const { issuer, secret } = loadCredentials(args.credentialsFile);

if (args.dryRun) {
  console.log(
    JSON.stringify(
      {
        ok: true,
        dryRun: true,
        addonGuid,
        version,
        xpiBytes: fs.statSync(xpiPath).size,
        sourceZipBytes: fs.statSync(srcZipPath).size,
        screenshots: screenshots.length,
        credentialsLoaded: Boolean(issuer && secret),
      },
      null,
      2
    )
  );
  process.exit(0);
}

if (!issuer || !secret) {
  throw new Error("AMO JWT credentials not provided.");
}

// 1. Check if add-on & version already exist on AMO
const encodedGuid = encodeURIComponent(addonGuid);
const existingAddon = await amoRequest(issuer, secret, `/addons/addon/${encodedGuid}/`);
const addonExists = existingAddon.ok && existingAddon.status === 200;
console.log(`1. Add-on ${addonGuid} exists on AMO: ${addonExists} (HTTP ${existingAddon.status})`);

let versionId = null;
if (addonExists) {
  const verList = await amoRequest(
    issuer,
    secret,
    `/addons/addon/${encodedGuid}/versions/?filter=all_with_unlisted&page_size=25`
  );
  const found = (verList.data?.results || []).find((v) => v.version === version);
  if (found) {
    versionId = found.id;
    console.log(`   Version ${version} already exists on AMO (versionId=${versionId})`);
  }
}

// 2. Upload XPI & create add-on/version if not yet submitted
if (!versionId) {
  let uploadUuid = args.uploadUuid;
  if (!uploadUuid) {
    console.log(`2. Uploading ${path.basename(xpiPath)} (${fs.statSync(xpiPath).size} bytes) to AMO...`);
    const fd = new FormData();
    fd.append("upload", new Blob([fs.readFileSync(xpiPath)], { type: "application/x-xpinstall" }), path.basename(xpiPath));
    fd.append("channel", "listed");
    const upRes = await amoRequest(issuer, secret, "/addons/upload/", { method: "POST", body: fd });
    if (!upRes.ok) {
      throw new Error(`AMO upload failed (${upRes.status}): ${JSON.stringify(upRes.data)}`);
    }
    uploadUuid = upRes.data.uuid;
    console.log(`   Upload UUID: ${uploadUuid} — polling AMO validator...`);

    let validated = null;
    for (let attempt = 1; attempt <= 40; attempt++) {
      await new Promise((r) => setTimeout(r, 3000));
      const poll = await amoRequest(issuer, secret, `/addons/upload/${uploadUuid}/`);
      if (!poll.ok) throw new Error(`Upload poll failed (${poll.status}): ${JSON.stringify(poll.data)}`);
      if (poll.data.processed) {
        validated = poll.data;
        break;
      }
      console.log(`   [poll ${attempt}] processed=false...`);
    }
    if (!validated) throw new Error("Timed out waiting for AMO upload validation");
    if (!validated.valid) {
      throw new Error(`AMO validator rejected XPI: ${JSON.stringify(validated.validation, null, 2)}`);
    }
    console.log(
      `   AMO validation PASSED (errors=${validated.validation?.errors ?? 0}, warnings=${validated.validation?.warnings ?? 0})`
    );
  } else {
    console.log(`2. Reusing validated Upload UUID: ${uploadUuid}`);
  }

  if (!addonExists) {
    console.log(`3. Creating new Listed add-on + version ${version} on AMO...`);
    const createPayload = {
      categories: meta.categories,
      slug: meta.slug,
      name: meta.name,
      summary: meta.summary,
      description: meta.description,
      homepage: meta.homepage,
      support_url: meta.support_url,
      support_email: meta.support_email,
      privacy_policy: meta.privacy_policy,
      tags: meta.tags,
      version: {
        upload: uploadUuid,
        license: meta.version.license,
        approval_notes: meta.version.approval_notes,
        release_notes: meta.version.release_notes,
        compatibility: meta.version.compatibility,
      },
    };
    const createRes = await amoRequest(issuer, secret, "/addons/addon/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(createPayload),
    });
    if (!createRes.ok) {
      throw new Error(`AMO add-on creation failed (${createRes.status}): ${JSON.stringify(createRes.data)}`);
    }
    versionId = createRes.data?.current_version?.id || createRes.data?.latest_unlisted_version?.id || null;
    if (!versionId) {
      const verList = await amoRequest(
        issuer,
        secret,
        `/addons/addon/${encodedGuid}/versions/?filter=all_with_unlisted&page_size=10`
      );
      versionId = (verList.data?.results || []).find((v) => v.version === version)?.id ?? null;
    }
    console.log(`   Created add-on id=${createRes.data.id}, slug=${createRes.data.slug}, versionId=${versionId}`);
  } else {
    console.log(`3. Creating version ${version} on existing add-on ${addonGuid}...`);
    const verRes = await amoRequest(issuer, secret, `/addons/addon/${encodedGuid}/versions/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        upload: uploadUuid,
        license: meta.version.license,
        approval_notes: meta.version.approval_notes,
        release_notes: meta.version.release_notes,
        compatibility: meta.version.compatibility,
      }),
    });
    if (!verRes.ok) {
      throw new Error(`AMO version creation failed (${verRes.status}): ${JSON.stringify(verRes.data)}`);
    }
    versionId = verRes.data.id;
    console.log(`   Created versionId=${versionId}`);
  }
}

// 4. Attach -source.zip + approval_notes to version
if (!versionId) throw new Error("Could not resolve AMO versionId");
console.log(`4. Attaching ${path.basename(srcZipPath)} (${fs.statSync(srcZipPath).size} bytes) to version ${versionId}...`);
const srcFd = new FormData();
srcFd.append("source", new Blob([fs.readFileSync(srcZipPath)], { type: "application/zip" }), path.basename(srcZipPath));
srcFd.append("approval_notes", meta.version.approval_notes);
const patchVer = await amoRequest(issuer, secret, `/addons/addon/${encodedGuid}/versions/${versionId}/`, {
  method: "PATCH",
  body: srcFd,
});
if (!patchVer.ok) {
  throw new Error(`Attaching source zip failed (${patchVer.status}): ${JSON.stringify(patchVer.data)}`);
}
console.log(`   Source attached: ${Boolean(patchVer.data.source)}`);

// 5. Ensure metadata (homepage, support_url, support_email, privacy_policy, description) is synced
const patchAddon = await amoRequest(issuer, secret, `/addons/addon/${encodedGuid}/`, {
  method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    name: meta.name,
    summary: meta.summary,
    description: meta.description,
    homepage: meta.homepage,
    support_url: meta.support_url,
    support_email: meta.support_email,
    privacy_policy: meta.privacy_policy,
    categories: meta.categories,
    tags: meta.tags,
  }),
});
if (!patchAddon.ok) {
  console.warn(`   Metadata PATCH warning (${patchAddon.status}): ${JSON.stringify(patchAddon.data)}`);
} else {
  console.log(`5. Metadata synced (slug=${patchAddon.data.slug})`);
}

// 6. Upload 3 1280x800 preview screenshots if not already uploaded
const currentAddon = await amoRequest(issuer, secret, `/addons/addon/${encodedGuid}/`);
const existingPreviews = Array.isArray(currentAddon.data?.previews) ? currentAddon.data.previews : [];
if (existingPreviews.length < screenshots.length) {
  console.log(`6. Uploading ${screenshots.length} 1280x800 store screenshots...`);
  for (const old of existingPreviews) {
    await amoRequest(issuer, secret, `/addons/addon/${encodedGuid}/previews/${old.id}/`, { method: "DELETE" });
  }
  const uploadedIds = [];
  for (let i = 0; i < screenshots.length; i++) {
    const item = screenshots[i];
    const pFd = new FormData();
    pFd.append("image", new Blob([fs.readFileSync(item.file)], { type: "image/png" }), path.basename(item.file));
    pFd.append("position", String(i));
    const pRes = await amoRequest(issuer, secret, `/addons/addon/${encodedGuid}/previews/`, {
      method: "POST",
      body: pFd,
    });
    if (!pRes.ok) {
      throw new Error(`Preview #${i + 1} upload failed (${pRes.status}): ${JSON.stringify(pRes.data)}`);
    }
    uploadedIds.push({ id: pRes.data.id, position: i, caption: item.caption });
    console.log(`   Uploaded preview #${i + 1}: id=${pRes.data.id}`);
  }
  // Wait for AMO Celery image worker to finish resizing before patching captions
  await new Promise((r) => setTimeout(r, 8000));
  for (const item of uploadedIds) {
    const cRes = await amoRequest(issuer, secret, `/addons/addon/${encodedGuid}/previews/${item.id}/`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ position: item.position, caption: item.caption }),
    });
    if (!cRes.ok) {
      throw new Error(`Preview #${item.position + 1} caption PATCH failed (${cRes.status}): ${JSON.stringify(cRes.data)}`);
    }
  }
} else {
  console.log(`6. Previews already present (${existingPreviews.length} screenshots)`);
}

// 7. Final authoritative read-back verification
const finalAddon = await amoRequest(issuer, secret, `/addons/addon/${encodedGuid}/`);
const finalVer = await amoRequest(issuer, secret, `/addons/addon/${encodedGuid}/versions/${versionId}/`);
const finalPreviews = Array.isArray(finalAddon.data?.previews) ? finalAddon.data.previews : [];

console.log(
  JSON.stringify(
    {
      ok: true,
      addonId: finalAddon.data?.id,
      guid: finalAddon.data?.guid,
      slug: finalAddon.data?.slug,
      status: finalAddon.data?.status,
      url: finalAddon.data?.url,
      homepage: finalAddon.data?.homepage,
      support_url: finalAddon.data?.support_url,
      versionId: finalVer.data?.id,
      version: finalVer.data?.version,
      fileStatus: finalVer.data?.file?.status,
      sourceAttached: Boolean(finalVer.data?.source),
      previewsCount: finalPreviews.length,
      previewIds: finalPreviews.map((p) => p.id),
    },
    null,
    2
  )
);
