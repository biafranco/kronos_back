import {
  civilDatePattern,
  instantPattern,
} from '../../shared/utils/agenda-time.js';
import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsDateString,
  IsInt,
  Min,
  ValidateIf,
  IsBoolean,
  IsIn,
  IsUUID,
  MaxLength,
  Matches,
} from 'class-validator';

export class CreateEventDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  description?: string | null;

  @IsOptional()
  @IsString()
  location?: string | null;

  @IsDateString({ strict: true })
  @Matches(instantPattern)
  startsAt!: string;

  @IsDateString({ strict: true })
  @Matches(instantPattern)
  endsAt!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  allDay?: boolean;

  @IsOptional()
  @IsUUID()
  categoryId?: string | null;
}

export class UpdateEventDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsInt()
  @Min(0)
  revision?: number;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title?: string;

  @IsOptional()
  @IsString()
  description?: string | null;

  @IsOptional()
  @IsString()
  location?: string | null;

  @ValidateIf((_object, value) => value !== undefined)
  @IsDateString({ strict: true })
  @Matches(instantPattern)
  startsAt?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsDateString({ strict: true })
  @Matches(instantPattern)
  endsAt?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  allDay?: boolean;

  @IsOptional()
  @IsUUID()
  categoryId?: string | null;
}
export class EventListDto {
  @ValidateIf((_object, value) => value !== undefined)
  @Matches(civilDatePattern)
  from?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @Matches(civilDatePattern)
  to?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(['true'])
  upcoming?: 'true';
}
