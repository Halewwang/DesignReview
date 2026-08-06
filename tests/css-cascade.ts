type CssDeclarations = Record<string, string>;

type CssRule = {
  selectors: string[];
  declarations: Array<{ property: string; value: string; important: boolean }>;
  minWidth?: number;
  maxWidth?: number;
};

function matchingBrace(source: string, openIndex: number) {
  let depth = 0;
  for (let index = openIndex; index < source.length; index += 1) {
    if (source[index] === "{") depth += 1;
    if (source[index] === "}") depth -= 1;
    if (depth === 0) return index;
  }
  throw new Error("Unbalanced CSS block");
}

function mediaWidth(header: string) {
  const min = header.match(/min-width:\s*(\d+)px/);
  const max = header.match(/max-width:\s*(\d+)px/);
  return {
    minWidth: min ? Number(min[1]) : undefined,
    maxWidth: max ? Number(max[1]) : undefined
  };
}

function parseDeclarations(body: string) {
  return body.split(";").flatMap((entry) => {
    const colon = entry.indexOf(":");
    if (colon < 0) return [];
    const property = entry.slice(0, colon).trim();
    const rawValue = entry.slice(colon + 1).trim();
    if (!property || !rawValue) return [];
    const important = /\s*!important\s*$/.test(rawValue);
    return [{ property, value: rawValue.replace(/\s*!important\s*$/, "").trim(), important }];
  });
}

function parseRules(source: string, inherited: { minWidth?: number; maxWidth?: number } = {}): CssRule[] {
  const rules: CssRule[] = [];
  const cleanSource = source.replace(/\/\*[\s\S]*?\*\//g, "");
  let cursor = 0;
  while (cursor < cleanSource.length) {
    const openIndex = cleanSource.indexOf("{", cursor);
    if (openIndex < 0) break;
    const header = cleanSource.slice(cursor, openIndex).trim();
    const closeIndex = matchingBrace(cleanSource, openIndex);
    const body = cleanSource.slice(openIndex + 1, closeIndex);
    if (header.startsWith("@media")) {
      const widths = mediaWidth(header);
      rules.push(...parseRules(body, {
        minWidth: widths.minWidth ?? inherited.minWidth,
        maxWidth: widths.maxWidth ?? inherited.maxWidth
      }));
    } else if (!header.startsWith("@")) {
      rules.push({
        selectors: header.split(",").map((selector) => selector.trim()),
        declarations: parseDeclarations(body),
        ...inherited
      });
    }
    cursor = closeIndex + 1;
  }
  return rules;
}

export function resolveCssDeclarations(source: string, selector: string, viewportWidth: number): CssDeclarations {
  const resolved: Record<string, { value: string; important: boolean }> = {};
  for (const rule of parseRules(source)) {
    if (!rule.selectors.includes(selector)) continue;
    if (rule.minWidth !== undefined && viewportWidth < rule.minWidth) continue;
    if (rule.maxWidth !== undefined && viewportWidth > rule.maxWidth) continue;
    for (const declaration of rule.declarations) {
      const current = resolved[declaration.property];
      if (current?.important && !declaration.important) continue;
      resolved[declaration.property] = { value: declaration.value, important: declaration.important };
    }
  }
  return Object.fromEntries(Object.entries(resolved).map(([property, declaration]) => [property, declaration.value]));
}

export function resolveCssValue(source: string, value: string, viewportWidth: number): string {
  const variables = resolveCssDeclarations(source, ":root", viewportWidth);
  let resolved = value;
  for (let count = 0; count < 8; count += 1) {
    const next = resolved.replace(/var\((--[^),\s]+)(?:,[^)]+)?\)/g, (match, name) => variables[name] ?? match);
    if (next === resolved) return resolved;
    resolved = next;
  }
  return resolved;
}
