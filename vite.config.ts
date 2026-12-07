import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => ({
  // GitHub Pages 项目站点路径：https://233hz.github.io/GridSheet/
  base: mode === 'pages' ? '/GridSheet/' : '/',
  plugins: [react()],
  server: {
    port: 5173,
    host: true,
    watch: {
      ignored: ['**/shots/**', '**/tmp/**', '**/scripts/**'],
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
  },
}))
