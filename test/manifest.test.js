import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));

function referencedPaths(m) {
  const paths = [];
  if (m.background) {
    if (Array.isArray(m.background.scripts)) paths.push(...m.background.scripts);
    if (typeof m.background.service_worker === 'string') paths.push(m.background.service_worker);
  }
  for (const cs of m.content_scripts || []) {
    if (Array.isArray(cs.js)) paths.push(...cs.js);
    if (Array.isArray(cs.css)) paths.push(...cs.css);
  }
  if (m.action && m.action.default_popup) paths.push(m.action.default_popup);
  if (m.options_ui && m.options_ui.page) paths.push(m.options_ui.page);
  return paths;
}

test('manifest targets Manifest V3', () => {
  assert.equal(manifest.manifest_version, 3);
});

test('every script or page path the manifest names exists on disk', () => {
  for (const p of referencedPaths(manifest)) {
    assert.ok(existsSync(path.join(root, p)), `manifest references missing file: ${p}`);
  }
});

test('lib/ns.js is listed first wherever script lists appear', () => {
  if (manifest.background && Array.isArray(manifest.background.scripts)) {
    assert.equal(manifest.background.scripts[0], 'lib/ns.js');
  }
  const firstContent = manifest.content_scripts && manifest.content_scripts[0];
  if (firstContent && Array.isArray(firstContent.js)) {
    assert.equal(firstContent.js[0], 'lib/ns.js');
  }
});
