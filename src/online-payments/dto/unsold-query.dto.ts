import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { CURSOR } from '../../common/validators/patterns';
import { QueryBoolean } from '../../common/validators/query-boolean';

export class UnsoldQueryDto {
  @IsOptional() @QueryBoolean() @IsBoolean() resolved?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() @Matches(CURSOR) cursor?: string;
}
