import { IsDateString, IsOptional, IsUUID } from 'class-validator';
import { PageDto } from './page.dto';

export class PeriodDto extends PageDto {
  @IsDateString({ strict: true }) from!: string;
  @IsDateString({ strict: true }) to!: string;
  /** The branch where the sale was made. */
  @IsOptional() @IsUUID() branchId?: string;
}
