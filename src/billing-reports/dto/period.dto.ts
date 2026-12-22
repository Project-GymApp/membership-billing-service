import { IsDateString, IsOptional, IsUUID } from 'class-validator';
import { PageDto } from './page.dto';

export class PeriodDto extends PageDto {
  @IsDateString({ strict: true }) from!: string;
  @IsDateString({ strict: true }) to!: string;
  @IsOptional() @IsUUID() branchId?: string;
}
