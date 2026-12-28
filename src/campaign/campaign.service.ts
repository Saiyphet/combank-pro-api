import { Injectable } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { fetchAll } from '../supabase/fetch-all';
import { AppError, must, throwRpcError } from '../common/app-error';
import { AdminActor, isManager } from '../common/auth.guards';
import { FulfillmentDto } from '../admin/admin.dto';
import {
    AdjustSpinsDto,
    CreateCampaignDto,
    CreatePrizeDto,
    CreateStakeDto,
    CreateWheelDto,
    UpdatePrizeDto,
    UpdateStakeDto,
    UpdateWheelDto,
    ListCampaignPlayersQuery,
    ListCampaignSpinsQuery,
    MySpinsQuery,
    SetHandsDto,
    WinnersQuery,
    LeaderboardQuery,
    UpdateCampaignDto,
} from './campaign.dto';

interface CampaignRow {
    id: string;
    code: string;
    name: string;
    status: 'COMING_SOON' | 'OPEN' | 'ENDED';
    date_label: string | null;
    image_url: string | null;
    sort_order: number;
    hands_sheet_url?: string | null;
}

interface WheelRow {
    id: string;
    code: string;
    name: string;
    vip_days: number;
    sort_order: number;
    is_active: boolean;
    final_round: boolean;
    final_one_spin_per_player: boolean;
    final_started_at: string | null;
    stakes: { id: string; code: string; hands_per_spin: number; sort_order: number }[];
}

interface OddsRow {
    wheel_code: string;
    code: string;
    prize_type: string;
    name: string;
    value_lak: number | null;
    image_url: string | null;
    sort_order: number;
    qty_total: number;
    qty_remaining: number;
    weight_bp: number;
    odds_mode: 'WEIGHT' | 'QUANTITY';
    odds_pct: number | string | null;
}

interface StatusRow {
    player_id: string;
    username: string;
    display_name: string;
    xpoker_player_id: string;
    is_active: boolean;
    club_code: string | null;
    club_name: string | null;
    wheel_code: string;
    wheel_sort: number;
    earned_from_hands: number;
    adjusted: number;
    used: number;
    remaining: number;
}

interface SpinListRow {
    spin_id: string;
    wheel_code: string;
    wheel_name: string;
    player_id: string;
    username: string;
    display_name: string;
    xpoker_player_id: string;
    club_code: string | null;
    club_name: string | null;
    prize_code: string;
    prize_type: string;
    prize_name: string;
    prize_value_lak: number | null;
    vip_days: number;
    spun_at: string;
    fulfillment_status: 'PENDING' | 'DELIVERED' | 'CANCELLED';
    delivered_by: string | null;
    delivered_at: string | null;
    note: string | null;
    club_codes?: string[] | null;
}

interface RpcSpin {
    spin_id: string;
    wheel: string;
    spun_at: string;
    vip_days: number;
    remaining: number;
    phase?: 'NORMAL' | 'FINAL';
    prize: { code: string; type: string; name: string; value_lak: number | null; image_url: string | null };
}

interface PlayerRef {
    id: string;
    username: string;
    displayName: string;
    xpokerPlayerId: string;
    isActive: boolean;
    club: { code: string; name: string | null } | null;
    clubs: { code: string; name: string }[];
    clubCodes: string[];
}

/** รายชื่อผู้ได้รางวัลที่ผู้เล่นดูได้ (ล่าสุด) */
const WINNERS_SHOWN = 20;

@Injectable()
export class CampaignService {
    constructor(private readonly sb: SupabaseService) { }

    // =========================== ผู้เล่น ===========================

    /** การ์ดหน้าแรก — ทุกโปร (ไม่ต้อง login) */
    async listCards() {
        const rows = must(
            await this.sb.db.from('ld_campaigns').select('*').order('sort_order').order('created_at'),
        ) as CampaignRow[];
        return rows.map(card);
    }

    /** ข้อมูลแคมเปญ + วงล้อ + ระดับโต๊ะ + รายการรางวัล + ยอดรวมของวง (ต้อง login โปรนี้) */
    async publicInfo(code: string) {
        const camp = await this.playerCampaign(code);
        const [wheels, odds] = await Promise.all([this.wheels(camp.id), this.odds(camp.code)]);
        const spinCounts = await this.spinCounts(wheels.map((w) => w.id));
        return {
            ...card(camp),
            wheels: wheels.map((w) => {
                const prizes = odds.filter((o) => o.wheel_code === w.code);
                return {
                    code: w.code,
                    name: w.name,
                    vipDays: w.vip_days,
                    isOpen: w.is_active,
                    stakes: w.stakes.map((s) => ({ stake: s.code, handsPerSpin: s.hands_per_spin })),
                    ...finalInfo(w),
                    /** วงนี้ถูกหมุนไปแล้วกี่รอบ (ผู้เล่นทุกคนรวมกัน) */
                    totalSpins: spinCounts.get(w.id) ?? 0,
                    totalPrizes: prizes.reduce((a, p) => a + p.qty_total, 0),
                    totalRemaining: prizes.reduce((a, p) => a + p.qty_remaining, 0),
                    segments: prizes.map((p, i) => ({
                        slot: i + 1,
                        code: p.code,
                        type: p.prize_type,
                        name: p.name,
                        valueLak: p.value_lak,
                        imageUrl: p.image_url,
                        vipDays: w.vip_days,
                        /** จำนวนทั้งหมดของรางวัลนี้ (ค่าคงที่ ไม่นับลงตามการหมุน) */
                        qtyTotal: p.qty_total,
                        // ไม่ส่งจำนวนที่เหลือ / ออกแล้ว / % ของแต่ละรางวัล (กันผู้เล่นเก็บสิทธิ์ไว้หมุนตอนรางวัลเล็กหมด)
                        // ยอดรวมของวงอยู่ที่ totalPrizes / totalRemaining
                    })),
                };
            }),
        };
    }

    async tierStandings(playerId: string, code: string, wheelCode: string, stake?: string) {
        const wheel = await this.wheel(await this.campaign(code), wheelCode);
        const selected = stake ? normStake(stake) : null;
        const tables = selected ? wheel.stakes.filter(table => table.code === selected) : wheel.stakes;
        if (selected && !tables.length) throw new AppError(404, 'STAKE_NOT_FOUND');
        // Filter before aggregating and ranking, so players outside the overall top 20 can still lead a table.
        const stakes = tables.map(table => table.id);
        type Hand = { player_id: string; hands: number; player: { display_name: string } };
        const hands = stakes.length ? await fetchAll<Hand>((from, to) =>
            this.sb.db.from('ld_player_hands')
                .select('player_id, hands, player:ld_players!inner(display_name,is_active)')
                .in('stake_id', stakes).eq('player.is_active', true).gt('hands', 0)
                .order('player_id').order('stake_id').range(from, to).overrideTypes<Hand[], { merge: false }>(),
        ) : [];
        const players = new Map<string, { id: string; name: string; hands: number }>();
        for (const row of hands) {
            const player = players.get(row.player_id);
            if (player) player.hands += Number(row.hands);
            else {
                players.set(row.player_id, { id: row.player_id, name: maskName(row.player.display_name), hands: Number(row.hands) });
            }
        }
        const sorted = [...players.values()].sort((a, b) => b.hands - a.hands || a.id.localeCompare(b.id));
        let rank = 0;
        const ranked = sorted.map((player, i) => {
            if (!i || player.hands !== sorted[i - 1].hands) rank = i + 1;
            return { rank, name: player.name, hands: player.hands, isMe: player.id === playerId };
        });
        return {
            rows: ranked.slice(0, 20), me: ranked.find(row => row.isMe) ?? null,
            stake: selected, stakes: wheel.stakes.map(table => table.code),
        };
    }

