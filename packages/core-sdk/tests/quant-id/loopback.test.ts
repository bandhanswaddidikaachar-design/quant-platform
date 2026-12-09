import { describe, expect, it } from 'vitest';
import { createLoopbackReceiver } from '../../src/quant-id/loopback.js';

describe('Quant ID loopback receiver', () => {
  it('binds 127.0.0.1, checks state, and resolves the code', async () => {
    const receiver = await createLoopbackReceiver({ timeoutMs: 5000 });
    const parsed = new URL(receiver.redirectUri);
    expect(parsed.hostname).toBe('127.0.0.1');
    expect(parsed.port.length).toBeGreaterThan(0);
    expect(parsed.pathname).toBe('/callback');

    try {
      const pending = receiver.waitForCode();
      const response = await fetch(
        `${receiver.redirectUri}?code=abc123&state=${encodeURIComponent(receiver.state)}`,
      );
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('Quant ID sign-in complete');
      await expect(pending).resolves.toEqual({ code: 'abc123', state: receiver.state });
    } finally {
      await receiver.close();
    }
  });

  it('rejects a callback whose state does not match', async () => {
    const receiver = await createLoopbackReceiver({ timeoutMs: 5000 });
    try {
      const expectation = expect(receiver.waitForCode()).rejects.toMatchObject({
        code: 'state_mismatch',
      });
      const response = await fetch(`${receiver.redirectUri}?code=abc&state=wrong-state`);
      expect(response.status).toBe(400);
      await expectation;
    } finally {
      await receiver.close();
    }
  });

  it('rejects with a timeout when no callback arrives', async () => {
    const receiver = await createLoopbackReceiver({ timeoutMs: 150 });
    try {
      await expect(receiver.waitForCode()).rejects.toMatchObject({ code: 'timeout' });
    } finally {
      await receiver.close();
    }
  });
});
