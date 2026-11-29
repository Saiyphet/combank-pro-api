import { SupabaseService } from '../supabase/supabase.service';
import { fetchAll } from '../supabase/fetch-all';

/**
 * เตือนก่อนสร้าง account ใหม่ ว่าอาจพิมพ์ ID ผิด (ไม่บล็อก — ให้ admin ตรวจเอง)
 *   SIMILAR_ID              ID ใหม่ต่างจาก ID ที่มีอยู่แค่ 1 หลัก หรือสลับ 2 หลักติดกัน (เช่น 4346467 ↔ 4346367)
 *   NAME_MATCHES_OTHER_ID   ชื่อเดียวกับ account ที่มีอยู่ แต่ ID ต่างกัน
 */
export type SimilarCode = 'SIMILAR_ID' | 'NAME_MATCHES_OTHER_ID';

export interface SimilarMatch {
    code: SimilarCode;
    xpokerPlayerId: string;
    match: { xpokerPlayerId: string; displayName: string };
}

interface ExistingPlayer {
    xpoker_player_id: string;
    display_name: string;
}

const normName = (s: string | null | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

export class SimilarPlayerIndex {
    private readonly ids = new Set<string>();
    private readonly byMask = new Map<string, ExistingPlayer[]>();
    private readonly bySwap = new Map<string, ExistingPlayer[]>();
    private readonly byName = new Map<string, ExistingPlayer[]>();

    constructor(players: ExistingPlayer[]) {
        for (const p of players) {
            const id = p.xpoker_player_id.trim().toLowerCase();
            this.ids.add(id);
            if (id.length >= 5) {
                for (let i = 0; i < id.length; i++) push(this.byMask, id.slice(0, i) + '*' + id.slice(i + 1), p);
                push(this.bySwap, sortedKey(id), p);
            }
            const n = normName(p.display_name);
            if (n.length >= 3 && n !== id) push(this.byName, n, p);
        }
    }

    static async load(sb: SupabaseService) {
        const rows = await fetchAll<ExistingPlayer>((from, to) =>
            sb.db.from('ld_players').select('xpoker_player_id, display_name').order('id').range(from, to),
        );
        return new SimilarPlayerIndex(rows);
    }

    /** ID นี้มี account อยู่แล้วไหม (ไม่สนตัวพิมพ์) */
    has(xpokerId: string) {
        return this.ids.has(xpokerId.trim().toLowerCase());
    }

    find(xpokerId: string, name?: string | null): SimilarMatch[] {
        const id = xpokerId.trim().toLowerCase();
        const out = new Map<string, SimilarMatch>();
        const add = (code: SimilarCode, p: ExistingPlayer) => {
            const key = `${code}:${p.xpoker_player_id}`;
            if (p.xpoker_player_id.trim().toLowerCase() === id || out.has(key)) return;
            out.set(key, { code, xpokerPlayerId: xpokerId, match: { xpokerPlayerId: p.xpoker_player_id, displayName: p.display_name } });
        };

        if (id.length >= 5) {
            for (let i = 0; i < id.length; i++) {
                for (const p of this.byMask.get(id.slice(0, i) + '*' + id.slice(i + 1)) ?? []) add('SIMILAR_ID', p);
            }
            // สลับ 2 หลักติดกัน: ตัวอักษรชุดเดียวกัน และต่างกันแค่ 2 ตำแหน่งที่อยู่ติดกัน
            for (const p of this.bySwap.get(sortedKey(id)) ?? []) {
                if (isAdjacentSwap(id, p.xpoker_player_id.trim().toLowerCase())) add('SIMILAR_ID', p);
            }
        }
        const n = normName(name);
        if (n.length >= 3 && n !== id) {
            for (const p of this.byName.get(n) ?? []) add('NAME_MATCHES_OTHER_ID', p);
        }
        return [...out.values()].slice(0, 5);
    }
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
    const list = m.get(k);
    if (list) list.push(v);
    else m.set(k, [v]);
}

function sortedKey(s: string) {
    return s.split('').sort().join('');
}

function isAdjacentSwap(a: string, b: string) {
    if (a.length !== b.length || a === b) return false;
    const diff: number[] = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
}

export function similarMessage(m: SimilarMatch) {
    return m.code === 'SIMILAR_ID'
        ? `ID ${m.xpokerPlayerId} คล้าย ID ที่มีอยู่แล้ว ${m.match.xpokerPlayerId} (${m.match.displayName}) — ตรวจว่าพิมพ์ผิดไหม`
        : `ชื่อ "${m.match.displayName}" มีอยู่แล้วที่ ID ${m.match.xpokerPlayerId} — ตรวจว่าเป็นคนเดียวกันไหม`;
}