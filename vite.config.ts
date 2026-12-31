import { defineConfig } from 'vite'
import path from 'path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'


function figmaAssetResolver() {
  return {
    name: 'figma-asset-resolver',
    resolveId(id) {
      if (id.startsWith('figma:asset/')) {
        const filename = id.replace('figma:asset/', '')
        return path.resolve(__dirname, 'src/assets', filename)
      }
    },
  }
}

// Lists every built file in precache.json so the service worker can keep the
// whole app (all lazy-loaded screens) on the device for offline use. The Excel writer (1 MB)
// is left out: reports need the internet anyway, and it is fetched on the first export.
function precacheList() {
  return {
    name: 'precache-list',
    apply: 'build' as const,
    generateBundle(_: unknown, bundle: Record<string, unknown>) {
      const files = Object.keys(bundle).filter(f => f.startsWith('assets/') && !f.includes('exceljs'))
        .concat('customer-screen.html', 'customer-screen.js')   // public/: the POS's customer-facing display
      this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify(files) })
    },
  }
}

// Dev server only.
// 1. Code changes reload the page. A hot update can serve one file under two URLs (/src/... and
//    /@fs/..., the second from Tailwind's file scan), and two copies of a React context crash the app.
// 2. Removes a service worker left on localhost: it serves old modules cache-first. This runs from
//    the HTML because that worker would also serve an old main.tsx, so a cleanup there never loads.
function devReload() {
  return {
    name: 'dev-reload',
    apply: 'serve' as const,
    hotUpdate(this: any, { file, modules }: { file: string; modules: unknown[] }) {
      if (!/\.tsx?$/.test(file) || !modules.length) return
      if (this.environment.name === 'client') this.environment.hot.send({ type: 'full-reload', path: '*' })
      return []
    },
    transformIndexHtml: () => [{
      tag: 'script',
      injectTo: 'head-prepend' as const,
      children: `navigator.serviceWorker?.getRegistrations().then(async regs => {
        await Promise.all(regs.map(r => r.unregister()))
        await Promise.all((await caches.keys()).map(k => caches.delete(k)))
        if (regs.length) location.reload()
      })`,
    }],
  }
}

export default defineConfig({
  base: '/Alnawras-POS/',
  build: {
    outDir: 'docs',
  },
  plugins: [
    figmaAssetResolver(),
    precacheList(),
    devReload(),
    // The React and Tailwind plugins are both required for Make, even if
    // Tailwind is not being actively used – do not remove them
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      // Alias @ to the src directory
      '@': path.resolve(__dirname, './src'),
    },
  },

  // File types to support raw imports. Never add .css, .tsx, or .ts files to this.
  assetsInclude: ['**/*.svg', '**/*.csv'],
})
