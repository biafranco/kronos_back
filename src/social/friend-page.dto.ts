import { IsIn, IsOptional } from 'class-validator';
import { HistoryPageDto } from '../shared/dtos/history-page.dto.js';

export const friendSections = [
  'friends',
  'incoming',
  'outgoing',
  'blocked',
] as const;

export class FriendPageDto extends HistoryPageDto {
  @IsOptional()
  @IsIn(friendSections)
  section?: (typeof friendSections)[number];
}
