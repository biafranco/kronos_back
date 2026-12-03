import {
  IsEnum,
  IsArray,
  IsInt,
  Min,
  Max,
  ArrayUnique,
} from 'class-validator';

import {
  MainObjective,
  OrganizationChallenge,
  OrganizationStyle,
} from '@prisma/client';

export class CompleteOnboardingDto {
  @IsEnum(MainObjective)
  mainObjective!: MainObjective;

  @IsArray()
  @ArrayUnique()
  @IsEnum(OrganizationChallenge, { each: true })
  challenges!: OrganizationChallenge[];

  @IsEnum(OrganizationStyle)
  organizationStyle!: OrganizationStyle;

  @IsInt()
  @Min(1)
  @Max(1440)
  dailyAvailabilityMinutes!: number;
}