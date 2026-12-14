import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

/**
 * Generates a lightweight dev-only lucide-react entry containing ONLY the icons imported by src/.
 * Prevents Vite dev preview from sending all 1,600+ lucide icons (~509 KB gzip) over mobile cellular networks.
 */
function buildDevLucideSubset(rootDir: string): string | null {
  try {
    const srcDir = path.join(rootDir, 'src');
    const esmDir = path.join(rootDir, 'node_modules/lucide-react/dist/esm');
    const mainEntry = path.join(esmDir, 'lucide-react.js');
    const iconsIndex = path.join(esmDir, 'icons/index.js');
    if (!fs.existsSync(mainEntry) || !fs.existsSync(iconsIndex)) return null;

    const usedIcons = new Set<string>();
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          const code = fs.readFileSync(full, 'utf8');
          const re = /import\s*\{([^}]+)\}\s*from\s*['"]lucide-react['"]/g;
          let m: RegExpExecArray | null;
          while ((m = re.exec(code))) {
            for (const part of m[1].split(',')) {
              const name = part.trim().replace(/\s+as\s+.*/, '');
              if (name && !name.startsWith('type ')) usedIcons.add(name);
            }
          }
        }
      }
    };
    walk(srcDir);
    if (usedIcons.size === 0) return null;

    const iconFileMap = new Map<string, string>();
    const parseExports = (filePath: string, relPrefix: string) => {
      const content = fs.readFileSync(filePath, 'utf8');
      const lineRe = /export\s*\{([^}]+)\}\s*from\s*['"]\.\/([^'"]+)['"]/g;
      let m: RegExpExecArray | null;
      while ((m = lineRe.exec(content))) {
        const target = relPrefix + m[2];
        const aliasRe = /default\s+as\s+([A-Za-z0-9_]+)/g;
        let am: RegExpExecArray | null;
        while ((am = aliasRe.exec(m[1]))) {
          if (!iconFileMap.has(am[1])) {
            iconFileMap.set(am[1], target);
          }
        }
      }
    };
    parseExports(iconsIndex, '../lucide-react/dist/esm/icons/');
    parseExports(mainEntry, '../lucide-react/dist/esm/');

    const lines: string[] = [];
    for (const icon of [...usedIcons].sort()) {
      const spec = iconFileMap.get(icon);
      if (!spec) return null;
      lines.push(`export { default as ${icon} } from '${spec}';`);
    }

    const cacheDir = path.join(rootDir, 'node_modules/.cache');
    fs.mkdirSync(cacheDir, {recursive: true});
    const nextContent = `${lines.join('\n')}\n`;
    // Hash icon list into filename so Vite never serves a stale pre-bundled lucide-react dep missing newly added icons
    let hash = 2166136261;
    for (let i = 0; i < nextContent.length; i++) {
      hash ^= nextContent.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const shortHash = (hash >>> 0).toString(36);
    const outFile = path.join(cacheDir, `see-lucide-dev-${shortHash}.js`);
    if (!fs.existsSync(outFile)) {
      const staleCutoff = Date.now() - 60 * 60 * 1000;
      for (const f of fs.readdirSync(cacheDir)) {
        if (f.startsWith('see-lucide-dev') && f.endsWith('.js')) {
          try {
            const fp = path.join(cacheDir, f);
            if (fs.statSync(fp).mtimeMs < staleCutoff) {
              fs.unlinkSync(fp);
            }
          } catch {
            // Ignore cleanup failure
          }
        }
      }
      fs.writeFileSync(outFile, nextContent, 'utf8');
    }
    return outFile;
  } catch {
    return null;
  }
}

