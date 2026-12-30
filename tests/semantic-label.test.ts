import assert from "node:assert/strict";
import test from "node:test";
import {
  extractSemanticLabel,
  formatStepTitle,
  type DocumentLike,
  type ElementLike,
} from "../src/content/semantic-label.js";
import { isSensitiveElement } from "../src/content/sensitive-detector.js";
import { sanitizeUrl } from "../src/shared/sanitize.js";

interface MockElOptions {
  tag: string;
  id?: string;
  attrs?: Record<string, string>;
  text?: string;
  valueProp?: string; // simulates live DOM .value property containing user secrets!
  parent?: ElementLike | null;
  prevSibling?: ElementLike | null;
  imgAlt?: string;
  svgTitle?: string;
}

function mockEl(opts: MockElOptions): ElementLike & { value?: string } {
  const attrs = opts.attrs ?? {};
  if (opts.id) attrs.id = opts.id;
  const node: ElementLike & { value?: string } = {
    tagName: opts.tag.toUpperCase(),
    id: opts.id,
    textContent: opts.text ?? "",
    innerText: opts.text ?? "",
    value: opts.valueProp,
    parentElement: opts.parent ?? null,
    previousElementSibling: opts.prevSibling ?? null,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name]! : null;
    },
    querySelector(sel: string) {
      if (sel === "img[alt]" && opts.imgAlt) {
        return mockEl({ tag: "IMG", attrs: { alt: opts.imgAlt } });
      }
      if (sel === "svg title" && opts.svgTitle) {
        return mockEl({ tag: "TITLE", text: opts.svgTitle });
      }
      return null;
    },
  };
  return node;
}

test("7-tier accessible semantic label waterfall resolves in exact priority order", () => {
  // Tier 1: aria-label wins over inner text
  const t1 = mockEl({
    tag: "button",
    attrs: { "aria-label": "Create Invoice" },
    text: "\uE801 +",
  });
  assert.equal(extractSemanticLabel(t1), "Create Invoice");

  // Tier 2: aria-labelledby concatenates referenced DOM element texts
  const doc2: DocumentLike = {
    getElementById(id: string) {
      if (id === "hdr") return mockEl({ tag: "span", text: "Billing" });
      if (id === "sub") return mockEl({ tag: "span", text: "Export CSV" });
      return null;
    },
  };
  const t2 = mockEl({ tag: "button", attrs: { "aria-labelledby": "hdr sub" } });
  assert.equal(extractSemanticLabel(t2, doc2), "Billing Export CSV");

  // Tier 3a: explicit <label for="id">
  const doc3: DocumentLike = {
    querySelectorAll(sel: string) {
      if (sel === "label[for]") {
        return [mockEl({ tag: "label", attrs: { for: "cust-id" }, text: "Customer Tax ID" })];
      }
      return [];
    },
  };
  const t3a = mockEl({ tag: "input", id: "cust-id", attrs: { type: "text" } });
  assert.equal(extractSemanticLabel(t3a, doc3), "Customer Tax ID");

  // Tier 3b: wrapping ancestor <label> stripping control's own option text
  const wrapLabel = mockEl({ tag: "label", text: "Region US EU APAC" });
  const t3b = mockEl({ tag: "select", text: "US EU APAC", parent: wrapLabel });
  assert.equal(extractSemanticLabel(t3b), "Region");

  // Tier 4: interactive element cleaned visible text (strips PUA icon glyph \uE900)
  const t4 = mockEl({ tag: "a", text: " \uE900   Approve   Order  " });
  assert.equal(extractSemanticLabel(t4), "Approve Order");

  // Tier 5: placeholder -> title -> img[alt] -> svg > title
  assert.equal(
    extractSemanticLabel(mockEl({ tag: "input", attrs: { placeholder: "Search orders..." } })),
    "Search orders...",
  );
  assert.equal(
    extractSemanticLabel(mockEl({ tag: "button", imgAlt: "Download PDF" })),
    "Download PDF",
  );
  assert.equal(
    extractSemanticLabel(mockEl({ tag: "button", svgTitle: "Open Settings" })),
    "Open Settings",
  );

  // Tier 6: humanized form name, while rejecting CSS-in-JS obfuscated ids
  assert.equal(
    extractSemanticLabel(
      mockEl({ tag: "input", id: "css-1dbjc4n", attrs: { name: "customer_email" } }),
    ),
    "Customer Email",
  );

  // Tier 7: role + adjacent sibling text fallback
  const prev = mockEl({ tag: "span", text: "Enable Two-Factor" });
  const t7 = mockEl({
    tag: "div",
    id: "css-1dbjc4n",
    attrs: { role: "switch" },
    prevSibling: prev,
  });
  assert.equal(extractSemanticLabel(t7), "Enable Two-Factor");
});

