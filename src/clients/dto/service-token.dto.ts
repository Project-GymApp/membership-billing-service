import { IsNumber, IsString } from 'class-validator';

/** Auth's token answer; only the token and its lifetime are read. */
export class ServiceTokenDto {
  @IsString() access_token!: string;
  @IsNumber() expires_in!: number;
}