export default defineConfig(({command}) => {
  const devLucideAlias = command === 'serve' ? buildDevLucideSubset(import.meta.dirname) : null;

  return {
    css: {
      devSourcemap: false,
    },
    optimizeDeps: {
      entries: ['index.html'],
      include: [
        'react',
        'react-dom',
        'react-dom/client',
        'react/jsx-runtime',
        'react/jsx-dev-runtime',
        ...(devLucideAlias ? [] : ['lucide-react']),
        'motion/react',
        'bidi-js',
      ],
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['og-card-v2.jpg', 'og-image.png', 'logo.png', 'logo-mark.png', 'icon.svg', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png', 'sounds/shopify-order.mp3', 'sounds/periodic-alert.mp3', 'sounds/complaint-alert.mp3', 'sounds/payment-overdue-alert.mp3'],
        manifest: {
          id: '/',
          name: 'SERVICE EXTINCTEURS EST',
          short_name: 'Extincteurs',
          description: 'Fire extinguisher maintenance operations and client tracking platform in Eastern Algeria.',
          theme_color: '#F4F5F7',
          background_color: '#F4F5F7',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          cleanupOutdatedCaches: true,
          skipWaiting: true,
          clientsClaim: true,
          globPatterns: ['**/*.{ico,png,svg,woff,woff2,mp3}'],
          globIgnores: ['assets/aistudio/**'],
          navigateFallback: null,
          runtimeCaching: [
            {
              urlPattern: ({ request }) => request.mode === 'navigate',
              handler: 'NetworkOnly',
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
      (() => {
        let resolvedOutDir = path.resolve(import.meta.dirname, 'dist');
        return {
          name: 'copy-unbundled-src-assets',
          apply: 'build' as const,
          configResolved(config: {build: {outDir: string}}) {
            resolvedOutDir = path.resolve(import.meta.dirname, config.build.outDir || 'dist');
          },
          buildStart() {
            try {
              const existingAssetsDir = path.resolve(import.meta.dirname, 'dist', 'assets');
              if (!fs.existsSync(existingAssetsDir)) return;
              const cacheDir = path.resolve(import.meta.dirname, 'node_modules', '.cache', 'see-retired-assets');
              fs.mkdirSync(cacheDir, {recursive: true});
              for (const entry of fs.readdirSync(existingAssetsDir, {withFileTypes: true})) {
                if (!entry.isFile() || !/\.(?:js|mjs|css)$/i.test(entry.name)) continue;
                const srcFile = path.join(existingAssetsDir, entry.name);
                const dstFile = path.join(cacheDir, entry.name);
                if (!fs.existsSync(dstFile)) {
                  fs.copyFileSync(srcFile, dstFile);
                }
              }
            } catch {
              // Ignore pre-build snapshot error
            }
          },
          closeBundle(error?: Error): void {
            if (error) {
              return;
            }
            const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
            const distAssets = path.resolve(resolvedOutDir, 'src/assets');
            if (fs.existsSync(resolvedOutDir) && fs.existsSync(srcAssets)) {
              fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
            }
          },
        };
      })(),
      {
        name: 'strip-crossorigin-same-origin-assets',
        apply: 'build' as const,
        enforce: 'post' as const,
        transformIndexHtml: {
          order: 'post' as const,
          handler(
            html: string,
            ctx?: {bundle?: Record<string, {type: string; source?: string | Uint8Array}>}
          ) {
            let nextHtml = html.replace(
              /(<(?:script|link)\b[^>]*?)\s+crossorigin(?:="[^"]*")?(?=[^>]*?\/assets\/)/gi,
              '$1'
            );
            const bundle = ctx?.bundle;
            if (!bundle) return nextHtml;

            for (const [key, item] of Object.entries(bundle)) {
              if (item.type !== 'asset' || !key.endsWith('.css')) continue;
              const cssText =
                typeof item.source === 'string'
                  ? item.source
                  : item.source
                  ? Buffer.from(item.source).toString('utf8')
                  : '';
              if (!cssText || /<\/style/i.test(cssText)) continue;
              const hrefPath = '/' + key.replace(/^\/+/, '');
              const escapedHref = hrefPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const linkRe = new RegExp(
                `<link\\b[^>]*rel=["']stylesheet["'][^>]*href=["']${escapedHref}["'][^>]*>`,
                'gi'
              );
              const replaced = nextHtml.replace(linkRe, () => `<style>${cssText}</style>`);
              if (replaced !== nextHtml) {
                nextHtml = replaced;
                delete bundle[key];
              }
            }
            return nextHtml;
          },
        },
        generateBundle(
          _options: unknown,
          bundle: Record<string, {type: string; code?: string}>
        ) {
          for (const item of Object.values(bundle)) {
            if (item.type === 'chunk' && typeof item.code === 'string') {
              item.code = item.code.replace(
                /([a-zA-Z_$][\w$]*)\.crossOrigin\s*=\s*(?:""|''|``)/g,
                'void 0'
              );
            }
          }
        },
      },
    ],
    build: {
      target: ['es2020', 'chrome87', 'safari14', 'firefox88'],
      cssTarget: ['chrome87', 'safari14'],
      modulePreload: {
        polyfill: false,
      },
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: [
        {find: '@', replacement: path.resolve(import.meta.dirname, '.')},
        ...(devLucideAlias ? [{find: /^lucide-react$/, replacement: devLucideAlias}] : []),
      ],
    },
    server: {
      hmr: process.env.ENABLE_HMR === 'true' && process.env.DISABLE_HMR !== 'true',
      allowedHosts: true as const,
      watch: process.env.ENABLE_HMR === 'true' && process.env.DISABLE_HMR !== 'true' ? {} : null,
    },
  };
});
