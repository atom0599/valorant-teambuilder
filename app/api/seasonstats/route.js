import { getJSON, getCached, setJSON, withLock, hasKV } from '../../../lib/store';
import { isAdmin } from '../../../lib/admin';
import { logAdmin } from '../../../lib/adminLog';
import { TIERS } from '../../../lib/constants';

export const dynamic = 'force-dynamic';

// Cached per-player season stats, independent of any room (the shared room
// persists indefinitely too, but this data is about the player's real
// Valorant performance, not a specific match — same lifetime class as
// /api/records and /api/roster).
const KEY = 'seasonstats:all';
// Current-season tier per player ({ tier: TIERS index | null, tierIcon, at }),
// kept apart from the stats blob above so a tier refresh never clobbers
// season K/D (or vice versa). This is what 전체전적 shows — the tier stored on
// each match record is only a snapshot from import time and could be a peak
// tier fallback, not what the player is this season.
const TIERS_KEY = 'seasonstats:tiers';

export async function GET() {
  try {
    const [stats, tiers] = await Promise.all([getCached(KEY, 60000), getCached(TIERS_KEY, 60000)]);
    return Response.json({ stats: stats || {}, tiers: tiers || {}, persistent: hasKV }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return Response.json({ error: String(e), stats: {}, tiers: {} }, { status: 502 });
  }
}

// body: { id: '닉네임#태그', data: {...} } — merges one player's stats into the shared cache
// body: { id: '닉네임#태그', tier: { tier, tierIcon, at } } — sets one player's current-season tier
// body: { id, tier: { manual: true, peak, ... } } — 관리자 전용: API로 조회가 안 되는
//   계정(오래 게임을 안 해서 HenrikDev가 못 찾는 휴면 계정)의 최고 티어를 직접 넣는다.
// body: { id, clearManual: true } — 관리자 전용: 직접 넣은 티어를 지운다.
export async function POST(request) {
  const body = await request.json().catch(() => null);
  if (!body?.id || (!body?.data && !body?.tier && !body?.clearManual)) return Response.json({ error: 'id and data (or tier) required' }, { status: 400 });
  const manual = !!(body.tier?.manual || body.clearManual);
  if (manual && !isAdmin(request)) return Response.json({ error: 'admin only' }, { status: 403 });
  if (body.tier?.manual && !(Number.isInteger(body.tier.peak) && body.tier.peak >= 0 && body.tier.peak < TIERS.length)) {
    return Response.json({ error: 'invalid tier' }, { status: 400 });
  }

  return withLock(body.data ? KEY : TIERS_KEY, async () => {
  try {
    if (body.clearManual) {
      const tiers = (await getJSON(TIERS_KEY)) || {};
      if (tiers[body.id]?.manual) {
        delete tiers[body.id];
        await setJSON(TIERS_KEY, tiers);
        await logAdmin('티어 직접 입력 삭제', body.id);
      }
      return Response.json({ tiers, persistent: hasKV });
    }
    if (body.tier) {
      const tiers = (await getJSON(TIERS_KEY)) || {};
      tiers[body.id] = body.tier;
      await setJSON(TIERS_KEY, tiers);
      if (body.tier.manual) await logAdmin('티어 직접 입력', `${body.id} → ${TIERS[body.tier.peak].label}`);
      return Response.json({ tiers, persistent: hasKV });
    }
    const all = (await getJSON(KEY)) || {};
    all[body.id] = body.data;
    await setJSON(KEY, all);
    return Response.json({ stats: all, persistent: hasKV });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 502 });
  }
  });
}
