import { IsNumber, IsString } from 'class-validator';
import type { OperatingConfiguration } from '../interfaces/operating-configuration.interface';

export class OperatingConfigurationDto implements OperatingConfiguration {
  @IsString() currency!: string;
  @IsString() timezone!: string;
  @IsNumber() enrollmentFee!: number;
}
