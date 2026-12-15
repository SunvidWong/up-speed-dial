// check_manifest_oauth.mjs
// Verifies the OAuth placeholder in manifest.json has been replaced and prints
// a short reminder of the remaining manual steps. Run: node tools/check_manifest_oauth.mjs
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(root, 'src', 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

const clientId = manifest.oauth2?.client_id || '';
const placeholder = 'REPLACE_WITH_YOUR_GOOGLE_OAUTH_CLIENT_ID';

console.log('manifest background type :', manifest.background?.type || '(classic)');
console.log('oauth2.client_id        :', clientId);

if (!clientId || clientId.includes(placeholder)) {
    console.log('\n✗ 尚未配置真实 Client ID。请按 docs/GOOGLE_OAUTH_SETUP.md 的步骤创建并填入，');
    console.log('   否则 Google Drive 备份将降级为「下载备份文件」。');
    process.exitCode = 1;
} else {
    const looksValid = clientId.endsWith('.apps.googleusercontent.com');
    console.log(looksValid
        ? '\n✓ Client ID 已配置（结尾格式正确）。请确保其 Item ID 与 chrome://extensions 中的扩展 ID 一致。'
        : '\n⚠ Client ID 已填写，但结尾不是 .apps.googleusercontent.com，请核对。');
    process.exitCode = looksValid ? 0 : 1;
}
