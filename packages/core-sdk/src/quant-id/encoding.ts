/**
 * Quant ID — dependency-free base64 / base64url and UTF-8 helpers.
 *
 * Implemented with plain JavaScript only so the module runs unchanged on Node 22,
 * Cloudflare Workers, browsers and React Native (where `Buffer` and sometimes
 * `btoa`/`atob` are unavailable). `TextEncoder`/`TextDecoder` are used when present
 * with a correct UTF-8 fallback for older runtimes.
 */

import { QuantIdError } from './errors.js';

const BASE64_STANDARD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

const BASE64_URL_LOOKUP: Readonly<Record<string, number>> = (() => {
  const table: Record<string, number> = {};
  for (let i = 0; i < BASE64_URL.length; i += 1) {
    table[BASE64_URL.charAt(i)] = i;
  }
  return table;
})();

function encodeBase64Impl(bytes: Uint8Array, alphabet: string, pad: boolean): string {
  let out = '';
  const len = bytes.length;
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1]!;
    const b2 = bytes[i + 2]!;
    out += alphabet.charAt(b0 >> 2);
    out += alphabet.charAt(((b0 & 0x03) << 4) | (b1 >> 4));
    out += alphabet.charAt(((b1 & 0x0f) << 2) | (b2 >> 6));
    out += alphabet.charAt(b2 & 0x3f);
  }
  const remaining = len - i;
  if (remaining === 1) {
    const b0 = bytes[i]!;
    out += alphabet.charAt(b0 >> 2);
    out += alphabet.charAt((b0 & 0x03) << 4);
    if (pad) out += '==';
  } else if (remaining === 2) {
    const b0 = bytes[i]!;
    const b1 = bytes[i + 1]!;
    out += alphabet.charAt(b0 >> 2);
    out += alphabet.charAt(((b0 & 0x03) << 4) | (b1 >> 4));
    out += alphabet.charAt((b1 & 0x0f) << 2);
    if (pad) out += '=';
  }
  return out;
}

/** Standard base64 (with `+` / `/` and `=` padding). Used for HTTP Basic credentials. */
export function bytesToBase64(bytes: Uint8Array): string {
  return encodeBase64Impl(bytes, BASE64_STANDARD, true);
}

/** Base64url without padding (RFC 4648 §5), the JOSE / PKCE encoding. */
export function bytesToBase64Url(bytes: Uint8Array): string {
  return encodeBase64Impl(bytes, BASE64_URL, false);
}

/** Decode base64url (padding optional). Throws `QuantIdError` on invalid characters. */
export function base64UrlToBytes(input: string): Uint8Array {
  const str = input.replace(/=+$/, '');
  const out = new Uint8Array(Math.floor((str.length * 6) / 8));
  let buffer = 0;
  let bits = 0;
  let p = 0;
  for (let i = 0; i < str.length; i += 1) {
    const value = BASE64_URL_LOOKUP[str.charAt(i)];
    if (value === undefined) {
      throw new QuantIdError('invalid_encoding', 'Invalid base64url character in token segment');
    }
    buffer = (buffer << 6) | value;
    bits += 6;
    while (bits >= 8) {
      bits -= 8;
      out[p] = (buffer >> bits) & 0xff;
      p += 1;
    }
    buffer &= bits === 0 ? 0 : (1 << bits) - 1;
  }
  return out;
}

function manualUtf8Encode(str: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i += 1) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

function manualUtf8Decode(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i]!;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0) {
      const b1 = bytes[i + 1] ?? 0;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0) {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      i += 3;
    } else {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      const b3 = bytes[i + 3] ?? 0;
      let code =
        ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      code -= 0x10000;
      out += String.fromCharCode(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
      i += 4;
    }
  }
  return out;
}

/** UTF-8 encode a string without assuming `TextEncoder` exists. */
export function utf8ToBytes(str: string): Uint8Array {
  const encoder = (globalThis as { TextEncoder?: typeof TextEncoder }).TextEncoder;
  if (typeof encoder === 'function') return new encoder().encode(str);
  return manualUtf8Encode(str);
}

/** UTF-8 decode bytes without assuming `TextDecoder` exists. */
export function bytesToUtf8String(bytes: Uint8Array): string {
  const decoder = (globalThis as { TextDecoder?: typeof TextDecoder }).TextDecoder;
  if (typeof decoder === 'function') return new decoder('utf-8').decode(bytes);
  return manualUtf8Decode(bytes);
}

/** Encode a string as an unpadded base64url segment. */
export function base64UrlEncodeString(str: string): string {
  return bytesToBase64Url(utf8ToBytes(str));
}

/** Decode an unpadded base64url segment into a UTF-8 string. */
export function base64UrlDecodeToString(segment: string): string {
  return bytesToUtf8String(base64UrlToBytes(segment));
}
