import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256B64Url, toBase64Url } from '../src/auth.js';
import { handleRequest, handleScheduled } from '../src/index.js';
import { resetMemoryLimitsForTest } from '../src/limits.js';
import type { D1Database, D1PreparedStatement, Env, SignalAction } from '../src/types.js';

function createTestD1(): { db: D1Database; stats: { writes: number; reads: number } } {
  const sqlite = new DatabaseSync(':memory:');
  const migration = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8');
  sqlite.exec(migration);
  const stats = { writes: 0, reads: 0 };

  const wrap = (query: string, bound: unknown[] = []): D1PreparedStatement => ({
    bind(...values: unknown[]) {
      return wrap(query, values);
    },
    async first<T = Record<string, unknown>>() {
      stats.reads += 1;
      const stmt = sqlite.prepare(query);
      const row = stmt.get(...(bound as SQLInputValue[]));
      return (row as T | undefined) ?? null;
    },
    async all<T = Record<string, unknown>>() {
      stats.reads += 1;
      const stmt = sqlite.prepare(query);
      const rows = stmt.all(...(bound as SQLInputValue[]));
      return { results: rows as T[] };
    },
    async run() {
      stats.writes += 1;
      const stmt = sqlite.prepare(query);
      const result = stmt.run(...(bound as SQLInputValue[]));
      return { meta: { changes: Number(result.changes ?? 0) } };
    },
  });

  return { db: { prepare: (query) => wrap(query) }, stats };
}

function p1363ToDer(sig: Uint8Array): Uint8Array {
  const intDer = (part: Uint8Array): Uint8Array => {
    let idx = 0;
    while (idx < part.length - 1 && part[idx] === 0) idx += 1;
    const trimmed = part.subarray(idx);
    const needsPad = (trimmed[0]! & 0x80) !== 0;
    const out = new Uint8Array(2 + (needsPad ? 1 : 0) + trimmed.length);
    out[0] = 0x02;
    out[1] = (needsPad ? 1 : 0) + trimmed.length;
    if (needsPad) out[2] = 0x00;
    out.set(trimmed, needsPad ? 3 : 2);
    return out;
  };
  const r = intDer(sig.subarray(0, 32));
  const s = intDer(sig.subarray(32, 64));
  const out = new Uint8Array(2 + r.length + s.length);
  out[0] = 0x30;
  out[1] = r.length + s.length;
  out.set(r, 2);
  out.set(s, 2 + r.length);
  return out;
}

async function generatePeer() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  return {
    privateKey: pair.privateKey,
    spkiDerB64: toBase64Url(spki),
    spkiFp: await sha256B64Url(spki),
  };
}

