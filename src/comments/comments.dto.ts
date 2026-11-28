import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

/** ส่งความคิดเห็น (ไม่ต้อง login) — website = ช่องกับดักบอท (honeypot) frontend ต้องซ่อนไว้ ห้ามกรอก */
export class CreateCommentDto {
    @IsString()
    @MaxLength(1000)
    message: string;

    @IsOptional()
    @IsString()
    @MaxLength(500)
    website?: string;
}

export class ListCommentsQuery {
    @IsOptional()
    @IsIn(['NEW', 'READ', 'DONE'])
    status?: 'NEW' | 'READ' | 'DONE';

    /** NO (ค่าเริ่มต้น) = ไม่รวมที่ซ่อน · YES = เฉพาะที่ซ่อน · ALL = ทั้งหมด */
    @IsOptional()
    @IsIn(['YES', 'NO', 'ALL'])
    hidden?: 'YES' | 'NO' | 'ALL';

    /** YES = เฉพาะคนที่ login · NO = เฉพาะไม่ได้ login */
    @IsOptional()
    @IsIn(['YES', 'NO'])
    loggedIn?: 'YES' | 'NO';

    /** ค้นในข้อความ */
    @IsOptional()
    @IsString()
    @MaxLength(100)
    q?: string;

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    page = 1;

    @IsOptional()
    @Type(() => Number)
    @IsInt()
    @Min(1)
    @Max(100)
    limit = 30;
}

export class UpdateCommentDto {
    @IsOptional()
    @IsIn(['NEW', 'READ', 'DONE'])
    status?: 'NEW' | 'READ' | 'DONE';

    @IsOptional()
    @IsBoolean()
    isHidden?: boolean;
}

/** บันทึกตอบกลับ (ภายในทีม — ผู้เล่นไม่เห็น) */
export class CreateReplyDto {
    @IsString()
    @MinLength(1)
    @MaxLength(2000)
    message: string;
}