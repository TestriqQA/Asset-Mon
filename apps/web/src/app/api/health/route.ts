/**
 * Liveness probe for the web container.
 *
 * It exists only so compose can health-check this service the way the API is
 * health-checked at /api/health. It deliberately checks nothing beyond "this
 * process is serving requests" — the web app has no database or upstream of its
 * own, and a probe that called the API would report the API's health here and
 * take both containers down together.
 *
 * force-dynamic because a prerendered 200 would keep answering after the server
 * had stopped being able to render anything.
 */
export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json({ status: 'ok' });
}
