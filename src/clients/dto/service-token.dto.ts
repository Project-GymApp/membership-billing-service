import { IsNumber, IsString } from 'class-validator';

export class ServiceTokenDto {
  @IsString() access_token!: string;
  @IsNumber() expires_in!: number;
}