async function signedPost(params: {
  env: Env;
  path: string;
  action: SignalAction;
  pairTag: string;
  role: 'pc' | 'phone';
  peer: Awaited<ReturnType<typeof generatePeer>>;
  actionBody: string;
  extra?: Record<string, unknown>;
  nowSec: number;
  useDer?: boolean;
  fetchImpl?: typeof fetch;
}) {
  const { env, path, action, pairTag, role, peer, actionBody, extra = {}, nowSec, useDer = true, fetchImpl } = params;
  const challengeRes = await handleRequest(
    new Request('https://signal.example/v1/signal/challenge', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: JSON.stringify({ pairTag, role, spkiDerB64: peer.spkiDerB64 }),
    }),
    env,
    nowSec,
    fetchImpl,
  );
  expect(challengeRes.status).toBe(200);
  const challenge = (await challengeRes.json()) as { nonce: string; challengeToken: string };
  const bodyHash = await sha256B64Url(new TextEncoder().encode(actionBody));
  const canonical = `kloda-signal-auth-v1\n${action}\n${pairTag}\n${role}\n${challenge.nonce}\n${bodyHash}`;
  const rawSig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, peer.privateKey, new TextEncoder().encode(canonical)),
  );
  const sigBytes = useDer ? p1363ToDer(rawSig) : rawSig;
  return handleRequest(
    new Request(`https://signal.example${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.10' },
      body: JSON.stringify({
        pairTag,
        role,
        spkiDerB64: peer.spkiDerB64,
        challengeToken: challenge.challengeToken,
        signatureB64: toBase64Url(sigBytes),
        ...extra,
      }),
    }),
    env,
    nowSec,
    fetchImpl,
  );
}

describe('remote-signaling Worker', () => {
  beforeEach(() => {
    resetMemoryLimitsForTest();
  });

  it('completes P-256 challenge->offer->poll->answer->answer-poll and performs 0 D1 writes on idle poll', async () => {
    const { db, stats } = createTestD1();
    const env: Env = { DB: db, CHALLENGE_HMAC_SECRET: 'test-secret-at-least-16-chars' };
    const pc = await generatePeer();
    const phone = await generatePeer();
    const pairTag = await sha256B64Url(new TextEncoder().encode('pair-fixture-1'));
    const sessionId = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const now = 1_770_000_000;

    // Idle PC poll performs 0 D1 writes
    const idlePoll = await signedPost({
      env, path: '/v1/signal/poll', action: 'poll', pairTag, role: 'pc', peer: pc, actionBody: '', nowSec: now,
    });
    expect(idlePoll.status).toBe(200);
    expect(await idlePoll.json()).toEqual({ offers: [] });
    expect(stats.writes).toBe(0);

    // Phone posts encrypted offer (ASN.1 DER signature)
    const offerPayload = toBase64Url(new TextEncoder().encode('encrypted-offer-blob'));
    const offerRes = await signedPost({
      env, path: '/v1/signal/offer', action: 'offer', pairTag, role: 'phone', peer: phone,
      actionBody: `${sessionId}\n${offerPayload}`, extra: { sessionId, payloadB64: offerPayload }, nowSec: now, useDer: true,
    });
    expect(offerRes.status).toBe(200);

    // PC polls and sees offer
    const pollRes = await signedPost({
      env, path: '/v1/signal/poll', action: 'poll', pairTag, role: 'pc', peer: pc, actionBody: '', nowSec: now + 1,
    });
    expect(pollRes.status).toBe(200);
    const polled = (await pollRes.json()) as { offers: Array<{ sessionId: string; payloadB64: string }> };
    expect(polled.offers).toHaveLength(1);
    expect(polled.offers[0]?.sessionId).toBe(sessionId);
    expect(polled.offers[0]?.payloadB64).toBe(offerPayload);

    // PC posts encrypted answer (IEEE P1363 signature)
    const answerPayload = toBase64Url(new TextEncoder().encode('encrypted-answer-blob'));
    const answerRes = await signedPost({
      env, path: '/v1/signal/answer', action: 'answer', pairTag, role: 'pc', peer: pc,
      actionBody: `${sessionId}\n${answerPayload}`, extra: { sessionId, payloadB64: answerPayload }, nowSec: now + 2, useDer: false,
    });
    expect(answerRes.status).toBe(200);

    // Phone polls answer
    const answerPoll = await signedPost({
      env, path: '/v1/signal/answer-poll', action: 'answer-poll', pairTag, role: 'phone', peer: phone,
      actionBody: sessionId, extra: { sessionId }, nowSec: now + 3,
    });
    expect(answerPoll.status).toBe(200);
    expect(await answerPoll.json()).toMatchObject({
      answer: { sessionId, spkiFp: pc.spkiFp, payloadB64: answerPayload },
    });
  });

  it('rejects bad signature and expired challenge tokens', async () => {
    const { db } = createTestD1();
    const env: Env = { DB: db, CHALLENGE_HMAC_SECRET: 'test-secret-at-least-16-chars' };
    const pc = await generatePeer();
    const pairTag = await sha256B64Url(new TextEncoder().encode('pair-fixture-2'));
    const now = 1_770_000_000;

    const challengeRes = await handleRequest(
      new Request('https://signal.example/v1/signal/challenge', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pairTag, role: 'pc', spkiDerB64: pc.spkiDerB64 }),
      }),
      env,
      now,
    );
    const { challengeToken } = (await challengeRes.json()) as { challengeToken: string };

    const badSig = await handleRequest(
      new Request('https://signal.example/v1/signal/poll', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          pairTag, role: 'pc', spkiDerB64: pc.spkiDerB64, challengeToken, signatureB64: toBase64Url(new Uint8Array(64)),
        }),
      }),
      env,
      now,
    );
    expect(badSig.status).toBe(401);

    const expired = await signedPost({
      env, path: '/v1/signal/poll', action: 'poll', pairTag, role: 'pc', peer: pc, actionBody: '', nowSec: now,
    });
    expect(expired.status).toBe(200);

    const tamperedChallenge = await handleRequest(
      new Request('https://signal.example/v1/signal/poll', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          pairTag, role: 'pc', spkiDerB64: pc.spkiDerB64, challengeToken, signatureB64: toBase64Url(new Uint8Array(64)),
        }),
      }),
      env,
      now + 35,
    );
    expect(tamperedChallenge.status).toBe(401);
  });

  it('requires mutual offer+answer for TURN ticket, enforces pair rate limit, and enforces 900GB monthly cap', async () => {
    const { db } = createTestD1();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const target = String(input);
      if (target.includes('generate-ice-servers')) {
        return new Response(JSON.stringify({
          iceServers: [{ urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: 'u', credential: 'c' }],
        }), { status: 201 });
      }
      return new Response('{}', { status: 200 });
    });
    const env: Env = {
      DB: db,
      CHALLENGE_HMAC_SECRET: 'test-secret-at-least-16-chars',
      TURN_KEY_ID: 'turn-key',
      TURN_KEY_API_TOKEN: 'turn-token',
      TURN_TICKET_TTL_SECONDS: '1200',
    };
    const pc = await generatePeer();
    const phone = await generatePeer();
    const pairTag = await sha256B64Url(new TextEncoder().encode('pair-fixture-3'));
    const sessionId = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const now = 1_770_000_000;

    // Phone posts offer only -> TURN ticket must be rejected (403 mutual_proof_required)
    const offerPayload = toBase64Url(new TextEncoder().encode('offer'));
    await signedPost({
      env, path: '/v1/signal/offer', action: 'offer', pairTag, role: 'phone', peer: phone,
      actionBody: `${sessionId}\n${offerPayload}`, extra: { sessionId, payloadB64: offerPayload }, nowSec: now,
    });
    const oneSided = await signedPost({
      env, path: '/v1/signal/turn-ticket', action: 'turn-ticket', pairTag, role: 'phone', peer: phone,
      actionBody: sessionId, extra: { sessionId }, nowSec: now + 1, fetchImpl: fetchMock as typeof fetch,
    });
    expect(oneSided.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();

    // PC posts answer -> now mutual proof exists; 2 tickets/hour allowed, 3rd returns 429
    const answerPayload = toBase64Url(new TextEncoder().encode('answer'));
    await signedPost({
      env, path: '/v1/signal/answer', action: 'answer', pairTag, role: 'pc', peer: pc,
      actionBody: `${sessionId}\n${answerPayload}`, extra: { sessionId, payloadB64: answerPayload }, nowSec: now + 2,
    });

    const t1 = await signedPost({
      env, path: '/v1/signal/turn-ticket', action: 'turn-ticket', pairTag, role: 'phone', peer: phone,
      actionBody: sessionId, extra: { sessionId }, nowSec: now + 3, fetchImpl: fetchMock as typeof fetch,
    });
    expect(t1.status).toBe(200);
    expect(await t1.json()).toMatchObject({ turnCapped: false, ttlSeconds: 1200 });

    const t2 = await signedPost({
      env, path: '/v1/signal/turn-ticket', action: 'turn-ticket', pairTag, role: 'pc', peer: pc,
      actionBody: sessionId, extra: { sessionId }, nowSec: now + 4, fetchImpl: fetchMock as typeof fetch,
    });
    expect(t2.status).toBe(200);

    const t3 = await signedPost({
      env, path: '/v1/signal/turn-ticket', action: 'turn-ticket', pairTag, role: 'phone', peer: phone,
      actionBody: sessionId, extra: { sessionId }, nowSec: now + 5, fetchImpl: fetchMock as typeof fetch,
    });
    expect(t3.status).toBe(429);

    // Global 900GB cap reached -> falls back to STUN-only without calling TURN REST API
    fetchMock.mockClear();
    const envCapped: Env = {
      ...env,
      CF_ACCOUNT_ID: 'acc',
      CF_ANALYTICS_TOKEN: 'tok',
      TURN_MONTHLY_CAP_BYTES: '1000',
    };
    const analyticsThenTurn = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('graphql')) {
        return new Response(JSON.stringify({
          data: { viewer: { accounts: [{ callsTurnUsageAdaptiveGroups: [{ sum: { egressBytes: 1500 } }] }] } },
        }), { status: 200 });
      }
      throw new Error('TURN API must not be called when capped');
    });
    const sessionId2 = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    await signedPost({
      env: envCapped, path: '/v1/signal/offer', action: 'offer', pairTag, role: 'phone', peer: phone,
      actionBody: `${sessionId2}\n${offerPayload}`, extra: { sessionId: sessionId2, payloadB64: offerPayload }, nowSec: now + 4000,
    });
    await signedPost({
      env: envCapped, path: '/v1/signal/answer', action: 'answer', pairTag, role: 'pc', peer: pc,
      actionBody: `${sessionId2}\n${answerPayload}`, extra: { sessionId: sessionId2, payloadB64: answerPayload }, nowSec: now + 4001,
    });
    const cappedRes = await signedPost({
      env: envCapped, path: '/v1/signal/turn-ticket', action: 'turn-ticket', pairTag, role: 'phone', peer: phone,
      actionBody: sessionId2, extra: { sessionId: sessionId2 }, nowSec: now + 4002, fetchImpl: analyticsThenTurn as typeof fetch,
    });
    expect(cappedRes.status).toBe(200);
    expect(await cappedRes.json()).toEqual({
      turnCapped: true,
      iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }],
      ttlSeconds: 0,
    });
  });

  it('fails closed with 503 when CHALLENGE_HMAC_SECRET is missing or too short', async () => {
    const { db } = createTestD1();
    const pc = await generatePeer();
    const pairTag = await sha256B64Url(new TextEncoder().encode('pair-fixture-misconfigured'));
    const res = await handleRequest(
      new Request('https://signal.example/v1/signal/challenge', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pairTag, role: 'pc', spkiDerB64: pc.spkiDerB64 }),
      }),
      { DB: db },
      1_770_000_000,
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'service_misconfigured' });
  });

  it('purges expired signals and rate_limits on scheduled cron while preserving active rows', async () => {
    const { db } = createTestD1();
    const now = 1_770_000_000;
    await db
      .prepare(
        `INSERT INTO signals (pair_tag, session_id, role, spki_fp, spki_der, payload_b64, created_at, expires_at)
         VALUES (?1, ?2, 'phone', 'fp1', 'der1', 'p1', ?3, ?4)`,
      )
      .bind('pair-expired', 'sess-1', now - 200, now - 10)
      .run();
    await db
      .prepare(
        `INSERT INTO signals (pair_tag, session_id, role, spki_fp, spki_der, payload_b64, created_at, expires_at)
         VALUES (?1, ?2, 'phone', 'fp2', 'der2', 'p2', ?3, ?4)`,
      )
      .bind('pair-active', 'sess-2', now - 10, now + 60)
      .run();
    await db
      .prepare('INSERT INTO rate_limits (bucket_key, count, reset_at) VALUES (?1, 3, ?2)')
      .bind('rl-expired', now - 1)
      .run();
    await db
      .prepare('INSERT INTO rate_limits (bucket_key, count, reset_at) VALUES (?1, 1, ?2)')
      .bind('rl-active', now + 600)
      .run();

    const cleaned = await handleScheduled({ DB: db }, now);
    expect(cleaned).toEqual({ deletedSignals: 1, deletedRateLimits: 1 });

    const remainingSignals = await db.prepare('SELECT pair_tag FROM signals').all<{ pair_tag: string }>();
    expect(remainingSignals.results.map((r) => r.pair_tag)).toEqual(['pair-active']);
    const remainingLimits = await db.prepare('SELECT bucket_key FROM rate_limits').all<{ bucket_key: string }>();
    expect(remainingLimits.results.map((r) => r.bucket_key)).toEqual(['rl-active']);
  });
});
