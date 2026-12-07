import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { HistoryPageDto } from './history-page.dto.js';

export class ArchivedPageDto extends HistoryPageDto {
  @IsOptional()
  @IsIn(['archived'])
  history?: 'archived';

  @IsOptional()
  @IsString()
  @MaxLength(100)
  q?: string;
}
