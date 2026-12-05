import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min } from 'class-validator';
import { CURSOR } from '../../common/validators/patterns';

export class PaymentsQueryDto {
  @IsOptional() @IsDateString({ strict: true }) from?: string;
  @IsOptional() @IsDateString({ strict: true }) to?: string;
  @IsOptional() @IsUUID() clientId?: string;
  @IsOptional() @IsUUID() paymentMethodId?: string;
  @IsOptional() @IsUUID() staffId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() @Matches(CURSOR) cursor?: string;
}
