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
  '--font-sans':
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  '--font-mono':
    'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
};

function normalizeCssValue(raw: string, assetRelPrefix = '.'): string {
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

  // 5. Resolve known Tailwind theme CSS variables & spacing calcs statically so Chromium 68/53 never skips them
  for (const [k, v] of Object.entries(STATIC_VARS)) {
    val = val.split(`var(${k})`).join(v);
  }
  val = val.replace(
    /calc\(\s*0\.25rem\s*\*\s*([0-9.]+)\s*\)/g,
    (_m, factor: string) => `${formatNum(0.25 * Number(factor))}rem`
  );
  val = val.replace(
    /calc\(\s*\(([0-9.]+rem)\)\s*\/\s*2\s*\)/g,
    (_m, remVal: string) => `${formatNum(parseFloat(remVal) / 2)}rem`
  );
  val = val.replace(
    /calc\(\s*calc\(\s*1\s*\/\s*2\s*\*\s*100%\s*\)\s*\*\s*-1\s*\)/g,
    '-50%'
  );

  // 6. Ensure font and brand asset URLs inside dist/assets/*.css resolve correctly for webOS file://
  val = val.replace(/url\((["']?)(?:\.\/|\/)(fonts|brand)\//g, `url($1${assetRelPrefix}/$2/`);

  // 7. Replace 1lh with 1em for Chrome 68 compatibility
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
    } else if (prop === 'translate') {
      replaceWith([
        ['transform', 'translate3d(var(--tw-translate-x, 0), var(--tw-translate-y, 0), 0)'],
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

export function downgradeCssForChrome68(
  rawCss: string,
  options?: { assetRelPrefix?: string }
): string {
  const root = postcss.parse(rawCss);
  const assetRelPrefix = options?.assetRelPrefix || '.';

  unwrapAtRules(root);

  root.walkDecls((decl) => {
    decl.value = normalizeCssValue(decl.value, assetRelPrefix);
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

  root.walkRules((rule) => {
    if (rule.selector === '.brightness-75') {
      rule.prepend({ prop: 'filter', value: 'brightness(75%)' });
    } else if (rule.selector === '.grayscale-\\[55\\%\\]') {
      rule.prepend({ prop: 'filter', value: 'grayscale(55%)' });
    } else if (rule.selector === '.backdrop-blur-sm') {
      rule.prepend({ prop: '-webkit-backdrop-filter', value: 'blur(4px)' });
      rule.prepend({ prop: 'backdrop-filter', value: 'blur(4px)' });
    } else if (rule.selector === '.tabular-nums') {
      rule.prepend({ prop: 'font-variant-numeric', value: 'tabular-nums' });
    } else if (rule.selector === '.shadow-2xl') {
      rule.prepend({ prop: 'box-shadow', value: '0 25px 50px -12px rgba(0, 0, 0, 0.25)' });
    } else if (rule.selector === '.shadow-xl') {
      rule.prepend({
        prop: 'box-shadow',
        value: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)',
      });
    } else if (rule.selector === '.shadow-lg') {
      rule.prepend({
        prop: 'box-shadow',
        value: '0 10px 15px -3px rgba(0, 0, 0, 0.1), 0 4px 6px -4px rgba(0, 0, 0, 0.1)',
      });
    }
  });

  addFlexGapFallbacks(root);

  return root.toString();
}
