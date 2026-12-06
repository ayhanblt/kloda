import {
  isValidPairTag,
  isValidRole,
  isValidSessionId,
  mintChallengeToken,
  MissingChallengeSecretError,
  validateSpkiDer,
  verifySignedRequest,
} from './auth.js';
import { cleanupExpiredRecords, readOffers, readSignal, upsertSignal } from './db.js';
import { checkD1RateLimit, checkMemoryIpLimit } from './limits.js';
import { issueTurnTicket, STUN_SERVERS } from './turn.js';
import type { Env } from './types.js';

const MAX_BODY_BYTES = 32 * 1024;
const DEFAULT_SIGNAL_TTL = 90;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function clientIp(request: Request): string {
  return request.headers.get('cf-connecting-ip') ?? request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
}

async function parseBody(request: Request): Promise<Record<string, unknown> | null> {
  const length = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) return null;
  const text = await request.text();
  if (text.length === 0 || text.length > MAX_BODY_BYTES) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function handleRequest(
  request: Request,
  env: Env,
  nowSec = Math.floor(Date.now() / 1000),
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  try {
    return await routeRequest(request, env, nowSec, fetchImpl);
  } catch (error) {
    if (error instanceof MissingChallengeSecretError) {
      return jsonResponse({ error: 'service_misconfigured' }, 503);
    }
    throw error;
  }
}

