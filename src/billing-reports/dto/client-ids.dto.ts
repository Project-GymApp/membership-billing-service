import { ArrayMaxSize, IsArray, IsUUID } from 'class-validator';

export class ClientIdsDto {
  @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) clientIds!: string[];
}
