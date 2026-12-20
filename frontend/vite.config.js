import { defineConfig } from 'vite';
// In development Vite proxies the API to FastAPI on port 8000.
export default defineConfig({server: {proxy: {'/api': 'http://127.0.0.1:8000'}}});
