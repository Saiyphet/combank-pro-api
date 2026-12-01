import {
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    Param,
    ParseUUIDPipe,
    Patch,
    Post,
    Put,
    Query,
    UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
    AdminActor,
    AdminGuard,
    CampaignTokenGuard,
    ClubAdminAllowed,
    CurrentAdmin,
    CurrentUser,
    JwtPayload,
    PlayerGuard,
} from '../common/auth.guards';
import { FulfillmentDto } from '../admin/admin.dto';
import {
    AdjustSpinsDto,
    CreateCampaignDto,
    CreatePrizeDto,
    CreateStakeDto,
    CreateWheelDto,
    ListCampaignPlayersQuery,
    ListCampaignSpinsQuery,
    MySpinsQuery,
    LeaderboardQuery,
    SetHandsDto,
    UpdatePrizeDto,
    UpdateStakeDto,
    UpdateWheelDto,
    WinnersQuery,
    UpdateCampaignDto,
    WheelWeightsDto,
} from './campaign.dto';
import { CampaignService } from './campaign.service';

const CODE = 'code';

/** ฝั่งผู้เล่น: /api/campaigns/... */
@Controller('campaigns')
export class CampaignController {
    constructor(private readonly campaigns: CampaignService) { }

    /** การ์ดหน้าแรก (ไม่ต้อง login) */
    @Get()
    list() {
        return this.campaigns.listCards();
    }

    /** รายละเอียดวงล้อ/รางวัล — ต้อง login ด้วย token ของโปรนี้ */
    @UseGuards(PlayerGuard, CampaignTokenGuard)
    @Get(':code')
    info(@Param(CODE) code: string) {
        return this.campaigns.publicInfo(code);
    }

    @UseGuards(PlayerGuard, CampaignTokenGuard)
    @Get(':code/me')
    me(@CurrentUser() user: JwtPayload, @Param(CODE) code: string) {
        return this.campaigns.myStatus(user.sub, code);
    }

    /** ผู้ได้รางวัล 20 รายการล่าสุด (ชื่อและ ID ของคนอื่นถูกปิดบางส่วน) ?wheel=&minValueLak=&page=&limit= */
    @UseGuards(PlayerGuard, CampaignTokenGuard)
    @Get(':code/winners')
    winners(@CurrentUser() user: JwtPayload, @Param(CODE) code: string, @Query() q: WinnersQuery) {
        return this.campaigns.winners(user.sub, code, q);
    }

    @UseGuards(PlayerGuard, CampaignTokenGuard)
    @Throttle({ default: { limit: 30, ttl: 60_000 } })
    // GET ?stake=1/2: rank only hands at that table; omit for the whole wheel.
    // Response: { rows: top 20, me: own rank or null, stake: selected or null, stakes: available tables }.
    @Get(':code/wheels/:wheel/leaderboard')
    leaderboard(@CurrentUser() user: JwtPayload, @Param(CODE) code: string, @Param('wheel') wheel: string, @Query() q: LeaderboardQuery) {
        return this.campaigns.tierStandings(user.sub, code, wheel, q.stake);
    }

    /** ประวัติรางวัลของตัวเอง (เห็นเฉพาะของตัวเอง — ระบุตัวจาก token) ?wheel=&page=&limit= */
    @UseGuards(PlayerGuard, CampaignTokenGuard)
    @Get(':code/me/spins')
    mySpins(@CurrentUser() user: JwtPayload, @Param(CODE) code: string, @Query() q: MySpinsQuery) {
        return this.campaigns.mySpins(user.sub, code, q);
    }

    @UseGuards(PlayerGuard, CampaignTokenGuard)
    @Throttle({ default: { limit: 10, ttl: 60_000 } })
    @Post(':code/wheels/:wheel/spin')
    @HttpCode(200)
    spin(@CurrentUser() user: JwtPayload, @Param(CODE) code: string, @Param('wheel') wheel: string) {
        return this.campaigns.spin(user.sub, code, wheel);
    }
}

/** ฝั่ง admin: /api/admin/... */
@UseGuards(AdminGuard)
@Controller('admin')
export class CampaignAdminController {
    constructor(private readonly campaigns: CampaignService) { }

    /** admin club ดูได้ (รายชื่อโปร / วง / โต๊ะ) */
    @ClubAdminAllowed()
    @Get('campaigns')
    list(@CurrentAdmin() actor: AdminActor) {
        return this.campaigns.adminList(actor);
    }

    /** สร้างโปรใหม่ (SUPER / STAFF) — เริ่มที่ COMING_SOON */
    @Post('campaigns')
    createCampaign(@CurrentUser() user: JwtPayload, @Body() dto: CreateCampaignDto) {
        return this.campaigns.createCampaign(user.sub, dto);
    }

    /** ตั้งค่าทั้งโปร: วง + โต๊ะ + รางวัล (SUPER / STAFF) */
    @Get('campaigns/:code/config')
    config(@Param(CODE) code: string) {
        return this.campaigns.adminConfig(code);
    }

    @Post('campaigns/:code/wheels')
    createWheel(@CurrentUser() user: JwtPayload, @Param(CODE) code: string, @Body() dto: CreateWheelDto) {
        return this.campaigns.createWheel(user.sub, code, dto);
    }

    /** :stake ใช้ "1-2" แทน "1/2" */
    @Post('campaigns/:code/wheels/:wheel/stakes')
    createStake(
        @CurrentUser() user: JwtPayload,
        @Param(CODE) code: string,
        @Param('wheel') wheel: string,
        @Body() dto: CreateStakeDto,
    ) {
        return this.campaigns.createStake(user.sub, code, wheel, dto);
    }

