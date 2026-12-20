import postcss, { type AtRule, type ChildNode, type Declaration, type Root, type Rule } from 'postcss';

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function formatAlpha(a: number): string {
  const clamped = Math.max(0, Math.min(1, a));
  return String(Number(clamped.toFixed(4)));
}

function formatNum(n: number): string {
  return String(Number(n.toFixed(4)));
}

function oklabToSrgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const rLin = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const gLin = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bLin = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;

  const gamma = (c: number) =>
    c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(Math.max(0, c), 1 / 2.4) - 0.055;

  return [clampByte(gamma(rLin) * 255), clampByte(gamma(gLin) * 255), clampByte(gamma(bLin) * 255)];
}

function parseColorToken(token: string): [number, number, number, number] | null {
  const t = token.trim().toLowerCase();
  if (t === 'var(--color-black)' || t === 'black') return [0, 0, 0, 1];
  if (t === 'var(--color-white)' || t === 'white') return [255, 255, 255, 1];
  if (t === 'transparent') return [0, 0, 0, 0];

  const hex = t.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    const h = hex[1];
    if (h.length === 3 || h.length === 4) {
      const r = parseInt(h[0] + h[0], 16);
      const g = parseInt(h[1] + h[1], 16);
      const b = parseInt(h[2] + h[2], 16);
      const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
      return [r, g, b, a];
    }
    if (h.length === 6 || h.length === 8) {
      const r = parseInt(h.slice(0, 2), 16);
      const g = parseInt(h.slice(2, 4), 16);
      const b = parseInt(h.slice(4, 6), 16);
      const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
      return [r, g, b, a];
    }
  }
  return null;
}

function splitTopLevelWhitespace(val: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = 0; i < val.length; i++) {
    const ch = val[i];
    if (ch === '(' || ch === '[') {
      depth++;
      current += ch;
    } else if (ch === ')' || ch === ']') {
      depth = Math.max(0, depth - 1);
      current += ch;
    } else if (/\s/.test(ch) && depth === 0) {
      if (current) {
        out.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) out.push(current);
  return out;
}

const STATIC_VARS: Record<string, string> = {
  '--spacing': '0.25rem',
  '--color-black': '#000',
  '--color-white': '#fff',
  '--container-md': '28rem',
  '--container-lg': '32rem',
  '--container-xl': '36rem',
  '--container-3xl': '48rem',
  '--container-5xl': '64rem',
  '--text-xs': '0.75rem',
  '--text-xs--line-height': '1.3333',
  '--text-sm': '0.875rem',
  '--text-sm--line-height': '1.4286',
  '--text-base': '1rem',
  '--text-base--line-height': '1.5',
  '--text-lg': '1.125rem',
  '--text-lg--line-height': '1.5556',
  '--text-xl': '1.25rem',
  '--text-xl--line-height': '1.4',
  '--text-2xl': '1.5rem',
  '--text-2xl--line-height': '1.3333',
  '--text-3xl': '1.875rem',
  '--text-3xl--line-height': '1.2',
  '--font-weight-normal': '400',
  '--font-weight-medium': '500',
  '--font-weight-semibold': '600',
  '--font-weight-bold': '700',
  '--tracking-tight': '-0.025em',
  '--tracking-wide': '0.025em',
  '--tracking-wider': '0.05em',
  '--leading-snug': '1.375',
  '--leading-relaxed': '1.625',
  '--radius-lg': '0.5rem',
  '--radius-xl': '0.75rem',
  '--radius-2xl': '1rem',
  '--animate-spin': 'spin 1s linear infinite',
  '--blur-sm': '8px',
  '--default-transition-duration': '0.15s',
  '--default-transition-timing-function': 'cubic-bezier(0.4, 0, 0.2, 1)',
  '--default-font-family':
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  '--default-mono-font-family':
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  '--font-sans':
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  '--font-mono':
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
};

/**
 * Resolves any `var(--name)` or `var(--name, fallback)` with nested parentheses handled safely.
 */
function unwrapVarFunctions(input: string, varMap: Record<string, string>): string {
  let out = input;
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    let result = '';
    let i = 0;
    while (i < out.length) {
      if (out.slice(i, i + 4) === 'var(') {
        let depth = 1;
        let j = i + 4;
        let commaIdx = -1;
        while (j < out.length && depth > 0) {
          const ch = out[j];
          if (ch === '(') depth++;
          else if (ch === ')') depth--;
          else if (ch === ',' && depth === 1 && commaIdx === -1) commaIdx = j;
          j++;
        }
        if (depth === 0) {
          const inner = out.slice(i + 4, j - 1);
          const name = (commaIdx === -1 ? inner : out.slice(i + 4, commaIdx)).trim();
          const fallback = commaIdx === -1 ? undefined : out.slice(commaIdx + 1, j - 1).trim();

          if (Object.prototype.hasOwnProperty.call(varMap, name)) {
            result += varMap[name];
            changed = true;
            i = j;
            continue;
          }
          if (fallback !== undefined) {
            result += fallback;
            changed = true;
            i = j;
            continue;
          }
        }
      }
      result += out[i];
      i++;
    }
    out = result;
    if (!changed) break;
  }
  return out;
}