    /**
     * ผู้ได้รางวัลล่าสุด (ทุกคน) สำหรับโชว์บนหน้าเว็บ — ชื่อและ X-Poker ID ของคนอื่นถูกปิดบางส่วน · ไม่บอก club
     * ไม่รวมรายการที่ admin ยกเลิก · isMe = รายการของผู้เล่นที่เรียกเอง
     * ดูได้แค่ 20 รายการล่าสุด (WINNERS_SHOWN) — กันนับย้อนหลังจนรู้ว่ารางวัลไหนเหลือเท่าไร
     */
    async winners(playerId: string, code: string, q: WinnersQuery) {
        const camp = await this.playerCampaign(code);
        let query = this.sb.db
            .from('ld_wheel_spin_list')
            .select('spin_id, player_id, wheel_code, wheel_name, xpoker_player_id, display_name, prize_code, prize_type, prize_name, prize_value_lak, vip_days, spun_at')
            .eq('campaign_code', camp.code)
            .neq('fulfillment_status', 'CANCELLED');
        if (q.wheel) query = query.eq('wheel_code', q.wheel.trim().toLowerCase());
        const { data, error } = await query.order('spun_at', { ascending: false }).limit(WINNERS_SHOWN);
        if (error) throw error;

        // กรองและแบ่งหน้าภายใน 20 รายการล่าสุดเท่านั้น — ตัวกรองใด ๆ ก็ดูรายการเก่ากว่านั้นไม่ได้
        const min = q.minValueLak;
        const latest = (data ?? []) as SpinListRow[];
        const shown = min ? latest.filter((r) => Number(r.prize_value_lak ?? 0) >= min) : latest;
        const from = (q.page - 1) * q.limit;

        return {
            campaign: camp.code,
            total: shown.length,
            page: q.page,
            limit: q.limit,
            items: shown.slice(from, from + q.limit).map((r) => ({
                wheel: r.wheel_code,
                wheelName: r.wheel_name,
                // ปิดชื่อและ ID ของคนอื่น (เหมือนกระดานอันดับ) · รายการของตัวเองเห็นเต็ม
                player: r.player_id === playerId
                    ? { displayName: r.display_name, xpokerPlayerId: r.xpoker_player_id }
                    : { displayName: maskName(r.display_name), xpokerPlayerId: maskId(r.xpoker_player_id) },
                isMe: r.player_id === playerId,
                prize: { code: r.prize_code, type: r.prize_type, name: r.prize_name, valueLak: r.prize_value_lak },
                vipDays: r.vip_days,
                spunAt: r.spun_at,
            })),
        };
    }

    /**
     * อันดับผู้เล่นตาม hands แยกระดับโต๊ะ — ชื่อ + X-Poker ID เหมือนหน้า winners · ไม่บอก club
     * ไม่นับ account ที่ปิด / ผู้เล่นทดสอบ TEST-% / hands = 0 · hands เท่ากันได้อันดับเดียวกัน
     * โปรที่แบ่งรอบแล้ว: ค่าเริ่มต้น = รอบปัจจุบัน (เรียงตาม hands ของรอบ) · ?round=1 = อันดับสุดท้ายของรอบเก่า
     */
    async leaderboard(playerId: string, code: string, wheelCode: string, q: LeaderboardQuery) {
        const camp = await this.playerCampaign(code);
        const w = await this.wheel(camp, wheelCode);
        let stakes = w.stakes;
        if (q.stake) {
            stakes = stakes.filter((s) => s.code === q.stake!.trim());
            if (!stakes.length) throw new AppError(404, 'STAKE_NOT_FOUND', { stake: q.stake });
        }

        const rounds = must(
            await this.sb.db.from('ld_hand_rounds').select('id, round_no, label, started_at').eq('campaign_id', camp.id).order('round_no'),
        ) as { id: string; round_no: number; label: string | null; started_at: string }[];
        const current = rounds.at(-1) ?? null;
        let round = current;
        if (q.round !== undefined) {
            round = rounds.find((r) => r.round_no === q.round) ?? null;
            if (!round) throw new AppError(404, 'ROUND_NOT_FOUND', { round: q.round });
        }
        const isCurrent = !!round && round.id === current?.id;

        // ยังไม่แบ่งรอบ = ใช้ยอดรวม · แบ่งแล้ว = ยอดของรอบที่เลือก
        const table = round ? 'ld_round_hands' : 'ld_player_hands';
        const PLAYER = 'player:ld_players!inner(display_name, xpoker_player_id, is_active)';
        const base = (select: string, stakeId: string, opts?: { count: 'exact'; head?: boolean }) => {
            let qb = this.sb.db
                .from(table)
                .select(select, opts)
                .eq('stake_id', stakeId)
                .gt('hands', 0)
                .eq('player.is_active', true)
                .not('player.xpoker_player_id', 'like', 'TEST-%');
            if (round) qb = qb.eq('round_id', round.id);
            return qb;
        };
        const countAbove = async (stakeId: string, hands: number) => {
            const { count, error } = await base(`player_id, ${PLAYER}`, stakeId, { count: 'exact', head: true }).gt('hands', hands);
            if (error) throw error;
            return count ?? 0;
        };

        type Row = { player_id: string; hands: number; player: { display_name: string; xpoker_player_id: string } };
        const result = await Promise.all(
            stakes.map(async (st) => {
                const page = (from: number, to: number) =>
                    base(`player_id, hands, ${PLAYER}`, st.id)
                        .order('hands', { ascending: false })
                        .order('updated_at', { ascending: true })
                        .order('player_id', { ascending: true })
                        .range(from, to) as unknown as PromiseLike<{ data: Row[] | null; error: unknown }>;
                // ไม่ใส่ limit = ทุกคน (ดึงทีละ 1000 จนครบ)
                const rows = q.limit ? must(await page(0, q.limit - 1)) as Row[] : await fetchAll<Row>(page);
                const total = q.limit
                    ? ((await base(`player_id, ${PLAYER}`, st.id, { count: 'exact', head: true })).count ?? 0)
                    : rows.length;

                // รอบปัจจุบัน: แนบยอดรวมทุกรอบ (ใช้คิดสิทธิ์) ให้ด้วย
                const totals = new Map<string, number>();
                if (round && isCurrent) {
                    const ids = [...new Set([...rows.map((r) => r.player_id), playerId])];
                    for (let i = 0; i < ids.length; i += 300) {
                        const part = must(
                            await this.sb.db.from('ld_player_hands').select('player_id, hands').eq('stake_id', st.id).in('player_id', ids.slice(i, i + 300)),
                        ) as { player_id: string; hands: number }[];
                        part.forEach((t) => totals.set(t.player_id, t.hands));
                    }
                }
                const withTotal = round && isCurrent;

                // อันดับแบบ 1,2,2,4 (hands เท่ากัน = อันดับเท่ากัน)
                let rank = 0;
                const items = rows.map((r, i) => {
                    if (i === 0 || r.hands !== rows[i - 1].hands) rank = i + 1;
                    return {
                        rank,
                        displayName: r.player.display_name,
                        xpokerPlayerId: r.player.xpoker_player_id,
                        hands: r.hands,
                        ...(withTotal ? { totalHands: totals.get(r.player_id) ?? r.hands } : {}),
                        isMe: r.player_id === playerId,
                    };
                });

                let mineQ = this.sb.db.from(table).select('hands').eq('player_id', playerId).eq('stake_id', st.id);
                if (round) mineQ = mineQ.eq('round_id', round.id);
                const mine = must(await mineQ.maybeSingle()) as { hands: number } | null;
                const myHands = mine?.hands ?? 0;
                return {
                    stake: st.code,
                    handsPerSpin: st.hands_per_spin,
                    totalPlayers: total,
                    items,
                    me: {
                        rank: myHands > 0 ? (await countAbove(st.id, myHands)) + 1 : null,
                        hands: myHands,
                        ...(withTotal ? { totalHands: totals.get(playerId) ?? 0 } : {}),
                    },
                };
            }),
        );
        return {
            campaign: camp.code,
            wheel: w.code,
            wheelName: w.name,
            // null = โปรนี้ไม่ได้แบ่งรอบ (hands = ยอดรวม)
            round: round ? { roundNo: round.round_no, label: round.label, startedAt: round.started_at, isCurrent } : null,
            rounds: rounds.map((r) => ({ roundNo: r.round_no, label: r.label, startedAt: r.started_at, isCurrent: r.id === current?.id })),
            stakes: result,
        };
    }

