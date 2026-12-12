// Build-time HAST plugin for Astro's Sätteri Markdown processor.
// Wraps every rendered Markdown <table> in a keyboard-focusable scroll region
// so horizontally overflowing tables remain operable by keyboard (WCAG 2.1.1)
// and announced with context (ARIA11).

const HEADING_TAGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const FALLBACK_LABEL = "Data table";

function hasClass(node, className) {
  const value = node?.properties?.class ?? node?.properties?.className;
  if (Array.isArray(value)) return value.includes(className);
  if (typeof value === "string") return value.split(/\s+/).includes(className);
  return false;
}

function normalizeLabel(raw) {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  return cleaned || FALLBACK_LABEL;
}

export function createScrollableTablesHastPlugin() {
  let currentHeading = "";
  const labelCounts = new Map();

  function nextUniqueLabel(base) {
    const count = (labelCounts.get(base) ?? 0) + 1;
    labelCounts.set(base, count);
    return count === 1 ? base : `${base} (${count})`;
  }

  return {
    name: "rehype-scrollable-tables",
    before() {
      currentHeading = "";
      labelCounts.clear();
    },
    element: {
      filter: ["h1", "h2", "h3", "h4", "h5", "h6", "table"],
      visit(node, ctx) {
        if (HEADING_TAGS.has(node.tagName)) {
          const text = ctx.textContent(node).replace(/\s+/g, " ").trim();
          if (text) currentHeading = text;
          return;
        }

        if (node.tagName === "table") {
          const parent = ctx.parent(node);
          if (parent?.type === "element" && hasClass(parent, "lc-table-scroll")) {
            return;
          }

          const label = nextUniqueLabel(normalizeLabel(currentHeading));
          ctx.wrapNode(node, {
            type: "element",
            tagName: "div",
            properties: {
              class: "lc-table-scroll",
              tabindex: "0",
              role: "region",
              "aria-label": label,
            },
            children: [],
          });
        }
      },
    },
  };
}

export default function rehypeScrollableTables() {
  return {
    name: "rehype-scrollable-tables",
    hooks: {
      "astro:config:setup"({ config }) {
        const processor = config.markdown?.processor;
        if (processor?.name === "satteri" && Array.isArray(processor.options?.hastPlugins)) {
          processor.options.hastPlugins.push(createScrollableTablesHastPlugin);
        }
      },
    },
  };
}
