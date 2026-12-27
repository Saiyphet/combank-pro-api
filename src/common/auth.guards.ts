import { CanActivate, ExecutionContext, Injectable, SetMetadata, createParamDecorator } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { SupabaseService } from '../supabase/supabase.service';
import { AppError } from './app-error';

export interface JwtPayload {
  sub: string;
  role: 'player' | 'admin';
  username?: string;
  /** player token ผูกกับโปร (login แยกต่อโปร) — ไม่มี = token Halloween แบบเดิม */
  cmp?: string;
  /** player ยังใช้รหัสที่ระบบออกให้ → ต้องเปลี่ยนรหัสก่อนใช้ API อื่น (เฉพาะตอน FORCE_PASSWORD_CHANGE=true) */
  pwc?: boolean;
}

/** บังคับเปลี่ยนรหัสครั้งแรก — เปิด/ปิดด้วย env (ค่าเริ่มต้น = ปิด จนกว่า frontend จะพร้อม) */
export const forcePasswordChange = () =>
  ['true', '1', 'yes'].includes((process.env.FORCE_PASSWORD_CHANGE ?? '').trim().toLowerCase());

/** route ที่ใช้ได้แม้ยังไม่ได้เปลี่ยนรหัส (player: POST /me/password · admin: POST /admin/me/password) */
export const ALLOW_PASSWORD_CHANGE_PENDING = 'allowPasswordChangePending';
export const AllowPasswordChangePending = () => SetMetadata(ALLOW_PASSWORD_CHANGE_PENDING, true);

async function verify(jwt: JwtService, ctx: ExecutionContext, role: JwtPayload['role']) {
  const req = ctx.switchToHttp().getRequest();
  const header: string | undefined = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) throw new AppError(401, 'UNAUTHORIZED');
  try {
    const payload = await jwt.verifyAsync<JwtPayload>(header.slice(7));
    if (payload.role !== role) throw new Error('wrong role');
    req.user = payload;
    return true;
  } catch {
    throw new AppError(401, 'UNAUTHORIZED');
  }
}

@Injectable()
export class PlayerGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly sb: SupabaseService,
    private readonly reflector: Reflector,
  ) { }

  async canActivate(ctx: ExecutionContext) {
    await verify(this.jwt, ctx, 'player');
    const req = ctx.switchToHttp().getRequest();
    const user: JwtPayload = req.user;

    // token ที่ออกตอนยังใช้รหัสระบบ → ต้องเปลี่ยนรหัสก่อน
    if (user.pwc && forcePasswordChange()) {
      const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE_PENDING, [
        ctx.getHandler(),
        ctx.getClass(),
      ]);
      if (!allowed) {
        // เช็คฐานข้อมูลเฉพาะ token ที่มี pwc — ถ้าเปลี่ยนรหัสไปแล้ว (เช่นจากอีกแท็บ) ให้ผ่าน
        const { data, error } = await this.sb.db
          .from('ld_players')
          .select('password_scope')
          .eq('id', user.sub)
          .maybeSingle();
        if (error) throw error;
        if (!data) throw new AppError(401, 'UNAUTHORIZED');
        if (data.password_scope) throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED');
      }
    }
    return true;
  }
}

/** admin ที่กำลังเรียก API (โหลดจากฐานข้อมูลทุก request → ปิดบัญชี / เปลี่ยน role มีผลทันที) */
export interface AdminActor {
  id: string;
  username: string;
  role: 'SUPER' | 'STAFF' | 'ADMIN';
  clubId: string | null;
  club: { code: string; name: string } | null;
}

/** SUPER และ STAFF ทำได้ทุกอย่างเหมือนกัน (ยกเว้นจัดการบัญชี admin = SUPER เท่านั้น) */
export const isManager = (actor?: { role: string } | null) => actor?.role === 'SUPER' || actor?.role === 'STAFF';
export function requireManager(actor?: { role: string } | null) {
  if (!isManager(actor)) throw new AppError(403, 'SUPER_ADMIN_ONLY');
}

/** route ที่ admin ประจำ club (role ADMIN) ใช้ได้ — นอกนั้น ADMIN ได้ 403 CLUB_ADMIN_FORBIDDEN */
export const CLUB_ADMIN_ALLOWED = 'clubAdminAllowed';
export const ClubAdminAllowed = () => SetMetadata(CLUB_ADMIN_ALLOWED, true);

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly sb: SupabaseService,
    private readonly reflector: Reflector,
  ) { }

  async canActivate(ctx: ExecutionContext) {
    await verify(this.jwt, ctx, 'admin');
    const req = ctx.switchToHttp().getRequest();
    const { data, error } = await this.sb.db
      .from('ld_admins')
      // * = ถ้ายังไม่ได้รัน supabase/admin_first_password.sql (ไม่มี must_change_password) admin เดิมยังใช้งานได้
      .select('*, club:ld_clubs(code, name)')
      .eq('id', req.user.sub)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new AppError(401, 'UNAUTHORIZED');
    if (!data.is_active) throw new AppError(403, 'ADMIN_DISABLED');

    const club = (Array.isArray(data.club) ? data.club[0] : data.club) as { code: string; name: string } | null;
    const actor: AdminActor = {
      id: data.id,
      username: data.username,
      role: data.role,
      clubId: data.club_id,
      club: club ? { code: club.code.toUpperCase(), name: club.name } : null,
    };
    req.admin = actor;

    // ยังใช้รหัสที่ SUPER ออกให้ → ต้องตั้งรหัสเองก่อนใช้ route อื่น (เช็คทุก request ไม่ขึ้นกับ token)
    if (data.must_change_password) {
      const allowed = this.reflector.getAllAndOverride<boolean>(ALLOW_PASSWORD_CHANGE_PENDING, [
        ctx.getHandler(),
        ctx.getClass(),
      ]);
      if (!allowed) throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED');
    }

    if (actor.role === 'ADMIN') {
      const allowed = this.reflector.getAllAndOverride<boolean>(CLUB_ADMIN_ALLOWED, [
        ctx.getHandler(),
        ctx.getClass(),
      ]);
      if (!allowed) throw new AppError(403, 'CLUB_ADMIN_FORBIDDEN');
      if (!actor.clubId) throw new AppError(403, 'ADMIN_NO_CLUB');
    }
    return true;
  }
}

export const CurrentAdmin = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AdminActor => ctx.switchToHttp().getRequest().admin,
);

export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): JwtPayload => ctx.switchToHttp().getRequest().user,
);

/**
 * เดิม: token ผูกกับโปร (login แยกต่อโปร)
 * ตอนนี้: login ครั้งเดียวใช้ได้ทุกโปร — ผ่านทุก token ผู้เล่น (โปร COMING_SOON ถูกกันใน service: 403 CAMPAIGN_NOT_OPEN)
 * เก็บ class ไว้เพื่อให้ controller เดิมใช้ต่อได้
 */
@Injectable()
export class CampaignTokenGuard implements CanActivate {
  canActivate() {
    return true;
  }
}