import { IsBoolean, IsDateString, IsIn, IsOptional, IsUUID } from 'class-validator';
import { QueryBoolean } from '../../common/validators/query-boolean';

export class RevenueDto {
  @IsDateString({ strict: true }) from!: string;
  @IsDateString({ strict: true }) to!: string;
  @IsOptional() @IsIn(['method', 'branch', 'none']) groupBy?: 'method' | 'branch' | 'none';
  @IsOptional() @IsUUID() branchId?: string;
  /** Totals and groups per currency, instead of refusing two currencies. */
  @IsOptional() @QueryBoolean() @IsBoolean() perCurrency?: boolean;
}
