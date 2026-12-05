import { IsString } from 'class-validator';

/** The gym's identity as Organization answers it; only its name is read. */
export class TenantIdentityDto {
  @IsString() name!: string;
}
