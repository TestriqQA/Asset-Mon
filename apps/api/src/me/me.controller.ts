import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import * as bcrypt from 'bcryptjs';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ChangeOwnPasswordDto } from '../auth/dto';
import { TenantContextService } from '../tenancy/tenant-context.service';
import { GlobalPrismaService } from '../tenancy/global-prisma.service';
import { assertPasswordPolicy } from '../common/password.util';
import { writeAuditEntry } from '../common/audit-hash';

@ApiTags('me')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('me')
export class MeController {
  constructor(
    private readonly ctx: TenantContextService,
    private readonly catalog: GlobalPrismaService,
  ) {}

  @Get()
  async me() {
    const db = this.ctx.prisma();
    const [user, tenant] = await Promise.all([
      db.user.findUnique({ where: { id: this.ctx.userId! } }),
      this.catalog.tenant.findUnique({
        where: { id: this.ctx.tenantId! },
        // The settings.razorpay* values are server-side concerns; do not expose
        // them via /me.
        select: { id: true, slug: true, name: true },
      }),
    ]);
    return {
      user: user
        ? { id: user.id, email: user.email, firstName: user.firstName, lastName: user.lastName, role: user.role }
        : null,
      tenant,
    };
  }

  /**
   * Change your own password. Any signed-in role.
   *
   * Until this existed, a company user had NO way to change their own password:
   * `changePassword` was platform-operators-only, and PATCH /users/:id is
   * @Roles('ADMIN'), so an employee could not reach even the self-branch inside it.
   * The only route was to ask an admin, who then knew the new password.
   */
  @Post('password')
  @Throttle({ short: { limit: 3, ttl: 1000 }, medium: { limit: 10, ttl: 60_000 } })
  async changePassword(@Body() dto: ChangeOwnPasswordDto) {
    const db = this.ctx.prisma();
    const user = await db.user.findUnique({ where: { id: this.ctx.userId! } });
    if (!user || !user.active) throw new UnauthorizedException();

    // Re-assert the current password. Without this a stolen access token could
    // change the password and take the account over outright.
    if (!(await bcrypt.compare(dto.currentPassword, user.passwordHash))) {
      throw new BadRequestException('That is not your current password.');
    }

    assertPasswordPolicy(dto.newPassword);
    if (await bcrypt.compare(dto.newPassword, user.passwordHash)) {
      throw new BadRequestException('Choose a password different from your current one.');
    }

    const BCRYPT_COST = Number(process.env.BCRYPT_COST || 12);
    await db.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await bcrypt.hash(dto.newPassword, BCRYPT_COST),
        passwordChangedAt: new Date(),
        // Clears any outstanding obligation: choosing your own password is exactly
        // what the forced-reset flow was asking for.
        mustChangePassword: false,
        tempPasswordExpiresAt: null,
        // Drops every other session, including the caller's own tokens — the client
        // must sign in again. Deliberate: a password change that leaves old
        // sessions alive does not evict whoever you changed it because of.
        tokenVersion: { increment: 1 },
      },
    });

    await writeAuditEntry(db, {
      tenantId: this.ctx.tenantId!,
      action: 'user.passwordSelfChanged',
      performedById: user.id,
      detail: { userId: user.id },
      impersonatedBy: this.ctx.impersonatedBy ?? null,
    }).catch(() => {});

    return { ok: true, signedOut: true };
  }
}
