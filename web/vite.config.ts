import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const loopback = {
  host: '127.0.0.1',
  port: 5173,
  strictPort: true,
  proxy: {
    '^/(api/|healthz$|readyz$)': {
      target: 'http://127.0.0.1:18080',
      changeOrigin: true,
    },
  },
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { tsconfigPaths: true },
  server: loopback,
  preview: loopback,
})
