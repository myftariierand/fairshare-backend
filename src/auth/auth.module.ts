import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';

import { AuthService } from 'src/auth/auth.service';
import { AuthController } from 'src/auth/auth.controller';

import { UsersModule } from 'src/users/users.module';
import { GoogleStrategy } from './google.strategy';
import { EmailModule } from 'src/email/email.module';
import { OtpService } from 'src/otp/otp.service';
import { RefreshTokenService } from 'src/auth/refresh-token.service';
import { ImpersonationService } from 'src/auth/impersonation.service';

@Module({
  imports: [UsersModule, JwtModule.register({ global: true }), EmailModule],
  providers: [
    AuthService,
    GoogleStrategy,
    OtpService,
    RefreshTokenService,
    ImpersonationService,
  ],
  controllers: [AuthController],
  exports: [ImpersonationService],
})
export class AuthModule {}
