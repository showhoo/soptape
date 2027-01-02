/**
 * Pure-TypeScript ECMA-376 Office Open XML Word (`.docx`) Generator (`src/export/docx-exporter.ts`).
 *
 * - Zero external dependencies (packaged directly via `zip-writer.ts`)
 * - Strict `escapeXml()` on all project/step text (strips XML 1.0 control chars + escapes `& < > " '`)
 * - Exact A4 printable width scaling (`5,733,288 EMUs` = 6.27 in, capped at `7,200,000 EMUs` height)
 * - Compatible with Microsoft Word, LibreOffice Writer, WPS Office, Google Docs, Feishu & Notion import
 */
import { escapeXml, formatSafeIsoTimestamp } from "../shared/sanitize.js";
import type { SopProject, SopStep } from "../storage/schema.js";
import { buildZip, type ZipEntryInput } from "./zip-writer.js";

/** Exact A4 printable content width: 6.27 inches * 914,400 EMUs/inch = 5,733,288 EMUs */
export const DOCX_MAX_WIDTH_EMU = 5_733_288;
export const DOCX_MAX_HEIGHT_EMU = 7_200_000;

export interface DocxStepAsset {
  step: SopStep;
  pngBytes: Uint8Array;
  width: number;
  height: number;
}

export interface BuildDocxInput {
  project: SopProject;
  steps: readonly DocxStepAsset[];
}

export function computeDocxImageEmu(
  imageWidth: number,
  imageHeight: number,
): { cx: number; cy: number } {
  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);

  let cx = DOCX_MAX_WIDTH_EMU;
  let cy = Math.max(1, Math.round(DOCX_MAX_WIDTH_EMU * (safeH / safeW)));

  if (cy > DOCX_MAX_HEIGHT_EMU) {
    const scale = DOCX_MAX_HEIGHT_EMU / cy;
    cx = Math.max(1, Math.round(cx * scale));
    cy = DOCX_MAX_HEIGHT_EMU;
  }

  return { cx, cy };
}

function buildContentTypesXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '  <Default Extension="xml" ContentType="application/xml"/>',
    '  <Default Extension="png" ContentType="image/png"/>',
    '  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    "</Types>",
  ].join("\n");
}

function buildRootRelsXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>',
    "</Relationships>",
  ].join("\n");
}

function buildStylesXml(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    "  <w:docDefaults>",
    "    <w:rPrDefault>",
    "      <w:rPr>",
    '        <w:rFonts w:ascii="Segoe UI" w:hAnsi="Segoe UI" w:eastAsia="Microsoft YaHei" w:cs="Segoe UI"/>',
    '        <w:sz w:val="21"/>',
    '        <w:szCs w:val="21"/>',
    '        <w:color w:val="1E293B"/>',
    "      </w:rPr>",
    "    </w:rPrDefault>",
    "  </w:docDefaults>",
    '  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">',
    '    <w:name w:val="Normal"/>',
    '    <w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr>',
    "  </w:style>",
    '  <w:style w:type="paragraph" w:styleId="Heading1">',
    '    <w:name w:val="heading 1"/>',
    '    <w:basedOn w:val="Normal"/>',
    "    <w:pPr>",
    "      <w:keepNext/>",
    '      <w:spacing w:before="120" w:after="160"/>',
    '      <w:pBdr><w:bottom w:val="single" w:sz="8" w:space="6" w:color="CBD5E1"/></w:pBdr>',
    "    </w:pPr>",
    "    <w:rPr>",
    "      <w:b/>",
    '      <w:sz w:val="40"/>',
    '      <w:szCs w:val="40"/>',
    '      <w:color w:val="0F172A"/>',
    "    </w:rPr>",
    "  </w:style>",
    '  <w:style w:type="paragraph" w:styleId="Heading2">',
    '    <w:name w:val="heading 2"/>',
    '    <w:basedOn w:val="Normal"/>',
    "    <w:pPr>",
    "      <w:keepNext/>",
    '      <w:spacing w:before="280" w:after="100"/>',
    "    </w:pPr>",
    "    <w:rPr>",
    "      <w:b/>",
    '      <w:sz w:val="28"/>',
    '      <w:szCs w:val="28"/>',
    '      <w:color w:val="0F172A"/>',
    "    </w:rPr>",
    "  </w:style>",
    '  <w:style w:type="paragraph" w:styleId="StepMeta">',
    '    <w:name w:val="StepMeta"/>',
    '    <w:basedOn w:val="Normal"/>',
    '    <w:pPr><w:spacing w:after="80"/></w:pPr>',
    "    <w:rPr>",
    '      <w:sz w:val="18"/>',
    '      <w:szCs w:val="18"/>',
    '      <w:color w:val="64748B"/>',
    "    </w:rPr>",
    "  </w:style>",
    "</w:styles>",
  ].join("\n");
}

function buildDocumentRelsXml(stepCount: number): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
  ];
  for (let i = 1; i <= stepCount; i++) {
    const pad = String(i).padStart(3, "0");
    lines.push(
      `  <Relationship Id="rIdImg${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/step-${pad}.png"/>`,
    );
  }
  lines.push("</Relationships>");
  return lines.join("\n");
}

function buildParagraphXml(text: string, styleId = "Normal"): string {
  const lines = text.split(/\r?\n/);
  const runs = lines
    .map((line, idx) => {
      const br = idx > 0 ? "<w:br/>" : "";
      return `${br}<w:t xml:space="preserve">${escapeXml(line)}</w:t>`;
    })
    .join("");
  return `<w:p><w:pPr><w:pStyle w:val="${styleId}"/></w:pPr><w:r>${runs}</w:r></w:p>`;
}

