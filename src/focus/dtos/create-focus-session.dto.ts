import {
  IsEnum,
  IsOptional,
  IsUUID,
  IsInt,
  Min,
  Max,
} from 'class-validator';

import { FocusPhase } from '@prisma/client';

export class CreateFocusSessionDto {
  @IsEnum(FocusPhase)
  phase!: FocusPhase;

  @IsInt()
  @Min(60)
  @Max(7200)
  plannedSeconds!: number;

  @IsOptional()
  @IsUUID()
  taskId?: string;

  @IsOptional()
  @IsUUID()
  subtaskId?: string;
}