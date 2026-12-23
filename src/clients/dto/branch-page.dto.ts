import { Type } from 'class-transformer';
import { IsArray, IsOptional, IsString, ValidateNested } from 'class-validator';
import { BranchRowDto } from './branch-row.dto';

export class BranchPageDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => BranchRowDto) items!: BranchRowDto[];
  @IsOptional() @IsString() nextCursor?: string | null;
}
