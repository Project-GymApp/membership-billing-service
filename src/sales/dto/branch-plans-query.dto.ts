import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';

export class BranchPlansQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number; // Catalog's C9 takes at most 100: more would be refused there and read here as Catalog down.
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_=-]{1,300}$/) cursor?: string;
}
