/**
 * Markdown + PNG Assets `.zip` Exporter & Clipboard Markdown Builder (`src/export/markdown-exporter.ts`).
 *
 * - `buildMarkdownZip`: produces `<slug>-markdown.zip` containing YAML-frontmatter `README.md`
 *   and pre-redacted `assets/step-001.png` ... `assets/step-NNN.png`.
 * - `buildClipboardMarkdown`: produces clean standalone Markdown text (titles, sanitized URLs,
 *   and notes without broken local asset links or raw HTML tags) for instant 1-click pasting
 *   into GitHub Issues/PRs, Feishu, Notion, Linear, or Slack.
 */
import {
  formatSafeIsoTimestamp,
  sanitizeUrl,
  stripInvalidXml10Chars,
} from "../shared/sanitize.js";
import type { SopProject, SopStep } from "../storage/schema.js";
import { buildZip, type ZipEntryInput } from "./zip-writer.js";

export interface MarkdownStepAsset {
  step: SopStep;
  pngBytes: Uint8Array;
}

export interface BuildMarkdownZipInput {
  project: SopProject;
  steps: readonly MarkdownStepAsset[];
}

export interface BuildClipboardMarkdownInput {
  project: SopProject;
  steps: readonly SopStep[];
}

function yamlDoubleQuoted(val: string): string {
  const escaped = stripInvalidXml10Chars(String(val || ""))
    .replace(/\x7F/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\t/g, "\\t")
    .replace(/\r?\n/g, "\\n");
  return `"${escaped}"`;
}

function sanitizeMarkdownText(text: string): string {
  return stripInvalidXml10Chars(String(text || ""))
    .replace(/\x7F/g, "")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeMarkdownInline(text: string): string {
  return sanitizeMarkdownText(text).replace(/\r?\n/g, " ").trim();
}

function sanitizeMarkdownSourceUrl(rawUrl: string): string {
  if (!rawUrl) return "";
  const cleaned = sanitizeUrl(rawUrl.replace(/[\r\n]+/g, ""));
  return cleaned.replace(/`/g, "%60").replace(/[\r\n]+/g, "");
}

export function buildClipboardMarkdown(input: BuildClipboardMarkdownInput): string {
  const { project, steps } = input;
  const isZh = project.language === "zh-CN";
  const heading = escapeMarkdownInline(
    project.title || (isZh ? "SOP 操作指南" : "SOP Guide"),
  );

  const lines: string[] = [`# ${heading}`, ""];

  if (project.description?.trim()) {
    lines.push(sanitizeMarkdownText(project.description.trim()), "");
  }

  steps.forEach((step, idx) => {
    const n = idx + 1;
    const stepTitle = escapeMarkdownInline(
      step.title || (isZh ? `步骤 ${n}` : `Step ${n}`),
    );
    lines.push(`## ${n}. ${stepTitle}`, "");

    const cleanUrl = step.sanitizedUrl ? sanitizeMarkdownSourceUrl(step.sanitizedUrl) : "";
    if (cleanUrl) {
      lines.push(
        isZh ? `> 页面来源：\`${cleanUrl}\`` : `> Source: \`${cleanUrl}\``,
        "",
      );
    }

    if (step.notes?.trim()) {
      lines.push(sanitizeMarkdownText(step.notes.trim()), "");
    }
  });

  return lines.join("\n").trimEnd() + "\n";
}

export function buildMarkdownDocument(input: BuildMarkdownZipInput): string {
  const { project, steps } = input;
  const isZh = project.language === "zh-CN";
  const createdIso = formatSafeIsoTimestamp(project.createdAt);
  const updatedIso = formatSafeIsoTimestamp(project.updatedAt);

  const lines: string[] = [
    "---",
    `title: ${yamlDoubleQuoted(project.title || "SOP Guide")}`,
    `description: ${yamlDoubleQuoted(project.description || "")}`,
    `language: ${yamlDoubleQuoted(project.language)}`,
    `steps: ${steps.length}`,
    `created_at: ${yamlDoubleQuoted(createdIso)}`,
    `updated_at: ${yamlDoubleQuoted(updatedIso)}`,
    `generator: "SOPTape 0.1.0"`,
    "---",
    "",
    `# ${escapeMarkdownInline(project.title || (isZh ? "SOP 操作指南" : "SOP Guide"))}`,
    "",
  ];

  if (project.description?.trim()) {
    lines.push(sanitizeMarkdownText(project.description.trim()), "");
  }

  if (steps.length > 0) {
    lines.push(isZh ? "## 目录" : "## Table of Contents", "");
    steps.forEach((item, idx) => {
      const n = idx + 1;
      const stepTitle = escapeMarkdownInline(
        item.step.title || (isZh ? `步骤 ${n}` : `Step ${n}`),
      );
      const tocTitle = stepTitle.replace(/([\\\[\]])/g, "\\$1");
      lines.push(`${n}. [${tocTitle}](#step-${n})`);
    });
    lines.push("", "---", "");
  }

  steps.forEach((item, idx) => {
    const n = idx + 1;
    const pad = String(n).padStart(3, "0");
    const stepTitle = escapeMarkdownInline(
      item.step.title || (isZh ? `步骤 ${n}` : `Step ${n}`),
    );

    lines.push(`<a id="step-${n}"></a>`);
    lines.push(`## ${n}. ${stepTitle}`, "");

    const cleanUrl = item.step.sanitizedUrl
      ? sanitizeMarkdownSourceUrl(item.step.sanitizedUrl)
      : "";
    if (cleanUrl) {
      lines.push(
        isZh
          ? `> 页面来源：\`${cleanUrl}\``
          : `> Source: \`${cleanUrl}\``,
        "",
      );
    }

    if (item.step.notes?.trim()) {
      lines.push(sanitizeMarkdownText(item.step.notes.trim()), "");
    }

    const altSafe = stepTitle.replace(/[\[\]]/g, "").replace(/\\/g, "\\\\");
    lines.push(`![${n}. ${altSafe}](./assets/step-${pad}.png)`, "");
  });

  return lines.join("\n");
}

export async function buildMarkdownZip(input: BuildMarkdownZipInput): Promise<Uint8Array> {
  const entries: ZipEntryInput[] = [
    {
      path: "README.md",
      data: buildMarkdownDocument(input),
    },
  ];

  input.steps.forEach((item, idx) => {
    const pad = String(idx + 1).padStart(3, "0");
    entries.push({
      path: `assets/step-${pad}.png`,
      data: item.pngBytes,
      store: true,
    });
  });

  return buildZip(entries);
}
