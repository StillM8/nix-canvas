/**
 * Authentication for the local controller.
 *
 * The report's rule (§9.2) is that the controller and the privileged
 * executor are DIFFERENT permissions. A controller that can edit a user's
 * Nix configuration and one that can deploy as root must not be the same
 * thing — and neither should be reachable by anyone else on the network.
 *
 * The server binds to 127.0.0.1, so the threat is a local process or a
 * browser page from another origin. Two things address that:
 *
 *  - A TOKEN, required on every API request, generated when the server
 *    starts and written to a file with owner-only permissions. The
 *    browser reads it from a same-origin endpoint so a user never has to
 *    paste it.
 *
 *  - An ORIGIN check, because a browser page on another origin can make
 *    a request to 127.0.0.1. A request with an Origin header that is not
 *    this server's own is refused.
 *
 * The token is compared in constant time, so it cannot be recovered by
 * timing.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { homedir } from 'node:os';

export interface AuthOptions {
  /** Where the token file lives. */
  tokenPath?: string;
  /** The origins that may call this server. */
  allowedOrigins?: string[];
  /**
   * Whether authentication is required at all.
   *
   * It is on by default. Turning it off is only reasonable for a server
   * that is bound to loopback AND is being used from the same machine
   * with no browser involved.
   */
  required?: boolean;
}

export interface Token {
  value: string;
  path: string;
}

/**
 * Where the token file lives.
 *
 * The XDG runtime directory is the right place: the token is valid only
 * while the server runs, so it should not outlive it.
 */
export function defaultTokenPath(): string {
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (runtime && runtime.trim() !== '') {
    return resolve(runtime, 'nixcanvas', 'token');
  }
  return resolve(homedir(), '.local/state/nixcanvas/token');
}

/**
 * Read the token, creating it if it does not exist.
 *
 * The file is written with owner-only permissions, because a token that
 * another local user can read is not a token.
 */
export function loadOrCreateToken(opts: AuthOptions = {}): Token {
  const path = opts.tokenPath ?? defaultTokenPath();

  try {
    if (existsSync(path)) {
      const value = readFileSync(path, 'utf8').trim();
      if (value !== '') return { value, path };
    }
  } catch {
    // Fall through and create a new one.
  }

  const value = randomBytes(32).toString('base64url');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${value}\n`, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    // The filesystem may not support it; the token is still written.
  }
  return { value, path };
}

/**
 * Compare two secrets in constant time.
 *
 * A plain `===` leaks the token's prefix through timing.
 */
export function secretsMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  // timingSafeEqual requires equal lengths, so a length difference must be
  // handled without revealing the content.
  if (bufA.length !== bufB.length) {
    // Still do the comparison, so the time taken does not depend on the
    // contents.
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Check an incoming request.
 *
 * The origin check comes first: a cross-origin browser request is refused
 * outright, whatever token it carries. The token check comes second.
 */
export function checkRequest(
  req: {
    method?: string;
    headers: Record<string, string | string[] | undefined>;
    url?: string;
  },
  opts: {
    token: string;
    required: boolean;
    allowedOrigins: string[];
    /** The origin this server is served from. */
    ownOrigin: string;
  },
): { ok: true } | { ok: false; status: number; message: string } {
  const origin = headerValue(req.headers, 'origin');

  // A cross-origin request from a browser is refused. This is what stops
  // a page on another site from using the user's browser to drive the
  // controller.
  if (
    origin &&
    !opts.allowedOrigins.includes(origin) &&
    origin !== opts.ownOrigin
  ) {
    return {
      ok: false,
      status: 403,
      message:
        'This request came from another origin. The controller only ' +
        'accepts requests from its own page.',
    };
  }

  if (!opts.required) return { ok: true };

  const provided =
    headerValue(req.headers, 'x-nixcanvas-token') ??
    tokenFromQuery(req.url ?? '');

  if (!provided) {
    return {
      ok: false,
      status: 401,
      message:
        'This request carried no token. The controller requires one for ' +
        'every request.',
    };
  }

  if (!secretsMatch(provided, opts.token)) {
    return {
      ok: false,
      status: 403,
      message: 'The token was not accepted.',
    };
  }

  return { ok: true };
}

/** Read a header, tolerating the array form Node produces. */
export function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return value;
}

/** Read the token from the query string, for the WebSocket and EventSource cases. */
function tokenFromQuery(url: string): string | undefined {
  const index = url.indexOf('?');
  if (index === -1) return undefined;
  const params = new URLSearchParams(url.slice(index + 1));
  return params.get('token') ?? undefined;
}
