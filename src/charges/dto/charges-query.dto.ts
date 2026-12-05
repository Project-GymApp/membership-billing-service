import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min } from 'class-validator';
import { QueryBoolean } from '../../common/validators/query-boolean';
import { CURSOR } from '../../common/validators/patterns';

export class ChargesQueryDto {
  @IsOptional() @IsIn(['PENDING', 'PAID', 'VOIDED']) status?: 'PENDING' | 'PAID' | 'VOIDED';
  @IsOptional()
  @QueryBoolean()
  @IsBoolean()
  overdueOnly?: boolean;
  @IsOptional() @IsUUID() clientId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() @Matches(CURSOR) cursor?: string;
}