    /** ประวัติรางวัลของผู้เล่นคนนี้เท่านั้น (จาก token) — แบ่งหน้า + กรองวงได้ */
    async mySpins(playerId: string, code: string, q: MySpinsQuery) {
        const camp = await this.playerCampaign(code);
        let query = this.sb.db
            .from('ld_wheel_spin_list')
            .select('spin_id, wheel_code, wheel_name, prize_code, prize_type, prize_name, prize_value_lak, vip_days, spun_at, fulfillment_status, delivered_at', { count: 'exact' })
            .eq('campaign_code', camp.code)
            .eq('player_id', playerId);
        if (q.wheel) query = query.eq('wheel_code', q.wheel.trim().toLowerCase());
        const from = (q.page - 1) * q.limit;
        const { data, error, count } = await query
            .order('spun_at', { ascending: false })
            .range(from, from + q.limit - 1);
        if (error) throw error;

        const rows = (data ?? []) as SpinListRow[];
        // สรุปของผู้เล่นคนนี้: หมุนไปกี่ครั้ง / ได้เงินรวม / VIP รวม (ทุกหน้า)
        const all = must(
            await this.sb.db
                .from('ld_wheel_spin_list')
                .select('wheel_code, prize_type, prize_value_lak, vip_days, fulfillment_status')
                .eq('campaign_code', camp.code)
                .eq('player_id', playerId),
        ) as SpinListRow[];
        const valid = all.filter((s) => s.fulfillment_status !== 'CANCELLED');

        return {
            campaign: camp.code,
            summary: {
                totalSpins: all.length,
                byWheel: all.reduce<Record<string, number>>((m, s) => ((m[s.wheel_code] = (m[s.wheel_code] ?? 0) + 1), m), {}),
                totalCashLak: valid.filter((s) => s.prize_type === 'CASH').reduce((a, s) => a + Number(s.prize_value_lak ?? 0), 0),
                totalVipDays: valid.reduce((a, s) => a + s.vip_days, 0),
            },
            total: count ?? 0,
            page: q.page,
            limit: q.limit,
            items: rows.map((r) => ({
                spinId: r.spin_id,
                wheel: r.wheel_code,
                wheelName: r.wheel_name,
                spunAt: r.spun_at,
                prize: { code: r.prize_code, type: r.prize_type, name: r.prize_name, valueLak: r.prize_value_lak },
                vipDays: r.vip_days,
                fulfillmentStatus: r.fulfillment_status,
                deliveredAt: r.delivered_at,
            })),
        };
    }

    /** สิทธิ์ของผู้เล่น: เหลือกี่ครั้งต่อวง + hands แต่ละระดับโต๊ะ + อีกกี่ hands ได้สิทธิ์ถัดไป + ประวัติหมุน */
    async myStatus(playerId: string, code: string) {
        const camp = await this.playerCampaign(code);
        const d = await this.playerDetail(camp, playerId, false);
        return {
            campaign: camp.code,
            status: camp.status,
            totalRemaining: d.totalRemaining,
            wheels: d.wheels.map(({ adjusted: _a, ...w }) => w),
            spins: d.spins.map((s) => ({
                spinId: s.spinId,
                wheel: s.wheel,
                spunAt: s.spunAt,
                prize: s.prize,
                vipDays: s.vipDays,
                fulfillmentStatus: s.fulfillmentStatus,
            })),
        };
    }

    async spin(playerId: string, code: string, wheelCode: string) {
        const { data, error } = await this.sb.db.rpc('ld_spin_wheel', {
            p_player_id: playerId,
            p_campaign_code: code,
            p_wheel_code: wheelCode.trim().toLowerCase(),
        });
        if (error) throwRpcError(error);
        const r = data as RpcSpin;

        // ลำดับช่องบนวงล้อ = ลำดับ segments ของ GET /campaigns/:code (รางวัลที่หมดยังอยู่บนวง)
        const odds = (await this.odds(code)).filter((o) => o.wheel_code === r.wheel);
        const slot = odds.findIndex((o) => o.code === r.prize.code) + 1 || null;

        return {
            spinId: r.spin_id,
            wheel: r.wheel,
            slot,
            spunAt: r.spun_at,
            vipDays: r.vip_days,
            remaining: r.remaining,
            /** NORMAL / FINAL (รอบสุดท้าย: รางวัลที่เหลือโอกาสเท่ากัน) */
            phase: r.phase ?? 'NORMAL',
            prize: {
                code: r.prize.code,
                type: r.prize.type,
                name: r.prize.name,
                valueLak: r.prize.value_lak,
                imageUrl: r.prize.image_url,
            },
        };
    }

    // =========================== admin ===========================

    async adminList(actor?: AdminActor) {
        const camps = must(
            await this.sb.db.from('ld_campaigns').select('*').order('sort_order').order('created_at'),
        ) as CampaignRow[];
        return Promise.all(
            camps.map(async (c) => ({
                ...card(c),
                handsSheetUrl: isManager(actor) ? (c.hands_sheet_url ?? null) : undefined,
                wheels: (await this.wheels(c.id)).map((w) => ({
                    code: w.code,
                    name: w.name,
                    vipDays: w.vip_days,
                    isActive: w.is_active,
                    stakes: w.stakes.map((s) => ({ stake: s.code, handsPerSpin: s.hands_per_spin })),
                })),
            })),
        );
    }

    /**
     * แก้แคมเปญ / การ์ดหน้าแรก (SUPER): status COMING_SOON | OPEN | ENDED, name, dateLabel, imageUrl, sortOrder
     * ใช้ปิด Halloween ด้วย: PATCH /admin/campaigns/halloween-2026 { status: "ENDED" }
     */
    async updateCampaign(adminId: string, code: string, dto: UpdateCampaignDto) {
        await this.requireSuper(adminId);
        const camp = await this.campaign(code);
        const patch: Record<string, unknown> = {};
        if (dto.status !== undefined) patch.status = dto.status;
        if (dto.name !== undefined) patch.name = dto.name.trim();
        if (dto.dateLabel !== undefined) patch.date_label = dto.dateLabel?.trim() || null;
        if (dto.imageUrl !== undefined) patch.image_url = dto.imageUrl?.trim() || null;
        if (dto.sortOrder !== undefined) patch.sort_order = dto.sortOrder;
        if (dto.handsSheetUrl !== undefined) patch.hands_sheet_url = dto.handsSheetUrl.trim() || null;
        if (!Object.keys(patch).length) throw new AppError(400, 'NOTHING_TO_UPDATE');
        const row = must(
            await this.sb.db.from('ld_campaigns').update(patch).eq('id', camp.id).select('*').single(),
        ) as CampaignRow;
        return card(row);
    }

    /** เพิ่ม/ตั้ง hands → คืนรายละเอียดผู้เล่นพร้อมสิทธิ์ที่คำนวณใหม่ */
    async setHands(adminId: string, code: string, dto: SetHandsDto) {
        const camp = await this.campaign(code);
        const player = await this.playerByXpokerId(dto.xpokerPlayerId);
        const { error } = await this.sb.db.rpc('ld_set_hands', {
            p_campaign_code: camp.code,
            p_player_id: player.id,
            p_entries: dto.entries.map((e) => ({ stake: e.stake.trim(), hands: e.hands })),
            p_mode: dto.mode ?? 'ADD',
            p_source: 'ADMIN',
            p_admin_id: adminId,
            p_note: dto.note?.trim() || null,
        });
        if (error) throwRpcError(error);
        return this.playerDetail(camp, player.id, true);
    }

