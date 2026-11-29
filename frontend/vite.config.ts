import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DHARAVI_SOURCE_DIR = path.resolve(__dirname, '..', 'data', 'processed', 'dharavi');
const DHARAVI_URL_PREFIX = '/data/processed/dharavi/';

const ALLOWED_DHARAVI_FILES: Record<string, string> = {
  'boundary.geojson': 'application/geo+json; charset=utf-8',
  'blocks.geojson': 'application/geo+json; charset=utf-8',
  'buildings_published_min.geojson': 'application/geo+json; charset=utf-8',
  'roads.geojson': 'application/geo+json; charset=utf-8',
  'context_buildings.geojson': 'application/geo+json; charset=utf-8',
  'context_roads.geojson': 'application/geo+json; charset=utf-8',
  'context_railways.geojson': 'application/geo+json; charset=utf-8',
  'context.provenance.json': 'application/json; charset=utf-8',
  'study_osm_heights.json': 'application/json; charset=utf-8',
  'satellite_rgb.metadata.json': 'application/json; charset=utf-8',
  'satellite_rgb.png': 'image/png',
  'digital_twin.json': 'application/json; charset=utf-8',
};

function dharaviAssetsPlugin(): Plugin {
  return {
    name: 'punarnirman-dharavi-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0];
        if (!pathname.startsWith(DHARAVI_URL_PREFIX)) {
          return next();
        }

        const filename = pathname.slice(DHARAVI_URL_PREFIX.length);
        if (!Object.prototype.hasOwnProperty.call(ALLOWED_DHARAVI_FILES, filename)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Not found');
          return;
        }

        const filePath = path.join(DHARAVI_SOURCE_DIR, filename);
        try {
          const stat = fs.statSync(filePath);
          if (!stat.isFile()) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end('Not found');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', ALLOWED_DHARAVI_FILES[filename]);
          res.setHeader('Content-Length', stat.size);
          fs.createReadStream(filePath).pipe(res);
        } catch {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Not found');
        }
      });
    },
    configurePreviewServer(server) {
      const distDharaviDir = path.resolve(
        __dirname,
        'dist',
        'data',
        'processed',
        'dharavi'
      );
      server.middlewares.use((req, res, next) => {
        const rawPathname = (req.url ?? '').split('?')[0];
        let pathname: string;
        try {
          pathname = decodeURIComponent(rawPathname);
        } catch {
          if (rawPathname.startsWith(DHARAVI_URL_PREFIX)) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end('Not found');
            return;
          }
          return next();
        }

        if (!pathname.startsWith(DHARAVI_URL_PREFIX)) {
          return next();
        }

        const filename = pathname.slice(DHARAVI_URL_PREFIX.length);
        if (!Object.prototype.hasOwnProperty.call(ALLOWED_DHARAVI_FILES, filename)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Not found');
          return;
        }

        const filePath = path.join(distDharaviDir, filename);
        try {
          const stat = fs.statSync(filePath);
          if (!stat.isFile()) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.end('Not found');
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', ALLOWED_DHARAVI_FILES[filename]);
          res.setHeader('Content-Length', stat.size);
          fs.createReadStream(filePath).pipe(res);
        } catch {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('Not found');
        }
      });
    },
    closeBundle() {
      const outDir = path.resolve(__dirname, 'dist', 'data', 'processed', 'dharavi');
      fs.mkdirSync(outDir, { recursive: true });
      for (const filename of Object.keys(ALLOWED_DHARAVI_FILES)) {
        const src = path.join(DHARAVI_SOURCE_DIR, filename);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(outDir, filename));
        }
      }
    },
  };
}

const backendProxy = {
  '/api/v1': process.env.PUNARNIRMAN_DEV_API_TARGET ?? 'http://127.0.0.1:8000',
  '/api/v2': process.env.PUNARNIRMAN_DEV_API_TARGET ?? 'http://127.0.0.1:8000',
};

export default defineConfig({
  plugins: [react(), dharaviAssetsPlugin()],
  server: { proxy: backendProxy },
  preview: { proxy: backendProxy },
});
