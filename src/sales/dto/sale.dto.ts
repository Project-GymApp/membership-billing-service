import { applyDecorators } from '@nestjs/common';
import { IsOptional, IsString, IsUUID, Matches } from 'class-validator';
import { Trim } from '../../common/validators/trim';

/** As Catalog accepts it; Catalog decides whether it is valid. */
const Code = () => applyDecorators(IsOptional(), Trim(), IsString(), Matches(/^[A-Za-z0-9-]{3,30}$/));

/** What the receptionist chose: client, branch, plan, and the client's code. */
export class SaleDto {
  @IsUUID() clientId!: string;
  @IsUUID() branchId!: string;
  @IsUUID() planId!: string;
  @Code() code?: string;
}
