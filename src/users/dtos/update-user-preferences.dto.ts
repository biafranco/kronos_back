import {
  IsOptional,
  IsInt,
  Min,
  Max,
} from 'class-validator';

export class UpdateUserPreferencesDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  dailyWorkloadLimitMinutes?: number | null;
}