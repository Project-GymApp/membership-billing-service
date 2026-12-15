import { IsOptional, IsString, Matches } from 'class-validator';
import { CURSOR } from '../../common/validators/patterns';

/** A client pages their own payments; nothing else is theirs to filter. */
export class MePaymentsQueryDto {
  @IsOptional() @IsString() @Matches(CURSOR) cursor?: string;
}
