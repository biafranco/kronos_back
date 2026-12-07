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
  private readonly clients: string[];
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(config: ConfigService) {
    this.issuer = config.getOrThrow<string>('KEYCLOAK_ISSUER');

    this.audience = config.getOrThrow<string>('KEYCLOAK_CLIENT_ID');
    this.clients = (config.get<string>('KEYCLOAK_AUTHORIZED_CLIENTS') ?? '').split(',').map(value => value.trim()).filter(Boolean);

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

      if (!payload.sub || payload.typ !== 'Bearer' ||
          (this.clients.length && (typeof payload.azp !== 'string' || !this.clients.includes(payload.azp)))) {
        throw new Error('Invalid access token');
      }

      const text = (claim: unknown) => typeof claim === 'string' ? claim : undefined;
      return {
        sub: payload.sub,
        email: text(payload.email),
        email_verified: typeof payload.email_verified === 'boolean' ? payload.email_verified : undefined,
        preferred_username: text(payload.preferred_username),
        name: text(payload.name),
        given_name: text(payload.given_name),
        family_name: text(payload.family_name),
      };
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }
  }
}