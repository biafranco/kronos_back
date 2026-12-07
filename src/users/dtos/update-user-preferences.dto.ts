import {
  IsOptional,
  IsBoolean,
  ValidateIf,
  IsInt,
  Min,
  Max,
} from 'class-validator';

export class UpdateUserPreferencesDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  discoverableByEmail?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  dailyWorkloadLimitMinutes?: number | null;
}