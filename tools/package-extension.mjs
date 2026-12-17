// Build up-speed-dial.zip from src/ for local "Load unpacked" distribution.
// Requires the system `zip` command (macOS/Linux).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src');
const out = path.join(root, 'up-speed-dial.zip');

if (fs.existsSync(out)) fs.rmSync(out);
execFileSync('zip', ['-r', '-q', out, '.', '-x', '*.DS_Store'], { cwd: src });
// include project-level license / privacy / third-party notices at zip root
execFileSync('zip', ['-q', out, 'LICENSE', 'PRIVACY.md', 'THIRD-PARTY-NOTICES.md'], { cwd: root });
console.log('built', out);
