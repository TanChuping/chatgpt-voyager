import { ManifestV3Export } from '@crxjs/vite-plugin';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';
import { BuildOptions, defineConfig, loadEnv } from 'vite';
import tsconfigPaths from 'vite-tsconfig-paths';

import { crxI18n, stripDevIcons, stripI18nDescriptions } from './custom-vite-plugins';
import devManifest from './manifest.dev.json';
import manifest from './manifest.json';
import pkg from './package.json';

// Store builds must remain independent of developer .env.local / shell overrides.
const isStoreBuild = process.env.GPT_VOYAGER_STORE_BUILD === 'true';
const isDev = !isStoreBuild && process.env.__DEV__ === 'true';
// set this flag to true, if you want localization support
const localize = true;
const loadedEnv = loadEnv(isDev ? 'development' : 'production', __dirname, '');
const configuredOAuthClientId = isStoreBuild ? '' : (
  process.env.GPT_VOYAGER_GOOGLE_OAUTH_CLIENT_ID ||
  process.env.VITE_GOOGLE_OAUTH_CLIENT_ID ||
  loadedEnv.GPT_VOYAGER_GOOGLE_OAUTH_CLIENT_ID ||
  loadedEnv.VITE_GOOGLE_OAUTH_CLIENT_ID ||
  ''
).trim();

export const baseManifest = {
  ...manifest,
  version: pkg.version,
  ...(isDev ? devManifest : ({} as ManifestV3Export)),
  ...(manifest.oauth2
    ? {
        oauth2: {
          ...manifest.oauth2,
          ...(configuredOAuthClientId ? { client_id: configuredOAuthClientId } : {}),
        },
      }
    : {}),
  ...(localize
    ? {
        name: '__MSG_extName__',
        description: '__MSG_extDescription__',
        default_locale: 'en',
      }
    : {}),
} as ManifestV3Export;

export const baseBuildOptions: BuildOptions = {
  sourcemap: isDev,
  emptyOutDir: !isDev,
  // Content scripts run under page CSP context for DOM-injected preload links.
  // Disable Vite modulepreload hints to avoid generating "/assets/*" requests
  // on the host page origin (e.g. aistudio.google.com), which are blocked by CSP.
  modulePreload: false,
};

export default defineConfig({
  plugins: [
    tailwindcss(),
    tsconfigPaths(),
    react(),
    stripDevIcons(isDev),
    stripI18nDescriptions(isDev),
    crxI18n({ localize, src: './src/locales', stripDescriptions: !isDev }),
  ],
  publicDir: resolve(__dirname, 'public'),
  esbuild: {
    pure: isDev ? [] : ['console.log', 'console.debug'],
  },
});
