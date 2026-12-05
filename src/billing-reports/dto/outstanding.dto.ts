import { IsBoolean, IsOptional } from 'class-validator';
import { QueryBoolean } from '../../common/validators/query-boolean';
import { PageDto } from './page.dto';

export class OutstandingDto extends PageDto {
  @IsOptional() @QueryBoolean() @IsBoolean() overdueOnly?: boolean;
}
