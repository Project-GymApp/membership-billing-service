import { IsIn, IsOptional } from 'class-validator';

export class ListPaymentMethodsDto {
  @IsOptional() @IsIn(['ACTIVE', 'INACTIVE']) status?: 'ACTIVE' | 'INACTIVE';
}
