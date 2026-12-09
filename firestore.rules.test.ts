import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rules = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');
const blueprint = JSON.parse(fs.readFileSync(new URL('./firebase-blueprint.json', import.meta.url), 'utf8'));

test('firestore.rules enforces default-deny safety net and rules_version 2', () => {
  assert.match(rules, /^rules_version = '2';/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

test('firestore.rules covers every collection declared in firebase-blueprint.json', () => {
  for (const pathKey of Object.keys(blueprint.firestore)) {
    assert.ok(
      rules.includes(`match ${pathKey}`),
      `Missing match block in firestore.rules for blueprint collection: ${pathKey}`
    );
  }
});

test('firestore.rules enforces verified email, syncKey scoping, and strict schema/temporal invariants', () => {
  assert.match(rules, /request\.auth\.token\.email_verified == true/);
  assert.match(rules, /request\.auth\.token\.email == 'girbetibraim69@gmail\.com'/);
  assert.match(rules, /function isValidSyncKey\(key\)/);

  // Path ID poisoning protection
  assert.match(rules, /function isValidId\(id\)/);
  assert.match(rules, /id\.matches\('\^\[a-zA-Z0-9_\\\\-\]\+\$'\)/);

  // Shadow field & update gap protection
  assert.match(rules, /data\.keys\(\)\.hasAll\(/);
  assert.match(rules, /data\.keys\(\)\.hasOnly\(/);
  assert.match(rules, /incoming\(\)\.diff\(existing\(\)\)\.affectedKeys\(\)\.hasOnly\(/);

  // Temporal integrity & immutability
  assert.match(rules, /data\.updatedAt == request\.time/);
  assert.match(rules, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rules, /incoming\(\)\.createdAt == existing\(\)\.createdAt/);

  // Query enforcement (no blanket allow list)
  assert.doesNotMatch(rules, /allow list:\s*if\s*isSignedIn\(\)\s*;/);
  assert.doesNotMatch(rules, /allow list:\s*if\s*true\s*;/);

  // Scoped private collections require isValidSyncKey(workspaceKey)
  for (const priv of [
    '/workspaces/{workspaceKey}/private/{docId}',
    '/workspaces/{workspaceKey}/transactions/{txId}',
    '/workspaces/{workspaceKey}/invoices/{invoiceId}',
    '/workspaces/{workspaceKey}/events/{eventId}',
  ]) {
    const idx = rules.indexOf(`match ${priv}`);
    assert.ok(idx !== -1, `Missing private match ${priv}`);
    const block = rules.slice(idx, idx + 850);
    assert.match(block, /allow get:.*isValidSyncKey\(workspaceKey\)/);
    assert.match(block, /allow create:.*isValidSyncKey\(workspaceKey\)/);
    assert.match(block, /allow update:.*isValidSyncKey\(workspaceKey\)/);
  }
});
