import { applyDecorators } from '@nestjs/common';
import { IsOptional, IsString, IsUUID, Matches } from 'class-validator';
import { Trim } from '../../common/validators/trim';

const Code = () => applyDecorators(IsOptional(), Trim(), IsString(), Matches(/^[A-Za-z0-9-]{3,30}$/));

export class SaleDto {
  @IsUUID() clientId!: string;
  @IsUUID() branchId!: string;
  @IsUUID() planId!: string;
  @Code() code?: string;
}