function normalizeCssValue(
  raw: string,
  assetRelPrefix = '.',
  varMap: Record<string, string> = STATIC_VARS
): string {
  let val = raw;

  // 1. Convert color-mix(...) BEFORE stripping "in oklab"
  val = val.replace(
    /color-mix\(\s*in\s+oklab\s*,\s*([^,]+?)\s+([0-9.]+)%\s*,\s*transparent\s*\)/gi,
    (_m, colorExpr: string, pctStr: string) => {
      const expr = colorExpr.trim().toLowerCase();
      const pct = Number(pctStr) / 100;
      if (!Number.isFinite(pct)) return _m;
      if (expr === 'currentcolor') {
        return 'currentColor';
      }
      const parsed = parseColorToken(colorExpr);
      if (!parsed) return _m;
      const [r, g, b, a] = parsed;
      return `rgba(${r}, ${g}, ${b}, ${formatAlpha(a * pct)})`;
    }
  );

  // 2. Strip "in oklab" / "in oklch" / "in srgb" / "in hsl" color interpolation spaces
  val = val.replace(/\s+in\s+(?:oklab|oklch|srgb|srgb-linear|hsl|hwb|lab|lch)\b/gi, '');

  // 3. Convert oklab(L a b [/ alpha]) -> rgba(...)
  val = val.replace(
    /oklab\(\s*([+-]?[0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?%?)\s+([+-]?[0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?)\s+([+-]?[0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?)(?:\s*\/\s*([+-]?[0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?%?))?\s*\)/gi,
    (_m, lStr: string, aStr: string, bStr: string, alphaStr?: string) => {
      const L = lStr.endsWith('%') ? parseFloat(lStr) / 100 : parseFloat(lStr);
      const a = parseFloat(aStr);
      const b = parseFloat(bStr);
      let alpha = 1;
      if (alphaStr !== undefined) {
        alpha = alphaStr.endsWith('%') ? parseFloat(alphaStr) / 100 : parseFloat(alphaStr);
      }
      const [r, g, bl] = oklabToSrgb(L, a, b);
      if (alpha >= 0.9999) {
        return `rgb(${r}, ${g}, ${bl})`;
      }
      return `rgba(${r}, ${g}, ${bl}, ${formatAlpha(alpha)})`;
    }
  );

  // 4. Convert 4-digit (#rgba) and 8-digit (#rrggbbaa) hex colors to rgba()
  val = val.replace(/#([0-9a-f]{4}|[0-9a-f]{8})\b/gi, (_m, h: string) => {
    const parsed = parseColorToken(`#${h}`);
    if (!parsed) return _m;
    const [r, g, b, a] = parsed;
    return `rgba(${r}, ${g}, ${b}, ${formatAlpha(a)})`;
  });

  // 5. Resolve known CSS vars (theme tokens, --zen-*, fallback defaults) statically
  val = unwrapVarFunctions(val, varMap);

  // 6. Collapse static Tailwind v4 arithmetic calcs (handling both 0.25rem and Vite-minified .25rem)
  val = val.replace(
    /(^|[^\d.])0?\.25rem\s*\*\s*([0-9.]+)(?=\s*[*\/+\-)])/g,
    (_m, prefix: string, factor: string) => `${prefix}${formatNum(0.25 * Number(factor))}rem`
  );
  val = val.replace(
    /calc\(\s*([0-9.]+(?:rem|px|em))\s*\)/g,
    (_m, unitVal: string) => unitVal
  );
  val = val.replace(
    /calc\(\s*\(([0-9.]+rem)\)\s*\/\s*2\s*\)/g,
    (_m, remVal: string) => `${formatNum(parseFloat(remVal) / 2)}rem`
  );
  val = val.replace(
    /calc\(\s*calc\(\s*1\s*\/\s*2\s*\*\s*100%\s*\)\s*\*\s*-1\s*\)/g,
    '-50%'
  );

  // 7. Ensure font and brand asset URLs inside dist/assets/*.css resolve correctly for webOS file://
  val = val.replace(/url\((["']?)(?:\.\/|\/)(fonts|brand)\//g, `url($1${assetRelPrefix}/$2/`);

  // 8. Replace 1lh with 1em for Chrome 68 compatibility
  val = val.replace(/\b1lh\b/g, '1em');

  return val;
}

function splitTopLevelCommas(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      const part = selector.slice(start, i).trim();
      if (part) parts.push(part);
      start = i + 1;
    }
  }
  const tail = selector.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function downgradeSelector(rawSelector: string): string | null {
  const parts = splitTopLevelCommas(rawSelector);
  const out: string[] = [];

  for (let s of parts) {
    if (
      s.includes(':-moz-') ||
      s.includes('::backdrop') ||
      s.includes('::file-selector-button') ||
      s.includes(':focus-visible')
    ) {
      continue;
    }
    if (s === ':host') {
      continue;
    }

    s = s.replace(
      /button,\s*input:where\(\[type="button"\],\s*\[type="reset"\],\s*\[type="submit"\]\)/g,
      'button, input[type="button"], input[type="reset"], input[type="submit"]'
    );
    s = s.replace(
      /input:where\(\[type="button"\],\s*\[type="reset"\],\s*\[type="submit"\]\)/g,
      'input[type="button"], input[type="reset"], input[type="submit"]'
    );
    s = s.replace(/\[hidden\]:where\(:not\(\[hidden="until-found"\]\)\)/g, '[hidden]');
    s = s.replace(
      /:where\(select:is\(\[multiple\],\s*\[size\]\)\)\s*optgroup\s*option/g,
      'select[multiple] optgroup option, select[size] optgroup option'
    );
    s = s.replace(
      /:where\(select:is\(\[multiple\],\s*\[size\]\)\)\s*optgroup/g,
      'select[multiple] optgroup, select[size] optgroup'
    );
    s = s.replace(/:where\(([^()]+)\)/g, '$1');
    s = s.replace(/:is\(([^()]+)\)/g, '$1');

    let prev = '';
    while (prev !== s && s.includes(':where(')) {
      prev = s;
      s = s.replace(/:where\(([^()]*\([^()]*\)[^()]*)\)/g, '$1');
    }

    if (s.includes(':where(') || s.includes(':is(')) {
      continue;
    }

    out.push(s);
  }

  return out.length > 0 ? out.join(', ') : null;
}

function expandLogicalDeclarations(rule: Rule): void {
  const toProcess = [...rule.nodes] as Declaration[];
  for (const node of toProcess) {
    if (node.type !== 'decl') continue;
    const prop = node.prop.toLowerCase();
    const val = node.value;

    const replaceWith = (pairs: Array<[string, string]>) => {
      for (const [p, v] of pairs) {
        node.cloneBefore({ prop: p, value: v, important: node.important });
      }
      node.remove();
    };

    if (prop === 'inset') {
      const parts = splitTopLevelWhitespace(val);
      if (parts.length === 1) {
        replaceWith([
          ['top', parts[0]],
          ['right', parts[0]],
          ['bottom', parts[0]],
          ['left', parts[0]],
        ]);
      } else if (parts.length === 2) {
        replaceWith([
          ['top', parts[0]],
          ['right', parts[1]],
          ['bottom', parts[0]],
          ['left', parts[1]],
        ]);
      } else if (parts.length === 3) {
        replaceWith([
          ['top', parts[0]],
          ['right', parts[1]],
          ['bottom', parts[2]],
          ['left', parts[1]],
        ]);
      } else {
        replaceWith([
          ['top', parts[0]],
          ['right', parts[1]],
          ['bottom', parts[2]],
          ['left', parts[3] ?? parts[1]],
        ]);
      }
    } else if (prop === 'inset-inline') {
      const parts = splitTopLevelWhitespace(val);
      replaceWith([
        ['left', parts[0]],
        ['right', parts[1] ?? parts[0]],
      ]);
    } else if (prop === 'inset-block') {
      const parts = splitTopLevelWhitespace(val);
      replaceWith([
        ['top', parts[0]],
        ['bottom', parts[1] ?? parts[0]],
      ]);
    } else if (prop === 'padding-inline') {
      const parts = splitTopLevelWhitespace(val);
      replaceWith([
        ['padding-left', parts[0]],
        ['padding-right', parts[1] ?? parts[0]],
      ]);
    } else if (prop === 'padding-inline-start') {
      replaceWith([['padding-left', val]]);
    } else if (prop === 'padding-inline-end') {
      replaceWith([['padding-right', val]]);
    } else if (prop === 'padding-block') {
      const parts = splitTopLevelWhitespace(val);
      replaceWith([
        ['padding-top', parts[0]],
        ['padding-bottom', parts[1] ?? parts[0]],
      ]);
    } else if (prop === 'padding-block-start') {
      replaceWith([['padding-top', val]]);
    } else if (prop === 'padding-block-end') {
      replaceWith([['padding-bottom', val]]);
    } else if (prop === 'margin-inline') {
      const parts = splitTopLevelWhitespace(val);
      replaceWith([
        ['margin-left', parts[0]],
        ['margin-right', parts[1] ?? parts[0]],
      ]);
    } else if (prop === 'margin-inline-start') {
      replaceWith([['margin-left', val]]);
    } else if (prop === 'margin-inline-end') {
      replaceWith([['margin-right', val]]);
    } else if (prop === 'margin-block') {
      const parts = splitTopLevelWhitespace(val);
      replaceWith([
        ['margin-top', parts[0]],
        ['margin-bottom', parts[1] ?? parts[0]],
      ]);
    } else if (prop === 'margin-block-start') {
      replaceWith([['margin-top', val]]);
    } else if (prop === 'margin-block-end') {
      replaceWith([['margin-bottom', val]]);
    } else if (prop === 'appearance') {
      replaceWith([
        ['-webkit-appearance', val],
        ['appearance', val],
      ]);
    } else if (prop === 'border-style' && val.trim() === 'var(--tw-border-style)') {
      node.value = 'solid';
    } else if (prop === 'border-top-style' && val.trim() === 'var(--tw-border-style)') {
      node.value = 'solid';
    } else if (prop === 'border-right-style' && val.trim() === 'var(--tw-border-style)') {
      node.value = 'solid';
    } else if (prop === 'border-bottom-style' && val.trim() === 'var(--tw-border-style)') {
      node.value = 'solid';
    } else if (prop === 'border-left-style' && val.trim() === 'var(--tw-border-style)') {
      node.value = 'solid';
    } else if (prop === 'transition-property') {
      const cleaned = val
        .split(',')
        .map((p) => p.trim())
        .filter(
          (p) =>
            p &&
            !p.startsWith('--tw-') &&
            p !== 'translate' &&
            p !== 'scale' &&
            p !== 'rotate'
        );
      if (cleaned.length > 0) {
        node.value = cleaned.join(', ');
      }
    } else if (
      (prop === 'font-feature-settings' || prop === 'font-variation-settings') &&
      val.trim() === 'normal'
    ) {
      node.remove();
    }
  }
}

function addFlexGapFallbacks(root: Root): void {
  const processRules = (container: Root | AtRule) => {
    const nodes = container.nodes ?? [];
    const rules = nodes.filter((n): n is Rule => n.type === 'rule');
    for (const rule of rules) {
      const gapDecl = rule.nodes.find(
        (n): n is Declaration => n.type === 'decl' && n.prop.toLowerCase() === 'gap'
      );
      if (!gapDecl) continue;

      const sel = rule.selector.trim();
      if (!sel.startsWith('.')) continue;

      const gapVal = gapDecl.value;
      gapDecl.cloneBefore({ prop: 'grid-gap', value: gapVal, important: gapDecl.important });
      const halfVal = gapVal.endsWith('rem')
        ? `${formatNum(parseFloat(gapVal) / 2)}rem`
        : `calc((${gapVal}) / 2)`;

      const rowFallback = postcss.rule({
        selector: `${sel}.flex:not(.flex-col) > :not([hidden]) ~ :not([hidden]), ${sel}.inline-flex:not(.flex-col) > :not([hidden]) ~ :not([hidden])`,
      });
      rowFallback.append({ prop: 'margin-left', value: gapVal });

      const colFallback = postcss.rule({
        selector: `${sel}.flex.flex-col > :not([hidden]) ~ :not([hidden]), ${sel}.inline-flex.flex-col > :not([hidden]) ~ :not([hidden])`,
      });
      colFallback.append({ prop: 'margin-top', value: gapVal });

      const wrapFallback = postcss.rule({
        selector: `${sel}.flex.flex-wrap > :not([hidden])`,
      });
      wrapFallback.append({ prop: 'margin-top', value: halfVal });
      wrapFallback.append({ prop: 'margin-bottom', value: halfVal });

      rule.after(wrapFallback);
      rule.after(colFallback);
      rule.after(rowFallback);
    }

    for (const node of nodes) {
      if (node.type === 'atrule' && node.name === 'media' && node.nodes) {
        processRules(node);
      }
    }
  };

  processRules(root);
}

function unwrapAtRules(root: Root): void {
  let changed = true;
  while (changed) {
    changed = false;
    root.walkAtRules((atRule) => {
      const name = atRule.name.toLowerCase();
      if (name === 'layer') {
        if (atRule.nodes && atRule.nodes.length > 0) {
          const cloned = atRule.nodes.map((n) => n.clone());
          atRule.replaceWith(...cloned);
        } else {
          atRule.remove();
        }
        changed = true;
        return false;
      }
      if (name === 'property') {
        atRule.remove();
        changed = true;
        return false;
      }
      if (name === 'supports') {
        if (
          atRule.params.includes('-webkit-hyphens') ||
          atRule.params.includes('color-mix') ||
          atRule.params.includes('-webkit-appearance')
        ) {
          if (atRule.nodes && atRule.nodes.length > 0) {
            const cloned = atRule.nodes.map((n) => n.clone());
            atRule.replaceWith(...cloned);
          } else {
            atRule.remove();
          }
          changed = true;
          return false;
        }
      }
      return undefined;
    });
  }
}

function expandFontFaceWeightRanges(root: Root): void {
  const fontRules: AtRule[] = [];
  root.walkAtRules('font-face', (atRule) => {
    fontRules.push(atRule);
  });

  for (const atRule of fontRules) {
    const weightDecl = (atRule.nodes ?? []).find(
      (n): n is Declaration => n.type === 'decl' && n.prop.toLowerCase() === 'font-weight'
    );
    if (!weightDecl) continue;

    const rangeMatch = weightDecl.value.trim().match(/^(\d+)\s+(\d+)$/);
    if (!rangeMatch) continue;

    const minW = Number(rangeMatch[1]);
    const maxW = Number(rangeMatch[2]);
    const discreteWeights = [300, 400, 500, 600, 700, 800].filter((w) => w >= minW && w <= maxW);
    if (discreteWeights.length <= 1) {
      weightDecl.value = String(minW);
      continue;
    }

    const replacements = discreteWeights.map((w) => {
      const cloned = atRule.clone();
      cloned.walkDecls('font-weight', (d) => {
        d.value = String(w);
      });
      return cloned;
    });
    atRule.replaceWith(...replacements);
  }
}

function collectRootVariables(root: Root): Record<string, string> {
  const vars: Record<string, string> = { ...STATIC_VARS };
  root.walkRules((rule) => {
    const sel = rule.selector.trim();
    if (sel === ':root' || sel === ':root, :host') {
      rule.walkDecls((decl) => {
        if (decl.prop.startsWith('--') && !decl.prop.startsWith('--tw-')) {
          let v = decl.value.trim();
          const divMatch = v.match(/^calc\(\s*([0-9.]+)\s*\/\s*([0-9.]+)\s*\)$/);
          if (divMatch) {
            v = formatNum(Number(divMatch[1]) / Number(divMatch[2]));
          }
          vars[decl.prop] = v;
        }
      });
    }
  });
  return vars;
}

function flattenTailwindUtilities(root: Root): void {
  const directions = new Map<string, string>();
  const fromStops = new Map<string, { selector: string; color: string; isPseudo: boolean }>();
  const viaStops = new Map<string, { selector: string; color: string; isPseudo: boolean }>();
  const toStops = new Map<string, { selector: string; color: string; isPseudo: boolean }>();

  const translateX = new Map<string, string>();
  const translateY = new Map<string, string>();

  const brightnessRules = new Map<string, string>();
  const grayscaleRules = new Map<string, string>();
  const blurRules = new Map<string, string>();

  let gradientAnchor: Rule | null = null;
  let filterAnchor: Rule | null = null;
  let translateAnchor: Rule | null = null;
  let spaceYAnchor: Rule | null = null;

  const rulesToProcess: Rule[] = [];
  root.walkRules((rule) => {
    rulesToProcess.push(rule);
  });

  for (const rule of rulesToProcess) {
    const sel = rule.selector.trim();
    const decls = (rule.nodes ?? []).filter((n): n is Declaration => n.type === 'decl');

    // Collect gradient pieces and strip old CSS variable indirection rules
    const gradPosDecl = decls.find((d) => d.prop === '--tw-gradient-position');
    const gradFromDecl = decls.find((d) => d.prop === '--tw-gradient-from');
    const gradViaDecl = decls.find((d) => d.prop === '--tw-gradient-via');
    const gradToDecl = decls.find((d) => d.prop === '--tw-gradient-to');

    if (gradPosDecl && sel.startsWith('.')) {
      directions.set(sel, gradPosDecl.value.trim());
      if (!gradientAnchor) gradientAnchor = rule;
      else rule.remove();
      continue;
    }
    if (gradFromDecl && sel.startsWith('.')) {
      fromStops.set(sel, {
        selector: sel,
        color: gradFromDecl.value.trim(),
        isPseudo: sel.includes(':hover') || sel.includes(':focus') || sel.includes(':active'),
      });
      if (!gradientAnchor) gradientAnchor = rule;
      else rule.remove();
      continue;
    }
    if (gradViaDecl && sel.startsWith('.')) {
      viaStops.set(sel, {
        selector: sel,
        color: gradViaDecl.value.trim(),
        isPseudo: sel.includes(':hover') || sel.includes(':focus') || sel.includes(':active'),
      });
      if (!gradientAnchor) gradientAnchor = rule;
      else rule.remove();
      continue;
    }
    if (gradToDecl && sel.startsWith('.')) {
      toStops.set(sel, {
        selector: sel,
        color: gradToDecl.value.trim(),
        isPseudo: sel.includes(':hover') || sel.includes(':focus') || sel.includes(':active'),
      });
      if (!gradientAnchor) gradientAnchor = rule;
      else rule.remove();
      continue;
    }

    // Shadows -> static box-shadow only
    const twShadowDecl = decls.find((d) => d.prop === '--tw-shadow');
    if (twShadowDecl) {
      const staticShadow = twShadowDecl.value.trim();
      const hasImportant = decls.some((d) => d.prop === 'box-shadow' && d.important) || twShadowDecl.important;
      rule.removeAll();
      rule.append({ prop: 'box-shadow', value: staticShadow, important: hasImportant });
      continue;
    }

    // Transforms -> static translate3d (remove empty .transform chain)
    const txDecl = decls.find((d) => d.prop === '--tw-translate-x');
    const tyDecl = decls.find((d) => d.prop === '--tw-translate-y');
    if ((txDecl || tyDecl) && sel.startsWith('.')) {
      if (txDecl) translateX.set(sel, txDecl.value.trim());
      if (tyDecl) translateY.set(sel, tyDecl.value.trim());
      const xVal = txDecl ? txDecl.value.trim() : '0';
      const yVal = tyDecl ? tyDecl.value.trim() : '0';
      rule.removeAll();
      rule.append({ prop: 'transform', value: `translate3d(${xVal}, ${yVal}, 0)` });
      if (!translateAnchor) translateAnchor = rule;
      continue;
    }
    if (sel === '.transform' && decls.some((d) => d.value.includes('--tw-rotate-x'))) {
      rule.remove();
      continue;
    }

    // Filters -> static filter + combined filter support
    const brDecl = decls.find((d) => d.prop === '--tw-brightness');
    const gsDecl = decls.find((d) => d.prop === '--tw-grayscale');
    const blDecl = decls.find((d) => d.prop === '--tw-blur');
    if ((brDecl || gsDecl || blDecl) && sel.startsWith('.')) {
      const parts: string[] = [];
      if (blDecl) {
        blurRules.set(sel, blDecl.value.trim());
        parts.push(blDecl.value.trim());
      }
      if (gsDecl) {
        grayscaleRules.set(sel, gsDecl.value.trim());
        parts.push(gsDecl.value.trim());
      }
      if (brDecl) {
        brightnessRules.set(sel, brDecl.value.trim());
        parts.push(brDecl.value.trim());
      }
      rule.removeAll();
      rule.append({ prop: 'filter', value: parts.join(' ') });
      filterAnchor = rule;
      continue;
    }
    if (sel === '.filter' && decls.some((d) => d.value.includes('--tw-blur'))) {
      rule.remove();
      continue;
    }

    // Backdrop filter -> static -webkit-backdrop-filter + backdrop-filter
    const bdBlurDecl = decls.find((d) => d.prop === '--tw-backdrop-blur');
    if (bdBlurDecl) {
      const blurVal = bdBlurDecl.value.trim();
      rule.removeAll();
      rule.append({ prop: '-webkit-backdrop-filter', value: blurVal });
      rule.append({ prop: 'backdrop-filter', value: blurVal });
      continue;
    }
    if (sel === '.backdrop-filter' && decls.some((d) => d.value.includes('--tw-backdrop-blur'))) {
      rule.remove();
      continue;
    }

    // Tabular nums -> direct font-variant-numeric
    if (decls.some((d) => d.prop === '--tw-numeric-spacing')) {
      rule.removeAll();
      rule.append({ prop: 'font-variant-numeric', value: 'tabular-nums' });
      continue;
    }

    // space-y / space-x -> resolve reverse: 0 statically
    if (decls.some((d) => d.prop === '--tw-space-y-reverse')) {
      const mbDecl = decls.find((d) => d.prop === 'margin-bottom');
      const amtMatch = mbDecl?.value.match(/calc\(\s*([0-9.]+(?:rem|px|em))\s*\*/);
      if (amtMatch) {
        rule.removeAll();
        rule.append({ prop: 'margin-top', value: '0' });
        rule.append({ prop: 'margin-bottom', value: amtMatch[1] });
      }
      if (!spaceYAnchor) spaceYAnchor = rule;
      continue;
    }
    if (decls.some((d) => d.prop === '--tw-space-x-reverse')) {
      const mrDecl = decls.find((d) => d.prop === 'margin-right');
      const amtMatch = mrDecl?.value.match(/calc\(\s*([0-9.]+(?:rem|px|em))\s*\*/);
      if (amtMatch) {
        rule.removeAll();
        rule.append({ prop: 'margin-left', value: '0' });
        rule.append({ prop: 'margin-right', value: amtMatch[1] });
      }
      continue;
    }

    // divide-y -> resolve reverse: 0 statically
    if (decls.some((d) => d.prop === '--tw-divide-y-reverse')) {
      rule.removeAll();
      rule.append({ prop: 'border-top-style', value: 'solid' });
      rule.append({ prop: 'border-bottom-style', value: 'solid' });
      rule.append({ prop: 'border-top-width', value: '0' });
      rule.append({ prop: 'border-bottom-width', value: '1px' });
      continue;
    }

    // Strip leftover --tw-* variable assignments on remaining rules (.font-bold, .leading-*, .duration-*, *, :before, :after)
    for (const d of decls) {
      if (d.prop.startsWith('--tw-')) {
        d.remove();
      }
    }

    // Remove global reset blocks that only held --tw-* defaults
    if ((rule.nodes ?? []).length === 0) {
      rule.remove();
    }
  }

  // Emit static gradient combination rules replacing Tailwind v4 --tw-gradient-stops chains
  if (gradientAnchor && directions.size > 0) {
    const newGradRules: Rule[] = [];

    // 1. Direction + from (fallback if no to-* given)
    for (const [dirSel, dirVal] of directions.entries()) {
      for (const from of fromStops.values()) {
        const r = postcss.rule({ selector: `${dirSel}${from.selector}` });
        r.append({ prop: 'background-image', value: `linear-gradient(${dirVal}, ${from.color}, transparent)` });
        newGradRules.push(r);
      }
    }

    // 2. Direction + from + to (non-pseudo first, pseudo hover/focus last)
    const sortedFroms = [...fromStops.values()].sort((a, b) => Number(a.isPseudo) - Number(b.isPseudo));
    const sortedTos = [...toStops.values()].sort((a, b) => Number(a.isPseudo) - Number(b.isPseudo));

    for (const [dirSel, dirVal] of directions.entries()) {
      for (const from of sortedFroms) {
        for (const to of sortedTos) {
          const r = postcss.rule({ selector: `${dirSel}${from.selector}${to.selector}` });
          r.append({ prop: 'background-image', value: `linear-gradient(${dirVal}, ${from.color}, ${to.color})` });
          newGradRules.push(r);
        }
      }
    }

    // 3. Direction + from + via + to (higher specificity (0,4,0), placed after 2-stop rules)
    for (const [dirSel, dirVal] of directions.entries()) {
      for (const from of sortedFroms) {
        for (const via of viaStops.values()) {
          for (const to of sortedTos) {
            const r = postcss.rule({
              selector: `${dirSel}${from.selector}${via.selector}${to.selector}`,
            });
            r.append({
              prop: 'background-image',
              value: `linear-gradient(${dirVal}, ${from.color}, ${via.color}, ${to.color})`,
            });
            newGradRules.push(r);
          }
        }
      }
    }

    if (newGradRules.length > 0) {
      gradientAnchor.replaceWith(...newGradRules);
    } else {
      gradientAnchor.remove();
    }
  }

  // Emit combined translateX + translateY rules if both classes are ever combined
  if (translateAnchor && translateX.size > 0 && translateY.size > 0) {
    const comboNodes: Rule[] = [];
    for (const [xSel, xVal] of translateX.entries()) {
      for (const [ySel, yVal] of translateY.entries()) {
        const r = postcss.rule({ selector: `${xSel}${ySel}` });
        r.append({ prop: 'transform', value: `translate3d(${xVal}, ${yVal}, 0)` });
        comboNodes.push(r);
      }
    }
    translateAnchor.after(comboNodes);
  }

  // Emit combined filter rules (e.g. .grayscale-[55%].brightness-75)
  if (filterAnchor && grayscaleRules.size > 0 && brightnessRules.size > 0) {
    const comboFilters: Rule[] = [];
    for (const [gSel, gVal] of grayscaleRules.entries()) {
      for (const [bSel, bVal] of brightnessRules.entries()) {
        const r = postcss.rule({ selector: `${gSel}${bSel}` });
        r.append({ prop: 'filter', value: `${gVal} ${bVal}` });
        comboFilters.push(r);
      }
    }
    filterAnchor.after(comboFilters);
  }

  // Ensure .leading-* overrides .text-* line-height in document cascade
  const leadingRules: Rule[] = [];
  let lastTextRule: Rule | null = null;
  root.walkRules((r) => {
    if (r.parent !== root) return;
    if (/^\.text-(xs|sm|base|lg|xl|2xl|3xl)$/.test(r.selector.trim())) {
      lastTextRule = r;
    } else if (/^\.leading-/.test(r.selector.trim())) {
      leadingRules.push(r);
    }
  });
  if (lastTextRule && leadingRules.length > 0) {
    for (const lr of leadingRules) {
      lr.remove();
      (lastTextRule as Rule).after(lr);
      lastTextRule = lr;
    }
  }
}

function deduplicateRulesAndCleanEmpty(root: Root): void {
  const seenExact = new Set<string>();
  const toRemove: ChildNode[] = [];

  root.walkRules((rule) => {
    const sel = rule.selector.trim();
    // Remove Tailwind's built-in `:root` token dump now that all vars are statically inlined
    if (sel === ':root' || sel === ':root, :host') {
      toRemove.push(rule);
      return;
    }
    const decls = (rule.nodes ?? []).filter((n): n is Declaration => n.type === 'decl');
    if (decls.length === 0) {
      toRemove.push(rule);
      return;
    }
    const parentKey = rule.parent?.type === 'atrule' ? `@${(rule.parent as AtRule).name} ${(rule.parent as AtRule).params}` : 'root';
    const sig = `${parentKey}|${sel}|${decls.map((d) => `${d.prop}:${d.value}${d.important ? '!important' : ''}`).join(';')}`;
    if (seenExact.has(sig)) {
      toRemove.push(rule);
      return;
    }
    seenExact.add(sig);
  });

  for (const n of toRemove) {
    n.remove();
  }
}

export function downgradeCssForChrome68(
  rawCss: string,
  options?: { assetRelPrefix?: string }
): string {
  const root = postcss.parse(rawCss);
  const assetRelPrefix = options?.assetRelPrefix || '.';

  unwrapAtRules(root);
  expandFontFaceWeightRanges(root);

  const rootVars = collectRootVariables(root);

  root.walkDecls((decl) => {
    if (decl.prop.startsWith('--')) return;
    decl.value = normalizeCssValue(decl.value, assetRelPrefix, rootVars);
  });

  // Also normalize values inside --tw-shadow / --tw-gradient-* before flattening them
  root.walkDecls((decl) => {
    if (!decl.prop.startsWith('--tw-')) return;
    decl.value = normalizeCssValue(decl.value, assetRelPrefix, rootVars);
  });

  const nodesToInspect: ChildNode[] = [];
  root.walkRules((rule) => {
    nodesToInspect.push(rule);
  });

  for (const node of nodesToInspect) {
    if (node.type !== 'rule') continue;
    const nextSel = downgradeSelector(node.selector);
    if (!nextSel) {
      node.remove();
      continue;
    }
    node.selector = nextSel;
    expandLogicalDeclarations(node);
  }

  flattenTailwindUtilities(root);
  addFlexGapFallbacks(root);
  deduplicateRulesAndCleanEmpty(root);

  return root.toString();
}
