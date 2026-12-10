import { Type } from 'class-transformer';
import { IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { OnAccountDto } from './on-account.dto';
import { PaymentPartDto } from './payment-part.dto';

export class RenewDto {
  @IsUUID() quoteId!: string;
  @IsOptional() @ValidateNested() @Type(() => PaymentPartDto) payNow?: PaymentPartDto;
  @IsOptional() @ValidateNested() @Type(() => OnAccountDto) onAccount?: OnAccountDto;
}