    @Patch('campaigns/:code/wheels/:wheel/stakes/:stake')
    updateStake(
        @CurrentUser() user: JwtPayload,
        @Param(CODE) code: string,
        @Param('wheel') wheel: string,
        @Param('stake') stake: string,
        @Body() dto: UpdateStakeDto,
    ) {
        return this.campaigns.updateStake(user.sub, code, wheel, stake, dto);
    }

    @Delete('campaigns/:code/wheels/:wheel/stakes/:stake')
    deleteStake(
        @CurrentUser() user: JwtPayload,
        @Param(CODE) code: string,
        @Param('wheel') wheel: string,
        @Param('stake') stake: string,
    ) {
        return this.campaigns.deleteStake(user.sub, code, wheel, stake);
    }

    @Post('campaigns/:code/wheels/:wheel/prizes')
    createPrize(
        @CurrentUser() user: JwtPayload,
        @Param(CODE) code: string,
        @Param('wheel') wheel: string,
        @Body() dto: CreatePrizeDto,
    ) {
        return this.campaigns.createPrize(user.sub, code, wheel, dto);
    }

    @Patch('campaigns/:code/wheels/:wheel/prizes/:prize')
    updatePrize(
        @CurrentUser() user: JwtPayload,
        @Param(CODE) code: string,
        @Param('wheel') wheel: string,
        @Param('prize') prize: string,
        @Body() dto: UpdatePrizeDto,
    ) {
        return this.campaigns.updatePrize(user.sub, code, wheel, prize, dto);
    }

    @Delete('campaigns/:code/wheels/:wheel/prizes/:prize')
    deletePrize(
        @CurrentUser() user: JwtPayload,
        @Param(CODE) code: string,
        @Param('wheel') wheel: string,
        @Param('prize') prize: string,
    ) {
        return this.campaigns.deletePrize(user.sub, code, wheel, prize);
    }

    /** สถานะ / ชื่อ / วันที่ / รูปการ์ด (SUPER / STAFF) */
    @Patch('campaigns/:code')
    updateCampaign(@CurrentUser() user: JwtPayload, @Param(CODE) code: string, @Body() dto: UpdateCampaignDto) {
        return this.campaigns.updateCampaign(user.sub, code, dto);
    }

    /** เปิด/ปิดวง / ชื่อ / VIP ต่อครั้ง / ลำดับ (SUPER / STAFF) */
    @Patch('campaigns/:code/wheels/:wheel')
    updateWheel(
        @CurrentUser() user: JwtPayload,
        @Param(CODE) code: string,
        @Param('wheel') wheel: string,
        @Body() dto: UpdateWheelDto,
    ) {
        return this.campaigns.updateWheel(user.sub, code, wheel, dto);
    }

    @Get('campaigns/:code/summary')
    summary(@Param(CODE) code: string) {
        return this.campaigns.summary(code);
    }

    /** เพิ่ม/ตั้ง hands ตามระดับโต๊ะ → ระบบคำนวณสิทธิ์ */
    @Post('campaigns/:code/hands')
    @HttpCode(200)
    setHands(@CurrentUser() user: JwtPayload, @Param(CODE) code: string, @Body() dto: SetHandsDto) {
        return this.campaigns.setHands(user.sub, code, dto);
    }

    /** เพิ่ม/ลดสิทธิ์ด้วยมือ */
    @Post('campaigns/:code/spin-adjustments')
    @HttpCode(200)
    adjust(@CurrentUser() user: JwtPayload, @Param(CODE) code: string, @Body() dto: AdjustSpinsDto) {
        return this.campaigns.adjustSpins(user.sub, code, dto);
    }

    /** admin club ดูได้ — เฉพาะผู้เล่นที่ผูกกับ club ตัวเอง */
    @ClubAdminAllowed()
    @Get('campaigns/:code/players')
    players(@CurrentAdmin() actor: AdminActor, @Param(CODE) code: string, @Query() q: ListCampaignPlayersQuery) {
        return this.campaigns.listPlayers(code, q, actor);
    }

    /** :player = playerId (uuid) หรือ X-Poker ID · admin club เห็น hands / สิทธิ์ / สถานะจ่าย (ไม่เห็นรางวัล) */
    @ClubAdminAllowed()
    @Get('campaigns/:code/players/:player')
    player(@CurrentAdmin() actor: AdminActor, @Param(CODE) code: string, @Param('player') player: string) {
        return this.campaigns.getPlayer(code, player, actor);
    }

    @Get('campaigns/:code/spins')
    spins(@Param(CODE) code: string, @Query() q: ListCampaignSpinsQuery) {
        return this.campaigns.listSpins(code, q);
    }

    @Patch('campaign-spins/:id/fulfillment')
    fulfillment(
        @CurrentUser() user: JwtPayload,
        @Param('id', ParseUUIDPipe) id: string,
        @Body() dto: FulfillmentDto,
    ) {
        return this.campaigns.updateFulfillment(user.sub, id, dto);
    }

    @Get('campaigns/:code/prizes')
    prizes(@Param(CODE) code: string) {
        return this.campaigns.adminPrizes(code);
    }

    @Put('campaigns/:code/wheels/:wheel/weights')
    weights(
        @CurrentUser() user: JwtPayload,
        @Param(CODE) code: string,
        @Param('wheel') wheel: string,
        @Body() dto: WheelWeightsDto,
    ) {
        return this.campaigns.updateWheelWeights(user.sub, code, wheel, dto.weights);
    }
}