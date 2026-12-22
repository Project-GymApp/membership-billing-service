import { IsString } from 'class-validator';

export class TenantIdentityDto {
  @IsString() name!: string;
}
