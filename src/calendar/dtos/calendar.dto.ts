import {
  civilDatePattern,
  instantPattern,
} from '../../shared/utils/agenda-time.js';
import {
  IsDateString,
  IsInt,
  Min,
  ValidateIf,
  IsUUID,
  Matches,
} from 'class-validator';

export class CalendarQueryDto {
  @Matches(civilDatePattern)
  from!: string;

  @Matches(civilDatePattern)
  to!: string;
}

export class CreateCalendarEntryDto {
  @IsDateString({ strict: true })
  @Matches(instantPattern)
  startsAt!: string;

  @IsDateString({ strict: true })
  @Matches(instantPattern)
  endsAt!: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsUUID()
  taskId?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsUUID()
  habitId?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsUUID()
  goalId?: string;
}

export class UpdateCalendarEntryDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsInt()
  @Min(0)
  revision?: number;

  @ValidateIf((_object, value) => value !== undefined)
  @IsDateString({ strict: true })
  @Matches(instantPattern)
  startsAt?: string;

  @ValidateIf((_object, value) => value !== undefined)
  @IsDateString({ strict: true })
  @Matches(instantPattern)
  endsAt?: string;
}
