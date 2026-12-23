import { IsString, Length } from 'class-validator';
import { Trim } from '../../common/validators/trim';

export class ResolutionDto {
  @Trim() @IsString() @Length(3, 300) resolution!: string;
}
