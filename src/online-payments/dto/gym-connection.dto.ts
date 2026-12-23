import { IsBoolean, IsString, MaxLength, ValidateBy } from 'class-validator';

const PayAddress = () =>
  ValidateBy({
    name: 'payAddress',
    validator: {
      validate: (value: unknown) => {
        if (typeof value !== 'string' || !URL.canParse(value)) return false;
        const { protocol, hostname, username, password } = new URL(value);
        return !username && !password && (protocol === 'https:' || (protocol === 'http:' && hostname === 'localhost'));
      },
    },
  });

export class GymConnectionDto {
  @IsBoolean() connected!: boolean;
  @IsString() @MaxLength(500) @PayAddress() payUrl!: string;
}
