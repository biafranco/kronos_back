import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsEnum,
  IsInt,
  IsDateString,
  IsUUID,
  IsBoolean,
  Min,
  MaxLength,
} from 'class-validator';

import { Priority } from '@prisma/client';

export class CreateTaskDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsEnum(Priority)
  priority?: Priority;

  @IsOptional()
  @IsDateString()
  dueAt?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  estimatedMinutes?: number | null;

  @IsOptional()
  @IsUUID()
  categoryId?: string | null;
}

export class UpdateTaskDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  description?: string | null;

  @IsOptional()
  @IsEnum(Priority)
  priority?: Priority;

  @IsOptional()
  @IsDateString()
  dueAt?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  estimatedMinutes?: number | null;

  @IsOptional()
  @IsUUID()
  categoryId?: string | null;
}

export class CompleteTaskDto {
  @IsBoolean()
  completed!: boolean;
}