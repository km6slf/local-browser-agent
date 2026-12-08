import { defineConfig } from 'wxt';
import tailwindcss from '@tailwindcss/vite';

// T002: one MV3 manifest for Chrome and Edge (constitution VI).
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  srcDir: '.',
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: {
    name: 'Local Browser Agent',
    description: 'A side-panel browser agent powered by your own local AI model (Strata or any OpenAI-compatible server).',
    permissions: ['sidePanel', 'debugger', 'scripting', 'tabs', 'storage', 'activeTab'],
    host_permissions: ['<all_urls>'],
    action: { default_title: 'Open Local Browser Agent' },
    commands: {
      _execute_action: {
        suggested_key: { default: 'Ctrl+E', mac: 'Command+E' },
        description: 'Open the Local Browser Agent side panel',
      },
    },
  },
  webExt: {
    // dev browser profile: keep logins between `npm run dev` runs
    chromiumArgs: ['--user-data-dir=./.wxt/chrome-data'],
  },
});
