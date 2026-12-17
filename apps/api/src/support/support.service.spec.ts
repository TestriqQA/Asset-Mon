import { NotFoundException } from '@nestjs/common';
import { SupportService } from './support.service';

/**
 * Opening "Get help" to every role put two people with different rights on the same
 * table, so the question these tests answer is not "does it work" but "can a staff
 * member reach a thread that is not theirs".
 *
 * `viewerId` is the whole boundary: null only ever comes from an ADMIN, and any other
 * caller passes their own user id. If a future change drops the argument somewhere, the
 * parameter defaults to undefined, `viewerId &&` is falsy, and the filter silently turns
 * into "see everything" — which is exactly the failure these cover.
 */

const ADMIN_THREAD = {
  id: 'req-admin', tenantId: 't1', createdByUserId: 'admin-1',
  subject: 'Billing dispute', status: 'OPEN', tenantUnreadAt: null, createdAt: new Date(),
};
const STAFF_THREAD = {
  id: 'req-staff', tenantId: 't1', createdByUserId: 'emp-1',
  subject: 'Cannot upload a photo', status: 'OPEN', tenantUnreadAt: null, createdAt: new Date(),
};
const OTHER_TENANT_THREAD = {
  id: 'req-other', tenantId: 't2', createdByUserId: 'emp-1',
  subject: 'Someone else company', status: 'OPEN', tenantUnreadAt: null, createdAt: new Date(),
};
const ALL = [ADMIN_THREAD, STAFF_THREAD, OTHER_TENANT_THREAD];

function matches(row: any, where: any): boolean {
  if (where.tenantId !== undefined && row.tenantId !== where.tenantId) return false;
  if (where.createdByUserId !== undefined && row.createdByUserId !== where.createdByUserId) return false;
  if (where.tenantUnreadAt?.not === null && row.tenantUnreadAt === null) return false;
  return true;
}

function makeService() {
  const catalog: any = {
    supportRequest: {
      findUnique: ({ where }: any) => Promise.resolve(ALL.find((r) => r.id === where.id) || null),
      findMany: ({ where }: any) => Promise.resolve(ALL.filter((r) => matches(r, where)).map((r) => ({ ...r, messages: [] }))),
      count: ({ where }: any) => Promise.resolve(ALL.filter((r) => matches(r, where)).length),
      update: ({ where }: any) => Promise.resolve(ALL.find((r) => r.id === where.id)),
    },
    supportMessage: {
      findMany: () => Promise.resolve([]),
      create: ({ data }: any) => Promise.resolve(data),
    },
  };
  return { svc: new SupportService(catalog), catalog };
}

const ADMIN = null;            // an ADMIN sees the whole workspace
const STAFF = 'emp-1';         // anyone else sees only their own

describe('SupportService visibility', () => {
  describe('listByTenant', () => {
    it('gives an admin every request in their workspace', async () => {
      const { svc } = makeService();
      const rows = await svc.listByTenant('t1', ADMIN);
      expect(rows.map((r: any) => r.id).sort()).toEqual(['req-admin', 'req-staff']);
    });

    it('gives a staff member only the ones they raised', async () => {
      const { svc } = makeService();
      const rows = await svc.listByTenant('t1', STAFF);
      expect(rows.map((r: any) => r.id)).toEqual(['req-staff']);
    });

    it('never crosses the tenant line, for either of them', async () => {
      const { svc } = makeService();
      for (const viewer of [ADMIN, STAFF]) {
        const rows = await svc.listByTenant('t1', viewer);
        expect(rows.map((r: any) => r.id)).not.toContain('req-other');
      }
    });
  });

  describe('getForTenant', () => {
    it('lets a staff member open their own thread', async () => {
      const { svc } = makeService();
      await expect(svc.getForTenant('t1', 'req-staff', STAFF)).resolves.toMatchObject({ id: 'req-staff' });
    });

    it("hides an admin's thread from a staff member as 404, not 403", async () => {
      const { svc } = makeService();
      // 404 matters: a 403 would confirm the id names a real thread they may not read.
      await expect(svc.getForTenant('t1', 'req-admin', STAFF)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('still lets the admin open it', async () => {
      const { svc } = makeService();
      await expect(svc.getForTenant('t1', 'req-admin', ADMIN)).resolves.toMatchObject({ id: 'req-admin' });
    });

    it('refuses another tenant even when the viewer raised it there', async () => {
      const { svc } = makeService();
      await expect(svc.getForTenant('t1', 'req-other', STAFF)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('addTenantMessage', () => {
    it("refuses to post into someone else's thread", async () => {
      const { svc, catalog } = makeService();
      const create = jest.spyOn(catalog.supportMessage, 'create');
      await expect(svc.addTenantMessage('t1', 'req-admin', 'emp@x.com', 'hi', STAFF))
        .rejects.toBeInstanceOf(NotFoundException);
      // The ownership check must happen before any write, not after.
      expect(create).not.toHaveBeenCalled();
    });

    it('allows a reply on their own thread', async () => {
      const { svc } = makeService();
      await expect(svc.addTenantMessage('t1', 'req-staff', 'emp@x.com', 'hi', STAFF))
        .resolves.toEqual({ ok: true });
    });
  });

  describe('tenantUnreadCount', () => {
    it("does not leak the existence of an admin's unread thread", async () => {
      const unread = { ...ADMIN_THREAD, tenantUnreadAt: new Date() };
      const rows = [unread, STAFF_THREAD];
      const catalog: any = {
        supportRequest: { count: ({ where }: any) => Promise.resolve(rows.filter((r) => matches(r, where)).length) },
      };
      const svc = new SupportService(catalog);
      await expect(svc.tenantUnreadCount('t1', STAFF)).resolves.toEqual({ count: 0 });
      await expect(svc.tenantUnreadCount('t1', ADMIN)).resolves.toEqual({ count: 1 });
    });
  });
});
