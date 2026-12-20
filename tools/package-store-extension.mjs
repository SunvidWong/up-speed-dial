// Build the Chrome Web Store package from src/.
// Chrome Web Store rejects a manifest "key" field, and the store assigns its own
// extension ID, so this variant strips the local fixed key and uses the OAuth
// client registered for the published store item (ambjciaiebdjogdmgeelejomeeicghpk).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STORE_CLIENT_ID = '23826484677-mpn040fs0kd019gu34ltjif7fasdqg8v.apps.googleusercontent.com';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src');
const out = path.join(root, 'up-speed-dial-store.zip');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'up-speed-dial-store-'));

try {
    fs.cpSync(src, tmp, { recursive: true });
    const manifestPath = path.join(tmp, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    delete manifest.key;
    manifest.oauth2 = { ...(manifest.oauth2 || {}), client_id: STORE_CLIENT_ID };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

    if (fs.existsSync(out)) fs.rmSync(out);
    execFileSync('zip', ['-r', '-q', out, '.', '-x', '*.DS_Store'], { cwd: tmp });
    execFileSync('zip', ['-q', out, 'LICENSE', 'PRIVACY.md', 'THIRD-PARTY-NOTICES.md'], { cwd: root });
    console.log('built', out);
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}
