/** An app a Chromium browser on a Mac wrote for skydeck's page (S2 5.3), in a test's home folder. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { edgeAppId } from '../../src/window/edge-app.ts';

/** Writes the app for `port` installed in `profileDir`; returns its path. */
export function installMacApp(
  homeDir: string,
  profileDir: string,
  port: number,
  { folder = 'Chrome Apps.localized', name = 'skydeck.app' } = {},
): string {
  const app = join(homeDir, 'Applications', folder, name);
  const id = edgeAppId(port);
  const profile = profileDir.replaceAll('&', '&amp;');
  mkdirSync(join(app, 'Contents'), { recursive: true });
  writeFileSync(
    join(app, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
\t<key>CFBundleIdentifier</key>
\t<string>com.google.Chrome.app.${id}</string>
\t<key>CrAppModeUserDataDir</key>
\t<string>${profile}/-/Web Applications/_crx_${id}</string>
</dict>
</plist>
`,
  );
  return app;
}
