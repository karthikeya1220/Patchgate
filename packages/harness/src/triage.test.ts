import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateTriage } from './index.js';

describe('evaluateTriage', () => {
  it('returns SILENT_LOG for failed or aborted runs', () => {
    const res = evaluateTriage({
      status: 'failed',
      changedFiles: ['src/app.ts'],
      summary: 'Run aborted by caller.',
    });
    assert.equal(res.decision, 'SILENT_LOG');
    assert.ok(res.reasons.length > 0);
  });

  it('returns AUTO_PR for clean, small verified diffs', () => {
    const res = evaluateTriage({
      status: 'completed',
      verifyPassed: true,
      changedFiles: ['src/utils/math.ts', 'src/utils/math.test.ts'],
    });
    assert.equal(res.decision, 'AUTO_PR');
    assert.match(res.reasons[0] ?? '', /Clean diff/);
  });

  it('returns NEEDS_APPROVAL when diff touches a sensitive path', () => {
    const res = evaluateTriage({
      status: 'completed',
      verifyPassed: true,
      changedFiles: ['src/auth/session.ts'],
    });
    assert.equal(res.decision, 'NEEDS_APPROVAL');
    assert.ok(res.reasons.some((r) => r.includes('auth')));

    const pkgRes = evaluateTriage({
      status: 'completed',
      verifyPassed: true,
      changedFiles: ['package.json'],
    });
    assert.equal(pkgRes.decision, 'NEEDS_APPROVAL');
    assert.ok(pkgRes.reasons.some((r) => r.includes('package.json')));
  });

  it('returns NEEDS_APPROVAL when changedFiles exceeds maxAutoPrFiles', () => {
    const res = evaluateTriage({
      status: 'completed',
      verifyPassed: true,
      changedFiles: ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'],
    });
    assert.equal(res.decision, 'NEEDS_APPROVAL');
    assert.ok(res.reasons.some((r) => r.includes('exceeds auto-PR limit')));
  });
});