async function routeRequest(
  request: Request,
  env: Env,
  nowSec: number,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/v1/health') {
    return jsonResponse({ ok: true });
  }
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, 405);
  }
  const body = await parseBody(request);
  if (!body) return jsonResponse({ error: 'invalid_request' }, 400);
  const ip = clientIp(request);
  const signalTtl = Math.min(180, Math.max(30, Number(env.SIGNAL_TTL_SECONDS ?? DEFAULT_SIGNAL_TTL) || DEFAULT_SIGNAL_TTL));

  if (url.pathname === '/v1/signal/challenge') {
    if (!checkMemoryIpLimit(ip, 'challenge', 120, 60, nowSec)) {
      return jsonResponse({ error: 'rate_limited' }, 429);
    }
    if (!isValidPairTag(body.pairTag) || !isValidRole(body.role)) {
      return jsonResponse({ error: 'invalid_request' }, 400);
    }
    const spki = await validateSpkiDer(body.spkiDerB64);
    if (!spki) return jsonResponse({ error: 'invalid_spki' }, 400);
    const challenge = await mintChallengeToken(env, body.pairTag, body.role, spki.fp, nowSec);
    return jsonResponse(challenge, 200);
  }

  if (url.pathname === '/v1/signal/poll') {
    if (!checkMemoryIpLimit(ip, 'poll', 120, 60, nowSec)) {
      return jsonResponse({ error: 'rate_limited' }, 429);
    }
    if (body.role !== 'pc') return jsonResponse({ error: 'forbidden' }, 403);
    const auth = await verifySignedRequest({
      env,
      action: 'poll',
      pairTag: body.pairTag,
      role: body.role,
      spkiDerB64: body.spkiDerB64,
      challengeToken: body.challengeToken,
      signatureB64: body.signatureB64,
      actionBody: '',
      nowSec,
    });
    if (!auth) return jsonResponse({ error: 'unauthorized' }, 401);
    const offers = await readOffers(env.DB, auth.pairTag, nowSec);
    return jsonResponse({
      offers: offers.map((row) => ({
        sessionId: row.session_id,
        spkiFp: row.spki_fp,
        payloadB64: row.payload_b64,
        createdAt: row.created_at,
      })),
    });
  }

  if (url.pathname === '/v1/signal/offer') {
    if (body.role !== 'phone') return jsonResponse({ error: 'forbidden' }, 403);
    if (!isValidSessionId(body.sessionId) || typeof body.payloadB64 !== 'string' || body.payloadB64.length === 0 || body.payloadB64.length > 16384) {
      return jsonResponse({ error: 'invalid_request' }, 400);
    }
    const auth = await verifySignedRequest({
      env,
      action: 'offer',
      pairTag: body.pairTag,
      role: body.role,
      spkiDerB64: body.spkiDerB64,
      challengeToken: body.challengeToken,
      signatureB64: body.signatureB64,
      actionBody: `${body.sessionId}\n${body.payloadB64}`,
      nowSec,
    });
    if (!auth) return jsonResponse({ error: 'unauthorized' }, 401);
    if (!(await checkD1RateLimit(env.DB, `pair:offer:${auth.pairTag}`, 12, 3600, nowSec))) {
      return jsonResponse({ error: 'rate_limited' }, 429);
    }
    await upsertSignal(
      env.DB,
      {
        pair_tag: auth.pairTag,
        session_id: body.sessionId,
        role: 'phone',
        spki_fp: auth.spkiFp,
        spki_der: auth.spkiDerB64,
        payload_b64: body.payloadB64,
        created_at: nowSec,
        expires_at: nowSec + signalTtl,
      },
      nowSec,
    );
    return jsonResponse({ ok: true, iceServers: STUN_SERVERS });
  }

  if (url.pathname === '/v1/signal/answer') {
    if (body.role !== 'pc') return jsonResponse({ error: 'forbidden' }, 403);
    if (!isValidSessionId(body.sessionId) || typeof body.payloadB64 !== 'string' || body.payloadB64.length === 0 || body.payloadB64.length > 16384) {
      return jsonResponse({ error: 'invalid_request' }, 400);
    }
    const auth = await verifySignedRequest({
      env,
      action: 'answer',
      pairTag: body.pairTag,
      role: body.role,
      spkiDerB64: body.spkiDerB64,
      challengeToken: body.challengeToken,
      signatureB64: body.signatureB64,
      actionBody: `${body.sessionId}\n${body.payloadB64}`,
      nowSec,
    });
    if (!auth) return jsonResponse({ error: 'unauthorized' }, 401);
    const offer = await readSignal(env.DB, auth.pairTag, body.sessionId, 'phone', nowSec);
    if (!offer || offer.spki_fp === auth.spkiFp) {
      return jsonResponse({ error: 'offer_not_found' }, 404);
    }
    if (!(await checkD1RateLimit(env.DB, `pair:answer:${auth.pairTag}`, 12, 3600, nowSec))) {
      return jsonResponse({ error: 'rate_limited' }, 429);
    }
    await upsertSignal(
      env.DB,
      {
        pair_tag: auth.pairTag,
        session_id: body.sessionId,
        role: 'pc',
        spki_fp: auth.spkiFp,
        spki_der: auth.spkiDerB64,
        payload_b64: body.payloadB64,
        created_at: nowSec,
        expires_at: nowSec + signalTtl,
      },
      nowSec,
    );
    return jsonResponse({ ok: true, iceServers: STUN_SERVERS });
  }

  if (url.pathname === '/v1/signal/answer-poll') {
    if (body.role !== 'phone') return jsonResponse({ error: 'forbidden' }, 403);
    if (!isValidSessionId(body.sessionId)) return jsonResponse({ error: 'invalid_request' }, 400);
    const auth = await verifySignedRequest({
      env,
      action: 'answer-poll',
      pairTag: body.pairTag,
      role: body.role,
      spkiDerB64: body.spkiDerB64,
      challengeToken: body.challengeToken,
      signatureB64: body.signatureB64,
      actionBody: body.sessionId,
      nowSec,
    });
    if (!auth) return jsonResponse({ error: 'unauthorized' }, 401);
    const answer = await readSignal(env.DB, auth.pairTag, body.sessionId, 'pc', nowSec);
    return jsonResponse({
      answer: answer && answer.spki_fp !== auth.spkiFp
        ? { sessionId: answer.session_id, spkiFp: answer.spki_fp, payloadB64: answer.payload_b64, createdAt: answer.created_at }
        : null,
    });
  }

  if (url.pathname === '/v1/signal/turn-ticket') {
    if (!isValidSessionId(body.sessionId)) return jsonResponse({ error: 'invalid_request' }, 400);
    const auth = await verifySignedRequest({
      env,
      action: 'turn-ticket',
      pairTag: body.pairTag,
      role: body.role,
      spkiDerB64: body.spkiDerB64,
      challengeToken: body.challengeToken,
      signatureB64: body.signatureB64,
      actionBody: body.sessionId,
      nowSec,
    });
    if (!auth) return jsonResponse({ error: 'unauthorized' }, 401);
    const phoneOffer = await readSignal(env.DB, auth.pairTag, body.sessionId, 'phone', nowSec);
    const pcAnswer = await readSignal(env.DB, auth.pairTag, body.sessionId, 'pc', nowSec);
    if (!phoneOffer || !pcAnswer || phoneOffer.spki_fp === pcAnswer.spki_fp ||
      (auth.spkiFp !== phoneOffer.spki_fp && auth.spkiFp !== pcAnswer.spki_fp)) {
      return jsonResponse({ error: 'mutual_proof_required' }, 403);
    }
    if (!(await checkD1RateLimit(env.DB, `pair:turn:${auth.pairTag}`, 2, 3600, nowSec))) {
      return jsonResponse({ error: 'rate_limited' }, 429);
    }
    try {
      const ticket = await issueTurnTicket(env, nowSec, fetchImpl);
      return jsonResponse(ticket, 200);
    } catch {
      return jsonResponse({ error: 'turn_unavailable' }, 502);
    }
  }

  return jsonResponse({ error: 'not_found' }, 404);
}

export async function handleScheduled(
  env: Env,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<{ deletedSignals: number; deletedRateLimits: number }> {
  return cleanupExpiredRecords(env.DB, nowSec);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
  scheduled(
    _controller: { scheduledTime?: number; cron?: string },
    env: Env,
    ctx?: { waitUntil(promise: Promise<unknown>): void },
  ): void {
    const task = handleScheduled(env);
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(task);
    }
  },
};
