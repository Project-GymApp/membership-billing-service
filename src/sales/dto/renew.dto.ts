import { Type } from 'class-transformer';
import { IsOptional, ValidateNested } from 'class-validator';
import { OnAccountDto } from './on-account.dto';
import { PaymentPartDto } from './payment-part.dto';
import { SaleDto } from './sale.dto';

export class RenewDto extends SaleDto {
  @IsOptional() @ValidateNested() @Type(() => PaymentPartDto) payNow?: PaymentPartDto;
  @IsOptional() @ValidateNested() @Type(() => OnAccountDto) onAccount?: OnAccountDto;
}
