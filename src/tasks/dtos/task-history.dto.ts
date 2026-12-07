import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { HistoryPageDto } from '../../shared/dtos/history-page.dto.js';

export class TaskHistoryDto extends HistoryPageDto {
  @IsOptional()
  @IsIn(['completed', 'archived'])
  history?: 'completed' | 'archived';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}
