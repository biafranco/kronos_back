import {
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { AuthenticatedUser } from './types/authenticated-user.type.js';

@Injectable()
export class AuthService {
  private readonly issuer: string;
  private readonly audience: string;
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(config: ConfigService) {
    this.issuer = config.getOrThrow<string>('KEYCLOAK_ISSUER');

    this.audience = config.getOrThrow<string>('KEYCLOAK_CLIENT_ID');

    this.jwks = createRemoteJWKSet(
      new URL(`${this.issuer}/protocol/openid-connect/certs`),
    );
  }

  async validateToken(token: string): Promise<AuthenticatedUser> {
    try {
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.issuer,
        audience: this.audience,
        algorithms: ['RS256'],
        requiredClaims: ['sub', 'exp', 'iat'],
      });

      if (!payload.sub || payload.typ !== 'Bearer') {
        throw new Error('Invalid access token');
      }

      return payload as unknown as AuthenticatedUser;
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }
  }
}