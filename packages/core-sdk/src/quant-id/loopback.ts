/**
 * Quant ID — loopback redirect receiver for CLI / desktop apps.
 *
 * Node-only (`node:http`). Binds an ephemeral port on `127.0.0.1` (port 0), returns a
 * `http://127.0.0.1:<port>/callback` redirect URI, waits for the authorization code,
 * validates `state`, serves a minimal success page, and always closes the server.
 *
 * NOTE — `application_type`: `oidc-provider` ignores the port of a loopback redirect
 * only for clients whose metadata sets `application_type: "native"`. Quant ID (quant-mail
 * PR #3) derives `native` for clients with a custom-scheme or http loopback redirect, so
 * register the CLI client with an `http://127.0.0.1/callback` (or `localhost`) redirect
 * and no port.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { QuantIdError } from './errors.js';
import { generateState } from './pkce.js';

export interface LoopbackReceiverOptions {
  /** Reuse an existing `state` (defaults to a fresh 256-bit value). */
  readonly state?: string;
  /** How long to wait for the browser callback, ms. Default 5 minutes. */
  readonly timeoutMs?: number;
  /** Callback path. Default `/callback`. */
  readonly callbackPath?: string;
  /** Bind host. Default (and strongly recommended value) `127.0.0.1`. */
  readonly host?: string;
}

export interface LoopbackAuthorizationResult {
  readonly code: string;
  readonly state: string;
}

export interface LoopbackReceiver {
  /** Redirect URI for the authorization request, e.g. `http://127.0.0.1:54321/callback`. */
  readonly redirectUri: string;
  /** The `state` that must appear on the callback. */
  readonly state: string;
  /** Resolve with the code once the browser hits the callback. Single-shot. */
  waitForCode(): Promise<LoopbackAuthorizationResult>;
  /** Stop listening and release the port. Idempotent. */
  close(): Promise<void>;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function respondHtml(
  response: ServerResponse,
  status: number,
  title: string,
  message: string,
): void {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(
    title,
  )}</title><style>html,body{margin:0;min-height:100%;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;background:#090a0e;color:#f5f7fa}main{max-width:32rem;margin:0 auto;padding:4rem 1.5rem;text-align:center}h1{font-size:1.5rem;color:#ff7a00;margin:0 0 1rem}p{line-height:1.6;color:#c7ccd6}</style></head><body><main><h1>${escapeHtml(
    title,
  )}</h1><p>${escapeHtml(message)}</p></main></body></html>`;
  response.statusCode = status;
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.end(html);
}

interface Deferred {
  readonly resolve: (value: LoopbackAuthorizationResult) => void;
  readonly reject: (reason: unknown) => void;
}

/**
 * Start a loopback HTTP receiver on `127.0.0.1:0` and return its redirect URI and state.
 */
export async function createLoopbackReceiver(
  options: LoopbackReceiverOptions = {},
): Promise<LoopbackReceiver> {
  const expectedState = options.state ?? generateState();
  const timeoutMs = options.timeoutMs ?? 300_000;
  const callbackPath = options.callbackPath ?? '/callback';
  const host = options.host ?? '127.0.0.1';

  let deferred: Deferred | undefined;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closing: Promise<void> | undefined;

  const result = new Promise<LoopbackAuthorizationResult>((resolve, reject) => {
    deferred = { resolve, reject };
  });

  function clearTimer(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  function close(): Promise<void> {
    if (closing) return closing;
    closing = new Promise<void>((resolve) => {
      clearTimer();
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      server.close(() => resolve());
    });
    return closing;
  }

  function settleSuccess(value: LoopbackAuthorizationResult): void {
    if (settled) return;
    settled = true;
    clearTimer();
    deferred?.resolve(value);
  }

  function settleFailure(reason: unknown): void {
    if (settled) return;
    settled = true;
    clearTimer();
    deferred?.reject(reason);
  }

  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    let url: URL;
    try {
      url = new URL(request.url ?? '/', `http://${host}`);
    } catch {
      response.statusCode = 400;
      response.end('Bad request');
      return;
    }
    if (url.pathname !== callbackPath) {
      response.statusCode = 404;
      response.end('Not found');
      return;
    }
    if (settled) {
      response.statusCode = 410;
      response.end('This sign-in window is already complete.');
      return;
    }

    const params = url.searchParams;
    const error = params.get('error');
    const state = params.get('state') ?? '';
    const code = params.get('code');

    const flushThenClose = (): void => {
      response.once('finish', () => {
        void close();
      });
    };

    if (error !== null) {
      flushThenClose();
      respondHtml(response, 400, 'Authorization denied', 'You can close this window and retry.');
      settleFailure(
        new QuantIdError(error, params.get('error_description') ?? error, {
          uri: params.get('error_uri') ?? undefined,
        }),
      );
      return;
    }
    if (code === null || code.length === 0) {
      flushThenClose();
      respondHtml(response, 400, 'Missing authorization code', 'The callback had no code.');
      settleFailure(
        new QuantIdError('missing_code', 'Callback did not include an authorization code'),
      );
      return;
    }
    if (state !== expectedState) {
      flushThenClose();
      respondHtml(response, 400, 'Sign-in failed', 'The security state did not match. Try again.');
      settleFailure(new QuantIdError('state_mismatch', 'Callback state did not match the request'));
      return;
    }

    flushThenClose();
    respondHtml(response, 200, 'Quant ID sign-in complete', 'You can close this window.');
    settleSuccess({ code, state });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.removeListener('listening', onListening);
      reject(
        new QuantIdError('bind_failed', `Failed to bind loopback server: ${error.message}`, {
          cause: error,
        }),
      );
    };
    const onListening = (): void => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(0, host);
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    await close();
    throw new QuantIdError('bind_failed', 'Unable to determine loopback server port');
  }
  const port = (address as AddressInfo).port;
  const redirectUri = `http://${host}:${port}${callbackPath}`;

  timer = setTimeout(() => {
    settleFailure(
      new QuantIdError('timeout', `Timed out after ${timeoutMs} ms waiting for the authorization code`),
    );
    void close();
  }, timeoutMs);

  return {
    redirectUri,
    state: expectedState,
    waitForCode(): Promise<LoopbackAuthorizationResult> {
      return result;
    },
    close,
  };
}