function buildInlineDrawingXml(
  relId: string,
  docPrId: number,
  mediaName: string,
  altTitle: string,
  cx: number,
  cy: number,
): string {
  const safeName = escapeXml(mediaName);
  const safeAlt = escapeXml(altTitle);
  return [
    "<w:p>",
    '  <w:pPr><w:spacing w:before="80" w:after="240"/></w:pPr>',
    "  <w:r>",
    "    <w:drawing>",
    '      <wp:inline distT="0" distB="0" distL="0" distR="0">',
    `        <wp:extent cx="${cx}" cy="${cy}"/>`,
    '        <wp:effectExtent l="9525" t="9525" r="9525" b="9525"/>',
    `        <wp:docPr id="${docPrId}" name="${safeName}" descr="${safeAlt}"/>`,
    "        <wp:cNvGraphicFramePr>",
    '          <a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/>',
    "        </wp:cNvGraphicFramePr>",
    '        <a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">',
    '          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">',
    '            <pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">',
    "              <pic:nvPicPr>",
    `                <pic:cNvPr id="${docPrId}" name="${safeName}" descr="${safeAlt}"/>`,
    "                <pic:cNvPicPr/>",
    "              </pic:nvPicPr>",
    "              <pic:blipFill>",
    `                <a:blip r:embed="${relId}"/>`,
    "                <a:stretch><a:fillRect/></a:stretch>",
    "              </pic:blipFill>",
    "              <pic:spPr>",
    "                <a:xfrm>",
    '                  <a:off x="0" y="0"/>',
    `                  <a:ext cx="${cx}" cy="${cy}"/>`,
    "                </a:xfrm>",
    '                <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>',
    '                <a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln>',
    "              </pic:spPr>",
    "            </pic:pic>",
    "          </a:graphicData>",
    "        </a:graphic>",
    "      </wp:inline>",
    "    </w:drawing>",
    "  </w:r>",
    "</w:p>",
  ].join("\n");
}

export function buildDocumentXml(input: BuildDocxInput): string {
  const { project, steps } = input;
  const isZh = project.language === "zh-CN";
  const dateLabel = formatSafeIsoTimestamp(project.updatedAt).slice(0, 10);

  const bodyParts: string[] = [];

  // Title & Document Header Metadata
  bodyParts.push(buildParagraphXml(project.title || "SOP Guide", "Heading1"));

  const summaryMeta = isZh
    ? `共 ${steps.length} 个步骤 · 更新于 ${dateLabel} · 由 SOPTape 映步本地生成`
    : `${steps.length} steps · Updated ${dateLabel} · Generated locally with SOPTape`;
  bodyParts.push(buildParagraphXml(summaryMeta, "StepMeta"));

  if (project.description?.trim()) {
    bodyParts.push(buildParagraphXml(project.description.trim(), "Normal"));
  }

  // Steps
  steps.forEach((item, index) => {
    const stepNum = index + 1;
    const pad = String(stepNum).padStart(3, "0");
    const headingText = `${stepNum}. ${item.step.title || (isZh ? `步骤 ${stepNum}` : `Step ${stepNum}`)}`;
    bodyParts.push(buildParagraphXml(headingText, "Heading2"));

    if (item.step.sanitizedUrl) {
      const srcLine = isZh
        ? `页面来源：${item.step.sanitizedUrl}`
        : `Source: ${item.step.sanitizedUrl}`;
      bodyParts.push(buildParagraphXml(srcLine, "StepMeta"));
    }

    if (item.step.notes?.trim()) {
      bodyParts.push(buildParagraphXml(item.step.notes.trim(), "Normal"));
    }

    const { cx, cy } = computeDocxImageEmu(
      item.width || item.step.imageWidth || 1280,
      item.height || item.step.imageHeight || 720,
    );
    bodyParts.push(
      buildInlineDrawingXml(
        `rIdImg${stepNum}`,
        stepNum,
        `step-${pad}.png`,
        headingText,
        cx,
        cy,
      ),
    );
  });

  // Standard A4 section properties (11906 x 16838 twips = 210mm x 297mm, 20mm margins = 1134 twips)
  bodyParts.push(
    [
      "<w:sectPr>",
      '  <w:pgSz w="11906" h="16838"/>',
      '  <w:pgMar top="1134" right="1134" bottom="1134" left="1134" header="708" footer="708" gutter="0"/>',
      "</w:sectPr>",
    ].join("\n"),
  );

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
    '            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
    '            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">',
    "  <w:body>",
    ...bodyParts,
    "  </w:body>",
    "</w:document>",
  ].join("\n");
}

export async function buildDocx(input: BuildDocxInput): Promise<Uint8Array> {
  const entries: ZipEntryInput[] = [
    { path: "[Content_Types].xml", data: buildContentTypesXml() },
    { path: "_rels/.rels", data: buildRootRelsXml() },
    { path: "word/styles.xml", data: buildStylesXml() },
    { path: "word/_rels/document.xml.rels", data: buildDocumentRelsXml(input.steps.length) },
    { path: "word/document.xml", data: buildDocumentXml(input) },
  ];

  input.steps.forEach((item, index) => {
    const pad = String(index + 1).padStart(3, "0");
    entries.push({
      path: `word/media/step-${pad}.png`,
      data: item.pngBytes,
      store: true,
    });
  });

  return buildZip(entries);
}
