import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsOptional, IsUUID } from 'class-validator';

export class RevenueDto {
  @IsDateString({ strict: true }) from!: string;
  @IsDateString({ strict: true }) to!: string;
  @IsOptional() @IsIn(['method', 'branch', 'none']) groupBy?: 'method' | 'branch' | 'none';
  @IsOptional() @IsUUID() branchId?: string;
  /** Totals and groups per currency, instead of refusing two currencies. */
  @IsOptional() @Transform(({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value)) @IsBoolean() perCurrency?: boolean;
}
