import { IsOptional, IsString, Matches } from 'class-validator';
import { CURSOR } from '../../common/validators/patterns';

export class MePaymentsQueryDto {
  @IsOptional() @IsString() @Matches(CURSOR) cursor?: string;
}