    async adjustSpins(adminId: string, code: string, dto: AdjustSpinsDto) {
        const camp = await this.campaign(code);
        const player = await this.playerByXpokerId(dto.xpokerPlayerId);
        const { error } = await this.sb.db.rpc('ld_adjust_spins', {
            p_campaign_code: camp.code,
            p_player_id: player.id,
            p_wheel_code: dto.wheel.trim().toLowerCase(),
            p_delta: dto.delta,
            p_reason: dto.reason.trim(),
            p_admin_id: adminId,
        });
        if (error) throwRpcError(error);
        return this.playerDetail(camp, player.id, true);
    }

    /**
     * ผู้เล่นทุก account (ยังไม่มี hands = 0 ทุกวง) — 1 แถวต่อคน
     * ?joined=YES = เฉพาะคนที่ร่วมแคมเปญแล้ว (มี hands / ถูกเพิ่มสิทธิ์ / เคยหมุน)
     */
    async listPlayers(code: string, q: ListCampaignPlayersQuery, actor?: AdminActor) {
        const camp = await this.campaign(code);
        const clubAdmin = actor?.role === 'ADMIN' ? actor.club!.code.toLowerCase() : null;
        const [wheels, players, rows] = await Promise.all([
            this.wheels(camp.id),
            fetchAll<PlayerViewRow>((from, to) => {
                let qb = this.sb.db.from('ld_admin_players').select(PLAYER_SELECT);
                // admin club เห็นแค่ผู้เล่นที่ผูกกับ club ตัวเอง
                if (clubAdmin) qb = qb.contains('club_codes', [clubAdmin]);
                return qb.order('username').range(from, to);
            }),
            fetchAll<StatusRow>((from, to) =>
                this.sb.db
                    .from('ld_player_wheel_status')
                    .select('player_id, wheel_code, earned_from_hands, adjusted, used, remaining')
                    .eq('campaign_code', camp.code)
                    .order('player_id')
                    .order('wheel_code')
                    .range(from, to) as never,
            ),
        ]);

        const byPlayer = new Map<string, StatusRow[]>();
        for (const r of rows) byPlayer.set(r.player_id, [...(byPlayer.get(r.player_id) ?? []), r]);

        let items = players.map((p) => {
            const list = byPlayer.get(p.id) ?? [];
            const ws = wheels.map((w) => {
                const r = list.find((x) => x.wheel_code === w.code);
                return {
                    code: w.code,
                    earned: r ? r.earned_from_hands + r.adjusted : 0,
                    used: r?.used ?? 0,
                    remaining: r?.remaining ?? 0,
                };
            });
            return {
                playerId: p.id,
                username: p.username,
                displayName: p.display_name,
                xpokerPlayerId: p.xpoker_player_id,
                isActive: p.is_active,
                ...clubFields(toPlayerRef(p), actor),
                clubCodes: p.club_codes ?? [],
                joined: list.length > 0,
                totalRemaining: ws.reduce((a, w) => a + w.remaining, 0),
                totalUsed: ws.reduce((a, w) => a + w.used, 0),
                wheels: ws,
            };
        });

        if (!clubAdmin) {
            if (q.club?.trim().toLowerCase() === 'none') items = items.filter((e) => !e.clubCodes.length);
            else if (q.club) items = items.filter((e) => e.clubCodes.includes(q.club!.trim().toLowerCase()));
        }
        if (q.q) {
            const t = q.q.trim().toLowerCase();
            items = items.filter(
                (e) =>
                    e.username.includes(t) ||
                    e.xpokerPlayerId.toLowerCase().includes(t) ||
                    e.displayName.toLowerCase().includes(t),
            );
        }
        if (q.joined === 'YES') items = items.filter((e) => e.joined);
        if (q.joined === 'NO') items = items.filter((e) => !e.joined);
        if (q.hasSpins === 'YES') items = items.filter((e) => e.totalRemaining > 0);
        if (q.hasSpins === 'NO') items = items.filter((e) => e.totalRemaining === 0);
        // ร่วมแคมเปญแล้วขึ้นก่อน → สิทธิ์เหลือมากก่อน
        items.sort((a, b) => Number(b.joined) - Number(a.joined) || b.totalRemaining - a.totalRemaining || a.username.localeCompare(b.username));

        const from = (q.page - 1) * q.limit;
        return {
            total: items.length,
            page: q.page,
            limit: q.limit,
            items: items.slice(from, from + q.limit).map(({ clubCodes: _c, ...e }) => e),
        };
    }

    /** รายละเอียดผู้เล่น — ใส่ playerId (uuid) หรือ X-Poker ID ก็ได้ (ยังไม่ร่วมแคมเปญก็ดูได้ ค่าเป็น 0) */
    async getPlayer(code: string, idOrXpokerId: string, actor?: AdminActor) {
        const camp = await this.campaign(code);
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrXpokerId);
        const ref = isUuid ? await this.playerById(idOrXpokerId) : await this.playerByXpokerId(idOrXpokerId);
        if (actor?.role !== 'ADMIN') {
            const d = await this.playerDetail(camp, ref.id, true);
            return { ...d, player: { ...d.player, ...clubFields(ref, actor) } };
        }

