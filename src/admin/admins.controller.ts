import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AdminActor, AdminGuard, AllowPasswordChangePending, ClubAdminAllowed, CurrentAdmin } from '../common/auth.guards';
import { ChangePasswordDto } from './admin.dto';
import { CreateAdminDto, UpdateAdminDto } from './admins.dto';
import { AdminsService } from './admins.service';

/** บัญชีของตัวเอง (admin ทุก role): /api/admin/me */
@UseGuards(AdminGuard)
@Controller('admin/me')
export class AdminMeController {
    constructor(private readonly admins: AdminsService) { }

    /** ตั้งรหัสใหม่เอง — ใช้ได้แม้ยังติดบังคับเปลี่ยนรหัสครั้งแรก · token เดิมใช้ต่อได้ */
    @ClubAdminAllowed()
    @AllowPasswordChangePending()
    // 10 ไม่ใช่ 5: admin หลายคนอาจใช้ IP เดียวกัน และพิมพ์รหัสผิดได้
    @Throttle({ default: { limit: 10, ttl: 15 * 60_000 } })
    @Post('password')
    @HttpCode(200)
    changePassword(@CurrentAdmin() actor: AdminActor, @Body() dto: ChangePasswordDto) {
        return this.admins.changeOwnPassword(actor, dto);
    }
}

/** จัดการบัญชี admin (SUPER เท่านั้น): /api/admin/admins */
@UseGuards(AdminGuard)
@Controller('admin/admins')
export class AdminsController {
    constructor(private readonly admins: AdminsService) { }

    @Get()
    list(@CurrentAdmin() actor: AdminActor) {
        return this.admins.list(actor);
    }

    @Post()
    create(@CurrentAdmin() actor: AdminActor, @Body() dto: CreateAdminDto) {
        return this.admins.create(actor, dto);
    }

    @Patch(':id')
    update(@CurrentAdmin() actor: AdminActor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAdminDto) {
        return this.admins.update(actor, id, dto);
    }

    @Post(':id/reset-password')
    @HttpCode(200)
    resetPassword(@CurrentAdmin() actor: AdminActor, @Param('id', ParseUUIDPipe) id: string) {
        return this.admins.resetPassword(actor, id);
    }
}