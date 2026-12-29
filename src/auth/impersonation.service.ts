import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import { randomBytes } from 'crypto';

import { ActivityLogsService } from 'src/activity-logs/activity.service';
import { DatabaseService } from 'src/database/database.service';

// The ticket travels in a URL to the web app, so it only works once and only briefly. What it
// buys is an access token for the user and nothing else: no refresh token, so the session ends
// by itself and can't outlive the admin's intent.
const TICKET_TTL_MS = 60 * 1000;
const IMPERSONATION_TOKEN_EXPIRY = '15m';

type Ticket = { adminId: string; userId: string; expiresAt: number };

@Injectable()
export class ImpersonationService {
  private tickets = new Map<string, Ticket>();

  constructor(
    private prisma: DatabaseService,
    private jwtService: JwtService,
    private activityLogsService: ActivityLogsService,
  ) {}

  private async findTarget(userId: string) {
    const target = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, name: true, role: true },
    });

    if (!target) throw new NotFoundException('User not found');

    // It would let one admin act as another
    if (target.role === Role.ADMIN) {
      throw new ForbiddenException('Admins cannot be impersonated.');
    }

    return target;
  }

  async createTicket(adminId: string, userId: string) {
    await this.findTarget(userId);

    const now = Date.now();

    for (const [ticket, { expiresAt }] of this.tickets) {
      if (expiresAt <= now) this.tickets.delete(ticket);
    }

    const ticket = randomBytes(32).toString('base64url');
    this.tickets.set(ticket, {
      adminId,
      userId,
      expiresAt: now + TICKET_TTL_MS,
    });

    return {
      ticket,
      url: `${process.env.CLIENT_ORIGIN}/impersonate#ticket=${ticket}`,
    };
  }

  async redeemTicket(ticket: unknown) {
    const found =
      typeof ticket === 'string' ? this.tickets.get(ticket) : undefined;
    if (typeof ticket === 'string') this.tickets.delete(ticket);

    if (!found || found.expiresAt <= Date.now()) {
      throw new UnauthorizedException('Invalid or expired ticket');
    }

    // Checked again: the user could have been deleted or promoted since
    const target = await this.findTarget(found.userId);

    const accessToken = await this.jwtService.signAsync(
      { id: target.id, impersonatedBy: found.adminId },
      {
        secret: process.env.ACCESS_TOKEN_SECRET,
        expiresIn: IMPERSONATION_TOKEN_EXPIRY,
      },
    );

    await this.activityLogsService.createActivityLog({
      action: 'ADMIN_IMPERSONATED_USER',
      user: { connect: { id: found.adminId } },
      targetUser: { connect: { id: target.id } },
    });

    return { accessToken, user: { id: target.id, name: target.name } };
  }
}