        // admin club: เฉพาะผู้เล่นที่ผูกกับ club ตัวเอง (ไม่ใช่ = 404 ไม่บอกว่ามีอยู่)
        if (!ref.clubCodes.includes(actor.club!.code.toLowerCase())) throw new AppError(404, 'PLAYER_NOT_FOUND');
        const d = await this.playerDetail(camp, ref.id, false);
        const count = (st: string) => d.spins.filter((s) => s.fulfillmentStatus === st).length;
        // เห็น hands / สิทธิ์ / หมุนกี่ครั้ง / สถานะจ่าย — ไม่เห็นชื่อรางวัล มูลค่า VIP ประวัติการแก้ และ club อื่น
        return {
            campaign: d.campaign,
            player: {
                id: ref.id,
                username: ref.username,
                displayName: ref.displayName,
                xpokerPlayerId: ref.xpokerPlayerId,
                isActive: ref.isActive,
                ...clubFields(ref, actor),
            },
            totalRemaining: d.totalRemaining,
            wheels: d.wheels.map((w) => ({
                code: w.code,
                name: w.name,
                isOpen: w.isOpen,
                spinsEarned: w.spinsFromHands + w.adjusted,
                used: w.used,
                remaining: w.remaining,
                stakes: w.stakes,
            })),
            spins: {
                total: d.spins.length,
                spun: d.spins.length > 0,
                PENDING: count('PENDING'),
                DELIVERED: count('DELIVERED'),
                CANCELLED: count('CANCELLED'),
            },
        };
    }

    async listSpins(code: string, q: ListCampaignSpinsQuery) {
        const camp = await this.campaign(code);
        let query = this.sb.db
            .from('ld_wheel_spin_list')
            .select('*', { count: 'exact' })
            .eq('campaign_code', camp.code);
        if (q.wheel) query = query.eq('wheel_code', q.wheel.trim().toLowerCase());
        if (q.fulfillment) query = query.eq('fulfillment_status', q.fulfillment);
        if (q.club?.trim().toLowerCase() === 'none') query = query.is('club_codes', null);
        else if (q.club) query = query.contains('club_codes', [q.club.trim().toLowerCase()]);
        if (q.q) {
            const t = `%${escapeLike(q.q.trim()).replace(/[,()]/g, '')}%`;
            query = query.or(`username.ilike.${t},xpoker_player_id.ilike.${t},display_name.ilike.${t}`);
        }
        const from = (q.page - 1) * q.limit;
        const { data, error, count } = await query
            .order('spun_at', { ascending: false })
            .range(from, from + q.limit - 1);
        if (error) throw error;
        return { total: count ?? 0, page: q.page, limit: q.limit, items: (data as SpinListRow[]).map(mapSpin) };
    }

    /** ส่งมอบรางวัล (เงินสด + VIP) — DELIVERED / CANCELLED / PENDING */
    async updateFulfillment(adminId: string, spinId: string, dto: FulfillmentDto) {
        const delivered = dto.status === 'DELIVERED';
        const patch: Record<string, unknown> = {
            fulfillment_status: dto.status,
            delivered_by: delivered ? adminId : null,
            delivered_at: delivered ? new Date().toISOString() : null,
        };
        if (dto.note !== undefined) patch.note = dto.note;
        const updated = must(
            await this.sb.db.from('ld_wheel_spins').update(patch).eq('id', spinId).select('id'),
        ) as { id: string }[];
        if (!updated.length) throw new AppError(404, 'SPIN_NOT_FOUND');

        const row = must(
            await this.sb.db.from('ld_wheel_spin_list').select('*').eq('spin_id', spinId).single(),
        ) as SpinListRow;
        return mapSpin(row);
    }

    async adminPrizes(code: string) {
        const camp = await this.campaign(code);
        const [wheels, odds] = await Promise.all([this.wheels(camp.id), this.odds(camp.code)]);
        return wheels.map((w) => {
            const prizes = odds.filter((o) => o.wheel_code === w.code);
            return {
                code: w.code,
                name: w.name,
                vipDays: w.vip_days,
                isActive: w.is_active,
                oddsMode: prizes[0]?.odds_mode ?? 'QUANTITY',
                prizes: prizes.map((p, i) => ({
                    slot: i + 1,
                    code: p.code,
                    type: p.prize_type,
                    name: p.name,
                    valueLak: p.value_lak,
                    imageUrl: p.image_url,
                    qtyTotal: p.qty_total,
                    qtyGiven: p.qty_total - p.qty_remaining,
                    qtyRemaining: p.qty_remaining,
                    weightPct: p.weight_bp / 100,
                    oddsPct: Number(p.odds_pct ?? 0),
                })),
            };
        });
    }

    /** ปรับอัตรา 1 วง (SUPER) — รวม 100% หรือทั้งหมด 0 = สุ่มตามจำนวนที่เหลือ */
    async updateWheelWeights(adminId: string, code: string, wheelCode: string, weights: Record<string, number>) {
        await this.requireSuper(adminId);
        const camp = await this.campaign(code);
        const wheel = await this.wheel(camp, wheelCode);
        const { error } = await this.sb.db.rpc('ld_set_wheel_weights', {
            p_wheel_id: wheel.id,
            p_weights: toBasisPoints(weights),
        });
        if (error) throwRpcError(error);
        return this.adminPrizes(code);
    }

    async summary(code: string) {
        const camp = await this.campaign(code);
        const [wheels, odds, status, spins] = await Promise.all([
            this.wheels(camp.id),
            this.odds(camp.code),
            fetchAll<StatusRow>((from, to) =>
                this.sb.db
                    .from('ld_player_wheel_status')
                    .select('player_id, wheel_code, earned_from_hands, adjusted, used, remaining')
                    .eq('campaign_code', camp.code)
                    .order('player_id')
                    .order('wheel_code')
                    .range(from, to) as never,
            ),
            fetchAll<SpinListRow>((from, to) =>
                this.sb.db
                    .from('ld_wheel_spin_list')
                    .select('wheel_code, prize_type, prize_value_lak, fulfillment_status')
                    .eq('campaign_code', camp.code)
                    .order('spin_id')
                    .range(from, to) as never,
            ),
        ]);

        const sumCash = (list: SpinListRow[], st: string) =>
            list
                .filter((s) => s.prize_type === 'CASH' && s.fulfillment_status === st)
                .reduce((a, s) => a + Number(s.prize_value_lak ?? 0), 0);

        return {
            campaign: camp.code,
            status: camp.status,
            participants: new Set(status.map((s) => s.player_id)).size,
            wheels: wheels.map((w) => {
                const prizes = odds.filter((o) => o.wheel_code === w.code);
                const st = status.filter((s) => s.wheel_code === w.code);
                const sp = spins.filter((s) => s.wheel_code === w.code);
                const total = prizes.reduce((a, p) => a + p.qty_total, 0);
                const remaining = prizes.reduce((a, p) => a + p.qty_remaining, 0);
                return {
                    code: w.code,
                    name: w.name,
                    isActive: w.is_active,
                    spinsEarned: st.reduce((a, s) => a + s.earned_from_hands + s.adjusted, 0),
                    spinsUsed: sp.length,
                    spinsOutstanding: st.reduce((a, s) => a + s.remaining, 0),
                    prizes: { total, given: total - remaining, remaining },
                    cashPaidLak: sumCash(sp, 'DELIVERED'),
                    cashPendingLak: sumCash(sp, 'PENDING'),
                    vipDays: w.vip_days,
                };
            }),
            fulfillment: {
                PENDING: spins.filter((s) => s.fulfillment_status === 'PENDING').length,
                DELIVERED: spins.filter((s) => s.fulfillment_status === 'DELIVERED').length,
                CANCELLED: spins.filter((s) => s.fulfillment_status === 'CANCELLED').length,
            },
            cashPaidLak: sumCash(spins, 'DELIVERED'),
            cashPendingLak: sumCash(spins, 'PENDING'),
        };
    }

    // ======================= จัดการโปร (SUPER / STAFF) =======================

    /** ทุกอย่างของโปรสำหรับหน้าตั้งค่า: วงล้อ + โต๊ะ (hands ต่อสิทธิ์) + รางวัล (จำนวน / อัตรา) */
    async adminConfig(code: string) {
        const camp = await this.campaign(code);
        const [wheels, prizes] = await Promise.all([this.wheels(camp.id), this.adminPrizes(camp.code)]);
        const groupRows = wheels.length
            ? (must(
                await this.sb.db.from('ld_wheel_prizes').select('wheel_id, code, limit_group').in('wheel_id', wheels.map((w) => w.id)),
            ) as { wheel_id: string; code: string; limit_group: string | null }[])
            : [];
        const groups = new Map(groupRows.map((g) => [`${g.wheel_id}:${g.code}`, g.limit_group]));
        return {
            ...card(camp),
            handsSheetUrl: camp.hands_sheet_url ?? null,
            wheels: wheels.map((w) => {
                const p = prizes.find((x) => x.code === w.code);
                return {
                    code: w.code,
                    name: w.name,
                    vipDays: w.vip_days,
                    isActive: w.is_active,
                    sortOrder: w.sort_order,
                    finalRound: w.final_round,
                    finalOneSpinPerPlayer: w.final_one_spin_per_player,
                    finalStartedAt: w.final_started_at,
                    phase: w.final_started_at ? 'FINAL' : 'NORMAL',
                    stakes: w.stakes.map((s) => ({ stake: s.code, handsPerSpin: s.hands_per_spin, sortOrder: s.sort_order })),
                    oddsMode: p?.oddsMode ?? 'QUANTITY',
                    totalPrizes: (p?.prizes ?? []).reduce((a, x) => a + x.qtyTotal, 0),
                    totalRemaining: (p?.prizes ?? []).reduce((a, x) => a + x.qtyRemaining, 0),
                    prizes: (p?.prizes ?? []).map((x) => ({ ...x, limitGroup: groups.get(`${w.id}:${x.code}`) ?? null })),
                };
            }),
        };
    }

    async createCampaign(adminId: string, dto: CreateCampaignDto) {
        await this.requireSuper(adminId);
        const { error } = await this.sb.db.from('ld_campaigns').insert({
            code: dto.code.trim().toLowerCase(),
            name: dto.name.trim(),
            status: dto.status ?? 'COMING_SOON',
            date_label: dto.dateLabel?.trim() || null,
            image_url: dto.imageUrl?.trim() || null,
            sort_order: dto.sortOrder ?? 0,
        });
        if (error?.code === '23505') throw new AppError(409, 'CAMPAIGN_ALREADY_EXISTS', { code: dto.code });
        if (error) throw error;
        return this.adminConfig(dto.code);
    }

    async createWheel(adminId: string, code: string, dto: CreateWheelDto) {
        await this.requireSuper(adminId);
        const camp = await this.campaign(code);
        const wheels = await this.wheels(camp.id);
        const { error } = await this.sb.db.from('ld_wheels').insert({
            campaign_id: camp.id,
            code: dto.code.trim().toLowerCase(),
            name: dto.name.trim(),
            vip_days: dto.vipDays,
            sort_order: dto.sortOrder ?? nextSort(wheels.map((w) => w.sort_order)),
        });
        if (error?.code === '23505') throw new AppError(409, 'WHEEL_ALREADY_EXISTS', { wheel: dto.code });
        if (error) throw error;
        return this.adminConfig(camp.code);
    }

    /** แก้วง: เปิด/ปิด (แบบเดิม) / ชื่อ / VIP ต่อครั้ง (มีผลกับการหมุนครั้งถัดไป) / ลำดับ */
    async updateWheel(adminId: string, code: string, wheelCode: string, dto: UpdateWheelDto) {
        await this.requireSuper(adminId);
        const camp = await this.campaign(code);
        const wheel = await this.wheel(camp, wheelCode);
        const patch: Record<string, unknown> = {};
        if (dto.isActive !== undefined) patch.is_active = dto.isActive;
        if (dto.name !== undefined) patch.name = dto.name.trim();
        if (dto.vipDays !== undefined) patch.vip_days = dto.vipDays;
        if (dto.sortOrder !== undefined) patch.sort_order = dto.sortOrder;
        if (dto.finalOneSpinPerPlayer !== undefined) patch.final_one_spin_per_player = dto.finalOneSpinPerPlayer;
        if (dto.finalRound !== undefined) {
            patch.final_round = dto.finalRound;
            // ปิดรอบสุดท้าย = เริ่มนับใหม่ (เปิดอีกครั้งจะเข้ารอบสุดท้ายเมื่อทุกรางวัลเหลือ ≤ 1 อีกที)
            if (!dto.finalRound) patch.final_started_at = null;
        }
        if (!Object.keys(patch).length) throw new AppError(400, 'NOTHING_TO_UPDATE');
        const row = must(
            await this.sb.db
                .from('ld_wheels')
                .update(patch)
                .eq('id', wheel.id)
                .select('code, name, vip_days, is_active, sort_order, final_round, final_one_spin_per_player, final_started_at')
                .single(),
        ) as WheelRow;
        return {
            campaign: camp.code,
            wheel: row.code,
            isActive: row.is_active,
            name: row.name,
            vipDays: row.vip_days,
            sortOrder: row.sort_order,
            finalRound: row.final_round,
            finalOneSpinPerPlayer: row.final_one_spin_per_player,
            finalStartedAt: row.final_started_at,
        };
    }

    async createStake(adminId: string, code: string, wheelCode: string, dto: CreateStakeDto) {
        await this.requireSuper(adminId);
        const camp = await this.campaign(code);
        const wheels = await this.wheels(camp.id);
        const wheel = wheels.find((w) => w.code === wheelCode.trim().toLowerCase());
        if (!wheel) throw new AppError(404, 'WHEEL_NOT_FOUND');
        const stake = normStake(dto.stake);
        // ชื่อโต๊ะ = ชื่อ sheet ตอน import → ห้ามซ้ำทั้งโปร
        if (wheels.some((w) => w.stakes.some((s) => s.code === stake))) throw new AppError(409, 'STAKE_ALREADY_EXISTS', { stake });
        const { error } = await this.sb.db.from('ld_wheel_stakes').insert({
            wheel_id: wheel.id,
            code: stake,
            hands_per_spin: dto.handsPerSpin,
            sort_order: dto.sortOrder ?? nextSort(wheel.stakes.map((s) => s.sort_order)),
        });
        if (error?.code === '23505') throw new AppError(409, 'STAKE_ALREADY_EXISTS', { stake });
        if (error) throw error;
        return this.adminConfig(camp.code);
    }

    /** เปลี่ยน hands ต่อสิทธิ์ — สิทธิ์ของทุกคนคำนวณใหม่ทันที · ถ้ามีคนหมุนเกินสิทธิ์ใหม่ → 409 + รายชื่อ */
    async updateStake(adminId: string, code: string, wheelCode: string, stakeCode: string, dto: UpdateStakeDto) {
        await this.requireSuper(adminId);
        const camp = await this.campaign(code);
        const stake = (await this.wheel(camp, wheelCode)).stakes.find((s) => s.code === normStake(stakeCode));
        if (!stake) throw new AppError(404, 'STAKE_NOT_FOUND');
        const { error } = await this.sb.db.rpc('ld_set_stake_hands_per_spin', { p_stake_id: stake.id, p_value: dto.handsPerSpin });
        if (error) {
            if (error.message?.includes('SPINS_BELOW_USED')) {
                throw new AppError(409, 'SPINS_BELOW_USED', {
                    message: 'มีผู้เล่นหมุนไปมากกว่าสิทธิ์ที่จะได้จากค่าใหม่ — ไม่ได้เปลี่ยน',
                    details: parseJson(error.details),
                });
            }
            throwRpcError(error);
        }
        return this.adminConfig(camp.code);
    }

    /** ลบโต๊ะ — ได้เฉพาะโต๊ะที่ยังไม่มี hands / ประวัติ / import */
    async deleteStake(adminId: string, code: string, wheelCode: string, stakeCode: string) {
        await this.requireSuper(adminId);
        const camp = await this.campaign(code);
        const stake = (await this.wheel(camp, wheelCode)).stakes.find((s) => s.code === normStake(stakeCode));
        if (!stake) throw new AppError(404, 'STAKE_NOT_FOUND');
        for (const table of ['ld_player_hands', 'ld_hands_log', 'ld_hand_import_rows']) {
            const { count, error } = await this.sb.db.from(table).select('stake_id', { count: 'exact', head: true }).eq('stake_id', stake.id);
            if (error) throw error;
            if (count) throw new AppError(409, 'STAKE_IN_USE', { stake: stake.code });
        }
        must(await this.sb.db.from('ld_wheel_stakes').delete().eq('id', stake.id).select('id'));
        return this.adminConfig(camp.code);
    }

    async createPrize(adminId: string, code: string, wheelCode: string, dto: CreatePrizeDto) {
        await this.requireSuper(adminId);
        const camp = await this.campaign(code);
        const wheel = await this.wheel(camp, wheelCode);
        const existing = must(
            await this.sb.db.from('ld_wheel_prizes').select('sort_order, weight_bp').eq('wheel_id', wheel.id),
        ) as { sort_order: number; weight_bp: number }[];
        const prizeCode = dto.code.trim().toUpperCase();
        const { error } = await this.sb.db.from('ld_wheel_prizes').insert({
            wheel_id: wheel.id,
            code: prizeCode,
            prize_type: dto.type ?? 'CASH',
            name: dto.name.trim(),
            value_lak: dto.valueLak ?? null,
            image_url: dto.imageUrl?.trim() || null,
            qty_total: dto.qty,
            qty_remaining: dto.qty,
            weight_bp: 0,
            limit_group: dto.limitGroup?.trim().toUpperCase() || null,
            sort_order: dto.sortOrder ?? nextSort(existing.map((p) => p.sort_order)),
        });
        if (error?.code === '23505') throw new AppError(409, 'PRIZE_ALREADY_EXISTS', { code: prizeCode });
        if (error) throw error;
        const warnings = existing.some((p) => p.weight_bp > 0)
            ? [{ code: 'WHEEL_USES_WEIGHTS', message: 'วงนี้ตั้ง % เองอยู่ — รางวัลใหม่มีโอกาส 0% จนกว่าจะตั้ง % ใหม่ทั้งวง' }]
            : [];
        return { ...(await this.adminConfig(camp.code)), warnings };
    }

    /** แก้รางวัล: ชื่อ / รูป / ลำดับ / เปิด-ปิด / เพิ่ม-ลดจำนวน · มูลค่าแก้ได้เฉพาะรางวัลที่ยังไม่มีใครได้ */
    async updatePrize(adminId: string, code: string, wheelCode: string, prizeCode: string, dto: UpdatePrizeDto) {
        await this.requireSuper(adminId);
        const camp = await this.campaign(code);
        const prize = await this.prize(camp, wheelCode, prizeCode);
        const patch: Record<string, unknown> = {};
        if (dto.name !== undefined) patch.name = dto.name.trim();
        if (dto.imageUrl !== undefined) patch.image_url = dto.imageUrl.trim() || null;
        if (dto.sortOrder !== undefined) patch.sort_order = dto.sortOrder;
        if (dto.isActive !== undefined) patch.is_active = dto.isActive;
        if (dto.limitGroup !== undefined) patch.limit_group = dto.limitGroup.trim().toUpperCase() || null;
        if (dto.valueLak !== undefined) {
            if (await this.prizeWon(prize.id)) throw new AppError(409, 'PRIZE_ALREADY_WON', { code: prize.code });
            patch.value_lak = dto.valueLak;
        }
        if (!Object.keys(patch).length && dto.qtyDelta === undefined) throw new AppError(400, 'NOTHING_TO_UPDATE');
        if (Object.keys(patch).length) {
            must(await this.sb.db.from('ld_wheel_prizes').update(patch).eq('id', prize.id).select('id'));
        }
        if (dto.qtyDelta !== undefined) {
            const { error } = await this.sb.db.rpc('ld_adjust_prize_qty', { p_prize_id: prize.id, p_delta: dto.qtyDelta });
            if (error) throwRpcError(error);
        }
        return this.adminConfig(camp.code);
    }

    /** ลบรางวัล — ได้เฉพาะรางวัลที่ยังไม่มีใครได้ (ที่มีคนได้แล้ว ใช้ isActive: false แทน) */
    async deletePrize(adminId: string, code: string, wheelCode: string, prizeCode: string) {
        await this.requireSuper(adminId);
        const camp = await this.campaign(code);
        const prize = await this.prize(camp, wheelCode, prizeCode);
        if (await this.prizeWon(prize.id)) throw new AppError(409, 'PRIZE_ALREADY_WON', { code: prize.code });
        must(await this.sb.db.from('ld_wheel_prizes').delete().eq('id', prize.id).select('id'));
        return this.adminConfig(camp.code);
    }

    private async prize(camp: CampaignRow, wheelCode: string, prizeCode: string) {
        const wheel = await this.wheel(camp, wheelCode);
        const row = must(
            await this.sb.db.from('ld_wheel_prizes').select('id, code').eq('wheel_id', wheel.id).eq('code', prizeCode.trim().toUpperCase()).maybeSingle(),
        ) as { id: string; code: string } | null;
        if (!row) throw new AppError(404, 'PRIZE_NOT_FOUND');
        return row;
    }

    private async prizeWon(prizeId: string) {
        const { count, error } = await this.sb.db.from('ld_wheel_spins').select('id', { count: 'exact', head: true }).eq('prize_id', prizeId);
        if (error) throw error;
        return (count ?? 0) > 0;
    }

    // =========================== helpers ===========================

    /**
     * คำนวณสิทธิ์จากตารางจริง (สูตรเดียวกับ ld_spin_wheel):
     * สิทธิ์ต่อวง = Σ floor(hands ÷ hands_per_spin) + ปรับด้วยมือ − หมุนไปแล้ว
     */
    private async playerDetail(camp: CampaignRow, playerId: string, withAdminInfo: boolean) {
        const wheels = await this.wheels(camp.id);
        const stakeIds = wheels.flatMap((w) => w.stakes.map((s) => s.id));
        const wheelIds = wheels.map((w) => w.id);

        const [player, hands, adjustments, spins] = await Promise.all([
            this.playerById(playerId),
            stakeIds.length
                ? this.sb.db.from('ld_player_hands').select('stake_id, hands, updated_at').eq('player_id', playerId).in('stake_id', stakeIds)
                : Promise.resolve({ data: [], error: null }),
            wheelIds.length
                ? this.sb.db
                    .from('ld_spin_adjustments')
                    .select('id, wheel_id, delta, reason, created_at, admin:ld_admins(username)')
                    .eq('player_id', playerId)
                    .in('wheel_id', wheelIds)
                    .order('created_at', { ascending: false })
                : Promise.resolve({ data: [], error: null }),
            this.sb.db
                .from('ld_wheel_spin_list')
                .select('*')
                .eq('campaign_code', camp.code)
                .eq('player_id', playerId)
                .order('spun_at', { ascending: false }),
        ]);
        const handRows = must(hands) as { stake_id: string; hands: number; updated_at: string }[];
        const adjRows = must(adjustments) as unknown as {
            id: string;
            wheel_id: string;
            delta: number;
            reason: string;
            created_at: string;
            admin: { username: string } | null;
        }[];
        const spinRows = must(spins) as SpinListRow[];

        const wheelOut = wheels.map((w) => {
            const stakes = w.stakes.map((s) => {
                const h = handRows.find((r) => r.stake_id === s.id)?.hands ?? 0;
                return {
                    stake: s.code,
                    handsPerSpin: s.hands_per_spin,
                    hands: h,
                    spinsEarned: Math.floor(h / s.hands_per_spin),
                    handsToNext: s.hands_per_spin - (h % s.hands_per_spin),
                };
            });
            const fromHands = stakes.reduce((a, s) => a + s.spinsEarned, 0);
            const adjusted = adjRows.filter((a) => a.wheel_id === w.id).reduce((a, r) => a + r.delta, 0);
            const used = spinRows.filter((s) => s.wheel_code === w.code).length;
            const finalSpinUsed =
                !!w.final_started_at &&
                w.final_one_spin_per_player &&
                spinRows.some((s) => s.wheel_code === w.code && s.spun_at >= w.final_started_at!);
            return {
                code: w.code,
                name: w.name,
                vipDays: w.vip_days,
                isOpen: w.is_active,
                ...finalInfo(w),
                /** รอบสุดท้าย (หมุนได้คนละ 1 ครั้ง): ผู้เล่นคนนี้ใช้ครั้งนั้นไปแล้ว */
                finalSpinUsed,
                spinsFromHands: fromHands,
                adjusted,
                used,
                remaining: Math.max(fromHands + adjusted - used, 0),
                stakes,
            };
        });

        const base = {
            campaign: camp.code,
            player: withAdminInfo
                ? (({ clubCodes: _c, ...p }) => p)(player)
                : { username: player.username, displayName: player.displayName },
            totalRemaining: wheelOut.reduce((a, w) => a + w.remaining, 0),
            wheels: wheelOut,
            spins: spinRows.map(mapSpin),
        };
        if (!withAdminInfo) return { ...base, adjustments: [], handsLog: [] };

        const log = stakeIds.length
            ? (must(
                await this.sb.db
                    .from('ld_hands_log')
                    .select('id, stake_id, old_hands, new_hands, source, note, created_at, admin:ld_admins(username)')
                    .eq('player_id', playerId)
                    .in('stake_id', stakeIds)
                    .order('created_at', { ascending: false })
                    .limit(100),
            ) as unknown as {
                id: string;
                stake_id: string;
                old_hands: number;
                new_hands: number;
                source: string;
                note: string | null;
                created_at: string;
                admin: { username: string } | null;
            }[])
            : [];
        const stakeCode = new Map(wheels.flatMap((w) => w.stakes.map((s) => [s.id, s.code] as const)));
        const wheelCode = new Map(wheels.map((w) => [w.id, w.code] as const));

        return {
            ...base,
            adjustments: adjRows.map((a) => ({
                id: a.id,
                wheel: wheelCode.get(a.wheel_id),
                delta: a.delta,
                reason: a.reason,
                by: a.admin?.username ?? null,
                at: a.created_at,
            })),
            handsLog: log.map((l) => ({
                id: l.id,
                stake: stakeCode.get(l.stake_id),
                oldHands: l.old_hands,
                newHands: l.new_hands,
                added: l.new_hands - l.old_hands,
                source: l.source,
                note: l.note,
                by: l.admin?.username ?? null,
                at: l.created_at,
            })),
        };
    }

    /** หน้าผู้เล่น: login ครั้งเดียวใช้ได้ทุกโปร — โปรที่ยัง COMING_SOON เปิดดูไม่ได้ */
    private async playerCampaign(code: string) {
        const c = await this.campaign(code);
        if (c.status === 'COMING_SOON') throw new AppError(403, 'CAMPAIGN_NOT_OPEN', { campaign: c.code });
        return c;
    }

    private async campaign(code: string) {
        const c = must(
            await this.sb.db.from('ld_campaigns').select('*').eq('code', code.trim().toLowerCase()).maybeSingle(),
        ) as CampaignRow | null;
        if (!c) throw new AppError(404, 'CAMPAIGN_NOT_FOUND');
        return c;
    }

    private async wheels(campaignId: string) {
        const rows = must(
            await this.sb.db
                .from('ld_wheels')
                .select('id, code, name, vip_days, sort_order, is_active, final_round, final_one_spin_per_player, final_started_at, stakes:ld_wheel_stakes(id, code, hands_per_spin, sort_order)')
                .eq('campaign_id', campaignId)
                .order('sort_order'),
        ) as WheelRow[];
        for (const w of rows) w.stakes.sort((a, b) => a.sort_order - b.sort_order);
        return rows;
    }

    private async wheel(camp: CampaignRow, wheelCode: string) {
        const w = (await this.wheels(camp.id)).find((x) => x.code === wheelCode.trim().toLowerCase());
        if (!w) throw new AppError(404, 'WHEEL_NOT_FOUND');
        return w;
    }

    /** จำนวนครั้งที่หมุนแล้วต่อวง (ทุกผู้เล่น) */
    private async spinCounts(wheelIds: string[]) {
        const out = new Map<string, number>();
        await Promise.all(
            wheelIds.map(async (id) => {
                const { count, error } = await this.sb.db
                    .from('ld_wheel_spins')
                    .select('id', { count: 'exact', head: true })
                    .eq('wheel_id', id);
                if (error) throw error;
                out.set(id, count ?? 0);
            }),
        );
        return out;
    }

    private async odds(campaignCode: string) {
        return must(
            await this.sb.db.from('ld_wheel_odds').select('*').eq('campaign_code', campaignCode).order('sort_order'),
        ) as OddsRow[];
    }

    /** SUPER / STAFF */
    private async requireSuper(adminId: string) {
        const admin = must(
            await this.sb.db.from('ld_admins').select('role').eq('id', adminId).maybeSingle(),
        ) as { role: string } | null;
        if (!isManager(admin)) throw new AppError(403, 'SUPER_ADMIN_ONLY');
    }

    private async playerByXpokerId(xpokerId: string): Promise<PlayerRef> {
        const row = must(
            await this.sb.db
                .from('ld_admin_players')
                .select(PLAYER_SELECT)
                .ilike('xpoker_player_id', escapeLike(xpokerId.trim()))
                .limit(1)
                .maybeSingle(),
        ) as PlayerViewRow | null;
        if (!row) throw new AppError(404, 'PLAYER_NOT_FOUND', { xpokerPlayerId: xpokerId.trim() });
        return toPlayerRef(row);
    }

    private async playerById(id: string): Promise<PlayerRef> {
        const row = must(
            await this.sb.db
                .from('ld_admin_players')
                .select(PLAYER_SELECT)
                .eq('id', id)
                .maybeSingle(),
        ) as PlayerViewRow | null;
        if (!row) throw new AppError(404, 'PLAYER_NOT_FOUND');
        return toPlayerRef(row);
    }
}

