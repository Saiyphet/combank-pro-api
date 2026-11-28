import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'crypto';
import { SupabaseService } from '../supabase/supabase.service';
import { AppError, must } from '../common/app-error';
import { AdminActor, JwtPayload, requireManager } from '../common/auth.guards';
import { CreateCommentDto, CreateReplyDto, ListCommentsQuery, UpdateCommentDto } from './comments.dto';

interface CommentRow {
    id: string;
    player_id: string | null;
    message: string;
    status: 'NEW' | 'READ' | 'DONE';
    is_hidden: boolean;
    created_at: string;
    updated_at: string;
    player?: { id: string; username: string; display_name: string; xpoker_player_id: string } | null;
    replies?: { count: number }[];
}

const SELECT =
    'id, player_id, message, status, is_hidden, created_at, updated_at, ' +
    'player:ld_players(id, username, display_name, xpoker_player_id), replies:ld_comment_replies(count)';

/**
 * ความคิดเห็นจากหน้าเว็บ
 *  - ใครก็ส่งได้ (login แล้ว = บันทึกว่าเป็นใคร) · ผู้เล่นดูไม่ได้เลย
 *  - SUPER / STAFF: ดู / ตอบกลับ (บันทึกภายใน) / ซ่อน / อ่านแล้ว-จัดการแล้ว / ลบถาวร
 */
@Injectable()
export class CommentsService {
    constructor(
        private readonly sb: SupabaseService,
        private readonly jwt: JwtService,
    ) { }

    async create(dto: CreateCommentDto, ctx: { authorization?: string; ip?: string; userAgent?: string }) {
        // ช่องกับดักบอท: คนจริงมองไม่เห็นจึงไม่กรอก → มีค่า = บอท (ตอบว่าสำเร็จ แต่ไม่บันทึก)
        if (dto.website?.trim()) return { ok: true };
        const message = dto.message.trim();
        if (!message) throw new AppError(400, 'VALIDATION_ERROR', { message: ['message should not be empty'] });

        must(
            await this.sb.db
                .from('ld_comments')
                .insert({
                    player_id: await this.playerFromToken(ctx.authorization),
                    message,
                    ip_hash: ctx.ip ? createHash('sha256').update(`${ctx.ip}|${process.env.JWT_SECRET ?? ''}`).digest('hex') : null,
                    user_agent: ctx.userAgent?.slice(0, 300) ?? null,
                })
                .select('id'),
        );
        return { ok: true };
    }

    /** token ผู้เล่น (ถ้ามีและใช้ได้) → player id · ไม่มี / หมดอายุ = ส่งแบบไม่ระบุตัว */
    private async playerFromToken(header?: string) {
        if (!header?.startsWith('Bearer ')) return null;
        try {
            const p = await this.jwt.verifyAsync<JwtPayload>(header.slice(7));
            if (p.role !== 'player') return null;
            const row = must(await this.sb.db.from('ld_players').select('id').eq('id', p.sub).maybeSingle()) as { id: string } | null;
            return row?.id ?? null;
        } catch {
            return null;
        }
    }

    // ---------------- admin ----------------
    async list(actor: AdminActor, q: ListCommentsQuery) {
        requireManager(actor);
        let query = this.sb.db.from('ld_comments').select(SELECT, { count: 'exact' });
        if (q.status) query = query.eq('status', q.status);
        const hidden = q.hidden ?? 'NO';
        if (hidden !== 'ALL') query = query.eq('is_hidden', hidden === 'YES');
        if (q.loggedIn === 'YES') query = query.not('player_id', 'is', null);
        if (q.loggedIn === 'NO') query = query.is('player_id', null);
        if (q.q?.trim()) query = query.ilike('message', `%${q.q.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`);
        const from = (q.page - 1) * q.limit;
        const { data, error, count } = await query.order('created_at', { ascending: false }).range(from, from + q.limit - 1);
        if (error) throw error;

        return {
            total: count ?? 0,
            page: q.page,
            limit: q.limit,
            counts: await this.counts(),
            items: ((data ?? []) as unknown as CommentRow[]).map(mapComment),
        };
    }

    /** เปิดดู = NEW → READ อัตโนมัติ */
    async detail(actor: AdminActor, id: string) {
        requireManager(actor);
        const row = await this.row(id);
        if (row.status === 'NEW') {
            must(await this.sb.db.from('ld_comments').update({ status: 'READ', updated_at: new Date().toISOString() }).eq('id', id).select('id'));
            row.status = 'READ';
        }
        const replies = must(
            await this.sb.db
                .from('ld_comment_replies')
                .select('id, message, created_at, admin:ld_admins(username)')
                .eq('comment_id', id)
                .order('created_at'),
        ) as unknown as { id: string; message: string; created_at: string; admin: { username: string } | null }[];
        return {
            ...mapComment(row),
            replies: replies.map((r) => ({ id: r.id, message: r.message, by: r.admin?.username ?? null, at: r.created_at })),
        };
    }

    async reply(actor: AdminActor, id: string, dto: CreateReplyDto) {
        requireManager(actor);
        const row = await this.row(id);
        const message = dto.message.trim();
        if (!message) throw new AppError(400, 'VALIDATION_ERROR', { message: ['message should not be empty'] });
        must(await this.sb.db.from('ld_comment_replies').insert({ comment_id: id, admin_id: actor.id, message }).select('id'));
        if (row.status === 'NEW') {
            must(await this.sb.db.from('ld_comments').update({ status: 'READ', updated_at: new Date().toISOString() }).eq('id', id).select('id'));
        }
        return this.detail(actor, id);
    }

    async update(actor: AdminActor, id: string, dto: UpdateCommentDto) {
        requireManager(actor);
        await this.row(id);
        const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
        if (dto.status !== undefined) patch.status = dto.status;
        if (dto.isHidden !== undefined) patch.is_hidden = dto.isHidden;
        if (Object.keys(patch).length === 1) throw new AppError(400, 'NOTHING_TO_UPDATE');
        must(await this.sb.db.from('ld_comments').update(patch).eq('id', id).select('id'));
        return this.detail(actor, id);
    }

    /** ลบถาวร (รวมคำตอบ) */
    async remove(actor: AdminActor, id: string) {
        requireManager(actor);
        const deleted = must(await this.sb.db.from('ld_comments').delete().eq('id', id).select('id')) as unknown[];
        if (!deleted.length) throw new AppError(404, 'COMMENT_NOT_FOUND');
        return { ok: true, id };
    }

    private async row(id: string) {
        const row = must(await this.sb.db.from('ld_comments').select(SELECT).eq('id', id).maybeSingle()) as unknown as CommentRow | null;
        if (!row) throw new AppError(404, 'COMMENT_NOT_FOUND');
        return row;
    }

    private async counts() {
        const out: Record<string, number> = {};
        await Promise.all(
            (['NEW', 'READ', 'DONE'] as const).map(async (st) => {
                const { count, error } = await this.sb.db
                    .from('ld_comments')
                    .select('id', { count: 'exact', head: true })
                    .eq('status', st)
                    .eq('is_hidden', false);
                if (error) throw error;
                out[st] = count ?? 0;
            }),
        );
        return out;
    }
}

function mapComment(r: CommentRow) {
    const p = Array.isArray(r.player) ? r.player[0] : r.player;
    return {
        id: r.id,
        message: r.message,
        status: r.status,
        isHidden: r.is_hidden,
        player: p ? { id: p.id, username: p.username, displayName: p.display_name, xpokerPlayerId: p.xpoker_player_id } : null,
        replyCount: r.replies?.[0]?.count ?? 0,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
    };
}