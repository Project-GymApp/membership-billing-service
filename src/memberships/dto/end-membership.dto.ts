import { IsOptional, IsString, MaxLength } from 'class-validator';
import { Trim } from '../../common/validators/trim';

export class EndMembershipDto {
  @IsOptional() @Trim() @IsString() @MaxLength(500) reason?: string;
}