const PLAYER_SELECT = 'id, username, display_name, xpoker_player_id, is_active, club_code, club_name, club_codes, clubs';

interface PlayerViewRow {
    id: string;
    username: string;
    display_name: string;
    xpoker_player_id: string;
    is_active: boolean;
    club_code: string | null;
    club_name: string | null;
    club_codes: string[] | null;
    clubs: { code: string; name: string }[] | null;
}

function toPlayerRef(r: PlayerViewRow): PlayerRef {
    return {
        id: r.id,
        username: r.username,
        displayName: r.display_name,
        xpokerPlayerId: r.xpoker_player_id,
        isActive: r.is_active,
        club: r.club_code ? { code: r.club_code.toUpperCase(), name: r.club_name } : null,
        clubs: r.clubs ?? [],
        clubCodes: r.club_codes ?? [],
    };
}

/** SUPER / STAFF เห็นทุก club ที่ผูก · admin club เห็นแค่ club ตัวเอง */
function clubFields(p: PlayerRef, actor?: AdminActor) {
    if (actor?.role === 'ADMIN') return { club: actor.club, clubs: actor.club ? [actor.club] : [] };
    return { club: p.club, clubs: p.clubs };
}

function card(c: CampaignRow) {
    return {
        code: c.code,
        name: c.name,
        status: c.status,
        dateLabel: c.date_label,
        imageUrl: c.image_url,
        sortOrder: c.sort_order,
    };
}