test("Bilingual EN & zh-CN step title templates render cleanly across all ActionKinds", () => {
  assert.equal(
    formatStepTitle({ actionKind: "click", language: "en", targetLabel: "Create Invoice" }),
    'Click "Create Invoice"',
  );
  assert.equal(
    formatStepTitle({ actionKind: "click", language: "zh-CN", targetLabel: "创建发票" }),
    "点击「创建发票」",
  );
  assert.equal(
    formatStepTitle({ actionKind: "right_click", language: "en", targetLabel: "Row 4" }),
    'Right-click "Row 4"',
  );
  assert.equal(
    formatStepTitle({ actionKind: "input_text", language: "zh-CN", targetLabel: "客户邮箱" }),
    "在「客户邮箱」中输入内容",
  );
  assert.equal(
    formatStepTitle({ actionKind: "input_sensitive", language: "en", targetLabel: "Password" }),
    'Enter credentials in "Password"',
  );
  assert.equal(
    formatStepTitle({
      actionKind: "select_option",
      language: "en",
      targetLabel: "Currency",
      optionText: "USD",
    }),
    'Select "USD" in "Currency"',
  );
  assert.equal(
    formatStepTitle({
      actionKind: "select_option",
      language: "zh-CN",
      targetLabel: "币种",
      optionText: "CNY",
    }),
    "在「币种」中选择「CNY」",
  );
  // Sensitive <select> must suppress optionText!
  assert.equal(
    formatStepTitle({
      actionKind: "select_option",
      language: "en",
      targetLabel: "Security Question",
      optionText: "My First Pet",
      isSensitive: true,
    }),
    'Select option in "Security Question"',
  );
  assert.equal(
    formatStepTitle({ actionKind: "toggle_check", language: "zh-CN", targetLabel: "记住设备" }),
    "切换「记住设备」勾选状态",
  );
  assert.equal(
    formatStepTitle({ actionKind: "shortcut", language: "en", shortcutCombo: "Ctrl+S" }),
    "Press Ctrl+S",
  );
  assert.equal(
    formatStepTitle({
      actionKind: "navigate",
      language: "en",
      url: "https://erp.example.com/invoices/new?token=secret999",
    }),
    "Open erp.example.com/invoices/new",
  );
});

test("STRICT ZERO-KEYLOGGING: passwords, API tokens, and typed emails never leak into step metadata", () => {
  const mockApiToken = ["sk", "test", "MockTokenFixture123456"].join("-");
  const pwdInput = mockEl({
    tag: "input",
    attrs: { type: "password", name: "user_password", value: "TestPass_Example!" },
    valueProp: "TestPass_Example!",
  });
  const tokenInput = mockEl({
    tag: "input",
    attrs: { type: "text", name: "api_token", value: mockApiToken },
    valueProp: mockApiToken,
  });
  const emailInput = mockEl({
    tag: "input",
    attrs: { type: "email", "aria-label": "Customer Email", value: "alice@corp.example" },
    valueProp: "alice@corp.example",
  });

  for (const [ctrl, forbiddenValue] of [
    [pwdInput, "TestPass_Example!"],
    [tokenInput, mockApiToken],
    [emailInput, "alice@corp.example"],
  ] as const) {
    const label = extractSemanticLabel(ctrl);
    const sens = isSensitiveElement(ctrl);
    const enTitle = formatStepTitle({
      actionKind: sens.sensitive ? "input_sensitive" : "input_text",
      language: "en",
      targetLabel: label,
      isSensitive: sens.sensitive,
    });
    const zhTitle = formatStepTitle({
      actionKind: sens.sensitive ? "input_sensitive" : "input_text",
      language: "zh-CN",
      targetLabel: label,
      isSensitive: sens.sensitive,
    });

    const serialized = JSON.stringify({ label, enTitle, zhTitle });
    assert.equal(
      serialized.includes(forbiddenValue),
      false,
      `LEAK DETECTED: typed value "${forbiddenValue}" appeared in ${serialized}`,
    );
  }

  assert.equal(isSensitiveElement(pwdInput).sensitive, true);
  assert.equal(isSensitiveElement(tokenInput).sensitive, true);
});

test("sanitizeUrl redacts sensitive query tokens, basic auth, and secret hashes while keeping benign params", () => {
  const raw =
    "https://admin:Hunter2@erp.example.com/order?id=42&access_token=eyJhbGciOiJIUzI1NiJ9&code=9981&page=2&api_key=sk-123#secret";
  const clean = sanitizeUrl(raw);

  assert.equal(
    clean,
    "https://erp.example.com/order?id=42&access_token=[REDACTED]&code=[REDACTED]&page=2&api_key=[REDACTED]",
  );
  assert.equal(clean.includes("Hunter2"), false);
  assert.equal(clean.includes("eyJhbGci"), false);
  assert.equal(clean.includes("9981"), false);
  assert.equal(clean.includes("sk-123"), false);
  assert.equal(clean.includes("#secret"), false);

  // Benign documentation anchor hash is preserved
  assert.equal(
    sanitizeUrl("https://docs.example.com/guide?tab=overview#billing-section"),
    "https://docs.example.com/guide?tab=overview#billing-section",
  );
});
