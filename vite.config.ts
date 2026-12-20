import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {downgradeCssForChrome68} from './scripts/webosCssCompat';

function patchViteStyleInJs(jsCode: string): string {
  const markerRe = /__vite_style__\.textContent\s*=\s*"/g;
  let cursor = 0;
  let out = '';

  while (true) {
    markerRe.lastIndex = cursor;
    const match = markerRe.exec(jsCode);
    if (!match) {
      out += jsCode.slice(cursor);
      break;
    }
    const strStart = match.index + match[0].length - 1;

    let i = strStart + 1;
    while (i < jsCode.length) {
      if (jsCode[i] === '\\') {
        i += 2;
        continue;
      }
      if (jsCode[i] === '"') {
        break;
      }
      i++;
    }

    const rawLiteral = jsCode.slice(strStart, i + 1);
    let patchedLiteral = rawLiteral;
    try {
      const originalCss = JSON.parse(rawLiteral) as string;
      const compatCss = downgradeCssForChrome68(originalCss);
      patchedLiteral = JSON.stringify(compatCss);
    } catch {
      patchedLiteral = rawLiteral;
    }

    out += jsCode.slice(cursor, strStart) + patchedLiteral;
    cursor = i + 1;
  }

  return out;
}

export default defineConfig(() => {
  return {
    base: './',
    build: {
      target: 'chrome60',
      cssTarget: 'chrome60',
      rollupOptions: {
        output: {
          format: 'iife' as const,
          inlineDynamicImports: true,
        },
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      // Converts Tailwind v4 CSS to Chromium 68+ (LG webOS 5.x) compatible CSS & rewrites index.html for file://
      {
        name: 'webos-file-protocol-bundle',
        apply: 'build' as const,
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }

          const assetsDir = path.join(distDir, 'assets');
          if (fs.existsSync(assetsDir)) {
            for (const entry of fs.readdirSync(assetsDir)) {
              const fullPath = path.join(assetsDir, entry);
              if (!fs.statSync(fullPath).isFile()) continue;
              if (entry.endsWith('.css')) {
                const rawCss = fs.readFileSync(fullPath, 'utf8');
                fs.writeFileSync(fullPath, downgradeCssForChrome68(rawCss), 'utf8');
              } else if (entry.endsWith('.js')) {
                const rawJs = fs.readFileSync(fullPath, 'utf8');
                const patchedJs = patchViteStyleInJs(rawJs);
                if (patchedJs !== rawJs) {
                  fs.writeFileSync(fullPath, patchedJs, 'utf8');
                }
              }
            }
          }

          const distHtml = path.join(distDir, 'index.html');
          if (fs.existsSync(distHtml)) {
            let html = fs.readFileSync(distHtml, 'utf8');
            const scriptMatch = html.match(/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/i);
            if (scriptMatch) {
              const srcAttr = scriptMatch[1];
              html = html.replace(scriptMatch[0], '');
              html = html.replace(
                /<div id="root"><\/div>/i,
                `<div id="root"></div>\n    <script src="${srcAttr}"></script>`
              );
            }
            html = html.replace(/\s+crossorigin(?:="[^"]*")?/gi, '');
            fs.writeFileSync(distHtml, html, 'utf8');
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