function mapSpin(r: SpinListRow) {
    return {
        spinId: r.spin_id,
        wheel: r.wheel_code,
        spunAt: r.spun_at,
        player: r.username
            ? {
                id: r.player_id,
                username: r.username,
                displayName: r.display_name,
                xpokerPlayerId: r.xpoker_player_id,
                club: r.club_code ? { code: r.club_code.toUpperCase(), name: r.club_name } : null,
                clubCodes: (r.club_codes ?? []).map((c) => c.toUpperCase()),
            }
            : undefined,
        prize: { code: r.prize_code, type: r.prize_type, name: r.prize_name, valueLak: r.prize_value_lak },
        vipDays: r.vip_days,
        fulfillmentStatus: r.fulfillment_status,
        deliveredBy: r.delivered_by,
        deliveredAt: r.delivered_at,
        note: r.note,
    };
}

/** รอบสุดท้าย — ให้หน้าเว็บโชว์ "ຮອບສຸດທ້າຍ" */
function finalInfo(w: WheelRow) {
    return {
        finalRound: w.final_round,
        phase: w.final_started_at ? 'FINAL' : 'NORMAL',
        finalStartedAt: w.final_started_at,
        finalOneSpinPerPlayer: w.final_round ? w.final_one_spin_per_player : undefined,
    };
}

