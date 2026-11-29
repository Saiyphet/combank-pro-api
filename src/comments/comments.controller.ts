import { Body, Controller, Delete, Get, Headers, HttpCode, Ip, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AdminActor, AdminGuard, CurrentAdmin, CurrentUser, JwtPayload, PlayerGuard } from '../common/auth.guards';
import { CreateCommentDto, CreateReplyDto, ListCommentsQuery, UpdateCommentDto } from './comments.dto';
import { CommentsService } from './comments.service';

/** หน้าเว็บ: POST /api/comments — ต้อง login (token ผู้เล่น) · 5 ครั้ง / ชั่วโมง / IP */
@Controller('comments')
export class CommentsController {
    constructor(private readonly comments: CommentsService) { }

    @UseGuards(PlayerGuard)
    @Throttle({ default: { limit: 5, ttl: 60 * 60_000 } })
    @Post()
    @HttpCode(201)
    create(
        @CurrentUser() user: JwtPayload,
        @Body() dto: CreateCommentDto,
        @Headers('user-agent') userAgent: string | undefined,
        @Ip() ip: string,
    ) {
        return this.comments.create(user.sub, dto, { userAgent, ip });
    }
}

/** SUPER / STAFF: /api/admin/comments (admin club ใช้ไม่ได้) */
@UseGuards(AdminGuard)
@Controller('admin/comments')
export class CommentsAdminController {
    constructor(private readonly comments: CommentsService) { }

    @Get()
    list(@CurrentAdmin() actor: AdminActor, @Query() q: ListCommentsQuery) {
        return this.comments.list(actor, q);
    }

    @Get(':id')
    detail(@CurrentAdmin() actor: AdminActor, @Param('id', ParseUUIDPipe) id: string) {
        return this.comments.detail(actor, id);
    }

    @Post(':id/replies')
    reply(@CurrentAdmin() actor: AdminActor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateReplyDto) {
        return this.comments.reply(actor, id, dto);
    }

    @Patch(':id')
    update(@CurrentAdmin() actor: AdminActor, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateCommentDto) {
        return this.comments.update(actor, id, dto);
    }

    @Delete(':id')
    remove(@CurrentAdmin() actor: AdminActor, @Param('id', ParseUUIDPipe) id: string) {
        return this.comments.remove(actor, id);
    }
}