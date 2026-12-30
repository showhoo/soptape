/**
 * Safe typed DOM builder (`el`, `clearChildren`, `svgIcon`).
 * Guarantees ZERO `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`.
 */

export type DomChild = Node | string | number | null | undefined | false;

export interface DomAttrs {
  id?: string;
  className?: string;
  text?: string;
  title?: string;
  type?: string;
  value?: string;
  placeholder?: string;
  href?: string;
  src?: string;
  alt?: string;
  for?: string;
  name?: string;
  role?: string;
  tabIndex?: number;
  disabled?: boolean;
  checked?: boolean;
  hidden?: boolean;
  autofocus?: boolean;
  required?: boolean;
  readOnly?: boolean;
  draggable?: boolean;
  rows?: number;
  min?: string | number;
  max?: string | number;
  step?: string | number;
  accept?: string;
  closedby?: "any" | "closerequest" | "none";
  dataset?: Record<string, string | undefined>;
  attrs?: Record<string, string | number | boolean | undefined>;
  on?: {
    [K in keyof HTMLElementEventMap]?: (ev: HTMLElementEventMap[K]) => void;
  };
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: DomAttrs | null,
  children?: DomChild[],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);

  if (attrs) {
    if (attrs.id !== undefined) node.id = attrs.id;
    if (attrs.className !== undefined) node.className = attrs.className;
    if (attrs.text !== undefined) node.textContent = attrs.text;
    if (attrs.title !== undefined) node.title = attrs.title;
    if (attrs.role !== undefined) node.setAttribute("role", attrs.role);
    if (attrs.tabIndex !== undefined) node.tabIndex = attrs.tabIndex;
    if (attrs.for !== undefined) node.setAttribute("for", attrs.for);
    if (attrs.name !== undefined) node.setAttribute("name", attrs.name);
    if (attrs.type !== undefined) node.setAttribute("type", attrs.type);
    if (attrs.placeholder !== undefined) node.setAttribute("placeholder", attrs.placeholder);
    if (attrs.href !== undefined) node.setAttribute("href", attrs.href);
    if (attrs.src !== undefined) node.setAttribute("src", attrs.src);
    if (attrs.alt !== undefined) node.setAttribute("alt", attrs.alt);
    if (attrs.accept !== undefined) node.setAttribute("accept", attrs.accept);
    if (attrs.closedby !== undefined) node.setAttribute("closedby", attrs.closedby);
    if (attrs.rows !== undefined) node.setAttribute("rows", String(attrs.rows));
    if (attrs.min !== undefined) node.setAttribute("min", String(attrs.min));
    if (attrs.max !== undefined) node.setAttribute("max", String(attrs.max));
    if (attrs.step !== undefined) node.setAttribute("step", String(attrs.step));

    if (attrs.disabled !== undefined) {
      (node as unknown as HTMLButtonElement).disabled = attrs.disabled;
    }
    if (attrs.checked !== undefined) {
      (node as unknown as HTMLInputElement).checked = attrs.checked;
    }
    if (attrs.hidden !== undefined) {
      node.hidden = attrs.hidden;
    }
    if (attrs.autofocus) {
      node.autofocus = true;
    }
    if (attrs.required !== undefined) {
      (node as unknown as HTMLInputElement).required = attrs.required;
    }
    if (attrs.readOnly !== undefined) {
      (node as unknown as HTMLInputElement).readOnly = attrs.readOnly;
    }
    if (attrs.draggable !== undefined) {
      node.draggable = attrs.draggable;
    }
    if (attrs.value !== undefined) {
      if ("value" in node) {
        (node as unknown as HTMLInputElement).value = attrs.value;
      } else {
        node.setAttribute("value", attrs.value);
      }
    }

    if (attrs.dataset) {
      for (const [k, v] of Object.entries(attrs.dataset)) {
        if (v !== undefined) {
          node.dataset[k] = v;
        }
      }
    }

    if (attrs.attrs) {
      for (const [k, v] of Object.entries(attrs.attrs)) {
        if (v === undefined || v === false) continue;
        node.setAttribute(k, v === true ? "" : String(v));
      }
    }

    if (attrs.on) {
      for (const [eventName, handler] of Object.entries(attrs.on)) {
        if (typeof handler === "function") {
          node.addEventListener(eventName, handler as EventListener);
        }
      }
    }
  }

  if (children) {
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      if (typeof child === "string" || typeof child === "number") {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
  }

  return node;
}

export function clearChildren(node: Element): void {
  node.replaceChildren();
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** Builds a decorative crisp inline SVG icon via `createElementNS` (aria-hidden="true"). */
export function svgIcon(pathDataList: string[], size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  for (const d of pathDataList) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

export const ICONS = {
  record: ["M12 12m-6 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0"],
  pause: ["M9 6v12", "M15 6v12"],
  play: ["M7 5l12 7l-12 7z"],
  stop: ["M6 6h12v12H6z"],
  camera: [
    "M4 8h3l2-2h6l2 2h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z",
    "M12 14m-3 0a3 3 0 1 0 6 0a3 3 0 1 0 -6 0",
  ],
  sidebar: ["M3 4h18v16H3z", "M9 4v16"],
  studio: ["M4 4h16v16H4z", "M4 9h16", "M9 9v11"],
  trash: ["M4 7h16", "M9 7V4h6v3", "M6 7l1 13h10l1-13"],
  up: ["M12 19V5", "M6 11l6-6l6 6"],
  down: ["M12 5v14", "M6 13l6 6l6-6"],
  copy: ["M8 8h12v12H8z", "M4 16H3V4h12v1"],
  plus: ["M12 5v14", "M5 12h14"],
  cursor: ["M4 4l7 17l2.5-6.5L20 12z"],
  redact: ["M3 5h18v14H3z", "M7 9h10", "M7 13h6"],
  box: ["M4 5h16v14H4z"],
  arrow: ["M5 19L19 5", "M10 5h9v9"],
  undo: ["M9 14L4 9l5-5", "M4 9h11a5 5 0 0 1 0 10h-3"],
  download: ["M12 4v11", "M7 11l5 5l5-5", "M4 19h16"],
  upload: ["M12 16V5", "M7 10l5-5l5 5", "M4 19h16"],
  shield: ["M12 3l7 3v6c0 5-3.5 8-7 9c-3.5-1-7-4-7-9V6z"],
  check: ["M5 13l4 4L19 7"],
};
