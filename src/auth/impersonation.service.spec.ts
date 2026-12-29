import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import { ImpersonationService } from 'src/auth/impersonation.service';

describe('ImpersonationService', () => {
  const user = { id: 'user-1', name: 'Ana', role: 'USER' };
  let findFirst: jest.Mock;
  let createActivityLog: jest.Mock;
  let jwt: JwtService;
  let service: ImpersonationService;

  beforeEach(() => {
    process.env.ACCESS_TOKEN_SECRET = 'test-secret';
    process.env.CLIENT_ORIGIN = 'https://app.test';
    findFirst = jest.fn().mockResolvedValue(user);
    createActivityLog = jest.fn();
    jwt = new JwtService();
    service = new ImpersonationService({ user: { findFirst } } as never, jwt, {
      createActivityLog,
    } as never);
  });

  it('trades a ticket once for a token marked as impersonated', async () => {
    const { ticket, url } = await service.createTicket('admin-1', user.id);
    expect(url).toBe(`https://app.test/impersonate#ticket=${ticket}`);

    const { accessToken } = await service.redeemTicket(ticket);
    const payload = await jwt.verifyAsync(accessToken, {
      secret: 'test-secret',
    });

    expect(payload).toMatchObject({ id: user.id, impersonatedBy: 'admin-1' });
    expect(payload.role).toBeUndefined();
    expect(createActivityLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ADMIN_IMPERSONATED_USER' }),
    );

    await expect(service.redeemTicket(ticket)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects expired and unknown tickets', async () => {
    jest.useFakeTimers();
    const { ticket } = await service.createTicket('admin-1', user.id);
    jest.advanceTimersByTime(61 * 1000);

    await expect(service.redeemTicket(ticket)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    await expect(service.redeemTicket(123)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    jest.useRealTimers();
  });

  it('refuses admins and missing users', async () => {
    findFirst.mockResolvedValueOnce({ ...user, role: 'ADMIN' });
    await expect(
      service.createTicket('admin-1', user.id),
    ).rejects.toBeInstanceOf(ForbiddenException);

    findFirst.mockResolvedValueOnce(null);
    await expect(
      service.createTicket('admin-1', user.id),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
