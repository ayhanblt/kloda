import { readTurnUsage, saveTurnUsage } from './db.js';
import type { Env, IceServer } from './types.js';

const DEFAULT_CAP_BYTES = 900 * 1024 * 1024 * 1024; // 900 GiB monthly hard cap
const DEFAULT_TTL_SECONDS = 1200; // 20 min ephemeral ticket
const ANALYTICS_REFRESH_SEC = 600; // 10 min cache

export const STUN_SERVERS: IceServer[] = [{ urls: ['stun:stun.cloudflare.com:3478'] }];

export function monthKey(nowSec: number): string {
  const date = new Date(nowSec * 1000);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

function monthlyCapBytes(env: Env): number {
  const parsed = Number(env.TURN_MONTHLY_CAP_BYTES ?? DEFAULT_CAP_BYTES);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_CAP_BYTES;
}

function ticketTtl(env: Env): number {
  const parsed = Number(env.TURN_TICKET_TTL_SECONDS ?? DEFAULT_TTL_SECONDS);
  if (!Number.isFinite(parsed)) return DEFAULT_TTL_SECONDS;
  return Math.min(1800, Math.max(900, Math.floor(parsed)));
}

async function fetchMonthlyTurnEgress(env: Env, month: string, fetchImpl: typeof fetch): Promise<number | null> {
  if (!env.CF_ACCOUNT_ID || !env.CF_ANALYTICS_TOKEN) return null;
  const start = `${month}-01T00:00:00Z`;
  const query = `query ($accountTag: string!, $start: Time!) {
    viewer {
      accounts(filter: { accountTag: $accountTag }) {
        callsTurnUsageAdaptiveGroups(limit: 10, filter: { datetime_geq: $start }) {
          sum { egressBytes }
        }
      }
    }
  }`;
  try {
    const response = await fetchImpl('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query, variables: { accountTag: env.CF_ACCOUNT_ID, start } }),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as {
      data?: { viewer?: { accounts?: Array<{ callsTurnUsageAdaptiveGroups?: Array<{ sum?: { egressBytes?: number } }> }> } };
    };
    const groups = json.data?.viewer?.accounts?.[0]?.callsTurnUsageAdaptiveGroups ?? [];
    return groups.reduce((acc, item) => acc + (Number(item.sum?.egressBytes ?? 0) || 0), 0);
  } catch {
    return null;
  }
}

export async function issueTurnTicket(
  env: Env,
  nowSec: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ turnCapped: boolean; iceServers: IceServer[]; ttlSeconds: number }> {
  const month = monthKey(nowSec);
  const cap = monthlyCapBytes(env);
  const ttl = ticketTtl(env);
  let usage = (await readTurnUsage(env.DB, month)) ?? {
    month_key: month,
    reported_bytes: 0,
    issued_tickets: 0,
    updated_at: 0,
  };
  if (nowSec - usage.updated_at >= ANALYTICS_REFRESH_SEC) {
    const remoteBytes = await fetchMonthlyTurnEgress(env, month, fetchImpl);
    if (remoteBytes !== null) {
      usage = { ...usage, reported_bytes: Math.max(usage.reported_bytes, remoteBytes), updated_at: nowSec };
      await saveTurnUsage(env.DB, usage);
    }
  }
  if (usage.reported_bytes >= cap) {
    return { turnCapped: true, iceServers: STUN_SERVERS, ttlSeconds: 0 };
  }
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) {
    return { turnCapped: false, iceServers: STUN_SERVERS, ttlSeconds: 0 };
  }
  const response = await fetchImpl(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ttl }),
    },
  );
  if (!response.ok) {
    throw new Error(`turn_upstream_${response.status}`);
  }
  const payload = (await response.json()) as { iceServers?: IceServer[] };
  const servers = Array.isArray(payload.iceServers) && payload.iceServers.length > 0 ? payload.iceServers : STUN_SERVERS;
  await saveTurnUsage(env.DB, {
    ...usage,
    issued_tickets: usage.issued_tickets + 1,
    updated_at: usage.updated_at === 0 ? nowSec : usage.updated_at,
  });
  return { turnCapped: false, iceServers: servers, ttlSeconds: ttl };
}
