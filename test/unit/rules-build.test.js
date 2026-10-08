import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRules } from '../../tools/rules.js';

test('ルール生成: UID が埋め込まれ、プレースホルダが残らない', () => {
  const rules = buildRules({ staff: 'S1', admin: 'A1' });
  assert.match(rules, /request\.auth\.uid == 'S1'/);
  assert.match(rules, /request\.auth\.uid == 'A1'/);
  assert.doesNotMatch(rules, /__[A-Z_]+_UID__/);
});

test('ルール生成: 不正な UID は拒否', () => {
  assert.throws(() => buildRules({ staff: "x' || true || '", admin: 'A1' }), /staff が不正/);
  assert.throws(() => buildRules({ staff: 'S1' }), /admin が不正/);
  assert.throws(() => buildRules({ staff: 'S1', admin: 'S1' }), /同じ UID/);
});
