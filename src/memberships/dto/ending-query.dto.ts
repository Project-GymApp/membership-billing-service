import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min } from 'class-validator';
import { CURSOR } from '../../common/validators/patterns';

export class EndingQueryDto {
  @IsDateString({ strict: true }) endingFrom!: string;
  @IsDateString({ strict: true }) endingTo!: string;
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() @Matches(CURSOR) cursor?: string;
}
