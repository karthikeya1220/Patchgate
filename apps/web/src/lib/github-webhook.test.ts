import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  parseGitHubWebhookEvent,
  verifyGitHubSignature,
} from './github-webhook.js';

describe('verifyGitHubSignature', () => {
  const secret = 'whsec_test_12345';
  const body = JSON.stringify({ action: 'labeled', label: { name: 'ai-fix' } });
  const validSig = `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;

  it('accepts a valid HMAC-SHA256 signature', () => {
    assert.equal(verifyGitHubSignature(body, validSig, secret), true);
  });

  it('rejects a tampered body, wrong secret, missing header, or malformed prefix', () => {
    assert.equal(verifyGitHubSignature(`${body} `, validSig, secret), false);
    assert.equal(verifyGitHubSignature(body, validSig, 'wrong-secret'), false);
    assert.equal(verifyGitHubSignature(body, null, secret), false);
    assert.equal(verifyGitHubSignature(body, 'sha1=deadbeef', secret), false);
    assert.equal(verifyGitHubSignature(body, 'sha256=dead', secret), false);
  });
});

describe('parseGitHubWebhookEvent', () => {
  it('parses issues.labeled with ai-fix label', () => {
    const parsed = parseGitHubWebhookEvent('issues', {
      action: 'labeled',
      label: { name: 'ai-fix' },
      issue: { number: 7, title: 'Fix crash on empty list', body: 'Throws TypeError.' },
      repository: { clone_url: 'https://github.com/acme/app.git' },
    });
    assert.ok(parsed);
    assert.equal(parsed.source, 'issues.labeled');
    assert.equal(parsed.repo, 'https://github.com/acme/app.git');
    assert.match(parsed.task, /Issue #7: Fix crash on empty list/);
    assert.match(parsed.task, /Throws TypeError\./);
  });

  it('parses workflow_run.completed with failure conclusion', () => {
    const parsed = parseGitHubWebhookEvent('workflow_run', {
      action: 'completed',
      workflow_run: {
        conclusion: 'failure',
        name: 'CI',
        head_branch: 'main',
        html_url: 'https://github.com/acme/app/actions/runs/99',
      },
      repository: { clone_url: 'https://github.com/acme/app.git' },
    });
    assert.ok(parsed);
    assert.equal(parsed.source, 'workflow_run.completed');
    assert.match(parsed.task, /CI/);
    assert.match(parsed.task, /main/);
  });

  it('ignores unrelated events, labels, or successful workflows', () => {
    assert.equal(parseGitHubWebhookEvent('ping', {}), null);
    assert.equal(
      parseGitHubWebhookEvent('issues', { action: 'labeled', label: { name: 'bug' } }),
      null,
    );
    assert.equal(
      parseGitHubWebhookEvent('workflow_run', {
        action: 'completed',
        workflow_run: { conclusion: 'success' },
      }),
      null,
    );
  });
});
