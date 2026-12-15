import { Type } from 'class-transformer';
import { IsArray, ValidateNested } from 'class-validator';
import { BranchRowDto } from './branch-row.dto';

/** A page of Organization's internal branch list. */
export class BranchPageDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => BranchRowDto) items!: BranchRowDto[];
}
