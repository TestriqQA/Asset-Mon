import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import { SupportService } from './support.service';

class CreateRequestDto {
  @IsString() @MinLength(1) @MaxLength(150) subject: string;
  @IsString() @MinLength(1) @MaxLength(5000) body: string;
}
class AddMessageDto {
  @IsString() @MinLength(1) @MaxLength(5000) body: string;
}

// Open to everyone in the workspace, because the people most likely to hit a problem are
// the ones using the product all day, and routing their reports through an admin loses
// most of them. Every route is scoped to the caller's tenant id, and for anyone who is
// not an ADMIN also to the threads they raised themselves -- see viewerOf().
//
// An ADMIN still sees the whole workspace's requests, which is what makes them useful as
// the person who chases them.
function viewerOf(role: string, userId: string): string | null {
  return role === 'ADMIN' ? null : userId;
}

@ApiTags('support')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'ASSET_MANAGER', 'EMPLOYEE')
@Controller('support')
export class SupportController {
  constructor(private readonly svc: SupportService) {}

  // NB: 'unread-count' is declared before ':id' so it isn't captured by the param route.
  @Get('unread-count')
  unread(
    @CurrentUser('tid') tid: string,
    @CurrentUser('role') role: string,
    @CurrentUser('sub') sub: string,
  ) { return this.svc.tenantUnreadCount(tid, viewerOf(role, sub)); }

  @Get()
  list(
    @CurrentUser('tid') tid: string,
    @CurrentUser('role') role: string,
    @CurrentUser('sub') sub: string,
  ) { return this.svc.listByTenant(tid, viewerOf(role, sub)); }

  @Get(':id')
  get(
    @CurrentUser('tid') tid: string,
    @CurrentUser('role') role: string,
    @CurrentUser('sub') sub: string,
    @Param('id') id: string,
  ) { return this.svc.getForTenant(tid, id, viewerOf(role, sub)); }

  @Post()
  create(
    @CurrentUser('tid') tid: string,
    @CurrentUser('email') email: string,
    @CurrentUser('sub') sub: string,
    @Body() dto: CreateRequestDto,
  ) {
    return this.svc.create(tid, email, sub, dto.subject, dto.body);
  }

  @Post(':id/messages')
  addMessage(
    @CurrentUser('tid') tid: string,
    @CurrentUser('email') email: string,
    @CurrentUser('role') role: string,
    @CurrentUser('sub') sub: string,
    @Param('id') id: string,
    @Body() dto: AddMessageDto,
  ) {
    return this.svc.addTenantMessage(tid, id, email, dto.body, viewerOf(role, sub));
  }
}