/** "Test Player" → "Te***" (ตัวอักษร 1–2 ตัวแรกของคำแรก) — ใช้ทั้งกระดานอันดับและรายชื่อผู้ได้รางวัล */
export function maskName(name: string | null | undefined) {
    const letters = Array.from((name || '').trim().split(/\s+/u)[0]);
    return letters.slice(0, letters.length > 3 ? 2 : 1).join('') + '***';
}

/** "4346467" → "43***67" · ID ไม่เกิน 6 ตัว เหลือแค่ 2 ตัวแรก ("10001" → "10***") */
export function maskId(id: string | null | undefined) {
    const s = String(id || '');
    return s.length > 6 ? `${s.slice(0, 2)}***${s.slice(-2)}` : `${s.slice(0, 2)}***`;
}

function normStake(s: string) {
    return s.trim().replace(/-/g, '/');
}

function nextSort(list: number[]) {
    return list.length ? Math.max(...list) + 1 : 1;
}

function parseJson(s?: string | null) {
    try {
        return s ? JSON.parse(s) : null;
    } catch {
        return s;
    }
}

function escapeLike(s: string) {
    return s.replace(/[\\%_]/g, (c) => '\\' + c);
}

/** % → หน่วย 0.01% · รวมต้อง = 100 หรือ 0 (0 = สุ่มตามจำนวนที่เหลือ) */
function toBasisPoints(input: Record<string, number>) {
    const out: Record<string, number> = {};
    let sum = 0;
    for (const [code, pct] of Object.entries(input ?? {})) {
        const bp = Math.round(Number(pct) * 100);
        if (typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 100 || Math.abs(pct * 100 - bp) > 1e-6) {
            throw new AppError(400, 'WEIGHTS_INVALID_VALUE', { code });
        }
        out[code.trim().toUpperCase()] = bp;
        sum += bp;
    }
    if (sum !== 10000 && sum !== 0) throw new AppError(400, 'WEIGHTS_SUM_NOT_100', { sumPct: sum / 100 });
    return out;
}