import { applyDecorators } from '@nestjs/common';
import { IsOptional, IsString, IsUUID, Matches, ValidateIf } from 'class-validator';
import { Trim } from '../../common/validators/trim';

const Code = () => applyDecorators(IsOptional(), Trim(), IsString(), Matches(/^[A-Za-z0-9-]{3,30}$/));

const WithoutOrder = () => ValidateIf((dto: { orderId?: string }, value: unknown) => dto.orderId === undefined || value !== undefined);

export class SaleDto {
  @IsUUID() clientId!: string;
  @WithoutOrder() @IsUUID() branchId?: string;
  @WithoutOrder() @IsUUID() planId?: string;
  @Code() code?: string;
}
