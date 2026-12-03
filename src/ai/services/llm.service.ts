import {
  Injectable,
  ServiceUnavailableException,
  BadGatewayException,
  Logger,
} from '@nestjs/common';

import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

@Injectable()
export class LLMService {
  private readonly logger = new Logger(LLMService.name);

  private readonly client: OpenAI;
  private readonly model: string;

  constructor(private readonly config: ConfigService) {
    this.model = this.config.get<string>('AI_MODEL') ?? 'auto';

    this.client = new OpenAI({
      baseURL: this.config.getOrThrow<string>('AI_BASE_URL'),
      apiKey: this.config.getOrThrow<string>('AI_API_KEY'),
      timeout: 60000,
      maxRetries: 0,
    });
  }

  async generate(messages: LLMMessage[]): Promise<string> {
    if (this.config.get<string>('AI_ENABLED') === 'false') {
      throw new ServiceUnavailableException('AI service is disabled');
    }

    try {
      const response = await this.client.chat.completions.create({
        model: this.model,
        messages,
      });

      const content = response.choices[0]?.message?.content;

      if (!content?.trim()) {
        throw new BadGatewayException('Empty AI response');
      }

      return content;
    } catch (error) {
      if (error instanceof BadGatewayException) {
        throw error;
      }

      if (error instanceof OpenAI.APIError) {
        this.logger.warn(`LLM request failed: ${error.status ?? 'unknown'}`);

        if (error.status === 429) {
          throw new ServiceUnavailableException(
            'AI usage limit reached. Try again later.',
          );
        }
      }

      throw new ServiceUnavailableException(
        'AI service temporarily unavailable',
      );
    }
  }
}
