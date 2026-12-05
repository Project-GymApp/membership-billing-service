import { IsDateString, IsIn, IsOptional, IsUUID } from 'class-validator';

export class MovementsDto {
  @IsDateString({ strict: true }) from!: string;
  @IsDateString({ strict: true }) to!: string;
  @IsOptional() @IsUUID() branchId?: string;
  @IsOptional() @IsIn(['plan']) groupBy?: 'plan';
}
